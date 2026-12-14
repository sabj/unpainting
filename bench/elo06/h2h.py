#!/usr/bin/env python3
"""Head-to-head matches for the Unpainting 0.6 benchmark (analysis only: never touches src/, results or branch 0.6).

A head-to-head match is the versus-Auto reading with another model's painting of the SAME subject in Auto's slot:
the same open2 judges, the same quality prompt (versus-auto-crop: whole sheet + 1:1 focal detail) and the same
process prompt (versus-auto: progress10 contact sheets), the same 4 readings per judge alternating A/B, B/A, A/B, B/A.
The jobs are built by bench/scorer/score.py's own jobs_for() (the opponent entry is passed as that subject's "Auto"),
and read by score.py's read_all(); this file only chooses pairs, caches matches and fits Elo.

Each match is cached forever in cache/<kind>/<key>.json; key = sha256 of the kind, both paintings' sha256 (sorted, so
X-vs-Y == Y-vs-X), the target's sha256, for process both films' shown frame sets, the judge ids, the prompt sha and the
reading plan. A cached key is never judged again.

usage (judging needs bench/scorer's requirements, e.g. numpy; fit/export-matches need only the standard library):
  h2h.py plan   [--out plan.json] [--seed 6]          Swiss pairs over the fair set (2 nearest by Elo + 1 random)
  h2h.py judge  plan.json [--only N] [--kinds single,sequence]   judge every uncached match of a plan
  h2h.py add    <run folder>... [--per 4]             incremental: new paintings vs ~4 nearest opponents, judged
  h2h.py fit [--out DIR]                              Bradley-Terry over vs-Auto + head-to-head -> elo-h2h.{json,md}
  h2h.py export-matches [--out matches-06.json]       the fit's inputs (both ladders), for refit.py with no run folders
  h2h.py status [plan.json]                           cached / missing matches
Judge env: JUDGE_LOCAL_URL (the VM's swap proxy), JUDGE_LOCAL_TOKEN, JUDGE_LOCAL_PARALLEL."""
import argparse, glob, hashlib, json, math, os, random, sys, time
from collections import defaultdict

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import paths  # noqa: E402

W = paths.WORK
SCORER = paths.SCORER
sys.path.insert(0, SCORER)
HERE = paths.STATE                 # cache/, work/, extra-runs.json and the fit outputs live here, never in git
FAIR = paths.FAIR                  # the fair set (merge-fair.py checks each score belongs to the live run)
ELO3 = paths.ELO3
ROOTS = paths.ROOTS
SUBJ_SHORT = {"manet-morisot-fan-crop-qs": "manet", "mittens-closeup-qs": "mittens", "prout-laundresses-qs": "prout",
              "turner-esseillon-qs": "turner", "white-ships-1488-qs": "ships"}
AUTO_DIR = f"{paths.DATA}/prepared/{{subject}}/{paths.AUTO_COMMIT}/painting"
CACHE = f"{HERE}/cache"
WORK = f"{HERE}/work"
FAILED_OPPONENTS = 4
REJUDGED_FRAMES = set()   # fit --frames today: paintings whose vs-Auto process share comes from the today's-frames re-reading
EXTRA = f"{HERE}/extra-runs.json"     # incremental additions: [{id, folder, author, level, subject}]
PANEL_ENV = {"JUDGE_ROUTE": "local", "JUDGE_PANEL": "open2", "JUDGE_LOCAL_API": "openai",
             "JUDGE_LOCAL_TAGS": "Qwen/Qwen3.8-27B=Qwen/Qwen3.8-27B,google/gemma-4-31b-it=google/gemma-4-31b-it"}


def sha_file(p, _c={}):
    if p not in _c:
        with open(p, "rb") as fh:
            _c[p] = hashlib.sha256(fh.read()).hexdigest()
    return _c[p]


def sha(o):
    return hashlib.sha256(json.dumps(o, sort_keys=True).encode()).hexdigest()


def load_json(p, default=None):
    try:
        with open(p) as fh:
            return json.load(fh)
    except Exception:
        return default


def dump(p, o):
    os.makedirs(os.path.dirname(os.path.abspath(p)), exist_ok=True)
    tmp = p + f".{os.getpid()}.tmp"
    with open(tmp, "w") as fh:
        json.dump(o, fh, indent=1)
    os.replace(tmp, p)


# ---------------------------------------------------------------- paintings

def local_folder(pid):
    if pid.endswith("--auto--Auto"):
        subj = next(s for s, k in SUBJ_SHORT.items() if pid.startswith(k + "--"))
        return AUTO_DIR.format(subject=subj)
    for r in ROOTS:
        f = f"{W}/{r}/{pid}"
        if os.path.isdir(f) and "/_superseded/" not in f:
            return f
    return None


