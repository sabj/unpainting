#!/usr/bin/env python3
"""Score painting sessions and write results.json, SCORES.md and individual readings.

Pass --profile 0.5.1 for open2 (Qwen3.8-27B + Gemma-4-31B, identical on local MLX and OpenRouter), versus-auto craft and gated combined scores.
The legacy profile uses blind quality and a weighted mean. See bench/docs/scoring.md.
"""
import argparse, json, os, re, sys, threading, time
from concurrent.futures import ThreadPoolExecutor, as_completed

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
REPO = os.path.dirname(os.path.dirname(HERE))
RUBRIC = os.path.join(REPO, "bench", "docs", "human-ness-rubric.md")
RUBRIC_06 = os.path.join(REPO, "bench", "docs", "human-ness-rubric-06.md")
SERIES = "0.4 scores are a new series: not comparable with the V1 to V5 rounds (J1, J2) or with a different judge label."
SCHEME_NOTE = {
    "progress10": "Human-ness here is the mean of ten stills of the painting in progress, at equal steps of measured progress from the first wash to just before the finish; the finished sheet is scored beside and not counted (scheme progress10). It is NOT comparable with human-ness scored under film13 (twelve frames by frame number through the whole film) or under the withdrawn wash10.",
    "film13": "Human-ness here is scored the first way (scheme film13: twelve frames by frame number through the whole film, the finished sheet shown and not counted). It is NOT comparable with scores under progress10, the scheme of 0.4.",
}

import judge, readings as R, runs, table as T, elo_ladder as EL  # noqa: E402

SEQ_CTX, SEQ_TOKENS = 16384, 4096   # up to fifteen pictures (progress10 + 1:1 finish crop) need headroom for 11-12 snapshot JSON notes
ONE_CTX, ONE_TOKENS = 8192, 1024
SNAP_PX, ONE_PX, CROP_PX = 640, 768, 640   # long side: film stills, whole sheet, and 1:1 native focal detail crop
VERSUS_MODES = ("versus-auto", "versus-auto-crop")
NON_BLIND_MODES = ("anchored", "versus-auto", "versus-auto-crop")
CONCURRENCY = 8   # hosted route: readings in flight at once for each judge (--concurrency); the local route reads one at a time


def file_sha(p):
    with open(p, "rb") as fh:
        return R.sha(fh.read())


def write(path, text):
    """Written whole or not at all: a page reading the file while it is rewritten sees the old one or the new one."""
    tmp = f"{path}.{os.getpid()}.{threading.get_ident()}.tmp"
    with open(tmp, "w") as fh:
        fh.write(text)
    os.replace(tmp, path)


def read_json(path):
    with open(path) as fh:
        return json.load(fh)


def _img_parts(spec):
    return (spec[0], spec[1], spec[2]) if len(spec) == 3 else (spec[0], spec[1], None)


class Job:
    """One reading of one picture (or sequence) by every judge, three times each."""
    def __init__(self, key, kind, images, text_of, ctx, tokens, parse, data_uri, alternate_ab=False):
        self.key, self.kind, self.images, self.ctx, self.tokens, self.parse = key, kind, images, ctx, tokens, parse
        self.text_of, self.data_uri, self._content, self._lock = text_of, data_uri, {}, threading.Lock()
        self.alternate_ab = alternate_ab
        self.readings = R.READINGS_AB if alternate_ab else R.READINGS
        self.imagesSha = R.sha("".join(file_sha(f) + (f"@{b}" if b else "") for f, _, b in (_img_parts(x) for x in images)))
        self.promptSha = R.sha("".join(t for t in text_of))
        crops = [list(b) if b else None for _, _, b in (_img_parts(x) for x in images)]
        self.options = {"ctx": ctx, "maxTokens": tokens, "longSidePx": [px for _, px, _ in (_img_parts(x) for x in images)],
                        **({"crops": crops} if any(crops) else {}),
                        **({"alternateAB": True, "readings": self.readings} if alternate_ab else {})}

    def content(self, rep_idx=1):
        swap = bool(self.alternate_ab and rep_idx % 2 == 0)
        with self._lock:   # several readings of one job may be in flight at once: the pictures are encoded once
            if swap not in self._content:
                if swap and len(self.images) == 5:
                    imgs = [self.images[0], self.images[3], self.images[4], self.images[1], self.images[2]]
                elif swap:
                    imgs = [self.images[0], self.images[2], self.images[1]]
                else:
                    imgs = self.images
                c = []
                for t, spec in zip(self.text_of, imgs):
                    f, px, box = _img_parts(spec)
                    url = self.data_uri(f, px, box) if box is not None else self.data_uri(f, px)
                    c += [{"type": "text", "text": t}, {"type": "image_url", "image_url": {"url": url}}]
                self._content[swap] = c
            return self._content[swap]

    def parser_for(self, rep_idx=1):
        if not self.alternate_ab:
            return self.parse
        cand_is_a = (rep_idx % 2 == 1)
        return lambda raw, ca=cand_is_a: self.parse(raw, cand_is_a=ca)


