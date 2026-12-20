#!/usr/bin/env node
// Run a stroke plan (docs/plan-format.md) on a fresh sheet on the GPU and write the dried result.
//   node src/painter/run-plan.mjs examples/plans/graded-wash.json [--out work/plan-graded-wash]
// Each command is executed in order (plan-exec.mjs): a stroke dips a brush with the stated water and pigment and drags
// it along its paths; a dry dries the whole sheet and fixes the layer. Paper, strokes, drying and the picture all run in
// WebGPU; only the final 8-bit picture comes down. There is no CPU path: with no usable GPU the run stops, and a result
// already in --out is left as it was.
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { admitStrokePlan, printGate } from './stroke-gate.mjs';
import { planProblem, planPigments, planPaperOptions, executePlan } from './plan-exec.mjs';
import { paperUnder } from './runtime.mjs';
import { createSheet, DEFAULTS } from '../physics/sheet.mjs';
import { getAuxGpuDevice, destroyAuxGpuDevice } from '../physics/gpu/aux-device.mjs';
import { makePaperGpu } from '../physics/gpu/paper-gpu.mjs';
import { attachGpu } from '../physics/gpu/link.mjs';
import { backendLine } from '../physics/gpu/backend-record.mjs';
import { assertDeviceHealthy } from '../physics/gpu/device-health.mjs';

const fail = m => { console.error(`run-plan: ${m}`); process.exit(1); };
const args = process.argv.slice(2);
const valueOf = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const file = args.find((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--'));
if (!file) fail('usage: node src/painter/run-plan.mjs <plan.json> [--out <dir>]');
const gpuOption = valueOf('--gpu');
if (gpuOption !== undefined && !['on', 'auto'].includes(gpuOption))
  fail(`--gpu ${gpuOption}: plans run on the GPU only (WebGPU through the \`webgpu\` package); there is no CPU renderer. Leave out --gpu or pass --gpu on`);
const plan = JSON.parse(fs.readFileSync(file, 'utf8'));
const out = path.resolve(valueOf('--out') ?? `work/plan-${plan.id ?? path.basename(file, '.json')}`);
const problem = planProblem(plan);
if (problem) fail(problem);
const gateMode = valueOf('--stroke-gate'), gateConfig = valueOf('--stroke-gate-config');
const strokeGate = admitStrokePlan(plan, { mode: gateMode ?? 'warn', config: gateConfig ? JSON.parse(fs.readFileSync(gateConfig, 'utf8')) : {} });
printGate(strokeGate);
if (strokeGate.blocks) fail('stroke-size admission refused; use larger connected washes and fewer fine marks');

const g = plan.grid, n = g.w * g.h, t0 = Date.now();
let sheet = null, error = null, png = null;
try {
  let aux;
  try { aux = await getAuxGpuDevice('on'); } catch (e) { throw new Error(`no usable GPU: ${e.message}. Plans run on the GPU only; nothing was painted`); }
  const pigments = planPigments(plan);
  sheet = createSheet(await makePaperGpu(aux.device, g.w, g.h, planPaperOptions(plan), { reliefSamples: false, throat: 'paint-device' }), pigments);
  const backend = attachGpu(sheet, { ...DEFAULTS }, { mode: 'on', log: m => console.error(m) });
  if (!sheet._gpu || backend.backend !== 'gpu') throw new Error('the GPU sheet did not attach; nothing was painted');
  console.log(backendLine(backend));
  const done = executePlan(plan, sheet, { log: m => console.log(m), warn: m => console.warn(m) });

  // The picture, composed on the GPU (optical-gpu.mjs) over the bare paper; only its 8-bit RGB comes down.
  const base = Buffer.alloc(n * 3);
  const [pr, pg, pb] = plan.paperRGB ?? [246, 245, 239];
  for (let i = 0; i < n; i++) { base[i * 3] = pr; base[i * 3 + 1] = pg; base[i * 3 + 2] = pb; }
  sheet._gpu.initOptical(sheet, null);
  const rgb = sheet._gpu.opticalFrame(sheet, paperUnder()(base));
  assertDeviceHealthy(sheet); // a broken GPU device never writes a result
  if (rgb.length !== n * 3) throw new Error(`the GPU picture is ${rgb.length} bytes, not ${n * 3}`);
  const s = sheet._gpu.stats;
  const record = {
    plan: path.resolve(file), backend: backend.backend, fallback: backend.fallback, adapter: backend.adapter ?? null, paper: 'gpu', picture: 'gpu optical',
    strokes: done.strokes, operations: done.operations, strokeGate,
    gpu: { rowStrokes: s.rowGpuStrokes ?? 0, strokeSteps: s.strokeSteps ?? 0, steps: s.steps, drys: s.drys, opticalFrames: s.opticalFrames ?? 0, frameBytes: s.frameBytes ?? 0, fullDown: s.fullDown },
    seconds: (Date.now() - t0) / 1000,
  };
  // Written beside the old result and renamed over it only once both files are whole: a failed run leaves the last good one.
  fs.mkdirSync(out, { recursive: true });
  png = path.join(out, 'result.png');
  const stage = name => path.join(out, `.${name}.${process.pid}.tmp`);
  await sharp(Buffer.from(rgb.buffer, rgb.byteOffset, rgb.length), { raw: { width: g.w, height: g.h, channels: 3 } }).png().toFile(stage('result.png'));
  fs.writeFileSync(stage('run.json'), JSON.stringify(record, null, 2));
  fs.renameSync(stage('result.png'), png);
  fs.renameSync(stage('run.json'), path.join(out, 'run.json'));
} catch (e) {
  error = e;
  for (const name of ['result.png', 'run.json']) fs.rmSync(path.join(out, `.${name}.${process.pid}.tmp`), { force: true });
} finally {
  try { sheet?._gpu?.close(); } catch {}
  try { destroyAuxGpuDevice(); } catch {}
}
if (error) fail(error.message);
console.log(png);
process.exit(process.exitCode ?? 0);
