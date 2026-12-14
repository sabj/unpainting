# Harness

Runs a model through a painting session (L1–L4). The rules: [bench/docs/rules.md](../bench/docs/rules.md). Scoring lives in [bench/](../bench/README.md).

```sh
node harness/run-sets.mjs check core       # is every core picture prepared?
npm run paint -- mittens-closeup-qs paint --author astra-m --level L2 --work rounds --out work/astra-L2
npm run paint -- mittens-closeup-qs paint --author astra-m --level L4 --out work/astra-L4
npm run paint -- --help                    # every option
```

L1–L3 need `--work rounds`. L4 is the default open session.

- `cli.mjs`: one session (`npm run paint`).
- `run-benchmark.mjs`: every model × picture × level at once.
- `authors.json`: the models and the CLI that runs each.
- `*BRIEF.md`, `SESSION-README.md`: what the model reads, painting tips included. Don't edit them between benchmark runs.

What each level gets: [what the model gets](../docs/what-the-model-gets.md).
