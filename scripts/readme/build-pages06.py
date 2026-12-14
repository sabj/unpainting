#!/usr/bin/env python3
"""The 0.6 benchmark Pages viewer data: demos/bench-06/data.js and demos/bench-06/img/.

Every fair 0.6 painting (work/06-analysis/results-fair-06.json, Auto included, the failure as a failed card) with
a short film for playback: STEPS frames at equal steps of measured progress (the same measure as bench06-release.py's
process grid), the last step the finished painting at a size worth zooming into. Frames come from the painting's own
run folder (the folder h2h.py read, same order); the painting.png there must be the file the head-to-head matches
judged (its sha256 is in the match cache), else the script stops.

Elo on a card is that painting's own performance rating from every match it played (vs Auto 0.6 = 1000 and
head-to-head vs other models), as Studio's viewer shows it (data/studio/candidates.py _h2h_perf).

  python3 scripts/readme/build-pages06.py [--jobs 8] [--data-only]
"""
import argparse, glob, hashlib, importlib.util, json, math, os, sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("rel06", HERE / "bench06-release.py")
R = importlib.util.module_from_spec(spec)
spec.loader.exec_module(R)

PAGES = R.PAGES
IMG = PAGES / "img"
STEPS = 24            # film steps, blank paper to finished
FRAME_PX, FRAME_Q = 480, 62
STILL_PX, STILL_Q = 1400, 80
H2H_CACHE = R.A / "h2h/cache"

FAMILY = {"astra63-m": 0, "astra-m": 1, "sol62-m": 2, "sol-m": 3, "carbon-high": 4, "carbon-m": 5, "neon-m": 6,
          "fable-m": 7, "opus-m": 8, "sonnet-m": 9, "wonderfull-m": 10}


def short_label(label):
    """'Codex Astra 6.3 [Med]' -> 'Astra 6.3 [Med]'; 'Gemini 4 Carbon [Hi]' -> 'Carbon 4 [Hi]'."""
    for p in ("Codex ", "Claude ", "Muse "):
        if label.startswith(p):
            return label[len(p):]
    if label.startswith("Gemini 4 "):
        name, _, tag = label[len("Gemini 4 "):].partition(" ")
        return f"{name} 4 {tag}".strip()
    return label


def sha(path):
    return hashlib.sha256(open(path, "rb").read()).hexdigest()


def match_index():
    """{painting id: set of painting sha256s the head-to-head cache judged it under}."""
    seen = {}
    for f in glob.glob(str(H2H_CACHE / "*/*.json")):
        try:
            m = json.load(open(f))
        except Exception:
            continue
        shas = (m.get("keyOf") or {}).get("paintings") if isinstance(m.get("keyOf"), dict) else None
        if not shas:
            continue
        for pid, s in zip((m.get("A"), m.get("B")), shas):
            if pid:
                seen.setdefault(pid, set()).add(s)
    return seen


def painting_perf(d, cur_sha):
    """Copy of data/studio/candidates.py _h2h_perf: {pid: {q, p, c, n}}."""
    rows = {p["id"]: p for p in d.rows}
    rate = {(pl["author"], pl["level"]): pl["h2h"] for pl in d.h2h["players"]}
    rate[("auto", "Auto")] = {k: {"elo": 1000} for k in "qpc"}
    res = {}
    for p in rows.values():
        if p.get("auto") or p.get("failed"):
            continue
        q, h = (p.get("quality") or {}).get("winPct"), (p.get("human") or {}).get("winPct")
        if q is not None:
            res.setdefault(p["id"], {}).setdefault("q", {})["auto"] = (1000, q / 100)
        if h is not None:
            res.setdefault(p["id"], {}).setdefault("p", {})["auto"] = (1000, h / 100)
    for kind, k in (("single", "q"), ("sequence", "p")):
        for f in glob.glob(str(H2H_CACHE / kind / "*.json")):
            try:
                m = json.load(open(f))
            except Exception:
                continue
            A, B, sA = m.get("A"), m.get("B"), m.get("shareA")
            if sA is None:
                continue
            shas = (m.get("keyOf") or {}).get("paintings") or []
            if B.endswith("--auto--Auto"):
                if A in res and shas and shas[0] == cur_sha(A):
                    res[A].setdefault(k, {})["auto"] = (1000, sA)
                continue
            if A not in rows or B not in rows or len(shas) < 2:
                continue
            if shas[0] != cur_sha(A) or shas[1] != cur_sha(B):
                continue
            ra, rb = rate.get(tuple(m["Acell"])), rate.get(tuple(m["Bcell"]))
            if ra and A in res:
                res[A].setdefault(k, {})[B] = (rb[k]["elo"] if rb else 1000, sA)
            if rb and B in res:
                res[B].setdefault(k, {})[A] = (ra[k]["elo"] if ra else 1000, 1 - sA)

    def perf(ms):
        ms = list(ms) + [(1000, 0.5)]
        got, lo, hi = sum(s for _, s in ms), 0.0, 2600.0
        for _ in range(60):
            mid = (lo + hi) / 2
            exp = sum(1 / (1 + 10 ** ((r - mid) / 400)) for r, _ in ms)
            lo, hi = (mid, hi) if exp < got else (lo, mid)
        return round((lo + hi) / 2)

    out = {}
    for pid, kinds in res.items():
        qm, pm = kinds.get("q", {}), kinds.get("p", {})
        both = [(qm[o][0] / 2 + pm[o][0] / 2, (qm[o][1] + pm[o][1]) / 2) for o in qm if o in pm]
        out[pid] = {"q": perf(qm.values()), "p": perf(pm.values()), "c": perf(both), "n": len(both)}
    return out


