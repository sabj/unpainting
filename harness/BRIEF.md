# Watercolour painting script: the brief (BRIEF_VERSION)

## The task

Write a painting script for the subject: a JSON list of passages that a simulated painter lays, in order, on a sheet
of cold-press paper, with simulated water, pigment, a loaded brush and drying. The finished sheet is painted at full
size, filmed, and judged as a watercolour of the subject.

LEVEL_GIVEN

## The sheet, the paints, the brushes

- Sheet: `SHEET_W` by `SHEET_H` mm. Every position is in sheet millimetres, x to the right, y down. Every picture you
  are given carries the same millimetre grid (red numbers across: x; blue numbers down: y).
- Paints: `palette` names up to PAINTS_MOST keys from the box (Appendix C).
- Brushes: `brushes` names your own brushes. `widthMm` is the loaded belly's width at full pressure. The kit's widths
  (name: mm) are KIT_LIST. The narrowest belly is 1.2 mm: the rigger has a pressure-dependent
  0.4–0.5 mm point, not a fixed-width hairline. Check the dried mark at native resolution.

## What you answer: the script

One JSON object and nothing else (no words around it, no code fence). Fields, one line each; Appendix A says how
the painter lays each one.

The script:

```
format     "painting-script 2"
sheet      {"widthMm": SHEET_W, "heightMm": SHEET_H}
palette    ["<paint key>", ...]                         at most PAINTS_MOST
brushes    {"<name>": {"shape": "round" | "flat", "widthMm": <mm>}, ...}
lights     [{"what": "<text>", "region": [[x, y], ...]}, ...]          optional; paper kept under every passage
passages   [<passage>, ...]                              laid in this order
subject, author, approach, plan                          optional; text for people, not read by the painter
```

A passage:

```
id         "<unique>"
kind       "wash" | "strokes" | "touches" | "lines" | "erase" | "lift" | "blot"
stage      1 | 2 | 3 | 4 | 5
region     [[x, y], ...]         or  regions [[[x, y], ...], ...]
paths      [[[x, y], ...], ...]                          kind "lines": the polylines the point follows
strokes    [<stroke>, ...]                               strokes written one by one (any kind but erase)
paint      {"pigments": {"<key>": <parts>, ...}, "dilution": "very pale" | "pale" | "medium" | "strong" | "rich" | "dark", "swatch": "#rrggbb"}
brush      "<name from brushes>"                         required except for a wash
paper      "dry" | "damp" | "wet"
into       "<id of the passage immediately before>"
wait       "dry" | "damp" | "none"                       default "dry"
edges      "lost" | "found" | "mixed"
soften     "top" | "bottom" | "left" | "right"            optional selected side on a mixed edge
handling   {<handling>}
count      <number>                                      strokes or touches the painter places in the region
character  {"size": "even" | "varied", "spread": "clustered" | "scattered" | "along a line", "denser": "top" | "bottom" | "left" | "right" | "edges" | "middle" | "none"}
charges    [{"pigments": {...}, "dilution": "...", "at": [[x, y], ...], "brush": "<name>"}, ...]
shapes     [<n>, ...]                                    traced shapes as the region (levels with traced shapes)
reserve    [<n>, ...]                                    traced shapes this passage is laid round (same levels)
widthMm    <mm>                                          kind "erase": the eraser's width (0.5 to 10); "lift": the damp brush's, when no brush is named; "blot": the tissue's (3 to 80)
strength   <above 0, up to 1>                            kind "lift" or "blot": how much is taken
what, why                                               optional; text for people, not read by the painter
```

Unless a passage says otherwise, it is laid on dry paper after everything before it has dried (`paper: "dry"`,
`wait: "dry"`).

Handling:

```
mark       "<one of the 26 marks in Appendix B>"
pressure   [<0..1>, ...] | "light" | "medium" | "firm" | "swell" | "taper" | "fade" | "press"    along each stroke, start to end
path       "straight" | "curved" | "s-curve" | "zigzag" | "flick" | "wobble"
direction  <degrees> | "form"                            0 left to right, 90 down, -45 up to the right; a wash: default "form"
lengthMm   <mm>
hold       "upright" | "side"
start      "point" | "belly"
speed      "slow" | "medium" | "fast"
load       "flooded" | "loaded" | "damp" | "dry"
look       "<text>"                                      for people
```

