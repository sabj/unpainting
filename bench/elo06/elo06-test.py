#!/usr/bin/env python3
"""The committed match list refits to the published 0.6 ladders, number for number (about a minute of CPU).

  python3 -m unittest bench/elo06/elo06-test.py      (or python3 bench/elo06/elo06-test.py)"""
import json, os, sys, tempfile, unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import refit  # noqa: E402


class RefitReproducesPublished(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.out = tempfile.mkdtemp(prefix="elo06-")
        refit.refit(os.path.join(HERE, "matches-06.json"), cls.out)

    def load(self, name, where):
        return json.load(open(os.path.join(where, name)))

    def test_headline_ladder(self):
        got, pub = self.load("elo-h2h.json", self.out), self.load("elo-h2h.json", HERE)
        self.assertEqual(got["matches"], pub["matches"])
        self.assertEqual(got["failedRuns"], pub["failedRuns"])
        self.assertEqual(got["players"], pub["players"])

    def test_vs_auto_ladder(self):
        got, pub = self.load("elo3.json", self.out), self.load("elo3.json", HERE)
        self.assertEqual(got["players"], pub["players"])

    def test_match_list_is_self_contained(self):
        m = self.load("matches-06.json", HERE)
        blob = json.dumps(m)
        self.assertNotIn("/Users/", blob)
        for x in m["h2h"]:
            if x.get("failed"):
                continue
            for kind in ("single", "sequence"):
                if kind not in x:
                    continue
                self.assertIn(kind, x["match"])
                self.assertEqual(len(x["match"][kind]["paintings"]), 2)


if __name__ == "__main__":
    unittest.main()
