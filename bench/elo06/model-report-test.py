import contextlib, importlib.util, io, json, os, sys, tempfile, unittest
from unittest import mock
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, HERE)
import model_report as M  # noqa: E402

SP = M.spreads("single")


def made_up(rng, truth, pictures, tries, s, judges=3, lean=170):
    """A test whose truth is known: (paintings, readings, each model's strength on these pictures). Every painting meets every other of its picture."""
    fit = {(m, p): rng.normal(0, s["picture"]) for m in truth for p in range(pictures)}; P, th = [], []
    for m in truth:
        for p in range(pictures):
            for _ in range(1 if m == "auto" else tries):
                P.append((m, p, m != "auto")); th.append(truth[m] + fit[m, p] + (rng.normal(0, s["session"]) if m != "auto" else 0))
    taste, R = rng.normal(0, s["taste"], (len(P), judges)), []
    for i in range(len(P)):
        for j in range(i):
            if P[i][1] == P[j][1] and P[i][0] != P[j][0]:
                noise = rng.normal(0, s["pair"])
                R += [(i, j, g, o, rng.binomial(2, M.gap.win(th[i] - th[j] + taste[i, g] - taste[j, g] + noise + o * lean)), 2) for g in range(judges) for o in (1, -1)]
    return P, R, {m: truth[m] + np.mean([fit[m, p] for p in range(pictures)]) for m in truth}


class Statistics(unittest.TestCase):
    def test_ranges_hold_the_truth(self):
        # 40 made-up quick tests of three models and Auto; more were run by hand (work/062/jobs/model-RESULT.md)
        rng = np.random.default_rng(4); held = {"these": [], "like": []}; sure = []
        truth = {"auto": 0.0, "a": -200.0, "b": 100.0, "c": 400.0}
        for _ in range(40):
            P, R, here = made_up(rng, truth, 5, 1, SP["draws"][rng.integers(10)]); g = M.strengths(P, R, SP, draws=60); m = g["models"]; z = m.index("auto")
            for k, t in (("these", here), ("like", truth)):
                d = g[k] - g[k][:, [z]]; lo, hi = np.quantile(d, (.025, .975), axis=0); held[k] += [lo[i] <= t[q] - t["auto"] <= hi[i] for i, q in enumerate(m) if q != "auto"]
            for i in range(len(m)):
                for j in range(i):
                    c = (g["these"][:, i] > g["these"][:, j]).mean()
                    if max(c, 1 - c) >= M.SURE:
                        sure.append((c > .5) == (here[m[i]] > here[m[j]]))
        for k, v in held.items():
            self.assertGreater(np.mean(v), .9, k)
        self.assertGreater(len(sure), 60); self.assertGreater(np.mean(sure), .95)

    def test_a_large_gap_is_not_pulled_toward_nothing(self):
        # taking the single likeliest strengths read a gap of 800 as about 700
        rng = np.random.default_rng(8); got, true = [], []
        for _ in range(12):
            P, R, here = made_up(rng, {"auto": 0.0, "a": 800.0, "b": 400.0}, 10, 2, SP["median"]); g = M.strengths(P, R, SP, draws=200, every_spread=False); m = g["models"]
            got.append((g["these"][:, m.index("a")] - g["these"][:, m.index("auto")]).mean()); true.append(here["a"] - here["auto"])
        self.assertAlmostEqual(np.mean(got) / np.mean(true), 1, delta=.05)

    def test_more_pictures_narrow_the_range_for_any_picture(self):
        w = lambda pictures: (lambda r: r["like"][1] - r["like"][0])(next(r for r in M.table_of(*made_up(np.random.default_rng(1), {"auto": 0.0, "a": 200.0}, pictures, 1, SP["median"])[:2], SP)[0] if r["model"] == "a"))
        self.assertGreater(w(5), 1.3 * w(15))

    def test_ranks_are_shared_until_a_gap_is_sure(self):
        # x and y win half against each other and all against z; Auto is 1000 with no range
        P = [(m, p, m != "auto") for m in ("x", "y", "z", "auto") for p in range(5)]; at = lambda m, p: "x y z auto".split().index(m) * 5 + p; R = []
        for p in range(5):
            for a, b, w in (("x", "y", 1), ("x", "z", 2), ("y", "z", 2), ("x", "auto", 2), ("y", "auto", 2), ("z", "auto", 0)):
                R += [(at(a, p), at(b, p), j, o, w, 2) for j in range(3) for o in (1, -1)]
        rows, chance = M.table_of(P, R, SP); by = {r["model"]: r for r in rows}
        self.assertEqual([by[m]["rank"] for m in ("x", "y", "auto", "z")], [1, 1, 3, 4]); self.assertEqual((by["auto"]["score"], by["auto"]["these"]), (1000, (1000, 1000)))
        self.assertGreater(chance["x", "z"], .99); self.assertAlmostEqual(chance["x", "y"], .5, delta=.05)
        rows, _ = M.table_of(P + [("unread", 0, True)], R, SP); self.assertNotIn("unread", [r["model"] for r in rows])


