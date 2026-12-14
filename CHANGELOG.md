# Changelog

## 0.6.1 (in progress)

### Fixed while finishing the 0.6 benchmark (harness only; `src/` unchanged)
- L4: every CLI gets the same starting pictures (source, tiles, `study_2`), logged in `delivered-images.json` (`846d7930`).
- The elapsed safety stop is configurable (`UNPAINT_WALL_FLOOR_MINUTES`) and reaches L4 (`112f0463`, `0c671481`).
- A look or final the GPU fails to start, or that crashes on a signal, is painted again up to 3 times and never charged
  (`e2bf5f04`, `46206c98`, `e5cc48b0`).
- `--jobs` holds across the machine: one lock around count and start, longest wait first (`machine-gate.mjs`, `4365c90a`).
- A session naming its own folder by a relative or mistyped path is no longer disqualified (`ddb2378f`).

### To do

Benchmark
- Run Extended-10 for Auto and every model. Re-prepare Homer first: its middle study no longer matches its plan's pin.
- Rerun the full grid (every model × L1–L4) on one render backend. Fix the NVIDIA ink bug (hollow Prout) before any
  cloud run.
- Redo L4′ (preloaded context) properly, or drop it.
- Add one line to the L4 brief: `script.json` may be written by a program. A/B on Opus and Neon first.

Harness
- Make `./unpaint look` block instead of polling (25–110 polling turns per L4 painting, 1.3–4× API cost).
- Seatbelt: hide home, `/Users` and `/Volumes` at L1–L3; put claude's L1–L3 under seatbelt; limit writes to the
  session's own temp folder (Opus wrote `../unpaint-gen`); give agy its own home; clean up `unpaint-iso-*` on exit.
- agy has no picture flag and is asked to open the pictures; find an inline route.
- Session README: say where scratch files go (no `/private/tmp`; Claude Code refuses a bare `sleep 60`).
- Classify each run as clean, budget stop or machine failure before it is scored.

Scoring
- Headline: Quality, Process and Combined Elo, replacing the `H/65` gate.
- Show every judge pair in both orders (Qwen picked the second-shown 59% of the time, Gemma 54%).
- Tie quality and process readings to the same painting by image hash.
- More process readings per painting (pairwise judges agree at r 0.77).
- Astra 6.3 native video: judge the whole film, not 5 frames. Needs the Responses API.

Engine and inputs
- `study_2` is weak at meso-scale value and form (the same for every painter in 0.6).
- Check regenerated studies for hue drift and spatter before accepting them.
- Freeze a subject registry per release; render 0.1–0.3 at full size for the release ramp.
- `src/planner/washes/touch-layer.test.mjs` fails on 0.6 (3 touches, expected 2).

Housekeeping
- Split `demos/fungi/mushrooms.mjs` (12,016 lines).
- Repair old Fable `usage.json` files on disk (summed, not cumulative, cost).

## 0.6.0 (2026-12-08, pre-release) — Unified Wash Gestures, Toned-Sheet Optics, Bounded Line Geometry & Clean Stage 4 Brushwork

