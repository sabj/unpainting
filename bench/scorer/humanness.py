#!/usr/bin/env python3
"""Strict humanness score for watercolor painting films.

Combines two halves (scaled so 100 is an average real painter and 0 is an average fake)
plus a third stroke-order check when value-commands.jsonl is present:
  - measured half: 8 measurements of the 11-frame progress strip turned into one ruler score
  - judged half: vision judges shown six private example strips from UNPAINT_HUMAN_EXAMPLES first
  - stroke order: bench/guard/command-humanity.mjs scaleOrderCorr > -0.15 with >= 40 passages

Pure scoring functions use the standard library only; strip generation and image measurements
require Pillow, NumPy and SciPy (bench/scorer/requirements.txt).
"""
import argparse
import base64
import io
import json
import math
import os
import re
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

import judge  # noqa: E402
import readings as R  # noqa: E402

COEFF_PATH = os.path.join(HERE, "humanness.json")
COMMAND_HUMANITY = os.path.join(REPO, "bench", "guard", "command-humanity.mjs")
EXAMPLES_ENV = "UNPAINT_HUMAN_EXAMPLES"
DEFAULT_PANEL = "process3"

STRIP_FRAMES = 11
STRIP_COLS = 4
STRIP_LONG_PX = 512
CLOSEUP_CROP_PX = 448
CLOSEUP_STEPS = ((0, 1), (3, 4), (6, 7), (9, 10))

MEASURE_KEYS = (
    "flicker",
    "layered",
    "repainted",
    "unfinished_at_first",
    "connected",
    "stroke_like",
    "local",
    "broad_to_fine",
    "fine_late",
)
SOLO_KEYS = ("order", "marks", "building", "control", "person")

# Six example slots in prompt order. Labels describe only film kind, never private source painters.
EXAMPLE_SPECS = (
    ("01-real", "REAL PAINTER"),
    ("02-light-reveal", "FAKE: the finished picture uncovered from light to dark"),
    ("03-real", "REAL PAINTER"),
    ("04-shuffled", "FAKE: a real painting with its steps put in a scrambled order"),
    ("05-real", "REAL PAINTER"),
    ("06-trace-reveal", "FAKE: a traced drawing, then uncovered"),
)

HEAD_INTRO = (
    "You will see how watercolor paintings were made, each as 11 frames in time order. "
    "Some were painted by a person, some are fakes. First, six examples with the answer. "
    "Notice what real painters actually do: many orders and styles, layers going over earlier paint, "
    "areas finished one at a time, some with a drawing and some without."
)

TAIL_PROMPT = (
    "Now the unknown one: its 11 frames, then four full-size close-ups before and after. "
    "It is a painting made by strokes in a simulator, a filmed painter, or a fake, so ignore paper, "
    "light and how good or finished the picture is. Compare how it was built with the real painters "
    "in the examples: does each step make sense on top of the last, does later paint develop what is "
    "there, do the marks look like brush strokes?\n"
    "Use the whole range from 0 to 100 and avoid round numbers. Reply with one flat JSON object and "
    "nothing else, with no quotation marks inside the text:\n"
    '{"stages":"two sentences on how it was built","brush":"one sentence","order":n,"marks":n,'
    '"building":n,"control":n,"person":n}\n'
    "where person is how much its making resembles the real painters in the examples."
)

_COEFF_CACHE = None


def load_coefficients(path=COEFF_PATH):
    """Load the humanness ruler, judge scaling and penalty coefficients from JSON."""
    global _COEFF_CACHE
    if path == COEFF_PATH and _COEFF_CACHE is not None:
        return _COEFF_CACHE
    with open(path) as fh:
        data = json.load(fh)
    if path == COEFF_PATH:
        _COEFF_CACHE = data
    return data


# ---------------------------------------------------------------- views (ported from process2.py)


def _font(size=22):
    from PIL import ImageFont

    try:
        return ImageFont.load_default(size=size)
    except TypeError:
        return ImageFont.load_default()


def _load_rgb(path):
    from PIL import Image

    with Image.open(path) as im:
        if im.mode in ("RGBA", "LA", "P"):
            im = im.convert("RGBA")
            bg = Image.new("RGBA", im.size, (255, 255, 255, 255))
            im = Image.alpha_composite(bg, im)
        return im.convert("RGB")


def resolve_painting(target):
    """Resolve a painting file or run/plate folder to the finished painting path."""
    full = os.path.abspath(target)
    if os.path.isfile(full):
        return full
    if os.path.isdir(full):
        for rel in ("plate/painting.png", "painting.png", "plate/painting.jpg", "painting.jpg"):
            cand = os.path.join(full, rel)
            if os.path.isfile(cand):
                return cand
        raise R.Refusal(f"{full} holds no painting (plate/painting.png or painting.png)")
    raise R.Refusal(f"{target} does not exist")


