// The GPU sheet backend against the CPU sheet, through the public calls the painter uses (stroke, step, dry, thickness).
// Skipped where there is no GPU or no `webgpu` package: the CPU sheet is the reference and the fallback.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makePaper } from './paper.mjs';
import { createSheet, step, dry, thickness, totals, DEFAULTS as SHEET_DEFAULTS, layersChanged } from './sheet.mjs';
// The edge flow is off in these float-noise comparisons. The GPU sheet makes its pinned-edge feed's geometry between
// calls (stepfull.mjs efSteps); the flows inside a GPU stroke's plan keep the geometry from before the stroke, which
// parts from the CPU by more than float noise. The feed's own parity: gpu/gpu-edge-feed.test.mjs and
// scripts/lab/gpu-wash-cases.test.mjs.
// The back-runs are off too: whether a cell is damp paint or a puddle is a threshold on its depth (backrun.mjs), and the
// GPU's float32 levelling puts a few cells on the other side of it (mean 1.0e-5 against a bound of 3.2e-6 here, the
// largest 0.1% of the peak). Their own parity, cell by cell: gpu/gpu-film-level.test.mjs (a puddle run into damp paint).
const DEFAULTS = { ...SHEET_DEFAULTS, edgeEvap: 0, invade: 0 };
import { createBrush, dip, stroke } from './brush.mjs';
import { createPen, dipPen, penStroke } from './pen.mjs';
import { attachGpu, gpuStats } from './gpu/link.mjs';
import { gpuSlot } from '../../scripts/gpu-test-slot.mjs';

const pigments = [
  { K: [0.35, 0.49, 0.66], S: [0.06, 0.025, 0.014], rho: 0.05, omega: 1.4, gamma: 0.15 },
  { K: [0.8, 0.5, 0.2], S: [0.03, 0.03, 0.02], rho: 0.3, omega: 0.9, gamma: 0.6 },
];
const N = 96;

// A short painting: a wet stroke that flows while it is laid, a settle, a second stroke into the wet, a dry, and a
// glaze over the dried layer that lifts a little of it.
function paint(sheet, O) {
  const brush = createBrush({ model: 'section', flat: true, radius: 6, wetMix: 0.5, capacity: 80, seed: 3 });
  dip(brush, { water: 1, conc: [0.8, 0.1] });
  stroke(brush, sheet, [{ x: 20, y: 24, p: 1, r: 6 }, { x: 74, y: 30, p: 1, r: 6 }], { upright: 'sweep', gpuBetween: true, between: k => { if (k % 6 === 0) step(sheet, O); } });
  for (let q = 0; q < 40; q++) step(sheet, O);
  dip(brush, { water: 0.8, conc: [0.1, 0.7] });
  stroke(brush, sheet, [{ x: 30, y: 12, p: 1, r: 5 }, { x: 34, y: 52, p: 1, r: 5 }], { upright: true });
  for (let q = 0; q < 30; q++) step(sheet, O);
  dry(sheet, 3000, O, { level: 60, levelMax: 90, dt: 6 });
  dip(brush, { water: 1, conc: [0.4, 0.4] });
  stroke(brush, sheet, [{ x: 16, y: 40, p: 1, r: 7 }, { x: 78, y: 44, p: 1, r: 7 }], { upright: 'sweep', gpuBetween: true, between: k => { if (k % 8 === 0) step(sheet, O); } });
  for (let q = 0; q < 30; q++) step(sheet, O);
  dry(sheet, 3000, O, { level: 60, levelMax: 90, dt: 6 });
  return thickness(sheet);
}
const fresh = () => createSheet(makePaper(N, N, { seed: 5 }), pigments);
const stats = (a, b) => { let max = 0, sum = 0; for (let k = 0; k < a.length; k++) for (let i = 0; i < a[k].length; i++) { const d = Math.abs(a[k][i] - b[k][i]); if (d > max) max = d; sum += d; } return { max, mean: sum / (a.length * a[0].length) }; };
const peak = t => Math.max(...t.map(a => a.reduce((m, v) => Math.max(m, v), 0)));

