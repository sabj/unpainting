import unittest
import structure
import numpy as np
from strength import _build_masks, revise


def box(x, y, size):
    return [[x, y], [x + size, y], [x + size, y + size], [x, y + size]]


class WashTest(unittest.TestCase):
    def test_insertions_respect_execution_order(self):
        base = [
            dict(id="a", stage=1, paper="wet"),
            dict(id="b", stage=3, into="a"),
            dict(id="c", stage=1, wait="none"),
            dict(id="d", stage=4, kind="blot"),
            dict(id="e", stage=4, wait="damp", into="c"),
            dict(id="f", stage=5, wait="dry"),
        ]
        new = dict(id="x", stage=1, paper="dry", wait="none")
        self.assertEqual(structure._insert_at_dry_breaks(base, {}), base)
        merged = structure._insert_at_dry_breaks(base, {1: [new]})
        self.assertEqual(merged, base[:5] + [dict(new, wait="dry")] + base[5:])
        self.assertEqual(new["wait"], "none")

    def test_keep_cross_stage_wet_passages_adjacent(self):
        base = [dict(id="a", stage=1), dict(id="b", stage=2, into="a"),
                dict(id="c", stage=3, wait="none")]
        group = [dict(id="w", stage=1, paper="wet"), dict(id="d", stage=1, wait="none")]
        merged = structure._insert_at_dry_breaks(base, {1: group})
        self.assertEqual(merged[:3], base)
        self.assertEqual([p["wait"] for p in merged[3:]], ["dry", "dry"])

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
