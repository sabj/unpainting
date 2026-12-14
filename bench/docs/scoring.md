# Scoring (`0.6`)

Every `0.6` painting is judged blind by the **Open Panel** (`Qwen 3.8 27B` + `Gemma 4 31B`, BF16; CLI alias `open2`) — runnable locally at `$0` (`rapid-mlx`), on a single H100 (`vLLM`), or via OpenRouter.

**Headline: Elo.** Each painting is one match, worth its share of readings won, against Auto 0.6's painting of the same picture and, in head-to-head matches, against other models' paintings. **Quality Elo** comes from the side-by-side painting readings, **Process Elo** from the film-against-film readings, with **Auto 0.6 = 1000**. Combined scores each match as the average of its quality and process result, then fits one rating, so it's close to, but not exactly, the average of the two. A run that fails is a lost match. On this scale +200 means winning about 3 matches in 4. The old gated `C = Q × min(1, H / 65)` is kept only as a secondary "old C" view; its 65 cutoff was set on the old solo `H` scale.

```mermaid
flowchart LR
  P["Finished Painting + 10 Progress Stills"] --> Q["Quality (Q)<br/>4× Balanced A/B vs Auto 0.6<br/>Whole Sheet + 1:1 Focal Crop"]
  P --> H["Human-ness (H)<br/>Rubric 1–5 on Progress Stills<br/>(Solo or Pairwise A/B Contact Sheet)"]
  Q --> E["Elo: Quality · Process · Combined<br/>one match per painting, vs Auto + head to head<br/>Auto 0.6 = 1000"]
  H --> E
```

## Metrics

| Metric | What judges see | Rule |
|---|---|---|
| **Quality (`Q`)** | Original + Candidate vs **Auto 0.6** (whole sheet + **1:1 focal crop**) | **4 balanced readings/judge** (`2× A/B` + `2× B/A`), zero order bias. Gives `Q`, `ΔQ` vs Auto, and `Win %`. **Auto's own `Q`** is its mean inside those same A/B readings (`calibrate_auto`), never its solo anchored reading (`44.3` solo vs `62.2` in A/B). |
| **Human-ness (`H`)** | Opening drawing + **10 progress stills** ([rubric](human-ness-rubric-06.md)) | Scored 1–5 (`% of 5`). Supports `--human-mode sequence` (solo stills) and **`--human-mode versus-auto`** (4× balanced A/B progress contact sheets vs Auto, with `calibrate_auto_human`). |
| **Old C (secondary)** | `Q` and `H` | `C = Q × min(1, H / 65)`. Retired from the headline; kept as an "old C" view. |
| **Likeness (`L`)** | Original + Candidate | 1–5 tone/subject match (separate from `C`; `≤ 1.5` flagged). |
| **Elo (headline)** | Matches: each painting vs Auto 0.6 and vs other models' paintings | One match per painting, worth its share of readings won; Bradley-Terry with a bootstrap over paintings for the `95% CI`; Quality, Process and Combined (each match's average result, fitted as one rating), pinned at **`Auto 0.6 = 1000`**. A genuine failure loses every reading. |

## Running `--profile 0.6`

```sh
# Hosted via OpenRouter (needs OPENROUTER_API_KEY):
JUDGE_ROUTE=openrouter python3 bench/scorer/score.py \
  --profile 0.6 --human-mode versus-auto --out OUT AUTO_RUN MODEL_RUN...

# Local $0 vLLM / MLX (set JUDGE_LOCAL_PARALLEL=4..8 on H100 vLLM):
JUDGE_ROUTE=local JUDGE_LOCAL_URL=http://127.0.0.1:8000 JUDGE_LOCAL_API=openai \
  JUDGE_PANEL=custom JUDGE_LOCAL_PANEL="Qwen/Qwen3.8-27B" JUDGE_LOCAL_PARALLEL=8 \
  python3 bench/scorer/score.py --profile 0.6 --out OUT AUTO_RUN MODEL_RUN...

# Upgrade H alone on already-scored runs (~15 min on H100, skips Q & L):
python3 bench/scorer/score.py --profile 0.6 --human-mode versus-auto --only-kind sequence --out OUT AUTO_RUN MODEL_RUN...

# Elo against Auto (the 0.6 vs-Auto ladder; one match per painting):
ELO06_READINGS=OUT/readings python3 bench/elo06/elo3.py OUT/results.json --out OUT
# The published 0.6 ladders (vs Auto + head to head), refit from the committed matches, no GPU:
python3 bench/elo06/refit.py --out /tmp/elo06
```

## Core 5 at a glance

<!-- rel06:count:start -->`140` paintings in the fair set (`135` by models, `5` by Auto; `1` model failure, counted as a lost match); `135` matches against Auto and `409` head-to-head<!-- rel06:count:end -->.

<!-- rel06:subjects:start -->
| Subject | Paintings scored | Top L4 painter on the ladder | Its painting's quality readings won vs Auto |
|---|---:|---|---:|
| **Mittens** | 27 | Codex Astra 6.3 [Med] | 100.0% |
| **Turner** | 27 | Codex Astra 6.3 [Med] | 100.0% |
| **Manet** | 27 | Codex Astra 6.3 [Med] | 100.0% |
| **Prout** | 26 | Codex Astra 6.3 [Med] | 100.0% |
| **White Ships** | 27 | Codex Astra 6.3 [Med] | 50.0% |
<!-- rel06:subjects:end -->

## How Much the Scores Wobble

- **Cohort spread (n = 5):** Every chart carries **95% CI whiskers** (Student's *t* across subjects; median ±10 pts on old `C`). Quote head-to-head `ΔQ` ± CI and `Win %` for "beats Auto."
- **Re-score repeatability (16 paintings scored twice on H100 vLLM at temp 0):**

| Metric | Mean absolute shift | Max shift | Qwen ↔ Gemma correlation |
|---|---:|---:|---:|
| **`Q` (balanced A/B)** | **1.3 pts** | 2.9 | **`r = 0.79`** (82% winner agreement) |
| **`ΔQ` vs Auto** | **2.6 pts** | 10.4 | **`r = 0.79`** |
| **Solo `H` (10 stills)** | **10.2 pts** | 30.0 | **`r ≈ 0.40`** *(motivating pairwise A/B `H`)* |
| **Old `C`** | **3.4 pts** | 8.6 | — |

## Guardrails, Releases & Cost

- **Guardrails:** Missing Auto is refused; a genuine model failure stays in as a lost match; mixed GPU adapters (Metal vs Vulkan) emit `backendWarnings`; open-book `L4b` stays in its own track with Auto stroke/gzip caps.
- **Comparing across releases (`0.5.2 ↔ 0.6 ↔ future`):** Never compare raw numbers across scorer profiles. To compare, pair paintings head to head and refit with [`bench/elo06`](../elo06/README.md), pinned at **`Auto 0.6 = 1000`**. The Auto 0.1 -> 0.6 ramp is the example: [how Auto improved](../../README.md#how-auto-improved-01--06) (`docs/img/auto-evolution.svg`).
- **API cost (`scripts/readme/cost_util.py`):** Pareto charts default to **Wait-Free API Cost** — list-price token cost minus artificial `./unpaint wait` polling turns (exact per-request subtraction for `agy`/`claude`; conservative ratio for `muse`/`codex`), and repair `claude`'s cumulative `total_cost_usd` reporting.

> **Actual benchmark spend is higher than Wait-Free API Cost** once you add wait-polling latency, prompt-cache misses, CLI retries, GPU rendering hours, and Open Panel H100 scoring. Studio Graphs exposes both **Wait-Free** and **Raw** cost via a top-bar toggle.
