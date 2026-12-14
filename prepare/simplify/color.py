"""CIELAB color conversions and fast edge-preserving smoothing."""

import cv2
import numpy as np


def rgb_to_lab(rgb_u8: np.ndarray) -> np.ndarray:
    """Convert uint8 sRGB (H, W, 3) to float32 CIE L*a*b* (L in [0,100], a,b in [-128,127])."""
    rgb_f = np.ascontiguousarray(rgb_u8, dtype=np.float32)
    rgb_f *= np.float32(1.0 / 255.0)
    return cv2.cvtColor(rgb_f, cv2.COLOR_RGB2Lab)


def lab_to_rgb(lab: np.ndarray) -> np.ndarray:
    """Convert float32 CIE L*a*b* (H, W, 3) to uint8 sRGB."""
    lab_f = np.ascontiguousarray(lab, dtype=np.float32)
    rgb_f = cv2.cvtColor(lab_f, cv2.COLOR_Lab2RGB)
    rgb_f *= np.float32(255.0)
    np.clip(rgb_f, 0.0, 255.0, out=rgb_f)
    return np.rint(rgb_f).astype(np.uint8)


def _box(arr: np.ndarray, ksize: int) -> np.ndarray:
    return cv2.boxFilter(arr, ddepth=-1, ksize=(ksize, ksize), normalize=True, borderType=cv2.BORDER_REFLECT_101)


def guided_filter_lab(lab: np.ndarray, radius_px: int, eps: float = 18.0) -> np.ndarray:
    """Self-guided 3x3 color filter in CIELAB (He et al. 2010 / Fast Guided Filter 2015).

    Operates directly on float32 CIE Lab so chromatic and luminance edges are
    preserved equally while flat-ish washes and gentle gradients smooth cleanly.
    Upsamples coefficients one at a time to keep peak memory low on 4096 px studies.
    """
    h, w, _ = lab.shape
    r = max(1, int(radius_px))
    sub = 1
    if r >= 12 and min(h, w) >= 256:
        sub = 4
    elif r >= 4 and min(h, w) >= 128:
        sub = 2

    if sub > 1:
        ws = max(1, w // sub)
        hs = max(1, h // sub)
        src = cv2.resize(lab, (ws, hs), interpolation=cv2.INTER_AREA)
        rs = max(1, int(round(r / sub)))
    else:
        src = lab
        rs = r

    k = 2 * rs + 1
    L = src[:, :, 0]
    a = src[:, :, 1]
    b = src[:, :, 2]

    mL = _box(L, k)
    ma = _box(a, k)
    mb = _box(b, k)

    eps_f = np.float32(eps)
    vLL = _box(L * L, k) - mL * mL + eps_f
    vLa = _box(L * a, k) - mL * ma
    vLb = _box(L * b, k) - mL * mb
    vaa = _box(a * a, k) - ma * ma + eps_f
    vab = _box(a * b, k) - ma * mb
    vbb = _box(b * b, k) - mb * mb + eps_f

    cLL = vaa * vbb - vab * vab
    cLa = vLb * vab - vLa * vbb
    cLb = vLa * vab - vaa * vLb
    caa = vLL * vbb - vLb * vLb
    cab = vLa * vLb - vLL * vab
    cbb = vLL * vaa - vLa * vLa

    det = vLL * cLL + vLa * cLa + vLb * cLb
    inv_det = np.float32(1.0) / np.maximum(det, np.float32(1e-6))

    aLL = np.float32(1.0) - eps_f * cLL * inv_det
    aLa = -eps_f * cLa * inv_det
    aLb = -eps_f * cLb * inv_det
    aaa = np.float32(1.0) - eps_f * caa * inv_det
    aab = -eps_f * cab * inv_det
    abb = np.float32(1.0) - eps_f * cbb * inv_det
    del vLL, vLa, vLb, vaa, vab, vbb, cLL, cLa, cLb, caa, cab, cbb, det, inv_det

    bL = mL - (aLL * mL + aLa * ma + aLb * mb)
    ba = ma - (aLa * mL + aaa * ma + aab * mb)
    bb = mb - (aLb * mL + aab * ma + abb * mb)
    del mL, ma, mb

    aLL, aLa, aLb = _box(aLL, k), _box(aLa, k), _box(aLb, k)
    aaa, aab, abb = _box(aaa, k), _box(aab, k), _box(abb, k)
    bL, ba, bb = _box(bL, k), _box(ba, k), _box(bb, k)

    IL = lab[:, :, 0]
    Ia = lab[:, :, 1]
    Ib = lab[:, :, 2]

    def _up(x: np.ndarray) -> np.ndarray:
        if sub == 1:
            return x
        return cv2.resize(x, (w, h), interpolation=cv2.INTER_LINEAR)

    # Accumulate symmetric 3x3 A @ I + b while upsampling only one coefficient plane at a time.
    out = np.empty_like(lab)
    out[:, :, 0] = _up(bL)
    del bL
    out[:, :, 1] = _up(ba)
    del ba
    out[:, :, 2] = _up(bb)
    del bb

    u = _up(aLL)
    out[:, :, 0] += u * IL
    del u, aLL

    u = _up(aaa)
    out[:, :, 1] += u * Ia
    del u, aaa

    u = _up(abb)
    out[:, :, 2] += u * Ib
    del u, abb

    u = _up(aLa)
    out[:, :, 0] += u * Ia
    out[:, :, 1] += u * IL
    del u, aLa

    u = _up(aLb)
    out[:, :, 0] += u * Ib
    out[:, :, 2] += u * IL
    del u, aLb

    u = _up(aab)
    out[:, :, 1] += u * Ib
    out[:, :, 2] += u * Ia
    del u, aab

    return out


def edge_preserving_smooth(lab: np.ndarray, px_per_mm: float) -> np.ndarray:
    """Two-pass edge-preserving smoothing in CIELAB tied to sheet scale.

    Clears fine paper grain and wash mottling while preserving delicate pastel
    boundaries (down to ~5-6 dE) and smooth broad gradients.
    """
    sigma_s = float(np.clip(0.50 * px_per_mm, 1.2, 3.5))
    d = int(round(sigma_s * 3.0)) | 1
    d = max(5, min(d, 11))
    cur = cv2.bilateralFilter(lab, d=d, sigmaColor=5.5, sigmaSpace=sigma_s)

    r1 = max(2, int(round(1.0 * px_per_mm)))
    r2 = max(3, int(round(1.6 * px_per_mm)))
    nxt = guided_filter_lab(cur, radius_px=r1, eps=12.0)
    del cur
    out = guided_filter_lab(nxt, radius_px=r2, eps=18.0)
    del nxt
    return out
