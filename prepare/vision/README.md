# Drawings and segmentation

Scripts that prepare a picture's inputs, once per picture.

## A drawing file

The painter's line comes from a drawing file (`--drawingfile STEM`). Start from a clean black-on-white line drawing at the picture's proportions, then trace it and put the strokes in drawing order:

```sh
python3 prepare/vision/trace-drawing.py drawing.png --out work/lines/subject-traced \
  --target subject.jpg --sheetmm 280 --medium ink
node prepare/vision/order-strokes.mjs work/lines/subject-traced-lines.json work/lines/subject \
  --sheetmm 280 --order passes --touch medium --hatching sparse
```

- `trace-drawing.py` writes `<out>-lines.json`, tied to the picture by `--target`.
- `order-strokes.mjs` numbers the strokes structure first. `--touch light|medium|firm`, `--hatching none|sparse|drawn`, `--order passes|growth`. `--ink none|forms|full` with `--masses MASK.png` (from `mass-mask.py`) sets how much is drawn inside painted masses.

Example: [examples/drawings/](../../examples/drawings/). Fields: [plan format](../../docs/plan-format.md#line-files).

## Segmentation

Before planning, the painter runs `segments.py --mode regions` on the picture (about 20 s on an M4 GPU) unless the map is cached in `work/segments/by-hash/`. If SAM can't run, the painting stops.

| Flag | Default |
|---|---|
| `--segpython` | `$PAINTER_SEG_PYTHON`, then `.venv-seg`, then `.venv` |
| `--samcheckpoint` | `$PAINTER_SAM_CHECKPOINT`, then `work/models/sam_vit_b_01ec64.pth` |
| `--segments` | `sam`; or `kmeans`, or `off` |

Setup, once (on a Linux GPU box, `prepare/setup-seg.sh` does the first three steps with pinned versions):

```sh
python3 -m venv .venv-seg
.venv-seg/bin/pip install numpy scipy scikit-image pillow opencv-python-headless torch segment-anything
curl -L --create-dirs -o work/models/sam_vit_b_01ec64.pth https://dl.fbaipublicfiles.com/segment_anything/sam_vit_b_01ec64.pth
prepare/setup-lines.sh      # the line tools, .venv-lines
npm run doctor
```

Model licences: [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md).
