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
- `rebench.mjs`: the full grid on cloud render VMs, resumable. `rebench-preflight.mjs` checks every picture first.
- `authors.json`: the models and the CLI that runs each.
- `*BRIEF.md`, `SESSION-README.md`: what the model reads, painting tips included. Don't edit them between benchmark runs.

What each level gets: [what the model gets](../docs/what-the-model-gets.md).

## Painting on a cloud VM

Set `UNPAINT_VM_ID` to the VM and `UNPAINT_VM_CLI` to a command that runs `<cli> vm exec --vm-id ID --timeout-seconds N --command ...` and `<cli> vm cp SRC DST` (a VM path is `ID:/path`). The Lor CLI has this shape; for another cloud, wrap its exec and copy commands in a script that takes these arguments.

A long run can outlive the credential it started with. `vm-call.mjs` then asks again every minute for up to `UNPAINT_VM_AUTH_WAIT_MINUTES` (default 240) while the VM keeps painting. To hand it fresh credentials:

- Start the run with `UNPAINT_VM_ENV_FILE=<a file only you can read>`.
- Rewrite that file with `export NAME=value` lines whenever you have fresh credentials. Write a new file and `mv` it over the old one.
- The harness reads the file before each VM call, uses its values for that call alone, and never logs a value.
- Delete the file when the run ends.

With no file, a run whose credential lapses waits up to 4 h and then fails that painting as a machine failure; the rebench moves it aside and paints it again. A VM that briefly stops running is waited out for up to `UNPAINT_VM_WAIT_MINUTES` (default 30).
