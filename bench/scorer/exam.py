#!/usr/bin/env python3
"""An exam for the judges of finished paintings: pairs whose right answer is known.

Each picture has one painting of ours. Code makes copies of it with one fault each, at three strengths, and a judge
compares the painting with its faulty copy exactly as it compares two artists (the head-to-head prompt, whole sheet
and focal crop, both orders). The painting should win; against itself it should tie.

  exam.py make  SET.json OUT                       the views of every painting, copy and original, and sizes.json
  exam.py sheet SET.json OUT                       one contact sheet a picture, to look at before any judging
  exam.py ask   SET.json OUT --judges a,b [...]    ask OpenRouter models; answers are kept and never asked twice
  exam.py table OUT                                what each judge saw, by fault and strength

SET.json: {"pictures": {name: {"painting", "original", "style", "by",
  "feature": [shapes, shapes, shapes],   small thing to paint out: half faded, gone, gone with its neighbours
  "object":  [shapes, shapes, shapes],   things to paint out, from small to large
  "skin":    shapes,                     where specks are put
  "move":    [x0, y0, x1, y1]}}}         the part that is shifted
A shape is ["ellipse", cx, cy, rx, ry] or ["poly", [x, y], ...], in fractions of the sheet.

Needs numpy, scipy, scikit-image and Pillow. OPENROUTER_API_KEY is read from the environment; every call asks for zero
data retention. Send only pictures that may leave this machine."""
import argparse, base64, hashlib, io, json, math, os, sys, threading, time, zlib
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import readings as R  # noqa: E402
from common import load_rgb  # noqa: E402

LONG = 1400.0          # sizes below are pixels on a sheet this long; larger sheets scale them up
WHOLE_PX, CROP_PX = 768, 640
FAULTS = {             # the three strengths
    "feature out": (1, 2, 3), "object out": (1, 2, 3), "shifted part": (0.015, 0.04, 0.09), "saw-tooth edges": (5, 11, 24),
    "speckle on skin": (1 / 2500, 1 / 800, 1 / 260), "blur": (1.2, 3, 7), "muddy tint": (0.2, 0.42, 0.68), "darker": (-3, -6, -12),
    "lighter": (3, 6, 12), "lost contrast": (0.88, 0.72, 0.5), "wrong hue": (12, 30, 70),
    "heavy washes": (1.15, 1.35, 1.7), "pale washes": (0.85, 0.7, 0.5)}   # all the paint darker or paler, the paper as it was
LOCAL = ("feature out", "shifted part", "speckle on skin")   # faults in one place: the aimed view looks there


# ---------------------------------------------------------------- faults

def mask_of(shapes, h, w):
    from PIL import Image, ImageDraw
    im = Image.new("L", (w, h), 0)
    d = ImageDraw.Draw(im)
    for s in shapes:
        if s[0] == "ellipse":
            _, cx, cy, rx, ry = s
            d.ellipse([(cx - rx) * w, (cy - ry) * h, (cx + rx) * w, (cy + ry) * h], fill=255)
        else:
            d.polygon([(x * w, y * h) for x, y in s[1:]], fill=255)
    import numpy as np
    return np.asarray(im) > 127


