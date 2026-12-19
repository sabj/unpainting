"""Self-test for the source catalogue on a synthetic sheet: shapes, a thin dark line, a thin light line, dots,
a white patch and grain. Checks that each is found and that the grain is not.

    <python> harness/open-book/catalogue/selftest.py [--keep <dir>]
"""

from __future__ import annotations

import json
import math
import shutil
import sys
import tempfile
from pathlib import Path

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build as B  # noqa: E402

W_MM, H_MM, PPM = 300.0, 225.0, 4.0


def synthetic() -> np.ndarray:
    w, h = int(W_MM * PPM), int(H_MM * PPM)
    s = 4  # supersample for clean edges
    img = np.empty((h * s, w * s, 3), np.float32)
    img[:] = (205, 190, 160)                                     # toned ground
    px = lambda mm: int(round(mm * PPM * s))
    cv2.circle(img, (px(70), px(70)), px(30), (70, 100, 160), -1, cv2.LINE_AA)          # blue disc
    cv2.rectangle(img, (px(30), px(140)), (px(110), px(200)), (150, 70, 50), -1)        # red block
    cv2.rectangle(img, (px(200), px(20)), (px(250), px(55)), (252, 251, 247), -1)       # white patch
    cv2.line(img, (px(140), px(80)), (px(280), px(110)), (40, 35, 30), px(0.6), cv2.LINE_AA)     # dark line
    cv2.line(img, (px(40), px(150)), (px(100), px(190)), (240, 225, 205), px(0.6), cv2.LINE_AA)  # light line on red
    for i in range(5):
        cv2.circle(img, (px(150 + 8 * i), px(200)), px(0.75), (35, 30, 30), -1, cv2.LINE_AA)    # dots
    img = cv2.resize(img, (w, h), interpolation=cv2.INTER_AREA)
    rng = np.random.default_rng(7)
    grain = rng.normal(0, 7, (h, w, 1)).astype(np.float32)                              # paper grain
    blot = cv2.GaussianBlur(rng.normal(0, 1, (h, w)).astype(np.float32), (0, 0), 1.6)
    blot = (blot / blot.std() * 4.0)[:, :, None]                                        # granulation
    return np.clip(img + grain + blot, 0, 255).astype(np.uint8)


def iou_poly(poly, holes, mask_fn) -> float:
    w, h = int(W_MM * 4), int(H_MM * 4)
    a = np.zeros((h, w), np.uint8)
    cv2.fillPoly(a, [np.round(np.asarray(p) * 4).astype(np.int32) for p in [poly] + holes], 1)
    yy, xx = np.mgrid[0:h, 0:w]
    b = mask_fn((xx + 0.5) / 4, (yy + 0.5) / 4)
    return float((a.astype(bool) & b).sum() / max(1, (a.astype(bool) | b).sum()))


def dist_to_segment(p, a, b) -> float:
    p, a, b = map(np.asarray, (p, a, b))
    t = np.clip(np.dot(p - a, b - a) / np.dot(b - a, b - a), 0, 1)
    return float(np.linalg.norm(p - (a + t * (b - a))))