def jobs_for(paintings, originals, rubric, data_uri, quality_mode="blind", crop_box_of=None, include_finish_crop=False, human_mode="sequence", sheets_dir=None, only_kind="all"):
    """Every job, painting by painting: Auto's first (the others are adjusted against it), each painting's three
    jobs, and its original's quality just after the first painting of it, so a painting can be complete early.
    In the versus-auto modes Auto's own quality/human job is the solo reading; its row's score comes from the
    side-by-side readings of its candidates (calibrate_auto), so both sit on one scale."""
    out, seen, box_cache, sheet_cache = [], set(), {}, {}
    auto_by_subj = {e["subject"]: e["painting"] for e in paintings if e.get("auto") and e.get("painting")}
    auto_entry_by_subj = {e["subject"]: e for e in paintings if e.get("auto")}

    def sheet_for(entry):
        eid = entry["id"]
        if eid not in sheet_cache:
            snaps = ([entry["drawing"]] if entry.get("drawing") else []) + entry["snapshots"]
            frames = [(f, ("Drawing" if (entry.get("drawing") and idx == 0) else f"{p}%")) for idx, (f, p) in enumerate(snaps)]
            sdir = sheets_dir or os.path.join(os.path.dirname(entry["painting"]), ".contact-sheets")
            out_p = os.path.join(sdir, f"{eid}--contact.jpg")
            cols = 6 if len(frames) > 10 else 5
            sheet_cache[eid] = R.make_contact_sheet(frames, out_p, cols=cols, cell_px=256)
        return sheet_cache[eid]

    def box_for(target_path):
        if target_path not in box_cache:
            if crop_box_of is not None:
                box_cache[target_path] = crop_box_of(target_path)
            else:
                from common import load_rgb
                box_cache[target_path] = R.focal_crop_box(load_rgb(target_path))
        return box_cache[target_path]

    want = lambda k: only_kind in ("all", None) or only_kind == k

    for e in sorted(paintings, key=lambda e: not e.get("auto")):
        sid = e.get("original")
        if want("single") and quality_mode == "blind" and sid in originals and sid not in seen:
            seen.add(sid)
            o = originals[sid]
            out.append(Job("original--" + sid, "single", [(o["target"], ONE_PX)], [R.SINGLE.format(style=o["style"])], ONE_CTX, ONE_TOKENS, R.parse_single, data_uri))
        if want("sequence"):
            if human_mode == "versus-auto" and not e.get("auto"):
                if e["subject"] not in auto_entry_by_subj:
                    raise R.Refusal(f"{e['id']}: humanMode=versus-auto requires an Auto baseline for subject {e['subject']} in the same batch")
                cand_sheet = sheet_for(e)
                auto_sheet = sheet_for(auto_entry_by_subj[e["subject"]])
                prompt_h = R.HUMAN_VERSUS_AUTO.format(style=e["style"], rubric=rubric)
                out.append(Job(e["id"], "sequence",
                               [(e["target"], ONE_PX), (cand_sheet, 1280), (auto_sheet, 1280)],
                               [prompt_h + "\nImage 1 (Original reference):",
                                "Image 2 (Film A — chronological painting process contact sheet):",
                                "Image 3 (Film B — chronological painting process contact sheet):"],
                               ONE_CTX, ONE_TOKENS, R.parse_human_versus_auto, data_uri, alternate_ab=True))
            else:
                # the scored pictures in the order shown: the drawing frame first when the scheme has one, then the snapshots
                snaps = ([e["drawing"]] if e.get("drawing") else []) + e["snapshots"]
                head = R.sequence_prompt(e.get("scheme", "film13"), rubric, e["style"], len(snaps), bool(e.get("drawing")))
                said = "% of the finished picture on the sheet" if e.get("scheme") == "progress10" else "% complete"
                seq_imgs = [(e["opening"], SNAP_PX)] + [(f, SNAP_PX) for f, _ in snaps]
                texts = [head + "\nOpening: the untouched paper (not scored)"] + [f"Snapshot {k + 1}: {p}{said}" for k, (_, p) in enumerate(snaps)]
                if include_finish_crop and e.get("target") and e.get("painting"):
                    fbox = box_for(e["target"])
                    seq_imgs.append((e["painting"], CROP_PX, fbox))
                    texts.append(f"Zoomed 1:1 focal detail of Snapshot {len(snaps)} (auxiliary visual check ONLY — NOT Snapshot {len(snaps) + 1}; your JSON `snapshots` array MUST contain EXACTLY {len(snaps)} entries):")
                out.append(Job(e["id"], "sequence", seq_imgs, texts, SEQ_CTX, SEQ_TOKENS, lambda raw, n=len(snaps): R.parse_sequence(raw, n), data_uri))
        if want("single"):
            if quality_mode in VERSUS_MODES and not e.get("auto") and e["subject"] not in auto_by_subj:
                raise R.Refusal(f"{e['id']}: qualityMode={quality_mode} requires an Auto baseline for subject {e['subject']} in the same batch (refusing silent fallback to anchored scale)")
            if quality_mode == "versus-auto-crop" and not e.get("auto") and e["subject"] in auto_by_subj:
                box = box_for(e["target"])
                out.append(Job(e["id"], "single",
                               [(e["target"], ONE_PX), (e["painting"], ONE_PX), (e["painting"], CROP_PX, box),
                                (auto_by_subj[e["subject"]], ONE_PX), (auto_by_subj[e["subject"]], CROP_PX, box)],
                               [R.QUALITY_VERSUS_AUTO_CROP.format(style=e["style"]) + "\nImage 1 (Original reference):",
                                "Image 2 (Painting A — whole sheet):", "Image 3 (Painting A — 1:1 focal detail):",
                                "Image 4 (Painting B — whole sheet):", "Image 5 (Painting B — 1:1 focal detail):"],
                               ONE_CTX, ONE_TOKENS, R.parse_versus_auto, data_uri, alternate_ab=True))
            elif quality_mode == "versus-auto-crop":
                box = box_for(e["target"])
                out.append(Job(e["id"], "single",
                               [(e["target"], ONE_PX), (e["target"], CROP_PX, box), (e["painting"], ONE_PX), (e["painting"], CROP_PX, box)],
                               [R.QUALITY_ANCHORED_CROP.format(style=e["style"]) + "\nImage 1 (9.0/10 REFERENCE — whole picture):",
                                "Image 2 (9.0/10 REFERENCE — 1:1 focal detail):",
                                "Image 3 (CANDIDATE PAINTING — whole sheet):",
                                "Image 4 (CANDIDATE PAINTING — 1:1 focal detail):"],
                               ONE_CTX, ONE_TOKENS, R.parse_anchored, data_uri))
            elif quality_mode == "versus-auto" and not e.get("auto") and e["subject"] in auto_by_subj:
                out.append(Job(e["id"], "single", [(e["target"], ONE_PX), (e["painting"], ONE_PX), (auto_by_subj[e["subject"]], ONE_PX)],
                               [R.QUALITY_VERSUS_AUTO.format(style=e["style"]) + "\nImage 1 (Original watercolour):", "Image 2 (Painting A):", "Image 3 (Painting B):"],
                               ONE_CTX, ONE_TOKENS, R.parse_versus_auto, data_uri, alternate_ab=True))
            elif quality_mode in ("anchored", "versus-auto"):
                out.append(Job(e["id"], "single", [(e["target"], ONE_PX), (e["painting"], ONE_PX)],
                               [R.QUALITY_ANCHORED.format(style=e["style"]) + "\nImage 1 (9.0/10 REFERENCE STANDARD):", "Image 2 (CANDIDATE PAINTING TO SCORE):"],
                               ONE_CTX, ONE_TOKENS, R.parse_anchored, data_uri))
            else:
                out.append(Job(e["id"], "single", [(e["painting"], ONE_PX)], [R.SINGLE.format(style=e["style"])], ONE_CTX, ONE_TOKENS, R.parse_single, data_uri))
        if want("likeness"):
            out.append(Job(e["id"], "likeness", [(e["target"], ONE_PX), (e["painting"], ONE_PX)], [R.LIKENESS.format(style=e["style"]) + "\nThe original:", "The painting made of it:"], ONE_CTX, ONE_TOKENS, R.parse_likeness, data_uri))
    if want("single") and quality_mode == "blind":
        for sid, o in originals.items():
            if sid not in seen:
                out.append(Job("original--" + sid, "single", [(o["target"], ONE_PX)], [R.SINGLE.format(style=o["style"])], ONE_CTX, ONE_TOKENS, R.parse_single, data_uri))
    return out


