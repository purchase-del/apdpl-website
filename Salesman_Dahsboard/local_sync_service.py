#!/usr/bin/env python3
"""Local-only HTTP service for safely exporting the APDPL Excel snapshot."""

from __future__ import annotations

import json
import logging
import mimetypes
import os
import tempfile
import threading
from collections import Counter
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

from sync_excel_to_firebase import (
    EXCEL_HEADERS,
    SyncError,
    WorkbookValidationError,
    read_snapshot,
)


SERVICE_DIR = Path(__file__).resolve().parent
PROJECT_DIR = SERVICE_DIR.parent
WORKBOOK_PATH = Path(r"E:\Salesman_Dashboard\02_Reports\Unit Daily Report.xlsm")
WORKSHEET_NAME = "Salesman Snapshot"
JSON_PATH = SERVICE_DIR / "data" / "private" / "sample-performance.json"
STATUS_PATH = SERVICE_DIR / "logs" / "manual-sync-status.json"
PORT = 8766
IST = timezone(timedelta(hours=5, minutes=30), name="IST")

SYNC_LOCK = threading.Lock()
LOGGER = logging.getLogger("apdpl_local_excel_export")
LOGGER.addHandler(logging.NullHandler())
LOGGER.propagate = False

STATIC_FILES = {
    "/Salesman_Dahsboard/dashboard-entry.html": SERVICE_DIR / "dashboard-entry.html",
    "/Salesman_Dahsboard/admin-dashboard.html": SERVICE_DIR / "admin-dashboard.html",
    "/Salesman_Dahsboard/salesman-dashboard.html": SERVICE_DIR / "salesman-dashboard.html",
    "/Salesman_Dahsboard/css/admin-dashboard.css": SERVICE_DIR / "css" / "admin-dashboard.css",
    "/Salesman_Dahsboard/css/salesman-dashboard.css": SERVICE_DIR / "css" / "salesman-dashboard.css",
    "/Salesman_Dahsboard/js/admin-dashboard.js": SERVICE_DIR / "js" / "admin-dashboard.js",
    "/Salesman_Dahsboard/js/salesman-dashboard.js": SERVICE_DIR / "js" / "salesman-dashboard.js",
    "/Salesman_Dahsboard/js/dashboard-entry.js": SERVICE_DIR / "js" / "dashboard-entry.js",
    "/Salesman_Dahsboard/js/firebase.js": SERVICE_DIR / "js" / "firebase.js",
    "/Salesman_Dahsboard/js/performance-data.js": SERVICE_DIR / "js" / "performance-data.js",
    "/Salesman_Dahsboard/js/html-escape.mjs": SERVICE_DIR / "js" / "html-escape.mjs",
    "/Salesman_Dahsboard/data/sample-performance.json": JSON_PATH,
    "/site/assets/aushad-logo.png": PROJECT_DIR / "site" / "assets" / "aushad-logo.png",
}


def _timestamp() -> str:
    return datetime.now(IST).isoformat(timespec="seconds")


def _json_bytes(value: object) -> bytes:
    return (json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False) + "\n").encode("utf-8")


def _atomic_write_json(path: Path, value: object) -> None:
    """Write a complete JSON document beside its target, then atomically replace it."""
    encoded = _json_bytes(value)
    path.parent.mkdir(parents=True, exist_ok=True)
    temp_name: str | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="wb", dir=path.parent, prefix=f".{path.name}.", suffix=".tmp", delete=False
        ) as temp_file:
            temp_name = temp_file.name
            temp_file.write(encoded)
            temp_file.flush()
            os.fsync(temp_file.fileno())
        os.replace(temp_name, path)
        temp_name = None
    finally:
        if temp_name is not None:
            try:
                os.unlink(temp_name)
            except OSError:
                pass


def _read_status() -> dict[str, object]:
    default: dict[str, object] = {
        "status": "idle",
        "timestamp": None,
        "last_success_timestamp": None,
        "updated_record_count": 0,
        "skipped_record_count": 0,
        "warnings": [],
        "errors": [],
    }
    try:
        with STATUS_PATH.open("r", encoding="utf-8") as status_file:
            saved = json.load(status_file)
    except (OSError, json.JSONDecodeError):
        return default
    if not isinstance(saved, dict):
        return default

    # Expose only known, non-sensitive status fields through the API.
    if saved.get("status") in {"idle", "running", "success", "failed"}:
        default["status"] = saved["status"]
    for key in ("timestamp", "last_success_timestamp"):
        if saved.get(key) is None or isinstance(saved.get(key), str):
            default[key] = saved.get(key)
    for key in ("updated_record_count", "skipped_record_count"):
        value = saved.get(key)
        if isinstance(value, int) and not isinstance(value, bool) and value >= 0:
            default[key] = value
    for list_key in ("warnings", "errors"):
        value = saved.get(list_key)
        if isinstance(value, list):
            default[list_key] = [item for item in value if isinstance(item, str)][:20]
    return default


