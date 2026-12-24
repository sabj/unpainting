"""exam.py's faults, views and answers, with a stub in the judges' place: no network."""
import json, os, sys, tempfile, unittest
from unittest import mock

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import exam as X  # noqa: E402
import judge  # noqa: E402

SPEC = {"feature": [[["ellipse", .5, .5, .05, .05]]] * 3, "object": [[["poly", [.2, .2], [.4, .2], [.4, .4], [.2, .4]]]] * 3,
        "skin": [["ellipse", .5, .5, .3, .3]], "move": [.3, .3, .7, .7], "style": "watercolor", "by": "test"}


def picture(w=280, h=210):
    y, x = np.mgrid[0:h, 0:w]
    a = np.stack([200 - 60 * (x > w / 2), 190 - 50 * (y > h / 2), 170 + 20 * np.sin(x / 9)], -1)
    a[(x - w / 2) ** 2 + (y - h / 2) ** 2 < 8 ** 2] = 20
    return a.astype("uint8")


class Exam(unittest.TestCase):
    def test_every_fault_grows_with_strength_and_repeats(self):
        a = picture(700, 525)
        for f in X.FAULTS:
            d = [np.abs(X.faulty(a, f, k, SPEC, "t").astype(int) - a).mean() for k in (1, 2, 3)]
            self.assertGreater(d[0], 0, f)
            self.assertLessEqual(d[0], d[1] + 1e-6, f)
            if f != "shifted part":     # how much a shift changes depends on what is beside it
                self.assertLessEqual(d[1], d[2] + 1e-6, f)
        for f in ("speckle on skin", "saw-tooth edges"):     # the ones with chance in them
            self.assertTrue((X.faulty(a, f, 2, SPEC, "t") == X.faulty(a, f, 2, SPEC, "t")).all(), f)

    def test_painted_out_feature_is_gone_and_the_rest_untouched(self):
        a = picture()
        b = X.faulty(a, "feature out", 2, SPEC, "t")
        self.assertGreater(b[105, 140].min(), 90)
        self.assertTrue((b[:50] == a[:50]).all())

    def test_a_judge_that_always_says_the_second_scores_half(self):
        with tempfile.TemporaryDirectory() as d:
            Image.fromarray(picture()).save(d + "/p.png")
            spec = {"pictures": {"t": {**SPEC, "painting": d + "/p.png", "original": d + "/p.png"}}}
            os.makedirs(d + "/views")
            X.make_one(("t", spec["pictures"]["t"], d))
            todo = list(X.pairs(spec, ["itself", "blur"], [3]))
            second = lambda cfg, m, c, max_tokens=0: ('{"score_a": 5, "score_b": 6, "winner": "B", "why": "x"}', {"cost": 0.001})
            with mock.patch.object(judge, "post", second), mock.patch.dict(os.environ, {"OPENROUTER_API_KEY": "none"}):
                for view in ("today", "aimed"):
                    X.ask(spec, d, ["a/b"], todo, view=view, say=lambda *a, **k: None)
            got = X.answers(d)
            self.assertEqual(len(got), 8)
            self.assertEqual(sum(r["clean"] for r in got) / 8, 0.5)
            out = []
            X.table(d, say=lambda *a, **k: out.append(" ".join(a)))
            self.assertIn("second shown wins 100% of 2", "\n".join(out))


if __name__ == "__main__":
    unittest.main()
