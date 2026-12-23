"""Tests for strict humanness (bench/scorer/humanness.py): strip/close-ups views, measured half
reproducing process-judge/all-measures.json through ruler_score() to 1e-6, private examples refusal
without UNPAINT_HUMAN_EXAMPLES, judged half through judge.py, penalty curve, and stroke machine-order
check via bench/guard/command-humanity.mjs. Standard library unittest.
   python3 -m unittest bench/scorer/humanness-test.py"""
import json
import math
import os
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

import humanness as H  # noqa: E402
import readings as R  # noqa: E402

try:
    import numpy as _np  # noqa: F401
    import PIL as _pil  # noqa: F401
    import scipy as _scipy  # noqa: F401

    HAS_IMAGE_DEPS = True
except ImportError:
    HAS_IMAGE_DEPS = False


def _find_process_judge():
    candidates = [
        os.environ.get("UNPAINT_PROCESS_JUDGE"),
        os.path.normpath(os.path.join(REPO, "..", "process-judge")),
        os.path.normpath(os.path.join(REPO, "work", "process-judge")),
    ]
    for c in candidates:
        if c and os.path.isfile(os.path.join(c, "all-measures.json")) and os.path.isdir(os.path.join(c, "all")):
            return c
    return None


def _rr_reference(v, q):
    """Reference rr() formula from final.py using coefficients dict q."""
    keys, lo, hi, md, w = q["keys"], q["lo"], q["hi"], q["md"], q["w"]
    xs = [md[i] if (v[c] is None or (isinstance(v[c], float) and math.isnan(v[c]))) else float(v[c]) for i, c in enumerate(keys)]
    cs = [min(hi[i], max(lo[i], xs[i])) for i in range(len(keys))]
    os_ = [min(abs(xs[i] - cs[i]) / (hi[i] - lo[i]), 2.0) for i in range(len(keys))]
    feats = [(cs[i] - lo[i]) / (hi[i] - lo[i]) - 0.5 for i in range(len(keys))] + [sum(os_) / len(os_) * 4.0]
    dot = sum(f * wi for f, wi in zip(feats, w))
    return float(100.0 * (dot - q["bot"]) / (q["top"] - q["bot"]))


def _make_synthetic_film(folder):
    """Write a minimal painting folder with frames.json (paper + 12 wash frames + finished) for views()."""
    from PIL import Image, ImageDraw

    os.makedirs(folder, exist_ok=True)
    w, h = 160, 120
    frames = []
    # Paper frame
    im = Image.new("RGB", (w, h), (245, 240, 232))
    im.save(os.path.join(folder, "f0000.jpg"), quality=92)
    frames.append({"src": "f0000.jpg", "stage": "paper", "position": 0.0})
    # 12 progressive wash frames with moving/overlapping broad-to-fine patches
    draw = ImageDraw.Draw(im)
    for i in range(1, 13):
        x0 = 8 + (i * 9) % 70
        y0 = 8 + (i * 7) % 50
        sz = max(14, 72 - i * 4)
        col = (max(20, 220 - i * 14), max(25, 210 - i * 11), max(40, 230 - i * 9))
        draw.rectangle((x0, y0, min(w - 4, x0 + sz), min(h - 4, y0 + sz)), fill=col)
        src = f"f{i:04d}.jpg"
        im.save(os.path.join(folder, src), quality=92)
        frames.append({"src": src, "stage": "paint", "position": round(i / 13.0, 4)})
    # Finished sheet
    painting = os.path.join(folder, "painting.png")
    im.save(painting)
    frames.append({"src": "painting.png", "stage": "finished", "position": 1.0})
    with open(os.path.join(folder, "frames.json"), "w") as fh:
        json.dump({"width": w, "height": h, "frames": frames}, fh)
    return painting


