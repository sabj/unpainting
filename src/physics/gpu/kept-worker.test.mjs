import test from 'node:test';
import assert from 'node:assert/strict';
import { makePaper } from '../paper.mjs';
import { createSheet, step, coherent, thickness, DEFAULTS } from '../sheet.mjs';
import { createBrush, dip, stroke } from '../brush.mjs';
import { attachGpu } from './link.mjs';

const PIG = { K: [0.35, 0.49, 0.66], S: [0.06, 0.025, 0.014], rho: 0.05, omega: 1.4, gamma: 0.15 };
function painted(w, h, K, worker) {
  const sheet = createSheet(makePaper(w, h, { seed: 5, mmPerCell: 0.26 }), Array(K).fill(PIG));
  attachGpu(sheet, DEFAULTS, { mode: 'on', log() {}, ...(worker ? { worker } : {}) });
  const b = createBrush({ model: 'section', radius: 9, bristles: 24, capacity: 100, belly: 12, seed: 7 });
  dip(b, { water: .8, conc: Array.from({ length: K }, (_, k) => 1 - .4 * k) });
  stroke(b, sheet, [{ x: 20, y: h / 2, p: .8 }, { x: w - 20, y: h / 2 + 3, p: .9 }], { upright: false, between: s => { if (s % 24 === 0) step(sheet, DEFAULTS); } });
  for (let i = 0; i < 12; i++) step(sheet, DEFAULTS);
  coherent(sheet);
  return { sheet, state: [sheet.W, sheet.s, ...thickness(sheet)].map(a => Float32Array.from(a)) };
}

test('a GPU thread kept from one sheet paints the next, of another size and number of paints, as a fresh one does', { timeout: 120000 }, t => {
  let first; try { first = painted(150, 90, 1); } catch (e) { if (process.env.GPU_REQUIRED === '1') throw e; return t.skip(e.message); }
  let worker = first.sheet._gpu.release(); assert.ok(worker, 'the thread is handed back');
  assert.equal(first.sheet._gpu.release(), null, 'and only once');
  for (const [w, h, K] of [[260, 130, 2], [90, 70, 1]]) {
    const kept = painted(w, h, K, worker), fresh = painted(w, h, K);
    assert.equal(kept.sheet._gpu.worker, worker, 'no other thread was started');
    assert.ok(fresh.state[2].some(v => v > 0), 'paint was laid');
    kept.state.forEach((a, k) => assert.deepEqual(a, fresh.state[k], `plane ${k} at ${w}x${h}`));
    fresh.sheet._gpu.close(); worker = kept.sheet._gpu.release();
  }
  worker.terminate();
});
