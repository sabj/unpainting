"""L4B source catalogue: original image in, numbered shapes and marks out.

    <python> harness/open-book/catalogue/build.py --image <path> --width-mm <n> --cells <w> --out <dir>
    <python> harness/open-book/catalogue/build.py --subject <id> --out <dir>      (reads data/SUBJECTS.json)

Writes catalogue.json (schema "l4b-catalogue 1"), flat_1.png, flat_2.png, flat_3.png at the original's pixel
size, and overlays/. All coordinates are millimetres on the sheet, origin top left. One fixed parameter set
(PARAMS) for every image; every size is in millimetres. Deterministic: no random numbers.

Method
  1. Resample the original to at most WORK_PX_PER_MM (one working pixel is about one simulator cell). Denoise in
     CIE Lab with a bilateral filter so paper grain and granulation do not make edges.
  2. Regions: watershed of the denoised colour gradient gives small basins whose borders sit on the original's
     edges. Basins merge in one sequence, cheapest pair first (colour difference of the means and of the shared
     border, weighted by size), and the sequence is cut at three thresholds, so the three levels nest exactly.
     The finest partition is regularised once by a majority (Gaussian vote) filter; outlines are smoothed per
     level and simplified. Each border records contrast and the measured width of the transition (softness).
  3. Reserves: pixels at paper colour (when the picture has paper white at all), or clearly lighter than a wide
     local mean, as connected shapes above a minimum area.
  4. Marks: multi-scale Hessian of L*. Dark and light ridges are skeletonised, traced, linked across junctions
     and measured on perpendicular profiles of the original (width at half depth, colour, surround colour).
     Spots are blob maxima measured in four directions. Edges are Canny chains of the denoised picture, kept
     where long and strong and not already a ridge. Grain is rejected by minimum length or diameter, contrast
     against the measured surround, and the response relative to the local response level.
  5. Salience = 1 - exp(-contrast * sqrt(visible area) * coherence / SAL_REF), the same scale on every image.
"""

from __future__ import annotations

import argparse
import hashlib
import heapq
import json
import math
import os
import sys
import time
from pathlib import Path

import cv2
import numpy as np
from scipy import ndimage as ndi
from scipy.spatial import cKDTree
from skimage import measure, morphology, segmentation
from skimage.feature import peak_local_max

SCHEMA = "l4b-catalogue 1"
VERSION = "v2"

PARAMS = {
    # working grid
    "WORK_PX_PER_MM": 4.0,        # never above the source's own resolution
    # denoise (bilateral in Lab, twice)
    "DENOISE_SPACE_MM": 0.6,
    "DENOISE_COLOR_DE": 7.0,
    # basins
    "GRAD_SIGMA_MM": 0.25,
    "SEED_SIGMA_MM": 0.4,
    "SEED_MIN_DIST_MM": 0.75,
    # merge: cost = d * sqrt(h / (h + A0)); d = mean of region colour difference and border step (dE)
    "MERGE_A0_MM2": 400.0,
    "MERGE_T": {3: 1.5, 2: 3.6, 1: 8.5},
    "CONTRAST_SIGMA_MM": 6.0,     # local contrast = RMS colour distance from a blur this wide
    "CONTRAST_REF_DE": 7.7,
    "CONTRAST_POW": 1.0,
    "MIN_AREA_MM2": {3: 0.6, 2: 5.0, 1: 45.0},
    "VOTE_SIGMA_MM": 0.3,         # majority filter on the finest partition
    "OUTLINE_SIGMA_MM": {3: 0.3, 2: 0.5, 1: 0.9},
    "OUTLINE_EPS_MM": {3: 0.08, 2: 0.14, 1: 0.25},
    # reserves
    "PAPER_MIN_L": 86.0,          # a picture whose lightest passage is darker has no paper reserve
    "PAPER_MAX_CHROMA": 14.0,
    "PAPER_DE": 6.5,
    "LIGHT_SIGMA_MM": 8.0,
    "LIGHT_DL": 9.0,
    "LIGHT_BELOW_TOP_L": 18.0,    # a light reserve is within this of the picture's lightest passage
    "LIGHT_MIN_L": 62.0,
    "RESERVE_MIN_AREA_MM2": 1.2,
    "RESERVE_FLAT_MIN_AREA_MM2": {3: 1.2, 2: 5.0, 1: 45.0},
    # marks
    "MARK_SIGMAS_MM": [0.13, 0.2, 0.32, 0.5, 0.8, 1.25],
    "RIDGE_MIN_RESP": 1.1,        # scale-normalised second derivative of L*
    "RIDGE_BG_SIGMA_MM": 3.0,
    "RIDGE_BG_RATIO": 1.35,
    "RIDGE_ANISO": 0.6,
    "RIDGE_GRAD_RATIO": 0.7,
    "LINK_GAP_MM": 1.25,
    "LINK_MAX_DEG": 35.0,
    "RIDGE_MIN_LEN_MM": 1.6,
    "RIDGE_MIN_ASPECT": 2.5,
    "RIDGE_MAX_WIDTH_MM": 5.0,
    "RIDGE_MIN_DE": 5.0,
    "RIDGE_GRAIN_K": 2.6,         # and at least this many times the grain (robust sigma of L* lost to the denoise)
    "SPOT_GRAIN_K": 4.0,
    "RIDGE_MIN_Z": 1.6,
    "SPOT_MIN_RESP": 1.6,
    "SPOT_ISO": 0.4,
    "SPOT_MIN_DIAM_MM": 0.5,
    "SPOT_MAX_DIAM_MM": 5.0,
    "SPOT_MIN_DE_ROOT_MM": 11.0,  # contrast * sqrt(diameter): a small spot must be stronger
    "SPOT_MAX_ELONG": 2.2,
    "SPOT_MIN_DE": 9.0,
    "SPOT_MIN_Z": 1.5,
    "EDGE_SIGMA_MM": 0.3,
    "EDGE_LO_DL_PER_MM": 6.0,
    "EDGE_HI_DL_PER_MM": 14.0,
    "EDGE_MIN_LEN_MM": 4.0,
    "EDGE_MIN_DE": 10.0,
    "EDGE_WEIGHT": 0.5,           # an edge is partly carried by the region borders
    "FORM_MAX_AREA_MM2": 150.0,   # a fine region no larger, no wider and this distinct is also listed as a mark
    "FORM_MAX_WIDTH_MM": 6.5,
    "FORM_MIN_DE": 12.0,
    "PROFILE_HALF_MM": 5.0,
    "STANDOUT_WINDOW_MM": 10.0,   # a dark mark is darker than the local lower quartile, a light one lighter than the upper
    "STANDOUT_MIN": 0.15,
    "PROFILE_STEP_MM": 0.125,
    "DRAW_MIN_DE": 9.0,           # times the picture's contrast gain (floor 0.5), so a pale picture still gets its lines
    "DRAW_MAX_SOFT_MM": 2.0,
    "DRAW_MIN_LEN_MM": 3.0,
    "DRAW_LINK_DEG": 40.0,
    "DRAW_SMOOTH_MM": 0.8,
    "DRAW_EPS_MM": 0.1,
    "DRAW_LINE_MAX_WIDTH_MM": 1.5,
    "MAX_DRAWING": 4000,
    "SAL_REF": 60.0,
    "MAX_MARKS": 8000,
}


# ----------------------------------------------------------------------------- colour helpers

def rgb_to_lab(rgb_u8: np.ndarray) -> np.ndarray:
    return cv2.cvtColor(rgb_u8.astype(np.float32) / 255.0, cv2.COLOR_RGB2Lab)


def lab_to_rgb_u8(lab: np.ndarray) -> np.ndarray:
    a = np.asarray(lab, dtype=np.float32).reshape(-1, 1, 3)
    rgb = cv2.cvtColor(a, cv2.COLOR_Lab2RGB).reshape(-1, 3)
    return np.clip(np.round(rgb * 255.0), 0, 255).astype(np.uint8)


def r1(v) -> float:
    return round(float(v), 1)


def r2(v) -> float:
    return round(float(v), 2)


# ----------------------------------------------------------------------------- regions

def basins(den: np.ndarray, ppm: float, P: dict) -> np.ndarray:
    """Watershed basins of the colour gradient. Labels 0..n-1."""
    g = np.zeros(den.shape[:2], np.float32)
    sm = cv2.GaussianBlur(den, (0, 0), P["GRAD_SIGMA_MM"] * ppm)
    for c in range(3):
        gx = cv2.Sobel(sm[:, :, c], cv2.CV_32F, 1, 0, ksize=3) / 8.0
        gy = cv2.Sobel(sm[:, :, c], cv2.CV_32F, 0, 1, ksize=3) / 8.0
        g += gx * gx + gy * gy
    g = np.sqrt(g)
    gs = cv2.GaussianBlur(g, (0, 0), P["SEED_SIGMA_MM"] * ppm)
    # deterministic tie-break for flat areas: a tiny fixed ramp
    h, w = g.shape
    yy, xx = np.mgrid[0:h, 0:w]
    ramp = ((xx * 7 + yy * 13) % 31).astype(np.float32) * 1e-5
    pk = peak_local_max(-(gs + ramp), min_distance=max(1, int(round(P["SEED_MIN_DIST_MM"] * ppm))), exclude_border=False)
    markers = np.zeros(g.shape, np.int32)
    order = np.lexsort((pk[:, 1], pk[:, 0]))
    pk = pk[order]
    markers[pk[:, 0], pk[:, 1]] = np.arange(1, len(pk) + 1)
    lab = segmentation.watershed(g, markers)
    return (lab - 1).astype(np.int32)


def pair_stats(lab: np.ndarray, den: np.ndarray, off: int):
    """Adjacent pixel pairs with different labels: (a, b, count, sum of the colour step across the border).
    The step is the colour difference `off` pixels either side of the border."""
    h, w = lab.shape
    out = []
    for axis in (0, 1):
        if axis == 1:
            a = lab[:, :-1]; b = lab[:, 1:]
            m = a != b
            ys, xs = np.nonzero(m)
            x0 = np.clip(xs - off, 0, w - 1); x1 = np.clip(xs + 1 + off, 0, w - 1)
            st = np.linalg.norm(den[ys, x0] - den[ys, x1], axis=1)
            near = np.linalg.norm(den[ys, xs] - den[ys, xs + 1], axis=1)
            ok0 = lab[ys, x0] == lab[ys, xs]; ok1 = lab[ys, x1] == lab[ys, xs + 1]
        else:
            a = lab[:-1, :]; b = lab[1:, :]
            m = a != b
            ys, xs = np.nonzero(m)
            y0 = np.clip(ys - off, 0, h - 1); y1 = np.clip(ys + 1 + off, 0, h - 1)
            st = np.linalg.norm(den[y0, xs] - den[y1, xs], axis=1)
            near = np.linalg.norm(den[ys, xs] - den[ys + 1, xs], axis=1)
            ok0 = lab[y0, xs] == lab[ys, xs]; ok1 = lab[y1, xs] == lab[ys + 1, xs]
        out.append((a[m], b[m], st, near, ok0 & ok1))
    A = np.concatenate([o[0] for o in out]); B = np.concatenate([o[1] for o in out])
    st = np.concatenate([o[2] for o in out]); near = np.concatenate([o[3] for o in out])
    ok = np.concatenate([o[4] for o in out])
    lo = np.minimum(A, B).astype(np.int64); hi = np.maximum(A, B).astype(np.int64)
    return lo, hi, st, near, ok


