// The pencil and its erasers on the GPU sheet (kit-gpu.mjs) against the CPU sheet: the kit's wet check, pencil and eraser
// (kit-graphite.mjs), the painter's prep erase (pencil-erase.mjs) and a fade of the layers below a limit (scaleChannels).
// Every plane, the dried layers too, edited where it is: no dried layer comes down for any of them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makePaper } from '../paper.mjs';
import { createSheet, coherent, DEFAULTS } from '../sheet.mjs';
import { attachGpu } from './link.mjs';
import { makePencil, layPencil, rubOut, wetCells, gradePigment } from '../kit-graphite.mjs';
import { erasePrep } from '../../planner/drawing/pencil-erase.mjs';
import { layersChanged } from '../sheet.mjs';

const W = 64, H = 48;
const pigments = [
  { K: [0.35, 0.49, 0.66], S: [0.06, 0.025, 0.014], rho: 0.05, omega: 1.4, gamma: 0.15 },
  { K: [0.8, 0.5, 0.2], S: [0.03, 0.03, 0.02], rho: 0.3, omega: 20, gamma: 0.6 },
  { ...gradePigment('HB') },
];
const G = 2;
// a dry sheet with three dried layers of paint and some deposit; `wet` puts water in a band
function pair(t, { wet = false } = {}) {
  const make = () => {
    let seed = 7; const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
    const sheet = createSheet(makePaper(W, H, { seed: 4, mmPerCell: 0.25 }), pigments);
    for (let i = 0; i < sheet.n; i++) for (let k = 0; k < 2; k++) sheet.D[k][i] = rnd() < 0.5 ? rnd() * 0.01 : 0;
    if (wet) for (let i = 0; i < sheet.n; i++) if ((i / W | 0) > 30 && (i / W | 0) < 36) { sheet.W[i] = 0.1; sheet.M[i] = 1; }
    for (let l = 0; l < 3; l++) sheet.layers.push(pigments.map((_, k) => Float32Array.from({ length: sheet.n }, () => (k === G ? (rnd() < 0.2 ? rnd() * 0.02 : 0) : rnd() * 0.03))));
    return sheet;
  };
  const cpu = make(), gpu = make(), info = attachGpu(gpu, DEFAULTS, { mode: process.env.GPU_REQUIRED === '1' ? 'on' : 'auto', log: () => {} });
  if (info.backend !== 'gpu') { t.skip(info.reason); return null; }
  t.after(() => gpu._gpu.close());
  return { cpu, gpu };
}
function compare(t, cpu, gpu, rel, what) {
  const down = gpu._gpu.stats.lowerBytes ?? 0;
  coherent(gpu); gpu._gpu.syncLower(gpu); // for the comparison only
  t.diagnostic(`${what}: ${(((gpu._gpu.stats.lowerBytes ?? 0) - down) / 1e3).toFixed(0)} kB read for the comparison`);
  let worst = 0;
  const planes = s => [...s.G, ...s.D, ...s.P, ...s.layers.flat()];
  const a = planes(cpu), b = planes(gpu);
  assert.equal(a.length, b.length);
  a.forEach((x, p) => { for (let i = 0; i < x.length; i++) { const d = Math.abs(x[i] - b[p][i]) / Math.max(1e-6, Math.abs(x[i])); if (d > worst) worst = d; } });
  t.diagnostic(`${what}: worst relative difference ${worst.toExponential(2)}`);
  assert.ok(worst <= rel, `${what}: ${worst}`);
}
const line = (y, p = 0.8) => [{ x: 6, y, p }, { x: 30, y: y + 6, p }, { x: 58, y: y + 2, p: p * 0.7 }];

test('the kit\'s wet check counts the CPU sheet\'s wet cells, whole sheet and along a path', t => {
  const s = pair(t, { wet: true }); if (!s) return;
  assert.equal(wetCells(s.gpu), wetCells(s.cpu));
  const cells = Array.from({ length: 400 }, (_, j) => (j * 7919) % (W * H));
  assert.equal(wetCells(s.gpu, cells), wetCells(s.cpu, cells));
  assert.ok(wetCells(s.cpu) > 0);
});

test('kit pencil counts wet contacts including zero pressure without a cell readback', t => {
  const s = pair(t, { wet: true }); if (!s) return;
  const pencil = makePencil({ grade: 'HB' }, 0.25);
  for (const p of [0, .8]) {
    const draw = sheet => layPencil(sheet, pencil, G, line(30, p), { graphite: [G] });
    const cpu = draw(s.cpu); assert.ok(cpu.wet > 0);
    assert.deepEqual(draw(s.gpu), cpu);
  }
  assert.equal(s.gpu._gpu.stats.graphiteContactBytes ?? 0, 0);
});

test('pencil lines, then the eraser over paint laid after them, as on the CPU sheet; no dried layer comes down', t => {
  const s = pair(t); if (!s) return;
  const pencil = makePencil({ grade: 'HB' }, 0.25);
  for (const sheet of [s.cpu, s.gpu]) { layPencil(sheet, pencil, G, line(8), { graphite: [G] }); layPencil(sheet, pencil, G, line(20, 1), { graphite: [G], seed: 3 }); }
  const down = s.gpu._gpu.stats.lowerBytes ?? 0;
  const eraser = [{ x: 4, y: 12, p: 1 }, { x: 60, y: 22, p: 0.9 }];
  const a = rubOut(s.cpu, eraser, { width: 10, graphite: [G] }), b = rubOut(s.gpu, eraser, { width: 10, graphite: [G] });
  assert.equal(s.gpu._gpu.stats.lowerBytes ?? 0, down, 'no dried layer came down');
  assert.equal(b.cells, a.cells);
  for (const key of ['graphiteBefore', 'graphiteLifted', 'paintLifted']) {
    t.diagnostic(`${key}: CPU ${a[key].toExponential(5)} GPU ${b[key].toExponential(5)}`);
    assert.ok(Math.abs(a[key] - b[key]) <= 1e-5 * Math.abs(a[key]) + 1e-9, key);
  }
  assert.ok(a.graphiteLifted > 0 && a.paintLifted > 0);
  compare(t, s.cpu, s.gpu, 1e-5, 'pencil and eraser');
});

test('the prep erase and a fade of the layers below a limit scale every plane as on the CPU sheet', t => {
  const s = pair(t); if (!s) return;
  const dabs = { w: 16, h: 12, tile: 4, cols: 4, rows: 3, dabs: Float32Array.from({ length: 12 }, (_, j) => (j % 5) / 4) };
  const log = [];
  for (const sheet of [s.cpu, s.gpu]) erasePrep({ sheet, k: G, dabs, strength: 0.85, SC: 4, w: 16, W2: W, layersChanged, log: m => log.push(m) });
  t.diagnostic(log.join(' / '));
  assert.equal(log[0], log[1]);
  // the fade: pigment 0 below layer 2 (the top and the newest layer under it are left)
  const f = Float32Array.from({ length: W * H }, (_, i) => 0.3 + 0.7 * ((i % 13) / 12));
  s.gpu._gpu.scaleChannels(s.gpu, [0], f, { upto: 2 });
  for (const a of [s.cpu.G[0], s.cpu.D[0], s.cpu.P[0], s.cpu.layers[0][0], s.cpu.layers[1][0]]) for (let i = 0; i < a.length; i++) a[i] *= f[i];
  compare(t, s.cpu, s.gpu, 2.4e-7, 'prep erase and fade');
});
