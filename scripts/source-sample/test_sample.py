import copy
from collections import Counter
from datetime import date, datetime
import tempfile
from pathlib import Path
import unittest

from sample import (QUOTAS, ROOT, VIENNA, blind, compare, independent_template,
                    plan, release, save, verify)

START = date(2027,1,4)
BEFORE = datetime(2026,12,31,tzinfo=VIENNA)
AFTER = datetime(2027,2,1,tzinfo=VIENNA)


class SamplingTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.frozen = plan(START)

    def setUp(self):
        self.open = independent_template(self.frozen)
        self.locked, self.tasks = release(self.frozen, self.open, BEFORE)

    def test_repeatable_frozen_sample_and_pairs(self):
        self.assertEqual(self.frozen, plan(START))
        slots = verify(self.frozen)["slots"]
        self.assertEqual(len({s["id"] for s in slots}),240)
        self.assertEqual(len({s["owner"] for s in slots if s["owner"]}),142)
        self.assertEqual(len(self.open),92)
        self.assertEqual(len(self.tasks),148)
        for week in range(1,5):
            block = [s for s in slots if s["week"]==week]
            self.assertEqual(Counter(s["segment"] for s in block),QUOTAS)
            self.assertEqual(sum(s["double_review"] for s in block),12)
            for district in range(1,24):
                a,b = [s for s in block if s["district"]==district]
                self.assertEqual((a["kind"],a["at"]),(b["kind"],b["at"]))
                self.assertEqual({a["segment"],b["segment"]},{"directory","independent"})
        bad=copy.deepcopy(self.frozen)
        bad["payload"]["slots"][0]["at"]="changed"
        with self.assertRaises(ValueError):
            release(bad,self.open,BEFORE)

    def test_independent_inputs_lock_before_first_observation(self):
        for i,row in enumerate(self.open):
            row.update(url=f"https://shop{i}.example.invalid/",selector="person0",
                       selection_basis="field_walk",selected_at=BEFORE.isoformat(),
                       selected_without_pipeline=True)
        _, all_tasks = release(self.frozen,self.open,BEFORE)
        self.assertEqual(len(all_tasks),240)
        with self.assertRaises(ValueError):
            release(self.frozen,self.open,AFTER)
        for patch in ({"district":0},{"url":self.tasks[0]["url"]},{"url":self.open[-1]["url"]},
                      {"selected_without_pipeline":False},{"selection_basis":"current_feed"}):
            tampered=copy.deepcopy(self.open)
            tampered[0].update(patch)
            with self.assertRaises(ValueError):
                release(self.frozen,tampered,BEFORE)

    def returned(self):
        data = copy.deepcopy(self.tasks)
        for row in data:
            row.update(status="ok",collector="person1",captured_at=row["at"],proof_ref=row["id"],
                       excerpt="1+1 Pizza nur mit Clubkarte")
        return data

    def test_blind_forms_hide_metadata_and_keep_unavailable_separate(self):
        rows = self.returned()
        rows[0]["status"]="missed"
        rows[1]["status"]="unavailable"
        private,forms=blind(self.locked,self.tasks,rows,1,AFTER)
        self.assertEqual(verify(private)["counts"],{"ok":35,"missing_source":23,"unavailable":1,"missed":1})
        self.assertEqual(len(forms["A"]),35)
        self.assertLessEqual(len(forms["B"]),8)
        self.assertTrue(set(x["id"] for x in forms["A"]).isdisjoint(x["id"] for x in forms["B"]))
        for row in forms["A"]+forms["B"]:
            self.assertEqual(set(row),{"id","excerpt","labels","reviewer"})
            self.assertFalse(row["labels"])

    def test_tampering_missing_duplicate_proof_and_raw_contacts_abort(self):
        for patch in ({"url":"https://other.invalid"},{"status":"pending"},{"excerpt":"Contact @example"},
                      {"proof_ref":self.tasks[1]["id"]},{"at":AFTER.isoformat()}):
            rows=self.returned()
            rows[0].update(patch)
            with self.assertRaises(ValueError):
                blind(self.locked,self.tasks,rows,1,AFTER)
        with self.assertRaises(ValueError):
            blind(self.locked,self.tasks,self.returned()[1:],1,AFTER)

    def test_two_judges_independent_and_disagreements_retained(self):
        private,originals=blind(self.locked,self.tasks,self.returned(),1,AFTER)
        forms=copy.deepcopy(originals)
        for group in forms:
            for row in forms[group]:
                row.update(reviewer="judge"+group,labels=["bogo"])
        forms["B"][0]["labels"]=["none"]
        report=compare(private,originals,forms)
        self.assertEqual((report["rated"],report["paired"],report["disagreements"]),(37,8,1))
        self.assertEqual(len(report["unresolved"]),1)
        self.assertEqual(report["segments"]["independent"]["missing_source"],23)
        self.assertEqual(sum(r.get("bogo",0) for r in report["segments"].values()),36)
        self.assertEqual(sum(r.get("none",0) for r in report["segments"].values()),0)
        for patch in ({"reviewer":"person1"},{"reviewer":"judgeA"},{"labels":[]},
                      {"labels":["free","none"]},{"excerpt":"Andere Aktion"}):
            bad=copy.deepcopy(forms)
            bad["B"][0].update(patch)
            with self.assertRaises(ValueError):
                compare(private,originals,bad)

    def test_only_new_private_output_directory(self):
        with tempfile.TemporaryDirectory() as temp:
            path=Path(temp)/"first"
            save(path,{"plan.json":self.frozen})
            self.assertEqual((path/"plan.json").stat().st_mode & 0o777,0o600)
            with self.assertRaises(FileExistsError):
                save(path,{"plan.json":{}})
        with self.assertRaises(ValueError):
            save(ROOT/"docs"/"private-test",{})