def group_pairs(lo, hi, n, *vals):
    key = lo * n + hi
    uk, inv = np.unique(key, return_inverse=True)
    cnt = np.bincount(inv, minlength=len(uk)).astype(np.float64)
    sums = [np.bincount(inv, weights=v, minlength=len(uk)) for v in vals]
    return (uk // n).astype(np.int64), (uk % n).astype(np.int64), cnt, sums


def merge_levels(lab0: np.ndarray, den: np.ndarray, ppm: float, P: dict) -> dict:
    """One merge sequence cut at three thresholds. Returns {level: array basin -> region root}."""
    n = int(lab0.max()) + 1
    px_mm2 = 1.0 / (ppm * ppm)
    cnt = np.bincount(lab0.ravel(), minlength=n).astype(np.float64)
    N = (cnt * px_mm2).tolist()
    S = [np.bincount(lab0.ravel(), weights=den[:, :, c].ravel().astype(np.float64), minlength=n) for c in range(3)]
    M = [[float(S[0][i] / cnt[i]), float(S[1][i] / cnt[i]), float(S[2][i] / cnt[i])] for i in range(n)]
    lo, hi, st, _, _ = pair_stats(lab0, den, 2)
    ea, eb, ecnt, (est,) = group_pairs(lo, hi, n, st)
    adj: list[dict] = [dict() for _ in range(n)]
    for a, b, c, s in zip(ea.tolist(), eb.tolist(), ecnt.tolist(), est.tolist()):
        e = [c, s]
        adj[a][b] = e
        adj[b][a] = e
    alive = [True] * n
    ver = [0] * n
    members: list[list[int]] = [[i] for i in range(n)]
    A0 = P["MERGE_A0_MM2"]
    sqrt = math.sqrt

    def cost(a: int, b: int) -> float:
        ma = M[a]; mb = M[b]
        de = sqrt((ma[0] - mb[0]) ** 2 + (ma[1] - mb[1]) ** 2 + (ma[2] - mb[2]) ** 2)
        e = adj[a][b]
        d = 0.5 * de + 0.5 * e[1] / e[0]
        hmean = N[a] * N[b] / (N[a] + N[b])
        return d * sqrt(hmean / (hmean + A0))

    heap = []
    for a, b in zip(ea.tolist(), eb.tolist()):
        heap.append((cost(a, b), a, b, 0, 0))
    heapq.heapify(heap)

    def merge(a: int, b: int) -> int:
        if N[a] < N[b] or (N[a] == N[b] and a > b):
            a, b = b, a
        na, nb = N[a], N[b]
        t = na + nb
        ma, mb = M[a], M[b]
        M[a] = [(ma[0] * na + mb[0] * nb) / t, (ma[1] * na + mb[1] * nb) / t, (ma[2] * na + mb[2] * nb) / t]
        N[a] = t
        del adj[a][b]
        for c, e in adj[b].items():
            if c == a:
                continue
            del adj[c][b]
            f = adj[a].get(c)
            if f is None:
                adj[a][c] = e
                adj[c][a] = e
            else:
                f[0] += e[0]; f[1] += e[1]
        adj[b] = {}
        alive[b] = False
        members[a].extend(members[b]); members[b] = []
        ver[a] += 1
        va = ver[a]
        for c in adj[a]:
            if a < c:
                heapq.heappush(heap, (cost(a, c), a, c, va, ver[c]))
            else:
                heapq.heappush(heap, (cost(c, a), c, a, ver[c], va))
        return a

    # the thresholds follow the picture's own contrast: a pale, soft picture is cut as finely as a strong one
    big = cv2.GaussianBlur(den, (0, 0), P["CONTRAST_SIGMA_MM"] * ppm)
    local = float(np.sqrt(((den - big) ** 2).sum(axis=2).mean()))
    gain = (max(local, 1.0) / P["CONTRAST_REF_DE"]) ** P["CONTRAST_POW"]
    out = {"gain": gain, "local_contrast_de": local}
    for level in (3, 2, 1):
        T = P["MERGE_T"][level] * gain; amin = P["MIN_AREA_MM2"][level]
        while True:
            while heap:
                c, a, b, va, vb = heap[0]
                if not (alive[a] and alive[b]) or ver[a] != va or ver[b] != vb:
                    heapq.heappop(heap); continue
                if c > T:
                    break
                heapq.heappop(heap)
                merge(a, b)
            small = sorted((N[i], i) for i in range(n) if alive[i] and N[i] < amin)
            forced = 0
            for _, i in small:
                if not alive[i] or N[i] >= amin or not adj[i]:
                    continue
                j = min(adj[i], key=lambda c: (cost(min(i, c), max(i, c)), c))
                merge(i, j); forced += 1
            if not forced:
                break
        root = np.zeros(n, np.int64)
        for i in range(n):
            if alive[i]:
                root[members[i]] = i
        out[level] = root
    return out


def vote_smooth(lab: np.ndarray, sigma_px: float) -> np.ndarray:
    """Majority filter: each pixel takes the label with the largest Gaussian-weighted share around it."""
    h, w = lab.shape
    best = np.zeros((h, w), np.float32)
    res = lab.copy()
    pad = int(math.ceil(3 * sigma_px)) + 1
    objs = ndi.find_objects(lab + 1)
    for i, sl in enumerate(objs):
        if sl is None:
            continue
        y0 = max(0, sl[0].start - pad); y1 = min(h, sl[0].stop + pad)
        x0 = max(0, sl[1].start - pad); x1 = min(w, sl[1].stop + pad)
        m = (lab[y0:y1, x0:x1] == i).astype(np.float32)
        # replicate at the sheet edge so a region is not eroded there
        sc = cv2.GaussianBlur(m, (0, 0), sigma_px, borderType=cv2.BORDER_REPLICATE)
        b = best[y0:y1, x0:x1]
        up = sc > b
        b[up] = sc[up]
        res[y0:y1, x0:x1][up] = i
    return res


def absorb_small(comp: np.ndarray, min_px: float, group: np.ndarray | None = None) -> np.ndarray:
    """Give each connected piece smaller than min_px to the neighbour it shares the longest border with.
    comp: labels 0..n-1, each one connected piece. Returns a relabelled map (0..m-1)."""
    for _ in range(12):
        n = int(comp.max()) + 1
        area = np.bincount(comp.ravel(), minlength=n)
        small = area < min_px
        if not small.any():
            break
        a = np.concatenate([comp[:, :-1].ravel(), comp[:-1, :].ravel()]).astype(np.int64)
        b = np.concatenate([comp[:, 1:].ravel(), comp[1:, :].ravel()]).astype(np.int64)
        m = a != b
        a, b = a[m], b[m]
        a, b = np.concatenate([a, b]), np.concatenate([b, a])
        m = small[a]
        a, b = a[m], b[m]
        if len(a) == 0:
            break
        key = a * n + b
        uk, c = np.unique(key, return_counts=True)
        ka, kb = uk // n, uk % n
        # prefer a neighbour that is not itself small, then the longest border, then the lower id
        score = c.astype(np.float64) + np.where(small[kb], 0.0, 1e9)
        order = np.lexsort((kb, -score, ka))
        ka, kb = ka[order], kb[order]
        first = np.concatenate([[True], ka[1:] != ka[:-1]])
        target = np.arange(n)
        target[ka[first]] = kb[first]
        # a small piece whose only neighbours are small: merge toward the lower id to avoid cycles
        both = small[ka[first]] & small[kb[first]]
        src = ka[first][both]; dst = kb[first][both]
        target[src] = np.where(dst < src, dst, src)
        for _ in range(8):
            target = target[target]
        comp = target[comp]
        _, comp = np.unique(comp, return_inverse=True)
        comp = comp.reshape(area.shape[0] and comp.shape).astype(np.int32) if False else comp.astype(np.int32)
    return comp


def build_partitions(den: np.ndarray, ppm: float, P: dict):
    """Three nested label maps (0..n-1 each) and parent arrays."""
    lab0 = basins(den, ppm, P)
    h, w = lab0.shape
    roots = merge_levels(lab0, den, ppm, P)
    l3 = roots[3][lab0]
    _, l3 = np.unique(l3, return_inverse=True)
    l3 = l3.reshape(h, w).astype(np.int32)
    l3 = vote_smooth(l3, P["VOTE_SIGMA_MM"] * ppm)
    comp = measure.label(l3 + 1, connectivity=1).astype(np.int32) - 1
    comp = absorb_small(comp.reshape(h, w), P["MIN_AREA_MM2"][3] * ppm * ppm).reshape(h, w)
    comp = measure.label(comp + 1, connectivity=1).astype(np.int32) - 1
    n3 = int(comp.max()) + 1
    # each fine piece votes for its coarser region by majority of its pixels' basins
    maps = {3: comp}
    child = comp
    for level in (2, 1):
        coarse_of_px = roots[level][lab0]
        _, coarse_of_px = np.unique(coarse_of_px, return_inverse=True)
        coarse_of_px = coarse_of_px.reshape(h, w)
        nc = int(child.max()) + 1
        k = int(coarse_of_px.max()) + 1
        key = child.astype(np.int64).ravel() * k + coarse_of_px.ravel()
        uk, c = np.unique(key, return_counts=True)
        ch, co = uk // k, uk % k
        order = np.lexsort((co, -c, ch))
        ch, co = ch[order], co[order]
        first = np.concatenate([[True], ch[1:] != ch[:-1]])
        parent = np.zeros(nc, np.int64)
        parent[ch[first]] = co[first]
        pm = parent[child]
        pm = measure.label(pm + 1, connectivity=1).astype(np.int32) - 1
        # absorb whole pieces only: every piece is a union of children, so nesting holds
        pm = absorb_small(pm, P["MIN_AREA_MM2"][level] * ppm * ppm).reshape(h, w)
        pm = measure.label(pm + 1, connectivity=1).astype(np.int32) - 1
        maps[level] = pm
        child = pm
    # nesting: a level-3 piece could straddle after label(); enforce by majority and re-derive
    parents = {}
    for fine, coarse in ((3, 2), (2, 1)):
        f, c = maps[fine], maps[coarse]
        nf = int(f.max()) + 1
        par = np.zeros(nf, np.int64)
        par[f.ravel()] = c.ravel()  # exact nesting: any pixel gives the parent
        parents[fine] = par
    return maps, parents, roots["gain"], roots["local_contrast_de"]


def contour_polys(mask: np.ndarray, x0: int, y0: int, ppm: float, sigma_mm: float, eps_mm: float,
                  W: int, H: int) -> tuple[list, list]:
    """Outer polygon and holes (mm) of one 4-connected region mask, smoothed and simplified."""
    m = np.pad(mask.astype(np.float32), 1)
    cs = measure.find_contours(m, 0.5)
    polys = []
    for c in cs:
        if len(c) < 4:
            continue
        # contour coords are (row, col) in padded pixel centres; pixel (r, c) covers [c, c+1) x [r, r+1)
        x = c[:, 1] - 1 + x0 + 0.5
        y = c[:, 0] - 1 + y0 + 0.5
        closed = (abs(x[0] - x[-1]) < 1e-6 and abs(y[0] - y[-1]) < 1e-6)
        if closed:
            x, y = x[:-1], y[:-1]
        if len(x) < 4:
            continue
        on_l = x <= 0.01; on_r = x >= W - 0.01; on_t = y <= 0.01; on_b = y >= H - 0.01
        s = sigma_mm * ppm / 0.7
        if s > 0.3 and len(x) >= 8:
            xs = ndi.gaussian_filter1d(x, s, mode="wrap")
            ys = ndi.gaussian_filter1d(y, s, mode="wrap")
            xs[on_l] = 0.0; xs[on_r] = W; ys[on_t] = 0.0; ys[on_b] = H
            # keep the sheet corners
            for cx, cy in ((0, 0), (W, 0), (0, H), (W, H)):
                k = np.nonzero((np.abs(x - cx) < 0.01) & (np.abs(y - cy) < 0.01))[0]
                xs[k] = cx; ys[k] = cy
            x, y = xs, ys
        pts = np.stack([x, y], axis=1).astype(np.float32)
        area = 0.5 * float(np.dot(pts[:, 0], np.roll(pts[:, 1], -1)) - np.dot(pts[:, 1], np.roll(pts[:, 0], -1)))
        ap = cv2.approxPolyDP(pts.reshape(-1, 1, 2), eps_mm * ppm, True).reshape(-1, 2)
        if len(ap) < 3:
            continue
        polys.append((abs(area), (ap / ppm)))
    if not polys:
        return [], []
    polys.sort(key=lambda t: -t[0])
    outer = polys[0][1]
    holes = [p for a, p in polys[1:] if a >= 0.25 * ppm * ppm * 0.2]
    rnd = lambda p: [[r2(v[0]), r2(v[1])] for v in p]
    return rnd(outer), [rnd(hh) for hh in holes]


def percentile_by_label(lab: np.ndarray, val: np.ndarray, n: int, qs=(0.05, 0.95)):
    order = np.lexsort((val.ravel(), lab.ravel()))
    sv = val.ravel()[order]
    cnt = np.bincount(lab.ravel(), minlength=n)
    start = np.concatenate([[0], np.cumsum(cnt)[:-1]])
    out = []
    for q in qs:
        idx = start + np.clip((q * (cnt - 1)).round().astype(np.int64), 0, np.maximum(cnt - 1, 0))
        out.append(sv[np.clip(idx, 0, len(sv) - 1)])
    return out


def describe_regions(maps, parents, work_lab, den, ppm, P):
    h, w = den.shape[:2]
    px_mm2 = 1.0 / (ppm * ppm)
    L = work_lab[:, :, 0]
    band = L - cv2.GaussianBlur(L, (0, 0), 0.75 * ppm)
    Ls = cv2.GaussianBlur(L, (0, 0), 0.3 * ppm)
    gx = cv2.Sobel(Ls, cv2.CV_32F, 1, 0, ksize=3) / 8.0
    gy = cv2.Sobel(Ls, cv2.CV_32F, 0, 1, ksize=3) / 8.0
    bx = cv2.Sobel(band, cv2.CV_32F, 1, 0, ksize=3) / 8.0
    by = cv2.Sobel(band, cv2.CV_32F, 0, 1, ksize=3) / 8.0
    base = {1: 0}
    base[2] = int(maps[1].max()) + 1
    base[3] = base[2] + int(maps[2].max()) + 1
    rid = lambda level, i: f"r{base[level] + int(i) + 1}"
    regions = []
    index = {}
    for level in (1, 2, 3):
        lab = maps[level]
        n = int(lab.max()) + 1
        flat = lab.ravel()
        cnt = np.bincount(flat, minlength=n).astype(np.float64)
        mean_lab = np.stack([np.bincount(flat, weights=den[:, :, c].ravel().astype(np.float64), minlength=n) / cnt for c in range(3)], 1)
        mean_rgb = lab_to_rgb_u8(mean_lab)
        p5, p95 = percentile_by_label(lab, L, n)
        bs = lambda v: np.bincount(flat, weights=v.ravel().astype(np.float64), minlength=n)
        tex = np.sqrt(bs(band * band) / cnt)
        jxx, jyy, jxy = bs(gx * gx), bs(gy * gy), bs(gx * gy)
        coh = np.sqrt((jxx - jyy) ** 2 + 4 * jxy ** 2) / (jxx + jyy + 1e-9)
        ang = np.degrees(np.mod(0.5 * np.arctan2(2 * jxy, jxx - jyy) + 0.5 * np.pi, np.pi))
        scale = np.pi * np.sqrt(bs(band * band) / (bs(bx * bx + by * by) + 1e-9)) / ppm
        # borders
        off_n, off_f = max(2, int(round(1.25 * ppm))), max(3, int(round(4.0 * ppm)))
        lo, hi, st_n, near, ok_n = pair_stats(lab, den, off_n)
        _, _, st_f, _, ok_f = pair_stats(lab, den, off_f)
        ea, eb, ecnt, (s_near, s_stn, s_okn, s_stf, s_okf) = group_pairs(
            lo, hi, n, near, st_n * ok_n, ok_n.astype(np.float64), st_f * ok_f, ok_f.astype(np.float64))
        nb = [[] for _ in range(n)]
        for a, b, c, sn, stn, okn, stf, okf in zip(ea.tolist(), eb.tolist(), ecnt.tolist(), s_near.tolist(),
                                                   s_stn.tolist(), s_okn.tolist(), s_stf.tolist(), s_okf.tolist()):
            de_means = float(np.linalg.norm(mean_lab[a] - mean_lab[b]))
            step_n = stn / okn if okn >= 0.3 * c else de_means
            step_f = stf / okf if okf >= 0.5 * c else None
            grad = max(sn / c, 1e-3)            # dE per pixel right at the border
            # width of the transition: step / steepest slope, less the width the denoise itself adds
            cands = [step_n / grad]
            if step_f is not None and step_f > 1.25 * step_n:
                cands.append(step_f / grad)
            wpx = max(cands)
            soft = math.sqrt(max(0.0, (wpx / ppm) ** 2 - 0.45 ** 2))
            contrast = max(step_n, step_f or 0.0) if okn >= 0.3 * c else de_means
            rec_ab = {"contrast_de": r1(contrast), "softness_mm": r2(min(soft, 12.0)), "length_mm": r1(c / ppm)}
            nb[a].append((b, rec_ab)); nb[b].append((a, rec_ab))
        edge_touch = np.zeros(n, bool)
        for arr in (lab[0], lab[-1], lab[:, 0], lab[:, -1]):
            edge_touch[np.unique(arr)] = True
        objs = ndi.find_objects(lab + 1)
        for i in range(n):
            sl = objs[i]
            y0, x0 = sl[0].start, sl[1].start
            poly, holes = contour_polys(lab[sl] == i, x0, y0, ppm, P["OUTLINE_SIGMA_MM"][level], P["OUTLINE_EPS_MM"][level], w, h)
            if not poly:
                x1, y1 = sl[1].stop, sl[0].stop
                poly = [[r2(x0 / ppm), r2(y0 / ppm)], [r2(x1 / ppm), r2(y0 / ppm)], [r2(x1 / ppm), r2(y1 / ppm)], [r2(x0 / ppm), r2(y1 / ppm)]]
            boundary = [{"to": rid(level, b), **rec} for b, rec in sorted(nb[i], key=lambda t: -t[1]["length_mm"])]
            if edge_touch[i]:
                boundary.append({"to": "sheet", "contrast_de": 0.0, "softness_mm": 0.0})
            reg = {
                "id": rid(level, i), "level": level,
                "parent": rid(level - 1, parents[level][i]) if level > 1 else None,
                "polygon": poly, "holes": holes,
                "area_mm2": r2(cnt[i] * px_mm2),
                "mean_rgb": [int(v) for v in mean_rgb[i]],
                "mean_lab": [r1(v) for v in mean_lab[i]],
                "value_range": [r1(p5[i]), r1(p95[i])],
                "texture": {"strength": r2(tex[i]), "direction_deg": (r1(ang[i]) if coh[i] > 0.3 else None),
                            "coherence": r2(coh[i]), "scale_mm": r2(min(scale[i], 20.0))},
                "boundary": boundary,
            }
            regions.append(reg)
            index[(level, i)] = reg
    return regions, rid


# ----------------------------------------------------------------------------- reserves

def find_reserves(den, maps, ppm, P):
    h, w = den.shape[:2]
    L = den[:, :, 0]
    chroma = np.hypot(den[:, :, 1], den[:, :, 2])
    thr = np.percentile(L, 99.5)
    top = L >= thr
    paper_lab = np.median(den[top], axis=0)
    has_paper = bool(paper_lab[0] >= P["PAPER_MIN_L"] and math.hypot(paper_lab[1], paper_lab[2]) <= P["PAPER_MAX_CHROMA"])
    paper_rgb = lab_to_rgb_u8(paper_lab[None])[0]
    paper = np.zeros((h, w), bool)
    if has_paper:
        paper = np.linalg.norm(den - paper_lab[None, None], axis=2) <= P["PAPER_DE"]
    bg = cv2.GaussianBlur(L, (0, 0), P["LIGHT_SIGMA_MM"] * ppm)
    light = (L - bg >= P["LIGHT_DL"]) & (L >= max(P["LIGHT_MIN_L"], float(thr) - P["LIGHT_BELOW_TOP_L"]))
    k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
    both = (paper | light).astype(np.uint8)
    both = cv2.morphologyEx(both, cv2.MORPH_OPEN, k)
    both = cv2.morphologyEx(both, cv2.MORPH_CLOSE, k)
    lab = measure.label(both, connectivity=1)
    n = int(lab.max())
    out = []
    res_map = np.zeros((h, w), np.int32)
    if n == 0:
        return out, paper_rgb, paper_lab, has_paper, res_map
    cnt = np.bincount(lab.ravel(), minlength=n + 1)
    pcount = np.bincount(lab.ravel(), weights=paper.ravel().astype(np.float64), minlength=n + 1)
    objs = ndi.find_objects(lab)
    min_px = P["RESERVE_MIN_AREA_MM2"] * ppm * ppm
    keep = [i for i in range(1, n + 1) if cnt[i] >= min_px]
    keep.sort(key=lambda i: (-cnt[i], i))
    for j, i in enumerate(keep):
        sl = objs[i - 1]
        m = lab[sl] == i
        poly, holes = contour_polys(m, sl[1].start, sl[0].start, ppm, P["OUTLINE_SIGMA_MM"][3], P["OUTLINE_EPS_MM"][3], w, h)
        if not poly:
            continue
        ml = den[sl][m].mean(axis=0)
        kind = "paper" if pcount[i] >= 0.5 * cnt[i] else "light"
        rid = f"w{len(out) + 1}"
        res_map[sl][m] = len(out) + 1
        out.append({"id": rid, "polygon": poly, "holes": holes, "area_mm2": r2(cnt[i] / (ppm * ppm)),
                    "mean_rgb": [int(v) for v in lab_to_rgb_u8(ml[None])[0]], "mean_lab": [r1(v) for v in ml],
                    "kind": kind, "lift_dl": r1(float((L[sl][m] - bg[sl][m]).mean()))})
    return out, paper_rgb, paper_lab, has_paper, res_map


# ----------------------------------------------------------------------------- marks

def hessian_scales(L: np.ndarray, ppm: float, P: dict):
    """Per polarity: ridge response (max over scales), ridge scale index, spot response, spot scale index."""
    h, w = L.shape
    z = lambda: np.zeros((h, w), np.float32)
    zi = lambda: np.zeros((h, w), np.uint8)
    R = {"dark": z(), "light": z()}; Rs = {"dark": zi(), "light": zi()}
    S = {"dark": z(), "light": z()}; Ss = {"dark": zi(), "light": zi()}
    for si, smm in enumerate(P["MARK_SIGMAS_MM"]):
        s = smm * ppm
        g = cv2.GaussianBlur(L, (0, 0), s)
        gxx = cv2.Sobel(g, cv2.CV_32F, 2, 0, ksize=3) / 4.0
        gyy = cv2.Sobel(g, cv2.CV_32F, 0, 2, ksize=3) / 4.0
        gxy = cv2.Sobel(g, cv2.CV_32F, 1, 1, ksize=3) / 4.0
        gx = cv2.Sobel(g, cv2.CV_32F, 1, 0, ksize=3) / 8.0
        gy = cv2.Sobel(g, cv2.CV_32F, 0, 1, ksize=3) / 8.0
        # the discrete operator on a blur of s behaves like a slightly larger scale
        se2 = s * s + 0.35
        mean = 0.5 * (gxx + gyy)
        tmp = np.sqrt((0.5 * (gxx - gyy)) ** 2 + gxy * gxy)
        l1 = (mean + tmp) * se2
        l2 = (mean - tmp) * se2
        gm = np.sqrt(gx * gx + gy * gy) * math.sqrt(se2)
        for pol, big, small in (("dark", l1, l2), ("light", -l2, -l1)):
            ridge = np.where((big > 0) & (small < P["RIDGE_ANISO"] * big) & (gm < P["RIDGE_GRAD_RATIO"] * big), big, 0)
            up = ridge > R[pol]
            R[pol][up] = ridge[up]; Rs[pol][up] = si
            spot = np.where((small > 0) & (small >= P["SPOT_ISO"] * big), small, 0)
            up = spot > S[pol]
            S[pol][up] = spot[up]; Ss[pol][up] = si
    return R, Rs, S, Ss


def trace_skeleton(sk: np.ndarray) -> list[np.ndarray]:
    """Split a 1-px skeleton at junctions and return ordered pixel chains as (n, 2) arrays of x, y."""
    sk = sk.astype(np.uint8)
    nb = cv2.filter2D(sk, cv2.CV_16S, np.ones((3, 3), np.float32), borderType=cv2.BORDER_CONSTANT) - sk
    body = (sk > 0) & (nb <= 2)
    n, lab = cv2.connectedComponents(body.astype(np.uint8), connectivity=8)
    ys, xs = np.nonzero(lab)
    ids = lab[ys, xs]
    order = np.argsort(ids, kind="stable")
    ys, xs, ids = ys[order], xs[order], ids[order]
    cuts = np.nonzero(np.diff(ids))[0] + 1
    chains = []
    NB = ((0, 1), (1, 0), (0, -1), (-1, 0), (1, 1), (1, -1), (-1, 1), (-1, -1))
    for yy, xx in zip(np.split(ys, cuts), np.split(xs, cuts)):
        m = len(yy)
        if m == 1:
            chains.append(np.array([[xx[0], yy[0]]], np.float32)); continue
        pts = set(zip(yy.tolist(), xx.tolist()))
        start = None
        for p in sorted(pts):
            c = sum(1 for d in NB if (p[0] + d[0], p[1] + d[1]) in pts)
            if c <= 1:
                start = p; break
        if start is None:
            start = min(pts)
        path = [start]; pts.discard(start); cur = start
        while pts:
            nxt = None
            for d in NB:
                q = (cur[0] + d[0], cur[1] + d[1])
                if q in pts:
                    nxt = q; break
            if nxt is None:
                break
            path.append(nxt); pts.discard(nxt); cur = nxt
        chains.append(np.array([[p[1], p[0]] for p in path], np.float32))
    return chains


def link_chains(chains: list[np.ndarray], gap_px: float, max_deg: float) -> list[np.ndarray]:
    """Join chain ends that face each other across a junction or a short gap."""
    n = len(chains)
    if n == 0:
        return []
    ends = []; dirs = []
    for c in chains:
        k = min(5, len(c) - 1)
        for e in (0, 1):
            p = c[0] if e == 0 else c[-1]
            q = c[k] if e == 0 else c[-1 - k]
            d = p - q
            nrm = float(np.hypot(d[0], d[1]))
            ends.append(p); dirs.append(d / nrm if nrm > 0 else np.zeros(2, np.float32))
    ends = np.array(ends); dirs = np.array(dirs)
    tree = cKDTree(ends)
    pairs = tree.query_pairs(gap_px, output_type="ndarray")
    if len(pairs) == 0:
        return chains
    i, j = pairs[:, 0], pairs[:, 1]
    ok = (i // 2) != (j // 2)
    i, j = i[ok], j[ok]
    cosd = -np.sum(dirs[i] * dirs[j], axis=1)
    g = ends[j] - ends[i]
    gl = np.hypot(g[:, 0], g[:, 1])
    gu = g / np.maximum(gl, 1e-6)[:, None]
    al_i = np.where(gl > 1.6, np.sum(gu * dirs[i], axis=1), 1.0)
    al_j = np.where(gl > 1.6, -np.sum(gu * dirs[j], axis=1), 1.0)
    cmin = math.cos(math.radians(max_deg))
    has_dir = (np.abs(dirs[i]).sum(1) > 0) & (np.abs(dirs[j]).sum(1) > 0)
    ok = has_dir & (cosd >= cmin) & (al_i >= cmin - 0.1) & (al_j >= cmin - 0.1)
    i, j, score = i[ok], j[ok], (cosd - 0.04 * gl)[ok]
    order = np.lexsort((j, i, -score))
    link = {}
    uf = list(range(n))

    def find(a):
        while uf[a] != a:
            uf[a] = uf[uf[a]]; a = uf[a]
        return a

    for t in order:
        a, b = int(i[t]), int(j[t])
        if a in link or b in link:
            continue
        ra, rb = find(a // 2), find(b // 2)
        if ra == rb:
            continue
        uf[ra] = rb
        link[a] = b; link[b] = a
    used = [False] * n
    out = []
    for s in range(n):
        if used[s]:
            continue
        # walk to a free end
        seg, e = s, 0
        seen = {s}
        while (seg * 2 + e) in link:
            o = link[seg * 2 + e]
            seg2, e2 = o // 2, o % 2
            if seg2 in seen:
                break
            seen.add(seg2)
            seg, e = seg2, 1 - e2
        # now traverse from end e of seg to the other side
        parts = []
        cur, ent = seg, e
        while True:
            used[cur] = True
            c = chains[cur]
            parts.append(c if ent == 0 else c[::-1])
            ex = cur * 2 + (1 - ent)
            if ex not in link:
                break
            o = link[ex]
            cur, ent = o // 2, o % 2
            if used[cur]:
                break
        out.append(np.concatenate(parts, axis=0))
    return out


def resample_path(p: np.ndarray, step: float) -> np.ndarray:
    if len(p) < 2:
        return p.astype(np.float32)
    d = np.hypot(np.diff(p[:, 0]), np.diff(p[:, 1]))
    t = np.concatenate([[0], np.cumsum(d)])
    if t[-1] <= 0:
        return p[:1].astype(np.float32)
    m = max(2, int(round(t[-1] / step)) + 1)
    tt = np.linspace(0, t[-1], m)
    return np.stack([np.interp(tt, t, p[:, 0]), np.interp(tt, t, p[:, 1])], 1).astype(np.float32)


def smooth_path(p: np.ndarray, sigma: float) -> np.ndarray:
    if len(p) < 5:
        return p
    q = p.copy()
    q[:, 0] = ndi.gaussian_filter1d(p[:, 0], sigma, mode="nearest")
    q[:, 1] = ndi.gaussian_filter1d(p[:, 1], sigma, mode="nearest")
    q[0], q[-1] = p[0], p[-1]
    return q


def path_normals(p: np.ndarray) -> np.ndarray:
    if len(p) < 2:
        return np.tile(np.array([[0.0, 1.0]], np.float32), (len(p), 1))
    k = 2
    a = np.concatenate([np.repeat(p[:1], k, 0), p, np.repeat(p[-1:], k, 0)])
    t = a[2 * k:] - a[:-2 * k]
    nrm = np.maximum(np.hypot(t[:, 0], t[:, 1]), 1e-6)
    t = t / nrm[:, None]
    return np.stack([-t[:, 1], t[:, 0]], 1).astype(np.float32)


def sample_profiles(img: np.ndarray, pts: np.ndarray, nrm: np.ndarray, offs_px: np.ndarray) -> np.ndarray:
    """Bilinear samples of img (H, W, C) at pts + nrm * off. Returns (N, K, C)."""
    X = pts[:, 0, None] + nrm[:, 0, None] * offs_px[None]
    Y = pts[:, 1, None] + nrm[:, 1, None] * offs_px[None]
    coords = np.stack([Y.ravel(), X.ravel()])
    out = np.empty((X.size, img.shape[2]), np.float32)
    for c in range(img.shape[2]):
        out[:, c] = ndi.map_coordinates(img[:, :, c], coords, order=1, mode="nearest")
    return out.reshape(X.shape[0], X.shape[1], img.shape[2])


def measure_bar(prof: np.ndarray, offs_mm: np.ndarray, sign: float, ch: int = 0):
    """prof (K, 3) Lab across a ridge or spot; sign +1 dark, -1 light. Returns width_mm, centre Lab, surround
    Lab, depth (L units), asymmetry, or None."""
    K = len(offs_mm)
    step = float(offs_mm[1] - offs_mm[0])
    v = sign * prof[:, ch]               # a dark bar is a minimum of v
    c0 = K // 2
    r = max(1, int(round(0.4 / step)))
    c = c0 - r + int(np.argmin(v[c0 - r:c0 + r + 1]))
    vc = float(v[c])

    def shoulder(direction: int):
        best = vc; bi = c; i = c
        lim = int(round(4.2 / step))
        for _ in range(lim):
            i += direction
            if i < 0 or i >= K:
                break
            if v[i] > best:
                best = float(v[i]); bi = i
            elif v[i] < best - max(1.0, 0.25 * (best - vc)):
                break
        return bi, best

    li, lv = shoulder(-1)
    ri, rv = shoulder(+1)
    dl, dr = lv - vc, rv - vc
    depth = min(dl, dr)
    if depth <= 0.3:
        return None

    def cross(i_sh: int, v_sh: float, direction: int):
        half = vc + 0.5 * (v_sh - vc)
        i = c
        while i != i_sh:
            j = i + direction
            if v[j] >= half:
                f = (half - v[i]) / max(1e-6, v[j] - v[i])
                return (i + direction * f - c) * step
            i = j
        return (i_sh - c) * step

    xl = cross(li, lv, -1)
    xr = cross(ri, rv, +1)
    width = float(xr - xl)
    surround = 0.5 * (prof[li] + prof[ri])
    asym = abs(dl - dr) / max(depth, 1e-3)
    return width, prof[c].copy(), surround, float(depth), float(asym), float(offs_mm[c])


def find_marks(work_lab, den, maps, regions, rid, ppm, P, sheet_w_mm, sheet_h_mm):
    h, w = work_lab.shape[:2]
    light_lab = cv2.GaussianBlur(work_lab, (0, 0), 0.5)   # a touch of blur for sampling
    step_mm = P["PROFILE_STEP_MM"]
    offs_mm = np.arange(-P["PROFILE_HALF_MM"], P["PROFILE_HALF_MM"] + 1e-6, step_mm)
    offs_px = (offs_mm * ppm).astype(np.float32)
    l3 = maps[3]
    marks = []
    ridge_cover = np.zeros((h, w), np.uint8)      # every accepted ridge, with a margin (edges defer to it)
    taken = np.zeros((h, w), np.uint8)            # accepted ridges and spots at their own width
    # the picture's own grain: a mark must clear it as well as the fixed floor
    resid = work_lab[:, :, 0] - den[:, :, 0]
    grain = 1.4826 * float(np.median(np.abs(resid - np.median(resid))))
    ridge_min_de = max(P["RIDGE_MIN_DE"], P["RIDGE_GRAIN_K"] * grain)
    spot_min_de = max(P["SPOT_MIN_DE"], P["SPOT_GRAIN_K"] * grain)
    dbg = [tuple(float(v) for v in s.split(",")) for s in os.environ.get("CAT_DEBUG", "").split(";") if s]

    def debug(x_px, y_px, *msg):
        for dx, dy in dbg:
            if abs((x_px + 0.5) / ppm - dx) < 1.5 and abs((y_px + 0.5) / ppm - dy) < 1.5:
                print("    debug", r1((x_px + 0.5) / ppm), r1((y_px + 0.5) / ppm), *msg)

    def region_at(x_px, y_px):
        xi = int(min(w - 1, max(0, round(x_px)))); yi = int(min(h - 1, max(0, round(y_px))))
        return rid(3, l3[yi, xi])

    def de(a, b):
        return float(np.linalg.norm(np.asarray(a) - np.asarray(b)))

    sal_ref = P["SAL_REF"]

    def salience(contrast, area, coh):
        return 1.0 - math.exp(-contrast * math.sqrt(max(area, 1e-6)) * coh / sal_ref)

    def path_mm(p, eps_mm=0.1):
        ap = cv2.approxPolyDP(p.reshape(-1, 1, 2).astype(np.float32), eps_mm * ppm, False).reshape(-1, 2)
        return [[r2((x + 0.5) / ppm), r2((y + 0.5) / ppm)] for x, y in ap]

    def rgb_of(lab):
        return [int(v) for v in lab_to_rgb_u8(np.asarray(lab)[None])[0]]

    # ---- small strong regions read as marks (a pupil, a brow, a hawse hole): take them from the fine partition
    by_id = {r["id"]: r for r in regions}
    objs = ndi.find_objects(l3 + 1)
    for i, sl in enumerate(objs):
        reg = by_id[rid(3, i)]
        if reg["area_mm2"] > P["FORM_MAX_AREA_MM2"]:
            continue
        nbs = [b for b in reg["boundary"] if b["to"] != "sheet"]
        tot = sum(b["length_mm"] for b in nbs)
        if tot <= 0:
            continue
        sur = sum(np.array(by_id[b["to"]]["mean_lab"]) * b["length_mm"] for b in nbs) / tot
        centre = np.array(reg["mean_lab"])
        contrast = de(centre, sur)
        # the weakest tenth of the outline must still separate it: the form is closed all round
        weak = sorted(nbs, key=lambda b: de(centre, by_id[b["to"]]["mean_lab"]))
        acc = 0.0; floor_de = contrast
        for b in weak:
            acc += b["length_mm"]; floor_de = de(centre, by_id[b["to"]]["mean_lab"])
            if acc >= 0.2 * tot:
                break
        if contrast < P["FORM_MIN_DE"] or floor_de < 0.4 * P["FORM_MIN_DE"]:
            continue
        m = (l3[sl] == i).astype(np.uint8)
        mp = np.pad(m, 1)
        dt = cv2.distanceTransform(mp, cv2.DIST_L2, 5)
        rmax = float(dt.max()) / ppm
        if 2 * rmax > P["FORM_MAX_WIDTH_MM"]:
            continue
        x0, y0 = sl[1].start - 1, sl[0].start - 1
        sk = morphology.skeletonize(mp > 0)
        chains = link_chains(trace_skeleton(sk), P["LINK_GAP_MM"] * ppm, 50.0)
        made = False
        n_before = len(marks)
        for c in chains:
            if len(c) < 4:
                continue
            p = smooth_path(resample_path(c, 1.0), 1.5)
            # the stroke ends where its colour ends: trim ends that already look like the surround
            gx_ = np.clip(np.round(p[:, 0] + x0).astype(int), 0, w - 1); gy_ = np.clip(np.round(p[:, 1] + y0).astype(int), 0, h - 1)
            own = np.linalg.norm(den[gy_, gx_] - centre[None], axis=1) <= np.linalg.norm(den[gy_, gx_] - sur[None], axis=1)
            if not own.any():
                continue
            keep = np.nonzero(own)[0]
            p = p[keep[0]:keep[-1] + 1]
            if len(p) < 4:
                continue
            ln_mm = float(np.hypot(np.diff(p[:, 0]), np.diff(p[:, 1])).sum()) / ppm
            xi = np.clip(np.round(p[:, 0]).astype(int), 0, mp.shape[1] - 1); yi = np.clip(np.round(p[:, 1]).astype(int), 0, mp.shape[0] - 1)
            width = 2.0 * float(np.median(dt[yi, xi])) / ppm
            ln_full = ln_mm + width          # the skeleton stops half a width short of each end
            if width <= 0 or ln_full < P["RIDGE_MIN_ASPECT"] * width or ln_full < P["RIDGE_MIN_LEN_MM"]:
                continue
            pg = p + np.array([x0, y0], np.float32)
            # a region drawn round a thin line is fatter than the line: prefer the width measured across it
            pr = np.median(sample_profiles(light_lab, pg, path_normals(pg), offs_px), axis=0)
            mb = measure_bar(pr, offs_mm, 1.0 if centre[0] <= sur[0] else -1.0, 0)
            if width <= P["DRAW_LINE_MAX_WIDTH_MM"] and mb is not None and 0.2 <= mb[0] < width:
                width = mb[0]
            mid = pg[len(pg) // 2]
            marks.append({"kind": "ridge", "polarity": "dark" if centre[0] <= sur[0] else "light", "path": path_mm(pg),
                          "width_mm": r2(width), "length_mm": r1(ln_full), "rgb": rgb_of(centre), "surround_rgb": rgb_of(sur),
                          "contrast_de": r1(contrast), "salience": salience(contrast, ln_full * width, 0.9),
                          "coherence": 0.9, "found_in": "region", "region": reg["id"]})
            made = True
        if not made and reg["area_mm2"] <= 4.5 * math.pi * rmax * rmax:
            ys, xs = np.nonzero(dt >= 0.8 * dt.max())
            cx, cy = float(xs.mean()) + x0, float(ys.mean()) + y0
            diam = math.sqrt(4.0 * reg["area_mm2"] / math.pi)
            marks.append({"kind": "spot", "polarity": "dark" if centre[0] <= sur[0] else "light",
                          "center": [r2((cx + 0.5) / ppm), r2((cy + 0.5) / ppm)], "width_mm": r2(diam), "length_mm": r2(diam),
                          "rgb": rgb_of(centre), "surround_rgb": rgb_of(sur), "contrast_de": r1(contrast),
                          "salience": salience(contrast, reg["area_mm2"], 0.9), "coherence": 0.9,
                          "found_in": "region", "region": reg["id"]})
        if len(marks) > n_before:
            taken[sl][m > 0] = 1
            if marks[-1]["kind"] == "ridge":
                ridge_cover[sl][m > 0] = 1
    sw, sh = max(8, int(round(w / ppm))), max(8, int(round(h / ppm)))
    win = int(round(P["STANDOUT_WINDOW_MM"])) | 1
    # channel 0 is L*; 1 and 2 are a* and b*, so a mark that differs in hue but not in value is still found
    for ch in (0, 1, 2):
        C = work_lab[:, :, ch]
        R, Rs, S, Ss = hessian_scales(C, ppm, P)
        # local quartiles at 1 px/mm: what the surroundings mostly are
        small = cv2.resize(den[:, :, ch], (sw, sh), interpolation=cv2.INTER_AREA)
        ref = {"dark": cv2.resize(ndi.percentile_filter(small, 25, size=win, mode="nearest"), (w, h), interpolation=cv2.INTER_LINEAR),
               "light": cv2.resize(ndi.percentile_filter(small, 75, size=win, mode="nearest"), (w, h), interpolation=cv2.INTER_LINEAR)}
        new_taken = np.zeros((h, w), np.uint8)
        for pol, sign in (("dark", 1.0), ("light", -1.0)):      # for a* and b*: low and high
            resp = R[pol]
            bg = cv2.GaussianBlur(np.maximum(resp, S[pol]), (0, 0), P["RIDGE_BG_SIGMA_MM"] * ppm) + 0.15

            def standout(xs, ys, centre_v, depth):
                r = float(np.median(ref[pol][ys, xs]))
                return max(0.0, min(1.0, sign * (r - centre_v) / max(depth, 1e-3)))

            # ---- spots
            sresp = S[pol]
            pk = peak_local_max(sresp, min_distance=2, threshold_abs=P["SPOT_MIN_RESP"], exclude_border=False)
            pk = pk[np.lexsort((pk[:, 1], pk[:, 0]))]
            zs = sresp[pk[:, 0], pk[:, 1]] / bg[pk[:, 0], pk[:, 1]]
            for (yy, xx), zz in zip(pk[zs < P["SPOT_MIN_Z"]], zs[zs < P["SPOT_MIN_Z"]]):
                debug(xx, yy, "spot", ch, pol, "z too low", r2(zz))
            pk = pk[zs >= P["SPOT_MIN_Z"]]
            pk = pk[taken[pk[:, 0], pk[:, 1]] == 0] if len(pk) else pk
            spots = []
            if len(pk):
                angs = np.radians([0, 45, 90, 135])
                pts = np.repeat(pk[:, ::-1].astype(np.float32), 4, axis=0)
                nrm = np.tile(np.stack([np.cos(angs), np.sin(angs)], 1).astype(np.float32), (len(pk), 1))
                prof = sample_profiles(light_lab, pts, nrm, offs_px).reshape(len(pk), 4, len(offs_px), 3)
                for t in range(len(pk)):
                    y, x = int(pk[t, 0]), int(pk[t, 1])
                    ms = [measure_bar(prof[t, a], offs_mm, sign, ch) for a in range(4)]
                    if any(m is None for m in ms):
                        debug(x, y, "spot", ch, pol, "no bar in some direction"); continue
                    ws = np.array([m[0] for m in ms])
                    depths = np.array([m[3] for m in ms])
                    diam = float(np.sqrt(ws.min() * ws.max()))
                    centre = np.mean([m[1] for m in ms], axis=0)
                    sur = np.mean([m[2] for m in ms], axis=0)
                    contrast = de(centre, sur)
                    so = standout(x, y, float(centre[ch]), float(depths.mean()))
                    why = None
                    if ws.max() > P["SPOT_MAX_DIAM_MM"]: why = "too wide"
                    elif ws.max() / max(ws.min(), 0.125) > P["SPOT_MAX_ELONG"]: why = "elongated"
                    elif diam < P["SPOT_MIN_DIAM_MM"]: why = "too small"
                    elif contrast < spot_min_de: why = "weak"
                    elif depths.min() < 0.35 * depths.max(): why = "open on one side"
                    elif contrast * math.sqrt(diam) < P["SPOT_MIN_DE_ROOT_MM"]: why = "weak for its size"
                    elif so < P["STANDOUT_MIN"]: why = "does not stand out"
                    debug(x, y, "spot", ch, pol, why or "kept", "ws", ws.round(2), "depths", depths.round(1), "dE", r1(contrast), "so", r2(so))
                    if why:
                        continue
                    spots.append({"x": x, "y": y, "diam": diam, "centre": centre, "sur": sur, "contrast": contrast,
                                  "z": float(sresp[y, x] / bg[y, x]), "so": so})
            spots.sort(key=lambda s: (-s["contrast"] * s["diam"], s["y"], s["x"]))
            kept = []
            occ = np.zeros((h, w), np.uint8)
            for s in spots:
                if occ[s["y"], s["x"]]:
                    continue
                cv2.circle(occ, (s["x"], s["y"]), max(1, int(round(0.6 * s["diam"] * ppm))), 1, -1)
                kept.append(s)
            # ---- ridges
            mask = (resp > P["RIDGE_MIN_RESP"]) & (resp > P["RIDGE_BG_RATIO"] * bg)
            ncc, cl, st, _ = cv2.connectedComponentsWithStats(mask.astype(np.uint8), connectivity=8)
            mask = (st[:, cv2.CC_STAT_AREA] >= max(3, int(0.15 * ppm * ppm)))[cl] & mask
            sk = morphology.skeletonize(mask)
            chains = link_chains(trace_skeleton(sk), P["LINK_GAP_MM"] * ppm, P["LINK_MAX_DEG"])
            min_len_px = P["RIDGE_MIN_LEN_MM"] * ppm
            paths = []
            for c in chains:
                if len(c) < 0.6 * min_len_px:
                    continue
                p = smooth_path(resample_path(c, 1.0), 1.2)
                if float(np.hypot(np.diff(p[:, 0]), np.diff(p[:, 1])).sum()) >= min_len_px:
                    paths.append(p)
            ridge_here = np.zeros((h, w), np.uint8)
            if paths:
                allp = np.concatenate(paths); alln = np.concatenate([path_normals(p) for p in paths])
                prof = sample_profiles(light_lab, allp, alln, offs_px)
                pos = 0
                for p in paths:
                    n = len(p)
                    pr = np.median(prof[pos:pos + n], axis=0); pos += n
                    m = measure_bar(pr, offs_mm, sign, ch)
                    if m is None:
                        continue
                    width, centre, sur, depth, asym, shift = m
                    ln_mm = float(np.hypot(np.diff(p[:, 0]), np.diff(p[:, 1])).sum()) / ppm
                    if width > P["RIDGE_MAX_WIDTH_MM"] or ln_mm < max(P["RIDGE_MIN_LEN_MM"], P["RIDGE_MIN_ASPECT"] * width):
                        continue
                    contrast = de(centre, sur)
                    if contrast < ridge_min_de or asym > 2.5:
                        continue
                    xi = np.clip(np.round(p[:, 0]).astype(int), 0, w - 1); yi = np.clip(np.round(p[:, 1]).astype(int), 0, h - 1)
                    zval = float(np.median(resp[yi, xi] / bg[yi, xi]))
                    if zval < P["RIDGE_MIN_Z"]:
                        continue
                    so = standout(xi, yi, float(centre[ch]), depth)
                    if so < P["STANDOUT_MIN"]:
                        continue
                    # a chain of dots is kept as its spots; a line already found in another channel is not repeated
                    if float(occ[yi, xi].mean()) > 0.45 or float(taken[yi, xi].mean()) > 0.5:
                        continue
                    d = p[-1] - p[0]
                    straight = float(np.hypot(d[0], d[1]) / max(1e-6, ln_mm * ppm))
                    width = max(width, 0.2)
                    coh = (min(1.0, max(0.25, zval / 4.0)) * (0.7 + 0.3 * min(1.0, straight + 0.2))
                           / (1.0 + 0.25 * max(0.0, asym - 0.5)) * (0.4 + 0.6 * so))
                    ipts = np.round(p).astype(np.int32).reshape(-1, 1, 2)
                    cv2.polylines(ridge_cover, [ipts], False, 1, thickness=max(1, int(round((width + 1.0) * ppm))))
                    cv2.polylines(ridge_here, [ipts], False, 1, thickness=max(1, int(round(width * ppm))))
                    mid = p[len(p) // 2]
                    marks.append({"kind": "ridge", "polarity": "dark" if centre[0] <= sur[0] else "light", "path": path_mm(p),
                                  "width_mm": r2(width), "length_mm": r1(ln_mm),
                                  "rgb": rgb_of(centre), "surround_rgb": rgb_of(sur), "contrast_de": r1(contrast),
                                  "salience": salience(contrast, ln_mm * max(width, 0.25), coh),
                                  "coherence": r2(coh), "found_in": "Lab"[ch], "region": region_at(mid[0], mid[1])})
            for s in kept:
                if ridge_here[s["y"], s["x"]]:      # a spot on an accepted line of this pass is part of the line
                    continue
                coh = min(1.0, max(0.25, s["z"] / 5.0)) * (0.4 + 0.6 * s["so"])
                cv2.circle(new_taken, (s["x"], s["y"]), max(1, int(round(0.5 * s["diam"] * ppm))), 1, -1)
                marks.append({"kind": "spot", "polarity": "dark" if s["centre"][0] <= s["sur"][0] else "light",
                              "center": [r2((s["x"] + 0.5) / ppm), r2((s["y"] + 0.5) / ppm)],
                              "width_mm": r2(s["diam"]), "length_mm": r2(s["diam"]),
                              "rgb": rgb_of(s["centre"]), "surround_rgb": rgb_of(s["sur"]), "contrast_de": r1(s["contrast"]),
                              "salience": salience(s["contrast"], 0.785 * s["diam"] ** 2, coh),
                              "coherence": r2(coh), "found_in": "Lab"[ch], "region": region_at(s["x"], s["y"])})
            new_taken |= ridge_here
        taken |= new_taken
    # ---- edges
    Ld = cv2.GaussianBlur(den[:, :, 0], (0, 0), P["EDGE_SIGMA_MM"] * ppm)
    gx = cv2.Sobel(Ld, cv2.CV_32F, 1, 0, ksize=3) / 8.0
    gy = cv2.Sobel(Ld, cv2.CV_32F, 0, 1, ksize=3) / 8.0
    k = 100.0
    can = cv2.Canny(np.clip(gx * k, -32000, 32000).astype(np.int16), np.clip(gy * k, -32000, 32000).astype(np.int16),
                    P["EDGE_LO_DL_PER_MM"] / ppm * k, P["EDGE_HI_DL_PER_MM"] / ppm * k, L2gradient=True)
    sk = morphology.skeletonize(can > 0)
    chains = link_chains(trace_skeleton(sk), P["LINK_GAP_MM"] * ppm, P["LINK_MAX_DEG"])
    min_len_px = P["EDGE_MIN_LEN_MM"] * ppm
    paths = []
    for c in chains:
        if len(c) < 0.6 * min_len_px:
            continue
        p = smooth_path(resample_path(c, 1.0), 1.2)
        if float(np.hypot(np.diff(p[:, 0]), np.diff(p[:, 1])).sum()) >= min_len_px:
            paths.append(p)
    gmag = np.sqrt(gx * gx + gy * gy)
    gbg = cv2.GaussianBlur(gmag, (0, 0), P["RIDGE_BG_SIGMA_MM"] * ppm) + 0.05
    if paths:
        allp = np.concatenate(paths); alln = np.concatenate([path_normals(p) for p in paths])
        prof = sample_profiles(den, allp, alln, offs_px)
        i_a = np.nonzero((offs_mm >= -1.5) & (offs_mm <= -0.9))[0]
        i_b = np.nonzero((offs_mm >= 0.9) & (offs_mm <= 1.5))[0]
        i_c = np.nonzero(np.abs(offs_mm) <= 1.5)[0]
        pos = 0
        for p in paths:
            n = len(p)
            pr = np.median(prof[pos:pos + n], axis=0); pos += n
            xi = np.clip(np.round(p[:, 0]).astype(int), 0, w - 1); yi = np.clip(np.round(p[:, 1]).astype(int), 0, h - 1)
            if float(ridge_cover[yi, xi].mean()) > 0.5:
                continue
            A = pr[i_a].mean(axis=0); B = pr[i_b].mean(axis=0)
            contrast = de(A, B)
            if contrast < P["EDGE_MIN_DE"]:
                continue
            axis = (B - A) / max(contrast, 1e-6)
            t = (pr[i_c] - A[None]) @ axis / contrast
            inside = (t > 0.1) & (t < 0.9)
            soft = max(step_mm, float(inside.sum()) * step_mm)
            ln_mm = float(np.hypot(np.diff(p[:, 0]), np.diff(p[:, 1])).sum()) / ppm
            zval = float(np.median(gmag[yi, xi] / gbg[yi, xi]))
            coh = min(1.0, max(0.25, zval / 4.0))
            dark, lightc = (A, B) if A[0] < B[0] else (B, A)
            mid = p[len(p) // 2]
            marks.append({"kind": "edge", "polarity": "dark", "path": path_mm(p),
                          "width_mm": r2(soft), "length_mm": r1(ln_mm),
                          "rgb": [int(v) for v in lab_to_rgb_u8(dark[None])[0]],
                          "surround_rgb": [int(v) for v in lab_to_rgb_u8(lightc[None])[0]],
                          "contrast_de": r1(contrast),
                          "dark_side": "left" if A[0] < B[0] else "right",
                          "salience": salience(contrast, ln_mm * 0.4, coh * P["EDGE_WEIGHT"] / (1.0 + soft)),
                          "coherence": r2(coh), "found_in": "edge", "region": region_at(mid[0], mid[1])})
    marks.sort(key=lambda m: (-m["salience"], m["kind"], json.dumps(m.get("path") or m.get("center"))))
    marks = marks[:P["MAX_MARKS"]]
    for i, m in enumerate(marks):
        m["salience"] = round(m["salience"], 4)
        m["rank"] = i + 1
    out = [{"id": f"m{i + 1}", **m} for i, m in enumerate(marks)]
    return out, grain


# ----------------------------------------------------------------------------- drawing

def find_drawing(den, maps, regions, marks, ppm, P, gain):
    """Contour lines a draughtsman would pencil in before painting: the borders of the fine partition that are
    distinct and not soft, as smooth open polylines, each tagged with the coarsest level it still divides
    (1 = outline of a main mass), plus the thin dark lines among the marks. Kept apart from the paint marks."""
    h, w = den.shape[:2]
    l1, l2, l3 = maps[1], maps[2], maps[3]
    b = np.zeros((h, w), bool)
    b[:, :-1] |= l3[:, :-1] != l3[:, 1:]
    b[:-1, :] |= l3[:-1, :] != l3[1:, :]
    chains = link_chains(trace_skeleton(morphology.skeletonize(b)), P["LINK_GAP_MM"] * ppm, P["DRAW_LINK_DEG"])
    min_len_px = P["DRAW_MIN_LEN_MM"] * ppm
    paths = []
    for c in chains:
        if len(c) < 0.6 * min_len_px:
            continue
        p = smooth_path(resample_path(c, 1.0), P["DRAW_SMOOTH_MM"] * ppm)
        if float(np.hypot(np.diff(p[:, 0]), np.diff(p[:, 1])).sum()) >= min_len_px:
            paths.append(p)
    # thin dark lines already measured as marks: one pencil line each, and no double contour beside them
    thin = np.zeros((h, w), np.uint8)
    lines = []
    min_de = P["DRAW_MIN_DE"] * min(1.0, max(0.5, gain))
    for m in marks:
        if (m["kind"] == "ridge" and m["polarity"] == "dark" and m["width_mm"] <= P["DRAW_LINE_MAX_WIDTH_MM"]
                and m["length_mm"] >= P["DRAW_MIN_LEN_MM"] and m["contrast_de"] >= min_de and m["coherence"] >= 0.3):
            pts = np.round(np.asarray(m["path"]) * ppm - 0.5).astype(np.int32).reshape(-1, 1, 2)
            cv2.polylines(thin, [pts], False, 1, thickness=max(1, int(round((m["width_mm"] + 0.8) * ppm))))
            lines.append({"path": m["path"], "source": "line", "level": 3, "contrast_de": m["contrast_de"],
                          "softness_mm": 0.0, "length_mm": m["length_mm"], "mark": m["id"], "dark_side": None,
                          "_c": m["contrast_de"], "_soft": 0.0, "_lvl": 0.8})
    step_mm = P["PROFILE_STEP_MM"]
    offs_mm = np.arange(-3.0, 3.0 + 1e-6, step_mm)
    offs_px = (offs_mm * ppm).astype(np.float32)
    i_a = np.nonzero((offs_mm >= -1.5) & (offs_mm <= -0.9))[0]
    i_b = np.nonzero((offs_mm >= 0.9) & (offs_mm <= 1.5))[0]
    i_c = np.nonzero(np.abs(offs_mm) <= 1.5)[0]
    if paths:
        allp = np.concatenate(paths); alln = np.concatenate([path_normals(p) for p in paths])
        prof = sample_profiles(den, allp, alln, offs_px)
        pos = 0
        for p in paths:
            n = len(p)
            nr = alln[pos:pos + n]
            pr = np.median(prof[pos:pos + n], axis=0); pos += n
            xi = np.clip(np.round(p[:, 0]).astype(int), 0, w - 1); yi = np.clip(np.round(p[:, 1]).astype(int), 0, h - 1)
            if float(thin[yi, xi].mean()) > 0.5:
                continue
            A = pr[i_a].mean(axis=0); B = pr[i_b].mean(axis=0)
            contrast = float(np.linalg.norm(A - B))
            if contrast < min_de:
                continue
            axis = (B - A) / max(contrast, 1e-6)
            t = (pr[i_c] - A[None]) @ axis / contrast
            soft = max(step_mm, float(((t > 0.1) & (t < 0.9)).sum()) * step_mm)
            if soft > P["DRAW_MAX_SOFT_MM"]:
                continue
            # which levels does this line divide: labels two working pixels either side
            xa = np.clip(np.round(p[:, 0] - 2 * nr[:, 0]).astype(int), 0, w - 1); ya = np.clip(np.round(p[:, 1] - 2 * nr[:, 1]).astype(int), 0, h - 1)
            xb = np.clip(np.round(p[:, 0] + 2 * nr[:, 0]).astype(int), 0, w - 1); yb = np.clip(np.round(p[:, 1] + 2 * nr[:, 1]).astype(int), 0, h - 1)
            level = 1 if float((l1[ya, xa] != l1[yb, xb]).mean()) > 0.5 else (2 if float((l2[ya, xa] != l2[yb, xb]).mean()) > 0.5 else 3)
            ln_mm = float(np.hypot(np.diff(p[:, 0]), np.diff(p[:, 1])).sum()) / ppm
            ap = cv2.approxPolyDP(p.reshape(-1, 1, 2).astype(np.float32), P["DRAW_EPS_MM"] * ppm, False).reshape(-1, 2)
            lines.append({"path": [[r2((x + 0.5) / ppm), r2((y + 0.5) / ppm)] for x, y in ap], "source": "contour", "level": level,
                          "contrast_de": r1(contrast), "softness_mm": r2(soft), "length_mm": r1(ln_mm), "mark": None,
                          "dark_side": "left" if A[0] < B[0] else "right",
                          "_c": contrast, "_soft": soft, "_lvl": {1: 1.0, 2: 0.8, 3: 0.6}[level]})
    # small closed forms (a pupil, a nostril, a hawse hole): their outline, unless the contours above already drew it
    drawn = np.zeros((h, w), np.uint8)
    for d in lines:
        if d["source"] == "contour":
            cv2.polylines(drawn, [np.round(np.asarray(d["path"]) * ppm - 0.5).astype(np.int32).reshape(-1, 1, 2)], False, 1,
                          thickness=max(1, int(round(0.9 * ppm))))
    by_id = {r["id"]: r for r in regions}
    seen = set()
    for m in marks:
        if m.get("found_in") != "region" or m["polarity"] != "dark" or m["contrast_de"] < min_de or m["region"] in seen:
            continue
        seen.add(m["region"])
        poly = by_id[m["region"]]["polygon"]
        ring = resample_path(np.asarray(poly + poly[:1], np.float32) * ppm - 0.5, 1.0)
        xi = np.clip(np.round(ring[:, 0]).astype(int), 0, w - 1); yi = np.clip(np.round(ring[:, 1]).astype(int), 0, h - 1)
        if float(drawn[yi, xi].mean()) > 0.5:
            continue
        ln_mm = float(np.hypot(np.diff(ring[:, 0]), np.diff(ring[:, 1])).sum()) / ppm
        lines.append({"path": poly + poly[:1], "source": "form", "level": 3, "contrast_de": m["contrast_de"],
                      "softness_mm": 0.3, "length_mm": r1(ln_mm), "mark": m["id"], "dark_side": None,
                      "_c": m["contrast_de"], "_soft": 0.3, "_lvl": 0.8})
    g = min(1.0, max(0.5, gain))
    for d in lines:
        c = d.pop("_c") / g; soft = d.pop("_soft"); lv = d.pop("_lvl")
        d["weight"] = r2(min(1.0, max(0.15, c / 40.0)) / (1.0 + 0.4 * soft))
        d["salience"] = round(1.0 - math.exp(-c * math.sqrt(d["length_mm"] * 0.4) * lv / (1.0 + soft) / P["SAL_REF"]), 4)
    lines.sort(key=lambda d: (-d["salience"], json.dumps(d["path"])))
    lines = lines[:P["MAX_DRAWING"]]
    return [{"id": f"d{i + 1}", "rank": i + 1, **d} for i, d in enumerate(lines)]


# ----------------------------------------------------------------------------- renders and overlays

def poly_px(poly, scale, shift=4):
    return np.round(np.asarray(poly, np.float64) * scale * (1 << shift)).astype(np.int32)


def fill_region(img, poly, holes, scale, color, aa=True):
    pts = [poly_px(poly, scale)] + [poly_px(hh, scale) for hh in holes]
    cv2.fillPoly(img, pts, color, lineType=cv2.LINE_AA if aa else cv2.LINE_8, shift=4)


def render_flat(level, regions, reserves, maps, src_w, src_h, mm_per_px, paper_rgb, P):
    regs = [r for r in regions if r["level"] == level]
    lab = maps[level]
    base_id = min(int(r["id"][1:]) for r in regs)
    colors = np.zeros((int(lab.max()) + 1, 3), np.uint8)
    for r in regs:
        colors[int(r["id"][1:]) - base_id] = r["mean_rgb"]
    img = cv2.resize(colors[lab], (src_w, src_h), interpolation=cv2.INTER_NEAREST)
    scale = 1.0 / mm_per_px
    for r in sorted(regs, key=lambda r: -r["area_mm2"]):
        fill_region(img, r["polygon"], r["holes"], scale, tuple(int(v) for v in r["mean_rgb"]))
    amin = P["RESERVE_FLAT_MIN_AREA_MM2"][level]
    for wv in reserves:
        if wv["kind"] == "paper" and wv["area_mm2"] >= amin:
            fill_region(img, wv["polygon"], wv["holes"], scale, tuple(int(v) for v in paper_rgb))
    return img


def sal_color(s):
    # low: blue, mid: yellow, high: red (RGB)
    s = min(1.0, max(0.0, s))
    stops = [(0.0, (40, 90, 255)), (0.25, (0, 210, 230)), (0.5, (255, 235, 0)), (0.75, (255, 130, 0)), (1.0, (255, 0, 40))]
    for (a, ca), (b, cb) in zip(stops[:-1], stops[1:]):
        if s <= b:
            f = (s - a) / (b - a)
            return tuple(int(round(ca[i] + f * (cb[i] - ca[i]))) for i in range(3))
    return stops[-1][1]


def write_overlays(out_dir, rgb, cat, max_w=2400):
    ov = out_dir / "overlays"
    ov.mkdir(parents=True, exist_ok=True)
    H, W = rgb.shape[:2]
    s_img = min(1.0, max_w / W)
    base = cv2.resize(rgb, (int(round(W * s_img)), int(round(H * s_img))), interpolation=cv2.INTER_AREA)
    scale = base.shape[1] / cat["sheet"]["width_mm"]
    save = lambda name, im: cv2.imwrite(str(ov / name), cv2.cvtColor(im, cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, 90])
    for level, col in ((1, (255, 0, 60)), (2, (0, 120, 255)), (3, (0, 200, 80))):
        im = base.copy()
        for r in cat["regions"]:
            if r["level"] != level:
                continue
            cv2.polylines(im, [poly_px(r["polygon"], scale)] + [poly_px(hh, scale) for hh in r["holes"]], True, col, 1, cv2.LINE_AA, shift=4)
        save(f"regions_{level}.jpg", im)
    im = (base * 0.55).astype(np.uint8)
    for wv in cat["reserves"]:
        fill_region(im, wv["polygon"], wv["holes"], scale, (255, 255, 255) if wv["kind"] == "paper" else (255, 220, 60))
    im = cv2.addWeighted(im, 0.75, base, 0.25, 0)
    save("reserves.jpg", im)
    dim = (base * 0.35 + 255 * 0.0).astype(np.uint8)

    def draw(marks, name, by_rank=False):
        im = dim.copy()
        for m in sorted(marks, key=lambda m: m["salience"]):
            col = sal_color(m["salience"] ** 0.5)
            th = max(1, int(round(m["width_mm"] * scale * (0.6 if m["kind"] != "edge" else 0.0))))
            if m["kind"] == "spot":
                c = (int(round(m["center"][0] * scale * 16)), int(round(m["center"][1] * scale * 16)))
                cv2.circle(im, c, max(2 * 16, int(round(0.5 * m["width_mm"] * scale * 16))), col, -1 if m["polarity"] == "dark" else 1, cv2.LINE_AA, shift=4)
            else:
                cv2.polylines(im, [poly_px(m["path"], scale)], False, col, th if m["kind"] == "ridge" else 1, cv2.LINE_AA, shift=4)
        save(name, im)

    # the drawing as pencil on paper, and over the original
    for name, bgim, ink in (("drawing.jpg", None, None), ("drawing_over.jpg", (base * 0.6 + 255 * 0.4).astype(np.uint8), (200, 0, 30))):
        im = np.empty_like(base); im[:] = (246, 243, 236)
        if bgim is not None:
            im = bgim
        for d in sorted(cat.get("drawing", []), key=lambda d: d["weight"]):
            gcol = int(round(215 - 170 * d["weight"]))
            col = ink if ink else (gcol, gcol, gcol)
            cv2.polylines(im, [poly_px(d["path"], scale)], False, col, 2 if d["level"] == 1 and d["source"] == "contour" else 1, cv2.LINE_AA, shift=4)
        save(name, im)
    draw(cat["marks"], "marks_all.jpg")
    for kind in ("ridge", "spot", "edge"):
        draw([m for m in cat["marks"] if m["kind"] == kind], f"marks_{kind}.jpg")
    for n in (200, 1000, 3000):
        draw(cat["marks"][:n], f"marks_top{n}.jpg")
    # marks in their own colour on paper: what a painter laying only the marks would put down
    im = np.full_like(base, 255)
    im[:] = cat["paper"]["rgb"]
    for m in sorted(cat["marks"], key=lambda m: m["salience"]):
        if m["kind"] == "edge":
            continue
        col = tuple(int(v) for v in m["rgb"])
        if m["kind"] == "spot":
            c = (int(round(m["center"][0] * scale * 16)), int(round(m["center"][1] * scale * 16)))
            cv2.circle(im, c, max(8, int(round(0.5 * m["width_mm"] * scale * 16))), col, -1, cv2.LINE_AA, shift=4)
        else:
            cv2.polylines(im, [poly_px(m["path"], scale)], False, col, max(1, int(round(m["width_mm"] * scale))), cv2.LINE_AA, shift=4)
    save("marks_own_colour.jpg", im)


# ----------------------------------------------------------------------------- entry

def build(image_path: str, width_mm: float, cells_w: int | None, out_dir: str, overlays: bool = True, params: dict | None = None,
          log=print) -> dict:
    P = dict(PARAMS)
    if params:
        P.update(params)
    t0 = time.time()
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    raw = Path(image_path).read_bytes()
    sha = hashlib.sha256(raw).hexdigest()
    bgr = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_COLOR)
    if bgr is None:
        raise SystemExit(f"cannot read {image_path}")
    rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
    H, W = rgb.shape[:2]
    mm_per_px = width_mm / W
    height_mm = H * mm_per_px
    ppm = min(P["WORK_PX_PER_MM"], W / width_mm)
    ww, wh = int(round(width_mm * ppm)), int(round(height_mm * ppm))
    ppm = ww / width_mm
    work = cv2.resize(rgb, (ww, wh), interpolation=cv2.INTER_AREA) if (ww, wh) != (W, H) else rgb
    work_lab = rgb_to_lab(work)
    d = int(2 * math.ceil(2 * P["DENOISE_SPACE_MM"] * ppm) + 1)
    den = work_lab
    for _ in range(2):
        den = cv2.bilateralFilter(den, d, P["DENOISE_COLOR_DE"], P["DENOISE_SPACE_MM"] * ppm)
    log(f"  load+denoise {time.time() - t0:.1f}s  work {ww}x{wh} at {ppm:.2f} px/mm")
    t = time.time()
    maps, parents, gain, local_de = build_partitions(den, ppm, P)
    log(f"  partitions {time.time() - t:.1f}s  " + ", ".join(f"L{k}={int(maps[k].max()) + 1}" for k in (1, 2, 3)))
    t = time.time()
    regions, rid = describe_regions(maps, parents, work_lab, den, ppm, P)
    log(f"  regions {time.time() - t:.1f}s")
    t = time.time()
    reserves, paper_rgb, paper_lab, has_paper, _ = find_reserves(den, maps, ppm, P)
    log(f"  reserves {time.time() - t:.1f}s  {len(reserves)}")
    t = time.time()
    marks, grain = find_marks(work_lab, den, maps, regions, rid, ppm, P, width_mm, height_mm)
    log(f"  marks {time.time() - t:.1f}s  {len(marks)}")
    t = time.time()
    drawing = find_drawing(den, maps, regions, marks, ppm, P, gain)
    log(f"  drawing {time.time() - t:.1f}s  {len(drawing)}")
    cells_w = int(cells_w) if cells_w else int(round(width_mm / 0.26))
    cat = {
        "schema": SCHEMA,
        "builder": {"version": VERSION, "params": P, "work_px_per_mm": round(ppm, 4),
                    "local_contrast_de": round(local_de, 2), "contrast_gain": round(gain, 3), "grain_sigma_l": round(grain, 2)},
        "source": {"path": str(image_path), "sha256": sha, "width_px": W, "height_px": H},
        "sheet": {"width_mm": round(width_mm, 3), "height_mm": round(height_mm, 3), "cells_w": cells_w,
                  "cells_h": int(round(cells_w * H / W)), "mm_per_px": round(mm_per_px, 6)},
        "paper": {"rgb": [int(v) for v in paper_rgb], "has_paper_white": has_paper, "lab": [r1(v) for v in paper_lab]},
        "counts": {
            "regions": {str(k): int(maps[k].max()) + 1 for k in (1, 2, 3)},
            "reserves": {k: sum(1 for wv in reserves if wv["kind"] == k) for k in ("paper", "light")},
            "marks": {f"{k}_{p}": sum(1 for m in marks if m["kind"] == k and m["polarity"] == p)
                      for k in ("ridge", "spot", "edge") for p in ("dark", "light") if not (k == "edge" and p == "light")},
            "marks_found_in": {k: sum(1 for m in marks if m.get("found_in") == k) for k in ("L", "a", "b", "region", "edge")},
        },
        "regions": regions, "reserves": reserves, "marks": marks, "drawing": drawing,
    }
    cat["counts"]["drawing"] = {str(k): sum(1 for d in drawing if d["source"] == "contour" and d["level"] == k) for k in (1, 2, 3)}
    for k in ("line", "form"):
        cat["counts"]["drawing"][k] = sum(1 for d in drawing if d["source"] == k)
    t = time.time()
    for level in (1, 2, 3):
        img = render_flat(level, regions, reserves, maps, W, H, mm_per_px, paper_rgb, P)
        cv2.imwrite(str(out / f"flat_{level}.png"), cv2.cvtColor(img, cv2.COLOR_RGB2BGR))
    (out / "catalogue.json").write_text(json.dumps(cat, separators=(",", ":")))
    if overlays:
        write_overlays(out, rgb, cat)
    log(f"  renders+overlays {time.time() - t:.1f}s")
    log(f"  total {time.time() - t0:.1f}s  {json.dumps(cat['counts'])}")
    return cat


def subject_args(subject: str):
    root = Path(__file__).resolve().parents[3]
    reg = json.loads((root / "data" / "SUBJECTS.json").read_text())
    for s in reg["subjects"]:
        if s["id"] == subject:
            src = root / "data" / s["source"]["path"]
            return str(src), float(s["sheet"]["widthMm"]), int(s["sheet"]["cellsAcross"]["full"])
    raise SystemExit(f"no subject {subject} in data/SUBJECTS.json")


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--image"); ap.add_argument("--width-mm", type=float); ap.add_argument("--cells", type=int)
    ap.add_argument("--subject"); ap.add_argument("--out", required=True)
    ap.add_argument("--no-overlays", action="store_true")
    a = ap.parse_args(argv)
    image, width_mm, cells = a.image, a.width_mm, a.cells
    if a.subject:
        s_image, s_w, s_c = subject_args(a.subject)
        image, width_mm, cells = image or s_image, width_mm or s_w, cells or s_c
    if not image or not width_mm:
        ap.error("give --subject, or --image and --width-mm")
    cv2.setRNGSeed(0)
    build(image, width_mm, cells, a.out, overlays=not a.no_overlays)


if __name__ == "__main__":
    main()
