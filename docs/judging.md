# Judging

Judges only see a painting after it's dry, and nothing they say goes back into the painter ([honesty](honesty.md)). In 0.6 two open-weight vision models judge every run: Qwen 3.8 27B and Gemma 4 31B. They run locally, on a cloud GPU, or through OpenRouter.

## Elo

Every painting plays matches against other paintings of the same picture: against Auto 0.6 and against other models. A match is worth the share of the judges' readings it wins. One fit turns the matches into three ratings, with Auto 0.6 at 1000.

| Rating | What the judges compare |
|---|---|
| Quality | the two finished paintings beside the target, whole and as a 1:1 detail crop so speckle can't hide in a downscale; each pair is read 4 times, shown both ways round |
| Process | the two build-ups as films (paper, drawing, ten stills, finish); the judge picks the one that looks more like a person painting ([rubric](../bench/docs/human-ness-rubric-06.md)) |
| Combined | each match scored as the average of its quality and process results, then fitted once |

A failed run counts as a lost match. +200 means winning about 3 matches in 4.

A finished image alone is easy to game. Random dabs hill-climbed toward the target, or sampled pixels, can look close while painting like a broken printer. That's why process gets its own rating.

![Sargent's White Ships four ways: target, hill-climbing cheat, paint-by-numbers cheat, and an honest painting](img/cheat-white-ships.webp)

Matches only ever compare two paintings of the same picture, so a hard picture is hard for both sides.

![Prout's Laundresses and Manet's Morisot: the original, Auto 0.6, and the top five L4 painters](img/benchmark-overview.webp)

Why not `ΔE` or `SSIM`? In an open-book control (`L4b`), models could read the target's pixels with Python. Their colour error dropped a lot, but the judges still marked the muddy, overworked paint down against honest washes.

## Finished paintings, the new judge

The published 0.6 scores use the prompt above. `finish.py` replaces it for new comparisons. It asks three questions about two paintings of one picture.

| Part | Who answers | What they see | Weight |
|---|---|---|---|
| Likeness | Muse Glimmer 1.5, Inkling 2 Small, Qwen4 35B A3B | the original and both paintings, whole and at full size on faces, eyes, hands and figures | 1 |
| Handling | the same three | both paintings, whole and at full size on the broad edges; the original is hidden | 1/2 |
| Tone | a ruler | lightness and colour of broad areas, half by the sheet, half by the named forms | 1 |

Each judge answers each question twice, with either painting first, so a pair takes 12 readings (about a cent). A tie is half a win. The three shares are added as log odds, the way Elo adds strength, so a part that sees no difference changes nothing. Handling counts half because likeness already asks about it. 0.75 or more is a clear verdict. Below that I call it too close.

The ruler is there because no judge model I tried can see a sheet 12 L* too light or dark. It has four fixed numbers:

| Number | Value | Why |
|---|---|---|
| Near enough | 5 | seven of nine L4b paintings, made by reading the original's pixels, land within it; nearer than that earns nothing |
| Smallest lead that counts | 1 | a moved part or ragged edges alone shift the number by up to 0.7 in nine cases of ten |
| Scale | 3 | a sheet 12 L* off all over loses about 9 to 1, as a lost eye does with the judges |
| Blur | 1.5% of the long side | copied detail is gone before anything is measured |

A sheet whose finest detail follows the original's above 0.75 gets no score. Honest paintings (91) reach 0.63, L4b's 0.72, and the original's own pixels under a smoothing filter 0.79 to 0.96, also when they are moved, stretched or bent a little.

The ruler forgives light sheets. Old paper has yellowed, so the original may be cleaned towards white paper before a painting is measured, as far as suits that painting. On 23 originals a copy 12 L* too dark all over reads 12 off every time. One 12 L* too light reads 2.3 to 9.9, and is a clear loss on 7 of the 23 (22 without cleaning). Where no bare paper shows, as on the Manet, nothing is cleaned.

Two paintings of different sizes are compared at the size of the smaller one. A pair's result does not depend on what else is in the folder.

```sh
export OPENROUTER_API_KEY=...
python3 bench/scorer/finish.py pair ORIGINAL A.png B.png --forms data/named-forms/PICTURE
python3 bench/scorer/finish.py runs RUNS --subjects data/SUBJECTS.json --named-forms data/named-forms --out OUT
```

`runs` reads `RUNS/<artist>/<picture>/plate/painting.png` and judges every picture that two artists have painted. `--usd` prints the cost and stops.

On an exam with known faults (12 pictures, 167 questions) it sees as much as the old prompt with the same judges: 94 clear right answers against 100, and 9 on the wrong side against 15, with twice the readings. That difference could be chance. A sheet pushed 12 L* further from the original on the side it already leans to loses clearly on all twelve pictures; judges alone call it a tie. On two pictures the exam never had, copies 12 L* too dark lost clearly on both, and copies too light or with 30% of the paint gone lost clearly on one of four. What it misses: one wrong form on an otherwise right sheet moves the ruler little, and on a tall sheet the full-size views cover about 6% each, so ragged edges elsewhere can pass.

## Checks

| Check | Command | Catches |
|---|---|---|
| Scorer | `python3 bench/scorer/score.py --profile 0.6 --out OUT RUN...` | quality and process readings against Auto |
| Finished paintings | `python3 bench/scorer/finish.py pair ORIGINAL A.png B.png` | which of two paintings is better, and in what |
| Judge exam | `python3 bench/scorer/exam.py make SET.json OUT`, then `ask` and `table` | faults the judges of finished paintings cannot see, or prefer |
| Overfit scan | `node bench/guard/subject-scan.mjs` | code that branches on a subject's name, hash or size |
| Target guard | `node bench/guard/lint-target-use.mjs`, `node bench/guard/copy-test.mjs` | code that reads the target or copies a planted pattern |
| Cheat risk | `plate/cheat-risk.json`, written every run | copy correlation, stroke-count ceilings, tiny dabs |

Before 0.6 I checked the two judges on a 12-pair bake-off and the full Core 5 runs, and tuned the process rubric until its ratings spread out.

Prompts, rubric and noise: [scoring](../bench/docs/scoring.md). The ladders and how to refit them: [bench/elo06](../bench/elo06/README.md).
