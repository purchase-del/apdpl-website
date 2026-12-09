#!/usr/bin/env python3
"""Backup-gated runner for the existing APDPL Firestore sync command."""

from __future__ import annotations

import argparse
import base64
import datetime as dt
import hashlib
import json
import logging
import msvcrt
import os
import subprocess
import sys
import uuid
from logging.handlers import RotatingFileHandler
from pathlib import Path
from typing import Any

import firebase_admin
from firebase_admin import credentials, firestore

import sync_excel_to_firebase as sync
import sync_status_publisher


PROJECT_DIR = Path(__file__).resolve().parent
SYNC_SCRIPT = PROJECT_DIR / "sync_excel_to_firebase.py"
DEFAULT_CONFIG = Path(r"E:\APDPL_Private\sync_config.json")
PRIVATE_DIR = Path(r"E:\APDPL_Private")
BACKUP_DIR = PRIVATE_DIR / "firestore_backups"
LOG_DIR = PRIVATE_DIR / "logs"
LOG_PATH = LOG_DIR / "scheduled_sync.log"
LOCK_PATH = PRIVATE_DIR / "scheduled_sync.lock"
EXPECTED_PROJECT_ID = "apdpl-salesman-dashboard-2cad6"
EXPECTED_SERVICE_ACCOUNT_EMAIL = (
    "firebase-adminsdk-fbsvc@apdpl-salesman-dashboard-2cad6.iam.gserviceaccount.com"
)
EXPECTED_COLLECTIONS = {
    "salesmen": "salesmen",
    "daily_performance": "daily_performance",
    "sync_history": "sync_history",
}


class ScheduledSyncError(RuntimeError):
    """A safe-to-report failure that must prevent upload."""


def configure_logging() -> logging.Logger:
    LOG_DIR.mkdir(parents=True, exist_ok=True)
    logger = logging.getLogger("apdpl_scheduled_sync")
    logger.setLevel(logging.INFO)
    logger.handlers.clear()
    handler = RotatingFileHandler(
        LOG_PATH, maxBytes=2 * 1024 * 1024, backupCount=10, encoding="utf-8"
    )
    handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(message)s"))
    logger.addHandler(handler)
    return logger


def acquire_lock():
    PRIVATE_DIR.mkdir(parents=True, exist_ok=True)
    handle = LOCK_PATH.open("a+b")
    handle.seek(0, os.SEEK_END)
    if handle.tell() == 0:
        handle.write(b"\0")
        handle.flush()
    handle.seek(0)
    try:
        msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
    except OSError:
        handle.close()
        return None
    return handle


def release_lock(handle) -> None:
    if handle is None:
        return
    try:
        handle.seek(0)
        msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
    finally:
        handle.close()


