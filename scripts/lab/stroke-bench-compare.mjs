#!/usr/bin/env node
// The stroke bench's comparison, offline: every bench stroke (src/physics/stroke-bench.mjs) laid on the CPU reference sheet
// and on Paint Lab's WebGPU live sheet, as the bench page lays it, side by side in one PNG with their colour differences.
// The page itself paints on the GPU only; this is where the CPU reference is still looked at.
//   node scripts/lab/stroke-bench-compare.mjs [--cell 0.25] [--out stroke-bench-compare.png] [--only id,id]
import path from 'node:path';
import sharp from 'sharp';
import { BENCH_STROKES, layBenchStroke, cpuOps } from '../../src/physics/stroke-bench.mjs';
import { layersOf } from '../../src/physics/sheet.mjs';
import { renderLayers } from '../../src/physics/km.mjs';
import { BY_KEY } from '../../demos/lab/media/pigments.js';
import { openGpu } from '../../src/physics/gpu/stepfull.mjs';
import { LiveSheet } from '../../src/physics/gpu/live-sheet.mjs';
import { paperReflectance } from '../../demos/lab/media/papers.js';
import { StandingCounter } from '../../demos/lab/strokes/standing-gpu.js';

const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : fallback; };
const mmPerCell = Number(arg('--cell', '0.25')), out = path.resolve(arg('--out', 'stroke-bench-compare.png')), only = arg('--only', '')?.split(',').filter(Boolean);
const WASH = BY_KEY.ultramarine, GLAZE = { yellow: BY_KEY.hansa, green: BY_KEY.sapgreen, cyan: BY_KEY.cerulean, rose: BY_KEY.rose };

const { create, globals } = await import('webgpu'); Object.assign(globalThis, globals);
const { device, name } = await openGpu(create([]), { hardware: true });
const counter = new StandingCounter(device);

// as demos/lab/strokes/bench-worker.js gpuOps
const gpuOps = () => {
  let lastO = null, live = null;
  return {
    attach: async (sheet, O) => { live = await LiveSheet.create(device, { sheet, O: { ...O } }); lastO = O; },
    instrument: async (sheet, points, reach, fn) => { fn(); await live.pending; },
    step: async (sheet, n, O) => { if (O !== lastO) { live.setOptions(O); lastO = O; } return live.step(n); },
    read: () => live.idle(),
    standing: async sheet => { live.engine.standing ??= () => { live.gpu.flushStrokes(); return counter.standing(live.gpu.b.W, sheet.n); }; return live.run({ op: 'standing' }); },
    fix: () => live.fix(),
    live: () => live,
  };
};
const cpuColour = (sheet, pigments, surface) => {
  const base = paperReflectance(sheet.paper, surface, 25.4 / sheet.paper.mmPerCell), paper = new Uint8Array(sheet.n * 3);
  for (let i = 0; i < paper.length; i++) paper[i] = Math.round(255 * base[i]);
  const rgb = renderLayers(layersOf(sheet), pigments, paper, sheet.n), rgba = new Uint8ClampedArray(sheet.n * 4);
  for (let i = 0; i < sheet.n; i++) { rgba.set(rgb.subarray(i * 3, i * 3 + 3), i * 4); rgba[i * 4 + 3] = 255; }
  return rgba;
};
const gpuColour = async (live, sheet, surface) => {
  live.setBase(paperReflectance(sheet.paper, surface, 25.4 / sheet.paper.mmPerCell));
  try { return await live.readPixels(); } finally { live.destroy(); }
};

const rows = [], report = [];
for (const s of BENCH_STROKES.filter(s => !only.length || only.includes(s.id))) {
  const t0 = performance.now(), cpu = await layBenchStroke(s, { mmPerCell, wash: WASH, glaze: GLAZE, ops: cpuOps() }), t1 = performance.now();
  const ops = gpuOps(), gpu = await layBenchStroke(s, { mmPerCell, wash: WASH, glaze: GLAZE, ops }), t2 = performance.now();
  const a = cpuColour(cpu.sheet, cpu.pigments, s.paper), b = await gpuColour(ops.live(), gpu.sheet, s.paper), { w, h } = cpu.sheet;
  let sum = 0, max = 0, over = 0;
  for (let i = 0; i < w * h; i++) { let m = 0; for (let c = 0; c < 3; c++) { const d = Math.abs(a[i * 4 + c] - b[i * 4 + c]); sum += d; m = Math.max(m, d); } max = Math.max(max, m); if (m > 8) over++; }
  const r = { id: s.id, w, h, steps: [cpu.steps, gpu.steps], ms: [Math.round(t1 - t0), Math.round(t2 - t1)], meanDiff: +(sum / (3 * w * h)).toFixed(3), maxDiff: max, over8: +(100 * over / (w * h)).toFixed(2) };
  console.log(JSON.stringify(r)); report.push(r); rows.push({ w, h, a, b });
}
const GAP = 8, W = Math.max(...rows.map(r => r.w)) * 2 + GAP * 3, H = rows.reduce((t, r) => t + r.h + GAP, GAP), canvas = Buffer.alloc(W * H * 4, 255);
let y = GAP;
for (const r of rows) {
  for (const [k, px] of [r.a, r.b].entries()) for (let j = 0; j < r.h; j++) Buffer.from(px.buffer, px.byteOffset + j * r.w * 4, r.w * 4).copy(canvas, ((y + j) * W + GAP + k * (r.w + GAP)) * 4);
  y += r.h + GAP;
}
await sharp(canvas, { raw: { width: W, height: H, channels: 4 } }).png().toFile(out);
console.log(JSON.stringify({ adapter: name, cell: mmPerCell, out, strokes: report.length }));
counter.destroy(); device.destroy();
