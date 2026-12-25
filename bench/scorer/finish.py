#!/usr/bin/env python3
"""The judge of finished paintings. Two paintings of one picture are compared on four things:

  likeness   are the picture's things there, well drawn, cleanly painted, in their own colours? Judges see the original
             whole and close, and both paintings the same way. Each close call shows two full-size windows drawn from up
             to ten places: named forms, fine contour, smooth interiors, and where the two sheets differ most.
  handling   is it good watercolour? Judges see both paintings whole and in two full-size wash-edge windows. The
             original is left out, so being near its pixels earns nothing here.
  tone       how far lightness and colour are from the original's, over broad areas and form by form. Measured: no judge
             model we tried sees a sheet 12 L* too light or dark.
  rulers     faults code can see (rulers.py): saw-tooth edges, a sheet out of focus, named forms that are lost, and the
             worst named form's tone, and forms drawn out of their place. Only faults cost; nothing is earned.

Each judge reads each question twice, once with either painting shown first. A reading is 1, 0 or a tie (0.5). Each
part gives a share, and the shares are added as strengths (log odds), as Elo adds them: a part that sees no
difference says nothing, and two that disagree pull against each other. Handling counts half (see WEIGHT). A share of 0.75 or more is a clear verdict; under
that, call it too close (in an exam with known answers those were little better than a coin). Where the judges clearly
see the opposite of the whole share the pair is split: look at it yourself.

  python3 finish.py pair ORIGINAL A.png B.png [--forms DIR] [--out DIR]
  python3 finish.py runs ROOT --subjects SUBJECTS.json --named-forms DIR --out DIR [--usd]

`pair` judges any two paintings of any picture. `runs` finds ROOT/<artist>/<picture>/plate/painting.png, judges the
artists against each other on every picture at least two of them have painted, and prints a table; --usd only says
what it would cost. --also "Auto 0.6.2=PREPARED/{picture}/*/painting/plate/painting.png" adds paintings kept
elsewhere, the newest that fits. --forms is a folder with labels.json (names, kinds and boxes) and, if there is one, the mask
named-sam.png with its receipt.json; without it the windows go by detail and tone by the sheet alone. Readings are kept
in --out and never paid for twice. The key is OPENROUTER_API_KEY.

This is about the finished sheet only. Process and humanness are scored in humanness.py and are not touched here."""
import argparse, base64, glob, hashlib, io, itertools, json, math, os, random, re, sys, threading
from concurrent.futures import ThreadPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import judge  # noqa: E402
import rulers  # noqa: E402
from common import load_rgb  # noqa: E402

WHOLE_PX, WINDOW_PX = 768, 640
PANEL = "finish3"

# ---------------------------------------------------------------- windows

# How much a named form asks to be seen at full size, by its kind or, for labels that call a hand "other", its name.
KINDS = {"eye": 6, "face": 6, "head": 6, "animal": 5, "figure": 4, "person": 4, "hand": 4, "boat": 2, "window": 1,
          "chimney": 1, "roof": 1, "arch": 1, "tower": 2, "flower": 1, "bird": 3, "clothing": 1, "hair": 1, "wall": 1, "tree": 1}
BROAD = ("sky", "water", "ground", "foliage", "shadow", "path", "background")   # washes: nothing in them to get wrong


def weight(thing):
    kind, name = str(thing.get("kind") or "").lower(), str(thing.get("name") or "").lower()
    if kind in BROAD:
        return 0.0
    if kind in ("other", "clothing", ""):
        for w in re.findall(r"[a-z]+", name):
            if w.rstrip("s") in KINDS:
                return float(max(KINDS[w.rstrip("s")], KINDS.get(kind, 0)))
    return float(KINDS.get(kind, 1))


def boxes_of(things):
    """[(x0, y0, x1, y1, weight)] in fractions of the sheet; labels come in fractions or in thousandths."""
    out = []
    for t in things or []:
        b = [float(v) for v in t["box"]]
        b = [v / 1000 for v in b] if max(b) > 1.5 else b
        w = weight(t)
        if w and b[2] > b[0] and b[3] > b[1]:
            out.append((max(0, b[0]), max(0, b[1]), min(1, b[2]), min(1, b[3]), w))
    return out


def energy(original, blur):
    """Edge strength of the original on a grid 200 cells long, at a detail size of `blur` cells."""
    import numpy as np
    from PIL import Image
    from scipy import ndimage as N
    im = original.convert("RGB")
    s = 200 / max(im.size)
    a = np.asarray(im.resize((max(8, round(im.size[0] * s)), max(8, round(im.size[1] * s))), Image.BOX), float)
    g = sum(np.hypot(*np.gradient(N.gaussian_filter(a[..., i], blur))) for i in range(3))
    return g


def _diff_energy(im_a, im_b, shape_hw):
    """Target-blind difference between two sheets on the 200-cell grid, symmetric in A and B, with 4% borders cleared."""
    import warnings
    import numpy as np
    from PIL import Image
    from scipy import ndimage as N
    from skimage.color import rgb2lab
    rows, cols = shape_hw

    def prep(im):
        a = np.asarray(im.convert("RGB").resize((cols, rows), Image.BOX), float) / 255.0
        with np.errstate(all="ignore"), warnings.catch_warnings():
            warnings.simplefilter("ignore")
            lab = rgb2lab(a)
        sm = np.stack([N.gaussian_filter(lab[..., i], 1.5) for i in range(3)], -1)
        ed = sum(np.hypot(*np.gradient(N.gaussian_filter(lab[..., i], 0.7))) for i in range(3))
        return sm, N.gaussian_filter(ed, 1.5)

    sa, ea = prep(im_a)
    sb, eb = prep(im_b)
    d = np.sqrt(((sa - sb) ** 2).sum(-1)) + 1.5 * np.abs(ea - eb)
    by, bx = max(1, round(0.04 * rows)), max(1, round(0.04 * cols))
    d[:by, :] = 0; d[-by:, :] = 0; d[:, :bx] = 0; d[:, -bx:] = 0
    return d