A stroke (one of these forms; any of them may add `"brush": "<name>"` and `"pressure"`, a list or a word):

```
{"points": [[x, y, pressure], [x, y, pressure, speed], [x, y], ...]}   2 or more points; speed in mm/s, optional
{"from": [x, y], "direction": <deg>, "lengthMm": <mm>, "pressure": [...], "path": "..."}    from its start
{"at": [x, y], "direction": <deg>, "lengthMm": <mm>, "pressure": [...], "path": "..."}      from its middle
{"along": <n>}                                                   down traced shape n's long axis (levels with traced shapes)
```

The drawing, beside the script (where it goes: "How you answer", in your level's block):

```
medium     "pencil" | "pen" | "none"                     the drawing laid before the washes
ink        "waterproof" | "soluble"                      the pen's ink
lines      {"format": "lines-edit 1", "own": [{"points": [[x, y], ...], "medium": "pen" | "pencil", "widthMm": <mm>, "dark": <0..1>, "when": "before" | "after"}, ...]}
```

## Example passages

Neutral examples of the format, not of this subject: every field is one the painter reads.

1. Broad wet-in-wet sky/background with a `38 mm` flooded mop, followed immediately by a damp `into` colour drop (no dry overlap stripes, soft luminous transitions):

```json
[
  { "id": "p01", "what": "example: broad flooded mop wet sky wash", "stage": 1, "kind": "wash",
    "brush": "mop", "paper": "wet", "edges": "lost",
    "region": [[6, 6], [274, 6], [274, 96], [6, 96]],
    "paint": { "pigments": { "cerulean": 2, "ultramarine": 1 }, "dilution": "pale", "swatch": "#b9cfe3" },
    "handling": { "direction": 0, "load": "flooded", "speed": "fast", "hold": "side", "start": "belly" } },
  { "id": "p02", "what": "example: soft cloud shadow dropped wet-in-wet into p01", "stage": 1, "kind": "wash",
    "brush": "flat", "into": "p01", "wait": "damp", "paper": "damp", "edges": "lost",
    "region": [[90, 32], [230, 28], [225, 68], [85, 72]],
    "paint": { "pigments": { "ultramarine": 2, "rose": 1, "sienna": 1 }, "dilution": "medium", "swatch": "#8b8ca6" },
    "handling": { "direction": -6, "load": "loaded", "speed": "medium", "hold": "side" } }
]
```

2. Shaped dry strokes (written point by point, placed by start/direction, or along a traced shape):

```json
{ "id": "p07", "what": "example: three strokes in one passage", "stage": 3, "kind": "strokes",
  "brush": "r10", "paper": "dry", "wait": "dry", "edges": "found",
  "paint": { "pigments": { "ultramarine": 2, "sienna": 1 }, "dilution": "medium", "swatch": "#6f7a8c" },
  "handling": { "mark": "comma", "path": "curved", "load": "loaded", "speed": "medium", "hold": "upright", "start": "point" },
  "strokes": [
    { "points": [[60, 40, 0.1], [66, 46, 0.5, 40], [70, 54, 0.9, 30], [71, 63, 0.8, 50], [68, 71, 0.4, 90], [62, 76, 0.05, 140]] },
    { "from": [90, 50], "direction": 70, "lengthMm": 18, "brush": "r4" },
    { "along": 12, "brush": "r4" }
  ] }
```

3. Directional fine-stroke texture over an underwash (`kind: "strokes"` with `region` and `count`):

```json
{ "id": "p11", "what": "example: directional fine-stroke texture over an underwash", "stage": 4, "kind": "strokes",
  "brush": "rigger", "paper": "dry", "wait": "dry", "edges": "found",
  "region": [[70, 90], [140, 88], [136, 138], [68, 134]],
  "count": 90,
  "paint": { "pigments": { "sienna": 2, "umber": 1 }, "dilution": "medium", "swatch": "#7d644e" },
  "handling": { "direction": 72, "lengthMm": 6, "mark": "taper", "load": "loaded", "speed": "medium", "hold": "upright", "start": "point" },
  "character": { "size": "varied", "spread": "scattered", "denser": "none" } }
```

4. Clustered hand touches (`kind: "touches"`) and multi-point linear structure (`kind: "lines"`):

```json
[
  { "id": "p12", "what": "example: clustered foliage or masonry touches", "stage": 4, "kind": "touches",
    "brush": "r4", "paper": "dry", "wait": "dry", "edges": "found",
    "region": [[144, 72], [192, 74], [190, 118], [142, 116]],
    "count": 55,
    "paint": { "pigments": { "sapgreen": 2, "umber": 1 }, "dilution": "strong", "swatch": "#566345" },
    "handling": { "direction": 15, "lengthMm": 6, "mark": "touch", "load": "loaded", "speed": "medium", "hold": "upright", "start": "point" },
    "character": { "size": "varied", "spread": "clustered", "denser": "bottom" } },
  { "id": "p13", "what": "example: fine multi-point structural lines", "stage": 5, "kind": "lines",
    "brush": "rigger", "paper": "dry", "wait": "dry", "edges": "found",
    "paths": [[[148, 86], [156, 86], [164, 87]], [[152, 86], [152, 98]]],
    "paint": { "pigments": { "umber": 2, "ultramarine": 1 }, "dilution": "dark", "swatch": "#383432" },
    "handling": { "pressure": [0.3, 0.7, 0.4], "load": "loaded", "speed": "medium", "hold": "upright" } }
]
```

In Example 1, `p01` wets its own footprint first and glides across in broad flooded passes (`mop` at `38 mm`), and `p02` drops into the still-damp sheet (`into: "p01"`, `wait: "damp"`) so the two hues merge softly without hard stripes. In Example 2, the first stroke is written point by point with pressure and speed, the second is placed by start/direction/length as a `comma` mark with `r4`, and the third runs down traced shape 12's long axis (only where traced shapes are given). Example 3 places 90 varied tapered strokes along 72° inside the region, working round `lights`, without typing points one by one. Example 4 clusters 55 varied `touch` marks weighted toward the bottom of its region (`p12`) and draws two multi-point structural paths with the rigger's point (`p13`). `mop`, `flat`, `r10`, `r4` and `rigger` are brushes the script names in `brushes`.

## Budget and rules

- Looks: LOOKS_MOST look units for this try, enough for LOOKS_WHOLE looks of the whole script. A whole look paints your
  script for real on a small sheet (the same millimetres, half the cells across), dries it, and shows you your own
  sheet. A whole look costs 0.3 units. A region look paints at the full-size sheet and returns a zoomed millimetre crop
  showing the native source crop beside your dried sheet crop at the exact same sheet-mm bounds; it costs 1.0 times the
  box's share of the sheet area (`boxArea / sheetArea`). A stage limit multiplies that price by the share of compiled
  washes through that stage; every look costs at least 0.05. The full-size final is not charged. Water, strokes,
  passages, waits and dryings are not charged.
- Native source views: where the source exceeds one native tile, overlapping native-resolution tiles (up to 9, each at
  most 1568 px on its long side, never upscaled, labelled with its sheet-mm box and grid) are given alongside the whole
  picture. You may also request up to 12 free native source zooms per try (0 look units; image only, no measurements —
  see "How you answer").
- In fixed rounds, saying `done` with more than half the look budget unspent requires a successful native detail
  crop of the current script and drawing through its final stage. A crop already returned to you can satisfy this.
  Otherwise the harness spends the normal budget on the highest-detail affordable region and sends its image before
  accepting completion. Inspect it, revise if needed, then answer again. Repeating `done`, a failed crop, or clock
  expiry cannot satisfy this requirement. Edits invalidate the earlier script receipt.
- Time: WALL_MINUTES minutes of author time. Time spent waiting for the harness is outside that clock.
  A separate elapsed-time limit keeps the try from running indefinitely. When either clock
  runs out, the last script that compiled is painted.
- A script that cannot be read or laid is refused with the reason: a paint not in the box, more than PAINTS_MOST
  paints, a brush not in `brushes`, a `kind` or `paper` not listed above, a passage with no region, strokes or paths,
  a traced shape where none are given. Everything else is laid as written.
- Pictures are for your eyes only: no code may read their pixels. No score, judgment or measurement against the
  subject or a study is shown to you at any point.

<!-- PAINTING TIPS -->
## Painting tips

The tips are painters' practice, given at every level alike. None of it is checked; any of it may be set aside.

Brushes and wet-in-wet washes:

- Broad connected areas (sky, background, ground, water, or an initial light veil across a large passage): reach for the
  `38 mm` mop or `25.4 mm` flat where it fits, laid on wet paper (`paper: "wet"`, `edges: "lost"`, `load: "flooded"`).
  A narrow brush on dry paper turns a big sky or background into visible stripes and hard seams;
  a broad mop on an attained wet bed can join the wash; inspect the dried result for seams.
- Wet-in-wet gradients and colour shifts: instead of one flat monotone wash, immediately chain a second wash or shaped
  strokes into it while damp (`into: "<prev id>"`, `wait: "damp"`, `paper: "damp"`, `edges: "lost"`). This is the
  cleanest way to build soft clouds, atmospheric depth, sunlit-to-shadow transitions, and glowing fur or foliage masses.
- Match brush width to the passage, not the subject label: a broad cheek, chest, or animal base wash can use a `17–25 mm`
  round or flat; use smaller rounds (`13, 10, 7 mm`) for modelling and damp drops, and `3 mm` or the rigger for crisp
  accents.
- Preserving bright whites (blank-paper highlights, clouds, white fur, sunlit walls): declare key white areas in the
  top-level `lights` array (`"lights": [{"what": "white bib", "region": [[x,y], ...]}]`) or shape your base wash
  polygon cleanly around them. Reserve catchlights and crisp paper-white highlights from the opening wash;
  later accents cannot restore paper under a dark wash.
- Light freehand sketch on blank paper (optional): when no prepared drawing is on the sheet, you may lay a few light
  placement lines of your own before the washes using `lines.own`, e.g.
  `{"format": "lines-edit 1", "own": [{"points": [[105, 160], [122, 156], [134, 162]], "medium": "pencil", "widthMm": 0.35, "dark": 0.35, "when": "before"}]}`.

One way to paint a soft form (a face, fur, an animal, hair, a figure, clothing; the sky or background as one form):

1. One connected base wash over the whole form, its lights reserved, hard only at the form's outer silhouette: its
   lightest painted value, `paper: "wet"`, `edges: "lost"`, flooded, direction along the form's long axis.
2. Darker shapes dropped in while it is damp: the form's darker masses as their own shapes with lost edges, written
   straight after the base wash (`into`, `wait: "damp"`), a step darker, following the form (fur growth, round a
   cheek, the fall of hair or cloth).
3. After drying, feathered glazes, each smaller than the last (`wait: "dry"`, `edges: "lost"`), to bring the shadow
   side to its value.
4. After the sockets, nose plane and silhouettes are established, articulate lids, mouth and fingers with local
   dried glazes. Add selected crisp rigger accents only after those landmarks read (`paper: "dry"`,
   `edges: "found"`, strokes placed point by point). Vary fur, hair, hatching or rigging marks along their forms.

### Matching the source's mark scale across three scales (Macro, Meso, Micro)

Judge brushwork density, edge crispness and mark width directly from the source at 1:1 on your sheet millimetre grid:
inspect the native-resolution source tiles given at the start, and use free `see` source zooms (`{"see": [x0, y0, x1, y1]}`
in fixed rounds or `./unpaint see x0,y0,x1,y1` in open sessions — 0 look units, up to 12 per try) to check the source's
actual marks at 1:1 before deciding a passage's scale (alongside the sheet-scale calibration in your level block when
given). Where the source is broad wet wash and open paper, keep your passages broad, wet and economical. Where the
source carries articulated structural planes and fine directional brushwork, match that mark scale at 1:1 through real
watercolour technique. **More detail than the source shows—or marks smaller than a real brush can make—is wrong**, just
as collapsing articulated structure into a handful of flat slabs is wrong.