def cache_key(jb, model, jrec, rubric_sha, repeat):
    """The sha256 a kept reading is reused under: everything that could change the reply. A reading kept under any
    other panel, route, endpoint, served name, digest, option, rubric, prompt, picture, picture size or repeat is not
    this reading."""
    return R.sha(json.dumps({"kind": jb.kind, "panel": jrec.get("panelName"), "label": jrec.get("label"), "route": jrec.get("route"), "endpoint": jrec.get("endpoint"),
                             "judges": jrec.get("panel"), "judge": model, "servedAs": (jrec.get("sentAs") or {}).get(model, model),
                             "digest": (jrec.get("digests") or {}).get(model), "options": jrec.get("options"), "reasoning": jrec.get("reasoning"),
                             "rubric": rubric_sha, "prompt": jb.promptSha, "images": jb.imagesSha, "job": jb.options, "readings": jb.readings, "repeat": repeat}, sort_keys=True))


def reading_display(kind, rd):
    """The short score shown in the progress log for one reading of any kind (solo film, A/B film, single, likeness)."""
    if not rd.get("ok"):
        return f"FAILED {rd.get('error')}"
    if kind == "single":
        return rd.get("overall")
    if kind == "likeness":
        return rd.get("likeness")
    if "snapshots" in rd:
        return [s["score"] for s in rd["snapshots"]]
    return f"{rd.get('meanOf5')} vs Auto {rd.get('autoScore')}"


