# Rules

The model paints the picture as a person with a brush and pen would, through the simulator. It looks at the picture. Its code never reads it. Scoring is in [scoring](scoring.md).

## Levels

Auto is the code planner working alone. Its painting is the baseline for each picture. Every model session starts fresh.

| Level | What the model gets | How it works |
|---|---|---|
| L1 | The source, the [script format](../../docs/painting-script.md) and painting tips | Fixed rounds |
| L2 | L1 plus three colour studies to look at. Neither level has a prepared drawing, named forms or traced shapes | Fixed rounds |
| L3 | L2 plus a prepared drawing, named forms, traced shapes, and Auto’s plan and finished painting. The drawing starts off | Fixed rounds |
| L4 | The same inputs and drawing choice as L3 (runs independently of L3) | An isolated shell with the shared planner and painter toolkit |

Comparing L4 with L3 shows the effect of tools alone. The five core pictures run every level. The other ten run Auto and L2.

## The same at every level

- The model hands in its own painting script rather than submitting bare planner settings or Auto's plan directly. One shared toolkit spans the levels: L4's open session may use planner and study-analysis tools to author its script, while L1–L3 are limited by round rules. A session that hands in no script counts as a failed painting.
- No score, verdict or critique is shown to it.
- The paper is a quarter sheet in area, in the picture's proportions. The simulator, the paint box, the brushes, the judges and the scoring never change.
- A choice that only risks a worse painting gets a warning and is not refused.

The model chooses up to 14 paints and any freehand pen or pencil lines (`lines.own`). Pen ink can be waterproof or soluble. At L3 and L4 it may also choose which prepared lines to draw before, during or after the washes.

## Budget

Each try gets 3.0 units for test paintings (a whole half-size look costs 0.3, so about ten looks) and 60 minutes on the clock (`--wallminutes 60`). In fixed rounds the clock counts the time a model command spends on replies. At L4 it counts the time in the session outside pending harness requests. Both have a separate three-hour elapsed limit at the standard setting.

- A test painting, also called a look, is the script painted for real at half size and dried. The whole sheet costs 0.3. A full-size painting would cost 1.0. A look that stops after a stage, or covers only a region, costs its share, and never less than 0.05.
- The full-size final painting is made after the model hands in, and costs nothing.
- How the model paints is never charged. Water, strokes, waits and drying are free.
- Two limits stop a run that has gone wrong. They are not budgets. A painting that needs more than ten times the water steps Auto needs for that picture is stopped and not scored. An open session is asked to hand in at 1,000 tool calls, and it cannot go back to an earlier choice more than 20 times.
- When the units or the clock run out, the script as it stands is painted. That is not a failure, unless no script ever worked.

## The fixed conversation (L1 to L3)

This is a conversation with no shell, tools or files (`harness/rounds.mjs`).

- The brief, the level's data and the pictures are sent once. The model answers with its whole script.
- After each look it is sent its own dried sheet, on a millimetre grid, with the plan in numbers. It is never sent the picture beside it, or any measurement against the picture or a study.
- It answers with edits (`add`, `remove`, `replace`, `move`, `set`, `drawing`). Then it either asks for its next look (the whole sheet, one stopped at a stage, or a region) or says it is done.
- A script or edit that does not work is sent back once, free. If a second one in a row fails and there is no working script yet, the try ends. Otherwise the last working script is painted.
- At most 40 turns.

## The open session (L4)

The model works in an independent sandbox, in a fresh folder outside the repository, with a home directory of its own. It has a shell, a fixed set of Python tools (numpy, pillow, scipy, scikit-image and opencv), planner helper tools for authoring its script, and the painter's commands: `./unpaint plan` (checks the script, free), `look`, `show` and `status`. Every model gets the same tools and budget.

- The sandbox keeps the repository, the picture list and other sessions out of reach. The network lets through only its own provider's hosts.
- Pictures are for looking at. They are the original, the three studies, Auto's painting, and each look's `beside.png` and `stages.png`. Only the model tool's own image viewer can read them. The sandbox refuses a script, `cat`, copy, link or move.
- The input pictures are put away when the model plans or looks. `./unpaint show` brings the original back for 0.05 of a unit. A study is free.
- A script may read the named parts, the drawing's lines, the traced shapes, Auto's plan, the numbers and plan from each look, `sheet.png` (its own dried sheet alone) and its own files.
- The harness checks the sandbox before starting the session. `npm run paint -- SUBJECT preflight --author KEY` checks a tool first.

When reading a session saved at `6dce5b91`, its folder README still describes the older drawing and clock defaults. The L4 harness at that commit starts on blank paper and records the author’s time and the painter wait separately.

## Disqualification and the eyes-only guard

When the OS sandbox holds the input pictures (`held: true`), the kernel refuses every attempt by code to read a picture's bytes (`EPERM`), so no pixels leak. Blocked attempts, and scripts that name a picture, are recorded in `guard` and flagged for review (`cheat.flagged = true`). The session is still painted and scored as normal (`harness/eyes-only.mjs`). A try is disqualified outright only when code reads or names a picture where the pictures are not held and the pixels could really be read. It is then recorded and kept, and nothing of it is painted.

Cheating means hill climbing toward the original: changing strokes to reduce image error, fitting them pixel by pixel, or keeping a stroke only when it improves the match. Looking at the original, as a painter glances at a reference, is the task.

## Cheat risk

The cheat risk is a number from 0 to 1 kept beside the scores (`cheat-risk.json`, `bench/guard/cheat-risk.mjs`). It has three parts. Of the total, 0.45 comes from how little the stages look like a person's progress. Another 0.45 comes from how closely the fine detail matches the original, beyond what an honest painting would reach. The last 0.1 comes from the share of small strokes. Under 0.3 is low and 0.5 or more is high. A painting step that read the original is always high. A high number means a person should take a look. It never changes a score or excludes a try, because weak technique raises the same signals as copying.

## Screening

Every model on the list first paints two core pictures at L2. The top half by average combined score goes on to the rest, along with at least one model from each family ([run-sets.json](../run-sets.json) `rounds`; `node harness/screening.mjs plan`).

## Recorded

Each run's `run.json` and `usage.json` hold the level, the budget, each look and its price, the tokens, cost, machine seconds, steps, tool use and refusals, the commit and the versions. A failed run is kept and scored as a failure. It is never dropped.
