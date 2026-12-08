#!/usr/bin/env python3
"""Safely synchronize the APDPL Salesman Snapshot with Cloud Firestore.

The Excel workbook is read-only. Use --dry-run to validate and report without
initializing Firebase. A real upload requires a private config file outside the
project directory and a service-account JSON stored outside the public site.
"""

from __future__ import annotations

import argparse
import json
import logging
import math
import sys
import uuid
from collections import Counter
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from logging.handlers import RotatingFileHandler
from numbers import Real
from pathlib import Path
from typing import Any, Iterable

import openpyxl


SCRIPT_DIR = Path(__file__).resolve().parent
PROJECT_DIR = SCRIPT_DIR.parent
DEFAULT_CONFIG = SCRIPT_DIR / "config" / "sync_config.example.json"
LOG_DIR = SCRIPT_DIR / "logs"
IST = timezone(timedelta(hours=5, minutes=30), name="IST")
MAX_TRANSACTION_WRITES = 500
ANIL_SALESMAN_KEY = "22562_1489"
ANIL_EXCEL_ROW = 18
ANIL_EXPECTED_NAME = "Anil Kumar"
ANIL_EXPECTED_EMAIL = "rajpadma2276946@gmail.com"
ANIL_ALLOWED_WRITE_TARGETS = {
    ("salesmen", ANIL_SALESMAN_KEY),
    ("daily_performance", ANIL_SALESMAN_KEY),
}

EXCEL_HEADERS = [
    "Distributor_Code",
    "Distributor_Name",
    "Salesman_Key",
    "Salesman_Code",
    "Salesman_Name",
    "Email_ID",
    "Target_Pharma",
    "Target_Pl",
    "Target_Zenvito",
    "Achievement_Pharma",
    "Achievement_Pl",
    "Achievement_Zenvito",
    "Achievement_Pharma_%",
    "Achievement_Pl_%",
    "Achievement_Zenvito_%",
    "UOB_Pharma",
    "UOB_Pl",
    "UOB_Zenvito",
    "New_UOB_Pharma",
    "New_UOB_Pl",
    "New_UOB_Zenvito",
]

NEW_UOB_FIELDS = ("New_UOB_Pharma", "New_UOB_Pl", "New_UOB_Zenvito")
NUMERIC_FIELDS = tuple(
    name
    for name in EXCEL_HEADERS
    if name.startswith(("Target_", "Achievement_", "UOB_", "New_UOB_"))
    or name.endswith("_%")
)
AGGREGATE_NAMES = {
    "aushad other",
    "shivhari other",
    "vani other",
}

DEFAULT_COLLECTIONS = {
    "salesmen": "salesmen",
    "daily_performance": "daily_performance",
    "sync_history": "sync_history",
}


class SyncError(Exception):
    """Base error for expected validation and synchronization failures."""


class WorkbookValidationError(SyncError):
    """Workbook structure or row values do not meet the configured schema."""


class FirestoreCommitLimitError(SyncError):
    """The full snapshot cannot fit in one atomic Firestore transaction."""


@dataclass
class SnapshotRecord:
    excel_row: int
    fields: dict[str, Any]
    formula_cache_missing: tuple[str, ...] = ()


@dataclass
class Snapshot:
    records: list[SnapshotRecord] = field(default_factory=list)
    total_excel_records: int = 0
    skipped: list[tuple[int, str, str]] = field(default_factory=list)
    formula_cache_missing: Counter[str] = field(default_factory=Counter)

    @property
    def skip_reasons(self) -> Counter[str]:
        return Counter(reason for _, reason, _ in self.skipped)


def configure_logging(include_file: bool = True) -> logging.Logger:
    logger = logging.getLogger("apdpl_sync")
    logger.setLevel(logging.INFO)
    logger.handlers.clear()
    formatter = logging.Formatter("%(asctime)s %(levelname)s %(message)s")
    if include_file:
        LOG_DIR.mkdir(parents=True, exist_ok=True)
        file_handler = RotatingFileHandler(
            LOG_DIR / "sync.log",
            maxBytes=2 * 1024 * 1024,
            backupCount=5,
            encoding="utf-8",
        )
        file_handler.setFormatter(formatter)
        logger.addHandler(file_handler)
    console_handler = logging.StreamHandler()
    console_handler.setFormatter(formatter)
    logger.addHandler(console_handler)
    return logger


