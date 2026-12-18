import unittest
import structure
import numpy as np
from strength import _build_masks, revise


def box(x, y, size):
    return [[x, y], [x + size, y], [x + size, y + size], [x, y + size]]


class WashTest(unittest.TestCase):
    def test_loops_and_reserves(self):
        shapes = {2: [box(10, 10, 5)], 3: [box(50, 50, 30), box(60, 60, 10)]}
        passages = [
            dict(kind="wash", regions=[box(5, 5, 30), box(25, 25, 20)], reserve=[2]),
            dict(kind="wash", shapes=[3]),
        ]
        (first, second), _ = _build_masks(passages, shapes, {}, 100, 100, 100, 100)
        self.assertEqual(first[20, 20], 1)
        self.assertEqual(first[12, 12], 0)
        self.assertEqual(first[30, 30], 0)
        self.assertEqual(second[55, 55], 1)
        self.assertEqual(second[65, 65], 0)

    def test_keep_existing_geometry(self):
        rgb = np.full((200, 200, 3), 240, np.uint8)
        source = rgb.copy()
        source[30:130, 30:130] = [170, 130, 130]
        passage = dict(id="base", stage=1, kind="wash", brush="round", regions=[box(0, 0, 40), box(20, 20, 40)],
                       paint=dict(pigments=dict(sienna=1), dilution="pale", swatch="#f5dddd"))
        script = dict(sheet=dict(widthMm=100, heightMm=100), brushes={"round":dict(widthMm=10,shape="round")},
                      palette=["sienna"], passages=[passage])
        budget = dict(maxStrokes=500, maxGzipBytes=3000)
        result = structure.revise(script, source, rgb, {}, budget)
        self.assertGreater(len(result["passages"]), 1)
        self.assertEqual(result["passages"][0], passage)
        self.assertEqual(len(script["passages"]), 1)
        self.assertEqual(structure.revise(script, source, source, {}, budget), script)

    def test_source_match(self):
        script = dict(passages=[dict(kind="wash", region=box(5, 5, 30))])
        rgb = np.full((120, 120, 3), 180, np.uint8)
        self.assertEqual(revise(script, rgb, rgb, {}, {}), script)
