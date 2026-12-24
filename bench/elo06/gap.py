#!/usr/bin/env python3
"""The smallest gap between two models that a test finds four times in five, at the 5% level.

  gap.py PICTURES TRIES [--judges 3] [--readings 4] [--kind quality|process]

Prints two answers in published Elo points: for these very pictures, and for any pictures like them. Both models paint
every picture TRIES times and every painting of one meets every painting of the other on that picture. The spreads come
from spreads.json, so one try a picture can be read; the range is over ten draws of them."""
import argparse, json, os
import numpy as np

K = 400 / np.log(10)
SPREADS = os.path.join(os.path.dirname(os.path.abspath(__file__)), "spreads.json")
_X, _W = np.polynomial.hermite_e.hermegauss(41)
_W = _W / _W.sum()


def win(x):
    return 1 / (1 + np.exp(-x / K))


def published(gap, s):
    """What a fit of win shares reports for two models `gap` apart: judges and luck pull shares toward a half."""
    sd = np.sqrt(2 * (s["picture"] ** 2 + s["session"] ** 2 + s["taste"] ** 2) + s["pair"] ** 2)
    p = (_W * win(gap + _X * sd)).sum()
    return K * np.log(p / (1 - p))


def inside(points, s):
    lo, hi = 0.0, 8000.0
    for _ in range(40):
        mid = (lo + hi) / 2
        lo, hi = (mid, hi) if published(mid, s) < points else (lo, mid)
    return (lo + hi) / 2


def shares(rng, gap, pictures, tries, judges, readings, s, n, same_pictures):
    """Mean win share of model A in n simulated tests."""
    P, T, J = pictures, tries, judges
    fit = rng.normal(0, np.sqrt(2) * s["picture"], (n, P))
    if same_pictures:
        fit -= fit.mean(1, keepdims=True)
    x = (gap + fit[:, :, None, None, None] + rng.normal(0, s["session"], (n, P, T, 1, 1)) - rng.normal(0, s["session"], (n, P, 1, T, 1))
         + rng.normal(0, s["taste"], (n, P, T, 1, J)) - rng.normal(0, s["taste"], (n, P, 1, T, J)) + rng.normal(0, s["pair"], (n, P, T, T, 1)))
    half = readings // 2          # shown first and shown second: judges favour a side by about 170 points
    return ((rng.binomial(half, win(x + 170)) + rng.binomial(half, win(x - 170))) / (2 * half)).mean((1, 2, 3, 4))


def smallest_gap(pictures, tries, judges=3, readings=4, s=None, same_pictures=True, n=800, seed=5):
    rng = np.random.default_rng(seed)
    args = (pictures, tries, judges, readings, s)
    limit = np.quantile(np.abs(shares(rng, 0, *args, 3 * n, same_pictures) - 0.5), 0.95)
    lo, hi = 5.0, 900.0
    for _ in range(9):
        mid = (lo + hi) / 2
        found = (shares(rng, inside(mid, s), *args, n, same_pictures) - 0.5 > limit).mean()
        lo, hi = (mid, hi) if found < 0.8 else (lo, mid)
    return (lo + hi) / 2


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("pictures", type=int); ap.add_argument("tries", type=int)
    ap.add_argument("--judges", type=int, default=3); ap.add_argument("--readings", type=int, default=4)
    ap.add_argument("--kind", choices=("quality", "process"), default="quality")
    a = ap.parse_args()
    with open(SPREADS) as f:
        sp = json.load(f)[a.kind]
    for same, what in ((True, "on these pictures"), (False, "on any pictures like them")):
        one = lambda s, n: smallest_gap(a.pictures, a.tries, a.judges, a.readings, s, same, n)
        r = [one(s, 300) for s in sp["draws"]]
        print(f"{a.kind}, {a.pictures} pictures x {a.tries}, {what}: {one(sp['median'], 1000):.0f} points ({np.quantile(r, .1):.0f} to {np.quantile(r, .9):.0f})")


if __name__ == "__main__":
    main()
