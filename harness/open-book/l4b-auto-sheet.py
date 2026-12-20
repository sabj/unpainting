"""Comparison sheets for L4B Auto: the same sheet and the same named-form crops from several paintings, side by side.
usage: l4b-auto-sheet.py --subject ID --forms forms.json --out DIR LABEL=IMAGE [LABEL=IMAGE ...]
Writes whole.jpg and one form-N-<name>.jpg per named form, each under 2,400 px wide. Crops are taken at each
image's own resolution and shown at one size (the largest crop's, capped).
"""
import argparse, json, os
from PIL import Image, ImageDraw, ImageFont

ap = argparse.ArgumentParser()
ap.add_argument('--subject', required=True); ap.add_argument('--forms', required=True); ap.add_argument('--out', required=True)
ap.add_argument('--note', default=''); ap.add_argument('items', nargs='+')
a = ap.parse_args()
items = [(s.split('=', 1)[0], Image.open(s.split('=', 1)[1]).convert('RGB')) for s in a.items]
forms = json.load(open(a.forms))['subjects'][a.subject]['forms']
os.makedirs(a.out, exist_ok=True)
try: font = ImageFont.truetype('/System/Library/Fonts/Helvetica.ttc', 15)
except Exception: font = ImageFont.load_default()
MAXW, GAP, TOP = 2380, 8, 24

def sheet(tiles, name, note=''):
    n = len(tiles); w = min((MAXW - GAP * (n - 1)) // n, max(max(t.width for _, t in tiles), 560))
    h = max(round(t.height * w / t.width) for _, t in tiles)
    out = Image.new('RGB', (w * n + GAP * (n - 1), h + TOP + (18 if note else 0)), (250, 248, 244)); d = ImageDraw.Draw(out)
    for i, (label, t) in enumerate(tiles):
        x = i * (w + GAP); out.paste(t.resize((w, round(t.height * w / t.width)), Image.LANCZOS), (x, TOP)); d.text((x + 2, 4), label, fill=(20, 20, 20), font=font)
    if note: d.text((2, h + TOP + 2), note, fill=(90, 90, 90), font=font)
    out.save(os.path.join(a.out, name), quality=90)

sheet(items, 'whole.jpg', a.note)
for f in forms:
    x0, y0, x1, y1 = f['box']
    tiles = [(label, im.crop((round(x0 * im.width), round(y0 * im.height), round(x1 * im.width), round(y1 * im.height)))) for label, im in items]
    sheet(tiles, f"form-{f['n']}-{f['name'].replace(' ', '-').replace('/', '-')}.jpg", f"{f['name']}: {f.get('mustShow', '')}"[:260])
