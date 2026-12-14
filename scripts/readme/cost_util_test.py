#!/usr/bin/env python3
"""Tests of cost_util (standard library only): python3 scripts/readme/cost_util_test.py

The transcripts here are written in each command-line tool's own log format, small enough to price by hand. The
last test reads the real 0.6 runs when they are on this machine and is skipped when they are not.
"""
import json, os, sys, tempfile, unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import cost_util as C  # noqa: E402

WAIT, WORK = "./unpaint wait", "python3 gen.py && ./unpaint look"


def run_dir(root, name, cli, model, transcript, author_id="m"):
    d = Path(root, name)
    (d / "author").mkdir(parents=True)
    (d / "usage.json").write_text(json.dumps({"author": {"cli": cli, "id": author_id}, "model": model}))
    if transcript is not None:
        (d / "author" / "S.out.txt").write_text("\n".join(json.dumps(x) for x in transcript) + "\n")
    return d


class WaitPoll(unittest.TestCase):
    def test_a_command_that_only_waits_is_a_wait_poll_however_it_is_written(self):
        for c in (WAIT, "/bin/zsh -lc './unpaint wait'", "./unpaint wait 2>&1 | tail -3; ls looks/*", "sleep 30; ./unpaint wait", "./unpaint wait; ./unpaint status",
                  'for i in $(seq 1 40); do r=$(./unpaint wait 2>&1); echo "$r" | grep -q "still working" || break; done; echo "$r" | cut -c1-600',
                  'while answer=$(./unpaint wait); do case "$answer" in "still working"*) continue ;; *) echo "$answer"; break ;; esac; done',
                  "for i in 1 2 3; do ./unpaint wait > /tmp/w.out; cat /tmp/w.out; done", "./unpaint wait > out.txt 2>&1; cat out.txt"):
            self.assertTrue(C.is_wait_poll(c), c)

    def test_a_command_that_does_work_is_not_a_wait_poll_even_when_it_waits_too(self):
        for c in ("./unpaint look; ./unpaint wait", "r=$(./unpaint look); for i in 1 2; do r=$(./unpaint wait); done", WORK + "; ./unpaint wait", "./unpaint wait && ./unpaint final",
                  "echo '{}' > choice.json; ./unpaint wait", "cat > seen.md <<'E'\nx\nE\n./unpaint wait", "./unpaint status", "ls looks", "echo still working", "./unpaint waiting", "", None):
            self.assertFalse(C.is_wait_poll(c), c)


