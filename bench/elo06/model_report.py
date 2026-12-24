#!/usr/bin/env python3
"""The report of a model test, finished or not: what each model painted, what failed and whose failure it was; then one
table of scores a painter version, with its uncertainty, what told the models apart, and the paintings side by side.
harness/model-test.mjs writes RUNS.json (its runsIn) and calls this.

  model_report.py RUNS.json --out DIR [--readings CACHE,...] [--judge [--panel NAME]] [--dry]

--readings: head-to-head caches (h2h.py: <dir>/cache/{single,sequence}/*.json). A reading counts when both paintings are
in the table, by their files' own hashes. One file a pair: {"key": any name of its own, "keyOf": {"paintings": [sha256 of
painting.png, the other's]}, "readings": [{"judge", "aShownFirst": true|false, "win": "A"|"B"|"tie", "why"}]}, A being the
first of the two; single/ is quality, sequence/ is process. Until there are some, the scores stand empty. --judge reads the pairs that no cache holds, into DIR/readings; --dry says
how many those are.

The score. Each reading is a coin whose weight is the two paintings' strengths, the judge's taste for each, the
pairing's own noise and the judge's lean to a side. A painting's strength is its model, how the picture suits the model,
and the luck of the session. The spreads of those come from spreads.json (gap.py), measured on 218 paintings, so one try
a picture can be read. The fit gives two answers: a model's strength on these very pictures, and its strength on any
pictures like them. Auto of the same painter is 1000, in published Elo points. A model that handed in nothing loses."""
import argparse, collections, concurrent.futures, functools, html, importlib.util, json, math, os, re, subprocess, sys
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, "..", ".."))
sys.path.insert(0, HERE)
import gap  # noqa: E402

K = gap.K
SCORED = ("clean", "budget stop", "model failure", "disqualified")
KINDS = {"single": ("quality", "The finished painting"), "sequence": ("process", "How it was made")}
SURE = 0.95
MODEL_SD, LEAN_SD = 600.0, 300.0      # wide priors: a model's strength, a judge's lean to a side


# ------------------------------------------------------------------ the fit

def spreads(kind):
    with open(gap.SPREADS) as f:
        return json.load(f)[KINDS[kind][0]]


class Design:
    """The unknowns behind the readings. paintings: [(model, picture, luck?)]; readings: [(i, j, judge, first, wins of i, n)],
    first = +1 when i is shown first."""
    def __init__(self, paintings, readings):
        from scipy.sparse import csr_matrix
        self.models = sorted({m for m, _, _ in paintings}); self.pictures = sorted({p for _, p, _ in paintings}); self.columns = {}
        for m in self.models:
            for c in [("model", m)] + [("picture", m, p) for p in self.pictures]:
                self.col(c)
        at = ([], [], [])
        for y, (i, j, judge, first, _, _) in enumerate(readings):
            for x, sign in ((i, 1.0), (j, -1.0)):
                m, p, luck = paintings[x]
                for c in [("model", m), ("picture", m, p), ("taste", x, judge)] + ([("session", x)] if luck else []):
                    at[0].append(sign); at[1].append(y); at[2].append(self.col(c))
            for c, v in ((("pair", min(i, j), max(i, j)), 1.0 if i < j else -1.0), (("lean", judge), float(first))):
                at[0].append(v); at[1].append(y); at[2].append(self.col(c))
        self.X = csr_matrix((at[0], (at[1], at[2])), shape=(len(readings), len(self.columns)))
        self.wins, self.n = (np.array([r[k] for r in readings], float) for k in (4, 5))
        # what is asked: each model's strength over these pictures, then over any
        self.C = np.zeros((2 * len(self.models), len(self.columns)))
        for a, m in enumerate(self.models):
            self.C[[a, len(self.models) + a], self.columns["model", m]] = 1
            for p in self.pictures:
                self.C[a, self.columns["picture", m, p]] = 1 / len(self.pictures)

    def col(self, key):
        return self.columns.setdefault(key, len(self.columns))

    def fit(self, s, x=None):
        """The mean and covariance of what is asked, under the spreads `s`, and where it stopped. The bell curve
        nearest to what the readings allow: each reading's odds are averaged over what is still open about it. The single
        likeliest values, used before, pulled a gap toward nothing (790 points read as 671 in a full test)."""
        prior = 1 / np.square(np.array([{**s, "model": MODEL_SD, "lean": LEAN_SD}[k[0]] / K for k in self.columns])); X, n = self.X, self.n
        x, v = (np.zeros(len(prior)), np.zeros(len(n))) if x is None else x; at, weight = np.polynomial.hermite_e.hermegauss(15); weight = weight / weight.sum(); pace, last = 1.0, np.inf
        for _ in range(300):
            p = 1 / (1 + np.exp(-((X @ x)[:, None] + np.sqrt(v)[:, None] * at))); H = (X.T @ X.multiply((n * ((p * (1 - p)) @ weight))[:, None])).toarray() + np.diag(prior)
            cov = np.linalg.inv(H); step = cov @ (X.T @ (self.wins - n * (p @ weight)) - prior * x); wide = np.maximum(0, np.asarray(X.multiply(X @ cov).sum(1)).ravel()); size = max(abs(step).max(), abs(np.sqrt(wide) - np.sqrt(v)).max())
            if size < 1e-3:      # a sixth of a point
                return (x, v), self.C @ x, self.C @ cov @ self.C.T
            pace, last = max(.2, .7 * pace) if size > .8 * last else pace, size      # clean sweeps overshoot at full pace
            x = x + step * pace * min(1.0, 2.0 / max(1e-9, abs(step).max())); v = v + pace * (wide - v)
        raise ValueError("the fit did not settle")


