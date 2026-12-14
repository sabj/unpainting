# 0.6 Elo ladders

The code and data behind the 0.6 Elo numbers. How a match works: [scoring](../docs/scoring.md#elo).

- [elo-h2h.md](elo-h2h.md): the headline ladder, matches against Auto plus head to head.
- [elo3.md](elo3.md): matches against Auto only.
- [ramp/](ramp/README.md): Auto 0.1 → 0.6 on the same scale.

## Refit (no GPU, no run folders)

```sh
python3 bench/elo06/refit.py --out /tmp/elo06
```

Reads `matches-06.json` (every judged match) and writes both ladders, number for number the same as the ones here. Standard library only, a couple of minutes. `python3 -m unittest bench/elo06/elo06-test.py` checks it.

## Judge new matches (GPU)

The judges run behind any OpenAI-compatible server (`JUDGE_LOCAL_URL`). On an H100: `vm/setup.sh` starts vLLM, `vm/up.sh` starts `vm/swapproxy.py`, which swaps the two judges on one GPU.

```sh
python3 bench/elo06/h2h.py add RUN_FOLDER...    # new paintings vs ~4 nearest opponents, judged
python3 bench/elo06/h2h.py export-matches       # refresh matches-06.json
python3 bench/elo06/refit.py                    # refresh the ladders
```

Judged matches are cached and never judged twice. Every path can be set from the environment (`paths.py`).

## Files

| File | What |
|---|---|
| `matches-06.json` | every match the fits read, with hashes of what was judged |
| `refit.py` | both ladders from `matches-06.json` |
| `h2h.py` | plans, judges, caches and fits head-to-head matches |
| `elo3.py` | the vs-Auto ladder from run folders |
| `merge-fair.py` | builds the results file the fits use (drops runs in `excluded-06.json`, adds reruns) |
| `paths.py` | where everything lives |
| `vm/` | judging on a GPU box |
