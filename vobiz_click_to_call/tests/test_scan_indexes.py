import sqlite3
from unittest import TestCase
from unittest.mock import MagicMock, patch

import frappe
from vobiz_click_to_call.services import cancellation, cdr, scan_indexes as scans


class ScanTests(TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        self.db.create_function("IF", 3, lambda flag, yes, no: yes if flag else no, deterministic=True)
        flags = ", ".join(f"{key} int AS (IF({expr},1,0)) VIRTUAL" for key, expr in scans.COLUMNS.items())
        ids = ", ".join(f"{field} text" for field in scans.PROVIDER_IDS)
        self.db.execute(f"""CREATE TABLE `tabVobiz Call Log` (name text primary key, status text,
            cdr_sync_status text, creation int, cdr_synced_at int, response_json text, {ids}, {flags})""")
        for key, columns in scans.INDEXES.items():
            self.db.execute(f"CREATE INDEX {key} ON `tabVobiz Call Log` ({', '.join(columns)})")

    def sql(self, query, args, as_dict):
        for key in scans.INDEXES:
            query = query.replace(f"FORCE INDEX ({key})", f"INDEXED BY {key}")
        cursor = self.db.execute(query.replace("%s", "?"), args)
        return [frappe._dict(zip([c[0] for c in cursor.description], row)) for row in cursor]

    def test_terminal_and_id_rules_and_automatic_state_changes(self):
        self.assertEqual(scans.TERMINAL, cdr.TERMINAL_STATUSES)
        self.assertEqual(set(scans.TERMINAL), cancellation.TERMINAL)
        self.assertEqual(scans.PROVIDER_IDS, cdr.CDR_PROVIDER_ID_FIELDS)
        for n, field in enumerate(scans.PROVIDER_IDS):
            self.db.execute(f"""INSERT INTO `tabVobiz Call Log`
                (name, status, cdr_sync_status, creation, cdr_synced_at, {field})
                VALUES (?, 'Completed', ?, ?, ?, 'provider')""",
                (str(n), [None, "", "Failed", "Not Synced", "Not Found"][n], n, n))
        self.db.executemany("""INSERT INTO `tabVobiz Call Log`
            (name, status, cdr_sync_status, creation, call_uuid) VALUES (?,?,?,?,?)""", [
            ("open", None, None, 1, "provider"), ("ring", "Ringing", "", 1, None),
            ("empty", "Busy", "Failed", 1, ""), ("missing", "Failed", "", 1, None),
            ("done", "Completed", "Synced", 1, "id"), ("new", "Cancelled", "", 10, "id"),
        ])
        with patch.object(frappe, "db", self):
            recent, backlog = scans.cdr_candidates(10, 6)
            self.assertEqual([r.name for r in recent], ["4", "3", "2"])
            self.assertEqual([r.name for r in backlog], list("01234"))
            self.assertEqual([r.name for r in scans.open_calls("")], ["open", "ring"])
            self.assertEqual([r.name for r in scans.open_calls("open")], ["ring"])
            self.db.execute("UPDATE `tabVobiz Call Log` SET status='Busy' WHERE name='open'")
            self.assertEqual([r.name for r in scans.open_calls("")], ["ring"])
            self.assertEqual(scans.cdr_candidates(10, 6)[1][0].name, "open")

    def test_schema_review_rejects_text_boolean(self):
        with self.assertRaises(ValueError):
            scans.review("false")

    def test_uninstalled_path_does_not_use_partial_index(self):
        with patch.object(frappe, "local", frappe._dict(db=frappe._dict(db_type="mariadb"))), patch.object(
            scans, "_installed", return_value={"idx_vctc_recent_v1": scans.INDEXES["idx_vctc_recent_v1"]}
        ):
            self.assertFalse(scans.ready("idx_vctc_recent_v1", "idx_vctc_backlog_v1"))

    def test_conflicting_or_ignored_index_is_unusable(self):
        key = "idx_vctc_cancel_v1"
        rows = [frappe._dict(INDEX_NAME=key, INDEX_TYPE="BTREE", COLUMN_NAME=field,
                             EXTRA="VIRTUAL GENERATED", COLUMN_COMMENT="vctc scan " + field)
                for field in scans.INDEXES[key]]
        with patch.object(frappe, "db", MagicMock()) as db:
            db.sql.return_value = rows
            self.assertEqual(scans._installed()[key], scans.INDEXES[key])
            for change in ({"IGNORED": "YES"}, {"COLUMN_COMMENT": ""}, {"EXTRA": ""}):
                db.sql.return_value = [frappe._dict(rows[0], **change), rows[1]]
                self.assertNotEqual(scans._installed()[key], scans.INDEXES[key])
