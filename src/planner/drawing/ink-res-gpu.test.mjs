// The pens' fine sheet on the GPU (ink-res-gpu.mjs, fine-sheet-gpu.mjs) against the CPU fine sheet (ink-res.mjs on a CPU
// painting): real strokes from the mittens drawing drawn with the pen across a damp wash, a pen small enough to dip inside
// its gestures, pencil vectors beside the ink, a settle and more ink over it, the eraser, and the renders the frames use.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { makePaper } from '../../physics/paper.mjs';
import { createSheet, thickness, DEFAULTS } from '../../physics/sheet.mjs';
import { makeInkRes } from './ink-res.mjs';
import { inkForDarkness } from './ink-vectors.mjs';
import { renderLayers } from '../../physics/km.mjs';

const ink = { name: 'sepia ink', K: [0.4, 0.48, 0.62], S: [0.02, 0.02, 0.02], rho: 0.05, omega: 1.4, gamma: 0 };
const graphite = { name: 'graphite HB', K: [0.22, 0.22, 0.23], S: [0.02, 0.02, 0.02], rho: 0.05, omega: 60, gamma: 0 };
const paint = { name: 'raw sienna', K: [0.06, 0.26, 0.48], S: [0.05, 0.05, 0.05], rho: 0.06, omega: 0.5, gamma: 0.55 };
const PIGS = [paint, ink, graphite], W = 125, H = 93, MM = 70 / W, N = 2;
const { strokes } = JSON.parse(fs.readFileSync(new URL('../../physics/gpu/fixtures/mittens-pencil-strokes.json', import.meta.url)));
const gestures = strokes.slice(0, 30).map(s => ({ points: s.path.map(([x, y]) => ({ x: x / MM / 2, y: y / MM / 2, s: 0.3 + 0.6 * s.dark })) }));
const doc = { strokes: strokes.slice(30, 60).map((s, i) => { const p = s.path, w = 0.15; return { seq: i, dark: 0.3 + 0.5 * s.dark, outline: [[...p.map(([x, y]) => [x / 2, y / 2 - w]), ...p.slice().reverse().map(([x, y]) => [x / 2, y / 2 + w])]] }; }) };
const darkOf = t => { const c = renderLayers([[Float32Array.of(t)]], [graphite], Buffer.alloc(3, 255), 1, 1); return 1 - (c[0] + c[1] + c[2]) / 765; };
const finePaper = makePaper(W * N, H * N, { seed: 4, scale: N });
function make() {
  const s = createSheet(makePaper(W, H, { seed: 4 }), PIGS);
  for (let y = 30; y < 70; y++) for (let x = 40; x < 90; x++) { const i = y * W + x; s.W[i] = 0.05; s.s[i] = 0.4 * s.paper.capacity[i]; s.M[i] = s.ever[i] = 1; s.G[0][i] = 0.01; }
  return s;
}
function paint_(R, main, sync, picture) {
  const want = new Float32Array(W * H).fill(1), pen = { reservoir: 12 };
  R.draw(gestures.slice(0, 15), want, W, H, { ink: [0, 6, 0], peak: 1, pen });
  R.layVectors(R.channel(2), doc, MM / N, inkForDarkness(darkOf)); R.changed(); R.carry();
  R.settle();
  R.draw(gestures.slice(15), want, W, H, { ink: [0, 6, 0], peak: 1, pen });
  sync();
  const before = Float32Array.from(thickness(main)[2]), after = before.map((v, i) => (i % 7 ? v : v * 0.4));
  R.erased(2, before, after);
  return { picture: picture(R, main), native: R.nativeInk().pixels };
}

