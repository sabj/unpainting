// The pencil kernel (pencil-gpu.mjs) against pencil.mjs pencilStroke on real strokes from the mittens drawing.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { openGpu } from './stepfull.mjs';
import { PencilGpu } from './pencil-gpu.mjs';
import { createPencil, pencilStroke } from '../pencil.mjs';
import { makePaper } from '../paper.mjs';

const W = 250, H = 186, MM = 70 / W;
const { strokes } = JSON.parse(fs.readFileSync(new URL('./fixtures/mittens-pencil-strokes.json', import.meta.url)));
const paths = strokes.slice(0, 60).map(s => s.path.map(([x, y], i, all) => ({ x: x / MM, y: y / MM, p: 0.35 + 0.6 * s.dark * Math.sin(Math.PI * (i + 0.5) / all.length) })));

test('the pencil kernel lays the graphite, loose dust and crushed tooth pencil.mjs lays', async t => {
  const { create, globals } = await import('webgpu'); Object.assign(globalThis, globals);
  let device; try { ({ device } = await openGpu(create([]))); } catch (e) { if (process.env.GPU_REQUIRED === '1') throw e; return t.skip(e.message); }
  const paper = makePaper(W, H, { seed: 9, mmPerCell: MM, coldPress: { mmPerCell: MM } });
  const cpuG = new Float32Array(W * H), pc = createPencil({ point: 1.4, hardness: 0.35 }), pg = createPencil({ point: 1.4, hardness: 0.35 });
  for (const path of paths) pencilStroke(pc, paper, cpuG, path);
  const gpu = new PencilGpu(device, paper), G = device.createBuffer({ size: W * H * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
  for (const path of paths) gpu.stroke(G, pg, path);
  const read = async (b, bytes) => { const rb = device.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }), e = device.createCommandEncoder(); e.copyBufferToBuffer(b, 0, rb, 0, bytes); device.queue.submit([e.finish()]); await rb.mapAsync(GPUMapMode.READ); return new Float32Array(rb.getMappedRange().slice(0)); };
  const [g, loose, crush, state] = await Promise.all([read(G, W * H * 4), read(gpu.loose, W * H * 4), read(gpu.crush, W * H * 4), read(pg._gpuState.buffer, 16)]);
  const err = (a, b) => { let m = 0, top = 0; for (let i = 0; i < a.length; i++) { m = Math.max(m, Math.abs(a[i] - b[i])); top = Math.max(top, Math.abs(b[i])); } return m / (top || 1); };
  let cells = 0; for (const v of cpuG) if (v > 0) cells++;
  const e = { G: err(g, cpuG), loose: err(loose, cpuG.loose), crush: err(crush, cpuG.crush), facet: Math.abs(state[0] - pc.facet) / pc.facet, dust: Math.abs(state[1] - pc.dust) / Math.max(1e-9, pc.dust) };
  console.log(`pencil: ${cells} cells, errors relative to the largest value`, e);
  assert.ok(cells > 2000);
  // f32 against the CPU's f64 arithmetic, measured at 2e-6 to 3e-6 of the largest value (the point's wear feeds every
  // later sample); the bound leaves a factor of three
  assert.ok(e.G < 1e-5 && e.loose < 1e-5 && e.crush < 1e-5 && e.facet < 1e-5 && e.dust < 1e-5, JSON.stringify(e));
  gpu.destroy(); device.destroy();
});
