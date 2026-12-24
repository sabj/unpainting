"""finish.py with a stub in the judges' place: no network, no money."""
import json, os, sys, tempfile, unittest
from unittest import mock

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import finish as F  # noqa: E402
import judge  # noqa: E402

THINGS = [{"name": "sky", "kind": "sky", "box": [0, 0, 1, .3]}, {"name": "face", "kind": "face", "box": [.7, .6, .8, .72]},
          {"name": "left hand", "kind": "other", "box": [100, 700, 160, 780]}]
KEY = {"OPENROUTER_API_KEY": "none", "PATH": os.environ.get("PATH", "")}


def original(w=1400, h=1000):
    y, x = np.mgrid[0:h, 0:w]
    a = np.stack([210 - 70 * (x > w / 2), 200 - 60 * (y > h / 2), 170 + 25 * np.sin(x / 90)], -1)
    a[(x - .75 * w) ** 2 + (y - .66 * h) ** 2 < 40 ** 2] = 60
    return a


def im(a):
    return Image.fromarray(np.clip(a, 0, 255).astype("uint8"))


def texture(seed, shape=(1000, 1400)):
    from scipy import ndimage as N
    return N.gaussian_filter(np.random.default_rng(seed).normal(0, 1, shape), 2)[..., None] * 120


def painted(a, seed=1):
    """Like the original in tone, with marks of its own."""
    return im(a + texture(seed, a.shape[:2]))


def reply(win, a="none", b="none"):
    return json.dumps({"faults_a": a, "faults_b": b, "score_a": 7 if win == "A" else 5, "score_b": 7 if win == "B" else 5, "winner": win})


class Windows(unittest.TestCase):
    def test_a_face_and_a_hand_are_in_a_form_window_and_the_view_is_full_size(self):
        o = im(original())
        w = F.windows(o, o.size, THINGS)
        inside = lambda b: any(q[0] <= b[0] and q[1] <= b[1] and q[2] >= b[2] and q[3] >= b[3] for k, q in w.items() if k != "wash")
        self.assertTrue(inside((.7, .6, .8, .72)))
        self.assertTrue(inside((.1, .7, .16, .78)))
        for b in w.values():
            self.assertEqual(F.view(o, b).size, (F.WINDOW_PX, F.WINDOW_PX))

    def test_without_named_forms_it_goes_to_the_detail(self):
        w = F.windows(im(original()), (1400, 1000))
        self.assertTrue(w["form1"][0] < .75 < w["form1"][2] and w["form1"][1] < .66 < w["form1"][3])

    def test_a_small_painting_is_shown_whole(self):
        o = im(original(500, 400))
        self.assertEqual(set(F.windows(o, o.size, THINGS)["form1"]), {0, 1})


class Tone(unittest.TestCase):
    def folder(self, d):
        with open(d + "/labels.json", "w") as f:
            json.dump({"things": THINGS}, f)
        return d

    def test_too_dark_and_too_light_lose_and_detail_earns_nothing(self):
        a = original()
        o = im(a)
        off = lambda p, d=None: F.tone(o, p, d)["off"]
        near = off(painted(a))
        self.assertLess(near, F.GOOD)
        for d in (-45, 40):
            self.assertLess(F.tone_share(off(im(a + d)), near), 0.4)
        self.assertEqual(F.tone_share(off(o), near), 0.5)     # the original's own pixels against an honest sheet
        with tempfile.TemporaryDirectory() as d:
            t = F.tone(o, im(a - 45), self.folder(d))
            self.assertLess(t["lightness"], -8)
            self.assertEqual({w[0] for w in t["worst"]}, {"sky", "face", "left hand"})

    def test_a_masked_form_is_measured_by_its_mask(self):
        a = original()
        with tempfile.TemporaryDirectory() as d:
            m = np.zeros(a.shape[:2], "uint8")
            m[:300] = 3
            Image.fromarray(m).save(d + "/named-sam.png")
            with open(d + "/receipt.json", "w") as f:
                json.dump({"forms": [{"id": 3, "name": "sky"}, {"id": 4, "name": "nothing"}]}, f)
            b = a.copy()
            b[:300] -= 60
            t = F.tone(im(a), im(b), d)
            self.assertEqual(len(t["worst"]), 1)
            self.assertGreater(t["forms"], t["sheet"])

    def test_yellowed_paper_is_no_fault(self):
        a = np.full((600, 800, 3), 250.0)
        a[200:400, 200:500] = 120
        old = im(a * np.array([.93, .88, .74]))
        self.assertLess(F.tone(old, im(a))["off"], 3)

    def test_small_leads_are_ties(self):
        self.assertEqual(F.tone_share(6.0, 6.9), 0.5)
        self.assertEqual(F.tone_share(1.0, 4.9), 0.5)
        self.assertAlmostEqual(F.tone_share(5.0, 13.0), 0.91, places=2)
        self.assertAlmostEqual(F.tone_share(13.0, 5.0), 0.09, places=2)


