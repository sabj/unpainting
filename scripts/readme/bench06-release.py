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
  docs/img/bench-elo-06.svg                           L4 leaderboard chart (Combined with 95% CI, Quality, Process)
  docs/img/benchmark-overview.webp                    Prout and Manet: original, Auto 0.6, top L4 paintings
  docs/img/bench-06-*.{webp,gif}                      bench README: the 12-painter Prout grid, what each level gets, Neon L1-L4,
                                                      one run's test looks, and screenshots of the Graphs panels
  demos/bench-06/{index,sources,graphs}.html + img/   GitHub Pages snapshot (graphs.html = sanitized Studio Graphs)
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
     "photo by Sam Jackson, made into a watercolour image with an image generator"),
    ("turner-esseillon-qs", "turner", "Turner · L'Esseillon", "data/studio/img/turner-esseillon.jpg",
     "Joseph Mallord William Turner, The Fort of L'Esseillon, Val de la Maurienne, France, 1835–36 · The Metropolitan Museum of Art"),
    ("manet-morisot-fan-crop-qs", "manet", "Manet · Morisot", "data/studio/img/manet-morisot-fan-crop.jpg",
     "Édouard Manet, Portrait of Berthe Morisot with a Fan, 1874 (detail) · Art Institute of Chicago"),
    ("prout-laundresses-qs", "prout", "Prout · Laundresses", "data/studio/img/prout-laundresses.jpg",
     "Samuel Prout, Laundresses before the Wasserturm, Nuremberg · National Gallery of Art, Washington"),
    ("white-ships-1488-qs", "ships", "Sargent · White Ships", "data/studio/img/white-ships-1488.jpg",
     "John Singer Sargent, White Ships, 1908 · Brooklyn Museum"),
]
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
    return (f"`{c['paintings']}` paintings in the fair set (`{c['models']}` by models, `{c['auto']}` by Auto; "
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
        f"stops, an expired login, a full disk) were painted again. With the L4 reruns, {c['added']} runs in the fair set "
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
        f"came out pale. In the fair set it touched one painting, Auto's Prout ({lifted}% of the drawn line pixels); no "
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
    out = ["| Subject | Paintings scored | Top L4 painter on the ladder | Its painting's quality readings won vs Auto |",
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
        "In the chart the two lines are Quality and Process. The table's Combined is fitted on each match's average "
        "result, so it sits near, but not exactly at, the middle of the two lines.",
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

def svg_chart(d, out):
    l4 = d.ranked("L4")
    lo_e, hi_e = 400, 1400
    for pl in l4:
        lo_e = min(lo_e, pl["h2h"]["c"]["ci95"][0], pl["h2h"]["q"]["elo"], pl["h2h"]["p"]["elo"])
        hi_e = max(hi_e, pl["h2h"]["c"]["ci95"][1], pl["h2h"]["q"]["elo"], pl["h2h"]["p"]["elo"])
    lo_e, hi_e = math.floor(lo_e / 100) * 100, math.ceil(hi_e / 100) * 100
    W, left, right, top, rowh = 900, 260, 30, 64, 34
    H = top + rowh * len(l4) + 60
    sx = lambda e: left + (e - lo_e) / (hi_e - lo_e) * (W - left - right)
    s = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}" font-family="system-ui,-apple-system,Segoe UI,Helvetica,Arial,sans-serif">',
         f'<rect width="{W}" height="{H}" fill="#fbf9f5"/>',
         f'<text x="{left}" y="24" font-size="15" font-weight="700" fill="#2b2723">Unpainting 0.6 · L4 (medium effort) · Elo, Auto 0.6 = 1000</text>',
         f'<text x="{left}" y="44" font-size="11.5" fill="#6b645c">bars start at Auto (1000) · bar = Combined, whisker = its 95% range · ○ Quality · ◆ Process</text>']
    for e in range(lo_e, hi_e + 1, 100):
        x = sx(e)
        s.append(f'<line x1="{x:.1f}" y1="{top - 6}" x2="{x:.1f}" y2="{H - 40}" stroke="{"#9a8f80" if e == 1000 else "#e6e0d6"}" stroke-width="{1.4 if e == 1000 else 1}"/>')
        s.append(f'<text x="{x:.1f}" y="{H - 24}" font-size="11" fill="#6b645c" text-anchor="middle">{e}</text>')
    for i, pl in enumerate(l4):
        y = top + i * rowh + rowh / 2
        h = pl["h2h"]
        col = POST_COLORS.get(pl["author"], ("#888", ""))[0]
        nm = pl["label"] + (f" (n={pl['paintings']})" if pl["paintings"] < 5 else "")
        s.append(f'<text x="{left - 10}" y="{y + 4:.1f}" font-size="12.5" fill="#2b2723" text-anchor="end">{html.escape(nm)} '
                 f'<tspan font-weight="700">{h["c"]["elo"]}</tspan></text>')
        x0, x1 = sx(1000), sx(h["c"]["elo"])
        s.append(f'<rect x="{min(x0, x1):.1f}" y="{y - 8:.1f}" width="{abs(x1 - x0):.1f}" height="16" fill="{col}" opacity="0.85" rx="2"/>')
        a, b = sx(h["c"]["ci95"][0]), sx(h["c"]["ci95"][1])
        s.append(f'<line x1="{a:.1f}" y1="{y:.1f}" x2="{b:.1f}" y2="{y:.1f}" stroke="#2b2723" stroke-width="1.3"/>')
        s.append(f'<line x1="{a:.1f}" y1="{y - 5:.1f}" x2="{a:.1f}" y2="{y + 5:.1f}" stroke="#2b2723" stroke-width="1.3"/>')
        s.append(f'<line x1="{b:.1f}" y1="{y - 5:.1f}" x2="{b:.1f}" y2="{y + 5:.1f}" stroke="#2b2723" stroke-width="1.3"/>')
        qx, px = sx(h["q"]["elo"]), sx(h["p"]["elo"])
        s.append(f'<circle cx="{qx:.1f}" cy="{y:.1f}" r="4" fill="#fbf9f5" stroke="#2b2723" stroke-width="1.3"/>')
        s.append(f'<path d="M{px:.1f} {y - 5:.1f} L{px + 5:.1f} {y:.1f} L{px:.1f} {y + 5:.1f} L{px - 5:.1f} {y:.1f} Z" fill="#2b2723"/>')
    s.append(f'<text x="{sx(1000):.1f}" y="{H - 8}" font-size="11" font-weight="700" fill="#6b645c" text-anchor="middle">Auto 0.6</text>')
    kx = 16
    for col, fam in (("#2d7ff9", "Codex"), ("#2da44e", "Gemini"), ("#d4772c", "Claude")):
        s.append(f'<rect x="{kx}" y="{H - 18}" width="10" height="10" fill="{col}" opacity="0.85" rx="2"/>'
                 f'<text x="{kx + 14}" y="{H - 9}" font-size="11" fill="#6b645c">{fam}</text>')
        kx += 70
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

