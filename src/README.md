# src/

The simulator, the planner and the painter.

| Folder | What |
|---|---|
| `physics/` | paper, water, pigment and brushes, on the CPU and WebGPU. Copied into Paint Lab by `scripts/lab/sync-site-media.mjs` |
| `palette/` | the paint box, picking paints and mixing colour |
| `planner/` | turns the studies and drawing into strokes: `coarse/`, `washes/`, `drawing/`, `script/` (the painting script), `config/` |
| `painter/` | the commands and the painting stages (`stages/`) |

```sh
npm run quick-start                       # a graded wash
node src/painter/paint-plate.mjs --help   # Auto
npm run unpaint -- --help                 # paint, prepare, benchmark, score
```

Stage by stage: [how it paints](../docs/how-it-paints.md).
