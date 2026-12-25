// Masking fluid on and off, a tissue press and a lone fix on the GPU sheet against the CPU sheet (sheet-edits.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { makePaper } from '../paper.mjs';
import { createSheet, applyResist, liftResist, blot, fix, coherent, step, DEFAULTS } from '../sheet.mjs';
import { attachGpu } from './link.mjs';

const pigments = [
  { K: [0.35, 0.49, 0.66], S: [0.06, 0.025, 0.014], rho: 0.05, omega: 1.4, gamma: 0.15 },
  { K: [0.8, 0.5, 0.2], S: [0.03, 0.03, 0.02], rho: 0.3, omega: 0.9, gamma: 0.6 },
];
const W = 70, H = 45;
// one CPU sheet and one GPU sheet with the same random paint in every field and three dried layers
function pair(t, O = DEFAULTS) {
  const make = () => {
    let seed = 11; const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
    const sheet = createSheet(makePaper(W, H, { seed: 3 }), pigments);
    for (let i = 0; i < sheet.n; i++) {
      const wet = rnd() < 0.6;
      sheet.M[i] = sheet.ever[i] = wet ? 1 : 0; sheet.W[i] = wet ? rnd() * 0.3 : 0; sheet.s[i] = rnd() * sheet.paper.capacity[i];
      for (let k = 0; k < 2; k++) { if (wet) sheet.G[k][i] = rnd() * 0.02; sheet.D[k][i] = rnd() < 0.5 ? rnd() * 0.02 : 0; sheet.P[k][i] = rnd() * 0.01; }
    }
    for (let l = 0; l < 3; l++) sheet.layers.push([0, 1].map(() => Float32Array.from({ length: sheet.n }, () => rnd() * 0.05)));
    return sheet;
  };
  const cpu = make(), gpu = make(), info = attachGpu(gpu, O, { log: () => {} });
  assert.equal(info.backend, 'gpu');
  t.after(() => gpu._gpu.close());
  return { cpu, gpu };
}
const fields = sheet => { coherent(sheet); return { W: sheet.W, s: sheet.s, M: sheet.M, ever: sheet.ever, ...Object.fromEntries(['G', 'D', 'P'].flatMap(f => sheet[f].map((a, k) => [f + k, a]))), ...Object.fromEntries(sheet.layers.flatMap((L, l) => L.map((a, k) => [`layer${l}/${k}`, a]))) }; };
function same(cpu, gpu, ulps) {
  const a = fields(cpu), b = fields(gpu); assert.deepEqual(Object.keys(b), Object.keys(a));
  for (const name of Object.keys(a)) for (let i = 0; i < a[name].length; i++) {
    const x = a[name][i], y = b[name][i];
    assert.ok(x === y || Math.abs(x - y) <= ulps * 2 ** -23 * Math.max(Math.abs(x), Math.abs(y)), `${name}[${i}]: CPU ${x}, GPU ${y}`);
  }
}
const film = sheet => Uint8Array.from({ length: sheet.n }, (_, i) => (i % W > 20 && i % W < 50 && (i / W | 0) % 9 < 5 ? 1 : 0));

for (const resident of ['0', '1']) for (const [name, from] of [['nothing', 3], ['the top layer', 2], ['a layer under the top', 1]])
  test(`masking fluid off takes the wet paint and ${name}, exactly as the CPU sheet (resident ${resident})`, t => {
    const env = process.env.GPU_RESIDENT; process.env.GPU_RESIDENT = resident; t.after(() => { if (env === undefined) delete process.env.GPU_RESIDENT; else process.env.GPU_RESIDENT = env; });
    const { cpu, gpu } = pair(t);
    for (const sheet of [cpu, gpu]) { applyResist(sheet, film(sheet)); sheet.resistFrom = from; }
    same(cpu, gpu, 0); // putting it on changes nothing
    const up = gpu._gpu.stats.up;
    for (const sheet of [cpu, gpu]) liftResist(sheet);
    assert.equal(gpu._gpu.stats.up, up, 'the sheet was not sent up');
    same(cpu, gpu, 0); assert.equal(gpu.resist, null);
  });

test('masking fluid of graded strength keeps the CPU sheet\'s share of the paint, to a float32 rounding', t => {
  const { cpu, gpu } = pair(t);
  for (const sheet of [cpu, gpu]) { applyResist(sheet, film(sheet), Float32Array.from({ length: sheet.n }, (_, i) => (i % 7) / 6)); sheet.resistFrom = 1; liftResist(sheet); }
  same(cpu, gpu, 2);
});

test('a press takes the CPU sheet\'s water and pigment, whole sheet or rectangle', t => {
  for (const options of [{}, { strength: 0.25 }, { strength: 1, pigmentShare: 0.6, looseShare: [0.8, 0.1] }, { rect: [10, 5, 30, 20], strength: 0.6 }]) {
    const { cpu, gpu } = pair(t), [, , rw, rh] = options.rect ?? [0, 0, W, H];
    const mask = Float32Array.from({ length: rw * rh }, (_, i) => (i % 5) / 4);
    const a = blot(cpu, mask, options), b = blot(gpu, mask, options);
    assert.ok(Math.abs(a.water - b.water) < 1e-5 * a.water, `water ${a.water} ${b.water}`);
    assert.equal(a.wetCells, b.wetCells);
    for (const key of ['under', 'suspended']) assert.ok(Math.abs(a[key] - b[key]) < 1e-5 * a[key], `${key} ${a[key]} ${b[key]}`);
    for (let k = 0; k < 2; k++) assert.ok(Math.abs(a.pigment[k] - b.pigment[k]) < 1e-5 * a.pigment[k], `pigment ${a.pigment[k]} ${b.pigment[k]}`);
    same(cpu, gpu, 64);
  }
});

test('a lone fix dries the deposit into a layer and leaves the water, as the CPU sheet does', t => {
  const { cpu, gpu } = pair(t);
  for (const sheet of [cpu, gpu]) { fix(sheet); fix(sheet); }
  assert.equal(gpu.layers.length, 4);
  same(cpu, gpu, 0);
});

test('masking fluid off the dried layers under the top: edited on the GPU, none comes down, and the fixed bed under the next steps is the CPU sheet\'s', t => {
  const O = { ...DEFAULTS, fixedBed: 1, edgeEvap: 0, levelResidual: 1e-12 }, { cpu, gpu } = pair(t, O), link = gpu._gpu;
  for (const sheet of [cpu, gpu]) { applyResist(sheet, film(sheet), Float32Array.from({ length: sheet.n }, (_, i) => (i % 3) / 2)); sheet.resistFrom = 1; }
  const down = link.stats.lowerBytes ?? 0;
  for (const sheet of [cpu, gpu]) liftResist(sheet);
  assert.equal(link.stats.lowerBytes ?? 0, down, 'no dried layer came down');
  assert.ok(link.pendingLayers.length >= 1, 'the edited layers are held on the GPU');
  for (let s = 0; s < 6; s++) for (const sheet of [cpu, gpu]) step(sheet, O);
  let worst = 0; const a = fields(cpu), b = fields(gpu);
  for (const name of Object.keys(a)) for (let i = 0; i < a[name].length; i++) worst = Math.max(worst, Math.abs(a[name][i] - b[name][i]));
  t.diagnostic(`worst difference after 6 steps ${worst.toExponential(2)}`);
  assert.ok(worst < 5e-6, `worst ${worst}`); // without the bed summed again: 1.3e-5
});
