# Scoring

Every 0.5.1 benchmark run is scored by the `open2` panel: two open-weight vision models, Qwen 3.8 27B and Gemma 4 31B. They run the same way locally on Apple Silicon with MLX (at $0) or on OpenRouter.

![How 0.5.1 judges a painting: blind quality scoring against Auto, the 10-frame human-likeness cutoff, and anti-cheat checks](../../docs/img/judging-rubric.svg)

## What counts

| Score | What the judges see | How it counts |
|---|---|---|
| Quality (Q) | The original, the painting being scored, and Auto 0.5 | The two paintings are shown side by side next to the original, with the A/B order swapped between readings. Judges score both 0–10 and pick a winner. Q is shown by default as a percentage of the original (below), with a raw 0–100 score (`10 × score`) alongside. |
| Human-likeness (H) | The painting film, without the original | Each of ten progress frames gets 1 to 5 for how a person would make those marks in that order. H is their mean as a percentage of 5. |
| Combined | Quality and human-likeness | `Combined = Q × min(1, H / 65)`. At 65% human-likeness or above, the painting keeps its quality score. Below 65%, it gets a fraction of that score. |
| Likeness (L) | Original and painting side by side | A separate mark from 1 to 5 for subject, composition, values and colour. It is never blended into the combined score. A mean of 1.5 or less is flagged. |

## Indexing to the original (and non-indexed raw mode)

Museum originals have no replay film, so they have no human-likeness score, only quality. To put every painting, Auto 0.5 included, on a scale where the original is 100%:

1. Compare Auto with each original, blind. For each of the 15 pictures, the `open2` panel judges the original against Auto 0.5 in 4 balanced A/B calls: twice with the original first and twice with Auto first. The judges are not told which is the original, and they use the same 0–10 quality rubric ([`originals-index-051.json`](../results/originals-index-051.json)). From the same calls, Auto's share is `Auto % of original = 100 × (Auto_pair / Original_pair)`.
2. Scale each model through Auto. Beside Auto, a model gets the ratio `Q_model / Auto_va`: its score over Auto's in the same call. Times Auto's share, that gives the model's quality as a percentage of the original, written Q_orig:
   - `Q_orig = 100 × (Auto_pair / Original_pair) × (Q_model / Auto_va)` (Original = 100%; Auto = `100 × Auto_pair / Original_pair`)
   - `Combined_orig = Q_orig × min(1, H / 65)`
