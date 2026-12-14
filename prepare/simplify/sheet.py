"""4-panel visual inspection sheet: study | simplified | accents over study | ramps."""

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

from ramps import RAMP_MAX_MM

PANEL_MAX_HEIGHT = 1100
HEADER_HEIGHT = 48
GAP_PX = 8


def colorize_ramps(ramps_u8: np.ndarray, max_mm: float = RAMP_MAX_MM) -> np.ndarray:
    """Map ramp width (0..max_mm) to a clear RGB visualization.

    Crisp (<1 mm): deep crimson; medium (1-3 mm): warm amber;
    soft (3-6 mm): teal/sky blue; broad smooth wash (>=8-10 mm): pale paper.
    """
    mm = ramps_u8.astype(np.float32) * (max_mm / 255.0)
    # Piecewise-linear control points (mm -> RGB)
    stops_mm = np.array([0.0, 0.8, 2.0, 4.0, 7.0, max_mm], dtype=np.float32)
    stops_rgb = np.array(
        [
            [170, 18, 28],    # 0.0 mm: crisp dark crimson
            [228, 76, 36],    # 0.8 mm: crisp vermilion
            [244, 184, 58],   # 2.0 mm: medium amber
            [56, 158, 178],   # 4.0 mm: soft teal
            [168, 208, 224],  # 7.0 mm: broad pale blue
            [248, 246, 240],  # 10 mm: smooth paper white
        ],
        dtype=np.float32,
    )
    out = np.empty((ramps_u8.shape[0], ramps_u8.shape[1], 3), dtype=np.uint8)
    for c in range(3):
        out[:, :, c] = np.clip(np.rint(np.interp(mm, stops_mm, stops_rgb[:, c])), 0, 255).astype(np.uint8)
    return out


def overlay_accents(study_rgb: np.ndarray, accents_u8: np.ndarray) -> np.ndarray:
    """Composite accents mask over a softened study so every accent mark pops clearly."""
    gray = cv2.cvtColor(study_rgb, cv2.COLOR_RGB2GRAY).astype(np.float32)
    # Softened desaturated study background (preserves spatial context)
    bg = study_rgb.astype(np.float32) * 0.45 + gray[:, :, None] * 0.45 + 24.0
    bg = np.clip(bg, 0.0, 255.0)

    alpha = (accents_u8.astype(np.float32) / 255.0)[:, :, None]
    # Boost faint-but-above-floor accents slightly so 3 px marks stay visible at sheet scale
    alpha_vis = np.where(alpha > 0.0, np.clip(0.30 + 0.70 * alpha, 0.0, 1.0), 0.0)
    accent_color = np.array([225.0, 24.0, 72.0], dtype=np.float32)[None, None, :]
    comp = bg * (1.0 - alpha_vis) + accent_color * alpha_vis
    return np.clip(np.rint(comp), 0, 255).astype(np.uint8)


def _resize_panel(img: np.ndarray, target_h: int) -> np.ndarray:
    h, w = img.shape[:2]
    if h == target_h:
        return img
    target_w = max(1, int(round(w * (target_h / float(h)))))
    interp = cv2.INTER_AREA if target_h < h else cv2.INTER_LINEAR
    return cv2.resize(img, (target_w, target_h), interpolation=interp)


def build_sheet(
    study_rgb: np.ndarray,
    simplified_rgb: np.ndarray,
    accents_u8: np.ndarray,
    ramps_u8: np.ndarray,
    region_count: int,
    sheet_width_mm: float,
    max_ramp_mm: float = RAMP_MAX_MM,
) -> np.ndarray:
    """Assemble side-by-side 4-panel sheet: study | simplified | accents | ramps."""
    h, _ = study_rgb.shape[:2]
    panel_h = min(h, PANEL_MAX_HEIGHT)

    p_study = _resize_panel(study_rgb, panel_h)
    p_simp = _resize_panel(simplified_rgb, panel_h)
    p_acc = _resize_panel(overlay_accents(study_rgb, accents_u8), panel_h)
    p_ramp = _resize_panel(colorize_ramps(ramps_u8, max_mm=max_ramp_mm), panel_h)

    panel_w = p_study.shape[1]
    total_w = 4 * panel_w + 3 * GAP_PX
    total_h = HEADER_HEIGHT + panel_h

    canvas = np.full((total_h, total_w, 3), 24, dtype=np.uint8)
    panels = [p_study, p_simp, p_acc, p_ramp]
    for i, panel in enumerate(panels):
        x0 = i * (panel_w + GAP_PX)
        canvas[HEADER_HEIGHT:, x0 : x0 + panel_w] = panel

    pil_img = Image.fromarray(canvas, mode="RGB")
    draw = ImageDraw.Draw(pil_img)
    try:
        font = ImageFont.load_default(size=22)
    except TypeError:
        font = ImageFont.load_default()
    titles = [
        f"study ({study_rgb.shape[1]}x{study_rgb.shape[0]}, {sheet_width_mm:.1f} mm)",
        f"simplified ({region_count} regions)",
        "accents over study",
        "ramps (red <1mm crisp, blue >3mm soft)",
    ]
    for i, title in enumerate(titles):
        x0 = i * (panel_w + GAP_PX) + 12
        draw.text((x0, 12), title, fill=(242, 242, 242), font=font)

    return np.asarray(pil_img, dtype=np.uint8)
