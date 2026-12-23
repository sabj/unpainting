"""Regularized joint optical-density fit for revising broad-wash swatch values."""

from __future__ import annotations

import copy
import re
from typing import Any

import cv2
import numpy as np
from scipy.optimize import lsq_linear

_HEX_RE = re.compile(r"^#?([0-9a-fA-F]{6}|[0-9a-fA-F]{3})$")
_DEFAULT_PAPER = np.array([247.0, 246.0, 243.0], dtype=np.float64)
_DILUTION_MAX_OD = {
    "very pale": 0.70,
    "pale": 1.05,
    "medium": 1.35,
    "strong": 1.55,
    "rich": 1.75,
    "dark": 1.95,
}

_OD_FLOOR = 0.035
_WORK_MAX_DIM = 256
_HUBER_TAU = 0.25
_MIN_EDIT_DELTA = 0.02


def _parse_hex(swatch: Any) -> np.ndarray | None:
    if not isinstance(swatch, str):
        return None
    m = _HEX_RE.match(swatch.strip())
    if not m:
        return None
    h = m.group(1)
    if len(h) == 3:
        h = "".join(c * 2 for c in h)
    return np.array([int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)], dtype=np.float64)


def _format_hex(rgb: np.ndarray) -> str:
    r, g, b = (int(np.clip(round(float(v)), 0, 255)) for v in rgb)
    return f"#{r:02x}{g:02x}{b:02x}"


def _scale_swatch(rgb: np.ndarray, alpha: float) -> str:
    norm = np.clip(rgb / 255.0, 1.0 / 510.0, 1.0)
    od = np.where(rgb >= 254.5, 0.0, -np.log(norm))
    scaled = 255.0 * np.exp(-alpha * od)
    return _format_hex(scaled)


def _to_rgb_uint8(img: np.ndarray) -> np.ndarray:
    arr = np.asarray(img)
    if arr.ndim != 3 or arr.shape[2] < 3:
        raise ValueError("Expected HxWx3 RGB numpy array")
    return np.ascontiguousarray(arr[:, :, :3], dtype=np.uint8)


def _estimate_paper_rgb(proof_s: np.ndarray) -> np.ndarray:
    min_ch = proof_s.min(axis=2)
    max_ch = proof_s.max(axis=2)
    bright = (min_ch > 235.0) & ((max_ch - min_ch) < 12.0)
    if bright.sum() >= max(40, int(0.005 * proof_s.shape[0] * proof_s.shape[1])):
        return np.percentile(proof_s[bright], 75, axis=0)
    return _DEFAULT_PAPER.copy()


def _rasterize_explicit(
    passage: dict[str, Any],
    w: int,
    h: int,
    wmm: float,
    hmm: float,
    brushes: dict[str, Any],
) -> np.ndarray:
    mask = np.zeros((h, w), dtype=np.float32)
    sx, sy = w / wmm, h / hmm
    px_per_mm = 0.5 * (sx + sy)
    polys = passage.get("regions")
    if not polys and "region" in passage and passage["region"]:
        polys = [passage["region"]]
    if polys:
        for poly in polys:
            if not poly or len(poly) < 3:
                continue
            pts = np.array([[p[0] * sx, p[1] * sy] for p in poly], dtype=np.int32)
            cv2.fillPoly(mask, [pts], 1.0)
        kind = passage.get("kind")
        if kind == "strokes":
            cnt = float(passage.get("count", 20))
            bw = float(brushes.get(passage.get("brush", ""), {}).get("widthMm", 3.0))
            lmm = float(passage.get("handling", {}).get("lengthMm", 8.0))
            area = max(float(mask.sum()) * (wmm * hmm) / (w * h), 1.0)
            mask *= min(0.85, (cnt * bw * lmm * 0.5) / area)
        elif kind == "touches":
            mask *= 0.35
    elif "strokes" in passage and passage["strokes"]:
        def_bw = float(brushes.get(passage.get("brush", ""), {}).get("widthMm", 4.0))
        for st in passage["strokes"]:
            pts = st.get("points") if isinstance(st, dict) else None
            if not pts or len(pts) < 2:
                continue
            bw = float(brushes.get(st.get("brush", ""), {}).get("widthMm", def_bw))
            arr = np.array([[p[0] * sx, p[1] * sy] for p in pts], dtype=np.int32)
            thick = max(1, int(round(bw * px_per_mm * 0.75)))
            cv2.polylines(mask, [arr], False, 1.0, thickness=thick)
    return mask


