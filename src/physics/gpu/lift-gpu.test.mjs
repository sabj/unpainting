// The damp brush lifting on the GPU sheet (lift-gpu.mjs) against the CPU sheet (lift.mjs liftCpu) on the same plan: over a
// wet wash, over dried layers (the layers under the top come from the fix's archives), and a long stroke that fills the
// brush and gives pigment back. No dried layer comes down.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makePaper } from '../paper.mjs';
import { createSheet, coherent, DEFAULTS } from '../sheet.mjs';
import { createBrush } from '../brush.mjs';
import { liftStroke } from '../lift.mjs';
import { attachGpu } from './link.mjs';

const W = 96, H = 64;
const pigments = [
  { K: [0.35, 0.49, 0.66], S: [0.06, 0.025, 0.014], rho: 0.05, omega: 0.5, gamma: 0.15 },
  { K: [0.8, 0.5, 0.2], S: [0.03, 0.03, 0.02], rho: 0.3, omega: 20, gamma: 0.6 },
  { K: [0.9, 0.9, 0.9], S: [0.01, 0.01, 0.01], rho: 0.3, omega: 60, gamma: 0 },
];
function pair(t) {
  const make = () => {
    let seed = 5; const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
    const sheet = createSheet(makePaper(W, H, { seed: 2, mmPerCell: 0.25 }), pigments);
    for (let i = 0; i < sheet.n; i++) {
      const y = (i / W) | 0, wet = y > 34;
      if (wet) { sheet.W[i] = 0.05 + 0.2 * rnd(); sheet.M[i] = sheet.ever[i] = 1; sheet.s[i] = sheet.paper.capacity[i] * 0.6; }
      for (let k = 0; k < 3; k++) { if (wet) sheet.G[k][i] = rnd() * 0.02; sheet.D[k][i] = rnd() < 0.4 ? rnd() * 0.01 : 0; if (wet) sheet.P[k][i] = rnd() * 0.004; }
    }
    for (let l = 0; l < 4; l++) sheet.layers.push(pigments.map(() => Float32Array.from({ length: sheet.n }, () => (rnd() < 0.7 ? rnd() * 0.03 : 0))));
    return sheet;
  };
  const cpu = make(), gpu = make(), info = attachGpu(gpu, DEFAULTS, { mode: process.env.GPU_REQUIRED === '1' ? 'on' : 'auto', log: () => {} });
  if (info.backend !== 'gpu') { t.skip(info.reason); return null; }
  t.after(() => gpu._gpu.close());
  return { cpu, gpu };
}

test('a damp brush lifts the GPU sheet as it lifts the CPU sheet: wet wash, dried layers, a brush that fills up', t => {
  const s = pair(t); if (!s) return;
  const strokes = [
    { radius: 5, flat: false, path: [{ x: 10, y: 14, p: 0.9 }, { x: 80, y: 20, p: 0.9 }], o: { strength: 0.95, feather: 0.4 } },          // dry layers
    { radius: 7, flat: true, path: [{ x: 8, y: 48, p: 1 }, { x: 88, y: 52, p: 0.95 }], o: { strength: 0.9, feather: 0.35, upright: 'sweep' } }, // wet wash
    { radius: 3, flat: false, path: [{ x: 4, y: 40, p: 0.95 }, { x: 92, y: 58, p: 0.95 }, { x: 10, y: 62, p: 0.9 }], o: { strength: 1, waterMl: 0.01 } },
    { radius: 4, flat: false, path: [{ x: 4, y: 44, p: 1 }, { x: 92, y: 46, p: 1 }, { x: 6, y: 56, p: 1 }], o: { strength: 1, initialLoad: 0.97 } }, // fills up, gives back
  ];
  const down = s.gpu._gpu.stats.lowerBytes ?? 0;
  strokes.forEach((st, j) => {
    const r = [s.cpu, s.gpu].map(sheet => liftStroke(sheet, createBrush({ model: 'section', flat: st.flat, radius: st.radius, seed: 11 + j }), st.path, st.o));
    t.diagnostic(`stroke ${j + 1}: cells ${r[0].cells}, water ${r[0].waterLifted.toExponential(4)} / ${r[1].waterLifted.toExponential(4)}, lifted ${r[0].lifted.toExponential(4)} / ${r[1].lifted.toExponential(4)}, given back ${r[0].pigmentRedeposited.reduce((a, v) => a + v, 0).toExponential(3)} / ${r[1].pigmentRedeposited.reduce((a, v) => a + v, 0).toExponential(3)}, saturation ${r[0].saturation.toFixed(5)} / ${r[1].saturation.toFixed(5)}`);
    assert.equal(r[1].cells, r[0].cells);
    for (const key of ['waterLifted', 'lifted', 'before', 'saturation', 'waterRedeposited']) assert.ok(Math.abs(r[0][key] - r[1][key]) <= 1e-4 * Math.abs(r[0][key]) + 1e-9, `stroke ${j + 1} ${key}: ${r[0][key]} ${r[1][key]}`);
    assert.ok(r[0].lifted > 0);
    if (j === 3) assert.ok(r[0].pigmentRedeposited.some(v => v > 0), 'the full brush gave pigment back');
  });
  assert.equal(s.gpu._gpu.stats.lowerBytes ?? 0, down, 'no dried layer came down');
  coherent(s.gpu); s.gpu._gpu.syncLower(s.gpu);
  let worst = 0, where = '';
  const fields = x => ({ W: x.W, s: x.s, ...Object.fromEntries(['G', 'D', 'P'].flatMap(f => x[f].map((a, k) => [f + k, a]))), ...Object.fromEntries(x.layers.flatMap((L, l) => L.map((a, k) => [`layer${l}/${k}`, a]))) });
  const a = fields(s.cpu), b = fields(s.gpu);
  for (const name of Object.keys(a)) for (let i = 0; i < a[name].length; i++) { const d = Math.abs(a[name][i] - b[name][i]); if (d > worst) { worst = d; where = `${name}[${i}] ${a[name][i]} ${b[name][i]}`; } }
  t.diagnostic(`worst cell difference ${worst.toExponential(2)} at ${where}`);
  assert.ok(worst < 1e-5, where);
  for (let i = 0; i < s.cpu.n; i++) assert.equal(s.gpu.M[i], s.cpu.M[i], `M[${i}]`);
});
