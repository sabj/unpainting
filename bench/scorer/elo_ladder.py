"""The headline: Elo ladders against Auto (Auto = 1000), every painting a match against Auto on its subject
(the method of work/06-analysis/elo3.py, now part of the scorer):

  Quality   the side-by-side painting readings (kind "single" in the versus-auto modes): candidate, Auto or tie
  Process   the pairwise film readings (kind "sequence" with --human-mode versus-auto): the same, of the process
  Combined  both reading sets pooled, equal weight a reading

When rows carry humanness (humanness.py), each player's headline is Quality Elo plus the mean of its paintings'
humanness points (0 at lower >= 30, falling linearly to -400 at 0; under 0 a painting is clearly inhuman and loses
every quality reading; machine order from strokes caps at -200 without stacking). Process and Combined stay as extra
columns. L4b is never ranked: its players go into a separate openBook list, quality only.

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
import argparse, glob, json, math, os, random, sys
from collections import defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)
import humanness as H  # noqa: E402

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


def _fit_headline(ms):
    e, _ = _fit(ms, "q")
    return e + sum(m["points"] for m in ms) / len(ms)


def _is_open_book(p):
    return str(p.get("level") or "").strip().lower() == "l4b"


def _row_label(p):
    lbl = str(p.get("label") or "").strip()
    ver = str(p.get("version") or "").strip()
    if not lbl:
        lbl = str(p.get("author") or "").strip()
    if ver and ver not in lbl:
        lbl = f"{lbl} {ver}".strip()
    return lbl or None


def _auto_info(rows):
    autos = [p for p in rows if p.get("auto") or p.get("author") == "auto"]
    release = None
    label = None
    for p in autos:
        rel = p.get("release") or p.get("version") or (p.get("code") or {}).get("version")
        if rel and not release:
            release = str(rel).strip()
        lbl = str(p.get("label") or "").strip()
        if lbl and lbl.lower() != "auto" and not label:
            label = lbl
    if release:
        if label and release in label:
            final_label = label
        else:
            final_label = f"Auto {release}"
    elif label:
        final_label = ("Auto" + label[4:]) if label.lower().startswith("auto ") else label
    else:
        final_label = "Auto"
    return final_label, release


def second_shown(reading):
    """Whether this reading picked the picture shown second (None: a tie, or no order recorded). The reading's
    index k (1-based) is its place among the balanced readings: odd k shows the candidate first."""
    k, win = reading.get("k"), reading.get("win")
    if k is None or win not in ("cand", "auto"):
        return None
    cand_first = k % 2 == 1
    return (win == "auto") if cand_first else (win == "cand")


def _boot_metric(ms, which, rnd, boot):
    e, share = _fit(ms, which)
    boots = sorted(_fit([rnd.choice(ms) for _ in ms], which)[0] for _ in range(boot))
    lo, hi = boots[int(0.025 * boot)], boots[int(0.975 * boot) - 1]
    return {"elo": round(e), "ci95": [round(lo), round(hi)], "winShare": round(100 * share, 1) if share is not None else None}


def ladder(rows, readings, boot=BOOT, seed=SEED):
    """`rows`: the results' paintings ({id, author, level, subject, auto, failed, paintingSha, humanness?, release?, version?});
    `readings`: {painting id: [{kind: "single"|"sequence", judge, k, win, paintingSha}]}. Returns {players, openBook,
    skipped, droppedReadings, positionBias, method, autoLabel, autoRelease, ...}."""
    has_humanness = any(isinstance(p.get("humanness"), dict) for p in rows if not _is_open_book(p) and not p.get("failed"))
    auto_label, auto_release = _auto_info(rows)
    by = defaultdict(list)
    open_by = defaultdict(list)
    skipped, dropped = [], 0
    bias = defaultdict(lambda: {"second": 0, "decided": 0, "ties": 0})
    auto_pts = []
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
        if p.get("auto") or p.get("author") in (None, "auto"):
            if has_humanness and not p.get("failed") and isinstance(p.get("humanness"), dict):
                ah = H.normalize(p["humanness"])
                if ah and ah.get("points") is not None:
                    auto_pts.append(ah["points"])
            continue
        if p.get("failed"):
            continue
        rs = [r for r in readings.get(p["id"], []) if r.get("win") in WIN]
        mine = [r for r in rs if not (p.get("paintingSha") and r.get("paintingSha")) or r["paintingSha"] == p["paintingSha"]]
        dropped += len(rs) - len(mine)
        q = [WIN[r["win"]] for r in mine if r.get("kind") == "single"]
        pr = [WIN[r["win"]] for r in mine if r.get("kind") == "sequence"]
        if not q:
            skipped.append({"id": p["id"], "why": "no quality reading of this painting file"}); continue
        if _is_open_book(p):
            open_by[(p["author"], p.get("version"), p.get("level"))].append({
                "qw": sum(q), "qn": len(q), "pw": 0.0, "pn": 0,
                "subject": p.get("subject"), "label": _row_label(p),
            })
            continue
        if has_humanness:
            hum = H.normalize(p.get("humanness"))
            if not hum or hum.get("points") is None:
                skipped.append({"id": p["id"], "why": "no complete humanness score"}); continue
            # Clearly inhuman (lower < 0) loses every quality reading, like a failed painting.
            qw = 0.0 if hum["clearlyInhuman"] else sum(q)
            by[(p["author"], p.get("version"), p.get("level"))].append({
                "qw": qw, "qn": len(q), "pw": sum(pr), "pn": len(pr),
                "subject": p.get("subject"), "label": _row_label(p),
                "points": hum["points"], "lower": hum.get("lower"),
                "clearlyInhuman": bool(hum["clearlyInhuman"]), "machineOrder": bool(hum["machineOrder"]),
            })
        else:
            if not pr:
                skipped.append({"id": p["id"], "why": "no process reading of this painting file (score with --human-mode versus-auto)"}); continue
            by[(p["author"], p.get("version"), p.get("level"))].append({
                "qw": sum(q), "qn": len(q), "pw": sum(pr), "pn": len(pr),
                "subject": p.get("subject"), "label": _row_label(p),
            })

    rnd = random.Random(seed)
    players = []
    for (author, _ver, level), ms in sorted(by.items(), key=lambda kv: (str(kv[0][0]), str(kv[0][1] or ""), str(kv[0][2]))):
        rec = {
            "author": author,
            "label": next((m["label"] for m in ms if m.get("label")), author),
            "level": level,
            "paintings": len(ms),
            "subjects": len({m["subject"] for m in ms}),
        }
        if has_humanness:
            rec["quality"] = _boot_metric(ms, "q", rnd, boot)
            has_proc = any(m["pn"] > 0 for m in ms)
            rec["process"] = _boot_metric(ms, "p", rnd, boot) if has_proc else None
            rec["combined"] = _boot_metric(ms, "c", rnd, boot) if has_proc else None
            mean_pts = sum(m["points"] for m in ms) / len(ms)
            h_elo = _fit_headline(ms)
            h_boots = sorted(_fit_headline([rnd.choice(ms) for _ in ms]) for _ in range(boot))
            h_lo, h_hi = h_boots[int(0.025 * boot)], h_boots[int(0.975 * boot) - 1]
            rec["humanness"] = {
                "points": round(mean_pts, 1),
                "clearlyInhuman": sum(1 for m in ms if m["clearlyInhuman"]),
                "machineOrder": sum(1 for m in ms if m["machineOrder"]),
                "doubtful": sum(1 for m in ms if not m["clearlyInhuman"] and m["lower"] is not None and m["lower"] < 30.0),
            }
            rec["headline"] = {"elo": round(h_elo), "ci95": [round(h_lo), round(h_hi)]}
        else:
            for k in ("q", "p", "c"):
                rec[{"q": "quality", "p": "process", "c": "combined"}[k]] = _boot_metric(ms, k, rnd, boot)
        players.append(rec)

    if has_humanness:
        players.sort(key=lambda r: (-r["headline"]["elo"], -r["quality"]["elo"], r["label"]))
    else:
        players.sort(key=lambda r: -r["combined"]["elo"])

    open_book = []
    for (author, _ver, level), ms in sorted(open_by.items(), key=lambda kv: (str(kv[0][0]), str(kv[0][1] or ""), str(kv[0][2]))):
        open_book.append({
            "author": author,
            "label": next((m["label"] for m in ms if m.get("label")), author),
            "level": level,
            "paintings": len(ms),
            "subjects": len({m["subject"] for m in ms}),
            "quality": _boot_metric(ms, "q", rnd, boot),
        })
    open_book.sort(key=lambda r: (-r["quality"]["elo"], r["label"]))

    pb = {j: {**b, "secondShare": round(100 * b["second"] / b["decided"], 1) if b["decided"] else None} for j, b in sorted(bias.items())}
    if has_humanness:
        method = (
            f"Headline Elo against {auto_label} (= 1000): Quality Elo plus mean humanness points "
            f"(0 at lower >= 30, linear to -400 at 0; under 0 loses every quality reading; machine order -200 non-stacking); "
            f"95% CI by bootstrap over paintings ({boot} draws, seed {seed}); readings bound to the same painting file by sha256"
        )
    else:
        method = (
            f"Elo against {auto_label} (= 1000): logit of the pooled win share with a half-win prior; "
            f"95% CI by bootstrap over paintings ({boot} draws, seed {seed}); "
            f"quality and process readings bound to the same painting file by sha256"
        )
    out = {
        "method": method,
        "players": players,
        "openBook": open_book,
        "skipped": skipped,
        "droppedReadings": dropped,
        "positionBias": pb,
        "autoLabel": auto_label,
        "autoRelease": auto_release,
    }
    if has_humanness:
        auto_mean_pts = (sum(auto_pts) / len(auto_pts)) if auto_pts else None
        out["humannessMode"] = True
        out["autoPoints"] = round(auto_mean_pts, 1) if auto_mean_pts is not None else None
        out["autoHeadline"] = round(1000 + auto_mean_pts) if auto_mean_pts is not None else 1000
    return out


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
    x = r.get(k)
    if x is None:
        return "—"
    if x.get("winShare") == 0:
        return f"≤ {x['elo']} (0 wins)"
    if x.get("winShare") == 100:
        return f"≥ {x['elo']} (all wins)"
    return f"{x['elo']} ({x['ci95'][0]}–{x['ci95'][1]})" if r["paintings"] > 1 else f"{x['elo']} (n=1)"


def _pts_cell(pts):
    if pts is None:
        return "—"
    val = round(pts)
    return "0" if val == 0 else f"{val:+d}"


def markdown(e):
    """The headline table, open-book L4b list (when present), and the judges' position bias, as SCORES.md lines."""
    auto_label = e.get("autoLabel") or "Auto"
    hum_mode = bool(e.get("humannessMode"))
    L = [f"## Headline: Elo against {auto_label} ({auto_label} = 1000)", "", e["method"] + ".", ""]
    if hum_mode:
        auto_pts = _pts_cell(e.get("autoPoints"))
        auto_head = e.get("autoHeadline", 1000)
        L += [
            "| Painter | Level | n | Quality Elo | Humanness pts | **Headline Elo** | Process Elo | Combined Elo |",
            "|---|---|---:|---:|---:|---:|---:|---:|",
            f"| {auto_label} | Auto | — | 1000 | {auto_pts} | **{auto_head}** | 1000 | 1000 |",
        ]
        L += [
            f"| {r['label']} | {r['level']} | {r['paintings']} | {_cell(r, 'quality')} | {_pts_cell(r['humanness']['points'])} | **{_cell(r, 'headline')}** | {_cell(r, 'process')} | {_cell(r, 'combined')} |"
            for r in e["players"]
        ]
    else:
        L += [
            "| Painter | Level | n | Quality Elo | Process Elo | **Combined Elo** |",
            "|---|---|---:|---:|---:|---:|",
            f"| {auto_label} | Auto | — | 1000 | 1000 | **1000** |",
        ]
        L += [
            f"| {r['label']} | {r['level']} | {r['paintings']} | {_cell(r, 'quality')} | {_cell(r, 'process')} | **{_cell(r, 'combined')}** |"
            for r in e["players"]
        ]
    if e.get("openBook"):
        L += [
            "",
            "### Open-book (L4b — unranked; can read the original)",
            "",
            "L4b can read the original picture directly and is never ranked with the blind levels. Quality Elo only.",
            "",
            "| Painter | Level | n | Quality Elo |",
            "|---|---|---:|---:|",
        ]
        L += [f"| {r['label']} | {r['level']} | {r['paintings']} | {_cell(r, 'quality')} |" for r in e["openBook"]]
    L += [
        "",
        "### Judges' position bias",
        "",
        "Share of decided readings (ties left out) that picked the picture shown second; the order alternates, so 50% is no bias.",
        "",
        "| Judge | Picked the second-shown | Decided readings | Ties |",
        "|---|---:|---:|---:|",
    ]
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