def diff_window(im_a, im_b, size, taken=()):
    """One full-size window where A and B differ most, symmetric under swapping A and B."""
    import numpy as np
    wf, hf = min(1.0, WINDOW_PX / size[0]), min(1.0, WINDOW_PX / size[1])
    if wf >= 1.0 and hf >= 1.0:
        return (0.0, 0.0, 1.0, 1.0)
    s = 200 / max(size)
    cols, rows = max(8, round(size[0] * s)), max(8, round(size[1] * s))
    g = _diff_energy(im_a, im_b, (rows, cols))
    t = np.zeros((rows + 1, cols + 1))
    t[1:, 1:] = g.cumsum(0).cumsum(1)
    bw, bh = max(1, round(wf * cols)), max(1, round(hf * rows))
    spots = [(x, y) for y in range(0, rows - bh + 1, 2) for x in range(0, cols - bw + 1, 2)] or [(0, 0)]
    total = lambda x, y: t[y + bh, x + bw] - t[y, x + bw] - t[y + bh, x] + t[y, x]
    box = lambda x, y: (min(x / cols, 1 - wf), min(y / rows, 1 - hf), min(x / cols, 1 - wf) + wf, min(y / rows, 1 - hf) + hf)
    inter = lambda a, b: max(0, min(a[2], b[2]) - max(a[0], b[0])) * max(0, min(a[3], b[3]) - max(a[1], b[1]))
    ov = lambda b: max((inter(b, q) / (wf * hf) for q in taken), default=0.0)
    most = max((total(*sp) for sp in spots), default=0.0) or 1.0
    best = max(((total(*sp) / most * (1.0 - 0.35 * ov(b)), sp, b)
                for sp in spots for b in (box(*sp),) if ov(b) < 0.92), default=None)
    return best[2] if best else box(*spots[0])


def windows(original, size, things=None, forms=3, pair=None):
    """Up to ten full-size WINDOW_PX boxes in fractions of the sheet: named forms (up to 3), places with much contour,
    smooth places inside forms (2), wash edges (2), and one where A and B differ most when `pair` is given."""
    import warnings
    import numpy as np
    from PIL import Image
    from scipy import ndimage as N
    from skimage.color import rgb2lab
    wf, hf = min(1.0, WINDOW_PX / size[0]), min(1.0, WINDOW_PX / size[1])
    if wf >= 1.0 and hf >= 1.0:
        b0 = (0.0, 0.0, 1.0, 1.0)
        return {"form1": b0, "wash": b0}
    size_of = lambda b: min(1.0, max(0.35, 2 * math.sqrt((b[2] - b[0]) * (b[3] - b[1]) / (wf * hf))))
    left = [(*b[:4], b[4] * size_of(b)) for b in boxes_of(things)]
    top = max([b[4] for b in left], default=1.0)

    def table(g):
        t = np.zeros((g.shape[0] + 1, g.shape[1] + 1))
        t[1:, 1:] = g.cumsum(0).cumsum(1)
        return t

    fine_g, broad_g = energy(original, 0.7), energy(original, 3.0)
    rows, cols = fine_g.shape
    rough = N.maximum_filter(fine_g, 5)
    sm_g = np.clip(np.percentile(rough, 70) - rough, 0.0, None)
    rgb = np.asarray(original.convert("RGB").resize((cols, rows), Image.BOX), float) / 255.0
    with np.errstate(all="ignore"), warnings.catch_warnings():
        warnings.simplefilter("ignore")
        L = rgb2lab(rgb)[..., 0]
    painted = 0.25 + 0.75 * np.clip((np.percentile(L, 97) - L) / 15.0, 0.0, 1.0)
    fmask = np.full((rows, cols), 0.4 if things else 1.0)
    for t in things or []:
        b = [float(v) for v in t["box"]]
        b = [v / 1000 for v in b] if max(b) > 1.5 else b
        wt = 1.4 if weight(t) > 0 else 0.8
        y0, y1 = max(0, round(b[1] * rows)), min(rows, round(b[3] * rows))
        x0, x1 = max(0, round(b[0] * cols)), min(cols, round(b[2] * cols))
        fmask[y0:y1, x0:x1] = np.maximum(fmask[y0:y1, x0:x1], wt)
    smooth_g = sm_g * painted * fmask
    by, bx = max(1, round(0.04 * rows)), max(1, round(0.04 * cols))
    smooth_g[:by, :] = 0; smooth_g[-by:, :] = 0; smooth_g[:, :bx] = 0; smooth_g[:, -bx:] = 0

    fine, broad, smooth = table(fine_g), table(broad_g), table(smooth_g)
    bw, bh = max(1, round(wf * cols)), max(1, round(hf * rows))
    spots = [(x, y) for y in range(0, rows - bh + 1, 2) for x in range(0, cols - bw + 1, 2)] or [(0, 0)]
    total = lambda t, x, y: t[y + bh, x + bw] - t[y, x + bw] - t[y + bh, x] + t[y, x]
    box = lambda x, y: (min(x / cols, 1 - wf), min(y / rows, 1 - hf), min(x / cols, 1 - wf) + wf, min(y / rows, 1 - hf) + hf)
    inter = lambda a, b: max(0, min(a[2], b[2]) - max(a[0], b[0])) * max(0, min(a[3], b[3]) - max(a[1], b[1]))
    ov = lambda b, ts: max((inter(b, q) / (wf * hf) for q in ts), default=0.0)
    cap_all = max(0.45, min(0.78, 2.5 * wf * hf))
    most = {id(t): max((total(t, *sp) for sp in spots), default=0.0) or 1.0 for t in (fine, broad, smooth)}
    out, taken, form_taken = {}, [], []

    for i in range(forms):
        if i > 0 and not left:
            break
        best = max((((sum(f[4] * inter(b, f) / ((f[2] - f[0]) * (f[3] - f[1])) for f in left)
                      + 0.5 * top * total(fine, *sp) / most[id(fine)]) * (1.0 - 0.35 * ov(b, taken)), sp, b)
                    for sp in spots for b in (box(*sp),) if ov(b, form_taken) <= 0.5 and ov(b, taken) <= cap_all), default=None)
        if not best:
            break
        out[f"form{i + 1}"] = best[2]
        taken.append(best[2]); form_taken.append(best[2])
        left = [f for f in left if inter(best[2], f) < 0.6 * (f[2] - f[0]) * (f[3] - f[1])]

    def pick_from(tbl, prefix, count, own_lim=0.45):
        own = []
        for i in range(count):
            name = prefix if (prefix == "wash" and i == 0) else f"{prefix}{i + 1}"
            best = max(((total(tbl, *sp) / most[id(tbl)] * (1.0 - 0.55 * ov(b, taken)), sp, b)
                        for sp in spots for b in (box(*sp),) if ov(b, own) <= own_lim and ov(b, taken) <= cap_all), default=None)
            if not best:
                best = max(((total(tbl, *sp) / most[id(tbl)] * (1.0 - 0.55 * ov(b, taken)), sp, b)
                            for sp in spots for b in (box(*sp),) if ov(b, taken) < 0.95), default=None)
            if best:
                out[name] = best[2]
                taken.append(best[2]); own.append(best[2])

    pick_from(fine, "contour", max(2, 5 - len(form_taken)))
    pick_from(smooth, "smooth", 2)
    pick_from(broad, "wash", 2)
    if "wash" not in out:
        out["wash"] = out["form1"]
    if pair is not None and len(pair) == 2:
        out["diff"] = diff_window(pair[0], pair[1], size, taken)
    return out


