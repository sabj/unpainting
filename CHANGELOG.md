# Changelog

## 0.6.2 (2026-12-25)

Brushes stay where the artist puts them, previews and finals paint faster, Auto no longer copies small lights from the original, and L4B can start from L4B Auto's finished painting.

Painting
- Washes stop at the edge an artist asks for. The brush used to be sent past the edge and turned round out there, so paint ran several millimetres over and the hairs left spikes. A plain rectangle spilt about 38% of its area over the edge; it now spills about 7%.
- Washes have no white wedges in them. A recharged brush landed on its tip exactly where it had lifted, which left a triangle of paper on each side of the join; it now lands back in the wet wash. Auto also touches in any gap big enough to see. Its Manet plan had 94 of them and has 7.
- A scripted wash has a clean end. Its lanes left a row of points up to a brush's width deep; the same brush is now pulled once along the end.
- Strokes and scripted washes dry at the darkness they were mixed for. Dry strokes were held to 0.8 of their paint and tried on scraps too coarse to read a brush over 3 mm: a 3 mm stroke mixed for L* 20 dried at 30, and now dries at 23. A dry wash took 5 to 35% too much paint, and a wet wash the artist drew as strokes took 0.62 to 0.83 of its own.
- A wash is laid in one go, and so is a set of strokes. Water that crept past the last lane used to count as wet paper from somewhere else, so the sheet was dried in the middle of the wash and the rest went on as a second layer, a dark band with saw-teeth.
- Auto's dry washes of several lanes are tried as patches of themselves before they are painted, as an artist's are. Its large washes keep 93% of their planned paint where they kept 67%.
- A wide brush runs over specks narrower than a twentieth of its width. One white dot in a study lifted a 38 mm brush for four of its radii, and small brushes filled the gap: Manet's wall looked like broken slate.
- Small brushes finish a wide wet wash with the wash's own paint. They were charged 3.5 times as much and left dark patches at its edges.
- Paper has a finer tooth, set by the texture of flat washes in seven scanned watercolours, and a wash granulates the same on coarse cells as on fine ones.
- A graded wash follows the ramp the artist asked for. It used to turn back partway, and a strength of zero was painted at full strength.
- Auto keeps paper white only where its studies do. 0.6.1 also read small lights straight from the original, which added up to 5.7% of the sheet and left white flecks.
- Auto counts the tint of toned paper once. Studies in the picture's own colours already show it, and the plan added it again: Prout, Cezanne, Morisot, White Ships, Bonington and Ender came out orange and 3 to 10 L* dark. On those six its paintings now lie 4.0 from the original on average where they lay 8.0 (CIEDE2000, softened).
- Auto reads the paper inside a mount. The mount or scanner's bed round Guardi, Morisot and Cezanne was taken for the sheet, so they were painted on paper that was too white or too yellow. On 17 pictures the rule was not made on, the planned colours land half as far off (0.65 a*b* where it was 1.24). A pale sky inside a mount is not taken for paper when anything in the picture is lighter.
- Studies that show a light cream sheet have their paints picked against that sheet. The cream counted as a colour to mix, and Tiepolo's brown shadows came out olive.
- A drawing in one colour gets two paints only when they hold its hue, and three when no pair does. Guardi's brown came out green.
- A named form's outline no longer cuts into the paper when a picture has one study.
- Auto's wide washes have no pale wedges between their lanes. Small patches used to be laid after the wide lanes had begun to set, one coat against the lanes' two. The edge is now cut in first, small strokes go before the wide ones, and each load is charged for the strokes that share its ground.
- A brush pressed so lightly that it touches no paper on its trial scrap takes its technique's usual charge. It used to stop the painting.
- Paintings no longer stop on an M1's GPU with "drying pressure did not converge". That GPU rounds `exp2`, which left small puddles without an answer; powers of two are now exact on every GPU. 0.6.1 has the fault.

L4B (experimental)
- `harness/open-book/l4b-auto.mjs` paints L4B Auto: the code planner's washes, corrected against the original over a few proofs, with marks read from it.
- `harness/l4b-seed.mjs` writes that painting out as a script, and `UNPAINT_L4B_SEEDS` starts L4b sessions from it.
- A seed keeps the drawing of Auto's painting. Without it the cat lost an eye that is mostly pencil lines.
- Sessions get a catalogue of the original's regions, marks and lines, a list of the forms their last proof lacks, and a cap on strokes and scattered marks. The best-scoring full proof becomes the final.
- A wash the plan gives no paint is left out of a seed and recorded. One such wash used to stop Manet.
- A mark that falls on paint already as dark as paint gets is left out with a note. That stopped Manet too.

