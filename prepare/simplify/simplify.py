#!/usr/bin/env python3
"""Study simplifier: preparation step turning a final study PNG into broad washes,
compact region map with value nesting, full-resolution accent mask, edge ramp widths,
and a 4-panel visual inspection sheet.

Reads only the study PNG (and optional SUBJECTS.json strictly for sheet.widthMm).
Never reads any original painting/source file.
"""

import argparse
import json
import os
import re
import resource
import sys
import time
from typing import Any

import cv2
import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

from accents import DEFAULT_ACCENT_CEIL_DE, DEFAULT_ACCENT_FLOOR_DE, compute_accents_mask
from color import edge_preserving_smooth, rgb_to_lab
from ramps import RAMP_MAX_MM, compute_ramp_width_mm
from regions import DEFAULT_BRUSH_MM, DEFAULT_MERGE_DE, encode_rle, segment_study
from sheet import build_sheet

DEFAULT_SHEET_WIDTH_MM = 280.0
STUDY_STEM_RE = re.compile(r"^(.+)-study_[123]\.png$")


def _peak_rss_mb() -> float:
    rss = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    if sys.platform == "darwin":
        return rss / (1024.0 * 1024.0)
    return rss / 1024.0


def _find_subjects_json(study_path: str, explicit: str | None = None) -> str | None:
    if explicit and os.path.isfile(explicit):
        return explicit
    env_subj = os.environ.get("UNPAINT_SUBJECTS")
    if env_subj and os.path.isfile(env_subj):
        return env_subj
    env_prep = os.environ.get("UNPAINT_PREP")
    if env_prep:
        cand = os.path.join(env_prep, "SUBJECTS.json")
        if os.path.isfile(cand):
            return cand

    # Check adjacent data/ folder around the study PNG (e.g., data/studies/x.png -> data/SUBJECTS.json)
    cur = os.path.dirname(os.path.abspath(study_path))
    for _ in range(3):
        cand = os.path.join(cur, "SUBJECTS.json")
        if os.path.isfile(cand):
            return cand
        parent = os.path.dirname(cur)
        if parent == cur:
            break
        cur = parent

    # Check data/SUBJECTS.json relative to repository root
    repo = os.path.dirname(os.path.dirname(HERE))
    cand = os.path.join(repo, "data", "SUBJECTS.json")
    if os.path.isfile(cand):
        return cand
    return None


def resolve_sheet_width_mm(
    study_path: str,
    sheet_mm: float | None = None,
    subject: str | None = None,
    subjects_json: str | None = None,
) -> tuple[float, str]:
    """Resolve sheet width in mm from CLI, SUBJECTS.json, or default 280.0 mm."""
    if sheet_mm is not None:
        return float(sheet_mm), "cli"

    manifest_path = _find_subjects_json(study_path, subjects_json)
    if not manifest_path:
        return DEFAULT_SHEET_WIDTH_MM, "default"

    with open(manifest_path, "r", encoding="utf-8") as f:
        doc = json.load(f)
    subjects = doc.get("subjects", [])

    def _width_of(rec: dict[str, Any]) -> float | None:
        w = rec.get("sheet", {}).get("widthMm")
        return float(w) if w is not None else None

    if subject:
        for rec in subjects:
            if rec.get("id") == subject or rec.get("name") == subject:
                w = _width_of(rec)
                if w is not None:
                    return w, f"subjects:{rec.get('id')}"

    base = os.path.basename(study_path)
    m = STUDY_STEM_RE.match(base)
    stem = m.group(1) if m else os.path.splitext(base)[0]

    # Prefer exact subject id match matching the study stem (non-qs before -qs).
    for rec in subjects:
        if rec.get("id") == stem or rec.get("name") == stem:
            w = _width_of(rec)
            if w is not None:
                return w, f"subjects:{rec.get('id')}"

    # Fallback: match any subject whose pinned studies include this study filename.
    for rec in subjects:
        for st in rec.get("inputs", {}).get("studies", {}).values():
            if os.path.basename(st.get("path", "")) == base:
                w = _width_of(rec)
                if w is not None:
                    return w, f"subjects:{rec.get('id')}"

    return DEFAULT_SHEET_WIDTH_MM, "default"