def failed_rows():
    """Genuine model failures (no painting): they lose every reading of every match."""
    return {p["id"]: p for p in load_json(FAIR)["paintings"] if p.get("failed") and p.get("author") not in (None, "auto")}


def fair_rows():
    rows = {p["id"]: p for p in load_json(FAIR)["paintings"] if not p.get("failed")}
    gone = [pid for pid in rows if not local_folder(pid)]   # moved to _superseded since the fair file was built
    for pid in gone:
        rows.pop(pid)
    if gone:
        print("skipped (no live run folder):", ", ".join(gone), file=sys.stderr)
    for x in load_json(EXTRA, []):
        rows[x["id"]] = {**x, "extra": True}
    return rows


_ENTRY = {}


def entry_of(pid, row=None):
    """score.py's entry for a run (runs.entry + the progress10 frames), with the subject's Auto style/target."""
    if pid in _ENTRY:
        return _ENTRY[pid]
    import runs, readings as R
    folder = (row or {}).get("localFolder") or local_folder(pid)
    if not folder:
        raise SystemExit(f"{pid}: no local run folder in {ROOTS}")
    e = runs.entry({"folder": folder})[0]
    e["id"] = pid
    pc = R.ProgressCache(f"{WORK}/.progress-cache.json")
    shown = R.frames_for(e["painting"], R.DEFAULT_SCHEME, measure=pc.measure)
    os.makedirs(WORK, exist_ok=True)
    pc.save()
    e.update(scheme=R.DEFAULT_SCHEME, snapshots=shown["snapshots"], opening=shown["opening"], drawing=shown["drawing"],
             firstWash=shown["firstWash"], frames=shown["frames"])
    _ENTRY[pid] = e
    return e


def auto_entry(subject):
    short = SUBJ_SHORT[subject]
    return entry_of(f"{short}--auto--Auto")


# ---------------------------------------------------------------- jobs

_RUBRIC = None


def rubric():
    global _RUBRIC
    if _RUBRIC is None:
        import readings as R, score
        _RUBRIC = R.load_rubric(score.RUBRIC_06)
    return _RUBRIC


def data_uri(f, px, box=None):
    import score_painting as SP
    from common import load_rgb
    im = load_rgb(f)
    if box is not None:
        w, h = im.size
        x0, y0, x1, y1 = int(round(box[0] * w)), int(round(box[1] * h)), int(round(box[2] * w)), int(round(box[3] * h))
        im = im.crop((max(0, x0), max(0, y0), max(x0 + 1, min(w, x1)), max(y0 + 1, min(h, y1))))
    return SP.data_uri(im, px)


def match_jobs(ida, idb, kinds=("single", "sequence")):
    """{kind: (Job, meta)} for one head-to-head, A = the painting with the smaller sha (so the key is unordered)."""
    import score
    ea, eb = entry_of(ida), entry_of(idb)
    assert ea["subject"] == eb["subject"], (ida, idb)
    vs_auto = idb.endswith("--auto--Auto")   # a vs-Auto re-reading: candidate in A exactly as score.py does
    if not vs_auto and sha_file(ea["painting"]) > sha_file(eb["painting"]):
        ea, eb = eb, ea
    au = auto_entry(ea["subject"])
    # one picture, one style and one original for both sides: the subject's (Auto's) style and target, as score.py
    # gives a level 1 painting the style its subject's other levels carry
    a = {**ea, "auto": False, "style": au["style"], "target": au["target"]}
    b = {**eb, "auto": True, "style": au["style"], "target": au["target"]}
    rub, rub_sha = rubric()
    js = score.jobs_for([b, a], {}, rub, data_uri, quality_mode="versus-auto-crop", include_finish_crop=False,
                        human_mode="versus-auto", sheets_dir=f"{WORK}/contact-sheets")
    out = {}
    for jb in js:
        if jb.key != a["id"] or jb.kind not in kinds:
            continue
        frames = lambda e: [sha_file(f) for f in ([e["drawing"][0]] if e.get("drawing") else []) + [f for f, _ in e["snapshots"]]]
        keyd = {"what": "unpaint-06-h2h@1", "kind": jb.kind, "paintings": [sha_file(a["painting"]), sha_file(b["painting"])],
                "target": sha_file(a["target"]), "judges": PANEL_ENV["JUDGE_LOCAL_TAGS"], "panel": PANEL_ENV["JUDGE_PANEL"],
                "prompt": jb.promptSha, "rubric": rub_sha if jb.kind == "sequence" else None, "job": jb.options, **({"vsAuto": True} if vs_auto else {})}
        if jb.kind == "sequence":
            keyd["frames"] = [frames(a), frames(b)]
        else:
            keyd["crop"] = jb.options.get("crops")
        key = sha(keyd)
        jb.key = f"{jb.kind}-{key[:24]}"
        out[jb.kind] = (jb, {"key": key, "kind": jb.kind, "A": a["id"], "B": b["id"], "subject": a["subject"],
                             "Acell": [a["author"], a["level"]], "Bcell": [b["author"], b["level"]], "keyOf": keyd})
    return out


