"""L4B fresh-paper structure and directional material texture planner."""

from __future__ import annotations

from collections import deque
import copy
import gzip
import json
import math

import cv2
import numpy as np
from scipy.ndimage import gaussian_filter1d
from scipy.optimize import nnls

PAPER_REF = np.array([248.0, 246.0, 242.0], dtype=np.float64)

PIGMENT_OD = {
    "hansa": (0.04, 0.14, 1.35, 0.18),
    "lemon": (0.04, 0.12, 1.30, 0.18),
    "cadyellow": (0.05, 0.24, 1.45, 0.16),
    "ochre": (0.18, 0.42, 0.98, 0.06),
    "rawsienna": (0.16, 0.52, 1.12, 0.06),
    "sienna": (0.24, 0.88, 1.42, 0.06),
    "cadred": (0.10, 1.18, 1.48, 0.18),
    "vermilion": (0.10, 1.12, 1.42, 0.18),
    "rose": (0.18, 1.15, 0.78, 0.10),
    "alizarin": (0.24, 1.25, 0.92, 0.12),
    "magenta": (0.16, 1.20, 0.68, 0.16),
    "umber": (0.58, 0.92, 1.32, 0.06),
    "rawumber": (0.62, 0.88, 1.22, 0.07),
    "sepia": (0.88, 1.18, 1.48, 0.14),
    "sapgreen": (0.62, 0.36, 1.15, 0.08),
    "hookers": (0.75, 0.40, 1.10, 0.10),
    "phthalogreen": (1.25, 0.32, 0.82, 0.20),
    "viridian": (1.15, 0.34, 0.74, 0.14),
    "cerulean": (1.10, 0.48, 0.18, 0.08),
    "cobalt": (1.15, 0.58, 0.15, 0.09),
    "ultramarine": (1.18, 0.78, 0.16, 0.08),
    "phthaloblue": (1.38, 0.68, 0.16, 0.18),
    "prussian": (1.35, 0.82, 0.32, 0.14),
    "indigo": (1.15, 0.95, 0.55, 0.12),
    "paynes": (0.98, 0.94, 0.82, 0.07),
    "neutraltint": (1.02, 1.00, 0.96, 0.10),
    "ivoryblack": (1.15, 1.15, 1.12, 0.16),
}

DILUTIONS = (
    ("very pale", 0.22),
    ("pale", 0.44),
    ("medium", 0.80),
    ("strong", 1.16),
    ("rich", 1.58),
    ("dark", 2.20),
)
DILUTION_MAP = dict(DILUTIONS)


def _to_rgb(arr: np.ndarray) -> np.ndarray:
    a = np.asarray(arr, dtype=np.uint8)
    if a.ndim == 2:
        return np.stack([a, a, a], axis=-1)
    return a[:, :, :3].copy()


def _rgb_to_od(rgb: np.ndarray, paper: np.ndarray) -> np.ndarray:
    return -np.log(np.clip(rgb, 5.0, paper) / paper)


def _od_to_rgb(od: np.ndarray, paper: np.ndarray) -> np.ndarray:
    return np.clip(paper * np.exp(-np.maximum(0.0, od)), 5.0, 252.0)


def _passage_od(paint: dict) -> np.ndarray:
    pigs = paint.get("pigments", {})
    if not pigs:
        return np.zeros(3, dtype=np.float64)
    vec = np.zeros(3, dtype=np.float64)
    tot = 0.0
    for name, wt in pigs.items():
        w = float(wt)
        if w > 0:
            vec += w * np.array(PIGMENT_OD.get(name, (0.75, 0.75, 0.75, 0.1))[:3], dtype=np.float64)
            tot += w
    if tot <= 0:
        return np.zeros(3, dtype=np.float64)
    s = DILUTION_MAP.get(paint.get("dilution", "medium"), 0.80)
    return s * (vec / tot)


def _build_authored_recipes(script: dict, palette_set: set[str]) -> list[tuple[np.ndarray, dict]]:
    recipes = []
    seen = set()
    for p in script.get("passages", []):
        pigs = p.get("paint", {}).get("pigments", {})
        if not pigs or not set(pigs).issubset(palette_set):
            continue
        key = tuple(sorted((k, round(float(v), 2)) for k, v in pigs.items() if float(v) > 0))
        if not key or key in seen:
            continue
        seen.add(key)
        vec = np.zeros(3, dtype=np.float64)
        tot = 0.0
        for k, v in key:
            vec += v * np.array(PIGMENT_OD.get(k, (0.75, 0.75, 0.75, 0.1))[:3], dtype=np.float64)
            tot += v
        norm = np.linalg.norm(vec / max(1e-6, tot))
        if norm > 1e-4:
            recipes.append(((vec / tot), dict(key)))
    return recipes


