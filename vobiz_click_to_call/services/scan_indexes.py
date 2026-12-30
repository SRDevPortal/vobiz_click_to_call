"""Optional MariaDB worker indexes. Install only via bench execute, never on a request."""
import frappe

TABLE = "tabVobiz Call Log"
TERMINAL = ("Completed", "Failed", "Busy", "No Answer", "Cancelled", "Canceled")
PROVIDER_IDS = ("call_uuid", "recording_call_uuid", "request_uuid", "a_leg_uuid", "b_leg_uuid")
# Keep v1 immutable. Change the version if the eligibility rules ever change.
_TERMINAL_SQL = ", ".join("'" + status + "'" for status in TERMINAL)
_IDS = " OR ".join(f"`{column}` != ''" for column in PROVIDER_IDS)
COLUMNS = {
    "vctc_cdr_v1": (
        f"status IN ({_TERMINAL_SQL}) AND "
        "COALESCE(cdr_sync_status, '') IN ('', 'Not Synced', 'Not Found', 'Failed') "
        f"AND ({_IDS})"
    ),
    "vctc_open_v1": f"COALESCE(status, '') NOT IN ({_TERMINAL_SQL})",
}
INDEXES = {
    "idx_vctc_recent_v1": ("vctc_cdr_v1", "creation"),
    "idx_vctc_backlog_v1": ("vctc_cdr_v1", "cdr_synced_at", "creation"),
    "idx_vctc_cancel_v1": ("vctc_open_v1", "name"),
}


def _installed():
    # s.* includes IGNORED on MariaDB versions supporting invisible indexes.
    rows = frappe.db.sql("""SELECT s.*, c.EXTRA, c.COLUMN_COMMENT
        FROM information_schema.STATISTICS s
        JOIN information_schema.COLUMNS c USING (TABLE_SCHEMA, TABLE_NAME, COLUMN_NAME)
        WHERE s.TABLE_SCHEMA=DATABASE() AND s.TABLE_NAME=%s AND s.INDEX_NAME IN %s
        ORDER BY s.INDEX_NAME, s.SEQ_IN_INDEX""", (TABLE, tuple(INDEXES)), as_dict=True)
    found = {}
    for row in rows:
        field = row.COLUMN_NAME
        valid = (row.INDEX_TYPE == "BTREE" and row.get("IGNORED") != "YES"
                 and row.get("SUB_PART") is None)
        if field in COLUMNS:
            valid = valid and "VIRTUAL" in row.EXTRA and row.COLUMN_COMMENT == "vctc scan " + field
        # Retain conflicting names so the installer cannot try to recreate them.
        found.setdefault(row.INDEX_NAME, []).append(field if valid else None)
    return {name: tuple(cols) for name, cols in found.items()}


def ready(*names):
    if getattr(getattr(frappe.local, "db", None), "db_type", None) != "mariadb":
        return False
    found = _installed()
    return all(found.get(name) == INDEXES[name] for name in names)


def review(apply=False):
    """Inspect by default. Online DDL is explicit, resumable and fixed to this table."""
    if type(apply) is not bool or frappe.db.db_type != "mariadb":
        raise ValueError("Requires MariaDB and a boolean apply argument")
    found = _installed()
    columns = {r.Field: r for r in frappe.db.sql("SHOW FULL COLUMNS FROM `tabVobiz Call Log`", as_dict=True)}
    required = {"name", "status", "creation", "cdr_sync_status", "cdr_synced_at", *PROVIDER_IDS}
    if not required.issubset(columns):
        raise ValueError("Vobiz Call Log schema incomplete")
    for field in COLUMNS:
        if field in columns and (columns[field].Comment != "vctc scan " + field
                                 or "VIRTUAL" not in columns[field].Extra):
            raise ValueError("Unexpected column definition: " + field)
    for name, fields in INDEXES.items():
        if name in found and found[name] != fields:
            raise ValueError("Unexpected index definition: " + name)
    missing = [name for name in INDEXES if name not in found]
    if not apply or not missing:
        return {"missing": missing, "ready": not missing}

    # MariaDB requires a separate ALTER for each virtual column before indexing.
    for field, expression in COLUMNS.items():
        if field not in columns:
            frappe.db.sql(f"""ALTER TABLE `tabVobiz Call Log` WAIT 5
                ADD COLUMN `{field}` TINYINT AS (IF({expression},1,0)) VIRTUAL
                COMMENT 'vctc scan {field}', ALGORITHM=INPLACE, LOCK=NONE""")
    changes = ", ".join(f"ADD INDEX `{key}` ({', '.join(INDEXES[key])})" for key in missing)
    frappe.db.sql(f"ALTER TABLE `tabVobiz Call Log` WAIT 5 {changes}, ALGORITHM=INPLACE, LOCK=NONE")
    if not ready(*INDEXES):
        raise RuntimeError("Vobiz index verification failed")
    return {"added": missing, "ready": True}


def cdr_candidates(cutoff, limit):
    recent = frappe.db.sql("""SELECT name FROM `tabVobiz Call Log` FORCE INDEX (idx_vctc_recent_v1)
        WHERE vctc_cdr_v1=1 AND creation < %s ORDER BY creation DESC LIMIT %s""",
        (cutoff, max(1, limit // 2)), as_dict=True)
    backlog = frappe.db.sql("""SELECT name FROM `tabVobiz Call Log` FORCE INDEX (idx_vctc_backlog_v1)
        WHERE vctc_cdr_v1=1 AND creation < %s ORDER BY cdr_synced_at, creation LIMIT %s""",
        (cutoff, limit), as_dict=True)
    return recent, backlog


def open_calls(cursor):
    return frappe.db.sql("""SELECT name, status, response_json, call_uuid, a_leg_uuid, b_leg_uuid
        FROM `tabVobiz Call Log` FORCE INDEX (idx_vctc_cancel_v1)
        WHERE vctc_open_v1=1 AND name > %s ORDER BY name LIMIT 100""", (cursor,), as_dict=True)
