"""finish.py with a stub in the judges' place: no network, no money."""
import base64, io, json, os, re, sys, tempfile, unittest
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


def shown(content):
    """What a judge is shown: {"Painting A, whole": image, ...}."""
    names = [x["text"].rstrip(":") for x in content[1:] if x["type"] == "text"]
    return dict(zip(names, [Image.open(io.BytesIO(base64.b64decode(x["image_url"]["url"].split(",")[1]))) for x in content if x["type"] == "image_url"]))


def likes_red(cfg, m, content, max_tokens=0):
    """A judge with eyes: the redder painting wins, and the other one's fault is that it is blue."""
    v = shown(content)
    red = {k: np.subtract(*np.asarray(v[f"Painting {k}, whole"], float).mean((0, 1))[[0, 2]]) for k in "AB"}
    win = "A" if red["A"] > red["B"] else "B"
    return reply(win, "blue" if win == "B" else "none", "blue" if win == "A" else "none"), {"cost": 0.01}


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

    def test_ten_windows_cover_forms_contour_smooth_wash_and_diff(self):
        a = original()
        o, pa = im(a), painted(a, 1)
        b_arr = a.copy()
        b_arr[80:260, 120:420] = 35
        pb = painted(b_arr, 2)
        w = F.windows(o, o.size, THINGS, pair=(pa, pb))
        self.assertLessEqual(len(w), 10)
        self.assertGreaterEqual(len(w), 9)
        for prefix in ("form", "contour", "smooth", "wash", "diff"):
            self.assertTrue(any(k.startswith(prefix) for k in w), prefix)
        self.assertEqual(w, F.windows(o, o.size, THINGS, pair=(pb, pa)))
        db = w["diff"]
        self.assertTrue(db[0] <= 0.25 <= db[2] and db[1] <= 0.17 <= db[3])
        for box in w.values():
            self.assertEqual(F.view(o, box).size, (F.WINDOW_PX, F.WINDOW_PX))

    def test_nothing_written_in_a_file_goes_out_with_its_picture(self):
        from PIL import PngImagePlugin
        with tempfile.TemporaryDirectory() as d:
            note = PngImagePlugin.PngInfo()
            note.add_text("comment", "by Opus 5.6")
            im(original(900, 700)).save(d + "/a.png", pnginfo=note)
            sent = base64.b64decode(F.uri(F.view(F.load_rgb(d + "/a.png"))).split(",")[1])
        self.assertNotIn(b"Opus", sent)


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

    def test_a_sheet_too_light_loses_as_one_too_dark_does(self):
        old = np.full((600, 800, 3), 250.0) * np.array([.93, .88, .74])      # yellowed paper, a dark block on it
        old[200:400, 200:500] = 90
        for a in (old, original() * .75):
            light, dark = (F.tone(im(a), im(a + d))["off"] for d in (-30, 30))
            self.assertGreater(min(light, dark), 0.6 * max(light, dark))
            self.assertLess(F.tone_share(max(light, dark), 0), 0.4)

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
        # measured tone alone does not make a verdict the judges' eyes clearly contradict
        self.assertEqual([F.verdict(*x) for x in ((.9, 0), (.9, .25), (.9, .3), (.1, 1), (.1, .6), (.5, 0))], ["split", "split", "A", "split", "B", "too close"])

    def test_copied_pixels_are_seen(self):
        a = original() + texture(3)
        w = F.windows(im(a), (1400, 1000), THINGS)
        self.assertGreater(F.copied(im(a), im(a * .9 + 10), w), F.COPIED)
        self.assertLess(F.copied(im(a), painted(original(), 4), w), F.COPIED)
        self.assertGreater(F.copied(im(a), im(np.roll(a, (9, -7), (0, 1))), w), F.COPIED)     # moved a little

    def test_the_table_counts_wins_for_the_winner(self):
        lines, off = [], {"tone": {"off": 6.0}}
        F.table([{"picture": "p", "a": x, "b": y, "share": s, "verdict": F.verdict(s), "measured": {x: off, y: off}} for x, y, s in (("one", "two", .9), ("three", "one", .1))], lines.append)
        self.assertEqual([re.split(r" {2,}", x)[0:1] + re.split(r" {2,}", x)[-3:-1] for x in lines[2:3]], [["one", "2", "0"]])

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
    def pair(self, d, post, forms=None, b=None):
        a = original()
        for n, x in (("o", painted(a, 9)), ("a", painted(a)), ("b", b or painted(a, 2))):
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
            self.assertEqual(r["readings"], 18)
            self.assertLessEqual(r["readings"], 20)
            self.assertAlmostEqual(r["share"], .5, places=2)
            self.assertEqual(r["verdict"], "too close")
            # handling never shows the original; likeness does, whole and two full-size windows
            for _, c in calls:
                text = [x["text"] for x in c if x["type"] == "text"]
                self.assertEqual(any("original," in t and len(t) < 40 for t in text), text[0] == F.LIKENESS)
                self.assertEqual(sum(x["type"] == "image_url" for x in c), 9 if text[0] == F.LIKENESS else 6)
            n = len(calls)
            r2, _ = self.pair(d, post)     # kept readings are not asked again
            self.assertEqual((len(calls), r2["share"]), (n, r["share"]))

    def test_the_painting_the_judges_prefer_wins_and_the_other_gets_the_fault(self):
        blue = painted(original() - [12, 0, -12], 2)
        with tempfile.TemporaryDirectory() as d:
            r, _ = self.pair(d, likes_red, b=blue)
        self.assertEqual((r["parts"]["likeness"], r["parts"]["handling"], r["verdict"]), (1, 1, "A"))
        self.assertEqual((r["faults"]["A"], len(r["faults"]["B"])), ([], 18))

    def test_handling_tone_and_rulers_reach_the_score_and_swap_agrees(self):
        from scipy import ndimage as N
        with tempfile.TemporaryDirectory() as d:
            r, _ = self.pair(d, lambda cfg, m, c, max_tokens=0: (reply("tie"), {"cost": 0}), b=painted(original() - 45, 2))
        self.assertGreater(r["parts"]["tone"], .8)
        self.assertEqual(r["verdict"], "A")
        blurred = im(np.stack([N.gaussian_filter(np.asarray(painted(original(), 2), float)[..., i], 8) for i in range(3)], -1))
        with tempfile.TemporaryDirectory() as d:
            r, _ = self.pair(d, lambda cfg, m, c, max_tokens=0: (reply("tie"), {"cost": 0}), b=blurred)
            self.assertGreater(r["parts"]["rulers"], .9)
            self.assertEqual(r["verdict"], "A")
            # Swapping A and B reuses the exact same 18 cached calls and gives 1 - share
            calls = []
            with mock.patch.dict(os.environ, KEY, clear=True):
                r_ba = F.main(["pair", d + "/o.png", d + "/b.png", d + "/a.png", "--out", d + "/out"],
                              say=lambda *x, **k: None, post=lambda *a, **k: (calls.append(1), (reply("tie"), {"cost": 0}))[1])[0]
            self.assertEqual(len(calls), 0)
            self.assertAlmostEqual(r["share"] + r_ba["share"], 1.0, places=4)
        with tempfile.TemporaryDirectory() as d:
            r, _ = self.pair(d, lambda cfg, m, c, max_tokens=0: likes_red(cfg, m, c) if c[0]["text"] == F.HANDLING else (reply("tie"), {"cost": 0}), b=painted(original() - [12, 0, -12], 2))
        self.assertGreater(r["share"], .75)
        self.assertEqual(r["parts"]["likeness"], .5)

    def test_every_judge_sees_two_full_size_windows_per_question_and_all_ten_are_covered(self):
        seen = []

        def post(cfg, m, c, max_tokens=0):
            seen.append(c)
            return reply("tie"), {"cost": 0}
        with tempfile.TemporaryDirectory() as d:
            self.pair(d, post)
        for c in seen:
            details = [v.size for k, v in shown(c).items() if "detail" in k]
            self.assertEqual(set(details), {(F.WINDOW_PX, F.WINDOW_PX)})
            self.assertIn(len(details), (4, 6))   # 2 detail windows x (2 sheets for handling, 3 for likeness)
        names = ("form1", "form2", "form3", "contour1", "contour2", "smooth1", "smooth2", "wash", "wash2", "diff")
        of = F.readings("a", "b", names)
        covered = set()
        for i in range(3):
            qs = of(i)
            self.assertEqual(len(qs), 6)
            for _, ws, _, _ in qs:
                self.assertEqual(len(ws), 2)
                covered.update(ws)
            for part in ("likeness", "handling"):
                sub = [(w, x, y) for p, w, x, y in qs if p == part]
                for w in {w for w, _, _ in sub}:
                    self.assertEqual(sorted((x, y) for qw, x, y in sub if qw == w), [("a", "b"), ("b", "a")])
        self.assertEqual(covered, set(names))

    def test_a_third_painting_changes_nothing_and_a_small_one_is_not_blown_up(self):
        a = original()
        with tempfile.TemporaryDirectory() as d, mock.patch.dict(os.environ, KEY, clear=True):
            painted(a, 9).save(d + "/o.png")
            for n, x in (("a", painted(a)), ("b", painted(a, 2)), ("big", painted(a, 3).resize((2800, 2000)))):
                x.save(f"{d}/{n}.png")
            asked = []

            def post(cfg, m, c, max_tokens=0):
                asked.append(shown(c)["Painting A, detail"].size)
                return reply("tie"), {"cost": 0}
            run = lambda names, pairs: F.judge_picture(F.settings(), d + "/o.png", {n: f"{d}/{n}.png" for n in names}, pairs, None, d + "/out", 1, post=post)
            run("ab", [("a", "b")])
            n = len(asked)
            run(["a", "b", "big"], [("a", "b")])
            self.assertEqual(len(asked), n)       # the same questions, all on disk
            run(["a", "b", "big"], [("a", "b"), ("a", "big")])
            self.assertEqual(set(asked), {(640, 640)})
            self.assertEqual(len(asked), 2 * n)
            self.assertEqual({F.sheets(F.load_rgb(d + "/o.png"), {k: F.load_rgb(f"{d}/{k}.png") for k in p})[0]["original"]["form1"] for p in (("a", "b"), ("a", "big"))}.__len__(), 1)

    def test_asking_stops_at_the_limit(self):
        n = []

        def post(cfg, m, c, max_tokens=0):
            n.append(m)
            return reply("tie"), {"cost": .01}
        with tempfile.TemporaryDirectory() as d:
            _, usd = F.ask({}, [("judge", [{"text": str(i)}]) for i in range(9)], d, max_usd=.03, parallel=1, post=post)
        self.assertEqual((len(n), round(usd, 2)), (3, .03))

    def test_a_judge_that_did_not_answer_leaves_no_score(self):
        with tempfile.TemporaryDirectory() as d:
            r, _ = self.pair(d, lambda cfg, m, c, max_tokens=0: ("no idea" if "Glimmer" in m else reply("tie"), {"cost": .001}))
            self.assertEqual((r["share"], r["verdict"], r["missing"]), (None, "unfinished", 6))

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
            os.makedirs(d + "/kept/alone/c0")
            painted(a, 5).save(d + "/kept/alone/c0/painting.png")
            os.utime(d + "/kept/alone/c0/painting.png", (1, 1))
            self.assertIn("/c1/", F.found(d + "/runs", {"alone": 1}, also=["Auto=" + d + "/kept/{picture}/*/painting.png"])[0]["alone"]["Auto"])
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