def cache_path(kind, key):
    return f"{CACHE}/{kind}/{key}.json"


def cached(kind, key):
    return load_json(cache_path(kind, key))


# ---------------------------------------------------------------- plan

def cell_elo():
    d = load_json(ELO3)
    return {(p["author"], p["level"]): p["c"]["elo"] for p in d["players"]}


def plan(seed=6, per_near=2, per_rand=1):
    rows = fair_rows()
    elo = cell_elo()
    rnd = random.Random(seed)
    pairs, why = set(), {}
    by_subj = defaultdict(list)
    for pid, p in rows.items():
        if p.get("auto") or p.get("author") in (None, "auto"):
            continue
        by_subj[p["subject"]].append(pid)
    for subj, ids in sorted(by_subj.items()):
        e = {i: elo.get((rows[i]["author"], rows[i]["level"]), 1000) for i in ids}
        ids = sorted(ids, key=lambda i: (-e[i], i))
        for i in ids:
            others = [j for j in ids if j != i and (rows[j]["author"], rows[j]["level"]) != (rows[i]["author"], rows[i]["level"])]
            near = sorted(others, key=lambda j: (abs(e[j] - e[i]), j))[:per_near]
            far_pool = [j for j in others if j not in near]
            far = rnd.sample(far_pool, min(per_rand, len(far_pool)))
            for j, w in [(j, "near") for j in near] + [(j, "random") for j in far]:
                k = tuple(sorted((i, j)))
                if k not in pairs:
                    pairs.add(k); why[k] = w
    return [{"a": a, "b": b, "subject": rows[a]["subject"], "why": why[(a, b)]} for a, b in sorted(pairs)]


# ---------------------------------------------------------------- judge

def collect(pairs, kinds=("single", "sequence"), say=print):
    todo, metas, hits = [], [], 0
    for m in pairs:
        for kind, (jb, meta) in match_jobs(m["a"], m["b"], kinds).items():
            if cached(kind, meta["key"]):
                hits += 1
                continue
            todo.append(jb); metas.append(meta)
    say(f"{len(pairs)} pairs: {hits} match-kinds cached, {len(todo)} to judge ({sum(j.readings for j in todo) * 2} readings)", flush=True)
    return todo, metas, hits


def judge_matches(pairs, kinds=("single", "sequence"), say=print):
    todo, metas, hits = collect(pairs, kinds, say)
    if not todo:
        return {"cached": hits, "judged": 0, "faults": []}
    return {"cached": hits, **read_and_cache(todo, metas, say)}


class BundledJob:
    """A score.Job exported with its content already encoded (both A/B orders), so the judging can run next to the
    judges (VM) with no picture files: the same texts, pictures, parse and alternation as score.Job."""
    def __init__(self, d):
        import readings as R
        self.key, self.kind, self.ctx, self.tokens = d["key"], d["kind"], d["ctx"], d["tokens"]
        self.readings, self.alternate_ab, self.promptSha, self.imagesSha, self.options = d["readings"], True, d["promptSha"], d["imagesSha"], d["options"]
        self._content = {False: d["content"][0], True: d["content"][1]}
        self.parse = R.parse_versus_auto if self.kind == "single" else R.parse_human_versus_auto

    def content(self, rep_idx=1):
        return self._content[bool(rep_idx % 2 == 0)]

    def parser_for(self, rep_idx=1):
        ca = (rep_idx % 2 == 1)
        return lambda raw, ca=ca: self.parse(raw, cand_is_a=ca)


def export(pairs, out, kinds=("single", "sequence"), say=print):
    """Write <out>/jobs-NNN.json (each job with its encoded content in both orders + its match meta) for `run`."""
    todo, metas, hits = collect(pairs, kinds, say)
    os.makedirs(out, exist_ok=True)
    n = 0
    for i, (jb, meta) in enumerate(zip(todo, metas)):
        d = {"key": jb.key, "kind": jb.kind, "ctx": jb.ctx, "tokens": jb.tokens, "readings": jb.readings, "promptSha": jb.promptSha,
             "imagesSha": jb.imagesSha, "options": jb.options, "content": [jb.content(1), jb.content(2)], "meta": meta}
        dump(f"{out}/jobs/{meta['kind']}-{meta['key']}.json", d); n += 1
    say(f"exported {n} jobs to {out}")
    return n