class Costs(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)

    def test_agy_wait_turns_are_priced_from_their_own_usage(self):
        step = lambda i, **x: {"event": "step_update", "step_update": {"step_index": i, **x}}
        resp = lambda i, fresh, cached, out, think: step(i, step_type="agent_response", state="DONE", usage={"input_tokens": fresh, "cache_read_tokens": cached, "output_tokens": out, "thinking_tokens": think, "total_tokens": fresh + out})
        tool = lambda i, state, cmd=None, name="run_command": step(i, step_type="tool", state=state, tool_name=name, tool_info={"name": name, "parameters": {"CommandLine": cmd} if cmd else {"Path": "/x"}})
        still = "still working. Run: ./unpaint wait\n" * 40   # forty lines of "still working" in ONE tool result
        t = [{"event": "init"}, resp(1, 1000, 0, 100, 10), tool(2, "ACTIVE", WORK), tool(2, "DONE", WORK),
             resp(3, 200, 1000, 20, 0), tool(4, "ACTIVE", WAIT), {**tool(4, "DONE", WAIT), "output": still},
             resp(5, 50, 1200, 10, 5), tool(6, "ACTIVE", WAIT), tool(6, "DONE", WAIT), tool(7, "ACTIVE", None, "read_file"), tool(7, "DONE", None, "read_file"),
             resp(8, 50, 1250, 30, 0), {"event": "result", "result": {"response": "done"}}]
        pm = {"input": 3.0, "cachedInput": 0.3, "output": 15.0}
        raw = (1300 * 3.0 + 3450 * 0.3 + 175 * 15.0) / 1e6
        d = run_dir(self.tmp.name, "s--neon--L4", "agy", {"costUSD": raw, "costEstimate": {"perMillion": pm}, "tokenSplit": {"freshIn": 1300, "cachedIn": 3450, "out": 160, "thinking": 15}}, t)
        got = C.cost_detail(d)
        wait = (200 * 3.0 + 1000 * 0.3 + 20 * 15.0) / 1e6   # the one turn whose only call polls; turn 5 also read a file
        self.assertEqual((got["method"], got["turns"], got["waitTurns"]), ("exact", 4, 1))
        self.assertAlmostEqual(got["waitCost"], wait, places=9)
        self.assertAlmostEqual(got["waitFree"], raw - wait, places=9)
        self.assertAlmostEqual(C.wait_free_cost(d), raw - wait, places=9)
        self.assertEqual(got["raw"], got["rawRecorded"])

    def test_claude_turns_are_api_messages_and_a_cumulative_cost_is_not_added_up(self):
        def msg(mid, cmds, cw, cr, out=8, name="Bash"):
            u = {"input_tokens": 2, "cache_creation_input_tokens": cw, "cache_read_input_tokens": cr, "output_tokens": out}
            recs = [{"type": "assistant", "message": {"id": mid, "usage": u, "content": [{"type": "thinking", "thinking": ""}]}}]
            return recs + [{"type": "assistant", "message": {"id": mid, "usage": u, "content": [{"type": "tool_use", "name": name, "input": {"command": c} if name == "Bash" else {"file_path": c}}]}} for c in cmds]
        result = lambda cost, cr, out, cum_cr, cum_out: {"type": "result", "session_id": "s1", "total_cost_usd": cost, "usage": {"cache_read_input_tokens": cr, "output_tokens": out},
                                                         "modelUsage": {"claude-opus-5-5": {"cacheReadInputTokens": cum_cr, "outputTokens": cum_out, "costUSD": cost}}}
        t = (msg("m1", [WORK], 1000, 0) + msg("m2", [WAIT], 100, 1000) + msg("m3", [WAIT, WAIT], 50, 1100) + [result(0.5, 2100, 300, 2100, 300)]
             + msg("m4", [WAIT, "/x/looks/1/beside.png"], 20, 1150, name="Read") + msg("m5", [], 10, 1170) + [result(0.8, 2320, 100, 4420, 400)])
        # the harness added the two cumulative reports (0.5 + 0.8); the session cost 0.8
        d = run_dir(self.tmp.name, "s--opus-m--L4", "claude", {"costUSD": 1.3, "costEstimate": None, "tokenSplit": {"freshIn": 1190, "cachedIn": 4420, "out": 400, "cacheWriteIn": 1180}}, t, author_id="claude-opus-5-5")
        got = C.cost_detail(d)
        p_in, p_cw, p_cr, p_out = C.CLAUDE_PRICES["opus"]
        wait = sum((2 * p_in + cw * p_cw + cr * p_cr + 8 * p_out) / 1e6 for cw, cr in ((100, 1000), (50, 1100)))   # m2 and m3 (both calls of m3 wait); m4's are file reads
        self.assertEqual((got["method"], got["turns"], got["waitTurns"]), ("exact", 5, 2))
        self.assertAlmostEqual(got["raw"], 0.8)
        self.assertAlmostEqual(got["rawRecorded"], 1.3)
        self.assertIn("cumulatively 2 times", got["note"])
        self.assertAlmostEqual(got["waitFree"], 0.8 - wait, places=9)
        # a recorded cost that is already the last report (a repaired harness) is left alone
        self.assertAlmostEqual(C.cost_detail(d, raw_cost=0.8)["raw"], 0.8)
        self.assertIsNone(C.cost_detail(d, raw_cost=0.8)["note"])
        # reports that are not cumulative (each holds its own turn only) are a sum, and stay one
        t2 = msg("m1", [WORK], 1000, 0) + [result(0.5, 2100, 300, 2100, 300)] + msg("m2", [WORK], 10, 1170) + [result(0.8, 2320, 100, 2320, 100)]
        d2 = run_dir(self.tmp.name, "t--opus-m--L4", "claude", {"costUSD": 1.3, "tokenSplit": {"freshIn": 1010, "cachedIn": 4420, "out": 400, "cacheWriteIn": 1010}}, t2, author_id="claude-opus-5-5")
        self.assertAlmostEqual(C.cost_detail(d2)["raw"], 1.3)
        self.assertAlmostEqual(C.cost_detail(d2)["waitFree"], 1.3)

    def test_an_unlisted_claude_model_is_priced_by_ratio_to_its_own_reported_cost(self):
        u = lambda cw, cr: {"input_tokens": 0, "cache_creation_input_tokens": cw, "cache_read_input_tokens": cr, "output_tokens": 0}
        t = [{"type": "assistant", "message": {"id": "a", "usage": u(1000, 0), "content": [{"type": "tool_use", "name": "Bash", "input": {"command": WORK}}]}},
             {"type": "assistant", "message": {"id": "b", "usage": u(0, 4000), "content": [{"type": "tool_use", "name": "Bash", "input": {"command": WAIT}}]}}]
        d = run_dir(self.tmp.name, "s--new--L4", "claude", {"costUSD": 2.2, "tokenSplit": {"freshIn": 1000, "cachedIn": 4000, "out": 0, "cacheWriteIn": 1000}}, t, author_id="claude-new-9")
        # units: 1000 x 2 (cache write) + 4000 x 0.05 (cache read) = 2200 for $2.20; the wait turn read 4000 from the cache = 200 units
        self.assertAlmostEqual(C.cost_detail(d)["waitCost"], 0.2, places=9)

    def test_codex_counts_requests_not_still_working_lines_and_bounds_the_requests_it_does_not_log(self):
        cmd = lambda c, out="": {"type": "item.completed", "item": {"type": "command_execution", "command": f"/bin/zsh -lc '{c}'", "aggregated_output": out}}
        msg = {"type": "item.completed", "item": {"type": "agent_message", "text": "done"}}
        pm = {"input": 8.0, "cachedInput": 0.8, "output": 40.0}
        cost = lambda fresh, cached, out: (fresh * 8.0 + cached * 0.8 + out * 40.0) / 1e6
        loop = 'for i in $(seq 1 40); do r=$(./unpaint wait); echo "$r" | grep -q "still working" || break; done'
        # five requests on record (four commands and the last reply), two of them waits; the cache was read 5 x 100k
        t = [{"type": "thread.started"}, cmd(WORK), cmd(WAIT, "still working\n"), cmd(loop, "still working\n" * 40), cmd("ls looks"), msg, {"type": "turn.completed", "usage": {}}]
        split = {"freshIn": 100_000, "cachedIn": 500_000, "out": 25_000}
        raw = cost(100_000, 500_000, 25_000)
        d = run_dir(self.tmp.name, "s--astra-m--L4", "codex", {"costUSD": raw, "costEstimate": {"perMillion": pm}, "tokenSplit": split}, t)
        got = C.cost_detail(d)
        self.assertEqual((got["method"], got["turns"], got["waitTurns"]), ("ratio", 5, 2))
        self.assertAlmostEqual(got["waitCost"], 0.4 * 2 / 5, places=9)
        self.assertAlmostEqual(got["waitFree"], raw - 0.16, places=9)
        # the same transcript with 5M tokens read from the cache: no request can read more than the 125k that ever
        # entered the session, so there were at least 40 requests; the 35 with no record polled a running command
        d = run_dir(self.tmp.name, "t--astra-m--L4", "codex", {"costUSD": cost(100_000, 5_000_000, 25_000), "costEstimate": {"perMillion": pm}, "tokenSplit": {**split, "cachedIn": 5_000_000}}, t)
        got = C.cost_detail(d)
        self.assertEqual((got["turns"], got["waitTurns"]), (40, 37))
        self.assertAlmostEqual(got["waitCost"], 4.0 * 37 / 40, places=9)
        self.assertGreaterEqual(got["waitFree"], cost(100_000, 0, 25_000))   # never under the fresh input and the output

    def test_muse_uses_its_logged_request_count(self):
        resp = {"payload_type": "task.lifecycle.proposed", "payload": {"event": {"kind": "proposed", "task_kind": "model.meta.response"}}}
        tool_task = {"payload_type": "task.lifecycle.proposed", "payload": {"event": {"kind": "proposed", "task_kind": "tool.bash"}}}
        res = lambda c, name="bash": {"payload_type": "tool.result", "payload": {"correlation_facts": {"tool_name": name}, "text": json.dumps({"command": c, "output": "still working\n" * 9})}}
        t = [resp, tool_task, res(WORK), resp, tool_task, res(WAIT), resp, tool_task, res(WAIT), resp, res("x.png", "read_file"), resp,
             {"payload_type": "run.usage", "payload": {"calls": 8}}]   # eight requests made, five with a record here
        raw = (10_000 * 2.0 + 800_000 * 0.2 + 1_000 * 10.0) / 1e6
        d = run_dir(self.tmp.name, "s--wonderfull-m--L4", "muse", {"costUSD": raw, "costEstimate": {"perMillion": {"input": 2.0, "cachedInput": 0.2, "output": 10.0}}, "tokenSplit": {"freshIn": 10_000, "cachedIn": 800_000, "out": 1_000}}, t)
        got = C.cost_detail(d)
        self.assertEqual((got["method"], got["turns"], got["waitTurns"]), ("ratio", 8, 2))
        self.assertAlmostEqual(got["waitFree"], raw - 0.16 * 2 / 8, places=9)

    def test_a_run_with_no_session_transcript_or_no_cost(self):
        d = run_dir(self.tmp.name, "s--sol-m--L2", "codex", {"costUSD": 0.7, "costEstimate": {"perMillion": {"input": 2, "cachedInput": 0.1, "output": 10}}, "tokenSplit": {"freshIn": 1, "cachedIn": 9, "out": 1}}, None)
        self.assertEqual((C.wait_free_cost(d), C.cost_detail(d)["method"]), (0.7, "no-transcript"))   # fixed rounds never wait
        self.assertAlmostEqual(C.wait_free_cost(d, raw_cost=1.5), 1.5)
        self.assertIsNone(C.wait_free_cost(run_dir(self.tmp.name, "s--free--L4", "codex", {"costUSD": 0}, None)))
        self.assertIsNone(C.wait_free_cost(run_dir(self.tmp.name, "s--none--L4", "codex", {}, None)))
        self.assertIsNone(C.wait_free_cost(Path(self.tmp.name, "not-a-run")))
        # prices missing for a tool that needs them: the raw cost, said
        t = [{"type": "item.completed", "item": {"type": "command_execution", "command": WAIT}}, {"type": "turn.completed"}]
        d = run_dir(self.tmp.name, "s--noprice--L4", "codex", {"costUSD": 2.0, "tokenSplit": {"freshIn": 1, "cachedIn": 9, "out": 1}}, t)
        self.assertEqual((C.cost_detail(d)["waitFree"], C.cost_detail(d)["method"]), (2.0, "no-prices"))

    def test_a_run_is_found_by_its_folder_name_under_the_run_roots(self):
        runs, canary = Path(self.tmp.name, "runs"), Path(self.tmp.name, "canary")
        run_dir(runs, "a--sol-m--L2", "codex", {"costUSD": 1.0}, None)
        run_dir(canary, "b--sol-m--L2", "codex", {"costUSD": 2.0}, None)
        old = os.environ.get("UNPAINT_BENCH_RUN_ROOTS")
        os.environ["UNPAINT_BENCH_RUN_ROOTS"] = os.pathsep.join([str(runs), str(canary)])
        try:
            self.assertEqual(C.wait_free_cost("a--sol-m--L2"), 1.0)
            self.assertEqual(C.wait_free_cost("b--sol-m--L2"), 2.0)                          # the second root (canary)
            self.assertEqual(C.wait_free_cost("/root/score/runs/b--sol-m--L2"), 2.0)         # a path from another machine: its name
            self.assertIsNone(C.wait_free_cost("c--sol-m--L2"))
        finally:
            os.environ.pop("UNPAINT_BENCH_RUN_ROOTS") if old is None else os.environ.__setitem__("UNPAINT_BENCH_RUN_ROOTS", old)

    @unittest.skipUnless(all((r / "mittens--neon--L4" / "usage.json").is_file() or (r / "ships--wonderfull-m--L4" / "usage.json").is_file() for r in C.RUN_ROOTS), "the 0.6 runs are not on this machine")
    def test_the_real_runs_add_up(self):
        # agy: the per-request usage adds up to the recorded cost, so "exact" is exact
        d = C.find_run("mittens--neon--L4")
        turns, _ = C.READERS["agy"](d / "author" / "S.out.txt")
        m = json.loads((d / "usage.json").read_text())["model"]
        pm = m["costEstimate"]["perMillion"]
        total = sum(t["usage"]["in"] * pm["input"] + t["usage"]["cacheRead"] * pm["cachedInput"] + t["usage"]["out"] * pm["output"] for t in turns) / 1e6
        self.assertAlmostEqual(total, m["costUSD"], places=3)
        got = C.cost_detail("mittens--neon--L4")
        self.assertTrue(0 < got["waitTurns"] < got["turns"] and got["waitFree"] < got["raw"])
        # claude: the cache reads of the API messages add up to the session's; Fable's cost is the last cumulative report
        d = C.find_run("mittens--fable-m--L4")
        turns, extra = C.READERS["claude"](d / "author" / "S.out.txt")
        self.assertEqual(sum(t["usage"]["cacheRead"] for t in turns), json.loads((d / "usage.json").read_text())["model"]["tokenSplit"]["cachedIn"])
        got = C.cost_detail("mittens--fable-m--L4")
        self.assertAlmostEqual(got["raw"], extra["results"][-1]["total_cost_usd"])
        self.assertLessEqual(got["raw"], got["rawRecorded"])
        # the canary folder is found by name, and a fixed-rounds run costs what it cost
        self.assertEqual(C.cost_detail("ships--wonderfull-m--L4")["method"], "ratio")
        got = C.cost_detail("mittens--astra-m--L2")
        self.assertEqual((got["method"], got["waitFree"]), ("no-transcript", got["raw"]))


if __name__ == "__main__":
    unittest.main()
