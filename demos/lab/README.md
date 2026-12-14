# Paint Lab

Paint by hand on simulated paper: [open it](https://sabj.github.io/unpainting/demos/lab/).

<img src="../thumbs/lab-paint.webp" width="480" alt="A saved wash stage of the Prout painting">

- Brushes, pen, pencil, clean water and a hair dryer. Mask, Lift and Blot work on what's already down.
- Runs on WebGPU. `?physics=cpu` uses the CPU instead.
- The examples replay real painter runs stroke by stroke (Live), or step through their saved frames (Recording).

Code:

- `media/` is a copy of the painter's `src/physics/`. After editing `src/physics/`, run `node scripts/lab/sync-site-media.mjs`. `npm test` fails while the copy is stale.
- `gpu/`: the WebGPU sheet. `worker/`, `worker.js`: the simulation. `ui/`, `lab.js`: the page.
- `examples/`: the recorded paintings, made by `scripts/lab/build-live-examples.mjs` ([how](../ASSETS.md)).
