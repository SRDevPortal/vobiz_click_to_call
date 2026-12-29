import json
from unittest import TestCase
from unittest.mock import patch

import frappe
from vobiz_ai.vobiz_ai.doctype.vobiz_call_log.vobiz_call_log import VobizCallLog
from vobiz_click_to_call.api import webhook
from vobiz_click_to_call.services import mapping_recovery as recovery


def document():
    doc = frappe._dict(name="CALL", raw_callbacks="[]", flags=frappe._dict())
    doc.get_doc_before_save = lambda: frappe._dict(raw_callbacks='[{"event":"previous"}]')
    return doc


class InlineCallbackTests(TestCase):
    def setUp(self):
        for obj, key, value in (
            (webhook, "get_settings", frappe._dict(store_raw_payloads=1)),
            (webhook, "save_doc_latest", None),
            (frappe, "enqueue", None),
            (frappe.utils, "now", "2026-12-28 16:00:00"),
        ):
            p = patch.object(obj, key, return_value=value)
            setattr(self, key, p.start())
            self.addCleanup(p.stop)

    def test_locked_snapshot_once_and_no_enqueue(self):
        doc = document()
        def save(doc, before):
            VobizCallLog.before_save(doc)
            VobizCallLog.before_save(doc)
            return doc
        self.save_doc_latest.side_effect = save
        webhook._save_callback(doc, {}, "ring", {"cmd":"ignore", "token":"ignore", "id":1})
        rows = json.loads(doc.raw_callbacks)
        self.assertEqual([r["event"] for r in rows], ["previous","ring"])
        self.assertEqual(rows[-1]["payload"], {"id":1})
        self.assertEqual(rows, json.loads(doc.raw_payload)["callbacks"])
        self.assertFalse(doc.flags)
        self.enqueue.assert_not_called()

    def test_timestamp_retry_appends_once_to_locked_replacement(self):
        from vobiz_click_to_call.services.call_log_update import save_doc_latest

        stale, latest = document(), document()
        stale.doctype = "Vobiz Call Log"
        stale.status = "Ringing"
        latest.status = "Completed"
        latest.set = lambda field, value: latest.update({field: value})
        def conflict(**kwargs):
            raise frappe.TimestampMismatchError
        stale.save = conflict
        latest.save = lambda **kwargs: VobizCallLog.before_save(latest)
        self.save_doc_latest.side_effect = save_doc_latest
        with patch.object(frappe, "get_doc", return_value=latest) as load:
            saved = webhook._save_callback(stale, {"status": "Queued"}, "ring", {"id": 1})
        load.assert_called_once_with("Vobiz Call Log", "CALL", for_update=True)
        self.assertEqual(saved.status, "Completed")
        self.assertEqual([r["event"] for r in json.loads(saved.raw_callbacks)], ["previous", "ring"])
        self.assertFalse(stale.flags)
        self.assertFalse(latest.flags)
        self.enqueue.assert_not_called()

    def test_unconsumed_flag_falls_back_after_commit(self):
        doc = document()
        latest = document()
        self.save_doc_latest.return_value = latest
        self.assertIs(webhook._save_callback(doc, {}, "ring", {"id":1}), latest)
        self.assertFalse(doc.flags)
        self.enqueue.assert_called_once()
        self.assertTrue(self.enqueue.call_args.kwargs["enqueue_after_commit"])

    def test_logging_disabled(self):
        self.get_settings.return_value.store_raw_payloads = 0
        doc = document()
        self.save_doc_latest.return_value = doc
        webhook._save_callback(doc, {}, "ring", {})
        self.assertFalse(doc.flags)
        self.enqueue.assert_not_called()

    def test_failed_save_cleans_up_and_propagates(self):
        self.save_doc_latest.side_effect = RuntimeError("write failed")
        doc = document()
        with self.assertRaises(RuntimeError):
            webhook._save_callback(doc, {}, "ring", {})
        self.assertFalse(doc.flags)
        self.enqueue.assert_not_called()

    def test_mapping_worker_handles_one_target_without_fanout(self):
        with patch.object(frappe, "get_all", return_value=["A"]), patch.object(recovery, "_recover_locked") as recover:
            recovery.recover_mapping("CALL")
            recover.assert_called_once_with("A", "CALL")
            self.enqueue.assert_not_called()

    def test_multiple_mappings_stay_isolated(self):
        with patch.object(frappe, "get_all", return_value=["A","B"]), patch.object(recovery, "_recover_locked") as recover:
            recovery.recover_mapping("CALL")
            recover.assert_not_called()
            self.assertEqual([c.kwargs["mapping_name"] for c in self.enqueue.call_args_list], ["A","B"])


