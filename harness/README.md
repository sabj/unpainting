# Harness

Runs a model through a painting session (L1–L4). The rules: [bench/docs/rules.md](../bench/docs/rules.md). Scoring lives in [bench/](../bench/README.md).

```sh
node harness/run-sets.mjs check core       # is every core picture prepared?
npm run paint -- mittens-closeup-qs paint --author astra-m --level L2 --work rounds --out work/astra-L2
npm run paint -- mittens-closeup-qs paint --author astra-m --level L4 --out work/astra-L4
npm run paint -- --help                    # every option
```

L1–L3 need `--work rounds`. L4 is the default open session. Sessions run on a Mac; setup and sign-in: [running](../docs/running.md#run-the-benchmark).

- `cli.mjs`: one session (`npm run paint`).
- `run-benchmark.mjs`: every model × picture × level at once.
- `model-test.mjs`: a model in, a report out. `quick` is the core five once at L4, `full` all fifteen twice and the core five at L2. It carries on after a stop (`go DIR`), and `report DIR...` reads any folders of runs, finished or not.
- `rebench.mjs`: the full grid on cloud render VMs, resumable. `rebench-preflight.mjs` checks every picture first.
- `authors.json`: the models and the CLI that runs each.
- `open-book/l4b-auto.mjs`: L4B Auto, which paints with code alone and may read the original. `l4b-seed.mjs` writes its painting out as a script, and sessions at `--level L4b` start from it when `UNPAINT_L4B_SEEDS` names the folder. Their options are in the first lines of each file.
- `*BRIEF.md`, `SESSION-README.md`: what the model reads, painting tips included. Don't edit them between benchmark runs.

What each level gets: [what the model gets](../docs/what-the-model-gets.md).

## Painting on a cloud VM

The harness can send every painting to a Linux VM with an NVIDIA GPU. It reaches the VM in one of two ways, set by `UNPAINT_VM_CLI`:

| `UNPAINT_VM_CLI` | `UNPAINT_VM_ID` | For |
|---|---|---|
| `ssh` | the SSH destination: `user@host`, or a `Host` of `~/.ssh/config`, where the port and key go (`UNPAINT_VM_SSH_CONFIG` names another file) | RunPod, any cloud instance, a workstation |
| a command | that provider's VM id | a provider whose command line takes `vm exec --vm-id ID --timeout-seconds N --command ...` and `vm cp SRC ID:/path`, as the Lor CLI does |

```sh
npm run fetch-inputs                                   # the prepared pictures it copies
export UNPAINT_VM_CLI=ssh UNPAINT_VM_ID=root@203.0.113.7
node harness/vm-sync.mjs $UNPAINT_VM_ID --set core     # code, preparation files and a check
npm run paint -- mittens-closeup-qs paint --author astra-m --level L4 --out work/astra-L4
node harness/rebench.mjs --vms root@203.0.113.7,root@203.0.113.8 --out work/rebench   # the full grid
```

Start the VM as root from an image with PyTorch and CUDA, with `NVIDIA_DRIVER_CAPABILITIES=all` in its environment. `vm-sync.mjs` installs what else it needs (`vm-setup.sh`) and fails unless the VM has this checkout's `src/` tree and WebGPU reports the NVIDIA GPU. Sync again after any commit that changes `src/`. The checkout goes to `/root/unpainting`; `UNPAINT_VM_REPO` moves it.

Checked on a RunPod pod (RTX 4090, `runpod/pytorch:1.0.2-cu1281-torch280-ubuntu2404`): the first sync took 82 s and Auto's Mittens 17 minutes, before the speed work in 0.6.2.

A VM that cannot be reached is waited out for up to `UNPAINT_VM_WAIT_MINUTES` (default 30) while its painting goes on. A job's folder on the VM is named for what it paints: a run that asks again for a painting it lost sight of copies the finished one, or watches the one still going. `UNPAINT_VM_JOBS` names the folder of the jobs (default `/tmp`, which a restart of the VM empties). `UNPAINT_VM_TAKE_TURNS=1` paints one at a time there and waits for other work's paintings.

A run with a provider's command line can outlive the credential it started with. `vm-call.mjs` then asks again every minute for up to `UNPAINT_VM_AUTH_WAIT_MINUTES` (default 240). To hand it fresh credentials:

- Start the run with `UNPAINT_VM_ENV_FILE=<a file only you can read>`.
- Rewrite that file with `export NAME=value` lines whenever you have fresh credentials. Write a new file and `mv` it over the old one.
- The harness reads the file before each VM call, uses its values for that call alone, and never logs a value.
- Delete the file when the run ends.

With no file, a run whose credential lapses waits up to 4 h and then fails that painting as a machine failure; the rebench moves it aside and paints it again.