def run_bundle(out, say=print):
    """On the VM: judge every exported job whose match is not yet in <out>/cache, writing cache JSONs there."""
    global CACHE, WORK
    CACHE, WORK = f"{out}/cache", f"{out}/work"
    todo, metas = [], []
    for f in sorted(glob.glob(f"{out}/jobs/*.json")):
        d = load_json(f)
        if cached(d["kind"], d["meta"]["key"]):
            continue
        todo.append(BundledJob(d)); metas.append(d["meta"])
    say(f"{len(todo)} jobs to judge ({sum(j.readings for j in todo) * 2} readings)", flush=True)
    return read_and_cache(todo, metas, say) if todo else {"judged": 0, "faults": []}


def read_and_cache(todo, metas, say=print):
    import judge, score
    env = {**os.environ, **PANEL_ENV}
    cfg = judge.settings(env)
    jrec = judge.record(cfg)
    rub_sha = rubric()[1]
    t0 = time.time()
    got = score.read_all(todo, cfg, judge, WORK, say, jrec=jrec, rubric_sha=rub_sha)
    faults = []
    for jb, meta in zip(todo, metas):
        by = got[(jb.key, jb.kind)]
        rds = []
        for mdl in cfg["panel"]:
            for k, rd in enumerate(by[mdl], 1):
                if rd is None:
                    continue
                a_first = (k % 2 == 1)   # Job.content: odd readings show the candidate (A) first
                rds.append({"judge": mdl, "k": k, "aShownFirst": a_first, "win": {"cand": "A", "auto": "B", "tie": "tie"}[rd["win"]],
                            "scoreA": rd.get("overall", rd.get("meanOf5")), "scoreB": rd.get("autoScore"), "why": rd.get("critique") or rd.get("why"),
                            "seconds": rd.get("seconds")})
        need = len(cfg["panel"]) * jb.readings
        if len(rds) < need:
            faults.append(f"{meta['A']} vs {meta['B']} {jb.kind}: {len(rds)}/{need} readings")
            continue
        share = sum({"A": 1.0, "tie": 0.5, "B": 0.0}[r["win"]] for r in rds) / len(rds)
        dump(cache_path(jb.kind, meta["key"]), {**meta, "readings": rds, "shareA": round(share, 4), "judgedAt": time.strftime("%Y-%m-%d %H:%M:%S"),
                                                 "judge": {k: jrec.get(k) for k in ("label", "panelName", "panel", "digests", "options")}})
    say(f"judged {len(todo) - len(faults)} match-kinds in {time.time() - t0:.0f} s; faults {len(faults)}", flush=True)
    for f in faults:
        say("  FAULT", f)
    return {"judged": len(todo) - len(faults), "faults": faults, "seconds": round(time.time() - t0)}


# ---------------------------------------------------------------- fit

def vs_auto_matches(rows):
    """[(painting id, cell, subject, q share, p share)] from the existing vs-Auto readings (as elo3.py reads them)."""
    proc = {}
    for d in paths.read_dirs():
        for pdir in glob.glob(f"{d}/*"):
            ws = []
            for f in glob.glob(f"{pdir}/sequence-*.json"):
                j = load_json(f)
                if j and j.get("ok") and j.get("win") in ("cand", "auto", "tie"):
                    ws.append({"cand": 1.0, "tie": 0.5, "auto": 0.0}[j["win"]])
            if ws:
                proc[os.path.basename(pdir)] = sum(ws) / len(ws)
    # vs-Auto process matches re-read with today's frames (h2h cache, vsAuto) replace the older-frame readings
    rejudged = {}
    for f in glob.glob(f"{CACHE}/sequence/*.json"):
        m = load_json(f)
        if m and m["keyOf"].get("vsAuto") and m["A"] in rows and m["keyOf"]["paintings"][0] == painting_sha(m["A"]):
            rejudged[m["A"]] = m["shareA"]
    if REJUDGED_FRAMES:
        proc.update({k: v for k, v in rejudged.items() if k in REJUDGED_FRAMES})
    out, skipped = [], []
    for pid, p in rows.items():
        if p.get("author") in (None, "auto") or p.get("failed"):
            continue
        q = (p.get("quality") or {})
        if q.get("winPct") is None or q.get("faults") or pid not in proc:
            skipped.append(pid); continue
        out.append((pid, (p["author"], p["level"]), p["subject"], q["winPct"] / 100, proc[pid]))
    return out, skipped