def encode_firestore_value(value: Any) -> Any:
    """Encode Firestore-native values into typed, reversible JSON markers."""
    if value is None or isinstance(value, (str, int, float, bool)):
        return value
    if isinstance(value, dt.datetime):
        return {"__apdpl_type__": "datetime", "value": value.isoformat()}
    if isinstance(value, bytes):
        return {
            "__apdpl_type__": "bytes",
            "value": base64.b64encode(value).decode("ascii"),
        }
    if isinstance(value, dict):
        return {str(key): encode_firestore_value(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [encode_firestore_value(item) for item in value]
    if type(value).__name__ == "DocumentReference" and hasattr(value, "path"):
        return {"__apdpl_type__": "document_reference", "path": value.path}
    if (
        type(value).__name__ == "GeoPoint"
        and hasattr(value, "latitude")
        and hasattr(value, "longitude")
    ):
        return {
            "__apdpl_type__": "geo_point",
            "latitude": value.latitude,
            "longitude": value.longitude,
        }
    raise ScheduledSyncError(
        "Backup contains an unsupported Firestore value type: "
        + type(value).__name__
    )


def canonical_json(value: Any) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def load_service_account_credentials(
    service_account_path: Path,
) -> credentials.Certificate:
    try:
        service_account_credential = credentials.Certificate(str(service_account_path))
    except Exception as exc:
        raise ScheduledSyncError(
            "Service-account credential loading failed: " + type(exc).__name__
        ) from exc

    if service_account_credential.project_id != EXPECTED_PROJECT_ID:
        raise ScheduledSyncError(
            "Service-account project ID does not match the expected project."
        )
    account = service_account_credential.service_account_email
    if (
        not isinstance(account, str)
        or account.strip().lower() != EXPECTED_SERVICE_ACCOUNT_EMAIL
    ):
        raise ScheduledSyncError(
            "Service-account identity does not match the expected account."
        )
    return service_account_credential


def load_validated_config(config_path: Path) -> dict[str, Any]:
    config_path = config_path.expanduser().resolve()
    if sync._is_inside(config_path, PROJECT_DIR):
        raise ScheduledSyncError("Production sync config must remain outside the project.")
    try:
        config = sync.load_config(config_path)
    except Exception as exc:
        raise ScheduledSyncError("Could not load sync configuration: " + type(exc).__name__) from exc

    if config.get("firebase_project_id") != EXPECTED_PROJECT_ID:
        raise ScheduledSyncError("Configured Firebase project ID does not match the expected project.")
    if config.get("credential_mode") != "service_account":
        raise ScheduledSyncError(
            "Scheduled sync requires credential_mode='service_account'."
        )
    try:
        sync.validate_upload_configuration(config, config_path)
    except Exception as exc:
        raise ScheduledSyncError(
            "Could not validate service-account configuration: " + type(exc).__name__
        ) from exc
    if config.get("collections") != EXPECTED_COLLECTIONS:
        raise ScheduledSyncError("Configured Firestore collections do not match the expected names.")
    workbook = Path(config["workbook_path"]).expanduser()
    if not workbook.is_file():
        raise ScheduledSyncError("Configured Excel workbook is missing or inaccessible.")
    if config.get("worksheet_name") != "Salesman Snapshot":
        raise ScheduledSyncError("Configured worksheet does not match Salesman Snapshot.")
    return config


def create_verified_backup(db, collections: dict[str, str], logger: logging.Logger) -> Path:
    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    if sync._is_inside(BACKUP_DIR, PROJECT_DIR):
        raise ScheduledSyncError("Backup directory must remain outside the Git repository.")

    source: dict[str, list[dict[str, Any]]] = {}
    for logical_name in ("salesmen", "daily_performance", "sync_history"):
        collection_name = collections[logical_name]
        snapshots = list(db.collection(collection_name).stream())
        records = [
            {"id": snapshot.id, "fields": encode_firestore_value(snapshot.to_dict() or {})}
            for snapshot in snapshots
        ]
        if len({record["id"] for record in records}) != len(records):
            raise ScheduledSyncError("Backup source returned duplicate document IDs.")
        source[collection_name] = records

    payload_hash = hashlib.sha256(canonical_json(source).encode("utf-8")).hexdigest()
    now = dt.datetime.now(dt.timezone.utc)
    filename = (
        "firestore_backup_"
        + now.strftime("%Y%m%dT%H%M%S%fZ")
        + "_"
        + uuid.uuid4().hex[:8]
        + ".json"
    )
    target = BACKUP_DIR / filename
    payload = {
        "format": "apdpl-firestore-backup-v1",
        "firebase_project_id": EXPECTED_PROJECT_ID,
        "captured_at_utc": now.isoformat(),
        "collections": source,
        "document_counts": {name: len(records) for name, records in source.items()},
        "sha256": payload_hash,
    }

    with target.open("x", encoding="utf-8", newline="\n") as handle:
        json.dump(payload, handle, ensure_ascii=False, separators=(",", ":"))
        handle.flush()
        os.fsync(handle.fileno())

    try:
        with target.open("r", encoding="utf-8") as handle:
            restored = json.load(handle)
        restored_collections = restored["collections"]
        restored_hash = hashlib.sha256(
            canonical_json(restored_collections).encode("utf-8")
        ).hexdigest()
        counts_match = restored.get("document_counts") == {
            name: len(records) for name, records in source.items()
        }
        ids_match = all(
            sorted(record["id"] for record in source[name])
            == sorted(record["id"] for record in restored_collections.get(name, []))
            for name in source
        )
        verified = (
            restored.get("firebase_project_id") == EXPECTED_PROJECT_ID
            and counts_match
            and ids_match
            and restored_hash == payload_hash
            and restored.get("sha256") == payload_hash
        )
    except Exception as exc:
        raise ScheduledSyncError("Could not read back and verify Firestore backup: " + type(exc).__name__) from exc

    if not verified:
        raise ScheduledSyncError("Firestore backup verification failed; upload was blocked.")

    summary = ", ".join(f"{name}={len(records)}" for name, records in source.items())
    logger.info("Verified Firestore backup created: file=%s counts=%s sha256=%s", filename, summary, payload_hash)
    return target


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Back up, verify, and run APDPL Excel sync.")
    parser.add_argument("--config", type=Path, default=DEFAULT_CONFIG)
    parser.add_argument(
        "--backup-only",
        action="store_true",
        help="Validate and create a Firestore backup without running the uploader.",
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    logger = configure_logging()
    lock = acquire_lock()
    if lock is None:
        logger.warning("Another scheduled sync is already running; this invocation was skipped.")
        return 0

    try:
        config_path = args.config.expanduser().resolve()
        logger.info("Scheduled sync started; backup_only=%s", args.backup_only)
        config = load_validated_config(config_path)
        service_account_credential = load_service_account_credentials(
            Path(config["service_account_path"]).expanduser().resolve()
        )
        app = firebase_admin.initialize_app(
            service_account_credential,
            {"projectId": config["firebase_project_id"]},
            name="apdpl-scheduled-" + uuid.uuid4().hex,
        )
        if app.project_id != config["firebase_project_id"]:
            raise ScheduledSyncError("Firebase Admin initialized with an unexpected project ID.")
        db = firestore.client(app=app)

        logger.info("Validating workbook using the existing snapshot reader.")
        snapshot = sync.read_snapshot(
            Path(config["workbook_path"]).expanduser(),
            str(config["worksheet_name"]),
            logger,
        )
        if not snapshot.records:
            raise ScheduledSyncError("Workbook contains no eligible salesman records; upload blocked.")
        logger.info(
            "Workbook validated: eligible=%s skipped=%s",
            len(snapshot.records),
            len(snapshot.skipped),
        )

        backup_path = create_verified_backup(db, config["collections"], logger)
        if args.backup_only:
            logger.info("Backup-only check completed; production uploader was not started.")
            print("Verified backup: " + str(backup_path))
            return 0

        command = [sys.executable, str(SYNC_SCRIPT), "--config", str(config_path)]
        logger.info("Starting the existing Firestore sync command.")
        result = subprocess.run(
            command,
            cwd=str(PROJECT_DIR),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            check=False,
        )
        stdout_lines = len(result.stdout.splitlines()) if result.stdout else 0
        stderr_lines = len(result.stderr.splitlines()) if result.stderr else 0
        if stdout_lines or stderr_lines:
            logger.info(
                "Sync command returned output (stdout_lines=%s, stderr_lines=%s); "
                "record contents were omitted from scheduled logs.",
                stdout_lines,
                stderr_lines,
            )
        if result.returncode:
            logger.error("Existing sync command failed with exit code %s.", result.returncode)
            return result.returncode
        logger.info("Scheduled sync completed successfully; verified pre-upload backup=%s", backup_path)
        try:
            sync_status_publisher.publish_latest_successful_sync(db, logger)
        except Exception as exc:
            logger.error(
                "Sync succeeded, but sanitized status publishing failed: %s",
                str(exc),
            )
        return 0
    except Exception as exc:
        logger.error("Scheduled sync stopped before completion (%s).", type(exc).__name__)
        return 1
    finally:
        release_lock(lock)


if __name__ == "__main__":
    raise SystemExit(main())
