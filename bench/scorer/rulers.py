#!/usr/bin/env python3
"""Measured fault rulers for finished paintings.

Each ruler takes (original, painting, forms) and returns zero on a sound sheet. Small differences fall inside a dead
zone, and being closer to the original than a sound watercolour earns nothing, so an artist with pixel access gains no
edge over honest brushwork.

  ragged      saw-tooth or stepped contour oscillation absent from the original
  lost_forms  named forms whose interior contrast or rim edge has vanished
  blur        a sheet out of focus all over
  worst_form  named forms whose broad CIELAB tone strays far from the original
  out_of_place  named forms drawn beside the place the original has them
"""
import math, os, re, warnings

import cv2
import numpy as np
from PIL import Image
from scipy import ndimage as N
from skimage.color import rgb2lab
from skimage.measure import find_contours

from common import load_rgb

KINDS = {"eye": 6, "face": 6, "head": 6, "animal": 5, "figure": 4, "person": 4, "hand": 4, "boat": 2, "window": 1,
         "chimney": 1, "roof": 1, "arch": 1, "tower": 2, "flower": 1, "bird": 3, "clothing": 1, "hair": 1, "wall": 1, "tree": 1}
BROAD = ("sky", "water", "ground", "foliage", "shadow", "path", "background")

FINE_PX, MID_PX, COARSE_PX = 1200, 768, 512

# Each ruler is kept because it catches its fault on exam pictures it was not tuned on. Two more were tried and dropped:
# specks caught none of those and charged half of all real sheets (whiskers, pencil letters), and hard edges marked down
# every Mittens, whose original is soft.
# Dead zones tuned on the training half of the exam. Below each floor the ruler returns zero.
RAGGED_GOOD = 0.095
FORM_KEEP = 0.45
LOST_GOOD = 0.22
SOFT_FLOOR = 0.62
FORM_TONE_GOOD = 10.5
# Out of place: how far to look for a form (share of the sheet's long side), how far off is still in place, how well its
# edges must agree there, and how much better than where it belongs. Small minor forms are left out: a chimney matches a
# roof line. Of 149 benchmark paintings 7 have such a form, all of them believable by eye, and no clean exam sheet has.
PLACE_REACH, PLACE_GOOD, PLACE_SEEN, PLACE_GAIN = 0.06, 0.012, 0.55, 0.30

SEEN = 0.4             # leads smaller than this are ties
SCALE = 1.8            # log-odds step size for ruler share



def _as_image(x):
    if isinstance(x, Image.Image):
        return x.convert("RGB")
    if isinstance(x, np.ndarray):
        return Image.fromarray(np.clip(x, 0, 255).astype("uint8")).convert("RGB")
    return load_rgb(x)


def _grid_size(im, long_px):
    s = min(1.0, long_px / max(im.size))
    return (max(16, round(im.size[0] * s)), max(16, round(im.size[1] * s)))


def _lab_at(im, sz):
    a = np.asarray(im.resize(sz, Image.BOX), np.float32) / 255.0
    with np.errstate(all="ignore"), warnings.catch_warnings():
        warnings.simplefilter("ignore")
        return rgb2lab(a).astype(np.float32)


def _resize_lab(lab, sz):
    if (lab.shape[1], lab.shape[0]) == sz:
        return lab
    return cv2.resize(lab, sz, interpolation=cv2.INTER_AREA)


def _kind_weight(kind, name):
    k, n = str(kind or "").lower(), str(name or "").lower()
    if k in BROAD:
        return 0.0
    if k in ("other", "clothing", ""):
        for word in re.findall(r"[a-z]+", n):
            stem = word.rstrip("s")
            if stem in KINDS:
                return float(max(KINDS[stem], KINDS.get(k, 0)))
    return float(KINDS.get(k, 1))