def read_all(jobs, cfg, judge, out, say=print, jrec=None, rubric_sha=None, fresh=False, repeat=1, concurrency=CONCURRENCY, on_done=None, got=None):
    """{(key, kind): {model: [readings in order 1..jb.readings]}}. A kept reading is reused only under the same
    cache_key; `fresh` reads everything again; `repeat` > 1 is a further scoring kept apart. `on_done(key, kind)` is
    called (on this thread) as soon as a job has every reading of every judge; `got`, when given, is the dict filled
    (so on_done can read the readings so far).

    Local route: one model in memory at a time, so every job for one judge before the next is loaded, one reading
    after another. Hosted route: every judge at once, up to `concurrency` readings in flight for each judge; the
    readings land in the same files under the same keys, and the result does not depend on the order they came back."""
    jrec = jrec or {}
    slots = {} if got is None else got
    slots.update({(jb.key, jb.kind): {m: [None] * jb.readings for m in cfg["panel"]} for jb in jobs})
    left = {(jb.key, jb.kind): len(cfg["panel"]) * jb.readings for jb in jobs}

    def tasks(m):
        tag = m.replace(":", "_").replace("/", "_")
        for jb in jobs:
            d = os.path.join(out, "readings", jb.key, *([f"r{repeat}"] if repeat > 1 else []))
            os.makedirs(d, exist_ok=True)
            key = cache_key(jb, m, jrec, rubric_sha, repeat)
            for k in range(1, jb.readings + 1):
                f = os.path.join(d, f"{jb.kind}-{tag}-{k}.json")
                old = read_json(f) if os.path.isfile(f) and not fresh else None
                yield jb, k, f, key, (old if old and old.get("ok") and old.get("cacheKey") == key else None)

    def read(jb, m, k, f, key):
        t = time.time()
        r, why = R.ask(lambda model, c: judge.post(cfg, model, c, max_tokens=jb.tokens, num_ctx=jb.ctx), m, jb.content(k), jb.parser_for(k))
        new = {"ok": bool(r), "judge": m, "kind": jb.kind, "cacheKey": key, "repeat": repeat, "promptSha": jb.promptSha, "imagesSha": jb.imagesSha, "paintingSha": getattr(jb, "paintingSha", None), "seconds": round(time.time() - t, 1), **(r or {"error": why})}
        write(f, json.dumps(new, indent=1))
        return new

    def land(jb, m, k, rd, fresh_read):
        if fresh_read:
            say(time.strftime("%H:%M:%S"), jb.key, jb.kind, m, k, reading_display(jb.kind, rd), f"{rd['seconds']} s", flush=True)
        slots[(jb.key, jb.kind)][m][k - 1] = rd if rd.get("ok") else None
        left[(jb.key, jb.kind)] -= 1
        if not left[(jb.key, jb.kind)] and on_done:
            on_done(jb.key, jb.kind)

    if cfg["route"] == "local":
        par = max(1, int(cfg.get("parallel", 1)))
        for m in cfg["panel"]:
            judge.wait_turn(cfg, m)
            if par <= 1:
                for jb, k, f, key, kept in tasks(m):
                    land(jb, m, k, kept or read(jb, m, k, f, key), not kept)
            else:
                with ThreadPoolExecutor(max_workers=par, thread_name_prefix="local-judge") as pool:
                    pending = {}
                    for jb, k, f, key, kept in tasks(m):
                        if kept is not None:
                            land(jb, m, k, kept, False)
                        else:
                            pending[pool.submit(read, jb, m, k, f, key)] = (jb, k)
                    for fut in as_completed(pending):
                        jb, k = pending[fut]
                        land(jb, m, k, fut.result(), True)
            judge.unload(cfg, m)
    else:
        pools = {m: ThreadPoolExecutor(max_workers=max(1, concurrency), thread_name_prefix="judge") for m in cfg["panel"]}
        try:
            pending = {}
            # the kept readings land first, in order; then every reading still wanted goes into its judge's pool,
            # job by job, so the paintings first in the list are the first to be complete
            for m in cfg["panel"]:
                for jb, k, f, key, kept in tasks(m):
                    if kept:
                        land(jb, m, k, kept, False)
                    else:
                        pending[(jb, m, k)] = (f, key)
            order = sorted(pending, key=lambda t: (jobs.index(t[0]), t[2], cfg["panel"].index(t[1])))
            futs = {pools[m].submit(read, jb, m, k, *pending[(jb, m, k)]): (jb, m, k) for jb, m, k in order}
            for fu in as_completed(futs):
                jb, m, k = futs[fu]
                land(jb, m, k, fu.result(), True)
        finally:
            for p in pools.values():
                p.shutdown(wait=True, cancel_futures=True)
    return slots


def cheat_summary(c):
    if not c:
        return None
    return {k: c.get(k) for k in ("risk", "level", "review", "hfCorr", "hfCeiling", "strokes", "strokeCeiling", "smallShare", "parts", "prog")}


def own_repaint(entry, session):
    """A final painted again from this same session's kept hand-in (no model call): the session must have ended
    normally under the current clock, and the kept folder must be this subject's and this author's (its folder name
    starts '<subject id>--<author label>'). A repaint of another or a historical session stays refused."""
    src = os.path.basename(str(session.get("reusedFrom")).rstrip("/"))
    subject = entry.get("subject") or ""
    label = re.sub(r"[^A-Za-z0-9]", "_", str(entry.get("label") or entry.get("authorName") or ""))
    return session.get("ended") in ("done",) and bool(subject) and src.startswith(f"{subject}--") and (not label or label.split("_")[0] in src)


def validate_author_clocks(entries):
    """Historical paintings and repainted hand-ins cannot enter the repaired series."""
    policies = {"L1": "author reply time", "L2": "author reply time", "L3": "author reply time", "L4": "author session time"}
    refused = []
    for entry in entries:
        if entry["level"] not in policies:
            continue
        session = (entry.get("usage") or {}).get("session") or {}
        clock = session.get("clock") or {}
        if clock.get("policy") != policies[entry["level"]]:
            refused.append(entry["id"])
        elif session.get("reusedFrom") and not own_repaint(entry, session):
            refused.append(entry["id"])
    if refused:
        raise R.Refusal("0.5.2 needs fresh author-clock receipts for: " + ", ".join(refused))