Build the painting in order across three physical scales (light to dark, broad to fine):

1. **Macro (Stages 1–2 — connected washes and reserves):** Reserve crisp paper whites (`lights`) from the opening wash.
   Lay broad luminous underwashes with the mop, flat or large round (`paper: "wet"`, `edges: "lost"`, `load: "flooded"`),
   chaining wet-in-wet colour shifts (`into`, `wait: "damp"`). Never rebuild an open sky, water or broad ground from
   small dabs.
2. **Meso (Stages 2–3 — interlocking planes and sub-forms):** Where a mass turns in light or divides into smaller
   structure—walls, roof slopes, arches, openings, cliff strata, buttresses, drapery folds, facial planes, canopy
   clusters—model those interlocking sub-forms with medium brushes (`6–17 mm`), lost internal turns and found outer
   silhouettes, rather than leaving one giant flat slab with a few late accents on top.
3. **Micro (Stages 4–5 — directional fine brushwork matching source scale):** Where the source actually shows fine
   directional marks or crisp small structure (coat or fur growth, hair, feathers, foliage clusters, masonry courses,
   stone grain, roof tiles, water ripples, window mullions, rigging, twigs, whiskers, fissures), use all native script
   primitives so fine work reads as skilled brushwork rather than flat underwash plus isolated dots:
   - `kind: "strokes"` with `region`, a fine brush (`rigger` or `2–3 mm` round), `handling.direction` aligned to local
     form, growth or strata (split regions where direction turns), `handling.lengthMm` matched to the source's marks
     (keep most strokes at least ~2× as long as the brush is wide so each lays a true brushstroke rather than a
     pinprick), and varied Appendix B marks (`"taper"`, `"reverse"`, `"grass"`, `"comma"`, `"hatch"`,
     `"flying-white"`, `"drag"`) with `character: { "size": "varied", "spread": "scattered" | "clustered", "denser": "..." }`.
     Choose `count` from the region's area and the source's visible mark density—neither starving textured areas to a
     dozen isolated ticks nor crowding open washes with mechanical fill.
   - `kind: "touches"` with `region`, `count` and `character: { "size": "varied", "spread": "clustered" | "scattered" }`
     where the source shows organic clustered hand touches (foliage clusters, stone grain, masonry rhythm, water
     sparkles).
   - `kind: "lines"` with multi-point `paths` (using the `rigger` or fine round) for deliberate linear structure
     (mullions, arches, eaves, rigging, branches, whiskers, fissures); never trace source edges mechanically as uniform
     hairlines.