def _mix_paint(
    dod: np.ndarray,
    palette: list[str],
    authored: list[tuple[np.ndarray, dict]],
    min_dil: int = 0,
    max_dil: int = 5,
    hue_od: np.ndarray | None = None,
) -> tuple[dict, np.ndarray, str]:
    dod = np.maximum(0.025, np.asarray(dod, dtype=np.float64))
    dir_od = dod if hue_od is None else np.maximum(0.025, np.asarray(hue_od, dtype=np.float64))
    dir_norm = dir_od / max(1e-6, float(np.linalg.norm(dir_od)))

    best_authored = None
    best_cos = 0.990
    for uvec, pigs in authored:
        un = uvec / max(1e-6, float(np.linalg.norm(uvec)))
        cos = float(np.dot(un, dir_norm))
        if cos > best_cos:
            best_cos = cos
            best_authored = (uvec, pigs)

    if best_authored is not None:
        unit_mix, raw_pigs = best_authored
        max_w = max(raw_pigs.values())
        pigs = {k: max(0.5, round(2.0 * (3.0 * v / max_w)) / 2.0) for k, v in raw_pigs.items()}
    else:
        names = [p for p in palette if p in PIGMENT_OD] or list(palette)[:4]
        k_mat = np.array([PIGMENT_OD.get(p, (0.75, 0.75, 0.75, 0.12))[:3] for p in names], dtype=np.float64).T
        regs = np.array([PIGMENT_OD.get(p, (0.75, 0.75, 0.75, 0.12))[3] for p in names], dtype=np.float64)
        aug_a = np.vstack([k_mat, np.diag(regs * float(np.linalg.norm(dir_od)))])
        aug_b = np.concatenate([dir_od, np.zeros(len(names), dtype=np.float64)])
        w, _ = nnls(aug_a, aug_b)
        if w.sum() <= 1e-6:
            w = np.ones(len(names), dtype=np.float64)
        top = np.argsort(w)[::-1][:3]
        keep = [int(i) for i in top if w[i] >= 0.12 * w[top[0]]]
        w_keep = np.array([w[i] for i in keep], dtype=np.float64)
        unit_mix = (k_mat[:, keep] @ w_keep) / max(1e-6, float(w_keep.sum()))
        pigs = {
            names[keep[idx]]: max(0.5, round(2.0 * (3.0 * float(w_keep[idx] / w_keep[0]))) / 2.0)
            for idx in range(len(keep))
        }

    s_need = float(np.linalg.norm(dod) / max(1e-6, float(np.linalg.norm(unit_mix))))
    dil_idx = min(range(min_dil, max_dil + 1), key=lambda i: abs(DILUTIONS[i][1] - s_need))
    dil_name, dil_s = DILUTIONS[dil_idx]
    applied_od = dil_s * unit_mix
    sw = np.clip(np.round(_od_to_rgb(applied_od, PAPER_REF)), 18, 250).astype(int)
    swatch = f"#{sw[0]:02x}{sw[1]:02x}{sw[2]:02x}"
    sig = "|".join(f"{k}:{v}" for k, v in sorted(pigs.items())) + f"|{dil_name}"
    return {"pigments": pigs, "dilution": dil_name, "swatch": swatch}, applied_od, sig


def _pick_brush(brushes: dict, target_mm: float, min_mm: float = 1.0, max_mm: float = 40.0) -> tuple[str, float]:
    items = [(name, float(spec.get("widthMm", 5.0))) for name, spec in brushes.items()]
    valid = [(n, w) for n, w in items if min_mm <= w <= max_mm] or items
    t = max(0.8, float(target_mm))
    return min(valid, key=lambda nw: abs(math.log(max(0.5, nw[1]) / t)))