def bt(matches, cells, prior=1.0, iters=400):
    """Bradley-Terry with fractional results. matches: [(cellX, cellY, sX, weight)], cellY may be AUTO (fixed 0).
    Prior: each cell plays `prior` virtual half-win match against a 1000-rated anchor. Returns {cell: elo}."""
    idx = {c: i for i, c in enumerate(cells)}
    r = [0.0] * len(cells)   # natural-log scale ratings
    K = math.log(10) / 400
    for _ in range(iters):
        g = [0.0] * len(cells); h = [prior * 0.25] * len(cells)
        for i in range(len(cells)):
            p = 1 / (1 + math.exp(-r[i]))
            g[i] += prior * (0.5 - p); h[i] = prior * p * (1 - p)
        for x, y, s, w in matches:
            i = idx[x]; j = idx.get(y)
            d = r[i] - (r[j] if j is not None else 0.0)
            p = 1 / (1 + math.exp(-d))
            g[i] += w * (s - p); h[i] += w * p * (1 - p)
            if j is not None:
                g[j] -= w * (s - p); h[j] += w * p * (1 - p)
        step = max(abs(g[i] / h[i]) for i in range(len(cells)) if h[i] > 0)
        for i in range(len(cells)):
            if h[i] > 0:
                r[i] += g[i] / h[i] * 0.8
        if step < 1e-7:
            break
    return {c: 1000 + r[idx[c]] / K for c in cells}


def gather(frames="today"):
    """Everything the fit reads, resolved from the fair file, the vs-Auto readings and the match cache, in the order
    the fit reads it (the bootstrap depends on that order). export-matches writes this as matches-06.json; fit_from()
    turns it into the ladder with no run folders, so refit.py reproduces the published numbers anywhere."""
    global REJUDGED_FRAMES
    REJUDGED_FRAMES = set(load_json(paths.FRAMES_AFFECTED, [])) if frames == "today" else set()
    rows = fair_rows()
    va, skipped = vs_auto_matches(rows)
    h2h = {}   # (A, B) -> {"single": shareA, "sequence": shareA, "match": {kind: what was judged}}
    stale = []
    for kind in ("single", "sequence"):
        for f in glob.glob(f"{CACHE}/{kind}/*.json"):
            m = load_json(f)
            if m and m["keyOf"].get("vsAuto"):
                continue
            if m and m["A"] in rows and m["B"] in rows:
                if m["keyOf"]["paintings"] != [painting_sha(m["A"]), painting_sha(m["B"])]:
                    stale.append((m["A"], m["B"], kind)); continue   # a run repainted under the same id since
                d = h2h.setdefault((m["A"], m["B"]), {})
                d[kind] = m["shareA"]
                k = m["keyOf"]
                d.setdefault("match", {})[kind] = {"key": m["key"], "paintings": k["paintings"], "target": k.get("target"),
                                                   "judges": k.get("judges"), "prompt": k.get("prompt"), "rubric": k.get("rubric")}
    cell_of = {pid: (p["author"], p["level"]) for pid, p in rows.items() if p.get("author") not in (None, "auto")}
    # failed runs (no painting): a lost vs-Auto match (0 of every reading) and lost head-to-heads against the
    # FAILED_OPPONENTS paintings of the subject nearest their cell's vs-Auto estimate; recorded, never judged
    fails = failed_rows()
    est = cell_elo()
    for pid, p in sorted(fails.items()):
        c = (p["author"], p["level"]); cell_of[pid] = c
        va.append((pid, c, p["subject"], 0.0, 0.0))
        opp = sorted((o for o, q in rows.items() if q.get("subject") == p["subject"] and q.get("author") not in (None, "auto") and (q["author"], q["level"]) != c),
                     key=lambda o: (abs(est.get(cell_of[o], 1000) - est.get(c, 1000)), o))[:FAILED_OPPONENTS]
        for o in opp:
            h2h[(pid, o)] = {"single": 0.0, "sequence": 0.0, "failed": True}
    names = paths.labels()
    return {
        "what": "Inputs of the Unpainting 0.6 Elo fits (bench/elo06): vs-Auto matches (one per painting: quality share "
                "q = qWinPct/100, process share p) and head-to-head matches (shareA per kind, with what was judged), in "
                "fit order. refit.py turns this file into elo-h2h.json and elo3.json.",
        "frames": frames,
        "vsAuto": [{"id": pid, "cell": list(c), "subject": subj, "q": q, "p": pp} for pid, c, subj, q, pp in va],
        "h2h": [{"A": a, "B": b, "Acell": list(cell_of[a]), "Bcell": list(cell_of[b]), **d} for (a, b), d in h2h.items()],
        "skipped": skipped, "staleMatches": stale, "failedRuns": sorted(fails),
        "vsAutoProcessRejudged": sorted(REJUDGED_FRAMES & {pid for pid, *_ in va}),
        "positionBias": position_bias(), "labels": names,
    }