Real brush physics and human-plausible craft:

- Every mark is a physical brushstroke from your kit (narrowest belly `1.2 mm`; the rigger's pressure-dependent point
  reaches `0.4–0.5 mm`, never finer). Avoid sub-`1.2 mm²` tip-only pinpricks (which land without a wet bed and hardly
  show); a dot or dab is a chosen accent, not a fill method.
- Let watercolour technique carry texture alongside directional strokes: wet-in-wet blending, transparent glazing,
  dry-brush broken colour (`load: "dry"` with `"drag"` or `"flying-white"`), negative painting around reserved lights,
  and lost-and-found edges. Never use dot grids, uniform stipple or pixel-by-pixel fills.
- Fine directional strokes only read when Stage 1–2 underwashes stay luminous and Stage 4 marks step clearly darker
  (`medium`/`strong`) than the dried ground underneath—painting `very pale` same-hue marks over an already-dark
  underwash vanishes into the wash. For small local shadows over a warm ground, avoid dropping a wet cool wash with a
  wide brush (which pools into a muddy blotch); use a tightly fitted dry glaze or fine brush instead.

Order and edges:

- Each layer darkens what is under it: `paint.swatch` sets single-layer lightness on white paper and overrides
  `paint.dilution` (a dark swatch with `dilution: "medium"` still lays near-black over an underwash). Check that the
  layers together reach the darkest value wanted at that spot.