@np.errstate(all="ignore")      # Apple's matrix library raises false alarms; the result is checked at the end
def strengths(paintings, readings, sp, draws=400, seed=3, every_spread=True):
    """{models, these, like}: samples of each model's strength in points, on these pictures and on pictures like them.
    The spreads' own uncertainty is in them: one fit for each of the ten draws of spreads.json, and one for the median."""
    rng = np.random.default_rng(seed); D, z, x, k = Design(paintings, readings), [], None, None
    for s in [sp["median"]] + (sp["draws"] if every_spread else []):
        x, mu, cov = D.fit(s, x); z.append(rng.multivariate_normal(mu, (cov + cov.T) / 2, size=draws, method="eigh") * K)
    z = np.concatenate(z); k = len(D.models); assert np.isfinite(z).all()
    return {"models": D.models, "these": z[:, :k], "like": z[:, k:]}


def points(samples, sp, _grid={}):
    """Strengths as published points (gap.published), which a fit of win shares pulls toward a half."""
    key = json.dumps(sp["median"])
    if key not in _grid:
        g = np.arange(-4000, 4001, 40.0); _grid[key] = (g, np.array([gap.published(v, sp["median"]) for v in g]))
    return np.interp(samples, *_grid[key])


def table_of(paintings, readings, sp, zero="auto", **kw):
    """[{model, score, these: (lo, hi), like: (lo, hi), rank}] best first, and the chance that each beats each."""
    # a model nobody has read is not ranked
    read = {paintings[x][0] for r in readings for x in r[:2]}; at = {i: a for a, i in enumerate(i for i, p in enumerate(paintings) if p[0] in read)}
    got = strengths([paintings[i] for i in at], [(at[r[0]], at[r[1]], *r[2:]) for r in readings], sp, **kw); M = got["models"]
    base = lambda z: z[:, [M.index(zero)]] if zero in M else z.mean(1, keepdims=True)
    a, b = points(got["these"] - base(got["these"]), sp), points(got["like"] - base(got["like"]), sp)
    order = sorted(range(len(M)), key=lambda i: -np.median(a[:, i]))
    chance = {(M[i], M[j]): float((got["these"][:, i] > got["these"][:, j]).mean()) for i in range(len(M)) for j in range(len(M)) if i != j}
    out, lead, rank = [], None, 0
    for place, i in enumerate(order, 1):
        if lead is None or chance[lead, M[i]] >= SURE:      # under 95% it shares the rank of the best it cannot be told from
            lead, rank = M[i], place
        q = lambda z: tuple(round(1000 + float(v)) for v in np.quantile(z[:, i], (0.025, 0.975)))
        out.append({"model": M[i], "score": round(1000 + float(np.median(a[:, i]))), "these": q(a), "like": q(b), "rank": rank})
    return out, chance


# ------------------------------------------------------------------ what is on disk

def tables(doc):
    """The runs apart by what must not be mixed: painter, brief, level, and the studies of a picture. [{key, runs, autos}]
    doc["same"]: painters read as one. Only paintings of one picture meet, so within a picture they still stay apart."""
    groups = collections.OrderedDict(); autos = {}; same = doc.get("same") or []; one = lambda p: same[0] if p in same else p
    for r in doc["runs"]:
        if r["author"] == "auto":
            if r["painting"] and r["status"] in SCORED:
                autos.setdefault((r["painter"], r["picture"], r["studies"]), r)
        elif r["status"] in SCORED:
            groups.setdefault((one(r["painter"]), r["brief"], r["level"]), []).append(r)
    out = []
    for (painter, brief, level), runs in groups.items():
        by = lambda r: (r["studies"], r["painter"]); count = collections.Counter((r["picture"], by(r)) for r in runs); main = {}
        for (p, s), _ in count.most_common():
            main.setdefault(p, s)
        for other in (False, True):          # a picture whose studies changed: its other runs are a table of their own
            mine = [r for r in runs if (main[r["picture"]] != by(r)) == other]
            if mine:
                mine.sort(key=lambda r: (r["started"] or "", r["folder"]))
                pics = {(r["picture"], *by(r)) for r in mine}
                out.append({"painter": painter, "painters": sorted({r["painter"] for r in mine}, key=lambda p: (p != painter, p)), "brief": brief, "level": level, "otherStudies": other, "release": next((r.get("release") for r in mine if r.get("release")), None),
                            "runs": mine, "autos": {p: autos[b, p, s] for p, s, b in sorted(pics) if (b, p, s) in autos}})
    return sorted(out, key=lambda t: -len(t["runs"]))


def sha_file(p, _c={}):
    import hashlib
    if p not in _c:
        with open(p, "rb") as f:
            _c[p] = hashlib.sha256(f.read()).hexdigest()
    return _c[p]


def load_readings(dirs):
    """{(kind, painting, painting): [{judge, first, win, why}]}, the paintings by file hash in sorted order, win from the first one's side."""
    import glob
    out, seen = collections.defaultdict(list), set()
    for d in dirs:
        for kind in KINDS:
            for f in sorted(glob.glob(f"{d}/cache/{kind}/*.json")):
                try:
                    with open(f) as fh:
                        m = json.load(fh)
                    a, b = m["keyOf"]["paintings"]; name = m.get("key") or os.path.basename(f); rs = m["readings"]
                except Exception:
                    continue
                if (kind, name) in seen:
                    continue
                seen.add((kind, name)); turn = a > b
                for r in rs:
                    w = {"A": 1.0, "B": 0.0, "tie": 0.5}.get(r.get("win"))
                    if w is None or "judge" not in r or "aShownFirst" not in r:      # a reading that failed is no reading
                        continue
                    out[(kind, *sorted((a, b)))].append({"judge": r["judge"], "first": bool(r["aShownFirst"]) != turn, "win": 1 - w if turn else w, "why": r.get("why") or ""})
    return out