def load_study_rgb(study_path: str) -> np.ndarray:
    """Load study image as contiguous uint8 RGB (H, W, 3)."""
    with Image.open(study_path) as im:
        return np.ascontiguousarray(im.convert("RGB"), dtype=np.uint8)


def _save_png_rgb(path: str, rgb: np.ndarray) -> None:
    Image.fromarray(rgb, mode="RGB").save(path, format="PNG", compress_level=6)


def _save_png_u8(path: str, arr: np.ndarray) -> None:
    Image.fromarray(arr, mode="L").save(path, format="PNG", compress_level=6)


def _save_png_u16(path: str, arr: np.ndarray) -> None:
    # OpenCV writes exact 16-bit lossless grayscale PNG reliably across platforms.
    ok = cv2.imwrite(path, np.ascontiguousarray(arr, dtype=np.uint16))
    if not ok:
        raise RuntimeError(f"failed to write 16-bit PNG: {path}")


def _save_jpg_rgb(path: str, rgb: np.ndarray, quality: int = 92) -> None:
    Image.fromarray(rgb, mode="RGB").save(path, format="JPEG", quality=quality, subsampling=0)


def simplify_array(
    study_rgb: np.ndarray,
    sheet_width_mm: float = DEFAULT_SHEET_WIDTH_MM,
    merge_de: float = DEFAULT_MERGE_DE,
    brush_mm: float = DEFAULT_BRUSH_MM,
    accent_floor_de: float = DEFAULT_ACCENT_FLOOR_DE,
    accent_ceil_de: float = DEFAULT_ACCENT_CEIL_DE,
    max_ramp_mm: float = RAMP_MAX_MM,
) -> dict[str, Any]:
    """Run full study simplification pipeline in memory on an RGB uint8 array."""
    t0 = time.perf_counter()
    h, w, _ = study_rgb.shape
    px_per_mm = w / float(sheet_width_mm)
    sheet_height_mm = sheet_width_mm * (h / float(w))

    lab_raw = rgb_to_lab(study_rgb)
    t_lab = time.perf_counter()

    lab_smooth = edge_preserving_smooth(lab_raw, px_per_mm)
    t_smooth = time.perf_counter()

    seg = segment_study(
        lab_raw=lab_raw,
        lab_smooth=lab_smooth,
        sheet_width_mm=sheet_width_mm,
        merge_de=merge_de,
        brush_mm=brush_mm,
    )
    del lab_smooth
    t_seg = time.perf_counter()

    accents_u8 = compute_accents_mask(
        lab_raw=lab_raw,
        px_per_mm=px_per_mm,
        floor_de=accent_floor_de,
        ceil_de=accent_ceil_de,
    )
    t_acc = time.perf_counter()

    _, ramps_u8 = compute_ramp_width_mm(
        lab_raw=lab_raw,
        sheet_width_mm=sheet_width_mm,
        max_mm=max_ramp_mm,
    )
    del lab_raw
    t_ramp = time.perf_counter()

    labels = seg["labels"]
    regions = seg["regions"]
    simplified_rgb = seg["simplified_rgb"]

    sheet_rgb = build_sheet(
        study_rgb=study_rgb,
        simplified_rgb=simplified_rgb,
        accents_u8=accents_u8,
        ramps_u8=ramps_u8,
        region_count=len(regions),
        sheet_width_mm=sheet_width_mm,
        max_ramp_mm=max_ramp_mm,
    )
    t_sheet = time.perf_counter()

    rle = encode_rle(labels)
    regions_doc = {
        "schema": "study-simplify-regions-v1",
        "width": int(w),
        "height": int(h),
        "sheetWidthMm": round(float(sheet_width_mm), 3),
        "sheetHeightMm": round(float(sheet_height_mm), 3),
        "pxPerMm": round(float(px_per_mm), 6),
        "brushMm": float(brush_mm),
        "minAreaMm2": round(float(seg["min_area_mm2"]), 3),
        "minAreaPx": int(seg["min_area_px"]),
        "mergeDeltaE": float(merge_de),
        "regionCount": len(regions),
        "encodings": {
            "regionsPng": {"file": "regions.png", "dtype": "uint16", "zeroReserved": True},
            "accentsPng": {
                "file": "accents.png",
                "dtype": "uint8",
                "floorDeltaE": float(accent_floor_de),
                "ceilDeltaE": float(accent_ceil_de),
            },
            "rampsPng": {
                "file": "ramps.png",
                "dtype": "uint8",
                "maxMm": float(max_ramp_mm),
                "scaleMmPerLevel": round(float(max_ramp_mm) / 255.0, 6),
                "flatValue": 255,
            },
        },
        "idMap": {
            "png": "regions.png",
            "dtype": "uint16",
            "rle": rle,
        },
        "regions": regions,
    }

    timings = {
        "labSec": round(t_lab - t0, 3),
        "smoothSec": round(t_smooth - t_lab, 3),
        "regionsSec": round(t_seg - t_smooth, 3),
        "accentsSec": round(t_acc - t_seg, 3),
        "rampsSec": round(t_ramp - t_acc, 3),
        "sheetSec": round(t_sheet - t_ramp, 3),
        "totalSec": round(t_sheet - t0, 3),
    }

    return {
        "simplified_rgb": simplified_rgb,
        "labels_u16": labels,
        "regions_doc": regions_doc,
        "accents_u8": accents_u8,
        "ramps_u8": ramps_u8,
        "sheet_rgb": sheet_rgb,
        "timings": timings,
    }


