#!/usr/bin/env python3
"""Unit tests for the study simplifier on synthetic images."""

import hashlib
import json
import os
import sys
import tempfile
import unittest

import cv2
import numpy as np
from PIL import Image
from scipy import special

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

from color import lab_to_rgb, rgb_to_lab
from ramps import RAMP_MAX_MM, compute_ramp_width_mm
from regions import decode_rle
from simplify import DEFAULT_SHEET_WIDTH_MM, resolve_sheet_width_mm, simplify_array, simplify_study


def _flat_lab_rgb(h: int, w: int, lab_val: tuple[float, float, float]) -> np.ndarray:
    lab = np.empty((h, w, 3), dtype=np.float32)
    lab[:, :, 0] = lab_val[0]
    lab[:, :, 1] = lab_val[1]
    lab[:, :, 2] = lab_val[2]
    return lab_to_rgb(lab)


class StudySimplifierTests(unittest.TestCase):
    def test_smooth_gradient_stays_one_region_with_ramp_kept(self):
        h, w = 256, 256
        x = np.linspace(35.0, 90.0, w, dtype=np.float32)
        y = np.linspace(-10.0, 12.0, h, dtype=np.float32)
        lab = np.zeros((h, w, 3), dtype=np.float32)
        lab[:, :, 0] = x[None, :]
        lab[:, :, 2] = y[:, None]
        rgb = lab_to_rgb(lab)

        res = simplify_array(rgb, sheet_width_mm=280.0)
        self.assertEqual(res["regions_doc"]["regionCount"], 1)
        self.assertEqual(res["regions_doc"]["regions"][0]["parent"], None)

        # Simplified output keeps the smooth gradient ramp (not flattened to a single color).
        simp_lab = rgb_to_lab(res["simplified_rgb"])
        left_L = float(simp_lab[:, 10:20, 0].mean())
        right_L = float(simp_lab[:, -20:-10, 0].mean())
        self.assertGreater(right_L - left_L, 45.0)
        # No posterisation jumps along the ramp.
        row_diff = np.abs(np.diff(simp_lab[h // 2, 8:-8, 0]))
        self.assertLess(float(row_diff.max()), 1.5)

        # Smooth gradient has zero accents.
        self.assertEqual(int(res["accents_u8"].max()), 0)

    def test_3px_dark_dot_and_eye_glint_are_in_accents(self):
        h, w = 256, 256
        # Smooth graded sky-like background with a 3x3 dark dot and a 3x3 bright glint in a dark patch.
        x = np.linspace(82.0, 92.0, w, dtype=np.float32)
        lab = np.zeros((h, w, 3), dtype=np.float32)
        lab[:, :, 0] = x[None, :]
        rgb = lab_to_rgb(lab)

        # Place a 3x3 dark dot at (100, 120)
        rgb[99:102, 119:122] = (20, 20, 25)

        res = simplify_array(rgb, sheet_width_mm=280.0)
        acc = res["accents_u8"]
        dot_peak = int(acc[99:102, 119:122].max())
        self.assertGreater(dot_peak, 150, f"3 px dark dot should be strongly in accents, got {dot_peak}")
        # Far background remains clean (0).
        self.assertEqual(int(acc[20:60, 20:60].max()), 0)

        # Also check a 3x3 bright eye glint on a dark background.
        dark_rgb = _flat_lab_rgb(128, 128, (18.0, 0.0, -5.0))
        dark_rgb[63:66, 63:66] = (248, 248, 245)
        res_glint = simplify_array(dark_rgb, sheet_width_mm=200.0)
        self.assertGreater(int(res_glint["accents_u8"][63:66, 63:66].max()), 150)

    def test_two_flat_colors_de20_stay_separate(self):
        h, w = 256, 256
        lab = np.zeros((h, w, 3), dtype=np.float32)
        lab[:, : w // 2, :] = (60.0, 0.0, 0.0)
        lab[:, w // 2 :, :] = (80.0, 0.0, 0.0)  # dE = 20
        rgb = lab_to_rgb(lab)

        res = simplify_array(rgb, sheet_width_mm=280.0)
        self.assertEqual(res["regions_doc"]["regionCount"], 2)
        Ls = sorted(r["meanLab"][0] for r in res["regions_doc"]["regions"])
        self.assertAlmostEqual(Ls[0], 60.0, delta=1.5)
        self.assertAlmostEqual(Ls[1], 80.0, delta=1.5)
        # Side-by-side equal halves should not nest inside each other.
        self.assertEqual([r["parent"] for r in res["regions_doc"]["regions"]], [None, None])

        # Also test purely chromatic dE = 20 (same L*).
        lab_c = np.zeros((h, w, 3), dtype=np.float32)
        lab_c[:, : w // 2, :] = (65.0, -10.0, 0.0)
        lab_c[:, w // 2 :, :] = (65.0, 10.0, 0.0)
        res_c = simplify_array(lab_to_rgb(lab_c), sheet_width_mm=280.0)
        self.assertEqual(res_c["regions_doc"]["regionCount"], 2)

    def test_two_flat_colors_below_de5_merge(self):
        h, w = 256, 256
        lab = np.zeros((h, w, 3), dtype=np.float32)
        lab[:, : w // 2, :] = (70.0, 0.0, 0.0)
        lab[:, w // 2 :, :] = (73.0, 0.0, 0.0)  # dE = 3 < 5
        res = simplify_array(lab_to_rgb(lab), sheet_width_mm=280.0)
        self.assertEqual(res["regions_doc"]["regionCount"], 1)

    def test_minimum_region_area_tied_to_4mm_brush(self):
        # 280 px wide on 280 mm sheet => 1 px/mm, 4 mm brush area ~= 12.6 px^2.
        h, w = 200, 280
        rgb = _flat_lab_rgb(h, w, (85.0, 0.0, 0.0))
        # Tiny 2x2 dark fleck (4 mm^2 < 12.6 mm^2): absorbed in regions, kept in accents.
        rgb[50:52, 60:62] = (20, 20, 20)
        # Large 30x30 dark wash (900 mm^2 >> 12.6 mm^2): kept as its own region.
        rgb[100:130, 140:170] = (50, 50, 55)

        res = simplify_array(rgb, sheet_width_mm=280.0)
        self.assertEqual(res["regions_doc"]["regionCount"], 2)
        for reg in res["regions_doc"]["regions"]:
            self.assertGreaterEqual(reg["areaPx"], res["regions_doc"]["minAreaPx"])
        # The tiny 2x2 dark fleck is still preserved in accents!
        self.assertGreater(int(res["accents_u8"][50:52, 60:62].max()), 80)

    def test_wash_within_wash_parent_nesting_by_value(self):
        h, w = 256, 256
        lab = np.full((h, w, 3), (90.0, 0.0, 2.0), dtype=np.float32)
        # Mid-tone wash nested inside light ground
        lab[32:224, 32:224] = (62.0, 2.0, -4.0)
        # Dark core shadow nested inside mid-tone wash
        lab[88:168, 88:168] = (32.0, 0.0, -8.0)

        res = simplify_array(lab_to_rgb(lab), sheet_width_mm=200.0)
        regions = res["regions_doc"]["regions"]
        self.assertEqual(len(regions), 3)
        by_L = sorted(regions, key=lambda r: r["meanLab"][0], reverse=True)
        outer, mid, inner = by_L[0], by_L[1], by_L[2]

        self.assertIsNone(outer["parent"])
        self.assertEqual(outer["depth"], 0)
        self.assertEqual(mid["parent"], outer["id"])
        self.assertEqual(mid["depth"], 1)
        self.assertEqual(inner["parent"], mid["id"])
        self.assertEqual(inner["depth"], 2)

    def test_ramps_distinguish_crisp_vs_soft_edges_in_mm(self):
        # 4 px/mm (400 px on 100 mm sheet)
        h, w = 200, 400
        sheet_mm = 100.0
        px_per_mm = w / sheet_mm
        x_mm = np.arange(w, dtype=np.float32) / px_per_mm

        # Left edge at x = 30 mm: crisp 1-px step (dL = 30)
        # Right edge at x = 70 mm: soft erf ramp with sigma = 1.6 mm (10-90% width ~= 4.1 mm)
        L = np.full((h, w), 85.0, dtype=np.float32)
        L[:, x_mm < 30.0] = 55.0
        # Apply soft ramp around x = 70 mm on right half
        sigma_mm = 1.6
        soft_drop = 15.0 * (1.0 + special.erf((x_mm - 70.0) / (np.sqrt(2.0) * sigma_mm)))
        L[:, x_mm >= 50.0] = 85.0 - soft_drop[x_mm >= 50.0]

        lab = np.zeros((h, w, 3), dtype=np.float32)
        lab[:, :, 0] = L
        width_mm, ramps_u8 = compute_ramp_width_mm(lab, sheet_width_mm=sheet_mm)

        crisp_x = int(round(30.0 * px_per_mm))
        soft_x = int(round(70.0 * px_per_mm))
        flat_x = int(round(50.0 * px_per_mm))

        crisp_w = float(width_mm[h // 2, crisp_x - 1 : crisp_x + 2].min())
        soft_w = float(np.median(width_mm[h // 2, soft_x - 3 : soft_x + 4]))
        flat_w = float(width_mm[h // 2, flat_x])

        self.assertLess(crisp_w, 1.2, f"crisp edge should be <1.2 mm, got {crisp_w:.2f}")
        self.assertGreater(soft_w, 2.5, f"soft 4 mm edge should be >2.5 mm, got {soft_w:.2f}")
        self.assertLess(soft_w, 6.0, f"soft 4 mm edge should be <6.0 mm, got {soft_w:.2f}")
        self.assertAlmostEqual(flat_w, RAMP_MAX_MM, delta=0.1)
        self.assertEqual(int(ramps_u8[h // 2, flat_x]), 255)

    def test_rle_roundtrip_cli_outputs_and_determinism(self):
        h, w = 160, 200
        lab = np.full((h, w, 3), (88.0, -2.0, 5.0), dtype=np.float32)
        lab[30:130, 40:160] = (55.0, 8.0, -10.0)
        rgb = lab_to_rgb(lab)
        rgb[80:83, 100:103] = (15, 15, 15)  # 3 px dark dot

        with tempfile.TemporaryDirectory() as tmp:
            study_path = os.path.join(tmp, "synth-study_3.png")
            Image.fromarray(rgb, mode="RGB").save(study_path)

            out1 = os.path.join(tmp, "out1")
            out2 = os.path.join(tmp, "out2")
            rec1 = simplify_study(study_path, out1)
            rec2 = simplify_study(study_path, out2)

            self.assertEqual(rec1["sheetWidthMm"], DEFAULT_SHEET_WIDTH_MM)
            self.assertEqual(rec1["regionCount"], rec2["regionCount"])

            # Verify all 6 files exist and are byte-for-byte deterministic.
            for fname in ("simplified.png", "regions.json", "regions.png", "accents.png", "ramps.png", "sheet.jpg"):
                p1 = os.path.join(out1, fname)
                p2 = os.path.join(out2, fname)
                self.assertTrue(os.path.isfile(p1), f"missing {fname}")
                with open(p1, "rb") as f1, open(p2, "rb") as f2:
                    h1 = hashlib.sha256(f1.read()).hexdigest()
                    h2 = hashlib.sha256(f2.read()).hexdigest()
                self.assertEqual(h1, h2, f"{fname} is not deterministic")

            # Verify RLE decodes identically to regions.png uint16.
            with open(os.path.join(out1, "regions.json"), "r", encoding="utf-8") as fj:
                doc = json.load(fj)
            rle_map = decode_rle(doc["idMap"]["rle"], h, w)
            png_map = cv2.imread(os.path.join(out1, "regions.png"), cv2.IMREAD_UNCHANGED)
            self.assertEqual(png_map.dtype, np.uint16)
            np.testing.assert_array_equal(rle_map, png_map)

            # Verify SUBJECTS.json lookup works and defaults cleanly when absent.
            manifest_path = os.path.join(tmp, "SUBJECTS.json")
            with open(manifest_path, "w", encoding="utf-8") as f:
                json.dump({"subjects": [{"id": "synth", "sheet": {"widthMm": 312.5}}]}, f)
            w_mm, src = resolve_sheet_width_mm(study_path, subjects_json=manifest_path)
            self.assertAlmostEqual(w_mm, 312.5)
            self.assertEqual(src, "subjects:synth")


if __name__ == "__main__":
    unittest.main(verbosity=2)