def _forms_at(forms, sz):
    """[(name, mask, weight)] resized to `sz` (width, height), accepting a folder path or preloaded masks."""
    if not forms:
        return []
    if isinstance(forms, (str, os.PathLike)):
        folder = os.fspath(forms)
        lf = os.path.join(folder, "labels.json")
        things = []
        if os.path.exists(lf):
            import json
            with open(lf) as fh:
                things = json.load(fh).get("things") or []
        by_name = {}
        for t in things:
            by_name[t["name"]] = max(by_name.get(t["name"], 0.0), _kind_weight(t.get("kind"), t.get("name")))
        rf, mf = os.path.join(folder, "receipt.json"), os.path.join(folder, "named-sam.png")
        raw = []
        if os.path.exists(rf) and os.path.exists(mf):
            import json
            ids = np.asarray(Image.open(mf).convert("L").resize(sz, Image.NEAREST))
            with open(rf) as fh:
                raw = [(x["name"], ids == x["id"]) for x in json.load(fh).get("forms") or []]
        if not raw:
            for t in things:
                b = [float(v) for v in t["box"]]
                b = [v / 1000.0 for v in b] if max(b) > 1.5 else b
                m = np.zeros(sz[::-1], bool)
                m[round(b[1] * sz[1]):round(b[3] * sz[1]), round(b[0] * sz[0]):round(b[2] * sz[0])] = True
                raw.append((t["name"], m))
        return [(n, m, by_name.get(n, _kind_weight("", n))) for n, m in raw if m.sum() >= 40]

    out = []
    for item in forms:
        name, mask = item[0], np.asarray(item[1], bool)
        wt = float(item[2]) if len(item) > 2 else (_kind_weight(name, name) if name.lower() in BROAD else _kind_weight("", name))
        if (mask.shape[1], mask.shape[0]) != sz:
            mask = np.asarray(Image.fromarray(mask.astype("uint8") * 255).resize(sz, Image.NEAREST)) > 127
        if mask.sum() >= 40:
            out.append((name, mask, wt))
    return out


# ---------------------------------------------------------------- ragged edges

def _ragged_cells(lab):
    """Contour back-and-forth oscillation on an 8x8 sheet grid. Single smooth corners deflect to one side of their
    smoothed path and score zero; saw-tooth and staircase contours cross both sides within one wavelength."""
    L = cv2.GaussianBlur(lab[..., 0], (0, 0), 1.6)
    gy, gx = np.gradient(L)
    g = np.hypot(gy, gx)
    rows, cols = L.shape
    lo, hi = np.percentile(L, [12, 88])
    if hi - lo < 6:
        return np.zeros((8, 8))
    cy_step, cx_step = rows / 8.0, cols / 8.0
    num = np.zeros((8, 8), np.float64)
    den = np.zeros((8, 8), np.float64)
    for lv in np.linspace(lo, hi, 7)[1:-1]:
        for c in find_contours(L, float(lv)):
            if len(c) < 40:
                continue
            s = np.r_[0.0, np.cumsum(np.hypot(*np.diff(c, axis=0).T))]
            if s[-1] < 45:
                continue
            u = np.arange(0.0, s[-1], 1.0)
            pts = np.column_stack([np.interp(u, s, c[:, 0]), np.interp(u, s, c[:, 1])])
            yi = np.clip(pts[:, 0].astype(int), 0, rows - 1)
            xi = np.clip(pts[:, 1].astype(int), 0, cols - 1)
            macro = N.gaussian_filter1d(pts, 9.0, axis=0, mode="nearest")
            tang = np.gradient(macro, axis=0)
            tn = np.maximum(np.hypot(tang[:, 0], tang[:, 1]), 1e-6)
            ty, tx = tang[:, 0] / tn, tang[:, 1] / tn
            curv_max = N.maximum_filter1d(np.hypot(np.gradient(ty), np.gradient(tx)), 19, mode="nearest")
            nd = ((pts - macro) * np.column_stack([-tx, ty])).sum(1)
            zc = (nd[:-1] * nd[1:] < -0.02).astype(np.float32)
            zc_cnt = N.uniform_filter1d(np.r_[zc, 0.0], 24, mode="nearest") * 24.0
            osc = np.minimum(np.maximum(N.maximum_filter1d(nd, 21, mode="nearest"), 0.0),
                             np.maximum(-N.minimum_filter1d(nd, 21, mode="nearest"), 0.0))
            keep = (g[yi, xi] > 1.3) & (curv_max < 0.065)
            if not keep.any():
                continue
            val = osc[keep] * np.clip((zc_cnt[keep] - 1.5) / 2.0, 0.0, 1.0)
            cy = np.clip((pts[keep, 0] / cy_step).astype(int), 0, 7)
            cx = np.clip((pts[keep, 1] / cx_step).astype(int), 0, 7)
            np.add.at(num, (cy, cx), val)
            np.add.at(den, (cy, cx), 1.0)
    return np.where(den >= 20, num / np.maximum(den, 1.0), 0.0)


