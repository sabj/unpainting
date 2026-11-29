# unpaint-bench

AI models paint a picture with the simulator's brush and pen. Judges score how human the making looks and how good the painting is. Auto, the code planner alone, paints every picture too, and each model is measured against it.

The clean 0.5.1 benchmark is scored on the local-first `open2` panel (**Qwen 3.8 27B + Gemma 4 31B** — the exact same two open-weight judges run locally on Apple Silicon MLX at `$0` or via OpenRouter). Core 5 (`180` sessions across `L1–L4`), Extended 10 `L2` (`90` sessions), and Effort tiers (`40` sessions) are 100% complete (`310/310`). Explore every rubric, difficulty adjustment, and judge slice interactively in the **[Live Benchmark Explorer](https://sabj.github.io/unpainting/demos/bench/)**.

<p align="center"><img src="../docs/img/bench-chart.svg" width="900" alt="0.5.1 overall benchmark ranking"></p>
<p align="center"><img src="../docs/img/bench-trajectories.svg" width="900" alt="0.5.1 autonomy (L1 to L4) and reasoning effort (low to xhigh) trajectories"></p>
<p align="center"><img src="../docs/img/bench-pareto.svg" width="900" alt="0.5.1 cost vs quality Pareto frontier"></p>
<p align="center"><img src="../docs/img/bench-heatmap.svg" width="900" alt="0.5.1 model by 15-picture heatmap at L2"></p>
<p align="center"><img src="../docs/img/judging-rubric.svg" width="900" alt="How 0.5.1 open2 judging works"></p>
<p align="center"><img src="../docs/img/difficulty-scoring.svg" width="900" alt="Subject difficulty spread and L4b open-book pixel-error control"></p>

### All 15 pictures · `L2` (`open2`, `% of original`, Core 5 + Extended 10 including Yale Rosewalk)

Craft `Q` is indexed to each picture's blind-judged original (`Original = 100%`, chained via 4× balanced blind `Original vs. Auto` pairs on `open2`; originals have no progression subscore, so indexing applies to Craft `Q` before the `H / 65` gate). Toggle between **`% of Original`** and **non-indexed `Raw 0–100`** in the [Live Benchmark Explorer](https://sabj.github.io/unpainting/demos/bench/) — see [Scoring](docs/scoring.md#indexing-to-the-original-and-non-indexed-raw-mode).

Auto 0.5 baseline across all 15 pictures: **`60.2%`** of original (`Q = 64.5%`, `H = 72.6%`; non-indexed raw `59.0%`, `Q = 63.4%`).

| Model | Pictures | Combined (`% orig`) | Craft `Q` (`% orig`) | Human-ness `H` | Mean API Cost |
|---|---:|---:|---:|---:|---:|
| **Codex Astra 6.2 · med** | 15/15 | **54.7%** | 56.6% | 74.3% | $1.26 |
| **Codex Sol 6.1 · med** | 15/15 | **52.7%** | 53.5% | 76.9% | $0.40 |
| **Gemini 4 Carbon · med** | 15/15 | **51.2%** | 52.8% | 82.1% | $2.06 |
| **Sonnet 5.5 · med** | 15/15 | **50.9%** | 51.9% | 75.7% | $0.52 |
| **Gemini 4 Neon · med** | 15/15 | **46.8%** | 47.9% | 76.8% | $1.62 |
| **Gemini 4 Argon · med** | 15/15 | **45.4%** | 46.1% | 74.3% | $1.08 |
| **Codex Terra 6.1 · med** | 15/15 | **42.2%** | 44.9% | 72.8% | $0.09 |
| **Opus 5.5 · med** | 15/15 | **37.6%** | 38.3% | 78.1% | $0.64 |
| **Muse Wonder Full · med** | 15/15 | **32.6%** | 34.3% | 70.6% | $0.89 |

### Core 5 results (`open2`, Combined `Q_orig × min(1, H / 65)`)

Auto 0.5 baseline on Core 5: **`64.3%`** of original (`Q = 67.7%`, `H = 76.6%`; non-indexed raw `60.1%`, `Q = 62.7%`).

| Model | L1 | L2 | L3 | L4 | Peak |
|---|---:|---:|---:|---:|:---:|
| **Codex Astra 6.2 · med** | 50.4% | 56.0% | **68.4%** | 61.9% | L3 |
| **Codex Sol 6.1 · med** | 50.5% | **60.9%** | 48.0% | 46.3% | L2 |
| **Gemini 4 Argon · med** | 43.5% | 48.2% | **59.6%** | 44.8% | L3 |
| **Gemini 4 Carbon · med** | 46.6% | 53.5% | **57.1%** | 52.1% | L3 |
| **Sonnet 5.5 · med** | 52.9% | 49.2% | **55.9%** | 34.8% | L3 |
| **Gemini 4 Neon · med** | 50.8% | 52.2% | **53.7%** | 52.3% | L3 |
| **Codex Terra 6.1 · med** | 46.4% | 46.5% | **50.4%** | 41.4% | L3 |
| **Opus 5.5 · med** | 35.7% | 36.9% | **47.5%** | 45.4% | L3 |
| **Muse Wonder Full · med** | 32.0% | 37.7% | **46.9%** | 39.4% | L3 |

### Extended 10 `L2` (`open2`, `% of original`, `n = 10` pictures each)

Auto 0.5 baseline on Extended 10: **`58.2%`** of original (`Q = 62.9%`, `H = 70.6%`; non-indexed raw `58.4%`, `Q = 63.8%`).

| Model | Combined (`% orig`) | Craft `Q` (`% orig`) | Human-ness `H` |
|---|---:|---:|---:|
| **Codex Astra 6.2 · med** | **54.1%** | 55.7% | 77.5% |
| **Sonnet 5.5 · med** | **51.8%** | 51.8% | 77.7% |
| **Gemini 4 Carbon · med** | 50.1% | 51.0% | 84.0% |
| **Codex Sol 6.1 · med** | 48.5% | 49.4% | 79.3% |
| **Gemini 4 Neon · med** | 44.1% | 45.4% | 74.9% |
| **Gemini 4 Argon · med** | 44.0% | 44.5% | 74.8% |
| **Codex Terra 6.1 · med** | 40.1% | 43.4% | 72.7% |
| **Opus 5.5 · med** | 37.9% | 37.9% | 81.3% |
| **Muse Wonder Full · med** | 30.1% | 32.6% | 66.4% |

### Key findings

- **Autonomy peaks at L3 (`8/9`; Sol peaks at L2; `0/9` peak at L4).** At L4, shell + Python loops more than double passage count (`33.9 → 73.5` avg), nudging pooled human-ness `H` down (`73.0% → 70.3%`, with `16/45` runs tripping the `< 65%` gate vs `12/45` at L3) and dropping pooled Craft `Q` (`56.1% → 50.5%`).
- **Sonnet 5.5 shines on Extended 10 (`#2` at `51.8%`, `0/10` gate failures), beating Opus 5.5 by `+13.3 pts` across all 15 pictures (`50.9%` vs `37.6%`).** Opus keeps the second-highest human-ness (`H = 78.1%`, `81.3%` on Extended 10 with `0/10` gate failures) but lags on craft (`38.3%`).
- **Effort inverted-U (Core 5 `L2`, `% of original`):** Codex Astra peaks at `high` (`low 51.5% → med 56.0% → high 63.4% → xhigh 56.4%`; raw `46.9% → 50.5% → 57.7% → 53.9%`); Codex Sol peaks at `med` (`low 51.7% → med 60.9% → high 56.6% → xhigh 52.1%`; raw `47.7% → 55.5% → 51.4% → 48.6%`).
- **Open-book `L4b` control (3-judge panel `GLM-5.3-Flash + Kimi-K3.1-Pro + Gemma 4 31B`, `0–10` scale):** Giving Astra, Sol, and Carbon direct Python/OpenCV target-pixel access cuts pixel error `ΔE` by `19–53%` and raises SSIM by `+2–62%`, yet goes `0/5` against Auto (`Q = 2.6–4.9` vs Auto `6.7` on White Ships / `7.0` on Mittens) — pixel optimization cannot fake watercolour craft.

All models in the main tables use medium effort. [Model IDs](../tools/paint/authors.json).

- Opus 5.5, Sonnet 5.5
- Codex Astra 6.2, Codex Sol 6.1, Codex Terra 6.1
- Gemini 4 Neon, Gemini 4 Argon, Gemini 4 Carbon
- Muse Wonder Full

## Pictures

Fifteen: four groups of three museum works and three made with an image generator. Core pictures are in bold.

| Group | Pictures |
|---|---|
| Figural | **Manet, Morisot with a Fan** · Tiepolo, Bacchus and Ariadne · Homer, The Water Fan |
| Architectural | **Prout, Laundresses before the Wasserturm** · Guardi, A Colonnade · Bonington, French Town |
| Landscape | **Turner, The Fort of L'Esseillon** · Sargent, In Austrian Tyrol · Ender, Mountain Valley |
| Abstract or loose | **Sargent, White Ships** · Morisot, Avenue du Bois · Cezanne, Bathers Under a Bridge |
| Generated | **Mittens** · Kasha portrait · Yale Rosewalk |

The five core pictures run Auto and levels 1 to 4; the other ten run Auto and level 2 ([run-sets.json](run-sets.json): `core` and `extended`). Museum, medium, size, rights and credit of each: [PICTURES.md](PICTURES.md).

Every picture is painted whole on a quarter sheet's area (the area of 27.9 × 38.1 cm), in its own proportions. Manet’s Morisot with a Fan is the one crop. The model is told the original's real size ([real-sizes.json](real-sizes.json)) as a fact.

## Levels

Each level starts a fresh session. Auto supplies the baseline.

| Level | What the model gets | How it works |
|---|---|---|
| L1 | Source picture, [script format](../docs/painting-script.md) and painting tips | Fixed rounds |
| L2 | L1 plus three visual block-in studies. The sheet is still blank | Fixed rounds |
| L3 | L2 plus an opt-in drawing, named forms, traced shapes, and Auto’s plan and finished painting | Fixed rounds |
| L4 | The same inputs and drawing choice as L3 | Isolated shell with Python and `./unpaint` |

The model hands in its own script. For each picture, the session has 60 minutes on the clock and 3.0 units for test paintings. At L4 the clock excludes GPU waits. Judges see the results only after the model finishes. [Rules](docs/rules.md).

The `open2` panel (Qwen 3.8 27B and Gemma 4 31B, running identically on local Apple Silicon MLX or OpenRouter) grades craft side by side against Auto (`versus-auto`, alternating A/B) and human-ness from ten stills of the painting in progress. The combined score is `Q × min(1, H / 65)`. [Scoring](docs/scoring.md).

## Run it

Set up as in [getting started](../docs/running.md#the-benchmarks-pictures): the inputs folder, `npm run doctor -- --strict`, each model's command-line tool signed in. That page runs one picture by hand at each level. The scorer needs Python with `bench/scorer/requirements.txt` (`BENCH_SCORE_PYTHON` names it, else `python3`).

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