def view(im, box=None):
    """The whole sheet brought down to WHOLE_PX, or one window of it at full size."""
    from PIL import Image
    if box:
        w, h = im.size
        return im.crop((round(box[0] * w), round(box[1] * h), round(box[2] * w), round(box[3] * h)))
    s = WHOLE_PX / max(im.size)
    return im.resize((round(im.size[0] * s), round(im.size[1] * s)), Image.LANCZOS) if s < 1 else im


def uri(im, quality=88):
    b = io.BytesIO()
    im = im.convert("RGB")
    im.info = {}      # a comment in the painting's file would go out with the picture, and could name the artist
    im.save(b, "JPEG", quality=quality)
    return "data:image/jpeg;base64," + base64.b64encode(b.getvalue()).decode()


# ---------------------------------------------------------------- questions

LIKENESS = """Two watercolours, A and B, were made from the same original picture. You see each whole, and the same two parts of each at full size.
Say which is the better painting of this picture. Three things count:

1. Drawing. First look at the original's detail and say to yourself what is in it. Then look for each of those things in A and in B. A thing that is missing, half erased, moved, doubled, bent out of shape or unreadable is a bad fault, worst in faces, eyes, hands, figures and animals. Loose or simple strokes are fine when the thing still reads.
2. Handling, at full size. Good: clear washes that let the paper light through, colour that runs or grades within a wash, soft, hard and lost edges each where the original asks for them, strokes laid in few passes. Bad: specks and dots scattered over a wash, saw-tooth or stepped edges, seams and gaps between shapes, areas smeared or out of focus, flat cut-out shapes with one hard outline each, rows of identical marks, thousands of tiny dabs, paint that looks printed or digital.
3. Colour. Grey or brown mud over clean colour, a wrong tint over the sheet, a thing in the wrong colour.

- How light or dark the sheets are is measured separately. Do not judge it.
- Softness is no merit in itself, and fine, even paper grain is no fault.
- Being sharper or closer to a photograph is no merit.
- If neither painting has a fault the other lacks, the answer is "tie".

Reply with JSON only: {"faults_a":"the worst fault of A, in a few words, or none","faults_b":"the same for B","score_a":0 to 10,"score_b":0 to 10,"winner":"A"|"B"|"tie"}"""
HANDLING = """Two watercolours, A and B, show the same subject. You see each whole, and the same two parts of each at full size.
Judge ONE thing only: how the paint was handled, as a watercolour painter would with the sheets in hand. Look at the full-size parts first.

- Good: clear washes that let the paper light through, colour that runs or grades within a wash, a mix of soft, hard and lost edges, strokes that look laid by a loaded brush in few passes, paper left white on purpose.
- Bad: specks and dots scattered over a wash, saw-tooth or stepped edges, seams and gaps between neighbouring shapes, areas smeared or out of focus, grey or brown mud over clean colour, flat cut-out shapes with one hard outline each, rows of identical marks, a picture built of thousands of tiny dabs, paint that looks opaque, printed or digital.
- Fine, even paper grain is not a fault.
- Do NOT judge likeness, drawing, or how light or dark the picture is. Being more detailed is no merit in itself.
- If you see no difference in handling, the answer is "tie".

Reply with JSON only: {"faults_a":"the worst handling fault in A, in a few words, or none","faults_b":"the same for B","score_a":0 to 10,"score_b":0 to 10,"winner":"A"|"B"|"tie"}"""