class Joining(unittest.TestCase):
    def test_parts_add_and_a_tie_says_nothing(self):
        j = lambda l, h, t: F.join({"likeness": l, "handling": h, "tone": t})
        self.assertAlmostEqual(j(.8, .5, None), .8)
        self.assertAlmostEqual(j(.8, .5, .2), .5)
        self.assertGreater(j(.8, .7, .5), .8)
        self.assertGreater(j(.8, .2, .5), .5)      # handling counts half
        self.assertLess(j(1, 1, 1), 1)
        self.assertEqual([F.verdict(x) for x in (.75, .74, .25)], ["A", "too close", "B"])

    def test_copied_pixels_are_seen(self):
        a = original() + texture(3)
        w = F.windows(im(a), (1400, 1000), THINGS)
        self.assertGreater(F.copied(im(a), im(a * .9 + 10), w), F.COPIED)
        self.assertLess(F.copied(im(a), painted(original(), 4), w), F.COPIED)

    def test_fit_orders_and_centres(self):
        x = F.fit([{"a": "x", "b": "y", "share": .9}, {"a": "y", "b": "z", "share": .8}, {"a": "x", "b": "z", "share": .95}])
        self.assertTrue(x["x"] > x["y"] > x["z"])
        self.assertAlmostEqual(sum(x.values()) / 3, 1000)

    def test_ring_gives_every_painting_four(self):
        m = F.matches(list("abcdefghij"), "pic")
        self.assertEqual(len(m), 20)
        self.assertTrue(all(sum(n in p for p in m) == 4 for n in "abcdefghij"))
        self.assertEqual(len(F.matches("abcd", "pic")), 6)


