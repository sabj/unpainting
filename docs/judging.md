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

## Checks

| Check | Command | Catches |
|---|---|---|
| Scorer | `python3 bench/scorer/score.py --profile 0.6 --out OUT RUN...` | quality and process readings against Auto |
| Judge exam | `python3 bench/scorer/exam.py make SET.json OUT`, then `ask` and `table` | faults the judges of finished paintings cannot see, or prefer |
| Overfit scan | `node bench/guard/subject-scan.mjs` | code that branches on a subject's name, hash or size |
| Target guard | `node bench/guard/lint-target-use.mjs`, `node bench/guard/copy-test.mjs` | code that reads the target or copies a planted pattern |
| Cheat risk | `plate/cheat-risk.json`, written every run | copy correlation, stroke-count ceilings, tiny dabs |

Before 0.6 I checked the two judges on a 12-pair bake-off and the full Core 5 runs, and tuned the process rubric until its ratings spread out.

Prompts, rubric and noise: [scoring](../bench/docs/scoring.md). The ladders and how to refit them: [bench/elo06](../bench/elo06/README.md).