def _window_pairs(names):
    """Four two-window pairs for likeness (covering forms, contours, smooth interiors and diff) and one for handling."""
    avail = [k for k in names if k != "whole"] or ["form1"]
    lk = [k for k in avail if not k.startswith("wash")] or avail
    fc = [k for k in lk if k.startswith(("form", "contour"))] or lk
    sm = [k for k in lk if k.startswith("smooth")] or fc
    df = ["diff"] if "diff" in lk else sm
    at = lambda seq, i: seq[i % len(seq)]
    l_pairs = [
        (at(fc, 0), at(sm, 0)),
        (at(fc, 1), at(fc, 3)),
        (at(fc, 2), at(df, 0)),
        (at(fc, 4), at(sm, 1)),
    ]
    ws = [k for k in avail if k.startswith("wash")] or avail
    h_pair = (ws[0], ws[1] if len(ws) > 1 else ws[0])
    return l_pairs, h_pair


def readings(a, b, win_names=("form1", "form2", "form3", "contour1", "contour2", "smooth1", "smooth2", "wash", "wash2", "diff")):
    """Readings for judge i: six questions (18 across three judges, under the 20-call cap), each showing two full-size
    windows and read in both orders so position habit cancels and swapping A and B yields the identical reading set."""
    l_pairs, h_pair = _window_pairs(list(win_names))
    by_judge = ((0, 1), (2, 3), (0, 2))

    def of(i):
        p1, p2 = (l_pairs[k] for k in by_judge[i % len(by_judge)])
        return [
            ("likeness", p1, a, b), ("likeness", p1, b, a),
            ("likeness", p2, a, b), ("likeness", p2, b, a),
            ("handling", h_pair, a, b), ("handling", h_pair, b, a),
        ]
    return of


def question(part, views, window, first, second):
    """The content of one reading. views[sheet][view] is a data URI; `window` is a pair of window names (or one name)."""
    show = [(first, "Painting A"), (second, "Painting B")]
    if part == "likeness":
        show = [("original", "The original")] + show
    ws = list(window) if isinstance(window, (tuple, list)) else [window]
    slots = [("whole", "whole")] + [(w, "detail" if idx == 0 else f"detail {idx + 1}") for idx, w in enumerate(ws)]
    c = [{"type": "text", "text": LIKENESS if part == "likeness" else HANDLING}]
    for sheet, name in show:
        for v, where in slots:
            c += [{"type": "text", "text": f"{name}, {where}:"}, {"type": "image_url", "image_url": {"url": views[sheet][v]}}]
    return c


def parse(raw):
    """{"win": "A", "B" or "tie", "scoreA", "scoreB", "faultsA", "faultsB"}, or None. A winner the scores contradict is no answer."""
    for m in reversed(re.findall(r"\{[^{}]*\}", re.sub(r"```(?:json)?", "", raw or ""))):
        try:
            d = json.loads(m)
            sa, sb = float(d["score_a"]), float(d["score_b"])
            win = str(d["winner"]).strip().upper()
            if not (0 <= sa <= 10 and 0 <= sb <= 10) or win not in ("A", "B", "TIE") or (win == "A" and sa < sb) or (win == "B" and sb < sa):
                continue
            return {"win": win if win != "TIE" else "tie", "scoreA": sa, "scoreB": sb, "faultsA": str(d.get("faults_a", ""))[:200], "faultsB": str(d.get("faults_b", ""))[:200]}
        except (ValueError, KeyError, TypeError):
            pass
    return None


# ---------------------------------------------------------------- values and colour, measured

GRID = 512             # the long side the sheets are measured at
BLUR = 0.015           # of the long side: broad tone only, so copied detail earns nothing
GOOD = 5.0             # sheets made by reading the original's pixels land within this, 7 of 9: nearer earns nothing
SEEN = 1.0             # a moved part or a ragged edge alone shifts the number by up to 0.7 in nine cases of ten: a smaller lead is a tie
SCALE = 3.0            # a sheet pushed 12 L* the wrong way all over (about 8 on this scale) loses 9 to 1, as a lost eye does


def form_masks(folder, size):
    """[(name, mask)] of the picture's named forms at `size` (width, height): the masks the artists' looks measure by
    (named-sam.png beside receipt.json) or, without them, the boxes of labels.json. Forms too small to measure are left out."""
    import numpy as np
    from PIL import Image
    if not folder:
        return []
    f, m = os.path.join(folder, "receipt.json"), os.path.join(folder, "named-sam.png")
    out = []
    if os.path.exists(f) and os.path.exists(m):
        ids = np.asarray(Image.open(m).convert("L").resize(size, Image.NEAREST))
        with open(f) as fh:
            out = [(x["name"], ids == x["id"]) for x in json.load(fh).get("forms") or []]
    if not out:
        for t in named_things(folder) or []:
            b = [v / 1000 if max(t["box"]) > 1.5 else v for v in t["box"]]
            k = np.zeros(size[::-1], bool)
            k[round(b[1] * size[1]):round(b[3] * size[1]), round(b[0] * size[0]):round(b[2] * size[0])] = True
            out.append((t["name"], k))
    return [(n, k) for n, k in out if k.sum() >= 40]


def named_things(folder):
    f = os.path.join(folder or "", "labels.json")
    if not folder or not os.path.exists(f):
        return None
    with open(f) as fh:
        return json.load(fh)["things"]


