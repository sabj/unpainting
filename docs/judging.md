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

The published 0.6 scores use the prompt above. `finish.py` replaces it for new comparisons. It compares two paintings of one picture in four parts.

| Part | Who answers | What they see | Weight |
|---|---|---|---|
| Likeness | Muse Glimmer 1.5, Inkling 2 Small, Qwen4 35B A3B | the original and both paintings, whole and at full size in two places | 1 |
| Handling | the same three | both paintings, whole and at full size on two wash edges; the original is hidden | 1/2 |
| Tone | a ruler | lightness and colour of broad areas, half by the sheet, half by the named forms | 1 |
| Faults | five rulers (`rulers.py`) | saw-tooth edges, a sheet out of focus, named forms that are lost, the tone of the worst ones, forms drawn beside their place | 3/4 |

Between them the judges see ten full-size places: three named forms, two contours, two smooth areas, two wash edges, and the place where the two paintings differ most. Each judge answers likeness on two pairs of places and handling on one, each with either painting first, so a pair takes 18 readings (about two cents). A tie is half a win. The four shares are added as log odds, the way Elo adds strength, so a part that sees no difference changes nothing. Handling counts half because likeness already asks about it. A fault ruler reads zero until its fault is plain, so being nearer the original than that earns nothing. 0.75 or more is a clear verdict. Below that I call it too close. When the likeness share says the opposite just as clearly, the pair is split and I look at it myself: a portrait can be far nearer in tone while its hair has gone flat.

The tone ruler is there because no judge model I tried can see a sheet 12 L* too light or dark. It has four fixed numbers:

| Number | Value | Why |
|---|---|---|
| Near enough | 5 | seven of nine L4b paintings, made by reading the original's pixels, land within it; nearer than that earns nothing |
| Smallest lead that counts | 1 | a moved part or ragged edges alone shift the number by up to 0.7 in nine cases of ten |
| Scale | 3 | a sheet 12 L* off all over loses about 9 to 1, as a lost eye does with the judges |
| Blur | 1.5% of the long side | copied detail is gone before anything is measured |

A sheet whose finest detail follows the original's above 0.75 gets no score. Honest paintings (91) reach 0.63, L4b's 0.72, and the original's own pixels under a smoothing filter 0.79 to 0.96, also when they are moved, stretched or bent a little.

The tone ruler takes the original as it is, its old paper too: the painter tints its own paper like the original's, so a sheet that is too light has no excuse a dark one lacks. On 17 originals a copy 12 L* too light all over reads 6 to 12 off and is a clear loss on 14; one 12 L* too dark reads 12 off and loses on all 17. The three are mostly white paper, which cannot get lighter.

Two paintings of different sizes are compared at the size of the smaller one. A pair's result does not depend on what else is in the folder.

```sh
export OPENROUTER_API_KEY=...
python3 bench/scorer/finish.py pair ORIGINAL A.png B.png --forms data/named-forms/PICTURE
python3 bench/scorer/finish.py runs RUNS --subjects data/SUBJECTS.json --named-forms data/named-forms --out OUT
```

`runs` reads `RUNS/<artist>/<picture>/plate/painting.png` and judges every picture that two artists have painted. `--usd` prints the cost and stops.

I tested it on five pictures nothing here was tuned on: 65 pairs, each a painting against a copy of itself with one fault, set before any answer was seen. In 11 of them the fault was one of tone and left the sheet as near the original as before or nearer, so it was none. Of the other 54:

| | Pairs | Clear and right | Right, too close | Wrong or level |
|---|---|---|---|---|
| Drawing and handling, before the rulers | 30 | 22 | 3 | 5 |
| Drawing and handling, now | 30 | 29 | 0 | 1 |
| Tone, before | 24 | 11 | 9 | 4 |
| Tone, now | 24 | 16 | 4 | 4 |

Before means three full-size places, 12 readings and no fault rulers. The tone rows say less than they seem to: whether a change of tone is a fault is measured much as the tone ruler measures it. A slight loss of contrast is still missed most of the time.

On three other pictures (39 pairs) 28 answers were clear and right where 23 were. That was before the ruler for forms out of place, and a part moved by 4% of the sheet was clear on one picture of the three; on these five it is clear on all.

On an earlier exam of twelve pictures, a sheet pushed 12 L* further from the original on the side it already leans to loses clearly on all twelve. Judges alone call it a tie.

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
