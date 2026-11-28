# How it paints

Auto plans its washes from flat colour studies and a traced drawing. A model starts from bare paper and writes its own [painting script](painting-script.md). Both use the same cold-press paper, bristle brush, dip pen and physics simulator. The simulator runs on the GPU through WebGPU (Metal on Apple Silicon, Vulkan on NVIDIA).

![Yale Rosewalk, from photograph and watercolour target to Auto’s ink and washes](img/hero-rosewalk.webp)

## The 0.5.1 architecture

![Unpainting 0.5.1 architecture flow from target and studies through dual Auto 0.5 and Model L1–L4 tracks, across the Target Guard into the shared WebGPU paper engine and blind open2 judging](img/pipeline-flow.svg)

## Paper, water, and brush physics

Each cell of the sheet tracks five things: water on the surface (W), pigment floating in that water (G), pigment that has settled (D), water held in the paper's pores (s), and pigment soaked in as stain (P). Between passages the simulator waits until the water has actually evaporated, not for a fixed time.

![Cross-section of a cold-press paper cell and the three wetness states: wet-on-dry, wet-into-wet, and damp edge](img/paper-cell-diagram.svg)

| Paper state | What happens on the sheet |
|---|---|
| Dry | Sized fibres hold the wash in place, so the edge is crisp (`edges: found`). A brush with little water skips the low spots in the paper, which gives dry brush. |
| Wet | The paper is wet first with clean water, or the paint goes `into` a still-wet wash. Pigments spread, blend on the sheet and bloom. |
| Damp | A clean damp brush softens edges (`edges: lost`) without washing out the shape. |

![Winslow Homer’s wash beside simulated flat and graded washes on cold-press paper](img/paper-texture.webp)

## Washes, drying, and glazes

A wash is laid in overlapping brush lanes: 30% overlap for Auto, 30–55% for scripts. A slight wrist tilt and bow in each lane lets the wet beads merge into one pass instead of stripes. Once a wash dries, it stays fixed as a see-through layer, coloured by the Kubelka–Munk model ([pigments and paper](pigments-and-paper.md)). So blue glazed over dry yellow looks different from green mixed in the dish.

![Four simulated wash behaviours: flat wash, graded wash, wet-into-wet colour meeting, and stacked glazes](img/technique-washes.webp)

| Drying between passages | Optical glazing |
|---|---|
| ![Too wet versus dry between layers](img/drying.webp) | ![Three translucent glazes stacked wet-over-dry](img/glazes.webp) |
| Skipping drying bleeds edges into earlier paint; waiting locks crisp boundaries and granulation. | Each dried layer stays fixed while new water lifts only a trace (staining pigments lift least). |

## Pen and pencil

A dip-pen line gets wider or darker with pressure, speed and how much ink is left on the nib ([ink](ink.md)). Waterproof ink stays put under later washes. Soluble ink runs into clean water. Pencil goes down in stages, just before the washes that need it.

![Dip-pen lines varying with speed, soluble ink pulled by water, and ink drawn over a dried wash](img/technique-inking.webp)

## Auto vs. model scripts

![What a model sees at L2: Mittens and three colour block-in studies, followed by its finished painting](img/auto-vs-model-inputs.webp)

Auto 0.5 splits the picture into regions with SAM, reads block-in studies in three values, orders the washes from light to dark, and tests its colours on scrap paper before painting.

Model scripts (L1–L4) write each passage directly (`region`, `mix`, `brush`, `edges`, `lights`). Once painting starts, the guard seals the target's pixels ([honesty](honesty.md)).

## Rules & current limits

There is no pixel copying and no tuning for one picture. `npm test` blocks constants written for particular benchmark pictures (`src/paint/overfit.test.mjs`). Strict mode (`--notargetlooks 1`) never reads the target after planning.

Current limits: lifting dried paint is weak. Erasing works on pencil only. A single passage has one edge style (`lost` or `found`). Only the wash just before can still be wet.

## Where the code lives

`tools/paint-plate.mjs` runs seven stages in `tools/plate/` (`load-order.mjs`):

| Stage | Module | Role |
|---|---|---|
| 1–2 | `setup.mjs`, `plan.mjs` | Options, target guard, palette, wash plan / script |
| 3–5 | `sheet.mjs`, `pen.mjs`, `drawing.mjs` | Cold-press sheet, scrap swatches, video frames, line phases |
| 6–7 | `paint.mjs`, `finish.mjs` | WebGPU paint loop (`src/media/gpu/stepfull.wgsl`), mask lift, outputs |

See [honesty](honesty.md) for the target guard, [judging](judging.md) for how runs are scored, and [scoring](../bench/docs/scoring.md) for the full benchmark rubric.