- Benchmark headline is now Elo (Quality, Process, and Combined, fitted on each match's average result; Auto 0.6 = 1000; one match per painting, vs Auto and head to head; a genuine failure is a lost match). The gated `C = Q × min(1, H / 65)` stays only as a secondary "old C" view.

Major painter and planner upgrade on branch `0.6` (`1c028b67`), verified across all 15 benchmark subjects (`Auto 0.6-v5/v6/v7`), `L2`/`L3` model pilots (`Sonnet 5.5` + `Codex Sol`), rebuilt `0.6` Layers and Postcard Cloud demos, and a 12-pair local MLX Judge-the-Judges calibration check.

### How Auto improved, 0.1 → 0.6

<!-- rel06:ramp:start -->
<p align="center"><img src="docs/img/auto-evolution.svg" width="900" alt="Auto's Combined Elo per release, 0.1 to 0.6, on the same scale as the models (Auto 0.6 = 1000)"></p>

| Release | Auto Combined Elo |
|---|---:|
| 0.1 | 612 |
| 0.2.1 | 658 |
| 0.3 | 624 |
| 0.4 | 944 |
| 0.5.2 | 966 |
| 0.6 | 1000 |

The big jump was 0.4, when Auto started painting from real studies and named forms; since then it has crept up.

In the chart the two lines are Quality and Process. The table's Combined is fitted on each match's average result, so it sits near, but not exactly at, the middle of the two lines.
<!-- rel06:ramp:end -->

### Headline improvements
- **Unified Wash Gesture Planner (`src/planner/washes/wash-gesture.mjs`):** Couples brush choice, flow-following advancing-front paths, calibrated real `candidateContact` spacing, local held-edge & reserve safety (`0.00 mm²` bare-paper intrusion), taped-margin sheet-border landing ramps (eliminating left/right border saw-toothing), deterministic golden-angle cadence on broad `≥ 20 mm` mops, and transparent light-to-dark under-seam overlap between adjacent painted washes (closing bare-paper wash seams while keeping crisp dark edges).
- **Per-size wash calibration (`src/painter/calibration.mjs`, `planned-swatches.mjs`, `src/painter/stages/sheet.mjs`, `paint.mjs`):** Calibrates mixed-size round & flat wash passages per physical brush shape and radius (`3 / 7 / 13 mm` + flat) instead of starving smaller strokes with the largest mop's single swatch, restoring pigment delivery (`rel/cmd` `0.76 → 0.90–0.92`).
- **Toned-sheet transmittance optics (`src/planner/coarse/study-colour.mjs`):** Switched `studyOnPaper` / `studyLab` from scalar luminance scaling to channel-wise transmittance transfer (`c_i × p_i / r_i`), fixing warm stone & bistre washes turning blue-grey over buff and cream paper (`Prout`, `Bonington`, `Tiepolo`, `Manet`).
- **Hue-aware paper reading & raster noise guards (`src/planner/config/paper-colour.mjs`, `study-whites.mjs`):** Measures chromatic distance to the neutral-white → physical-sheet segment so cool pale skies & clouds are painted rather than reserved as bare paper; ignores `< 4 mm²` pinpoint specks in `interiorLightReach` (preventing broad wet-on-wet washes from locking dry) and filters sub-`2 L*` middle-study raster gradient specks (eliminating 588 mountain spots on `Turner`).
- **Bounded whole-ring line widening & restrained graphite (`src/planner/drawing/drawing-weight.mjs`, `prepare/vision/weigh-drawing.mjs`, `harness/drawing-strength.mjs`):** Prevents detached outline islands from exploding into spiky blobs (`Prout`, `Tiepolo`, `Kasha`), preserves restrained graphite lay-in darkness across graphite-only drawings (`Bonington`, `White Ships`), and applies the graphite cap inside the optical solve.
- **Stage 4 micro-dot elimination (`src/planner/coarse/coarse-plan-details.mjs`, `touch-layer.mjs`):** Passes `satisfiedMask` from `laid` and `inkCarriedMask` on ink drawings, replaces 1-bit RGB noise `chromaticEdge` with a perceptual `4.0 Δab` step, and applies a physical `1.5 mm²` raster touch floor — cutting stroke counts `9–10×` (`Manet` `49.7k → 5.6k`, `Kasha` `55.2k → 5.5k`), `smallShare` `0.90 → 0.23–0.33`, and GPU render time `~2×`.
- **SharedArrayBuffer memory-leak fix & RSS guardrails (`src/physics/sheet-par.mjs`, `src/painter/paint-plate.mjs`):** Size-keyed 4-slot LRU `SharedArrayBuffer` cache fixes `>50 GB` off-heap worker leak on alternating fine/coarse ink grids (`Kasha` peak RSS `>50.4 GB → 8.2 GB`) plus `PAINT_MAX_RSS_MB` monitoring.
- **Studies, Postcard Clouds & Demos:** Tightened `prepare/prompts/study_{1,2,3}.txt` and regenerated defective `guardi-study_3.png` (removed hallucinated blue splatters) and `homer-water-fan-study_1.png` (restored dramatic clouds); shipped interactive WebGPU **`demos/clouds/`** studio with 4-tier native resolution (`1440×960` → `3600×2400`), `0.7`-cell Paint Lab spacing, and smooth contour normals; updated `demos/layers` (`Yale Rosewalk`) and `demos/lab` to `0.6`.
- **Upgraded `--profile 0.6` Scorer (`bench/scorer/score.py`, `bench/docs/human-ness-rubric-06.md`):** Adds whole + 1:1 focal detail crop comparison in Quality (`versus-auto-crop`) and recalibrated process-order + `(k)/(l)` human-ness rubric (`H / 65` gating), validated locally at `$0` via Apple Silicon MLX (`gemma-4-31b-8bit`).
- **Textbook 5-Domain Repository Reorganization & Deep Deslop:** Reorganized the entire codebase into five clean domains (`src/{physics,palette,planner,painter}`, `prepare/`, `harness/`, `bench/`, `demos/`, plus `scripts/`), eliminating `tools/`, `bench/v4v5/`, `bench/v6/`, old `bench/runs/` blobs, and retired pre-0.6 flags — cutting tracked files from `~5,500` to `~1,990` and core non-test code from `145k` to `< 98k` LOC while keeping the 360px GPU canary byte-for-byte identical.

---

## 0.5.1 (2026-11-27) — 10× Faster GPU Painter, 15-Picture Benchmark & Local-First `open2` Rescore

Major release promoting the `0.5` WebGPU painter and the complete `0.5.1` benchmark to `main`.

The 0.5.1 benchmark counted harness waits against L1–L3 author time. The model and level comparisons below describe that run and need a corrected-clock rerun to support equal-time claims. [Benchmark details](bench/README.md)

### Headline improvements
- **~10× faster rendering on WebGPU (Metal & Vulkan):** Full quarter-sheet paintings now finish in **2–7 minutes** on an M5 Max MacBook Pro (e.g. Turner 2m 13s, Yale Rosewalk 4m 14s, Mittens 7m 06s) — down from 40+ minutes in early CPU builds. Supports multi-machine render pools (`local`, Mac mini, and rented NVIDIA Vulkan pods).
- **Complete `open2` rescore (330 runs, 0 judge faults):** Replaced closed-panel scoring with a reproducible, local-first two-judge vision panel (**Qwen 3.8 27B + Gemma 4 31B**) that runs identically on Apple Silicon MLX (`$0` API cost) and OpenRouter (`r = 0.931` vs. archival 3-judge panel). Grades craft blind side-by-side against Auto 0.5 (`versus-auto`, alternating A/B) and gates craft on 10-frame process human-ness (`Combined = Q × min(1, H / 65)`).
- **Expanded 15-picture benchmark suite:** 12 museum works + 3 generated subjects including **Yale Rosewalk** — covering Core 5 across `L1–L4` (180 runs), Extended 10 at `L2` (90 runs), effort-tier sweeps (`low`/`med`/`high`/`xhigh`, 40 runs), and the **`L4b` open-book control** (proving closed-loop pixel optimization cuts `ΔE` by up to 53% yet wins `0 / 5` on craft).
- **New ladder & honest scripts (Option A + Brief 5):** `L1` bare source, `L2` three block-in colour studies, `L3` opt-in drawing + named forms + Auto reference, `L4` isolated shell (`60` model minutes, GPU wait excluded). Authored scripts get zero automatic source-pixel masking and must reserve their own whites (`lights`).
- **All-new visuals, interactive demos, and visual-first docs:**
  - Updated live **Layers** demo to **Yale Rosewalk** (21 named forms, 4 real painting stages, 3D & 2D views) alongside refreshed Paint Lab & Spore Studies.
  - Redesigned `0.5.1` editorial pipeline map, difficulty-adjusted benchmark overview, Cost-vs-Quality Pareto frontier, judging rubric & difficulty-scoring diagrams, and updated `0.5.1` Fair Mode comparison animation.

### Key benchmark findings (`open2`)
- **All 15 (`L2`):** Auto 0.5 `59.2%` · Codex Astra 6.2 `53.3% ($1.26)` · Codex Sol 6.1 `51.2% ($0.40)` · Gemini 4 Carbon `49.9% ($2.06)` · Gemini 4 Neon `45.4%` · Gemini 4 Argon `44.1%` · Codex Terra 6.1 `41.7% ($0.09)` · Muse Wonder Full `32.6%`.
- **Core 5 (`L1–L4`):** `8/9` models peak at **L3** (`Codex Astra L3 = 61.8%` beats Auto `60.1%`; Sol peaks at `L2 = 55.5%`; `0/9` peak at `L4`, where Python loops double passage counts and trip the human-ness gate).

---

## 0.5.0 (2026-11-26) — WebGPU Physics & Cold-Press Paper

- **WebGPU sheet physics on Metal and Vulkan:** Wet paint flows through cold-press paper fibres, forms capillary backruns/blooms into damp washes, and granulates heavy pigments into paper valleys as the film dries.
- **Continuous brush clearing (`endLine`):** Turning or reversing brush strokes clear their own starting line without clipping return passes.
- **Parallel swatch calibration & fast optical framing:** Pre-paints calibration swatches across CPU workers and encodes lossless frames asynchronously without stalling the GPU.

---

## 0.4.0 (2026-11-24) — Wash Physics, Organic Brushwork & New Ladder

- Added paper cockle, backruns, damp levelling, centimetre-scale paper grain relief (with optional scanned height maps), and form-following brushwork with uneven load.
- Unified `npm run unpaint` CLI and launched the 4-level independent benchmark against Auto (`V4`/`V5` retired to tag `v0.3.2`).

---

## 0.3.2 (2026-11-09) — Defect Repairs
- Stability and defect fixes; no score or speed change.

## 0.3.0 (2026-11-07) — 2.5× Faster Reference Suite
- Combined GPU steps, pruned empty layers, and reduced per-stroke readbacks; three-painting suite dropped from `12.1` to `4.7` minutes.

## 0.2.1 (2026-10-22) — Opt-In Ink & Colour Refinements
- Added opt-in ink and colour adjustments while preserving 0.2.0 default scores.

## 0.2.0 (2026-10-20) — +7% Score in 46% Less Time
- Improved planned scores by 7% over 0.1.1 while cutting runtime nearly in half; switched default drawing medium to pencil (ink opt-in).

## 0.1.1 (2026-10-15) — Hosted Benchmark Alignment
- Added more models, aligned scoring across models, and introduced hosted OpenRouter judging.

## 0.1.0 (2026-10-07 / 2026-10-10) — Initial Release
- Watercolour, paper, brush, dip-pen, and pencil simulator (CPU + WebGPU); CLI painter; JSON stroke plans; Paint Lab; target-read guard; release/commit stamping; initial benchmark rounds (`V1–V3`).
