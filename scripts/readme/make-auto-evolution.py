"""auto-evolution.svg: Auto's painting quality and human-ness, 0.1 -> 0.6, and what each change was worth.
Reads ramp-elo.json (Auto releases + cross-renders), elo-h2h.json (the model ladder) and era-best.json (the best model of a
release, where measured on this scale: hollow stars); writes docs/img/auto-evolution.svg.
Run: python3 scripts/readme/make-auto-evolution.py [--ramp PATH] [--h2h PATH] [--out PATH] [--write-era-best]   (bench06-release.py calls it)
"""
import argparse, json, math, os

REPO = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
ap = argparse.ArgumentParser()
ap.add_argument("--ramp", default=f"{REPO}/bench/elo06/ramp/ramp-elo.json")
ap.add_argument("--h2h", default=f"{REPO}/bench/elo06/elo-h2h.json")
ap.add_argument("--out", default=f"{REPO}/docs/img/auto-evolution.svg")
ap.add_argument("--md", default=f"{REPO}/bench/elo06/ramp/ramp-elo.md", help="the ramp table for readers")
MAIN = os.path.dirname(os.path.dirname(REPO)) if os.path.basename(os.path.dirname(REPO)) == "work" else REPO
ap.add_argument("--s052", default=f"{MAIN}/work/06-scores/scores-052-open2/results.json",
                help="the 0.5.2 model runs scored by the 0.6 judges against Auto 0.5.2 (quality only is pairwise)")
ap.add_argument("--era-best", default=f"{REPO}/bench/elo06/ramp/era-best.json",
                help="best model per release on this scale: [{release, model, label, q: {elo, ci95}, p: {elo, ci95} | null, how}]")
ap.add_argument("--write-era-best", action="store_true", help="recompute the 0.6 and 0.5.2 entries of --era-best first")
A = ap.parse_args()
d = json.load(open(A.ramp)); P = d["players"]
st = {(w["from"], w["to"]): w for w in d["waterfall"]}
h2h = {(p["author"], p["level"]): p["h2h"] for p in json.load(open(A.h2h))["players"]}
a62, a63 = h2h[("astra-m", "L4")], h2h[("astra63-m", "L4")]
g = lambda a, b, k: st[(a, b)][k]
rows = [
    ("Early versions (0.1 → 0.3)", "Both", g("0.1.0", "0.2.1", "q") + g("0.2.1", "0.3.0", "q"), g("0.1.0", "0.2.1", "p") + g("0.2.1", "0.3.0", "p")),
    ("0.4: new paint engine", "Engine", g("0.3.0", "x1", "q"), g("0.3.0", "x1", "p")),
    ("0.4: real studies, forms, drawing", "Prep", g("x1", "0.4.0", "q"), g("x1", "0.4.0", "p")),
    ("0.5: new paint engine", "Engine", g("0.4.0", "0.5.2", "q"), g("0.4.0", "0.5.2", "p")),
    ("0.6: new drawing", "Prep", g("0.5.2", "x2", "q"), g("0.5.2", "x2", "p")),
    ("0.6: new paint engine", "Engine", g("x2", "0.6", "q"), g("x2", "0.6", "p")),
    ("A newer model (Astra 6.2 → 6.3)", "Model", a63["q"]["elo"] - a62["q"]["elo"], a63["p"]["elo"] - a62["p"]["elo"]),
]
FLAGS = {"0.1": ("can’t see", "the target"), "0.4": ("washes only from", "studies, not target"),
         "0.5.2": ("no pixel help", "for model scripts"), "0.6": ("L4 can look,", "can't read pixels;", "same pictures for all")}


def elo_share(ws):   # elo3.py: one match per painting scored by its win share, one half-win prior, logit of the pooled share
    s = (sum(ws) + 0.5) / (len(ws) + 1)
    return 400 * math.log10(s / (1 - s))


