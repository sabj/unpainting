"""0.4's scoring (score04.py and its s04_* modules) with a stub judge: no model is called.
   python3 bench/scorer/score-test.py"""
import io, json, os, sys, tempfile, threading, time, unittest
from pathlib import Path
from unittest import mock

HERE = Path(__file__).parent
sys.path.insert(0, str(HERE))
import numpy as np  # noqa: E402
from PIL import Image  # noqa: E402

import judge as J  # noqa: E402
import readings as R  # noqa: E402
import runs  # noqa: E402
import table as T  # noqa: E402

PANEL = ["j1", "j2", "j3"]


def seq_reading(scores, human=True, tells=("c",)):
    return {"human": human, "why": "w", "snapshots": [{"score": s, "tells": list(tells), "note": ""} for s in scores]}


def picture(path, seed, size=(60, 80)):
    rng = np.random.default_rng(seed)
    Image.fromarray(rng.integers(0, 255, (size[1], size[0], 3), dtype=np.uint8)).save(path)


def make_run(root, name, author, registry, source, frames=20, film=True, usage=None, cheat=None, drawn=3, stages=True):
    # the film's record, as the painter writes it: the paper, `drawn` frames of drawing, then washes, then the finished sheet
    # (stages=False: an old film that names only its paper). The pictures: the paper in a tone of this run's own, and
    # each frame one even step nearer the finished sheet, which is the painting brought down to the film's size.
    stage = lambda i: "paper" if i == 0 else None if not stages else "drawing" if i <= drawn else "finished" if i == frames - 1 else "paint"
    f = Path(root) / name
    (f / "plate").mkdir(parents=True)
    picture(f / "plate" / "painting.png", 7 * len(name))
    if film:
        fr = []
        end = np.asarray(Image.open(f / "plate" / "painting.png").resize((30, 40), Image.BOX), dtype=np.float32)
        paper = np.full_like(end, 225 + len(name) % 25)
        for i in range(frames):
            k = i / (frames - 1)
            Image.fromarray(np.rint(paper + k * (end - paper)).astype(np.uint8)).save(f / "plate" / f"f{i:04d}.webp", lossless=True)
            fr.append({"src": f"f{i:04d}.webp", "position": i / (frames - 1), **({"stage": stage(i)} if stage(i) else {})})
        (f / "plate" / "frames.json").write_text(json.dumps({"frames": fr}))
    run = {"subject": {"id": "subj", "sourceAbs": str(source), "registry": str(registry)}, "author": {"key": author, "name": author},
           "code": {"commit": "abcdef1234"}, "failure": None}
    (f / "run.json").write_text(json.dumps(run))
    if usage:
        (f / "usage.json").write_text(json.dumps(usage))
    if cheat:
        (f / "plate" / "cheat-risk.json").write_text(json.dumps(cheat))
    return f


def make_level_one(bench, model="neon-m", painted=("cat-full",), asked=("cat-full", "dog-full"), frames=30, drawn=2, n=1):
    """A level 1 try as bench/scripts/v3.mjs leaves it: the try's run.json (round V3, one record a painted target, a note
    for one not painted), and under <bench>/<raw>/out/<target>/ the kit's final.png with its film in film/ (frames.json
    as bench/v2/kit/kit.mjs writes it: each frame's stage, the strokes on the sheet and how many are brush strokes).
    The targets are level 1's own (bench/v3/crops.json); cat-full is the benchmark picture `subj` (bench/run-sets.json)."""
    bench = Path(bench)
    (bench / "v3" / "targets").mkdir(parents=True, exist_ok=True); (bench / "v2").mkdir(exist_ok=True)
    (bench / "v2" / "crops.json").write_text(json.dumps({"crops": []}))
    (bench / "v3" / "crops.json").write_text(json.dumps({"crops": [{"task": t, "file": f"targets/{t}.png", "style": "watercolor sketch over faint pencil"} for t in ("cat-full", "dog-full")]}))
    (bench / "run-sets.json").write_text(json.dumps({"pictures": [{"id": "subj", "levelOne": "cat-full"}, {"id": "dog", "levelOne": "dog-full"}]}))
    for t in ("cat-full", "dog-full"):
        picture(bench / "v3" / "targets" / f"{t}.png", 99, (48, 64))
    raw = f"work/raw/v3-informed/{model}/try-{n}"
    crops = {}
    for t in painted:
        out = bench / raw / "out" / t
        (out / "film").mkdir(parents=True)
        picture(out / "final.png", 31)
        end = np.asarray(Image.open(out / "final.png").resize((30, 40), Image.BOX), dtype=np.float32)
        paper, fr = np.full_like(end, 236), []
        for i in range(frames):
            Image.fromarray(np.rint(paper + i / (frames - 1) * (end - paper)).astype(np.uint8)).save(out / "film" / f"f{i:04d}.webp", lossless=True)
            strokes = 2 * i
            fr.append({"src": f"f{i:04d}.webp", "stage": "paper" if i == 0 else "finished" if i == frames - 1 else "painting", "strokes": strokes, "brush": max(0, strokes - 2 * drawn), "of": 2 * (frames - 1), "position": i / (frames - 1)})
        (out / "film" / "frames.json").write_text(json.dumps({"painter": "bench kit v2", "task": t, "frames": fr}))
        crops[t] = {"strokes": 2 * (frames - 1), "paintingsRun": 2, "runawayStop": None, "work": {"measured": {"sweeps": 58}}, "attempt": {"n": n, "minutes": 41.5, "killedAtCap": False, "exitCode": 0}}
    try_dir = bench / "runs" / "v3-informed" / model / str(n)
    try_dir.mkdir(parents=True)
    (try_dir / "run.json").write_text(json.dumps({
        "schema": "unpaint-bench/run@2", "round": "V3", "commit": "abcdef1234567", "try": n, "painter": {"key": model, "name": "Neon (Medium)"},
        "settings": {"crops": list(asked), "paintingsPerAttempt": 3, "strokeBudget": None}, "session": {"tokens": 1234, "costUSD": None},
        "crops": crops, "notPainted": {t: "no attempt" for t in asked if t not in painted}, "cheat": {"disqualified": False}, "raw": raw}))
    return try_dir


def fixtures(root):
    src = Path(root) / "source.png"
    picture(src, 99)
    reg = Path(root) / "SUBJECTS.json"
    reg.write_text(json.dumps({"subjects": [{"id": "subj", "class": {"plain": "pencil under wash, faint"}}]}))
    return src, reg


class StubJudge:
    """Stands in for judge: a sequence scores 2 for Auto's pictures and 4 otherwise; a single picture scores 8 for
    the original, 6 for Auto and 7 otherwise. Records every call."""
    RouteError = J.RouteError

    def __init__(self, broken=None):
        self.calls, self.events, self.broken, self.pairs, self.marks = [], [], broken, [], {}

    def settings(self, env=None):
        return {"route": "local", "label": "open3-local-3x", "panelName": "open3", "reasoning": "off", "panel": list(PANEL), "host": "stub"}

    def record(self, cfg):
        return {"route": "local", "label": cfg["label"], "endpoint": "stub", "panelName": cfg["panelName"], "reasoning": cfg["reasoning"], "panel": cfg["panel"], "digests": {m: "d-" + m for m in PANEL}, "options": {"reasoning": "off", "think": False, "temperature": 0}}

    def wait_turn(self, cfg, model):
        self.events.append(("load", model))

    def unload(self, cfg, model):
        self.events.append(("unload", model))

    def post(self, cfg, model, content, max_tokens, num_ctx):
        self.calls.append((model, len([c for c in content if c["type"] == "image_url"]), num_ctx))
        if model == self.broken:
            return "not json", {}
        text = content[0]["text"]
        imgs = [c for c in content if c["type"] == "image_url"]
        if '"likeness"' in text:
            # the original and the painting together: Auto's is a likeness of 1, any other painting's 4
            self.pairs.append([c["image_url"]["url"] for c in imgs])
            return json.dumps({"likeness": 1 if self.marks.get(imgs[1]["image_url"]["url"]) == "Auto" else 4, "why": "the same cat"}), {"prompt_tokens": 7}
        if len(imgs) > 1:
            s = 2 if "Auto" in self.which else 4
            return json.dumps({"sequence": {"human": s > 3, "why": "because"}, "snapshots": [{"pct": 0, "score": s, "tells": ["c"] if s < 3 else []} for _ in imgs[1:]]}), {"prompt_tokens": 10}
        v = {"orig": 8, "Auto": 6}.get(self.which, 7)
        return json.dumps({"composition_values": v, "edges_detail": v, "marks_texture": v, "overall": v}), {"prompt_tokens": 5}