def main(argv=None, judge=judge, env=None, say=print):
    ap = argparse.ArgumentParser(prog="bench:score04", description="Score painting sessions. Use --profile 0.5.1 for reference-anchored craft and gated combined scores.")
    ap.add_argument("inputs", nargs="+", help="run folders, or a manifest .json listing them")
    ap.add_argument("--out", required=True, help="folder for results.json, SCORES.md and the kept readings")
    ap.add_argument("--snapshots", default=R.DEFAULT_SCHEME, choices=sorted(R.SCHEMES) + sorted(R.GONE), metavar="{" + ",".join(sorted(R.SCHEMES)) + "}", help="what the judges are shown: progress10 (default: opening, drawing frame, ten stills in progress placed by measured progress, the finished sheet beside) or film13 (the first scheme: opening, twelve by frame number, the finished sheet). Scores under one are not comparable with the other")
    ap.add_argument("--fresh", action="store_true", help="read every picture again: no kept reading is reused (the new readings replace the kept ones)")
    ap.add_argument("--repeat", type=int, default=1, metavar="N", help="score the same paintings a further time, kept apart from repeat 1 (results-repeat-N.json, SCORES-repeat-N.md): for measuring the judges' noise")
    ap.add_argument("--concurrency", type=int, default=CONCURRENCY, metavar="N", help=f"hosted route: readings in flight at once for each judge, every judge at once (default {CONCURRENCY}). The local route holds one model at a time and reads one reading after another")
    ap.add_argument("--profile", default=None, choices=("0.6.1", "0.6", "0.5.2", "0.5.1", "0.4"), help="0.6.1 is 0.6 with the process judged side by side against Auto (--human-mode versus-auto), which the Process Elo needs; 0.6 uses open2, versus-auto-crop (whole + 1:1 detail), 0.6 human-ness rubric (with mechanical/speckle tells), and gated combined scores; 0.5.2/0.5.1 use open2, versus-auto and gated combined; 0.4 uses open3, blind and weighted")
    ap.add_argument("--quality-mode", default=None, choices=R.QUALITY_MODES, help="quality judging mode: blind (0.4), anchored (9.0 ref), versus-auto (0.5.1 side-by-side vs Auto), or versus-auto-crop (0.6 whole + 1:1 focal detail crop)")
    ap.add_argument("--human-mode", default=None, choices=R.HUMAN_MODES, help="human-ness judging mode: sequence (solo 10-frame strip; the default) or versus-auto (4x balanced A/B progress contact sheets vs Auto; the default of --profile 0.6.1, which the Process Elo needs)")
    ap.add_argument("--only-kind", default="all", choices=("all", "sequence", "single", "likeness"), help="run only one reading kind (e.g. sequence to upgrade H without re-scoring Q/L)")
    ap.add_argument("--combined-mode", default=None, choices=T.COMBINED_MODES, help="combined formula: weighted (0.4 2:1 H:Q) or gated (0.5.1/0.6 Q * min(1, H / 65))")
    a = ap.parse_args(argv)
    a.release = a.profile
    if a.profile == "0.6.1":
        a.profile = "0.6"
    if a.profile == "0.6":
        a.quality_mode = a.quality_mode or "versus-auto-crop"
        a.combined_mode = a.combined_mode or "gated"
        env = {**(os.environ if env is None else env)}
        env.setdefault("JUDGE_PANEL", "open2")
    elif a.profile in ("0.5.1", "0.5.2"):
        a.quality_mode = a.quality_mode or "versus-auto"
        a.combined_mode = a.combined_mode or "gated"
        env = {**(os.environ if env is None else env)}
        env.setdefault("JUDGE_PANEL", "open2")
    else:
        a.quality_mode = a.quality_mode or "blind"
        a.combined_mode = a.combined_mode or "weighted"
    if a.human_mode is None:
        a.human_mode = "versus-auto" if a.release == "0.6.1" else "sequence"
    if a.repeat < 1:
        ap.error("--repeat is 1 or more")
    if a.concurrency < 1:
        ap.error("--concurrency is 1 or more")
    rubric_path = RUBRIC_06 if a.profile == "0.6" else RUBRIC
    try:
        cfg = judge.settings(env)
        rubric, rubric_sha = R.load_rubric(rubric_path)
        skipped = []
        everything = runs.entries(a.inputs, skipped)
        for k in skipped:
            say(f"left out ({k['status']}): {k['id']}: {k['why']}", flush=True)
        a.skipped = skipped
        if a.profile in ("0.5.2", "0.6"):
            validate_author_clocks(everything)
        # a run that failed is kept and counted (never judged, never dropped); the paintings are judged
        paintings, failed = [e for e in everything if not e.get("failed")], [e for e in everything if e.get("failed")]
        bad = []
        pcache = R.ProgressCache(os.path.join(a.out, ".progress-cache.json"))
        def _prep_frames(e):
            try:
                return e, R.frames_for(e["painting"], a.snapshots, measure=pcache.measure), None
            except R.Refusal as x:
                return e, None, f"{e['id']}: {x}"
        if len(paintings) > 1:
            with ThreadPoolExecutor(max_workers=min(8, len(paintings))) as pool:
                prepped = list(pool.map(_prep_frames, paintings))
        else:
            prepped = [_prep_frames(e) for e in paintings]
        for e, shown, err in prepped:
            if err:
                bad.append(err)
            else:
                e.update(scheme=a.snapshots, snapshots=shown["snapshots"], opening=shown["opening"], drawing=shown["drawing"], firstWash=shown["firstWash"], frames=shown["frames"])
        if bad:
            raise R.Refusal("\n".join(bad))
        jrec = judge.record(cfg)
        # every judge answers one short question before anything is read (judge.probe): a dead judge stops the batch here
        if getattr(judge, "probe", None):
            judge.probe(cfg)
    except (judge.RouteError, R.Refusal, RuntimeError) as x:
        print("score.py refused, nothing was judged:\n" + str(x), file=sys.stderr)
        return 2
    import score_painting as SP  # classic.py's measurements and the scorer's picture preparation
    from common import load_rgb
    os.makedirs(a.out, exist_ok=True)
    pcache.save()
    # each painting is measured against the original it was painted from. One file a subject is the rule; level 1's
    # target is its own file of the same picture (the sheet's size), so it is read as an original of its own, named.
    originals, shas = {}, {}
    for e in paintings:
        h = file_sha(e["target"])
        key = next((k for k, v in shas.items() if v == h and originals[k]["subject"] == e["subject"]), None)
        if key is None:
            key = e["subject"] if e["subject"] not in originals else f"{e['subject']} ({'level 1 target' if e['level'] == 'L1' else 'another file'} {h[:8]})"
            originals[key] = {"subject": e["subject"], "target": e["target"], "style": e["style"], "sha256": h}
            shas[key] = h
        e["original"] = key
        e["paintingSha"] = file_sha(e["painting"])
        t, p = runs.sized(e["target"], e["painting"], os.path.join(a.out, "sized"), e["id"])
        e["classic"] = SP.classic_scores(t, p)
    def data_uri(f, px, box=None):
        im = load_rgb(f)
        if box is not None:
            w, h = im.size
            x0, y0, x1, y1 = int(round(box[0] * w)), int(round(box[1] * h)), int(round(box[2] * w)), int(round(box[3] * h))
            im = im.crop((max(0, x0), max(0, y0), max(x0 + 1, min(w, x1)), max(y0 + 1, min(h, y1))))
        return SP.data_uri(im, px)
    names = ("results.json", "SCORES.md") if a.repeat == 1 else (f"results-repeat-{a.repeat}.json", f"SCORES-repeat-{a.repeat}.md")
    done, written = set(), set()
    whole = lambda e: ({(e["id"], "sequence"), (e["id"], "single"), (e["id"], "likeness")} | (set() if a.quality_mode in NON_BLIND_MODES else {("original--" + e["original"], "single")})) <= done

    def on_done(key, kind):
        # results.json and SCORES.md are rewritten as each painting completes, so a page can show the scores as they come
        done.add((key, kind))
        now = [e for e in paintings if e["id"] not in written and whole(e)]
        if now and len(written) + len(now) < len(paintings):
            written.update(e["id"] for e in now)
            ready = [e for e in paintings if e["id"] in written]
            res, faults = results(a, cfg, jrec, rubric, rubric_sha, ready, failed, {k: v for k, v in originals.items() if a.quality_mode in NON_BLIND_MODES or ("original--" + k, "single") in done}, got, rubric_path=rubric_path)
            res["inProgress"] = {"paintingsScored": len(ready), "of": len(paintings), "note": "scoring is still running: this file is rewritten as each painting completes"}
            write(os.path.join(a.out, names[0]), json.dumps(res, indent=1))
            write(os.path.join(a.out, names[1]), T.markdown(res))
            say("so far", os.path.join(a.out, names[0]), f"{len(ready)} of {len(paintings)} paintings scored", flush=True)

    got = {}
    # 1:1 focal detail crops live in QUALITY (versus-auto-crop); appending a sharp 1:1 crop after downscaled
    # progress frames in sequence triggers false (j) "global sharpening pass" tells.
    hmode = getattr(a, "human_mode", "sequence")
    only_kind = getattr(a, "only_kind", "all")
    sheets_dir = os.path.join(a.out, "contact-sheets") if hmode == "versus-auto" else None
    sha_of = {e["id"]: e["paintingSha"] for e in paintings}
    jobs = jobs_for(paintings, originals, rubric, data_uri, quality_mode=a.quality_mode, include_finish_crop=False, human_mode=hmode, sheets_dir=sheets_dir, only_kind=only_kind)
    for jb in jobs:
        jb.paintingSha = sha_of.get(jb.key)
    read_all(jobs, cfg, judge, a.out, say, jrec=jrec, rubric_sha=rubric_sha, fresh=a.fresh, repeat=a.repeat, concurrency=a.concurrency, on_done=(on_done if only_kind == "all" else None), got=got)
    if only_kind == "sequence":
        h_rows, h_faults = [], []
        for e in paintings:
            use_hab = hmode == "versus-auto" and not e.get("auto")
            h = R.human_versus_auto(got.get((e["id"], "sequence"), {}), cfg["panel"], a.snapshots) if use_hab else R.human(got.get((e["id"], "sequence"), {}), cfg["panel"], a.snapshots, bool(e["drawing"]))
            h_faults += [f"{e['id']}, human-ness: {x}" for x in h["faults"]]
            h_rows.append({"id": e["id"], "subject": e["subject"], "auto": bool(e.get("auto")), "author": e.get("author"), "level": e.get("level"), "painting": e["painting"], "human": h})
        if hmode == "versus-auto":
            calibrate_auto_human(h_rows)
        out_h = {"schema": "unpaint-bench/human-only@1", "humanMode": hmode, "written": time.strftime("%Y-%m-%d %H:%M"), "judge": jrec, "faults": h_faults, "paintings": h_rows}
        write(os.path.join(a.out, "human-results.json"), json.dumps(out_h, indent=1))
        say("written", os.path.join(a.out, "human-results.json") + (f"; {len(h_faults)} faults: " + "; ".join(h_faults) if h_faults else ""), flush=True)
        return 1 if h_faults else 0
    res, faults = results(a, cfg, jrec, rubric, rubric_sha, paintings, failed, originals, got, rubric_path=rubric_path)
    write(os.path.join(a.out, names[0]), json.dumps(res, indent=1))
    write(os.path.join(a.out, names[1]), T.markdown(res))
    say("written", os.path.join(a.out, names[0]), "and " + names[1] + (f"; {len(failed)} failed runs counted" if failed else "") + (f"; {len(faults)} faults: " + "; ".join(faults) if faults else ""), flush=True)
    return 1 if faults else 0


