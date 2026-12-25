# Contributing

Open an issue before a big change. Branch from `main`, one change per pull request. A physics change needs a measurement and a before/after picture.

```sh
npm ci
npm test              # unit and tool tests
npm run bench:test    # benchmark scripts
npx knip              # unused code
```

On a shared machine, add `-- --test-concurrency=2` to either test command and run them one at a time.

- The painter won't paint from uncommitted changes. Commit first, or pass `--allowdirty 1` for a scratch run (it's recorded as dirty).
- No new default-off flags. A painting change is proven and turned on, or it stays on a branch. `npm test` checks painter options against `src/planner/config/option-ledger.json`. Never add names to that file. Remove a name when you delete its option.
- A pipeline change updates [how it paints](docs/how-it-paints.md) in the same pull request.
- GPU tests need a WebGPU adapter. For a GPU change, check Metal and NVIDIA/Vulkan and note the adapter and driver. `GPU_REQUIRED=1 node --test src/physics/gpu/device-health.test.mjs` fails when there's no GPU. GitHub's Linux machines have none, so the tests there paint on a software one (`UNPAINT_SOFTWARE_GPU=1`), many times slower.
- The Python line-tool tests show as skipped without numpy and OpenCV (`prepare/setup-lines.sh` installs them).
- After editing `src/physics/`, run `node scripts/lab/sync-site-media.mjs`, paint and dry something in Paint Lab, and run `node --test demos/fungi/mushrooms.test.mjs`.
- Release and benchmark comparisons follow [AGENTS.md](AGENTS.md#release-and-benchmark-comparisons).
- Only add images you're allowed to share, and record source and rights in [NOTICE](NOTICE) and [examples/SOURCES.md](examples/SOURCES.md). Code is MIT. Image rights are separate. Keep credentials in ignored `.env` files.

A worktree has no `node_modules`. Link the main checkout's, from the main checkout (use `ln -sfn`: a plain `ln -s` onto an existing link writes inside the linked folder):

```sh
git worktree add ../unpainting-fix -b fix/name
ln -sfn "$PWD/node_modules" ../unpainting-fix/node_modules
```