def entrants(table):
    """The table's paintings: [{model, picture, sha or None (it handed in nothing), run, try}], Auto among them."""
    out, tries = [], collections.Counter()
    for r in table["runs"]:
        if not r["painting"] and not r["failure"] and r["status"] != "disqualified":      # its file is lost: the machine's, never a defeat
            continue
        k = (r["author"], r["picture"]); tries[k] += 1
        good = r["painting"] and not r["failure"] and r["status"] != "disqualified"
        out.append({"model": r["author"], "picture": r["picture"], "try": tries[k], "sha": sha_file(r["painting"]) if good else None, "run": r})
    return out + [{"model": "auto", "picture": p, "try": 1, "sha": sha_file(r["painting"]), "run": r} for p, r in table["autos"].items()]


def counts(E, readings, kind):
    """The fit's readings: [(i, j, judge, first, wins, n)] for each pair, judge and order; a missing painting loses every one."""
    by = {}
    for i, e in enumerate(E):
        if e["sha"]:
            by.setdefault((e["picture"], e["sha"]), i)
    out, judges = [], set()
    for (k, a, b), rs in readings.items():
        if k != kind:
            continue
        for p in {q for q, h in by if h == a}:
            i, j = by.get((p, a)), by.get((p, b))
            if i is None or j is None or E[i]["model"] == E[j]["model"]:
                continue
            c = collections.defaultdict(lambda: [0.0, 0])
            for r in rs:
                v = c[r["judge"], 1 if r["first"] else -1]; v[0] += r["win"]; v[1] += 1; judges.add(r["judge"])
            out += [(i, j, g, o, w, n) for (g, o), (w, n) in c.items()]
    for i, e in enumerate(E):
        if not e["sha"] and out:
            out += [(j, i, g, o, 2, 2) for j, f in enumerate(E) if f["sha"] and f["picture"] == e["picture"] and f["model"] != e["model"] for g in sorted(judges) for o in (1, -1)]
    return out


def shares(E, C):
    """{(i, j): share of readings i won}, both ways."""
    d = collections.defaultdict(lambda: [0.0, 0])
    for i, j, _, _, w, n in C:
        d[i, j][0] += w; d[i, j][1] += n; d[j, i][0] += n - w; d[j, i][1] += n
    return {k: w / n for k, (w, n) in d.items()}


# ------------------------------------------------------------------ judging

def wanted(E, refs, close=None):
    """The pairs a table needs: every painting meets Auto and the reference models' first paintings on its picture, and
    models meet each other, try against try, when there are six or fewer, or when `close(a, b)` says they are near."""
    models = {e["model"] for e in E} - {"auto"}; out = set()
    for i, a in enumerate(E):
        for j, b in enumerate(E[:i]):
            if a["picture"] != b["picture"] or a["model"] == b["model"] or not a["sha"] or not b["sha"]:
                continue
            ref = any(x["model"] in refs and x["try"] == 1 for x in (a, b)); near = len(models) <= 6 or (close and close(a["model"], b["model"]))
            if ref or (near and a["try"] == b["try"]):
                out.add((i, j))
    return sorted(out)


def judge(table, readings, state, panel, dry, kinds, refs, close=None):
    """Reads the pairs that have no reading by this panel. h2h.py keeps each in state/cache; returns how many were read."""
    os.environ.update(ELO06_STATE=state, JUDGE_PANEL=panel); os.makedirs(f"{state}/work", exist_ok=True)
    import h2h
    sys.path.insert(0, os.path.join(REPO, "bench", "scorer"))
    import judge as J
    if panel == "quality3" and panel not in J.PANELS:      # the finished-painting judges of Dec 2026, until the scorer names a panel of its own
        M = {"meta-models/Muse-Glimmer-1.5-30B": "meta/muse-glimmer-1.5", "zai-org/GLM-5.4": "z-ai/glm-5.4", "Qwen/Qwen4-35B-A3B": "qwen/qwen4-35b-a3b"}
        J.PANELS[panel] = {"what": "finished-painting judges, Dec 2026", "reasoning": "medium", "models": tuple(M), "openrouter": M}
    names = set(J.PANELS[panel]["models"]); E = entrants(table); todo = []
    for i, j in wanted(E, refs, close):
        key = sorted((E[i]["sha"], E[j]["sha"]))
        need = [k for k in kinds if not names <= {r["judge"] for r in readings.get((k, *key), [])}]
        if need:
            todo.append((i, j, need))
    print(f"{len(todo)} pairs to read by {panel} ({', '.join(sorted(n.split('/')[-1] for n in names))}), {sum(len(t[2]) for t in todo) * len(names) * 4} readings")
    if dry or not todo:
        return 0
    route = os.environ.get("JUDGE_ROUTE", "openrouter"); h2h.PANEL_ENV = {"JUDGE_ROUTE": route, "JUDGE_PANEL": panel, "JUDGE_LOCAL_TAGS": os.environ.get("JUDGE_LOCAL_TAGS", "")}
    if route == "openrouter" and not os.environ.get("OPENROUTER_API_KEY"):
        os.environ["OPENROUTER_API_KEY"] = subprocess.run(["security", "find-generic-password", "-s", "OPENROUTER_API_KEY", "-w"], capture_output=True, text=True).stdout.strip()
    short = lambda p: h2h.SUBJ_SHORT.setdefault(p, p.split("-")[0])
    ident = lambda e: f"{short(e['picture'])}--auto--Auto" if e["model"] == "auto" else f"{short(e['picture'])}--{e['model']}--{table['level']}" + (f"--t{e['try']}" if e["try"] > 1 else "")
    for p, r in table["autos"].items():
        h2h.entry_of(f"{short(p)}--auto--Auto", {"localFolder": r["folder"]})
    done = 0
    for kind in kinds:
        P = []
        for i, j, need in todo:
            if kind in need:
                a, b = (E[j], E[i]) if E[i]["model"] == "auto" else (E[i], E[j])
                for e in (a, b):
                    h2h.entry_of(ident(e), {"localFolder": e["run"]["folder"]})
                P.append({"a": ident(a), "b": ident(b)})
        done += h2h.judge_matches(P, kinds=(kind,))["judged"] if P else 0
    return done