def _select_moments(shown):
    """Turn readings.frames_for() output into STRIP_FRAMES (11) frame paths."""
    snaps = list(shown["snapshots"])
    drawing = shown.get("drawing")
    if drawing is None:
        if len(snaps) != STRIP_FRAMES:
            raise R.Refusal(f"expected {STRIP_FRAMES} snapshots from frames_for, got {len(snaps)}")
        return [f for f, _ in snaps]
    seq = [drawing] + snaps
    if len(seq) != STRIP_FRAMES + 1:
        raise R.Refusal(f"expected {STRIP_FRAMES + 1} frames with drawing, got {len(seq)}")
    drop = min(range(1, len(seq) - 1), key=lambda k: (seq[k + 1][1] - seq[k - 1][1], k))
    kept = [item for i, item in enumerate(seq) if i != drop]
    return [f for f, _ in kept]


def _render_strip_from_images(images, out_path, long_px=STRIP_LONG_PX, cols=STRIP_COLS):
    """Render 11 RGB PIL images numbered 1 to 11 in a 4x3 grid (12 px gaps, 32 px headers)."""
    from PIL import Image, ImageDraw

    if len(images) != STRIP_FRAMES:
        raise ValueError(f"strip needs {STRIP_FRAMES} moments, got {len(images)}")
    thumbs = []
    for src_im in images:
        w, h = src_im.size
        scale = long_px / max(w, h)
        if scale < 1.0:
            im = src_im.resize((max(1, round(w * scale)), max(1, round(h * scale))), Image.LANCZOS)
        else:
            im = src_im
        thumbs.append(im)
    cw = max(im.size[0] for im in thumbs)
    ch = max(im.size[1] for im in thumbs)
    hdr = 32
    pad = 12
    rows = (len(thumbs) + cols - 1) // cols
    W = cols * (cw + pad) + pad
    H = rows * (ch + hdr + pad) + pad
    sheet = Image.new("RGB", (W, H), (224, 222, 217))
    draw = ImageDraw.Draw(sheet)
    font = _font(22)
    for idx, im in enumerate(thumbs):
        r, c = divmod(idx, cols)
        x = pad + c * (cw + pad)
        y = pad + r * (ch + hdr + pad)
        draw.text((x + 4, y + 4), str(idx + 1), fill=(30, 30, 30), font=font)
        ox = x + (cw - im.size[0]) // 2
        oy = y + hdr + (ch - im.size[1]) // 2
        draw.rectangle((ox - 1, oy - 1, ox + im.size[0], oy + im.size[1]), outline=(170, 168, 163))
        sheet.paste(im, (ox, oy))
    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    sheet.save(out_path, format="JPEG", quality=92)
    return sheet.size


def _most_changed_box(before_im, after_im, crop_px=CLOSEUP_CROP_PX):
    """Find the (x0, y0, x1, y1) window of size <= crop_px that changed most between two images."""
    import numpy as np
    from PIL import Image

    w, h = before_im.size
    if after_im.size != (w, h):
        after_im = after_im.resize((w, h), Image.LANCZOS)
    cw, ch = min(crop_px, w), min(crop_px, h)
    a = np.asarray(after_im, dtype=np.float32)
    b = np.asarray(before_im, dtype=np.float32)
    diff = np.abs(a - b).mean(axis=2)
    ii = np.zeros((h + 1, w + 1), dtype=np.float64)
    np.cumsum(diff, axis=0, out=ii[1:, 1:])
    np.cumsum(ii[1:, 1:], axis=1, out=ii[1:, 1:])
    rh = h + 1 - ch
    rw = w + 1 - cw
    win = ii[ch:, cw:] - ii[:rh, cw:] - ii[ch:, :rw] + ii[:rh, :rw]
    peak = float(win.max()) if win.size else 0.0
    if peak <= 1e-6:
        x0 = (w - cw) // 2
        y0 = (h - ch) // 2
        return (x0, y0, x0 + cw, y0 + ch), 0.0
    vh, vw = win.shape
    ys = np.linspace(-1.0, 1.0, vh, dtype=np.float64)[:, None] if vh > 1 else np.zeros((1, 1))
    xs = np.linspace(-1.0, 1.0, vw, dtype=np.float64)[None, :] if vw > 1 else np.zeros((1, 1))
    prior = 1.0 - 0.01 * (xs * xs + ys * ys)
    flat_idx = int(np.argmax(win * prior))
    y0, x0 = divmod(flat_idx, vw)
    mean_diff = float(win[y0, x0]) / float(cw * ch)
    return (int(x0), int(y0), int(x0 + cw), int(y0 + ch)), mean_diff


