# Getting started

You need [Node.js 25+](https://nodejs.org/en/download) and `npm ci`. `ffmpeg` is optional, for MP4s (`--video 0` skips them). The painter needs WebGPU: Metal on Apple Silicon, Vulkan on NVIDIA. `--gpu auto` lets it fall back to the CPU. For tracing drawings, SAM or scoring, also `pip install -r` [`requirements.txt`](../requirements.txt).

## Try the examples

```sh
npm run quick-start        # a graded wash, a few seconds → work/plan-graded-wash/result.png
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

## Run the benchmark

Point `UNPAINT_SUBJECTS` at your prepared `SUBJECTS.json`. Models need their CLI signed in (`claude`, `codex`, `agy` or `muse`).

```sh
export UNPAINT_SUBJECTS="/path/to/inputs/SUBJECTS.json"
npm run doctor -- --strict
node harness/run-sets.mjs check core

npm run unpaint -- prepare mittens-closeup-qs --pool local        # Auto 0.6
npm run unpaint -- paint mittens-closeup-qs paint --author astra-m --level L2 --work rounds --out work/astra-L2
npm run unpaint -- paint mittens-closeup-qs paint --author astra-m --level L4 --out work/astra-L4

JUDGE_ROUTE=openrouter python3 bench/scorer/score.py --profile 0.6 --out work/bench-06/scores AUTO_RUN MODEL_RUN...
```

Check a fresh clone:

```sh
npm run doctor && npm run quick-start && npm run example:portrait && npm run example:animal && npm test && npm run bench:test
```

More: [benchmark guide](../bench/README.md#run-it), [model roster](../harness/authors.json). Browser demos locally: `node demos/clouds/serve.mjs` for Clouds, `npx serve demos` for the rest.