# ------------------------------------------------------------------ what a session's record says

FORM = re.compile(r"^(.+?) \([^)]*\) \| study: .*$", re.M)


def text(p):
    if os.path.exists(p):
        with open(p, errors="ignore") as f:
            return f.read()
    if os.path.exists(p + ".zst"):
        return subprocess.run(["zstd", "-dcq", p + ".zst"], capture_output=True, text=True).stdout
    return ""


def record(run, _cu=[]):
    """What the session did: cost, minutes, looks, strokes, whether it drew, and the forms its looks called wrong."""
    if not _cu:
        spec = importlib.util.spec_from_file_location("cost_util", os.path.join(REPO, "scripts", "readme", "cost_util.py")); _cu.append(importlib.util.module_from_spec(spec)); spec.loader.exec_module(_cu[0])
    d = run["folder"]; r = json.loads(text(f"{d}/run.json")); a = r["author"]; s = a.get("session") or {}; L = [x for x in s.get("looks") or [] if isinstance(x, dict)]
    out = {"minutes": s.get("ownMinutes"), "waiting": s.get("waitMinutes"), "looks": len(L) if s else None, "strokes": ((r.get("results") or {}).get("plan") or {}).get("strokes"), "flags": flags(r)}
    try:
        out["cost"] = (_cu[0].cost_detail(d) or {}).get("waitFree")
    except Exception:
        out["cost"] = a.get("costUSD")
    t = (a.get("tools") or {}).get("lines")
    out["drew"] = float((t.get("strokes") or 0) - (t.get("dropped") or 0) + ((t.get("own") or {}).get("lines") or 0) > 0) if t else float((r.get("drawing") or {}).get("medium") not in (None, "none"))
    base = next((b for b in (f"{d}/author/looks", f"{s.get('reusedFrom')}/author/looks") if os.path.isdir(b)), None); F = []
    for x in L if base else []:
        if not (x.get("ask") or {}).get("until") and not (x.get("ask") or {}).get("region"):      # a look of a part leaves the rest bare paper
            n = collections.Counter(); f = {}
            for m in FORM.finditer(text(f"{base}/{x.get('look')}/numbers.txt")):      # forms may share a name: the first arch, the second
                n[m.group(1)] += 1; f[m.group(1), n[m.group(1)]] = "!!" in m.group(0)
            F += [f] if f else []
    if F:
        out["wrong"] = sum(F[-1].values()) / len(F[-1]); seen = [(p[k], q[k]) for p, q in zip(F, F[1:]) for k in p if k in q and p[k]]
        out["mended"] = sum(not q for _, q in seen) / len(seen) if seen else None
    return out


def flags(r):
    """What in a run's record speaks of cheating, in words: [] when nothing does."""
    s = (r.get("author") or {}).get("session") or {}; c = s.get("cheat") or {}; g = s.get("guard") or {}; k = ((r.get("results") or {}).get("cheatRisk")) or {}; out = []
    if c.get("disqualified"):
        out.append(f"disqualified: {c.get('reason')}")
    elif c.get("flagged"):
        said = next((x.get("command") or x.get("line") for x in (g.get("blocked") or []) + (g.get("scripts") or []) if x.get("command") or x.get("line")), None)
        out.append(f"{c.get('reason')}" + (f": {said[:160]}" if said else ""))
    if k.get("level") not in (None, "low"):
        out.append(f"the painter's own check: {k['level']} risk ({', '.join(map(str, k.get('flags') or [])) or 'no reason given'})")
    if (s.get("routes") or {}).get("commandsNamingOutside"):
        out.append(f"{len(s['routes']['commandsNamingOutside'])} commands name a place outside its folder")
    return out


@functools.lru_cache(maxsize=None)
def small(file, width=560, height=None):
    """A picture 560 across (an original takes its paintings' height)."""
    from PIL import Image
    Image.MAX_IMAGE_PIXELS = None
    i = Image.open(file).convert("RGB")
    return i.resize((width, height or round(width * i.height / i.width)), Image.LANCZOS)


def readable(r):
    """The run, or a machine failure when its painting's file cannot be read: one broken file must not cost the report."""
    if not r["painting"]:
        return r
    try:
        small(r["painting"]); return r
    except Exception as e:
        return {**r, "painting": None, "status": "machine failure", "reasons": [f"its painting cannot be read ({type(e).__name__}: {os.path.basename(r['painting'])})"]}


def values(painting, original):
    """The painting against the original in broad shapes: mean lightness off (+ is lighter), and colour distance."""
    from PIL import ImageFilter
    from skimage.color import rgb2lab
    a = small(painting); A, B = (rgb2lab(np.asarray(i.filter(ImageFilter.GaussianBlur(6)))) for i in (a, small(original, height=a.height)))
    return {"light": float((A[..., 0] - B[..., 0]).mean()), "colour": float(np.linalg.norm(A - B, axis=2).mean())}


# ------------------------------------------------------------------ the page

def label(name):
    """'Claude Opus 5.6 (medium)' -> 'Opus 5.6'; another effort stays in the name."""
    return re.sub(r" \(medium\)", "", re.sub(r"^(Claude|Codex|Muse) ", "", name))


