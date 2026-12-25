# Getting started

You need [Node.js 25+](https://nodejs.org/en/download) and `npm ci`. `ffmpeg` is optional, for MP4s (`--video 0` skips them). The painter needs WebGPU: Metal on Apple Silicon, Vulkan on NVIDIA. On a Linux NVIDIA box WebGPU also needs `libvulkan1` and the EGL driver file that [`harness/vm-setup.sh`](../harness/vm-setup.sh) writes.

The examples and your own pictures also need Python and SAM:

```sh
bash prepare/setup-seg.sh     # .venv-seg and the SAM checkpoint, about 6 GB
bash prepare/setup-lines.sh   # .venv-lines, for tracing drawings
npm run doctor                # says what's missing
```

By hand: [vision tools](../prepare/vision/README.md). Run the Python scripts with `.venv-seg/bin/python`.

## Try the examples

```sh
npm run quick-start        # a graded wash → work/plan-graded-wash/result.png
npm run example:animal     # Tiepolo pen and wash
npm run example:portrait   # Sargent watercolour, no ink
```

Runs never overwrite a folder, so give each one a new `--out`. Sample outputs are in `examples/output/`.

## Paint your own picture

Auto needs colour studies (broad washes to detail, same framing as the picture) and, if the picture has lines, a clean line drawing. [prepare](../prepare/README.md) makes both with Qwen-Image-Edit.

```sh
# optional: trace the drawing into strokes
python3 prepare/vision/trace-drawing.py drawing.png --out work/lines/pic-traced --target picture.jpg --sheetmm 152 --medium ink
node prepare/vision/order-strokes.mjs work/lines/pic-traced-lines.json work/lines/pic --sheetmm 152

# paint (add --drawingfile work/lines/pic --inkrecipe wash for ink pictures)
node src/painter/paint-plate.mjs --image picture.jpg --width 540 --mode full \
  --washplan study_1.png,study_2.png,study_3.png --out work/my-picture --video 0
```

The folder gets `painting.png`, `ink.jpg` and `wash.jpg` layers, stage frames, and the target-guard record ([honesty](honesty.md)). `npm run doctor` checks Python, the SAM checkpoint and disk space.

## Disk use

New runs with `--marks 1` keep the complete stroke tape in `marks.json.gz`. The reader also opens older `marks.json` files. `gzip -dc marks.json.gz > tape.json` gives the original JSON. Keep both formats out of the same run folder.

Commands use `value-commands.jsonl.gz`. Read them with `gzip -dc value-commands.jsonl.gz`. With `UNPAINT_DELIVERY_LOGS=1`, per-cell pigment measurements go to `passage-delivery.jsonl.zst`. Read them with `zstd -dc passage-delivery.jsonl.zst`. Each flush writes a complete compressed block. A resumed plain log stays plain.

After a paint, the planner trims its cache from over 4 GiB to 3 GiB, oldest first. Below 12 GiB free it can evict more. Only hashed planner entries qualify. The default cache shares this budget across experiments in `work/cache`. An explicit cache directory gets its own budget. The stroke tape, commands, images, playback frames and plans stay in the run folder.

## Run the benchmark

`npm run fetch-inputs` puts the benchmark's pictures in `data/`. To install the inputs offline, put `unpainting-0.6.2-inputs.tar.zst` in `work/` first; the same command checks the archive and the files inside. Model sessions run on a Mac (macOS `sandbox-exec`). `prepare` and `paint` need a GPU, on this machine or a [cloud GPU](../harness/README.md#painting-on-a-cloud-vm).

| CLI | Install | Sign in |
|---|---|---|
| `claude` | `npm i -g @anthropic-ai/claude-code` | `claude`, or `ANTHROPIC_API_KEY` |
| `codex` | `npm i -g @openai/codex` | `codex login`, or `OPENAI_API_KEY` |
| `agy`, `muse` | | signed in |

```sh
npm run fetch-inputs
npm run doctor -- --strict
node harness/run-sets.mjs check core

npm run unpaint -- prepare mittens-closeup-qs --pool local        # Auto 0.6
npm run paint -- mittens-closeup-qs preflight --level L4 --author astra-m   # two-minute model check
npm run paint -- mittens-closeup-qs paint --author astra-m --level L4 --dry-run   # what would run
npm run unpaint -- paint mittens-closeup-qs paint --author astra-m --level L2 --work rounds --out work/astra-L2
npm run unpaint -- paint mittens-closeup-qs paint --author astra-m --level L4 --out work/astra-L4

export OPENROUTER_API_KEY=...   # openrouter.ai/keys
JUDGE_ROUTE=openrouter .venv-seg/bin/python bench/scorer/score.py --profile 0.6 --out work/bench-06/scores AUTO_RUN MODEL_RUN...
```

Local judges instead of OpenRouter: [scoring](../bench/docs/scoring.md#running-it).

Test a model in one go, with a report of what it painted, what failed and why, its time and cost:

```sh
node harness/model-test.mjs quick opus56-m --out work/test-opus56          # five pictures once; `full` paints fifteen twice
node harness/model-test.mjs status work/test-opus56                       # how far it is; `go` carries on after a stop
node harness/model-test.mjs report work/test-opus56 --judge               # has the paintings read (costs money)
```

Check a fresh clone:

```sh
npm run doctor && npm run quick-start && npm run example:portrait && npm run example:animal && npm test && npm run bench:test
```

More: [benchmark guide](../bench/README.md#run-it), [model roster](../harness/authors.json). Browser demos locally: `node demos/clouds/serve.mjs` for Clouds, `npx serve demos` for the rest.