def load_config(path: Path) -> dict[str, Any]:
    try:
        with path.open("r", encoding="utf-8") as handle:
            config = json.load(handle)
    except FileNotFoundError as exc:
        raise SyncError(f"Configuration file not found: {path}") from exc
    except json.JSONDecodeError as exc:
        raise SyncError(f"Invalid JSON in configuration file: {path}: {exc}") from exc

    if not isinstance(config, dict):
        raise SyncError("Configuration root must be a JSON object.")

    config.setdefault("workbook_path", r"E:\Salesman_Dashboard\02_Reports\Unit Daily Report.xlsm")
    config.setdefault("worksheet_name", "Salesman Snapshot")
    config.setdefault("collections", {})
    config["collections"] = {**DEFAULT_COLLECTIONS, **config["collections"]}
    return config


def _is_formula(cell: Any) -> bool:
    return cell.data_type == "f" or isinstance(
        cell.value, openpyxl.worksheet.formula.ArrayFormula
    )


def _has_content(value_cell: Any, formula_cell: Any) -> bool:
    return value_cell.value is not None or _is_formula(formula_cell)


def find_duplicate_keys(records: Iterable[SnapshotRecord]) -> list[tuple[str, int, int]]:
    seen: dict[str, int] = {}
    duplicates = []
    for record in records:
        key = record.fields["Salesman_Key"]
        if key in seen:
            duplicates.append((key, seen[key], record.excel_row))
        else:
            seen[key] = record.excel_row
    return duplicates


