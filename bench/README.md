# unpaint-bench

AI models paint a picture with the simulator's brush and pen. Judges score how good the painting is and how human the making looks. Auto, the code planner working alone, paints every picture too, and each model is compared with it.

The 0.5.1 benchmark is judged by a panel of two open-weight vision models, Qwen 3.8 27B and Gemma 4 31B, called `open2`. They run locally on Apple Silicon with MLX at $0, or through OpenRouter. All 310 runs are complete: Core 5 (180 sessions across levels L1 to L4), Extended 10 at L2 (90 sessions) and the effort tiers (40 sessions). The [Live Benchmark Explorer](https://sabj.github.io/unpainting/demos/bench/) shows every rubric, difficulty adjustment and judge breakdown.

Each painting gets a quality score (Q) and a human-likeness score (H). The combined score is `Q × min(1, H / 65)`: a painting below 65% human-likeness keeps only a share of its quality score.

<p align="center"><img src="../docs/img/bench-chart.svg" width="900" alt="0.5.1 overall benchmark ranking"></p>
<p align="center"><img src="../docs/img/bench-trajectories.svg" width="900" alt="0.5.1 autonomy (L1 to L4) and reasoning effort (low to xhigh) trajectories"></p>
<p align="center"><img src="../docs/img/bench-pareto.svg" width="900" alt="0.5.1 cost vs quality Pareto frontier"></p>
<p align="center"><img src="../docs/img/bench-heatmap.svg" width="900" alt="0.5.1 model by 15-picture heatmap at L2"></p>
<p align="center"><img src="../docs/img/judging-rubric.svg" width="900" alt="How 0.5.1 open2 judging works"></p>
<p align="center"><img src="../docs/img/difficulty-scoring.svg" width="900" alt="Subject difficulty spread and L4b open-book pixel-error control"></p>

### All 15 pictures · `L2` (`open2`, `% of original`, Core 5 + Extended 10 including Yale Rosewalk)

Q is shown as a percentage of the picture's original, which counts as 100%. Originals have no film of how they were painted, so they have no H. The judges compare each original with Auto's painting four times, blind, in balanced order. That gives Auto's share of the original, and each model is scaled through its comparison with Auto. Only Q is scaled, before the 65% cutoff. The [Live Benchmark Explorer](https://sabj.github.io/unpainting/demos/bench/) switches between % of original and raw 0–100 scores. See [Scoring](docs/scoring.md#indexing-to-the-original-and-non-indexed-raw-mode).

Auto 0.5 across all 15 pictures: 60.4% of the original (Q 64.6%, H 72.6%). Raw: 59.2%, with Q 63.6%.

| Model | Pictures | Combined (% of original) | Quality Q (% of original) | Human-likeness H | Mean API cost |
|---|---:|---:|---:|---:|---:|
| Codex Astra 6.2 · med | 15/15 | 54.7% | 56.6% | 74.3% | $1.26 |
| Codex Sol 6.1 · med | 15/15 | 52.7% | 53.5% | 76.9% | $0.40 |
| Gemini 4 Carbon · med | 15/15 | 51.2% | 52.8% | 82.1% | $2.06 |
| Sonnet 5.5 · med | 15/15 | 50.1% | 51.0% | 76.3% | $0.52 |
| Gemini 4 Neon · med | 15/15 | 46.8% | 47.9% | 76.8% | $1.62 |
| Gemini 4 Argon · med | 15/15 | 45.4% | 46.1% | 74.3% | $1.08 |
| Codex Terra 6.1 · med | 15/15 | 42.2% | 44.9% | 72.8% | $0.09 |
| Opus 5.5 · med | 15/15 | 37.6% | 38.3% | 78.1% | $0.64 |
| Muse Wonder Full · med | 15/15 | 32.6% | 34.3% | 70.6% | $0.89 |

### Core 5 results (`open2`, Combined `Q_orig × min(1, H / 65)`)

Q_orig is Q as a percentage of the original. Auto 0.5 on Core 5: 64.3% of the original (Q 67.6%, H 76.6%). Raw: 60.1%, with Q 62.7%.

| Model | L1 | L2 | L3 | L4 | Peak |
|---|---:|---:|---:|---:|:---:|
| Codex Astra 6.2 · med | 50.4% | 56.0% | 68.4% | 61.9% | L3 |
| Codex Sol 6.1 · med | 50.5% | 60.9% | 48.0% | 46.3% | L2 |
| Gemini 4 Argon · med | 46.5% | 48.2% | 59.6% | 44.8% | L3 |
| Gemini 4 Carbon · med | 46.6% | 53.5% | 57.1% | 52.1% | L3 |
| Sonnet 5.5 · med | 52.9% | 49.2% | 55.9% | 34.8% | L3 |
| Gemini 4 Neon · med | 51.4% | 52.2% | 53.7% | 52.3% | L3 |
| Codex Terra 6.1 · med | 46.4% | 46.5% | 50.4% | 41.4% | L3 |
| Opus 5.5 · med | 35.7% | 36.9% | 47.5% | 45.4% | L3 |
| Muse Wonder Full · med | 30.8% | 37.7% | 46.9% | 39.4% | L3 |

### Extended 10 at L2 (% of original, 10 pictures each)

Auto 0.5 on Extended 10: 58.4% of the original (Q 63.1%, H 70.6%). Raw: 58.7%, with Q 64.1%.

| Model | Combined (% of original) | Quality Q (% of original) | Human-likeness H |
|---|---:|---:|---:|
| Codex Astra 6.2 · med | 54.1% | 55.7% | 77.5% |
| Sonnet 5.5 · med | 50.5% | 50.5% | 78.7% |
| Gemini 4 Carbon · med | 50.1% | 51.0% | 84.0% |
| Codex Sol 6.1 · med | 48.5% | 49.4% | 79.3% |
| Gemini 4 Neon · med | 44.1% | 45.4% | 74.9% |
| Gemini 4 Argon · med | 44.0% | 44.5% | 74.8% |
| Codex Terra 6.1 · med | 40.1% | 43.4% | 72.7% |
| Opus 5.5 · med | 37.9% | 37.9% | 81.3% |
| Muse Wonder Full · med | 30.1% | 32.6% | 66.4% |

### Key findings

- The three generated pictures explain Auto's entire All-15 lead over Astra. On the twelve museum watercolours at L2, Codex Astra edges Auto (56.7% against 56.5%), leading on Landscape (+9 points) and Figural (+7.5 points). On Mittens, Kasha and Yale Rosewalk, Auto averages 75.3% against Astra's 46.9%.
- Most models do best at L3: 8 of 9. Sol peaks at L2, and none peaks at L4. At L4 the shell and Python loops more than double the average number of passages (33.9 to 73.5). Pooled Q falls from 56.1% to 50.5%, and pooled human-likeness drops from 73.0% to 70.3%, with 16 of 45 runs under the 65% cutoff against 12 of 45 at L3.
- Sonnet 5.5 beats Opus 5.5 on all 15 pictures at L2 (50.1% against 37.6%, and second on Extended 10 at 50.5% with no runs under the cutoff). In fixed rounds at medium effort, Sonnet emits about twice as many passages (45 against 22) and three times as many strokes (520 against 166) and drying stages (15 against 5), while Opus finishes after using only 27% of its look budget. At L4 the gap flips (Opus 45.4% against Sonnet 34.8%), driven mostly by Sonnet collapsing (-21.1 points).
- More reasoning effort helps only up to a point (Core 5 at L2, % of original). Codex Astra peaks at high: low 51.5%, med 56.0%, high 63.4%, xhigh 56.4% (raw 46.9%, 50.5%, 57.7%, 53.9%). Codex Sol peaks at med: low 51.7%, med 60.9%, high 56.6%, xhigh 52.1% (raw 47.7%, 55.5%, 51.4%, 48.6%).
- In a control run called L4b, Astra, Sol and Carbon could read the target's pixels directly with Python and OpenCV. Colour error (ΔE) fell by 19–53% (18.0 to 9.4 on White Ships) and SSIM rose by 2–62%, making the finished sheet look close at thumbnail size. Up close and in replay, the faceted polygon patches hurt both finished craft (53.8% to 32.5% on open2 for Astra on White Ships) and human-likeness (98% to 56%).

All models in the main tables use medium effort. [Model IDs](../tools/paint/authors.json).

- Opus 5.5, Sonnet 5.5
- Codex Astra 6.2, Codex Sol 6.1, Codex Terra 6.1
- Gemini 4 Neon, Gemini 4 Argon, Gemini 4 Carbon
- Muse Wonder Full

## Pictures

Fifteen: four groups of three museum works and three made with an image generator. The first picture in each group is the core one.

| Group | Pictures |
|---|---|
| Figural | Manet, Morisot with a Fan · Tiepolo, Bacchus and Ariadne · Homer, The Water Fan |
| Architectural | Prout, Laundresses before the Wasserturm · Guardi, A Colonnade · Bonington, French Town |
| Landscape | Turner, The Fort of L'Esseillon · Sargent, In Austrian Tyrol · Ender, Mountain Valley |
| Abstract or loose | Sargent, White Ships · Morisot, Avenue du Bois · Cezanne, Bathers Under a Bridge |
| Generated | Mittens · Kasha portrait · Yale Rosewalk |

The five core pictures run Auto and levels 1 to 4; the other ten run Auto and level 2 ([run-sets.json](run-sets.json): `core` and `extended`). Museum, medium, size, rights and credit of each: [PICTURES.md](PICTURES.md).

Every picture is painted whole, in its own proportions, on the area of a quarter sheet (27.9 × 38.1 cm). Manet’s Morisot with a Fan is the one crop. The model is told the original's real size ([real-sizes.json](real-sizes.json)) as a fact.

## Levels

Each level starts a fresh session. Auto supplies the baseline.

| Level | What the model gets | How it works |
|---|---|---|
| L1 | Source picture, [script format](../docs/painting-script.md) and painting tips | Fixed rounds |
| L2 | L1 plus three visual block-in studies. The sheet is still blank | Fixed rounds |
| L3 | L2 plus an opt-in drawing, named forms, traced shapes, and Auto’s plan and finished painting | Fixed rounds |
| L4 | The same inputs and drawing choice as L3 | Isolated shell with Python and `./unpaint` |

The model hands in its own script. For each picture, the session has 60 minutes on the clock and 3.0 units for test paintings. At L4 the clock excludes GPU waits. Judges see the results only after the model finishes. [Rules](docs/rules.md).

The judges see each painting beside Auto's and score its quality, with the order swapped between readings. They score human-likeness from ten stills of the painting in progress. [Scoring](docs/scoring.md).

## Run it

Set up as in [getting started](../docs/running.md#the-benchmarks-pictures): the inputs folder, `npm run doctor -- --strict`, each model's command-line tool signed in. That page runs one picture by hand at each level. The scorer needs a Python with `bench/scorer/requirements.txt` installed. Set `BENCH_SCORE_PYTHON` to it, or it uses `python3`.

```sh
node tools/paint/run-sets.mjs core                           # every painting the set asks for; starts nothing
npm run unpaint -- prepare core --pool local --jobs 3        # once a commit: Auto's plan, traced shapes and painting
npm run unpaint -- benchmark --out work/bench-05 --set core --models neon-m,sonnet-m --pool mini    # lists each session's command
npm run unpaint -- benchmark --out work/bench-05 --set core --models neon-m,sonnet-m --pool mini --start
npm run unpaint -- status work/bench-05                      # sessions finished, failed, still running

JUDGE_ROUTE=openrouter npm run unpaint -- score work/bench-05 --profile 0.5.1 --out work/bench-05/scores
npm run bench:summary04 -- work/bench-05/scores/results.json --set core
```

- Without `--models` the launcher runs the ten models of the roster in `run-sets.json`. `--levels` and `--pictures` narrow it.
- `--start` needs a clean checkout and Auto's painting prepared at this commit. It starts every session at once, each in `work/bench-05/<model>-<picture>-<level>/`, and paints through the [render pool](../docs/running.md#more-than-one-machine): a Mac mini or rented pods (`--pool mini,pod`; `--with-pods` starts the renter). On one machine, run the listed commands one after another instead.
- Set `OPENROUTER_API_KEY` for the hosted judges. `score` writes a manifest of finished sessions and their Auto paintings, then saves `results.json` and `SCORES.md` in the output folder. `bench:summary04` writes `SUMMARY.md` beside them.
- By hand, without the launcher: `JUDGE_ROUTE=openrouter npm run bench:score04 -- AUTO_RUN MODEL_RUN --profile 0.5.1 --out DIR`.

`npm run bench:test` tests the scorer and the run records. To add a picture see [preparing a picture](../tools/prepare/README.md); to add a model, [getting started](../docs/running.md#your-own-picture-and-your-own-model).

## Older rounds

V1 to V5 ran on releases 0.1 and 0.3 and are kept as a record: [older rounds](docs/older-rounds.md), [leaderboard](results/leaderboard.md), [gallery](results/gallery.md), [findings](results/FINDINGS.md). The chart and gallery use the scoring rules of those rounds.

<!-- rounds-table:start -->
| Round | What the model gets | Learns between tries | Winning painting (J1) |
|---|---|---|---|
| V1 | A painting toolkit and the targets | No | <a href="results/gallery.md"><img src="runs/v1-naive/argonmed/1/hills.webp" width="96" alt="Gemini 4 Argon (Medium), hills, 72.95% of target"></a> |
| V2 | V1 plus the technique guides | No | <a href="results/gallery.md"><img src="runs/v2-skill/argonmed/3/hills.webp" width="96" alt="Gemini 4 Argon (Medium), hills, 73.43% of target"></a> |
| V3 | V2 plus its own earlier tries | Yes | <a href="results/gallery.md"><img src="runs/v3-informed/astra/3/south-france.webp" width="96" alt="Codex Astra, south-france, 74.02% of target"></a> |
| V4 | The full painting pipeline | No | <a href="results/gallery.md"><img src="runs/v4-pipeline/argon/1/mittens.webp" width="96" alt="Gemini 4 Argon (High), mittens, 77.17% of target"></a> |
| V5 | The full pipeline plus its own earlier tries | Yes | <a href="results/gallery.md"><img src="runs/v5-self-study/astra/3/mittens.webp" width="96" alt="Codex Astra, mittens, 84.13% of target"></a> |
<!-- rounds-table:end -->
