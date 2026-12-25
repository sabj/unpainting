# Painting script

A script lists washes and marks in the order they get painted. Positions and brush widths are in millimetres. Models get the format and painting tips in [the brief](../harness/BRIEF.md).

```sh
npm run paint -- SUBJECT paint --author script:SCRIPT.json --lines standard
```

`--lines standard` uses the subject's prepared drawing; `--lines FILE.json` uses your own line choices. Code: `src/planner/script/script-washes.mjs` (the plan) and `src/planner/script/script-marks.mjs` (the marks).

## Format (painting-script 2)

```json
{
  "format": "painting-script 2",
  "subject": "h36", "author": "who wrote it",
  "sheet": { "widthMm": 280, "heightMm": 186.7 },
  "palette": ["ochre", "rawsienna", "ultramarine"],
  "brushes": { "mop": { "shape": "round", "widthMm": 38 }, "r8": { "shape": "round", "widthMm": 6 } },
  "approach": "how it will be painted, for people",
  "lights": [ { "what": "lit sill", "region": [[40, 34], [70, 34], [70, 37.5], [40, 37.5]] } ],
  "passages": [
    { "id": "p01", "what": "first wash: the stone front", "stage": 1, "kind": "wash",
      "region": [[6, 3], [272, 3], [272, 118], [8, 114]],
      "paint": { "pigments": { "ochre": 3, "rawsienna": 1 }, "dilution": "very pale", "swatch": "#efe0bf" },
      "paper": "wet", "edges": "lost",
      "handling": { "hold": "side", "pressure": [0.7, 0.8, 0.6], "direction": 0, "speed": "fast", "load": "flooded" },
      "charges": [ { "pigments": { "sienna": 1 }, "dilution": "pale", "at": [[195, 88]], "brush": "r8" } ] },
    { "id": "p11", "what": "tree shadows", "stage": 3, "kind": "strokes", "brush": "mop", "paper": "dry",
      "paint": { "pigments": { "ultramarine": 3, "rose": 1 }, "dilution": "pale" },
      "strokes": [ { "points": [[50, 38, 0.2], [58, 47, 0.7], [66, 58, 0.9], [76, 78, 0.15]] } ] }
  ]
}
```

Positions are sheet millimetres, x right, y down.

| Field | Meaning |
|---|---|
| `sheet` | `widthMm`, `heightMm` of the sheet |
| `palette` | paints by key (`src/palette/box.mjs`), at most 14 |
| `brushes` | the kit, named as the author likes: `shape` (`round`, `flat`, `mop`, `rigger`) and `widthMm`, the loaded belly's width at full pressure |
| `plan`, `approach` | the author's plan in words, for people |
| `lights` | polygons kept as paper under every passage for the whole painting |
| `passages` | below, in painting order |

A passage:

| Field | Meaning |
|---|---|
| `id`, `what`, `why` | its name, and notes for people and judges |
| `stage` | the order of work. 1 is the first pale washes, 2 the main colours and large masses, 3 shadows and glazes, 4 small touches, 5 darks and accents |
| `kind` | `wash`: an area filled with overlapping strokes (lanes). By default the lanes follow the shape's own flow; a number in `handling.direction` lays them straight at that angle, and `"form"` asks for the shape's flow explicitly. The lanes take the wash's `path`, `pressure` and `mark`, so a wash can curve and swell. Its outline comes out irregular. `strokes`: a few separate strokes. `touches`: short marks scattered as a hand would. `lines`: a line drawn along each of `paths`. `erase`: pencil rubbed out. `lift`: paint taken off with a clean damp brush. `blot`: a tissue pressed on a wet wash to take its water and paint back |
| `region`, `regions` | polygons that place the strokes. They guide the hand and don't clip strokes |
| `paths` | polylines, for `lines` |
| `strokes` | strokes written one at a time: `{points: [[x, y, pressure], ...]}`, with at least two points and a pressure from 0 to 1. An optional fourth number is the hand's speed in mm/s. A stroke may name its own `brush` |
| `count`, `character` | for a group of strokes or touches: how many there are, and `size` (even, varied), `spread` (scattered, clustered, along a line), `denser` (top, bottom, left, right, edges, middle) |
| `paint` | `pigments` in parts, and its strength as either `swatch` (the mix as one wash on white paper) or `dilution` (very pale, pale, medium, strong, rich or dark) |
| `brush` | a name from `brushes` |
| `paper` | `dry`, `wet` or `damp`. `wet` puts clean water down first under the passage's own area, or lays it into the wet passage just before when `into` is set. `damp` is used with `into` |
| `into` | the passage just before, which is still wet. This one is laid in the same sitting |
| `wait` | how far the sheet dries first: `dry` (the default), `damp` or `none` |
| `edges` | `lost`: every edge is soft, because the paint is laid into a damp patch of its own area. `found`: every edge is hard. `mixed` (or `soften`: `top`, `bottom`, `left`, `right`): softens the chosen side (bottom by default for `mixed`) with a damp brush while wet |
| `handling` | `mark` (below), `hold` (upright, side), `start` (point, belly), `pressure` (a list from start to end, and the width follows it; or a word: `light`, `medium`, `firm`, `swell`, `taper`, `fade`, `press`), `path` (straight, curved, s-curve, zigzag, flick, wobble), `direction` (degrees: 0 right, 90 down; or `"form"` to follow the shape), `speed` (slow, medium, fast), `load` (flooded, loaded, damp, dry), `lengthMm`, `look` (a note for people) |
| `charges` | colour dropped in while the passage is wet. It has `pigments`, `dilution`, `brush`, and one drop at each point in `at` |
| `glaze` | `[i, n]`: a note that this is glaze `i` of `n` over one area. It changes nothing on the sheet: a stage 3 passage on dry paper is laid as a glaze |

