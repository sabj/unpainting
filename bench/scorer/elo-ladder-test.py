"""The headline Elo ladder (elo_ladder.py): the formula of work/06-analysis/elo3.py, readings bound to the painting
file, the bootstrap interval, and each judge's position bias. Standard library only.
   python3 -m unittest bench/scorer/elo-ladder-test.py"""
import math, os, sys, unittest
sys.path.insert(0, os.path.dirname(__file__))
import elo_ladder as EL


def reads(kind, wins, sha="s1", judge="J"):
    return [{"kind": kind, "judge": judge, "k": k, "win": w, "paintingSha": sha} for k, w in enumerate(wins, 1)]


class Ladder(unittest.TestCase):
    def test_formula_is_elo3(self):
        self.assertEqual(EL.elo(4, 8), 1000)                  # half the readings won: Auto's level
        s = (6 + 0.5) / (8 + 1)
        self.assertAlmostEqual(EL.elo(6, 8), 1000 + 400 * math.log10(s / (1 - s)))
        self.assertTrue(math.isfinite(EL.elo(8, 8)) and math.isfinite(EL.elo(0, 8)))

    def test_quality_process_combined(self):
        rows = [{"id": "a", "author": "m", "level": "L4", "subject": "x", "paintingSha": "s1"},
                {"id": "b", "author": "m", "level": "L4", "subject": "y", "paintingSha": "s2"},
                {"id": "auto", "author": "auto", "auto": True, "level": "Auto", "subject": "x"}]
        r = {"a": reads("single", ["cand"] * 6 + ["auto"] * 2) + reads("sequence", ["auto"] * 8),
             "b": reads("single", ["cand"] * 6 + ["auto"] * 2, "s2") + reads("sequence", ["auto"] * 8, "s2")}
        e = EL.ladder(rows, r, boot=200)
        p = e["players"][0]
        self.assertEqual(p["quality"]["elo"], round(EL.elo(12, 16)))
        self.assertEqual(p["process"]["elo"], round(EL.elo(0, 16)))
        self.assertEqual(p["combined"]["elo"], round(EL.elo(12, 32)))
        self.assertEqual(p["paintings"], 2)
        self.assertLessEqual(p["quality"]["ci95"][0], p["quality"]["elo"])

    def test_readings_of_another_file_are_dropped(self):
        rows = [{"id": "a", "author": "m", "level": "L4", "subject": "x", "paintingSha": "NEW"}]
        r = {"a": reads("single", ["cand"] * 8, "NEW") + reads("sequence", ["cand"] * 8, "OLD")}
        e = EL.ladder(rows, r, boot=50)
        self.assertEqual(e["players"], [])
        self.assertEqual(e["droppedReadings"], 8)
        self.assertIn("process", e["skipped"][0]["why"])

    def test_position_bias(self):
        # odd readings show the candidate first: a judge that always picks the second-shown picks auto on odd k, cand on even k
        rows = [{"id": "a", "author": "m", "level": "L4", "subject": "x", "paintingSha": "s1"}]
        r = {"a": reads("single", ["auto", "cand", "auto", "cand"], judge="Q") + reads("sequence", ["cand", "cand", "tie", "auto"], judge="G")}
        b = EL.ladder(rows, r, boot=20)["positionBias"]
        self.assertEqual(b["Q"]["secondShare"], 100.0)
        self.assertEqual(b["G"]["decided"], 3)
        self.assertEqual(b["G"]["ties"], 1)
        md = "\n".join(EL.markdown(EL.ladder(rows, r, boot=20)))
        self.assertIn("position bias", md)


if __name__ == "__main__":
    unittest.main()
