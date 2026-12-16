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

// A recording's frames by their changes (FrameDelta): the box is every pixel that differs from the frame before, the
// bytes are that box row by row, and a frame like the one before sends nothing.
test('the GPU sends the box of pixels that changed since the last frame, and nothing for the same frame', async t => {
  const d = await gpu(t); if (!d) return;
  const { FrameDelta } = await import('./frame-post-gpu.mjs');
  const W = 53, H = 37, n = W * H, delta = new FrameDelta(d, W, H);
  const frames = [new Uint8Array(3 * n)], cur = new Uint8Array(3 * n).fill(0);
  frames.push(Uint8Array.from({ length: 3 * n }, () => (rand() * 256) | 0));
  frames.push(frames[1].slice());
  const one = frames[1].slice(); one[3 * (17 * W + 29) + 2] ^= 1; frames.push(one);
  const box = one.slice(); for (let y = 3; y < 30; y++) for (let x = 0; x < W; x += 7) box[3 * (y * W + x)] ^= 0x80; box[3 * n - 1] ^= 4; frames.push(box);
  const expect = (prev, next) => {
    let x0 = W, x1 = 0, y0 = H, y1 = 0;
    for (let p = 0; p < n; p++) if (prev[3 * p] !== next[3 * p] || prev[3 * p + 1] !== next[3 * p + 1] || prev[3 * p + 2] !== next[3 * p + 2]) { const x = p % W, y = (p - x) / W; x0 = Math.min(x0, x); x1 = Math.max(x1, x + 1); y0 = Math.min(y0, y); y1 = Math.max(y1, y + 1); }
    if (x1 <= x0) return { rect: null, rgb: new Uint8Array(0) };
    const out = new Uint8Array(3 * (x1 - x0) * (y1 - y0)); for (let y = y0; y < y1; y++) out.set(next.subarray(3 * (y * W + x0), 3 * (y * W + x1)), 3 * (y - y0) * (x1 - x0));
    return { rect: { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }, rgb: out };
  };
  const readies = [];
  for (const f of frames) { const b = buffer(d, f); const e = d.createCommandEncoder(); readies.push((await delta.capture(e, b)).ready.finally(() => b.destroy())); }
  const got = await Promise.all(readies);
  let prev = cur;
  frames.forEach((f, i) => { assert.deepEqual(got[i], expect(prev, f), `frame ${i}`); prev = f; });
  assert.equal(got[0].rect, null); assert.equal(got[2].rect, null); assert.deepEqual(got[3].rect, { x: 29, y: 17, width: 1, height: 1 });
  delta.destroy();
});

// FrameDelta's readback, counted on a stand-in device that runs its two kernels in JS: 16 bytes for each frame's box, and
// for a changed frame only the box's bytes, from that capture's own copy, however many captures are in flight.
function deltaDevice() {
  globalThis.GPUBufferUsage ??= { MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128 };
  globalThis.GPUShaderStage ??= { COMPUTE: 4 }; globalThis.GPUMapMode ??= { READ: 1 };
  const log = { copied: 0, mapped: 0, maps: 0 };
  const createBuffer = ({ size, usage }) => {
    const b = { size, usage, data: new Uint8Array(size), destroy() {},
      async mapAsync(mode, offset = 0, length = size - offset) { log.mapped += length; log.maps++; },
      getMappedRange: (offset = 0, length = size - offset) => b.data.slice(offset, offset + length).buffer, unmap() {} };
    return b;
  };
  const u32 = b => new Uint32Array(b.data.buffer);
  const run = (label, [U, F, M, BOX, OUT]) => {
    const [W, H] = u32(U), f = F.data, m = M.data, box = u32(BOX);
    if (label.endsWith('diff')) {
      for (let p = 0; p < W * H; p++) if (f[3 * p] !== m[3 * p] || f[3 * p + 1] !== m[3 * p + 1] || f[3 * p + 2] !== m[3 * p + 2]) { const x = p % W, y = (p - x) / W; box[0] = Math.min(box[0], x); box[1] = Math.max(box[1], x + 1); box[2] = Math.min(box[2], y); box[3] = Math.max(box[3], y + 1); }
    } else if (box[1] > box[0]) {
      const rw = 3 * (box[1] - box[0]);
      for (let b = 0; b < rw * (box[3] - box[2]); b++) { const r = Math.floor(b / rw), c = b - r * rw; OUT.data[b] = f[((box[2] + r) * W + box[0]) * 3 + c]; }
    }
  };
  const device = {
    limits: { maxComputeWorkgroupsPerDimension: 65535 }, createBuffer,
    createBindGroupLayout: x => x, createShaderModule: x => x, createPipelineLayout: x => x, createComputePipeline: ({ label }) => ({ label }),
    createBindGroup: ({ entries }) => entries.map(e => e.resource.buffer),
    queue: { writeBuffer(b, offset, data) { b.data.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), offset); }, submit(list) { for (const ops of list) for (const op of ops) op(); } },
    createCommandEncoder() {
      const ops = [];
      return {
        beginComputePass() { let pipe, group; return { setPipeline(p) { pipe = p; }, setBindGroup(_, g) { group = g; }, dispatchWorkgroups() { ops.push(() => run(pipe.label, group)); }, end() {} }; },
        copyBufferToBuffer(a, ao, b, bo, n) { ops.push(() => { b.data.set(a.data.subarray(ao, ao + n), bo); if (b.usage & GPUBufferUsage.MAP_READ) log.copied += n; }); },
        finish: () => ops,
      };
    },
  };
  return { device, log };
}
test('a recording reads 16 bytes a frame and then only the changed box, and its counters say so', async () => {
  const { FrameDelta } = await import('./frame-post-gpu.mjs');
  const { device: d, log } = deltaDevice(), W = 41, H = 29, n = W * H, delta = new FrameDelta(d, W, H);
  const frame = d.createBuffer({ size: Math.ceil(3 * n / 4) * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
  const pictures = [], cur = new Uint8Array(3 * n).fill(200);
  pictures.push(cur.slice()); pictures.push(cur.slice());
  cur[3 * (5 * W + 7)] = 1; pictures.push(cur.slice());
  for (let y = 10; y < 20; y++) cur[3 * (y * W + 30) + 1] = y; pictures.push(cur.slice());
  pictures.push(cur.slice());
  const readies = [];
  for (const p of pictures) { d.queue.writeBuffer(frame, 0, p); readies.push((await delta.capture(d.createCommandEncoder(), frame)).ready); }
  const got = await Promise.all(readies);
  assert.deepEqual(got.map(g => g.rect), [{ x: 0, y: 0, width: W, height: H }, null, { x: 7, y: 5, width: 1, height: 1 }, { x: 30, y: 10, width: 1, height: 10 }, null]);
  assert.deepEqual(got[2].rgb, Uint8Array.of(1, 200, 200));
  assert.deepEqual(got[3].rgb, Uint8Array.from({ length: 30 }, (_, i) => (i % 3 === 1 ? 10 + i / 3 | 0 : 200)));
  assert.deepEqual(got[0].rgb, pictures[0]);
  const payload = 3 * n + 3 + 30, words4 = Math.ceil(3 * n / 4) * 4 + 4 + 32;
  assert.deepEqual(delta.stats, { frames: 5, unchanged: 2, copiedBytes: 5 * 16 + words4, mappedBytes: 5 * 16 + words4, payloadBytes: payload });
  assert.equal(log.copied, delta.stats.copiedBytes); assert.equal(log.mapped, delta.stats.mappedBytes); assert.equal(log.maps, 5 + 3);
  delta.destroy();
});