def _build_masks(
    passages: list[dict[str, Any]],
    wmap: dict[int, list],
    brushes: dict[str, Any],
    w: int,
    h: int,
    wmm: float,
    hmm: float,
) -> tuple[list[np.ndarray], dict[int, int]]:
    raw = [_rasterize_explicit(ps, w, h, wmm, hmm, brushes) for ps in passages]
    id_to_idx = {ps["id"]: i for i, ps in enumerate(passages) if "id" in ps}
    parent_idx: dict[int, int] = {}
    for i, ps in enumerate(passages):
        into = ps.get("into")
        if into in id_to_idx and id_to_idx[into] != i:
            parent_idx[i] = id_to_idx[into]

    # Match the planner's even-odd wash fill. Nesting creates a hole and
    # overlapping loops cancel. A reserved shape also excludes pigment.
    for mask, passage in zip(raw, passages):
        if passage.get("kind") != "wash":
            continue
        mask.fill(0)
        for field, names, value in (("regions", "shapes", 1.0), ("reserveRegions", "reserve", 0.0)):
            polys = list(passage.get(field) or [])
            if field == "regions" and passage.get("region"):
                polys.append(passage["region"])
            for number in passage.get(names) or ():
                polys.extend(wmap.get(number, ()))
            rings = [np.rint(np.asarray(poly) * [w / wmm, h / hmm]).astype(np.int32)
                     for poly in polys if len(poly) >= 3]
            if rings:
                cv2.fillPoly(mask, rings, value)
    return raw, parent_idx


def _solve_spd_bounded(
    mat: np.ndarray,
    rhs: np.ndarray,
    lo: np.ndarray,
    hi: np.ndarray,
) -> np.ndarray:
    """Minimize 0.5 x^T mat x - rhs^T x subject to lo <= x <= hi for SPD mat."""
    # Ensure strict symmetry and positive definiteness via Cholesky fallback.
    sym = 0.5 * (mat + mat.T)
    eps = 1e-12 * max(float(np.diag(sym).max()), 1.0)
    for _ in range(5):
        try:
            chol = np.linalg.cholesky(sym)
            break
        except np.linalg.LinAlgError:
            sym = sym + eps * np.eye(sym.shape[0])
            eps *= 10.0
    else:
        return np.clip(np.zeros_like(rhs), lo, hi)
    b_chol = np.linalg.solve(chol, rhs)
    with np.errstate(over="ignore", divide="ignore", invalid="ignore"):
        sol = lsq_linear(chol.T, b_chol, bounds=(lo, hi))
    x = sol.x
    if not np.all(np.isfinite(x)):
        return np.clip(np.zeros_like(rhs), lo, hi)
    return np.clip(x, lo, hi)