test('the GPU sheet paints within the CPU sheet\'s own float noise', { timeout: 120000 }, t => {
  const O = { ...DEFAULTS, gran: 0.25 };
  const cpuSheet = fresh(), ref = paint(cpuSheet, O);
  assert.equal(cpuSheet._gpu, undefined, 'the CPU run must not touch the GPU path');
  // the noise floor: the same painting with three constants nudged by a float32 rounding
  const O2 = { ...O }; for (const k of ['flow', 'diffuse', 'evap']) O2[k] = Math.fround(O[k] * (1 + 1e-6));
  const floor = stats(paint(fresh(), O2), ref);

  const g = fresh(), info = attachGpu(g, O, { mode: 'auto', log: () => {} });
  if (info.backend !== 'gpu') { t.skip(`no GPU: ${info.reason}`); return; }
  try {
    const out = paint(g, O), d = stats(out, ref), scale = peak(ref);
    assert.ok(gpuStats(g).steps > 100 && gpuStats(g).drys === 2, 'the run went through the GPU');
    // inside the float noise, with room for the handful of cells where a threshold falls on the other side
    assert.ok(d.mean <= Math.max(20 * floor.mean, 1e-6 * scale), `mean difference ${d.mean} against floor ${floor.mean}`);
    assert.ok(d.max <= Math.max(50 * floor.max, 2e-3 * scale), `max difference ${d.max} against floor ${floor.max} (peak ${scale})`);
  } finally { g._gpu.close(); }
});

// A GPU sheet takes section strokes alone: a row brush or a pen on it is an error, never a stroke on a CPU copy.
test('a pen on a GPU sheet throws and leaves the sheet untouched; a row brush is laid there by the GPU row brush', { timeout: 960_000 }, async t => {
  if (!await gpuSlot(t)) return;
  const g = fresh(); attachGpu(g, DEFAULTS, { mode: 'on', log: () => {} });
  try {
    const pen = createPen({}); dipPen(pen, [0.5, 0]);
    assert.throws(() => penStroke(pen, g, [{ x: 10, y: 10, p: 1 }, { x: 40, y: 12, p: 1 }]), /pen stroke on a GPU sheet/);
    let s = gpuStats(g); assert.equal(s.strokes ?? 0, 0); assert.equal(s.up, 0);
    let T = totals(g); assert.equal(T.water, 0); assert.ok(T.pig.every(v => v === 0));
    const row = createBrush({ flat: true, radius: 6, capacity: 80, seed: 3 }); dip(row, { water: 1, conc: [0.8, 0.1] });
    stroke(row, g, [{ x: 20, y: 24, p: 1, r: 6 }, { x: 74, y: 30, p: 1, r: 6 }], { upright: 'sweep' });
    s = gpuStats(g); assert.equal(s.rowGpuStrokes, 1); assert.equal(s.up, 0, 'nothing of the sheet went up for it');
    T = totals(g); assert.ok(T.water > 0 && T.pig[0] > 0, 'the stroke laid water and paint');
  } finally { g._gpu.close(); }
});
test('--gpu off leaves the sheet on the untouched CPU path', () => {
  const off = fresh(), info = attachGpu(off, DEFAULTS, { mode: 'off' });
  assert.equal(info.backend, 'cpu'); assert.equal(off._gpu, undefined);
});

