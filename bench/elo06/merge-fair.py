#!/usr/bin/env python3
"""Build the fair 0.6 results file (analysis; the canonical file is left as it is).
fair = canonical results  - runs removed as unfair/invalid (Studio graphs EXCLUDED list)
                          - L4 rows not at medium effort (the 0.6 headline compares every model at medium)
                          - machine failures found tonight
                          + every newly scored run (replacing its old row, same id)
Writes $ELO06_FAIR ($UNPAINT_WORK/06-analysis/results-fair-06.json; see paths.py) and prints what changed.
usage: merge-fair.py [new results.json ...]   (default: the two early-scores passes)"""
import json, os, re, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import paths  # noqa: E402

W = paths.WORK
CANON = f"{W}/06-bench-runs/scores-06-open2/results.json"
_EARLY = f"{paths.ANALYSIS}/early-scores"
NEWS = sys.argv[1:] or [f"{_EARLY}/final/results.json"] + ([f"{_EARLY}/overnight/results.json"] if os.path.exists(f"{_EARLY}/overnight/results.json") else [])
NEW = NEWS[-1]
OUT = paths.FAIR
EXCLUDED = json.load(open(paths.EXCLUDED))["excluded"]   # runs removed as unfair or invalid (id -> why)
NOT_MEDIUM_L4 = {"astra": "L4 not at medium effort (Astra 6.2 high, n=1)", "opus": "L4 not at medium effort (Opus high, n=1)",
                 "sol-m": "Sol 6.1 L4 n=1 (Sol 6.2 replaces Sol 6.1)"}
MACHINE = {"turner--neon-m--L4": "machine failure: agy sandbox refused its shell commands"}

MACHINE_ERR = re.compile(r"tar |vm (cp|exec)|ENOSPC|No space left|RESOURCE_EXHAUSTED|429|GPU|webgpu|napi|timed out|ETIMEDOUT|safety stop|wall clock|never answered|invalid model id|sandbox-exec|Operation not permitted", re.I)
def _json(f):
    try: return json.load(open(f))
    except Exception: return None
def fingerprint(u):
    """identity of one run from its usage.json: code commit, wall and own minutes, steps taken"""
    s = (u or {}).get("session") or {}
    return ((u or {}).get("commit"), s.get("wallMinutes"), s.get("ownMinutes"), (s.get("steps") or {}).get("taken"))
load = lambda f: (lambda r: r["paintings"] if isinstance(r, dict) and "paintings" in r else r)(json.load(open(f)))
canon = load(CANON)
_by = {}
for f in NEWS:  # later files win for the same painting id
    for p in load(f): _by[p["id"]] = p
new = list(_by.values())
new_ids = {p["id"] for p in new if p.get("author") != "auto"}
out, dropped = [], []
for p in canon:
    pid = p["id"]
    if p.get("author") == "auto":
        out.append(p); continue
    if pid in new_ids:
        continue  # replaced by its newly scored run
    why = EXCLUDED.get(pid) or (NOT_MEDIUM_L4.get(p.get("author")) if p.get("level") == "L4" else None) or MACHINE.get(pid)
    if why: dropped.append((pid, why)); continue
    # the canonical score must still be of a live run: a run moved to _superseded (or re-run) after scoring leaves it behind
    live = [f"{W}/{root}/{pid}" for root in paths.ROOTS]  # 5 canonical medium runs live in the canary folder
    folder = next((f for f in live if os.path.isdir(f)), None)
    if folder is None: dropped.append((pid, "superseded after scoring (moved to _superseded)")); continue
    if p.get("usage") and fingerprint(p["usage"]) != fingerprint(_json(f"{folder}/usage.json")):
        dropped.append((pid, "stale score: its folder was re-run after scoring (awaiting the new score)")); continue
    out.append(p)
added = []
for p in new:
    if p.get("author") == "auto": continue
    # the scored folder is the VM's copy: the run counts only while its Mac folder is still in a live root
    live = [f"{W}/{root}/{p['id']}" for root in ("06-l4-fix-agy", "06-l4-fix", "06-bench-runs")]
    if not any(os.path.isdir(f) for f in live):
        dropped.append((p["id"], "superseded after scoring (moved to _superseded)")); continue
    # the score must be of THIS run: a run superseded and redone under the same id leaves an old score behind
    folder = next(f for f in live if os.path.isdir(f))
    if fingerprint(p.get("usage")) != fingerprint(_json(f"{folder}/usage.json")):
        dropped.append((p["id"], "stale score: its folder was re-run after scoring (awaiting the new score)")); continue
    p = {**p, "scoredIn": "early-scores (2026-12-12/13)"}
    out.append(p); added.append(p["id"])
# genuine model failures with no painting (e.g. "no script: two answers in a row could not be used") are never scored
# by the scorer, so they are added here as failed rows: they count as lost matches, never as missing runs
have = {p["id"] for p in out}
for root in ("06-l4-fix-agy", "06-l4-fix", "06-bench-runs"):
    for name in sorted(os.listdir(f"{W}/{root}")):
        d = f"{W}/{root}/{name}"
        if name.startswith("_") or name in have or name.count("--") != 2 or not os.path.isfile(f"{d}/run.json"): continue
        if os.path.isfile(f"{d}/plate/painting.png"): continue
        rj = _json(f"{d}/run.json") or {}
        fail = rj.get("failure") or ((rj.get("author") or {}).get("session") or {}).get("error")
        au = rj.get("author") or {}
        if not fail or not au.get("key"): continue
        if MACHINE_ERR.search(str(fail)):  # a machine failure is never the model's: it must be redone, not scored
            dropped.append((name, f"machine failure left in a live folder: {str(fail)[:80]}")); continue
        if not any(q.get("author") == au["key"] and q.get("level") == au.get("level") for q in out): continue  # only in fair cells
        out.append({"id": name, "author": au["key"], "level": au.get("level"), "subject": (rj.get("subject") or {}).get("id"),
                    "auto": False, "failed": str(fail)[:300], "scoredIn": "failure record (no painting)"})
        have.add(name); added.append(name)
json.dump({"what": __doc__.split("\n")[0], "canonical": CANON, "new": NEWS, "paintings": out,
           "dropped": [{"id": i, "why": w} for i, w in dropped], "added": added}, open(OUT, "w"), indent=1)
print(f"canonical {len(canon)} -> fair {len(out)} ({len([p for p in out if p.get('author')!='auto'])} model runs); dropped {len(dropped)}, added/replaced {len(added)}")
print("added:", ", ".join(sorted(added)))