def calibrate_auto(rows):
    """Puts each Auto row's quality on the scale its candidates were scored on (the versus-auto modes), in place.

    A candidate's quality is read side by side with Auto, and the same reading scores Auto too (`autoScore`). Auto's
    own row is read alone against the original (the anchored prompt), which is another scale: on the 0.6 Core 5 the
    panel gave Auto 44 alone and 62 beside the candidates, so a candidate's Q beside Auto's own-row Q overstated
    every margin by about 18 points. Auto's row therefore takes the mean of Auto's scores in the side-by-side
    readings of its subject (`fromComparisons` says how many paintings that is; each judge likewise, as its
    candidate figure less its candidate-minus-Auto figure). The reading alone is kept as `anchoredScore` and
    `anchoredJudges`; it is the score of an Auto row with no candidate beside it (`scale` says which is in force).
    A candidate's `diffVsAuto` and `winPct` come from its own readings and are not touched."""
    seen, seen_j = {}, {}
    for r in rows:
        q = r.get("quality") or {}
        if r.get("auto") or r.get("failed") or q.get("score") is None or q.get("autoScore") is None:
            continue
        seen.setdefault(r["subject"], []).append(q["autoScore"])
        for m, v in (q.get("judges") or {}).items():
            d = (q.get("diffJudges") or {}).get(m)
            if v is not None and d is not None:
                seen_j.setdefault(r["subject"], {}).setdefault(m, []).append(v - d)
    for r in rows:
        q = r.get("quality") or {}
        if not r.get("auto") or r.get("failed") or q.get("score") is None:
            continue
        alone = {"anchoredScore": q.get("anchoredScore", q["score"]), "anchoredJudges": q.get("anchoredJudges", q.get("judges") or {})}
        beside = seen.get(r["subject"])
        if not beside:
            r["quality"] = {**q, **alone, "score": alone["anchoredScore"], "judges": alone["anchoredJudges"], "scale": "anchored", "fromComparisons": 0}
            continue
        judges = {m: round(sum(vs) / len(vs), 3) for m, vs in seen_j.get(r["subject"], {}).items()}
        r["quality"] = {**q, **alone, "score": round(sum(beside) / len(beside), 3), "judges": judges or alone["anchoredJudges"],
                        "spread": (max(judges.values()) - min(judges.values())) if judges else q.get("spread"),
                        "scale": "versus-auto", "fromComparisons": len(beside)}
    return rows