def paint_out(a, mask, scale, amount=1.0):
    """The masked part filled from its surroundings: smooth colour inwards from the rim, with the grain beside it."""
    import numpy as np
    from scipy import ndimage as N
    ys, xs = np.nonzero(mask)
    pad = int(30 * scale)
    y0, y1, x0, x1 = max(0, ys.min() - pad), min(a.shape[0], ys.max() + pad), max(0, xs.min() - pad), min(a.shape[1], xs.max() + pad)
    c, m = a[y0:y1, x0:x1].astype(float), mask[y0:y1, x0:x1]
    low = np.stack([N.gaussian_filter(c[..., i] * ~m, 5 * scale) / np.maximum(N.gaussian_filter((~m).astype(float), 5 * scale), 1e-3) for i in range(3)], -1)
    k = max(1, int(max(c.shape[:2]) / 160))
    s, sm = low[::k, ::k].copy(), N.binary_dilation(m[::k, ::k])
    s[sm] = s[~sm].mean(0)
    for _ in range(3000):
        n = (np.roll(s, 1, 0) + np.roll(s, -1, 0) + np.roll(s, 1, 1) + np.roll(s, -1, 1)) / 4
        s[sm] = n[sm]
    yy, xx = np.mgrid[0:c.shape[0], 0:c.shape[1]]
    fill = np.stack([N.map_coordinates(s[..., i], [yy / k, xx / k], order=1, mode="nearest") for i in range(3)], -1)
    iy, ix = N.distance_transform_edt(m, return_distances=False, return_indices=True)
    my, mx = np.clip(2 * iy - yy, 0, c.shape[0] - 1), np.clip(2 * ix - xx, 0, c.shape[1] - 1)
    grain = np.clip(c - np.stack([N.gaussian_filter(c[..., i], 3 * scale) for i in range(3)], -1), -14, 14)
    fill = fill + np.where(m[my, mx][..., None], 0, grain[my, mx])
    soft = N.gaussian_filter(m.astype(float), 1.5 * scale)[..., None] * amount
    out = a.astype(float).copy()
    out[y0:y1, x0:x1] = c * (1 - soft) + fill * soft
    return out


def saw_tooth(a, height, scale, rng):
    """Triangles of the darker wash standing out along half of the long edges between light and dark."""
    import numpy as np
    from PIL import Image, ImageDraw
    from scipy import ndimage as N
    from skimage.measure import find_contours
    k = max(1, int(round(scale * 2)))
    L = N.gaussian_filter(a.mean(-1), 5 * scale)[::k, ::k]
    gy, gx = np.gradient(L)
    im = Image.fromarray(a.astype("uint8"))
    top = im.copy()
    d = ImageDraw.Draw(top)
    h, base = height * scale, height * scale * 0.95
    for q in (30, 55):
        for c in find_contours(L, np.percentile(L, q)):
            step = np.r_[0, np.cumsum(np.hypot(*np.diff(c, axis=0).T))] * k
            if step[-1] < 120 * scale:
                continue
            at = np.arange(0, step[-1] - base, base)
            on = N.uniform_filter1d(rng.random(len(at) + 40), 24, mode="wrap")[:len(at)] > 0.5
            for t in at[on]:
                p, p2 = ([np.interp(u, step, c[:, i]) for i in (0, 1)] for u in (t, t + base))
                my, mx = (p[0] + p2[0]) / 2, (p[1] + p2[1]) / 2
                g = np.array([gy[int(my), int(mx)], gx[int(my), int(mx)]])
                n = np.hypot(*g)
                if n < 0.35 / scale:     # no edge here worth a tooth
                    continue
                g = g / n
                y, x = my * k, mx * k
                sy, sx = np.clip(int(y - g[0] * 7 * scale), 0, a.shape[0] - 1), np.clip(int(x - g[1] * 7 * scale), 0, a.shape[1] - 1)
                d.polygon([(p[1] * k - g[1] * 2, p[0] * k - g[0] * 2), (p2[1] * k - g[1] * 2, p2[0] * k - g[0] * 2), (x + g[1] * h, y + g[0] * h)],
                          fill=tuple(int(v) for v in a[sy, sx]))
    return a * 0.12 + np.asarray(top, float) * 0.88


def specks(a, mask, density, scale, rng):
    import numpy as np
    from PIL import Image, ImageDraw
    ys, xs = np.nonzero(mask)
    n = int(len(ys) / scale ** 2 * density)
    im = Image.new("L", (a.shape[1] * 2, a.shape[0] * 2), 0)
    d = ImageDraw.Draw(im)
    for i in rng.integers(0, len(ys), n):
        r = rng.uniform(0.7, 2.1) * scale * 2
        d.ellipse([xs[i] * 2 - r, ys[i] * 2 - r, xs[i] * 2 + r, ys[i] * 2 + r], fill=int(rng.uniform(70, 170)))
    m = np.asarray(im.resize((a.shape[1], a.shape[0]), Image.BOX), float)[..., None] / 255
    return a * (1 - m) + np.array([72.0, 44, 34]) * m