AUTO052_MITTENS = Path.home() / "Scratch/unpainting-clock/work/release-052/auto-runs/auto-mittens-closeup-qs"   # 0.5.2 release run (9f541bf5)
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
    a052 = AUTO052_MITTENS / "plate/painting.png"
    if a052.is_file():
        f052 = film(a052)
        tiles.append(("Auto v0.5.2", "", f052[0], True, f052[1]))
    else:
        warn(f"{AUTO052_MITTENS}: no 0.5.2 Auto run; its tile is left blank")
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

NAV_CSS = """:root{color-scheme:dark;--bg:#1c1c1f;--panel:#26262a;--bd:#3a3a42;--tx:#f4f4f5;--mut:#a1a1aa;--acc:#ffb27a}
  .nav{position:fixed;top:0;left:0;right:0;height:38px;background:#262629;border-bottom:1px solid #3f3f46;display:flex;align-items:center;gap:18px;padding:0 16px;z-index:99;font-size:13px}
  .nav a{color:var(--mut);text-decoration:none;padding:10px 0}
  .nav a.on{color:#fff;border-bottom:2px solid var(--acc)}"""


def nav(on):
    tabs = [("index.html", "Viewer"), ("graphs.html", "Graphs"), ("sources.html", "Sources &amp; Elo")]
    on_attr = 'class="on" '
    a = "".join(f'\n  <a {on_attr if f == on else ""}href="./{f}">{t}</a>' for f, t in tabs)
    return (f'<nav class="nav">\n  <strong>Unpainting 0.6 Benchmark</strong>{a}\n'
            f'  <a href="https://github.com/sabj/unpainting/blob/0.6/bench/README.md" style="margin-left:auto">Docs &amp; Replicate ↗</a>\n</nav>')