def _write_command_log(path, radii):
    """Write a value-commands.jsonl with one pigment passage per radius in `radii`."""
    lines = [json.dumps({"kind": "checkpoint", "paper": {"bounds": [0, 0, 599, 449]}})]
    for idx, r in enumerate(radii):
        x0 = 20 + (idx * 13) % 500
        y0 = 20 + (idx * 17) % 360
        lines.append(
            json.dumps({
                "kind": "pigment",
                "status": "EXECUTED",
                "intent": f"passage-{idx}",
                "valueBand": min(5, 1 + idx // max(1, len(radii) // 5)),
                "geometry": [{"x": x0, "y": y0, "r": r}, {"x": x0 + 40, "y": y0 + 10, "r": r}],
                "brushBefore": {"pigmentConcentration": [0.2], "pigmentMass": [1.0]},
                "brushAfter": {"pigmentMass": [0.6]},
                "primary": {"cells": 400, "moistShare": 0.2},
            })
        )
    with open(path, "w") as fh:
        fh.write("\n".join(lines) + "\n")


class RuleAndParsingTest(unittest.TestCase):
    def test_penalty_curve_and_join(self):
        self.assertEqual(H.points_for_lower(80.0), 0.0)
        self.assertEqual(H.points_for_lower(30.0), 0.0)
        self.assertAlmostEqual(H.points_for_lower(15.0), -200.0)
        self.assertAlmostEqual(H.points_for_lower(0.0), -400.0)
        self.assertAlmostEqual(H.points_for_lower(-10.0), -400.0)

        ok = H.join(70.0, 45.0)
        self.assertEqual((ok["ruler"], ok["judges"], ok["lower"], ok["points"]), (70.0, 45.0, 45.0, 0.0))
        self.assertFalse(ok["clearlyInhuman"])
        self.assertEqual(ok["label"], "human")

        zero = H.join(50.0, 0.0)
        self.assertEqual((zero["lower"], zero["points"], zero["clearlyInhuman"]), (0.0, -400.0, False))

        neg = H.join(60.0, -0.5)
        self.assertEqual((neg["lower"], neg["points"], neg["clearlyInhuman"], neg["label"]), (-0.5, -400.0, True, "clearly inhuman"))

    def test_machine_order_does_not_stack(self):
        bad_strokes = H.stroke_order({"counts": {"passages": 40}, "progression": {"scaleOrderCorr": -0.14}})
        self.assertTrue(bad_strokes["machineOrder"])
        self.assertEqual(bad_strokes["points"], -200.0)
        self.assertEqual(bad_strokes["flag"], "machine order")

        # Boundary: -0.15 is NOT above -0.15; 39 passages is under 40
        self.assertFalse(H.stroke_order({"counts": {"passages": 40}, "progression": {"scaleOrderCorr": -0.15}})["machineOrder"])
        self.assertFalse(H.stroke_order({"counts": {"passages": 39}, "progression": {"scaleOrderCorr": 0.40}})["machineOrder"])

        # Human painting with machine order gets -200
        j1 = H.join(75.0, 65.0, strokes=bad_strokes)
        self.assertEqual((j1["points"], j1["machineOrder"], j1["label"]), (-200.0, True, "machine order"))

        # Mild humanness loss (-100 at lower=22.5) is replaced by worse machine order (-200), not added
        j2 = H.join(22.5, 60.0, strokes=bad_strokes)
        self.assertAlmostEqual(j2["points"], -200.0)

        # Worse humanness loss (-266.67 at lower=10) keeps the larger loss, not -466.67
        j3 = H.join(10.0, 60.0, strokes=bad_strokes)
        self.assertAlmostEqual(j3["points"], -400.0 * (20.0 / 30.0))

    def test_parse_judged_handles_stray_quotes_and_bounds(self):
        raw = '{"stages":"Broad "wet" wash then accents.","brush":"Loaded brush.","order":72,"marks":68,"building":74,"control":66,"person":71.5}'
        got = H.parse_judged(raw)
        self.assertIsNotNone(got)
        self.assertEqual(got["person"], 71.5)
        self.assertEqual(got["order"], 72.0)
        self.assertIsNone(H.parse_judged('{"order":101,"marks":50,"building":50,"control":50,"person":50}'))
        self.assertIsNone(H.parse_judged("not json"))

    def test_scale_judged_uses_jlo_jhi(self):
        q = H.load_coefficients()
        panel = ["j1", "j2", "j3"]
        at_hi = {m: [{"person": q["jhi"]}, {"person": q["jhi"]}] for m in panel}
        at_lo = {m: [{"person": q["jlo"]}, {"person": q["jlo"]}] for m in panel}
        self.assertAlmostEqual(H.scale_judged(at_hi, panel, min_readings=2)["score"], 100.0, places=6)
        self.assertAlmostEqual(H.scale_judged(at_lo, panel, min_readings=2)["score"], 0.0, places=6)
        short = {"j1": [{"person": 60}], "j2": [{"person": 60}], "j3": []}
        res = H.scale_judged(short, panel, min_readings=1)
        self.assertIsNone(res["score"])
        self.assertTrue(res["faults"])

    def test_missing_examples_env_refuses_with_one_clear_sentence(self):
        with self.assertRaises(R.Refusal) as ctx:
            H.load_examples(env={})
        msg = str(ctx.exception)
        self.assertIn("UNPAINT_HUMAN_EXAMPLES", msg)
        self.assertEqual(msg.count("\n"), 0)
        self.assertTrue(msg.endswith("."))

        with self.assertRaises(R.Refusal) as ctx2:
            H.judged_half({"strip": "a.jpg", "closeups": "b.jpg"}, env={})
        self.assertIn("UNPAINT_HUMAN_EXAMPLES", str(ctx2.exception))

    def test_examples_are_named_only_by_what_they_are(self):
        # the example films are private: the repo holds no painter, film id or path of theirs, only the kinds
        import re
        for fname in ("humanness.py", "humanness.json"):
            with open(os.path.join(HERE, fname)) as fh:
                txt = fh.read()
            self.assertIsNone(re.search(r"youtu|human-films|/Users/", txt), fname)


class StrokeCommandIntegrationTest(unittest.TestCase):
    def test_check_strokes_runs_command_humanity_mjs(self):
        with tempfile.TemporaryDirectory() as td:
            # 45 passages going broad -> fine: clearly negative scaleOrderCorr -> OK
            good_dir = os.path.join(td, "good")
            os.makedirs(good_dir)
            _write_command_log(os.path.join(good_dir, "value-commands.jsonl"), [24.0 - i * 0.4 for i in range(45)])
            res_good = H.check_strokes(good_dir)
            self.assertIsNotNone(res_good)
            self.assertEqual(res_good["passages"], 45)
            self.assertLess(res_good["scaleOrderCorr"], -0.9)
            self.assertFalse(res_good["machineOrder"])
            self.assertEqual(res_good["points"], 0.0)

            # 45 passages going fine -> broad: positive scaleOrderCorr > -0.15 -> machine order (-200)
            bad_dir = os.path.join(td, "bad")
            os.makedirs(bad_dir)
            _write_command_log(os.path.join(bad_dir, "value-commands.jsonl"), [4.0 + i * 0.4 for i in range(45)])
            res_bad = H.check_strokes(bad_dir)
            self.assertTrue(res_bad["machineOrder"])
            self.assertEqual(res_bad["points"], -200.0)
            self.assertEqual(res_bad["flag"], "machine order")

            # Folder without value-commands.jsonl returns None
            empty_dir = os.path.join(td, "empty")
            os.makedirs(empty_dir)
            self.assertIsNone(H.check_strokes(empty_dir))


class MeasuredAndJudgedImageTest(unittest.TestCase):
    @unittest.skipUnless(HAS_IMAGE_DEPS, "Pillow, numpy and scipy required")
    def test_reproduces_all_measures_through_rr_to_1e_6(self):
        pj = _find_process_judge()
        if not pj:
            self.skipTest("process-judge/all-measures.json and strips are not present beside the repo")
        with open(os.path.join(pj, "all-measures.json")) as fh:
            all_m = json.load(fh)
        q = H.load_coefficients()
        checked = []
        for key in sorted(all_m):
            strip = os.path.join(pj, "all", key, "strip.jpg")
            if not os.path.isfile(strip):
                continue
            got_m = H.measure_strip(strip)
            got_ruler = H.ruler_score(got_m, q)
            ref_ruler = _rr_reference(all_m[key], q)
            self.assertAlmostEqual(got_ruler, ref_ruler, delta=1e-6, msg=f"ruler mismatch on {key}")
            for c in q["keys"]:
                rv = all_m[key][c]
                gv = got_m[c]
                if rv is None or (isinstance(rv, float) and math.isnan(rv)):
                    self.assertTrue(math.isnan(gv))
                else:
                    self.assertAlmostEqual(gv, rv, delta=1e-6, msg=f"measure {c} mismatch on {key}")
            checked.append(key)
            if len(checked) >= 3:
                break
        if len(checked) < 3:
            self.skipTest(f"found only {len(checked)} existing strips in {pj}/all (need at least 3)")

    @unittest.skipUnless(HAS_IMAGE_DEPS, "Pillow, numpy and scipy required")
    def test_views_measured_without_examples_and_judged_with_stub(self):
        from PIL import Image

        with tempfile.TemporaryDirectory() as td:
            run_dir = os.path.join(td, "run")
            _make_synthetic_film(run_dir)
            v = H.views(run_dir, out_dir=os.path.join(td, "views"))
            self.assertTrue(os.path.isfile(v["strip"]))
            self.assertTrue(os.path.isfile(v["closeups"]))
            self.assertEqual(len(v["moments"]), 11)
            self.assertEqual(len(v["closeupBoxes"]), 4)

            # Measured half works even with UNPAINT_HUMAN_EXAMPLES unset
            old_env = os.environ.pop(H.EXAMPLES_ENV, None)
            try:
                m = H.measured_half(run_dir, out_dir=os.path.join(td, "views2"))
                self.assertTrue(math.isfinite(m["ruler"]))
                with self.assertRaises(R.Refusal):
                    H.judged_half(v, env={})
            finally:
                if old_env is not None:
                    os.environ[H.EXAMPLES_ENV] = old_env

            # Create 6 dummy example strips in a temp UNPAINT_HUMAN_EXAMPLES dir (numbered layout)
            ex_dir = os.path.join(td, "examples")
            os.makedirs(ex_dir)
            for idx, (slug, _) in enumerate(H.EXAMPLE_SPECS, 1):
                Image.new("RGB", (64, 48), (200 - idx * 20, 180, 160)).save(os.path.join(ex_dir, f"{slug}.jpg"))

            calls = []

            class StubJudge:
                def post(self, cfg, model, content, max_tokens=900):
                    calls.append((model, len([p for p in content if p["type"] == "image_url"])))
                    val = {"m1": 70.0, "m2": 80.0, "m3": 75.0}[model]
                    return json.dumps({
                        "stages": "Wash then detail.",
                        "brush": "Clear brush strokes.",
                        "order": 75, "marks": 72, "building": 74, "control": 70, "person": val,
                    }), {"prompt_tokens": 10, "completion_tokens": 10}

            cfg = {"panel": ["m1", "m2", "m3"], "route": "openrouter"}
            res = H.score_painting(
                run_dir,
                cfg=cfg,
                judge_mod=StubJudge(),
                env={H.EXAMPLES_ENV: ex_dir},
                readings=2,
                out_dir=os.path.join(td, "views"),
            )
            # 6 examples + 1 target strip + 1 closeups = 8 images per judge call, 3 judges x 2 readings = 6 calls
            self.assertEqual(len(calls), 6)
            self.assertTrue(all(n_imgs == 8 for _, n_imgs in calls))
            q = H.load_coefficients()
            expected_judges = 100.0 * (75.0 - q["jlo"]) / (q["jhi"] - q["jlo"])
            self.assertAlmostEqual(res["judges"], expected_judges, places=6)
            self.assertAlmostEqual(res["lower"], min(res["ruler"], expected_judges), places=6)
            self.assertAlmostEqual(res["points"], H.points_for_lower(res["lower"]), places=6)

            # Also verify manifest (examples.json) layout
            manifest_dir = os.path.join(td, "examples-manifest")
            os.makedirs(manifest_dir)
            items = []
            for idx, (slug, label) in enumerate(H.EXAMPLE_SPECS, 1):
                fname = f"ex{idx}.jpg"
                Image.new("RGB", (40, 30), (150, 150, 150)).save(os.path.join(manifest_dir, fname))
                items.append({"label": label, "strip": fname})
            with open(os.path.join(manifest_dir, "examples.json"), "w") as fh:
                json.dump(items, fh)
            loaded = H.load_examples(env={H.EXAMPLES_ENV: manifest_dir})
            self.assertEqual(len(loaded), 6)


if __name__ == "__main__":
    unittest.main()