def _ragged_from(lo7, lp7):
    ro_near = N.maximum_filter(_ragged_cells(lo7), 3)
    diff = np.maximum(0.0, _ragged_cells(lp7) - ro_near)
    raw = float(np.sort(diff.ravel())[-4:].mean())
    return max(0.0, (raw - RAGGED_GOOD) * 14.0)


def ragged(original, painting, forms=None):
    """Ragged or saw-tooth edges absent from the original, anywhere on the sheet."""
    del forms
    o, p = _as_image(original), _as_image(painting)
    sz = _grid_size(o, MID_PX)
    return round(_ragged_from(_lab_at(o, sz), _lab_at(p, sz)), 3)


# ---------------------------------------------------------------- lost named forms

def _lost_forms_from(lo5, lp5, forms5, sz5):
    if not forms5:
        return 0.0
    lo = np.stack([N.gaussian_filter(lo5[..., i], 1.4) for i in range(3)], -1)
    lp = np.stack([N.gaussian_filter(lp5[..., i], 1.4) for i in range(3)], -1)
    go = sum(np.hypot(*np.gradient(lo[..., i])) for i in range(3))
    gp_tol = N.maximum_filter(sum(np.hypot(*np.gradient(lp[..., i])) for i in range(3)), 5)
    tot = sz5[0] * sz5[1]
    losses = []
    for _, m, wt in forms5:
        area = m.sum() / tot
        if wt <= 0 or area > 0.45 or (wt < 3 and area < 0.003):
            continue
        ref_a = 0.0004 if wt >= 5 else 0.003 if wt >= 3 else 0.01
        imp = min(1.5, (0.4 + 0.18 * wt) * min(1.0, math.sqrt(area / ref_a)))
        ring = N.binary_dilation(m, iterations=7) & ~N.binary_dilation(m, iterations=2)
        if ring.sum() < 20:
            continue
        do = lo[m].mean(0) - lo[ring].mean(0)
        dp = lp[m].mean(0) - lp[ring].mean(0)
        sep_o = float(np.linalg.norm(do))
        sep_p = float(max(0.0, np.dot(dp, do) / max(sep_o, 1e-6))) if sep_o > 1 else 0.0
        span_o = float(np.linalg.norm(np.percentile(lo[m], 90, axis=0) - np.percentile(lo[m], 10, axis=0)))
        span_p = float(np.linalg.norm(np.percentile(lp[m], 90, axis=0) - np.percentile(lp[m], 10, axis=0)))
        rim = N.binary_dilation(m, iterations=3) & ~N.binary_erosion(m, iterations=3)
        eo = float(np.percentile(go[rim], 75)) if rim.sum() >= 15 else 0.0
        ep = float(np.percentile(gp_tol[rim], 75)) if rim.sum() >= 15 else 0.0
        sig_o, sig_p = max(sep_o, 0.65 * span_o), max(sep_p, 0.65 * span_p)
        if sig_o < 9.0 and eo < 2.5:
            continue
        r_in = sig_p / max(sig_o, 1.0) if sig_o >= 9.0 else 1.0
        r_ed = ep / max(eo, 0.5) if eo >= 2.5 else 1.0
        best_r = min(r_in, r_ed)

        m_in = N.binary_erosion(m, iterations=1) if m.sum() >= 140 else m
        if wt >= 3 and m_in.sum() >= 50 and span_o >= 16.0:
            ys, xs = np.nonzero(m_in)
            y0, y1, x0, x1 = ys.min(), ys.max() + 1, xs.min(), xs.max() + 1
            sub = m_in[y0:y1, x0:x1]
            vo = lo[y0:y1, x0:x1, 0][sub]
            vo = vo - vo.mean()
            if float(vo.std()) > 4.5:
                best_c = -1.0
                rows, cols = lp.shape[:2]
                for dy in (-3, 0, 3):
                    for dx in (-3, 0, 3):
                        yy0, yy1 = np.clip(y0 + dy, 0, rows), np.clip(y1 + dy, 0, rows)
                        xx0, xx1 = np.clip(x0 + dx, 0, cols), np.clip(x1 + dx, 0, cols)
                        if (yy1 - yy0) == (y1 - y0) and (xx1 - xx0) == (x1 - x0):
                            vp = lp[yy0:yy1, xx0:xx1, 0][sub]
                            vp = vp - vp.mean()
                            den = float(np.sqrt((vo * vo).sum() * (vp * vp).sum()))
                            c = float((vo * vp).sum() / den) if den > 1e-6 else 0.0
                            if c > best_c:
                                best_c = c
                if best_c < 0.22:
                    best_r = min(best_r, max(0.0, best_c / 0.22) * FORM_KEEP)

        if best_r < FORM_KEEP:
            losses.append(imp * (FORM_KEEP - best_r) / FORM_KEEP)
    raw = float(np.sqrt(sum(c * c for c in losses)))
    return max(0.0, (raw - LOST_GOOD) * 7.0)


