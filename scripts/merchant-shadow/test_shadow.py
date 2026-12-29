"""Offline recovery, privacy and reconciliation tests on local SQLite files."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import copy
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import threading
import unittest

from report import markdown, summary
from store import Store, digest
from vienna import (HERE, LEDGER, differences, inventory, mirror, read_inventory,
                    slot_of, target_keys)


TIME = "2026-12-29T12:15:00Z"
SLOT = slot_of(TIME)
URL = "https://www.example.invalid/coupons"
TARGET, HOST = target_keys(URL, "offers")
EXTRA = digest("legacy")


def fixture():
    item = {
        "id": "merchant-web-123",
        "title": "1+1 Pizza",
        "description": "Mit gültigem Coupon",
        "evidence": {"contentHash": digest("content"), "sourceUrl": URL},
    }
    return {
        "version": 1, "lastSlot": SLOT, "reservedAt": TIME, "report": {"status": "reserved"},
        "unconfirmed": [EXTRA, HOST],
        "reservation": {"version": 1, "slot": SLOT, "targets": [TARGET], "hosts": [HOST]},
        "offers": {URL: {"checkedAt": TIME, "status": "ok", "deals": [item]}},
        "websites": {}, "sitemaps": {},
    }


class ShadowTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.file = Path(temp.name) / "private" / "state.sqlite"
        self.now = 100
        self.store = Store(self.file, lambda: self.now)
        self.addCleanup(self.store.close)

    def decision(self, suffix="pizza"):
        with self.store.transaction():
            return self.store.decide(digest(suffix), digest("version"))

    def count(self, table):
        return self.store.db.execute(f"SELECT count(*) FROM {table}").fetchone()[0]

    def test_decision_and_intent_roll_back_together_on_failed_event(self):
        self.store.db.execute("""CREATE TRIGGER broken BEFORE INSERT ON events
            BEGIN SELECT RAISE(ABORT,'simulated write failure'); END""")
        with self.assertRaises(sqlite3.IntegrityError):
            self.decision()
        for table in ("decisions", "outbox", "events"):
            self.assertEqual(self.count(table), 0)

    def test_replay_and_event_immutability(self):
        key = self.decision()
        self.assertEqual(self.decision(), key)
        self.assertEqual(self.count("events"), 1)
        self.assertEqual(self.count("outbox"), 1)
        for sql in ("UPDATE events SET kind='other'", "DELETE FROM events",
                    "INSERT OR REPLACE INTO events SELECT * FROM events",
                    "DELETE FROM decisions"):
            with self.assertRaises(sqlite3.IntegrityError):
                self.store.db.execute(sql)

    def test_exclusive_lease_and_stale_owner_fencing(self):
        key = self.decision()
        gate = threading.Barrier(2)

        def compete(_):
            with closing(Store(self.file, lambda: self.now)) as other:
                gate.wait(timeout=5)
                return other.lease(key, ttl=10)
        with ThreadPoolExecutor(max_workers=2) as pool:
            tokens = [t for t in pool.map(compete, range(2)) if t]
        self.assertEqual(len(tokens), 1)
        self.now += 10
        with self.assertRaises(ValueError):
            self.store.start(key, tokens[0])
        replacement = self.store.lease(key)
        self.assertTrue(replacement and replacement != tokens[0])
        with self.assertRaises(ValueError):
            self.store.start(key, tokens[0])
        self.store.start(key, replacement)
        with self.assertRaises(ValueError):
            self.store.confirm(key, tokens[0], digest("receipt"))

    def test_process_exit_before_start_after_start_and_after_receipt(self):
        # Terminate a separate process without closing SQLite or running Python
        # cleanup handlers. The only possible work is local DB transitions.
        for phase in ("before_start", "after_start", "after_receipt"):
            key = self.decision(phase)
            process = subprocess.run([sys.executable, "-B", "-c", """
import os,sys
from store import Store,digest
path,key,phase=sys.argv[1:]
db=Store(path,lambda:100)
token=db.lease(key,ttl=7)
if phase!='before_start':
    db.start(key,token)