def calibrate_auto_human(rows):
    """Put each Auto row's human-ness on the same A/B contact-sheet scale its candidates were scored on."""
    seen, seen_j = {}, {}
    for r in rows:
        h = r.get("human") or {}
        if r.get("auto") or r.get("failed") or h.get("meanOf5") is None or h.get("autoScore") is None:
            continue
        seen.setdefault(r["subject"], []).append(h["autoScore"])
        for m, v in (h.get("judges") or {}).items():
            d = (h.get("diffJudges") or {}).get(m)
            if v is not None and d is not None:
                seen_j.setdefault(r["subject"], {}).setdefault(m, []).append(v - d)
    for r in rows:
        h = r.get("human") or {}
        if not r.get("auto") or r.get("failed") or h.get("meanOf5") is None:
            continue
        alone = {"soloMeanOf5": h.get("soloMeanOf5", h["meanOf5"]), "soloPercent": h.get("soloPercent", h.get("percent")), "soloJudges": h.get("soloJudges", h.get("judges") or {})}
        beside = seen.get(r["subject"])
        if not beside:
            r["human"] = {**h, **alone, "scale": "sequence", "fromComparisons": 0}
            continue
        mean5 = round(sum(beside) / len(beside), 4)
        judges = {m: round(sum(vs) / len(vs), 4) for m, vs in seen_j.get(r["subject"], {}).items()}
        r["human"] = {**h, **alone, "mode": "versus-auto", "meanOf5": mean5, "percent": round(20.0 * mean5, 4),
                      "judges": judges or alone["soloJudges"], "scale": "versus-auto", "fromComparisons": len(beside)}
    return rows


def recalibrated(doc):
    """A results document scored before Auto's row was put on its candidates' scale, re-derived (a copy; no judge
    is asked). Documents of the other quality modes come back unchanged."""
    doc = json.loads(json.dumps(doc))
    changed = False
    if doc.get("qualityMode") in VERSUS_MODES:
        calibrate_auto(doc["paintings"])
        changed = True
    if doc.get("humanMode") == "versus-auto":
        calibrate_auto_human(doc["paintings"])
        changed = True
    if changed:
        T.derive(doc["paintings"], doc.get("originals") or {}, w=doc.get("weights") or T.WEIGHTS, quality_mode=doc["qualityMode"], combined_mode=doc.get("combinedMode") or "weighted", gate=doc.get("gateFloor") or T.GATE_FLOOR)
    return doc