def lost_forms(original, painting, forms=None):
    """Named forms whose interior contrast or boundary has vanished."""
    if not forms:
        return 0.0
    o, p = _as_image(original), _as_image(painting)
    sz = _grid_size(o, COARSE_PX)
    return round(_lost_forms_from(_lab_at(o, sz), _lab_at(p, sz), _forms_at(forms, sz), sz), 3)


# ---------------------------------------------------------------- blur

def _blur_from(lo7, lp7):
    """How far the original's strongest edges are blurred. Wet-in-wet watercolour keeps crisp accents among its soft
    washes, so SOFT_FLOOR leaves loose handling at zero."""
    Lo, Lp = lo7[..., 0], lp7[..., 0]
    gmag = lambda L, s: np.hypot(N.gaussian_filter(L, s, order=(1, 0)), N.gaussian_filter(L, s, order=(0, 1)))
    gof, goc = gmag(Lo, 1.3), gmag(Lo, 4.2)
    gpf, gpc = gmag(Lp, 1.3), gmag(Lp, 4.2)

    strong_o = gof > max(1.8, float(np.percentile(gof, 90)))
    if strong_o.sum() >= 50:
        ro = float(np.percentile(gof[strong_o] / np.maximum(goc[strong_o], 0.3), 80))
        rp = float(np.percentile(N.maximum_filter(gpf, 9)[strong_o] / np.maximum(N.maximum_filter(gpc, 9)[strong_o], 0.3), 80))
        sr = rp / max(ro, 1e-4)
    else:
        sr = 1.0

    return max(0.0, (SOFT_FLOOR - sr) * 16.0)


def blur(original, painting, forms=None):
    """The original's strong edges out of focus, over the whole sheet."""
    del forms
    o, p = _as_image(original), _as_image(painting)
    sz = _grid_size(o, MID_PX)
    return round(_blur_from(_lab_at(o, sz), _lab_at(p, sz)), 3)


# ---------------------------------------------------------------- worst form tone

def _worst_form_from(lo5, lp5, forms5, sz5):
    if not forms5:
        return 0.0
    ob = np.stack([N.gaussian_filter(lo5[..., i], 3.5) for i in range(3)], -1)
    pb = np.stack([N.gaussian_filter(lp5[..., i], 3.5) for i in range(3)], -1)
    tot = sz5[0] * sz5[1]
    ex = []
    for _, m, _ in forms5:
        scale = min(1.0, math.sqrt((m.sum() / tot) / 0.035))
        de = float(np.sqrt(((pb[m] - ob[m]).mean(0) ** 2).sum())) * scale
        if de > FORM_TONE_GOOD:
            ex.append(de - FORM_TONE_GOOD)
    return float(np.sqrt(sum(v * v for v in ex))) * 1.1


def worst_form(original, painting, forms=None):
    """Tone error of the worst named form beyond the good dead zone."""
    if not forms:
        return 0.0
    o, p = _as_image(original), _as_image(painting)
    sz = _grid_size(o, COARSE_PX)
    return round(_worst_form_from(_lab_at(o, sz), _lab_at(p, sz), _forms_at(forms, sz), sz), 3)


# ---------------------------------------------------------------- forms out of place

def _edges(l):
    gy, gx = np.gradient(N.gaussian_filter(l[..., 0], 1.6))
    return gx, gy


