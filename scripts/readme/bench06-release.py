#!/usr/bin/env python3
"""Every number the 0.6 release docs show, from the fair run set and the two Elo ladders.

Inputs (read-only, all under work/):
  06-analysis/results-fair-06.json   fair 0.6 run set: removed runs are absent, a genuine failure is a row with `failed`
  06-analysis/h2h/elo-h2h.json       head-to-head ladder (model-vs-model + vs-Auto matches): the HEADLINE
  06-analysis/elo3.json              vs-Auto-only ladder (one match per painting against Auto)
  06-analysis/effort/effort-l4.json  effort illustration (Gemini L4 runs without starting pictures; not a leaderboard)
  061-rc/hollow/reach-06.json        reach of the hollow-ink bug in fair 0.6
  the run folders (06-l4-fix-agy, 06-l4-fix, 06-bench-runs, canary; Auto in data/prepared) for paintings and cost

Outputs (rewritten every run, so a rerun after the last runs refreshes everything):
  README.md, bench/README.md, bench/docs/scoring.md   the blocks between <!-- rel06:NAME:start --> and :end -->
  docs/img/bench-elo-06.svg                           L4 leaderboard chart (a dot per painting, Combined with 95% CI, Quality, Process, cost)
  docs/img/benchmark-overview.webp                    Prout and Manet: original, Auto 0.6, top L4 paintings
  docs/img/bench-06-*.{webp,gif}                      bench README: the 12-painter Prout grid, what each level gets, Neon L1-L4,
                                                      one run's test looks, and screenshots of the Graphs panels
  demos/bench-06/{sources,graphs}.html               GitHub Pages (graphs.html = Studio Graphs); the Viewer via build-pages06.py
  <post>/data/bench-06.json, <post>/images/v06/benchmark-overview.webp   Part 3 post data (with --post)

Usage:
  python3 scripts/readme/bench06-release.py [--post PATH_TO_PART3_FOLDER] [--strict] [--no-images]
--strict fails when the ladders and the fair file disagree on a cell's painting count (stale ladder).
"""
import argparse, html, json, math, os, re, shutil, statistics, sys, time
from collections import Counter, defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import cost_util  # noqa: E402

REPO = Path(__file__).resolve().parents[2]
MAIN = REPO.parents[1] if REPO.parent.name == "work" else REPO          # the main checkout (owns work/ and data/)
WORK = MAIN / "work"
A = WORK / "06-analysis"
FAIR = A / "results-fair-06.json"
H2H = A / "h2h/elo-h2h.json"
ELO3 = A / "elo3.json"
EFFORT = A / "effort/effort-l4.json"
REACH = WORK / "061-rc/hollow/reach-06.json"
RAMP = REPO / "bench/elo06/ramp"   # ramp-elo.{json,md} (+ a chart) from the head-to-head work: Auto's Elo per release, 0.1 -> 0.6
ROOTS = ("06-l4-fix-agy", "06-l4-fix", "06-bench-runs", "06-bench-canary-e73ecdc4")   # same order as h2h.py
AUTO_DIR = MAIN / "data/prepared/{subject}/e73ecdc4/painting"
STUDIO_GRAPHS = MAIN / "data/studio/graphs/index.html"
PAGES = REPO / "demos/bench-06"
IMG = REPO / "docs/img"
DEFAULT_POST = MAIN.parent / "websites/samjackson.org.worktrees/06-release-docs/site/writing/posts/whats-a-painting-anyway-part-3"

CORE5 = [  # subject id, short id, title, target file (repo-relative), credit (from bench/PICTURES.md only)
    ("mittens-closeup-qs", "mittens", "Mittens", "data/handoff/sources/mittens-closeup.png",
     "photo by Sam Jackson made into a watercolour image with an image generator"),
    ("turner-esseillon-qs", "turner", "Turner · L'Esseillon", "data/studio/img/turner-esseillon.jpg",
     "Joseph Mallord William Turner, The Fort of L'Esseillon, Val de la Maurienne, France, 1835–36 · The Metropolitan Museum of Art"),
    ("manet-morisot-fan-crop-qs", "manet", "Manet · Morisot", "data/studio/img/manet-morisot-fan-crop.jpg",
     "Édouard Manet, Portrait of Berthe Morisot with a Fan, 1874 (detail) · Art Institute of Chicago"),
    ("prout-laundresses-qs", "prout", "Prout · Laundresses", "data/studio/img/prout-laundresses.jpg",
     "Samuel Prout, Laundresses before the Wasserturm, Nuremberg · National Gallery of Art, Washington"),
    ("white-ships-1488-qs", "ships", "Sargent · White Ships", "data/studio/img/white-ships-1488.jpg",
     "John Singer Sargent, White Ships, 1908 · Brooklyn Museum"),
]
SOURCE_URL = {   # the museum pages in bench/PICTURES.md
    "turner-esseillon-qs": "https://www.metmuseum.org/art/collection/search/343384",
    "manet-morisot-fan-crop-qs": "https://www.artic.edu/artworks/18667",
    "prout-laundresses-qs": "https://www.nga.gov/artworks/70364-laundresses-wasserturm-nuremberg",
    "white-ships-1488-qs": "https://www.brooklynmuseum.org/objects/20397",
}
GENERATED = {"mittens-closeup-qs"}   # targets made with an image generator (bench/PICTURES.md): called "Target", not "Original"


def ref_name(sid):
    return "Target" if sid in GENERATED else "Original"
SHORT = {sid: short for sid, short, *_ in CORE5}
SUBJ_NAME = {"mittens-closeup-qs": "Mittens", "turner-esseillon-qs": "Turner", "manet-morisot-fan-crop-qs": "Manet",
             "prout-laundresses-qs": "Prout", "white-ships-1488-qs": "White Ships"}
NAME = {  # short painter names for captions and the post data
    "auto": "Auto 0.6", "astra-m": "Astra 6.2", "astra63-m": "Astra 6.3", "sol-m": "Sol 6.1", "sol62-m": "Sol 6.2",
    "carbon-m": "Carbon", "carbon-high": "Carbon [Hi]", "neon-m": "Neon", "opus-m": "Opus 5.5", "fable-m": "Fable 5.2",
    "sonnet-m": "Sonnet 5.5", "wonderfull-m": "Wonder Full",
}
POST_COLORS = {  # the post's existing colours, plus the new painters
    "astra-m": ("#2d7ff9", "OpenAI"), "astra63-m": ("#0b4fbf", "OpenAI"), "sol-m": ("#5aa7ff", "OpenAI"), "sol62-m": ("#8cc4ff", "OpenAI"),
    "carbon-high": ("#1f8875", "Google"), "carbon-m": ("#2da44e", "Google"), "neon-m": ("#63b86b", "Google"),
    "opus-m": ("#b3593a", "Anthropic"), "fable-m": ("#e07a5f", "Anthropic"), "sonnet-m": ("#d4772c", "Anthropic"),
    "wonderfull-m": ("#8e62d9", "Muse"),
}
LEVELS = ("L1", "L2", "L3", "L4")
COMBINED = ("Combined scores each match as the average of its quality and process result, then fits one rating, "
            "so it's close to, but not exactly, the average of the two.")
COMBINED_TAIL = COMBINED[len("Combined "):]
EFFORT_TAG = {"low": "Lo", "medium": "Med", "high": "Hi", "xhigh": "XHi"}   # Sam, 2026-12-13: effort as a bracket tag


def tagged(label):
    """'Codex Astra 6.3 (medium)' -> 'Codex Astra 6.3 [Med]'."""
    return re.sub(r"\s*\((low|medium|high|xhigh)\)", lambda m: f" [{EFFORT_TAG[m.group(1)]}]", label)
WARN = []


def warn(msg):
    WARN.append(msg)
    print("WARNING:", msg, file=sys.stderr)


def load(p):
    return json.loads(Path(p).read_text())


# ------------------------------------------------------------------ data

def local_folder(pid, subject):
    if pid.endswith("--auto--Auto"):
        return Path(str(AUTO_DIR).format(subject=subject))
    for r in ROOTS:
        f = WORK / r / pid
        if f.is_dir():
            return f
    return None


def label_of(p):   # "Codex Astra 6.3 (medium)"
    return p["label"]


def fmt_ci(e):
    lo, hi = e["ci95"]
    if e.get("winShare") == 0:
        return f"≤ {e['elo']} (0 wins)"
    if e.get("winShare") == 100:
        return f"≥ {e['elo']} (all wins)"
    return f"{e['elo']} ({lo}–{hi})"


def vs_c(d, pl):
    """The cell's Combined on the vs-Auto-only ladder (elo3.json), as text."""
    v = d.vsauto.get((pl["author"], pl["level"]))
    return fmt_ci(v["c"]).split(" (")[0] if v else "—"