class Readings(unittest.TestCase):
    def test_rubric_is_in_the_repo_and_hashed(self):
        text, h = R.load_rubric(str(HERE.parent / "docs" / "human-ness-rubric.md"))
        self.assertIn("(j) texture arriving as a dump", text)
        self.assertNotIn(R.RUBRIC_CUT, text)
        self.assertEqual(len(h), 64)

    def test_rubric_missing_or_reshaped_is_refused(self):
        with tempfile.TemporaryDirectory() as d:
            with self.assertRaisesRegex(R.Refusal, "not at"):
                R.load_rubric(os.path.join(d, "none.md"))
            p = os.path.join(d, "r.md"); Path(p).write_text("a rubric with no reply format")
            with self.assertRaisesRegex(R.Refusal, "not the rubric"):
                R.load_rubric(p)

    def test_twelve_evenly_spaced_snapshots_then_the_finished_sheet(self):
        with tempfile.TemporaryDirectory() as d:
            src, reg = fixtures(d)
            f = make_run(d, "r", "auto", reg, src, frames=27)
            s = R.snapshots(str(f / "plate" / "painting.png"))
            self.assertEqual(len(s), 13)
            self.assertEqual([os.path.basename(x) for x, _ in s[:3]], ["f0002.webp", "f0004.webp", "f0006.webp"])
            self.assertEqual(s[-1], (str(f / "plate" / "painting.png"), 100))
            self.assertEqual(s[5][1], round(100 * 12 / 26))
            old = R.frames_for(str(f / "plate" / "painting.png"), "film13")
            self.assertEqual((old["snapshots"], old["drawing"], old["firstWash"], old["opening"]), (s, None, None, str(f / "plate" / "f0000.webp")))

    def test_ten_stills_in_progress_from_the_first_wash_the_drawing_before_the_finished_sheet_after(self):
        with tempfile.TemporaryDirectory() as d:
            src, reg = fixtures(d)
            f = make_run(d, "r", "auto", reg, src, frames=41, drawn=4)
            g = R.frames_for(str(f / "plate" / "painting.png"))
            self.assertEqual(g["scheme"], "progress10")
            self.assertEqual(g["opening"], str(f / "plate" / "f0000.webp"))
            # this film nears its finish by one even step a frame, so progress is the frame's place: 5/40 at the first wash
            self.assertEqual(g["firstWash"], {"frame": 5, "pct": round(100 * 5 / 40)})
            self.assertEqual(g["drawing"], (str(f / "plate" / "f0004.webp"), 10), "the last frame before the first wash")
            self.assertEqual(len(g["snapshots"]), 11, "ten in progress, then the finished sheet")
            self.assertEqual(os.path.basename(g["snapshots"][0][0]), "f0005.webp", "the first of the ten is the first wash")
            want = [5] + [4 + k * 36 / 10 for k in range(1, 10)]   # equal steps of progress from the sheet before the first wash; the tenth is nine tenths of the way
            self.assertTrue(all(abs(i - w) <= 1 for i, w in zip(g["frames"], want)), (g["frames"], want))
            self.assertLess(g["frames"][-1], 40, "the last still is before the finished sheet")
            self.assertEqual(g["snapshots"][-1], (str(f / "plate" / "painting.png"), 100), "the finished sheet is shown last")
            self.assertTrue(all(abs(p - 100 * i / 40) <= 1 for (_, p), i in zip(g["snapshots"][:10], g["frames"])), "each still is labelled with its measured progress")
            with self.assertRaisesRegex(R.Refusal, "--snapshots: one of"):
                R.frames_for(str(f / "plate" / "painting.png"), "eleven")
            with self.assertRaisesRegex(R.Refusal, "wash10 .* was replaced .* by progress10"):
                R.frames_for(str(f / "plate" / "painting.png"), "wash10")

    def painted(self, d, name, moments, strokes=120):
        """A film of one painting of `strokes` strokes, each a transparent glaze over a block of the paper, stopped after
        the stroke counts in `moments` (0 is the paper; the last is the finished sheet). Returns the painting's file."""
        f = Path(d) / name; (f / "plate").mkdir(parents=True)
        rng = np.random.default_rng(5)
        blocks = [(int(rng.integers(0, 56)), int(rng.integers(0, 76)), rng.uniform(0.75, 0.97, 3)) for _ in range(strokes)]
        def sheet(n):
            a = np.full((96, 72, 3), 238.0)
            for x, y, c in blocks[:n]:
                a[y:y + 20, x:x + 16] *= c
            return np.rint(a).astype(np.uint8)
        fr = []
        for i, n in enumerate(moments):
            Image.fromarray(sheet(n)).save(f / "plate" / f"f{i:04d}.webp", lossless=True)
            fr.append({"src": f"f{i:04d}.webp", "position": i / (len(moments) - 1), "stage": "paper" if n == 0 else "finished" if i == len(moments) - 1 else "paint"})
        (f / "plate" / "frames.json").write_text(json.dumps({"frames": fr}))
        Image.fromarray(sheet(strokes)).save(f / "plate" / "painting.png")
        return str(f / "plate" / "painting.png")

    def test_the_same_painting_filmed_at_two_densities_gives_the_same_stills_within_one_frame(self):
        with tempfile.TemporaryDirectory() as d:
            dense, sparse = list(range(0, 121)), list(range(0, 121, 3))
            shown = {}
            for name, moments in (("dense", dense), ("sparse", sparse)):
                g = R.frames_for(self.painted(d, name, moments))
                shown[name] = [moments[i] for i in g["frames"]]   # the strokes on the sheet in each still
            self.assertEqual(len(shown["dense"]), 10)
            # the sparse film has a frame every third stroke: a still may fall on its next frame, never further
            self.assertTrue(all(0 <= s - e <= 3 for e, s in zip(shown["dense"], shown["sparse"])), shown)
            # by frame number, as the stills were chosen before, the same two films would have agreed too, but only
            # because both are even: a film recorded densely in its first half is the case that moved the old stills
            uneven = list(range(0, 60)) + list(range(60, 121, 6))
            g = R.frames_for(self.painted(d, "uneven", uneven))
            got = [uneven[i] for i in g["frames"]]
            self.assertTrue(all(0 <= s - e <= 6 for e, s in zip(shown["dense"], got)), (shown["dense"], got))
            by_index = [uneven[1 + round(k * (len(uneven) - 2) / 9)] for k in range(10)]
            self.assertGreater(max(abs(s - e) for e, s in zip(shown["dense"], by_index)), 12, "frame numbers would have judged other moments")

    def test_strokes_that_leave_no_mark_do_not_move_the_stills(self):
        with tempfile.TemporaryDirectory() as d:
            plain = list(range(0, 121))
            # the same painting padded: forty frames of strokes that change nothing after the first wash, and forty more late
            padded = plain[:2] + [1] * 40 + plain[2:100] + [99] * 40 + plain[100:]
            a = R.frames_for(self.painted(d, "plain", plain)); b = R.frames_for(self.painted(d, "padded", padded))
            self.assertEqual([plain[i] for i in a["frames"]], [padded[i] for i in b["frames"]], "the same ten moments of the painting")
            self.assertEqual([p for _, p in a["snapshots"]], [p for _, p in b["snapshots"]], "and the same progress labels")

    def test_progress_is_the_share_of_the_finished_picture_on_the_sheet_and_never_goes_back(self):
        with tempfile.TemporaryDirectory() as d:
            # strokes 0..10, then a passage that goes away from the finish (frames showing fewer strokes), then on to the end
            moments = list(range(0, 61)) + [40, 30] + list(range(61, 121))
            painting = self.painted(d, "back", moments)
            dd, fr = R.film(painting)
            p = R.progress(dd, fr)
            self.assertEqual((p[0], p[-1]), (0.0, 1.0)); self.assertTrue(all(b >= a for a, b in zip(p, p[1:])))
            self.assertEqual(p[61], p[60]); self.assertEqual(p[62], p[60])
            self.assertEqual(R.stills([0, .1, .2, .3, .4, .5, .6, .7, .8, .9, .95, 1], 1, 10), list(range(1, 11)))
            self.assertEqual(R.stills([0, .1] + [.1] * 12 + [1], 1, 10), [1, 2] + list(range(6, 14)), "a film that leaps at its end: ten frames of their own, the first wash first, all before the finish")
            with self.assertRaisesRegex(R.Refusal, "9 frames from the first wash .frame 1. to just before the finished sheet; the 10 stills need at least 10"):
                R.stills([0] + [.5] * 9 + [1], 1, 10)

    def test_nothing_drawn_before_the_first_wash_no_drawing_frame(self):
        with tempfile.TemporaryDirectory() as d:
            src, reg = fixtures(d)
            f = make_run(d, "r", "auto", reg, src, frames=30, drawn=0)
            g = R.frames_for(str(f / "plate" / "painting.png"))
            self.assertIsNone(g["drawing"]); self.assertEqual(g["firstWash"]["frame"], 1); self.assertEqual(len(g["snapshots"]), 11)
            # masking fluid alone is not a drawing
            doc = json.loads((f / "plate" / "frames.json").read_text())
            self.assertEqual(R.first_wash([{"stage": "paper"}, {"stage": "frisket"}, {"stage": "paint"}]), (2, False))
            self.assertEqual(R.first_wash([{"stage": "paper"}, {"stage": "frisket"}, {"stage": "drawing"}, {"stage": "paint"}, {"stage": "drawing"}]), (3, True))
            self.assertEqual(len(doc["frames"]), 30)

    def test_the_first_wash_is_read_from_the_film_never_guessed(self):
        with tempfile.TemporaryDirectory() as d:
            src, reg = fixtures(d)
            old = make_run(d, "old", "auto", reg, src, frames=27, stages=False)
            with self.assertRaisesRegex(R.Refusal, "records no wash.*never guessed.*--snapshots film13"):
                R.frames_for(str(old / "plate" / "painting.png"))
            self.assertEqual(len(R.frames_for(str(old / "plate" / "painting.png"), "film13")["snapshots"]), 13, "an old film is still scored the old way")
            short = make_run(d, "short", "auto", reg, src, frames=14, drawn=6)
            with self.assertRaisesRegex(R.Refusal, "6 frames from the first wash .frame 7. to just before the finished sheet; the 10 stills need at least 10"):
                R.frames_for(str(short / "plate" / "painting.png"))
        # the kit's film: each frame counts the brush strokes on the sheet; pen or pencil before the first is drawing
        kit = [{"stage": "paper", "strokes": 0, "brush": 0}, {"stage": "painting", "strokes": 2, "brush": 0}, {"stage": "painting", "strokes": 4, "brush": 1}, {"stage": "dried", "strokes": 4, "brush": 1}]
        self.assertEqual(R.first_wash(kit), (2, True))
        self.assertEqual(R.first_wash([kit[0], {"stage": "painting", "strokes": 2, "brush": 2}]), (1, False))
        with self.assertRaisesRegex(R.Refusal, "kit film that does not record its brush strokes.*film13"):
            R.first_wash([{"stage": "paper"}, {"stage": "painting", "strokes": 2}, {"stage": "finished"}])
        with self.assertRaisesRegex(R.Refusal, "starts with a wash"):
            R.first_wash([{"stage": "paint"}, {"stage": "paint"}])

    def test_the_opening_is_the_untouched_paper_shown_and_not_scored(self):
        with tempfile.TemporaryDirectory() as d:
            src, reg = fixtures(d)
            f = make_run(d, "r", "auto", reg, src, frames=27)
            self.assertEqual(R.opening(str(f / "plate" / "painting.png")), str(f / "plate" / "f0000.webp"))
            self.assertIn("It is context only: do not score it.", R.SEQ); self.assertIn("It is context only: do not score it.", R.SEQ_PROGRESS)
            with_drawing = R.sequence_prompt("progress10", "RUBRIC", "watercolour", 12, True)
            self.assertIn("Then come 12 snapshots", with_drawing); self.assertIn("first the drawing as it stood just before the first wash, then 10 snapshots of the painting in progress, from the first wash to just before the finish, and last the finished sheet", with_drawing)
            self.assertNotIn("the drawing as it stood", R.sequence_prompt("progress10", "RUBRIC", "watercolour", 11, False))
            self.assertNotIn("original", with_drawing.replace("RUBRIC", ""), "human-ness is blind to the original")
            self.assertEqual(R.sequence_prompt("film13", "RUBRIC", "watercolour", 13, False), R.SEQ.format(rubric="RUBRIC", n=13, style="watercolour"), "the earlier scheme's prompt is unchanged")
            self.assertNotEqual(R.prompt_hashes("RUBRIC")["sequence"], R.prompt_hashes("RUBRIC", "film13")["sequence"], "a kept reading of one scheme is never reused for the other")

    def test_a_film_that_does_not_start_with_the_paper_is_refused(self):
        with tempfile.TemporaryDirectory() as d:
            src, reg = fixtures(d)
            f = make_run(d, "old", "auto", reg, src)
            doc = json.loads((f / "plate" / "frames.json").read_text())
            doc["frames"][0].pop("stage")
            (f / "plate" / "frames.json").write_text(json.dumps(doc))
            with self.assertRaisesRegex(R.Refusal, "does not start with the untouched paper"):
                R.opening(str(f / "plate" / "painting.png"))

    def test_no_film_short_film_or_missing_frame_is_refused(self):
        with tempfile.TemporaryDirectory() as d:
            src, reg = fixtures(d)
            with self.assertRaisesRegex(R.Refusal, "no film"):
                R.snapshots(str(make_run(d, "a", "x", reg, src, film=False) / "plate" / "painting.png"))
            with self.assertRaisesRegex(R.Refusal, "needs at least 14"):
                R.snapshots(str(make_run(d, "b", "x", reg, src, frames=10) / "plate" / "painting.png"))
            f = make_run(d, "c", "x", reg, src)
            os.remove(f / "plate" / "f0003.webp")
            with self.assertRaisesRegex(R.Refusal, "not there"):
                R.snapshots(str(f / "plate" / "painting.png"))

    def test_replies_parse_or_are_rejected(self):
        ok = '```json\n{"sequence":{"human":false,"why":"x"},"snapshots":[{"score":7,"tells":["(c)","Z"]},{"score":0}]}```'
        r = R.parse_sequence(ok, 2)
        self.assertEqual([s["score"] for s in r["snapshots"]], [5.0, 1.0])
        self.assertEqual(r["snapshots"][0]["tells"], ["c"])
        self.assertIsNone(R.parse_sequence(ok, 3))
        self.assertIsNone(R.parse_sequence("no", 2))
        self.assertEqual(R.parse_single('x {"composition_values":3,"edges_detail":4,"marks_texture":5,"overall":12}')["overall"], 10.0)
        self.assertIsNone(R.parse_single('{"overall":5}'))

    def test_ask_retries_then_gives_up_with_a_reason(self):
        replies = iter([RuntimeError("down"), ("junk", {}), ('{"composition_values":1,"edges_detail":1,"marks_texture":1,"overall":2}', {"prompt_tokens": 3})])
        def post(m, c):
            x = next(replies)
            if isinstance(x, Exception):
                raise x
            return x
        r, why = R.ask(post, "m", [], R.parse_single)
        self.assertEqual(r["overall"], 2.0)
        r, why = R.ask(lambda m, c: ("junk", {}), "m", [], R.parse_single)
        self.assertIsNone(r); self.assertIn("no valid reply", why)

    def test_human_ness_is_the_mean_of_the_twelve_film_snapshots(self):
        film = [1, 1, 1, 1, 3, 3, 3, 3, 5, 5, 5, 5]
        by = {m: [seq_reading(film + [5], human=(m == "j1"))] * 3 for m in PANEL}
        h = R.human(by, PANEL)
        self.assertAlmostEqual(h["meanOf5"], 3.0)
        self.assertAlmostEqual(h["percent"], 60.0)
        self.assertEqual(h["thirds"], [1.0, 3.0, 5.0])
        self.assertEqual(h["tells"], {"c": 39}); self.assertEqual(h["tellsOf"], 39)
        self.assertEqual((h["yes"], h["of"], h["sequenceHuman"]), (3, 9, False))
        self.assertEqual(h["faults"], [])
        self.assertEqual((h["scheme"], h["drawing"]), ("film13", None))

    def test_human_ness_is_the_mean_of_the_ten_in_progress_the_drawing_and_the_finished_sheet_stand_beside(self):
        ten = [1, 1, 1, 3, 3, 3, 3, 5, 5, 5]
        by = {m: [seq_reading([2] + ten + [4])] * 3 for m in PANEL}
        h = R.human(by, PANEL, "progress10", True)
        self.assertAlmostEqual(h["meanOf5"], 3.0); self.assertAlmostEqual(h["percent"], 60.0)
        self.assertEqual((h["drawing"], h["finished"]), (2.0, 4.0), "both scored and reported")
        self.assertEqual(h["thirds"], [1.0, 3.0, 5.0], "stills 1-3, 4-7, 8-10")
        self.assertEqual(len(h["perSnapshot"]), 12); self.assertEqual(h["judges"], {m: 3.0 for m in PANEL})
        low = R.human({m: [seq_reading([1] + ten + [1])] * 3 for m in PANEL}, PANEL, "progress10", True)
        self.assertEqual(low["meanOf5"], h["meanOf5"], "neither the drawing frame's score nor the finished sheet's moves human-ness")
        none = R.human({m: [seq_reading(ten + [5])] * 3 for m in PANEL}, PANEL, "progress10", False)
        self.assertAlmostEqual(none["meanOf5"], 3.0); self.assertIsNone(none["drawing"]); self.assertEqual(none["finished"], 5.0)

    def test_likeness_is_its_own_reading_of_the_original_and_the_painting_together(self):
        self.assertIn("The first is an original picture. The second is a painting made of it", R.LIKENESS)
        self.assertIn("not a copy", R.LIKENESS); self.assertIn("do not judge how well it is painted", R.LIKENESS)
        self.assertEqual(R.parse_likeness('```json\n{"likeness": 4, "why": "same cat, cooler colour"}\n```'), {"likeness": 4.0, "why": "same cat, cooler colour"})
        self.assertIsNone(R.parse_likeness('{"likeness": 9}')); self.assertIsNone(R.parse_likeness("it looks alike"))
        mk = lambda v: {"likeness": v, "why": "w"}
        k = R.likeness({"j1": [mk(4), mk(5), mk(2)], "j2": [mk(3)] * 3, "j3": [mk(5)] * 3}, PANEL)
        self.assertAlmostEqual(k["score"], 4.0); self.assertEqual((k["flagged"], k["judges"]["j1"]), (False, 4))
        low = R.likeness({m: [mk(1), mk(1), mk(2)] for m in PANEL}, PANEL)
        self.assertEqual((low["score"], low["flagged"]), (1.0, True), "at the bottom of the scale: flagged")
        short = R.likeness({"j1": [mk(4)] * 3}, PANEL)
        self.assertIsNone(short["score"]); self.assertEqual(len(short["faults"]), 2)

    def test_a_judge_short_of_three_readings_empties_the_figure(self):
        by = {m: [seq_reading([4] * 13)] * 3 for m in PANEL}
        by["j2"] = [by["j2"][0], None, by["j2"][0]]
        h = R.human(by, PANEL)
        self.assertIsNone(h["percent"]); self.assertEqual(h["faults"], ["j2: 2 of 3 valid readings"])
        q = R.quality({"j1": [{"overall": 5, "composition_values": 5, "edges_detail": 5, "marks_texture": 5}] * 3}, PANEL)
        self.assertIsNone(q["score"]); self.assertEqual(len(q["faults"]), 2)

    def test_quality_is_the_mean_of_the_judges_medians(self):
        mk = lambda v: {"overall": v, "composition_values": v, "edges_detail": v, "marks_texture": v}
        q = R.quality({"j1": [mk(5), mk(6), mk(9)], "j2": [mk(7)] * 3, "j3": [mk(8)] * 3}, PANEL)
        self.assertAlmostEqual(q["score"], 7.0); self.assertEqual(q["spread"], 2)


