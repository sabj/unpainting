# How it paints

Auto painting Mittens, start to finish. All pictures and counts are from the 0.6 run (commit `e73ecdc4`). A model's [painting script](painting-script.md) picks its own paints, washes, strokes and drawing; the rest is the same.

### 1. Studies

An image model turns the picture into three flat colour studies (big masses, shadows, finer forms) and a pencil drawing, traced into strokes. `prepare/studies.sh`

![The target, then studies 1, 2 and 3](img/how-it-paints/1-target-and-studies.webp)

### 2. Named forms

A local vision model names the things in the picture and SAM cuts each one out. `prepare/named_forms.py`

![Named forms on Mittens: face, ears, eyes, chest fur, paw, background](img/how-it-paints/2-named-forms.webp)

### 3. Seal the target

From the first mark on, the painter can't read the target's pixels ([honesty](honesty.md)). `bench/guard/no-target.mjs`

### 4. Pick paints

Auto picks the few it needs from a box of 16. `src/palette/boxpick.mjs`

### 5. Plan the washes

On toned paper, studies that show the paper have its tone taken out first, because the paper will show through the paint (`src/planner/coarse/study-colour.mjs`). Auto chooses bare paper once from the studies. Named forms guide the washes and leave that choice unchanged. On the open paper, the brush and the spread of wet paint form the edges. Each wash gets a mix. Mittens has 189 shapes and 770 washes. `src/planner/coarse/coarse-plan.mjs`

<img src="img/how-it-paints/3-plan.webp" width="45%" alt="Every planned wash of Mittens as a flat shape of its mix, without water">

### 6. Plan the strokes

Each wash gets the widest brush that fits, laid in side-by-side lanes. Smaller brushes go first, along the edge where the lanes will stop short and into gaps they will leave, and the lanes go through them while they are wet. Mittens has 8,080 strokes. Arrows run from landing to lift, blue first, red last. `src/planner/washes/wash-gesture.mjs`

![Every stroke as an arrow: the whole sheet, and a close-up of the forehead stripes and eye](img/how-it-paints/4-strokes-in-order.webp)

### 7. Test on scrap

Each wash is tried on a scrap of the same paper, to get the dried value right. A dry wash of four or more long strokes is tried as a few of them side by side, any other as one of its own strokes. `src/painter/calibration.mjs`

### 8. Draw

The pencil lay-in goes down before the first wash, other lines just before the wash that needs them. A pen drawing is inked whole first ([ink](ink.md)). `src/planner/drawing/drawing-phases.mjs`

### 9. Paint

The brush puts down water and paint. Each cell of paper tracks water on top and in its pores, and paint floating, settled or soaked in, which gives soft edges, dark rims and granulation. It runs on the GPU ([pigments and paper](pigments-and-paper.md)). `src/physics/sheet.mjs`

### 10. Dry, then glaze

Between sittings the paper dries for real. Each dried wash becomes a see-through layer under the next. `src/physics/km.mjs`

![8 of the run's 48 frames](img/how-it-paints/5-replay.webp)

### 11. Finish

The masking fluid comes off and any closing pen lines go on. `src/painter/stages/finish.mjs`

![Auto's painting beside the target](img/how-it-paints/6-final-beside-target.webp)

It all runs from `src/painter/paint-plate.mjs`. To try it, see [getting started](running.md).
