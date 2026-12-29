"""Cross-run unbound checks with isolated local inputs and no Git or network."""
from contextlib import redirect_stderr, redirect_stdout
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import report
from store import digest
from vienna import reservations, slot_of, unbound_audit


class UnboundAuditTests(unittest.TestCase):
    def setUp(self):
        self.ids = [digest(i) for i in range(5)]
        self.groups = []
        for hour, hosts in enumerate([self.ids[:2], self.ids[2:3], self.ids[3:]]):
            at = f"2026-12-29T{hour:02}:05:00Z"
            self.groups.append(dict(slot=slot_of(at), reservedAt=at, count=len(hosts),
                                    digest=digest(hosts), targets=len(hosts)))
        self.ref = dict(reference="a" * 40, count=3, sortedDigest=digest(sorted(self.ids[:3])),
                        groupCount=2, groupsDigest=digest(self.groups[:2]))
        self.bound = dict(slot=self.groups[2]["slot"], reservedAt=self.groups[2]["reservedAt"],
                          hosts=self.ids[3:], targets=[digest("t1"), digest("t2")], resolved={})
        self.data = dict(version=1, lastSlot=self.bound["slot"], unconfirmed=self.ids.copy(),
                         report={"status": "completed"}, heldReservations=[self.bound],
                         websites={}, offers={}, sitemaps={})

    def audit(self):
        return unbound_audit(reservations(self.data, self.groups), self.groups, self.ref)

    def verify_match(self):
        self.assertEqual(self.audit(), dict(expected=3, observed=3, groups=2, matched_groups=2,
                                            unmatched=0, set_mismatch=0, history_mismatch=0))

    def test_partial_and_full_bound_recovery_and_future_reservation(self):
        self.verify_match()
        self.bound["resolved"][self.bound["targets"][0]] = digest("receipt")
        self.data["unconfirmed"].remove(self.ids[3])
        self.verify_match()
        self.data["heldReservations"].clear()
        self.data["unconfirmed"].remove(self.ids[4])
        self.verify_match()
        new = digest("future host")
        self.data["unconfirmed"].insert(0, new)
        self.data.update(lastSlot=self.bound["slot"]+1, reservedAt="2026-12-29T03:02:00Z",
                         report={"status": "reserved"},
                         reservation=dict(version=1, slot=self.bound["slot"]+1,
                                          targets=[digest("new target")], hosts=[new]))
        self.verify_match()

    def test_new_unbound_host_or_dropped_binding_is_detected(self):
        self.data["unconfirmed"].append(digest("unknown"))
        self.assertEqual(self.audit()["unmatched"], 1)
        self.data["unconfirmed"].pop()
        self.data["heldReservations"].clear()
        result = self.audit()
        # Even a match in a previously bound historical group cannot excuse it.
        self.assertEqual((result["observed"], result["unmatched"], result["set_mismatch"]), (5, 2, 1))

    def test_missing_and_equal_count_replacement_are_detected(self):
        self.data["unconfirmed"].pop(2)
        self.assertEqual(self.audit()["observed"], 2)
        self.data["unconfirmed"].insert(2, digest("replacement"))
        result = self.audit()
        self.assertEqual((result["observed"], result["matched_groups"], result["set_mismatch"]), (3, 1, 1))
        self.groups[1]["digest"] = digest([digest("replacement")])
        self.assertEqual(self.audit()["history_mismatch"], 1)
        self.assertEqual(self.audit()["set_mismatch"], 1)

    def test_rebinding_unbound_host_even_with_offsetting_detachment(self):
        self.bound["hosts"].append(self.ids[2])
        self.bound["targets"].append(digest("extra"))
        self.assertEqual(self.audit()["observed"], 2)
        self.bound["hosts"].pop(0)
        self.bound["targets"].pop(0)
        result = self.audit()
        self.assertEqual((result["observed"], result["set_mismatch"]), (3, 1))

    def test_membership_and_historical_order_are_independent(self):
        self.data["unconfirmed"][:2] = reversed(self.ids[:2])
        result = self.audit()
        self.assertEqual((result["set_mismatch"], result["matched_groups"]), (0, 0))

    def test_metadata_change_or_truncated_history_is_detected(self):
        self.groups[0]["targets"] += 1
        self.assertEqual(self.audit()["history_mismatch"], 1)
        self.groups.clear()
        self.assertEqual(self.audit()["history_mismatch"], 1)

    def test_cli_stops_with_totals_only_before_creating_database(self):
        self.data["unconfirmed"][2] = digest("replacement")
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            ledger, history, reference, db = [root / k for k in ("data", "history", "ref", "store")]
            for file, value in [(ledger, self.data), (history, {"groups": self.groups}), (reference, self.ref)]:
                file.write_text(json.dumps(value))
            out, err = io.StringIO(), io.StringIO()
            with (patch("vienna.LEDGER", ledger), patch("vienna.HISTORY", history),
                  patch("vienna.REFERENCE", reference), patch("sys.argv", ["report.py", "--db", str(db)]),
                  redirect_stdout(out), redirect_stderr(err)):
                self.assertEqual(report.main(), 1)
            self.assertFalse(db.exists())
            self.assertEqual(out.getvalue(), "")
            self.assertIn("Abgleich abgebrochen", err.getvalue())
            self.assertIn("1 von 2", err.getvalue())
            self.assertNotRegex(err.getvalue(), r"[a-f0-9]{40}|https?://|@|replacement")
