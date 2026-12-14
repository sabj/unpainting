# Ink and pencil

Some pictures are pen and wash, some have a pencil lay-in, some have no drawing at all. Each run also saves the line layer (`ink.jpg`) and the wash layer (`wash.jpg`) next to `painting.png`.

![Drawing decomposition on Yale Rosewalk and Prout's Laundresses: target, extracted and traced lines, pen lay-in, wash layer, finished painting](img/ink-decomposition.webp)

## Getting the drawing

All of this happens before painting ([prepare](../prepare/README.md)):

1. `prepare/vision/classify-medium.py` measures how much of the picture is pen line, pencil or plain wash. A pure watercolour gets no pen outlines.
2. `prepare/studies.sh` asks Qwen-Image-Edit to redraw the picture as lines: `e6` for ink, `l1` for a light pencil lay-in (prompts in `prepare/prompts/`). `prepare/choose_layin.py` picks the cleanest seed.
3. `prepare/vision/trace-drawing.py` traces it into strokes in millimetres, `prepare/vision/tag-medium.py` tags ink vs pencil, and `prepare/vision/order-strokes.mjs` orders them one object at a time.

![Guardi and Tiepolo: original, Auto's opening pen drawing, first washes, wash layer, finished painting](img/ink.webp)

## Pen and pencil on the sheet

`src/physics/pen.mjs` is a dip pen after Kim et al. ([reading list](reading-list.md)). Slow strokes go down wide and dark, fast ones thin. A fresh dip lays a rich line that thins and skips on the paper's tooth until the next dip. Black ink is waterproof once dry. Sepia ink rewets and runs into clean water. Graphite (`src/physics/pencil.mjs`) mostly stays put under washes; a wash picks up a little of its loose dust.

Auto inks a pen drawing whole before the first wash. A pencil drawing goes down in phases: the lay-in first, other lines just before the wash that needs them (`src/planner/drawing/drawing-phases.mjs`).

![Dip-pen lines at different speeds, soluble ink pulled by water, ink over a dried wash](img/technique-inking.webp)

## Options

| Option | What it does |
|---|---|
| `--outlinemedium auto\|ink\|graphite` | ink or pencil for pictures with a drawing |
| `--inkrecipe wash` | pen-and-wash preset: opening ink, matched darkness, closing accents |
| `--drawing first\|both\|last\|none` | when lines go down relative to the washes (`--drawingonly 1` skips the washes) |
| `--inkfast auto\|1\|0` | whether the opening ink dries and sets before the first wash |
| `--inkdarkmatch c`, `--inkdarkcap c` | calibrate ink darkness on scrap against the target's firm lines |