if phase=='after_receipt':
    db.confirm(key,token,digest(phase))
os._exit(73)
""", str(self.file), key, phase], cwd=HERE, timeout=15, check=False)
            self.assertEqual(process.returncode, 73)
            with closing(Store(self.file, lambda: 108)) as recovered:
                recovered.recover()
                state, token = recovered.db.execute("SELECT state,token FROM outbox WHERE id=?", (key,)).fetchone()
                expected = {"before_start": "pending", "after_start": "unknown", "after_receipt": "confirmed"}
                self.assertEqual(state, expected[phase])
                if phase == "before_start":
                    self.assertIsNotNone(recovered.lease(key))
                    continue
                self.assertIsNone(recovered.lease(key))
                self.assertEqual(recovered.confirm(key, token, digest(phase)), phase != "after_receipt")
                self.assertFalse(recovered.confirm(key, token, digest(phase)))
                with self.assertRaises(ValueError):
                    recovered.confirm(key, token, digest("different"))
                self.assertIsNone(recovered.lease(key))

    def test_response_persistence_failure_stays_unknown_and_cannot_reuse_receipt(self):
        first, second = self.decision("first"), self.decision("second")
        proof = digest("one receipt")
        for key in (first, second):
            token = self.store.lease(key)
            self.store.start(key, token)
            if key == first:
                self.store.confirm(key, token, proof)
            else:
                with self.assertRaises(sqlite3.IntegrityError):
                    self.store.confirm(key, token, proof)
        self.now += 80
        self.store.recover()
        self.assertIsNone(self.store.lease(second))
        self.assertEqual(self.store.db.execute("SELECT state FROM outbox WHERE id=?", (second,)).fetchone()[0], "unknown")
        self.assertTrue(self.store.confirm(second, token, digest("its own receipt")))

    def test_planner_keys_match_node_and_cross_page_evidence_cannot_be_borrowed(self):
        # Independent output from Node dailyTaskKey and siteHost in vienna-daily-plan.js.
        self.assertEqual(HOST, "26789e2036611e84aec65045a8506248a895e47fa7dfea50e4ad10c855cbf2b9")
        self.assertEqual(TARGET, "adb7b2428ee1c6fd7259962ec2116397c507eb400bfc4c60642cf8d48c69cc60")
        row = fixture()
        row.update(report={"status":"completed"}, unconfirmed=[])
        row["offers"][URL]["deals"][0]["evidence"]["sourceUrl"] += "/other"
        source = inventory(row, [])
        self.assertFalse(source.reviewable())
        self.assertIsNone(source.offers[0][-1])

    def test_conflicting_card_identifiers_do_not_commit_partial_snapshots(self):
        row = fixture()
        cards = row["offers"][URL]["deals"]
        cards.append({**cards[0], "title": "different deal"})
        with self.assertRaises(sqlite3.IntegrityError):
            mirror(self.store, inventory(row, []))
        self.assertFalse(self.count("snapshots"))
        self.assertFalse(self.count("observations"))

    def test_historic_hashes_cannot_release_hosts_or_invent_targets(self):
        row = fixture()
        history = [{"slot": SLOT, "reservedAt": TIME, "count": 1, "digest": digest([EXTRA])}]
        source = inventory(row, history)
        self.assertIn((EXTRA, SLOT, None, "historic"), source.reservations)
        self.assertIn((HOST, SLOT, TARGET, "bound"), source.reservations)
        self.assertFalse(source.reviewable())
        row["unconfirmed"][0] = digest("unseen")
        self.assertIn((digest("unseen"), None, None, "unassigned"), inventory(row, history).reservations)
        row["unconfirmed"].append(HOST)
        with self.assertRaises(ValueError):
            inventory(row, history)

    def test_later_reservation_preserves_first_binding_and_missing_does_not_confirm_it(self):
        row = fixture()
        first = mirror(self.store, inventory(row, []))
        row["heldReservations"] = [{**row["reservation"], "reservedAt": TIME, "resolved": {}}]
        row["lastSlot"] += 1
        row["reservedAt"] = "2026-12-29T13:15:00Z"
        row["unconfirmed"].append(digest("new host"))
        row["reservation"] = {"version": 1, "slot": SLOT + 1, "targets": [digest("new target")]}
        second = mirror(self.store, inventory(row, []))
        self.assertGreater(second, first)
        self.assertEqual(self.count("reservations"), 5)
        broken = copy.deepcopy(row)
        broken["heldReservations"][0]["targets"][0] = digest("changed target")
        with self.assertRaises(ValueError):
            mirror(self.store, inventory(broken, []))
        self.assertEqual(self.count("snapshots"), 2)
        row["heldReservations"].clear()
        row["unconfirmed"].remove(HOST)
        after = inventory(row, [])
        third = mirror(self.store, after)
        result = summary(self.store.db, third, after)
        self.assertEqual(result["changes"]["absent_holds"], 1)
        self.assertEqual(result["shadow_review_versions"], 1)
        self.assertEqual(self.store.db.execute(
            "SELECT count(*) FROM reservations WHERE slot=? AND target=?", (SLOT, TARGET)).fetchone()[0], 2)
        self.assertNotIn("confirmed", result["outbox_all_snapshots"])
        with self.assertRaises(ValueError):
            mirror(self.store, inventory(fixture(), []))

    def test_versions_evidence_and_equal_count_replacements_are_compared(self):
        row = fixture()
        row.update(report={"status":"completed"}, unconfirmed=[])
        row.pop("reservation")
        before = inventory(row, [])
        sid = mirror(self.store, before)
        card = row["offers"][URL]["deals"][0]
        card["evidence"]["contentHash"] = digest("new proof")
        card["title"] = "1+1  Pizza "
        new_proof = inventory(row, [])
        self.assertEqual(differences(self.store.db, sid, new_proof)["offers"], 2)
        mirror(self.store, new_proof)
        self.assertEqual(self.count("outbox"), 1)
        card["validUntil"] = "2027-01-05"
        changed = inventory(row, [])
        later = mirror(self.store, changed)
        change = summary(self.store.db, later, changed)["changes"]
        self.assertEqual((change["missing_versions"], change["added_versions"]), (1, 1))
        self.assertEqual(self.count("outbox"), 2)
        self.assertEqual(mirror(self.store, changed), later)

    def test_private_paths_and_non_shadow_databases(self):
        self.assertEqual(self.file.stat().st_mode & 0o777, 0o600)
        with self.assertRaises(ValueError):
            Store(HERE / "database.sqlite")
        other = self.file.parent / "other.sqlite"
        other.touch(mode=0o600)
        with closing(sqlite3.connect(other)) as db:
            db.execute("CREATE TABLE unrelated(n)")
        with self.assertRaises(ValueError):
            Store(other)

    def test_real_vienna_source_replays_without_source_writes_or_public_identifiers(self):
        source_before = LEDGER.read_bytes()
        ledger = json.loads(source_before)
        source = read_inventory()
        sid = mirror(self.store, source)
        report = summary(self.store.db, sid, source)
        self.assertEqual(sid, mirror(self.store, read_inventory()))
        self.assertEqual(report, summary(self.store.db, sid, source))
        self.assertEqual(LEDGER.read_bytes(), source_before)
        self.assertFalse(any(report["differences"].values()))
        self.assertFalse(report["transport"])
        self.assertEqual(report["blocked"], len(ledger["unconfirmed"]))
        for lane, counts in report["lanes"].items():
            self.assertEqual(counts["pages"], len(ledger[lane]))
            field = "homepageDeals" if lane == "websites" else "deals"
            self.assertEqual(counts["versions"], sum(len(row.get(field, [])) for row in ledger[lane].values()))
        self.assertNotRegex(markdown(report) + json.dumps(report), r"https?://|[a-f0-9]{64}|@")
        sql = "\n".join(self.store.db.iterdump())
        self.assertNotIn("https://", sql)
        self.assertNotIn("merchant-web-", sql)