def faulty(a, fault, k, spec, name=""):
    """The painting `a` (h, w, 3 of 0 to 255) with one fault at strength k (1 to 3)."""
    import numpy as np
    from scipy import ndimage as N
    from skimage.color import lab2rgb, rgb2lab
    h, w = a.shape[:2]
    scale, v = max(h, w) / LONG, FAULTS[fault][k - 1]
    rng = np.random.default_rng(zlib.crc32(f"{name}|{fault}|{k}".encode()))
    if fault in ("feature out", "object out"):
        out = a
        for s in spec["feature" if fault == "feature out" else "object"][k - 1]:
            out = paint_out(out, mask_of([s], h, w), scale, 0.55 if fault == "feature out" and k == 1 else 1.0)
    elif fault == "shifted part":
        x0, y0, x1, y1 = (int(round(q * s)) for q, s in zip(spec["move"], (w, h, w, h)))
        dx = int(round(v * w)) * (1 if x0 - v * w >= 0 else -1)
        out = a.astype(float).copy()
        m = np.zeros((h, w))
        m[y0:y1, x0:x1] = 1
        m = N.gaussian_filter(m, 2 * scale)[..., None]
        out = out * (1 - m) + np.roll(out, dx, 1) * m
    elif fault == "saw-tooth edges":
        out = saw_tooth(a.astype(float), v, scale, rng)
    elif fault == "speckle on skin":
        out = specks(a.astype(float), mask_of(spec["skin"], h, w), v, scale, rng)
    elif fault == "blur":
        out = np.stack([N.gaussian_filter(a[..., i].astype(float), v * scale) for i in range(3)], -1)
    else:
        lab = rgb2lab(a.astype(float) / 255)
        L, A, B = (lab[..., i] for i in range(3))
        if fault == "muddy tint":
            paint = np.clip((96 - L) / 14, 0, 1)
            L, A, B = L - 9 * v * paint, A + (2.5 - A) * v * paint, B + (9 - B) * v * paint
        elif fault in ("darker", "lighter"):
            L = L + v
        elif fault == "lost contrast":
            L = L.mean() + (L - L.mean()) * v
        elif fault in ("heavy washes", "pale washes"):
            white = np.percentile(L, 97)
            L, A, B = np.where(L < white, white - (white - L) * v, L), A * v, B * v
        elif fault == "wrong hue":
            t = math.radians(v)
            A, B = A * math.cos(t) - B * math.sin(t), A * math.sin(t) + B * math.cos(t)
        out = lab2rgb(np.stack([np.clip(L, 0, 100), A, B], -1)) * 255
    return np.clip(np.rint(out), 0, 255).astype("uint8")


# ---------------------------------------------------------------- views

def boxed(im, box, px):
    from PIL import Image
    w, h = im.size
    if box:
        im = im.crop((max(0, round(box[0] * w)), max(0, round(box[1] * h)), min(w, round(box[2] * w)), min(h, round(box[3] * h))))
    s = px / max(im.size)
    return im.resize((round(im.size[0] * s), round(im.size[1] * s)), Image.LANCZOS) if s < 1 else im