def vs_auto_elo(p):
    """Studio's fallback when a painting has only its match against Auto: 8 quality + 8 process readings, half-win prior."""
    qw, pw = (p.get("quality") or {}).get("winPct"), (p.get("human") or {}).get("winPct")
    if p.get("failed"):
        qw, pw = 0.0, 0.0
    if qw is None or pw is None:
        return None
    e = lambda w, n: round(1000 + 400 * math.log10(((w + 0.5) / (n + 1)) / (1 - (w + 0.5) / (n + 1))))
    return {"q": e(qw / 100 * 8, 8), "p": e(pw / 100 * 8, 8), "c": e((qw + pw) / 100 * 8, 16), "n": 1}


# ------------------------------------------------------------------ frames (worker)

def progress(painting):
    """Measured progress per frame (bench06-release.py equal_progress_frames, uncached here)."""
    from PIL import Image, ImageChops, ImageStat
    sys.path.insert(0, str(R.REPO / "bench/scorer"))
    import readings
    d, frames = readings.film(str(painting))

    def small(src, size=None):
        with Image.open(os.path.join(d, src)) as im:
            im = im.convert("RGB")
            if size is None:
                k = readings.PROGRESS_SIDE / max(im.size)
                size = (max(1, round(im.size[0] * k)), max(1, round(im.size[1] * k))) if k < 1 else im.size
            return (im.resize(size, Image.BOX) if im.size != size else im.copy()), size

    st = os.stat(os.path.join(d, "frames.json"))
    key = f"{d}:{st.st_mtime_ns}:{st.st_size}:{len(frames)}"
    dist = lambda a, b: sum(ImageStat.Stat(ImageChops.difference(a, b)).sum)
    last, size = small(frames[-1]["src"])
    whole = dist(small(frames[0]["src"], size)[0], last)
    prog, top = [], 0.0
    for fr in frames[:-1]:
        top = max(top, min(1.0, 1.0 - dist(small(fr["src"], size)[0], last) / whole)) if whole > 0 else 1.0
        prog.append(top)
    prog.append(1.0)
    return key, prog


def export(job):
    """Write one painting's frames and still. Returns (out dir name, seq, key, prog)."""
    from PIL import Image
    png, out, cached = job["png"], Path(job["out"]), job.get("prog")
    sys.path.insert(0, str(R.REPO / "bench/scorer"))
    import readings
    d, frames = readings.film(str(png))
    st = os.stat(os.path.join(d, "frames.json"))
    key = f"{d}:{st.st_mtime_ns}:{st.st_size}:{len(frames)}"
    prog = cached if cached and cached[0] == key else progress(png)
    prog = prog[1]
    _, idx = R.pick(d, frames, prog, STEPS)
    out.mkdir(parents=True, exist_ok=True)
    for f in out.glob("*.webp"):
        f.unlink()
    seq, made = [], {}
    for k, i in enumerate(idx[:-1]):
        if i not in made:
            made[i] = len(made)
            im = Image.open(os.path.join(d, frames[i]["src"])).convert("RGB")
            im.thumbnail((FRAME_PX, FRAME_PX), Image.LANCZOS)
            im.save(out / f"f{made[i]:02d}.webp", "WEBP", quality=FRAME_Q, method=6)
        seq.append(made[i])
    im = Image.open(png).convert("RGB")
    im.thumbnail((STILL_PX, STILL_PX), Image.LANCZOS)
    im.save(out / "still.webp", "WEBP", quality=STILL_Q, method=6)
    return job["out"], seq, key, prog


# ------------------------------------------------------------------ main