Inputs
- Bonington, Tiepolo and Morisot get toned studies, which closes the check left open in 0.6.1. Their 0.6.1 studies had more than one named form in ten over 8 L* off the original. Over all fifteen pictures 124 of 230 forms were off with the 0.6.0 studies, so L3 and L4 artists were told to paint too pale. With the 0.6.1 studies 16 were, and with these 10 are. `npm run fetch-inputs` brings them.
- `prepare/study_tone.py` no longer spreads a black line at the edge of a scan into the study beside it.
- `prepare/pack_inputs.py` builds a release's inputs from the last release's and new studies. A study that fails its checks is refused unless a reason is given.

Harness
- Brush tests run on all but two cores, 12 at most, and are kept. Each fine dry mark was tried again and again on one core, for nine minutes before one Homer script's first stroke. A very long mark is tried on a stretch of itself, and a script's wash waits only for its own marks.
- Previews are painted in full mode, as their finals are, and both are faster. A half-size follow-up preview of Sonnet 5.6's cat takes 30 seconds on an M4 mini and a full-size final with its film 102. Before this release's speed work they took 80 and 201.
- A drying takes steps as long as what is happening on the paper allows: 0.3 s while a wash levels, 1 to 2 s while water stands, 14 s once the paper only drains. It took 0.1 s and then strides of 14 s. Six paintings by four artists now lie 8 to 22% nearer the same paintings in very fine steps, for half the work.
- Where water runs into damp paint, the levelling goes in two or three moves a step. At 0.3 s a step a wash laid against a damp one came out worse than before; it is now nearer the fine steps than in 0.6.1: 2.0, 2.9 and 1.6% of the paint off on three papers, where 2.6, 3.5 and 2.1% was.
- A sheet that goes from damp back to wet while it dries gets its full steps again. It could never dry after that, and the painting stopped with "still wet after dry() limit". Two of L4B's first three paintings did.
- The levelling of a wash is solved to one part in ten thousand where it was one in a million, and the drying at its edges to one in a thousand. The pictures differ by 0.002 of 255 levels.
- Previews of one session share their paper, palette and trial marks. These were filed under each script's file name or the sheet's size, so most were made again every time.
- Every brush is tried in full mode, for previews too. A preview is charged as its final will be, and the final finds its previews' marks kept.
- Previews skip the logs no preview reads.
- Saved trial marks are cleared when under 12 GB of disk is free. The limit was 24, so a machine with 22 GB free tried every brush again for every painting.
- A preview of part of the sheet lays only what can reach its box. It also measures named forms inside the box alone: forms outside it used to be read on bare paper and called too pale.
- Trial marks share GPU engines that stay warm, and stop once their reading is settled. Auto's run longest first; a script's are tried in painting order while it paints.
- Drying does less work on a sheet that is already dry, and a wash checks its paper once.
- The painter waits for the GPU far less. A wet bed is read half the remaining steps apart, no paper is read only for the log, and the edge watch and the paint film run on wet tiles.
- Previews no longer wait on a limit of two per command. Finals go first, then short previews, and nothing waits more than ten minutes behind newer work.
- `harness/model-test.mjs` tests models with one command: `quick` paints the core five once at L4, `full` all fifteen twice and the core five at L2. It carries on after a stop, uses this Mac and render machines side by side, and writes a report with ranges for these pictures and for any pictures like them.
- A look, a final or an L4B Auto proof whose painter lost the GPU, or was killed on a render machine, is painted again. It used to cost the session.
- A Gemini session keeps its sight when its program updates itself. It could no longer open the pictures beside its proofs, and was scored as clean. Four 0.6.0 runs at L4 have such refusals.
- New artists: Claude Opus 5.6, Sonnet 5.6 and Haiku 5.5 (medium), and Gemini 4 Carbon (low) and Hydrogen (low, xhigh).
- A session whose own viewer cannot open its pictures is not started, painted or scored.
- A disk that fills up counts as the machine's failure. It used to be scored as the artist's. A painting needs 10 GB free to start and 2 GB to go on; it used to stop at 10.
- A plan prepared after the sync is sent to the render VM with its job.
- `passage-delivery.jsonl`, which nothing reads, is written only with `UNPAINT_DELIVERY_LOGS=1`.
- `bench/guard/command-humanity.mjs` reports how mechanical a painting's strokes are.
- GitHub runs the tests again: on a software GPU, and the physics tests on an M1 as well. They had failed there since 0.6.1.

