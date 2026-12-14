"""Figures for bench/docs/rules.md, from one real 0.6 L4 run (Codex Astra 6.3, Prout).
Writes docs/img/rules/{looks,region-look,stages,budget,eyes-only}.webp.
Run: python3 scripts/readme/make-rules-figures.py [--run RUN_DIR] [--out DIR]
RUN_DIR defaults to $UNPAINT_WORK/06-bench-runs/prout--astra63-m--L4 (UNPAINT_WORK defaults to <checkout>/work).
Needs Pillow with WebP.
"""
import argparse, json, os
from PIL import Image, ImageDraw, ImageFont

REPO = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
WORK = os.environ.get("UNPAINT_WORK", os.path.join(REPO, "work"))
ap = argparse.ArgumentParser()
ap.add_argument("--run", default=os.path.join(WORK, "06-bench-runs", "prout--astra63-m--L4"))
ap.add_argument("--out", default=os.path.join(REPO, "docs", "img", "rules"))
A = ap.parse_args()
os.makedirs(A.out, exist_ok=True)

BG, INK, GREY, PAID, FREE, BAD, GOOD = (255, 255, 255), (30, 30, 30), (120, 120, 120), (58, 110, 165), (200, 200, 200), (176, 58, 46), (46, 125, 50)


def font(size, bold=False):
    for f in (["/System/Library/Fonts/Supplemental/Arial Bold.ttf"] if bold else []) + ["/System/Library/Fonts/Supplemental/Arial.ttf", "DejaVuSans.ttf"]:
        try:
            return ImageFont.truetype(f, size)
        except OSError:
            pass
    return ImageFont.load_default()