test('accumulated support follows GPU fixation and CPU edits to lower layers', { timeout: 120000 }, t => {
  const O = { ...DEFAULTS, gran: 0.25, fixedBed: 1 };
  const cpu = fresh(), gpu = fresh();
  const info = attachGpu(gpu, O, {mode:'auto', log:()=>{}});
  if(info.backend !== 'gpu'){t.skip(`no GPU: ${info.reason}`);return;}
  try {
    for(let round=0;round<2;round++) {
      const ref=paint(cpu,O),out=paint(gpu,O),d=stats(out,ref);
      assert.ok(d.max < 2e-3 * peak(ref), `support round ${round}: ${JSON.stringify(d)}`);
      if(round===0){
        gpu._gpu.syncAll(gpu);gpu._gpu.syncLower(gpu);
        for(const s of [cpu,gpu]) for(const plane of s.layers[0]) for(let i=0;i<plane.length;i++)plane[i]*=.5;
        layersChanged(cpu, [cpu.layers[0]]); layersChanged(gpu, [gpu.layers[0]]);
      }
    }
  } finally { gpu._gpu.close(); }
});

test('pinned-edge feed parity across CPU and GPU with dynamic mmPerCell', { timeout: 120000 }, t => {
  for (const edgeFlowDepth of [0.06, 0]) {
    for (const mmPerCell of [0.218, 0.3]) {
      const paperCpu = makePaper(64, 64, { seed: 7, mmPerCell });
      const cpu = createSheet(paperCpu, pigments);
      const paperGpu = makePaper(64, 64, { seed: 7, mmPerCell });
      const gpu = createSheet(paperGpu, pigments);

      // Bulk flow off, so the pinned edge's feed (edge-feed.mjs; the GPU's edge-feed-wgsl.mjs) does all the moving
      const O = { ...DEFAULTS, evap: 0.02, edgeEvap: 0.10, edgeWidth: 3, flowIters: 0, dt: 1, edgeFlowDepth };
      const info = attachGpu(gpu, O, { mode: 'auto', log: () => {} });
      if (info.backend !== 'gpu') { t.skip(`no GPU: ${info.reason}`); return; }

      try {
        // Create a square wet passage in the center with dry surrounding paper
        const mask = new Uint8Array(64 * 64);
        for (let y = 16; y < 48; y++) {
          for (let x = 16; x < 48; x++) {
            mask[y * 64 + x] = 1;
          }
        }
        for (const sheet of [cpu, gpu]) for (let i = 0; i < 64 * 64; i++) if (mask[i]) {
          sheet.W[i] = 0.12; sheet.s[i] = 0.85 * sheet.paper.capacity[i]; sheet.M[i] = 1; sheet.ever[i] = 1;
        }

        // Force GPU to upload initial state
        gpu._gpu.fullUp(gpu);

        // Advance both CPU and GPU by 10 drying steps, checking intermediate wet steps
        for (let i = 0; i < 10; i++) {
          step(cpu, O);
          step(gpu, O);
          if (i === 4) {
            gpu._gpu.down(gpu, [0, 0, 64, 64]);
            for (let j = 0; j < 64 * 64; j++) {
              if (mask[j]) {
                assert.ok(Math.abs(cpu.W[j] - gpu.W[j]) < 5e-3, `intermediate step parity mismatch: diff ${Math.abs(cpu.W[j] - gpu.W[j])}`);
              }
            }
          }
        }

        // Synchronize GPU state down to CPU sheet
        gpu._gpu.down(gpu, [0, 0, 64, 64]);

        // Calculate error metrics
        let maxDiff = 0, sumDiff = 0, count = 0;
        for (let i = 0; i < 64 * 64; i++) {
          if (mask[i]) {
            const diff = Math.abs(cpu.W[i] - gpu.W[i]);
            if (diff > maxDiff) maxDiff = diff;
            sumDiff += diff;
            count++;
          }
        }
        const meanDiff = sumDiff / (count || 1);

        // Tight parity bound: CPU and GPU must agree within float noise
        assert.ok(maxDiff < 5e-3, `edgeFlowDepth ${edgeFlowDepth} mmPerCell ${mmPerCell}: max difference ${maxDiff} exceeds 5e-3 tolerance`);
        assert.ok(meanDiff < 5e-4, `edgeFlowDepth ${edgeFlowDepth} mmPerCell ${mmPerCell}: mean difference ${meanDiff} exceeds 5e-4 tolerance`);
      } finally {
        gpu._gpu.close();
      }
    }
  }
});