def _render_closeups_from_images(images_by_idx, out_path, crop_px=CLOSEUP_CROP_PX, steps=CLOSEUP_STEPS):
    """Render four full-resolution before/after close-up pairs stacked in 4 rows x 2 columns."""
    from PIL import Image, ImageDraw

    pairs_crops = []
    boxes_meta = []
    for prev_i, cur_i in steps:
        before_im = images_by_idx[prev_i]
        after_im = images_by_idx[cur_i]
        if after_im.size != before_im.size:
            after_im = after_im.resize(before_im.size, Image.LANCZOS)
        box, mean_diff = _most_changed_box(before_im, after_im, crop_px=crop_px)
        bc = before_im.crop(box)
        ac = after_im.crop(box)
        pairs_crops.append((prev_i + 1, cur_i + 1, bc, ac))
        boxes_meta.append({
            "from": prev_i + 1,
            "to": cur_i + 1,
            "box": list(box),
            "size": list(bc.size),
            "meanDiff": round(mean_diff, 3),
        })
    cw = max(bc.size[0] for _, _, bc, _ in pairs_crops)
    ch = max(bc.size[1] for _, _, bc, _ in pairs_crops)
    hdr = 30
    pad = 16
    mid_gap = 12
    row_gap = 18
    W = pad * 2 + cw * 2 + mid_gap
    H = pad * 2 + len(pairs_crops) * (hdr + ch) + (len(pairs_crops) - 1) * row_gap
    sheet = Image.new("RGB", (W, H), (224, 222, 217))
    draw = ImageDraw.Draw(sheet)
    font = _font(20)
    for row_i, (a_num, b_num, bc, ac) in enumerate(pairs_crops):
        y = pad + row_i * (hdr + ch + row_gap)
        x_left = pad
        x_right = pad + cw + mid_gap
        draw.text((x_left + 4, y + 4), f"{a_num} -> {b_num}: before", fill=(30, 30, 30), font=font)
        draw.text((x_right + 4, y + 4), f"{a_num} -> {b_num}: after", fill=(30, 30, 30), font=font)
        for x, crop in ((x_left, bc), (x_right, ac)):
            ox = x + (cw - crop.size[0]) // 2
            oy = y + hdr + (ch - crop.size[1]) // 2
            draw.rectangle((ox - 1, oy - 1, ox + crop.size[0], oy + crop.size[1]), outline=(170, 168, 163))
            sheet.paste(crop, (ox, oy))
    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    sheet.save(out_path, format="JPEG", quality=94)
    return sheet.size, boxes_meta


def views(painting, out_dir=None, *, strip_px=STRIP_LONG_PX, crop_px=CLOSEUP_CROP_PX, measure=None):
    """Build an 11-frame strip and 4-moment full-size close-ups from a painting file or folder."""
    from PIL import Image

    painting_path = resolve_painting(painting)
    shown = R.frames_for(painting_path, scheme="progress10", measure=measure or R.progress)
    moments = _select_moments(shown)
    if out_dir is None:
        out_dir = os.path.join(os.path.dirname(painting_path), ".humanness-views")
    os.makedirs(out_dir, exist_ok=True)
    strip_path = os.path.join(out_dir, "strip.jpg")
    closeups_path = os.path.join(out_dir, "closeups.jpg")

    closeup_needed = {i for pair in CLOSEUP_STEPS for i in pair}
    strip_thumbs = []
    closeup_imgs = {}
    for idx, path in enumerate(moments):
        im = _load_rgb(path)
        w, h = im.size
        scale = strip_px / max(w, h)
        thumb = (
            im.resize((max(1, round(w * scale)), max(1, round(h * scale))), Image.LANCZOS)
            if scale < 1.0
            else im.copy()
        )
        strip_thumbs.append(thumb)
        if idx in closeup_needed:
            closeup_imgs[idx] = im

    strip_size = _render_strip_from_images(strip_thumbs, strip_path, long_px=strip_px, cols=STRIP_COLS)
    closeups_size, boxes_meta = _render_closeups_from_images(closeup_imgs, closeups_path, crop_px=crop_px)
    return {
        "painting": painting_path,
        "strip": strip_path,
        "closeups": closeups_path,
        "stripSize": list(strip_size),
        "closeupsSize": list(closeups_size),
        "stripBytes": os.path.getsize(strip_path),
        "closeupsBytes": os.path.getsize(closeups_path),
        "moments": moments,
        "hasDrawing": shown.get("drawing") is not None,
        "closeupBoxes": boxes_meta,
    }


# ---------------------------------------------------------------- measured half (measure.py + ruler)


