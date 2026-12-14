"""Per-pixel edge ramp width estimation in millimetres (soft vs crisp transitions)."""

import math
import cv2
import numpy as np

RAMP_MAX_MM = 10.0
RAMP_WORK_MAX_SIDE = 2048
HALF_WIDTHS_MM = (0.15, 0.30, 0.50, 0.80, 1.25, 1.85, 2.60, 3.60, 5.00)


def _di_zenzo_normal(lab: np.ndarray, px_per_mm: float) -> tuple[np.ndarray, np.ndarray]:
    """Compute unit gradient normal (nx, ny) via the 2x2 CIELAB structure tensor."""
    sigma_d = float(np.clip(0.35 * px_per_mm, 0.65, 2.5))
    smooth = cv2.GaussianBlur(lab, (0, 0), sigmaX=sigma_d, sigmaY=sigma_d, borderType=cv2.BORDER_REPLICATE)
    gx = cv2.Sobel(smooth, cv2.CV_32F, 1, 0, ksize=3, scale=0.125, borderType=cv2.BORDER_REPLICATE)
    gy = cv2.Sobel(smooth, cv2.CV_32F, 0, 1, ksize=3, scale=0.125, borderType=cv2.BORDER_REPLICATE)

    jxx = np.sum(gx * gx, axis=2)
    jyy = np.sum(gy * gy, axis=2)
    jxy = np.sum(gx * gy, axis=2)
    del smooth, gx, gy

    sigma_t = float(np.clip(0.55 * px_per_mm, 0.9, 3.5))
    jxx = cv2.GaussianBlur(jxx, (0, 0), sigmaX=sigma_t, sigmaY=sigma_t, borderType=cv2.BORDER_REPLICATE)
    jyy = cv2.GaussianBlur(jyy, (0, 0), sigmaX=sigma_t, sigmaY=sigma_t, borderType=cv2.BORDER_REPLICATE)
    jxy = cv2.GaussianBlur(jxy, (0, 0), sigmaX=sigma_t, sigmaY=sigma_t, borderType=cv2.BORDER_REPLICATE)

    theta = 0.5 * np.arctan2(2.0 * jxy, jxx - jyy)
    nx = np.cos(theta).astype(np.float32)
    ny = np.sin(theta).astype(np.float32)
    return nx, ny