def _shift_of(eo, ep, m, reach):
    """Where, within `reach` cells, the painting's edges best follow the original's under mask m: (dx, dy, agreement there,
    agreement in place)."""
    from scipy.signal import fftconvolve
    ys, xs = np.nonzero(m)
    y0, y1, x0, x1, r = ys.min(), ys.max() + 1, xs.min(), xs.max() + 1, int(reach)
    mm = m[y0:y1, x0:x1].astype(float)
    a = [g[y0:y1, x0:x1] * mm for g in eo]
    na = math.sqrt(sum(float((v * v).sum()) for v in a))
    if na < 1e-6:
        return None
    near = [np.pad(g, r)[y0:y1 + 2 * r, x0:x1 + 2 * r] for g in ep]
    num = sum(fftconvolve(p, v[::-1, ::-1], "valid") for p, v in zip(near, a))
    there = fftconvolve(sum(p * p for p in near), mm[::-1, ::-1], "valid")
    c = np.clip(num / (na * np.sqrt(np.maximum(there, 0.12 * na * na))), -1, 1)   # a place with hardly an edge is no match
    yy, xx = np.mgrid[-r:r + 1, -r:r + 1]
    k = np.unravel_index(np.argmax(c - 0.0006 * np.hypot(yy, xx)), c.shape)
    return int(xx[k]), int(yy[k]), float(c[k]), float(c[r, r])


def _out_of_place_from(lo5, lp5, forms5, sz5):
    if not forms5:
        return 0.0
    eo, ep, tot, side, off = _edges(lo5), _edges(lp5), sz5[0] * sz5[1], max(sz5), []
    for _, m, wt in forms5:
        area = m.sum() / tot
        if wt <= 0 or not 0.0015 <= area <= 0.3 or (wt < 2 and area < 0.006):
            continue
        hit = _shift_of(eo, ep, N.binary_dilation(m, iterations=4), PLACE_REACH * side)
        if hit is None:
            continue
        dx, dy, there, here = hit
        far = math.hypot(dx, dy) / side
        if far > PLACE_GOOD and there >= PLACE_SEEN and there - here >= PLACE_GAIN:
            off.append((0.7 + 0.1 * min(wt, 6)) * min(4.0, (far - PLACE_GOOD) / 0.007))
    return float(np.sqrt(sum(v * v for v in off)))


def out_of_place(original, painting, forms=None):
    """Named forms that are there but beside the place the original has them."""
    if not forms:
        return 0.0
    o, p = _as_image(original), _as_image(painting)
    sz = _grid_size(o, COARSE_PX)
    return round(_out_of_place_from(_lab_at(o, sz), _lab_at(p, sz), _forms_at(forms, sz), sz), 3)


# ---------------------------------------------------------------- combined rulers

def measure(original, painting, forms=None):
    """All five fault rulers computed from one CIELAB pass, plus their sum `off`."""
    o, p = _as_image(original), _as_image(painting)
    sz7, sz5 = _grid_size(o, MID_PX), _grid_size(o, COARSE_PX)
    # shrunk in two steps, as the dead zones were tuned
    fine = _grid_size(o, FINE_PX); lo, lp = _lab_at(o, fine), _lab_at(p, fine)
    lo7, lp7, lo5, lp5 = _resize_lab(lo, sz7), _resize_lab(lp, sz7), _resize_lab(lo, sz5), _resize_lab(lp, sz5)
    forms5 = _forms_at(forms, sz5)
    out = {
        "ragged": _ragged_from(lo7, lp7),
        "lost_forms": _lost_forms_from(lo5, lp5, forms5, sz5),
        "blur": _blur_from(lo7, lp7),
        "worst_form": _worst_form_from(lo5, lp5, forms5, sz5),
        "out_of_place": _out_of_place_from(lo5, lp5, forms5, sz5),
    }
    out["off"] = sum(out.values())
    return {k: round(v, 3) for k, v in out.items()}


def share(off_a, off_b):
    """Share A takes on the fault rulers: 0.5 when both are zero or within SEEN."""
    d = off_b - off_a
    d = math.copysign(max(0.0, abs(d) - SEEN), d)
    return 1.0 / (1.0 + math.exp(-d / SCALE))
