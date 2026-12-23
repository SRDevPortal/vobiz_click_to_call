"""Dispatch only explicitly marked external mirrors. Native calls need no plugin."""
import frappe


def external(row):
    source = str(row.get("source_app") or "")
    key = str(row.get("call_key") or "")
    return bool(source.endswith("_hub") and key.startswith((source + ":", source.removesuffix("_call_hub") + "_hub:")))


def dispatch(row, action, **kwargs):
    handlers = frappe.get_hooks("vobiz_external_providers", {}).get(row.source_app, [])
    if len(handlers) != 1:
        frappe.throw("External call provider is unavailable")
    return frappe.get_attr(handlers[0])(action, row.name, **kwargs)
