// A GPU thread started ahead of its sheet (link.mjs warmGpu): the sheet it takes over is the one a thread of its own would make.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSheet, deposit, step, dry, coherent, DEFAULTS } from '../sheet.mjs';
import { makePaper } from '../paper.mjs';
import { attachGpu, warmGpu } from './link.mjs';

const PIGMENTS = [{ K: [0.4625, 0.2934, 0.0496], S: [0.02, 0.02, 0.02], rho: 0.047, omega: 0.5, gamma: 0.85, floc: 0.3 }], O = { ...DEFAULTS, mmPerCell: 0.4, dt: 0.1, fixedBed: 1 };
const painted = worker => {
  const s = createSheet(makePaper(96, 80, { seed: 9, mmPerCell: 0.4 }), PIGMENTS), info = attachGpu(s, O, { mode: 'on', log() {}, worker });
  assert.equal(info.backend, 'gpu');
  for (let y = 20; y < 60; y++) for (let x = 20; x < 70; x++) deposit(s, y * 96 + x, 0.3, [0.4]);
  s._gpu.cpuWroteAll?.(); for (let i = 0; i < 12; i++) step(s, O); dry(s, 20000, O, { levelMax: 140, dt: 14 }); coherent(s);
  const planes = [s.W, ...s.G, ...s.D, ...s.layers.flat()].map(a => Float32Array.from(a)); s._gpu.close(); return planes;
};

test('a sheet put on a GPU thread started ahead dries to the same planes as on its own', { timeout: 120000 }, t => {
  let own; try { own = painted(null); } catch (e) { if (process.env.GPU_REQUIRED === '1') throw e; return t.skip(`no GPU: ${e.message}`); }
  assert.deepEqual(painted(warmGpu({ fixedBed: true })), own);
  assert.ok(own.some(p => p.some(v => v > 0.01)), 'paint is on the sheet');
});

test('a GPU that cannot be opened is told of when the sheet comes, as without the early start', { timeout: 60000 }, () => {
  const prior = process.env.DAWN_FLAGS; process.env.DAWN_FLAGS = 'adapter=no-such-adapter-unpainting-test';
  try { const worker = warmGpu(), s = createSheet(makePaper(32, 32, { seed: 9, mmPerCell: 0.4 }), PIGMENTS); assert.throws(() => attachGpu(s, O, { mode: 'on', log() {}, worker }), /adapter|GPU/); }
  finally { if (prior === undefined) delete process.env.DAWN_FLAGS; else process.env.DAWN_FLAGS = prior; }
});