test('the fine sheet on the GPU draws, carries, settles and erases as the CPU fine sheet does', async t => {
  const { attachGpu } = await import('../../physics/gpu/link.mjs');
  const cpu = make(), gpu = make();
  const info = attachGpu(gpu, { ...DEFAULTS, edgeEvap: 0 }, { mode: process.env.GPU_REQUIRED === '1' ? 'on' : 'auto', log() {} });
  if (info.backend !== 'gpu') return t.skip(info.reason);
  t.after(() => gpu._gpu?.close());
  const args = main => ({ N, W2: W, H2: H, paperOpts: { seed: 4 }, paper: finePaper, pigments: PIGS, main, inkAt: 1, graphiteAt: 2, gain: 1 });
  const Rc = makeInkRes(args(cpu)), Rg = makeInkRes(args(gpu));
  // the picture a frame shows: the painting under the pen at the pen's grid (CPU: ink-compose.mjs; GPU: frame-post-gpu.mjs)
  const white = Float64Array.from({ length: W * H * 3 }, () => 1); white._immutable = true;
  const onCpu = (R, main) => R.compose(Buffer.from(renderLayers(main.layers.concat([main.G.map((g, k) => g.map((v, i) => v + main.D[k][i] + main.P[k][i]))]), PIGS, Buffer.alloc(W * H * 3, 255), W * H, 1)));
  const onGpu = (R, main) => { main._gpu.initOptical(main, null); return main._gpu.opticalFrame(main, white, { wet: null, ink: R.version() }); };
  const a = paint_(Rc, cpu, () => {}, onCpu), b = paint_(Rg, gpu, () => gpu._gpu.syncAll(gpu), onGpu);
  assert.equal(Rg.fine.layers.length, 0, 'the GPU fine sheet has no CPU planes');
  gpu._gpu.syncAll(gpu);
  const rel = (x, y) => { let m = 0, top = 0, sx = 0, sy = 0; for (let i = 0; i < x.length; i++) { m = Math.max(m, Math.abs(x[i] - y[i])); top = Math.max(top, Math.abs(y[i])); sx += x[i]; sy += y[i]; } return { worst: m / (top || 1), total: Math.abs(sx - sy) / (Math.abs(sy) || 1), top }; };
  // the fine totals and the painting's ink and graphite
  const st = Rg.exportState().fields, n = W * H * N * N, cf = Rc.fine;
  const err = {};
  for (let k = 0; k < 2; k++) {
    const ref = new Float32Array(n); for (const L of [...cf.layers.map(l => l[k]), cf.G[k], cf.D[k], cf.P[k]]) for (let i = 0; i < n; i++) ref[i] += L[i];
    const got = new Float32Array(n); for (const f of ['LSUM', 'G', 'D', 'P']) for (let i = 0; i < n; i++) got[i] += st[f][k * n + i];
    err[`fine${k}`] = rel(got, ref);
  }
  for (const c of [1, 2]) { err[`mainD${c}`] = rel(gpu.D[c], cpu.D[c]); err[`mainG${c}`] = rel(gpu.G[c], cpu.G[c]); }
  let px = 0; for (let i = 0; i < a.native.length; i++) px = Math.max(px, Math.abs(a.native[i] - b.native[i]));
  assert.equal(b.picture.length, a.picture.length);
  let pic = 0, off = 0; for (let i = 0; i < a.picture.length; i++) { const d = Math.abs(a.picture[i] - b.picture[i]); pic = Math.max(pic, d); if (d > 1) off++; }
  console.log('fine sheet GPU vs CPU:', JSON.stringify(err), 'native ink, largest 8-bit difference', px, 'picture', pic, `(${off} bytes > 1)`, 'pens', gpu._gpu.stats.finePens);
  assert.ok(err.fine0.top > 0 && err.fine1.top > 0 && err.mainD1.top > 0 && err.mainG1.top > 0, 'ink and pencil were laid, ink into the damp wash too');
  // measured: worst 3.3e-7 of the largest value (float32 sums of the fine cells), totals 2e-7, renders identical
  for (const [k, v] of Object.entries(err)) { assert.ok(v.worst < 2e-6, `${k} worst ${v.worst}`); assert.ok(v.total < 1e-6, `${k} total ${v.total}`); }
  assert.ok(px <= 1, `native ink ${px}`);
  assert.ok(pic <= 2 && off <= a.picture.length * 1e-3, `picture ${pic}, ${off} bytes over 1`);
});

test('fine graphite uses the fine paper tooth and carries into the painting channel', async t => {
  const { attachGpu } = await import('../../physics/gpu/link.mjs');
  const { pencilDraw } = await import('../../physics/graphite.mjs');
  const cpu = make(), gpu = make();
  const info = attachGpu(gpu, DEFAULTS, { mode: process.env.GPU_REQUIRED === '1' ? 'on' : 'auto', log() {} });
  if (info.backend !== 'gpu') return t.skip(info.reason);
  t.after(() => gpu._gpu.close());
  const draw = main => {
    const R = makeInkRes({ N, W2: W, H2: H, paper: finePaper, pigments: PIGS, main, inkAt: 1, graphiteAt: 2 });
    const points = [{ x: 2, y: 7, s: .7, nw: 1 }, { x: 110, y: 72, s: .4, nw: 2 }, { x: 160, y: 99, s: .8, nw: 1.3 }];
    pencilDraw(R.fine, [{ points }], R.channel(2), { amount: .2, seed: 91, usePointWidths: true, pressureReference: 1 });
    R.changed(); R.carry();
    return R;
  };
  const ref = draw(cpu), actual = draw(gpu);
  const n = finePaper.w * finePaper.h, d = actual.exportState().fields.D.subarray(n, 2 * n);
  gpu._gpu.syncAll(gpu);
  for (const [a, b] of [[ref.fine.D[1], d], [cpu.D[2], gpu.D[2]], [cpu.G[2], gpu.G[2]]]) {
    assert.equal(a.length, b.length); assert.ok(a.some(v => v > 0));
    for (let i = 0; i < a.length; i++) assert.ok(Math.abs(a[i] - b[i]) <= 2e-7, `cell ${i}: ${a[i]} vs ${b[i]}`);
  }
});
