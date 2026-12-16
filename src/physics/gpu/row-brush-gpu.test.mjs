// The row and tuft brushes on the GPU (row-brush-gpu.mjs) against brush.mjs strokeImpl on a CPU sheet: real hand strokes
// from the mittens drawing, laid by round and flat Row and Tuft brushes (Paint Lab's), over dry paper, masking fluid and a
// damp wash, plus a thirsty brush lifting from the wash, one that trades with a wet film (wetMix), one that bridges the
// tooth with a grain offset, one that refills its tips at every contact (depositDepth),.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { openGpu } from './stepfull.mjs';
import { LiveSheet } from './live-sheet.mjs';
import { createBrush, dip, thirsty, stroke } from '../brush.mjs';
import { makePaper } from '../paper.mjs';
import { createSheet, deposit, DEFAULTS, step } from '../sheet.mjs';

const W = 250, H = 186, MM = 70 / W, R = 5 / MM;
const PIGS = [{ K: [0.6, 0.62, 0.66], S: [0.05, 0.05, 0.05], rho: 0.05, omega: 3, gamma: 0.1 }, { K: [0.3, 0.45, 0.7], S: [0.04, 0.04, 0.04], rho: 0.05, omega: 1, gamma: 0.2 }];
const { strokes } = JSON.parse(fs.readFileSync(new URL('./fixtures/mittens-pencil-strokes.json', import.meta.url)));
const paths = strokes.slice(0, 36).map(s => s.path.map(([x, y]) => ({ x: x / MM, y: y / MM, p: 0.5 + 0.5 * s.dark })));
const paper = () => makePaper(W, H, { seed: 9, mmPerCell: MM, coldPress: { mmPerCell: MM } });
const make = () => {
  const s = createSheet(paper(), PIGS);
  for (let y = 60; y < 130; y++) for (let x = 90; x < 170; x++) { deposit(s, y * W + x, 0.12, [0, 0.01]); s.s[y * W + x] = 0.3 * s.paper.capacity[y * W + x]; }
  s.resist = new Uint8Array(s.n); for (let y = 20; y < 40; y++) for (let x = 20; x < 60; x++) s.resist[y * W + x] = 1;
  return s;
};
// Paint Lab's hand brush (demos/lab/brush-load.js) as Row and Tuft, round and flat, and four brushes that take the other routes
const lab = (model, flat, water) => ({ flat, radius: R * (flat ? 0.8 : 1), bristles: Math.max(12, Math.round(R * (flat ? 2.3 : 2))), capacity: 32 * 0.4, belly: 1 + 4 * water * Math.min(water, 1), feed: water >= 0.4 ? 0.6 : 0.06, give: 0.8, free: 0.4, film: 0.25, seed: 3 + (flat ? 1 : 0), model });
const kinds = [
  { o: lab('row', false, 2), w: 1, c: [0.6, 0] }, { o: lab('tuft', false, 2), w: 1, c: [0, 0.5] }, { o: lab('row', true, 0.3), w: 0.3, c: [0.4, 0.2] },
  { o: lab('tuft', true, 1), w: 0.8, c: [0.3, 0.3] }, { o: lab('tuft', false, 0.2), w: 0.25, c: [0.8, 0] },
  { o: { radius: 7, model: 'row', wetMix: 0.5, seed: 5 }, w: 1, c: [0.2, 0.5] },
  { o: { radius: 6, model: 'row', bridge: 0.5, grainShift: 2, seed: 6, streak: 0.5 }, w: 0.6, c: [0.5, 0] },
  { o: { radius: 6, model: 'row', depositDepth: 0.08, loadWater: 30, seed: 7 }, w: 1, c: [0, 0.4] },
  { o: { radius: 8, model: 'tuft', seed: 8 }, thirsty: true },
];
const plan = () => {
  const out = paths.map((path, i) => ({ path, kind: i % kinds.length, lift: i % 7 !== 3 }));
  // lifts across the wash and a tuft dab
  out.push({ path: [{ x: 95, y: 70, p: 0.8 }, { x: 160, y: 120, p: 0.9 }], kind: 8, lift: true }, { path: [{ x: 120, y: 100, p: 0.9 }, { x: 121, y: 100.5, p: 1 }], kind: 1, lift: true });
  return out;
};
const brushes = () => kinds.map(k => createBrush(k.o));
// (thirsty() dips at the brush's last pigment count; a fresh brush has none, so it is dipped once first)
const load = (b, k) => (k.thirsty ? thirsty(b.K ? b : (dip(b, { water: 0, conc: [0, 0] }), b)) : dip(b, { water: k.w, conc: k.c }));