- The usual order over the whole sheet: reserve the lights and lay the broad washes, then mid-values and shadow
  glazes, then the selected darks. Light to dark, because a dark cannot be taken back.
- Hard at the outer silhouette of a figure or animal against the background; soft or lost across internal borders
  (cheek to hair, face to neck, muzzle to cheek). A cloud's lit top is usually reserved as paper, not outlined.
- What tends to read as made by a machine: a hard dark shape per feature; a mix per little patch; outline-and-fill;
  rows, grids or even spacing; thousands of specks, dot grids, or identical stamped marks; blobs that belong to nothing;
  a flat, evenly toned slab standing in for an articulated form.

Shaping a form with the brush:

- A brush is as wide as it is pressed, and a stroke changes as it travels: one stroke, or two or three, can make a
  form. Write the points along the form, with the pressure low where the brush lands on its point or lifts off, high
  where it presses onto its belly.
- A leaf or a petal: land on the point, press through the middle, lift back to the point, along a slight curve
  (`"pressure": "swell"`, or the points written out). A wet belly and a dry, broken tail: slow where it is pressed,
  fast as it lifts (a speed at each point).
- A wedge of shadow: `"mark": "wedge"`. A comma or a hook: `"comma"`, `"hook"`. A fold of cloth: `"ribbon"`. Paper
  sparkling through a dry stroke: `"drag"` or `"flying-white"` with `"load": "dry"`, `"speed": "fast"`.
