import test from 'node:test';
import assert from 'node:assert/strict';
import { start, stop } from './sheet-par.mjs';
import { renderLayers } from './km.mjs';

test('sheet-par renderLayers reuses SharedArrayBuffers across alternating fine and coarse grid sizes without leaking memory', () => {
  const pigs = [
    { K: [1.8, 1.9, 2.1], S: [0.02, 0.02, 0.02] },
    { K: [0.5, 1.2, 2.2], S: [0.01, 0.01, 0.01] },
  ];
  const makeGrid = (w, h) => {
    const n = w * h;
    const p0 = new Float32Array(n).fill(0.15);
    const p1 = new Float32Array(n).fill(0.08);
    const paper = new Uint8ClampedArray(n * 3).fill(245);
    return { n, layers: [[p0, p1]], paper };
  };
  const coarse = makeGrid(260, 260); // 67,600 >= MIN_CELLS (65,536)
  const fine = makeGrid(520, 520);   // 270,400 (4x fine ink grid)

  // Baseline CPU outputs for bit-exact parity check
  const cpuCoarse = renderLayers(coarse.layers, pigs, coarse.paper, coarse.n, 1);
  const cpuFine = renderLayers(fine.layers, pigs, fine.paper, fine.n, 1);

  start(4, { opticsOnly: true });
  try {
    // Warm up both sizes
    const parCoarse = renderLayers(coarse.layers, pigs, coarse.paper, coarse.n, 1);
    const parFine = renderLayers(fine.layers, pigs, fine.paper, fine.n, 1);
    assert.deepEqual(parCoarse, cpuCoarse, 'coarse parallel render must match CPU bit-for-bit');
    assert.deepEqual(parFine, cpuFine, 'fine parallel render must match CPU bit-for-bit');

    const beforeAb = process.memoryUsage().arrayBuffers;
    for (let i = 0; i < 40; i++) {
      renderLayers(fine.layers, pigs, fine.paper, fine.n, 1);
      renderLayers(coarse.layers, pigs, coarse.paper, coarse.n, 1);
    }
    const deltaAbMb = (process.memoryUsage().arrayBuffers - beforeAb) / 1048576;
    // Without size-keyed SAB reuse, 40 alternating pairs allocate ~160 MB of SABs;
    // with reuse, net SAB growth after warmup is near zero (< 20 MB headroom for output slices).
    assert.ok(deltaAbMb < 25, `expected bounded arrayBuffers growth across 40 alternating pairs, got ${deltaAbMb.toFixed(1)} MB`);
  } finally {
    stop();
  }
});