class Disk(unittest.TestCase):
    def run_row(self, **k):
        return {"folder": f"/r/{k}", "author": "a", "picture": "cat", "level": "L4", "started": "1", "status": "clean", "failure": None, "painting": None, "painter": "p1", "brief": "b1", "release": "0.6.2", "studies": "s1", "machine": "here", "original": None, **k}

    def test_versions_are_never_in_one_table(self):
        rows = [self.run_row(author="a"), self.run_row(author="b"), self.run_row(author="c", painter="p2"), self.run_row(author="d", brief="b2"), self.run_row(author="e", level="L2"), self.run_row(author="f", studies="s2"), self.run_row(author="g", status="machine failure"),
                self.run_row(author="auto", level="Auto", painting="/x"), self.run_row(author="auto", level="Auto", painting="/y", painter="p2")]
        got = [("".join(r["author"] for r in t["runs"]), {p: a["painting"] for p, a in t["autos"].items()}) for t in M.tables({"runs": rows})]
        self.assertEqual(sorted(got, key=str), sorted([("ab", {"cat": "/x"}), ("c", {"cat": "/y"}), ("d", {"cat": "/x"}), ("e", {"cat": "/x"}), ("f", {})], key=str))

    def test_two_painters_read_as_one_stay_apart_within_a_picture(self):
        rows = [self.run_row(author="a"), self.run_row(author="b"), self.run_row(author="a", picture="dog", painter="p2"), self.run_row(author="b", picture="cat", painter="p2"), self.run_row(author="c", picture="dog", painter="p3"),
                self.run_row(author="auto", level="Auto", painting="/x"), self.run_row(author="auto", level="Auto", painting="/y", painter="p2", picture="dog")]
        self.assertEqual(len(M.tables({"runs": rows})), 3); t = M.tables({"runs": rows, "same": ["p1", "p2"]})
        self.assertEqual([sorted(r["author"] + r["picture"] for r in x["runs"]) for x in t], [["acat", "adog", "bcat"], ["bcat"], ["cdog"]])
        self.assertEqual((t[0]["painters"], {p: a["painting"] for p, a in t[0]["autos"].items()}), (["p1", "p2"], {"cat": "/x", "dog": "/y"}))

    def test_what_was_painted(self):
        plan = [{"author": a, "picture": p, "level": "L4", "n": 1} for a in ("a", "b") for p in ("cat", "dog", "cow")]
        with tempfile.TemporaryDirectory() as d:
            def row(name, session, results=None, **k):
                os.makedirs(f"{d}/{name}")
                with open(f"{d}/{name}/run.json", "w") as f:
                    json.dump({"author": {"cli": "claude", "costUSD": 1.0, "session": session}, "results": results}, f)
                return {**self.run_row(**k), "folder": f"{d}/{name}", "reasons": k.get("reasons", []), "looks": 0}
            s = lambda own, wait, looks, **k: {"ownMinutes": own, "waitMinutes": wait, "looks": [{"look": i} for i in range(looks)], **k}; res = lambda n, risk="low": {"plan": {"strokes": n}, "cheatRisk": {"level": risk, "flags": ["copy"]}}
            blind = {"reasons": ["its own image viewer was refused 1 of its pictures"], "status": "machine failure"}
            rows = [row("1", s(10, 20, 2), res(100), author="a", picture="cat", painting="/x"), row("2", s(20, 40, 4, cheat={"flagged": True, "reason": "a script names a picture"}), res(300, "high"), author="a", picture="dog", painting="/x"),
                    row("3", s(5, 5, 0), None, author="b", picture="cat", status="model failure", failure="nothing handed in"), row("4", s(99, 99, 9), res(999), author="b", picture="dog", painting="/x", **blind),
                    {**self.run_row(author="b", picture="dog", level=None, status="running"), "reasons": [], "looks": 3}, {**self.run_row(author="b", picture="cow", level=None, status="stopped"), "reasons": ["stopped before"], "looks": 1}]
            P = M.progress({"runs": rows, "plan": plan, "titles": {}}, str, str); a, b = P["rows"]
        self.assertEqual([a[k] for k in ("painted", "of", "running", "modelFailed", "machineFailed", "left", "looks", "strokes", "minutes", "waiting", "flags")], [2, 3, 0, 0, 0, 1, 3, 200, 15, 30, 2])
        self.assertEqual([b[k] for k in ("painted", "of", "running", "modelFailed", "machineFailed", "left", "looks")], [0, 3, 1, 1, 2, 1, None], "a session lost to the machine is still to paint, and in no mean")
        self.assertEqual([(f["picture"], f["whose"]) for f in P["faults"]], [("cat", "the model's"), ("dog", "the machine's"), ("cow", "the machine's")])

    def test_readings_count_by_the_paintings_files_and_a_missing_painting_loses(self):
        with tempfile.TemporaryDirectory() as d:
            files = {}
            for n in ("a", "b", "auto"):
                files[n] = f"{d}/{n}.png"
                with open(files[n], "w") as f:
                    f.write(n)
            sha = {n: M.sha_file(f) for n, f in files.items()}; os.makedirs(f"{d}/cache/single")
            for k, (x, y) in {"1": ("a", "b"), "2": ("b", "a"), "3": ("a", "elsewhere")}.items():      # the same pair kept either way round
                with open(f"{d}/cache/single/{k}.json", "w") as f:
                    json.dump({"key": k, "keyOf": {"paintings": [sha[x], sha.get(y, "0")]}, "readings": [{"judge": "j", "aShownFirst": x == "a", "win": "A" if x == "a" else "B", "why": "w"}] * 2}, f)
            rows = [self.run_row(author="a", painting=files["a"]), self.run_row(author="b", painting=files["b"]), self.run_row(author="c", failure="nothing handed in", status="model failure"), self.run_row(author="auto", painting=files["auto"], level="Auto")]
            t = M.tables({"runs": rows})[0]; E = M.entrants(t); C = M.counts(E, M.load_readings([d, d]), "single"); S = M.shares(E, C); i = {e["model"]: k for k, e in enumerate(E)}
            # a was seen first and won in all four; each kept reading counts once, though its folder is named twice
            self.assertEqual([(o, w, n) if x == i["a"] else (-o, n - w, n) for x, y, _, o, w, n in C if {x, y} == {i["a"], i["b"]}], [(1, 4, 4)])
            self.assertEqual(S[i["a"], i["b"]], 1.0); self.assertEqual(S[i["c"], i["a"]], 0.0); self.assertEqual(S[i["auto"], i["c"]], 1.0)

    def test_forms_called_wrong_are_counted_on_whole_looks_and_by_place_when_they_share_a_name(self):
        with tempfile.TemporaryDirectory() as d:
            line = lambda name, bad: f"{name} (arch) | study: mean L* 54, darks L* 45 | DRIED SHEET: mean L* 45 | " + ("!! TOO DARK: by 9" if bad else "close to the study")
            looks = [([("arch", 1), ("arch", 1), ("sky", 1), ("wall", 0)], {}), ([("arch", 0), ("arch", 1), ("sky", 1), ("wall", 0)], {}), ([("arch", 1), ("arch", 1), ("sky", 1), ("wall", 1)], {"region": {"box": [0, 0, 1, 1]}}), ([("arch", 1)] * 4, {"until": 2})]
            for i, (forms, _) in enumerate(looks, 1):
                os.makedirs(f"{d}/author/looks/{i}")
                with open(f"{d}/author/looks/{i}/numbers.txt", "w") as f:
                    f.write("THE PLAN IN NUMBERS\n" + "\n".join(line(*x) for x in forms) + "\n")
            with open(f"{d}/run.json", "w") as f:
                json.dump({"author": {"cli": "claude", "session": {"looks": [{"look": i, "ask": a} for i, (_, a) in enumerate(looks, 1)]}}}, f)
            x = M.record({"folder": d}); self.assertEqual((x["looks"], x["wrong"]), (4, .5)); self.assertAlmostEqual(x["mended"], 1 / 3)

    def test_what_the_machine_lost_is_no_defeat_and_no_crash(self):
        from PIL import Image
        with tempfile.TemporaryDirectory() as d:
            rows = []
            def row(name, picture="whole", **k):
                os.makedirs(f"{d}/{name}"); p = f"{d}/{name}/painting.png"
                if picture == "whole":
                    Image.effect_noise((60, 40), 50).convert("RGB").save(p)
                elif picture == "cut":
                    Image.effect_noise((60, 40), 50).convert("RGB").save(p); os.truncate(p, 900)
                with open(f"{d}/{name}/run.json", "w") as f:
                    json.dump({"author": {"cli": "claude", "session": {"looks": []}}, "results": {}}, f)
                rows.append({**self.run_row(author=name, painting=p if picture else None, **k), "folder": f"{d}/{name}", "reasons": k.get("reasons", []), "looks": 0}); rows[-1].pop("original")
            row("a"); row("b"); row("cut", "cut"); row("lost", None); row("own", None, status="model failure", failure="nothing handed in"); row("auto", level="Auto")
            row("aside", None, status="stopped", setAside=True, reasons=["1 look lost on the machine"], gpu=["look 4 lost"]); rows[0]["gpu"] = ["look 6 painted again"]
            names = {n: n for n in ("a", "b", "cut", "lost", "own", "aside")}; doc = {"made": "2026-12-23T00:00", "names": names, "titles": {"cat": "Cat"}, "core": ["cat"], "plan": [], "runs": rows}
            sha = {n: M.sha_file(f"{d}/{n}/painting.png") for n in ("a", "b", "auto")}; os.makedirs(f"{d}/r/cache/single")
            for i, (x, y) in enumerate((("a", "b"), ("a", "auto"), ("b", "auto"))):
                with open(f"{d}/r/cache/single/{i}.json", "w") as f:
                    json.dump({"keyOf": {"paintings": [sha[x], sha[y]]}, "readings": [{"judge": j, "aShownFirst": o, "win": w} for j in "jk" for o in (True, False) for w in ("A", "error", None)]}, f)
            with open(f"{d}/r/cache/single/half.json", "w") as f:
                f.write('{"key": "x", "keyO')
            said = "\n".join(M.build(doc, M.load_readings([f"{d}/r"]), d))
            with open(f"{d}/report.json") as f:
                got = json.load(f)
        ranked = [r["model"] for r in got["tables"][0]["tables"]["quality"]["rows"]]
        self.assertEqual((ranked[0], ranked[-1], sorted(ranked)), ("a", "own", ["a", "auto", "b", "own"]), "the model's failure loses; a lost or broken file is not read as one")
        rows = {r["model"]: r for r in got["painted"]["rows"]}; self.assertEqual((rows["cut"]["machineFailed"], rows["own"]["modelFailed"]), (1, 1)); self.assertNotIn("aside", rows)
        self.assertRegex(said, r"set aside, in no count: 1 sessions"); self.assertIn("GPU fault: a, Cat: look 6 painted again", said); self.assertIn("GPU fault: aside, Cat: look 4 lost", said)

    def test_the_page_with_and_without_readings(self):
        from PIL import Image
        with tempfile.TemporaryDirectory() as d:
            rows = []
            for i, a in enumerate(("a", "b", "auto")):
                os.makedirs(f"{d}/{a}"); Image.new("RGB", (60, 40), (80 * i, 90, 120)).save(f"{d}/{a}/painting.png")
                with open(f"{d}/{a}/run.json", "w") as f:
                    json.dump({"author": {"cli": "claude", "costUSD": 1.0, "session": {"ownMinutes": 5, "waitMinutes": 9, "looks": []}}, "results": {}}, f)
                rows.append({**self.run_row(author=a, painting=f"{d}/{a}/painting.png", level="Auto" if a == "auto" else "L4"), "folder": f"{d}/{a}", "reasons": [], "original": f"{d}/auto/painting.png", "looks": 0})
            doc = {"made": "2026-12-23T00:00", "names": {"a": "Model A", "b": "Model B"}, "titles": {"cat": "Cat"}, "core": ["cat"], "plan": [], "runs": rows}
            said = "\n".join(M.build(doc, {}, d)); self.assertIn("quality: not judged yet", said); self.assertIn("process: not judged yet", said)
            with open(f"{d}/report.html") as f:
                self.assertEqual(f.read().count("On any pictures like them"), 2, "a place for quality and one for process")
            sha = {a: M.sha_file(f"{d}/{a}/painting.png") for a in ("a", "b", "auto")}; R = {}
            for x, y in (("a", "b"), ("a", "auto"), ("b", "auto")):
                R["single", *sorted((sha[x], sha[y]))] = [{"judge": j, "first": f, "win": 1.0 if sha[x] < sha[y] else 0.0, "why": "A holds its values"} for j in ("j", "k") for f in (True, False)]
            said = "\n".join(M.build(doc, R, d)); self.assertRegex(said, r"quality +1 +Model A +\d+ +\d+ to \d+ +any like them \d+ to \d+"); self.assertIn("process: not judged yet", said)
            with open(f"{d}/report.html") as f:
                self.assertIn("ahead on 1 of 1. Clearest on Cat (100% of the readings). A judge, A being", f.read())

    def test_judging_without_a_key_stops_and_says_which(self):
        with tempfile.TemporaryDirectory() as d:
            for n in ("a", "auto"):
                with open(f"{d}/{n}.png", "w") as f:
                    f.write(n)
            table = M.tables({"runs": [self.run_row(author="a", painting=f"{d}/a.png"), self.run_row(author="auto", painting=f"{d}/auto.png", level="Auto")]})[0]
            env = {k: v for k, v in os.environ.items() if k not in ("OPENROUTER_API_KEY", "JUDGE_ROUTE")}
            with mock.patch.dict(os.environ, env, clear=True), mock.patch.object(M.subprocess, "run", side_effect=AssertionError("another program was asked for the key")), contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(M.judge(table, {}, d, "finish3", True, ("single",), {"auto"}), 0, "a dry run needs no key")
                with self.assertRaisesRegex(SystemExit, "export OPENROUTER_API_KEY"):
                    M.judge(table, {}, d, "finish3", False, ("single",), {"auto"})

    def test_pairs(self):
        E = [{"model": m, "picture": p, "try": t, "sha": f"{m}{p}{t}"} for m in "abcdefg" for p in (1, 2) for t in (1, 2)] + [{"model": "auto", "picture": p, "try": 1, "sha": f"auto{p}"} for p in (1, 2)]
        few = [e for e in E if e["model"] in ("a", "b", "auto")]
        self.assertEqual(len(M.wanted(few, {"auto"})), 2 * (2 * 2 + 2))                      # each painting meets Auto, and try meets try
        self.assertEqual(len(M.wanted(E, {"auto", "a"})), 2 * (14 + 12), "seven models meet the references only: all meet Auto, the others meet a's first")
        self.assertEqual(len(M.wanted(E, {"auto"}, close=lambda x, y: {x, y} == {"b", "c"})), 2 * (14 + 2))


if __name__ == "__main__":
    unittest.main()
