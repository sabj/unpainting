// Pencil graphite on a GPU sheet (graphite.mjs pencilDraw through link addDeposit) against the same strokes on a CPU
// sheet: real strokes from the mittens drawing, laid as the painter lays them (strength by darkness, point widths).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { makePaper } from '../paper.mjs';
import { createSheet, coherent, DEFAULTS } from '../sheet.mjs';
import { pencilDraw } from '../graphite.mjs';
import { attachGpu } from './link.mjs';

const W = 250, H = 186, MM = 70 / W;
const PIGS = [{ K: [0.4, 0.4, 0.42], S: [0.3, 0.3, 0.3], rho: 0.1, omega: 1, gamma: 0.3 }, { K: [0.65, 0.18, 0.12], S: [0.02, 0.02, 0.02], rho: 0.06, omega: 0.9, gamma: 0.35 }];
const { strokes } = JSON.parse(fs.readFileSync(new URL('./fixtures/mittens-pencil-strokes.json', import.meta.url)));
const gestures = strokes.map(s => ({ points: s.path.map(([x, y]) => ({ x: x / MM, y: y / MM, s: s.dark, nw: 1 + 2 * s.dark })) }));
const paper = () => makePaper(W, H, { seed: 9, mmPerCell: MM, coldPress: { mmPerCell: MM } });
const lay = sheet => {
  // the two ways the painter calls it: a pressure reference with point widths (material profiles), and the plain line
  pencilDraw(sheet, gestures.slice(0, 80), 0, { amount: 0.35, width: 1.2, vary: 0.15, tooth: 0.4, pressureReference: 1, usePointWidths: true, seed: 5 });
  pencilDraw(sheet, gestures.slice(80), 0, { amount: 0.28, width: 1.4, seed: 11 });
};

test('pencil graphite laid on the GPU matches the CPU sheet, with nothing read back', async t => {
  const cpu = createSheet(paper(), PIGS); lay(cpu);
  const sheet = createSheet(paper(), PIGS), info = attachGpu(sheet, DEFAULTS, { mode: process.env.GPU_REQUIRED === '1' ? 'on' : 'auto', log() {} });
  if (info.backend !== 'gpu') return t.skip(info.reason);
  t.after(() => sheet._gpu.close());
  const before = { ...sheet._gpu.stats };
  lay(sheet);
  assert.equal(sheet._gpu.stats.down ?? 0, before.down ?? 0, 'no reads while drawing');
  assert.equal(sheet._gpu.needFullUp, false, 'no whole-sheet upload');
  assert.ok(sheet._gpu.stats.depositAdds >= 100);
  coherent(sheet);
  // f32 on the GPU against the CPU's f64 value rounded once: at most one rounding of the deposit apart
  let worst = 0, cells = 0, total = 0;
  for (let i = 0; i < sheet.n; i++) { const a = sheet.D[0][i], b = cpu.D[0][i]; if (b) cells++; total += b; worst = Math.max(worst, Math.abs(a - b) / Math.max(1e-6, Math.abs(b))); }
  console.log(`graphite cells ${cells}, total ${total.toFixed(3)}, worst relative error ${worst.toExponential(2)}`);
  assert.ok(cells > 3000, 'the drawing laid graphite');
  assert.ok(worst <= 2.4e-7, `relative error ${worst}`);
  assert.deepEqual(sheet.D[1], cpu.D[1]); assert.deepEqual(sheet.W, cpu.W);
});
