#!/usr/bin/env node
// Where a stroke plan painted on the GPU sheet (run-plan.mjs) parts from the same plan on the CPU sheet: the paper field
// by field, then the sheet after every command (water, pigment, the rows the wet reaches), then the picture, with the
// GPU's layers also rendered by the CPU optics so the optics are told apart from the physics. Needs a GPU.
//   node scripts/lab/plan-gpu-diff.mjs [plan.json] [--paper gpu|cpu] [--out dir]
// --paper cpu puts the CPU-made paper under the GPU sheet too (the engine alone); gpu (default) is run-plan's own.
// --isolate <command id>: the commands before it laid on the CPU, that sheet copied onto a CPU and a GPU sheet, and the one
// command laid on both, with and without the sheet flowing inside the stroke: brush, kernel and flows told apart.
// --handoff <command id>: the commands before it laid on the CPU and on the GPU; every plane of the two sheets compared;
// then the command laid on the CPU from the GPU's sheet (brought down), on the same GPU sheet, and on a fresh GPU sheet
// made from it: state the GPU keeps that the sheet's planes do not show (the row brush's contact columns, the engine's
// caches) is told apart from a difference in the planes.
// Environment as run-plan has it; GPU_RESIDENT=1 GPU_ASYNC_DRY=1 tries the painter's engine settings.
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { planPigments, planPaperOptions, executePlan, planStroke } from '../../src/painter/plan-exec.mjs';
import { paperUnder } from '../../src/painter/runtime.mjs';
import { makePaper } from '../../src/physics/paper.mjs';
import { createSheet, layersOf, coherent, step, DEFAULTS } from '../../src/physics/sheet.mjs';
import { renderLayers } from '../../src/physics/km.mjs';
import { getAuxGpuDevice, destroyAuxGpuDevice } from '../../src/physics/gpu/aux-device.mjs';
import { makePaperGpu } from '../../src/physics/gpu/paper-gpu.mjs';
import { attachGpu } from '../../src/physics/gpu/link.mjs';
import { stroke } from '../../src/physics/brush.mjs';