class Data:
    def __init__(self):
        self.fair = load(FAIR)
        self.h2h = load(H2H)
        self.elo3 = load(ELO3)
        self.effort = load(EFFORT) if EFFORT.is_file() else None
        self.reach = load(REACH) if REACH.is_file() else []
        self.rows = self.fair["paintings"]
        self.failed = [p for p in self.rows if p.get("failed")]
        self.cells = defaultdict(list)            # (author, level) -> fair rows (failures included)
        for p in self.rows:
            if not p.get("auto"):
                self.cells[(p["author"], p["level"])].append(p)
        for pl in self.h2h["players"] + self.elo3["players"]:
            pl["label"] = tagged(pl["label"])
        if self.effort:
            for cc in self.effort["cells"]:
                cc["effort"] = f"[{EFFORT_TAG.get(cc['effort'], cc['effort'])}]"
        self.players = {(p["author"], p["level"]): p for p in self.h2h["players"]}
        self.vsauto = {(p["author"], p["level"]): p for p in self.elo3["players"]}
        self.check()
        self.cost = {}
        for p in self.rows:
            if p.get("auto") or p.get("failed"):
                continue
            f = local_folder(p["id"], p["subject"])
            det = cost_util.cost_detail(str(f)) if f else None
            self.cost[p["id"]] = (det or {}).get("waitFree")

    def check(self):
        for k, rows in sorted(self.cells.items()):
            pl = self.players.get(k)
            if not pl:
                warn(f"{k[0]} {k[1]}: {len(rows)} fair paintings but no head-to-head ladder entry (ladder stale?)")
            elif pl["paintings"] != len(rows):
                warn(f"{k[0]} {k[1]}: fair file has {len(rows)} paintings, head-to-head ladder fitted {pl['paintings']} (ladder stale?)")
            v = self.vsauto.get(k)
            if v and v["paintings"] != len(rows):
                warn(f"{k[0]} {k[1]}: fair file has {len(rows)} paintings, vs-Auto ladder fitted {v['paintings']} (ladder stale?)")
        for k in self.players:
            if k not in self.cells:
                warn(f"{k[0]} {k[1]}: in the head-to-head ladder but not in the fair file")
        fl = set(self.h2h.get("failedRuns") or [])
        ff = {p["id"] for p in self.failed}
        if fl != ff:
            warn(f"failures differ: fair file {sorted(ff)} vs ladder {sorted(fl)}")
        committed = REPO / "bench/elo06/elo-h2h.json"   # the copy refit.py reproduces from matches-06.json
        strip = lambda ps: [{k: v for k, v in x.items() if k != "label"} for x in ps]   # labels are re-tagged here
        if committed.is_file() and strip(load(committed)["players"]) != strip(self.h2h["players"]):
            warn("bench/elo06/elo-h2h.json differs from the ladder these docs use: rerun "
                 "`python3 bench/elo06/h2h.py export-matches && python3 bench/elo06/refit.py`")
        if os.path.getmtime(H2H) < os.path.getmtime(FAIR) - 60:
            warn(f"elo-h2h.json ({time.ctime(os.path.getmtime(H2H))}) is older than the fair file ({time.ctime(os.path.getmtime(FAIR))})")

    # ---- derived
    def ranked(self, level=None):
        pls = [p for p in self.h2h["players"] if level is None or p["level"] == level]
        return sorted(pls, key=lambda p: -p["h2h"]["c"]["elo"])

    def mean_cost(self, author, level):
        xs = [self.cost.get(p["id"]) for p in self.cells[(author, level)] if not p.get("failed")]
        xs = [x for x in xs if x is not None]
        return statistics.mean(xs) if xs else None

    def nfail(self, author, level):
        return sum(1 for p in self.cells[(author, level)] if p.get("failed"))

    def counts(self):
        models = [p for p in self.rows if not p.get("auto")]
        return {
            "paintings": len(self.rows), "auto": sum(1 for p in self.rows if p.get("auto")), "models": len(models),
            "failed": len(self.failed), "vsAuto": self.h2h["matches"]["vsAuto"], "h2h": self.h2h["matches"]["h2h"],
            "cells": len(self.players), "dropped": len(self.fair.get("dropped", [])), "added": len(self.fair.get("added", [])),
        }


# ------------------------------------------------------------------ markdown blocks

def n_tag(pl, d, with_n=True):
    n, f = pl["paintings"], d.nfail(pl["author"], pl["level"])
    t = []
    if with_n and n < 5:
        t.append(f"n={n}")
    if f:
        t.append(f"{f} failure" + ("s" if f > 1 else ""))
    return f" *({', '.join(t)})*" if t else ""


def money(x):
    return f"${x:.2f}" if x is not None else "—"


def md_count(d):
    c = d.counts()
    s = "" if c["failed"] == 1 else "s"
    return (f"`{c['paintings']}` paintings scored (`{c['models']}` by models, `{c['auto']}` by Auto; "
            f"`{c['failed']}` model failure{s}, counted as a lost match); `{c['vsAuto']}` matches against Auto and "
            f"`{c['h2h']}` head-to-head")


def md_headline(d):
    c = d.counts()
    l4 = d.ranked("L4")
    out = [
        "| # | Painter | n | **Combined** (95% CI) | Quality | Process | $ / painting |",
        "|---:|---|---:|---:|---:|---:|---:|",
    ]
    for i, pl in enumerate(l4, 1):
        h = pl["h2h"]
        out.append(f"| {i} | {pl['label']} | {pl['paintings']}{n_tag(pl, d, False)} | **{fmt_ci(h['c'])}** | {h['q']['elo']} | "
                   f"{h['p']['elo']} | {money(d.mean_cost(pl['author'], pl['level']))} |")
    out.append("| | Auto 0.6 | 5 | **1000** | 1000 | 1000 | $0 |")
    out += ["", "$ = model API cost per painting, not counting turns spent waiting for renders."]
    return "\n".join(out)


def md_levels(d):
    authors = []
    for pl in d.ranked():
        if pl["author"] not in authors:
            authors.append(pl["author"])
    lab = {pl["author"]: pl["label"] for pl in d.h2h["players"]}
    out = ["| Painter | L1 | L2 | L3 | L4 |", "|---|---:|---:|---:|---:|"]
    rows = []
    for a in authors:
        vals = {lv: d.players.get((a, lv)) for lv in LEVELS}
        best = max(v["h2h"]["c"]["elo"] for v in vals.values() if v)
        cells = []
        for lv in LEVELS:
            v = vals[lv]
            if not v:
                cells.append("—")
                continue
            e = v["h2h"]["c"]["elo"]
            s = f"**{e}**" if e == best and sum(1 for x in vals.values() if x) > 1 else str(e)
            cells.append(s + n_tag(v, d))
        rows.append((best, f"| {lab[a]} | " + " | ".join(cells) + " |"))
    out += [r for _, r in sorted(rows, key=lambda x: -x[0])]
    out += ["", "Combined Elo from the head-to-head ladder; bold is the painter's best level. Effort in brackets: "
            "[Lo] low, [Med] medium, [Hi] high, [XHi] extra high."]
    return "\n".join(out)


def md_ladder(d):
    out = ["| # | Painter | Level | n | **Combined** (95% CI) | Quality | Process |",
           "|---:|---|---|---:|---:|---:|---:|"]
    for i, pl in enumerate(d.ranked(), 1):
        h = pl["h2h"]
        out.append(f"| {i} | {pl['label']} | {pl['level']} | {pl['paintings']}{n_tag(pl, d, False)} | "
                   f"**{fmt_ci(h['c'])}** | {h['q']['elo']} | {h['p']['elo']} |")
    return "\n".join(out)


def md_roster(d):
    seen = []
    for pl in d.ranked():
        if pl["label"] not in seen:
            seen.append(pl["label"])
    return ", ".join(seen) + "."


def md_fairness(d):
    c = d.counts()
    why = Counter(x["why"] for x in d.fair.get("dropped", []))
    sup = sum(n for w, n in why.items() if w.startswith("superseded: L4 without the starting pictures"))
    other = [f"{n} {w}" for w, n in why.items() if not w.startswith("superseded: L4 without the starting pictures")]
    sol61 = sorted(lv for (a, lv) in d.players if a == "sol-m")
    sol62 = sorted(lv for (a, lv) in d.players if a == "sol62-m")
    lab = {pl["author"]: pl["label"] for pl in d.h2h["players"]}
    fails = ", ".join(f"{lab.get(p['author'], p['author'])} {p['level']} on {SUBJ_NAME.get(p['subject'], p['subject'])}"
                      for p in d.failed) or "none"
    authors = {x["key"]: x for x in load(REPO / "harness/authors.json")["authors"]}
    redone = [p for p in d.rows if p["level"] == "L4" and not p.get("auto")
              and authors.get(p["author"], {}).get("cli") not in ("codex", None)]
    sup_by = Counter(tagged(authors.get(x["id"].split("--")[1], {}).get("name", x["id"].split("--")[1]))
                     for x in d.fair.get("dropped", []) if x["why"].startswith("superseded: L4 without the starting pictures"))
    lines = [
        f"- **Starting pictures at L4 for every CLI.** In the first 0.6 batch only Codex got the source picture and "
        f"studies attached at L4. All {len(redone)} medium-effort L4 runs by Claude and Gemini in the tables were "
        f"painted again with the same pictures. The other {sup} runs made without them were not redone and are "
        f"removed (" + ", ".join(f"{n} {k}" for k, n in sup_by.most_common()) + "). Old L4 numbers are superseded and "
        f"appear only in the effort illustration below.",
        f"- **Machine failures redone, never scored.** Runs that broke for machine reasons (lost cloud looks, quota "
        f"stops, an expired login, a full disk) were painted again. With the L4 reruns, {c['added']} runs "
        f"were painted after the fixes. "
        f"A genuine model failure stays in and counts as a lost match ({fails}).",
        "- **Gemini shell fixes.** Gemini's own terminal sandbox refused shell commands inside the harness sandbox; "
        "the Gemini L4 runs in the tables are the reruns after the fix.",
        "- **The old gated score is retired from the headline.** 0.6 drafts ranked by `C = Q × min(1, H / 65)`; the "
        "65 cutoff was set on the old solo human-likeness scale. The headline is now Elo: Quality, Process and Combined.",
        f"- **Sol 6.1 kept where Sol 6.2 didn't replace it.** Sol 6.2 ran {'/'.join(sol62)}; the Sol 6.1 "
        f"{'/'.join(sol61)} runs stay in as their own rows. Also removed: " + ("; ".join(other) if other else "nothing else") + ".",
    ]
    return "\n".join(lines)


def md_limits(d):
    lifted = next((x.get("lifted%") for x in d.reach if x.get("id") == "prout--auto--Auto"), None)
    by_author = defaultdict(set)
    for (a, lv) in d.players:
        by_author[a].add(lv)
    lab = {pl["author"]: pl["label"] for pl in d.h2h["players"]}
    l1 = sorted(lab[a] for a, lvs in by_author.items() if "L1" in lvs)
    l4only = sorted(lab[a] for a, lvs in by_author.items() if lvs == {"L4"})
    nol4 = sorted(lab[a] for a, lvs in by_author.items() if "L4" not in lvs)
    short = sorted(f"{pl['label']} {pl['level']} (n={pl['paintings']})" for pl in d.h2h["players"] if pl["paintings"] < 5)
    lines = [
        "- **The studies are old block-ins.** The three colour studies that L2 to L4 hand to the model are the older "
        "block-in prompts relabelled, so the middle study is not the glaze stage it is named for. Fixed in 0.6.1.",
        (f"- **Hollow ink on Auto Prout.** An engine bug laid the masking fluid before the opening ink, so ink under it "
        f"came out pale. It touched one painting, Auto's Prout ({lifted}% of the drawn line pixels); no "
        f"model run used masking fluid. Not rescored. Fixed in 0.6.1.") if lifted is not None else
        "- **Hollow ink on Auto Prout.** (reach-06.json missing)",
        "- **Core 5 only.** The Extended 10 pictures were not run for 0.6.",
        f"- **The matrix is not full.** L1 ran only for Gemini ({', '.join(l1)}). L4 only: {', '.join(l4only) or 'none'}. "
        f"No L4: {', '.join(nol4) or 'none'}. Cells short of five paintings: {', '.join(short) or 'none'}.",
    ]
    return "\n".join(lines)


def md_effort(d):
    if not d.effort:
        return "*(effort-l4.json missing)*"
    out = ["**Illustration, not a leaderboard.** Gemini L4 runs from the first 0.6 batch, all made without the starting "
           "pictures (the same way at every effort), so each model is compared only with itself. These runs are the "
           "superseded L4 batch and are not in any table above.", "",
           "| Model | Effort | n | Quality | Process | **Combined** (95% CI) | $ / painting | turns |",
           "|---|---|---:|---:|---:|---:|---:|---:|"]
    for cc in d.effort["cells"]:
        out.append(f"| {cc['model']} | {cc['effort']} | {cc['paintings']} | {cc['q']['elo']} | {cc['p']['elo']} | "
                   f"**{fmt_ci(cc['c'])}** | {money(cc.get('costUSD'))} | {cc.get('turns', '—')} |")
    return "\n".join(out)


