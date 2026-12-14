"""The headline: three Elo ladders against Auto (Auto = 1000), every painting a match against Auto on its subject
(the method of work/06-analysis/elo3.py, now part of the scorer):

  Quality   the side-by-side painting readings (kind "single" in the versus-auto modes): candidate, Auto or tie
  Process   the pairwise film readings (kind "sequence" with --human-mode versus-auto): the same, of the process
  Combined  both reading sets pooled, equal weight a reading

With every match against Auto, Bradley-Terry is the logit of the pooled win share (a tie is half a win); one half-win
prior reading keeps 100% and 0% finite: Elo = 1000 + 400 log10(s / (1 - s)), s = (wins + 0.5) / (n + 1). 95%
intervals: bootstrap over a player's paintings (2000 draws, a fixed seed).

A painting's quality and process readings count only when both are readings OF THE SAME PAINTING: each reading carries
the sha256 of the painting file it judged (paintingSha), and a reading of another file (an earlier painting under the
same run id, merged from another scoring pass) is dropped and counted. A painting with no quality or no process
reading of its present file is left out of the ladder and listed.

Position bias, judge by judge: the share of decided readings (not ties) that picked the picture shown second. The
versus-auto readings alternate the order (odd reading: the candidate first; even: Auto first), so a judge with no
bias picks the second-shown half the time.

  python3 bench/scorer/elo_ladder.py RESULTS.json [MORE.json ...] [--out DIR]   (readings beside each, in readings/)
"""
import argparse, glob, json, math, os, random
from collections import defaultdict

BOOT = 2000
SEED = 6
WIN = {"cand": 1.0, "tie": 0.5, "auto": 0.0}


def elo(w, n):
    s = (w + 0.5) / (n + 1)
    return 1000 + 400 * math.log10(s / (1 - s))


def _fit(ms, which):
    w = n = 0.0
    for m in ms:
        if which in ("q", "c"):
            w += m["qw"]; n += m["qn"]
        if which in ("p", "c"):
            w += m["pw"]; n += m["pn"]
    return elo(w, n), (w / n if n else None)


def second_shown(reading):
    """Whether this reading picked the picture shown second (None: a tie, or no order recorded). The reading's
    index k (1-based) is its place among the balanced readings: odd k shows the candidate first."""
    k, win = reading.get("k"), reading.get("win")
    if k is None or win not in ("cand", "auto"):
        return None
    cand_first = k % 2 == 1
    return (win == "auto") if cand_first else (win == "cand")


def ladder(rows, readings, boot=BOOT, seed=SEED):
    """`rows`: the results' paintings ({id, author, level, subject, auto, failed, paintingSha}); `readings`:
    {painting id: [{kind: "single"|"sequence", judge, k, win, paintingSha}]}. Returns {players, skipped, dropped,
    positionBias, method}."""
    by = defaultdict(list)
    skipped, dropped = [], 0
    bias = defaultdict(lambda: {"second": 0, "decided": 0, "ties": 0})
    for p in rows:
        for r in readings.get(p["id"], []):
            if r.get("win") not in WIN:
                continue
            if p.get("paintingSha") and r.get("paintingSha") and r["paintingSha"] != p["paintingSha"]:
                continue
            s = second_shown(r)
            b = bias[r.get("judge") or "?"]
            if s is None:
                b["ties"] += r.get("win") == "tie"
            else:
                b["decided"] += 1; b["second"] += s
    for p in rows:
        if p.get("auto") or p.get("author") in (None, "auto") or p.get("failed"):
            continue
        rs = [r for r in readings.get(p["id"], []) if r.get("win") in WIN]
        mine = [r for r in rs if not (p.get("paintingSha") and r.get("paintingSha")) or r["paintingSha"] == p["paintingSha"]]
        dropped += len(rs) - len(mine)
        q = [WIN[r["win"]] for r in mine if r.get("kind") == "single"]
        pr = [WIN[r["win"]] for r in mine if r.get("kind") == "sequence"]
        if not q:
            skipped.append({"id": p["id"], "why": "no quality reading of this painting file"}); continue
        if not pr:
            skipped.append({"id": p["id"], "why": "no process reading of this painting file (score with --human-mode versus-auto)"}); continue
        by[(p["author"], p.get("level"))].append({"qw": sum(q), "qn": len(q), "pw": sum(pr), "pn": len(pr), "subject": p.get("subject"), "label": p.get("label")})
    rnd = random.Random(seed)
    players = []
    for (author, level), ms in sorted(by.items(), key=lambda kv: (str(kv[0][0]), str(kv[0][1]))):
        rec = {"author": author, "label": next((m["label"] for m in ms if m.get("label")), author), "level": level, "paintings": len(ms), "subjects": len({m["subject"] for m in ms})}
        for k in ("q", "p", "c"):
            e, share = _fit(ms, k)
            boots = sorted(_fit([rnd.choice(ms) for _ in ms], k)[0] for _ in range(boot))
            lo, hi = boots[int(0.025 * boot)], boots[int(0.975 * boot) - 1]
            rec[{"q": "quality", "p": "process", "c": "combined"}[k]] = {"elo": round(e), "ci95": [round(lo), round(hi)], "winShare": round(100 * share, 1) if share is not None else None}
        players.append(rec)
    players.sort(key=lambda r: -r["combined"]["elo"])
    pb = {j: {**b, "secondShare": round(100 * b["second"] / b["decided"], 1) if b["decided"] else None} for j, b in sorted(bias.items())}
    return {"method": "Elo against Auto (= 1000): logit of the pooled win share with a half-win prior; 95%% CI by bootstrap over paintings (%d draws, seed %d); quality and process readings bound to the same painting file by sha256" % (boot, seed),
            "players": players, "skipped": skipped, "droppedReadings": dropped, "positionBias": pb}


