# Agent notes

Two skills in `.agents/skills/` cover painting work (`.claude/skills` links to them):

- `watercolor-technique`: read before planning, coding or judging a painting step. It sets the default order (ink drawing, let it set, then washes) and the checks for each stage.
- `painting-planner`: read before planning a whole painting, together with `watercolor-technique`.

## Core rules

- Trunk: `main` is the released trunk. Active release work merges to `main` only with the owner's yes. Tag only full releases; no release-candidate tags on the public remote.
- Run `npm test`, `npm run bench:test`, and `npx knip` before handing back code. Nothing is pushed, tagged or merged to `main` without the owner's yes.
- A new worktree links the main checkout's `node_modules` with `ln -sfn` ([CONTRIBUTING.md](CONTRIBUTING.md)).
- No silent fallbacks: missing Python environments, SAM checkpoints, line files, or GPU errors must fail the run loudly.
- Run `npm run doctor` before benchmark or canary runs to verify clean git state, line and segmentation Python environments, SAM checkpoint, and the 20 GiB free disk floor.
- Target guard: never read target pixels during the paint step or add per-subject IDs or hand-placed boxes in painting code.
- Let the brush make the edges of each wash. Auto may reserve paper once from the study. Reject any stencil cut from the original, including a shared highlight mask. Inspect the mask alone for traced detail.
- No new default-off flags: a painting change is proven and on, or it stays on a branch. `npm test` checks painter options against `src/planner/config/option-ledger.json`; never add names to that file.
- Modularity: place new logic in small modules under `src/` with unit tests rather than expanding `src/painter/paint-plate.mjs`.
- Commit hygiene: never include absolute home-directory paths in committed files.

## Release and benchmark comparisons

Before a release tear sheet, A/B comparison or benchmark evaluation (`verifyComparisonRun`, `verifyTearsheetContract` in `bench/scripts/preflight.mjs`):

1. Run `npm run doctor -- --strict` first. Never render comparison plates with `--segments off` or missing SAM (`sam_vit_b_01ec64.pth`, `.venv-seg`), unless reproducing an archived plan's exact command.
2. Both runs record `backend: "gpu"` and `fallback: false` in `paint-speed-summary.json` or `run-card.json`. Never compare GPU times with CPU fallback times.
3. Paint at source scale: never wider than the source, unless `--sourcescale` states the enlargement (`src/painter/stages/source-scale.mjs`). `verifyComparisonRun` refuses a run with no recorded source width, one painted wider than its source, or one not at its subject's width. Compare `painting.png` or `painting.jpg`, not `.webp` thumbnails.
4. Include the best runs of Argon (`argon`, `argon-m`), Astra (`astra`) and Opus (`opus`), with stage playbacks at 10%, 25%, 50%, 75%, 100% and dried-band checkpoints.
5. Have Opus (`claude`) and Astra (`codex`) audit engine and planner diffs and check full-resolution A/B plates before clearing a release.
