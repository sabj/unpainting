// A frame's wet paper and fine ink on the GPU (frame-post-gpu.mjs) against their CPU references: the painter's wet render
// (Uint8ClampedArray rounding) and ink-compose.mjs inkRatio + createInkComposer. Random bytes: rounding ties are common.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FramePost } from './frame-post-gpu.mjs';
import { inkRatio, createInkComposer } from '../../planner/drawing/ink-compose.mjs';

const KEEP = [];
async function gpu(t) {
  try { const w = await import('webgpu'); Object.assign(globalThis, w.globals); const g = w.create([]); KEEP.push(g); const a = await g.requestAdapter(); KEEP.push(a); return await a.requestDevice(); }
  catch (e) { if (process.env.GPU_REQUIRED === '1') throw e; t.skip(e.message); return null; }
}
const buffer = (d, data, extra = 0) => { const b = d.createBuffer({ size: Math.max(16, Math.ceil(data.byteLength / 4) * 4), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC | extra }); const pad = new Uint8Array(b.size); pad.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength)); d.queue.writeBuffer(b, 0, pad); return b; };
async function read(d, src, bytes) {
  const rb = d.createBuffer({ size: Math.ceil(bytes / 4) * 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  const e = d.createCommandEncoder(); e.copyBufferToBuffer(src, 0, rb, 0, rb.size); d.queue.submit([e.finish()]);
  await rb.mapAsync(GPUMapMode.READ); const out = new Uint8Array(rb.getMappedRange().slice(0, bytes)); rb.destroy(); return out;
}
let seed = 7; const rand = () => (seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296;

test('the wet paper and the fine ink composed on the GPU match the CPU (the ink within one level, f32 against f64)', async t => {
  const d = await gpu(t); if (!d) return;
  const W2 = 37, H2 = 23, n = W2 * H2, N = 3, WH = W2 * N, HH = H2 * N, nH = WH * HH;
  const frame = Uint8Array.from({ length: 3 * n }, () => (rand() * 256) | 0), water = Float32Array.from({ length: n }, () => (rand() < 0.5 ? 0 : rand() * 0.9));
  const hi = Uint8Array.from({ length: 3 * nH }, () => (rand() * 256) | 0), lo = Uint8Array.from({ length: 3 * n }, () => (rand() * 256) | 0);
  const wet = { cap: 0.6, dark: 0.14 }, post = new FramePost(d, { n, W2, N });
  // CPU: the wet render, then the pen composed over it
  const shaded = new Uint8ClampedArray(frame);
  for (let i = 0; i < n; i++) { const wv = water[i]; if (wv > 1e-4) { const f = 1 - wet.dark * Math.min(1, wv / wet.cap); shaded[i * 3] *= f; shaded[i * 3 + 1] *= f; shaded[i * 3 + 2] *= f * 1.01; } }
  const shape = { N, W2, H2, width: WH, height: HH }, ratio = inkRatio(shape, hi, lo, new Float32Array(3 * nH)), composer = createInkComposer(shape);
  composer.setRatio(ratio); const want = Buffer.from(composer.compose(Buffer.from(shaded.buffer)));
  // GPU
  post.ratio(buffer(d, lo), buffer(d, hi));
  const e = d.createCommandEncoder(), wetOnly = d.createCommandEncoder();
  const F = buffer(d, frame), Wb = buffer(d, water);
  const s1 = post.encode(wetOnly, F, { wet: { W: Wb, ...wet } }); d.queue.submit([wetOnly.finish()]);
  const gotWet = await read(d, s1.buffer, s1.bytes);
  const s2 = post.encode(e, F, { wet: { W: Wb, ...wet }, ink: true }); d.queue.submit([e.finish()]);
  const got = await read(d, s2.buffer, s2.bytes);
  assert.deepEqual(Buffer.from(gotWet), Buffer.from(shaded.buffer), 'the wet paper');
  let worst = 0, off = 0; for (let i = 0; i < got.length; i++) { const x = Math.abs(got[i] - want[i]); worst = Math.max(worst, x); if (x) off++; }
  t.diagnostic(`fine ink: ${off} of ${got.length} bytes differ, worst ${worst}`);
  assert.ok(worst <= 1 && off <= got.length * 2e-3, `fine ink: worst ${worst}, ${off} bytes differ`);
  post.destroy(); d.destroy();
});
