"""Perceptual CIELAB region segmentation, merging, value nesting, and ramp rendering."""

import heapq
import math
from typing import Any

import cv2
import numpy as np
from scipy import ndimage
from skimage import segmentation

from color import lab_to_rgb

WORK_MAX_SIDE = 1400
DEFAULT_MERGE_DE = 5.0
DEFAULT_BRUSH_MM = 4.0


def _perceptual_edge_step(lab: np.ndarray, px_per_mm: float) -> np.ndarray:
    """Estimate local perceptual step height in CIELAB dE at each pixel.

    Combines fine 1-px finite difference (catches crisp edges on any grid)
    with a small-scale Gaussian derivative (catches soft 1-3 mm wash borders)
    while staying low and uniform across smooth broad gradients.
    """
    # Fine central difference: for a 1-px step of height H, |I[x+1]-I[x-1]| = H.
    gx_f = cv2.Sobel(lab, cv2.CV_32F, 1, 0, ksize=3, scale=0.25, borderType=cv2.BORDER_REPLICATE)
    gy_f = cv2.Sobel(lab, cv2.CV_32F, 0, 1, ksize=3, scale=0.25, borderType=cv2.BORDER_REPLICATE)
    step_fine = np.sqrt(np.sum(gx_f * gx_f + gy_f * gy_f, axis=2))

    # Medium derivative at ~0.55 mm: multiplied by sqrt(2*pi)*sigma recovers step height in dE.
    sigma_m = float(np.clip(0.55 * px_per_mm, 0.9, 4.5))
    lab_m = cv2.GaussianBlur(lab, (0, 0), sigmaX=sigma_m, sigmaY=sigma_m, borderType=cv2.BORDER_REPLICATE)
    gx_m = cv2.Sobel(lab_m, cv2.CV_32F, 1, 0, ksize=3, scale=0.125, borderType=cv2.BORDER_REPLICATE)
    gy_m = cv2.Sobel(lab_m, cv2.CV_32F, 0, 1, ksize=3, scale=0.125, borderType=cv2.BORDER_REPLICATE)
    step_med = np.sqrt(np.sum(gx_m * gx_m + gy_m * gy_m, axis=2)) * (math.sqrt(2.0 * math.pi) * sigma_m)

    return np.maximum(step_fine, step_med).astype(np.float32)


def _initial_watershed(lab_w: np.ndarray, edge_step: np.ndarray, px_per_mm_w: float) -> np.ndarray:
    """Over-segment into edge-hugging catchment basins via marker-controlled watershed."""
    sigma_ws = float(np.clip(0.35 * px_per_mm_w, 0.7, 2.5))
    e_ws = cv2.GaussianBlur(edge_step, (0, 0), sigmaX=sigma_ws, sigmaY=sigma_ws, borderType=cv2.BORDER_REPLICATE)
    # Quantize tiny floating-point noise so uniform gradients remain a single basin.
    e_q = np.rint(e_ws * 10.0) * 0.1

    # Low-gradient plateaus become single connected markers.
    flat_mask = e_q <= 1.2
    markers, n_flat = ndimage.label(flat_mask)
    markers = markers.astype(np.int32)

    # Local minima in higher-gradient areas seed remaining wash pockets.
    r_seed = max(2, int(round(1.1 * px_per_mm_w)))
    foot = 2 * r_seed + 1
    local_min = ndimage.minimum_filter(e_q, size=foot, mode="nearest")
    minima_mask = (e_q <= local_min + 0.15) & (~flat_mask)
    # Avoid placing a new seed right on top of an existing flat basin boundary.
    if n_flat > 0:
        dilated_flat = ndimage.binary_dilation(flat_mask, iterations=1)
        minima_mask &= ~dilated_flat

    extra, n_extra = ndimage.label(minima_mask)
    if n_extra > 0:
        markers[extra > 0] = extra[extra > 0].astype(np.int32) + n_flat

    if n_flat + n_extra <= 1:
        return np.ones(lab_w.shape[:2], dtype=np.int32)

    labels = segmentation.watershed(e_ws, markers, connectivity=1)
    return labels.astype(np.int32)