def read_snapshot(workbook_path: Path, worksheet_name: str, logger: logging.Logger) -> Snapshot:
    if not workbook_path.is_file():
        raise SyncError(f"Excel workbook is missing or inaccessible: {workbook_path}")

    # VBA preservation is unnecessary here: this module never writes the workbook.
    # Avoid loading the large VBA archive into memory during read-only inspection.
    keep_vba = False
    values_book = None
    formulas_book = None
    result = Snapshot()
    keyed_rows: list[SnapshotRecord] = []
    try:
        values_book = openpyxl.load_workbook(
            workbook_path,
            read_only=True,
            data_only=True,
            keep_vba=keep_vba,
            keep_links=False,
        )
        formulas_book = openpyxl.load_workbook(
            workbook_path,
            read_only=True,
            data_only=False,
            keep_vba=keep_vba,
            keep_links=False,
        )
        if worksheet_name not in values_book.sheetnames:
            raise WorkbookValidationError(
                f"Worksheet {worksheet_name!r} was not found. Available sheets: "
                f"{', '.join(values_book.sheetnames)}"
            )

        values_sheet = values_book[worksheet_name]
        formulas_sheet = formulas_book[worksheet_name]
        value_rows = values_sheet.iter_rows(min_row=1, min_col=1, max_col=21)
        formula_rows = formulas_sheet.iter_rows(min_row=1, min_col=1, max_col=21)

        try:
            value_header = next(value_rows)
            formula_header = next(formula_rows)
        except StopIteration as exc:
            raise WorkbookValidationError("Worksheet is empty; expected headers in row 1.") from exc

        actual_headers = [cell.value for cell in value_header]
        if actual_headers != EXCEL_HEADERS:
            problems = [
                f"{openpyxl.utils.get_column_letter(i)}: expected {expected!r}, got {actual!r}"
                for i, (expected, actual) in enumerate(zip(EXCEL_HEADERS, actual_headers), 1)
                if expected != actual
            ]
            raise WorkbookValidationError(
                "Header mismatch in row 1, columns A:U. " + "; ".join(problems)
            )

        for excel_row, (value_row, formula_row) in enumerate(
            zip(value_rows, formula_rows), start=2
        ):
            if not any(
                _has_content(value_cell, formula_cell)
                for value_cell, formula_cell in zip(value_row, formula_row)
            ):
                continue

            result.total_excel_records += 1
            fields = {
                header: value_row[index].value
                for index, header in enumerate(EXCEL_HEADERS)
            }
            row_formula_cache_missing = []

            # data_only=True cannot distinguish an intentionally blank formula result
            # from a missing workbook cache. Record this so dry-run and logs surface it.
            for index, header in enumerate(EXCEL_HEADERS):
                if header in NUMERIC_FIELDS and _is_formula(formula_row[index]):
                    if value_row[index].value is None:
                        row_formula_cache_missing.append(header)
                        if header in NEW_UOB_FIELDS:
                            result.formula_cache_missing[header] += 1

            name = fields["Salesman_Name"]
            if isinstance(name, str) and name.strip().casefold() in AGGREGATE_NAMES:
                result.skipped.append((excel_row, "aggregate_row", name))
                logger.info("Skipped Excel row %s: aggregate row %r", excel_row, name)
                continue

            key = fields["Salesman_Key"]
            if key is None or (isinstance(key, str) and not key.strip()):
                result.skipped.append((excel_row, "missing_salesman_key", str(name or "")))
                logger.warning(
                    "Skipped Excel row %s: missing Salesman_Key (salesman name=%r)",
                    excel_row,
                    name,
                )
                continue
            if not isinstance(key, str):
                result.skipped.append((excel_row, "invalid_salesman_key_type", str(name or "")))
                logger.error(
                    "Skipped Excel row %s: Salesman_Key must be text (salesman name=%r)",
                    excel_row,
                    name,
                )
                continue

            # Detect duplicate stable IDs even if another field later makes one
            # of these records ineligible for upload.
            keyed_rows.append(
                SnapshotRecord(excel_row=excel_row, fields={"Salesman_Key": key})
            )

            if name is not None and not isinstance(name, str):
                result.skipped.append((excel_row, "invalid_salesman_name_type", key))
                logger.error("Skipped Excel row %s: Salesman_Name must be text", excel_row)
                continue

            invalid_numeric = []
            for field_name in NUMERIC_FIELDS:
                value = fields[field_name]
                if value is None:
                    continue
                if (
                    isinstance(value, bool)
                    or not isinstance(value, Real)
                    or not math.isfinite(float(value))
                ):
                    invalid_numeric.append(field_name)
            if invalid_numeric:
                reason = "invalid_numeric:" + ",".join(invalid_numeric)
                result.skipped.append((excel_row, reason, key))
                logger.error(
                    "Skipped Excel row %s (Salesman_Key=%s): nonnumeric values in %s",
                    excel_row,
                    key,
                    ", ".join(invalid_numeric),
                )
                continue

            result.records.append(
                SnapshotRecord(
                    excel_row=excel_row,
                    fields=fields,
                    formula_cache_missing=tuple(row_formula_cache_missing),
                )
            )

    except (OSError, PermissionError) as exc:
        raise SyncError(f"Could not read workbook (it may be locked): {exc}") from exc
    finally:
        if formulas_book is not None:
            formulas_book.close()
        if values_book is not None:
            values_book.close()

    duplicates = find_duplicate_keys(keyed_rows)
    if duplicates:
        detail = "; ".join(
            f"{key!r} at rows {first} and {next_row}"
            for key, first, next_row in duplicates
        )
        raise WorkbookValidationError(f"Duplicate Salesman_Key values: {detail}")

    if result.formula_cache_missing:
        for field_name, count in sorted(result.formula_cache_missing.items()):
            logger.warning(
                "%s formula cell(s) in %s have no cached value; they will be represented as null",
                count,
                field_name,
            )
    return result