def md_scoring_subjects(d):
    out = ["| Subject | Paintings scored | Best L4 painter | Won vs Auto (quality) |",
           "|---|---:|---|---:|"]
    top = d.ranked("L4")
    for sid, short, title, *_ in CORE5:
        rows = [p for p in d.rows if p["subject"] == sid and not p.get("auto") and not p.get("failed")]
        best = None
        for pl in top:
            r = next((p for p in rows if p["author"] == pl["author"] and p["level"] == "L4"), None)
            if r:
                best = (pl, r)
                break
        if best:
            w = (best[1].get("quality") or {}).get("winPct")
            out.append(f"| **{SUBJ_NAME[sid]}** | {len(rows)} | {best[0]['label']} | {w:.1f}% |" if w is not None else
                       f"| **{SUBJ_NAME[sid]}** | {len(rows)} | {best[0]['label']} | — |")
    return "\n".join(out)


RAMP_RELEASES = ("0.1.0", "0.2.1", "0.3.0", "0.4.0", "0.5.2", "0.6")


def md_ramp(d):
    """'How Auto improved': the auto-evolution figure, Auto's Combined Elo per release from ramp-elo.json (same scale as
    the models, Auto 0.6 = 1000) and one plain sentence."""
    f = RAMP / "ramp-elo.json"
    if not f.is_file():
        warn(f"{f} not written yet: the 'How Auto improved' block is a placeholder")
        return "*(Pending: Auto's Elo per release lands with the ramp fit.)*"
    pl = load(f)["players"]
    if not (IMG / "auto-evolution.svg").is_file():
        warn("docs/img/auto-evolution.svg missing: the ramp block has no figure")
    rows = ["| Release | Auto Combined Elo |", "|---|---:|"]
    for r in RAMP_RELEASES:
        if r in pl:
            name = r[:-2] if r.endswith(".0") else r
            rows.append(f"| {name} | {pl[r]['c']['elo']} |")
        else:
            warn(f"ramp-elo.json has no {r}")
    return "\n".join([
        '<p align="center"><img src="docs/img/auto-evolution.svg" width="900" alt="Auto\'s Combined Elo per release, 0.1 to 0.6, on the same scale as the models (Auto 0.6 = 1000)"></p>',
        "",
        *rows,
        "",
        "The big jump was 0.4, when Auto started painting from real studies and named forms; since then it has crept up.",
        "",
        "The lines are Auto's Quality and Process. A star is the best model of that release, where it was measured on this scale.",
    ])


def write_block(path, name, text, inline=False):
    doc = path.read_text()
    a, b = f"<!-- rel06:{name}:start -->", f"<!-- rel06:{name}:end -->"
    if doc.count(a) != 1 or doc.count(b) != 1:
        raise SystemExit(f"{path}: expected one {a} ... {b} block")
    body = text if inline else f"\n{text}\n"
    new = re.sub(re.escape(a) + r".*?" + re.escape(b), lambda _: a + body + b, doc, flags=re.S)
    if new != doc:
        path.write_text(new)


def write_markdown(d):
    blocks = {
        "count": (md_count(d), True), "headline": (md_headline(d), False), "levels": (md_levels(d), False),
        "ladder": (md_ladder(d), False), "fairness": (md_fairness(d), False), "limits": (md_limits(d), False),
        "effort": (md_effort(d), False), "roster": (md_roster(d), True), "subjects": (md_scoring_subjects(d), False), "ramp": (md_ramp(d), False),
    }
    for f in (REPO / "README.md", REPO / "bench/README.md", REPO / "bench/docs/scoring.md", REPO / "CHANGELOG.md"):
        doc = f.read_text()
        for name in re.findall(r"<!-- rel06:([a-z0-9]+):start -->", doc):
            if name not in blocks:
                raise SystemExit(f"{f}: unknown block rel06:{name}")
            text, inline = blocks[name]
            up = "../" * len(f.relative_to(REPO).parts[:-1])   # blocks link docs/img/ from the repo root
            write_block(f, name, text.replace('src="docs/img/', f'src="{up}docs/img/'), inline)


# ------------------------------------------------------------------ chart

DARK = {"bg": "#29292c", "grid": "#3d3d42", "tx": "#f4f4f5", "mut": "#a9a9b1", "acc": "#ffb27a"}   # NAV_CSS's tokens
DARK_COLORS = {  # Studio's colours, which are picked for this dark panel
    "astra63-m": "#9fd3f5", "astra-m": "#4ea8de", "sol-m": "#52b788", "sol62-m": "#95d5b2", "carbon-m": "#7b8cde", "carbon-high": "#a3afea",
    "neon-m": "#c77dff", "opus-m": "#d97757", "fable-m": "#b85a3a", "sonnet-m": "#e6a07c", "wonderfull-m": "#f4d35e",
}


def paint_elo():
    """{painting id: {"q","p","c"}} from Studio's Graphs page: each painting's Elo from every match it played."""
    if not STUDIO_GRAPHS.is_file():
        warn(f"{STUDIO_GRAPHS} missing: the leaderboard chart has no per-painting dots")
        return {}
    g = STUDIO_GRAPHS.read_text()
    return json.JSONDecoder().raw_decode(g[g.index("const DATA = ") + len("const DATA = "):])[0].get("paintElo") or {}


def pooled(d):
    """One row per model over all its levels, as Studio's "All" view: each level counts once at its ladder rating, and
    the 95% range combines the levels' own."""
    by = defaultdict(list)
    for pl in d.h2h["players"]:
        by[pl["author"]].append(pl)
    out = []
    for author, pls in by.items():
        h, k = {}, len(pls)
        for kind in "qpc":
            v = sum(pl["h2h"][kind]["elo"] for pl in pls) / k
            se = math.sqrt(sum(((pl["h2h"][kind]["ci95"][1] - pl["h2h"][kind]["ci95"][0]) / 3.92) ** 2 for pl in pls)) / k
            h[kind] = {"elo": round(v), "ci95": [round(v - 1.96 * se), round(v + 1.96 * se)]}
        out.append({"author": author, "label": pls[0]["label"], "levels": sorted(pl["level"] for pl in pls),
                    "paintings": sum(pl["paintings"] for pl in pls), "h2h": h})
    return sorted(out, key=lambda r: -r["h2h"]["c"]["elo"])


def svg_chart(d, out, level="L4"):
    """The leaderboard chart for one level, or with level=None for every level pooled per model."""
    l4 = [dict(pl, levels=[level]) for pl in d.ranked(level)] if level else pooled(d)
    pe = paint_elo()
    fail_elo = round(1000 + 400 * math.log10((0.5 / 17) / (1 - 0.5 / 17)))   # a failed run: 16 lost readings, as Studio plots it
    pts, rows_of = {}, {}
    for pl in l4:
        rows = [p for lv in pl["levels"] for p in d.cells[(pl["author"], lv)]]
        pts[pl["author"]] = sorted((fail_elo, True) if p.get("failed") else (pe[p["id"]]["c"], False) for p in rows if p.get("failed") or p["id"] in pe)
        rows_of[pl["author"]] = rows
        if pe and len(pts[pl["author"]]) != len(rows):
            warn(f"{pl['author']} {level or 'all levels'}: {len(rows) - len(pts[pl['author']])} paintings have no Elo in Studio Graphs (rebuild it)")
    lo_e, hi_e = 600, 1300
    for pl in l4:
        xs = [e for e, _ in pts[pl["author"]]] + list(pl["h2h"]["c"]["ci95"])
        lo_e, hi_e = min(lo_e, *xs), max(hi_e, *xs)
    lo_e, hi_e = math.floor((lo_e - 15) / 100) * 100, math.ceil((hi_e + 15) / 100) * 100
    c = DARK
    W, left, pr, top, rowh = 900, 200, 604, 86, 36
    cols = (("Elo", 660), ("Quality", 720), ("Process", 780), ("Cost", 836), ("n", 874))
    H = top + rowh * len(l4) + 44
    bottom = top + rowh * len(l4)
    sx = lambda e: left + (e - lo_e) / (hi_e - lo_e) * (pr - left)
    s = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}" font-family="system-ui,-apple-system,Segoe UI,Helvetica,Arial,sans-serif">',
         f'<rect width="{W}" height="{H}" rx="10" fill="{c["bg"]}"/>',
         f'<text x="24" y="30" font-size="16" font-weight="700" fill="{c["tx"]}">Unpainting 0.6 · {level + " leaderboard" if level else "all levels, L1 to L4"}</text>']
    kx, ky = 24, 50   # the key, drawn with the marks themselves
    s.append(f'<circle cx="{kx + 4}" cy="{ky - 4}" r="3.2" fill="{c["mut"]}" opacity="0.75"/>'
             f'<text x="{kx + 13}" y="{ky}" font-size="11.5" fill="{c["mut"]}">one painting</text>'
             f'<line x1="{kx + 96}" y1="{ky - 4}" x2="{kx + 132}" y2="{ky - 4}" stroke="{c["mut"]}" stroke-width="2" stroke-linecap="round" opacity="0.6"/>'
             f'<circle cx="{kx + 114}" cy="{ky - 4}" r="6" fill="{c["mut"]}" stroke="{c["tx"]}" stroke-width="1.6"/>'
             f'<text x="{kx + 140}" y="{ky}" font-size="11.5" fill="{c["mut"]}">the model’s Combined Elo and its 95% range</text>')
    for name, x in cols:
        s.append(f'<text x="{x}" y="{top - 10}" font-size="11" fill="{c["mut"]}" text-anchor="end">{name}</text>')
    for e in range(lo_e, hi_e + 1, 100):
        if e != 1000:
            s.append(f'<line x1="{sx(e):.1f}" y1="{top - 2}" x2="{sx(e):.1f}" y2="{bottom}" stroke="{c["grid"]}" stroke-dasharray="2 4"/>')
        if e % 200 == 0:
            s.append(f'<text x="{sx(e):.1f}" y="{bottom + 20}" font-size="11.5" fill="{c["mut"]}" text-anchor="middle">{e}</text>')
    s.append(f'<line x1="{sx(1000):.1f}" y1="{top - 4}" x2="{sx(1000):.1f}" y2="{bottom}" stroke="{c["acc"]}" stroke-width="1.6" stroke-dasharray="5 3"/>')
    s.append(f'<text x="{sx(1000):.1f}" y="{top - 10}" font-size="12" font-weight="700" fill="{c["acc"]}" text-anchor="middle">Auto 0.6 = 1000</text>')
    for i, pl in enumerate(l4):
        y = top + i * rowh + rowh / 2
        h = pl["h2h"]
        col = DARK_COLORS.get(pl["author"], c["mut"])
        nm, rows = pl["label"], rows_of[pl["author"]]
        s.append(f'<line x1="{left}" y1="{y:.1f}" x2="{pr}" y2="{y:.1f}" stroke="{c["grid"]}" opacity="0.6"/>')
        s.append(f'<text x="{left - 14}" y="{y + 4.5:.1f}" font-size="13" font-weight="600" fill="{c["tx"]}" text-anchor="end">{html.escape(nm)}</text>')
        a, b = sx(h["c"]["ci95"][0]), sx(h["c"]["ci95"][1])
        s.append(f'<line x1="{a:.1f}" y1="{y:.1f}" x2="{b:.1f}" y2="{y:.1f}" stroke="{col}" stroke-width="2" stroke-linecap="round" opacity="0.55"/>')
        placed = []   # dots that would overlap step up and down off the row's line
        for e, failed in pts[pl["author"]]:
            x = sx(e)
            dy = next((o for o in (0, -7, 7, -13, 13) if all(abs(x - px) >= 7 or o != po for px, po in placed)), 0)
            placed.append((x, dy))
            s.append(f'<circle cx="{x:.1f}" cy="{y + dy:.1f}" r="3.2" fill="{c["bg"] if failed else col}" stroke="{col}" stroke-width="{1.2 if failed else 0}" opacity="0.75"/>')
        s.append(f'<circle cx="{sx(h["c"]["elo"]):.1f}" cy="{y:.1f}" r="6.5" fill="{col}" stroke="{c["tx"]}" stroke-width="1.6"/>')
        costs = [d.cost.get(p["id"]) for p in rows if not p.get("failed") and d.cost.get(p["id"]) is not None]
        cost = statistics.mean(costs) if costs else None
        for (_, x), v, bold in zip(cols, (h["c"]["elo"], h["q"]["elo"], h["p"]["elo"], money(cost), len(rows)), (True, False, False, False, False)):
            s.append(f'<text x="{x}" y="{y + 4.5:.1f}" font-size="{13.5 if bold else 12.5}" font-weight="{700 if bold else 400}" '
                     f'fill="{c["tx"] if bold else c["mut"]}" text-anchor="end">{v}</text>')
    if any(f for v in pts.values() for _, f in v):
        s.append(f'<text x="{W - 24}" y="{bottom + 20}" font-size="11" fill="{c["mut"]}" text-anchor="end">hollow dot = failed run</text>')
    s.append("</svg>")
    out.write_text("\n".join(s) + "\n")


