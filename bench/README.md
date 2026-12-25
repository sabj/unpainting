# unpaint-bench

AI models paint the same pictures as Auto, with the same brush and pen. Two open judges look at two paintings at a time and pick the better painting and the more human build-up. Auto 0.6 = 1000; each painting is one match.

<p align="center"><picture><source srcset="../docs/img/bench-06-grid.webp" type="image/webp"><img src="../docs/img/bench-06-grid.gif" width="1000" alt="Prout's Laundresses painted at once by Auto 0.6 and ten model runs, from blank paper to finished, each tile with its Elo"></picture></p>

Prout, ten models and Auto painting at once. The number is Elo. Original: Samuel Prout, Laundresses before the Wasserturm, Nuremberg (National Gallery of Art, Washington).

Only Codex Astra 6.3 clearly beats Auto. Click through every painting in the [0.6 Explorer](https://sabj.github.io/unpainting/demos/bench-06/).

## What each level gets

<p align="center"><img src="../docs/img/bench-06-levels-what.webp" width="1000" alt="The pictures handed to the model at L1, L2, L3 and L4: the source; plus three colour studies; plus a drawing, traced shapes and Auto's painting; at L4 the same pictures plus a terminal"></p>

The real files from one run.

<p align="center"><picture><source srcset="../docs/img/bench-06-levels-neon.webp" type="image/webp"><img src="../docs/img/bench-06-levels-neon.gif" width="1000" alt="Gemini 4 Neon painting Mittens at L1, L2, L3 and L4 side by side, with its Elo at each level"></picture></p>

Same model, same picture, L1 to L4. More help isn't always better. Target: photo by Sam Jackson, made into a watercolour image with an image generator.

## The test looks

<p align="center"><img src="../docs/img/bench-06-looks.webp" width="760" alt="Codex Astra 6.3's eight test looks at L4 on Mittens, in order, then its final painting"></p>

At L4 the model can paint test versions as it goes, about ten at half size. Astra 6.3 made eight here, then the final.

## L4 leaderboard (medium effort)

<!-- rel06:headline:start -->
| # | Painter | n | **Combined** (95% CI) | Quality | Process | $ / painting |
|---:|---|---:|---:|---:|---:|---:|
| 1 | Codex Astra 6.3 [Med] | 5 | **1210 (1114–1327)** | 1329 | 1143 | $4.81 |
| 2 | Gemini 4 Carbon [Med] | 5 | **1021 (867–1195)** | 1012 | 1032 | $12.96 |
| 3 | Claude Fable 5.2 [Med] | 5 | **988 (893–1065)** | 964 | 1010 | $3.84 |
| 4 | Codex Astra 6.2 [Med] | 5 | **980 (902–1051)** | 1081 | 888 | $8.63 |
| 5 | Gemini 4 Neon [Med] | 5 | **968 (880–1056)** | 882 | 1043 | $5.27 |
| 6 | Claude Opus 5.5 [Med] | 5 | **896 (826–950)** | 779 | 987 | $2.13 |
| 7 | Codex Sol 6.2 [Med] | 5 | **781 (665–895)** | 694 | 834 | $2.40 |
| 8 | Claude Sonnet 5.5 [Med] | 5 | **560 (445–646)** | 327 | 686 | $0.31 |
| | Auto 0.6 | 5 | **1000** | 1000 | 1000 | $0 |

$ = model API cost per painting, not counting turns spent waiting for renders.
<!-- rel06:headline:end -->

<p align="center"><img src="../docs/img/bench-06-leaderboard.webp" width="900" alt="L4 leaderboard: each model's Elo, with its five paintings as small dots"></p>

<p align="center"><img src="../docs/img/bench-06-pareto.webp" width="900" alt="Elo against model API cost per painting at L4"></p>

<p align="center"><img src="../docs/img/bench-06-levels.webp" width="900" alt="Each model's Elo at every level it ran"></p>

L3 is often the best level. It makes the model look at its painting every round; at L4 it can skip that.

<p align="center"><img src="../docs/img/bench-06-effort.webp" width="900" alt="Gemini Elo by effort setting"></p>

Effort, for Gemini only. These are the first L4 runs, made without the starting pictures, so only compare within a model.

<details><summary>Every model at every level</summary>

<!-- rel06:ladder:start -->
| # | Painter | Level | n | **Combined** (95% CI) | Quality | Process |
|---:|---|---|---:|---:|---:|---:|
| 1 | Codex Astra 6.3 [Med] | L3 | 5 | **1334 (1226–1512)** | 1443 | 1271 |
| 2 | Codex Astra 6.3 [Med] | L4 | 5 | **1210 (1114–1327)** | 1329 | 1143 |
| 3 | Codex Astra 6.3 [Med] | L2 | 5 | **1137 (1085–1192)** | 1414 | 956 |
| 4 | Codex Sol 6.2 [Med] | L2 | 5 | **1089 (952–1267)** | 1165 | 1032 |
| 5 | Gemini 4 Carbon [Hi] | L3 | 5 | **1053 (947–1152)** | 1090 | 1027 |
| 6 | Gemini 4 Carbon [Med] | L4 | 5 | **1021 (867–1195)** | 1012 | 1032 |
| 7 | Gemini 4 Carbon [Hi] | L2 | 5 | **1019 (921–1100)** | 960 | 1071 |
| 8 | Codex Sol 6.1 [Med] | L3 | 5 | **1016 (811–1156)** | 1071 | 975 |
| 9 | Gemini 4 Carbon [Hi] | L1 | 5 | **1011 (912–1099)** | 974 | 1049 |
| 10 | Codex Astra 6.2 [Med] | L2 | 5 | **996 (910–1095)** | 1123 | 873 |
| 11 | Claude Fable 5.2 [Med] | L4 | 5 | **988 (893–1065)** | 964 | 1010 |
| 12 | Codex Astra 6.2 [Med] | L4 | 5 | **980 (902–1051)** | 1081 | 888 |
| 13 | Claude Opus 5.5 [Med] | L3 | 5 | **969 (793–1162)** | 997 | 942 |
| 14 | Gemini 4 Neon [Med] | L4 | 5 | **968 (880–1056)** | 882 | 1043 |
| 15 | Codex Sol 6.1 [Med] | L2 | 5 | **938 (844–1005)** | 926 | 946 |
| 16 | Gemini 4 Neon [Med] | L2 | 5 | **912 (817–1004)** | 799 | 1000 |
| 17 | Claude Opus 5.5 [Med] | L4 | 5 | **896 (826–950)** | 779 | 987 |
| 18 | Claude Opus 5.5 [Med] | L2 | 5 | **862 (660–1111)** | 786 | 910 |
| 19 | Codex Sol 6.2 [Med] | L3 | 5 *(1 failure)* | **852 (665–1007)** | 855 | 836 |
| 20 | Gemini 4 Neon [Med] | L3 | 5 | **826 (723–940)** | 739 | 886 |
| 21 | Gemini 4 Neon [Med] | L1 | 5 | **805 (600–953)** | 745 | 842 |
| 22 | Codex Sol 6.2 [Med] | L4 | 5 | **781 (665–895)** | 694 | 834 |
| 23 | Claude Sonnet 5.5 [Med] | L3 | 5 | **748 (516–930)** | 563 | 865 |
| 24 | Muse Wonder Full [Med] | L3 | 5 | **708 (560–840)** | 493 | 851 |
| 25 | Muse Wonder Full [Med] | L2 | 5 | **628 (519–704)** | 585 | 611 |
| 26 | Claude Sonnet 5.5 [Med] | L4 | 5 | **560 (445–646)** | 327 | 686 |
| 27 | Claude Sonnet 5.5 [Med] | L2 | 5 | **509 (341–627)** | 268 | 639 |
<!-- rel06:ladder:end -->

</details>

### What I fixed to make 0.6 fair

- At L4, only Codex got the starting pictures at first. All Claude and Gemini L4 runs were redone with them.
- Runs that broke for machine reasons were redone. A real model failure counts as a lost match.
- The old score is gone. It's Elo now.

### Known limits

- The studies are the old block-ins, too pale in places. Better ones came in 0.6.1 and 0.6.2.
- Four L4 paintings come from sessions that could not open some of their pictures: Gemini 4 Carbon's Manet, Prout and Turner and Gemini 4 Neon's Prout. 0.6.2 fixes the cause.
- Core 5 only, and not every model ran every level.
- One engine bug (pale ink under masking fluid) touched one painting, Auto's Prout.

## Pictures

Fifteen pictures in four groups of three museum works, plus three made with an image generator. The benchmark uses the first of each group (Core 5). Credits are in [PICTURES.md](PICTURES.md).

| Group | Pictures |
|---|---|
| Figural | Manet, Morisot with a Fan · Tiepolo, Bacchus and Ariadne · Homer, The Water Fan |
| Architectural | Prout, Laundresses before the Wasserturm · Guardi, A Colonnade · Bonington, French Town |
| Landscape | Turner, The Fort of L'Esseillon · Sargent, In Austrian Tyrol · Ender, Mountain Valley |
| Abstract or loose | Sargent, White Ships · Morisot, Avenue du Bois · Cezanne, Bathers Under a Bridge |
| Generated | Mittens · Kasha portrait · Yale Rosewalk |

## Levels

| Level | What the model gets | How it paints |
|---|---|---|
| L1 | The picture, the [script format](../docs/painting-script.md) and painting tips | Writes a script, a few rounds |
| L2 | + three colour studies | Writes a script, a few rounds |
| L3 | + a drawing (optional), named forms, traced shapes, Auto's plan and painting | Writes a script, a few rounds |
| L4 | Same as L3 | A terminal with Python and `./unpaint` |

For each picture the session has 60 minutes on the clock and about ten half-size test looks.

## Run it

Needs a Mac, a GPU (here or a cloud VM), Node 25+, a Python with `bench/scorer/requirements.txt` (`.venv-seg/bin/python` has them), and a signed-in model CLI (`codex`, `claude`, `agy` or `muse`). Setup and sign-in: [running](../docs/running.md#run-the-benchmark).

```sh
npm run fetch-inputs   # the 15 pictures' studies, drawings and forms (298 MB)
# 1. Prepare Auto (once per commit)
npm run paint -- mittens-closeup-qs prepare --level L4

# 2. Paint Auto and one model run
node harness/cli.mjs mittens-closeup-qs paint --out work/my-06/mittens--auto
node harness/cli.mjs mittens-closeup-qs paint \
  --author astra63-m --level L4 --work session --out work/my-06/mittens--astra63-m--L4

# 3. Judge with Qwen 3.8 27B and Gemma 4 31B, hosted (export OPENROUTER_API_KEY from openrouter.ai/keys)
JUDGE_ROUTE=openrouter python3 bench/scorer/score.py \
  work/my-06/mittens--auto work/my-06/mittens--astra63-m--L4 \
  --profile 0.6 --human-mode versus-auto --out work/my-06/scores

#    or on your own GPU: docs/scoring.md#running-it

# 4. Elo against Auto. Its 1000 is the Auto you painted here; the table above has Auto 0.6.0
ELO06_READINGS=work/my-06/scores/readings python3 bench/elo06/elo3.py work/my-06/scores/results.json --out work/my-06/scores
```

`python3 bench/elo06/refit.py --out /tmp/elo06` refits the published ladders from the committed matches, with no GPU ([details](elo06/README.md)). Model keys are in [`harness/authors.json`](../harness/authors.json). For many pictures and machines see [running](../docs/running.md).

## Older rounds

V1–V5 ran on 0.1.0 and 0.1.1 with the scoring of the time ([leaderboard](https://github.com/sabj/unpainting/blob/v0.3.2/bench/results/leaderboard.md), [gallery](https://github.com/sabj/unpainting/blob/v0.3.2/bench/results/gallery.md), [findings](https://github.com/sabj/unpainting/blob/v0.3.2/bench/results/FINDINGS.md)). The 0.5.1 tables are in tag [`v0.5.1`](https://github.com/sabj/unpainting/blob/v0.5.1/bench/README.md).

<!-- rounds-table:start -->
| Round | What the model gets | Learns between tries | Winning painting (J1) |
|---|---|---|---|
| V1 | A painting toolkit and the targets | No | <a href="https://github.com/sabj/unpainting/blob/v0.3.2/bench/results/gallery.md"><img src="https://raw.githubusercontent.com/sabj/unpainting/v0.3.2/bench/runs/v1-naive/argonmed/1/hills.webp" width="96" alt="Gemini 4 Argon (Medium), hills, 72.95% of target"></a> |
| V2 | V1 plus the technique guides | No | <a href="https://github.com/sabj/unpainting/blob/v0.3.2/bench/results/gallery.md"><img src="https://raw.githubusercontent.com/sabj/unpainting/v0.3.2/bench/runs/v2-skill/argonmed/3/hills.webp" width="96" alt="Gemini 4 Argon (Medium), hills, 73.43% of target"></a> |
| V3 | V2 plus its own earlier tries | Yes | <a href="https://github.com/sabj/unpainting/blob/v0.3.2/bench/results/gallery.md"><img src="https://raw.githubusercontent.com/sabj/unpainting/v0.3.2/bench/runs/v3-informed/astra/3/south-france.webp" width="96" alt="Codex Astra, south-france, 74.02% of target"></a> |
| V4 | The full painting pipeline | No | <a href="https://github.com/sabj/unpainting/blob/v0.3.2/bench/results/gallery.md"><img src="https://raw.githubusercontent.com/sabj/unpainting/v0.3.2/bench/runs/v4-pipeline/argon/1/mittens.webp" width="96" alt="Gemini 4 Argon (High), mittens, 77.17% of target"></a> |
| V5 | The full pipeline plus its own earlier tries | Yes | <a href="https://github.com/sabj/unpainting/blob/v0.3.2/bench/results/gallery.md"><img src="https://raw.githubusercontent.com/sabj/unpainting/v0.3.2/bench/runs/v5-self-study/astra/3/mittens.webp" width="96" alt="Codex Astra, mittens, 84.13% of target"></a> |
<!-- rounds-table:end -->