`handling.mark` names one of 26 brush marks (`src/planner/washes/marks-kinds.mjs`), such as `sweep`, `taper`, `comma`, `drag` or `flying-white`. The mark sets each stroke's pressure, speed, brush angle and water. A passage that writes its own `pressure` is laid as written.

An `erase` passage takes no paint or brush: `widthMm` (0.5 to 10, default 3) and either `strokes` or a `region` that is rubbed in lanes. It needs dry paper.

A `lift` passage sweeps a clean damp brush over paint and lays none: a `brush` (or `widthMm`, default 12), `strokes` or a `region` swept in lanes, `strength` (above 0, up to 1; default 0.9), `feather`, and `wait`: `damp` or `none` for the wash just laid, `dry` for dried paint, where it is weak.

A `blot` passage presses a crumpled tissue on the wash laid just before it, while that wash is wet:

```json
{ "id": "cloud", "kind": "blot", "stage": 1, "into": "sky", "region": [[60, 30], [95, 22], [128, 32], [124, 52], [70, 55]], "widthMm": 18, "handling": { "pressure": "firm" } }
```

| Field | For a blot |
|---|---|
| `region`, `regions` | the area pressed over: the painter sets overlapping presses down inside it until it is covered. The lifted shape has the tissue's torn, soft-crisp edge |
| `strokes` | instead of a region: each is one press `{at: [x, y]}` or a row of presses along `{points: [[x, y], ...]}` (no pressures) |
| `widthMm` | the tissue pad, 3 to 80 (default 18) |
| `handling.pressure` or `strength` | the firmness, said once: `light`, `medium` (the default) or `firm`, or a number above 0 and up to 1. A medium or firm press takes all the free water where it touches; a light one leaves some and touches unevenly |
| `wait` | `none` (straight on, the default) or `damp` (the wash is left a moment first, so more of its paint has settled and stays) |
| `into` | optional: the wet passage it lifts from |

A blot takes no `paint`, `charges`, `brush`, `paper`, `edges`, `soften`, `glaze` or reserve. It soaks up the free water and floating paint, and loose paint by each pigment's staining, so a firm blot takes ultramarine back nearly to paper but leaves a phthalo tint. A blot that touches no wet paint stops the run.

At L3 and L4, a passage may name the shapes traced from the studies by number, with `shapes`, `reserve` and `{along: n}` (`src/painter/script-exec.mjs`).

Limits: a passage has one `edges` setting and wets only its own region. Top-level `lights` stay white for the whole run (use a passage's `reserve` for a temporary mask). `into` only works into the passage just before.

## Beside the script

The model's choice names its script and may also set the drawing: `{"kind": "script", "script": "script.json", "medium": "pen", "ink": "waterproof", "lines": "my-lines.json"}`. `medium` is `pencil`, `pen` or `none`; `ink` is `waterproof` or `soluble`; `lines` says when each prepared line is drawn (before the washes, with a stage, after them or not at all) and can add freehand lines at any level. At L1 and L2 only the model’s own lines are available. At L3 and L4 the prepared drawing starts off. Choose a medium or select the prepared lines you want.

For a freehand pencil mark, put this in `lines.own` inside the drawing choice:

```json
[{ "points": [[60, 40], [72, 54], [80, 56]], "medium": "pencil", "widthMm": 0.35, "dark": 0.35, "when": "before" }]
```

## Validation rules

- Unknown fields and unsupported combinations stop validation, naming the passage and field.
- Brush names are labels: a brush named `mop` with `shape: "round"` is a round. Blade angle and fixed blade hold need `shape: "flat"`.
- `count` and `character` apply to scattered strokes and touches only.
- Written strokes replace regions and paths. Direction, length, path and start controls on a point-written stroke are refused. Point pressures win over a pressure list (reported).
- A `lines` passage follows its paths and takes no region. An `erase` takes width, direction and pressure, no paint or brush. A `blot` refuses every brush and paint field.
- Traced shape numbers are resolved before painting. Sheet tilt is refused.
- A graded wash changes dilution between brush loads. Found edges stay crisp, mixed edges soften the bottom (or `soften`) side with a damp brush, lost edges use wet paper.
- If `swatch` and `dilution` disagree by more than 15 L*, the swatch wins and the passage is reported.
- Scrap calibration: dry marks charge up to 48×, washes and damp passages up to 16×. A brush pressed too lightly to touch its scrap takes its technique's usual charge (`src/planner/config/scrap-swatch.mjs`).