class Table(unittest.TestCase):
    def rows(self):
        p = lambda i, auto, h, q, c: {"id": i, "label": i, "subject": "s", "auto": auto, "human": {"percent": h, "thirds": [1, 2, 3], "tells": {"c": 2}, "tellsOf": 39, "yes": 0, "of": 9, "why": "w"},
                                      "quality": {"score": q}, "classic": {"mean": c, "metrics": {"value": 1, "edge": 2, "marks": 3}}}
        return [p("auto", True, 40, 6, 5), p("model", False, 70, 9, 6)]

    def test_share_combined_and_the_auto_adjustment(self):
        rows = T.derive(self.rows(), {"s": {"quality": {"score": 8}}})
        a, m = rows
        self.assertAlmostEqual(a["share"], 75); self.assertAlmostEqual(m["share"], 112.5)
        self.assertAlmostEqual(m["combined"], (2 * 70 + 112.5) / 3)
        self.assertAlmostEqual(m["adjusted"]["humanness"], 30 / 60)
        self.assertAlmostEqual(m["adjusted"]["quality"], 3 / 4)
        self.assertAlmostEqual(m["adjusted"]["classic"], 1 / 5)
        self.assertEqual(a["adjusted"]["note"], "Auto itself")

    def test_headroom_never_under_a_fifth_of_the_scale(self):
        self.assertAlmostEqual(T.headroom_adjusted(10, 9, 10), 0.5)

    def test_no_auto_is_said(self):
        rows = T.derive(self.rows()[1:], {"s": {"quality": {"score": 8}}})
        self.assertIn("0 Auto paintings", rows[0]["adjusted"]["note"])

    def test_the_table_states_what_is_missing(self):
        rows = T.derive(self.rows(), {"s": {"quality": {"score": 8}}})
        rows[1]["cheat"] = {"risk": 0.6, "level": "high", "review": True, "hfCorr": 0.7, "hfCeiling": 0.645, "strokes": 5, "strokeCeiling": 9, "parts": {"progression": 0.2}}
        rows[1]["usage"] = {"session": {"lookUnits": {"spent": 2, "budget": 5}, "steps": {"taken": 9, "budget": 1000}, "toolCalls": 4, "wallMinutes": 3}, "model": {"tokens": 100, "costUSD": None}, "budget": {}}
        md = T.markdown({"written": "now", "series": "new series", "judge": {"label": "L", "route": "local", "endpoint": "e", "panel": PANEL},
                         "rubric": {"path": "r", "sha256": "f" * 64}, "prompts": {"sequence": "a" * 64, "single": "b" * 64}, "weights": T.WEIGHTS,
                         "readings": 3, "snapshots": 12, "faults": ["x: short"], "originals": {"s": {"quality": {"score": 8}}}, "paintings": rows})
        self.assertIn("## Faults first\n\n- x: short", md)
        self.assertIn("| model | 70% | 112% (9.00 of 10) | **84%** | none | +0.50 | +0.75 |", md)
        self.assertIn("none: no cheat-risk record", md)
        self.assertIn("none: no usage.json", md)
        self.assertIn("0.60 high, REVIEW; fine-detail copy 0.700 of 0.645 allowed OVER", md)
        self.assertIn("rendering units 2 of 5; steps 9 of 1000; tool calls 4; tokens 100; cost not reported", md)


class Route(unittest.TestCase):
    TAGS = {"JUDGE_LOCAL_TAGS": "zai-org/GLM-5.3-Flash=glm-5.3-flash:test"}

    def test_one_named_panel_is_the_default_on_every_route(self):
        local = J.settings(dict(self.TAGS))
        hosted = J.settings({"JUDGE_ROUTE": "openrouter", "OPENROUTER_API_KEY": "k"})
        self.assertEqual(local["route"], "local")
        self.assertEqual(local["panel"], hosted["panel"]); self.assertEqual(local["panel"], list(J.PANELS["open3"]["models"]))
        self.assertEqual((local["panelName"], hosted["panelName"], local["reasoning"], hosted["reasoning"]), ("open3", "open3", "low", "low"))
        self.assertEqual((local["label"], hosted["label"]), ("open3-local-3x", "open3-openrouter-3x"))
        # each route serves the same judges under its own names
        self.assertEqual(local["names"], {"zai-org/GLM-5.3-Flash": "glm-5.3-flash:test", "Qwen/Qwen3.8-27B": "qwen3.8:27b-mlx", "google/gemma-4-31b-it": "gemma4:31b-mlx"})

    def test_a_panel_a_route_cannot_serve_is_refused_by_name_never_swapped(self):
        with self.assertRaisesRegex(J.RouteError, "open3 panel cannot be read on the local route: it has no name there for zai-org/GLM-5.3-Flash.*JUDGE_LOCAL_TAGS"):
            J.settings({})
        with self.assertRaisesRegex(J.RouteError, "open3 panel cannot be read on the together route"):
            J.settings({"JUDGE_ROUTE": "together", "TOGETHER_API_KEY": "k"})
        with self.assertRaisesRegex(J.RouteError, "JUDGE_HOSTED_PANEL is gone"):
            J.settings({"JUDGE_ROUTE": "openrouter", "OPENROUTER_API_KEY": "k", "JUDGE_HOSTED_PANEL": "open3"})
        with self.assertRaisesRegex(J.RouteError, "ask for it with JUDGE_PANEL=custom"):
            J.settings({**self.TAGS, "JUDGE_LOCAL_PANEL": "a:1b"})
        with self.assertRaisesRegex(J.RouteError, "JUDGE_PANEL must be one of"):
            J.settings({"JUDGE_PANEL": "mine"})

    def test_any_other_panel_is_asked_for_by_name(self):
        self.assertEqual(J.settings({"JUDGE_PANEL": "local3"})["label"], "local3-local-3x")
        self.assertEqual(J.settings({"JUDGE_PANEL": "local3"})["panel"], list(J.local_route.DEFAULT_PANEL))
        self.assertEqual(J.settings({"JUDGE_PANEL": "j1", "JUDGE_ROUTE": "together", "TOGETHER_API_KEY": "k"})["panel"], list(J.PANELS["j1"]["models"]))
        c = J.settings({"JUDGE_PANEL": "custom", "JUDGE_LOCAL_PANEL": "a:1b,b:2b"})
        self.assertEqual((c["panel"], c["label"]), (["a:1b", "b:2b"], "custom-local-3x"))

    def test_hosted_route_without_a_key_fails_plainly(self):
        for route, key, panel in (("together", "TOGETHER_API_KEY", "j1"), ("openrouter", "OPENROUTER_API_KEY", "open3")):
            with self.assertRaisesRegex(J.RouteError, f"needs {key}, and it is not set"):
                J.settings({"JUDGE_ROUTE": route, "JUDGE_PANEL": panel})
        with self.assertRaisesRegex(J.RouteError, "must be one of"):
            J.settings({"JUDGE_ROUTE": "elsewhere"})

    def test_the_same_reasoning_setting_is_sent_on_both_routes_and_recorded(self):
        hosted = J.settings({"JUDGE_ROUTE": "openrouter", "OPENROUTER_API_KEY": "k"})
        seen = []
        def opener(req, timeout=None):
            seen.append(json.loads(req.data) if req.data else req.full_url)
            return io.BytesIO(json.dumps({"choices": [{"message": {"content": "ok"}}], "usage": {"completion_tokens_details": {"reasoning_tokens": 40}},
                                          "message": {"content": "x"}, "models": [{"name": t, "digest": "d-" + t} for t in ("glm-5.3-flash:test", "qwen3.8:27b-mlx", "gemma4:31b-mlx")]}).encode())
        usage = [J.post(hosted, m, [{"type": "text", "text": "hi"}], opener=opener)[1] for m in hosted["panel"]]
        self.assertEqual([b["model"] for b in seen], ["z-ai/glm-5.3-flash", "qwen/qwen3.8-27b", "google/gemma-4-31b-it"])
        self.assertTrue(all(b["provider"]["zdr"] and b["reasoning"] == {"effort": "low"} and b["max_tokens"] == 1024 + 6000 for b in seen))
        self.assertEqual(usage[0]["reasoning_tokens"], 40, "a hosted judge that reasons all the same reports it")
        local = J.settings(dict(self.TAGS)); seen.clear()
        J.post(local, "zai-org/GLM-5.3-Flash", [{"type": "text", "text": "hi"}], opener=opener)
        self.assertEqual((seen[0]["model"], seen[0]["think"]), ("glm-5.3-flash:test", "low"))
        rl, rh = J.record(local, opener), J.record(hosted)
        for r in (rl, rh):
            self.assertEqual((r["panelName"], r["reasoning"], r["panel"]), ("open3", "low", list(J.PANELS["open3"]["models"])))
        self.assertEqual(rl["digests"]["zai-org/GLM-5.3-Flash"], "d-glm-5.3-flash:test"); self.assertEqual(rh["sentAs"]["Qwen/Qwen3.8-27B"], "qwen/qwen3.8-27b")

    def test_a_dead_judge_is_found_by_one_short_question_before_the_batch(self):
        hosted = J.settings({"JUDGE_ROUTE": "openrouter", "OPENROUTER_API_KEY": "k"})
        def answering(dead):
            def post(cfg, model, content, max_tokens=64, **kw):
                self.assertEqual((content[0]["text"], len(content), max_tokens), (J.PROBE, 1, 64))
                if model == dead.get("refuses"):
                    raise RuntimeError(f"openrouter call failed ({model}): HTTP 400")
                return ("" if model == dead.get("empty") else '```json\n{"ok": true}\n```'), {}
            return post
        self.assertEqual(J.probe(hosted, post=answering({})), list(hosted["panel"]))
        with self.assertRaisesRegex(J.RouteError, r"2 of 3 gave no valid answer(.|\n)*GLM-5.3-Flash: openrouter call failed(.|\n)*HTTP 400(.|\n)*Qwen3.8-27B: an empty reply"):
            J.probe(hosted, post=answering({"refuses": "zai-org/GLM-5.3-Flash", "empty": "Qwen/Qwen3.8-27B"}))
        # the local route is not probed: it would load every model before the first reading
        self.assertEqual(J.probe(J.settings(dict(self.TAGS)), post=answering({"refuses": "zai-org/GLM-5.3-Flash"})), [])

    def test_hosted_call_sends_the_key_but_never_records_it(self):
        cfg = J.settings({"JUDGE_ROUTE": "openrouter", "OPENROUTER_API_KEY": "sekrit-123", "JUDGE_PANEL": "j1"})
        seen = []
        def opener(req, timeout=None):
            seen.append(req)
            return io.BytesIO(json.dumps({"choices": [{"message": {"content": "ok"}}], "usage": {"prompt_tokens": 1}}).encode())
        self.assertEqual(J.post(cfg, "Qwen/Qwen3.5-9B", [{"type": "text", "text": "hi"}], opener=opener)[0], "ok")
        body = json.loads(seen[0].data)
        self.assertEqual(body["model"], "qwen/qwen3.5-9b"); self.assertEqual(body["provider"]["zdr"], True)
        self.assertEqual(seen[0].get_header("Authorization"), "Bearer sekrit-123")
        self.assertNotIn("sekrit", json.dumps(J.record(cfg)))
        def fails(req, timeout=None):
            raise OSError("refused")
        with self.assertRaises(RuntimeError) as e:
            J.post(cfg, "Qwen/Qwen3.5-9B", [], opener=fails, sleep=lambda s: None)
        self.assertNotIn("sekrit", str(e.exception))

    def test_local_call_widens_the_window_and_unloads(self):
        cfg = J.settings({"JUDGE_PANEL": "custom", "JUDGE_LOCAL_PANEL": "m"})
        seen = []
        def opener(req, timeout=None):
            seen.append(json.loads(req.data) if req.data else req.full_url)
            return io.BytesIO(json.dumps({"message": {"content": "x"}, "models": []}).encode())
        J.post(cfg, "m", [{"type": "text", "text": "hi"}], max_tokens=3000, num_ctx=16384, opener=opener)
        self.assertEqual(seen[0]["options"], {"temperature": 0, "num_ctx": 16384, "num_predict": 3000})
        J.unload(cfg, "m", opener=opener)
        self.assertEqual(seen[1], {"model": "m", "keep_alive": 0})

    def test_waits_while_another_job_holds_the_server(self):
        held = iter([["other:1b"], ["m"]])
        said = []
        with mock.patch.object(J, "loaded", lambda cfg, opener=None: next(held)):
            J.wait_turn({"route": "local"}, "m", sleep=lambda s: None, say=lambda *a, **k: said.append(a))
        self.assertEqual(len(said), 1)


