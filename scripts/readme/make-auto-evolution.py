"""auto-evolution.svg: Auto's painting quality and human-ness, 0.1 -> 0.6, and what each change was worth.
Reads ramp-elo.json (Auto releases + cross-renders) and elo-h2h.json (the model ladder); writes docs/img/auto-evolution.svg.
Run: python3 scripts/readme/make-auto-evolution.py [--ramp PATH] [--h2h PATH] [--out PATH]   (bench06-release.py calls it)
"""
import argparse, json, os

REPO = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
ap = argparse.ArgumentParser()
ap.add_argument("--ramp", default=f"{REPO}/bench/elo06/ramp/ramp-elo.json")
ap.add_argument("--h2h", default=f"{REPO}/bench/elo06/elo-h2h.json")
ap.add_argument("--out", default=f"{REPO}/docs/img/auto-evolution.svg")
ap.add_argument("--md", default=f"{REPO}/bench/elo06/ramp/ramp-elo.md", help="the ramp table for readers")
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
         "0.5.2": ("no pixel help", "for model scripts"), "0.6": ("L4 can look, can't read", "pixels; same pictures for all")}
W, H, F = 980, 830, "-apple-system,Helvetica,Arial,sans-serif"
QC, PC, FC = "#3a6ea5", "#c0763a", "#a0453a"
KC = {"Engine": "#5d7d5a", "Prep": "#8a5cc2", "Both": "#9a958c", "Model": "#b5443a"}
s = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" font-family="{F}" font-size="15"><rect width="{W}" height="{H}" fill="#faf8f3"/>']
rel = ["0.1.0", "0.2.1", "0.3.0", "0.4.0", "0.5.2", "0.6"]; lab = ["0.1", "0.2.1", "0.3", "0.4", "0.5.2", "0.6"]
x0, x1, yT, yB, lo, hi = 70, 700, 60, 300, 400, 1100
X = lambda i: x0 + i * (x1 - x0) / (len(rel) - 1); Y = lambda v: yB - (v - lo) / (hi - lo) * (yB - yT)
s.append('<text x="20" y="32" font-size="19" font-weight="700" fill="#2b2620">How Auto got better, 0.1 → 0.6</text>')
for v in range(lo, hi + 1, 100):
    s.append(f'<line x1="{x0}" x2="{x1}" y1="{Y(v):.0f}" y2="{Y(v):.0f}" stroke="#e7e1d6"/><text x="{x0-8}" y="{Y(v)+4:.0f}" text-anchor="end" fill="#8a8275" font-size="12">{v}</text>')
for i, l in enumerate(lab):
    s.append(f'<text x="{X(i):.0f}" y="{yB+30}" text-anchor="middle" fill="#4a453d">{l}</text>')
    if l in FLAGS:
        a, b = FLAGS[l]
        s.append(f'<text x="{X(i):.0f}" y="{yB+52}" text-anchor="middle" fill="{FC}" font-size="11.5">⚑ {a}</text><text x="{X(i):.0f}" y="{yB+67}" text-anchor="middle" fill="{FC}" font-size="11.5">{b}</text>')
s.append(f'<text x="{W-20}" y="{yB+52}" text-anchor="end" fill="{FC}" font-size="11.5">⚑ = anti-cheating fix</text>')
for k, c in (("q", QC), ("p", PC)):
    s.append(f'<polyline fill="none" stroke="{c}" stroke-width="3" points="' + " ".join(f'{X(i):.0f},{Y(P[r][k]["elo"]):.0f}' for i, r in enumerate(rel)) + '"/>')
    s += [f'<circle cx="{X(i):.0f}" cy="{Y(P[r][k]["elo"]):.0f}" r="5" fill="{c}"/>' for i, r in enumerate(rel)]
s.append(f'<text x="{x1+16}" y="{Y(1000)-8:.0f}" fill="{QC}" font-weight="600">Painting quality</text><text x="{x1+16}" y="{Y(1000)+14:.0f}" fill="{PC}" font-weight="600">Paints like a person</text><text x="{x1+16}" y="{Y(1000)+36:.0f}" fill="#8a8275" font-size="12">Elo (0.6 = 1000)</text>')
yb = 460; qa, pa, scale, rh = 520, 800, 0.32, 38; y0 = yb + 46
s.append(f'<text x="20" y="{yb}" font-size="19" font-weight="700" fill="#2b2620">What each change was worth</text>')
s.append(f'<text x="{qa}" y="{yb+28}" fill="{QC}" font-weight="600" text-anchor="middle">Painting quality</text><text x="{pa}" y="{yb+28}" fill="{PC}" font-weight="600" text-anchor="middle">Paints like a person</text>')
GAP = 30   # the model row is set apart: it is not an Auto change, just a yardstick
for j, (n, k, q, p) in enumerate(rows):
    y = y0 + j * rh + (GAP if k == "Model" else 0)
    if k == "Model":
        s.append(f'<line x1="12" x2="{W-12}" y1="{y-GAP+6}" y2="{y-GAP+6}" stroke="#b9b2a5" stroke-dasharray="4,3"/>')
        s.append(f'<text x="22" y="{y-10}" fill="#8a8275" font-size="12.5" font-style="italic">For scale: a model upgrade, not a change to Auto</text>')
    if j % 2 == 0: s.append(f'<rect x="12" y="{y-6}" width="{W-24}" height="{rh}" fill="#f2eee6"/>')
    s.append(f'<rect x="22" y="{y+6}" width="12" height="12" rx="2" fill="{KC[k]}"/><text x="44" y="{y+18}" fill="#2b2620">{n}</text>')
    for v, c, ax in ((q, QC, qa), (p, PC, pa)):
        w = abs(v) * scale; x = ax if v >= 0 else ax - w
        s.append(f'<rect x="{x:.0f}" y="{y+3}" width="{max(w,1.5):.0f}" height="18" rx="2" fill="{c}"/>')
        s.append(f'<text x="{(ax+w+7) if v >= 0 else (ax-w-7):.0f}" y="{y+17}" fill="#2b2620" font-size="13" text-anchor="{"start" if v >= 0 else "end"}">{v:+d}</text>')
for ax in (qa, pa): s.append(f'<line x1="{ax}" x2="{ax}" y1="{y0-8}" y2="{y0+len(rows)*rh+GAP-8}" stroke="#a9a294"/>')
ly = y0 + len(rows) * rh + GAP + 22
for i, (k, l) in enumerate((("Engine", "paint engine"), ("Prep", "prepared studies and drawings"), ("Model", "a better model"), ("Both", "several changes at once"))):
    s.append(f'<rect x="{22+i*235}" y="{ly-11}" width="12" height="12" rx="2" fill="{KC[k]}"/><text x="{40+i*235}" y="{ly}" fill="#4a453d" font-size="13">{l}</text>')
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
