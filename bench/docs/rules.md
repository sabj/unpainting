# Rules

A model paints the picture through the simulator, the way a person would with a brush and pen. It can look at the picture. Its code can't read it. How paintings are judged: [scoring](scoring.md).

## Levels

Auto (the code planner on its own) paints every picture too. It's the baseline: 1000 on the Elo scale.

| Level | The model gets | How |
|---|---|---|
| L1 | the picture, the [script format](../../docs/painting-script.md), painting tips | chat rounds |
| L2 | L1 + three colour studies | chat rounds |
| L3 | L2 + a prepared drawing (off unless it picks it), named forms, traced shapes, Auto's plan and painting | chat rounds |
| L4 | L3's inputs, in its own sandbox with a shell and the planner tools | open session |

Every level hands in its own painting script. No script = a failed painting (a lost match). The model never sees a judge's score.

## Looks

A look is a real test render of the script so far, dried. Half size for the whole sheet. Here's every look Codex Astra 6.3 took at L4 on Prout, then its final:

![Nine looks and the final painting, with the cost of each](../../docs/img/rules/looks.webp)

A look can also be just a region, painted at full size. The model gets its sheet next to the source and the middle study:

![A region look: the model's sheet, the source and the study on the same millimetre grid](../../docs/img/rules/region-look.webp)

At L4 a look also shows the order of the work, the sheet at 10, 25, 50, 75 and 100% of the strokes:

![Look 8 at 10, 25, 50, 75 and 100% of its strokes](../../docs/img/rules/stages.webp)

## Budget

![The 3-unit look budget and what that run spent](../../docs/img/rules/budget.webp)

- 3 units of looks per try. A whole-sheet half-size look is 0.3, so about ten.
- A region look is full size, so it costs 1.0 × its share of the sheet. A look stopped after a stage costs that share of the washes. Never less than 0.05.
- The final full-size painting costs nothing. Neither do water, strokes or drying.
- 60 minutes on the clock (`--wallminutes 60`), counting only the model's own time. Waiting on the painter doesn't count. Hard stop at 3 hours.
- When the budget runs out, the script as it stands gets painted.
- Safety stops: 10× Auto's water steps, 1,000 tool calls, 20 returns to an earlier choice.

## Eyes only

![Looking at the picture is allowed, reading it with code is not](../../docs/img/rules/eyes-only.webp)

- The model may look at the source, the studies and its looks in its own image viewer.
- The model may not read the subject's pixels with code. At L4 the OS sandbox refuses it, and the run is flagged for a person to check. If the sandbox couldn't hold the pictures, it's disqualified and nothing gets painted.
- Its code can read the data: named forms, the drawing's lines, traced shapes, Auto's plan, each look's numbers and `sheet.png` (its own sheet alone).
- Fitting strokes to the original by image error is cheating.

Each painting also gets a cheat risk from 0 to 1 (`bench/guard/cheat-risk.mjs`). It's only a flag for a person to look. It never changes a score.

## Chat rounds (L1–L3)

- No shell, tools or files (`harness/rounds.mjs`).
- After each look the model gets its own dried sheet on a mm grid, with numbers about the sheet itself. Nothing measured against the source or a study.
- It replies with edits (`add`, `remove`, `replace`, `move`, `set`, `drawing`), then asks for a look or says it's done.
- Saying done with more than half the budget left gets one region look at full size first, so the model sees its fine detail.
- A broken script is sent back once with the reason. Two in a row with no working script ends the try.
- 40 turns max.

## Open session (L4)

- A fresh folder outside the repo, its own home folder, and a network that only reaches the model's own provider.
- Python with numpy, pillow, scipy, scikit-image and opencv, plus `./unpaint plan`, `look`, `see`, `show` and `status`.
- The source is put away when the model plans or looks. `./unpaint show` brings it back for 0.05. Zooms on the source (`./unpaint see`) are free, up to 12.

## Screening

Each model first paints two core pictures at L2. The best go on, keeping at least one per family ([run-sets.json](../run-sets.json) `rounds`).

## What's kept

Each run's `run.json` and `usage.json`: the level, each look and its price, tokens, cost, time, tool use and the commit. Failed runs are kept and scored as lost.

Figures: `python3 scripts/readme/make-rules-figures.py`.