- A rock: a pale stroke over its top, a darker one along its middle, the darkest along its foot, pressed on the shadow
  side and lifted out along the ground as its cast shadow, the later ones `into` the earlier with `wait: "none"`. A
  mass of foliage: four or five leaf strokes fanned from the root (`"mark": "leaf-group"`). A sleeve: two or three
  strokes down the arm, each following a fold.
- A wash for what is big, flat and quiet (sky, ground, water, a wall, the first light over a whole figure); shaped
  strokes for anything with a shape of its own (a leaf, a fold, a rock, a hull, a sleeve, the wedge of a shadow), for
  shadows and for darks. Strokes in the order a hand travels: one area before the next, long strokes before short.

Reviewing looks, incremental stages, and feature detail:

1. **Stage 1 — opening wash and reserves:** inspect the opening drawing if used, let it set, protect catchlights
   and crisp paper-white highlights, then lay broad pale connected washes. Inspect the dried first-wash look.
2. **Stage 2 — turning forms:** build the large warm and cool planes and subordinate masses over what actually dried.
3. **Stage 3 — connected mid-values:** establish sockets, the nose plane, major architectural shadows, and hand/figure
   silhouettes, or equivalent subject landmarks. Connect their mid-values to the larger form; the landmarks must
   already read before crisp accents arrive. Inspect the dried Stage 3 look.
4. **Stage 4 — local dried glazes:** articulate lids, mouth, fingers, windows, or equivalent subject landmarks in local
   glazes over dry paint. Preserve the connected structure established in Stage 3. Inspect the dried Stage 4 look.
5. **Stage 5 — selected crisp accents:** add rigger accents, rigging, whiskers, or hatching where the subject calls for
   them. Let earlier glazes dry first. Complete the developed landmarks with selected marks rather than introducing
   eyes, nose, mouth and hands together at the end.

Choose two or three source landmarks before authoring — checking each at 1:1 with the native source tiles or a free
`see` zoom — and follow the same landmarks through the stage looks and 10%, 25%, 50%, 75%, 100% playback. Each stage
should show their development. Because whole looks paint at half resolution, inspect **2–3 zoomed native detail crops**
across distinct focal and textural zones (`{"region": [x0, y0, x1, y1]}` in fixed rounds, or `./unpaint look --region x0,y0,x1,y1`
in open sessions): both pair your native dried crop directly beside the full-resolution source crop at matching
sheet-mm bounds, priced by the box's share of the sheet area. Judge real dried brush width, edge crispness and 1:1 mark
scale against the source. After a look, name a visible defect and its passage ID, then repair the earliest weak stage.
When a region look exposes defects in a focal zone (repeating openings, arches, eaves, cornices, mullions, or fine
texture), refine them with fine brushes (`rigger` or `2–3 mm`) and re-inspect that same focal zone at native resolution
after editing before moving on or declaring `done` while look budget remains. Keep enough look budget to inspect
consequential passage or drawing edits before completion.
<!-- END PAINTING TIPS -->

## Appendix A: how the painter lays each field

Kinds and strokes:

- `kind: "wash"`: overlapping lanes over the region, with the passage's `brush`, or, when it names none, the brush of
  `brushes` nearest a third of the region's width across the lanes. `handling.direction` in degrees: the lanes run
  parallel that way. `"form"`, or no direction: the lanes run along the shape's own flow, its long axis bent along its
  middle line, narrowing where the shape narrows. `handling.path` bends every lane the same way. A `handling.pressure`
  list, or the words `swell`, `taper`, `fade`, `press`, runs along each lane; otherwise the lanes are even, at the
  highest value of the pressure (at least 0.6). With no pressure list, `handling.mark` lays each lane as that mark.
- `kind: "strokes"` / `"touches"`: `count` strokes or short touches placed in the region by `character`, each along
  `handling.direction`, `lengthMm` long (when not given, set by the mark and the brush), bent by `handling.path`.
