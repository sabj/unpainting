# Engine (`src/`)

All JavaScript and WGSL code for the watercolor simulator, planner, and plate painter lives here in four folders.

| Folder | What it does |
|---|---|
| `physics/` | Pure browser + Node watercolor physics and WebGPU kernels (`sheet.mjs`, `paper.mjs`, `brush.mjs`, `tuft-section.mjs`, `km.mjs`, `gpu/stepfull.mjs` + `.wgsl`). Synced into `demos/lab/media/` by `scripts/lab/sync-site-media.mjs`. |
| `palette/` | Paintbox selection, Kubelka-Munk pigment unmixing, and CIELAB/CIECAM02 colour optics (`palettepick.mjs`, `palettewide.mjs`, `box.mjs`, `pigments.mjs`, `colour.mjs`). |
| `planner/` | Turns prepared studies and drawings into physical brush strokes, split into five parts: `coarse/` (study hierarchy, reserves, named forms), `washes/` (unified wash gestures, sweep/touch/edge brushwork), `drawing/` (ink/graphite line weights, strokes, registration), `script/` (authoring script parser & compiler), and `config/` (recipes, defaults, option ledger, run cache). |
| `painter/` | CLI entry points and stage orchestration (`paint-plate.mjs`, `run-plan.mjs`, `unpaint.mjs`, `stages/{setup,plan,sheet,drawing,paint,finish}.mjs`, swatch `calibration.mjs`, `aware/` step-backs, `speed/` profiling). |

## Main commands

```sh
npm run quick-start                                 # 5-second graded wash (run-plan.mjs)
node src/painter/paint-plate.mjs --help             # full Auto plate painter
npm run unpaint -- --help                           # unified CLI (paint, prepare, benchmark, score)
```

For the full stage-by-stage contract and invariants, see [`docs/how-it-paints.md`](../docs/how-it-paints.md).
