import importlib.util, json, os, unittest

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("gap", f"{HERE}/gap.py")
gap = importlib.util.module_from_spec(spec); spec.loader.exec_module(gap)
S = json.load(open(gap.SPREADS))["quality"]["median"]


class Gap(unittest.TestCase):
    def test_points_round_trip(self):
        for d in (50, 200):
            self.assertAlmostEqual(gap.published(gap.inside(d, S), S), d, delta=0.5)

    def test_more_paintings_find_smaller_gaps(self):
        g = [gap.smallest_gap(p, t, s=S, n=400) for p, t in ((5, 1), (5, 2), (15, 2))]
        self.assertGreater(g[0], g[1]); self.assertGreater(g[1], g[2])

    def test_new_pictures_need_more(self):
        self.assertGreater(gap.smallest_gap(5, 2, s=S, same_pictures=False, n=400), 1.5 * gap.smallest_gap(5, 2, s=S, n=400))

    def test_false_alarms(self):
        import numpy as np
        rng = np.random.default_rng(2); a = (15, 2, 3, 4, S)
        limit = np.quantile(abs(gap.shares(rng, 0, *a, 3000, True) - .5), .95)
        self.assertAlmostEqual(float((abs(gap.shares(rng, 0, *a, 3000, True) - .5) > limit).mean()), .05, delta=.015)


if __name__ == "__main__":
    unittest.main()