def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--jobs", type=int, default=8)
    ap.add_argument("--data-only", action="store_true", help="skip the images; reuse the frame sequences in data.js")
    a = ap.parse_args()
    d = R.Data()
    seen = match_index()
    shas = {}

    def cur_sha(pid):
        if pid not in shas:
            p = next((r for r in d.rows if r["id"] == pid), None)
            png = p and R.painting_png(p)
            shas[pid] = sha(png) if png else None
        return shas[pid]

    perf = painting_perf(d, cur_sha)
    old = {}
    if a.data_only and (PAGES / "data.js").is_file():
        txt = (PAGES / "data.js").read_text()
        for s in json.loads(txt[txt.index("["):txt.rindex("]") + 1]):
            for c in [s["auto"]] + s["cards"]:
                old[c.get("dir")] = c.get("seq")

    subjects, jobs, bad = [], [], []
    for sid, short, title, orig_rel, credit in R.CORE5:
        from PIL import Image
        tgt = IMG / short / "target.webp"
        if not a.data_only:
            R.save_webp(R.MAIN / orig_rel, tgt, STILL_PX, 84)
        w, h = Image.open(R.MAIN / orig_rel).size
        subj = {"id": sid, "title": title, "ref": R.ref_name(sid), "credit": credit, "w": w, "h": h,
                "target": f"img/{short}/target.webp", "cards": []}
        for p in d.rows:
            if p["subject"] != sid:
                continue
            png = None if p.get("failed") else R.painting_png(p)
            if not p.get("failed"):
                if not png:
                    bad.append(f"{p['id']}: no painting.png")
                    continue
                s = sha(png)
                if s not in seen.get(p["id"], set()):
                    bad.append(f"{p['id']}: {png} (sha {s[:12]}) is not the file the head-to-head matches judged")
            rel = f"img/{short}/{'auto' if p.get('auto') else p['author'] + '--' + p['level']}"
            if p.get("auto"):
                card = {"k": "auto", "lvl": "", "label": "Auto 0.6", "elo": 1000, "dir": rel}
            else:
                pl = d.players.get((p["author"], p["level"]))
                e = perf.get(p["id"]) if perf.get(p["id"], {}).get("n", 0) > 1 else vs_auto_elo(p)
                card = {"k": p["author"], "lvl": p["level"][1:], "label": short_label(pl["label"] if pl else p["author"]),
                        "fam": FAMILY.get(p["author"], 99), "dir": None if p.get("failed") else rel}
                if p.get("failed"):
                    card["failed"] = True
                elif e:
                    card.update(elo=e["c"], q=e["q"], pe=e["p"], n=e["n"])
            if png:
                jobs.append({"png": str(png), "out": str(PAGES / rel)})
            (subj.setdefault("auto", card) if p.get("auto") else subj["cards"].append(card))
        subjects.append(subj)
    if bad:
        raise SystemExit("frames would not match the judged paintings:\n  " + "\n  ".join(bad))

    seqs = {}
    if a.data_only:
        seqs = {str(PAGES / k): v for k, v in old.items() if k}
    else:
        cache_f = R.WORK / "cache/bench06-release-progress.json"
        cache = json.loads(cache_f.read_text()) if cache_f.is_file() else {}
        for j in jobs:   # hand each worker its cached progress, keyed like bench06-release.py's cache
            fj = Path(j["png"]).parent / "frames.json"
            st = os.stat(fj)
            n = len(json.loads(fj.read_text()).get("frames") or [])
            key = f"{fj.parent}:{st.st_mtime_ns}:{st.st_size}:{n}"
            if key in cache:
                j["prog"] = (key, cache[key])
        with ProcessPoolExecutor(a.jobs) as ex:
            for i, (out, seq, key, prog) in enumerate(ex.map(export, jobs), 1):
                seqs[out] = seq
                cache[key] = prog
                print(f"\r{i}/{len(jobs)}", end="", flush=True)
        print()
        cache_f.parent.mkdir(parents=True, exist_ok=True)
        cache_f.write_text(json.dumps(cache))
    for s in subjects:
        for c in [s["auto"]] + s["cards"]:
            if c.get("dir"):
                c["seq"] = seqs[str(PAGES / c["dir"])]
    c = d.counts()
    doc = {"steps": STEPS, "subjects": subjects,
           "counts": {"paintings": c["paintings"], "failed": c["failed"], "vsAuto": c["vsAuto"], "h2h": c["h2h"]}}
    (PAGES / "data.js").write_text("// generated by scripts/readme/build-pages06.py\nwindow.BENCH06 = "
                                   + json.dumps(doc, ensure_ascii=False, separators=(",", ":")) + ";\n")
    total = sum(f.stat().st_size for f in PAGES.rglob("*") if f.is_file())
    print(f"build-pages06: {sum(len(s['cards']) + 1 for s in subjects)} paintings, demos/bench-06 {total / 1e6:.1f} MB")


if __name__ == "__main__":
    main()