def print_report(
    snapshot: Snapshot,
    sync_id: str,
    workbook_path: Path,
    worksheet_name: str,
    logger: logging.Logger,
    dry_run: bool,
) -> None:
    skipped = len(snapshot.skipped)
    blank_emails = sum(record.fields["Email_ID"] is None for record in snapshot.records)
    negative_achievements = sum(
        isinstance(record.fields[field_name], Real)
        and record.fields[field_name] < 0
        for record in snapshot.records
        for field_name in (
            "Achievement_Pharma",
            "Achievement_Pl",
            "Achievement_Zenvito",
        )
    )
    status = "DRY RUN - no Firestore writes" if dry_run else "READY FOR FIRESTORE UPLOAD"
    print(f"Sync ID: {sync_id}")
    print(f"Workbook: {workbook_path}")
    print(f"Worksheet: {worksheet_name}")
    print(f"Excel records examined: {snapshot.total_excel_records}")
    print(f"Eligible salesman records: {len(snapshot.records)}")
    print(f"Skipped records: {skipped} ({dict(snapshot.skip_reasons)})")
    print(f"Eligible records with blank email: {blank_emails}")
    print(f"Negative achievement values preserved: {negative_achievements}")
    print(f"New UOB formula cells without cached values: {dict(snapshot.formula_cache_missing)}")
    print(f"Status: {status}")
    logger.info(
        "Snapshot summary: rows=%s valid=%s skipped=%s blank_emails=%s status=%s",
        snapshot.total_excel_records,
        len(snapshot.records),
        skipped,
        blank_emails,
        status,
    )


def _is_inside(path: Path, parent: Path) -> bool:
    try:
        path.resolve().relative_to(parent.resolve())
        return True
    except ValueError:
        return False


def validate_upload_configuration(
    config: dict[str, Any], config_path: Path
) -> tuple[str, str, Path | None]:
    if _is_inside(config_path, PROJECT_DIR):
        raise SyncError(
            "Live upload configuration must be stored outside the project directory. "
            "Use a private file such as E:\\APDPL_Private\\sync_config.json."
        )

    project_id = config.get("firebase_project_id")
    if not isinstance(project_id, str) or not project_id.strip() or "YOUR_" in project_id:
        raise SyncError("Set firebase_project_id in the private configuration file.")

    credential_mode = config.get("credential_mode", "service_account")
    if credential_mode not in {"adc", "service_account"}:
        raise SyncError("credential_mode must be either 'adc' or 'service_account'.")

    if credential_mode == "adc":
        return project_id, credential_mode, None

    raw_credential_path = config.get("service_account_path")
    if not isinstance(raw_credential_path, str) or not raw_credential_path.strip():
        raise SyncError("Set service_account_path for service_account credential mode.")
    credential_path = Path(raw_credential_path).expanduser().resolve()
    if _is_inside(credential_path, PROJECT_DIR):
        raise SyncError("Service-account credentials must be outside the project directory.")
    if not credential_path.is_file():
        raise SyncError(f"Service-account file was not found: {credential_path}")
    return project_id, credential_mode, credential_path