def entry_052():
    """0.5.2's best model: each painting's quality win share against Auto 0.5.2 (the 0.6 judges), placed through Auto 0.5.2's
    ramp Elo. The 0.5.2 runs have no pairwise process readings against Auto, so quality only."""
    import random
    cells = {}
    for p in json.load(open(A.s052))["paintings"]:
        q = p.get("quality") or {}
        if p.get("author") not in (None, "auto") and q.get("winPct") is not None:
            cells.setdefault((p["label"].rsplit(" ", 1)[0], p["level"]), []).append(q["winPct"] / 100)
    (name, lvl), ws = max(cells.items(), key=lambda kv: sum(kv[1]) / len(kv[1]))
    base, rnd = P["0.5.2"]["q"]["elo"], random.Random(6)
    bs = sorted(elo_share([rnd.choice(ws) for _ in ws]) for _ in range(2000))
    return {"release": "0.5.2", "model": f"{name} {lvl}", "label": f"{name.split(' (')[0].split()[-1]} {lvl}",
            "q": {"elo": round(base + elo_share(ws)), "ci95": [round(base + bs[50]), round(base + bs[1949])]}, "p": None,
            "how": f"quality win share {100 * sum(ws) / len(ws):.1f}% over {len(ws)} paintings against Auto 0.5.2 (0.6 judges, "
                   f"scores-052-open2), added to Auto 0.5.2's ramp quality Elo {base}; no process readings against Auto"}


if A.write_era_best:   # refresh the entries this script can measure; entries for other releases are kept
    keep = [e for e in json.load(open(A.era_best))] if os.path.isfile(A.era_best) else []
    new = [{"release": "0.6", "model": "Codex Astra 6.3 (medium) L4", "label": "Astra 6.3 L4",
            "q": {k: a63["q"][k] for k in ("elo", "ci95")}, "p": {k: a63["p"][k] for k in ("elo", "ci95")},
            "how": "best L4 painter on the head-to-head ladder (elo-h2h.json)"}, entry_052()]
    out = [e for e in keep if e["release"] not in {n["release"] for n in new}] + new
    json.dump(sorted(out, key=lambda e: [int(x) for x in e["release"].split(".")]), open(A.era_best, "w"), indent=1, ensure_ascii=False)
    print(f"wrote {A.era_best}")
BEST = json.load(open(A.era_best)) if os.path.isfile(A.era_best) else []   # best model of a release, where measured on this scale

W, H, F = 980, 870, "-apple-system,Helvetica,Arial,sans-serif"
QC, PC, FC = "#4ea8de", "#f0a04b", "#ff7b72"   # on the dark panel the 0.6 leaderboard chart uses
KC = {"Engine": "#52b788", "Prep": "#c77dff", "Both": "#8e8e93", "Model": "#f4d35e"}
s = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" font-family="{F}" font-size="15"><rect width="{W}" height="{H}" rx="10" fill="#29292c"/>']
rel = ["0.1.0", "0.2.1", "0.3.0", "0.4.0", "0.5.2", "0.6"]; lab = ["0.1", "0.2.1", "0.3", "0.4", "0.5.2", "0.6"]
x0, x1, yT, yB, lo, hi = 70, 700, 60, 360, 400, 1400
X = lambda i: x0 + i * (x1 - x0) / (len(rel) - 1); Y = lambda v: yB - (v - lo) / (hi - lo) * (yB - yT)
s.append('<text x="20" y="32" font-size="19" font-weight="700" fill="#f4f4f5">How Auto got better, 0.1 → 0.6</text>')
for v in range(lo, hi + 1, 100):
    s.append(f'<line x1="{x0}" x2="{x1}" y1="{Y(v):.0f}" y2="{Y(v):.0f}" stroke="#3d3d42"/><text x="{x0-8}" y="{Y(v)+4:.0f}" text-anchor="end" fill="#a9a9b1" font-size="12">{v}</text>')
