// Paint Lab's GPU sheet (src/physics/gpu/live-sheet.mjs): its strokes, steps and dry against the CPU brush and recorded totals,
// undo and pigment growth as GPU copies, and the hair dryer and the mask's colour against their CPU references.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openGpu } from '../../src/physics/gpu/stepfull.mjs';
import { LiveSheet } from '../../src/physics/gpu/live-sheet.mjs';
import { makePaper } from '../../src/physics/paper.mjs';
import { createSheet, applyResist, liftResist, deposit, step, dry, DEFAULTS } from '../../src/physics/sheet.mjs';
import { createBrush, dip, stroke } from '../../src/physics/brush.mjs';
import { layerRT } from '../../src/physics/km.mjs';
import { createDryer, blow, AIR } from '../../demos/lab/media/dryer.js';

const W = 84, H = 68;
const PIGS = [
  { K: [0.35, 0.49, 0.66], S: [0.06, 0.025, 0.014], rho: 0.05, omega: 1.4, gamma: 0.15 },
  { K: [0.65, 0.18, 0.12], S: [0.02, 0.02, 0.02], rho: 0.06, omega: 0.9, gamma: 0.35 },
];
const paper = () => makePaper(W, H, { seed: 19, mmPerCell: 0.25, coldPress: { mmPerCell: 0.25 } });
const brush = (seed, conc, K = 2) => { const b = createBrush({ model: 'section', radius: 6, bristles: 18, capacity: 40, belly: 6, feed: 0.25, give: 0.85, free: 0.4, wetness: 0.9, wetMix: 0.5, seed }); dip(b, { water: 0.85, conc: conc.concat(Array(K - conc.length).fill(0)) }); return b; };
const LINE1 = [{ x: 12, y: 18, p: 0.35 }, { x: 34, y: 24, p: 0.95 }, { x: 72, y: 48, p: 0.3 }], LINE2 = [{ x: 20, y: 50, p: 0.8 }, { x: 60, y: 20, p: 0.7 }];
const worst = (a, b) => { let m = 0; for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i])); return m; };
const fieldsOf = s => [s.W, s.s, ...s.G, ...s.P, ...s.D];

async function gpu(t) {
  const { create, globals } = await import('webgpu'); Object.assign(globalThis, globals);
  try { return (await openGpu(create([]))).device; } catch (e) { if (process.env.GPU_REQUIRED === '1') throw e; t.skip(e.message); return null; }
}

// The first stroke against the CPU brush on a CPU sheet (the fixed reference; f32 against f64). The whole run (strokes, steps,
// dry) against totals recorded on 2026-12-15 when this sheet still matched the Lab's old adapter bit for bit (Metal), and
// again on 2026-12-23 for the 0.1 mm grain of 0.6.2 (at the old grain it still gave the earlier totals) and on 2026-12-24
// for its drying steps. The same run on a CPU sheet is held to the same totals within a thousandth of the paint and water.
const sum = a => { let s = 0; for (const v of a) s += v; return s; };
const RECORDED = { W: 42.13674874743447, s: 12.729577322024852, G: [0.20367730253014082, 17.00158048423005], P: [0.00020550100941996163, 0.26155904235929484],
  D: [0.00039786839310806954, 5.056614283123054], top: [21.762630629120395, 7.268620993767399], resW: 3624.607177734375, resP: [0, 1449.84130859375] };
