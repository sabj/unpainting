#!/usr/bin/env python3
"""Three Elo ladders from the 0.6 leaderboard, every painting a match against Auto 0.6 on its subject (Auto = 1000):
Quality (the 8 side-by-side painting readings), Process (the 8 pairwise film readings, H versus Auto) and Combined
(both reading sets pooled, equal weight). With every match against Auto, Bradley-Terry is the logit of the pooled win
share; one half-win prior reading keeps 100% and 0% finite. 95% intervals: bootstrap over paintings (2000).

This is the vs-Auto-only ladder. The headline ladder (vs Auto + head to head) is h2h.py fit.

usage: elo3.py [--out DIR] [results.json ...]   (later files add or replace paintings by id)
Reads the fair results file and the vs-Auto process readings under $UNPAINT_WORK (see paths.py); refit.py runs the
same fit from matches-06.json with no run folders."""
import argparse, glob, json, math, os, random, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import paths  # noqa: E402

WHAT = __doc__.split("\n")[0]


def process_readings():
    """{painting id: [1, 0.5, 0, ...]} from the vs-Auto sequence-* readings (later passes win)."""
    proc = {}
    for d in paths.read_dirs():
        for pdir in glob.glob(f"{d}/*"):
            ws = []
            for f in glob.glob(f"{pdir}/sequence-*.json"):
                try:
                    j = json.load(open(f))
                except Exception:
                    continue
                if j.get("ok") and j.get("win") in ("cand", "auto", "tie"):
                    ws.append({"cand": 1.0, "tie": 0.5, "auto": 0.0}[j["win"]])
            if ws:
                proc[os.path.basename(pdir)] = ws
    return proc


def gather(res_files):
    """The fit's inputs, in the order the fit reads them: [{id, cell, subject, failed | qWinPct + pWins + pN}]."""
    paintings = {}
    for f in res_files:
        r = json.load(open(f))
        ps = r["paintings"] if isinstance(r, dict) and "paintings" in r else r
        for p in ps:
            paintings[p["id"]] = p
    proc = process_readings()
    out, skipped = [], []
    for pid, p in paintings.items():
        if p.get("author") in (None, "auto"):
            continue
        rec = {"id": pid, "cell": [p["author"], p["level"]], "subject": p.get("subject")}
        if p.get("failed"):
            out.append({**rec, "failed": True})
            continue
        q = p.get("quality") or {}
        if q.get("winPct") is None or q.get("faults"):
            skipped.append([pid, "no quality"]); continue
        pw = proc.get(pid)
        if not pw:
            skipped.append([pid, "no process readings"]); continue
        out.append({**rec, "qWinPct": q["winPct"], "pWins": sum(pw), "pN": len(pw)})
    return {"paintings": out, "skipped": skipped}


def elo(w, n):
    s = (w + 0.5) / (n + 1)
    return 1000 + 400 * math.log10(s / (1 - s))


def _fit(ms, which):
    # the painting is the unit: each painting is ONE match, scored by its share of readings won (combined: the mean
    # of its quality and process shares), so one painting's 8 readings never weigh as 8 wins
    w = n = 0
    for qw, qn, pw, pn, _ in ms:
        q, p = qw / qn, pw / pn
        w += q if which == "q" else p if which == "p" else (q + p) / 2
        n += 1
    return elo(w, n), (w / n if n else None)


def fit_from(inputs, labels, res_files=(), seed=6, boots=2000):
    rows = {}
    for x in inputs["paintings"]:
        c = tuple(x["cell"])
        if x.get("failed"):   # a genuine model failure is a painting that lost every reading: one match at share 0
            m = (0.0, 1, 0.0, 1, x["subject"])
        else:
            qn = 8
            m = (x["qWinPct"] / 100 * qn, qn, x["pWins"], x["pN"], x["subject"])
        rows.setdefault(c, []).append(m)
    rnd = random.Random(seed)
    out = []
    lo, hi = int(0.025 * boots), int(0.975 * boots) - 1
    for (author, level), ms in rows.items():
        rec = {"author": author, "label": labels.get(author, author), "level": level, "paintings": len(ms), "subjects": len({m[4] for m in ms})}
        for k in ("q", "p", "c"):
            e, share = _fit(ms, k)
            bs = sorted(_fit([rnd.choice(ms) for _ in ms], k)[0] for _ in range(boots))
            rec[k] = {"elo": round(e), "ci95": [round(bs[lo]), round(bs[hi])], "winShare": round(100 * share, 1)}
        out.append(rec)
    out.sort(key=lambda r: -r["c"]["elo"])
    return {"what": WHAT, "results": [os.path.basename(f) for f in res_files], "players": out, "skipped": inputs["skipped"]}


def markdown(doc):
    md = ["# Elo against Auto only (Unpainting 0.6)\n", "| Painter | Level | n | Quality Elo | Process Elo | **Combined Elo** |", "|---|---|---:|---:|---:|---:|", "| Auto 0.6 | Auto | — | 1000 | 1000 | **1000** |"]
    for r in doc["players"]:
        c = lambda k: (f"≤ {r[k]['elo']} (0 wins)" if r[k]['winShare'] == 0 else f"≥ {r[k]['elo']} (all wins)" if r[k]['winShare'] == 100
                       else f"{r[k]['elo']} ({r[k]['ci95'][0]}–{r[k]['ci95'][1]})" if r['paintings'] > 1 else f"{r[k]['elo']} (n=1)")
        md.append(f"| {paths.tagged(r['label'])} | {r['level']} | {r['paintings']} | {c('q')} | {c('p')} | **{c('c')}** |")
    return "\n".join(md) + "\n"


def write(doc, out_dir):
    os.makedirs(out_dir, exist_ok=True)
    json.dump(doc, open(f"{out_dir}/elo3.json", "w"), indent=1)
    open(f"{out_dir}/elo3.md", "w").write(markdown(doc))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("results", nargs="*")
    ap.add_argument("--out", default=paths.ANALYSIS)
    a = ap.parse_args()
    res = a.results or [paths.FAIR]
    doc = fit_from(gather(res), paths.labels(), res)
    write(doc, a.out)
    print(markdown(doc)); print(f"skipped {len(doc['skipped'])}:", doc["skipped"][:8])


if __name__ == "__main__":
    main()