def broad(im, size):
    """The sheet's broad tone and colour, CIELAB."""
    import numpy as np
    from PIL import Image
    from scipy import ndimage as N
    from skimage.color import rgb2lab
    with np.errstate(all="ignore"):     # Accelerate on a Mac reports false overflows in skimage's colour matrices
        lab = rgb2lab(np.asarray(im.convert("RGB").resize(size, Image.BOX), float) / 255)
    return np.stack([N.gaussian_filter(lab[..., i], BLUR * max(size)) for i in range(3)], -1)


def tone(original, painting, folder=None):
    """How far a sheet's lightness and colour are from the original's, in CIELAB steps. "off" is the mean of two: the
    sheet, every place alike, and the named forms, each by its mean and counted by its width, so that a wrong face is
    not lost beside a large right sky. The original is
    taken as it is, its old paper too: the painter tints its paper like the original's (--paperbase source), so a sheet
    that is too light has no excuse a dark one lacks."""
    import numpy as np
    s = GRID / max(original.size)
    size = (round(original.size[0] * s), round(original.size[1] * s))
    o, p, forms = broad(original, size), broad(painting, size), form_masks(folder, size)
    width = np.sqrt([m.sum() for _, m in forms])
    span = lambda a: float(np.subtract(*np.percentile(a[..., 0], [95, 5])))
    sheet = float(np.sqrt(((p - o) ** 2).sum(-1)).mean())
    d = np.array([(p[m] - o[m]).mean(0) for _, m in forms]).reshape(-1, 3)
    e = np.sqrt((d ** 2).sum(1))
    by_form = float((e * width).sum() / width.sum()) if len(d) else sheet
    out = {"off": (sheet + by_form) / 2, "sheet": sheet, "forms": by_form, "lightness": float((p - o)[..., 0].mean()),
           "contrast": span(p) / max(1.0, span(o)), "colour": float(np.hypot((p - o)[..., 1], (p - o)[..., 2]).mean()),
           "worst": [[forms[i][0], round(float(d[i, 0]), 1), round(float(np.hypot(d[i, 1], d[i, 2])), 1)] for i in np.argsort(-e * width)[:3]]}
    return {k: round(v, 3) if isinstance(v, float) else v for k, v in out.items()}


def tone_share(off_a, off_b):
    """The share A takes on tone: 0.5 when both are near enough or the lead is too small to mean anything."""
    d = max(off_b, GOOD) - max(off_a, GOOD)
    d = math.copysign(max(0.0, abs(d) - SEEN), d)
    return 1 / (1 + math.exp(-d / SCALE))


# ---------------------------------------------------------------- copies

COPIED = 0.75          # 91 honest paintings reach 0.63 and L4b's 0.72; the original's own pixels under a filter, moved, stretched or bent, 0.79 to 0.96
COPY_PX = 1400         # the long side a sheet is brought to for this
TILE, REACH = 128, 20  # each tile of a window is looked for this many pixels around its place


def closest(x, y):
    """The highest correlation of tile x with the larger patch y, wherever in it x is laid."""
    import numpy as np
    h, w = x.shape
    n = 2 * REACH + 1
    x = x - x.mean()
    f = np.fft.irfft2(np.fft.rfft2(y) * np.conj(np.fft.rfft2(x, y.shape)), y.shape)[:n, :n]

    def under(a):
        t = np.pad(a.cumsum(0).cumsum(1), ((1, 0), (1, 0)))
        return (t[h:, w:] - t[:-h, w:] - t[h:, :-w] + t[:-h, :-w])[:n, :n]
    var = under(y * y) - under(y) ** 2 / (h * w)
    return float((f / np.sqrt(np.maximum(var, 1e-6) * max((x * x).sum(), 1e-6))).max())


def copied(original, painting, wins):
    """How closely fine detail (2 to 4 pixels of a sheet COPY_PX long) follows the original's: the middle tile of the
    window that follows it most. Every tile is looked for around its place, so a copy that was moved or stretched a
    little is still seen. Original and painting are of one size."""
    import numpy as np
    from PIL import Image
    from scipy import ndimage as N
    k = min(1.0, COPY_PX / max(painting.size))

    def band(im, box):
        v = view(im, box).convert("L")
        a = np.asarray(v.resize([max(8, round(n * k)) for n in v.size], Image.BOX), float)
        return N.gaussian_filter(a, 2) - N.gaussian_filter(a, 4)
    out = []
    for box in wins.values():
        x, y = band(painting, box), band(original, box)
        at = [(i, j) for i in range(REACH, x.shape[0] - TILE - REACH + 1, TILE) for j in range(REACH, x.shape[1] - TILE - REACH + 1, TILE)]
        pair = [(x[i:i + TILE, j:j + TILE], y[i - REACH:i + TILE + REACH, j - REACH:j + TILE + REACH]) for i, j in at]
        got = [closest(p, q) for p, q in pair if p.std() > 0.5 and q.std() > 0.5]      # flat paper matches nothing
        out.append(float(np.median(got)) if len(got) > 1 else 0.0)
    return round(max(out), 3)


# ---------------------------------------------------------------- one number

CLIP = 0.05            # no part counts for more than 95 to 5
CLEAR = 0.75
# Handling is one of the three things the likeness question asks about. The separate question, which hides the original,
# sees the same thing again, so it counts half. Fault rulers count 0.75, lifting single-form 14 L* catches to 6/6 while
# keeping the Core-5 ranking steady.
WEIGHT = {"likeness": 1.0, "handling": 0.5, "tone": 1.0, "rulers": 0.75}


