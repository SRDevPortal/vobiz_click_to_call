"""Support oldest-attempt-first CDR scans without sorting the entire call log."""
import frappe


def execute():
    if not frappe.db.table_exists("Vobiz Call Log"):
        return
    columns = set(frappe.db.get_table_columns("Vobiz Call Log"))
    if not {"cdr_synced_at", "creation"}.issubset(columns):
        return
    covered = frappe.db.sql("""
        SELECT INDEX_NAME FROM information_schema.STATISTICS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tabVobiz Call Log'
          AND INDEX_TYPE = 'BTREE' AND SEQ_IN_INDEX <= 2
        GROUP BY INDEX_NAME
        HAVING GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) = 'cdr_synced_at,creation'
    """)
    if not covered:
        frappe.db.sql("""
            ALTER TABLE `tabVobiz Call Log`
            ADD INDEX `idx_vobiz_cdr_backlog` (`cdr_synced_at`, `creation`),
            ALGORITHM=INPLACE, LOCK=NONE
        """)
