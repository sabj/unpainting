# Cloud Studies

Watercolour skies painted live, stroke by stroke, on the Unpainting sheet: [open it](https://sabj.github.io/unpainting/demos/clouds/).

<img src="../thumbs/clouds.webp" width="480" alt="A watercolour sky over flat country">

URL options: `?seed=7`, `regime=cumulus|strato|storm|breaking`, `land=downs|sea|mountains`, `mode=fast|live|hires|ultra`, `physics=cpu` (recorded skies only, as in a browser without WebGPU).

- `sky.mjs` plans a sky from a seed.
- `paint.mjs` paints it, on the GPU or CPU. `worker.js` runs it off the page. `clouds.mjs` is the page.
- `films/` holds the recorded skies the page opens on; `node scripts/lab/clouds-films.mjs` paints and records them again.
- `lift.js` is a browser copy of `src/physics/lift.mjs`. The tests check they match.

Run locally: `node demos/clouds/serve.mjs`, then open http://127.0.0.1:8124/demos/clouds/. Tests: `node --test demos/clouds/clouds.test.mjs`.