class Runs(unittest.TestCase):
    def test_refusals_name_every_bad_input(self):
        with tempfile.TemporaryDirectory() as d:
            src, reg = fixtures(d)
            ok = make_run(d, "ok", "auto", reg, src)
            empty = Path(d) / "empty"; empty.mkdir()
            gone = make_run(d, "gone", "x", reg, Path(d) / "nowhere.png")
            with self.assertRaises(R.Refusal) as e:
                runs.entries([str(ok), str(empty), str(gone), str(ok)])
            m = str(e.exception)
            self.assertIn("holds no painting", m); self.assertIn("is not on disk", m); self.assertIn("ok is given twice", m)

    def test_a_level_one_try_is_read_target_by_target_and_a_target_not_painted_is_kept_as_failed(self):
        with tempfile.TemporaryDirectory() as d:
            bench = Path(d) / "bench"
            t = make_level_one(bench)
            with mock.patch.object(runs, "BENCH", str(bench)):
                es = runs.entries([str(t)])
                self.assertEqual([(e["id"], e["level"], e["subject"], e["author"], bool(e["failed"])) for e in es],
                                 [("neon-m--L1--cat-full", "L1", "subj", "neon-m", False), ("neon-m--L1--dog-full", "L1", "dog", "neon-m", True)])
                ok, gone = es
                self.assertEqual(ok["painting"], str(bench / "work/raw/v3-informed/neon-m/try-1/out/cat-full/final.png"))
                self.assertEqual((ok["target"], ok["style"], ok["label"], ok["commit"]), (str(bench / "v3/targets/cat-full.png"), "watercolor sketch over faint pencil", "Neon (Medium) L1", "abcdef12"))
                self.assertEqual(ok["usage"]["session"]["lookUnits"], {"spent": 2, "budget": 3})
                self.assertIn("no painting: no attempt", gone["failed"])
                # its film is the kit's, in film/ beside final.png: the first wash is read from the brush strokes counted
                g = R.frames_for(ok["painting"])
                self.assertEqual((g["firstWash"]["frame"], os.path.basename(g["drawing"][0]), len(g["snapshots"])), (3, "f0002.webp", 11))
                self.assertEqual(g["opening"], str(bench / "work/raw/v3-informed/neon-m/try-1/out/cat-full/film/f0000.webp"))
                # a runaway stop, a disqualified try and a painting gone from disk are failures with their reason, not refusals
                doc = json.loads((t / "run.json").read_text())
                doc["crops"]["cat-full"]["runawayStop"] = "this painting has taken 99999 water steps"
                (t / "run.json").write_text(json.dumps(doc))
                self.assertIn("stopped as a runaway", runs.entries([str(t)])[0]["failed"])
                doc["crops"]["cat-full"]["runawayStop"] = None; doc["cheat"] = {"disqualified": True, "reason": "2 blocked target read(s) at paint time"}
                (t / "run.json").write_text(json.dumps(doc))
                self.assertIn("disqualified: 2 blocked target read(s)", runs.entries([str(t)])[0]["failed"])
                doc["cheat"] = {"disqualified": False}; doc["settings"]["crops"] = ["cat-full", "bird-full"]
                (t / "run.json").write_text(json.dumps(doc))
                with self.assertRaisesRegex(R.Refusal, "level 1 target bird-full is in neither"):
                    runs.entries([str(t)])

    def test_a_failed_run_and_a_scheduled_run_that_left_nothing_are_kept_never_refused_or_dropped(self):
        with tempfile.TemporaryDirectory() as d:
            src, reg = fixtures(d)
            ok = make_run(d, "ok", "auto", reg, src)
            bad = make_run(d, "subj--neon-m", "neon-m", reg, src, usage={"level": "L3"})
            run = json.loads((bad / "run.json").read_text()); run["failure"] = "nothing handed in: no script of its own had compiled"
            (bad / "run.json").write_text(json.dumps(run))
            nop = make_run(d, "subj--sonnet-m", "sonnet-m", reg, src, usage={"level": 2}); os.remove(nop / "plate" / "painting.png")
            Path(d, "m.json").write_text(json.dumps({"runs": ["ok", "subj--neon-m", "subj--sonnet-m",
                {"folder": "never-made", "subject": "subj", "author": "neon-m", "level": "L4"},
                {"subject": "subj", "author": "hydrogen-m", "level": "L2", "failed": "the session never started: the model's command is not installed"}]}))
            es = runs.entries([os.path.join(d, "m.json")])
            self.assertEqual([(e["id"], e["level"], e["author"], bool(e["failed"])) for e in es],
                             [("ok", "Auto", "auto", False), ("subj--neon-m", "L3", "neon-m", True), ("subj--sonnet-m", "L2", "sonnet-m", True),
                              ("never-made", "L4", "neon-m", True), ("subj--hydrogen-m--L2", "L2", "hydrogen-m", True)])
            self.assertIn("nothing handed in", es[1]["failed"]); self.assertIn("holds no painting", es[2]["failed"]); self.assertIn("left no folder", es[3]["failed"])
            # an input that is not a run at all is still refused by name
            with self.assertRaisesRegex(R.Refusal, "neither a run folder nor a manifest"):
                runs.entries([os.path.join(d, "nowhere")])
            Path(d, "m2.json").write_text(json.dumps([{"subject": "subj"}]))
            with self.assertRaisesRegex(R.Refusal, "names no folder"):
                runs.entries([os.path.join(d, "m2.json")])

    def test_manifest_paths_are_read_from_its_folder(self):
        with tempfile.TemporaryDirectory() as d:
            src, reg = fixtures(d)
            make_run(d, "r", "auto", reg, src)
            Path(d, "m.json").write_text(json.dumps({"runs": [{"folder": "r", "label": "Auto L0"}]}))
            e = runs.entries([os.path.join(d, "m.json")])[0]
            self.assertEqual((e["label"], e["auto"], e["style"]), ("Auto L0", True, "watercolor; the drawing under it: pencil under wash, faint"))