def fit_from(inp, boots=1000, seed=6):
    """The headline ladder from gather()'s inputs (or matches-06.json): no files, no GPU."""
    va = [(x["id"], tuple(x["cell"]), x["subject"], x["q"], x["p"]) for x in inp["vsAuto"]]
    h2h, cell_of = {}, {}
    for x in va:
        cell_of[x[0]] = x[1]
    for m in inp["h2h"]:
        h2h[(m["A"], m["B"])] = {k: m[k] for k in ("single", "sequence") if k in m}
        cell_of[m["A"]], cell_of[m["B"]] = tuple(m["Acell"]), tuple(m["Bcell"])
    cells = sorted({c for _, c, _, _, _ in va} | {cell_of[a] for a, b in h2h} | {cell_of[b] for a, b in h2h})
    paint_of_cell = defaultdict(list)
    for pid, c, *_ in va:
        paint_of_cell[c].append(pid)
    for a, b in h2h:
        for x in (a, b):
            if x not in paint_of_cell[cell_of[x]]:
                paint_of_cell[cell_of[x]].append(x)

    def matches(which, mult=None, h2h_on=True):
        mult = mult or defaultdict(lambda: 1)
        ms = []
        for pid, c, _, q, p in va:
            w = mult[pid]
            if w:
                ms.append((c, "AUTO", q if which == "q" else p if which == "p" else (q + p) / 2, w))
        if h2h_on:
            for (a, b), d in h2h.items():
                if "single" not in d or "sequence" not in d:
                    continue
                w = mult[a] * mult[b]
                if not w or cell_of[a] == cell_of[b]:
                    continue
                q, p = d["single"], d["sequence"]
                ms.append((cell_of[a], cell_of[b], q if which == "q" else p if which == "p" else (q + p) / 2, w))
        return ms

    rnd = random.Random(seed)
    res = {}
    for mode in ("h2h", "vsauto"):
        on = mode == "h2h"
        res[mode] = {}
        for which in ("q", "p", "c"):
            point = bt(matches(which, h2h_on=on), cells)
            bs = defaultdict(list)
            for _ in range(boots):
                mult = defaultdict(int)
                for c, ps in paint_of_cell.items():
                    for _ in ps:
                        mult[rnd.choice(ps)] += 1
                e = bt(matches(which, mult, on), cells, iters=200)
                for c in cells:
                    bs[c].append(e[c])
            res[mode][which] = {c: (point[c], sorted(bs[c])) for c in cells}
    names = inp.get("labels") or {}
    n_h2h = defaultdict(int)
    for a, b in h2h:
        n_h2h[cell_of[a]] += 1; n_h2h[cell_of[b]] += 1
    players = []
    for c in cells:
        rec = {"author": c[0], "label": names.get(c[0], c[0]), "level": c[1], "paintings": len(paint_of_cell[c]), "h2hMatches": n_h2h[c]}
        for mode in ("h2h", "vsauto"):
            rec[mode] = {}
            for which in ("q", "p", "c"):
                e, bs = res[mode][which][c]
                rec[mode][which] = {"elo": round(e), "ci95": [round(bs[int(0.025 * len(bs))]), round(bs[int(0.975 * len(bs)) - 1])]}
        players.append(rec)
    players.sort(key=lambda r: -r["h2h"]["c"]["elo"])
    rank = lambda mode: {(r["author"], r["level"]): i + 1 for i, r in enumerate(sorted(players, key=lambda r: -r[mode]["c"]["elo"]))}
    rh, rv = rank("h2h"), rank("vsauto")
    for r in players:
        r["rank"] = {"h2h": rh[(r["author"], r["level"])], "vsauto": rv[(r["author"], r["level"])]}
    return {"what": "Bradley-Terry Elo over vs-Auto + head-to-head matches (painting = unit, share of readings won; Auto 0.6 = 1000; "
                    "prior = one half-win virtual match vs 1000 per cell; 95% CI = bootstrap over paintings within cells)",
            "matches": {"vsAuto": len(va), "h2h": sum(1 for d in h2h.values() if len(d) == 2), "h2hIncomplete": sum(1 for d in h2h.values() if len(d) < 2)},
            "skipped": inp["skipped"], "staleMatches": inp["staleMatches"], "vsAutoProcessFrames": inp["frames"], "failedRuns": inp["failedRuns"],
            "vsAutoProcessRejudged": inp["vsAutoProcessRejudged"], "positionBias": inp["positionBias"], "players": players}