for i, l in enumerate(lab):
    s.append(f'<text x="{X(i):.0f}" y="{yB+30}" text-anchor="middle" fill="#d2d2d7">{l}</text>')
    if l in FLAGS:
        s += [f'<text x="{X(i):.0f}" y="{yB+52+15*j}" text-anchor="middle" fill="{FC}" font-size="11.5">{"⚑ " if j == 0 else ""}{t}</text>'
              for j, t in enumerate(FLAGS[l])]
s.append(f'<text x="{W-20}" y="{yB+52}" text-anchor="end" fill="{FC}" font-size="11.5">⚑ = anti-cheating fix</text>')
s.append(f'<line x1="{x0}" x2="{x1}" y1="{Y(1000):.0f}" y2="{Y(1000):.0f}" stroke="#a9a9b1" stroke-dasharray="5 3"/>')
for k, c in (("q", QC), ("p", PC)):   # the 95% ranges, under both lines
    band = [(X(i), Y(P[r][k]["ci95"][1])) for i, r in enumerate(rel)] + [(X(i), Y(max(lo, P[r][k]["ci95"][0]))) for i, r in reversed(list(enumerate(rel)))]
    s.append(f'<polygon fill="{c}" opacity="0.16" points="' + " ".join(f"{x:.0f},{y:.0f}" for x, y in band) + '"/>')
for k, c in (("q", QC), ("p", PC)):
    s.append(f'<polyline fill="none" stroke="{c}" stroke-width="3" points="' + " ".join(f'{X(i):.0f},{Y(P[r][k]["elo"]):.0f}' for i, r in enumerate(rel)) + '"/>')
    s += [f'<circle cx="{X(i):.0f}" cy="{Y(P[r][k]["elo"]):.0f}" r="5.5" fill="{c}" stroke="#f4f4f5" stroke-width="1.5"/>' for i, r in enumerate(rel)]
def star(cx, cy, c, r=8):
    pts = " ".join(f"{cx + (r if k % 2 == 0 else r * 0.45) * math.sin(k * math.pi / 5):.1f},{cy - (r if k % 2 == 0 else r * 0.45) * math.cos(k * math.pi / 5):.1f}" for k in range(10))
    return f'<polygon points="{pts}" fill="#29292c" stroke="{c}" stroke-width="2"/>'


REL_LAB = dict(zip(rel, lab)) | {l: l for l in lab}
for e in BEST:
    r = REL_LAB.get(e["release"]) or REL_LAB.get(e["release"] + ".0")
    if r is None:
        print(f"era-best.json: release {e['release']} is not on the chart"); continue
    q, p = e["q"]["elo"], (e["p"] or {}).get("elo")
    cx = X(lab.index(r)) + 16   # beside Auto's dots, which can sit at the same height
    s.append(star(cx, Y(q), QC))
    if p is not None:
        s.append(star(cx, Y(p), PC))
    name = e["label"] + ("" if p is not None else " · quality only")
    s.append(f'<text x="{cx}" y="{Y(max(q, p or q))-14:.0f}" text-anchor="middle" fill="#d2d2d7" font-size="12">{name}</text>')
ly0 = Y(1000) - 8
s.append(f'<text x="{x1+16}" y="{ly0:.0f}" fill="{QC}" font-weight="600">Painting quality</text><text x="{x1+16}" y="{ly0+22:.0f}" fill="{PC}" font-weight="600">Paints like a person</text><text x="{x1+16}" y="{ly0+44:.0f}" fill="#a9a9b1" font-size="12">Elo (0.6 = 1000), band = 95% range</text>')
s.append(star(x1 + 24, ly0 + 70, "#d2d2d7", 7) + f'<text x="{x1+38}" y="{ly0+74:.0f}" fill="#d2d2d7" font-size="12">best model of that release,</text>'
         f'<text x="{x1+38}" y="{ly0+90:.0f}" fill="#d2d2d7" font-size="12">where measured on this scale</text>')
