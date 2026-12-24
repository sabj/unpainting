// The solver's and the edge feed's rounds, stopped on the GPU (engine option `gates`): the same sheet to the last bit, with
// no group launched for a round after the last one needed. Skipped without a GPU.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSheet, deposit, DEFAULTS } from '../sheet.mjs';
import { makePaper } from '../paper.mjs';
import { GpuSheet, openGpu } from './stepfull.mjs';
import { encodeLevel, levelBudget } from './film-level-host.mjs';

const calls = (lv, options) => { const out = []; encodeLevel((name, groups, constants, offset, counts) => out.push({ name, groups, offset, counts }), { level: 1, meniscusMm: 0.5 }, 0.3, lv, 128, options); return out; };

test('gated rounds take their counts from the GPU, checked again every few rounds', () => {
  const lv = levelBudget(); lv.iters = 26; lv.subs = 3;
  const plain = calls(structuredClone(lv)), gated = calls(structuredClone(lv), { gates: true });
  assert.deepEqual(gated.filter(c => c.name !== 'lv_gate').map(c => c.name), plain.map(c => c.name), 'the same kernels in the same order');
  assert.ok(plain.every(c => c.offset === undefined), 'nothing indirect without gates');
  const at = gated.flatMap((c, i) => (c.name === 'lv_gate' ? [gated.slice(0, i).filter(q => q.name === 'lv_cg_a').length] : []));
  assert.deepEqual(at, [0, 4, 8, 12, 16, 24]);
  for (const c of gated.filter(q => /^lv_cg_[acd]$/.test(q.name))) assert.deepEqual([c.counts, c.offset], ['LVG', c.name === 'lv_cg_d' ? 12 : 0]);
  assert.deepEqual(gated.filter(c => c.name === 'lv_s1').map(c => c.offset), [24, 36, 48]);
  assert.ok(gated.filter(c => /^lv_(tiles|boxes|gate|subs)$/.test(c.name)).every(c => c.offset === undefined), 'what writes the counts is sent outright');
});

const PIGMENTS = Array.from({ length: 3 }, (_, k) => ({ K: [0.46 - 0.1 * k, 0.29, 0.05 + 0.1 * k], S: [0.02, 0.02, 0.02], rho: 0.047, omega: 0.5, gamma: 0.85, floc: 0.3 }));
let device = null;
async function gpu(t) {
  if (device) return device;
  try { const w = await import('webgpu'); Object.assign(globalThis, w.globals); ({ device } = await openGpu(w.create([]))); return device; }
  catch (e) { if (process.env.GPU_REQUIRED === '1') throw e; t.skip(`GPU unavailable: ${e.message}`); return null; }
}
test.after(() => device?.destroy());

test('a wash that spreads and dries is the same to the last bit with gates and without', { timeout: 120000 }, async t => {
  const d = await gpu(t); if (!d) return;
  const w = 224, h = 192, mm = 0.4, O = { ...DEFAULTS, mmPerCell: mm, dt: 0.1 }, sheets = [];
  for (const gates of [false, true]) {
    const s = createSheet(makePaper(w, h, { seed: 9, mmPerCell: mm, coldPress: { mmPerCell: mm } }), PIGMENTS);
    // over 4,096 cells of edge list, so the feed goes in rounds, and a small wash apart from it: two boxes that end at different rounds
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (Math.hypot(x - 90, (y - 96) * 1.2) < 70) deposit(s, y * w + x, 0.35 + 0.1 * Math.sin(x / 7), [0.3, 0.1, 0]);
      else if (Math.hypot(x - 200, y - 30) < 12) deposit(s, y * w + x, 0.12, [0, 0, 0.4]);
    }
    const g = await GpuSheet.create(d, s, O, { resident: true, gates });
    try { await g.efSteps(40); await g.dry(20000, O, { levelMax: 140, dt: 14 }); assert.ok(g.ef.rounds > 0); await g.download(s); } finally { g.destroy(); }
    sheets.push(s);
  }
  const [a, b] = sheets, planes = s => [s.W, s.s, ...s.G, ...s.P, ...s.D, ...s.layers.flat()];
  planes(a).forEach((p, k) => { let apart = 0; const q = planes(b)[k]; for (let i = 0; i < p.length; i++) if (!Object.is(p[i], q[i]) && p[i] !== q[i]) apart++; assert.equal(apart, 0, `plane ${k}: ${apart} cells differ`); });
  assert.ok(planes(a).some(p => p.some(v => v > 0.01)), 'paint is on the sheet');
});
