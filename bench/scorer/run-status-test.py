"""The scorer leaves out a run that failed on the machine (harness/run-status.mjs) and lists it; a clean run, a budget
stop, a model failure and a disqualification are read as before.   python3 -m unittest bench/scorer/run-status-test.py"""
import json, os, sys, tempfile, unittest
sys.path.insert(0, os.path.dirname(__file__))
import runs


class Status(unittest.TestCase):
    def folder(self, root, name, status, failure=None):
        d = os.path.join(root, name)
        os.makedirs(os.path.join(d, "plate"))
        open(os.path.join(d, "plate", "painting.png"), "wb").write(b"x")
        json.dump({"subject": {"id": "s"}, "author": {"key": "m", "level": "L4"}, "failure": failure,
                   "runStatus": {"status": status, "reasons": ["the elapsed safety stop"] if status == "machine failure" else []}}, open(os.path.join(d, "run.json"), "w"))
        return d

    def test_machine_failure_is_left_out_and_listed(self):
        with tempfile.TemporaryDirectory() as root:
            bad = self.folder(root, "a--m--L4", "machine failure")
            skipped = []
            self.assertEqual(runs.entries([bad], skipped), [])
            self.assertEqual(skipped[0]["status"], "machine failure")
            self.assertIn("elapsed safety stop", skipped[0]["why"])

    def test_model_failure_is_still_counted_as_a_failure(self):
        with tempfile.TemporaryDirectory() as root:
            d = self.folder(root, "b--m--L4", "model failure", failure="nothing handed in")
            got = runs.entries([d], [])
            self.assertEqual(len(got), 1)
            self.assertEqual(got[0]["failed"], "nothing handed in")


if __name__ == "__main__":
    unittest.main()
