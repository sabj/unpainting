#!/usr/bin/env python3
"""Wait-free model API cost of one benchmark run, shared by the README charts and Studio Graphs.

An L4 session paints test looks on a render pool and polls `./unpaint wait` until each look is dry. Every poll is
a whole LLM request that re-reads the session's context from the prompt cache, so slow render hardware inflates a
run's API bill without the model doing anything. `wait_free_cost(run_dir)` is the list-price cost of the run with
those wait-poll requests taken out; `cost_detail(run_dir)` returns the same figure with how it was reached.

What counts as a wait-poll turn: an LLM request whose every tool call is a shell command that calls
`./unpaint wait` and does no work of its own (no other `./unpaint` verb but `status`, no python, no file written).
A shell loop that prints "still working" forty times is ONE turn, not forty; a command that starts a look and then
waits (`./unpaint look; ./unpaint wait`) is a work turn and stays in.

How the wait turns are priced depends on what the command-line tool logs (author/S.out.txt):

  agy, claude   usage is logged for each request, so the wait turns' own tokens are priced exactly (method "exact").
                claude streams a request's output-token count before the reply is complete, so a wait turn's output
                is counted low (a few cents a run at most); its input, cache-write and cache-read tokens are exact.
  muse, codex   only the session's total usage is logged, so the wait turns take their share of the cached-input
                cost by count: cached cost x wait turns / all turns (method "ratio"). muse logs its request count.
                codex does not log requests it makes while a long shell command is still running (it polls the
                command without a transcript record), so the request count is bounded from below by cached input /
                (fresh input + output): no request can read more from the cache than ever entered the session. The
                requests the transcript does not show are polls of a running look-and-wait loop and are counted as
                wait turns. Both steps understate the wait share (waits come late, when the context is largest), so
                a "ratio" figure errs toward the raw cost, never below the true wait-free cost.

Sessions with no author/S.out.txt (the fixed rounds of L1 to L3) never wait: their wait-free cost is the raw cost.

Raw cost: usage.json's model.costUSD, with one repair. The claude command reports `total_cost_usd` cumulatively
over one session, and a session that ends more than once (a background task waking it) has several such reports;
a harness that adds them up counts the early ones again and again. When the transcript shows that, the raw cost is
the last cumulative report (`rawRecorded` keeps the figure usage.json holds).

Standard library only. `python3 scripts/readme/cost_util.py RUN...` prints the detail of each run.
"""
import json, math, os, re, sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
RUN_ROOTS = (REPO.parent / "06-bench-runs", REPO.parent / "06-bench-canary-e73ecdc4")

# $ per million tokens (input, cache write, cache read, output). The claude command reports its own cost, so
# usage.json carries no price list for it; these reproduce every cost report in the 0.6 transcripts to 0.01%.
CLAUDE_PRICES = {"fable": (8.0, 16.0, 0.2, 40.0), "opus": (4.0, 8.0, 0.2, 20.0), "sonnet": (2.0, 4.0, 0.1, 10.0)}
CLAUDE_RATIO = (1.0, 2.0, 0.05, 5.0)   # an unlisted claude model: these ratios, scaled to the run's reported cost

WAIT = re.compile(r"""\./unpaint["']?\s+wait\b""")
WAIT_KEPT = re.compile(r"""(\./unpaint["']?\s+wait\b[^;|&\n]*?)\s(?:[12]?>>?\s*[^\s;|&]+)""")   # a wait whose answer is kept in a file
WORK = re.compile(r"""\./unpaint["']?\s+(?!wait\b|status\b)[a-z]|\bpython3?\b|<<|\bcat\s*>|\btee\b|(?<![0-9&])>\s*(?!/dev/null|&)[\w./"'$]""")


def is_wait_poll(command):
    """True when a shell command only polls `./unpaint wait` (alone, piped, or in a loop) and does no work."""
    c = str(command or "")
    if not WAIT.search(c):
        return False
    c = WAIT_KEPT.sub(r"\1", WAIT_KEPT.sub(r"\1", c))   # `./unpaint wait > answer.txt 2>&1` is still only a wait
    return not WORK.search(c)


def find_run(run_dir):
    """The run's folder: the path itself, or a folder of that name under one of the run roots (runs, canary)."""
    p = Path(run_dir)
    if (p / "usage.json").is_file():
        return p
    roots = [Path(x) for x in os.environ.get("UNPAINT_BENCH_RUN_ROOTS", "").split(os.pathsep) if x] + list(RUN_ROOTS)
    for base in roots:
        if (base / p.name / "usage.json").is_file():
            return base / p.name
    return None


def _records(path):
    with open(path, errors="ignore") as fh:
        for line in fh:
            if not line.startswith("{"):
                continue
            try:
                d = json.loads(line)
            except ValueError:
                continue
            if isinstance(d, dict):
                yield d


def _turn(usage=None):
    return {"tools": [], "usage": usage}


