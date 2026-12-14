# Generation Harness (`harness/`)

Runs AI models through painting sessions (L1–L4) using the same physical brushes and sealed target guard as Auto. Scoring and anti-cheat live separately in [`bench/`](../bench/README.md).

## Key files

| File | Role |
|---|---|
| `cli.mjs` | Single-session driver (`npm run paint` / `npm run unpaint -- paint`): prepares a workspace, invokes a model across rounds or an isolated L4 shell, compiles its script, and paints each draft. |
| `run-benchmark.mjs` | Launches full benchmark batches across subjects, levels, and models (`npm run unpaint -- benchmark`). |
| `authors.json` | Model roster, CLI runners (`claude`, `codex`, `agy`, `muse`), effort levels, and defaults. |
| `run-sets.mjs` | Checks that all prepared inputs for a suite (`core`, `extended`) exist and match pinned hashes. |
| `BRIEF.md`, `TIPS.md` | Prompt brief and painting technique guide shown to models. |
| `prepare-drawing.mjs`, `subjects.mjs`, `step-back.mjs` | Per-subject drawing prep, subject lookup, and between-pass look/review helpers. |

## Typical use

```sh
node harness/run-sets.mjs check core
npm run unpaint -- paint mittens-closeup-qs paint --author astra-m --level L2 --work rounds --out work/astra-L2
npm run unpaint -- paint mittens-closeup-qs paint --author astra-m --level L4 --out work/astra-L4
```

See [`docs/what-the-model-gets.md`](../docs/what-the-model-gets.md) for exact inputs per level.