def results(a, cfg, jrec, rubric, rubric_sha, paintings, failed, originals, got, rubric_path=None):
    """(the results document, its faults) for these paintings and originals from the readings in `got`."""
    qmode = getattr(a, "quality_mode", "blind")
    hmode = getattr(a, "human_mode", "sequence")
    cmode = getattr(a, "combined_mode", "weighted")
    rpath = rubric_path or (RUBRIC_06 if getattr(a, "profile", None) == "0.6" else RUBRIC)
    crit = R.ANCHORED_CRITERIA if qmode == "anchored" else R.CRITERIA
    faults, rows = [], []
    for e in paintings:
        use_hab = hmode == "versus-auto" and not e.get("auto")
        h = R.human_versus_auto(got[(e["id"], "sequence")], cfg["panel"], a.snapshots) if use_hab else R.human(got[(e["id"], "sequence")], cfg["panel"], a.snapshots, bool(e["drawing"]))
        use_ab = qmode in VERSUS_MODES and not e.get("auto")
        q = R.quality(got[(e["id"], "single")], cfg["panel"], criteria=crit, balanced_ab=use_ab)
        lk = R.likeness(got[(e["id"], "likeness")], cfg["panel"])
        faults += [f"{e['id']}, human-ness: {x}" for x in h["faults"]] + [f"{e['id']}, quality: {x}" for x in q["faults"]] + [f"{e['id']}, likeness: {x}" for x in lk["faults"]]
        rows.append({**{k: e[k] for k in ("id", "label", "subject", "auto", "author", "level", "original", "commit", "folder", "painting", "target", "style", "classic", "usage")}, **({k: e[k] for k in ("release", "version") if e.get(k)}), "backend": e.get("backend"), "paintingSha": e.get("paintingSha"), "failed": None,
                     "opening": e["opening"], "drawingFrame": {"file": e["drawing"][0], "pct": e["drawing"][1]} if e["drawing"] else None, "firstWash": e["firstWash"],
                     "snapshots": [{"file": f, "pct": p, **({"frame": e["frames"][k]} if k < len(e["frames"]) else {"finished": True})} for k, (f, p) in enumerate(e["snapshots"])], "human": h, "quality": q, "likeness": lk, "cheat": cheat_summary(e["cheat"])})
    if qmode in VERSUS_MODES:
        calibrate_auto(rows)
    if hmode == "versus-auto":
        calibrate_auto_human(rows)
    for sid, o in originals.items():
        if qmode in NON_BLIND_MODES:
            o["quality"] = {"score": 9.0 if qmode == "anchored" else None, "judges": {}, "criteria": None, "spread": 0.0, "anchored": qmode == "anchored", "versusAuto": qmode in VERSUS_MODES, "focalCrop": qmode == "versus-auto-crop", "faults": []}
        else:
            o["quality"] = R.quality(got[("original--" + sid, "single")], cfg["panel"])
            faults += [f"original of {sid}, quality: {x}" for x in o["quality"]["faults"]]
    # Surface any cross-GPU adapter mixing within the same subject (H3 audit guard: never silently mix Metal vs Vulkan)
    backend_warnings = []
    by_subj_adapters = {}
    for r in rows:
        ad = (r.get("backend") or {}).get("adapter")
        if ad:
            by_subj_adapters.setdefault(r["subject"], set()).add(ad)
    for subj, ads in sorted(by_subj_adapters.items()):
        if len(ads) > 1:
            backend_warnings.append(f"{subj}: mixed GPU adapters in same subject ({', '.join(sorted(ads))})")
    # the failed runs: rows with no reading, counted as failures by the table and the summary
    none_h = {"percent": None, "meanOf5": None, "thirds": None, "perSnapshot": None, "drawing": None, "finished": None, "tells": {}, "yes": 0, "of": 0, "why": None, "judges": {}, "faults": []}
    for e in failed:
        rows.append({**{k: e.get(k) for k in ("id", "label", "subject", "auto", "author", "level", "commit", "folder", "painting", "target", "style", "usage")}, "original": None, "classic": None,
                     "failed": e["failed"], "opening": None, "drawingFrame": None, "firstWash": None, "snapshots": [], "human": dict(none_h),
                     "quality": {"score": None, "judges": {}, "criteria": None, "spread": None, "faults": []}, "likeness": {"score": None, "judges": {}, "why": None, "flagged": None, "faults": []}, "cheat": None})
    if jrec.get("reasoning") == "off":
        for m in cfg["panel"]:
            n = sum(1 for by in list(got.values()) for r in by.get(m, []) if r and r.get("reasoningTokens"))
            if n:
                faults.append(f"{m} reasoned in {n} readings although the panel's reasoning setting is off: its figures are not read as the panel's other routes read them")
    T.derive(rows, originals, quality_mode=qmode, combined_mode=cmode)
    series = SERIES + " " + SCHEME_NOTE[a.snapshots]
    if qmode in NON_BLIND_MODES or cmode == "gated":
        release = a.profile if a.profile in ("0.6", "0.5.2") else "0.5.1"
        series = f"{release} series (qualityMode={qmode}, combinedMode={cmode}): NOT comparable with 0.4 or 0.5 blind scores. " + SCHEME_NOTE[a.snapshots]
    res = {"schema": "unpaint-bench/score04@1", "profile": getattr(a, "profile", None) or ("0.6" if qmode == "versus-auto-crop" else "0.5.1" if qmode == "anchored" and cmode == "gated" else "0.4"), "written": time.strftime("%Y-%m-%d %H:%M"), "series": series, "judge": jrec,
           "qualityMode": qmode, "humanMode": hmode, "combinedMode": cmode, "gateFloor": T.GATE_FLOOR if cmode == "gated" else None,
           "rubric": {"path": os.path.relpath(rpath, REPO), "sha256": rubric_sha}, "prompts": R.prompt_hashes(rubric, a.snapshots, quality_mode=qmode),
           "weights": dict(T.WEIGHTS), "readings": R.READINGS, "readingsAB": R.READINGS_AB, "repeat": a.repeat, "fresh": bool(a.fresh), "snapshots": R.SCHEMES[a.snapshots]["count"], "snapshotScheme": {**R.SCHEMES[a.snapshots], "note": SCHEME_NOTE[a.snapshots]}, "pictureLongSidePx": {"stills": SNAP_PX, "alone": ONE_PX, "likeness": ONE_PX, **({"crop": CROP_PX} if qmode == "versus-auto-crop" else {})}, "faults": faults, "backendWarnings": backend_warnings, "failedRuns": [{"id": e["id"], "subject": e["subject"], "author": e["author"], "level": e["level"], "why": e["failed"]} for e in failed], "skippedRuns": list(getattr(a, "skipped", None) or []), "originals": originals, "paintings": rows}
    # the headline: Quality, Process and Combined Elo against Auto, readings bound to the painting file (elo_ladder.py)
    res["release"] = getattr(a, "release", None) or res["profile"]
    res["elo"] = EL.ladder(rows, EL.readings_from_got(got, {r["id"]: r.get("paintingSha") for r in rows}))
    return res, faults


if __name__ == "__main__":
    sys.exit(main())