def revise(
    script: dict[str, Any],
    source: np.ndarray,
    proof: np.ndarray,
    plan: dict[str, Any] | None,
    budget: dict[str, Any] | None,
) -> dict[str, Any]:
    """Revise broad-wash swatch values via a regularized joint optical-density fit."""
    out = copy.deepcopy(script)
    passages = out.get("passages")
    if not isinstance(passages, list) or not passages:
        return out

    src_u8 = _to_rgb_uint8(source)
    prf_u8 = _to_rgb_uint8(proof)

    sheet = out.get("sheet") or {}
    wmm = float(sheet.get("widthMm") or 0.0)
    hmm = float(sheet.get("heightMm") or 0.0)
    if wmm <= 0.0 or hmm <= 0.0:
        wmm = 300.0
        hmm = wmm * prf_u8.shape[0] / max(prf_u8.shape[1], 1)

    src_clean = src_u8
    prf_clean = prf_u8

    h0, w0 = prf_clean.shape[:2]
    scale = min(1.0, _WORK_MAX_DIM / max(h0, w0, 1))
    w = max(48, int(round(w0 * scale)))
    h = max(48, int(round(h0 * scale)))
    prf_s = cv2.resize(prf_clean, (w, h), interpolation=cv2.INTER_AREA).astype(np.float64)
    src_s = cv2.resize(src_clean, (w, h), interpolation=cv2.INTER_AREA).astype(np.float64)

    # Exact short-circuit when source and proof match.
    if np.max(np.abs(src_s - prf_s)) < 1e-6:
        return out

    px_area = (wmm * hmm) / (w * h)
    px_per_mm = 0.5 * (w / wmm + h / hmm)
    sheet_area = wmm * hmm
    brushes = out.get("brushes") or {}
    wmap = {s["n"]: s["polygons"] for s in (plan or {}).get("studyShapes", [])}

    paper = _estimate_paper_rgb(prf_s)
    od_prf_255 = -np.log(np.clip(prf_s / 255.0, _OD_FLOOR, 1.0))
    od_src_255 = -np.log(np.clip(src_s / 255.0, _OD_FLOOR, 1.0))
    od_pig_prf = np.maximum(0.0, -np.log(np.clip(prf_s / np.maximum(paper, 1.0), _OD_FLOOR, 1.0)))
    od_pig_src = np.maximum(0.0, -np.log(np.clip(src_s / np.maximum(paper, 1.0), _OD_FLOOR, 1.0)))

    raw_masks, parent_idx = _build_masks(passages, wmap, brushes, w, h, wmm, hmm)

    # Reserve highlights declared in script["lights"].
    lights_m = np.zeros((h, w), dtype=np.float32)
    for lt in out.get("lights") or []:
        reg = lt.get("region") if isinstance(lt, dict) else None
        if reg and len(reg) >= 3:
            pts = np.array([[p[0] / wmm * w, p[1] / hmm * h] for p in reg], dtype=np.int32)
            cv2.fillPoly(lights_m, [pts], 1.0)
    if lights_m.sum() > 0:
        lights_m = cv2.dilate(lights_m, np.ones((3, 3), np.uint8))

    # Build optical-density priors from mm outlines and swatch colours, applying lifts in order.
    lift_m = np.zeros((h, w), dtype=np.float32)
    priors: dict[int, np.ndarray] = {}
    swatch_rgbs: dict[int, np.ndarray] = {}
    swatch_ods: dict[int, np.ndarray] = {}
    for i, ps in enumerate(passages):
        if ps.get("kind") == "lift":
            lm = raw_masks[i]
            if lm.sum() > 0:
                stren = float(np.clip(ps.get("strength", 0.7), 0.0, 0.95))
                atten = (1.0 - np.clip(stren * lm, 0.0, 0.95))[:, :, None]
                for prev_i in list(priors):
                    priors[prev_i] = priors[prev_i] * atten
                lift_m = np.maximum(lift_m, lm)
            continue
        paint = ps.get("paint")
        if not isinstance(paint, dict):
            continue
        sw_rgb = _parse_hex(paint.get("swatch"))
        if sw_rgb is None or raw_masks[i].sum() <= 0:
            continue
        m = raw_masks[i].astype(np.float64)
        if ps.get("kind") == "wash":
            bw = float(brushes.get(ps.get("brush", ""), {}).get("widthMm", 12.0))
            sig_mm = min(2.5, 0.10 * bw) if ps.get("edges") == "lost" else min(1.2, 0.05 * bw)
            m = cv2.GaussianBlur(m, (0, 0), sigmaX=max(0.4, sig_mm * px_per_mm))
        m *= 1.0 - lights_m
        if m.sum() <= 0:
            continue
        sw_od = -np.log(np.clip(sw_rgb / 255.0, _OD_FLOOR, 1.0))
        if sw_od.max() < 1e-4:
            continue
        swatch_rgbs[i] = sw_rgb
        swatch_ods[i] = sw_od
        priors[i] = m[:, :, None] * sw_od[None, None, :]

    if not priors:
        return out

    painted_indices = sorted(priors)
    total_raw = np.zeros((h, w, 3), dtype=np.float64)
    for i in painted_indices:
        total_raw += priors[i]

    # Step 1: Calibrate per-passage dried-proof efficiencies beta_k regularized toward global beta0.
    prf_max_od = od_pig_prf.max(axis=2)
    src_max_od = od_pig_src.max(axis=2)
    cal_mask = (prf_max_od > 0.05) & (lights_m < 0.5) & (total_raw.max(axis=2) > 0.02)
    if cal_mask.sum() < 20:
        return out

    p_mat = np.column_stack([priors[i][cal_mask].ravel() for i in painted_indices])
    y_prf = od_pig_prf[cal_mask].ravel()
    p_sum = total_raw[cal_mask].ravel()
    with np.errstate(over="ignore", divide="ignore", invalid="ignore"):
        beta0 = float(np.clip((p_sum @ y_prf) / max(float(p_sum @ p_sum), 1e-9), 0.3, 3.0))
        ptp = (p_mat.T @ p_mat) / float(y_prf.size)
        pty = (p_mat.T @ y_prf) / float(y_prf.size)
    diag_p = np.diag(ptp)
    pos_p = diag_p[diag_p > 0]
    if pos_p.size == 0:
        return out
    reg_b = 0.5 * float(np.median(pos_p))
    n_p = len(painted_indices)
    betas = _solve_spd_bounded(
        ptp + reg_b * np.eye(n_p),
        pty + reg_b * beta0 * np.ones(n_p),
        np.full(n_p, 0.55 * beta0),
        np.full(n_p, 1.80 * beta0),
    )
    cal_priors = {i: betas[k] * priors[i] for k, i in enumerate(painted_indices)}
    total_cal = np.zeros((h, w, 3), dtype=np.float64)
    for i in painted_indices:
        total_cal += cal_priors[i]

    # Step 2: Build highlight- and missed-wash-excluding pixel weights for the broad-wash fit.
    od_mag = od_pig_prf.mean(axis=2)
    cal_max = total_cal.max(axis=2)
    obs_ratio = prf_max_od / (cal_max + 0.05)
    fit_mask = (
        (prf_max_od > 0.06)
        & (src_max_od > 0.05)
        & (lights_m < 0.5)
        & (lift_m < 0.3)
        & (cal_max > 0.03)
        & (obs_ratio > 0.10)
    )
    if fit_mask.sum() < 20:
        return out

    base_w = np.ones((h, w), dtype=np.float64)
    base_w *= np.clip((prf_max_od - 0.05) / 0.07, 0.0, 1.0)
    base_w *= np.clip((src_max_od - 0.04) / 0.06, 0.0, 1.0)
    base_w *= np.clip((obs_ratio - 0.08) / 0.22, 0.0, 1.0)
    base_w *= 1.0 / (1.0 + (od_mag / 1.8) ** 2)
    base_w[~fit_mask] = 0.0

    painted_area = float(fit_mask.sum()) * px_area

    # Select well-supported broad washes (ignore detail accents, wet beds, and buried underwashes).
    active_ids: list[int] = []
    for i in painted_indices:
        ps = passages[i]
        if ps.get("kind") != "wash":
            continue
        if swatch_ods[i].max() < 0.08:
            continue
        m_act = (raw_masks[i] > 0.3) & fit_mask
        area_mm2 = float(m_act.sum()) * px_area
        if area_mm2 < max(0.006 * sheet_area, 0.01 * painted_area):
            continue
        share = float(cal_priors[i][m_act].sum()) / max(float(total_cal[m_act].sum()), 1e-9)
        if share < 0.12:
            continue
        active_ids.append(i)

    if not active_ids:
        return out

    # Unbiased proof-calibrated Jacobian (avoids pixel-granulation attenuation bias).
    j_mat = np.column_stack([cal_priors[i][fit_mask].ravel() for i in active_ids])
    r_vec = (od_src_255 - od_prf_255)[fit_mask].ravel()
    w0_px = base_w[fit_mask]

    # Drop any active parameter with negligible weighted data energy.
    w0_rep = np.repeat(w0_px, 3)
    w0_sum = max(float(w0_rep.sum()), 1.0)
    col_energy = ((j_mat * j_mat) * w0_rep[:, None]).sum(axis=0) / w0_sum
    mean_e = float(col_energy.mean()) if col_energy.size else 0.0
    keep_cols = [k for k, e in enumerate(col_energy) if e >= 0.005 * mean_e and e > 1e-9]
    if not keep_cols:
        return out
    active_ids = [active_ids[k] for k in keep_cols]
    j_mat = j_mat[:, keep_cols]
    n_act = len(active_ids)

    # Feasible pigment-load bounds per active wash (alpha = 1 + delta; delta = 0 always feasible).
    lo_b = np.empty(n_act, dtype=np.float64)
    hi_b = np.empty(n_act, dtype=np.float64)
    for k, i in enumerate(active_ids):
        mx_od = max(float(swatch_ods[i].max()), 1e-4)
        dil = str(passages[i]["paint"].get("dilution", "medium")).strip().lower()
        cap = max(_DILUTION_MAX_OD.get(dil, 1.35), mx_od)
        a_max = min(2.0, cap / mx_od)
        a_min = max(0.35, min(1.0, 0.03 / mx_od))
        lo_b[k] = a_min - 1.0
        hi_b[k] = a_max - 1.0

    # Step 3: Huber-IRLS joint fit with scale-invariant group-coherence Laplacian + Ridge.
    delta = np.zeros(n_act, dtype=np.float64)
    h_mat = np.zeros((n_act, n_act), dtype=np.float64)
    m_sys = np.eye(n_act, dtype=np.float64)
    for _ in range(4):
        with np.errstate(over="ignore", divide="ignore", invalid="ignore"):
            res = r_vec - j_mat @ delta
        res_px = np.sqrt((res.reshape(-1, 3) ** 2).mean(axis=1))
        rob_w = np.where(res_px <= _HUBER_TAU, 1.0, _HUBER_TAU / np.maximum(res_px, 1e-9))
        w_vec = np.repeat(w0_px * rob_w, 3)
        w_sum = max(float(w_vec.sum()), 1.0)
        sqrt_w = np.sqrt(w_vec)
        jw = j_mat * sqrt_w[:, None]
        rw = r_vec * sqrt_w
        with np.errstate(over="ignore", divide="ignore", invalid="ignore"):
            h_mat = (jw.T @ jw) / w_sum
            g_vec = (jw.T @ rw) / w_sum

        d_h = np.maximum(np.diag(h_mat), 0.0)
        gmean = np.sqrt(np.maximum(np.outer(d_h, d_h), 1e-18))
        corr = h_mat / gmean
        np.fill_diagonal(corr, 0.0)

        # Couple overlapping washes (spatial x colour overlap and wet-in-wet 'into' links).
        coup = np.where(corr > 0.15, corr * corr, 0.0)
        for a in range(n_act):
            ia = active_ids[a]
            for b in range(a + 1, n_act):
                ib = active_ids[b]
                if (parent_idx.get(ia) == ib or parent_idx.get(ib) == ia) and corr[a, b] > 0.05:
                    v = max(float(coup[a, b]), 0.35)
                    coup[a, b] = v
                    coup[b, a] = v
        w_grp = 0.9 * coup * gmean
        l_grp = np.diag(w_grp.sum(axis=1)) - w_grp

        pos_d = d_h[d_h > 0]
        floor_reg = 0.025 * float(pos_d.mean()) if pos_d.size else 1e-4
        r_reg = np.diag(0.12 * d_h + floor_reg)
        m_sys = h_mat + r_reg + l_grp
        delta = _solve_spd_bounded(m_sys, g_vec, lo_b, hi_b)

    # Filter out weakly resolved parameters via the model resolution matrix R = M^-1 H.
    try:
        res_mat = np.linalg.solve(m_sys, h_mat)
        self_res = np.diag(res_mat)
        grp_res = np.maximum(self_res, res_mat.sum(axis=1))
    except np.linalg.LinAlgError:
        grp_res = np.ones(n_act, dtype=np.float64)

    for k, i in enumerate(active_ids):
        if grp_res[k] < 0.25 or abs(delta[k]) < _MIN_EDIT_DELTA:
            continue
        old_swatch = passages[i]["paint"]["swatch"]
        new_swatch = _scale_swatch(swatch_rgbs[i], 1.0 + float(delta[k]))
        if new_swatch.lower() != str(old_swatch).strip().lower():
            passages[i]["paint"]["swatch"] = new_swatch

    return out