test('a live sheet lays a stroke as the CPU brush does, then strokes, steps and dries to the recorded totals', async t => {
  const device = await gpu(t); if (!device) return;
  const live = await LiveSheet.create(device, { sheet: createSheet(paper(), PIGS), O: DEFAULTS });
  t.after(() => live.destroy());
  const b1 = brush(23, [0.3, 0.1]); await live.stroke(b1, LINE1, { spacing: 0.7, lift: true });
  const first = (await live.read()).fields, cpu = createSheet(paper(), PIGS), c1 = brush(23, [0.3, 0.1]);
  stroke(c1, cpu, LINE1, { spacing: 0.7, lift: true });
  for (const [name, a, b] of [['W', first.W, cpu.W], ['G0', first.G[0], cpu.G[0]], ['G1', first.G[1], cpu.G[1]], ['P0', first.P[0], cpu.P[0]]]) assert.ok(worst(a, b) < 1e-4, `${name} ${worst(a, b)}`);
  assert.ok(Math.abs(b1.resW - c1.resW) < 1e-3 * c1.resW, 'the brush gives the same water');
  await live.step(20); await live.dry(20000, {});
  const b2 = brush(31, [0, 0.4]); await live.stroke(b2, LINE2, { spacing: 0.7, lift: true });
  assert.equal(await live.step(12), true);
  const got = await live.read(), g = got.fields;
  const near = (a, b, what) => assert.ok(Math.abs(a - b) <= 1e-5 * Math.max(1, Math.abs(b)), `${what} ${a} vs recorded ${b}`);
  near(sum(g.W), RECORDED.W, 'W'); near(sum(g.s), RECORDED.s, 's');
  for (let k = 0; k < 2; k++) { near(sum(g.G[k]), RECORDED.G[k], `G${k}`); near(sum(g.P[k]), RECORDED.P[k], `P${k}`); near(sum(g.D[k]), RECORDED.D[k], `D${k}`); near(sum(got.top[k]), RECORDED.top[k], `top${k}`); near(b2.resP[k], RECORDED.resP[k], `resP${k}`); }
  near(b2.resW, RECORDED.resW, 'resW');
  for (let q = 0; q < 20; q++) step(cpu, DEFAULTS); dry(cpu, 20000, DEFAULTS, {});
  stroke(brush(31, [0, 0.4]), cpu, LINE2, { spacing: 0.7, lift: true }); for (let q = 0; q < 12; q++) step(cpu, DEFAULTS);
  const within = (a, b, of, what) => assert.ok(Math.abs(a - b) <= 1e-3 * of, `${what} ${a} on the GPU, ${b} on the CPU, of ${of}`);
  within(sum(g.W), sum(cpu.W), sum(cpu.W), 'W'); within(sum(g.s), sum(cpu.s), sum(cpu.W), 's');
  for (let k = 0; k < 2; k++) { const all = [cpu.G[k], cpu.P[k], cpu.D[k], cpu.layers.at(-1)[k]].map(sum), of = all.reduce((a, v) => a + v); [g.G[k], g.P[k], g.D[k], got.top[k]].forEach((v, j) => within(sum(v), all[j], of, `paint ${k}, plane ${j}`)); }
  const again = await live.read();
  fieldsOf(again.fields).forEach((f, j) => assert.deepEqual(f, fieldsOf(g)[j], `a second read of plane ${j}`));
});

test('undo is a GPU copy: a restored sheet is the saved one; growth keeps the paint and adds an empty pigment', async t => {
  const device = await gpu(t); if (!device) return;
  let live = await LiveSheet.create(device, { sheet: createSheet(paper(), PIGS), O: DEFAULTS });
  t.after(() => live.destroy());
  await live.stroke(brush(23, [0.3, 0.1]), LINE1, { lift: true }); await live.step(10);
  const before = await live.read(), saved = await live.save();
  await live.stroke(brush(31, [0, 0.4]), LINE2, { lift: true }); await live.step(10);
  assert.ok(worst((await live.read()).fields.W, before.fields.W) > 0, 'the second stroke changed the sheet');
  await live.restore(saved);
  const back = await live.read();
  for (const k of ['W', 's']) assert.deepEqual(back.fields[k], before.fields[k], k);
  for (const k of ['G', 'P', 'D']) for (let p = 0; p < 2; p++) assert.deepEqual(back.fields[k][p], before.fields[k][p], `${k}${p}`);
  const third = { K: [0.1, 0.2, 0.9], S: [0.05, 0.05, 0.05], rho: 0.05, omega: 1, gamma: 0.2 };
  live = await live.grow(createSheet(paper(), [...PIGS, third]), DEFAULTS);
  const grown = await live.read();
  assert.equal(grown.fields.G.length, 3);
  assert.deepEqual(grown.fields.G[1], before.fields.G[1]); assert.ok(grown.fields.G[2].every(v => v === 0));
  await live.stroke(brush(7, [0, 0, 0.4], 3), LINE2, { lift: true }); await live.step(4);
  assert.ok((await live.read()).fields.G[2].some(v => v > 0), 'the new pigment paints');
  saved.destroy();
});