def load_strip(strip_path, long_px=None):
    """Cut the 11 moments back out of a strip image and prepend the estimated bare paper frame."""
    import numpy as np
    from PIL import Image, ImageFilter

    L = int(long_px if long_px is not None else load_coefficients()["stripLongPx"])
    with Image.open(strip_path) as raw:
        s = raw.convert("RGB")
    cw, ch = (s.width - 12) // 4 - 12, (s.height - 12) // 3 - 44
    frames = []
    for i in range(STRIP_FRAMES):
        x = 12 + (i % 4) * (cw + 12)
        y = 12 + (i // 4) * (ch + 44) + 32
        frames.append(s.crop((x + 1, y + 1, x + cw - 1, y + ch - 1)))
    k = L / max(frames[0].size)
    size = (round(frames[0].width * k), round(frames[0].height * k))
    arrs = [np.asarray(im.resize(size, Image.BOX).filter(ImageFilter.GaussianBlur(1)), np.float32) for im in frames]
    p = arrs[0].reshape(-1, 3)
    lum = p.sum(1)
    paper = np.full_like(arrs[0], np.median(p[lum >= np.percentile(lum, 75)], axis=0))
    return np.stack([paper] + arrs)


def measure_strip(strip_path, threshold=None):
    """Measure the 11-frame strip: flicker plus the 8 process measurements used by the ruler."""
    import numpy as np
    from scipy import ndimage as nd

    T = float(threshold if threshold is not None else load_coefficients()["measureThreshold"])
    X = load_strip(strip_path)
    n = len(X)
    Fn = X[-1]
    P = X[0]
    d = np.abs(np.diff(X, axis=0)).max(3)
    tot = np.abs(Fn - P).max(2)
    on = tot > 18
    hit = d > T
    bare = tot < 7
    flick = float(hit[:, bare].mean()) if bare.sum() > 500 else float("nan")

    c0 = np.where(hit, d, 0)
    path = c0.sum(0)
    seen = on & (path > 0)
    layered = float(1 - (c0.max(0) / np.maximum(path, 1))[seen].mean()) if seen.any() else float("nan")
    rep = float((hit.sum(0) >= 2)[on].mean()) if on.any() else float("nan")

    hp = lambda a: a.mean(2) - nd.gaussian_filter(a.mean(2), 4)
    HF = hp(Fn)
    H = [hp(x) for x in X]
    b = 20
    un = []
    for y in range(0, X.shape[1] - b, b):
        for x in range(0, X.shape[2] - b, b):
            sl = np.s_[y:y + b, x:x + b]
            if on[sl].mean() < 0.5 or HF[sl].std() < 2.2:
                continue
            t = next((t for t in range(n - 1) if hit[t][sl].mean() > 0.35), None)
            if t is None:
                continue
            a = H[t + 1][sl] - H[t + 1][sl].mean()
            c = HF[sl] - HF[sl].mean()
            r = float((a * c).sum() / np.sqrt((a * a).sum() * (c * c).sum() + 1e-6))
            un.append(1 - max(0, r) * min(1, a.std() / c.std()))

    con, stro, loc, sc = [], [], [], []
    for t in range(n - 1):
        m = nd.binary_opening(hit[t], iterations=1)
        raw = hit[t].sum()
        A = m.sum()
        if raw < 0.002 * hit[t].size:
            continue
        lbl, k = nd.label(m)
        z = np.sort(np.bincount(lbl.ravel())[1:])[::-1] if k else np.array([0])
        con.append(z[z > 40].sum() / raw if len(z) else 0)
        dt = nd.distance_transform_edt(m)
        per = (m & ~nd.binary_erosion(m)).sum()
        stro.append(A / max(1, per))
        sc.append(np.average(dt[m]) if A else 0)
        ys, xs = np.nonzero(hit[t])
        g = np.histogram2d(ys, xs, bins=8, range=[[0, m.shape[0]], [0, m.shape[1]]])[0]
        prob = g / g.sum()
        loc.append(1 - np.exp(-(prob[prob > 0] * np.log(prob[prob > 0])).sum()) / 64)

    rank = lambda a: np.argsort(np.argsort(a))
    t_idx = np.arange(len(sc))
    b2f = float(-np.corrcoef(rank(sc), t_idx)[0, 1]) if len(sc) > 3 and np.std(sc) > 0 else 0.0
    e = np.array([np.abs(H[k]).mean() for k in range(n)])
    e = (e - e[0]) / max(1e-6, e[-1] - e[0])
    whole = np.abs(P - Fn).sum()
    c_arr = np.array([1 - np.abs(X[k] - Fn).sum() / whole for k in range(n)]) if whole > 0 else np.zeros(n)
    late = float(np.mean(c_arr - e))

    vals = (
        flick,
        layered,
        rep,
        float(np.mean(un)) if un else float("nan"),
        float(np.mean(con)) if con else float("nan"),
        float(np.mean(stro)) if stro else float("nan"),
        float(np.mean(loc)) if loc else float("nan"),
        b2f,
        late,
    )
    return dict(zip(MEASURE_KEYS, vals))


def ruler_score(measures, coeff=None):
    """Turn the 8 strip measurements into one ruler score (100 = average real painter, 0 = average fake)."""
    q = coeff or load_coefficients()
    keys, lo, hi, md, w = q["keys"], q["lo"], q["hi"], q["md"], q["w"]
    feats = []
    outs = []
    for k, l_i, h_i, m_i in zip(keys, lo, hi, md):
        raw = measures.get(k)
        x = m_i if (raw is None or (isinstance(raw, float) and math.isnan(raw))) else float(raw)
        c = min(h_i, max(l_i, x))
        span = h_i - l_i
        feats.append((c - l_i) / span - 0.5)
        outs.append(min(abs(x - c) / span, 2.0))
    feats.append((sum(outs) / len(outs)) * 4.0)
    dot = sum(f * wi for f, wi in zip(feats, w))
    return float(100.0 * (dot - q["bot"]) / (q["top"] - q["bot"]))


def _has_film(painting_path):
    d = os.path.dirname(painting_path)
    return os.path.isfile(os.path.join(d, "frames.json")) or os.path.isfile(os.path.join(d, "film", "frames.json"))


def _resolve_view(target, *, out_dir=None, need_closeups=False, measure=None):
    """Return a view dict with 'strip' (and 'closeups' when requested), building views if needed."""
    if isinstance(target, dict) and target.get("strip"):
        if need_closeups and not target.get("closeups"):
            raise R.Refusal("view dict is missing closeups path")
        return target
    full = os.path.abspath(target)
    if os.path.isdir(full):
        strip = os.path.join(full, "strip.jpg")
        closeups = os.path.join(full, "closeups.jpg")
        has_painting = any(
            os.path.isfile(os.path.join(full, rel))
            for rel in ("plate/painting.png", "painting.png", "plate/painting.jpg", "painting.jpg")
        )
        if os.path.isfile(strip) and not has_painting and (not need_closeups or os.path.isfile(closeups)):
            return {"strip": strip, "closeups": closeups if os.path.isfile(closeups) else None}
        return views(full, out_dir=out_dir, measure=measure)
    if os.path.isfile(full):
        if not need_closeups and not _has_film(full):
            return {"strip": full, "closeups": None}
        return views(full, out_dir=out_dir, measure=measure)
    raise R.Refusal(f"{target} does not exist")


def measured_half(target, out_dir=None, *, threshold=None, coeff=None, measure=None):
    """Compute the measured half from a painting folder, painting file, view dict, or strip image."""
    view = _resolve_view(target, out_dir=out_dir, need_closeups=False, measure=measure)
    q = coeff or load_coefficients()
    t = q["measureThreshold"] if threshold is None else float(threshold)
    m = measure_strip(view["strip"], threshold=t)
    return {"ruler": ruler_score(m, q), "measures": m, "strip": view["strip"]}


# ---------------------------------------------------------------- private examples & judged half


def _find_numbered_example(examples_dir, idx, slug):
    candidates = [
        f"{slug}.jpg",
        f"{slug}.jpeg",
        f"{slug}.png",
        f"{slug}.webp",
        f"{idx:02d}.jpg",
        f"{idx:02d}.jpeg",
        f"{idx:02d}.png",
        f"{idx}.jpg",
        f"{idx}.png",
        os.path.join(slug, "strip.jpg"),
        os.path.join(f"{idx:02d}", "strip.jpg"),
    ]
    for rel in candidates:
        path = os.path.join(examples_dir, rel)
        if os.path.isfile(path):
            return path
    return None


def load_examples(examples_dir=None, *, env=None):
    """Load the six private example strips from UNPAINT_HUMAN_EXAMPLES; refuses with one clear sentence if missing."""
    env = os.environ if env is None else env
    folder = examples_dir if examples_dir is not None else (env.get(EXAMPLES_ENV) or "").strip()
    if not folder:
        raise R.Refusal(
            f"Judged humanness requires {EXAMPLES_ENV} to point to a folder containing the six private example strips."
        )
    folder = os.path.abspath(folder)
    if not os.path.isdir(folder):
        raise R.Refusal(
            f"Judged humanness requires {EXAMPLES_ENV} ({folder}) to be an existing folder containing the six private example strips."
        )

    manifest = next(
        (os.path.join(folder, name) for name in ("examples.json", "manifest.json") if os.path.isfile(os.path.join(folder, name))),
        None,
    )
    if manifest:
        try:
            with open(manifest) as fh:
                doc = json.load(fh)
            items = doc.get("examples") if isinstance(doc, dict) else doc
        except Exception:
            raise R.Refusal(f"{EXAMPLES_ENV} manifest ({manifest}) could not be parsed as JSON.") from None
        if not isinstance(items, list) or len(items) != len(EXAMPLE_SPECS):
            raise R.Refusal(
                f"{EXAMPLES_ENV} manifest ({manifest}) must list exactly {len(EXAMPLE_SPECS)} example strips."
            )
        out = []
        for item in items:
            if not isinstance(item, dict) or not item.get("label") or not item.get("strip"):
                raise R.Refusal(f"{EXAMPLES_ENV} manifest ({manifest}) entries must each provide label and strip.")
            strip = os.path.normpath(os.path.join(folder, item["strip"]))
            if not os.path.isfile(strip):
                raise R.Refusal(f"{EXAMPLES_ENV} is missing an example strip file listed in its manifest.")
            out.append((str(item["label"]), strip))
        return out

    out = []
    for idx, (slug, label) in enumerate(EXAMPLE_SPECS, 1):
        path = _find_numbered_example(folder, idx, slug)
        if not path:
            raise R.Refusal(
                f"{EXAMPLES_ENV} ({folder}) is missing one or more of the six example strips (expected examples.json or 01..06 strip images)."
            )
        out.append((label, path))
    return out


def _data_uri(path, max_side):
    from PIL import Image

    with Image.open(path) as raw:
        im = raw.convert("RGB")
    im.thumbnail((max_side, max_side))
    buf = io.BytesIO()
    im.save(buf, "JPEG", quality=88)
    return "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


def build_content(view, examples, *, encode=None):
    """Build the OpenAI-style multimodal prompt with the six labelled examples, target strip and close-ups."""
    enc = encode or _data_uri
    parts = [{"type": "text", "text": HEAD_INTRO}]
    for label, strip_path in examples:
        parts.append({"type": "text", "text": f"Example. {label}:"})
        parts.append({"type": "image_url", "image_url": {"url": enc(strip_path, 1000)}})
    parts.append({"type": "text", "text": TAIL_PROMPT})
    parts.append({"type": "image_url", "image_url": {"url": enc(view["strip"], 1500)}})
    parts.append({"type": "image_url", "image_url": {"url": enc(view["closeups"], 1500)}})
    return parts


def parse_judged(raw):
    """Parse one judged reply ({order, marks, building, control, person, stages, brush}) or None."""
    got = {}
    for k in SOLO_KEYS:
        matches = re.findall(r'"%s"\s*:\s*"?(\d+(?:\.\d+)?)' % k, raw or "")
        if not matches:
            return None
        val = float(matches[-1])
        if not (0.0 <= val <= 100.0):
            return None
        got[k] = val
    for k in ("stages", "brush"):
        m = re.search(r'"%s"\s*:\s*"(.*?)"\s*,\s*"' % k, raw or "", re.S)
        got[k] = m.group(1)[:600] if m else ""
    return got


def scale_judged(by_judge, panel, coeff=None, *, min_readings=1):
    """Scale per-judge 'person' readings using jlo/jhi (0 = average fake, 100 = average real painter)."""
    q = coeff or load_coefficients()
    per_judge = {}
    faults = []
    for model in panel:
        vals = [r["person"] for r in by_judge.get(model, []) if r and r.get("person") is not None]
        if len(vals) < min_readings:
            faults.append(f"{model}: {len(vals)} of {min_readings} valid readings")
        else:
            per_judge[model] = sum(vals) / len(vals)
    if faults or not per_judge:
        return {"score": None, "raw": None, "perJudge": per_judge, "faults": faults}
    raw_mean = sum(per_judge.values()) / len(per_judge)
    scaled = 100.0 * (raw_mean - q["jlo"]) / (q["jhi"] - q["jlo"])
    return {"score": float(scaled), "raw": float(raw_mean), "perJudge": per_judge, "faults": []}


def judged_half(
    target,
    cfg=None,
    *,
    judge_mod=None,
    examples_dir=None,
    env=None,
    readings=2,
    max_tokens=900,
    out_dir=None,
    coeff=None,
    measure=None,
    encode=None,
):
    """Run the judged half through judge.py; refuses with one clear sentence if UNPAINT_HUMAN_EXAMPLES is absent."""
    examples = load_examples(examples_dir, env=env)
    view = _resolve_view(target, out_dir=out_dir, need_closeups=True, measure=measure)
    jmod = judge_mod or judge
    if cfg is None:
        base_env = dict(os.environ if env is None else env)
        base_env.setdefault("JUDGE_PANEL", DEFAULT_PANEL)
        cfg = jmod.settings(base_env)
    content = build_content(view, examples, encode=encode)
    by_judge = {m: [] for m in cfg["panel"]}
    errors = []
    for model in cfg["panel"]:
        for _ in range(readings):
            got, why = R.ask(
                lambda mdl, x: jmod.post(cfg, mdl, x, max_tokens=max_tokens),
                model,
                content,
                parse_judged,
            )
            by_judge[model].append(got)
            if not got and why:
                errors.append(f"{model}: {why}")
    agg = scale_judged(by_judge, cfg["panel"], coeff=coeff, min_readings=readings)
    return {
        "judges": agg["score"],
        "raw": agg["raw"],
        "perJudge": agg["perJudge"],
        "readings": by_judge,
        "faults": agg["faults"] or errors,
    }


# ---------------------------------------------------------------- third marker: stroke order


def find_command_log(target):
    """Return path to value-commands.jsonl[.gz] for a painting file or run/plate folder, or None."""
    if not target or isinstance(target, dict):
        return None
    full = os.path.abspath(target)
    if os.path.isfile(full):
        name = os.path.basename(full)
        if name in ("value-commands.jsonl", "value-commands.jsonl.gz"):
            return full
        base = os.path.dirname(full)
    elif os.path.isdir(full):
        base = full
    else:
        return None
    for rel in (
        "value-commands.jsonl",
        "value-commands.jsonl.gz",
        "plate/value-commands.jsonl",
        "plate/value-commands.jsonl.gz",
    ):
        cand = os.path.join(base, rel)
        if os.path.isfile(cand):
            return cand
    return None


def stroke_order(report, coeff=None):
    """Evaluate a bench/guard/command-humanity.mjs JSON report for the machine-order marker."""
    q = coeff or load_coefficients()
    passages = int((report.get("counts") or {}).get("passages") or 0)
    corr = (report.get("progression") or {}).get("scaleOrderCorr")
    corr_val = None if corr is None else float(corr)
    machine = (
        passages >= int(q["machineOrderMinPassages"])
        and corr_val is not None
        and corr_val > float(q["machineOrderCorrAbove"])
    )
    return {
        "passages": passages,
        "scaleOrderCorr": corr_val,
        "machineOrder": machine,
        "points": -float(q["machineOrderPenalty"]) if machine else 0.0,
        "flag": "machine order" if machine else None,
    }


def check_strokes(target, *, coeff=None, runner=None):
    """Run bench/guard/command-humanity.mjs when value-commands.jsonl exists beside the painting, else None."""
    log = find_command_log(target)
    if not log:
        return None
    if runner is not None:
        report = runner(log)
    else:
        res = subprocess.run(
            ["node", COMMAND_HUMANITY, log, "--json"],
            capture_output=True,
            text=True,
            timeout=120,
        )
        if res.returncode != 0:
            msg = (res.stderr or res.stdout or "").strip()[:300]
            raise RuntimeError(f"command-humanity.mjs failed on {log}: {msg}")
        parsed = json.loads(res.stdout)
        report = parsed[0] if isinstance(parsed, list) else parsed
    return stroke_order(report, coeff=coeff)


# ---------------------------------------------------------------- rule & joined result


def points_for_lower(lower, coeff=None):
    """Penalty points from lower half: 0 at >= 30, falling linearly to -400 at 0 (clamped at -400)."""
    q = coeff or load_coefficients()
    knee = float(q["knee"])
    max_pen = float(q["maxPenalty"])
    frac = min(1.0, max(0.0, (knee - float(lower)) / knee))
    return -max_pen * frac if frac > 0.0 else 0.0


def join(ruler, judges, *, strokes=None, coeff=None):
    """Join measured half, judged half and optional stroke-order check into {ruler, judges, lower, points, ...}."""
    q = coeff or load_coefficients()
    r_val = None if ruler is None else float(ruler)
    j_val = None if judges is None else float(judges)
    if strokes is not None and "machineOrder" not in strokes and "progression" in strokes:
        strokes = stroke_order(strokes, coeff=q)
    machine_order = bool(strokes and strokes.get("machineOrder"))
    stroke_pts = float(strokes["points"]) if (strokes and strokes.get("points") is not None) else (-float(q["machineOrderPenalty"]) if machine_order else 0.0)

    if r_val is None or j_val is None:
        return {
            "ruler": r_val,
            "judges": j_val,
            "lower": None,
            "points": None,
            "clearlyInhuman": False,
            "machineOrder": machine_order,
            "label": "machine order" if machine_order else None,
            "strokes": strokes,
        }

    lower = min(r_val, j_val)
    clearly_inhuman = lower < float(q["clearlyInhumanBelow"])
    lower_pts = points_for_lower(lower, coeff=q)
    # Machine-order penalty (-200) does not stack on top of a worse humanness loss; the larger loss counts.
    points = min(lower_pts, stroke_pts)
    if clearly_inhuman:
        label = "clearly inhuman"
    elif machine_order:
        label = "machine order"
    elif lower < float(q["knee"]):
        label = "doubtful"
    else:
        label = "human"
    return {
        "ruler": r_val,
        "judges": j_val,
        "lower": lower,
        "points": points,
        "clearlyInhuman": clearly_inhuman,
        "machineOrder": machine_order,
        "label": label,
        "strokes": strokes,
    }


def normalize(doc, *, coeff=None):
    """Normalize a row's humanness dict, filling lower/points/clearlyInhuman/machineOrder if not already computed."""
    if not isinstance(doc, dict):
        return None
    q = coeff or load_coefficients()
    strokes = doc.get("strokes")
    if strokes is not None and "machineOrder" not in strokes and "progression" in strokes:
        strokes = stroke_order(strokes, coeff=q)
    if doc.get("ruler") is not None and doc.get("judges") is not None:
        base = join(doc["ruler"], doc["judges"], strokes=strokes, coeff=q)
        if doc.get("machineOrder") and not base["machineOrder"]:
            base["machineOrder"] = True
            base["points"] = min(base["points"], -float(q["machineOrderPenalty"]))
            if not base["clearlyInhuman"]:
                base["label"] = "machine order"
        return base
    lower = doc.get("lower")
    points = doc.get("points")
    machine_order = bool(doc.get("machineOrder") or (strokes and strokes.get("machineOrder")))
    stroke_pts = -float(q["machineOrderPenalty"]) if machine_order else 0.0
    if lower is not None:
        lower = float(lower)
        clearly_inhuman = bool(doc.get("clearlyInhuman")) if "clearlyInhuman" in doc else (lower < float(q["clearlyInhumanBelow"]))
        if points is None:
            points = min(points_for_lower(lower, coeff=q), stroke_pts)
        else:
            points = float(points)
        return {
            "ruler": doc.get("ruler"),
            "judges": doc.get("judges"),
            "lower": lower,
            "points": points,
            "clearlyInhuman": clearly_inhuman,
            "machineOrder": machine_order,
            "label": doc.get("label") or ("clearly inhuman" if clearly_inhuman else "machine order" if machine_order else "doubtful" if lower < float(q["knee"]) else "human"),
            "strokes": strokes,
        }
    return {
        "ruler": doc.get("ruler"),
        "judges": doc.get("judges"),
        "lower": None,
        "points": float(points) if points is not None else None,
        "clearlyInhuman": bool(doc.get("clearlyInhuman", False)),
        "machineOrder": machine_order,
        "label": doc.get("label"),
        "strokes": strokes,
    }


def score_painting(
    target,
    *,
    cfg=None,
    judge_mod=None,
    examples_dir=None,
    env=None,
    readings=2,
    out_dir=None,
    coeff=None,
    measure=None,
    measured_only=False,
    stroke_runner=None,
):
    """Score a painting folder (or strip with measured_only=True): measured half, judged half and stroke order."""
    q = coeff or load_coefficients()
    if not measured_only:
        load_examples(examples_dir, env=env)
    view = _resolve_view(target, out_dir=out_dir, need_closeups=not measured_only, measure=measure)
    measured = measured_half(view, coeff=q)
    strokes = check_strokes(target, coeff=q, runner=stroke_runner)
    if measured_only:
        out = join(measured["ruler"], None, strokes=strokes, coeff=q)
        out["measures"] = measured["measures"]
        out["strip"] = measured["strip"]
        return out
    judged = judged_half(
        view,
        cfg=cfg,
        judge_mod=judge_mod,
        examples_dir=examples_dir,
        env=env,
        readings=readings,
        coeff=q,
    )
    out = join(measured["ruler"], judged["judges"], strokes=strokes, coeff=q)
    out["measures"] = measured["measures"]
    out["strip"] = view["strip"]
    out["closeups"] = view.get("closeups")
    out["judgedDetail"] = {k: judged[k] for k in ("raw", "perJudge", "faults")}
    return out


def main(argv=None):
    ap = argparse.ArgumentParser(description="Score a painting's strict humanness (measured ruler + judged half + stroke order).")
    ap.add_argument("target", help="painting folder, painting file, or strip.jpg (with --measured-only)")
    ap.add_argument("--measured-only", action="store_true", help="compute only the measured ruler half (and stroke order if present)")
    ap.add_argument("--out", help="folder for strip.jpg and closeups.jpg")
    ap.add_argument("--readings", type=int, default=2, help="judged readings per judge (default 2)")
    args = ap.parse_args(argv)
    try:
        res = score_painting(args.target, out_dir=args.out, readings=args.readings, measured_only=args.measured_only)
    except (R.Refusal, judge.RouteError, RuntimeError) as exc:
        print(str(exc), file=sys.stderr)
        return 2
    print(json.dumps(res, indent=2, allow_nan=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