- `kind: "lines"`: the brush's point along each of `paths`.
- `strokes` in a passage of any kind are laid as written, in place of the strokes the kind would place.
- A stroke given by `points` is laid as written: its width follows the pressure at each point, its pace the speed
  where given (about 20 mm/s slow, 60 usual, 150 and over fast), with a round belly of its brush's width. A point
  without a pressure takes it from the stroke's `pressure` (by its length along the stroke), else 0.7.
- A stroke given by `from` or `at` takes its own `direction`, `lengthMm`, `pressure` and `path`, else the passage's.
- `handling.mark` gives each stroke the painter places (a stroke given by `from` or `at`, and the strokes of
  `count`) the mark's own pressure, speed, blade and water. It is not used for strokes given by `points`, or when the
  passage gives a `handling.pressure` list (then that list is laid). A wash: see `kind: "wash"`. A flat's blade is laid by the marks
  `sweep`, `wedge`, `ribbon`, `drag` and `edge`.
- Pressure words, start to end: `light` 0.2, 0.45, 0.4, 0.15; `medium` 0.25, 0.7, 0.6, 0.15; `firm` 0.35, 0.95,
  0.85, 0.2; `swell` 0.15, 0.6, 1, 0.6, 0.15; `taper` 1, 0.8, 0.5, 0.15; `fade` 0.6, 0.5, 0.35, 0.15; `press` 0.15,
  0.5, 0.85, 1.
- `{"along": n}` becomes points down shape n's long axis, at pressure 0.6.
- `region`, `regions` and `shapes` place the strokes; they guide the hand and are not a clip.
- `handling.hold: "side"` lays the belly, its width steadier. `start`: where the brush lands. `speed: "slow"` adds
  points and a waver.
- Every stroke has a small seeded irregularity of place, angle, length and pressure.

Water, paper and layers:

- Flooded-bed attainment is measured, not guaranteed by `handling.load: "flooded"`. Use the reported attained bed;
  if the requested flooded bed cannot be held, the actual bed and downgrade must be reported. Calibrate and judge
  the attained bed separately from the brush's water load; a requested flood is not evidence of glossy paper.
- Reserve edges have distinct jobs: protected edges retain crisp paper-white lights; only explicitly softened
  reserve edges may receive clean-water softening. A wet bed alone does not authorize softening every reserve edge.
  Keep catchlights protected and place soft transitions in the neighboring painted form.

- `paper: "dry"`: the paper and everything under it dry.
- `paper: "wet"` with no `into`: clean water over the passage's own footprint first, then the paint.
- `paper: "wet"` with `into`: the paint goes into the passage just before while it still shines.
- `paper: "damp"` with `into`: laid beside or into the passage just before as it loses its shine.
- `into`: only the passage immediately before can still be wet; every earlier passage is dry.
- `wait`: how far the sheet dries before this passage: `dry` (everything dried), `damp` (the passage before has lost
  its shine), `none` (straight on).
- `edges: "lost"` on dry paper: laid into a damp bed of clean water under its own footprint, all its edges soft.
  `"found"`: all its edges as laid. `"mixed"`: edges as laid unless `soften: "top" | "bottom" | "left" | "right"`
  selects one side for clean-water softening. Use `soften` only with a mixed edge.
- `charges`: a dab of its own mix dropped into the passage while wet, one at each `at`, with its own brush if named.
- `handling.load`: the brush's water: `flooded`, `loaded`, `damp`, `dry` (dry brush).
- `glaze: [i, n]`: recorded as glaze i of n; a stage-3 passage on dry paper is laid as a glaze.
- `paint.swatch`: the mix as one wash on white paper; its lightness sets the strength (else `dilution`). A passage
  over dried paint darkens it: paint cannot lighten what is under it.
- `lights`: polygons kept as paper under every passage for the whole painting: no wash lane runs through one and no
  touch is set in one. A light cannot be painted later. `reserve` keeps paper round one passage only.