def simplify_study(
    study_path: str,
    out_dir: str,
    sheet_mm: float | None = None,
    subject: str | None = None,
    subjects_json: str | None = None,
    merge_de: float = DEFAULT_MERGE_DE,
    brush_mm: float = DEFAULT_BRUSH_MM,
) -> dict[str, Any]:
    """Load a study PNG, simplify it, and write all 5 outputs into `out_dir`."""
    t_start = time.perf_counter()
    width_mm, sheet_source = resolve_sheet_width_mm(
        study_path, sheet_mm=sheet_mm, subject=subject, subjects_json=subjects_json
    )
    study_rgb = load_study_rgb(study_path)
    res = simplify_array(
        study_rgb=study_rgb,
        sheet_width_mm=width_mm,
        merge_de=merge_de,
        brush_mm=brush_mm,
    )

    os.makedirs(out_dir, exist_ok=True)
    _save_png_rgb(os.path.join(out_dir, "simplified.png"), res["simplified_rgb"])
    _save_png_u16(os.path.join(out_dir, "regions.png"), res["labels_u16"])
    _save_png_u8(os.path.join(out_dir, "accents.png"), res["accents_u8"])
    _save_png_u8(os.path.join(out_dir, "ramps.png"), res["ramps_u8"])
    _save_jpg_rgb(os.path.join(out_dir, "sheet.jpg"), res["sheet_rgb"])

    doc = res["regions_doc"]
    doc["studyFile"] = os.path.basename(study_path)
    doc["sheetWidthSource"] = sheet_source
    with open(os.path.join(out_dir, "regions.json"), "w", encoding="utf-8") as f:
        json.dump(doc, f, separators=(",", ":"))

    t_end = time.perf_counter()
    regions = doc["regions"]
    accents_u8 = res["accents_u8"]
    ramps_u8 = res["ramps_u8"]
    crisp_frac = float(np.mean(ramps_u8 <= int(round(1.5 * 255.0 / RAMP_MAX_MM))))
    soft_frac = float(
        np.mean(
            (ramps_u8 >= int(round(2.5 * 255.0 / RAMP_MAX_MM)))
            & (ramps_u8 < 255)
        )
    )

    return {
        "subject": subject or os.path.splitext(os.path.basename(study_path))[0],
        "studyFile": os.path.basename(study_path),
        "width": doc["width"],
        "height": doc["height"],
        "sheetWidthMm": doc["sheetWidthMm"],
        "sheetHeightMm": doc["sheetHeightMm"],
        "sheetWidthSource": sheet_source,
        "regionCount": doc["regionCount"],
        "rootRegions": sum(1 for r in regions if r["parent"] is None),
        "nestedRegions": sum(1 for r in regions if r["parent"] is not None),
        "maxDepth": max((r["depth"] for r in regions), default=0),
        "minAreaPx": doc["minAreaPx"],
        "accentFraction": round(float(np.mean(accents_u8 > 0)), 5),
        "crispEdgeFraction": round(crisp_frac, 5),
        "softEdgeFraction": round(soft_frac, 5),
        "timings": {**res["timings"], "wallSec": round(t_end - t_start, 3)},
        "peakMemoryMb": round(_peak_rss_mb(), 1),
        "outputs": [
            "simplified.png",
            "regions.json",
            "regions.png",
            "accents.png",
            "ramps.png",
            "sheet.jpg",
        ],
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Simplify a final study PNG into washes, regions, accents, and ramps.")
    parser.add_argument("study", nargs="+", help="Path(s) to input study PNG(s).")
    parser.add_argument("--out", required=True, help="Output directory (for one study) or base output dir (with --batch).")
    parser.add_argument("--batch", action="store_true", help="Write each study to <out>/<subject>/ and write <out>/summary.json.")
    parser.add_argument("--subject", action="append", default=[], help="Subject id(s) matching input study order.")
    parser.add_argument("--subjects", default=None, help="Path to SUBJECTS.json (used strictly for sheet.widthMm).")
    parser.add_argument("--sheet-mm", type=float, default=None, help="Override sheet width in mm (default from SUBJECTS.json or 280 mm).")
    parser.add_argument("--merge-de", type=float, default=DEFAULT_MERGE_DE, help="Perceptual CIELAB merge threshold (default 5.0).")
    parser.add_argument("--brush-mm", type=float, default=DEFAULT_BRUSH_MM, help="Minimum region brush diameter in mm (default 4.0).")
    parser.add_argument("--summary", default=None, help="Optional path to write summary JSON.")
    args = parser.parse_args(argv)

    if len(args.study) > 1 and not args.batch:
        parser.error("multiple study inputs require --batch")

    results: list[dict[str, Any]] = []
    for idx, study_path in enumerate(args.study):
        subj = args.subject[idx] if idx < len(args.subject) else None
        if subj is None:
            m = STUDY_STEM_RE.match(os.path.basename(study_path))
            subj = m.group(1) if m else os.path.splitext(os.path.basename(study_path))[0]
        target_dir = os.path.join(args.out, subj) if args.batch else args.out
        rec = simplify_study(
            study_path=study_path,
            out_dir=target_dir,
            sheet_mm=args.sheet_mm,
            subject=subj,
            subjects_json=args.subjects,
            merge_de=args.merge_de,
            brush_mm=args.brush_mm,
        )
        results.append(rec)

    summary_path = args.summary or (os.path.join(args.out, "summary.json") if args.batch else None)
    if summary_path:
        os.makedirs(os.path.dirname(os.path.abspath(summary_path)), exist_ok=True)
        summary_doc = {
            "schema": "study-simplify-summary-v1",
            "totalWallSec": round(sum(r["timings"]["wallSec"] for r in results), 3),
            "maxPeakMemoryMb": round(max((r["peakMemoryMb"] for r in results), default=0.0), 1),
            "studies": results,
        }
        with open(summary_path, "w", encoding="utf-8") as f:
            json.dump(summary_doc, f, indent=2)
            f.write("\n")

    print(json.dumps(results if args.batch else results[0], indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