# ------------------------------------------------------------------ more charts (bench README)

def save_webp(src, dst, max_px, quality):
    from PIL import Image
    dst.parent.mkdir(parents=True, exist_ok=True)
    im = Image.open(src).convert("RGB")
    im.thumbnail((max_px, max_px), Image.LANCZOS)
    im.save(dst, format="WEBP", quality=quality, method=4)


def painting_png(p):
    f = local_folder(p["id"], p["subject"])
    if f and (f / "plate/painting.png").is_file():
        return f / "plate/painting.png"
    return None


OVERVIEW_SUBJECTS = ("prout-laundresses-qs", "manet-morisot-fan-crop-qs")   # the README grid already shows Mittens


def overview(d, outs, subjects=OVERVIEW_SUBJECTS):
    from PIL import Image, ImageDraw, ImageFont
    top = d.ranked("L4")
    rows_spec = []
    for sid in subjects:
        orig = next(MAIN / o for s, _, _, o, _ in CORE5 if s == sid)
        auto = next(p for p in d.rows if p.get("auto") and p["subject"] == sid)
        items = [(ref_name(sid), orig), ("Auto 0.6 · 1000", painting_png(auto))]
        for pl in top:
            r = next((p for p in d.rows if p["subject"] == sid and p["author"] == pl["author"] and p["level"] == "L4" and not p.get("failed")), None)
            if r and painting_png(r):
                items.append((f"{NAME.get(pl['author'], pl['author'])} L4 · {pl['h2h']['c']['elo']}", painting_png(r)))
            if len(items) == 7:
                break
        rows_spec.append(items)
    tw, th, pad, gap, cap_h = 224, 286, 14, 10, 26
    W = pad * 2 + 7 * tw + 6 * gap
    H = pad * 2 + 2 * (th + cap_h) + 22   # same size as the old overview (the post's figure is fixed to it)
    canvas = Image.new("RGB", (W, H), (251, 249, 245))
    draw = ImageDraw.Draw(canvas)
    try:
        font = ImageFont.truetype("/System/Library/Fonts/Helvetica.ttc", 14)
        small = ImageFont.truetype("/System/Library/Fonts/Helvetica.ttc", 12)
    except Exception:
        font = small = ImageFont.load_default()
    for ri, items in enumerate(rows_spec):
        y0 = pad + ri * (th + cap_h + 22)
        for ci, (lbl, fp) in enumerate(items):
            x0 = pad + ci * (tw + gap)
            draw.rectangle([x0, y0, x0 + tw, y0 + th], fill=(242, 238, 230), outline=(222, 215, 200))
            if fp and Path(fp).is_file():
                im = Image.open(fp).convert("RGB")
                im.thumbnail((tw, th), Image.Resampling.LANCZOS)
                canvas.paste(im, (x0 + (tw - im.width) // 2, y0 + (th - im.height) // 2))
            draw.text((x0 + 4, y0 + th + 6), lbl, fill=(43, 39, 35), font=font)
    for o in outs:
        o.parent.mkdir(parents=True, exist_ok=True)
        canvas.save(o, "WEBP", quality=86, method=4)


# ------------------------------------------------------------------ animated process grid (Mittens, L4)

AUTO052_MITTENS = Path(os.environ["UNPAINT_AUTO052_MITTENS"]) if os.environ.get("UNPAINT_AUTO052_MITTENS") else None   # the 0.5.2 release Auto run of Mittens (9f541bf5), for the README grid
GRID_STEPS, GRID_MS, GRID_HOLD_MS = 40, 110, 3000


def equal_progress_frames(painting, steps):
    """(`steps` frame paths, their frame indices) at equal steps of measured progress (bench/scorer/readings.py progress()), from the
    untouched paper (step 0) to the finished sheet (last step): each step shows the first frame at or past it."""
    from PIL import Image, ImageChops, ImageStat
    sys.path.insert(0, str(REPO / "bench/scorer"))
    import readings as R
    d, frames = R.film(str(painting))

    def small(src, size=None):   # readings.progress() without numpy: same 192 px BOX downsample, summed |X - F|
        with Image.open(os.path.join(d, src)) as im:
            im = im.convert("RGB")
            if size is None:
                k = R.PROGRESS_SIDE / max(im.size)
                size = (max(1, round(im.size[0] * k)), max(1, round(im.size[1] * k))) if k < 1 else im.size
            return (im.resize(size, Image.BOX) if im.size != size else im.copy()), size

    cache_f = WORK / "cache/bench06-release-progress.json"
    st = os.stat(os.path.join(d, "frames.json"))
    key = f"{d}:{st.st_mtime_ns}:{st.st_size}:{len(frames)}"
    cache = load(cache_f) if cache_f.is_file() else {}
    if key in cache:
        prog = cache[key]
        return pick(d, frames, prog, steps)
    dist = lambda a, b: sum(ImageStat.Stat(ImageChops.difference(a, b)).sum)
    last, size = small(frames[-1]["src"])
    whole = dist(small(frames[0]["src"], size)[0], last)
    prog, top = [], 0.0
    for fr in frames[:-1]:
        top = max(top, min(1.0, 1.0 - dist(small(fr["src"], size)[0], last) / whole)) if whole > 0 else 1.0
        prog.append(top)
    prog.append(1.0)
    cache[key] = prog
    cache_f.parent.mkdir(parents=True, exist_ok=True)
    cache_f.write_text(json.dumps(cache))
    return pick(d, frames, prog, steps)


def pick(d, frames, prog, steps):
    idx = [next((j for j, p in enumerate(prog) if p >= k / (steps - 1) - 1e-9), len(frames) - 1) for k in range(steps)]
    idx[-1] = len(frames) - 1
    return [os.path.join(d, frames[i]["src"]) for i in idx], idx


def strokes_at(plate, idx):
    """Brush strokes on the sheet at each frame index, counted from the run's own tape: stroke-stats.json
    marksOverTime gives the paint strokes recorded after the tape's frame marker t (they show from frame t + 1).
    None when the run has no per-frame record."""
    try:
        m = load(Path(plate) / "stroke-stats.json")["marksOverTime"]
    except Exception:
        return None
    return [sum(x["paint"] for x in m if x["time"] < i) for i in idx]


GRID_CROP = (0.05, 0.05, 0.95, 0.725)
GRID_FAMILIES = [("astra63-m", "sol62-m"), ("carbon-m", "neon-m"), ("fable-m", "opus-m")]   # (flagship, mid tier), all L4 [Med]
GRID_NAME = {"astra63-m": "Astra 6.3 [Med]", "sol62-m": "Sol 6.2 [Med]", "carbon-m": "Carbon 4 [Med]", "neon-m": "Neon 4 [Med]",
             "fable-m": "Fable 5.2 [Med]", "opus-m": "Opus 5.5 [Med]"}   # same crop for every tile: central 90% wide, upper two thirds (square tiles)


def process_grid(d, out_dir):
    from PIL import Image, ImageDraw, ImageFont
    sid = "mittens-closeup-qs"
    auto06 = next(p for p in d.rows if p.get("auto") and p["subject"] == sid)
    a06 = painting_png(auto06)
    def film(png):
        paths, idx = equal_progress_frames(png, GRID_STEPS)
        counts = strokes_at(Path(png).parent, idx)
        if counts is None:
            warn(f"{png}: no per-frame stroke record; the grid counter is left off for this tile")
        return paths, counts

    f06 = film(a06)
    tiles = [  # (label, right, frames, reference?, strokes so far per step)
        ("Target", "", [MAIN / "data/handoff/sources/mittens-closeup.png"], True, None),
        ("Auto v0.6", "", f06[0], True, f06[1]),
    ]
    a052 = AUTO052_MITTENS / "plate/painting.png" if AUTO052_MITTENS else None
    if a052 and a052.is_file():
        f052 = film(a052)
        tiles.append(("Auto v0.5.2", "", f052[0], True, f052[1]))
    else:
        warn(f"no 0.5.2 Auto run of Mittens (set UNPAINT_AUTO052_MITTENS to its run folder); its tile is left blank")
        tiles.append(("Auto v0.5.2 (missing)", "", [], True, None))
    for row in (0, 1):   # middle row: each family's flagship; bottom row: its mid tier
        for fam in GRID_FAMILIES:
            author = fam[row]
            pl = d.players.get((author, "L4"))
            r = next((p for p in d.rows if p["subject"] == sid and p["author"] == author and p["level"] == "L4"
                      and not p.get("failed")), None)
            if not pl or not r or not painting_png(r):
                warn(f"grid: no L4 Mittens painting or ladder entry for {author}")
                tiles.append((f"{GRID_NAME[author]} · L4 (missing)", "", [], False, None))
                continue
            fm = film(painting_png(r))
            tiles.append((f"{GRID_NAME[author]} · L4", str(pl["h2h"]["c"]["elo"]), fm[0], False, fm[1]))
    frames = render_grid(tiles, cols=3, W=836, crop=GRID_CROP, aspect=1.0)
    save_anim(frames, out_dir, "mittens-process-l4", gif_scale=0.8)
    return frames


def _font(sz, bold=False):
    from PIL import ImageFont
    try:
        return ImageFont.truetype("/System/Library/Fonts/Helvetica.ttc", sz, index=1 if bold else 0)
    except Exception:
        return ImageFont.load_default()


def _text_w(dr, t, f):
    return dr.textbbox((0, 0), t, font=f)[2] if t else 0


def render_grid(tiles, cols, W, crop=(0, 0, 1, 1), aspect=None, pad=4, gap=4, band=22, steps=GRID_STEPS):
    """Animated tiles painting together: `tiles` = (label, right, frame paths, reference?, strokes so far per step).
    Every tile uses the same crop; a label band on top (label left, number right), a live stroke counter bottom right,
    a thin warm border on reference tiles. Returns the RGB frames."""
    from PIL import Image, ImageDraw
    tw = (W - 2 * pad - (cols - 1) * gap) // cols
    if aspect is None:   # tile height from the first picture's cropped shape
        first = next(fr[0] for _, _, fr, _, _ in tiles if fr)
        with Image.open(first) as im:
            w, h = im.size
        aspect = (h * (crop[3] - crop[1])) / (w * (crop[2] - crop[0]))
    th = round(tw * aspect)
    rows = -(-len(tiles) // cols)
    H = 2 * pad + rows * th + (rows - 1) * gap
    cache = {}

    def fit(path):
        if path not in cache:
            im = Image.open(path).convert("RGB")
            w, h = im.size
            im = im.crop((round(w * crop[0]), round(h * crop[1]), round(w * crop[2]), round(h * crop[3])))
            w, h = im.size   # a picture of another shape (the original) is cut to the tile's shape, never stretched
            if abs(w / h - tw / th) > 0.01:
                if w / h > tw / th:
                    nw = round(h * tw / th)
                    im = im.crop(((w - nw) // 2, 0, (w - nw) // 2 + nw, h))
                else:
                    nh = round(w * th / tw)
                    im = im.crop((0, (h - nh) // 2, w, (h - nh) // 2 + nh))
            cache[path] = im.resize((tw, th), Image.Resampling.LANCZOS)
        return cache[path]

    overlays = []   # the band is the same every frame: draw it once as an RGBA overlay
    for label, right, fr, ref, _ in tiles:
        ov = Image.new("RGBA", (tw, th), (0, 0, 0, 0))
        dr = ImageDraw.Draw(ov)
        dr.rectangle([0, 0, tw, band], fill=(24, 20, 16, 160))
        rf = _font(13, True)
        rw = _text_w(dr, right, rf)
        sz = 13
        while sz > 8 and _text_w(dr, label, _font(sz, True)) > tw - rw - 20:
            sz -= 1
        dr.text((7, 4 + (13 - sz) / 2), label, font=_font(sz, True), fill=(255, 255, 255, 255))
        if right:
            dr.text((tw - 7 - rw, 4), right, font=rf, fill=(255, 214, 160, 255))
        if ref:
            dr.rectangle([0, 0, tw - 1, th - 1], outline=(200, 164, 110, 255), width=2)
        overlays.append(ov)

    frames = []
    for k in range(steps):
        cv = Image.new("RGB", (W, H), (251, 249, 245))
        for n, (label, right, fr, ref, counts) in enumerate(tiles):
            x0, y0 = pad + (n % cols) * (tw + gap), pad + (n // cols) * (th + gap)
            tile = fit(fr[min(k, len(fr) - 1)]).copy() if fr else Image.new("RGB", (tw, th), (242, 239, 233))
            tile.paste(overlays[n], (0, 0), overlays[n])
            if counts:
                txt = f"{counts[min(k, len(counts) - 1)]:,} strokes"
                cf = _font(10, True)
                cw = _text_w(ImageDraw.Draw(tile), txt, cf)
                chip = Image.new("RGBA", (cw + 12, 17), (24, 20, 16, 160))
                ImageDraw.Draw(chip).text((6, 2), txt, font=cf, fill=(255, 255, 255, 255))
                tile.paste(chip, (tw - cw - 12 - 4, th - 17 - 4), chip)
            cv.paste(tile, (x0, y0))
        frames.append(cv)
    return frames


def save_anim(frames, out_dir, stem, gif_scale=0.8, quality=80, colors=128):
    """Animated WebP + a smaller GIF fallback; the last frame is held GRID_HOLD_MS. Warns over 8 MB."""
    from PIL import Image
    out_dir.mkdir(parents=True, exist_ok=True)
    durations = [GRID_MS] * (len(frames) - 1) + [GRID_HOLD_MS]
    frames[0].save(out_dir / f"{stem}.webp", save_all=True, append_images=frames[1:], duration=durations,
                   loop=0, quality=quality, method=4)
    W, H = frames[0].size
    gw, gh = round(W * gif_scale), round(H * gif_scale)
    pal = [f.resize((gw, gh), Image.Resampling.LANCZOS).quantize(colors=colors, method=Image.Quantize.MEDIANCUT,
                                                                 dither=Image.Dither.NONE) for f in frames]
    pal[0].save(out_dir / f"{stem}.gif", save_all=True, append_images=pal[1:], duration=durations, loop=0,
                optimize=True, disposal=1)
    for f in (f"{stem}.webp", f"{stem}.gif"):
        mb = (out_dir / f).stat().st_size / 1e6
        if mb > 8:
            warn(f"{f} is {mb:.1f} MB (over 8 MB)")


# ------------------------------------------------------------------ bench README pictures

BENCH_GRID_SUBJECT = "prout-laundresses-qs"   # where the differences read best (checked by eye on a contact sheet)
BENCH_GRID = [("astra63-m", "L3"), ("astra63-m", "L4"), ("sol62-m", "L2"), ("carbon-high", "L3"), ("carbon-m", "L4"),
              ("fable-m", "L4"), ("opus-m", "L3"), ("neon-m", "L1"), ("wonderfull-m", "L3"), ("sonnet-m", "L4")]   # best to worst, every level
LEVEL_RUN = ("mittens-closeup-qs", "neon-m")   # the one model that ran L1-L4 at the same effort
LOOKS_RUN = ("mittens-closeup-qs", "astra63-m", "L4")


def short_name(author):
    """'Astra 6.3 [Med]' from the ladder label 'Codex Astra 6.3 [Med]' (tool name dropped)."""
    lab = next(pl["label"] for (a, _), pl in DATA_REF[0].players.items() if a == author)
    lab = re.sub(r"^Gemini 4 (\S+)", r"\1 4", lab)   # 'Gemini 4 Neon [Med]' -> 'Neon 4 [Med]', as in the README grid
    return re.sub(r"^(Codex|Claude|Muse)\s+", "", lab).strip()


DATA_REF = [None]


def run_row(d, sid, author, level):
    return next((p for p in d.rows if p["subject"] == sid and p["author"] == author and p["level"] == level
                 and not p.get("failed")), None)


def _film(png):
    paths, idx = equal_progress_frames(png, GRID_STEPS)
    counts = strokes_at(Path(png).parent, idx)
    if counts is None:
        warn(f"{png}: no per-frame stroke record; its counter is left off")
    return paths, counts


def bench_grid(d, out_dir):
    """Twelve tiles painting Prout together: the original, Auto 0.6, and ten cells from best to worst."""
    sid = BENCH_GRID_SUBJECT
    target = next(MAIN / t for s_, _, _, t, _ in CORE5 if s_ == sid)
    auto = next(p for p in d.rows if p.get("auto") and p["subject"] == sid)
    fa = _film(painting_png(auto))
    tiles = [(f"{ref_name(sid)} · Prout", "", [target], True, None), ("Auto 0.6", "1000", fa[0], True, fa[1])]
    for author, level in BENCH_GRID:
        pl, r = d.players.get((author, level)), run_row(d, sid, author, level)
        if not pl or not r or not painting_png(r):
            warn(f"bench grid: no {author} {level} painting of {sid}")
            continue
        f = _film(painting_png(r))
        tiles.append((f"{short_name(author)} · {level}", str(pl["h2h"]["c"]["elo"]), f[0], False, f[1]))
    frames = render_grid(tiles, cols=4, W=1040)
    save_anim(frames, out_dir, "bench-06-grid", gif_scale=0.6, quality=72, colors=96)
    return frames


def neon_levels(d, out_dir):
    """The same model at L1-L4 on the same picture, painting side by side, with its Elo per level."""
    sid, author = LEVEL_RUN
    target = next(MAIN / t for s_, _, _, t, _ in CORE5 if s_ == sid)
    tiles = [(ref_name(sid), "", [target], True, None)]
    for level in ("L1", "L2", "L3", "L4"):
        pl, r = d.players.get((author, level)), run_row(d, sid, author, level)
        if not pl or not r or not painting_png(r):
            warn(f"levels row: no {author} {level} painting of {sid}")
            continue
        f = _film(painting_png(r))
        tiles.append((f"{short_name(author)} · {level}", str(pl["h2h"]["c"]["elo"]), f[0], False, f[1]))
    frames = render_grid(tiles, cols=5, W=1040, crop=GRID_CROP, aspect=1.0)
    save_anim(frames, out_dir, "bench-06-levels-neon", gif_scale=0.8)
    return frames


def _thumb(path, w, h, fade=False, border=False):
    from PIL import Image, ImageDraw
    im = Image.open(path).convert("RGB")
    im.thumbnail((w, h), Image.Resampling.LANCZOS)
    cv = Image.new("RGB", (w, h), (251, 249, 245))
    cv.paste(im, ((w - im.width) // 2, (h - im.height) // 2))
    if fade:
        cv = Image.blend(cv, Image.new("RGB", (w, h), (251, 249, 245)), 0.45)
    if border:
        ImageDraw.Draw(cv).rectangle([0, 0, w - 1, h - 1], outline=(200, 140, 70), width=3)
    return cv


def _commands(cmd_file, n=9, width=31):
    """The first few ./unpaint and python commands the model actually ran (its own log), one line each."""
    out = []
    for block in Path(cmd_file).read_text().split("\n---\n"):
        line = block.strip().splitlines()[0] if block.strip() else ""
        line = re.sub(r"^/bin/zsh -lc ['\"]?", "", line)
        for part in re.split(r"\s*&&\s*", line):
            part = part.strip().strip("'\"")
            if part.startswith(("./unpaint", "python3 ")) and not part.startswith("python3 -c") and part not in out:
                out.append(part if len(part) <= width else part[:width - 1] + "…")
        if len(out) >= n:
            break
    return out[:n]


def levels_figure(d, out):
    """What each level gets: the pictures actually handed to the model at L1, L2, L3 (the run's sent/ folder) and,
    at L4, the same pictures plus a terminal (the first commands from the L4 run's own log)."""
    from PIL import Image, ImageDraw
    sid, author = LEVEL_RUN
    runs = {lv: local_folder(run_row(d, sid, author, lv)["id"], sid) for lv in ("L1", "L2", "L3", "L4")}
    names = [("source.jpg", "the picture"), ("study_1.jpg", "study 1"), ("study_2.jpg", "study 2"), ("study_3.jpg", "study 3"),
             ("drawing.jpg", "drawing"), ("traced-shapes.jpg", "traced shapes"), ("auto-painting.jpg", "Auto's painting")]
    have = {lv: [n for n in names if (runs[lv] / "author/sent" / n[0]).is_file()] for lv in ("L1", "L2", "L3")}
    head = [("L1", "the picture"), ("L2", "+ three colour studies"), ("L3", "+ drawing, shapes, Auto's painting"),
            ("L4", "same pictures + a terminal")]
    sub = ["writes a painting script, a few rounds"] * 3 + ["tests as it goes"]
    colw, gap, pad, top = 300, 22, 18, 128
    tw, th = 136, 179
    W = 2 * pad + 4 * colw + 3 * gap
    rows = max(-(-len(v) // 2) for v in have.values())
    H = top + rows * (th + 30) + pad
    cv = Image.new("RGB", (W, H), (251, 249, 245))
    dr = ImageDraw.Draw(cv)
    prev = set()
    for c, lv in enumerate(("L1", "L2", "L3", "L4")):
        x0 = pad + c * (colw + gap)
        dr.text((x0, 10), lv, font=_font(40, True), fill=(40, 32, 26))
        hf = 19
        while hf > 13 and _text_w(dr, head[c][1], _font(hf, True)) > colw:
            hf -= 1
        dr.text((x0, 62), head[c][1], font=_font(hf, True), fill=(40, 32, 26))
        dr.text((x0, 90), sub[c], font=_font(16), fill=(120, 110, 100))
        if lv != "L4":
            items = have[lv]
            for k, (f, cap) in enumerate(items):
                x, y = x0 + (k % 2) * (tw + 14), top + (k // 2) * (th + 30)
                new = f not in prev
                cv.paste(_thumb(runs[lv] / "author/sent" / f, tw, th, fade=not new, border=new), (x, y))
                dr.text((x, y + th + 3), cap, font=_font(15, new), fill=(40, 32, 26) if new else (150, 140, 130))
            prev |= {f for f, _ in items}
        else:
            sw, sh = 88, 116
            for k, (f, cap) in enumerate(have["L3"]):
                x, y = x0 + (k % 3) * (sw + 18), top + (k // 3) * (sh + 10)
                cv.paste(_thumb(runs["L3"] / "author/sent" / f, sw, sh, fade=True), (x, y))
            ty = top + 3 * (sh + 10) + 14
            cmds = _commands(runs["L4"] / "author/S.commands.txt")
            dr.rounded_rectangle([x0, ty, x0 + colw, ty + 52 + 25 * len(cmds)], radius=8, fill=(30, 30, 34))
            dr.text((x0 + 12, ty + 12), "its terminal, from the run log:", font=_font(15, True), fill=(255, 190, 120))
            for k, cmd in enumerate(cmds):
                dr.text((x0 + 12, ty + 42 + k * 25), "$ " + cmd, font=_font(15), fill=(225, 225, 230))
    out.parent.mkdir(parents=True, exist_ok=True)
    cv.save(out, "WEBP", quality=86, method=6)


def looks_strip(d, out):
    """One L4 run's test looks in order (author/look-paints/N-N/painting.png), then the final painting."""
    from PIL import Image
    sid, author, level = LOOKS_RUN
    f = local_folder(run_row(d, sid, author, level)["id"], sid)
    looks = {}
    for line in (f / "author/looks.jsonl").read_text().splitlines():
        try:
            j = json.loads(line)
        except ValueError:
            continue
        if "look" in j and "size" in j:
            looks[j["look"]] = j
    lp = sorted((int(p.name.split("-")[0]), p) for p in (f / "author/look-paints").iterdir() if p.is_dir())
    tiles = []
    for n, p in lp:
        if not (p / "painting.png").is_file():
            continue
        j = looks.get(n, {})
        what = {"half": "half size", "full": "full size, a part"}.get(j.get("size"), "")
        tiles.append((f"Look {n}" + (f" · {what}" if what else ""), "", [p / "painting.png"], False, None))
    tiles.append(("Final", "", [f / "plate/painting.png"], True, None))
    frames = render_grid(tiles, cols=3, W=900, crop=GRID_CROP, aspect=1.0, steps=1)
    out.parent.mkdir(parents=True, exist_ok=True)
    frames[0].save(out, "WEBP", quality=84, method=6)
    return len(tiles) - 1


def _trim_bottom(im, margin=28):
    """Cut the empty panel background under a chart (the panel's box can be taller than its chart)."""
    from PIL import ImageStat
    w, h = im.size
    y = h - 1
    while y > h // 3:
        row = im.crop((w // 10, y, w - w // 10, y + 1))
        if max(hi - lo for lo, hi in ImageStat.Stat(row).extrema) > 24:
            break
        y -= 1
    return im.crop((0, 0, w, min(h, y + margin))) if y + margin < h - 4 else im


def studio_shots():
    """Screenshots of the real Graphs panels (scripts/readme/shoot-graphs.mjs), saved as WebP for the bench README."""
    import subprocess
    from PIL import Image
    nm = REPO / "node_modules"
    made = False
    if not nm.exists() and (MAIN / "node_modules").is_dir():
        nm.symlink_to(MAIN / "node_modules")
        made = True
    try:
        subprocess.run(["node", str(REPO / "scripts/readme/shoot-graphs.mjs")], check=True, cwd=REPO)
    finally:
        if made:
            nm.unlink()
    for name in ("leaderboard", "pareto", "levels", "effort"):
        png = IMG / f"bench-06-{name}.png"
        if png.is_file():
            im = Image.open(png).convert("RGB")
            im = _trim_bottom(im)
            if im.width > 1800:
                im = im.resize((1800, round(im.height * 1800 / im.width)), Image.Resampling.LANCZOS)
            im.save(IMG / f"bench-06-{name}.webp", "WEBP", quality=88, method=6)
            png.unlink()
        else:
            warn(f"Graphs screenshot {png.name} missing")


def bench_pictures(d):
    DATA_REF[0] = d
    bench_grid(d, IMG)
    neon_levels(d, IMG)
    levels_figure(d, IMG / "bench-06-levels-what.webp")
    looks_strip(d, IMG / "bench-06-looks.webp")


# ------------------------------------------------------------------ Pages

NAV_CSS = """:root{color-scheme:dark;--bg:#3a3a3d;--panel:#29292c;--bd:#55555c;--tx:#f4f4f5;--mut:#a9a9b1;--acc:#ffb27a}
  .topbar{position:fixed;top:0;left:0;right:0;z-index:9999;background:var(--bg)}
  .nav{height:38px;display:flex;align-items:center;gap:20px;padding:0 14px;background:#232326;border-bottom:1px solid #111;font:600 14px/38px -apple-system,system-ui,sans-serif;white-space:nowrap;overflow-x:auto;scrollbar-width:none}
  .nav a{color:#d2d2d7;text-decoration:none}.nav a:hover{color:#fff}
  .nav .on{color:#fff;box-shadow:inset 0 -2px 0 var(--acc)}
  @media (max-width:640px){.nav{gap:14px;padding:0 10px;font-size:13px}.nav .long{display:none}}
  @media (max-width:480px){.site-head .long{display:none}}"""
# the demos' shared masthead (demos/site-head.css): 56 px, 52 px on phones
SITE_HEAD_CSS = '<link rel="stylesheet" href="../site-head.css">'
TOP_PX, TOP_PX_PHONE = 95, 91   # the masthead plus the 39 px tab bar
README_URL = "https://github.com/sabj/unpainting/tree/main/bench#readme"   # Pages deploys from main


def nav(on):
    tabs = [("index.html", "Viewer"), ("graphs.html", "Graphs"), ("sources.html", 'Sources<span class="long"> &amp; Elo</span>')]
    on_attr = 'class="on" '
    a = "".join(f'<a {on_attr if f == on else ""}href="./{f}">{t}</a>' for f, t in tabs)
    return ('<div class="topbar"><header class="site-head"><a class="site-mark" href="./index.html">Unpainting 0.6<span class="long"> benchmark</span></a>'
            f'<nav class="site-links"><a href="../">All demos</a><a href="{README_URL}" aria-label="Benchmark README">↗</a></nav></header>'
            f'<nav class="nav">{a}</nav></div>')


def pages(d, images=True):
    """Sources & Elo and Graphs. The Viewer (index.html, data.js, img/) is build-pages06.py's, run from here."""
    if images:
        import subprocess
        subprocess.run([sys.executable, str(Path(__file__).with_name("build-pages06.py"))], check=True)
    c = d.counts()

    # Sources & Elo
    def rows(pls, key):
        r = ""
        for i, pl in enumerate(pls, 1):
            e = pl[key] if key else pl
            r += (f"<tr><td>{i}</td><td><strong>{html.escape(pl['label'])}</strong></td><td>{pl['level']}</td><td>{pl['paintings']}"
                  f"{' (' + str(d.nfail(pl['author'], pl['level'])) + ' failed)' if d.nfail(pl['author'], pl['level']) else ''}</td>"
                  f"<td><strong>{fmt_ci(e['c'])}</strong></td><td>{fmt_ci(e['q'])}</td><td>{fmt_ci(e['p'])}</td></tr>")
        return r
    head = "<tr><th>#</th><th>Painter</th><th>Level</th><th>n</th><th>Combined (95% CI)</th><th>Quality</th><th>Process</th></tr>"
    l4 = d.ranked("L4")
    allp = d.ranked()
    vs = sorted(d.elo3["players"], key=lambda p: -p["c"]["elo"])
    eff = ""
    if d.effort:
        eff = "".join(f"<tr><td>{html.escape(cc['model'])}</td><td>{cc['effort']}</td><td>{cc['paintings']}</td><td><strong>{fmt_ci(cc['c'])}</strong></td>"
                      f"<td>{cc['q']['elo']}</td><td>{cc['p']['elo']}</td><td>{money(cc.get('costUSD'))}</td></tr>" for cc in d.effort["cells"])
    src_cards = "".join(
        f'<div class="card"><a href="./index.html?s={sid}"><img src="./img/{short}/target.webp" alt="{html.escape(title)}"></a>'
        f'<div class="meta"><span class="nm">{ref_name(sid)} · {html.escape(title)}</span>'
        f'<span class="sc">{html.escape(credit)}' + (f' · <a href="{SOURCE_URL[sid]}">source</a>' if sid in SOURCE_URL else "")
        + '</span></div></div>' for sid, short, title, _, credit in CORE5)
    why = Counter(x["why"] for x in d.fair.get("dropped", []))
    dropped = "; ".join(f"{n} {w}" for w, n in why.most_common())
    shtml = f'''<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">{SITE_HEAD_CSS}<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark">
<title>Unpainting 0.6 benchmark · Sources &amp; Elo</title><link rel="icon" href="data:,">
<style>
  {NAV_CSS}
  body{{margin:0;padding:{TOP_PX + 16}px 20px 40px;background:var(--bg);color:var(--tx);font:14px/1.5 system-ui,-apple-system,sans-serif;max-width:1200px;margin-inline:auto}}
  .grid{{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:12px;margin:12px 0 28px}}
  .card{{background:var(--panel);border:1px solid var(--bd);border-radius:8px;overflow:hidden}}
  .card img{{width:100%;aspect-ratio:4/3;object-fit:contain;background:#141416}}
  .meta{{padding:8px 10px;display:flex;flex-direction:column;gap:2px}}
  .nm{{font-weight:600;font-size:13px}}.sc{{font-size:11.5px;color:var(--mut)}}
  .mut{{color:var(--mut);margin-top:-6px}}
  a{{color:var(--acc)}}
  table{{width:100%;border-collapse:collapse;background:var(--panel);border:1px solid var(--bd);border-radius:8px;overflow:hidden;font-size:13px;margin-bottom:26px}}
  th,td{{padding:7px 10px;border-bottom:1px solid var(--bd);text-align:left}}
  th{{background:#2f2f35;color:var(--mut);font-weight:600}}
  @media (max-width:640px){{table{{display:block;overflow-x:auto}}th,td{{white-space:nowrap}}}}
</style></head><body>
{nav("sources.html")}
<h2>Core 5 pictures</h2>
<div class="grid">{src_cards}</div>
<p class="mut">Rights and sizes: <a href="https://github.com/sabj/unpainting/blob/main/bench/PICTURES.md">bench/PICTURES.md</a>. Click a picture to see its paintings.</p>
<h2>L4 leaderboard (medium effort)</h2>
<p class="mut">Head-to-head ladder, Auto 0.6 = 1000. One match per painting, worth its share of readings won; {c['vsAuto']} matches against Auto and {c['h2h']} head-to-head. A failed run counts as a lost match. {COMBINED}</p>
<table><thead>{head}</thead><tbody>{rows(l4, "h2h")}</tbody></table>
<p class="mut">Removed from the fair set, not shown anywhere here: {dropped}.</p>
<h2>Every cell (head-to-head ladder)</h2>
<table><thead>{head}</thead><tbody>{rows(allp, "h2h")}</tbody></table>
<h2>vs-Auto-only ladder</h2>
<p class="mut">The vs-Auto ladder: every painting plays only Auto, one match each; a painting that won no reading shows as a bound (≤). Its top end is squeezed, since matches against Auto can't separate two models that both beat it.</p>
<table><thead>{head}</thead><tbody>{rows(vs, None)}</tbody></table>
<h2>Effort illustration (not a leaderboard)</h2>
<p class="mut">Gemini L4 runs from the first 0.6 batch, all without the starting pictures (superseded, not in the tables above). Each model is compared only with itself across effort.</p>
<table><thead><tr><th>Model</th><th>Effort</th><th>n</th><th>Combined (95% CI)</th><th>Quality</th><th>Process</th><th>$ / painting</th></tr></thead><tbody>{eff}</tbody></table>
</body></html>'''
    (PAGES / "sources.html").write_text(shtml)

    # Graphs: Studio's Graphs page (it reads the same fair file), made easier to read for a newcomer
    if STUDIO_GRAPHS.is_file():
        if os.path.getmtime(STUDIO_GRAPHS) < os.path.getmtime(FAIR):
            warn(f"Studio Graphs ({time.ctime(os.path.getmtime(STUDIO_GRAPHS))}) is older than the fair file; rebuild it "
                 f"(python3 data/studio/graphs/make.py) and rerun this script")
        (PAGES / "graphs.html").write_text(graphs_page(STUDIO_GRAPHS.read_text()))
    else:
        warn(f"{STUDIO_GRAPHS} missing: graphs.html left as it was")


GRAPH_TITLES = [   # (Studio text, Pages text); each must be found, so a Studio change shows up here
    ("<title>0.6 Benchmark Graphs</title>", '<title>Unpainting 0.6 benchmark · Graphs</title><link rel="icon" href="data:,">'),
    ("<span>0. Elo (Auto 0.6 = 1000; head-to-head ladder)</span>", "<span>Elo by model, Auto 0.6 = 1000</span>"),
    ("<span>1. Family × Level</span>", "<span>Elo by model and level</span>"),
    ("<span>2. Autonomy &amp; Effort Scaling</span>", "<span>Level and effort</span>"),
    ("2a. Autonomy Trajectory (", "By level ("), (" · med effort: L1 → L2 → L3 → L4)", ", medium effort)"),
    ("2b. Effort Trajectory (", "By effort ("), (" · L4: low → med → high → xhigh)", ", L4, older runs)"),
    ("`3a. ${costWord()} Cost vs. Score (Pareto)`", "`Cost per painting vs Elo`"),
    ("3a. Wait-Free Cost vs. Score (Pareto)", "Cost per painting vs Elo"),
    ("<span>3b. Quality vs. Human-ness</span>", "<span>Quality vs process</span>"),
    ("<span>5. Model Leaderboard (95% Bootstrap CI) &amp; Compact Painting Heatmap</span>", "<span>Each model's paintings</span>"),
    ("5a. Model Leaderboard <span", "Rating and paintings <span"),
    ("5b. Model × Painting Heatmap (Core-5 × Model matrix)", "Elo per picture"),
    ("<span>6. L4b \"Open-Book Optimizer\" vs. Honest L4 &amp; Auto 0.6</span>", "<span>L4b open-book control</span>"),
    ("<span>7. Autonomy Lanes (L1–L4 &amp; Ext 10) &amp; Per-Judge Bias Audit</span>", "<span>Levels in detail and judges</span>"),
    ("7a. Score by Model &amp; Autonomy Lane (95% CI · hollow = completed-only · faded = partial cohort)", "Score by model and level"),
    ("7b. Per-Judge Scoring Comparison (C formula)", "Per judge"),
    ("<span>8. Reference &amp; Audits · Published 0.2.1 V1→V5 · Failure Audit (", "<span>History, cost and failures ("),
    (') · API Cost &amp; Auto Complexity (<span id="autoCnt"></span>)</span>', ')<span id="autoCnt" hidden></span></span>'),
    ("· full Core-5 view: head-to-head ladder (model-vs-model + vs-Auto matches); narrower views: matches vs Auto only · sorted by",
     "· matches vs Auto and head-to-head on the full Core 5 view, vs Auto only on narrower views · sorted by"),
    ("family = mean of its full-cohort models · s subjects · m models · faded = partial cohort",
     "family row = mean of its models · s = pictures, m = models · faded = not every picture"),
    ("Each line is one matched-subject cohort · ±1 SE · tiers with fewer than 3 subjects are not drawn",
     "±1 SE · a point needs 3 or more pictures"),
    ('s += `<text x="${padL+5}" y="${(gy+12).toFixed(1)}" fill="#ff8a80" font-size="9.5">H ≥ ${st.gateF}% gate · applied per painting</text>`;', ""),
    ('s += `<line x1="${padL}" y1="${gy.toFixed(1)}" x2="${W-padR}" y2="${gy.toFixed(1)}" stroke="#ff8a80" stroke-width="1.4" stroke-dasharray="4,3"/>`;\n  ', ""),
    ("8a. Published 0.2.1 Round Progression (V1 → V5 · J1 Panel)", "0.2.1 rounds"),
    ("`8b. ${costWord()} Model API Cost per Painting", "`Cost per painting"),
    ("8c. Auto 0.6 Complexity by Painting", "Auto 0.6 by picture"),
    ("8d. Failures and runs that lost every reading", "Failures and runs that lost every reading"),
    # GRAPH_JS draws chart text 1.18x larger, so the label placers must allow for wider labels
    ('const estW = lbl.length * (onP ? 5.9 : 5.4);', 'const estW = lbl.length * (onP ? 5.9 : 5.4) * 1.18;'),
    ('const lbl = rowName(p), estW = lbl.length * (onP ? 5.7 : 5.3);', 'const lbl = rowName(p), estW = lbl.length * (onP ? 5.7 : 5.3) * 1.18;'),
    ('const w = text.length * fontPx * 0.56, best', 'const w = text.length * fontPx * 0.56 * 1.18, best'),
    ('spot.anc === "end" ? spot.x - txt.length * 5.8 : spot.x, spot.anc === "end" ? spot.x : spot.x + txt.length * 5.8', 'spot.anc === "end" ? spot.x - txt.length * 6.85 : spot.x, spot.anc === "end" ? spot.x : spot.x + txt.length * 6.85'),
    ('tw = vTxt.length * 5.2;', 'tw = vTxt.length * 6.1;'),
    ('  const dots = pts.map(p => [sx(p.qPlot), sy(p.H)]);', '  const dots = pts.map(p => [sx(p.qPlot), sy(p.H), qhPareto.has(p.key) ? 13 : 9]);'),
    # the scatter charts: room for the larger axis numbers, and labels clear of error bars and rings
    ('const W = 640, H = 265, padL = 50, padR = 24, padT = 22, padB = 36;', 'const W = 640, H = 265, padL = 62, padR = 24, padT = 22, padB = 36;'),
    ('const W = 640, H = 265, padL = 46, padR = 20, padT = 18, padB = 36;', 'const W = 640, H = 265, padL = 58, padR = 20, padT = 18, padB = 36;'),
    ('  const placed = autoBox ? [autoBox] : [];\n  // Place frontier', '  const placed = autoBox ? [autoBox] : [];\n  const bars = sorted.filter(p => p.ci95).map(p => [sx(costVal(p)), sy(p.ci95[1]), sy(p.ci95[0]), p.key]);\n  // Place frontier'),
    ('      if (autoLineY != null && Math.abs(ty - 3.5 - autoLineY) < 7.5) pen += 160;\n', '      bars.forEach(([bx, hi, lo, k]) => { if (k !== p.key && x0 - 2 < bx && bx < x1 + 2 && ty + 2 > hi && ty - 10 < lo) pen += 30; });\n      if (autoLineY != null && Math.abs(ty - 3.5 - autoLineY) < 7.5) pen += 160;\n'),
    ('if (x0 < padL + 2 || x1 > W - padR - 2 || ly < padT + 9 || ly > H - padB - 3) pen += 500;\n      dots.forEach(([dx, dy]) => { if ((dx !== cx || dy !== cy) && x0 - 6 <= dx && dx <= x1 + 6 && Math.abs(ly - 3 - dy) < 9) pen += 140; });', 'if (x0 < padL + 2 || x1 > W - 3 || ly < padT + 9 || ly > H - padB - 3) pen += 500;\n      dots.forEach(([dx, dy, room]) => { if ((dx !== cx || dy !== cy) && x0 - 8 <= dx && dx <= x1 + 8 && Math.abs(ly - 3 - dy) < room) pen += 140; });'),
]
GRAPH_CSS = """
body{font-size:14px;max-width:1680px;padding:6px 10px 24px}
h1{font-size:18px;margin:4px 0 4px;gap:10px}
h1 .seg button{font-size:13px;padding:3px 9px}
.lead{margin:0 0 8px;color:var(--dim);font-size:13.5px}
#optBox{margin-bottom:8px}
.controls{position:static;box-shadow:none;margin-bottom:0}
.panel{padding:7px 10px;margin-bottom:8px}.grid{gap:8px;margin-bottom:8px}
.panel h2{font-size:16px}details.fold>summary{font-size:15px}
.panel h3,details.fold h3{font-size:14px!important}
.cap{font-size:12.5px}
table{font-size:13.5px}th{font-size:12.5px}th,td{padding:3px 7px}
table.hm{font-size:13px}table.hm th,table.hm th.rowh{font-size:12.5px}table.hm td{min-width:44px;padding:3px 5px}
.seg button,.btn{font-size:12.5px;padding:3px 8px}.chip{font-size:12px}.clbl{font-size:11px}
#tip{font-size:13px}
.matrix-meter{width:150px;height:26px}
@media(max-width:640px){table.elo td .ci{display:none}.matrix-meter{width:116px;height:20px}}
@media(max-width:640px){#optBox .seg{flex-wrap:wrap}}
svg.chart text{paint-order:stroke;stroke:#29292c;stroke-width:3px;stroke-linejoin:round}
"""
GRAPH_JS = """<script>
(function(){
  // the level switch stays in view; everything else is under Options
  var h = document.querySelector("h1"), lv = document.getElementById("lvlSeg"), b = document.getElementById("optBtn"), box = document.getElementById("optBox");
  if (h && lv) h.insertBefore(lv, b);
  b.onclick = function(){ box.hidden = !box.hidden; b.classList.toggle("on", !box.hidden); };
  // chart labels a size larger (the charts scale with the page; their own sizes were set for Studio's small type)
  function grow(){ document.querySelectorAll("svg.chart text:not([data-g])").forEach(function(t){ var f = parseFloat(t.getAttribute("font-size")); t.setAttribute("data-g", "1"); if (f) t.setAttribute("font-size", (f * 1.18).toFixed(1)); }); }
  grow(); new MutationObserver(grow).observe(document.body, { childList: true, subtree: true });
})();
</script>"""


def graphs_page(g):
    """Studio's Graphs page for Pages: the Pages nav, plain titles, larger type, the expert controls under Options."""
    for old, new in GRAPH_TITLES:
        if old not in g:
            warn(f"graphs: Studio text not found, title left as Studio has it: {old[:60]}")
        g = g.replace(old, new)
    g = g.replace('<script src="../nav.js"></script>', "")
    g = re.sub(r"<!--.*?-->", "", g, flags=re.S)
    g = g.replace("</style></head>", GRAPH_CSS + "</style><style>" + NAV_CSS
                  + f"\n  html{{padding-top:{TOP_PX}px}}@media (max-width:480px){{html{{padding-top:{TOP_PX_PHONE}px}}}}</style></head>", 1)
    g = g.replace('<meta charset="utf-8">', '<meta charset="utf-8">' + SITE_HEAD_CSS, 1)
    h1 = re.search(r"<h1>.*?</h1>", g, flags=re.S)
    g = g.replace(h1.group(0), '<h1>How the models compare <span id="srcPill" class="pill base" hidden></span>'
                  '<button class="btn" id="optBtn">Options</button></h1>\n'
                  '<p class="lead">Elo against Auto 0.6, which is 1000. Every painting played Auto and other models\' '
                  'paintings of the same picture. Hover a point for details.</p>', 1)
    i, j = g.index('<p class="exnote" id="exclNote">'), g.index('<p id="takeaways"')
    g = g[:i] + '<div id="optBox" hidden>' + g[i:j].rstrip() + "</div>\n\n" + g[j:]
    g = re.sub(r"<body([^>]*)>", lambda m: f"<body{m.group(1)}>\n{nav('graphs.html')}", g, count=1)
    g = g.replace("</body>", GRAPH_JS + "</body>", 1)
    g = re.sub(r"/Users/[^\"'<\s]+", "<local>", g)
    return g


# ------------------------------------------------------------------ Part 3 post data

def painting_elo(share):
    """One painting's Elo against Auto 0.6 from its share of readings won: one match plus the ladders' half-win prior."""
    s = (share + 0.5) / 2
    return round(1000 + 400 * math.log10(s / (1 - s)))


def post_data(d, post):
    """Part 3's chart data: per-cell Elo from the head-to-head ladder, per-painting vs-Auto shares and Elo (the same
    vs-Auto matches the ladder fits, from bench/elo06/h2h.py's gather), wait-free cost, and the effort illustration."""
    sys.path.insert(0, str(REPO / "bench/elo06"))
    import h2h as H
    va = {x["id"]: x for x in H.gather("today")["vsAuto"]}
    subjects = [[sid, SUBJ_NAME[sid], True] for sid, *_ in CORE5]
    authors = []
    for pl in d.ranked():
        if pl["author"] not in authors:
            authors.append(pl["author"])
    models = [[a, tagged(next(pl["label"] for pl in d.h2h["players"] if pl["author"] == a)).replace("Codex ", "").replace("Gemini 4 ", "").replace("Claude ", "").replace("Muse ", ""),
               *POST_COLORS.get(a, ("#888888", ""))] for a in authors]
    items = []
    for p in d.rows:
        if p.get("auto"):
            continue
        v = va.get(p["id"])
        it = {"id": p["id"], "k": p["author"], "l": p["level"], "s": p["subject"],
              "$": round(d.cost[p["id"]], 3) if d.cost.get(p["id"]) is not None else None}
        if p.get("failed"):
            it.update(failed=1, qs=0.0, ps=0.0, E=painting_elo(0.0), Eq=painting_elo(0.0), Ep=painting_elo(0.0))
        elif v:
            q, pp = v["q"], v["p"]
            it.update(qs=round(q, 4), ps=round(pp, 4), E=painting_elo((q + pp) / 2), Eq=painting_elo(q), Ep=painting_elo(pp))
        items.append(it)
    cells = [{"k": pl["author"], "l": pl["level"], "n": pl["paintings"], "label": tagged(pl["label"]),
              "C": pl["h2h"]["c"], "Q": pl["h2h"]["q"], "P": pl["h2h"]["p"],
              "cost": d.mean_cost(pl["author"], pl["level"])} for pl in d.ranked()]
    effort = None
    if d.effort:
        effort = {"note": "within-model, no starting pictures (an earlier L4 batch; not comparable with the ladder)",
                  "cells": [{"model": c["model"], "effort": c["effort"], "n": c["paintings"], "C": c["c"], "Q": c["q"], "P": c["p"],
                             "cost": c.get("costUSD")} for c in d.effort["cells"]]}
    doc = {
        "release": "0.6", "anchor": "Auto 0.6 = 1000",
        "source": "unpainting scripts/readme/bench06-release.py: results-fair-06.json, h2h/elo-h2h.json, bench/elo06 vs-Auto matches",
        "subjects": subjects, "models": models, "cells": cells, "items": items, "effort": effort,
        "matches": d.h2h["matches"], "failed": [p["id"] for p in d.failed],
        "removed": [x["id"] for x in d.fair.get("dropped", [])],
    }
    (post / "data").mkdir(exist_ok=True)
    (post / "data/bench-06.json").write_text(json.dumps(doc, ensure_ascii=False, separators=(",", ":")) + "\n")


# ------------------------------------------------------------------ main

def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--post", default=str(DEFAULT_POST) if DEFAULT_POST.is_dir() else None,
                    help="Part 3 post folder (writes data/bench-06.json and images/v06/benchmark-overview.webp)")
    ap.add_argument("--no-post", action="store_true")
    ap.add_argument("--no-images", action="store_true", help="skip re-encoding the Pages paintings and the overview")
    ap.add_argument("--strict", action="store_true", help="fail if the ladders and the fair file disagree")
    a = ap.parse_args()
    d = Data()
    if a.strict and WARN:
        raise SystemExit(f"{len(WARN)} consistency warnings (see above); rerun the ladders first")
    import subprocess
    subprocess.run([sys.executable, str(Path(__file__).with_name("make-auto-evolution.py")), "--ramp", str(RAMP / "ramp-elo.json"),
                    "--h2h", str(H2H), "--out", str(IMG / "auto-evolution.svg")], check=True)
    write_markdown(d)
    svg_chart(d, IMG / "bench-elo-06.svg")
    post = None if a.no_post or not a.post else Path(a.post)
    if not a.no_images:
        process_grid(d, IMG)
        bench_pictures(d)
        outs = [IMG / "benchmark-overview.webp"] + ([post / "images/v06/benchmark-overview.webp"] if post else [])
        overview(d, outs)
    pages(d, images=not a.no_images)
    if not a.no_images:
        studio_shots()   # after graphs.html is written: the bench README shows Studio's own charts
    if post:
        post_data(d, post)
        for f in ("bench-elo-06.svg", "mittens-process-l4.webp", "auto-evolution.svg"):   # the post shows the same images
            if (IMG / f).is_file():
                shutil.copyfile(IMG / f, post / "images/v06" / f)
    c = d.counts()
    print(f"bench06-release: {c['paintings']} paintings ({c['failed']} failed), {c['cells']} cells, "
          f"{c['vsAuto']} vs-Auto + {c['h2h']} head-to-head matches; post: {post or 'skipped'}; {len(WARN)} warnings")


if __name__ == "__main__":
    main()