def _mask_to_polygons(
    mask: np.ndarray,
    scale: float,
    eps_mm: float = 1.4,
    min_area_mm2: float = 8.0,
    depth: int = 0,
) -> list[list[list[float]]]:
    min_px = min_area_mm2 * (scale * scale)
    if int(mask.sum()) < min_px:
        return []
    contours, hier = cv2.findContours(mask.astype(np.uint8), cv2.RETR_CCOMP, cv2.CHAIN_APPROX_NONE)
    if hier is None:
        return []
    hier = hier[0]
    polys: list[list[list[float]]] = []
    for idx, h in enumerate(hier):
        if h[3] != -1:
            continue
        c = contours[idx]
        if cv2.contourArea(c) < min_px:
            continue
        ch = h[2]
        big_hole = None
        while ch != -1:
            if cv2.contourArea(contours[ch]) >= max(min_px, 18.0 * scale * scale):
                big_hole = contours[ch]
                break
            ch = hier[ch][0]
        if big_hole is not None and depth < 4:
            comp = np.zeros_like(mask, dtype=np.uint8)
            cv2.drawContours(comp, contours, idx, 1, -1)
            sub = h[2]
            while sub != -1:
                cv2.drawContours(comp, contours, sub, 0, -1)
                sub = hier[sub][0]
            mom = cv2.moments(big_hole)
            cx = int(mom["m10"] / max(1e-6, mom["m00"]))
            bx, _, bw, _ = cv2.boundingRect(c)
            if cx <= bx + 2 or cx >= bx + bw - 2:
                cx = bx + bw // 2
            left, right = comp.copy(), comp.copy()
            left[:, cx:] = 0
            right[:, :cx] = 0
            polys.extend(_mask_to_polygons(left, scale, eps_mm, min_area_mm2, depth + 1))
            polys.extend(_mask_to_polygons(right, scale, eps_mm, min_area_mm2, depth + 1))
            continue

        pts = c[:, 0, :].astype(np.float64)
        if len(pts) >= 7:
            k = min((len(pts) // 3) * 2 + 1, max(5, int(round(scale * 1.8)) | 1))
            pad = np.vstack([pts[-k:], pts, pts[:k]])
            ker = np.hanning(k + 2)[1:-1]
            ker /= ker.sum()
            pts = np.stack(
                [
                    np.convolve(pad[:, 0], ker, mode="same")[k:-k],
                    np.convolve(pad[:, 1], ker, mode="same")[k:-k],
                ],
                axis=1,
            )
        approx = cv2.approxPolyDP(pts.astype(np.float32), float(eps_mm * scale), True)[:, 0, :]
        if len(approx) < 3:
            continue
        rounded = np.round(approx.astype(float) / scale, 1).tolist()
        clean: list[list[float]] = []
        for pt in rounded:
            if not clean or pt != clean[-1]:
                clean.append(pt)
        if len(clean) > 2 and clean[0] == clean[-1]:
            clean.pop()
        if len(clean) >= 3:
            arr_chk = np.array(clean, dtype=np.float32)
            if cv2.contourArea(arr_chk) >= max(1.5, min_area_mm2 * 0.45):
                polys.append(clean)
    return polys


def _estimate_wash_strokes(area_mm2: float, brush_mm: float, n_reg: int) -> int:
    return max(n_reg, int(math.ceil(area_mm2 / (max(1.2, brush_mm) * 48.0) + 1.5 * n_reg)))


def _thin_binary(mask: np.ndarray) -> np.ndarray:
    img = (mask > 0).astype(np.uint8)
    prev = np.zeros_like(img)
    while True:
        if np.array_equal(img, prev):
            break
        prev = img.copy()
        for step in (0, 1):
            p2 = np.pad(img, 1)
            n0 = p2[:-2, 1:-1]
            n1 = p2[:-2, 2:]
            n2 = p2[1:-1, 2:]
            n3 = p2[2:, 2:]
            n4 = p2[2:, 1:-1]
            n5 = p2[2:, :-2]
            n6 = p2[1:-1, :-2]
            n7 = p2[:-2, :-2]
            b = n0 + n1 + n2 + n3 + n4 + n5 + n6 + n7
            a = (
                ((n0 == 0) & (n1 == 1)).astype(np.uint8)
                + ((n1 == 0) & (n2 == 1)).astype(np.uint8)
                + ((n2 == 0) & (n3 == 1)).astype(np.uint8)
                + ((n3 == 0) & (n4 == 1)).astype(np.uint8)
                + ((n4 == 0) & (n5 == 1)).astype(np.uint8)
                + ((n5 == 0) & (n6 == 1)).astype(np.uint8)
                + ((n6 == 0) & (n7 == 1)).astype(np.uint8)
                + ((n7 == 0) & (n0 == 1)).astype(np.uint8)
            )
            if step == 0:
                m1 = n0 * n2 * n4
                m2 = n2 * n4 * n6
            else:
                m1 = n0 * n2 * n6
                m2 = n0 * n4 * n6
            rem = (img == 1) & (b >= 2) & (b <= 6) & (a == 1) & (m1 == 0) & (m2 == 0)
            img[rem] = 0
    return img


def _longest_skeleton_path(skel: np.ndarray) -> np.ndarray:
    ys, xs = np.where(skel > 0)
    if len(ys) < 4:
        return np.empty((0, 2), dtype=np.float64)
    coords = list(zip(ys.tolist(), xs.tolist()))
    idx_map = {pt: i for i, pt in enumerate(coords)}
    adj: list[list[int]] = [[] for _ in coords]
    for i, (y, x) in enumerate(coords):
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                if dy == 0 and dx == 0:
                    continue
                j = idx_map.get((y + dy, x + dx))
                if j is not None:
                    adj[i].append(j)

    def bfs(start: int) -> tuple[int, list[int]]:
        parent = [-1] * len(coords)
        seen = [False] * len(coords)
        seen[start] = True
        q = deque([start])
        last = start
        while q:
            u = q.popleft()
            last = u
            for v in adj[u]:
                if not seen[v]:
                    seen[v] = True
                    parent[v] = u
                    q.append(v)
        return last, parent

    end_a, _ = bfs(0)
    end_b, par = bfs(end_a)
    path_idx = []
    cur = end_b
    while cur != -1:
        path_idx.append(cur)
        cur = par[cur]
    pts = np.array([[coords[i][1], coords[i][0]] for i in path_idx], dtype=np.float64)
    return pts


def _gzip_size(obj: dict) -> int:
    return len(gzip.compress(json.dumps(obj, separators=(",", ":"), ensure_ascii=False).encode("utf-8"), compresslevel=6))


def revise(script: dict, source: np.ndarray, proof: np.ndarray, plan: dict, budget: dict) -> dict:
    """Return a fresh-paper revised script recovering source structure and directional texture."""
    out = copy.deepcopy(script)
    sheet = out["sheet"]
    w_mm = float(sheet["widthMm"])
    h_mm = float(sheet["heightMm"])
    palette = list(out.get("palette", []))
    brushes = out.get("brushes", {})

    if not brushes or not palette or not out.get("passages"):
        return out
    src_clean = _to_rgb(source)
    prf_clean = _to_rgb(proof)

    scale = 2.0
    gw = max(32, int(round(w_mm * scale)))
    gh = max(32, int(round(h_mm * scale)))
    src_g = cv2.resize(src_clean, (gw, gh), interpolation=cv2.INTER_AREA).astype(np.float64)
    prf_g = cv2.resize(prf_clean, (gw, gh), interpolation=cv2.INTER_AREA).astype(np.float64)

    # Identity gate: account for lower-resolution proof downsampling.
    src_blur = cv2.GaussianBlur(src_g, (0, 0), 1.3)
    prf_blur = cv2.GaussianBlur(prf_g, (0, 0), 1.3)
    rgb_diff = np.linalg.norm(src_blur - prf_blur, axis=2)
    if float(rgb_diff.mean()) < 4.5 and float(np.percentile(rgb_diff, 98)) < 14.0:
        return out

    src_lum = 0.299 * src_g[:, :, 0] + 0.587 * src_g[:, :, 1] + 0.114 * src_g[:, :, 2]
    prf_lum = 0.299 * prf_g[:, :, 0] + 0.587 * prf_g[:, :, 1] + 0.114 * prf_g[:, :, 2]
    src_chroma = src_g.max(axis=2) - src_g.min(axis=2)

    # Detect true unpainted source whites and protect them on fresh paper.
    src_white = ((src_lum >= 240.0) & (src_chroma <= 16.0)).astype(np.uint8)
    k3 = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
    k5 = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
    white_guard = cv2.dilate(src_white, k3) > 0


    if float(src_white.mean()) >= 0.01:
        paper_src = np.clip(np.median(src_g[src_white > 0], axis=0), 240.0, 255.0)
    else:
        paper_src = np.array([250.0, 249.0, 246.0], dtype=np.float64)
    prf_light = prf_lum >= np.percentile(prf_lum, 97)
    if float((prf_lum > 238.0).mean()) >= 0.01:
        paper_prf = np.clip(np.median(prf_g[prf_light], axis=0), 240.0, 254.0)
    else:
        paper_prf = PAPER_REF.copy()

    od_src = _rgb_to_od(src_g, paper_src)
    od_exp = _rgb_to_od(prf_g, paper_prf)
    authored_recipes = _build_authored_recipes(out, set(palette))
    candidates: list[tuple[float, int, dict]] = []
    used_ids = {p.get("id") for p in out.get("passages", [])}
    seq = 1

    def next_id(prefix: str) -> str:
        nonlocal seq
        while f"{prefix}_{seq}" in used_ids:
            seq += 1
        pid = f"{prefix}_{seq}"
        used_ids.add(pid)
        seq += 1
        return pid

    # --- Layer 1: Grouped structural washes across fresh-paper stages 2..4 ---
    od_src_s = cv2.GaussianBlur(od_src, (0, 0), 1.3 * scale)
    od_exp_s = cv2.GaussianBlur(od_exp, (0, 0), 1.3 * scale)
    dod_s = od_src_s - od_exp_s
    tonal_def = 0.30 * dod_s[:, :, 0] + 0.59 * dod_s[:, :, 1] + 0.11 * dod_s[:, :, 2]
    chroma_def = dod_s.max(axis=2)
    struct_score = np.where(tonal_def > -0.02, np.maximum(tonal_def, 0.62 * chroma_def), 0.0)
    struct_mask = (~white_guard) & (struct_score > 0.13)

    # Split deficit mask across sharp source edges and 3 tonal tiers so distinct forms do not merge.
    src_gray_s = cv2.GaussianBlur(src_lum.astype(np.float32), (0, 0), 0.9 * scale)
    edge_mag = np.hypot(
        cv2.Sobel(src_gray_s, cv2.CV_32F, 1, 0, ksize=3),
        cv2.Sobel(src_gray_s, cv2.CV_32F, 0, 1, ksize=3),
    )
    strong_edge = edge_mag > 52.0

    wash_groups: dict[tuple, dict] = {}
    tier_specs = (
        ("mid", (struct_score > 0.13) & (struct_score <= 0.38)),
        ("deep", struct_score > 0.38),
    )
    for tier_name, tier_bool in tier_specs:
        tmask = (struct_mask & tier_bool & (~strong_edge)).astype(np.uint8)
        tmask = cv2.morphologyEx(tmask, cv2.MORPH_OPEN, k3)
        tmask = cv2.morphologyEx(tmask, cv2.MORPH_CLOSE, k3)
        n_cc, cc_lbl, cc_stats, _ = cv2.connectedComponentsWithStats(tmask, 8)
        for cid in range(1, n_cc):
            area_mm2 = cc_stats[cid, cv2.CC_STAT_AREA] / (scale * scale)
            if area_mm2 < 24.0:
                continue
            cmask = (cc_lbl == cid).astype(np.uint8)
            dist_in = cv2.distanceTransform(cmask, cv2.DIST_L2, 5)
            minor_mm = float(2.0 * dist_in.max() / scale)
            if minor_mm < 2.2:
                continue

            med_dod = np.median(np.maximum(0.02, dod_s[cmask > 0]), axis=0)
            med_src_od = np.median(od_src_s[cmask > 0], axis=0)
            wash_hue_od = 0.45 * med_dod + 0.55 * med_src_od
            min_d = 0 if tier_name == "mid" else 2
            max_d = 3 if tier_name == "mid" else 4
            paint, applied_od, psig = _mix_paint(med_dod, palette, authored_recipes, min_d, max_d, hue_od=wash_hue_od)
            tier_target_mm = 4.5 if minor_mm < 7.0 else (10.5 if minor_mm < 17.0 else 20.0)
            b_name, b_mm = _pick_brush(brushes, tier_target_mm, min_mm=3.0, max_mm=26.0)

            polys = _mask_to_polygons(
                cmask,
                scale,
                eps_mm=max(1.1, min(2.6, 0.18 * b_mm)),
                min_area_mm2=max(16.0, 0.8 * b_mm),
            )
            if not polys:
                continue

            dil = paint["dilution"]
            if area_mm2 >= 550.0 and dil in ("very pale", "pale"):
                stg, paper_mode, edges_mode, load_mode = 2, "wet", "lost", "flooded"
            elif dil in ("strong", "rich") and area_mm2 < 450.0:
                stg, paper_mode, edges_mode, load_mode = 4, "dry", "lost", "damp"
            else:
                stg, paper_mode, edges_mode, load_mode = 3, "dry", "lost", "loaded"

            gkey = (stg, paper_mode, b_name, psig)
            grp = wash_groups.setdefault(
                gkey,
                {
                    "stage": stg,
                    "paper": paper_mode,
                    "edges": edges_mode,
                    "load": load_mode,
                    "brush": b_name,
                    "brush_mm": b_mm,
                    "paint": paint,
                    "applied_od": applied_od,
                    "mask": np.zeros((gh, gw), dtype=np.uint8),
                    "impact": 0.0,
                },
            )
            for poly in polys:
                cv2.fillPoly(grp["mask"], [np.round(np.array(poly, dtype=np.float64) * scale).astype(np.int32)], 1)
            grp["impact"] += float(area_mm2 * float(struct_score[cmask > 0].mean()))

    for grp in sorted(wash_groups.values(), key=lambda g: g["impact"], reverse=True)[:8]:
        gmask = grp["mask"]
        gmask[white_guard] = 0
        polys = _mask_to_polygons(
            gmask,
            scale,
            eps_mm=max(1.1, min(2.6, 0.18 * grp["brush_mm"])),
            min_area_mm2=max(16.0, 0.8 * grp["brush_mm"]),
        )
        if not polys:
            continue
        area_mm2 = float(gmask.sum()) / (scale * scale)
        est_s = _estimate_wash_strokes(area_mm2, grp["brush_mm"], len(polys))
        passage = {
            "id": next_id(f"s{grp['stage']}_rev_struct"),
            "what": f"Stage {grp['stage']}: recovered source-supported structural mass",
            "stage": grp["stage"],
            "kind": "wash",
            "brush": grp["brush"],
            "paper": grp["paper"],
            "wait": "none",
            "edges": grp["edges"],
            "paint": grp["paint"],
            "handling": {
                "direction": "form",
                "load": grp["load"],
                "speed": "fast" if grp["paper"] == "wet" else "medium",
                "hold": "side",
            },
        }
        if len(polys) == 1:
            passage["region"] = polys[0]
        else:
            passage["regions"] = polys
        candidates.append((grp["impact"] * 1.35, est_s, passage))
        od_exp[gmask > 0] += 0.82 * grp["applied_od"]

    # --- Layer 2: Grouped directional material texture passages (Stage 4) ---
    b_src = src_lum - cv2.GaussianBlur(src_lum, (0, 0), 2.4 * scale)
    b_prf = prf_lum - cv2.GaussianBlur(prf_lum, (0, 0), 2.4 * scale)
    gx = cv2.Sobel(b_src.astype(np.float32), cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(b_src.astype(np.float32), cv2.CV_32F, 0, 1, ksize=3)
    pgx = cv2.Sobel(b_prf.astype(np.float32), cv2.CV_32F, 1, 0, ksize=3)
    pgy = cv2.Sobel(b_prf.astype(np.float32), cv2.CV_32F, 0, 1, ksize=3)

    sig_t = 3.8 * scale
    jxx = cv2.GaussianBlur(gx * gx, (0, 0), sig_t)
    jxy = cv2.GaussianBlur(gx * gy, (0, 0), sig_t)
    jyy = cv2.GaussianBlur(gy * gy, (0, 0), sig_t)
    coh = np.sqrt((jxx - jyy) ** 2 + 4.0 * jxy * jxy) / (jxx + jyy + 1e-4)
    e_src = np.sqrt(jxx + jyy)
    e_prf = np.sqrt(cv2.GaussianBlur(pgx * pgx + pgy * pgy, (0, 0), sig_t))

    # Require oscillatory dark+light striations so isolated step boundaries are never treated as texture.
    k_osc = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (int(4.0 * scale) | 1, int(4.0 * scale) | 1))
    osc = np.minimum(
        cv2.dilate(np.maximum(0.0, b_src).astype(np.float32), k_osc),
        cv2.dilate(np.maximum(0.0, -b_src).astype(np.float32), k_osc),
    )
    tex_def = np.maximum(0.0, e_src - 0.85 * e_prf)
    tex_active = (~white_guard) & (coh > 0.25) & (osc > 5.0) & (tex_def > 8.5)

    # Axial flow angle perpendicular to gradient: theta in [0, pi).
    flow_ang = np.mod(0.5 * np.arctan2(2.0 * jxy, jxx - jyy) + 0.5 * np.pi, np.pi)
    c2 = np.cos(2.0 * flow_ang)
    s2 = np.sin(2.0 * flow_ang)
    n_bins = 4
    ang_bin = np.floor(flow_ang / (np.pi / n_bins)).astype(np.int32) % n_bins

    tex_candidates: list[tuple[float, int, dict]] = []
    for b_idx in range(n_bins):
        bmask = (tex_active & (ang_bin == b_idx) & (~strong_edge)).astype(np.uint8)
        bmask = cv2.morphologyEx(bmask, cv2.MORPH_CLOSE, k5)
        bmask = cv2.morphologyEx(bmask, cv2.MORPH_OPEN, k3)
        n_tc, tc_lbl, tc_stats, _ = cv2.connectedComponentsWithStats(bmask, 8)
        for cid in range(1, n_tc):
            area_mm2 = tc_stats[cid, cv2.CC_STAT_AREA] / (scale * scale)
            if area_mm2 < 95.0:
                continue
            cmask = (tc_lbl == cid).astype(np.uint8)
            dist_in = cv2.distanceTransform(cmask, cv2.DIST_L2, 5)
            minor_mm = float(2.0 * dist_in.max() / scale)
            if minor_mm < 4.5:
                continue

            # Physical striation scale from true finite-difference slope (Sobel 3x3 gain = 8).
            grad_mag = (np.hypot(gx[cmask > 0], gy[cmask > 0]) / 8.0) + 1e-3
            grain_mm = float(np.clip(1.6 * np.median(np.abs(b_src[cmask > 0]) / grad_mag) / scale, 1.2, 7.0))
            b_name, b_mm = _pick_brush(brushes, min(grain_mm, 0.42 * minor_mm), min_mm=1.0, max_mm=7.5)

            polys = _mask_to_polygons(
                cmask,
                scale,
                eps_mm=max(1.3, min(2.8, 0.45 * b_mm + 1.0)),
                min_area_mm2=80.0,
            )
            if not polys:
                continue
            poly = max(polys, key=lambda pl: cv2.contourArea(np.array(pl, dtype=np.float32)))
            pmask = np.zeros((gh, gw), dtype=np.uint8)
            cv2.fillPoly(pmask, [np.round(np.array(poly, dtype=np.float64) * scale).astype(np.int32)], 1)
            if int(pmask.sum()) < int(80.0 * scale * scale):
                continue
            p_area = float(pmask.sum()) / (scale * scale)

            mean_theta = 0.5 * math.atan2(float(s2[pmask > 0].mean()), float(c2[pmask > 0].mean()))
            deg = int(round(math.degrees(mean_theta)))
            if deg > 90:
                deg -= 180
            elif deg < -90:
                deg += 180

            # Sample dark striation grain (25th luminance percentile) inside texture zone.
            zone_lums = src_lum[pmask > 0]
            q25 = float(np.percentile(zone_lums, 25))
            dark_grain = (pmask > 0) & (src_lum <= q25 + 3.0)
            tgt_od = np.median(od_src[dark_grain], axis=0)
            base_od = np.median(od_exp[pmask > 0], axis=0)
            dod_tex = np.maximum(0.35 * tgt_od, tgt_od - 0.55 * base_od)
            paint, _, _ = _mix_paint(dod_tex, palette, authored_recipes, min_dil=1, max_dil=4, hue_od=tgt_od)

            len_mm = round(float(np.clip(3.6 * b_mm, 5.5, 14.0)), 1)
            cnt = int(np.clip(round(0.36 * p_area / max(4.0, b_mm * len_mm)), 12, 48))
            impact = float(p_area * float(tex_def[pmask > 0].mean()) * float(coh[pmask > 0].mean()))

            passage = {
                "id": next_id("s4_rev_tex"),
                "what": "Stage 4: recovered directional material texture group",
                "stage": 4,
                "kind": "strokes",
                "brush": b_name,
                "paper": "dry",
                "wait": "none",
                "edges": "found",
                "region": poly,
                "count": cnt,
                "paint": paint,
                "handling": {
                    "direction": deg,
                    "lengthMm": len_mm,
                    "mark": "taper" if b_mm <= 3.5 else "flying-white",
                    "path": "straight",
                    "load": "dry",
                    "speed": "fast",
                    "hold": "upright",
                    "start": "point",
                },
                "character": {
                    "size": "varied",
                    "spread": "clustered" if float(coh[pmask > 0].mean()) > 0.45 else "scattered",
                    "denser": "middle",
                },
            }
            tex_candidates.append((impact * 0.45, cnt, passage))

    for item in sorted(tex_candidates, key=lambda x: x[0], reverse=True)[:6]:
        candidates.append(item)

    # --- Layer 3: Compact explicit structural paths (Stages 4..5) only where needed ---
    exp_rgb = _od_to_rgb(od_exp, paper_prf)
    exp_lum = 0.299 * exp_rgb[:, :, 0] + 0.587 * exp_rgb[:, :, 1] + 0.114 * exp_rgb[:, :, 2]
    ridge_src = cv2.GaussianBlur(src_lum, (0, 0), 2.8 * scale) - src_lum
    ridge_exp = cv2.GaussianBlur(exp_lum, (0, 0), 2.8 * scale) - exp_lum
    ridge_def = ridge_src - 0.85 * np.maximum(0.0, ridge_exp)
    ridge_raw = ((~white_guard) & (ridge_src > 15.0) & (ridge_def > 11.0) & ((exp_lum - src_lum) > 14.0)).astype(np.uint8)
    ridge_raw = cv2.morphologyEx(ridge_raw, cv2.MORPH_CLOSE, k3)

    dist_r = cv2.distanceTransform(ridge_raw, cv2.DIST_L2, 5)
    n_rc, rc_lbl, rc_stats, _ = cv2.connectedComponentsWithStats(ridge_raw, 8)
    stroke_items: list[tuple[float, int, str, dict, dict]] = []
    for cid in range(1, n_rc):
        area_mm2 = rc_stats[cid, cv2.CC_STAT_AREA] / (scale * scale)
        if area_mm2 < 7.0 or area_mm2 > 650.0:
            continue
        bx, by, bw, bh, _ = rc_stats[cid]
        sub_mask = (rc_lbl[by : by + bh, bx : bx + bw] == cid).astype(np.uint8)
        sub_dist = dist_r[by : by + bh, bx : bx + bw]
        max_rad_mm = float(sub_dist.max() / scale)
        if max_rad_mm > 4.2 or max_rad_mm < 0.35:
            continue

        skel = _thin_binary(sub_mask)
        path_px = _longest_skeleton_path(skel)
        if len(path_px) < int(5.5 * scale):
            continue
        diffs = np.diff(path_px, axis=0)
        arc_mm = float(np.hypot(diffs[:, 0], diffs[:, 1]).sum() / scale)
        med_rad_mm = float(np.median(sub_dist[path_px[:, 1].astype(int), path_px[:, 0].astype(int)]) / scale)
        width_mm = max(0.9, 2.1 * med_rad_mm)
        if arc_mm < 5.5 or arc_mm / width_mm < 2.1:
            continue

        full_xy = path_px + np.array([bx, by], dtype=np.float64)
        sig_p = max(1.0, 0.9 * scale)
        sm_x = gaussian_filter1d(full_xy[:, 0], sig_p, mode="nearest")
        sm_y = gaussian_filter1d(full_xy[:, 1], sig_p, mode="nearest")
        n_ctrl = int(np.clip(round(arc_mm / 6.5) + 1, 3, 7))
        idxs = np.linspace(0, len(sm_x) - 1, n_ctrl).round().astype(int)
        idxs = np.unique(idxs)
        if len(idxs) < 3:
            continue

        b_name, b_mm = _pick_brush(brushes, width_mm, min_mm=1.0, max_mm=7.0)
        pts_out = []
        for k_i, p_i in enumerate(idxs):
            xm = round(float(np.clip(sm_x[p_i] / scale, 0.2, w_mm - 0.2)), 1)
            ym = round(float(np.clip(sm_y[p_i] / scale, 0.2, h_mm - 0.2)), 1)
            if k_i == 0 or k_i == len(idxs) - 1:
                pr = 0.30
            else:
                loc_r = float(sub_dist[int(path_px[p_i, 1]), int(path_px[p_i, 0])] / scale)
                pr = round(float(np.clip(2.0 * loc_r / max(1.0, b_mm), 0.42, 0.90)), 2)
            pts_out.append([xm, ym, pr])

        cmask_y, cmask_x = np.where(sub_mask > 0)
        gy_c, gx_c = cmask_y + by, cmask_x + bx
        q20 = float(np.percentile(src_lum[gy_c, gx_c], 20))
        core_sel = src_lum[gy_c, gx_c] <= q20 + 4.0
        tgt_od = np.median(od_src[gy_c[core_sel], gx_c[core_sel]], axis=0)
        base_od = np.median(od_exp[gy_c, gx_c], axis=0)
        dod_r = np.maximum(0.60 * tgt_od, tgt_od - 0.40 * base_od)
        paint, _, psig = _mix_paint(dod_r, palette, authored_recipes, min_dil=2, max_dil=5, hue_od=tgt_od)
        stg = 5 if paint["dilution"] in ("rich", "dark") or b_mm <= 3.1 else 4
        impact = float(arc_mm * width_mm * float(ridge_def[gy_c, gx_c].mean()))
        stroke_items.append((impact, stg, psig, paint, {"points": pts_out, "brush": b_name}))

    stroke_groups: dict[tuple[int, str], dict] = {}
    for imp, stg, psig, paint, s_obj in sorted(stroke_items, key=lambda x: x[0], reverse=True)[:32]:
        grp = stroke_groups.setdefault(
            (stg, psig),
            {"stage": stg, "paint": paint, "strokes": [], "impact": 0.0},
        )
        grp["strokes"].append(s_obj)
        grp["impact"] += imp

    for grp in sorted(stroke_groups.values(), key=lambda g: g["impact"], reverse=True)[:3]:
        stks = grp["strokes"]
        dom_brush = max({s["brush"] for s in stks}, key=lambda bn: sum(1 for s in stks if s["brush"] == bn))
        passage = {
            "id": next_id(f"s{grp['stage']}_rev_accents"),
            "what": f"Stage {grp['stage']}: compact source-supported structural paths",
            "stage": grp["stage"],
            "kind": "strokes",
            "brush": dom_brush,
            "paper": "dry",
            "wait": "none",
            "edges": "found",
            "paint": grp["paint"],
            "handling": {
                "load": "loaded",
                "speed": "medium" if grp["stage"] == 4 else "slow",
                "hold": "upright",
                "start": "point",
            },
            "strokes": stks,
        }
        candidates.append((grp["impact"] * 1.1, len(stks), passage))

    # --- Budget-disciplined selection and stage-ordered fresh-paper assembly ---
    base_strokes = int((plan or {}).get("summary", {}).get("strokes", 0))
    if base_strokes <= 0:
        base_strokes = sum(
            int(p.get("count", len(p.get("strokes", [])) or 8))
            for p in out.get("passages", [])
        )
    cur_strokes = max(0, base_strokes)
    max_strokes = int((budget or {}).get("maxStrokes") or (budget or {}).get("autoStrokes") or 6000)
    stroke_cap = max(cur_strokes, int(0.92 * max_strokes))
    max_gzip = int((budget or {}).get("maxGzipBytes") or 10**9)

    accepted_by_stage: dict[int, list[dict]] = {1: [], 2: [], 3: [], 4: [], 5: []}
    base_passages = list(out.get("passages", []))

    original_ids = {p.get("id") for p in base_passages}

    def assemble(by_stage: dict[int, list[dict]]) -> list[dict]:
        merged: list[dict] = []
        existing_by_stage: dict[int, list[dict]] = {1: [], 2: [], 3: [], 4: [], 5: []}
        other: list[dict] = []
        for p in base_passages:
            s = int(p.get("stage", 1))
            if s in existing_by_stage:
                existing_by_stage[s].append(p)
            else:
                other.append(p)
        for s in (1, 2, 3, 4, 5):
            merged.extend(existing_by_stage[s])
            merged.extend(by_stage[s])
        merged.extend(other)
        # Maintain all authored waits and joins. Each new group starts after
        # a dry break unless it already follows a new dry mark.
        for i, entry in enumerate(merged):
            if entry.get("id") not in original_ids:
                previous = merged[i-1] if i else {}
                if (previous.get("stage") != entry["stage"] or previous.get("into")
                        or previous.get("paper") in ("wet", "damp")):
                    entry["wait"] = "dry"
        return merged

    for _, est_s, passage in sorted(candidates, key=lambda x: x[0], reverse=True):
        if cur_strokes + est_s > stroke_cap:
            continue
        stg = int(passage["stage"])
        accepted_by_stage[stg].append(passage)
        out["passages"] = assemble(accepted_by_stage)
        if _gzip_size(out) <= max_gzip - 650:
            cur_strokes += est_s
        else:
            accepted_by_stage[stg].pop()

    out["passages"] = assemble(accepted_by_stage)
    while _gzip_size(out) > max_gzip and any(accepted_by_stage.values()):
        for s in (4, 5, 3, 2, 1):
            if accepted_by_stage[s]:
                accepted_by_stage[s].pop()
                break
        out["passages"] = assemble(accepted_by_stage)

    return out