test('the hair dryer kernel matches dryer.js blow on a wet wash', async t => {
  const device = await gpu(t); if (!device) return;
  const fill = s => { for (let y = 10; y < 58; y++) for (let x = 10; x < 74; x++) deposit(s, y * W + x, 0.4 + 0.3 * Math.sin(x / 7), [0.05, 0.02 * (y % 3)]); s.s.fill(0.1); };
  const cpu = createSheet(paper(), PIGS), sheet = createSheet(paper(), PIGS); fill(cpu); fill(sheet);
  const live = await LiveSheet.create(device, { sheet, O: DEFAULTS }); t.after(() => live.destroy());
  const dryer = createDryer({ radius: 14, res: 1 });
  for (const [at, sec] of [[{ x: 40, y: 34 }, 0.016], [{ x: 44.5, y: 30.2 }, 0.03], [{ x: 3, y: 2 }, 0.016]]) { blow(dryer, cpu, at, sec); await live.blow(dryer, at, sec, AIR); }
  const got = await live.read();
  assert.ok(worst(got.fields.W, cpu.W) < 2e-5, `W ${worst(got.fields.W, cpu.W)}`);
  assert.ok(worst(got.fields.s, cpu.s) < 1e-6, 's');
  for (let k = 0; k < 2; k++) assert.ok(worst(got.fields.G[k], cpu.G[k]) < 2e-6, `G${k} ${worst(got.fields.G[k], cpu.G[k])}`);
  assert.deepEqual(got.fields.M, cpu.M);
});

test('masking fluid on a live sheet: paint over it comes off at unmask, colour and fixed bed included', async t => {
  const device = await gpu(t); if (!device) return;
  const O = { ...DEFAULTS, fixedBed: 1 }, sheet = createSheet(paper(), PIGS), n = W * H;
  const live = await LiveSheet.create(device, { sheet, O, baseR: new Float32Array(n * 3).fill(0.9) }); t.after(() => live.destroy());
  await live.stroke(brush(23, [0.3, 0]), LINE1, { lift: true }); await live.dry(20000, {});
  const mask = new Uint8Array(n); for (let y = 0; y < H; y++) for (let x = 30; x < 50; x++) mask[y * W + x] = 1;
  applyResist(sheet, mask);
  for (const [seed, line] of [[31, LINE2], [41, LINE1]]) { await live.stroke(brush(seed, [0, 0.4]), line, { lift: true }); await live.dry(20000, {}); }
  await live.stroke(brush(51, [0, 0.3]), LINE2, { lift: true }); await live.dry(20000, {});
  // layers: L0 under the fluid (folded into the base before), L1 L2 over it in the base, L3 on top
  const mid = (await live.read()).baseR;
  liftResist(sheet);
  const after = await live.read(), bed = new Float32Array(await live.gpu.readWords('DEP', n * 4, n * 8));
  const i = 28 * W + 40, o = 20 * W + 20;     // under the fluid, and outside it
  assert.equal(sheet.resist, null);
  assert.ok(after.top[1][i] === 0 && after.top[0][i] === 0, 'the top layer lost what lay over the fluid');
  assert.deepEqual([...after.baseR.subarray(3 * o, 3 * o + 3)], [...mid.subarray(3 * o, 3 * o + 3)], 'outside the fluid nothing changes');
  // under the fluid the base is the paper with L0 alone
  const L0 = (await (async () => { const s2 = createSheet(paper(), PIGS), l2 = await LiveSheet.create(device, { sheet: s2, O }); await l2.stroke(brush(23, [0.3, 0]), LINE1, { lift: true }); await l2.dry(20000, {}); const r = await l2.read(); l2.destroy(); return r.top; })());
  const xt = L0[0][i] + L0[1][i], R = [0.9, 0.9, 0.9];
  if (xt > 1e-7) for (let c = 0; c < 3; c++) { let Kc = 0, Sc = 0; for (let k = 0; k < 2; k++) { Kc += L0[k][i] / xt * PIGS[k].K[c]; Sc += L0[k][i] / xt * PIGS[k].S[c]; } const [Rl, Tl] = layerRT(Kc, Sc, xt); R[c] = Rl + Tl * Tl * R[c] / (1 - Rl * R[c]); }
  assert.ok(worst(after.baseR.subarray(3 * i, 3 * i + 3), R) < 2e-5, `base under the fluid ${[...after.baseR.subarray(3 * i, 3 * i + 3)]} vs ${R}`);
  assert.ok(Math.abs(bed[i] - xt) < 2e-5, `fixed bed under the fluid ${bed[i]} vs ${xt}`);
});