def save(im, name):
    p = os.path.join(A.out, name)
    im.save(p, "WEBP", quality=80, method=6)
    print(p, im.size, os.path.getsize(p) // 1024, "KB")


looks = [json.loads(l) for l in open(os.path.join(A.run, "author", "looks.jsonl"))]
looks = [l for l in looks if "look" in l]
cmd = open(os.path.join(A.run, "author", "look-paints", "1-1.command.txt")).read()
sheet_mm = float(cmd.split("--sheetmm ")[1].split()[0])
final = Image.open(os.path.join(A.run, "plate", "painting.png")).convert("RGB")


def look_tile(l, h):
    """The model's own dried sheet for one look: the whole sheet, or the region it asked for."""
    n = l["look"]
    im = Image.open(os.path.join(A.run, "author", "look-paints", f"{n}-{n}", "painting.png")).convert("RGB")
    reg = l["ask"]["region"]
    if reg:
        s = im.width / sheet_mm
        x0, y0, x1, y1 = reg["box"]
        im = im.crop((int(x0 * s), int(y0 * s), int(x1 * s), int(y1 * s)))
    return im


# 1. every look in order, then the final
TH, TW, PAD, LAB = 330, 240, 16, 76
tiles = [(f"look {l['look']}", f"{'whole sheet' if not l['ask']['region'] else 'region'} · {l['cost']:g}", look_tile(l, TH)) for l in looks]
tiles.append(("final", "full size · 0", final))
cols = 5
rows = (len(tiles) + cols - 1) // cols
im = Image.new("RGB", (cols * TW + (cols + 1) * PAD, rows * (TH + LAB) + (rows + 1) * PAD), BG)
d = ImageDraw.Draw(im)
spent = 0.0
for i, (a, b, t) in enumerate(tiles):
    r, c = divmod(i, cols)
    x, y = PAD + c * (TW + PAD), PAD + r * (TH + LAB + PAD)
    t = t.copy()
    t.thumbnail((TW, TH), Image.LANCZOS)
    im.paste(t, (x + (TW - t.width) // 2, y + (TH - t.height) // 2))
    if a != "final":
        spent += looks[i]["cost"]
    d.text((x, y + TH + 6), a, fill=INK, font=font(20, True))
    d.text((x, y + TH + 30), b, fill=GREY, font=font(16))
    if a != "final":
        d.text((x, y + TH + 50), f"used {spent:.2f} of 3", fill=GREY, font=font(16))
save(im, "looks.webp")

# 2. what a region look shows the model: its sheet, the source and the middle study, at native size
reg = next(l for l in looks if l["ask"]["region"])
b = Image.open(os.path.join(A.run, "author", "looks", str(reg["look"]), "beside.png")).convert("RGB")
b.thumbnail((1600, 1600), Image.LANCZOS)
save(b, "region-look.webp")

# 3. stages.png of the last whole-sheet look: the order of the work
last = [l for l in looks if not l["ask"]["region"]][-1]
s = Image.open(os.path.join(A.run, "author", "looks", str(last["look"]), "stages.png")).convert("RGB")
s.thumbnail((1600, 1600), Image.LANCZOS)
save(s, "stages.webp")

# 4. the budget: 3 units; this run's spend; what 3 units buys
W, H, X0, BW = 1400, 330, 40, 1320
im = Image.new("RGB", (W, H), BG)
d = ImageDraw.Draw(im)
u = BW / 3.0
LIGHT = (120, 165, 212)


def bar(y, parts, title):
    d.text((X0, y - 30), title, fill=INK, font=font(20, True))
    x = X0
    for cost, label, col in parts:
        w = cost * u
        d.rectangle((x, y, x + w - 2, y + 44), fill=col)
        if label and w > 30:
            d.text((x + 6, y + 12), label, fill=BG if col != FREE else INK, font=font(16))
        x += w
    d.rectangle((X0, y, X0 + BW, y + 44), outline=INK, width=2)


bar(50, [(0.3, f"{i + 1}", PAID) for i in range(10)], "3 units = 10 half-size looks of the whole sheet (0.3 each)")
run = [(l["cost"], f"{l['look']}" if not l["ask"]["region"] else "", PAID if not l["ask"]["region"] else LIGHT) for l in looks]
bar(150, run + [(3.0 - sum(l["cost"] for l in looks), "not used", FREE)], f"Astra 6.3 on Prout: 4 whole-sheet looks (dark) + 5 region looks (light) = {sum(l['cost'] for l in looks):.2f} units")
d.text((X0, 230), "Other prices: whole sheet at full size 1.0 · region (full size) 1.0 × its share of the sheet · stopped after a stage: its share · at least 0.05 · show the source again 0.05 · zoom on the source 0", fill=GREY, font=font(16))
ses = json.load(open(os.path.join(A.run, "run.json")))["author"]["session"]
d.text((X0, 262), f"Clock: 60 minutes of the model's own time. Waiting for the painter doesn't count (this run: {ses['ownMinutes']:g} min own, {ses['waitMinutes']:g} min waiting). Hard stop at 3 hours.", fill=GREY, font=font(16))
save(im, "budget.webp")

# 5. eyes only
im = Image.new("RGB", (1400, 380), BG)
d = ImageDraw.Draw(im)
thumb = Image.open(os.path.join(A.run, "plate", "source.jpg")).convert("RGB")
thumb.thumbnail((240, 300), Image.LANCZOS)
cx = 700 - thumb.width // 2
im.paste(thumb, (cx, 40))
d.text((cx, 40 + thumb.height + 8), "inputs/source.png", fill=INK, font=font(16))


SYM = next((ImageFont.truetype(f, 28) for f in ["/System/Library/Fonts/Supplemental/Arial Unicode.ttf", "DejaVuSans.ttf"] if os.path.exists(f) or "/" not in f), font(28))


def box(x, y, title, sub, col, mark):
    d.rounded_rectangle((x, y, x + 380, y + 150), radius=14, outline=col, width=4)
    d.text((x + 20, y + 16), mark, fill=col, font=SYM)
    d.text((x + 56, y + 18), title, fill=col, font=font(24, True))
    for i, line in enumerate(sub):
        d.text((x + 20, y + 62 + i * 26), line, fill=INK, font=font(17))


box(60, 110, "Looking: allowed", ["The model opens it in its own", "image viewer, like a painter", "glancing at the reference."], GOOD, "✓")
box(960, 110, "Reading it with code: not", ["python, node, cat, cp are refused", "by the OS sandbox (EPERM)", "and the run is flagged."], BAD, "✗")
d.line((440, 185, cx - 10, 185), fill=GOOD, width=4)
d.line((cx + thumb.width + 10, 185, 960, 185), fill=BAD, width=4)
save(im, "eyes-only.webp")