class EndToEnd(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        os.environ["BENCH_CLASSIC_CACHE"] = os.path.join(self.tmp.name, "cache")
        import score as score04
        self.S = score04

    def tearDown(self):
        os.environ.pop("BENCH_CLASSIC_CACHE", None)
        self.tmp.cleanup()

    def test_052_requires_fresh_clock_receipts_for_each_benchmark_level(self):
        fixed = {"id": "fixed", "level": "L2", "usage": {"session": {"clock": {"policy": "author reply time"}}}}
        opened = {"id": "opened", "level": "L4", "usage": {"session": {"clock": {"policy": "author session time"}}}}
        self.S.validate_author_clocks([fixed, opened, {"id": "existing-auto", "level": "Auto"}])
        replay = {"id": "replay", "level": "L2", "usage": {"session": {**fixed["usage"]["session"], "reusedFrom": "earlier"}}}
        with self.assertRaisesRegex(R.Refusal, "legacy, replay"):
            self.S.validate_author_clocks([fixed, {"id": "legacy", "level": "L1"}, replay])
        # a final painted again from this same session's kept hand-in is accepted; one from another subject or author is not
        own = {"id": "ships--sonnet-m--L4", "level": "L4", "subject": "white-ships-1488-qs", "label": "Claude Sonnet 5.5 (medium) L4",
               "usage": {"session": {"clock": {"policy": "author session time"}, "ended": "done",
                                     "reusedFrom": "/w/_waves/sonnet-m--L4--1/white-ships-1488-qs--Claude_Sonnet_5.5__medium_"}}}
        self.S.validate_author_clocks([own])
        other = {**own, "id": "other-subject", "usage": {"session": {**own["usage"]["session"], "reusedFrom": "/w/_waves/x/manet-morisot-fan-crop-qs--Claude_Sonnet_5.5__medium_"}}}
        cut = {**own, "id": "cut-off", "usage": {"session": {**own["usage"]["session"], "ended": "wall clock"}}}
        with self.assertRaisesRegex(R.Refusal, "other-subject, cut-off"):
            self.S.validate_author_clocks([own, other, cut])

    def stub(self, **k):
        j = StubJudge(**k)
        post, lock = j.post, threading.Lock()
        def which_post(cfg, model, content, max_tokens, num_ctx):
            first = next(c for c in content if c["type"] == "image_url")["image_url"]["url"]
            with lock:   # a hosted route reads several at once: `which` is the stub's one slot
                j.which = j.marks.get(first, "orig")
                return post(cfg, model, content, max_tokens, num_ctx)
        j.post = which_post
        return j

    def runs(self):
        d = self.tmp.name
        src, reg = fixtures(d)
        a = make_run(d, "auto-run", "auto", reg, src, cheat={"risk": 0.1, "level": "low", "review": False, "hfCorr": 0.07, "hfCeiling": 0.645, "parts": {"progression": 0}})
        m = make_run(d, "model-run", "astra", reg, src, usage={"level": 2, "session": {"toolCalls": 7}, "model": {"tokens": 5}, "budget": {}})
        return a, m

    def test_the_hosted_route_sees_the_paper_first_as_the_local_one_does(self):
        a, m = self.runs()
        j = self.stub()
        j.settings = lambda env=None: {"route": "openrouter", "label": "open3-openrouter-3x", "panelName": "open3", "reasoning": "off", "panel": list(PANEL), "host": "stub"}
        j.record = lambda cfg: {"route": "openrouter", "label": cfg["label"], "endpoint": "stub", "panelName": "open3", "reasoning": "off", "panel": cfg["panel"], "options": {"reasoning": "off", "temperature": 0}}
        import score_painting as SP
        from common import load_rgb
        paper = {SP.data_uri(load_rgb(str(r / "plate" / "f0000.webp")), 640): r.name for r in (a, m)}
        j.marks = {u: ("Auto" if n == "auto-run" else "model") for u, n in paper.items()}
        firsts, post = [], j.post
        def seen(cfg, model, content, max_tokens, num_ctx):
            imgs = [c["image_url"]["url"] for c in content if c["type"] == "image_url"]
            if len(imgs) > 2: firsts.append(paper.get(imgs[0]) if len(imgs) == 13 else f"{len(imgs)} pictures")
            return post(cfg, model, content, max_tokens, num_ctx)
        j.post = seen
        rc = self.S.main([str(a), str(m), "--out", os.path.join(self.tmp.name, "out")], judge=j, say=lambda *x, **k: None)
        self.assertEqual(rc, 0)
        self.assertTrue(firsts and all(firsts), f"every sequence a hosted judge saw was the paper, then the drawing frame, the ten in progress and the finished sheet: {firsts}")
        self.assertEqual(set(firsts), {"auto-run", "model-run"})

    def test_two_paintings_and_their_original(self):
        a, m = self.runs()
        j = self.stub()
        import score_painting as SP
        from common import load_rgb
        uri = lambda f, px: SP.data_uri(load_rgb(f), px)
        j.marks = {uri(str(a / "plate" / "f0000.webp"), 640): "Auto", uri(str(a / "plate" / "painting.png"), 768): "Auto",
                   uri(str(m / "plate" / "f0000.webp"), 640): "model", uri(str(m / "plate" / "painting.png"), 768): "model"}
        out = os.path.join(self.tmp.name, "out")
        rc = self.S.main([str(a), str(m), "--out", out], judge=j, say=lambda *x, **k: None)
        self.assertEqual(rc, 0)
        res = json.loads(Path(out, "results.json").read_text())
        by = {p["id"]: p for p in res["paintings"]}
        self.assertAlmostEqual(by["auto-run"]["human"]["percent"], 40.0)
        self.assertAlmostEqual(by["model-run"]["human"]["percent"], 80.0)
        self.assertAlmostEqual(res["originals"]["subj"]["quality"]["score"], 8.0)
        self.assertAlmostEqual(by["model-run"]["share"], 87.5)
        self.assertAlmostEqual(by["model-run"]["combined"], (160 + 87.5) / 3)
        self.assertAlmostEqual(by["model-run"]["adjusted"]["humanness"], 40 / 60)
        self.assertIsNotNone(by["model-run"]["classic"]["mean"])
        self.assertEqual(by["model-run"]["label"], "astra L2")
        self.assertEqual(res["weights"], {"humanness": 2, "quality": 1})
        self.assertEqual((res["judge"]["label"], res["judge"]["panelName"], res["judge"]["reasoning"]), ("open3-local-3x", "open3", "off"))
        self.assertEqual(res["rubric"]["path"], "bench/docs/human-ness-rubric.md")
        self.assertIn("new series", res["series"])
        # 3 judges x (2 sequences + 3 single pictures + 2 likeness pairs) x 3 readings; a sequence is the opening, the drawing frame, the ten and the finished sheet, in the wider window
        self.assertEqual(len(j.calls), 63)
        self.assertEqual({(n, c) for _, n, c in j.calls}, {(13, 16384), (1, 8192), (2, 8192)})
        # likeness: the judges are shown the original first and the finished painting second, and nothing else is
        self.assertEqual({tuple(x) for x in j.pairs}, {(uri(str(Path(self.tmp.name) / "source.png"), 768), uri(str(r / "plate" / "painting.png"), 768)) for r in (a, m)})
        self.assertAlmostEqual(by["model-run"]["likeness"]["score"], 4.0); self.assertEqual(by["model-run"]["likeness"]["flagged"], False)
        self.assertEqual((by["auto-run"]["likeness"]["score"], by["auto-run"]["likeness"]["flagged"]), (1.0, True))
        self.assertAlmostEqual(by["model-run"]["combined"], (160 + 87.5) / 3, msg="likeness is not in the combined figure")
        self.assertEqual(res["pictureLongSidePx"], {"stills": 640, "alone": 768, "likeness": 768})
        self.assertEqual((res["snapshots"], res["snapshotScheme"]["name"]), (10, "progress10"))
        self.assertIn("NOT comparable", res["series"]); self.assertIn("NOT comparable", res["snapshotScheme"]["note"])
        p = by["model-run"]
        self.assertEqual((os.path.basename(p["drawingFrame"]["file"]), p["firstWash"]["frame"], len(p["snapshots"])), ("f0003.webp", 4, 11))
        self.assertEqual(os.path.basename(p["snapshots"][0]["file"]), "f0004.webp"); self.assertEqual(p["snapshots"][-1], {"file": p["painting"], "pct": 100, "finished": True})
        self.assertEqual(p["snapshots"][0]["frame"], 4); self.assertLess(p["snapshots"][9]["frame"], 19)
        self.assertAlmostEqual(p["human"]["drawing"], 4.0); self.assertAlmostEqual(p["human"]["finished"], 4.0); self.assertEqual(len(p["human"]["perSnapshot"]), 12)
        self.assertIn("progress", res["snapshotScheme"]["spacedBy"])
        self.assertEqual(j.events, [(e, m_) for m_ in PANEL for e in ("load", "unload")])
        md = Path(out, "SCORES.md").read_text()
        self.assertIn("LIKENESS (of 5; not in combined)", md); self.assertIn("| 4.0 of 5 |", md); self.assertIn("1.0 of 5 **FLAGGED: at the bottom of the scale", md)
        self.assertIn("- None: every reading has all its judges.", md)
        self.assertIn("HUMAN-NESS (mean of 10 stills in progress, from the first wash to just before the finish, % of 5)", md)
        self.assertIn("the drawing frame, before the first wash (of 5; not in the mean)", md); self.assertIn("the finished sheet (of 5; not in the mean)", md); self.assertIn("NOT comparable with scores under film13", md)
        # the earlier scheme by its name: the opening, twelve and the finished sheet, kept apart from the new readings
        j13 = self.stub(); j13.marks = j.marks
        out13 = os.path.join(self.tmp.name, "out13")
        self.assertEqual(self.S.main([str(a), str(m), "--out", out13, "--snapshots", "film13"], judge=j13, say=lambda *x, **k: None), 0)
        self.assertEqual({(n, c) for _, n, c in j13.calls}, {(14, 16384), (1, 8192), (2, 8192)})
        res13 = json.loads(Path(out13, "results.json").read_text())
        self.assertEqual((res13["snapshots"], res13["snapshotScheme"]["name"], res13["paintings"][0]["drawingFrame"]), (12, "film13", None))
        self.assertNotEqual(res13["prompts"]["sequence"], res["prompts"]["sequence"])
        md13 = Path(out13, "SCORES.md").read_text()
        self.assertIn("HUMAN-NESS (mean of 12 film snapshots, % of 5)", md13); self.assertIn("scheme film13, the first one", md13); self.assertNotIn("drawing frame", md13)
        # a second run reuses every kept reading
        j2 = self.stub(); j2.marks = j.marks
        self.assertEqual(self.S.main([str(a), str(m), "--out", out], judge=j2, say=lambda *x, **k: None), 0)
        self.assertEqual(j2.calls, [])
        # the same folder, the other scheme: nothing kept is reused
        j3 = self.stub(); j3.marks = j.marks
        self.assertEqual(self.S.main([str(a), str(m), "--out", out, "--snapshots", "film13"], judge=j3, say=lambda *x, **k: None), 0)
        self.assertEqual(len([1 for _, n, _c in j3.calls if n == 14]), 18, "every sequence is read again under the other scheme")

    def test_a_kept_reading_is_reused_only_for_the_same_panel_route_options_and_pictures(self):
        a, m = self.runs()
        out = os.path.join(self.tmp.name, "out")
        run = lambda j, *more: self.S.main([str(a), str(m), "--out", out, *more], judge=j, say=lambda *x, **k: None)
        j = self.stub(); j.marks = {}
        self.assertEqual(run(j), 0); n = len(j.calls); self.assertGreater(n, 0)
        again = self.stub(); again.marks = {}
        self.assertEqual(run(again), 0); self.assertEqual(again.calls, [], "the same scoring again reuses every reading")
        # each of these changes what a reply could be: nothing kept is reused
        changes = {"route": lambda r: {**r, "route": "openrouter"}, "endpoint": lambda r: {**r, "endpoint": "elsewhere"}, "panel name": lambda r: {**r, "panelName": "other"},
                   "options": lambda r: {**r, "options": {**r["options"], "think": True}}, "reasoning": lambda r: {**r, "reasoning": "low"},
                   "model digest": lambda r: {**r, "digests": {**r["digests"], "j1": "d-new"}}, "served name": lambda r: {**r, "sentAs": {"j1": "j1:other"}}}
        for what, change in changes.items():
            jx = self.stub(); jx.marks = {}; rec = jx.record
            jx.record = lambda cfg, change=change, rec=rec: change(rec(cfg))
            self.assertEqual(run(jx), 0)
            # (the last: only j1 is served under another name, and j2's and j3's kept readings are theirs again)
            self.assertEqual(len(jx.calls), n // 3 if what == "served name" else n, f"a different {what} reads again")
        back = self.stub(); back.marks = {}
        self.assertEqual(run(back), 0); self.assertEqual(len(back.calls), n // 3, "back to the first settings: j1's readings, kept under the other name, are read again")
        # a changed picture
        from PIL import Image as I
        I.new("RGB", (60, 80), (9, 9, 9)).save(m / "plate" / "painting.png")
        jp = self.stub(); jp.marks = {}
        self.assertEqual(run(jp), 0)
        self.assertEqual(len(jp.calls), 27, "only the changed painting is read again: alone (9), beside its original (9), and its sequence, which shows the finished sheet (9)")

    def test_fresh_reads_again_and_a_repeat_is_kept_apart_for_a_noise_measurement(self):
        a, m = self.runs()
        out = os.path.join(self.tmp.name, "out")
        run = lambda j, *more: self.S.main([str(a), str(m), "--out", out, *more], judge=j, say=lambda *x, **k: None)
        j = self.stub(); j.marks = {}
        self.assertEqual(run(j), 0); n = len(j.calls)
        f = self.stub(); f.marks = {}
        self.assertEqual(run(f, "--fresh"), 0); self.assertEqual(len(f.calls), n, "--fresh reuses nothing")
        r2 = self.stub(); r2.marks = {}
        self.assertEqual(run(r2, "--repeat", "2"), 0); self.assertEqual(len(r2.calls), n, "a repeat shares no reading with repeat 1")
        one, two = json.loads(Path(out, "results.json").read_text()), json.loads(Path(out, "results-repeat-2.json").read_text())
        self.assertEqual((one["repeat"], two["repeat"]), (1, 2))
        self.assertTrue(Path(out, "readings", "model-run", "r2").is_dir()); self.assertIn("repeat 2 of the same paintings", Path(out, "SCORES-repeat-2.md").read_text())
        r2b = self.stub(); r2b.marks = {}
        self.assertEqual(run(r2b, "--repeat", "2"), 0); self.assertEqual(r2b.calls, [], "the same repeat again is the same scoring")
        k1 = json.loads(Path(out, "readings", "model-run", "single-j1-1.json").read_text())["cacheKey"]
        k2 = json.loads(Path(out, "readings", "model-run", "r2", "single-j1-1.json").read_text())["cacheKey"]
        self.assertNotEqual(k1, k2)

    def test_every_level_into_one_scoring_and_one_summary_a_failed_run_counted(self):
        """Auto, level 1 (the kit's own output), levels 2, 3 and 4 (painter runs), and a level 4 run that failed:
        one bench:score04, then bench:summary04 over what it wrote."""
        import subprocess
        d = self.tmp.name
        src, reg = fixtures(d)
        bench = Path(d) / "bench"
        l1 = make_level_one(bench, asked=("cat-full",))
        auto = make_run(d, "subj--auto", "auto", reg, src)
        l2 = make_run(d, "subj--neon-m", "neon-m", reg, src, usage={"level": "L2"})
        l3 = make_run(d, "subj--neon-m--L3", "neon-m", reg, src, usage={"level": "L3"})
        l4 = make_run(d, "subj--neon-m--L4", "neon-m", reg, src, usage={"level": "L4"})
        run = json.loads((l4 / "run.json").read_text()); run["failure"] = "nothing handed in: no script of its own had compiled"
        (l4 / "run.json").write_text(json.dumps(run))
        j = self.stub(); j.marks = {}
        out = os.path.join(d, "out")
        with mock.patch.object(runs, "BENCH", str(bench)):
            rc = self.S.main([str(auto), str(l1), str(l2), str(l3), str(l4), "--out", out], judge=j, say=lambda *x, **k: None)
        self.assertEqual(rc, 0)
        res = json.loads(Path(out, "results.json").read_text())
        by = {p["id"]: p for p in res["paintings"]}
        self.assertEqual({i: (p["level"], bool(p["failed"])) for i, p in by.items()},
                         {"subj--auto": ("Auto", False), "neon-m--L1--cat-full": ("L1", False), "subj--neon-m": ("L2", False), "subj--neon-m--L3": ("L3", False), "subj--neon-m--L4": ("L4", True)})
        self.assertEqual({p["subject"] for p in res["paintings"]}, {"subj"}, "level 1's target is scored under the picture's own id")
        self.assertIsNotNone(by["neon-m--L1--cat-full"]["combined"]); self.assertEqual(by["neon-m--L1--cat-full"]["style"], by["subj--neon-m"]["style"], "one picture, one style told to the judges")
        self.assertEqual(len(res["originals"]), 2, "level 1's target is its own file of the picture: read as an original of its own")
        self.assertEqual(res["failedRuns"], [{"id": "subj--neon-m--L4", "subject": "subj", "author": "neon-m", "level": "L4", "why": "nothing handed in: no script of its own had compiled"}])
        md = Path(out, "SCORES.md").read_text()
        self.assertIn("## Failed runs", md); self.assertIn("**FAILED** (counts as the bottom of the scale)", md)
        # the summary: every level of the model against Auto, the failed level 4 counted as 0
        repo = HERE.parent.parent
        r = subprocess.run(["node", str(repo / "bench" / "scripts" / "summary04.mjs"), os.path.join(out, "results.json")], capture_output=True, text=True, cwd=repo)
        self.assertEqual(r.returncode, 0, r.stderr)
        sm = Path(out, "SUMMARY.md").read_text()
        self.assertIn("1 failed run counted", r.stdout)
        self.assertIn("| Subject | Auto | L1 | L2 | L3 | L4 |", sm); self.assertIn("0 (failed)", sm)
        self.assertIn("- neon-m L4, subj: nothing handed in", sm)
        row = next(l for l in sm.splitlines() if l.startswith("| subj |"))
        self.assertNotIn("not run", row, "all four levels and Auto are in the one row")

    def test_a_broken_judge_is_named_and_the_exit_is_not_clean(self):
        a, m = self.runs()
        j = self.stub(broken="j3"); j.marks = {}
        out = os.path.join(self.tmp.name, "out")
        self.assertEqual(self.S.main([str(a), str(m), "--out", out], judge=j, say=lambda *x, **k: None), 1)
        res = json.loads(Path(out, "results.json").read_text())
        self.assertIsNone(res["paintings"][0]["human"]["percent"])
        self.assertIn("j3: 0 of 3 valid readings", "\n".join(res["faults"]))

    def test_a_painting_without_a_film_is_refused_before_any_judge(self):
        a, m = self.runs()
        os.remove(m / "plate" / "frames.json")
        j = self.stub(); j.marks = {}
        err = io.StringIO()
        with mock.patch("sys.stderr", err):
            rc = self.S.main([str(a), str(m), "--out", os.path.join(self.tmp.name, "out")], judge=j)
        self.assertEqual(rc, 2); self.assertEqual(j.calls, [])
        self.assertIn("model-run: no film", err.getvalue())


class HostedJudge:
    """A fake hosted panel (route openrouter): replies depend only on what is asked (so the order they come back in
    cannot change a figure), each call takes a little while at random, and every call in flight is counted."""
    RouteError = J.RouteError

    def __init__(self, delay=0.02, fail_first=0):
        self.lock, self.calls, self.flying, self.most, self.most_all, self.delay = threading.Lock(), [], {}, {}, 0, delay
        self.fail_first, self.failed = fail_first, 0
        import random
        self.rng = random.Random(7)

    def settings(self, env=None):
        return {"route": "openrouter", "label": "open3-openrouter-3x", "panelName": "open3", "reasoning": "low", "panel": list(PANEL), "host": "stub"}

    def record(self, cfg):
        return {"route": "openrouter", "label": cfg["label"], "endpoint": "stub", "panelName": "open3", "reasoning": "low", "panel": cfg["panel"], "digests": None, "options": {"reasoning": "low", "temperature": 0}}

    def wait_turn(self, cfg, model):
        raise AssertionError("a hosted route never waits for a local model")

    unload = wait_turn

    def post(self, cfg, model, content, max_tokens, num_ctx):
        with self.lock:
            self.calls.append(model)
            self.flying[model] = self.flying.get(model, 0) + 1
            self.most[model] = max(self.most.get(model, 0), self.flying[model])
            self.most_all = max(self.most_all, sum(self.flying.values()))
            wait = self.delay * self.rng.random()
            fail = self.failed < self.fail_first
            self.failed += fail
        try:
            time.sleep(wait)
            if fail:
                raise RuntimeError("openrouter call failed: HTTP 429")
            imgs = [c["image_url"]["url"] for c in content if c["type"] == "image_url"]
            v = 1 + int(R.sha(model + "".join(imgs))[:4], 16) % 4   # 1 to 4, fixed by the judge and the pictures
            if '"likeness"' in content[0]["text"]:
                return json.dumps({"likeness": v, "why": "w"}), {}
            if len(imgs) > 1:
                return json.dumps({"sequence": {"human": v > 2, "why": "w"}, "snapshots": [{"score": v, "tells": []} for _ in imgs[1:]]}), {}
            return json.dumps({k: v + 4 for k in R.CRITERIA + ("overall",)}), {}
        finally:
            with self.lock:
                self.flying[model] -= 1


class Parallel(unittest.TestCase):
    """The hosted route reads every judge at once, several readings each, and the result is the sequential one."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        os.environ["BENCH_CLASSIC_CACHE"] = os.path.join(self.tmp.name, "cache")
        import score as score04
        self.S = score04
        d = self.tmp.name
        src, reg = fixtures(d)
        self.runs = [str(make_run(d, "auto-run", "auto", reg, src)), str(make_run(d, "model-run", "astra", reg, src)), str(make_run(d, "third-run", "neon", reg, src))]

    def tearDown(self):
        os.environ.pop("BENCH_CLASSIC_CACHE", None)
        self.tmp.cleanup()

    def run_(self, j, out, *more):
        return self.S.main([*self.runs, "--out", os.path.join(self.tmp.name, out), *more], judge=j, say=lambda *x, **k: None)

    def readings(self, out):
        """Every kept reading file, minus the time it took."""
        base, got = Path(self.tmp.name, out, "readings"), {}
        for f in sorted(base.rglob("*.json")):
            r = json.loads(f.read_text()); r.pop("seconds")
            got[str(f.relative_to(base))] = r
        return got

    def results(self, out):
        r = json.loads(Path(self.tmp.name, out, "results.json").read_text()); r.pop("written")
        return json.dumps(r, sort_keys=True).replace(os.path.join(self.tmp.name, out), "OUT")

    def test_every_judge_at_once_and_no_more_than_the_bound_for_each(self):
        j = HostedJudge()
        self.assertEqual(self.run_(j, "out", "--concurrency", "4"), 0)
        self.assertEqual(len(j.calls), 3 * (3 * 3 + 1) * 3, "3 judges x (3 paintings x 3 jobs + 1 original) x 3 readings")
        self.assertEqual(max(j.most.values()), 4, f"each judge had up to 4 readings in flight, never more: {j.most}")
        self.assertGreater(j.most_all, 4, "the judges read at the same time, not one after another")
        one = HostedJudge()
        self.assertEqual(self.run_(one, "out1", "--concurrency", "1"), 0)
        self.assertEqual(set(one.most.values()), {1})

    def test_the_same_results_and_the_same_files_as_one_at_a_time(self):
        self.assertEqual(self.run_(HostedJudge(delay=0.03), "fast", "--concurrency", "8"), 0)
        self.assertEqual(self.run_(HostedJudge(delay=0), "slow", "--concurrency", "1"), 0)
        self.assertEqual(self.results("fast"), self.results("slow"))
        self.assertEqual(self.readings("fast"), self.readings("slow"))
        res = json.loads(Path(self.tmp.name, "fast", "results.json").read_text())
        self.assertEqual([p["id"] for p in res["paintings"]], ["auto-run", "model-run", "third-run"], "rows in the order given, whatever finished first")
        self.assertNotIn("inProgress", res)

    def test_kept_readings_are_reused_under_the_same_keys(self):
        j = HostedJudge()
        self.assertEqual(self.run_(j, "out"), 0); n = len(j.calls)
        again = HostedJudge()
        self.assertEqual(self.run_(again, "out"), 0); self.assertEqual(again.calls, [], "every kept reading is reused")
        for f in Path(self.tmp.name, "out", "readings", "model-run").glob("single-j2-*.json"):
            f.unlink()
        some = HostedJudge()
        self.assertEqual(self.run_(some, "out"), 0); self.assertEqual(some.calls, ["j2"] * 3, "only the readings not kept are read")
        fresh = HostedJudge()
        self.assertEqual(self.run_(fresh, "out", "--fresh"), 0); self.assertEqual(len(fresh.calls), n)

    def test_a_reading_that_fails_at_first_is_tried_again(self):
        j = HostedJudge(fail_first=5)
        self.assertEqual(self.run_(j, "out"), 0, "five early failures are retried and every figure is whole")
        self.assertEqual(len(j.calls), 90 + 5)

    def test_results_are_written_as_each_painting_completes(self):
        seen, write = [], self.S.write
        def watch(path, text):
            write(path, text)
            if path.endswith("results.json"):
                r = json.loads(Path(path).read_text())   # what a page reading it now would see
                seen.append(((r.get("inProgress") or {}).get("paintingsScored"), [p["id"] for p in r["paintings"]]))
        with mock.patch.object(self.S, "write", watch):
            self.assertEqual(self.run_(HostedJudge(), "out", "--concurrency", "2"), 0)
        self.assertEqual(seen, [(1, ["auto-run"]), (2, ["auto-run", "model-run"]), (None, ["auto-run", "model-run", "third-run"])])
        self.assertEqual([f.name for f in Path(self.tmp.name, "out").iterdir() if f.name.endswith(".tmp")], [], "written whole: no half file is left")

    def test_the_local_route_still_reads_one_judge_at_a_time(self):
        j = HostedJudge()
        j.settings = lambda env=None: {"route": "local", "label": "open3-local-3x", "panelName": "open3", "reasoning": "low", "panel": list(PANEL), "host": "stub"}
        events = []
        j.wait_turn = lambda cfg, m: events.append(("load", m))
        j.unload = lambda cfg, m: events.append(("unload", m))
        self.assertEqual(self.run_(j, "out", "--concurrency", "8"), 0)
        self.assertEqual(max(j.most.values()), 1); self.assertEqual(j.most_all, 1)
        self.assertEqual(j.calls, sorted(j.calls, key=PANEL.index), "every reading of one judge before the next")
        self.assertEqual(events, [(e, m) for m in PANEL for e in ("load", "unload")])

    def test_a_busy_server_is_retried_with_backoff_and_its_wait_honoured(self):
        cfg = J.settings({"JUDGE_ROUTE": "openrouter", "OPENROUTER_API_KEY": "k"})
        import urllib.error
        codes, slept = iter([429, 503, 429]), []
        def opener(req, timeout=None):
            c = next(codes, None)
            if c:
                raise urllib.error.HTTPError(req.full_url, c, "busy", {"Retry-After": "7"} if c == 503 else {}, None)
            return io.BytesIO(json.dumps({"choices": [{"message": {"content": "ok"}}], "usage": {}}).encode())
        self.assertEqual(J.post(cfg, "Qwen/Qwen3.8-27B", [], opener=opener, sleep=slept.append)[0], "ok")
        self.assertEqual(len(slept), 3); self.assertEqual(slept[1], 7.0, "the server's Retry-After is waited")
        self.assertTrue(2 <= slept[0] <= 2.5 and 8 <= slept[2] <= 10, slept)
        bad, slept = [], []
        def refuses(req, timeout=None):
            bad.append(1); raise urllib.error.HTTPError(req.full_url, 400, "no", {}, None)
        with self.assertRaisesRegex(RuntimeError, "HTTP 400"):
            J.post(cfg, "Qwen/Qwen3.8-27B", [], opener=refuses, sleep=slept.append)
        self.assertEqual((len(bad), slept), (1, []), "a refusal is not retried")
        self.assertEqual(J.backoff(10, rand=lambda: 0), 60.0)

    def test_progress_cache_reuses_and_invalidates_on_change(self):
        real_progress = R.progress
        calls = []
        def spy(d, frames, side=R.PROGRESS_SIDE):
            calls.append(d)
            return real_progress(d, frames, side=side)
        with mock.patch.object(R, "progress", side_effect=spy):
            self.assertEqual(self.run_(HostedJudge(), "pcache"), 0)
            first_calls = len(calls)
            self.assertEqual(first_calls, 3, "each painting's progress measured once on first run")
            self.assertTrue(Path(self.tmp.name, "pcache", ".progress-cache.json").is_file())
            self.assertEqual(self.run_(HostedJudge(), "pcache"), 0)
            self.assertEqual(len(calls), first_calls, "second run reuses cached progress with zero frame decoding")
            # Touch one film's frames.json so its stat signature changes and forces a re-measure
            fj = Path(self.tmp.name, "model-run", "plate", "frames.json")
            fj.write_text(fj.read_text() + " ")
            self.assertEqual(self.run_(HostedJudge(), "pcache"), 0)
            self.assertEqual(len(calls), first_calls + 1, "modified film invalidates only its own cache entry")

    def test_open2_panel_matches_on_local_mlx_and_openrouter(self):
        cloud = J.settings({"JUDGE_ROUTE": "openrouter", "OPENROUTER_API_KEY": "k", "JUDGE_PANEL": "open2"})
        local = J.settings({"JUDGE_ROUTE": "local", "JUDGE_PANEL": "open2"})
        self.assertEqual(cloud["panel"], ["Qwen/Qwen3.8-27B", "google/gemma-4-31b-it"])
        self.assertEqual(local["panel"], ["Qwen/Qwen3.8-27B", "google/gemma-4-31b-it"])
        self.assertEqual(cloud["reasoning"], "medium")
        self.assertEqual(local["reasoning"], "medium")
        self.assertEqual(cloud["names"], {"Qwen/Qwen3.8-27B": "qwen/qwen3.8-27b", "google/gemma-4-31b-it": "google/gemma-4-31b-it"})
        self.assertEqual(local["names"], {"Qwen/Qwen3.8-27B": "qwen3.8-27b-4bit", "google/gemma-4-31b-it": "gemma-4-31b-8bit"})

    def test_profile_06_gemma4_focal_crop_and_tightened_rubric(self):
        # 1. gemma4 panel matches local MLX and OpenRouter at medium reasoning
        cloud = J.settings({"JUDGE_ROUTE": "openrouter", "OPENROUTER_API_KEY": "k", "JUDGE_PANEL": "gemma4"})
        local = J.settings({"JUDGE_ROUTE": "local", "JUDGE_PANEL": "gemma4"})
        self.assertEqual(cloud["panel"], ["google/gemma-4-31b-it"])
        self.assertEqual(local["panel"], ["google/gemma-4-31b-it"])
        self.assertEqual(local["names"], {"google/gemma-4-31b-it": "gemma-4-31b-8bit"})
        self.assertEqual(cloud["reasoning"], "medium")

        # 2. Tightened 0.6 human-ness rubric parses cleanly and accepts tells (k) and (l)
        rtext, rsha = R.load_rubric(self.S.RUBRIC_06)
        self.assertIn("(k)", rtext)
        self.assertIn("(l)", rtext)
        self.assertEqual(R.tells(["(k)", "L", "a", "Z"]), ["a", "k", "l"])

        # 3. focal_crop_box finds a high-detail focal quadrant deterministically
        from PIL import Image, ImageDraw
        im = Image.new("RGB", (200, 160), (240, 240, 240))
        dr = ImageDraw.Draw(im)
        for i in range(0, 60, 4):
            dr.line([(100 + i, 20), (100 + i, 90)], fill=(20, 30, 40), width=1)
        box = R.focal_crop_box(im)
        self.assertEqual(len(box), 4)
        self.assertTrue(0.0 <= box[0] < box[2] <= 1.0 and 0.0 <= box[1] < box[3] <= 1.0)
        self.assertGreater(box[2], 0.65, f"expected focal box over textured right-top region, got {box}")

        # 4. 5-image versus-auto-crop Job swaps (A_whole, A_crop) <-> (B_whole, B_crop) on even readings
        f_orig = Path(self.tmp.name, "orig-crop-test.png")
        im.save(f_orig)
        f_cand = Path(self.tmp.name, "model-run", "plate", "painting.png")
        f_auto = Path(self.tmp.name, "auto-run", "plate", "painting.png")
        seen_uri = lambda f, px, b=None: f"u:{Path(f).parent.name}:{px}:{b}"
        jb = self.S.Job("m", "single",
                        [(str(f_orig), 768), (str(f_cand), 768), (str(f_cand), 640, box), (str(f_auto), 768), (str(f_auto), 640, box)],
                        ["t0", "t1", "t2", "t3", "t4"], 8192, 1024, R.parse_versus_auto, seen_uri, alternate_ab=True)
        u1 = [x["image_url"]["url"] for x in jb.content(1) if x["type"] == "image_url"]
        u2 = [x["image_url"]["url"] for x in jb.content(2) if x["type"] == "image_url"]
        self.assertEqual(u1[0], u2[0], "original stays Image 1")
        self.assertEqual((u1[1], u1[2]), (u2[3], u2[4]), "even reading swaps Painting A pair to B slot")
        self.assertEqual((u1[3], u1[4]), (u2[1], u2[2]), "even reading swaps Painting B pair to A slot")

        # 5. End-to-end --profile 0.6 sequence includes unscored 1:1 finish crop & versus-auto-crop quality
        seen_counts = {"sequence": [], "single": []}
        class CropJudge(HostedJudge):
            def settings(self, env=None):
                return {"route": "openrouter", "label": "gemma4-openrouter-3x", "panelName": "gemma4", "reasoning": "medium", "panel": ["google/gemma-4-31b-it"], "host": "stub"}
            def post(self, cfg, model, content, max_tokens=1024, num_ctx=8192):
                imgs = [x for x in content if x["type"] == "image_url"]
                txt = "\n".join(x["text"] for x in content if x["type"] == "text")
                if "Opening:" in txt:
                    seen_counts["sequence"].append(len(imgs))
                    # 10 progress stills + finished = 11 scored (plus opening + 1:1 finish zoom = 13 images total)
                    n_snaps = txt.count("Snapshot ")
                    return json.dumps({"sequence": {"human": True, "why": "organic"}, "snapshots": [{"pct": i * 10, "score": 4, "tells": ["k"] if i == 1 else []} for i in range(n_snaps)]}), {"prompt_tokens": 10}
                if "Painting A" in txt:
                    seen_counts["single"].append(len(imgs))
                    return json.dumps({"score_a": 7.5, "score_b": 6.5, "winner": "A", "why": "cleaner crop"}), {"prompt_tokens": 10}
                if "9.0/10 REFERENCE" in txt:
                    seen_counts["single"].append(len(imgs))
                    return json.dumps({"wash_craft": 6.5, "value_light": 6.5, "colour_harmony": 6.5, "overall": 6.5, "critique": "ok"}), {"prompt_tokens": 10}
                return json.dumps({"likeness": 4, "why": "close"}), {"prompt_tokens": 10}

        # Add fresh author-clock receipts so --profile 0.6 admits model-run and third-run
        for name in ("model-run", "third-run"):
            uj = Path(self.tmp.name, name, "usage.json")
            u = json.loads(uj.read_text()) if uj.exists() else {}
            u.setdefault("session", {})["clock"] = {"policy": "author reply time"}
            uj.write_text(json.dumps(u))
        self.assertEqual(self.run_(CropJudge(), "out06", "--profile", "0.6"), 0)
        res06 = json.loads(Path(self.tmp.name, "out06", "results.json").read_text())
        self.assertEqual(res06["profile"], "0.6")
        self.assertEqual(res06["qualityMode"], "versus-auto-crop")
        self.assertEqual(res06["combinedMode"], "gated")
        self.assertTrue(res06["rubric"]["path"].endswith("human-ness-rubric-06.md"))
        self.assertIn(5, seen_counts["single"], "candidate vs auto sends 5 images (orig + A whole/crop + B whole/crop)")
        self.assertIn(4, seen_counts["single"], "auto standalone sends 4 images (orig whole/crop + cand whole/crop)")
        self.assertTrue(all(n >= 12 for n in seen_counts["sequence"]), f"sequence should include opening + snapshots without false-sharpening 1:1 crop, got {seen_counts['sequence']}")
        md06 = Path(self.tmp.name, "out06", "SCORES.md").read_text()
        self.assertIn("# 0.6 scores", md06)
        self.assertIn("whole + 1:1 focal crop", md06)
        # the headline Elo section and the judges' position bias are written; without pairwise process readings
        # (--human-mode sequence) no painting is on the ladder, and each says why
        self.assertIn("elo", res06)
        self.assertIn("Headline: Elo against Auto", md06)
        self.assertIn("position bias", md06)
        self.assertTrue(all("process" in s["why"] for s in res06["elo"]["skipped"]))
        self.assertTrue(all(r.get("paintingSha") for r in res06["paintings"] if not r.get("failed")))

    def test_fairness_balanced_ab_no_silent_fallback_and_backend_warnings(self):
        # H4: balanced_ab=True averages (A/B, B/A) pairs across 4 readings, removing 2:1 position bias
        biased = {"j1": [
            {"overall": 8.0, "autoScore": 6.0, "diffVsAuto": 2.0, "win": "cand"},  # rep 1: cand is A (+1 bias)
            {"overall": 6.0, "autoScore": 8.0, "diffVsAuto": -2.0, "win": "auto"},  # rep 2: cand is B (-1 bias)
            {"overall": 8.0, "autoScore": 6.0, "diffVsAuto": 2.0, "win": "cand"},  # rep 3: cand is A
            {"overall": 6.0, "autoScore": 8.0, "diffVsAuto": -2.0, "win": "auto"},  # rep 4: cand is B
        ]}
        q4 = R.quality(biased, ["j1"], balanced_ab=True)
        self.assertEqual(q4["faults"], [])
        self.assertAlmostEqual(q4["score"], 7.0)
        self.assertAlmostEqual(q4["diffVsAuto"], 0.0)
        self.assertAlmostEqual(q4["winPct"], 50.0)
        self.assertTrue(q4["balancedAB"])
        # Fewer than 4 readings faults cleanly in balanced_ab mode
        q3 = R.quality({"j1": biased["j1"][:3]}, ["j1"], balanced_ab=True)
        self.assertIsNone(q3["score"])
        self.assertTrue(q3["faults"])

        # H5: versus-auto-crop refuses non-Auto painting if Auto baseline is absent (never silently falls back)
        import score as S
        src_img = str(Path(self.tmp.name, "source.png"))
        fake_entry = {"id": "m1", "subject": "subj", "auto": False, "painting": src_img, "target": src_img,
                      "style": "watercolor", "opening": src_img, "drawing": None, "snapshots": [(src_img, 100)]}
        with self.assertRaises(R.Refusal):
            S.jobs_for([fake_entry], {}, "rubric", lambda f, px, b=None: "u", quality_mode="versus-auto-crop", crop_box_of=lambda _: (0, 0, 1, 1))

        # H3: cross-GPU adapters in the same subject surface backendWarnings in results.json
        (Path(self.tmp.name, "auto-run", "plate", "backend.json")).write_text(json.dumps({"backend": "gpu", "adapter": "apple m5 max"}))
        (Path(self.tmp.name, "model-run", "plate", "backend.json")).write_text(json.dumps({"backend": "gpu", "adapter": "nvidia l40s"}))
        for name in ("model-run", "third-run"):
            uj = Path(self.tmp.name, name, "usage.json")
            u = json.loads(uj.read_text()) if uj.exists() else {}
            u.setdefault("session", {})["clock"] = {"policy": "author reply time"}
            uj.write_text(json.dumps(u))

        class PairJudge(HostedJudge):
            def settings(self, env=None):
                return {"route": "openrouter", "label": "pair-stub", "panelName": "open2", "reasoning": "medium", "panel": ["j1"], "host": "stub"}
            def post(self, cfg, model, content, max_tokens=2000, num_ctx=8192):
                txt = "\n".join(x["text"] for x in content if x["type"] == "text")
                if "Opening:" in txt:
                    n_snaps = txt.count("Snapshot ")
                    return json.dumps({"sequence": {"human": True, "why": "ok"}, "snapshots": [{"pct": i * 10, "score": 4, "tells": []} for i in range(n_snaps)]}), {"prompt_tokens": 10}
                if "Painting A" in txt:
                    return json.dumps({"score_a": 8.0, "score_b": 6.0, "winner": "A", "why": "a"}), {"prompt_tokens": 10}
                if "9.0/10 REFERENCE" in txt:
                    return json.dumps({"wash_craft": 5.5, "value_light": 5.5, "colour_harmony": 5.5, "overall": 5.5, "critique": "auto"}), {"prompt_tokens": 10}
                return json.dumps({"likeness": 4, "why": "ok"}), {"prompt_tokens": 10}

        self.assertEqual(self.run_(PairJudge(), "out-fair", "--profile", "0.6"), 0)
        res = json.loads(Path(self.tmp.name, "out-fair", "results.json").read_text())
        self.assertTrue(any("mixed GPU adapters" in w for w in res.get("backendWarnings", [])))
        # C1: Auto's row sits on the scale its candidates were scored on (7.0, Auto's mean in the side-by-side
        # readings), never on the scale of its reading alone (5.5, kept beside as anchoredScore)
        auto_row = next(r for r in res["paintings"] if r["auto"])
        cands = [r for r in res["paintings"] if not r["auto"] and not r["failed"] and r["subject"] == auto_row["subject"]]
        self.assertTrue(cands)
        self.assertAlmostEqual(auto_row["quality"]["score"], 7.0)
        self.assertAlmostEqual(auto_row["quality"]["anchoredScore"], 5.5)
        self.assertEqual((auto_row["quality"]["scale"], auto_row["quality"]["fromComparisons"]), ("versus-auto", len(cands)))
        self.assertAlmostEqual(auto_row["quality"]["judges"]["j1"], 7.0)
        self.assertAlmostEqual(auto_row["share"], 70.0)
        for c in cands:   # a candidate's margin over Auto's row is the margin its own readings gave it
            self.assertAlmostEqual(c["quality"]["score"] - auto_row["quality"]["score"], c["quality"]["diffVsAuto"])
            self.assertAlmostEqual(c["deltaAuto"], c["combined"] - auto_row["combined"], places=2)

    def test_auto_takes_its_score_from_the_side_by_side_readings_of_its_subject(self):
        import score as S
        q = lambda score, auto=None, diffs=None, judges=None: {"score": score, "judges": judges or {}, "criteria": None, "spread": 0.2, "faults": [],
                                                                **({"autoScore": auto, "diffVsAuto": round(score - auto, 3), "diffJudges": diffs or {}, "winPct": 50.0} if auto is not None else {})}
        row = lambda id_, subject, quality, auto=False, failed=None, h=65.0: {"id": id_, "subject": subject, "auto": auto, "failed": failed, "quality": quality, "human": {"percent": h}}
        rows = [row("a1", "s1", q(4.4, judges={"j1": 4.0, "j2": 4.8}), auto=True),
                row("m1", "s1", q(7.0, 6.0, {"j1": 1.5, "j2": 0.5}, {"j1": 7.0, "j2": 7.0})),
                row("m2", "s1", q(5.0, 7.0, {"j1": -2.5, "j2": -1.5}, {"j1": 5.0, "j2": 5.0})),
                row("m3", "s1", {"score": None, "judges": {}, "criteria": None, "spread": None, "faults": []}, failed="no painting"),
                row("a2", "s2", q(5.0, judges={"j1": 5.0, "j2": 5.0}), auto=True),
                row("a3", "s3", {"score": None, "judges": {}, "criteria": None, "spread": None, "faults": ["j1: 1 of 3 readings"]}, auto=True),
                row("m4", "s3", q(6.0, 6.5))]
        S.calibrate_auto(rows)
        a1, a2, a3 = rows[0]["quality"], rows[4]["quality"], rows[5]["quality"]
        # the mean of Auto's scores beside m1 and m2 (6.0, 7.0), each judge likewise; the failed run adds nothing
        self.assertEqual((a1["score"], a1["scale"], a1["fromComparisons"]), (6.5, "versus-auto", 2))
        self.assertEqual(a1["judges"], {"j1": 6.5, "j2": 6.5})
        self.assertEqual((a1["anchoredScore"], a1["anchoredJudges"]), (4.4, {"j1": 4.0, "j2": 4.8}))
        self.assertAlmostEqual(a1["spread"], 0.0)
        # an Auto with no candidate beside it keeps its reading alone, and says so
        self.assertEqual((a2["score"], a2["scale"], a2["fromComparisons"], a2["anchoredScore"]), (5.0, "anchored", 0, 5.0))
        # an Auto whose own reading faulted stays empty: a fault is never papered over
        self.assertIsNone(a3["score"])
        self.assertNotIn("scale", a3)
        # the candidates are not touched, and a second pass changes nothing (the reading alone is not lost)
        self.assertEqual((rows[1]["quality"]["score"], rows[1]["quality"]["diffVsAuto"]), (7.0, 1.0))
        before = json.dumps(rows)
        S.calibrate_auto(rows)
        self.assertEqual(json.dumps(rows), before)

        # a results document scored the old way is re-derived without a judge: Auto's share, combined and every
        # candidate's deltaAuto move to the one scale; the document given is not changed
        old = {"qualityMode": "versus-auto-crop", "combinedMode": "gated", "gateFloor": 65.0, "weights": dict(T.WEIGHTS), "originals": {},
               "paintings": [row("a1", "s1", q(4.4, judges={"j1": 4.0, "j2": 4.8}), auto=True, h=52.0), row("m1", "s1", q(7.0, 6.0, {"j1": 1.5, "j2": 0.5}, {"j1": 7.0, "j2": 7.0}), h=65.0)]}
        T.derive(old["paintings"], {}, quality_mode="versus-auto-crop", combined_mode="gated")
        self.assertAlmostEqual(old["paintings"][1]["deltaAuto"], 70.0 - 44.0 * 0.8, places=2)   # the inflated margin
        new = S.recalibrated(old)
        self.assertAlmostEqual(new["paintings"][0]["share"], 60.0)
        self.assertAlmostEqual(new["paintings"][0]["combined"], 48.0)
        self.assertAlmostEqual(new["paintings"][1]["deltaAuto"], 22.0, places=2)
        self.assertAlmostEqual(old["paintings"][0]["quality"]["score"], 4.4)
        blind = {"qualityMode": "blind", "paintings": [row("a1", "s1", q(4.4), auto=True)]}
        self.assertEqual(S.recalibrated(blind), blind)


class TestHumanVersusAuto(unittest.TestCase):
    def test_parse_and_aggregate_balanced_ab_human(self):
        r1 = R.parse_human_versus_auto('{"score_a": 4.2, "score_b": 3.4, "winner": "A", "why": "organic wet washes"}', cand_is_a=True)
        r2 = R.parse_human_versus_auto('{"score_a": 3.6, "score_b": 4.0, "winner": "B", "why": "cleaner order"}', cand_is_a=False)
        self.assertEqual((r1["meanOf5"], r1["autoScore"], r1["win"]), (4.2, 3.4, "cand"))
        self.assertEqual((r2["meanOf5"], r2["autoScore"], r2["win"]), (4.0, 3.6, "cand"))
        self.assertIsNone(R.parse_human_versus_auto('{"score_a": 9.0, "score_b": 3.0}'))  # out of 1..5 range

        by_j = {
            "j1": [r1, r2, r1, r2],
            "j2": [
                R.parse_human_versus_auto('{"score_a": 3.8, "score_b": 3.2, "winner": "A"}', True),
                R.parse_human_versus_auto('{"score_a": 3.2, "score_b": 3.8, "winner": "B"}', False),
                R.parse_human_versus_auto('{"score_a": 3.6, "score_b": 3.4, "winner": "A"}', True),
                R.parse_human_versus_auto('{"score_a": 3.4, "score_b": 3.6, "winner": "B"}', False),
            ],
        }
        h = R.human_versus_auto(by_j, ["j1", "j2"])
        self.assertEqual(h["faults"], [])
        self.assertTrue(h["balancedAB"])
        self.assertAlmostEqual(h["meanOf5"], 3.9, places=3)
        self.assertAlmostEqual(h["percent"], 78.0, places=2)
        self.assertAlmostEqual(h["autoScore"], 3.4, places=3)
        self.assertEqual(h["winPct"], 100.0)

    def test_progress_log_shows_every_reading_kind(self):
        # 2026-12-12: the A/B film reply has no `snapshots`; the progress line crashed the whole batch on it
        import score as S
        self.assertEqual(S.reading_display("sequence", {"ok": True, "meanOf5": 4.0, "autoScore": 3.5, "win": "cand"}), "4.0 vs Auto 3.5")
        self.assertEqual(S.reading_display("sequence", {"ok": True, "snapshots": [{"score": 3}, {"score": 4}]}), [3, 4])
        self.assertEqual(S.reading_display("single", {"ok": True, "overall": 5.2}), 5.2)
        self.assertEqual(S.reading_display("likeness", {"ok": True, "likeness": 4}), 4)
        self.assertEqual(S.reading_display("sequence", {"ok": False, "error": "timeout"}), "FAILED timeout")

    def test_contact_sheet_and_calibrate_auto_human(self):
        import score as S
        from PIL import Image
        with tempfile.TemporaryDirectory() as td:
            imgs = []
            for i in range(6):
                p = os.path.join(td, f"f{i}.png")
                Image.new("RGB", (120, 90), (200 - i * 20, 180, 160)).save(p)
                imgs.append((p, f"{i*20}%"))
            out = R.make_contact_sheet(imgs, os.path.join(td, "sheet.jpg"), cols=3, cell_px=64)
            self.assertTrue(os.path.isfile(out))
            im = Image.open(out)
            self.assertGreater(im.size[0], 180)
            self.assertGreater(im.size[1], 120)

        rows = [
            {"id": "auto", "subject": "s1", "auto": True, "failed": None, "human": {"meanOf5": 2.8, "percent": 56.0, "judges": {"j1": 2.6, "j2": 3.0}}},
            {"id": "m1", "subject": "s1", "auto": False, "failed": None, "human": {"meanOf5": 4.0, "percent": 80.0, "autoScore": 3.5, "judges": {"j1": 4.0, "j2": 4.0}, "diffJudges": {"j1": 0.4, "j2": 0.6}}},
        ]
        S.calibrate_auto_human(rows)
        self.assertAlmostEqual(rows[0]["human"]["meanOf5"], 3.5, places=3)
        self.assertAlmostEqual(rows[0]["human"]["percent"], 70.0, places=2)
        self.assertEqual(rows[0]["human"]["soloPercent"], 56.0)
        self.assertEqual(rows[0]["human"]["fromComparisons"], 1)


if __name__ == "__main__":
    unittest.main()