def markdown(doc):
    f = lambda d: f"{d['elo']} ({d['ci95'][0]}–{d['ci95'][1]})"
    md = [f"# Head-to-head Elo (Unpainting 0.6, analysis)\n", f"{doc['matches']['vsAuto']} vs-Auto + {doc['matches']['h2h']} head-to-head matches. Auto 0.6 = 1000. 95% CI: bootstrap over paintings. '#' = rank here, 'was' = rank in the vs-Auto-only fit (same model, h2h matches left out). vs-Auto process readings: {len(doc['vsAutoProcessRejudged'])} paintings re-read with today's frames ({doc['vsAutoProcessFrames']}).\n",
          "| # | was | Painter | Level | n | h2h | Quality | Process | **Combined** | vs-Auto-only Combined (Q / P) |", "|---:|---:|---|---|---:|---:|---:|---:|---:|---|"]
    for r in doc["players"]:
        h, v = r["h2h"], r["vsauto"]
        md.append(f"| {r['rank']['h2h']} | {r['rank']['vsauto']} | {r['label']} | {r['level']} | {r['paintings']} | {r['h2hMatches']} | {f(h['q'])} | {f(h['p'])} | **{f(h['c'])}** | {v['c']['elo']} ({v['q']['elo']} / {v['p']['elo']}) |")
    md.append("\nPosition bias (share of readings won by the painting shown first, head-to-head only; 50% = none):\n")
    md.append("| Judge | Kind | readings | first-shown wins | ties |\n|---|---|---:|---:|---:|")
    for b in doc["positionBias"]:
        md.append(f"| {b['judge']} | {b['kind']} | {b['n']} | {b['firstWins']}% | {b['ties']}% |")
    return "\n".join(md) + "\n"


def write_fit(doc, out):
    os.makedirs(out, exist_ok=True)
    dump(f"{out}/elo-h2h.json", doc)
    open(f"{out}/elo-h2h.md", "w").write(markdown(doc))


def fit(boots=1000, seed=6, frames="old", out=None):
    doc = fit_from(gather(frames), boots, seed)
    write_fit(doc, out or HERE)
    print(markdown(doc))
    return doc


def export_matches(out, frames="today"):
    """matches-06.json: the head-to-head fit's inputs plus the vs-Auto-only (elo3) inputs, so refit.py reruns both."""
    import elo3
    doc = gather(frames)
    doc["vsAutoOnly"] = elo3.gather([FAIR])
    dump(out, doc)
    print(f"{out}: {len(doc['vsAuto'])} vs-Auto + {len(doc['h2h'])} head-to-head matches; elo3: {len(doc['vsAutoOnly']['paintings'])} paintings")
    return doc


def position_bias():
    agg = defaultdict(lambda: [0, 0.0, 0])
    for kind in ("single", "sequence"):
        for f in glob.glob(f"{CACHE}/{kind}/*.json"):
            m = load_json(f)
            if m["keyOf"].get("vsAuto"):
                continue
            for r in m["readings"]:
                a = agg[(r["judge"], kind)]
                a[0] += 1
                if r["win"] == "tie":
                    a[2] += 1; a[1] += 0.5
                elif (r["win"] == "A") == r["aShownFirst"]:
                    a[1] += 1
    return [{"judge": j, "kind": k, "n": n, "firstWins": round(100 * w / n, 1), "ties": round(100 * t / n, 1)} for (j, k), (n, w, t) in sorted(agg.items())]


# ---------------------------------------------------------------- incremental

def painting_sha(pid):
    f = local_folder(pid)
    p = next((x for x in (f"{f}/plate/painting.png", f"{f}/painting.png") if os.path.isfile(x)), None)
    return sha_file(p) if p else None


def incr_plan(ids=None, per=4, minimum=3):
    """Pairs for paintings with fewer than `minimum` head-to-head matches on their current painting (new fair runs,
    reruns under an old id): `per` opponents of the same subject nearest the painting's cell estimate."""
    rows = fair_rows()
    have = defaultdict(int)
    for f in glob.glob(f"{CACHE}/single/*.json"):
        m = load_json(f)
        if m["keyOf"].get("vsAuto"):
            continue
        for side, sh in zip((m["A"], m["B"]), m["keyOf"]["paintings"]):
            if side in rows and painting_sha(side) == sh:
                have[side] += 1
    est = {}
    h = load_json(f"{HERE}/elo-h2h.json")
    if h:
        est = {(p["author"], p["level"]): p["h2h"]["c"]["elo"] for p in h["players"]}
    for k, v in cell_elo().items():
        est.setdefault(k, v)
    model = {pid: p for pid, p in rows.items() if p.get("author") not in (None, "auto")}
    want = [pid for pid in (ids or sorted(model)) if pid in model and have[pid] < minimum]
    pairs, seen = [], set()
    for pid in want:
        r = model[pid]; me = est.get((r["author"], r["level"]), 1000)
        opp = [o for o, p in model.items() if p["subject"] == r["subject"] and (p["author"], p["level"]) != (r["author"], r["level"])]
        opp.sort(key=lambda o: (o in want, abs(est.get((model[o]["author"], model[o]["level"]), 1000) - me), o))
        for o in opp[:per - have[pid]] if have[pid] < per else []:
            k = tuple(sorted((pid, o)))
            if k not in seen:
                seen.add(k); pairs.append({"a": k[0], "b": k[1], "subject": r["subject"], "why": "incremental"})
    print(f"{len(want)} paintings need matches: {want}", file=sys.stderr)
    return pairs


