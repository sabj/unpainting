"""Unit tests for bench/scorer/rulers.py: dead zones, fault sensitivity, soft handling, and swap symmetry."""
import os, sys, tempfile, unittest

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage as N

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import exam as X  # noqa: E402
import finish as F  # noqa: E402
import rulers as R  # noqa: E402


def base_scene(w=960, h=720):
    """Smooth sky and wall, graded hillside, and two crisp named forms (a dark tower and a warm face disc)."""
    y, x = np.mgrid[0:h, 0:w].astype(np.float32)
    sky = np.stack([226 - 18 * (y / h), 228 - 14 * (y / h), 232 - 8 * (y / h)], -1)
    wall = np.array([196.0, 184.0, 166.0])
    m_wall = N.gaussian_filter((y > 0.44 * h).astype(np.float32), 2.5)[..., None]
    a = sky * (1 - m_wall) + wall * m_wall

    # Tower on left (smooth straight edges)
    m_tower = ((x >= 0.16 * w) & (x <= 0.30 * w) & (y >= 0.20 * h) & (y <= 0.78 * h)).astype(np.float32)
    m_tower = N.gaussian_filter(m_tower, 1.0)[..., None]
    a = a * (1 - m_tower) + np.array([105.0, 96.0, 88.0]) * m_tower

    # Face disc on right with a dark eye inside
    face_d = (x - 0.68 * w) ** 2 + (y - 0.50 * h) ** 2
    m_face = N.gaussian_filter((face_d <= (0.10 * w) ** 2).astype(np.float32), 1.2)[..., None]
    a = a * (1 - m_face) + np.array([218.0, 174.0, 148.0]) * m_face
    eye_d = (x - 0.66 * w) ** 2 + (y - 0.48 * h) ** 2
    m_eye = N.gaussian_filter((eye_d <= (0.016 * w) ** 2).astype(np.float32), 0.8)[..., None]
    a = a * (1 - m_eye) + np.array([42.0, 36.0, 34.0]) * m_eye

    masks = [
        ("tower", (x >= 0.16 * w) & (x <= 0.30 * w) & (y >= 0.20 * h) & (y <= 0.78 * h), 2.0),
        ("face", face_d <= (0.10 * w) ** 2, 6.0),
        ("eye", eye_d <= (0.016 * w) ** 2, 6.0),
    ]
    return np.clip(a, 0, 255), masks


def honest_wash(a, seed=7):
    """Subtle wash variation and fine paper tooth: a sound sheet."""
    rng = np.random.default_rng(seed)
    h, w = a.shape[:2]
    tooth = N.gaussian_filter(rng.normal(0, 1, (h, w)), 0.9)[..., None] * 3.0
    bloom = N.gaussian_filter(rng.normal(0, 1, (h, w)), 24.0)[..., None] * 6.0
    return Image.fromarray(np.clip(a + tooth + bloom, 0, 255).astype("uint8"))


