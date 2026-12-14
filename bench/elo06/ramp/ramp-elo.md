# Auto ladder 0.1.0 → 0.6 (head-to-head Elo scale, Auto 0.6 = 1000)

Auto ladder 0.1.0 -> 0.6 on the head-to-head Elo scale (Auto 0.6 = 1000; one match = one painting pair, worth its share of the 8 readings; Bradley-Terry with one half-win virtual match vs 1000 per player; 95% CI = bootstrap over subjects).

| Auto | Quality | Process | **Combined** | matches (Q / P) |
|---|---:|---:|---:|---:|
| Auto 0.1.0 | 532 (424–602) | 651 (531–742) | **612 (564–639)** | 10 / 8 |
| Auto 0.2.1 | 516 (439–558) | 835 (645–993) | **658 (443–775)** | 15 / 12 |
| Auto 0.3.0 | 469 (369–530) | 832 (662–946) | **624 (386–750)** | 18 / 13 |
| X1: 0.4.0 engine, no prepared inputs | 623 (491–740) | 585 (417–608) | **665 (535–783)** | 9 / 3 |
| Auto 0.4.0 | 979 (850–1086) | 905 (812–974) | **944 (861–1016)** | 18 / 15 |
| Auto 0.5.2 | 993 (872–1179) | 937 (735–1145) | **966 (833–1088)** | 13 / 13 |
| X2: 0.5.2 engine, 0.6 inputs | 972 (859–1083) | 1011 (860–1179) | **992 (929–1051)** | 6 / 6 |
| Auto 0.6 | 1000 (1000–1000) | 1000 (1000–1000) | **1000 (1000–1000)** | 31 / 26 |

## Waterfall: where Auto's Elo came from

| Step | What changed | ΔQuality | ΔCombined | ΔProcess |
|---|---|---:|---:|---:|
| Auto 0.1.0 → Auto 0.2.1 | release 0.1.0 -> 0.2.1 (engine + inputs together) | -16 | +46 | +184 |
| Auto 0.2.1 → Auto 0.3.0 | release 0.2.1 -> 0.3.0 (engine + inputs together) | -47 | -34 | -3 |
| Auto 0.3.0 → X1: 0.4.0 engine, no prepared inputs | 0.3 -> 0.4 ENGINE (X1 = v0.4.0 engine, no prepared inputs) | +154 | +41 | -247 |
| X1: 0.4.0 engine, no prepared inputs → Auto 0.4.0 | 0.4 INPUTS (studies, named forms, prepared drawing) | +356 | +279 | +320 |
| Auto 0.4.0 → Auto 0.5.2 | 0.4.0 -> 0.5.2 (engine; studies/forms byte-identical) | +14 | +22 | +32 |
| Auto 0.5.2 → X2: 0.5.2 engine, 0.6 inputs | 0.6 INPUTS (the 0.6 drawing only) on the 0.5.2 engine | -21 | +26 | +74 |
| X2: 0.5.2 engine, 0.6 inputs → Auto 0.6 | 0.5.2 -> 0.6 ENGINE | +28 | +8 | -11 |

Model L4 cells on the same scale (head-to-head fit, Combined): Codex Astra 6.3 (medium) L4 1210, Gemini 4 Carbon (medium) L4 1021, Claude Fable 5.2 (medium) L4 988, Codex Astra 6.2 (medium) L4 980, Gemini 4 Neon (medium) L4 968, Claude Opus 5.5 (medium) L4 896, Codex Sol 6.2 (medium) L4 781, Claude Sonnet 5.5 (medium) L4 560

Notes:
- Combined: each pair counts the mean of its quality and process shares; a pair without a readable film on both sides counts its quality share alone (see noFilm: 12 match-kinds, mostly 0.1.0-0.3.0 on mittens and X1 on mittens/turner). X1 has film on ships only, so its Combined leans on quality.
- 0.5.2 = the release-era Auto 0.5.2 (release-052/prepared/<subject>/9f541bf5). X2 (0.5.2 engine + 0.6 drawing) vs 0.5.2 = the drawing's effect; 0.6 vs X2 = the engine's.
- 0.1.0-0.3.0 were rendered at --width 700 (their documented size): the 1:1 detail crop is softer for them.
