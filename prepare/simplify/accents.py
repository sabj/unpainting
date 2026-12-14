"""Full-resolution perceptual high-local-contrast accent mask (CIELAB DoG/LoG)."""

import math
import cv2
import numpy as np

DEFAULT_ACCENT_FLOOR_DE = 7.5
DEFAULT_ACCENT_CEIL_DE = 26.0


def _odd_reflect_pad_2d(arr: np.ndarray, pad: int) -> tuple[np.ndarray, int, int]:
    """Odd-reflect border padding on a 2D float32 plane: 2*edge - interior.

    Exact for constant and linear gradients so Gaussian DoG produces zero
    spurious border responses on smooth linear ramps.
    """
    h, w = arr.shape
    py = min(pad, max(0, h - 1))
    px = min(pad, max(0, w - 1))
    if py == 0 and px == 0:
        return arr, 0, 0

    two = np.float32(2.0)
    out = np.empty((h + 2 * py, w + 2 * px), dtype=np.float32)
    out[py : py + h, px : px + w] = arr

    if py > 0:
        out[:py, px : px + w] = two * arr[0:1, :] - arr[py:0:-1, :]
        if h - 2 - py >= 0:
            bot_src = arr[h - 2 : h - 2 - py : -1, :]
        else:
            bot_src = arr[h - 2 :: -1, :][:py, :]
        out[py + h :, px : px + w] = two * arr[h - 1 : h, :] - bot_src

    if px > 0:
        out[:, :px] = two * out[:, px : px + 1] - out[:, px + px : px : -1]
        r_edge = px + w - 1
        if r_edge - 1 - px >= 0:
            right_src = out[:, r_edge - 1 : r_edge - 1 - px : -1]
        else:
            right_src = out[:, r_edge - 1 :: -1][:, :px]
        out[:, px + w :] = two * out[:, r_edge : r_edge + 1] - right_src

    return out, py, px


def _gaussian_linear_border_2d(ch: np.ndarray, sigma: float) -> np.ndarray:
    """Single-channel Gaussian blur with odd-reflection padding (zero linear bias)."""
    if sigma <= 1e-3:
        return ch
    h, w = ch.shape
    pad = int(math.ceil(3.0 * sigma))
    if pad <= 0 or min(h, w) <= 2:
        return cv2.GaussianBlur(ch, (0, 0), sigmaX=sigma, sigmaY=sigma, borderType=cv2.BORDER_REPLICATE)
    padded, py, px = _odd_reflect_pad_2d(ch, pad)
    blurred = cv2.GaussianBlur(padded, (0, 0), sigmaX=sigma, sigmaY=sigma, borderType=cv2.BORDER_REPLICATE)
    del padded
    return np.ascontiguousarray(blurred[py : py + h, px : px + w])


def compute_accents_mask(
    lab_raw: np.ndarray,
    px_per_mm: float,
    floor_de: float = DEFAULT_ACCENT_FLOOR_DE,
    ceil_de: float = DEFAULT_ACCENT_CEIL_DE,
) -> np.ndarray:
    """Compute full-resolution uint8 accent mask of genuine high local contrast.

    Processes one CIELAB channel at a time per scale to keep peak RSS low even
    on 4096 px studies while keeping pixel-fine features (3 px dots, eye glints,
    windows, figures, rigging, crisp edges) at full resolution.
    """
    s0_in, s0_out = 0.45, 2.0
    s1_in = max(0.85, 0.22 * px_per_mm)
    s1_out = max(2.8, 0.75 * px_per_mm)
    s2_in = max(1.8, 0.55 * px_per_mm)
    s2_out = max(5.5, 1.75 * px_per_mm)

    scales = [(s0_in, s0_out), (s1_in, s1_out), (s2_in, s2_out)]

    h, w, _ = lab_raw.shape
    dog_max_sq = np.zeros((h, w), dtype=np.float32)
    scale_sq = np.empty((h, w), dtype=np.float32)

    for s_in, s_out in scales:
        scale_sq.fill(0.0)
        for c in range(3):
            ch = lab_raw[:, :, c]
            b_in = _gaussian_linear_border_2d(ch, s_in)
            b_out = _gaussian_linear_border_2d(ch, s_out)
            b_in -= b_out
            del b_out
            b_in *= b_in
            scale_sq += b_in
            del b_in
        np.maximum(dog_max_sq, scale_sq, out=dog_max_sq)

    del scale_sq
    np.sqrt(dog_max_sq, out=dog_max_sq)

    span = max(ceil_de - floor_de, 1e-3)
    dog_max_sq -= np.float32(floor_de)
    dog_max_sq *= np.float32(255.0 / span)
    np.clip(dog_max_sq, 0.0, 255.0, out=dog_max_sq)
    return np.rint(dog_max_sq).astype(np.uint8)
