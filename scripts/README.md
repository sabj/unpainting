# Dev & Build Scripts (`scripts/`)

Repository maintenance, test runners, and asset builders. Nothing here is imported by the watercolor engine.

| Path | What it does |
|---|---|
| `doctor.mjs` | Environment check (`npm run doctor -- --strict`): Node, Python venvs, SAM checkpoint, line weights, disk space. |
| `test-runner.mjs` | Runs `npm test` (`source`) and `npm run bench:test` (`bench`). |
| `doc-paths.test.mjs` | Verifies every repo path referenced in `docs/how-it-paints.md` exists on disk. |
| `lab/` | Browser demo build & perf tools (`sync-site-media.mjs`, `build-site.mjs`, `paintlab-live-tape-perf.test.mjs`, `demo-fps.mjs`). |
| `readme/` | Regenerates the README's benchmark numbers, charts and process grid (`bench06-release.py`) and the Auto history chart (`make-auto-evolution.py`). |