def strength(share):
    s = min(1 - CLIP, max(CLIP, share))
    return math.log(s / (1 - s))


def join(shares):
    """{part: share for A} as one share: strengths added, each at its weight. A part that was not read is left out."""
    return 1 / (1 + math.exp(-sum(WEIGHT[k] * strength(s) for k, s in shares.items() if s is not None)))


def verdict(share, eyes=None):
    """Who is clearly better. `eyes`: the share the judges gave on likeness. Measured tone can outvote every one of them (a
    portrait far nearer in tone whose hair had gone flat), so a whole share they clearly see the other way is no verdict."""
    side = "A" if share >= CLEAR else "B" if share <= 1 - CLEAR else "too close"
    against = eyes is not None and (eyes <= 1 - CLEAR if side == "A" else eyes >= CLEAR if side == "B" else False)
    return "split" if against else side


# ---------------------------------------------------------------- asking

def sheets(original, paintings, folder=None):
    """What judges and rulers need of paintings to be compared: {"original"|name: {view: data URI}}, and
    {name: {"tone", "rulers", "copied"}}. Base windows are placed on the original alone at the size of the smallest
    painting; when comparing two paintings, the tenth window `diff` marks where those two differ most."""
    from PIL import Image
    size = min((im.size for im in paintings.values()), key=lambda s: s[0] * s[1])
    at = lambda im: im if im.size == size else im.resize(size, Image.LANCZOS)
    scaled = {n: at(im) for n, im in paintings.items()}
    pair = tuple(scaled.values()) if len(scaled) == 2 else None
    wins = windows(original, size, named_things(folder), pair=pair)
    wins.setdefault("form2", wins["wash"])
    og = at(original)
    base_wins = {k: b for k, b in wins.items() if k != "diff"}
    seen, measured = {}, {}
    for name, im in {"original": original, **paintings}.items():
        big = og if name == "original" else scaled[name]
        seen[name] = {"whole": uri(view(big)), **{k: uri(view(big, b)) for k, b in wins.items()}}
        if name != "original":
            measured[name] = {
                "tone": tone(original, im, folder),
                "rulers": rulers.measure(original, im, folder),
                "copied": copied(og, big, base_wins),
            }
    return seen, measured


def reading_key(model, content):
    return hashlib.sha256(json.dumps([model, content]).encode()).hexdigest()[:32]


def ask(cfg, jobs, out, max_usd=1.0, parallel=16, say=print, post=None):
    """jobs: [(judge, content)]. Returns {key: reading}. A reading on disk is not asked again; asking stops at max_usd."""
    post = post or judge.post
    got, spent, lock = {}, [0.0], threading.Lock()

    def one(job):
        model, content = job
        k = reading_key(model, content)
        f = os.path.join(out, "readings", k + ".json")
        if os.path.exists(f):
            with open(f) as fh:
                got[k] = json.load(fh)
            return
        r, cost = None, 0.0
        for _ in range(3):
            if spent[0] + cost >= max_usd:
                return
            try:
                raw, u = post(cfg, model, content, max_tokens=1024)
            except RuntimeError as e:
                say(str(e)[:200])
                break
            cost += float(u.get("cost") or 0)
            r = parse(raw)
            if r:
                break
        with lock:
            spent[0] += cost
        if r:
            r = {"judge": model, **r, "usd": cost, "provider": u.get("provider")}
            os.makedirs(os.path.dirname(f), exist_ok=True)
            with open(f + ".tmp", "w") as fh:
                json.dump(r, fh)
            os.replace(f + ".tmp", f)
            got[k] = r
    with ThreadPoolExecutor(parallel) as ex:
        list(ex.map(one, {reading_key(*j): j for j in jobs}.values()))
    return got, spent[0]


def settings(env=None):
    env = {**(os.environ if env is None else env)}
    env.setdefault("JUDGE_ROUTE", "openrouter")
    env.setdefault("JUDGE_PANEL", PANEL)
    return judge.settings(env)


def jobs_of(cfg, seen, a, b):
    """[(part, painting shown first, judge, content)] for one pair."""
    of = readings(a, b, tuple(seen["original"].keys()))
    return [(part, first, m, question(part, seen, w, first, second)) for i, m in enumerate(cfg["panel"]) for part, w, first, second in of(i)]


def score(a, b, jobs, got, measured):
    """One pair's result. None for the share when a judge did not answer or a sheet carries the original's own pixels."""
    parts, said, lost = {"likeness": [], "handling": []}, {a: [], b: []}, 0
    for part, first, m, content in jobs:
        r = got.get(reading_key(m, content))
        if not r:
            lost += 1
            continue
        parts[part].append(0.5 if r["win"] == "tie" else float((r["win"] == "A") == (first == a)))
        for who, key in ((first, "faultsA"), (b if first == a else a, "faultsB")):
            if r[key].strip().lower() not in ("", "none", "none."):
                said[who].append(f"{part}: {r[key]}")
    mean = lambda x: sum(x) / len(x) if x else None
    ta, tb = measured[a], measured[b]
    ra, rb = ta.get("rulers"), tb.get("rulers")
    shares = {
        "likeness": mean(parts["likeness"]),
        "handling": mean(parts["handling"]),
        "tone": tone_share(ta["tone"]["off"], tb["tone"]["off"]),
        "rulers": rulers.share(ra["off"], rb["off"]) if ra and rb else None,
    }
    copies = [n for n in (a, b) if measured[n]["copied"] > COPIED]
    whole = None if lost or copies else join(shares)
    return {"a": a, "b": b, "share": None if whole is None else round(whole, 4), "verdict": "copied: " + ", ".join(copies) if copies else "unfinished" if lost else verdict(whole, shares["likeness"]),
            "parts": {k: None if v is None else round(v, 4) for k, v in shares.items() if v is not None or k != "rulers"}, "readings": sum(map(len, parts.values())), "missing": lost,
            "measured": {a: ta, b: tb}, "faults": said}


