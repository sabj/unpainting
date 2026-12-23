"""The headline Elo ladder (elo_ladder.py): the formula of work/06-analysis/elo3.py, readings bound to the painting
file, the bootstrap interval, each judge's position bias, strict humanness headline, open-book L4b separation, and
versioned labels / Auto release. Standard library only.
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
        self.assertNotIn("humannessMode", e)
        self.assertEqual(e["openBook"], [])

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

    def test_humanness_headline_and_extra_columns(self):
        rows = [
            {"id": "a1", "author": "opus56", "label": "Opus 5.6", "level": "L4", "subject": "x", "paintingSha": "s1",
             "humanness": {"ruler": 70.0, "judges": 50.0}},  # lower=50 -> 0 pts
            {"id": "a2", "author": "opus56", "label": "Opus 5.6", "level": "L4", "subject": "y", "paintingSha": "s2",
             "humanness": {"ruler": 60.0, "judges": 15.0}},  # lower=15 -> -200 pts
            {"id": "b1", "author": "astra63", "label": "Astra 6.3", "level": "L4", "subject": "x", "paintingSha": "s3",
             "humanness": {"ruler": 80.0, "judges": 65.0}},  # lower=65 -> 0 pts
            {"id": "auto", "author": "auto", "auto": True, "level": "Auto", "subject": "x", "release": "0.6.0"},
        ]
        r = {
            "a1": reads("single", ["cand"] * 6 + ["auto"] * 2, "s1") + reads("sequence", ["cand"] * 4 + ["auto"] * 4, "s1"),
            "a2": reads("single", ["cand"] * 6 + ["auto"] * 2, "s2") + reads("sequence", ["cand"] * 4 + ["auto"] * 4, "s2"),
            "b1": reads("single", ["cand"] * 5 + ["auto"] * 3, "s3") + reads("sequence", ["auto"] * 8, "s3"),
        }
        e = EL.ladder(rows, r, boot=100)
        self.assertTrue(e["humannessMode"])
        # Astra 6.3 has 0 humanness penalty and beats Opus 5.6 (-100 mean pts) on headline despite lower quality
        self.assertEqual([p["label"] for p in e["players"]], ["Astra 6.3", "Opus 5.6"])
        opus = e["players"][1]
        q_elo = EL.elo(12, 16)
        self.assertEqual(opus["quality"]["elo"], round(q_elo))
        self.assertEqual(opus["humanness"]["points"], -100.0)
        self.assertEqual(opus["headline"]["elo"], round(q_elo - 100.0))
        # Process and Combined stay as extra columns
        self.assertEqual(opus["process"]["elo"], round(EL.elo(8, 16)))
        self.assertEqual(opus["combined"]["elo"], round(EL.elo(20, 32)))
        md = "\n".join(EL.markdown(e))
        self.assertIn("**Headline Elo**", md)
        self.assertIn("Process Elo", md)
        self.assertIn("Combined Elo", md)
        self.assertIn("Auto 0.6.0", md)
        self.assertIn("Opus 5.6", md)
        self.assertIn("Astra 6.3", md)

    def test_clearly_inhuman_loses_every_quality_reading(self):
        rows = [
            {"id": "p1", "author": "m1", "label": "Model 1.0", "level": "L4", "subject": "x", "paintingSha": "s1",
             "humanness": {"ruler": 50.0, "judges": -5.0}},  # lower=-5 < 0 -> clearly inhuman: loses all 8 quality readings + -400 pts
            {"id": "p2", "author": "m1", "label": "Model 1.0", "level": "L4", "subject": "y", "paintingSha": "s2",
             "humanness": {"ruler": 60.0, "judges": 60.0}},  # lower=60 -> keeps its 6 quality wins + 0 pts
        ]
        r = {
            "p1": reads("single", ["cand"] * 8, "s1"),  # all 8 wins stripped to 0
            "p2": reads("single", ["cand"] * 6 + ["auto"] * 2, "s2"),
        }
        e = EL.ladder(rows, r, boot=50)
        p = e["players"][0]
        # Only p2's 6 wins survive out of 16 total quality readings
        self.assertEqual(p["quality"]["elo"], round(EL.elo(6, 16)))
        self.assertEqual(p["humanness"]["points"], -200.0)
        self.assertEqual(p["humanness"]["clearlyInhuman"], 1)
        self.assertEqual(p["headline"]["elo"], round(EL.elo(6, 16) - 200.0))
        # Without pairwise sequence readings, process and combined are None (rendered as —), painting still ranked
        self.assertIsNone(p["process"])
        self.assertIsNone(p["combined"])

    def test_l4b_is_never_ranked_and_goes_to_open_book(self):
        rows = [
            {"id": "l4", "author": "opus56", "label": "Opus 5.6", "level": "L4", "subject": "x", "paintingSha": "s1",
             "humanness": {"ruler": 55.0, "judges": 55.0}},
            {"id": "l4b", "author": "astra63", "label": "Astra 6.3", "level": "L4b", "subject": "x", "paintingSha": "s2"},
            {"id": "auto", "author": "auto", "auto": True, "level": "Auto", "subject": "x", "release": "0.6.2"},
        ]
        r = {
            "l4": reads("single", ["cand"] * 5 + ["auto"] * 3, "s1"),
            "l4b": reads("single", ["cand"] * 8, "s2"),
        }
        e = EL.ladder(rows, r, boot=50)
        self.assertEqual([p["label"] for p in e["players"]], ["Opus 5.6"])
        self.assertEqual(len(e["openBook"]), 1)
        ob = e["openBook"][0]
        self.assertEqual((ob["label"], ob["level"], ob["quality"]["elo"]), ("Astra 6.3", "L4b", round(EL.elo(8, 8))))
        self.assertNotIn("process", ob)
        self.assertNotIn("headline", ob)
        md = "\n".join(EL.markdown(e))
        self.assertIn("can read the original", md)
        self.assertIn("Auto 0.6.2", md)

    def test_labels_keep_versions_and_auto_prints_release_when_present(self):
        rows = [
            {"id": "v1", "author": "opus", "label": "Opus", "version": "5.5", "level": "L4", "subject": "x", "paintingSha": "s1"},
            {"id": "v2", "author": "opus", "label": "Opus", "version": "5.6", "level": "L4", "subject": "x", "paintingSha": "s2"},
            {"id": "auto", "author": "auto", "auto": True, "level": "Auto", "subject": "x", "release": "0.6.0"},
        ]
        r = {
            "v1": reads("single", ["cand"] * 4 + ["auto"] * 4, "s1") + reads("sequence", ["cand"] * 4 + ["auto"] * 4, "s1"),
            "v2": reads("single", ["cand"] * 6 + ["auto"] * 2, "s2") + reads("sequence", ["cand"] * 6 + ["auto"] * 2, "s2"),
        }
        e = EL.ladder(rows, r, boot=50)
        self.assertEqual([p["label"] for p in e["players"]], ["Opus 5.6", "Opus 5.5"])
        self.assertEqual(e["autoLabel"], "Auto 0.6.0")
        md = "\n".join(EL.markdown(e))
        self.assertIn("| Auto 0.6.0 | Auto |", md)
        self.assertIn("| Opus 5.6 |", md)
        self.assertIn("| Opus 5.5 |", md)

        # Lowercase 'auto' with no release keeps plain 'Auto'
        e_plain = EL.ladder(
            [{"id": "auto", "author": "auto", "auto": True, "label": "auto", "level": "Auto", "subject": "x"}],
            {}, boot=20,
        )
        self.assertEqual(e_plain["autoLabel"], "Auto")
        self.assertIn("Headline: Elo against Auto (Auto = 1000)", "\n".join(EL.markdown(e_plain)))


if __name__ == "__main__":
    unittest.main()