const args = process.argv.slice(2), opt = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
const file = args.find((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--')) ?? 'examples/plans/graded-wash.json';
const plan = JSON.parse(fs.readFileSync(file, 'utf8')), out = path.resolve(opt('out', 'work/plan-gpu-diff'));
fs.mkdirSync(out, { recursive: true });
const g = plan.grid, n = g.w * g.h, pigments = planPigments(plan), paperOpts = planPaperOptions(plan);
const aux = await getAuxGpuDevice('on');

// the paper, field by field
const cpuPaper = makePaper(g.w, g.h, paperOpts), gpuPaper = await makePaperGpu(aux.device, g.w, g.h, paperOpts);
for (const [k, a] of Object.entries(cpuPaper)) {
  const b = gpuPaper[k];
  if (ArrayBuffer.isView(a) && a.length === n) {
    let max = 0, at = -1, top = 0; for (let i = 0; i < n; i++) { top = Math.max(top, Math.abs(a[i])); const d = Math.abs(a[i] - (b?.[i] ?? NaN)); if (!(d <= max)) { max = d; at = i; } }
    if (max > 0 || !b) console.log(`paper ${k}: max |gpu-cpu| ${max} (of ${top.toPrecision(3)}) at row ${Math.floor(at / g.w)}`);
  } else if (typeof a === 'number' && a !== b) console.log(`paper ${k}: cpu ${a} gpu ${b}`);
}

if (opt('handoff')) {
  const at = plan.commands.findIndex(c => c.id === opt('handoff')), c = plan.commands[at];
  if (!(at >= 0) || c.operation !== 'stroke') throw new Error(`--handoff: no stroke ${opt('handoff')}`);
  const prefix = { ...plan, commands: plan.commands.slice(0, at) };
  const cpuS = createSheet(makePaper(g.w, g.h, paperOpts), pigments); executePlan(prefix, cpuS, { closingDry: false });
  const gpuS = createSheet(gpuPaper, pigments); attachGpu(gpuS, { ...DEFAULTS }, { mode: 'on', log: m => console.error(m) });
  executePlan(prefix, gpuS, { closingDry: false }); coherent(gpuS);
  const planes = s => ({ W: s.W, s: s.s, M: s.M, ever: s.ever, edge: s.edge, ...Object.fromEntries(['G', 'P', 'D'].flatMap(k => s[k].map((a, j) => [`${k}${j}`, a]))) });
  const pa = planes(gpuS), pb = planes(cpuS);
  for (const k of Object.keys(pb)) {
    const a = pa[k], b = pb[k]; if (!a || !b || a.length !== b.length) { console.log(`plane ${k}: gpu ${a?.length} cpu ${b?.length}`); continue; }
    let m = 0, at2 = -1, sa = 0, sb = 0, ndiff = 0; for (let i = 0; i < b.length; i++) { const d = Math.abs(a[i] - b[i]); sa += a[i]; sb += b[i]; if (d > 0) ndiff++; if (d > m) { m = d; at2 = i; } }
    console.log(`after ${prefix.commands.map(q => q.id).join(', ')}: plane ${k} max |gpu-cpu| ${m.toPrecision(3)} at (${at2 % g.w},${Math.floor(at2 / g.w)}), ${ndiff} cells differ, sums ${sa.toFixed(3)} vs ${sb.toFixed(3)}`);
  }
  console.log(`clock ${gpuS.clock} vs ${cpuS.clock}, steps ${gpuS.steps} vs ${cpuS.steps}, touched ${!!gpuS.touched} vs ${!!cpuS.touched}, layers ${gpuS.layers.length} vs ${cpuS.layers.length}`);
  const copyOf = src => { const t = createSheet(src.paper, pigments); for (const k of ['W', 's', 'M', 'ever', 'edge']) t[k].set(src[k]); for (const k of ['G', 'P', 'D']) t[k].forEach((a, j) => a.set(src[k][j])); t.layers = src.layers.map(L => L.map(a => Float32Array.from(a))); t.clock = src.clock; t.steps = src.steps; if (src.touched) t.touched = Int32Array.from(src.touched); return t; };
  // `full` lays it as run-plan does (executePlan: the contact prediction and paper reading first); else the stroke alone
  const lay = (s, full) => {
    if (full) executePlan({ ...plan, commands: [c] }, s, { closingDry: false });
    else { const { brush, upright, paths } = planStroke(plan, c); s.wetting = c.role === 'clean-water'; let k = 0; for (const pts of paths) stroke(brush, s, pts, { upright, between: () => { if (++k % 8 === 0) step(s, DEFAULTS); } }); s.wetting = false; }
    coherent(s); let p = 0, w = 0; for (let i = 0; i < n; i++) { w += s.W[i] + s.s[i]; for (let j = 0; j < s.K; j++) p += s.G[j][i] + s.D[j][i] + s.P[j][i]; }
    return `water ${w.toFixed(2)}, pigment ${p.toFixed(3)}, touched ${!!s.touched}`;
  };
  for (const full of [false, true]) {
    const how = full ? 'as run-plan lays it' : 'the stroke alone', fresh = copyOf(gpuS);
    console.log(`${c.id}, ${how}, on the CPU from the CPU's sheet: ${lay(copyOf(cpuS), full)}`);
    console.log(`${c.id}, ${how}, on the CPU from the GPU's sheet: ${lay(copyOf(gpuS), full)}`);
    attachGpu(fresh, { ...DEFAULTS }, { mode: 'on', log: m => console.error(m) });
    console.log(`${c.id}, ${how}, on a fresh GPU sheet from the GPU's sheet: ${lay(fresh, full)}`);
    fresh._gpu.close();
  }
  console.log(`${c.id}, as run-plan lays it, on the same GPU sheet: ${lay(gpuS, true)}`);
  gpuS._gpu.close(); destroyAuxGpuDevice(); process.exit(0);
}

if (opt('isolate')) {
  const at = plan.commands.findIndex(c => c.id === opt('isolate')), c = plan.commands[at];
  if (!(at >= 0) || c.operation !== 'stroke') throw new Error(`--isolate: no stroke ${opt('isolate')}`);
  const before = createSheet(makePaper(g.w, g.h, paperOpts), pigments);
  executePlan({ ...plan, commands: plan.commands.slice(0, at) }, before, { closingDry: false });
  const copy = () => { const s = createSheet(before.paper, pigments); for (const k of ['W', 's', 'M', 'ever']) s[k].set(before[k]); for (const k of ['G', 'P', 'D']) s[k].forEach((a, j) => a.set(before[k][j])); s.layers = before.layers.map(L => L.map(a => Float32Array.from(a))); s.clock = before.clock; s.steps = before.steps; return s; };
  const total = s => { coherent(s); let w = 0; const p = s.G.map(() => 0); for (let i = 0; i < n; i++) { w += s.W[i] + s.s[i]; for (let k = 0; k < s.K; k++) p[k] += s.G[k][i] + s.D[k][i] + s.P[k][i]; } return { w, p }; };
  const held = b => ({ w: b.hairs.reduce((a, hr) => a + hr.water, 0) + b.resW, p: b.resP ? Array.from(b.resP, (v, k) => v + b.hairs.reduce((a, hr) => a + (hr.pig?.[k] ?? 0), 0)) : [] });
  for (const flows of [false, true]) {
    const res = {};
    for (const side of ['cpu', 'gpu']) {
      const s = copy();
      if (side === 'gpu') attachGpu(s, { ...DEFAULTS }, { mode: 'on', log: m => console.error(m) });
      const { brush, upright, paths } = planStroke(plan, c);
      s.wetting = c.role === 'clean-water'; let samples = 0;
      for (const pts of paths) stroke(brush, s, pts, { upright, ...(flows ? { between: () => { if (++samples % 8 === 0) step(s, DEFAULTS); } } : {}) });
      s.wetting = false;
      res[side] = { sheet: total(s), brush: held(brush), steps: s.steps, W: Float32Array.from(s.W), D: s.D.map(a => Float32Array.from(a)), G: s.G.map(a => Float32Array.from(a)) };
      s._gpu?.close();
    }
    const md = (a, b) => { let m = 0, at2 = -1; for (let i = 0; i < a.length; i++) { const d = Math.abs(a[i] - b[i]); if (d > m) { m = d; at2 = i; } } return `${m.toPrecision(3)} at (${at2 % g.w},${Math.floor(at2 / g.w)})`; };
    const { cpu, gpu } = res;
    console.log(`${c.id} ${flows ? 'with' : 'without'} flows: sheet water ${gpu.sheet.w.toFixed(2)} vs ${cpu.sheet.w.toFixed(2)}, sheet pigment ${gpu.sheet.p.map(v => v.toFixed(3))} vs ${cpu.sheet.p.map(v => v.toFixed(3))}; brush water ${gpu.brush.w.toFixed(3)} vs ${cpu.brush.w.toFixed(3)}, brush pigment ${gpu.brush.p.map(v => v.toFixed(3))} vs ${cpu.brush.p.map(v => v.toFixed(3))}; steps ${gpu.steps} vs ${cpu.steps}; max |dW| ${md(gpu.W, cpu.W)}, |dD| ${gpu.D.map((d, k) => md(d, cpu.D[k])).join(' / ')}, |dG| ${gpu.G.map((d, k) => md(d, cpu.G[k])).join(' / ')}`);
  }
  destroyAuxGpuDevice(); process.exit(0);
}

const snap = sheet => {
  coherent(sheet);
  const rows = [g.h, -1]; let water = 0;
  for (let i = 0; i < n; i++) { const w = sheet.W[i] + sheet.s[i]; water += w; if (sheet.W[i] > 1e-4) { const y = Math.floor(i / g.w); rows[0] = Math.min(rows[0], y); rows[1] = Math.max(rows[1], y); } }
  const pig = sheet.G.map((_, k) => { let s = 0; for (let i = 0; i < n; i++) s += sheet.G[k][i] + sheet.D[k][i] + sheet.P[k][i]; for (const L of sheet.layers) for (let i = 0; i < n; i++) s += L[k]?.[i] ?? 0; return s; });
  return { W: Float32Array.from(sheet.W), D: sheet.D.map(a => Float32Array.from(a)), water, rows, pig, layers: sheet.layers.length };
};
const maxDiff = (a, b) => { let m = 0, top = 0; for (let i = 0; i < a.length; i++) { m = Math.max(m, Math.abs(a[i] - b[i])); top = Math.max(top, Math.abs(b[i])); } return `${m.toPrecision(3)} of ${top.toPrecision(3)}`; };

const cpu = createSheet(makePaper(g.w, g.h, paperOpts), pigments), cpuSnaps = {};
executePlan(plan, cpu, { after: id => { cpuSnaps[id] = snap(cpu); } });
const gpu = createSheet(opt('paper', 'gpu') === 'cpu' ? makePaper(g.w, g.h, paperOpts) : gpuPaper, pigments);
const info = attachGpu(gpu, { ...DEFAULTS }, { mode: 'on', log: m => console.error(m) });
console.log(`gpu sheet: ${info.backend}, resident ${gpu._gpu.resident}, paper ${opt('paper', 'gpu')}`);
executePlan(plan, gpu, { after: id => {
  const s = snap(gpu), c = cpuSnaps[id];
  console.log(`${id}: water ${s.water.toFixed(1)} vs ${c.water.toFixed(1)}, pigment ${s.pig.map(v => v.toFixed(2))} vs ${c.pig.map(v => v.toFixed(2))}, wet rows ${s.rows} vs ${c.rows}, layers ${s.layers} vs ${c.layers}; max |dW| ${maxDiff(s.W, c.W)}, max |dD| ${s.D.map((d, k) => maxDiff(d, c.D[k])).join(' / ')}`);
} });

// the pictures: GPU optics, CPU optics of the CPU sheet, CPU optics of the GPU sheet's layers
const base = Buffer.alloc(n * 3); for (let i = 0; i < n; i++) base.set(plan.paperRGB ?? [246, 245, 239], i * 3);
gpu._gpu.initOptical(gpu, null);
const pics = { gpu: Buffer.from(gpu._gpu.opticalFrame(gpu, paperUnder()(base))), cpu: Buffer.from(renderLayers(layersOf(cpu), pigments, base, n, 1)), 'gpu-layers-cpu-optics': Buffer.from(renderLayers(layersOf(gpu), pigments, base, n, 1)) };
const band = (d, y0, y1) => { const v = []; for (let y = Math.floor(y0 * g.h); y < y1 * g.h; y++) for (let x = Math.floor(0.3 * g.w); x < 0.7 * g.w; x++) { const i = (y * g.w + x) * 3; v.push((d[i] + d[i + 1] + d[i + 2]) / 3); } return v.sort((a, b) => a - b)[v.length >> 1].toFixed(1); };
for (const [name, rgb] of Object.entries(pics)) {
  await sharp(rgb, { raw: { width: g.w, height: g.h, channels: 3 } }).png().toFile(path.join(out, `${name}.png`));
  console.log(`${name}: bands ${[[0.18, 0.25], [0.35, 0.42], [0.55, 0.62], [0.75, 0.8]].map(b => band(rgb, ...b)).join(' ')}`);
}
gpu._gpu.close(); destroyAuxGpuDevice();
console.log(out);
process.exit(0);