test('row and tuft brushes on the GPU lay what brush.mjs lays on the CPU', async t => {
  const { create, globals } = await import('webgpu'); Object.assign(globalThis, globals);
  let device; try { ({ device } = await openGpu(create([]))); } catch (e) { if (process.env.GPU_REQUIRED === '1') throw e; return t.skip(e.message); }
  const P = plan();
  const cpu = make(), cb = brushes();
  for (const s of P) {
    const b = cb[s.kind], k = kinds[s.kind]; if (!b._onPaper) load(b, k);
    stroke(b, cpu, s.path, { lift: s.lift });
  }
  const shell = make(), live = await LiveSheet.create(device, { sheet: shell, O: DEFAULTS }), gb = brushes();
  t.after(() => live.destroy());
  for (const s of P) {
    const b = gb[s.kind], k = kinds[s.kind]; if (!b._onPaper) load(b, k);
    await live.stroke(b, s.path, { lift: s.lift });
  }
  const { fields } = await live.read();
  const rel = (a, b) => {
    let m = 0, top = 0, sum = 0, sa = 0, off = 0;
    for (let i = 0; i < a.length; i++) { top = Math.max(top, Math.abs(b[i])); sum += b[i]; sa += a[i]; }
    for (let i = 0; i < a.length; i++) { const d = Math.abs(a[i] - b[i]); m = Math.max(m, d); if (d > 1e-4 * top) off++; }
    return { worst: m / (top || 1), total: Math.abs(sa - sum) / (Math.abs(sum) || 1), off };
  };
  const e = { W: rel(fields.W, cpu.W), s: rel(fields.s, cpu.s), D0: rel(fields.D[0], cpu.D[0]), D1: rel(fields.D[1], cpu.D[1]), G0: rel(fields.G[0], cpu.G[0]), G1: rel(fields.G[1], cpu.G[1]) };
  const hairs = gb.map((b, j) => Math.max(...b.hairs.map((hr, i) => Math.abs(hr.water - cb[j].hairs[i].water))) / (cb[j].capacity || 1));
  let painted = 0; for (let i = 0; i < cpu.n; i++) if (cpu.D[0][i] + cpu.D[1][i] + cpu.G[0][i] + cpu.G[1][i] > 1e-4) painted++;
  console.log('row brush:', painted, 'painted cells', JSON.stringify(e), 'hair water, worst', Math.max(...hairs).toExponential(2), 'rng', gb.every((b, j) => b.rs.s === cb[j].rs.s));
  assert.ok(painted > 5000);
  // measured: worst cell 8e-6 of the largest value, totals within 4e-7, hair water within 2e-7 of a hair's capacity. Alone, the
  // metered brush (depositDepth) on the first strokes leaves two edge cells 1e-3 apart, where its contact is a sliver.
  for (const [k, v] of Object.entries(e)) { assert.ok(v.total < 2e-6, `${k} total ${v.total}`); assert.ok(v.worst < 5e-5, `${k} worst ${v.worst}`); }
  assert.ok(Math.max(...hairs) < 2e-6, 'water left in each hair');
  assert.ok(gb.every((b, j) => b.rs.s === cb[j].rs.s), 'the brushes\u2019 generators');
  assert.deepEqual(fields.M, Uint8Array.from(cpu.M));
});

test('a row stroke that flows the sheet as it goes runs those steps between its own', async t => {
  const { create, globals } = await import('webgpu'); Object.assign(globalThis, globals);
  let device; try { ({ device } = await openGpu(create([]))); } catch (e) { if (process.env.GPU_REQUIRED === '1') throw e; return t.skip(e.message); }
  const shell = make(), live = await LiveSheet.create(device, { sheet: shell, O: DEFAULTS }), b = createBrush(kinds[0].o);
  t.after(() => live.destroy());
  dip(b, { water: 1, conc: [0.6, 0] });
  const before = shell.steps ?? 0;
  await live.stroke(b, paths[0], { between: n => { if (n === 2 || n === 5) step(shell, DEFAULTS); } });
  assert.equal((shell.steps ?? 0) - before, 2);
  const { fields } = await live.read();
  assert.ok(fields.D[0].some(v => v > 0) || fields.G[0].some(v => v > 0));
});