class Rulers(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.arr, cls.masks = base_scene()
        cls.orig = Image.fromarray(cls.arr.astype("uint8"))
        cls.clean = honest_wash(cls.arr, seed=7)

    def test_clean_sheet_and_small_jnd_nudges_score_zero_and_pixel_copy_earns_nothing(self):
        m = R.measure(self.orig, self.clean, self.masks)
        self.assertEqual(m, {"ragged": 0.0, "lost_forms": 0.0, "blur": 0.0, "worst_form": 0.0, "out_of_place": 0.0, "off": 0.0})
        for fn in (R.ragged, R.lost_forms, R.blur, R.worst_form, R.out_of_place):
            self.assertEqual(fn(self.orig, self.clean, self.masks), 0.0)
        # Pixel copy of the original gets 0.0 and ties the honest wash at 0.5
        copy_m = R.measure(self.orig, self.orig, self.masks)
        self.assertEqual(copy_m["off"], 0.0)
        self.assertEqual(R.share(copy_m["off"], m["off"]), 0.5)
        # Imperceptible 2 RGB unit shift stays inside dead zones
        nudge = Image.fromarray(np.clip(np.asarray(self.clean, float) + 2.0, 0, 255).astype("uint8"))
        self.assertEqual(R.measure(self.orig, nudge, self.masks)["off"], 0.0)

    def test_ragged_catches_saw_tooth_and_ignores_jagged_contours_present_in_original(self):
        jagged = Image.fromarray(X.saw_tooth(np.asarray(self.clean, float), 18, 960 / 1400, np.random.default_rng(3)).astype("uint8"))
        self.assertGreater(R.ragged(self.orig, jagged, self.masks), 1.5)
        self.assertGreater(R.share(0.0, R.ragged(self.orig, jagged, self.masks)), 0.7)
        # When the original itself has those jagged edges, the painting is not marked down for them
        self.assertEqual(R.ragged(jagged, jagged, self.masks), 0.0)

    def test_lost_forms_catches_erased_form_and_accepts_folder_masks(self):
        h, w = self.arr.shape[:2]
        erased = X.paint_out(np.asarray(self.clean), self.masks[2][1], w / 1400, 1.0)
        erased = Image.fromarray(X.paint_out(erased, self.masks[1][1], w / 1400, 1.0).astype("uint8"))
        self.assertGreater(R.lost_forms(self.orig, erased, self.masks), 2.0)
        self.assertEqual(R.lost_forms(self.orig, erased, None), 0.0)

        with tempfile.TemporaryDirectory() as td:
            ids = np.zeros((h, w), "uint8")
            ids[self.masks[1][1]] = 2
            Image.fromarray(ids).save(td + "/named-sam.png")
            with open(td + "/receipt.json", "w") as fh:
                fh.write('{"forms":[{"id":2,"name":"face"}]}')
            with open(td + "/labels.json", "w") as fh:
                fh.write('{"things":[{"name":"face","kind":"face","box":[0.58,0.36,0.78,0.64]}]}')
            self.assertEqual(R.lost_forms(self.orig, self.clean, td), 0.0)
            self.assertGreater(R.lost_forms(self.orig, erased, td), 1.5)

    def test_blur_catches_a_sheet_out_of_focus_and_spares_soft_wet_washes(self):
        from PIL import ImageFilter
        a = np.asarray(self.clean, float)
        blurred = Image.fromarray(np.stack([N.gaussian_filter(a[..., i], 6.5) for i in range(3)], -1).astype("uint8"))
        self.assertGreater(R.blur(self.orig, blurred, self.masks), 1.8)

        y = np.mgrid[0:a.shape[0], 0:a.shape[1]].astype(float)[0]
        # Loose wet watercolour: blur 75% of the sheet heavily while keeping crisp focal accents on face and upper tower
        wet = np.stack([N.gaussian_filter(a[..., i], 5.0) for i in range(3)], -1)
        focal = self.masks[1][1] | (self.masks[0][1] & (y < 0.42 * a.shape[0]))
        keep = N.gaussian_filter(focal.astype(float), 6.0)[..., None]
        wet_sheet = Image.fromarray(np.clip(wet * (1 - keep) + a * keep, 0, 255).astype("uint8"))
        self.assertEqual(R.blur(self.orig, wet_sheet, self.masks), 0.0)

    def moved(self, share):
        """The clean sheet with its tower drawn `share` of the width to the right."""
        a, w = np.asarray(self.clean).astype(float), self.arr.shape[1]
        d, m = round(share * w), self.masks[0][1]
        wall = a.copy()
        wall[N.binary_dilation(m, iterations=6)] = (196.0, 184.0, 166.0)
        to = np.roll(m, d, 1)
        wall[to] = np.roll(a, d, 1)[to]
        return Image.fromarray(np.clip(wall, 0, 255).astype("uint8"))

    def test_a_form_beside_its_place_costs_and_a_nudge_or_a_missing_form_does_not(self):
        off = R.out_of_place(self.orig, self.moved(0.04), self.masks)
        self.assertGreater(R.share(0.0, off), 0.75)
        self.assertEqual(R.out_of_place(self.orig, self.moved(0.006), self.masks), 0.0)
        gone = np.asarray(self.clean).copy()
        gone[N.binary_dilation(self.masks[0][1], iterations=6)] = (196, 184, 166)
        self.assertEqual(R.out_of_place(self.orig, Image.fromarray(gone), self.masks), 0.0)

    def test_worst_form_catches_one_form_14_L_off_that_sheet_mean_hides(self):
        from skimage.color import lab2rgb, rgb2lab
        lab = rgb2lab(np.asarray(self.clean, float) / 255.0)
        m = N.gaussian_filter(self.masks[1][1].astype(float), 2.0)
        lab[..., 0] = np.clip(lab[..., 0] - 18.0 * m, 0, 100)
        one_off = Image.fromarray((np.clip(lab2rgb(lab), 0, 1) * 255).astype("uint8"))
        self.assertGreater(R.worst_form(self.orig, one_off, self.masks), 2.5)
        self.assertGreater(R.share(0.0, R.worst_form(self.orig, one_off, self.masks)), 0.75)

    def test_reproducibility_and_swap_symmetry(self):
        jagged = Image.fromarray(X.saw_tooth(np.asarray(self.clean, float), 16, 960 / 1400, np.random.default_rng(9)).astype("uint8"))
        m1 = R.measure(self.orig, jagged, self.masks)
        m2 = R.measure(self.orig, jagged, self.masks)
        self.assertEqual(m1, m2)
        mc = R.measure(self.orig, self.clean, self.masks)
        self.assertAlmostEqual(R.share(mc["off"], m1["off"]) + R.share(m1["off"], mc["off"]), 1.0, places=12)
        self.assertEqual(R.share(1.0, 1.3), 0.5)


if __name__ == "__main__":
    unittest.main()