// The damp brush lift on a live sheet runs lift-gpu.mjs over the engine's own dried layers (the ones Node paints with),
// against lift.mjs's CPU walk on a copy of the same sheet. Undo keeps the layer as it was (the lift edits a copy).
test('a lift on a live sheet takes paint off the dried layers the engine holds, as the CPU walk does; undo puts it back', async t => {
  const device = await gpu(t); if (!device) return;
  const { liftStroke } = await import('../../src/physics/lift.mjs');
  const sheet = createSheet(paper(), PIGS), n = W * H;
  const live = await LiveSheet.create(device, { sheet, O: DEFAULTS, baseR: new Float32Array(n * 3).fill(0.9) }); t.after(() => live.destroy());
  await live.stroke(brush(23, [0, 0.3]), LINE1, { lift: true }); await live.dry(20000, {});   // a layer of the second pigment alone
  await live.stroke(brush(31, [0, 0.4]), LINE2, { lift: true }); await live.dry(20000, {});
  await live.stroke(brush(41, [0.2, 0.2]), LINE1, { lift: true }); await live.step(6);
  const lowerOf = async () => { const id = live.ids[0], { ks } = live.gpu.archives.get(id), out = new Float32Array(ks.length * n); await live.gpu.readArchives([id], out, true); return PIGS.map((_, k) => ks.includes(k) ? out.slice(ks.indexOf(k) * n, (ks.indexOf(k) + 1) * n) : new Float32Array(n)); };
  assert.equal(live.ids.length, 1); assert.ok(live.ids[0] > 0, 'the layer under the top is the engine\'s');
  const before = await live.read(), L0 = await lowerOf(), baseBefore = before.baseR;
  const cpu = createSheet(paper(), PIGS); Object.assign(cpu, before.fields); cpu.layers = [L0.map(a => a.slice()), before.top.map(a => a.slice())]; cpu.wetDirty = 1;
  const undo = await live.save(); t.after(() => undo.destroy());
  const lb = () => createBrush({ model: 'section', radius: 7, bristles: 18, capacity: 40, seed: 5 });
  const path = [{ x: 10, y: 30, p: 0.9 }, { x: 70, y: 36, p: 0.9 }];
  const want = liftStroke(cpu, lb(), path, { strength: 0.9, feather: 0.5 }), got = await live.lift(lb(), path, { strength: 0.9, feather: 0.5 });
  assert.equal(got.cells, want.cells);
  assert.ok(want.lifted > 0, 'the CPU lift took something');
  assert.ok(Math.abs(got.lifted - want.lifted) <= 1e-4 * want.lifted, `lifted ${got.lifted} vs ${want.lifted}`);
  const after = await live.read(), L0after = await lowerOf();
  let m = 0; const big = Math.max(...L0[0], ...L0[1], ...before.top[0], ...before.top[1]);
  for (let k = 0; k < 2; k++) m = Math.max(m, worst(L0after[k], cpu.layers[0][k]), worst(after.top[k], cpu.layers[1][k]), worst(after.fields.G[k], cpu.G[k]), worst(after.fields.D[k], cpu.D[k]));
  m = Math.max(m, worst(after.fields.W, cpu.W));
  t.diagnostic(`worst cell ${m.toExponential(2)} (largest value ${big.toFixed(3)})`);
  assert.ok(m < 1e-5 * Math.max(1, big), `worst ${m}`);
  assert.ok(worst(after.baseR, baseBefore) > 1e-3, 'the base was glazed again from the lifted layer');
  const i = 33 * W + 40, R = [0.9, 0.9, 0.9], xt = L0after[0][i] + L0after[1][i];   // the base is the paper under the lifted layer
  for (let c = 0; c < 3; c++) { let Kc = 0, Sc = 0; for (let k = 0; k < 2; k++) { Kc += L0after[k][i] / xt * PIGS[k].K[c]; Sc += L0after[k][i] / xt * PIGS[k].S[c]; } const [Rl, Tl] = layerRT(Kc, Sc, xt); R[c] = Rl + Tl * Tl * R[c] / (1 - Rl * R[c]); }
  assert.ok(xt > 1e-4 && worst(after.baseR.subarray(3 * i, 3 * i + 3), R) < 2e-5, `base ${[...after.baseR.subarray(3 * i, 3 * i + 3)]} vs ${R} (xt ${xt})`);
  await live.restore(undo);
  const back = await lowerOf(), again = await live.read();
  for (let k = 0; k < 2; k++) { assert.deepEqual(back[k], L0[k], `layer ${k} as before`); assert.deepEqual(again.top[k], before.top[k]); }
  assert.deepEqual(again.baseR, baseBefore);
});
