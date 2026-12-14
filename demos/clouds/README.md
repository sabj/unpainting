# Cloud Studies

Seeded watercolour skies painted live in the browser, stroke by stroke, on the Unpainting physical sheet
(`demos/lab/media`: cold-press paper, section brushes, water and pigment transport, tissue blots, damp-brush lifts,
Kubelka-Munk compositing). With WebGPU the strokes, flows and drying run on the GPU (`demos/lab/gpu`): the washes on a
0.3 mm sheet, then the fine brushwork (hedgerows, trees, pines, wave troughs, sparkle, cirrus lifts, stubble) on a
0.15 mm sheet laid over the dried washes, and the finished sky gets the Paint Lab's 2× sub-cell finish. Without WebGPU
the same plan runs on one CPU sheet, more slowly.

- `sky.mjs` plans a sky from a seed: cloud field (lobed cumulus, stratus banks, crevice shading), Chaikin-smoothed
  contours, and the painting order of `scripts/lab/clouds-101-proof.mjs`, extended with form-following shadow passes,
  a sea passage (wave strokes, glints) and a downland passage (fields, hedgerows, trees, stubble).
- `paint.mjs` carries a plan out (GPU or CPU, one or two sheets). `worker.js` runs it off the page. `clouds.mjs` is the page.
- `palette.js` holds the proof's ten paints; `lift.js` is a browser copy of `src/physics/lift.mjs` (the tests check both).

Run: `node demos/clouds/serve.mjs`, then open http://127.0.0.1:8124/demos/clouds/ (`?seed=7&regime=storm&land=sea&mode=fast`,
`&physics=cpu` to force the CPU). Tests: `node --test demos/clouds/clouds.test.mjs`.