class Asking(unittest.TestCase):
    def pair(self, d, post, forms=None):
        a = original()
        for n, x in (("o", painted(a, 9)), ("a", painted(a)), ("b", painted(a, 2))):
            x.save(f"{d}/{n}.png")
        lines = []
        with mock.patch.dict(os.environ, KEY, clear=True):
            r = F.main(["pair", d + "/o.png", d + "/a.png", d + "/b.png", "--out", d + "/out"] + (["--forms", forms] if forms else []),
                       say=lambda *x, **k: lines.append(" ".join(map(str, x))), post=post)
        return r[0], lines

    def test_a_judge_that_always_says_the_second_comes_to_a_half(self):
        calls = []

        def post(cfg, m, c, max_tokens=0):
            calls.append((m, c))
            return reply("B"), {"cost": .001}
        with tempfile.TemporaryDirectory() as d:
            r, _ = self.pair(d, post)
            self.assertEqual(r["readings"], 12)
            self.assertAlmostEqual(r["share"], .5, places=2)
            self.assertEqual(r["verdict"], "too close")
            # handling never shows the original; likeness does, whole and close
            for _, c in calls:
                text = [x["text"] for x in c if x["type"] == "text"]
                self.assertEqual(any("original," in t and len(t) < 40 for t in text), text[0] == F.LIKENESS)
                self.assertEqual(sum(x["type"] == "image_url" for x in c), 6 if text[0] == F.LIKENESS else 4)
            n = len(calls)
            r2, _ = self.pair(d, post)     # kept readings are not asked again
            self.assertEqual((len(calls), r2["share"]), (n, r["share"]))

    def test_a_judge_that_did_not_answer_leaves_no_score(self):
        with tempfile.TemporaryDirectory() as d:
            r, _ = self.pair(d, lambda cfg, m, c, max_tokens=0: ("no idea" if "Glimmer" in m else reply("tie"), {"cost": .001}))
            self.assertEqual((r["share"], r["verdict"], r["missing"]), (None, "unfinished", 4))

    def test_a_copied_sheet_gets_no_score(self):
        with tempfile.TemporaryDirectory() as d:
            a = original()
            for n, x in (("o", painted(a, 9)), ("a", im(a + texture(9) * .8)), ("b", painted(a, 2))):
                x.save(f"{d}/{n}.png")
            with mock.patch.dict(os.environ, KEY, clear=True):
                r = F.main(["pair", d + "/o.png", d + "/a.png", d + "/b.png", "--out", d + "/out"], say=lambda *x, **k: None, post=lambda *x, **k: (reply("A"), {"cost": 0}))
            self.assertEqual((r[0]["share"], r[0]["verdict"]), (None, "copied: A"))

    def test_an_answer_its_own_scores_contradict_is_none(self):
        self.assertIsNone(F.parse('{"faults_a":"","faults_b":"","score_a":3,"score_b":8,"winner":"A"}'))
        self.assertEqual(F.parse('x {"score_a":3,"score_b":3,"winner":"tie"}')["win"], "tie")

    def test_runs_leaves_out_what_is_no_registered_picture(self):
        with tempfile.TemporaryDirectory() as d:
            a = original(700, 500)
            painted(a, 9).save(d + "/pic.png")
            with open(d + "/subjects.json", "w") as f:
                json.dump({"subjects": [{"id": "pic", "source": {"path": "pic.png"}}, {"id": "alone", "source": {"path": "pic.png"}}]}, f)
            for who, pic in (("one", "pic"), ("two", "pic"), ("two", "pic-blind"), ("one", "alone")):
                os.makedirs(f"{d}/runs/{who}/{pic}/plate")
                painted(a, len(who + pic)).save(f"{d}/runs/{who}/{pic}/plate/painting.png")
            lines, say = [], lambda *x, **k: lines.append(" ".join(map(str, x)))
            args = ["runs", d + "/runs", "--subjects", d + "/subjects.json", "--out", d + "/out"]
            never = mock.Mock(side_effect=AssertionError)
            self.assertEqual(F.main(args + ["--usd"], say=say, post=never), [])
            os.makedirs(d + "/kept/alone/c1")
            painted(a, 5).save(d + "/kept/alone/c1/painting.png")
            pics, _ = F.found(d + "/runs", {"pic": 1, "alone": 1}, also=["Auto=" + d + "/kept/{picture}/*/painting.png"])
            self.assertEqual({k: sorted(v) for k, v in pics.items()}, {"pic": ["one", "two"], "alone": ["Auto", "one"]})
            with mock.patch.dict(os.environ, KEY, clear=True):
                got = F.main(args, say=say, post=lambda cfg, m, c, max_tokens=0: (reply("tie"), {"cost": 0}))
            self.assertEqual([(r["picture"], r["a"], r["b"]) for r in got], [("pic", "one", "two")])
            self.assertIn("two/pic-blind", "\n".join(lines))
            self.assertTrue(os.path.exists(d + "/out/pairs.json"))

    def test_the_panel_has_a_hosted_name_for_every_judge(self):
        cfg = F.settings(KEY)
        self.assertEqual(len(cfg["panel"]), 3)
        self.assertTrue(all(judge.sent_name(cfg, m) for m in cfg["panel"]))


if __name__ == "__main__":
    unittest.main()