Judging
- `bench/scorer/finish.py` compares two finished paintings of one picture by likeness, handling, tone and faults (`docs/judging.md`).
- Its three judges see ten full-size places between them, two at a time. One is wherever the two paintings differ most.
- `bench/scorer/rulers.py` measures faults that vision models miss: saw-tooth edges, blur, lost forms, the worst form's tone, and forms drawn beside their place. Only faults cost.
- On five pictures nothing was tuned on, `finish.py` sees 29 of 30 faults of drawing and handling clearly, where it saw 22 without the rulers and with three places. Over all 54 faults, tone too, it misses 9 where it missed 21. A slight loss of contrast still passes.
- `bench/scorer/elo_ladder.py` has a strict humanness headline. It applies only when the results carry humanness scores (`bench/scorer/humanness.py`), and no published score uses it. The headline is Quality Elo less the mean penalty of an artist's paintings. A score of 100 is an average real painter and 0 an average fake. A painting loses nothing at 30 or more and up to 400 points as its score falls to 0; below 0 it loses every quality reading as well. Strokes laid in a machine's order cost 200 unless the score costs more. The judged half of the score needs six example strips that are not in this repo.
- `finish.py` calls a pair split when its total is clear and the judges clearly see the opposite. Measured tone could outvote every one of them.
- L4B paintings are listed apart from the ladder, by quality alone.

## 0.6.1 (2026-12-21)

Fixes found while finishing the 0.6 benchmark, checked colour studies, and a harness that reruns the whole grid.

Engine
- Masking fluid goes on after the opening drawing has set. Lifting it used to take the ink drawn over it, so lines came out hollow wherever the plan reserved paper.
- A wet-into-wet stroke whose bed dried patchy before it landed is laid into a re-wetted bed. Cezanne's preparation used to stop there.

Harness
- A session writes only in its own folder and temp folder, and L1–L3 rounds see nothing of the home folder.
- `run.json` records where every look and the final were painted, and each run gets a status before scoring: clean, budget stop, model failure, disqualified or machine failure.
- `rebench.mjs` runs the full grid on cloud VMs and resumes from disk.
- Remote painting outlasts a lapsed credential, a VM that briefly stops and an output of several gigabytes.
- Remote painting works over SSH (`UNPAINT_VM_CLI=ssh`: RunPod, any cloud instance) or through a provider's own command line. `vm-sync.mjs` sets a VM up and checks it.
- The L4b brief describes the real judging.

Scoring
- The scorer's headline is Quality, Process and Combined Elo against Auto (`bench/scorer/elo_ladder.py`). Machine failures are left out and listed.

Inputs
- A colour study must pass `study_check.py` before it is used, and `study_select.py` picks one per level so the three step apart in detail.
- The inputs bundle includes the toned studies used in nine GPU comparisons. `study_tone.py` gives the 0.6.0 studies the source's broad value and colour. The other six pictures use the previously selected studies.
- A subject is read as near-monochrome only when its colour follows its value. A toned landscape with warm washes beside greys of one value used to be painted brown throughout.

To do
- Some toned studies exceed `study_check.py`'s `detail` and `mid` caps.
- Rerun the full grid, every model at L1–L4, on one render backend.
- Review three planner rules fitted to one picture each, and remove those that do not hold in general. Each changes what Auto paints, so rerun the benchmark after:
  - the wet-reach guard: a wet-on-wet base wash within 14 mm of a narrow (under 20 mm) reserved light is laid dry (fitted to Mittens' chin);
  - the warm stamp guard: an isolated saturated warm mark on a pale plane is rejected (fitted to White Ships' hawsehole);
  - the pale-sky tint: a sky a few L* under the study's white is read as tint (`study-clusters.mjs`, fitted to Ender and Bonington).
- The test fix on `main` removed nine tests 0.6.0 did not meet. Decide which of those behaviours to bring back.
- `study_2` is weak at mid-scale value and form.
- Drawing phases laid during the washes still go on over the masking fluid.

## 0.6.0 (2026-12-14)

Cleaner washes, and the benchmark moves to Elo.

- Benchmark scores are Elo now (Quality, Process and Combined, Auto 0.6 = 1000).
- Washes join without white seams, and the sheet edges no longer saw-tooth.
- Warm washes on buff or cream paper no longer turn blue-grey, and pale skies are no longer mistaken for bare paper.
- Outlines no longer swell into blobs, and the last stage lays a tenth as many tiny strokes, so paintings render about twice as fast.
- Fixed a memory leak (Kasha's peak went from over 50 GB to 8 GB).
- New Clouds demo; Layers and Paint Lab updated to 0.6.
- Paintings can run on a cloud GPU over SSH (`UNPAINT_VM_CLI=ssh`, `harness/vm-sync.mjs`), checked on RunPod.


### Fixes since 0.6.0

- The benchmark's pictures are a release download: `npm run fetch-inputs` (300 MB, checked against `bench/inputs-manifest.json`). The harness no longer looks in a folder on the author's Mac.
- README: the examples need Python and SAM; `--gpu off` runs on the CPU.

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