def centre(shapes):
    xs, ys = [], []
    for s in shapes:
        q = [(s[1] - s[3], s[2] - s[4]), (s[1] + s[3], s[2] + s[4])] if s[0] == "ellipse" else s[1:]
        xs += [x for x, _ in q]
        ys += [y for _, y in q]
    return (min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2


def aimed_box(spec, fault, size):
    """A window of 640 by 640 pixels of the painting itself, on the fault."""
    if fault == "shifted part":
        c = (spec["move"][0] + spec["move"][2]) / 2, (spec["move"][1] + spec["move"][3]) / 2
    else:
        c = centre(spec["skin"][:1] if fault == "speckle on skin" else spec["feature"][1])
    hw, hh = min(0.5, CROP_PX / 2 / size[0]), min(0.5, CROP_PX / 2 / size[1])
    cx, cy = min(max(c[0], hw), 1 - hw), min(max(c[1], hh), 1 - hh)
    return (cx - hw, cy - hh, cx + hw, cy + hh)


def make_one(arg):
    import numpy as np
    np.seterr(all="ignore")   # Accelerate on a Mac reports false overflows in skimage's colour matrices
    from PIL import Image
    from skimage.color import rgb2lab
    name, spec, out = arg
    Image.MAX_IMAGE_PIXELS = None
    p, o = load_rgb(spec["painting"]), load_rgb(spec["original"])
    a, box, size = np.asarray(p), R.focal_crop_box(o), {}
    save = lambda im, tag: im.save(f"{out}/views/{name}--{tag}.jpg", quality=88)
    lab = lambda im: rgb2lab(np.asarray(boxed(im, None, WHOLE_PX), float) / 255)
    lp, lo = lab(p), lab(o.resize(p.size))
    for im, tag in ((o, "original"), (p, "clean")):
        save(boxed(im, None, WHOLE_PX), tag + "-whole")
        save(boxed(im, box, CROP_PX), tag + "-crop")
        for f in LOCAL:
            save(boxed(im, aimed_box(spec, f, p.size), CROP_PX), f"{tag}-aimed-{f.replace(' ', '_')}")
    for f in FAULTS:
        for k in (1, 2, 3):
            q = Image.fromarray(faulty(a, f, k, spec, name))
            tag, lq = f"{f.replace(' ', '_')}-{k}", lab(q)
            save(boxed(q, None, WHOLE_PX), tag + "-whole")
            save(boxed(q, box, CROP_PX), tag + "-crop")
            if f in LOCAL:
                save(boxed(q, aimed_box(spec, f, p.size), CROP_PX), tag + "-aimed")
            dist = lambda x, y: float(np.sqrt(((x - y) ** 2).sum(-1)).mean())
            diff = np.abs(np.asarray(q, int) - a).sum(-1) > 24
            x0, y0, x1, y1 = (round(b * s) for b, s in zip(box, (p.size[0], p.size[1]) * 2))
            size[f"{f}|{k}"] = {"dE": round(dist(lq, lp), 2), "toOriginal": round(dist(lq, lo), 2), "cleanToOriginal": round(dist(lp, lo), 2),
                                "inCrop": round(float(diff[y0:y1, x0:x1].sum() / max(1, diff.sum())), 2), "changed": round(float(diff.mean()), 4)}
    cw = (box[2] - box[0]) * p.size[0]
    ch = (box[3] - box[1]) * p.size[1]
    json.dump({"box": box, "size": p.size, "cropScale": round(min(1, CROP_PX / max(cw, ch)), 2), "faults": size}, open(f"{out}/views/{name}.json", "w"), indent=1)
    return name


def make(spec, out):
    """Pictures already made are kept: delete views/<name>.json to make one again."""
    from concurrent.futures import ProcessPoolExecutor
    os.makedirs(out + "/views", exist_ok=True)
    done = lambda n: f"{out}/views/{n}.json"
    with ProcessPoolExecutor(3) as ex:
        for n in ex.map(make_one, [(n, s, out) for n, s in spec["pictures"].items() if not os.path.exists(done(n))]):
            print(n, "made", flush=True)
    json.dump({n: json.load(open(done(n))) for n in spec["pictures"]}, open(out + "/sizes.json", "w"), indent=1)


def sheet(spec, out, px=300):
    from PIL import Image, ImageDraw
    for n in spec["pictures"]:
        rows = []
        for f in FAULTS:
            t, v = f.replace(" ", "_"), "aimed" if f in LOCAL else "whole" if f == "object out" else "crop"
            tags = [f"clean-aimed-{t}" if v == "aimed" else f"clean-{v}"] + [f"{t}-{k}-{v}" for k in (1, 2, 3)]
            row = Image.new("RGB", (px * 4, px), "white")
            for i, g in enumerate(tags):
                im = Image.open(f"{out}/views/{n}--{g}.jpg")
                im.thumbnail((px - 4, px - 4))
                ImageDraw.Draw(im).text((3, 3), f"{f} {i}" if i else "as painted", fill="red")
                row.paste(im, (i * px, 0))
            rows.append(row)
        half = (len(rows) + 1) // 2
        s = Image.new("RGB", (px * 8, px * half), "white")
        for i, r in enumerate(rows):
            s.paste(r, ((i // half) * px * 4, (i % half) * px))
        s.save(f"{out}/sheet-{n}.jpg", quality=85)


# ---------------------------------------------------------------- asking

AIMED = ("\nImage 1 (Original reference — whole picture):", "Image 2 (Original reference — detail of the region shown below):", "Image 3 (Painting A — whole sheet):",
         "Image 4 (Painting A — 1:1 focal detail):", "Image 5 (Painting B — whole sheet):", "Image 6 (Painting B — 1:1 focal detail):")
TODAY = ("\nImage 1 (Original reference):", "Image 2 (Painting A — whole sheet):", "Image 3 (Painting A — 1:1 focal detail):", "Image 4 (Painting B — whole sheet):", "Image 5 (Painting B — 1:1 focal detail):")


def pairs(spec, faults, strengths, pictures=None):
    for n in pictures or spec["pictures"]:
        for f in faults:
            for k in ((0,) if f == "itself" else strengths):
                yield n, f, k


def content(spec, out, pair, clean_first, view, _c={}):
    n, f, k = pair
    t = f.replace(" ", "_")
    copy = "clean" if f == "itself" else f"{t}-{k}"
    aimed = view == "aimed" and f in LOCAL
    detail = lambda who: (f"{who}-aimed" + ("" if who == copy and who != "clean" else f"-{t}")) if aimed else f"{who}-crop"
    sides = ["clean", copy] if clean_first else [copy, "clean"]
    views = ["original-whole"] + ([detail("original")] if view == "aimed" else []) + [v for s in sides for v in (s + "-whole", detail(s))]
    texts = list(AIMED if view == "aimed" else TODAY)
    texts[0] = R.QUALITY_VERSUS_AUTO_CROP.format(style=spec["pictures"][n]["style"]) + texts[0]
    c = []
    for x, v in zip(texts, views):
        p = f"{out}/views/{n}--{v}.jpg"
        if p not in _c:
            _c[p] = "data:image/jpeg;base64," + base64.b64encode(open(p, "rb").read()).decode()
        c += [{"type": "text", "text": x}, {"type": "image_url", "image_url": {"url": _c[p]}}]
    return c


def ask(spec, out, judges, todo, view="today", readings=2, reasoning="medium", max_usd=1.0, parallel=6, say=print):
    """Odd readings show the painting first, even ones its copy. Stops asking once `max_usd` is spent in this call."""
    import judge
    judge.SENT.setdefault("high", {"effort": "high", "think": "high"})   # the scorer itself stops at medium
    judge.PANELS["exam"] = {"what": "exam", "reasoning": reasoning, "models": tuple(judges), "openrouter": {j: j for j in judges}}
    cfg = judge.settings({**os.environ, "JUDGE_ROUTE": "openrouter", "JUDGE_PANEL": "exam"})
    spent, lock, count = [0.0], threading.Lock(), [0, 0]

    def one(job):
        j, pair, r = job
        c = content(spec, out, pair, r % 2 == 1, view)
        # both orders of a painting against itself look the same, so the reading's own number tells them apart
        key = hashlib.sha256(json.dumps([j, reasoning, c, r if pair[1] == "itself" else (r + 1) // 2]).encode()).hexdigest()
        d = f"{out}/readings/{j.replace('/', '_')}"
        f = f"{d}/{key[:32]}.json"
        if os.path.exists(f):
            return
        if spent[0] >= max_usd:
            count[1] += 1
            return
        got, cost, t = None, 0.0, time.time()
        for _ in range(3):
            try:
                raw, u = judge.post(cfg, j, c, max_tokens=1024)
            except Exception as e:
                say(j, pair, repr(e)[:160], flush=True)
                break
            cost += float(u.get("cost") or 0)
            got = R.parse_versus_auto(raw, cand_is_a=r % 2 == 1)
            if got:
                break
        with lock:
            spent[0] += cost
        if not got:
            count[1] += 1
            return
        os.makedirs(d, exist_ok=True)
        row = {"judge": j, "picture": pair[0], "fault": pair[1], "strength": pair[2], "view": view, "reasoning": reasoning, "reading": r, "cleanFirst": r % 2 == 1,
                   "clean": {"cand": 1.0, "tie": 0.5, "auto": 0.0}[got["win"]], "scoreClean": got["overall"], "scoreCopy": got["autoScore"], "why": got.get("critique"),
                   "usd": cost, "seconds": round(time.time() - t, 1), "tokens": [u.get("prompt_tokens"), u.get("completion_tokens"), u.get("reasoning_tokens")], "provider": u.get("provider")}
        with open(f + ".tmp", "w") as fh:
            json.dump(row, fh)
        os.replace(f + ".tmp", f)
        count[0] += 1

    pools = {j: ThreadPoolExecutor(parallel) for j in judges}
    fs = [pools[j].submit(one, (j, p, r)) for p in todo for r in range(1, readings + 1) for j in judges]
    for f in fs:
        f.result()
    say(f"{count[0]} readings, {count[1]} missing, ${spent[0]:.3f}", flush=True)


# ---------------------------------------------------------------- reading the answers

def answers(out):
    import glob
    got = []
    for f in glob.glob(f"{out}/readings/*/*.json"):
        with open(f) as fh:
            got.append(json.load(fh))
    return got


def table(out, view="today", say=print):
    """Share of readings that chose the painting over its faulty copy: 100 always, 50 chance. In brackets, pictures where every reading did."""
    D = [r for r in answers(out) if r["view"] == view]
    who = lambda r: r["judge"] + ("" if r["reasoning"] == "medium" else f" ({r['reasoning']} reasoning)")
    for j in sorted({who(r) for r in D}):
        X = [r for r in D if who(r) == j]
        me = [r for r in X if r["fault"] == "itself"]
        o = [r for r in X if r["fault"] != "itself"]
        say(f"\n{j}: {len(X)} readings, ${sum(r['usd'] for r in X):.2f}, {sum(r['seconds'] for r in X) / len(X):.0f} s each"
            + (f" | itself: tie {100 * sum(r['clean'] == .5 for r in me) / len(me):.0f}%, second shown wins {100 * sum(r['clean'] == (0 if r['cleanFirst'] else 1) for r in me) / len(me):.0f}% of {len(me)}" if me else ""))
        for f in FAULTS:
            cells = []
            for k in (1, 2, 3):
                by = defaultdict(list)
                for r in o:
                    if r["fault"] == f and r["strength"] == k:
                        by[r["picture"]].append(r["clean"])
                v = [x for b in by.values() for x in b]
                cells.append(f"{100 * sum(v) / len(v):4.0f} ({sum(min(b) == 1 for b in by.values())}/{len(by)})" if v else "     -    ")
            if any("-" not in c for c in cells):
                say(f"  {f:16}", "  ".join(cells))


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("what", choices=("make", "sheet", "ask", "table"))
    ap.add_argument("paths", nargs="+")
    ap.add_argument("--judges", default="")
    ap.add_argument("--faults", default=",".join(["itself", *FAULTS]))
    ap.add_argument("--strengths", default="1,2,3")
    ap.add_argument("--pictures", default="")
    ap.add_argument("--readings", type=int, default=2)
    ap.add_argument("--reasoning", default="medium")
    ap.add_argument("--view", default="today", choices=("today", "aimed"))
    ap.add_argument("--max-usd", type=float, default=0.5)
    ap.add_argument("--parallel", type=int, default=6)
    a = ap.parse_args(argv)
    if a.what == "table":
        return table(a.paths[0], a.view)
    spec, out = json.load(open(a.paths[0])), a.paths[1]
    if a.what == "make":
        return make(spec, out)
    if a.what == "sheet":
        return sheet(spec, out)
    todo = list(pairs(spec, a.faults.split(","), [int(k) for k in a.strengths.split(",")], a.pictures.split(",") if a.pictures else None))
    ask(spec, out, [j for j in a.judges.split(",") if j], todo, a.view, a.readings, a.reasoning, a.max_usd, a.parallel)


if __name__ == "__main__":
    main()