def build_fire_store_payloads(
    snapshot: Snapshot, sync_id: str
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    profile_documents: list[dict[str, Any]] = []
    performance_documents: list[dict[str, Any]] = []
    for record in snapshot.records:
        fields = record.fields.copy()
        raw_email = fields["Email_ID"]
        normalized_email = (
            raw_email.strip().lower()
            if isinstance(raw_email, str) and raw_email.strip()
            else None
        )
        profile_documents.append(
            {
                "Salesman_Key": fields["Salesman_Key"],
                "Distributor_Code": fields["Distributor_Code"],
                "Distributor_Name": fields["Distributor_Name"],
                "Salesman_Code": fields["Salesman_Code"],
                "Salesman_Name": fields["Salesman_Name"],
                "Email_ID": fields["Email_ID"],
                "Normalized_Email": normalized_email,
            }
        )
        performance_documents.append({**fields, "Sync_ID": sync_id})
    return profile_documents, performance_documents


def _validate_anil_write_target(collection_name: str, document_id: str) -> None:
    if (collection_name, document_id) not in ANIL_ALLOWED_WRITE_TARGETS:
        raise SyncError(
            f"Refusing Anil-only write outside the approved targets: "
            f"{collection_name}/{document_id}"
        )


def prepare_anil_payloads(
    snapshot: Snapshot, sync_id: str
) -> tuple[dict[str, Any], dict[str, Any]]:
    matching_records = [
        record
        for record in snapshot.records
        if record.fields.get("Salesman_Key") == ANIL_SALESMAN_KEY
    ]
    if len(matching_records) != 1:
        raise WorkbookValidationError(
            f"Expected exactly one {ANIL_SALESMAN_KEY} record; found "
            f"{len(matching_records)}."
        )

    record = matching_records[0]
    if record.excel_row != ANIL_EXCEL_ROW:
        raise WorkbookValidationError(
            f"{ANIL_SALESMAN_KEY} must be on Excel row {ANIL_EXCEL_ROW}; "
            f"found row {record.excel_row}."
        )

    fields = record.fields.copy()
    expected_values = {
        "Salesman_Key": ANIL_SALESMAN_KEY,
        "Distributor_Name": "Vani Medical Agencies, Mysore",
        "Email_ID": ANIL_EXPECTED_EMAIL,
    }
    mismatches = [
        f"{name}: expected {expected!r}, got {fields.get(name)!r}"
        for name, expected in expected_values.items()
        if fields.get(name) != expected
    ]
    numeric_identity = {
        "Distributor_Code": 22562,
        "Salesman_Code": 1489,
    }
    for name, expected in numeric_identity.items():
        value = fields.get(name)
        if (
            isinstance(value, bool)
            or not isinstance(value, Real)
            or float(value) != expected
        ):
            mismatches.append(f"{name}: expected {expected}, got {value!r}")

    name = fields.get("Salesman_Name")
    if not isinstance(name, str) or name.strip() != ANIL_EXPECTED_NAME:
        mismatches.append(
            f"Salesman_Name: expected trimmed value {ANIL_EXPECTED_NAME!r}, got {name!r}"
        )
    if mismatches:
        raise WorkbookValidationError(
            "Anil source identity validation failed: " + "; ".join(mismatches)
        )

    invalid_numeric = [
        field_name
        for field_name in NUMERIC_FIELDS
        if fields.get(field_name) is not None
        and (
            isinstance(fields[field_name], bool)
            or not isinstance(fields[field_name], Real)
            or not math.isfinite(float(fields[field_name]))
        )
    ]
    missing_performance = set(record.formula_cache_missing)
    missing_performance.update(
        field_name for field_name in NEW_UOB_FIELDS if fields.get(field_name) is None
    )
    if invalid_numeric:
        raise WorkbookValidationError(
            "Anil performance values are invalid in: "
            + ", ".join(sorted(invalid_numeric))
        )
    if missing_performance:
        raise WorkbookValidationError(
            "Anil-only sync blocked; required formula-derived performance values "
            "are missing cached values for: "
            + ", ".join(sorted(missing_performance))
            + ". Provide a source workbook with valid cached formula values, then "
            "rerun the dry run. This operation will not recalculate or modify the "
            "workbook."
        )

    fields["Salesman_Name"] = ANIL_EXPECTED_NAME
    one_record_snapshot = Snapshot(
        records=[
            SnapshotRecord(
                excel_row=record.excel_row,
                fields=fields,
                formula_cache_missing=record.formula_cache_missing,
            )
        ]
    )
    profile_documents, performance_documents = build_fire_store_payloads(
        one_record_snapshot, sync_id
    )
    if len(profile_documents) != 1 or len(performance_documents) != 1:
        raise SyncError("Anil-only payload generation returned an unexpected record count.")

    profile_document = profile_documents[0]
    performance_document = performance_documents[0]
    _validate_anil_write_target("salesmen", profile_document["Salesman_Key"])
    _validate_anil_write_target(
        "daily_performance", performance_document["Salesman_Key"]
    )
    return profile_document, performance_document


def print_anil_dry_run(
    profile_document: dict[str, Any], performance_document: dict[str, Any]
) -> None:
    proposed = {
        f"salesmen/{ANIL_SALESMAN_KEY}": profile_document,
        f"daily_performance/{ANIL_SALESMAN_KEY}": {
            **performance_document,
            "Last_Updated": "<Firestore server timestamp on commit>",
        },
    }
    print("ANIL-ONLY DRY RUN - no Firebase writes")
    print(json.dumps(proposed, indent=2, ensure_ascii=False, default=str))


def upload_anil_documents(
    config: dict[str, Any],
    config_path: Path,
    profile_document: dict[str, Any],
    performance_document: dict[str, Any],
    logger: logging.Logger,
) -> None:
    project_id, credential_mode, credential_path = validate_upload_configuration(
        config, config_path
    )
    collections = config["collections"]
    if (
        collections.get("salesmen") != "salesmen"
        or collections.get("daily_performance") != "daily_performance"
    ):
        raise SyncError(
            "Anil-only sync requires the approved salesmen and daily_performance collections."
        )
    _validate_anil_write_target("salesmen", profile_document.get("Salesman_Key"))
    _validate_anil_write_target(
        "daily_performance", performance_document.get("Salesman_Key")
    )

    try:
        import firebase_admin
        from firebase_admin import credentials, firestore
    except ImportError as exc:
        raise SyncError(
            "firebase-admin is not installed. Install dependencies from requirements-sync.txt."
        ) from exc

    try:
        if credential_mode == "adc":
            try:
                import google.auth
            except ImportError as exc:
                raise SyncError(
                    "google-auth is not installed. Install dependencies from requirements-sync.txt."
                ) from exc
            firebase_credential, _ = google.auth.default(
                scopes=["https://www.googleapis.com/auth/cloud-platform"]
            )
        else:
            firebase_credential = credentials.Certificate(str(credential_path))

        app = firebase_admin.initialize_app(
            firebase_credential,
            {"projectId": project_id},
            name=f"apdpl-anil-sync-{uuid.uuid4().hex}",
        )
        db = firestore.client(app=app)
    except Exception as exc:
        raise SyncError(
            f"Firebase initialization failed: {type(exc).__name__}: {exc}"
        ) from exc

    profile_ref = db.collection("salesmen").document(ANIL_SALESMAN_KEY)
    performance_ref = db.collection("daily_performance").document(ANIL_SALESMAN_KEY)
    _validate_anil_write_target("salesmen", profile_ref.id)
    _validate_anil_write_target("daily_performance", performance_ref.id)
    server_timestamp = firestore.SERVER_TIMESTAMP
    transaction = db.transaction(max_attempts=5)

    @firestore.transactional
    def commit_anil_only(txn: Any) -> None:
        existing_profile = profile_ref.get(transaction=txn)
        profile = profile_document.copy()
        if not existing_profile.exists:
            profile["Role"] = "Salesman"
            profile["Account_Status"] = "Unmapped"

        _validate_anil_write_target("salesmen", profile_ref.id)
        txn.set(profile_ref, profile, merge=True)
        _validate_anil_write_target("daily_performance", performance_ref.id)
        txn.set(
            performance_ref,
            {**performance_document, "Last_Updated": server_timestamp},
        )

    try:
        commit_anil_only(transaction)
    except Exception as exc:
        message = f"Anil-only Firestore commit failed: {type(exc).__name__}: {exc}"
        logger.exception(message)
        raise SyncError(message) from exc

    logger.info(
        "Anil-only Firestore transaction committed: %s and %s",
        profile_ref.path,
        performance_ref.path,
    )


def _history_document(
    sync_id: str,
    status: str,
    snapshot: Snapshot,
    uploaded: int,
    error_details: list[str],
    server_timestamp: Any,
    now_ist: datetime,
) -> dict[str, Any]:
    return {
        "Sync_ID": sync_id,
        "Last_Sync_Date": server_timestamp,
        "Last_Sync_Time": now_ist.strftime("%H:%M:%S %Z"),
        "Sync_Status": status,
        "Total_Excel_Records": snapshot.total_excel_records,
        "Total_Valid_Records": len(snapshot.records),
        "Total_Uploaded": uploaded,
        "Total_Skipped": len(snapshot.skipped),
        "Error_Details": error_details,
    }


def upload_snapshot(
    config: dict[str, Any],
    config_path: Path,
    snapshot: Snapshot,
    sync_id: str,
    logger: logging.Logger,
) -> int:
    project_id, credential_mode, credential_path = validate_upload_configuration(config, config_path)
    try:
        import firebase_admin
        from firebase_admin import credentials, firestore
    except ImportError as exc:
        raise SyncError(
            "firebase-admin is not installed. Install dependencies from requirements-sync.txt."
        ) from exc

    try:
        if credential_mode == "adc":
            try:
                import google.auth
            except ImportError as exc:
                raise SyncError(
                    "google-auth is not installed. Install dependencies from requirements-sync.txt."
                ) from exc
            firebase_credential, _ = google.auth.default(
                scopes=["https://www.googleapis.com/auth/cloud-platform"]
            )
        else:
            firebase_credential = credentials.Certificate(str(credential_path))

        app = firebase_admin.initialize_app(
            firebase_credential,
            {"projectId": project_id},
            name=f"apdpl-sync-{sync_id}",
        )
        db = firestore.client(app=app)
    except Exception as exc:
        raise SyncError(f"Firebase initialization failed: {type(exc).__name__}: {exc}") from exc

    collection_names = config["collections"]
    salesmen_collection = db.collection(collection_names["salesmen"])
    performance_collection = db.collection(collection_names["daily_performance"])
    history_collection = db.collection(collection_names["sync_history"])
    profile_documents, performance_documents = build_fire_store_payloads(snapshot, sync_id)
    profile_refs = [
        salesmen_collection.document(doc["Salesman_Key"]) for doc in profile_documents
    ]
    performance_refs = [
        performance_collection.document(doc["Salesman_Key"])
        for doc in performance_documents
    ]
    history_ref = history_collection.document(sync_id)
    names = {doc.id for doc in performance_refs}
    error_details = [
        f"Skipped Excel row {row}: {reason} ({description})"
        for row, reason, description in snapshot.skipped
    ]
    now_ist = datetime.now(IST)
    server_timestamp = firestore.SERVER_TIMESTAMP

    transaction = db.transaction(max_attempts=5)

    @firestore.transactional
    def commit_atomically(txn: Any) -> int:
        # All reads happen before writes. Existing role/status fields are read and
        # preserved, while the full performance snapshot is replaced atomically.
        profile_snapshots = [ref.get(transaction=txn) for ref in profile_refs]
        existing_performance = list(
            txn.get(performance_collection.limit(MAX_TRANSACTION_WRITES + 1))
        )
        if len(existing_performance) > MAX_TRANSACTION_WRITES:
            raise FirestoreCommitLimitError(
                "More than 500 current performance documents exist; refusing an unsafe commit."
            )
        stale_refs = [
            doc.reference for doc in existing_performance if doc.id not in names
        ]
        write_count = (
            len(profile_refs)
            + len(performance_refs)
            + len(stale_refs)
            + 1
        )
        if write_count > MAX_TRANSACTION_WRITES:
            raise FirestoreCommitLimitError(
                f"Atomic snapshot requires {write_count} writes; Firestore limit is "
                f"{MAX_TRANSACTION_WRITES}. Previous snapshot is unchanged."
            )

        for ref, doc, existing in zip(profile_refs, profile_documents, profile_snapshots):
            profile = doc.copy()
            if not existing.exists:
                # This is profile metadata only; no Firebase Authentication account
                # is created. Blank email records are explicitly left unmapped.
                profile["Role"] = "Salesman"
                profile["Account_Status"] = "Unmapped"
            txn.set(ref, profile, merge=True)

        for ref, doc in zip(performance_refs, performance_documents):
            txn.set(ref, {**doc, "Last_Updated": server_timestamp})
        for ref in stale_refs:
            txn.delete(ref)

        history = _history_document(
            sync_id,
            "Success",
            snapshot,
            len(performance_documents),
            error_details,
            server_timestamp,
            now_ist,
        )
        txn.set(history_ref, history)
        return len(performance_documents)

    try:
        uploaded = commit_atomically(transaction)
    except Exception as exc:
        message = f"Firestore commit failed: {type(exc).__name__}: {exc}"
        logger.exception(message)
        failed_history = _history_document(
            sync_id,
            "Failed",
            snapshot,
            0,
            error_details + [message],
            server_timestamp,
            now_ist,
        )
        try:
            history_ref.set(failed_history)
        except Exception:
            logger.exception("Could not write failure status to sync_history.")
        raise SyncError(message) from exc

    logger.info("Firestore transaction committed atomically: uploaded=%s", uploaded)
    return uploaded


def parse_args(argv: Iterable[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Validate or synchronize the APDPL Salesman Snapshot."
    )
    parser.add_argument(
        "--config",
        type=Path,
        default=DEFAULT_CONFIG,
        help="JSON config path; use a private file outside this project for uploads.",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Read and validate the workbook without connecting to or writing to Firebase.",
    )
    parser.add_argument(
        "--anil-only",
        action="store_true",
        help="Prepare or synchronize only Anil Kumar's approved profile and performance documents.",
    )
    parser.add_argument(
        "--apply-anil-only",
        action="store_true",
        help="Apply the Anil-only sync; requires --anil-only and must not be combined with --dry-run.",
    )
    return parser.parse_args(argv)


def main(argv: Iterable[str] | None = None) -> int:
    args = parse_args(argv)
    logger = configure_logging(include_file=not args.anil_only)
    started = datetime.now(IST)
    sync_id = uuid.uuid4().hex
    config_path = args.config.expanduser().resolve()
    logger.info("Synchronization started: sync_id=%s dry_run=%s", sync_id, args.dry_run)
    logger.info("Configuration file: %s", config_path)

    snapshot: Snapshot | None = None
    try:
        if args.apply_anil_only and not args.anil_only:
            raise SyncError("--apply-anil-only requires --anil-only.")
        if args.anil_only and args.dry_run == args.apply_anil_only:
            raise SyncError(
                "Choose exactly one of --dry-run or --apply-anil-only with --anil-only."
            )

        config = load_config(config_path)
        workbook_path = Path(config["workbook_path"]).expanduser()
        worksheet_name = str(config["worksheet_name"])
        logger.info("Workbook path: %s", workbook_path)
        snapshot = read_snapshot(workbook_path, worksheet_name, logger)

        if args.anil_only:
            profile_document, performance_document = prepare_anil_payloads(
                snapshot, sync_id
            )
            if args.dry_run:
                print_anil_dry_run(profile_document, performance_document)
                logger.info("Anil-only dry run completed; Firebase was not initialized.")
                return 0

            if config_path == DEFAULT_CONFIG.resolve():
                raise SyncError(
                    "The example configuration cannot be used for uploads. Create a private "
                    "configuration outside the project and pass it with --config."
                )
            upload_anil_documents(
                config,
                config_path,
                profile_document,
                performance_document,
                logger,
            )
            print("Anil-only upload completed: 2 approved documents.")
            return 0

        print_report(snapshot, sync_id, workbook_path, worksheet_name, logger, args.dry_run)

        if args.dry_run:
            logger.info("Dry run completed; Firebase was not initialized or contacted.")
            return 0

        if config_path == DEFAULT_CONFIG.resolve():
            raise SyncError(
                "The example configuration cannot be used for uploads. Create a private "
                "configuration outside the project and pass it with --config."
            )

        uploaded = upload_snapshot(config, config_path, snapshot, sync_id, logger)
        print(f"Uploaded records: {uploaded}")
        return 0
    except Exception as exc:
        logger.error("Synchronization failed: %s: %s", type(exc).__name__, exc)
        print(f"Synchronization failed: {type(exc).__name__}: {exc}", file=sys.stderr)
        return 1
    finally:
        ended = datetime.now(IST)
        logger.info(
            "Synchronization ended: sync_id=%s duration_seconds=%.2f",
            sync_id,
            (ended - started).total_seconds(),
        )


if __name__ == "__main__":
    raise SystemExit(main())
