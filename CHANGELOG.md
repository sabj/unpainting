# Changelog

## 0.6.1 (in progress)

Benchmark harness fixes found while finishing the 0.6 benchmark. The painter is unchanged.

- At L4 every model gets the same starting pictures.
- The time limit can be raised, and L4 uses it too.
- A look or final that the GPU fails to start, or that crashes, is painted again (up to 3 times) and not charged.
- `--jobs` holds across the whole machine.
- A session that names its own folder by a relative or mistyped path is no longer disqualified.

### To do

Benchmark
- Run Extended 10 for Auto and every model
- Rerun every model at L1 to L4 on one render backend, after fixing the NVIDIA ink bug
- Redo or drop L4′ (preloaded context)
- Tell L4 that a program may write `script.json`

Harness
- Make `./unpaint look` block until the look is ready
- Tighter sandbox at L1 to L3
- An inline way to give agy its pictures
- Say where scratch files go
- Label each run clean, budget stop or machine failure before scoring

Scoring
- Quality, Process and Combined Elo as the headline everywhere
- Show every judge pair in both orders
- Tie quality and process readings to the same painting
- More process readings per painting
- Judge Astra 6.3's whole film

Engine and inputs
- Better mid-scale value and form in the middle study
- Check regenerated studies for hue drift and spatter
- Freeze the subject list per release
- Fix the failing touch-layer test

Housekeeping
- Split the mushroom demo
- Repair old Fable cost records

## 0.6.0 (2026-12-08, pre-release)

Cleaner washes, and the benchmark moves to Elo.

- Benchmark scores are Elo now (Quality, Process and Combined, Auto 0.6 = 1000).
- Washes join without white seams, and the sheet edges no longer saw-tooth.
- Warm washes on buff or cream paper no longer turn blue-grey, and pale skies are no longer mistaken for bare paper.
- Outlines no longer swell into blobs, and the last stage lays a tenth as many tiny strokes, so paintings render about twice as fast.
- Fixed a memory leak (Kasha's peak went from over 50 GB to 8 GB).
- New Clouds demo; Layers and Paint Lab updated to 0.6.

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

The lines are Auto's Quality and Process. A star is the best model of that release, where it was measured on this scale.
<!-- rel06:ramp:end -->

## 0.5.1 (2026-11-27)

A 10× faster painter and a 15-picture benchmark.

- WebGPU rendering on Metal and Vulkan is about 10× faster: a quarter sheet takes 2 to 7 minutes on an M5 Max.
- 15 benchmark pictures: 12 museum works and 3 generated, including Yale Rosewalk.
- New ladder: L1 the picture only, L2 adds three colour studies, L3 adds the drawing, named forms and Auto's painting, L4 an open session with tools.
- Two open-weight judges (Qwen 3.8 27B and Gemma 4 31B) that run locally or through OpenRouter; 330 runs scored.
- Layers demo moved to Yale Rosewalk.
- This run counted harness waits against L1 to L3 time, so its level comparisons need a rerun.

## 0.5.0 (2026-11-26)

GPU paper physics.

- Wet paint flows through cold-press paper, backruns into damp washes and granulates into the paper's valleys, on the GPU (Metal and Vulkan).
- Strokes that turn or reverse no longer clip their own start.
- Brush calibration runs in parallel, and frames are saved without stalling the GPU.

## 0.4.0 (2026-11-24)

Wash physics and a new benchmark.

- Paper cockle, backruns, damp levelling and paper grain (optionally from scanned paper).
- Brushwork follows forms, with uneven load and organic edges.
- One command, `npm run unpaint`.
- New benchmark: Auto and models at levels 1 to 4 on a quarter sheet, scored against Auto. The old V4 and V5 rounds replay only from tag `v0.3.2`.

## 0.3.2 (2026-11-09)

Defect repairs, with no gain in score or speed.

## 0.3.0 (2026-11-07)

Faster painting.

- The five benchmark paintings, replayed from the same plans, took 14:47, against 21:13 on 0.2.1 (1.4× faster).
- Combined GPU steps, fewer readbacks, and empty layers are no longer stored.

## 0.2.1 (2026-10-22)

Pencil by default, pen and wash on request.

- Every picture gets a pencil drawing unless ink is asked for.
- Opt-in pen-and-wash recipe that follows the source's own pen lines.
- Default scores match 0.2.0.

## 0.2.0 (2026-10-20)

7% higher scores in 46% less time.

- On the published Opus V5 plans: 7% higher score than 0.1.1, in 46% less time.
- Pencil is the default drawing; ink is opt-in.
- Every picture is segmented before planning, so regions follow the picture's edges.
- One plan sets the drawing, the washes and their order.
- `npm run doctor` checks the setup.

## 0.1.1 (2026-10-15)

Benchmark patch.

- New models: Gemini 4 Argon, Gemini 3.8 Flash, Muse Spark 1.3, Muse Wonder and Muse Wonder Full.
- Scoring aligned across models; judges can run through OpenRouter.
- The painter is unchanged, so 0.1.0 and 0.1.1 scores compare directly.

## 0.1.0 (2026-10-07, updated 2026-10-10)

First release.

- Watercolour, paper, brush, dip pen and pencil simulation, on CPU and WebGPU.
- A command-line painter, JSON stroke plans and Paint Lab.
- Benchmark rounds V1 to V5.
- Every painting records the release and version it was painted with.