def main() -> int:
    keep = sys.argv[sys.argv.index("--keep") + 1] if "--keep" in sys.argv else None
    out = Path(keep) if keep else Path(tempfile.mkdtemp(prefix="l4b-catalogue-selftest-"))
    out.mkdir(parents=True, exist_ok=True)
    src = out / "synthetic.png"
    cv2.imwrite(str(src), cv2.cvtColor(synthetic(), cv2.COLOR_RGB2BGR))
    cat = B.build(str(src), W_MM, int(W_MM / 0.26), str(out), overlays=bool(keep), log=lambda *a: None)
    again = B.build(str(src), W_MM, int(W_MM / 0.26), str(out / "again"), overlays=False, log=lambda *a: None)
    fails = []

    def check(name, ok, detail=""):
        print(("ok   " if ok else "FAIL ") + name + (f"  ({detail})" if detail else ""))
        if not ok:
            fails.append(name)

    check("schema", cat["schema"] == "l4b-catalogue 1" and all(k in cat for k in ("source", "sheet", "paper", "regions", "reserves", "marks", "drawing")))
    check("deterministic", json.dumps(cat, sort_keys=True) == json.dumps({**again, "source": cat["source"]}, sort_keys=True))
    # nesting: every level-2 and level-3 region has a parent one level up
    ids = {r["id"]: r for r in cat["regions"]}
    check("levels nest", all((r["parent"] is None) == (r["level"] == 1) and (r["parent"] is None or ids[r["parent"]]["level"] == r["level"] - 1) for r in cat["regions"]))
    disc = lambda x, y: (x - 70) ** 2 + (y - 70) ** 2 <= 30 ** 2
    block = lambda x, y: (x >= 30) & (x <= 110) & (y >= 140) & (y <= 200)
    patch = lambda x, y: (x >= 200) & (x <= 250) & (y >= 20) & (y <= 55)
    for name, fn in (("blue disc", disc), ("red block", block)):
        best = max((iou_poly(r["polygon"], r["holes"], fn), r["id"], r["level"]) for r in cat["regions"] if r["level"] == 1)
        check(f"{name} is a level-1 region", best[0] > 0.9, f"IoU {best[0]:.3f} {best[1]}")
    edge = [b for r in cat["regions"] if r["level"] == 1 and iou_poly(r["polygon"], r["holes"], disc) > 0.9 for b in r["boundary"] if b["to"] != "sheet"]
    check("disc edge is hard", bool(edge) and max(b["softness_mm"] for b in edge) < 1.0, str([b["softness_mm"] for b in edge]))
    best = max(((iou_poly(wv["polygon"], wv["holes"], patch), wv["id"], wv["kind"]) for wv in cat["reserves"]), default=(0, None, None))
    check("white patch is a paper reserve", best[0] > 0.85 and best[2] == "paper", f"IoU {best[0]:.3f} {best[1]} {best[2]}")
    # the dark line
    a, b = (140, 80), (280, 110)
    full = math.dist(a, b)
    on = [m for m in cat["marks"] if m["kind"] == "ridge" and m["polarity"] == "dark" and all(dist_to_segment(p, a, b) < 0.6 for p in m["path"])]
    covered = sum(m["length_mm"] for m in on)
    check("dark line found", covered > 0.9 * full and len(on) <= 2, f"{covered:.0f} of {full:.0f} mm in {len(on)} marks")
    if on:
        check("dark line width", 0.35 <= on[0]["width_mm"] <= 1.1, f"{on[0]['width_mm']} mm for 0.6")
        check("dark line ranks first among marks", min(m["rank"] for m in on) <= 3, f"rank {min(m['rank'] for m in on)}")
    a2, b2 = (40, 150), (100, 190)
    on2 = [m for m in cat["marks"] if m["kind"] == "ridge" and m["polarity"] == "light" and all(dist_to_segment(p, a2, b2) < 0.6 for p in m["path"])]
    check("light line found", sum(m["length_mm"] for m in on2) > 0.85 * math.dist(a2, b2), f"{sum(m['length_mm'] for m in on2):.0f} of {math.dist(a2, b2):.0f} mm")
    dots = [(150 + 8 * i, 200) for i in range(5)]
    got = [min((math.dist(m["center"], d), m) for m in cat["marks"] if m["kind"] == "spot" and m["polarity"] == "dark")[1] for d in dots] if any(m["kind"] == "spot" for m in cat["marks"]) else []
    hit = [m for m, d in zip(got, dots) if math.dist(m["center"], d) < 0.5]
    check("five dots found", len(hit) == 5, f"{len(hit)} of 5")
    if hit:
        check("dot width", all(0.9 <= m["width_mm"] <= 2.2 for m in hit), str([m["width_mm"] for m in hit]))
    # grain: the empty ground right of the disc and below the line
    in_empty = lambda p: 140 <= p[0] <= 290 and 125 <= p[1] <= 185
    noise = [m for m in cat["marks"] if all(in_empty(p) for p in (m.get("path") or [m["center"]]))]
    worst = max((m["salience"] for m in noise), default=0.0)
    real = min([m["salience"] for m in on + hit] or [0])
    check("grain makes few marks", len(noise) <= 12, f"{len(noise)} marks in 8,400 mm2 of bare ground")
    check("grain ranks below every real mark", worst < real, f"strongest grain {worst:.3f}, weakest real {real:.3f}")
    check("no reserve in bare ground", not any(all(in_empty(p) for p in wv["polygon"]) for wv in cat["reserves"]))
    check("no drawing line in bare ground", not any(all(in_empty(p) for p in d["path"]) for d in cat["drawing"]))
    ring = [d for d in cat["drawing"] if d["source"] == "contour" and all(abs(math.dist(p, (70, 70)) - 30) < 0.8 for p in d["path"])]
    check("disc outline is in the drawing", sum(d["length_mm"] for d in ring) > 0.8 * 2 * math.pi * 30, f"{sum(d['length_mm'] for d in ring):.0f} of {2 * math.pi * 30:.0f} mm")
    for k in (1, 2, 3):
        f = cv2.imread(str(out / f"flat_{k}.png"))
        check(f"flat_{k}.png at source size", f is not None and f.shape[:2] == (int(H_MM * PPM), int(W_MM * PPM)))
    if not keep:
        shutil.rmtree(out, ignore_errors=True)
    print("selftest:", "passed" if not fails else f"{len(fails)} failed: " + ", ".join(fails))
    return 0 if not fails else 1


if __name__ == "__main__":
    raise SystemExit(main())