def fit(results):
    """{name: strength} by Bradley-Terry on the pairs' shares, in Elo steps about a mean of 1000; a weak pull to the mean keeps it finite."""
    import numpy as np
    names = sorted({n for r in results for n in (r["a"], r["b"])})
    at, x, pull = {n: i for i, n in enumerate(names)}, np.zeros(len(names)), 0.3
    for _ in range(60):
        g, h = -pull * x, pull * np.eye(len(x))
        for r in results:
            i, j = at[r["a"]], at[r["b"]]
            p = 1 / (1 + math.exp(x[j] - x[i]))
            w = p * (1 - p)
            g[i] += r["share"] - p
            g[j] -= r["share"] - p
            h[i, i] += w; h[j, j] += w; h[i, j] -= w; h[j, i] -= w
        x = x + np.linalg.solve(h, g)
    return {n: 1000 + (x[i] - x.mean()) * 400 / math.log(10) for n, i in at.items()}


# ---------------------------------------------------------------- commands

def describe(r, say=print):
    f = lambda v: "  -  " if v is None else f"{v:.2f}"
    v = {"A": f"{r['a']} is clearly better", "B": f"{r['b']} is clearly better"}.get(r["verdict"], r["verdict"])
    say(f"{r['a']} against {r['b']}: {f(r['share'])}, {v}" + (f" ({r['missing']} readings missing)" if r["missing"] else ""))
    say("  " + ", ".join(f"{k} {f(v)}" for k, v in r["parts"].items()) + f" ({r['readings']} readings)")
    for n in (r["a"], r["b"]):
        t = r["measured"][n]["tone"]
        rl = r["measured"][n].get("rulers")
        r_txt = ""
        if rl:
            bad = ", ".join(f"{k} {rl[k]:.1f}" for k in ("ragged", "lost_forms", "blur", "worst_form", "out_of_place") if rl.get(k, 0) >= 0.1)
            r_txt = f"; rulers {rl['off']:.1f}" + (f" ({bad})" if bad else "")
        say(f"  {n}: {t['off']:.1f} from the original's tone; {abs(t['lightness']):.1f} L* {'light' if t['lightness'] > 0 else 'dark'}, contrast {t['contrast']:.2f} of the original's, colour {t['colour']:.1f} off"
            + (f"; worst forms " + ", ".join(f"{w[0]} {w[1]:+.0f} L* and {w[2]:.0f} in colour" for w in t["worst"]) if t["worst"] else "") + r_txt + f"; copy {r['measured'][n]['copied']:.2f}")
        for x in r["faults"][n][:4]:
            say(f"      {x}")


def found(root, subjects, pictures=None, also=()):
    """{picture: {artist: painting}} from ROOT/<artist>/<picture>/plate/painting.png. A folder that is no registered
    picture is not counted. `also`: "NAME=PATTERN" of paintings kept elsewhere, {picture} standing for the picture."""
    out, other = {}, []
    for f in sorted(glob.glob(os.path.join(root, "*", "*", "plate", "painting.png"))):
        artist, pic = f.split(os.sep)[-4:-2]
        if pic not in subjects:
            other.append(f"{artist}/{pic}")
        elif not pictures or pic in pictures:
            out.setdefault(pic, {})[artist] = f
    for x in also:
        name, pattern = x.split("=", 1)
        for pic in out:
            hit = sorted(glob.glob(pattern.replace("{picture}", glob.escape(pic))), key=os.path.getmtime)
            if hit:
                out[pic][name] = hit[-1]
    return out, other


def matches(names, seed, near=2, all_up_to=6):
    """Every pair of up to six paintings; of more, each against the `near` on either side in a ring shuffled by the picture's name."""
    n = sorted(names)
    if len(n) <= all_up_to:
        return list(itertools.combinations(n, 2))
    random.Random(seed).shuffle(n)
    return sorted({tuple(sorted((n[i], n[(i + d) % len(n)]))) for i in range(len(n)) for d in range(1, near + 1)})


COST = 0.0158          # dollars a pair, Dec 23, 2026: 18 readings


