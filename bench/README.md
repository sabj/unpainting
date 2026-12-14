# unpaint-bench

AI models paint the same pictures as Auto, with the same brush and pen. They can look at the picture but can't read its pixels with code. Two open judges (Qwen 3.8 27B and Gemma 4 31B) compare two paintings at a time: which finished painting is better, and which build-up looks more like a person painting. Every painting is one match, against Auto or another model. That gives an Elo ladder with Auto 0.6 at 1000.

Only Codex Astra 6.3 clearly beats Auto. The middle four are close. Look at the paintings in the [0.6 Explorer](https://sabj.github.io/unpainting/demos/bench-06/).

<p align="center"><img src="../docs/img/bench-elo-06.svg" width="900" alt="0.6 L4 leaderboard: Combined Elo with 95% intervals, plus Quality and Process Elo, against Auto 0.6 at 1000"></p>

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

<p align="center"><img src="../docs/img/bench-pareto-06.svg" width="760" alt="Elo against model API cost per painting at L4"></p>

<p align="center"><img src="../docs/img/bench-levels-06.svg" width="760" alt="Each painter's Elo at every level it ran"></p>

L3 is often the best level. It makes the model look at its painting every round; at L4 it can skip that.

<p align="center"><img src="../docs/img/bench-effort-06.svg" width="760" alt="Gemini Elo by effort setting, within each model"></p>

More effort helps Neon. Carbon is the same at medium and high, and medium costs more.

<details><summary>Every cell, both ladders</summary>

<!-- rel06:ladder:start -->
| # | Painter | Level | n | h2h matches | **Combined** (95% CI) | Quality (95% CI) | Process (95% CI) | vs-Auto-only Combined |
|---:|---|---|---:|---:|---:|---:|---:|---:|
| 1 | Codex Astra 6.3 [Med] | L3 | 5 | 16 | **1334 (1226–1512)** | 1443 (1287–1747) | 1271 (1163–1461) | 1255 |
| 2 | Codex Astra 6.3 [Med] | L4 | 5 | 38 | **1210 (1114–1327)** | 1329 (1234–1501) | 1143 (998–1327) | 1104 |
| 3 | Codex Astra 6.3 [Med] | L2 | 5 | 19 | **1137 (1085–1192)** | 1414 (1256–1706) | 956 (862–1045) | 1104 |
| 4 | Codex Sol 6.2 [Med] | L2 | 5 | 20 | **1089 (952–1267)** | 1165 (1001–1327) | 1032 (814–1268) | 1029 |
| 5 | Gemini 4 Carbon [Hi] | L3 | 5 | 37 | **1053 (947–1152)** | 1090 (1006–1190) | 1027 (853–1231) | 956 |
| 6 | Gemini 4 Carbon [Med] | L4 | 5 | 37 | **1021 (867–1195)** | 1012 (733–1289) | 1032 (919–1148) | 1029 |
| 7 | Gemini 4 Carbon [Hi] | L2 | 5 | 45 | **1019 (921–1100)** | 960 (863–1040) | 1071 (933–1217) | 971 |
| 8 | Codex Sol 6.1 [Med] | L3 | 5 | 28 | **1016 (811–1156)** | 1071 (848–1318) | 975 (735–1199) | 919 |
| 9 | Gemini 4 Carbon [Hi] | L1 | 5 | 34 | **1011 (912–1099)** | 974 (852–1089) | 1049 (869–1241) | 964 |
| 10 | Codex Astra 6.2 [Med] | L2 | 5 | 27 | **996 (910–1095)** | 1123 (1033–1224) | 873 (710–1024) | 964 |
| 11 | Claude Fable 5.2 [Med] | L4 | 5 | 47 | **988 (893–1065)** | 964 (792–1089) | 1010 (910–1103) | 971 |
| 12 | Codex Astra 6.2 [Med] | L4 | 5 | 38 | **980 (902–1051)** | 1081 (970–1200) | 888 (700–1023) | 986 |
| 13 | Claude Opus 5.5 [Med] | L3 | 5 | 21 | **969 (793–1162)** | 997 (794–1335) | 942 (737–1135) | 1014 |
| 14 | Gemini 4 Neon [Med] | L4 | 5 | 41 | **968 (880–1056)** | 882 (689–997) | 1043 (855–1233) | 896 |
| 15 | Codex Sol 6.1 [Med] | L2 | 5 | 24 | **938 (844–1005)** | 926 (820–1004) | 946 (784–1074) | 978 |
| 16 | Gemini 4 Neon [Med] | L2 | 5 | 29 | **912 (817–1004)** | 799 (673–874) | 1000 (860–1153) | 863 |
| 17 | Claude Opus 5.5 [Med] | L4 | 5 | 46 | **896 (826–950)** | 779 (616–873) | 987 (890–1084) | 903 |
| 18 | Claude Opus 5.5 [Med] | L2 | 5 | 31 | **862 (660–1111)** | 786 (526–1101) | 910 (681–1171) | 863 |
| 19 | Codex Sol 6.2 [Med] | L3 | 5 *(1 failure)* | 26 | **852 (665–1007)** | 855 (681–999) | 836 (582–1065) | 911 |
| 20 | Gemini 4 Neon [Med] | L3 | 5 | 34 | **826 (723–940)** | 739 (552–889) | 886 (722–1027) | 863 |
| 21 | Gemini 4 Neon [Med] | L1 | 5 | 20 | **805 (600–953)** | 745 (442–931) | 842 (562–1023) | 863 |
| 22 | Codex Sol 6.2 [Med] | L4 | 5 | 36 | **781 (665–895)** | 694 (517–856) | 834 (694–969) | 837 |
| 23 | Claude Sonnet 5.5 [Med] | L3 | 5 | 35 | **748 (516–930)** | 563 (178–817) | 865 (673–1007) | 789 |
| 24 | Muse Wonder Full [Med] | L3 | 5 | 26 | **708 (560–840)** | 493 (180–648) | 851 (709–1017) | 779 |
| 25 | Muse Wonder Full [Med] | L2 | 5 | 22 | **628 (519–704)** | 585 (387–725) | 611 (445–708) | 678 |
| 26 | Claude Sonnet 5.5 [Med] | L4 | 5 | 20 | **560 (445–646)** | 327 (57–475) | 686 (534–807) | 626 |
| 27 | Claude Sonnet 5.5 [Med] | L2 | 5 | 21 | **509 (341–627)** | 268 (4–391) | 639 (401–797) | 662 |

vs-Auto-only = the same paintings rated on their matches against Auto alone. Its top end is squeezed: once a model beats Auto on most readings, matches against Auto can't tell two strong models apart, which is why the head-to-head matches were added.
<!-- rel06:ladder:end -->

</details>

### What I fixed to make 0.6 fair

- At L4, only Codex got the starting pictures at first. All Claude and Gemini L4 runs were redone with them.
- Runs that broke for machine reasons were redone, never scored. A real model failure counts as a lost match.
- The old score (`C = Q × min(1, H/65)`) is retired. It's Elo now.

### Known limits

- The studies are the old block-ins. Better ones are in 0.6.1.
- Core 5 only, and not every model ran every level.
- One engine bug (pale ink under masking fluid) touched one painting, Auto's Prout.

## Pictures

Fifteen: four groups of three museum works and three made with an image generator. The first in each group is a Core 5 picture. Credits: [PICTURES.md](PICTURES.md).

| Group | Pictures |
|---|---|
| Figural | Manet, Morisot with a Fan · Tiepolo, Bacchus and Ariadne · Homer, The Water Fan |
| Architectural | Prout, Laundresses before the Wasserturm · Guardi, A Colonnade · Bonington, French Town |
| Landscape | Turner, The Fort of L'Esseillon · Sargent, In Austrian Tyrol · Ender, Mountain Valley |
| Abstract or loose | Sargent, White Ships · Morisot, Avenue du Bois · Cezanne, Bathers Under a Bridge |
| Generated | Mittens · Kasha portrait · Yale Rosewalk |

## Levels

| Level | What the model gets | How it works |
|---|---|---|
| L1 | Source picture, [script format](../docs/painting-script.md) and painting tips | Fixed rounds |
| L2 | L1 plus three colour block-in studies (coarse to fine). The sheet is still blank | Fixed rounds |
| L3 | L2 plus an opt-in drawing, named forms, traced shapes, and Auto’s plan and finished painting | Fixed rounds |
| L4 | The same inputs and drawing choice as L3 | Isolated shell with Python and `./unpaint` |

Each picture gets 60 minutes and about ten half-size test looks.

## Run it

Needs Node 25+, Python 3.10+, `pip install -r bench/scorer/requirements.txt`, and a signed-in model CLI (`codex`, `claude`, `agy` or `muse`).

```sh
# 1. Prepare Auto 0.6's plan, traced shapes, and baseline painting (once per commit)
npm run paint -- mittens-closeup-qs prepare --level L4

# 2. Paint Auto 0.6 baseline and one model run on your local machine
node harness/cli.mjs mittens-closeup-qs paint --out work/my-06/mittens--auto
node harness/cli.mjs mittens-closeup-qs paint \
  --author astra63-m --level L4 --work session --out work/my-06/mittens--astra63-m--L4

# 3. Score with the two 0.6 judges (Qwen 3.8 27B + Gemma 4 31B): paintings side by side with Auto (whole + 1:1 crop)
#    and the two films side by side (--human-mode versus-auto), 4 balanced readings each
#    Hosted via OpenRouter (needs OPENROUTER_API_KEY):
JUDGE_ROUTE=openrouter python3 bench/scorer/score.py \
  work/my-06/mittens--auto work/my-06/mittens--astra63-m--L4 \
  --profile 0.6 --human-mode versus-auto --out work/my-06/scores

#    Or locally at $0 via vLLM / MLX OpenAI endpoint (set JUDGE_LOCAL_PARALLEL=4..8 on H100/vLLM):
# JUDGE_ROUTE=local JUDGE_LOCAL_URL=http://127.0.0.1:8000 JUDGE_LOCAL_API=openai \
#   JUDGE_PANEL=custom JUDGE_LOCAL_PANEL="Qwen/Qwen3.8-27B" JUDGE_LOCAL_PARALLEL=8 \
#   python3 bench/scorer/score.py work/my-06/* --profile 0.6 --human-mode versus-auto --out work/my-06/scores

# 4. Elo against Auto (Auto 0.6 = 1000, one match per painting): the vs-Auto ladder of the 0.6 release
ELO06_READINGS=work/my-06/scores/readings python3 bench/elo06/elo3.py work/my-06/scores/results.json --out work/my-06/scores
```

Refit the published ladders from the committed matches, no GPU: `python3 bench/elo06/refit.py --out /tmp/elo06` ([details](elo06/README.md)). Model keys are in [`harness/authors.json`](../harness/authors.json). Running many pictures and machines: [running](../docs/running.md).

## Older rounds

V1–V5 ran on 0.1 and 0.3, with the scoring of the time: [leaderboard](https://github.com/sabj/unpainting/blob/v0.3.2/bench/results/leaderboard.md), [gallery](https://github.com/sabj/unpainting/blob/v0.3.2/bench/results/gallery.md), [findings](https://github.com/sabj/unpainting/blob/v0.3.2/bench/results/FINDINGS.md). The 0.5.1 tables are in tag [`v0.5.1`](https://github.com/sabj/unpainting/blob/v0.5.1/bench/README.md).

<!-- rounds-table:start -->
| Round | What the model gets | Learns between tries | Winning painting (J1) |
|---|---|---|---|
| V1 | A painting toolkit and the targets | No | <a href="https://github.com/sabj/unpainting/blob/v0.3.2/bench/results/gallery.md"><img src="https://raw.githubusercontent.com/sabj/unpainting/v0.3.2/bench/runs/v1-naive/argonmed/1/hills.webp" width="96" alt="Gemini 4 Argon (Medium), hills, 72.95% of target"></a> |
| V2 | V1 plus the technique guides | No | <a href="https://github.com/sabj/unpainting/blob/v0.3.2/bench/results/gallery.md"><img src="https://raw.githubusercontent.com/sabj/unpainting/v0.3.2/bench/runs/v2-skill/argonmed/3/hills.webp" width="96" alt="Gemini 4 Argon (Medium), hills, 73.43% of target"></a> |
| V3 | V2 plus its own earlier tries | Yes | <a href="https://github.com/sabj/unpainting/blob/v0.3.2/bench/results/gallery.md"><img src="https://raw.githubusercontent.com/sabj/unpainting/v0.3.2/bench/runs/v3-informed/astra/3/south-france.webp" width="96" alt="Codex Astra, south-france, 74.02% of target"></a> |
| V4 | The full painting pipeline | No | <a href="https://github.com/sabj/unpainting/blob/v0.3.2/bench/results/gallery.md"><img src="https://raw.githubusercontent.com/sabj/unpainting/v0.3.2/bench/runs/v4-pipeline/argon/1/mittens.webp" width="96" alt="Gemini 4 Argon (High), mittens, 77.17% of target"></a> |
| V5 | The full pipeline plus its own earlier tries | Yes | <a href="https://github.com/sabj/unpainting/blob/v0.3.2/bench/results/gallery.md"><img src="https://raw.githubusercontent.com/sabj/unpainting/v0.3.2/bench/runs/v5-self-study/astra/3/mittens.webp" width="96" alt="Codex Astra, mittens, 84.13% of target"></a> |
<!-- rounds-table:end -->