def readings_from_got(got, sha_of):
    """{painting id: [reading]} from score.py's in-memory readings {(key, kind): {judge: [reading or None]}}."""
    out = defaultdict(list)
    for (key, kind), by_judge in got.items():
        if kind not in ("single", "sequence"):
            continue
        for judge, rs in by_judge.items():
            for k, r in enumerate(rs, 1):
                if r and r.get("win") in WIN:
                    out[key].append({"kind": kind, "judge": judge, "k": k, "win": r["win"], "paintingSha": r.get("paintingSha") or sha_of.get(key)})
    return out


def readings_from_dir(d):
    """{painting id: [reading]} from a scoring pass's readings folder (readings/<id>/<kind>-<judge>-<k>.json)."""
    out = defaultdict(list)
    for f in glob.glob(os.path.join(d, "*", "*.json")):
        name = os.path.basename(f)
        kind = name.split("-", 1)[0]
        if kind not in ("single", "sequence"):
            continue
        try:
            with open(f) as fh:
                r = json.load(fh)
        except (OSError, ValueError):
            continue
        if not r.get("ok") or r.get("win") not in WIN:
            continue
        try:
            k = int(name.rsplit("-", 1)[1].split(".")[0])
        except ValueError:
            k = None
        out[os.path.basename(os.path.dirname(f))].append({"kind": kind, "judge": r.get("judge"), "k": k, "win": r["win"], "paintingSha": r.get("paintingSha")})
    return out


def _cell(r, k):
    x = r[k]
    if x["winShare"] == 0:
        return f"≤ {x['elo']} (0 wins)"
    if x["winShare"] == 100:
        return f"≥ {x['elo']} (all wins)"
    return f"{x['elo']} ({x['ci95'][0]}–{x['ci95'][1]})" if r["paintings"] > 1 else f"{x['elo']} (n=1)"


def markdown(e):
    """The headline table and the judges' position bias, as SCORES.md lines."""
    L = ["## Headline: Elo against Auto (Auto = 1000)", "", e["method"] + ".", "",
         "| Painter | Level | n | Quality Elo | Process Elo | **Combined Elo** |", "|---|---|---:|---:|---:|---:|", "| Auto | Auto | — | 1000 | 1000 | **1000** |"]
    L += [f"| {r['label']} | {r['level']} | {r['paintings']} | {_cell(r, 'quality')} | {_cell(r, 'process')} | **{_cell(r, 'combined')}** |" for r in e["players"]]
    L += ["", "### Judges' position bias", "", "Share of decided readings (ties left out) that picked the picture shown second; the order alternates, so 50% is no bias.", "",
          "| Judge | Picked the second-shown | Decided readings | Ties |", "|---|---:|---:|---:|"]
    L += [f"| {j} | {b['secondShare'] if b['secondShare'] is not None else '—'}% | {b['decided']} | {b['ties']} |" for j, b in e["positionBias"].items()]
    if e["skipped"]:
        L += ["", f"Not in the ladder ({len(e['skipped'])}): " + "; ".join(f"{s['id']} ({s['why']})" for s in e["skipped"][:30]) + (" …" if len(e["skipped"]) > 30 else "")]
    if e["droppedReadings"]:
        L += ["", f"{e['droppedReadings']} readings were of another file than the painting now in its run folder and are not counted."]
    return L + [""]


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("results", nargs="+", help="results.json of a scoring pass (its readings/ beside it); later files add or replace paintings by id")
    ap.add_argument("--out", help="folder for elo.json and elo.md (default: beside the last results.json)")
    a = ap.parse_args(argv)
    rows, reads = {}, defaultdict(list)
    for f in a.results:
        with open(f) as fh:
            doc = json.load(fh)
        for p in doc.get("paintings", []):
            rows[p["id"]] = p
        for pid, rs in readings_from_dir(os.path.join(os.path.dirname(os.path.abspath(f)), "readings")).items():
            reads[pid] += rs
    e = ladder(list(rows.values()), reads)
    out = a.out or os.path.dirname(os.path.abspath(a.results[-1]))
    os.makedirs(out, exist_ok=True)
    with open(os.path.join(out, "elo.json"), "w") as fh:
        json.dump(e, fh, indent=1)
    with open(os.path.join(out, "elo.md"), "w") as fh:
        fh.write("\n".join(markdown(e)))
    print("\n".join(markdown(e)))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