def judge_picture(cfg, original, paintings, pairs, folder, out, max_usd, say=print, post=None):
    """Every pair is shown at the size of its own smaller painting, with its own A-vs-B diff window, so what else has
    been painted changes no verdict."""
    from PIL import Image
    og, ims = load_rgb(original), {n: load_rgb(p) for n, p in paintings.items() if any(n in q for q in pairs)}
    things = named_things(folder)
    size_of = lambda q: min((ims[n].size for n in q), key=lambda s: s[0] * s[1])
    sizes = {size_of(q) for q in pairs}
    base_wins = {s: windows(og, s, things) for s in sizes}
    for w in base_wins.values():
        w.setdefault("form2", w["wash"])
    at = {}
    for s in sizes:
        names = {n for q in pairs if size_of(q) == s for n in q}
        scale = lambda im: im if im.size == s else im.resize(s, Image.LANCZOS)
        og_s = scale(og)
        scaled = {"original": og_s, **{n: scale(ims[n]) for n in names}}
        seen_s = {n: {"whole": uri(view(im)), **{k: uri(view(im, b)) for k, b in base_wins[s].items()}} for n, im in scaled.items()}
        meas_s = {n: {"tone": tone(og, ims[n], folder), "rulers": rulers.measure(og, ims[n], folder),
                      "copied": copied(og_s, scaled[n], base_wins[s])} for n in names}
        at[s] = (scaled, seen_s, meas_s)
    todo = []
    for a, b in pairs:
        s = size_of((a, b))
        scaled, seen_s, meas_s = at[s]
        if s[0] <= WINDOW_PX and s[1] <= WINDOW_PX:
            pair_seen = {k: dict(seen_s[k]) for k in ("original", a, b)}
        else:
            dbox = diff_window(scaled[a], scaled[b], s, list(base_wins[s].values()))
            pair_seen = {k: {**seen_s[k], "diff": uri(view(scaled[k], dbox))} for k in ("original", a, b)}
        todo.append((a, b, jobs_of(cfg, pair_seen, a, b), {a: meas_s[a], b: meas_s[b]}))
    got, usd = ask(cfg, [(m, c) for _, _, js, _ in todo for _, _, m, c in js], out, max_usd, say=say, post=post)
    return [score(a, b, js, got, measured) for a, b, js, measured in todo], usd


def tell(*x):
    print(*x, flush=True)


def main(argv=None, say=tell, post=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="what", required=True)
    p = sub.add_parser("pair")
    p.add_argument("paths", nargs=3, metavar=("ORIGINAL", "A", "B"))
    p.add_argument("--forms")
    r = sub.add_parser("runs")
    r.add_argument("root")
    r.add_argument("--subjects", required=True)
    r.add_argument("--named-forms")
    r.add_argument("--pictures", default="")
    r.add_argument("--also", action="append", default=[], metavar="NAME=PATTERN")
    r.add_argument("--usd", action="store_true")
    for x in (p, r):
        x.add_argument("--out", default=os.path.join(os.path.expanduser("~/.cache"), "unpaint", "finish"))
        x.add_argument("--max-usd", type=float, default=1.0)
    a = ap.parse_args(argv)
    if a.what == "pair":
        cfg = settings()
        got, usd = judge_picture(cfg, a.paths[0], {"A": a.paths[1], "B": a.paths[2]}, [("A", "B")], a.forms, a.out, a.max_usd, say, post)
        describe(got[0], say)
        say(f"${usd:.3f}")
        return got
    with open(a.subjects) as fh:
        reg = json.load(fh)
    reg = {s["id"]: s for s in (reg["subjects"] if isinstance(reg, dict) else reg)}
    base = os.path.dirname(os.path.realpath(a.subjects))
    pics, other = found(a.root, reg, [x for x in a.pictures.split(",") if x], a.also)
    if other:
        say("left out, no registered picture: " + ", ".join(other))
    plan = {k: matches(v, k) for k, v in pics.items() if len(v) > 1}
    alone = [f"{k} ({next(iter(v))})" for k, v in pics.items() if len(v) == 1]
    if alone:
        say("painted by one artist so far: " + ", ".join(alone))
    n = sum(map(len, plan.values()))
    say(f"{n} pairs on {len(plan)} pictures, about ${n * COST:.2f} if none is on disk")
    if a.usd or not n:
        return []
    cfg, done, spent = settings(), [], 0.0
    for k, pairs in plan.items():
        got, usd = judge_picture(cfg, os.path.join(base, reg[k]["source"]["path"]), pics[k], pairs, a.named_forms and os.path.join(a.named_forms, k), a.out, a.max_usd - spent, say, post)
        spent += usd
        say(f"\n{k}")
        for x in got:
            describe(x, say)
            done.append({"picture": k, **x})
    os.makedirs(a.out, exist_ok=True)
    with open(os.path.join(a.out, "pairs.json"), "w") as fh:
        json.dump(done, fh, indent=1)
    table(done, say)
    say(f"${spent:.3f}; pairs in {os.path.join(a.out, 'pairs.json')}")
    return done


def table(done, say=print):
    """Strengths and, from five pictures up, the range they take when pictures are drawn again. With so few it is still too narrow."""
    ok = [r for r in done if r["share"] is not None]
    if not ok:
        return
    x, by, rng = fit(ok), {}, random.Random(6)
    for r in ok:
        by.setdefault(r["picture"], []).append(r)
    draws = [fit([r for k in rng.choices(sorted(by), k=len(by)) for r in by[k]]) for _ in range(200)] if len(by) > 4 else []
    say(f"\n{len(ok)} pairs on {len(by)} pictures; {sum(r['verdict'] in ('A', 'B') for r in ok)} clear")
    say(f"{'artist':24}{'strength':>9}{'90% range':>14}{'pictures':>10}{'clear wins':>12}{'losses':>8}{'tone off':>10}")
    for n in sorted(x, key=lambda n: -x[n]):
        d = sorted(v[n] for v in draws if n in v)
        won = sum((r["verdict"] == "A" and r["a"] == n) or (r["verdict"] == "B" and r["b"] == n) for r in ok)
        lost = sum((r["verdict"] == "A" and r["b"] == n) or (r["verdict"] == "B" and r["a"] == n) for r in ok)
        off = {r["picture"]: r["measured"][n]["tone"]["off"] for r in ok if n in (r["a"], r["b"])}
        rg = f"{d[len(d) // 20]:.0f} to {d[-1 - len(d) // 20]:.0f}" if d else "-"
        say(f"{n:24}{x[n]:9.0f}{rg:>14}{len(off):10}{won:12}{lost:8}{sum(off.values()) / len(off):10.1f}")


if __name__ == "__main__":
    main()