def _write_status(status: dict[str, object]) -> None:
    _atomic_write_json(STATUS_PATH, status)


def _skip_warnings(snapshot: object) -> list[str]:
    reasons = Counter()
    for _, reason, _ in snapshot.skipped:
        if reason == "aggregate_row":
            label = "Aggregate rows"
        elif reason in {"missing_salesman_key", "invalid_salesman_key_type"}:
            label = "Rows with missing or invalid identifiers"
        elif reason == "invalid_salesman_name_type":
            label = "Rows with invalid names"
        elif reason.startswith("invalid_numeric:"):
            label = "Rows with invalid numeric values"
        else:
            label = "Other validation failures"
        reasons[label] += 1
    return [f"{count} {label.lower()} skipped." for label, count in sorted(reasons.items())]


def _public_error(error: Exception) -> str:
    """Return a useful error without names, keys, emails, codes, or local paths."""
    message = str(error).casefold()
    if isinstance(error, WorkbookValidationError):
        if "duplicate" in message:
            return "Sync failed: duplicate salesman identifiers were found. The previous JSON was kept."
        return "Sync failed: workbook structure or record validation failed. The previous JSON was kept."
    if isinstance(error, SyncError):
        if "missing or inaccessible" in message or "could not read workbook" in message:
            return "Sync failed: the Excel workbook is unavailable, locked, or unreadable. The previous JSON was kept."
        if "worksheet" in message or "header mismatch" in message:
            return "Sync failed: the worksheet or its A:U headers do not match the expected layout. The previous JSON was kept."
        return "Sync failed: workbook validation could not complete. The previous JSON was kept."
    if isinstance(error, (OSError, PermissionError)):
        return "Sync failed: a local file could not be read or replaced. The previous JSON was kept."
    return "Sync failed: an internal export error occurred. The previous JSON was kept."


def _base_status(status: str, timestamp: str) -> dict[str, object]:
    previous = _read_status()
    return {
        "status": status,
        "timestamp": timestamp,
        "last_success_timestamp": previous.get("last_success_timestamp"),
        "updated_record_count": 0,
        "skipped_record_count": 0,
        "warnings": [],
        "errors": [],
    }


def _perform_export() -> dict[str, object]:
    """Read/validate through read_snapshot() and replace only the local JSON file."""
    snapshot = read_snapshot(WORKBOOK_PATH, WORKSHEET_NAME, LOGGER)
    if not snapshot.records:
        raise WorkbookValidationError("No eligible salesman records were found.")

    records = []
    for record in snapshot.records:
        if list(record.fields) != EXCEL_HEADERS:
            raise WorkbookValidationError("Record fields differ from the confirmed A:U schema.")
        records.append(record.fields)

    document = {
        "source_workbook": WORKBOOK_PATH.name,
        "worksheet": WORKSHEET_NAME,
        "record_count": len(records),
        "records": records,
    }
    # Serialization happens before any replacement; NaN or unsupported cell types fail safely.
    _atomic_write_json(JSON_PATH, document)

    finished = _timestamp()
    result = _base_status("success", finished)
    result.update(
        {
            "last_success_timestamp": finished,
            "updated_record_count": len(records),
            "skipped_record_count": len(snapshot.skipped),
            "warnings": _skip_warnings(snapshot),
        }
    )
    return result


def _is_allowed_host(host_header: str, port: int) -> bool:
    allowed = {f"127.0.0.1:{port}", f"localhost:{port}"}
    return host_header.strip().lower() in allowed


def _is_same_origin_request(handler: BaseHTTPRequestHandler) -> bool:
    host = handler.headers.get("Host", "").strip().lower()
    port = handler.server.server_port
    if not _is_allowed_host(host, port):
        return False
    origin = handler.headers.get("Origin")
    if not origin:
        return False
    try:
        parsed = urlsplit(origin)
        origin_port = parsed.port
    except ValueError:
        return False
    if parsed.scheme != "http" or parsed.path or parsed.query or parsed.fragment or parsed.username or parsed.password:
        return False
    if origin_port != port or parsed.hostname not in {"127.0.0.1", "localhost"}:
        return False
    if f"{parsed.hostname}:{origin_port}" != host:
        return False
    fetch_site = handler.headers.get("Sec-Fetch-Site")
    return fetch_site is None or fetch_site == "same-origin"