class RecordingDurationTests(TestCase):
    def test_provider_precision_survives_retries(self):
        doc = document()
        for payload in (
            {"RecordingDurationMs": "31520", "RecordingDuration": "31"},
            {"RecordingDuration": "31"}, {}, {"RecordingDurationMs": "0"},
        ):
            webhook.apply_recording_duration(doc, payload)
            VobizCallLog.before_save(doc)
            self.assertEqual((doc.recording_duration, doc.recording_duration_ms), (32, 31520))

    def test_seconds_and_bad_ms(self):
        doc = document()
        webhook.apply_recording_duration(doc, {"recording_duration_ms": "nan", "recording_duration": "3700"})
        self.assertEqual((doc.recording_duration, doc.recording_duration_ms), (3700, 3700000))

    def test_partial_values(self):
        doc = document()
        doc.recording_duration = 12
        VobizCallLog.before_save(doc)
        self.assertEqual(doc.recording_duration_ms, 12000)
        doc.recording_duration = None
        doc.recording_duration_ms = 31520
        VobizCallLog.before_save(doc)
        self.assertEqual(doc.recording_duration, 32)

    def test_unrelated_save_preserves_historical_pair(self):
        doc = document()
        doc.recording_duration = doc.recording_duration_ms = 32
        VobizCallLog.before_save(doc)
        self.assertEqual(doc.recording_duration_ms, 32)

    def test_recording_callback_nested_payload(self):
        from inspect import unwrap
        doc = document()
        payload = {"response": {"RecordingDurationMs": "31520", "RecordingDuration": "31"}}
        with (
            patch.object(webhook, "_validate_callback", return_value=(doc, payload)),
            patch.object(webhook, "snapshot_doc", return_value={}),
            patch.object(frappe.utils, "now", return_value="2026-12-28 16:00:00"),
            patch.object(webhook, "_save_callback", return_value=doc),
            patch.object(webhook, "_plain_response"),
            patch.object(frappe, "db", frappe._dict(commit=lambda: None)),
        ):
            unwrap(webhook.recording_callback)()
        self.assertEqual((doc.recording_duration, doc.recording_duration_ms), (32, 31520))

    def test_transcription_text_required_for_disposition(self):
        doc = document()
        with (
            patch.object(webhook, "get_settings", return_value=frappe._dict(enable_ai_disposition=1)),
            patch.object(webhook, "snapshot_doc", return_value={}),
            patch.object(frappe.utils, "now", return_value="2026-12-28 16:00:00"),
            patch.object(webhook, "_save_callback", return_value=doc),
            patch.object(webhook, "enqueue_ai_disposition") as enqueue,
            patch.object(frappe, "db", frappe._dict(commit=lambda: None)),
        ):
            webhook._apply_transcription_payload(doc, {"call_log": "CALL"})
            self.assertEqual(doc.transcript_status, "Failed")
            enqueue.assert_not_called()
            webhook._apply_transcription_payload(doc, {"transcription_text": "sample"})
            self.assertEqual(doc.transcript_status, "Completed")
            self.assertIsNone(doc.transcript_error)
            enqueue.assert_called_once_with("CALL")
