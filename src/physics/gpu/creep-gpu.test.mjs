// The GPU sees water run into damp paint as the processor does, and shortens its levelling steps the same way.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSheet, deposit, step, leaveWet, dry, coherent, thickness, DEFAULTS } from '../sheet.mjs';
import { makePaper } from '../paper.mjs';
import { attachGpu } from './link.mjs';

const P = [{ K: [0.4625, 0.2934, 0.0496], S: [0.02, 0.02, 0.02], rho: 0.047, omega: 0.5, gamma: 0.85, floc: 0.3 }], w = 64, h = 48;
const O = { ...DEFAULTS, dt: 0.1, fixedBed: 1, edgeEvap: 0.0012, mmPerCell: 0.25, levelResidual: 1e-12, edgeResidual: 5e-7 }, paper = makePaper(w, h, { seed: 9, mmPerCell: 0.25 });
const rect = (s, x0, x1, water) => { for (let y = 8; y < 40; y++) for (let x = x0; x < x1; x++) deposit(s, y * w + x, water, [water]); };
const run = (gpu, damp) => {
  const s = createSheet(paper, P); if (gpu) attachGpu(s, O, { mode: 'on', log() {} });
  if (damp) { rect(s, 8, 34, 0.15); s._gpu?.cpuWroteAll?.(); for (let q = 0; q < 60; q++) step(s, { ...O, dt: 1 }); coherent(s); }
  rect(s, 34, 56, 0.2); s._gpu?.cpuWroteAll?.(); leaveWet(s, 60, O); dry(s, 30000, O, { levelMax: 140, dt: 14 }); coherent(s);
  const out = Float64Array.from(thickness(s)[0]), creep = gpu ? s._gpu.profile?.()?.levelStats?.creep : null; s._gpu?.close(); return { out, creep };
};
const apart = (a, b) => { let d = 0, t = 0; a.forEach((v, i) => { d += Math.abs(v - b[i]); t += b[i]; }); return d / t; };

test('a wash laid against damp paint dries alike on both', { timeout: 120000 }, t => {
  let gpu; try { gpu = run(true, true); } catch (e) { if (process.env.GPU_REQUIRED === '1') throw e; return t.skip(`no GPU: ${e.message}`); }
  const cpu = run(false, true), off = apart(gpu.out, cpu.out);
  assert.ok(off < 0.01, `${(100 * off).toFixed(3)}% of the paint apart`); // 2.6% apart when only the processor shortens its steps
});
test('a plain wash dries alike on both, in whole steps', { timeout: 120000 }, t => {
  let gpu; try { gpu = run(true, false); } catch (e) { if (process.env.GPU_REQUIRED === '1') throw e; return t.skip(`no GPU: ${e.message}`); }
  assert.ok(apart(gpu.out, run(false, false).out) < 0.005);
});
