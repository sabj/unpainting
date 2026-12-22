---
name: painting-planner
description: Plans a whole watercolor or ink-and-wash painting for the unpainting simulator, covering passages, techniques, layer order, ink drawing, glazes and checkpoints. Use before rendering a new painting, when writing or revising a plan or planner recipe, or when turning written style instructions into a plan. Load watercolor-technique alongside it for material decisions.
---

# Painting planner

Write the plan before rendering. Take material, moisture and density decisions from the [watercolor-technique skill](../watercolor-technique/SKILL.md). Stroke plans for `src/painter/run-plan.mjs` follow `docs/plan-format.md`.

For the image painter, the plan is its inputs ([running.md](../../../docs/running.md#your-own-image), [the V6 draft plan](../../../docs/plan-format.md#the-v6-draft-plan)):

- A drawing file. Ask an image model for a clean line drawing at the ink level you want, trace it with `prepare/vision/trace-drawing.py` and order it with `prepare/vision/order-strokes.mjs` (or `prepare/vision/pencil-hand.mjs` for pencil). Pass it as `--drawingfile`. The painter draws its lines as they are.
- Block-in studies. Ask an image model for the subject simplified to flat shapes, lights left as paper: a coarse one for the first layer, richer ones later. Pass them as `--washplan STUDY.png[:MIN[:glaze]],...`.
- The medium, the paints (`--paints`), the sheet (`--sheetmm`) and when to stop.

The painter decides shapes, mixes, brushes, wetness and charging. Look at each before you use it.

## Workflow

```
- [ ] Record target, paper color, style, sheet size in mm and native density
- [ ] Choose ink, pencil or no drawing from the line the source shows
- [ ] Make and check the drawing file
- [ ] Make and check the studies, coarse to fine, with least size and glaze per layer
- [ ] Choose the paints
- [ ] Name the checkpoint that shows each stage's contribution
```

Start from the target and any structural reference; say which earlier paintings or review notes shaped the plan. Test a representative narrow feature at the planned native density.

## Passages

For the image painter a passage is a shape in a study; use these notes to judge the study and the result. For a stroke plan, group forms by lighting, shape and material, and for each passage record:

- Intended appearance and target cue.
- Value range, local color, highlights kept free of dark paint.
- Hard, soft, broken and lost edges.
- Technique, brush width in mm, stroke direction, how the brush meets the paper.
- Paper moisture, brush water load, pigment concentration.
- Layer order and the checkpoint that should show its contribution.

## Order

1. Drawing: silhouettes, landmarks, structure, selected texture lines. Ink where the source shows line; light pencil where it shows none. Choose the ink level when you prompt for the drawing.
2. Let the ink dry and set, then inspect the executed drawing.
3. Reserve lights and lay broad pale washes: the first, coarsest study.
4. Mid-values and shadow glazes: a richer study, or a `glaze` layer.
5. Selected darks: the last study, with a larger least size.

A closing pen is an exception. It needs its own line file (`--drawinglast`) or a finish stage, and a stated purpose.

## Marks

In a stroke plan, choose contact, direction, pressure change, reload and lift for each mark's job. Use broad contact for broad passages. Do not rebuild a wash from many small dabs. Run the [stroke-size gate](../../../docs/judging.md#stroke-sizes) on explicit stroke plans before painting and on recorded runs afterward. Its default warning concerns only tiny paint carrying broad low-detail wash interiors: at most 30% of each interior's carried area or visible paint contribution. Declare broadAreas and exempt detail features on explicit stroke plans. Counts are secondary; keep pen detail separate. The limits are provisional; a pass still needs visual review.

For a narrow unbranched shape, try one pull along its length. Press into the wide part and ease off at the ends. Check where the tuft actually lands. A paper light across the path calls for a lift. A distant light can share the same planning box without interrupting the stroke.

## Review

Show the reserved paper alone beside the study. Each protected light needs a reason in the study. Reject a mask that traces source details or cuts a wash to fit its passage. Let the width, load and lift of the brush make the edge.

Repeated strokes can look mechanical. Check separately for tiny dabs that reconstruct local values from the original. Try replacing overlapping passes with one continuous wash. Keep the change only if the dry result holds the shapes, lights and quiet gaps. Stroke count measures effort.

Judge each checkpoint (drawing, first washes, dried layers, final accents) by its job, at whole-picture and close-up scale. A final score cannot show the sequence was plausible. When comparing attempts, keep target and settings fixed and name what changed. Fix the earliest stage at fault before adding detail.

Check for clutter at the intended viewing size. Find the first dried stage where a broad plane breaks into unrelated marks. Compare it with the preceding pause. Keep accents that explain an edge or turn a form. Try leaving an entire secondary passage out on a fresh sheet. Check for lost structure before accepting the simpler plan.