def _agy_turns(path):
    """One turn for each agent_response that reports usage; the tool steps after it are the calls it made."""
    turns, seen = [], set()
    for d in _records(path):
        s = d.get("step_update") if d.get("event") == "step_update" else None
        if not s:
            continue
        if s.get("step_type") == "agent_response" and (s.get("usage") or {}).get("total_tokens"):
            u = s["usage"]
            turns.append(_turn({"in": u.get("input_tokens") or 0, "cacheRead": u.get("cache_read_tokens") or 0,
                                "out": (u.get("output_tokens") or 0) + (u.get("thinking_tokens") or 0)}))
            seen = set()
        elif s.get("step_type") == "tool" and turns and s.get("step_index") not in seen:
            seen.add(s.get("step_index"))
            name = s.get("tool_name") or (s.get("tool_info") or {}).get("name") or "tool"
            par = (s.get("tool_info") or {}).get("parameters") or {}
            turns[-1]["tools"].append(str(par.get("CommandLine") or "") if name == "run_command" else None)
    return turns, {}


def _claude_turns(path):
    """One turn for each API message (its content blocks arrive as separate records under one message id)."""
    by_id, order, results = {}, [], []
    for d in _records(path):
        if d.get("type") == "assistant":
            m = d.get("message") or {}
            mid = m.get("id") or f"anon-{len(order)}"
            if mid not in by_id:
                by_id[mid] = _turn({"in": 0, "cacheWrite": 0, "cacheRead": 0, "out": 0})
                order.append(mid)
            t, u = by_id[mid], m.get("usage") or {}
            t["usage"] = {"in": max(t["usage"]["in"], u.get("input_tokens") or 0),
                          "cacheWrite": max(t["usage"]["cacheWrite"], u.get("cache_creation_input_tokens") or 0),
                          "cacheRead": max(t["usage"]["cacheRead"], u.get("cache_read_input_tokens") or 0),
                          "out": max(t["usage"]["out"], u.get("output_tokens") or 0)}
            for b in m.get("content") or []:
                if isinstance(b, dict) and b.get("type") == "tool_use":
                    t["tools"].append(str((b.get("input") or {}).get("command") or "") if b.get("name") == "Bash" else None)
        elif d.get("type") == "result":
            results.append(d)
    return [by_id[k] for k in order], {"results": results}


def _codex_turns(path):
    """One turn for each command the transcript shows and one for the reply that ends each `codex exec`."""
    turns = []
    for d in _records(path):
        it = d.get("item") or {}
        if d.get("type") == "item.completed" and it.get("type") == "command_execution":
            t = _turn()
            t["tools"].append(str(it.get("command") or ""))
            turns.append(t)
        elif d.get("type") == "item.completed" and it.get("type") in ("file_change", "mcp_tool_call", "web_search"):
            t = _turn()
            t["tools"].append(None)
            turns.append(t)
        elif d.get("type") == "turn.completed":
            turns.append(_turn())
    return turns, {}


def _muse_turns(path):
    """One turn for each model response task; the tool results before the next response are the calls it made."""
    turns, calls = [], None
    for d in _records(path):
        pt, p = d.get("payload_type"), d.get("payload") or {}
        if pt == "task.lifecycle.proposed" and (p.get("event") or {}).get("task_kind", "").startswith("model."):
            turns.append(_turn())
        elif pt == "tool.result" and turns:
            cmd = None
            if (p.get("correlation_facts") or {}).get("tool_name") == "bash":
                try:
                    cmd = str(json.loads(p.get("text") or "{}").get("command") or "")
                except ValueError:
                    m = re.search(r'"command":\s*("(?:[^"\\]|\\.)*")', p.get("text") or "")
                    cmd = json.loads(m.group(1)) if m else ""
            turns[-1]["tools"].append(cmd)
        elif pt == "run.usage" and isinstance(p.get("calls"), int):
            calls = (calls or 0) + p["calls"]
    return turns, {"calls": calls}


READERS = {"agy": _agy_turns, "claude": _claude_turns, "mlx": _claude_turns, "codex": _codex_turns, "muse": _muse_turns}


def _is_wait_turn(t):
    return bool(t["tools"]) and all(c is not None and is_wait_poll(c) for c in t["tools"])


def _claude_raw(results, recorded):
    """(raw cost, note): the last cumulative report when the recorded cost added up cumulative reports."""
    costs = [r.get("total_cost_usd") for r in results if isinstance(r.get("total_cost_usd"), (int, float))]
    if len(costs) < 2 or len({r.get("session_id") for r in results}) != 1 or any(b < a for a, b in zip(costs, costs[1:])):
        return recorded, None
    own = sum(((r.get("usage") or {}).get("cache_read_input_tokens") or 0) + ((r.get("usage") or {}).get("output_tokens") or 0) for r in results)
    last = sum((v.get("cacheReadInputTokens") or 0) + (v.get("outputTokens") or 0) for v in (results[-1].get("modelUsage") or {}).values())
    if not own or abs(last - own) > 0.01 * own:
        return recorded, None   # the last report does not hold the whole session: the reports are not cumulative
    if recorded is not None and abs(recorded - sum(costs)) > 0.01 * sum(costs):
        return recorded, None   # the recorded cost is not the sum of the reports: nothing to repair
    return float(costs[-1]), f"claude reported its cost cumulatively {len(costs)} times; the recorded cost added them up"


