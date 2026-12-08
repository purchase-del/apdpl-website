import unittest

import sync_excel_to_firebase as sync


def anil_record(
    formula_cache_missing: tuple[str, ...] = (),
) -> sync.SnapshotRecord:
    fields = {header: 1 for header in sync.EXCEL_HEADERS}
    fields.update(
        {
            "Distributor_Code": 22562,
            "Distributor_Name": "Vani Medical Agencies, Mysore",
            "Salesman_Key": sync.ANIL_SALESMAN_KEY,
            "Salesman_Code": 1489,
            "Salesman_Name": "Anil Kumar ",
            "Email_ID": sync.ANIL_EXPECTED_EMAIL,
        }
    )
    return sync.SnapshotRecord(
        excel_row=sync.ANIL_EXCEL_ROW,
        fields=fields,
        formula_cache_missing=formula_cache_missing,
    )


class AnilOnlySyncTests(unittest.TestCase):
    def test_prepares_only_normalized_anil_payloads(self) -> None:
        record = anil_record()

        profile, performance = sync.prepare_anil_payloads(
            sync.Snapshot(records=[record]), "test-sync-id"
        )

        self.assertEqual(profile["Salesman_Key"], sync.ANIL_SALESMAN_KEY)
        self.assertEqual(profile["Salesman_Name"], "Anil Kumar")
        self.assertEqual(performance["Salesman_Name"], "Anil Kumar")
        self.assertEqual(performance["Sync_ID"], "test-sync-id")
        self.assertEqual(record.fields["Salesman_Name"], "Anil Kumar ")

    def test_rejects_missing_formula_cache_values(self) -> None:
        missing_fields = sync.NEW_UOB_FIELDS
        record = anil_record(formula_cache_missing=missing_fields)
        for field_name in missing_fields:
            record.fields[field_name] = None

        with self.assertRaisesRegex(
            sync.WorkbookValidationError,
            "New_UOB_Pharma.*New_UOB_Pl.*New_UOB_Zenvito",
        ):
            sync.prepare_anil_payloads(sync.Snapshot(records=[record]), "test-sync-id")

    def test_requires_exactly_one_matching_salesman_key(self) -> None:
        with self.assertRaisesRegex(sync.WorkbookValidationError, "found 0"):
            sync.prepare_anil_payloads(sync.Snapshot(), "test-sync-id")

        with self.assertRaisesRegex(sync.WorkbookValidationError, "found 2"):
            sync.prepare_anil_payloads(
                sync.Snapshot(records=[anil_record(), anil_record()]),
                "test-sync-id",
            )

    def test_rejects_any_write_outside_approved_targets(self) -> None:
        for collection_name, document_id in (
            ("salesmen", "22562_1488"),
            ("daily_performance", "22562_1488"),
            ("sync_history", sync.ANIL_SALESMAN_KEY),
        ):
            with self.subTest(collection=collection_name, document_id=document_id):
                with self.assertRaises(sync.SyncError):
                    sync._validate_anil_write_target(collection_name, document_id)


if __name__ == "__main__":
    unittest.main()