def _build_rag(labels: np.ndarray, lab_w: np.ndarray, edge_step: np.ndarray):
    """Build compact region stats and 4-connected boundary edge weights in numpy."""
    n_labels = int(labels.max())
    flat_l = labels.ravel()
    area = np.bincount(flat_l, minlength=n_labels + 1).astype(np.int64)
    lab_sum = np.zeros((n_labels + 1, 3), dtype=np.float64)
    for c in range(3):
        lab_sum[:, c] = np.bincount(flat_l, weights=lab_w[:, :, c].ravel(), minlength=n_labels + 1)

    # Horizontal 4-connected transitions
    lh1, lh2 = labels[:, :-1], labels[:, 1:]
    mh = lh1 != lh2
    uh, vh = lh1[mh], lh2[mh]
    dh_lab = np.sqrt(np.sum((lab_w[:, :-1][mh] - lab_w[:, 1:][mh]) ** 2, axis=1))
    dh_step = 0.5 * (edge_step[:, :-1][mh] + edge_step[:, 1:][mh])
    wh = np.maximum(dh_lab, dh_step).astype(np.float64)

    # Vertical 4-connected transitions
    lv1, lv2 = labels[:-1, :], labels[1:, :]
    mv = lv1 != lv2
    uv, vv = lv1[mv], lv2[mv]
    dv_lab = np.sqrt(np.sum((lab_w[:-1, :][mv] - lab_w[1:, :][mv]) ** 2, axis=1))
    dv_step = 0.5 * (edge_step[:-1, :][mv] + edge_step[1:, :][mv])
    wv = np.maximum(dv_lab, dv_step).astype(np.float64)

    u = np.concatenate((uh, uv))
    v = np.concatenate((vh, vv))
    w = np.concatenate((wh, wv))

    edges: dict[int, dict[int, list[float]]] = {i: {} for i in range(1, n_labels + 1) if area[i] > 0}
    if u.size > 0:
        a = np.minimum(u, v).astype(np.int64)
        b = np.maximum(u, v).astype(np.int64)
        stride = np.int64(n_labels + 1)
        keys = a * stride + b
        order = np.argsort(keys, kind="mergesort")
        keys_s = keys[order]
        w_s = w[order]
        uniq_idx = np.flatnonzero(np.concatenate(([True], keys_s[1:] != keys_s[:-1])))
        uniq_keys = keys_s[uniq_idx]
        counts = np.diff(np.append(uniq_idx, keys_s.size))
        w_sums = np.add.reduceat(w_s, uniq_idx)

        us = (uniq_keys // stride).tolist()
        vs = (uniq_keys % stride).tolist()
        for ui, vi, cnt, wsum in zip(us, vs, counts.tolist(), w_sums.tolist()):
            edges[ui][vi] = [float(wsum), int(cnt)]
            edges[vi][ui] = [float(wsum), int(cnt)]

    return area, lab_sum, edges


def _merge_regions(
    labels: np.ndarray,
    lab_w: np.ndarray,
    edge_step: np.ndarray,
    merge_de: float,
    min_area_px: int,
) -> np.ndarray:
    """Hierarchical perceptual RAG merge in CIELAB + minimum area cleanup."""
    area, lab_sum, edges = _build_rag(labels, lab_w, edge_step)
    active = {r for r, a in enumerate(area) if r > 0 and a > 0}
    if len(active) <= 1:
        return np.ones_like(labels, dtype=np.int32)

    parent_uf = list(range(len(area)))

    def find(x: int) -> int:
        while parent_uf[x] != x:
            parent_uf[x] = parent_uf[parent_uf[x]]
            x = parent_uf[x]
        return x

    def mean_de(u: int, v: int) -> float:
        dL = lab_sum[u, 0] / area[u] - lab_sum[v, 0] / area[v]
        da = lab_sum[u, 1] / area[u] - lab_sum[v, 1] / area[v]
        db = lab_sum[u, 2] / area[u] - lab_sum[v, 2] / area[v]
        return math.sqrt(dL * dL + da * da + db * db)

    # Seamless boundary threshold: lets continuous smooth gradients merge into 1 region
    # while preserving delicate pastel transitions (~5-8 dE) between distinct washes.
    seamless_de = min(1.5, merge_de * 0.30)
    soft_border_de = min(2.4, merge_de * 0.48)

    def edge_merge_cost(u: int, v: int) -> float | None:
        dm = mean_de(u, v)
        wsum, cnt = edges[u][v]
        db = wsum / cnt
        if dm < merge_de:
            return dm
        if db < seamless_de:
            return db
        if db < soft_border_de and dm < merge_de * 2.0:
            return db + 0.1 * dm
        return None

    def merge_pair(u: int, v: int) -> int:
        # Deterministically keep the smaller ID as canonical representative.
        if u > v:
            u, v = v, u
        parent_uf[v] = u
        active.discard(v)
        area[u] += area[v]
        lab_sum[u] += lab_sum[v]

        edges[u].pop(v, None)
        v_nbrs = edges.pop(v, {})
        v_nbrs.pop(u, None)
        for nb, (wsum, cnt) in v_nbrs.items():
            edges[nb].pop(v, None)
            if nb in edges[u]:
                edges[u][nb][0] += wsum
                edges[u][nb][1] += cnt
                edges[nb][u][0] += wsum
                edges[nb][u][1] += cnt
            else:
                edges[u][nb] = [wsum, cnt]
                edges[nb][u] = [wsum, cnt]
        return u

    def perceptual_pass():
        heap: list[tuple[float, int, int]] = []
        for u in sorted(active):
            for v in sorted(edges[u]):
                if u < v:
                    c = edge_merge_cost(u, v)
                    if c is not None:
                        heapq.heappush(heap, (c, u, v))

        while heap and len(active) > 1:
            cost, u0, v0 = heapq.heappop(heap)
            u, v = find(u0), find(v0)
            if u == v or u not in active or v not in active or v not in edges[u]:
                continue
            cur_cost = edge_merge_cost(u, v)
            if cur_cost is None:
                continue
            if cur_cost > cost + 1e-6:
                heapq.heappush(heap, (cur_cost, min(u, v), max(u, v)))
                continue
            kept = merge_pair(u, v)
            for nb in sorted(edges[kept]):
                c = edge_merge_cost(kept, nb)
                if c is not None:
                    heapq.heappush(heap, (c, min(kept, nb), max(kept, nb)))

    # Pass 1: perceptual CIELAB merge (dE < merge_de + seamless gradient merge)
    perceptual_pass()

    # Pass 2: minimum region area cleanup (4 mm brush floor)
    if min_area_px > 1 and len(active) > 1:
        small_heap: list[tuple[int, int]] = [
            (int(area[r]), r) for r in sorted(active) if area[r] < min_area_px
        ]
        heapq.heapify(small_heap)
        while small_heap and len(active) > 1:
            a_old, r0 = heapq.heappop(small_heap)
            r = find(r0)
            if r not in active or area[r] >= min_area_px:
                continue
            if int(area[r]) != a_old:
                heapq.heappush(small_heap, (int(area[r]), r))
                continue
            nbrs = edges[r]
            if not nbrs:
                continue
            # Merge into perceptually closest neighbor (tie-break by longest shared border, then ID).
            best_nb = min(
                nbrs.keys(),
                key=lambda nb: (round(mean_de(r, nb), 6), -nbrs[nb][1], nb),
            )
            kept = merge_pair(r, best_nb)
            if area[kept] < min_area_px:
                heapq.heappush(small_heap, (int(area[kept]), kept))

        # Pass 3: sweep any neighbors brought below merge_de by area absorption
        perceptual_pass()

    # Map original labels through union-find and relabel sequentially 1..K.
    lut = np.zeros(len(area), dtype=np.int32)
    rep_to_new: dict[int, int] = {}
    # Order deterministically by descending area, then original representative ID.
    ordered = sorted(active, key=lambda r: (-int(area[r]), r))
    for idx, rep in enumerate(ordered, start=1):
        rep_to_new[rep] = idx
    for old_id in range(1, len(area)):
        if area[old_id] > 0 or parent_uf[old_id] != old_id:
            rep = find(old_id)
            if rep in rep_to_new:
                lut[old_id] = rep_to_new[rep]

    return lut[labels]


def _upsample_labels_edge_aware(
    labels_w: np.ndarray,
    lab_full: np.ndarray,
) -> np.ndarray:
    """Upsample working-grid region labels to full resolution with thin-band Lab snapping."""
    h, w = lab_full.shape[:2]
    hw, ww = labels_w.shape
    if hw == h and ww == w:
        return labels_w.astype(np.uint16, copy=False)

    up = cv2.resize(labels_w.astype(np.int32), (w, h), interpolation=cv2.INTER_NEAREST)
    n_labels = int(up.max())
    if n_labels <= 1:
        return up.astype(np.uint16)

    # Region mean Lab at full resolution for boundary snapping
    flat = up.ravel()
    counts = np.maximum(np.bincount(flat, minlength=n_labels + 1), 1)
    means = np.zeros((n_labels + 1, 3), dtype=np.float32)
    for c in range(3):
        means[:, c] = (
            np.bincount(flat, weights=lab_full[:, :, c].ravel(), minlength=n_labels + 1) / counts
        ).astype(np.float32)

    # Only pixels within ~1 working pixel of a region seam can move.
    rad = max(1, int(math.ceil(max(h / hw, w / ww))))
    k = 2 * rad + 1
    kernel = np.ones((k, k), dtype=np.uint8)
    # dilate/erode work on uint16 in OpenCV
    up16 = up.astype(np.uint16)
    band = cv2.dilate(up16, kernel) != cv2.erode(up16, kernel)
    ys, xs = np.nonzero(band)
    if ys.size == 0:
        return up16

    # Candidate labels from 4 shifted neighbors at distance `rad` + self
    cand_list = [up16[ys, xs]]
    for dy, dx in ((-rad, 0), (rad, 0), (0, -rad), (0, rad)):
        ny = np.clip(ys + dy, 0, h - 1)
        nx = np.clip(xs + dx, 0, w - 1)
        cand_list.append(up16[ny, nx])

    pix_lab = lab_full[ys, xs]  # (M, 3)
    best_lbl = cand_list[0].copy()
    best_dist = np.sum((pix_lab - means[best_lbl]) ** 2, axis=1)
    for cand in cand_list[1:]:
        dist = np.sum((pix_lab - means[cand]) ** 2, axis=1)
        better = dist < best_dist
        best_dist = np.where(better, dist, best_dist)
        best_lbl = np.where(better, cand, best_lbl)

    out = up16.copy()
    out[ys, xs] = best_lbl
    # Light 3x3 median removes single-pixel salt-and-pepper specks along snapped seams.
    out = ndimage.median_filter(out, size=3, mode="nearest").astype(np.uint16)
    return out


def encode_rle(labels: np.ndarray) -> dict[str, Any]:
    """Compact row-major RLE encoding of a 2D uint16 label map."""
    flat = np.ascontiguousarray(labels, dtype=np.uint16).ravel()
    if flat.size == 0:
        return {"format": "row-major-pairs", "ids": [], "counts": []}
    changes = np.flatnonzero(flat[1:] != flat[:-1]) + 1
    starts = np.concatenate(([0], changes))
    ends = np.concatenate((changes, [flat.size]))
    return {
        "format": "row-major-pairs",
        "ids": flat[starts].tolist(),
        "counts": (ends - starts).tolist(),
    }


def decode_rle(rle: dict[str, Any], height: int, width: int) -> np.ndarray:
    """Decode row-major RLE back into a (height, width) uint16 array."""
    ids = np.asarray(rle["ids"], dtype=np.uint16)
    counts = np.asarray(rle["counts"], dtype=np.int64)
    flat = np.repeat(ids, counts)
    return flat.reshape((height, width))


def _compute_region_metadata(
    labels: np.ndarray,
    lab_raw: np.ndarray,
    px_per_mm: float,
) -> tuple[np.ndarray, list[dict[str, Any]]]:
    """Relabel densely 1..K and compute meanLab, area, bbox, neighbors, and value-nested parent."""
    h, w = labels.shape
    uniq = np.unique(labels)
    uniq = uniq[uniq > 0]
    # Re-index densely 1..K sorted by descending area then old id for determinism.
    counts_raw = np.bincount(labels.ravel(), minlength=int(uniq.max()) + 1)
    ordered = sorted(uniq.tolist(), key=lambda rid: (-int(counts_raw[rid]), rid))
    remap = np.zeros(int(uniq.max()) + 1, dtype=np.uint16)
    for new_id, old_id in enumerate(ordered, start=1):
        remap[old_id] = new_id
    labels = remap[labels]
    k = len(ordered)

    flat = labels.ravel()
    areas = np.bincount(flat, minlength=k + 1).astype(np.int64)
    mean_lab = np.zeros((k + 1, 3), dtype=np.float64)
    for c in range(3):
        mean_lab[1:, c] = (
            np.bincount(flat, weights=lab_raw[:, :, c].ravel(), minlength=k + 1)[1:]
            / np.maximum(areas[1:], 1)
        )

    mean_rgb = lab_to_rgb(mean_lab[1:].astype(np.float32).reshape(k, 1, 3)).reshape(k, 3)

    # Bounding boxes via scipy.ndimage.find_objects (C speed, exact)
    slices = ndimage.find_objects(labels, max_label=k)

    # 4-connected neighbor shared-border lengths
    lh1, lh2 = labels[:, :-1], labels[:, 1:]
    mh = lh1 != lh2
    lv1, lv2 = labels[:-1, :], labels[1:, :]
    mv = lv1 != lv2
    u = np.concatenate((lh1[mh], lv1[mv])).astype(np.int64)
    v = np.concatenate((lh2[mh], lv2[mv])).astype(np.int64)

    nbr_perim: dict[int, dict[int, int]] = {i: {} for i in range(1, k + 1)}
    if u.size > 0:
        a = np.minimum(u, v)
        b = np.maximum(u, v)
        stride = np.int64(k + 1)
        keys = a * stride + b
        uniq_keys, cnts = np.unique(keys, return_counts=True)
        for key, cnt in zip(uniq_keys.tolist(), cnts.tolist()):
            ui, vi = divmod(key, k + 1)
            nbr_perim[ui][vi] = cnt
            nbr_perim[vi][ui] = cnt

    # Frame border contact per region
    frame_pixels = np.concatenate((labels[0, :], labels[-1, :], labels[:, 0], labels[:, -1]))
    frame_perim = np.bincount(frame_pixels, minlength=k + 1)

    # Wash-within-wash nesting by value: a darker wash nested inside a strictly lighter wash.
    parents: dict[int, int | None] = {}
    for rid in range(1, k + 1):
        nbrs = nbr_perim[rid]
        if not nbrs:
            parents[rid] = None
            continue
        all_nbr_p = sum(nbrs.values())
        tot_p = all_nbr_p + int(frame_perim[rid])
        if tot_p == 0:
            parents[rid] = None
            continue

        r_L = float(mean_lab[rid, 0])
        lighter = [n for n in nbrs if float(mean_lab[n, 0]) > r_L + 1.0]
        if not lighter:
            parents[rid] = None
            continue

        lighter_p = sum(nbrs[n] for n in lighter)
        frame_frac = float(frame_perim[rid]) / tot_p

        if lighter_p / tot_p >= 0.50:
            pool = lighter
        elif frame_frac < 0.40 and all_nbr_p > 0 and (lighter_p / all_nbr_p) >= 0.60:
            larger_lighter = [n for n in lighter if areas[n] > areas[rid]]
            pool = larger_lighter if larger_lighter else []
        else:
            pool = []

        if not pool:
            parents[rid] = None
        else:
            parents[rid] = max(
                pool,
                key=lambda n: (nbrs[n], int(areas[n]), round(float(mean_lab[n, 0]), 4), -n),
            )

    # Compute nesting depth (guaranteed acyclic because L* strictly increases toward parent).
    depths: dict[int, int] = {}
    for rid in range(1, k + 1):
        d = 0
        cur = parents[rid]
        while cur is not None:
            d += 1
            cur = parents[cur]
        depths[rid] = d

    px2_to_mm2 = 1.0 / (px_per_mm * px_per_mm)
    regions_list: list[dict[str, Any]] = []
    for rid in range(1, k + 1):
        sl = slices[rid - 1]
        if sl is None:
            bbox = [0, 0, 0, 0]
        else:
            y_sl, x_sl = sl
            bbox = [int(x_sl.start), int(y_sl.start), int(x_sl.stop), int(y_sl.stop)]
        regions_list.append(
            {
                "id": rid,
                "meanLab": [round(float(mean_lab[rid, c]), 3) for c in range(3)],
                "meanRgb": [int(mean_rgb[rid - 1, c]) for c in range(3)],
                "areaPx": int(areas[rid]),
                "areaMm2": round(float(areas[rid]) * px2_to_mm2, 2),
                "bbox": bbox,
                "parent": parents[rid],
                "depth": depths[rid],
                "neighbors": sorted(nbr_perim[rid].keys()),
            }
        )

    return labels, regions_list


def render_simplified_ramps(
    labels: np.ndarray,
    lab_smooth: np.ndarray,
    regions: list[dict[str, Any]],
    px_per_mm: float,
) -> np.ndarray:
    """Render each region as a flat-ish wash with gentle continuous ramps (no posterised bands).

    Each region fits a regularized 2D linear ramp (exact on linear gradients, flat on
    flat washes), plus for broad regions a heavily smoothed masked residual so curved
    gradients (skies, halos, atmospheric washes) flow naturally without brush grain.
    Processes large bboxes in horizontal strips to keep peak RAM low on 4096 px studies.
    """
    out_lab = np.empty_like(lab_smooth, dtype=np.float32)
    strip_h = 256

    for reg in regions:
        rid = reg["id"]
        x0, y0, x1, y1 = reg["bbox"]
        bh, bw = y1 - y0, x1 - x0
        if bw <= 0 or bh <= 0:
            continue

        n_pix = int(reg["areaPx"])
        if n_pix == 0:
            continue

        if n_pix < 16:
            mask = labels[y0:y1, x0:x1] == rid
            out_lab[y0:y1, x0:x1][mask] = lab_smooth[y0:y1, x0:x1][mask].mean(axis=0)
            continue

        half_w = max(bw * 0.5, 1.0)
        half_h = max(bh * 0.5, 1.0)
        cx = (bw - 1) * 0.5
        cy = (bh - 1) * 0.5

        # Pass 1: accumulate 3x3 normal equations and robust [p1, p99] samples strip-by-strip.
        step = max(1, n_pix // 120_000)
        n_s = 0.0
        sx = sy = sxx = sxy = syy = 0.0
        aty = np.zeros((3, 3), dtype=np.float64)
        sample_chunks: list[np.ndarray] = []

        for ys in range(0, bh, strip_h):
            ye = min(bh, ys + strip_h)
            smask = labels[y0 + ys : y0 + ye, x0:x1] == rid
            ly, lx = np.nonzero(smask)
            if ly.size == 0:
                continue
            vals = lab_smooth[y0 + ys : y0 + ye, x0:x1][ly, lx]
            lx_s = lx[::step]
            ly_s = ly[::step] + ys
            vs = vals[::step]
            sample_chunks.append(vs)

            xn = (lx_s.astype(np.float64) - cx) / half_w
            yn = (ly_s.astype(np.float64) - cy) / half_h
            v64 = vs.astype(np.float64)
            n_s += float(xn.size)
            sx += float(xn.sum())
            sy += float(yn.sum())
            sxx += float(np.dot(xn, xn))
            sxy += float(np.dot(xn, yn))
            syy += float(np.dot(yn, yn))
            aty[0] += v64.sum(axis=0)
            aty[1] += xn @ v64
            aty[2] += yn @ v64

        if n_s <= 0.0:
            continue

        reg_slope = max(1e-3 * n_s, 1.0)
        ata = np.array(
            [
                [n_s, sx, sy],
                [sx, sxx + reg_slope, sxy],
                [sy, sxy, syy + reg_slope],
            ],
            dtype=np.float64,
        )
        coef = np.linalg.solve(ata, aty).astype(np.float32)  # (3, 3)

        samples = np.concatenate(sample_chunks, axis=0) if len(sample_chunks) > 1 else sample_chunks[0]
        lo = np.percentile(samples, 1, axis=0).astype(np.float32)
        hi = np.percentile(samples, 99, axis=0).astype(np.float32)
        del sample_chunks, samples

        # Pass 2 (broad regions only): build low-res normalized-convolution residual field.
        r_norm = None
        sw = sh = 0
        if reg["areaMm2"] >= 60.0 and min(bh, bw) >= 12:
            target_scale = min(1.0, 1.2 / max(px_per_mm, 1e-3))
            if target_scale < 0.85 and max(bh, bw) > 96:
                sw = max(16, int(round(bw * target_scale)))
                sh = max(16, int(round(bh * target_scale)))
            else:
                sw, sh = bw, bh

            r_small = np.zeros((sh, sw, 3), dtype=np.float32)
            m_small = np.zeros((sh, sw), dtype=np.float32)
            inv_hw = np.float32(1.0 / half_w)
            inv_hh = np.float32(1.0 / half_h)

            for ys in range(0, bh, strip_h):
                ye = min(bh, ys + strip_h)
                smask = labels[y0 + ys : y0 + ye, x0:x1] == rid
                ly, lx = np.nonzero(smask)
                if ly.size == 0:
                    continue
                vals = lab_smooth[y0 + ys : y0 + ye, x0:x1][ly, lx]
                gy = (ly + ys).astype(np.float32)
                xn = (lx.astype(np.float32) - np.float32(cx)) * inv_hw
                yn = (gy - np.float32(cy)) * inv_hh
                pred = coef[0][None, :] + xn[:, None] * coef[1][None, :] + yn[:, None] * coef[2][None, :]
                res_vals = vals - pred
                if sw == bw and sh == bh:
                    r_small[ly + ys, lx] = res_vals
                    m_small[ly + ys, lx] = 1.0
                else:
                    sy_i = np.minimum(((ly + ys).astype(np.int64) * sh) // bh, sh - 1)
                    sx_i = np.minimum((lx.astype(np.int64) * sw) // bw, sw - 1)
                    flat_s = sy_i * sw + sx_i
                    m_small += np.bincount(flat_s, minlength=sh * sw).astype(np.float32).reshape(sh, sw)
                    for c in range(3):
                        r_small[:, :, c] += np.bincount(flat_s, weights=res_vals[:, c], minlength=sh * sw).reshape(sh, sw)

            sigma_s = max(2.5, 9.0 * px_per_mm * (sw / float(bw)))
            r_blur = cv2.GaussianBlur(r_small, (0, 0), sigmaX=sigma_s, sigmaY=sigma_s, borderType=cv2.BORDER_REPLICATE)
            m_blur = cv2.GaussianBlur(m_small, (0, 0), sigmaX=sigma_s, sigmaY=sigma_s, borderType=cv2.BORDER_REPLICATE)
            r_norm = (r_blur / np.maximum(m_blur[:, :, None], np.float32(1e-4))).astype(np.float32)
            del r_small, m_small, r_blur, m_blur

        # Pass 3: render final smooth ramp into out_lab strip-by-strip.
        inv_hw = np.float32(1.0 / half_w)
        inv_hh = np.float32(1.0 / half_h)
        for ys in range(0, bh, strip_h):
            ye = min(bh, ys + strip_h)
            smask = labels[y0 + ys : y0 + ye, x0:x1] == rid
            ly, lx = np.nonzero(smask)
            if ly.size == 0:
                continue
            gy = (ly + ys).astype(np.float32)
            xn = (lx.astype(np.float32) - np.float32(cx)) * inv_hw
            yn = (gy - np.float32(cy)) * inv_hh
            pred = coef[0][None, :] + xn[:, None] * coef[1][None, :] + yn[:, None] * coef[2][None, :]

            if r_norm is not None:
                if sw == bw and sh == bh:
                    pred += np.float32(0.85) * r_norm[ly + ys, lx]
                else:
                    fx = np.clip((lx.astype(np.float32) + np.float32(0.5)) * np.float32(sw / float(bw)) - np.float32(0.5), 0.0, float(sw - 1))
                    fy = np.clip((gy + np.float32(0.5)) * np.float32(sh / float(bh)) - np.float32(0.5), 0.0, float(sh - 1))
                    x0i = np.floor(fx).astype(np.int32)
                    y0i = np.floor(fy).astype(np.int32)
                    x1i = np.minimum(x0i + 1, sw - 1)
                    y1i = np.minimum(y0i + 1, sh - 1)
                    wx = (fx - x0i)[:, None]
                    wy = (fy - y0i)[:, None]
                    r_pix = (
                        (np.float32(1.0) - wy) * ((np.float32(1.0) - wx) * r_norm[y0i, x0i] + wx * r_norm[y0i, x1i])
                        + wy * ((np.float32(1.0) - wx) * r_norm[y1i, x0i] + wx * r_norm[y1i, x1i])
                    )
                    pred += np.float32(0.85) * r_pix

            np.clip(pred, lo, hi, out=pred)
            out_lab[y0 + ys : y0 + ye, x0:x1][ly, lx] = pred

    return lab_to_rgb(out_lab)


def _enforce_fullres_invariants(
    labels: np.ndarray,
    lab_raw: np.ndarray,
    merge_de: float,
    min_area_px: int,
) -> np.ndarray:
    """Enforce exact full-resolution min_area_px and mean-Lab merge_de invariants after upsampling."""
    n_labels = int(labels.max())
    if n_labels <= 1:
        return labels

    flat = labels.ravel()
    area = np.bincount(flat, minlength=n_labels + 1).astype(np.int64)
    lab_sum = np.zeros((n_labels + 1, 3), dtype=np.float64)
    for c in range(3):
        lab_sum[:, c] = np.bincount(flat, weights=lab_raw[:, :, c].ravel(), minlength=n_labels + 1)

    lh1, lh2 = labels[:, :-1], labels[:, 1:]
    mh = lh1 != lh2
    lv1, lv2 = labels[:-1, :], labels[1:, :]
    mv = lv1 != lv2
    u = np.concatenate((lh1[mh], lv1[mv])).astype(np.int64)
    v = np.concatenate((lh2[mh], lv2[mv])).astype(np.int64)

    nbrs: dict[int, dict[int, int]] = {i: {} for i in range(1, n_labels + 1) if area[i] > 0}
    if u.size > 0:
        a = np.minimum(u, v)
        b = np.maximum(u, v)
        stride = np.int64(n_labels + 1)
        uniq_keys, cnts = np.unique(a * stride + b, return_counts=True)
        for key, cnt in zip(uniq_keys.tolist(), cnts.tolist()):
            ui, vi = divmod(key, n_labels + 1)
            nbrs[ui][vi] = cnt
            nbrs[vi][ui] = cnt

    active = set(nbrs.keys())
    parent_uf = list(range(n_labels + 1))

    def find(x: int) -> int:
        while parent_uf[x] != x:
            parent_uf[x] = parent_uf[parent_uf[x]]
            x = parent_uf[x]
        return x

    def mean_de(r1: int, r2: int) -> float:
        dL = lab_sum[r1, 0] / area[r1] - lab_sum[r2, 0] / area[r2]
        da = lab_sum[r1, 1] / area[r1] - lab_sum[r2, 1] / area[r2]
        db = lab_sum[r1, 2] / area[r1] - lab_sum[r2, 2] / area[r2]
        return math.sqrt(dL * dL + da * da + db * db)

    def merge_pair(r1: int, r2: int) -> int:
        if r1 > r2:
            r1, r2 = r2, r1
        parent_uf[r2] = r1
        active.discard(r2)
        area[r1] += area[r2]
        lab_sum[r1] += lab_sum[r2]
        nbrs[r1].pop(r2, None)
        r2_nbrs = nbrs.pop(r2, {})
        r2_nbrs.pop(r1, None)
        for nb, cnt in r2_nbrs.items():
            nbrs[nb].pop(r2, None)
            nbrs[r1][nb] = nbrs[r1].get(nb, 0) + cnt
            nbrs[nb][r1] = nbrs[nb].get(r1, 0) + cnt
        return r1

    changed = False

    # 1. Absorb any region that dipped below min_area_px during edge-aware upsampling.
    while len(active) > 1:
        small = [r for r in active if area[r] < min_area_px and nbrs[r]]
        if not small:
            break
        r = min(small, key=lambda x: (int(area[x]), x))
        best_nb = min(nbrs[r].keys(), key=lambda nb: (round(mean_de(r, nb), 6), -nbrs[r][nb], nb))
        merge_pair(r, best_nb)
        changed = True

    # 2. Merge any adjacent pair whose full-res raw mean Lab distance is below merge_de.
    heap: list[tuple[float, int, int]] = []
    for r1 in sorted(active):
        for r2 in sorted(nbrs[r1]):
            if r1 < r2:
                dm = mean_de(r1, r2)
                if dm < merge_de:
                    heapq.heappush(heap, (dm, r1, r2))
    while heap and len(active) > 1:
        cost, r1_0, r2_0 = heapq.heappop(heap)
        r1, r2 = find(r1_0), find(r2_0)
        if r1 == r2 or r1 not in active or r2 not in active or r2 not in nbrs[r1]:
            continue
        dm = mean_de(r1, r2)
        if dm >= merge_de:
            continue
        if dm > cost + 1e-6:
            heapq.heappush(heap, (dm, min(r1, r2), max(r1, r2)))
            continue
        kept = merge_pair(r1, r2)
        changed = True
        for nb in sorted(nbrs[kept]):
            d_nb = mean_de(kept, nb)
            if d_nb < merge_de:
                heapq.heappush(heap, (d_nb, min(kept, nb), max(kept, nb)))

    if not changed:
        return labels

    lut = np.zeros(n_labels + 1, dtype=np.uint16)
    for old_id in range(1, n_labels + 1):
        lut[old_id] = find(old_id)
    return lut[labels]


def segment_study(
    lab_raw: np.ndarray,
    lab_smooth: np.ndarray,
    sheet_width_mm: float,
    merge_de: float = DEFAULT_MERGE_DE,
    brush_mm: float = DEFAULT_BRUSH_MM,
) -> dict[str, Any]:
    """Run perceptual CIELAB segmentation, merging, nesting, and ramp rendering."""
    h, w, _ = lab_raw.shape
    px_per_mm = w / float(sheet_width_mm)
    min_area_mm2 = math.pi * (brush_mm * 0.5) ** 2

    # Downsample to working grid when very large (keeps 4096 px under 60 s and <4 GB RAM).
    long_side = max(h, w)
    if long_side > WORK_MAX_SIDE:
        scale = WORK_MAX_SIDE / float(long_side)
        ww = max(1, int(round(w * scale)))
        hw = max(1, int(round(h * scale)))
        lab_w = cv2.resize(lab_smooth, (ww, hw), interpolation=cv2.INTER_AREA)
    else:
        hw, ww = h, w
        lab_w = lab_smooth

    px_per_mm_w = ww / float(sheet_width_mm)
    min_area_px_w = max(1, int(round(min_area_mm2 * px_per_mm_w * px_per_mm_w)))
    min_area_px_full = max(1, int(round(min_area_mm2 * px_per_mm * px_per_mm)))

    edge_step = _perceptual_edge_step(lab_w, px_per_mm_w)
    ws_labels = _initial_watershed(lab_w, edge_step, px_per_mm_w)
    merged_w = _merge_regions(ws_labels, lab_w, edge_step, merge_de=merge_de, min_area_px=min_area_px_w)

    labels_full = _upsample_labels_edge_aware(merged_w, lab_smooth)
    labels_full = _enforce_fullres_invariants(labels_full, lab_raw, merge_de=merge_de, min_area_px=min_area_px_full)
    labels_full, regions = _compute_region_metadata(labels_full, lab_raw, px_per_mm)
    simplified_rgb = render_simplified_ramps(labels_full, lab_smooth, regions, px_per_mm)

    return {
        "labels": labels_full,
        "regions": regions,
        "simplified_rgb": simplified_rgb,
        "px_per_mm": px_per_mm,
        "min_area_px": min_area_px_full,
        "min_area_mm2": min_area_mm2,
    }
