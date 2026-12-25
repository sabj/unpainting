# What the model gets

The [benchmark](../bench/README.md) has two kinds of painter. Auto plans from the colour studies with code ([how it paints](how-it-paints.md)). A model looks at what it's given and writes a [painting script](painting-script.md). Both get painted by the same engine.

## The levels

| Level | What the model gets |
|---|---|
| L1 | The picture, the script format and painting tips. Blank paper. |
| L2 | L1 plus the three colour studies. |
| L3 | L2 plus named forms, numbered shapes traced from the studies, Auto's plan and Auto's finished painting, and a prepared drawing it can opt into. |
| L4 | L3's inputs in its own sandboxed session, with the painter's `./unpaint` commands, Python and its own files. |
| L4b | L4 with full access to the target's pixels, at most twice Auto's strokes, and L4B Auto's painting to start from when there is one. Kept off the leaderboard. |

L1 to L3 are fixed rounds of conversation. At every level the model can draw its own lines (`lines.own`). From L3 the prepared drawing starts off; the model can turn it on, pick lines and say when they go down. It may place passages by traced shape number. It always hands in its own script.

<img src="img/auto-vs-model-inputs.webp" width="100%" alt="The four images given to Opus at L2, followed by its finished painting of Mittens">

Opus 5.5 at L2, from the 0.5.1 run: Mittens and the three studies on a millimetre grid, then its finished sheet.

## Auto vs a model's script

| | Auto | Model script |
|---|---|---|
| Shapes | cut from the studies | passages the model places in millimetres |
| Mixes | one per wash | one per passage, by swatch or dilution |
| Strokes | lanes filling each shape | strokes the model writes, with its own marks and pressures |
| Order | light to dark | the model's choice |
| Drawing | pencil, or ink on pen pictures | pencil, pen or none; keep, drop or add lines |
| Test paintings | none | half-size looks, within a budget |

<img src="img/auto-vs-model-model-zoom.webp" width="55%" alt="Detail from Codex Sol's L2 painting, including Mittens' eyes, cheek stripes and whiskers">

Codex Sol 6.1 at L2 (0.5.1 run), detail. Its script kept the eye glints and whiskers white with `lights`.

## Looks and time

Each session gets 3.0 units for looks. A look paints the script at half size and shows the model its own dried sheet. A whole look costs 0.3; stopping at a stage or a smaller region costs its share, down to 0.05. The final painting is free.

Each session has 60 minutes. At L4 the model can check a script with `./unpaint plan`, try it with `look`, bring the picture back with `show` and check its budget with `status`.

The model can look at the picture. Its code can't read the pixels or fit strokes to image error, and no judge sees the work before hand-in ([rules](../bench/docs/rules.md)). Mittens is from Sam Jackson's photograph ([credits](../NOTICE)).