def cost_detail(run_dir, raw_cost=None):
    """{raw, rawRecorded, waitFree, waitCost, method, cli, turns, waitTurns, note} for a run, or None when it has no
    cost. `raw_cost` overrides usage.json's model.costUSD (the claude repair is still applied to it)."""
    d = find_run(run_dir)
    if d is None:
        return None
    try:
        usage = json.loads((d / "usage.json").read_text())
    except (OSError, ValueError):
        return None
    model = usage.get("model") or {}
    recorded = raw_cost if raw_cost is not None else model.get("costUSD")
    if not isinstance(recorded, (int, float)) or recorded <= 0:
        return None
    recorded = float(recorded)
    author = usage.get("author") or {}
    cli = author.get("cli")
    out = {"raw": recorded, "rawRecorded": recorded, "waitFree": recorded, "waitCost": 0.0, "method": "no-transcript",
           "cli": cli, "turns": None, "waitTurns": 0, "note": None}
    transcript = d / "author" / "S.out.txt"
    if cli not in READERS or not transcript.is_file():
        return out
    turns, extra = READERS[cli](transcript)
    if cli == "claude":
        out["raw"], out["note"] = _claude_raw(extra["results"], recorded)
    raw = out["raw"]
    waits = [t for t in turns if _is_wait_turn(t)]
    split = model.get("tokenSplit") or {}
    pm = (model.get("costEstimate") or {}).get("perMillion") or {}
    fresh, cached, outp = split.get("freshIn") or 0, split.get("cachedIn") or 0, (split.get("out") or 0) + (split.get("thinking") or 0)
    if cli in ("agy", "claude", "mlx"):
        if cli == "agy":
            if not all(k in pm for k in ("input", "cachedInput", "output")):
                return {**out, "turns": len(turns), "waitTurns": len(waits), "method": "no-prices"}
            price = lambda u: (u["in"] * pm["input"] + u["cacheRead"] * pm["cachedInput"] + u["out"] * pm["output"]) / 1e6
        else:
            mid = str(author.get("id") or "")
            p = next((v for k, v in CLAUDE_PRICES.items() if k in mid), None)
            if p is None:   # the ratios, scaled so the session's own tokens come to its reported cost
                cw = split.get("cacheWriteIn") or 0
                units = (fresh - cw) * CLAUDE_RATIO[0] + cw * CLAUDE_RATIO[1] + cached * CLAUDE_RATIO[2] + outp * CLAUDE_RATIO[3]
                p = tuple(r * raw * 1e6 / units for r in CLAUDE_RATIO) if units > 0 else (0.0,) * 4
            price = lambda u: (u["in"] * p[0] + u["cacheWrite"] * p[1] + u["cacheRead"] * p[2] + u["out"] * p[3]) / 1e6
        wait_cost = sum(price(t["usage"]) for t in waits)
        method, n_turns, n_wait = "exact", len(turns), len(waits)
    else:
        p_cin = pm.get("cachedInput")
        if p_cin is None:
            return {**out, "turns": len(turns), "waitTurns": len(waits), "method": "no-prices"}
        n_turns, n_wait = len(turns), len(waits)
        if cli == "muse" and extra.get("calls"):
            n_turns = max(n_turns, extra["calls"])
        elif cli == "codex" and fresh + outp > 0:
            floor = math.ceil(cached / (fresh + outp))   # no request reads more cache than ever entered the session
            if floor > n_turns:                          # requests with no transcript record: polls of a running command
                n_wait += floor - n_turns
                n_turns = floor
        wait_cost = (cached * p_cin / 1e6) * (n_wait / n_turns) if n_turns else 0.0
        method = "ratio"
    wait_cost = max(0.0, min(wait_cost, raw))
    return {**out, "waitFree": raw - wait_cost, "waitCost": wait_cost, "method": method, "turns": n_turns, "waitTurns": n_wait}


def wait_free_cost(run_dir, raw_cost=None):
    """List-price model API cost (USD) of a run without its `./unpaint wait` polling turns, or None when the run has
    no cost on record. `run_dir` is a run folder or its name (looked up in the runs and canary folders)."""
    d = cost_detail(run_dir, raw_cost)
    return d["waitFree"] if d else None


if __name__ == "__main__":
    for arg in sys.argv[1:]:
        print(Path(arg).name, json.dumps(cost_detail(arg)))