def compute_ramp_width_mm(
    lab_raw: np.ndarray,
    sheet_width_mm: float,
    max_mm: float = RAMP_MAX_MM,
) -> tuple[np.ndarray, np.ndarray]:
    """Estimate per-pixel edge transition ramp width in mm and encode as uint8 PNG.

    Crisp transitions (<= 1 mm) produce low values near 0 mm; soft wet-in-wet
    edges (> 2-3 mm) produce larger values; flat/smooth wash interiors saturate
    at `max_mm` (255 in the uint8 encoding).

    Returns (width_mm_f32, ramps_u8) at the full input resolution.
    """
    h, w, _ = lab_raw.shape
    long_side = max(h, w)
    if long_side > RAMP_WORK_MAX_SIDE:
        scale = RAMP_WORK_MAX_SIDE / float(long_side)
        ww = max(1, int(round(w * scale)))
        hw = max(1, int(round(h * scale)))
        lab_w = cv2.resize(lab_raw, (ww, hw), interpolation=cv2.INTER_AREA)
    else:
        hw, ww = h, w
        lab_w = lab_raw

    px_per_mm = ww / float(sheet_width_mm)
    nx, ny = _di_zenzo_normal(lab_w, px_per_mm)

    # Fine and medium gradient magnitudes in dE per mm to gate genuine transition pixels.
    sigma_f = float(np.clip(0.15 * px_per_mm, 0.45, 1.4))
    lab_f = cv2.GaussianBlur(lab_w, (0, 0), sigmaX=sigma_f, sigmaY=sigma_f, borderType=cv2.BORDER_REPLICATE)
    gxf = cv2.Sobel(lab_f, cv2.CV_32F, 1, 0, ksize=3, scale=0.125, borderType=cv2.BORDER_REPLICATE)
    gyf = cv2.Sobel(lab_f, cv2.CV_32F, 0, 1, ksize=3, scale=0.125, borderType=cv2.BORDER_REPLICATE)
    g_fine_mm = (np.sqrt(np.sum(gxf * gxf + gyf * gyf, axis=2)) * px_per_mm).astype(np.float32)
    del gxf, gyf

    sigma_m = float(np.clip(0.65 * px_per_mm, 1.1, 4.5))
    lab_m = cv2.GaussianBlur(lab_w, (0, 0), sigmaX=sigma_m, sigmaY=sigma_m, borderType=cv2.BORDER_REPLICATE)
    gxm = cv2.Sobel(lab_m, cv2.CV_32F, 1, 0, ksize=3, scale=0.125, borderType=cv2.BORDER_REPLICATE)
    gym = cv2.Sobel(lab_m, cv2.CV_32F, 0, 1, ksize=3, scale=0.125, borderType=cv2.BORDER_REPLICATE)
    g_med_mm = (np.sqrt(np.sum(gxm * gxm + gym * gym, axis=2)) * px_per_mm).astype(np.float32)
    del gxm, gym, lab_m

    # Lightly denoised source for wider normal-ray probes so paper grain doesn't jitter c(d).
    sigma_p = float(np.clip(0.28 * px_per_mm, 0.6, 2.0))
    lab_probe = cv2.GaussianBlur(lab_w, (0, 0), sigmaX=sigma_p, sigmaY=sigma_p, borderType=cv2.BORDER_REPLICATE)

    yy, xx = np.mgrid[0:hw, 0:ww].astype(np.float32)
    n_samples = len(HALF_WIDTHS_MM)
    c_curves = np.zeros((n_samples, hw, ww), dtype=np.float32)
    c_peak = np.zeros((hw, ww), dtype=np.float32)
    min_side_max = np.zeros((hw, ww), dtype=np.float32)
    active = np.ones((hw, ww), dtype=bool)

    for idx, d_mm in enumerate(HALF_WIDTHS_MM):
        d_px = float(d_mm * px_per_mm)
        # Use unsmoothed lab_w for sub-0.5 mm probes so 1-px crisp edges stay crisp.
        src = lab_w if d_mm <= 0.50 else lab_probe

        mx_p = xx + d_px * nx
        my_p = yy + d_px * ny
        mx_m = xx - d_px * nx
        my_m = yy - d_px * ny

        lp = cv2.remap(src, mx_p, my_p, interpolation=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
        lm = cv2.remap(src, mx_m, my_m, interpolation=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)

        diff = lp - lm
        c_val = np.sqrt(np.sum(diff * diff, axis=2))
        del diff

        # Stop rising curve if contrast drops > 10% (crossed a neighboring parallel edge).
        dropped = active & (c_peak > 4.0) & (c_val < 0.90 * c_peak)
        active &= ~dropped

        c_eff = np.where(active, np.maximum(c_peak, c_val), c_peak)
        c_curves[idx] = c_eff
        c_peak = c_eff

        # Track symmetry (both rays move away from center color) to prevent soft halos off crisp edges.
        dp = np.sqrt(np.sum((lp - src) ** 2, axis=2))
        dm = np.sqrt(np.sum((lm - src) ** 2, axis=2))
        np.maximum(min_side_max, np.where(active, np.minimum(dp, dm), 0.0), out=min_side_max)
        del lp, lm, dp, dm

    del lab_f, lab_probe, xx, yy, nx, ny

    # Find interpolated half-width d_80 where c(d) reaches 80% of c_peak (matches 10%-90% erf width).
    target = 0.80 * c_peak
    d_80 = np.full((hw, ww), max_mm * 0.5, dtype=np.float32)
    found = np.zeros((hw, ww), dtype=bool)
    prev_d = 0.0
    prev_c = np.zeros((hw, ww), dtype=np.float32)

    for idx, d_mm in enumerate(HALF_WIDTHS_MM):
        cur_c = c_curves[idx]
        crossed = (~found) & (cur_c >= target) & (target > 0.0)
        if np.any(crossed):
            denom = np.maximum(cur_c - prev_c, 1e-5)
            frac = np.clip((target - prev_c) / denom, 0.0, 1.0)
            interp_d = prev_d + frac * (d_mm - prev_d)
            d_80 = np.where(crossed, interp_d, d_80)
            found |= crossed
        prev_d = d_mm
        prev_c = cur_c

    del c_curves

    # Genuine transitions: either a crisp step center OR a symmetric soft ramp with real slope.
    is_crisp = (g_fine_mm >= 8.0) & (c_peak >= 4.0)
    is_soft = (
        (c_peak >= 4.0)
        & (min_side_max >= 0.18 * c_peak)
        & (np.maximum(g_fine_mm, g_med_mm) >= 1.2)
    )
    is_transition = is_crisp | is_soft

    width_w = np.where(is_transition, np.clip(2.0 * d_80, 0.0, max_mm), max_mm).astype(np.float32)

    if hw != h or ww != w:
        width_full = cv2.resize(width_w, (w, h), interpolation=cv2.INTER_LINEAR)
        width_full = np.clip(width_full, 0.0, max_mm).astype(np.float32)
    else:
        width_full = width_w

    ramps_u8 = np.clip(np.rint(width_full * (255.0 / max_mm)), 0.0, 255.0).astype(np.uint8)
    return width_full, ramps_u8