3. Raw mode skips the division by the original. It keeps `Q_raw = 10 × score` and `Combined_raw = Q_raw × min(1, H / 65)`. The [Interactive Benchmark Explorer](https://sabj.github.io/unpainting/demos/bench/) switches between the two with one click.

| Picture | Original (pair score) | Auto 0.5 (blind, against the original) | Auto, % of original | Auto raw Q (side by side) |
|---|---:|---:|---:|---:|
| Mittens | 8.69 | 6.20 | 71.4% | 69.7% |
| Turner, Fort of L'Esseillon | 7.49 | 5.80 | 77.5% | 50.9% |
| Manet, Morisot with a Fan | 8.25 | 4.45 | 53.9% | 51.2% |
| Prout, Laundresses | 8.14 | 6.24 | 76.6% | 68.1% |
| Sargent, White Ships | 8.23 | 4.85 | 59.0% | 73.5% |
| Tiepolo, Bacchus & Ariadne | 8.08 | 6.29 | 77.9% | 60.0% |
| Homer, The Water Fan | 9.16 | 3.66 | 40.0% | 43.2% |
| Bonington, French Town | 8.88 | 4.88 | 54.9% | 64.2% |
| Guardi, A Colonnade | 8.54 | 7.09 | 83.0% | 71.0% |
| Sargent, In Austrian Tyrol | 8.54 | 3.39 | 39.7% | 51.8% |
| Ender, Mountain Valley | 8.38 | 4.64 | 55.4% | 63.2% |
| Morisot, Avenue du Bois | 8.80 | 4.93 | 56.0% | 70.4% |
| Cézanne, Bathers | 7.90 | 5.48 | 69.3% | 61.9% |
| Kasha Portrait | 8.48 | 6.80 | 80.2% | 76.8% |
| Yale Rosewalk | 8.61 | 6.60 | 76.6% | 79.1% |
| 15-picture mean | 8.41 | 5.42 | 64.8% | 63.7% |

Flat, striped or muddy washes lose quality marks even when the drawing makes the subject easy to recognise. In 0.4 the judges graded the painting and the original separately, and human-likeness counted twice in a weighted average. Those scores belong to a different series.

## Human-ness

The first frame shows the bare sheet. If there is a drawing, the judges see it just before the first wash. Then come the ten counted stills, starting at the first wash, followed by the finished sheet. The drawing and finish get separate marks.

The scorer picks frames by how much of the finished picture is visible. If a single wash jumps across several progress targets, it spreads the remaining picks over the progress left. This keeps a long pause on the same wash from filling the panel with near-duplicates. Each still carries its progress percentage. The judges score the marks and name anything that looks machine-made, using the [human-ness rubric](human-ness-rubric.md).

## Judges

The judges are the two models named at the top. `JUDGE_ROUTE=local` runs them on Apple Silicon with MLX ($0 API cost), and `JUDGE_ROUTE=openrouter` runs them on OpenRouter. Each judge gives three readings; the scorer takes each judge’s median, then averages across the panel. The painter’s name and level are hidden.

## Run the scorer

Set `BENCH_SCORE_PYTHON` to a Python with the [scorer dependencies](../scorer/requirements.txt) and set `OPENROUTER_API_KEY` for the hosted panel.

```sh
JUDGE_ROUTE=openrouter npm run unpaint -- score work/bench-05 --profile 0.5.1 --out work/bench-05/scores
npm run bench:summary04 -- work/bench-05/scores/results.json --set core
```

For individual run folders, use `JUDGE_ROUTE=openrouter npm run bench:score04 -- AUTO_RUN MODEL_RUN --profile 0.5.1 --out DIR`. The script names in `package.json` still end in `04`. Pass the profile explicitly. If your shell sets `JUDGE_PANEL` or `JUDGE_REASONING`, those settings take precedence.

The scorer takes run folders or a manifest listing them. The launcher’s `score` command builds the manifest from finished runs and their Auto paintings. A scheduled failure stays in the table with its reason. A bad input, including a film with fewer than ten frames between the first wash and the finish, exits with code 2. An incomplete judge panel leaves the figure empty and exits with code 1.

The output folder holds `results.json`, `SCORES.md`, the replies in `readings/`, and `.progress-cache.json`. That file saves how far along each frame of a film is, and is rebuilt if `frames.json` changes. Results record the panel, route, reasoning setting, frame scheme, rubric and prompts. Matching saved readings can be reused. `--fresh` reads again and `--repeat N` keeps a separate repeat.

### Local Apple Silicon MLX judging ($0 API cost)

On Apple Silicon with `rapid-mlx`, the same panel (`qwen3.8-27b-4bit` with `--no-spec-decode`, and `gemma-4-31b-8bit`, both with `think=False`) runs fully offline at $0 API cost. It uses the same side-by-side quality prompt and the same 1 to 5 human-likeness score for each frame. Always pass `--no-spec-decode` when serving `qwen3.8-27b-4bit` with images. Without it, speculative decoding can hang on image inputs.

Local MLX was checked against cloud OpenRouter on Core 5 at L2 (50 paintings). The overall ranking of the 9 models agrees closely (r = 0.955, Spearman ρ = 0.917), with the same top 3: Sol, Astra, Carbon. Quality Q tracks closely too (r = 0.827, mean absolute error 4.2 percentage points). The local weights are quantized, and they grade human-likeness H more harshly: −13.7 points on average, r = 0.325. So the published 0.5.1 leaderboard uses full-precision `open2` with 3 repeats. Across 17 model and effort variants, those agree with the three-judge cloud panel (GLM-5.3-Flash, Kimi-K3.1-Pro and Gemma 4 31B) at r = 0.957 and ρ = 0.917.

## Quality, human-likeness and the jump between versions

![Quality Q against human-likeness H at L3 and L4 on Core 5, with the 65% human-likeness cutoff](../../docs/img/bench-qh-quadrant.svg)

![Generational engine leap from 0.2.1 V5 to 0.5.1 on White Ships, Mittens, and Yale Trumbull under fixed open3v2 judges](../../docs/img/bench-v021-leap.svg)

The [Interactive Benchmark Explorer](https://sabj.github.io/unpainting/demos/bench/) shows how results change with the formula, how the judges differ, and 95% bootstrap intervals.

## Difficulty-adjusted scoring & why pixel error fails

Some pictures are much harder than others. The average score differs by about 20 points, from Cézanne at 55.1% to Yale Rosewalk at 36.4%, across the 7 models at L2. Rankings always compare models on the same set of pictures: All 15 at L2, or Core 5 at L1–L4. The highlight galleries subtract each picture's average across models (`Adjusted Δ = score − subject mean`), so strong work on a hard picture is not buried behind easy ones.

![Real 0.5.1 subject difficulty spread across all 15 pictures, difficulty-adjusted Δ wins, and the L4b open-book pixel-error control](../../docs/img/difficulty-scoring.svg)

## The summary

`SUMMARY.md` lists every model's levels against Auto, then each model's pictures (`bench/scripts/levels.mjs`).

- A level's score is the average of the combined figure (0 to 100) over the pictures that [run-sets.json](../run-sets.json) schedules at that level. A failed run, or a scheduled picture with no painting, counts as 0 and is listed with the reason.
- The adjustment divides a model's gain over Auto by the room left above Auto, with a minimum of a fifth of the scale. The interval comes from resampling the pictures (a bootstrap).
- L3 against L2, and L4 against L3, are shown for the pictures that both levels painted.
- The summary requires a matching Auto run and a complete judge panel. It checks Auto’s commit, judge label and frame scheme before averaging.

## Beside the score

These are never blended into the score. They are the painter's [cheat risk](rules.md#cheat-risk), a measure computed by code against the original (`bench/scorer/classic.py`, which rates tone shapes, edges and marks from 0 to 10), and each run's usage (look units, steps, tokens, cost and minutes).

The V1–V5 results are in [older rounds](older-rounds.md).
