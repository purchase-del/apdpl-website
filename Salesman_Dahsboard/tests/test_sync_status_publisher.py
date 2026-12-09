import datetime as dt
import json
import tempfile
import unittest
from pathlib import Path

from sync_status_publisher import (
    IST,
    SyncStatusPublishError,
    build_public_status,
    select_latest_successful_record,
    _status_timestamp,
    write_status_files,
)


class SyncStatusPublisherTests(unittest.TestCase):
    def test_parses_timezone_aware_status_timestamp(self) -> None:
        self.assertEqual(
            _status_timestamp(
                '{"completed_at":"2026-12-08T03:00:30+05:30",'
                '"status":"Successful","timezone":"Asia/Kolkata"}'
            ),
            dt.datetime(2026, 12, 8, 3, 0, 30, tzinfo=IST),
        )

    def test_rejects_status_timestamp_without_timezone(self) -> None:
        with self.assertRaises(SyncStatusPublishError):
            _status_timestamp('{"completed_at":"2026-12-08T03:00:30"}')

    def test_selects_latest_success_after_a_newer_failure(self) -> None:
        latest_success = {
            "Sync_Status": "Success",
            "Last_Sync_Date": dt.datetime(2026, 12, 4, 21, 30, tzinfo=dt.timezone.utc),
            "Sync_ID": "private-id",
            "Error_Details": ["must not be published"],
        }
        records = [
            {
                "Sync_Status": "Failed",
                "Last_Sync_Date": dt.datetime(2026, 12, 5, 22, 0, tzinfo=dt.timezone.utc),
            },
            latest_success,
        ]

        self.assertIs(select_latest_successful_record(records), latest_success)

    def test_ignores_success_records_with_invalid_timestamps(self) -> None:
        records = [
            {"Sync_Status": "Success", "Last_Sync_Date": "2026-12-05T18:00:00+05:30"},
            {
                "Sync_Status": "Success",
                "Last_Sync_Date": dt.datetime(2026, 12, 5, 18, 0),
            },
        ]

        self.assertIsNone(select_latest_successful_record(records))
        self.assertIsNone(select_latest_successful_record([]))

    def test_public_payload_contains_only_success_and_ist_timestamp(self) -> None:
        payload = build_public_status(
            {
                "Sync_Status": "Success",
                "Last_Sync_Date": dt.datetime(
                    2026, 12, 5, 12, 41, 18, 984000, tzinfo=dt.timezone.utc
                ),
                "Sync_ID": "private-id",
                "Total_Uploaded": 25,
                "Error_Details": ["private detail"],
            }
        )

        self.assertEqual(
            payload,
            {
                "status": "Successful",
                "completed_at": "2026-12-05T18:11:18+05:30",
                "timezone": "Asia/Kolkata",
            },
        )
        self.assertEqual(set(payload), {"status", "completed_at", "timezone"})

    def test_rejects_non_successful_records(self) -> None:
        with self.assertRaises(SyncStatusPublishError):
            build_public_status(
                {
                    "Sync_Status": "Failed",
                    "Last_Sync_Date": dt.datetime.now(IST),
                }
            )

    def test_writes_identical_sanitized_json_to_each_copy(self) -> None:
        payload = {
            "status": "Successful",
            "completed_at": "2026-12-05T18:11:18+05:30",
            "timezone": "Asia/Kolkata",
        }
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            paths = tuple(root / name for name in ("app.json", "site.json", "docs.json"))
            for path in paths:
                path.parent.mkdir(parents=True, exist_ok=True)

            changed = write_status_files(payload, paths)

            self.assertEqual(changed, paths)
            contents = [json.loads(path.read_text(encoding="utf-8")) for path in paths]
            self.assertEqual(contents, [payload, payload, payload])
            self.assertEqual(write_status_files(payload, paths), ())


if __name__ == "__main__":
    unittest.main()
