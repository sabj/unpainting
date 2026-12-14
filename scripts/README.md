# scripts/

Repo tools. The painter doesn't import anything from here.

| Path | What |
|---|---|
| `doctor.mjs` | checks your setup: `npm run doctor -- --strict` |
| `test-runner.mjs` | runs `npm test` and `npm run bench:test` |
| `doc-paths.test.mjs` | fails if `docs/how-it-paints.md` names a file that doesn't exist |
| `lab/` | builds the demo site and Paint Lab's copy of the physics, plus GPU and Lab tests |
| `readme/` | makes the README's benchmark tables and charts (`bench06-release.py`), the Auto history chart (`make-auto-evolution.py`) and the rules figures (`make-rules-figures.py`) |