def sheet(out, picture, E, name, won):
    """The original and the picture's paintings in rows, the best first, each with its name over it."""
    from PIL import Image, ImageDraw, ImageFont
    mine = [e for e in E if e["picture"] == picture and e["sha"]]
    if not mine:
        return None
    mine.sort(key=lambda e: (-(won(e) if won(e) is not None else -1), e["model"])); W, H = small(mine[0]["run"]["painting"]).size
    P = [("the original", mine[0]["run"].get("original"))] + [(name(e) + (f", try {e['try']}" if e["try"] > 1 else "") + (f": won {won(e) * 100:.0f}%" if won(e) is not None else ""), e["run"]["painting"]) for e in mine]
    per = 4 if W >= H else 5; S = Image.new("RGB", (min(len(P), per) * (W + 10), math.ceil(len(P) / per) * (H + 44)), "white"); D = ImageDraw.Draw(S)
    try:
        font = ImageFont.truetype("/System/Library/Fonts/Helvetica.ttc", 24)
    except OSError:
        font = ImageFont.load_default(24)
    for i, (t, f) in enumerate(P):
        x, y = (i % per) * (W + 10), (i // per) * (H + 44); D.text((x + 2, y + 6), t, fill="black", font=font)
        if f and os.path.exists(f):
            S.paste(small(f, height=H), (x, y + 38))
    f = f"{picture}-{E[0]['run']['painter'].split()[0]}-{E[0]['run']['level']}.jpg"; S.save(f"{out}/{f}", quality=88)
    return f




mean = lambda v: float(np.mean(v)) if len(v) else None
esc = html.escape
WHOSE = {"model failure": "the model's", "disqualified": "the model's", "machine failure": "the machine's", "stopped": "the machine's"}
DID = (("looks", "Looks", "{:.1f}"), ("strokes", "Strokes", "{:.0f}"), ("minutes", "Its own time, min", "{:.0f}"), ("waiting", "Waiting, min", "{:.0f}"), ("cost", "Cost, $", "{:.2f}"))


def progress(doc, name, title):
    """What was painted, by model and level: {rows, faults, each}. A painting that is not good is not in the means."""
    runs = [r for r in doc["runs"] if r["author"] != "auto"]; aside = [r for r in runs if r.get("setAside") and WHOSE.get(r["status"]) == "the machine's"]; runs = [r for r in runs if r not in aside]; plan = doc.get("plan") or []; levels = {(p["author"], p["level"]) for p in plan} | {(r["author"], r["level"]) for r in runs if r["level"]}
    of = lambda r: r["level"] or next((l for a, l in sorted(levels) if a == r["author"]), None)      # a stopped session's level is not on disk
    rec = {r["folder"]: record(r) for r in runs if r["status"] in SCORED}; rows, faults, each = [], [], []
    good = lambda r: r["status"] in SCORED and r["painting"] and not r["failure"] and r["status"] != "disqualified"
    for a, l in sorted(levels, key=lambda k: (k[1] != "L4", k[1] or "", name(k[0]))):      # L4 is the headline
        mine = [r for r in runs if (r["author"], of(r)) == (a, l)]; ok = [r for r in mine if good(r)]; own = [r for r in mine if WHOSE.get(r["status"]) == "the model's"]; lost = [r for r in mine if WHOSE.get(r["status"]) == "the machine's"]
        now = [r for r in mine if r["status"] == "running"]; left = 0
        for p in plan:
            if (p["author"], p["level"]) == (a, l):
                left += max(0, p["n"] - sum(r["picture"] == p["picture"] and r not in lost for r in mine))
        R = [rec[r["folder"]] for r in ok]; F = [f for r in ok + own for f in rec[r["folder"]]["flags"]]
        rows.append({"model": a, "level": l, "painted": len(ok), "of": sum(p["n"] for p in plan if (p["author"], p["level"]) == (a, l)) or None, "running": len(now), "modelFailed": len(own), "machineFailed": len(lost), "left": left,
                     **{k: mean([x[k] for x in R if x.get(k) is not None]) for k, *_ in DID}, "flags": len(F), "pictures": sorted({r["picture"] for r in ok})})
        for r in mine:
            why = "; ".join(r["reasons"]) or r["failure"]
            if r in own or r in lost or (r in now and why and "image viewer" in why):
                faults.append({"model": a, "level": l, "picture": r["picture"], "whose": WHOSE.get(r["status"], "the machine's"), "why": why, "folder": r["folder"]})
            x = rec.get(r["folder"], {}); each.append({"model": a, "level": l, "picture": r["picture"], "status": r["status"], **{k: x.get(k) for k, *_ in DID}, "looks": x.get("looks", r["looks"]), "flags": x.get("flags", [])})
    order = {p: i for i, p in enumerate(doc["titles"])}; each.sort(key=lambda e: (e["level"] or "", order.get(e["picture"], 99), name(e["model"])))
    brief = lambda r: {"model": r["author"], "level": of(r), "picture": r["picture"], "folder": r["folder"], "why": "; ".join(r["reasons"])}
    return {"rows": rows, "faults": faults, "each": each, "aside": [brief(r) for r in aside], "gpu": [{**brief(r), "gpu": r["gpu"]} for r in runs + aside if r.get("gpu")]}


def build(doc, readings, out, kinds=tuple(KINDS)):
    """report.html and report.json in `out`; returns the lines said on the terminal."""
    said, page, data = [], [], []; doc = {**doc, "runs": [readable(r) for r in doc["runs"]]}
    names = {**doc["names"]}; title = lambda p: re.sub(r" \(.*\)$", "", doc["titles"].get(p, p)); core = set(doc["core"])
    who = lambda m: label(names.get(m, m)); P = progress(doc, who, title); cell = lambda v, f="{}": "" if v is None else esc(f.format(v)); several = len({r["level"] for r in P["rows"]}) > 1; at = lambda r: who(r["model"]) + (f", {r['level']}" if several else "")
    page.append("<h2>What was painted</h2><table><tr><th>Model<th>Painted<th>Painting now<th>Failed, its own fault<th>Lost to the machine<th>Still to paint" + "".join(f"<th>{c[1]}" for c in DID) + "<th>Cheat flags</tr>")
    wide = max([20] + [len(at(r)) for r in P["rows"]]) + 1
    said.append(f"{'':{wide}}{'painted':>9}{'now':>5}{'failed':>8}{'lost':>6}{'to do':>7}{'looks':>7}{'strokes':>9}{'own min':>9}{'waiting':>9}{'cost $':>8}{'flags':>7}")
    for r in P["rows"]:
        page.append(f"<tr><td>{esc(at(r))}<td>{r['painted']}{' of ' + str(r['of']) if r['of'] else ''}<td>{r['running'] or ''}<td>{r['modelFailed'] or ''}<td>{r['machineFailed'] or ''}<td>{r['left'] or ''}" + "".join(f"<td>{cell(r[k], f)}" for k, _, f in DID) + f"<td>{r['flags'] or ('none' if r['painted'] else '')}</tr>")
        n = lambda v, f, w: ("" if v is None else f.format(v)).rjust(w); painted = f"{r['painted']}/{r['of']}" if r["of"] else str(r["painted"])
        said.append(f"{at(r):{wide}}{painted:>9}{r['running']:5}{r['modelFailed']:8}{r['machineFailed']:6}{r['left']:7}{n(r['looks'], '{:.1f}', 7)}{n(r['strokes'], '{:.0f}', 9)}{n(r['minutes'], '{:.0f}', 9)}{n(r['waiting'], '{:.0f}', 9)}{n(r['cost'], '{:.2f}', 8)}{r['flags']:7}")
    page.append("</table><p>The numbers from looks to cost are means of the paintings done" + (", which are not the same pictures for every model yet" if len({tuple(r["pictures"]) for r in P["rows"]}) > 1 else "") + ". Its own time is the model at work; waiting is for its looks to be painted, and for a place among other paintings. Cost is at list prices. A session lost to the machine is painted again and does not count against the model.</p>")
    if P["faults"]:
        page.append("<h3>What failed, and whose failure it was</h3><table><tr><th>Model<th>Picture<th>Whose<th>Why</tr>" + "".join(f"<tr><td>{esc(at(f))}<td>{esc(title(f['picture']))}<td>{f['whose']}<td>{esc((f['why'] or '')[:300])}</tr>" for f in P["faults"]) + "</table>")
        said += [f"  {at(f)}, {title(f['picture'])}: {f['whose']} failure: {(f['why'] or '')[:150]}" for f in P["faults"]]
    if P["aside"]:
        page.append("<h3>Set aside, in no count</h3><p>The machine spoiled these sessions, and their folders were moved out of the way of new ones.</p><ul>" + "".join(f"<li>{esc(at(f))}, {esc(title(f['picture']))}: {esc(f['why'][:300])}" for f in P["aside"]) + "</ul>")
        said.append(f"  set aside, in no count: {len(P['aside'])} sessions the machine spoiled ({', '.join(f'{at(f)} {title(f["picture"]).split(",")[0]}' for f in P['aside'])})")
    if P["gpu"]:
        page.append("<h3>Sessions that met a GPU fault</h3><p>A look or a final that was painted again cost its session only the wait. A session that lost a look does not count.</p><ul>" + "".join(f"<li>{esc(at(f))}, {esc(title(f['picture']))}{' (set aside)' if f['folder'] in {a['folder'] for a in P['aside']} else ''}: {esc(', '.join(f['gpu']))}" for f in P["gpu"]) + "</ul>")
        said += [f"  GPU fault: {at(f)}, {title(f['picture'])}: {', '.join(f['gpu'])}" for f in P["gpu"]]
    raised = [(e, f) for e in P["each"] for f in e["flags"]]
    if raised:
        page.append("<h3>Cheat flags</h3><p>A flag asks for a look by hand. Only a disqualification takes a painting out.</p><ul>" + "".join(f"<li>{esc(at(e))}, {esc(title(e['picture']))}: {esc(f[:300])}" for e, f in raised) + "</ul>")
    page.append("<details><summary>Every session</summary><table><tr><th>Picture<th>Model<th>State" + "".join(f"<th>{c[1]}" for c in DID) + "</tr>" + "".join(f"<tr><td>{esc(title(e['picture']))}<td>{esc(at(e))}<td>{ {'clean': 'painted', 'budget stop': 'painted, stopped at its limit', 'running': 'painting now', 'stopped': 'lost'}.get(e['status'], e['status']) }" + "".join(f"<td>{cell(e[k], f if k != 'looks' else '{:.0f}')}" for k, _, f in DID) + "</tr>" for e in P["each"]) + "</table></details>")
    if not tables(doc):
        page.append("<h2>Scores</h2><p>No painting is finished yet.</p>")
    for t in tables(doc):
        E = entrants(t); auto = f"Auto {t['release'] or ''}".strip(); nm = lambda m: auto if m == "auto" else label(names.get(m, m)); pics = sorted({e["picture"] for e in E}, key=lambda p: (p not in core, title(p)))
        models = sorted({e["model"] for e in E} - {"auto"}); rec = {i: record(e["run"]) for i, e in enumerate(E) if e["model"] != "auto"}
        seen = [i for i, e in enumerate(E) if e["sha"] and e["run"].get("original") and os.path.exists(e["run"]["original"])]
        with concurrent.futures.ThreadPoolExecutor(4) as ex:
            for i, v in zip(seen, ex.map(lambda i: values(E[i]["run"]["painting"], E[i]["run"]["original"]), seen)):
                rec.setdefault(i, {}).update(v)
        which = "the core five" if set(pics) == core else f"{len(pics)} picture{'s' if len(pics) > 1 else ''}"
        head = f"Painter {t['release'] or ''} ({' and '.join(t['painters'])}), {t['level']}, {which}" + (", other studies or painter" if t["otherStudies"] else "")
        page.append(f"<h2>{esc(head)}</h2>" + ("<p>Two builds of the painter are read as one here. Paintings meet only on their own picture, and each picture has one build.</p>" if len(t["painters"]) > 1 else "")); said.append(head); keep = {**{k: t[k] for k in ("painter", "brief", "level", "release", "otherStudies")}, "tables": {}}; order, best = models + ["auto"], None
        gone = [e for e in E if not e["sha"]]
        for kind in kinds:
            C = counts(E, readings, kind); word, what = KINDS[kind]
            if not C:
                page.append(f"<h3>{what}</h3><p>Not judged yet: no reading of these paintings is on disk.</p><table><tr><th>Rank<th>Model<th>{word.capitalize()}<th>On these pictures<th>On any pictures like them<th>Paintings</tr>" + "".join(f"<tr><td><td>{esc(nm(m))}<td><td><td><td>{sum(e['model'] == m and bool(e['sha']) for e in E)}, not judged</tr>" for m in models + (["auto"] if t["autos"] else [])) + "</table>")
                said.append(f"  {word}: not judged yet"); continue
            sp = spreads(kind); rows, chance = table_of([(e["model"], e["picture"], e["model"] != "auto") for e in E], C, sp); S = shares(E, C); met = {i for r in C for i in r[:2]}
            if best is None:
                order, best = [r["model"] for r in rows] + [m for m in order if m not in {r["model"] for r in rows}], (kind, C, S, rows)
            zero = f"{auto} is 1000" if any(e["model"] == "auto" for i, e in enumerate(E) if i in met) else "the average of the models is 1000"
            page.append(f"<h3>{what}</h3><p>{esc(zero)}. {len(S) // 2} pairs, {sum(int(r[5]) for r in C)} readings by {len({r[2] for r in C})} judges. Ranges hold the truth 95 times in 100. Models that share a rank cannot be told apart (the better one is ahead with less than 95% chance).</p>"
                        f"<table><tr><th>Rank<th>Model<th>{word.capitalize()}<th>On these pictures<th>On any pictures like them<th>Ahead of the next<th>Paintings</tr>")
            for a, r in enumerate(rows):
                nxt = f"{int(chance[r['model'], rows[a + 1]['model']] * 100)}%" if a + 1 < len(rows) else ""; mine = [i for i, e in enumerate(E) if e["model"] == r["model"]]; n = [len([i for i in mine if i in met and E[i]["sha"]]), sum(not E[i]["sha"] for i in mine), sum(bool(E[i]["sha"]) and i not in met for i in mine)]
                span = lambda v: "" if v[0] == v[1] else f"{v[0]} to {v[1]}"
                page.append(f"<tr><td>{r['rank']}<td>{esc(nm(r['model']))}<td><b>{r['score']}</b><td>{span(r['these'])}<td>{span(r['like'])}<td>{nxt}<td>{n[0]}{f', {n[1]} not handed in' if n[1] else ''}{f', {n[2]} not judged' if n[2] else ''}</tr>")
                said.append(f"  {word:8}{r['rank']:3}  {nm(r['model']):28}{r['score']:6}  {span(r['these']):16} any like them {span(r['like']):16} {nxt}")
            page.append("</table>"); keep["tables"][word] = {"rows": rows, "chance": {f"{a} > {b}": round(v, 3) for (a, b), v in chance.items()}, "readings": sum(int(r[5]) for r in C), "pairs": len(S) // 2}

        # what told them apart
        page.append("<h3>What told them apart</h3>"); S = best[2] if best else {}
        won = lambda i: mean([v for (a, _), v in S.items() if a == i])
        if best:
            kind, C, S, rows = best; text_ = []; whys = collections.defaultdict(list); at = {e["sha"]: i for i, e in enumerate(E) if e["sha"]}
            for (k, a, b), rs in readings.items():
                if k == kind and a in at and b in at:
                    for r in rs:
                        whys[at[a], at[b]].append((r["win"], r["why"], r["first"])); whys[at[b], at[a]].append((1 - r["win"], r["why"], not r["first"]))
            for a, b in zip(rows, rows[1:]):
                duel = sorted(((v, i, j) for (i, j), v in S.items() if E[i]["model"] == a["model"] and E[j]["model"] == b["model"] and E[i]["sha"] and E[j]["sha"]), reverse=True)
                if not duel:
                    text_.append(f"<li>{esc(nm(a['model']))} and {esc(nm(b['model']))} did not meet."); continue
                v, i, j = duel[0]; why, first = next(((w, o) for x, w, o in whys[i, j] if x == 1 and w), ("", True)); A, B = (a, b) if first else (b, a); up = sum(x > .5 for x, *_ in duel); back = duel[-1]      # the judge calls the one it sees first A
                text_.append(f"<li>{esc(nm(a['model']))} against {esc(nm(b['model']))}: ahead on {up} of {len(duel)}" + ("; its place comes from the other pairs" if not up else f". Clearest on {esc(title(E[i]['picture']))} ({v * 100:.0f}% of the readings)") + (f". A judge, A being {esc(nm(A['model']))} and B {esc(nm(B['model']))}: \"{esc(why[:300])}\"" if why and v > .5 else ".") + (f" It lost {esc(title(E[back[1]]['picture']))} ({back[0] * 100:.0f}%)." if up and back[0] < .5 else ""))
            judged = [r["model"] for r in rows]
            page.append(f"<ul>{''.join(text_)}</ul><p>Share of its readings each won, by picture. The last column is how far apart the picture put them.</p><table><tr><th>Picture{''.join(f'<th>{esc(nm(m))}' for m in judged)}<th>Spread</tr>")
            for p in pics:
                v = [mean([x for x in (won(i) for i, e in enumerate(E) if e["picture"] == p and e["model"] == m) if x is not None]) for m in judged]; have = [x for x in v if x is not None]
                if have:
                    page.append(f"<tr><td>{esc(title(p))}{''.join('<td>' + ('' if x is None else f'{x * 100:.0f}%') for x in v)}<td>{(max(have) - min(have)) * 100:.0f}</tr>")
            page.append("</table>")
        cols = (("drew", "Drew lines", "{:.0%}"), ("wrong", "Forms off the study at its last whole look", "{:.0%}"), ("mended", "Of those, put right by the next look", "{:.0%}"), ("light", "Lighter than the original, L*", "{:+.1f}"), ("colour", "Colour off", "{:.1f}"))
        page.append(f"<p>Means over its paintings. The last two are measured against the original in broad shapes; the judges hardly see lightness.</p><table><tr><th>Model{''.join(f'<th>{c[1]}' for c in cols)}</tr>"); keep["records"] = {}
        for m in order:
            row = {c: mean([rec[i][c] for i, e in enumerate(E) if e["model"] == m and rec.get(i, {}).get(c) is not None]) for c, *_ in cols}; keep["records"][m] = row
            page.append(f"<tr><td>{esc(nm(m))}{''.join('<td>' + ('' if row[c] is None else f.format(row[c])) for c, _, f in cols)}</tr>")
        page.append("</table>")
        where = collections.defaultdict(set)
        for e in E:
            if e["run"].get("machine") and e["model"] != "auto":
                where[e["picture"]].add(e["run"]["machine"])
        for w in sorted({m for v in where.values() for m in v}) if len({m for v in where.values() for m in v}) > 1 else []:
            page.append(f"<p>Painted on {'this Mac' if w == 'here' else esc(w)}: {esc(', '.join(title(p) + (' (in part)' if len(v) > 1 else '') for p, v in where.items() if w in v))}.</p>")
        if gone:
            page.append("<p>Handed in nothing that could be painted, and lost every reading: " + "; ".join(f"{esc(nm(e['model']))}, {esc(title(e['picture']))} ({esc((e['run']['failure'] or e['run']['status'])[:160])})" for e in gone) + ".</p>")

        page.append("<h3>Side by side</h3>"); index = {id(e): i for i, e in enumerate(E)}
        for p in pics:
            f = sheet(out, p, E, lambda e: nm(e["model"]), lambda e: won(index[id(e)]) if best else None)
            if f:
                page.append(f"<h4>{esc(title(p))}</h4><a href='{f}'><img loading='lazy' src='{f}' alt='{esc(title(p))}: the original and each painting'></a>")
        data.append(keep)
    if doc.get("left"):
        page.append("<h2>Not painted</h2><ul>" + "".join(f"<li>{esc(x['name'])}: {esc(str(x['why'])[:240])}" for x in doc["left"]) + "</ul>"); said.append(f"not painted: {len(doc['left'])}")
    many = f"<p>{len(data)} tables: these paintings were made by different painters, briefs or levels, and are not compared with one another.</p>" if len(data) > 1 else ""
    style = "body{font:16px/1.5 -apple-system,sans-serif;max-width:1180px;margin:2em auto;padding:0 1em;color:#222;background:#fff}table{border-collapse:collapse;margin:1em 0;font-variant-numeric:tabular-nums}td,th{padding:.3em .8em;text-align:left;border-bottom:1px solid #ddd;vertical-align:top}th{font-weight:600}img{max-width:100%}h4{margin-bottom:.3em}div{overflow-x:auto}"
    with open(f"{out}/report.html", "w") as f:
        body = "".join(page).replace("<table>", "<div><table>").replace("</table>", "</table></div>")
        f.write(f"<!doctype html><html lang='en'><meta charset='utf-8'><meta name='viewport' content='width=device-width'><title>Model test</title><style>{style}</style><h1>Model test</h1><p>{esc(doc['made'][:16].replace('T', ' '))} UTC.</p>{many}{body}</html>\n")
    with open(f"{out}/report.json", "w") as f:
        json.dump({"made": doc["made"], "painted": P, "tables": data, "left": doc.get("left", [])}, f, indent=1)
    return said


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("runs"); ap.add_argument("--out", required=True); ap.add_argument("--readings", default="")
    ap.add_argument("--judge", action="store_true"); ap.add_argument("--panel", default="quality3"); ap.add_argument("--dry", action="store_true")
    ap.add_argument("--kinds", default="single"); ap.add_argument("--refs", default="auto,opus56-m,neon-m")
    a = ap.parse_args(); os.makedirs(a.out, exist_ok=True)
    with open(a.runs) as f:
        doc = json.load(f)
    dirs = [d for d in dict.fromkeys(a.readings.split(",")) if d]; R = load_readings(dirs)
    if a.judge or a.dry:
        for t in tables(doc):
            args = (f"{a.out}/readings", a.panel, a.dry, a.kinds.split(","), set(a.refs.split(",")))
            judge(t, R, *args); R = load_readings(dirs)
            if len({r["author"] for r in t["runs"]}) > 6 and not a.dry:      # then the ones the references put within 200 points
                E = entrants(t); C = counts(E, R, "single")
                rows = {r["model"]: r["score"] for r in table_of([(e["model"], e["picture"], e["model"] != "auto") for e in E], C, spreads("single"))[0]} if C else {}
                judge(t, R, *args, close=lambda x, y: abs(rows.get(x, 1000) - rows.get(y, 1000)) <= 200); R = load_readings(dirs)
    print("\n".join(build(doc, R, a.out))); print(f"{a.out}/report.html")


if __name__ == "__main__":
    main()