class LocalSyncHandler(BaseHTTPRequestHandler):
    server_version = "APDPLLocalSync/1"
    sys_version = ""

    def log_message(self, _format: str, *_args: object) -> None:
        # Do not write request paths, query selections, or values to console logs.
        return

    def _send_json(self, status_code: int, value: object) -> None:
        body = _json_bytes(value)
        self.send_response(status_code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(body)

    def _send_plain_error(self, status_code: int, message: str) -> None:
        self._send_json(status_code, {"status": "failed", "errors": [message]})

    def do_GET(self) -> None:  # noqa: N802
        path = urlsplit(self.path).path
        if not _is_allowed_host(self.headers.get("Host", ""), self.server.server_port):
            self._send_plain_error(403, "Localhost access only.")
            return
        if path == "/":
            self.send_response(302)
            self.send_header("Location", "/Salesman_Dahsboard/admin-dashboard.html")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            return
        if path == "/api/status":
            origin = self.headers.get("Origin")
            if origin and not _is_same_origin_request(self):
                self._send_plain_error(403, "Cross-origin requests are not allowed.")
                return
            self._send_json(200, _read_status())
            return
        file_path = STATIC_FILES.get(path)
        if file_path is None or not file_path.is_file():
            self._send_plain_error(404, "Resource not found.")
            return
        try:
            content = file_path.read_bytes()
        except OSError:
            self._send_plain_error(404, "Resource not found.")
            return
        content_type = mimetypes.guess_type(file_path.name)[0] or "application/octet-stream"
        if content_type.startswith("text/") or content_type in {"application/javascript", "application/json"}:
            content_type += "; charset=utf-8"
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(content)

    def do_POST(self) -> None:  # noqa: N802
        request_target = urlsplit(self.path)
        if request_target.path != "/api/sync" or request_target.query or request_target.fragment:
            self._send_plain_error(404, "Resource not found.")
            return
        if not _is_same_origin_request(self):
            self._send_plain_error(403, "Localhost same-origin request required.")
            return
        if self.headers.get("Transfer-Encoding"):
            self._send_plain_error(400, "Request bodies are not accepted.")
            return
        try:
            content_length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self._send_plain_error(400, "Invalid request length.")
            return
        if content_length != 0:
            self._send_plain_error(400, "Request bodies are not accepted.")
            return
        if not SYNC_LOCK.acquire(blocking=False):
            current = _read_status()
            current["status"] = "running"
            current["errors"] = ["A sync is already in progress."]
            self._send_json(409, current)
            return

        try:
            started = _timestamp()
            running = _base_status("running", started)
            try:
                _write_status(running)
            except OSError:
                self._send_plain_error(500, "Could not record local sync status.")
                return
            try:
                result = _perform_export()
            except Exception as error:
                # Keep record values and local exception details out of logs and responses.
                LOGGER.error("Local JSON export failed (%s)", type(error).__name__)
                failed = _base_status("failed", _timestamp())
                failed["errors"] = [_public_error(error)]
                try:
                    _write_status(failed)
                except OSError:
                    pass
                status_code = 422 if isinstance(error, WorkbookValidationError) else 503
                self._send_json(status_code, failed)
            else:
                try:
                    _write_status(result)
                except OSError:
                    result["warnings"] = list(result["warnings"]) + [
                        "Data updated, but sync status could not be saved locally."
                    ]
                self._send_json(200, result)
        finally:
            SYNC_LOCK.release()


def create_server(port: int = PORT) -> ThreadingHTTPServer:
    """Create an IPv4 loopback-only server; port is injectable for local tests."""
    return ThreadingHTTPServer(("127.0.0.1", port), LocalSyncHandler)


def main() -> int:
    status = _read_status()
    if status.get("status") == "running":
        status.update(
            {
                "status": "failed",
                "timestamp": _timestamp(),
                "errors": ["The previous local sync ended before completion."],
            }
        )
        try:
            _write_status(status)
        except OSError:
            pass

    server = create_server()
    print(f"APDPL local dashboard and sync service: http://127.0.0.1:{server.server_port}/Salesman_Dahsboard/admin-dashboard.html")
    print("Listening only on 127.0.0.1. Press Ctrl+C to stop.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