def pages(d, images=True):
    img = PAGES / "img"
    if images:
        if img.is_dir():
            shutil.rmtree(img)
        img.mkdir(parents=True)
    removed = d.fair.get("dropped", [])
    viewer = []
    for sid, short, title, orig_rel, credit in CORE5:
        if images:
            save_webp(MAIN / orig_rel, img / f"{short}--original.webp", 840, 84)
        auto = next(p for p in d.rows if p.get("auto") and p["subject"] == sid)
        if images and painting_png(auto):
            save_webp(painting_png(auto), img / f"{short}--auto--Auto.webp", 720, 80)
        cards = []
        for p in d.rows:
            if p["subject"] != sid or p.get("auto"):
                continue
            pl = d.players.get((p["author"], p["level"]))
            fn = f"{short}--{p['author']}--{p['level']}.webp"
            png = None if p.get("failed") else painting_png(p)
            if images and png:
                save_webp(png, img / fn, 720, 80)
            if not p.get("failed") and not png:
                warn(f"{p['id']}: no local painting.png for the Viewer")
            cards.append({
                "label": f"{pl['label'] if pl else p['author']} · {p['level']}", "level": p["level"],
                "img": f"./img/{fn}" if png else None, "failed": bool(p.get("failed")),
                "elo": pl["h2h"]["c"]["elo"] if pl else None, "q": pl["h2h"]["q"]["elo"] if pl else None,
                "p": pl["h2h"]["p"]["elo"] if pl else None,
                "w": (p.get("quality") or {}).get("winPct"),
            })
        cards.sort(key=lambda c: -(c["elo"] or 0))
        gone = [x for x in removed if x["id"].startswith(short + "--")]
        viewer.append({"id": sid, "title": title, "credit": credit, "ref": ref_name(sid), "orig": f"./img/{short}--original.webp",
                       "auto": f"./img/{short}--auto--Auto.webp", "cards": cards,
                       "removed": len(gone), "removedWhy": dict(Counter(x["why"] for x in gone))})
    c = d.counts()
    note = (f"{c['models']} model paintings ({c['failed']} failure, a lost match), {c['vsAuto']} matches against Auto, {c['h2h']} "
            f"head-to-head. Numbers on a card are its painter's Elo at that level (Auto 0.6 = 1000); 'won N% vs Auto' is "
            f"this painting's share of quality readings won against Auto's painting. Superseded runs are removed and not shown.")
    vhtml = f'''<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark">
<title>Unpainting 0.6 Benchmark · Viewer</title>
<style>
  {NAV_CSS}
  *{{box-sizing:border-box}}
  body{{margin:0;padding-top:46px;background:var(--bg);color:var(--tx);font:14px/1.45 system-ui,-apple-system,sans-serif}}
  .bar{{display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:10px 16px;background:var(--panel);border-bottom:1px solid var(--bd);position:sticky;top:38px;z-index:50}}
  .btn{{background:#323238;color:#e4e4e7;border:1px solid #484852;border-radius:6px;padding:5px 11px;cursor:pointer;font-size:12.5px}}
  .btn.on{{background:var(--acc);color:#18181b;border-color:var(--acc);font-weight:600}}
  .grid{{display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:12px;padding:14px 16px}}
  .card{{background:var(--panel);border:1px solid var(--bd);border-radius:8px;overflow:hidden;display:flex;flex-direction:column}}
  .card.ref{{border-color:var(--acc)}}
  .card img{{width:100%;aspect-ratio:4/3;object-fit:contain;background:#141416;cursor:zoom-in}}
  .card .fail{{width:100%;aspect-ratio:4/3;display:flex;align-items:center;justify-content:center;background:#141416;color:var(--mut);font-size:12.5px;padding:12px;text-align:center}}
  .sec-hd{{padding:14px 16px 4px;font-size:11.5px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:var(--mut);display:flex;align-items:center;gap:10px}}
  .sec-hd::after{{content:"";flex:1;height:1px;background:var(--bd)}}
  .ref-grid{{display:grid;grid-template-columns:repeat(2,minmax(260px,380px));gap:14px;padding:6px 16px 12px}}
  .meta{{padding:9px 11px;display:flex;flex-direction:column;gap:3px}}
  .nm{{font-weight:700;font-size:13.5px;color:#fff;line-height:1.25}}
  .sc{{font-size:12.5px;color:#d4d4d8;line-height:1.25}}
  .sc b{{color:var(--acc);font-weight:700}}
  .note{{padding:8px 16px 0;color:var(--mut);font-size:12.5px;max-width:1100px}}
  #lb{{position:fixed;inset:0;background:rgba(0,0,0,.9);display:none;align-items:center;justify-content:center;flex-direction:column;gap:10px;z-index:999;cursor:zoom-out}}
  #lb img{{max-width:94vw;max-height:86vh;object-fit:contain}}
</style></head><body>
{nav("index.html")}
<div class="bar" id="subjBar"></div>
<p class="note">{html.escape(note)}</p>
<div class="sec-hd">Reference · Original or target &amp; Auto 0.6</div><div class="ref-grid" id="refGrid"></div><div class="sec-hd">Models · ranked by Combined Elo</div><div class="grid" id="grid"></div>
<p class="note" id="removed"></p>
<div id="lb" onclick="this.style.display='none'"><img id="lbImg"><div id="lbCap" style="color:#e4e4e7;font-size:13px"></div></div>
<script>
const DATA = {json.dumps(viewer, ensure_ascii=False)};
const LV = ["ALL","L4","L3","L2","L1"];
const _qp = new URLSearchParams(location.search || location.hash.replace(/^#/, ""));
const _s = _qp.get("s") || _qp.get("subject");
let cur = Math.max(0, DATA.findIndex(d => d.id === _s));
let lvl = LV.includes((_qp.get("lvl") || _qp.get("level") || "").toUpperCase()) ? (_qp.get("lvl") || _qp.get("level")).toUpperCase() : "ALL";
function syncUrl(){{ try{{ const u=new URLSearchParams(); u.set("s",DATA[cur].id); if(lvl!=="ALL") u.set("lvl",lvl); history.replaceState(null,"","?"+u.toString()); }}catch(e){{}} }}
function esc(s){{ return String(s).replace(/[&<>"']/g, c => ({{"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}})[c]); }}
function render() {{
  const s = DATA[cur];
  document.getElementById("subjBar").innerHTML = DATA.map((x, i) => `<button class="btn ${{i===cur?'on':''}}" onclick="cur=${{i}};render()">${{esc(x.title)}}</button>`).join("")
    + `<span style="margin-left:auto;color:var(--mut);font-size:12px">Level:</span>`
    + LV.map(l => `<button class="btn ${{l===lvl?'on':''}}" onclick="lvl='${{l}}';render()">${{l}}</button>`).join("");
  document.getElementById("refGrid").innerHTML =
    `<div class="card ref"><img src="${{s.orig}}" data-cap="${{esc(s.ref + ' · ' + s.title + ' (' + s.credit + ')')}}"><div class="meta"><span class="nm">${{s.ref}} · ${{esc(s.title)}}</span><span class="sc"><b>Reference</b> · ${{esc(s.credit)}}</span></div></div>`
  + `<div class="card ref"><img src="${{s.auto}}" data-cap="Auto 0.6 · Elo 1000"><div class="meta"><span class="nm">Auto 0.6 (house baseline)</span><span class="sc"><b>1000</b> by definition · $0 API</span></div></div>`;
  let h = "";
  for (const c of s.cards.filter(c => lvl === "ALL" || c.level === lvl)) {{
    const sc = c.elo == null ? "not on the ladder" : `<b>${{c.elo}}</b> Combined · Q ${{c.q}} · P ${{c.p}}` + (c.w != null ? ` · won ${{Math.round(c.w)}}% vs Auto` : "");
    const pic = c.img ? `<img loading="lazy" src="${{c.img}}" data-cap="${{esc(c.label + ' · Combined ' + c.elo)}}">` : `<div class="fail">${{c.failed ? "Failed run (no painting): counts as a lost match" : "painting not found"}}</div>`;
    h += `<div class="card">${{pic}}<div class="meta"><span class="nm">${{esc(c.label)}}</span><span class="sc">${{sc}}</span></div></div>`;
  }}
  document.getElementById("grid").innerHTML = h;
  document.getElementById("removed").textContent = s.removed ? `Removed, not shown: ${{Object.entries(s.removedWhy).map(([w,n]) => n + " " + w).join("; ")}}.` : "";
  syncUrl();
}}
document.addEventListener("click", e => {{ const im = e.target.closest("img[data-cap]"); if (!im) return; document.getElementById("lbImg").src = im.src; document.getElementById("lbCap").textContent = im.dataset.cap; document.getElementById("lb").style.display = "flex"; }});
render();
</script></body></html>'''
    (PAGES / "index.html").write_text(vhtml)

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
    src_cards = "".join(f'<div class="card"><img src="./img/{short}--original.webp"><div class="meta"><span class="nm">{ref_name(sid)} · {html.escape(title)}</span>'
                        f'<span class="sc">{html.escape(credit)}</span></div></div>' for sid, short, title, _, credit in CORE5)
    shtml = f'''<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark">
<title>Unpainting 0.6 Benchmark · Sources &amp; Elo</title>
<style>
  {NAV_CSS}
  body{{margin:0;padding:54px 20px 40px;background:var(--bg);color:var(--tx);font:14px/1.5 system-ui,-apple-system,sans-serif;max-width:1200px;margin-inline:auto}}
  .grid{{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:12px;margin:12px 0 28px}}
  .card{{background:var(--panel);border:1px solid var(--bd);border-radius:8px;overflow:hidden}}
  .card img{{width:100%;aspect-ratio:4/3;object-fit:contain;background:#141416}}
  .meta{{padding:8px 10px;display:flex;flex-direction:column;gap:2px}}
  .nm{{font-weight:600;font-size:13px}}.sc{{font-size:11.5px;color:var(--mut)}}
  .mut{{color:var(--mut);margin-top:-6px}}
  table{{width:100%;border-collapse:collapse;background:var(--panel);border:1px solid var(--bd);border-radius:8px;overflow:hidden;font-size:13px;margin-bottom:26px}}
  th,td{{padding:7px 10px;border-bottom:1px solid var(--bd);text-align:left}}
  th{{background:#2f2f35;color:var(--mut);font-weight:600}}
</style></head><body>
{nav("sources.html")}
<h2>Core 5 pictures</h2>
<div class="grid">{src_cards}</div>
<h2>L4 leaderboard (medium effort)</h2>
<p class="mut">Head-to-head ladder, Auto 0.6 = 1000. One match per painting, worth its share of readings won; {c['vsAuto']} matches against Auto and {c['h2h']} head-to-head. A failed run counts as a lost match. {COMBINED}</p>
<table><thead>{head}</thead><tbody>{rows(l4, "h2h")}</tbody></table>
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

    # Graphs: Studio's Graphs page (it reads the same fair file), with the Pages nav and no local paths
    if STUDIO_GRAPHS.is_file():
        if os.path.getmtime(STUDIO_GRAPHS) < os.path.getmtime(FAIR):
            warn(f"Studio Graphs ({time.ctime(os.path.getmtime(STUDIO_GRAPHS))}) is older than the fair file; rebuild it "
                 f"(python3 data/studio/graphs/make.py) and rerun this script")
        g = STUDIO_GRAPHS.read_text()
        nav_g = nav("graphs.html").replace('<nav class="nav">', '<nav class="nav" style="position:fixed;top:0;left:0;right:0;height:38px;background:#262629;border-bottom:1px solid #3f3f46;display:flex;align-items:center;gap:18px;padding:0 16px;z-index:9999;font:500 13px/1 system-ui,-apple-system,sans-serif;color:#e4e4e7">')
        nav_g = nav_g.replace('class="on" href', 'style="color:#fff;text-decoration:none;border-bottom:2px solid #ffb27a;padding:10px 0" href').replace('<a href', '<a style="color:#a1a1aa;text-decoration:none" href').replace(
            '" style="margin-left:auto">', '">').replace('style="color:#a1a1aa;text-decoration:none" href="https://', 'style="margin-left:auto;color:#a1a1aa;text-decoration:none" href="https://')
        banner = ('<div style="margin:0;padding:8px 16px;background:#2a2622;color:#e4d9c8;font:13px/1.4 system-ui,'
                  '-apple-system,sans-serif;border-bottom:1px solid #3f3f46">Studio\'s analysis view of the same fair run set and '
                  'head-to-head ladder (tables on <a href="./sources.html" style="color:#ffb27a">Sources &amp; Elo</a>). '
                  'The "C (old gated)" option is the retired score.<br><b>Start with panel 0 (the ladder) and 5a. The rest is for '
                  'digging.</b> The effort chart (2b) is an illustration from superseded runs (no starting pictures).</div>')
        g = re.sub(r"<nav\b[^>]*>.*?</nav>", "", g, flags=re.S)
        g = re.sub(r"<body([^>]*)>", lambda m: f"<body{m.group(1)}>\n{nav_g}\n{banner}", g, count=1)
        g = re.sub(r"/Users/[^\"'<\s]+", "<local>", g)
        g = g.replace('<script src="../nav.js"></script>', "")
        (PAGES / "graphs.html").write_text(g)
    else:
        warn(f"{STUDIO_GRAPHS} missing: graphs.html left as it was")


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