if any(e["release"] == "0.5.2" for e in BEST):
    s.append(f'<text x="{x1+38}" y="{ly0+110:.0f}" fill="#a9a9b1" font-size="11.5">0.5.2: placed through Auto 0.5.2</text>')
yb = 500; qa, pa, scale, rh = 520, 800, 0.32, 38; y0 = yb + 46
s.append(f'<text x="20" y="{yb}" font-size="19" font-weight="700" fill="#f4f4f5">What each change was worth</text>')
s.append(f'<text x="{qa}" y="{yb+28}" fill="{QC}" font-weight="600" text-anchor="middle">Painting quality</text><text x="{pa}" y="{yb+28}" fill="{PC}" font-weight="600" text-anchor="middle">Paints like a person</text>')
GAP = 30   # the model row is set apart: it is not an Auto change, just a yardstick
for j, (n, k, q, p) in enumerate(rows):
    y = y0 + j * rh + (GAP if k == "Model" else 0)
    if k == "Model":
        s.append(f'<line x1="12" x2="{W-12}" y1="{y-GAP+6}" y2="{y-GAP+6}" stroke="#55555c" stroke-dasharray="4,3"/>')
        s.append(f'<text x="22" y="{y-10}" fill="#a9a9b1" font-size="12.5" font-style="italic">For scale: a model upgrade, not a change to Auto</text>')
    if j % 2 == 0: s.append(f'<rect x="12" y="{y-6}" width="{W-24}" height="{rh}" fill="#303034"/>')
    s.append(f'<rect x="22" y="{y+6}" width="12" height="12" rx="2" fill="{KC[k]}"/><text x="44" y="{y+18}" fill="#f4f4f5">{n}</text>')
    for v, c, ax in ((q, QC, qa), (p, PC, pa)):
        w = abs(v) * scale; x = ax if v >= 0 else ax - w
        s.append(f'<rect x="{x:.0f}" y="{y+3}" width="{max(w,1.5):.0f}" height="18" rx="2" fill="{c}"/>')
        s.append(f'<text x="{(ax+w+7) if v >= 0 else (ax-w-7):.0f}" y="{y+17}" fill="#f4f4f5" font-size="13" text-anchor="{"start" if v >= 0 else "end"}">{v:+d}</text>')
for ax in (qa, pa): s.append(f'<line x1="{ax}" x2="{ax}" y1="{y0-8}" y2="{y0+len(rows)*rh+GAP-8}" stroke="#55555c"/>')
ly = y0 + len(rows) * rh + GAP + 22
for i, (k, l) in enumerate((("Engine", "paint engine"), ("Prep", "prepared studies and drawings"), ("Model", "a better model"), ("Both", "several changes at once"))):
    s.append(f'<rect x="{22+i*235}" y="{ly-11}" width="12" height="12" rx="2" fill="{KC[k]}"/><text x="{40+i*235}" y="{ly}" fill="#d2d2d7" font-size="13">{l}</text>')
s.append("</svg>")
open(A.out, "w").write("\n".join(s))

RELEASES = ("0.1.0", "0.2.1", "0.3.0", "0.4.0", "0.5.2", "0.6")
ci = lambda e: f"{e['elo']} ({e['ci95'][0]}–{e['ci95'][1]})"
md = ["# Auto 0.1 to 0.6 on one ladder", "",
      "Auto 0.6 = 1000. Each match is two paintings of the same picture.", "",
      "| Release | Quality | Process | **Combined** | matches (quality / process) |", "|---|---:|---:|---:|---:|"]
for r in RELEASES:
    pl = P[r]
    md.append(f"| {r} | {ci(pl['q'])} | {ci(pl['p'])} | **{ci(pl['c'])}** | {pl['matches']['single']} / {pl['matches']['sequence']} |")
md += ["", "0.1 to 0.3 were rendered smaller, so the close-up crop is softer for them."]
open(A.md, "w").write("\n".join(md) + "\n")
print("wrote auto-evolution.svg")