- Lifting paint out, two ways; neither lays paint or takes `paint` or `charges`.
  `kind: "blot"` presses a crumpled tissue on the wash just laid, while it is still wet, and takes its water and most
  of its paint back: a cloud lifted out of a wet sky, a soft light in a wet wash. Its edge is the tissue's, torn and
  soft-crisp, not the outline you give. Give a `region` to press over, or `strokes` that are each one press
  `{"at": [x, y]}` or a row of presses `{"points": [[x, y], ...]}`; `widthMm` is the tissue pad (3 to 80, default 18);
  firmness is `handling.pressure` `"light" | "medium" | "firm"` (default medium) or `strength` (above 0, up to 1), one
  of them; `wait` is `"none"` (straight on, the default) or `"damp"`. It takes no `brush`, `paper` or `edges`. It
  comes straight after the wet passage it lifts from (`into` may name it), and a wash laid after it `into` that
  passage still goes in wet-in-wet. A firm blot brings a non-staining paint (ultramarine, cerulean, the earths, the
  cadmiums) back close to paper; a staining one (the phthalos, hansa, rose, sap green) keeps a clear tint; paint
  already dried underneath stays. A tissue that touches no wet paint stops the run.
  `kind: "lift"` sweeps a clean damp brush over the paint: `brush` (or `widthMm`, default 12), `strokes` of `points`
  or a `region` swept in lanes, `strength` (default 0.9), and `wait` `"damp"` or `"none"` for the wash just laid or
  `"dry"` for dried paint. On dried paint it is weak: a soft light, never back to paper.
- `kind: "erase"` rubs out pencil only: no paint, brush or wet paper; `widthMm` the
  eraser (default 3), and either `strokes` of `points` (pressure 1 a firm rub) or a `region` rubbed in lanes at one
  `handling.pressure`. Before any wash a firm rub takes most of the pencil off; under a dried wash far less.
- `stage`: 1 to 5, the order of the replay's value steps. A look `{"until": n}` stops after stage n.
- The drawing: `medium` `none` lays no visible drawing; when a prepared drawing is given, it remains available as a
  structural reference for wash boundaries and brushwork even when not inked visibly. `lines` of your own are drawn
  where you put them, `before` the first wash or `after` the washes, at the width and darkness given.

## Appendix B: the marks (`handling.mark`)

- `sweep`: a loaded flat held square, even pressure, slow, carrying a bead along its lower edge
- `taper`: lands on the point, swells on the belly, eases, swells again, lifts off to a point
- `reverse`: pressed down where it lands, drawn out and lifted to a fine point
- `leaf`: lands on the point, presses to the belly through the middle, lifts back to the point
- `comma`: pressed round head, then the tail pulled off round a curve, thinning as it speeds up
- `teardrop`: the belly pressed and held a moment, then pulled straight back to a point
- `dot`: the point set down and pressed while the hand turns a little, then lifted
- `touch`: a short stroke laid on the belly, a little drag, lifted blunt
- `line`: the brush upright and light, the pressure breathing a little, drawn steadily
- `edge`: the blade drawn along its own length, a line as thin as the blade
- `wedge`: a flat held at a slant and pulled a short way, pressed at the start and eased off
- `swell`: the pressure rises and falls three times along a long turning stroke, the last lift to a hair
- `ribbon`: a flat held at one angle along an S, broad where the path crosses the blade, thin where it runs along it
- `contour`: the belly run along a curved edge, pressed at both ends and eased between, leaving a crisp rim
- `hook`: drawn down, paused and pressed at the turn, then flicked out sharply to a point
- `bar`: the tip hidden by a small reverse at the landing, pressed at both ends, lighter between
- `hatch`: a few short strokes side by side in one direction, each landed with a press and lifted quick
- `scumble`: one scrubbing stroke of a half-dry brush, turning back on itself, the pressure rising and falling
- `drag`: a nearly dry flat pulled fast across the tooth, catching only the hills of the paper
- `flying-white`: a round with little water swept fast round a curve, the hairs streaking apart as it empties
- `grass`: pressed at the root and flicked upward, curving, fast enough to lift to a hair
- `leaf-stem`: the point drawing the stem, then pressed into the leaf and lifted to its tip
- `branch`: heavy at the butt, eased and pressed again at each joint; twigs drawn off the joints, each lighter
- `s-stroke`: bends one way then the other, swelling on each bend and thinning where it changes
- `ring`: one turn of the arm, pressed at the start, breathing round, running dry and breaking up as it closes
- `leaf-group`: three belly-first leaves from one point, fanned, each its own length and press

## Appendix C: the paint box

PAINT_LIST
LEVEL_DATA