def add(folders, per=4, judge_now=True):
    """New paintings: register them, estimate each from its cell's current Elo (h2h fit if present, else elo3), and
    judge it against the `per` nearest-rated paintings of its subject."""
    import runs
    extra = load_json(EXTRA, [])
    have = {x["id"] for x in extra}
    new = []
    for f in folders:
        f = os.path.abspath(f.rstrip("/"))
        e = runs.entry({"folder": f})[0]
        pid = os.path.basename(f)
        rec = {"id": pid, "localFolder": f, "author": e["author"], "level": e["level"], "subject": e["subject"]}
        if pid not in have:
            extra.append(rec); have.add(pid)
        new.append(rec)
    dump(EXTRA, extra)
    rows = fair_rows()
    for r in new:   # a new run replaces any older painting with its id
        rows[r["id"]] = {**rows.get(r["id"], {}), **r}
    est = {}
    h = load_json(f"{HERE}/elo-h2h.json")
    if h:
        est = {(p["author"], p["level"]): p["h2h"]["c"]["elo"] for p in h["players"]}
    for k, v in cell_elo().items():
        est.setdefault(k, v)
    pairs = []
    for r in new:
        me = est.get((r["author"], r["level"]), 1000)
        opp = [pid for pid, p in rows.items() if p.get("subject") == r["subject"] and p.get("author") not in (None, "auto")
               and (p["author"], p["level"]) != (r["author"], r["level"])]
        opp.sort(key=lambda pid: (abs(est.get((rows[pid]["author"], rows[pid]["level"]), 1000) - me), pid))
        pairs += [{"a": r["id"], "b": o, "subject": r["subject"], "why": "incremental"} for o in opp[:per]]
    print(json.dumps(pairs, indent=1))
    if judge_now:
        return judge_matches(pairs)
    return pairs


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("plan"); p.add_argument("--out", default=f"{HERE}/plan.json"); p.add_argument("--seed", type=int, default=6)
    p = sub.add_parser("judge"); p.add_argument("plan"); p.add_argument("--only", type=int); p.add_argument("--kinds", default="single,sequence")
    p = sub.add_parser("export"); p.add_argument("plan"); p.add_argument("out"); p.add_argument("--kinds", default="single,sequence")
    p = sub.add_parser("run"); p.add_argument("out")
    p = sub.add_parser("add"); p.add_argument("folders", nargs="+"); p.add_argument("--per", type=int, default=4); p.add_argument("--dry", action="store_true")
    p = sub.add_parser("incr"); p.add_argument("ids", nargs="*"); p.add_argument("--per", type=int, default=4); p.add_argument("--out", default=f"{HERE}/plan-incr.json")
    p = sub.add_parser("fit"); p.add_argument("--boots", type=int, default=1000); p.add_argument("--frames", choices=("old", "today"), default="today"); p.add_argument("--out")
    p = sub.add_parser("export-matches"); p.add_argument("--out", default=paths.MATCHES); p.add_argument("--frames", choices=("old", "today"), default="today")
    p = sub.add_parser("status"); p.add_argument("plan", nargs="?", default=f"{HERE}/plan.json")
    a = ap.parse_args()
    if a.cmd == "plan":
        ps = plan(a.seed)
        dump(a.out, ps)
        from collections import Counter
        print(len(ps), "pairs", Counter(p["subject"] for p in ps), Counter(p["why"] for p in ps))
    elif a.cmd == "judge":
        ps = load_json(a.plan)
        if a.only:
            ps = ps[:a.only]
        r = judge_matches(ps, tuple(a.kinds.split(",")))
        print(json.dumps(r))
    elif a.cmd == "export":
        export(load_json(a.plan), a.out, tuple(a.kinds.split(",")))
    elif a.cmd == "run":
        print(json.dumps(run_bundle(a.out)))
    elif a.cmd == "add":
        add(a.folders, a.per, not a.dry)
    elif a.cmd == "incr":
        ps = incr_plan(a.ids or None, a.per)
        dump(a.out, ps); print(len(ps), "pairs ->", a.out)
    elif a.cmd == "fit":
        fit(a.boots, frames=a.frames, out=a.out)
    elif a.cmd == "export-matches":
        export_matches(a.out, a.frames)
    elif a.cmd == "status":
        ps = load_json(a.plan)
        n = defaultdict(int)
        for m in ps:
            for kind, (jb, meta) in match_jobs(m["a"], m["b"]).items():
                n[(kind, bool(cached(kind, meta["key"])))] += 1
        print(dict(n))


if __name__ == "__main__":
    main()
