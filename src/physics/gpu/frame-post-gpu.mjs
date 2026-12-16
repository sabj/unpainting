// What a frame gets after the optical composite (optical-gpu.mjs) has made its 8-bit picture, on the GPU: the wet paper
// shown darker (--wetrender), and the pens' fine ink at its own grid (--inkres N): the picture bilinearly enlarged N times
// and multiplied by the fine ink's transmittance over what was carried down (`ratio`, made from the fine sheet's two
// renders, fine-sheet-gpu.mjs). Only the finished 8-bit picture comes down. The CPU references: the painter's old
// finishRGB (wet) and planner/drawing/ink-compose.mjs inkRatio and createInkComposer.
import { dispatch1D } from './dispatch-1d.mjs';

const HEAD = /* wgsl */ `
struct U { W2: u32, H2: u32, N: u32, WH: u32, HH: u32, n: u32, count: u32, pad: u32, cap: f32, dark: f32, pad2: f32, pad3: f32 }
@group(0) @binding(0) var<uniform> u: U;
fn at(g: vec3<u32>, nw: vec3<u32>) -> u32 { return g.x + g.y * nw.x * 256u; }
fn byteOf(i: u32) -> f32 { return f32((LO[i >> 2u] >> ((i & 3u) * 8u)) & 255u); }
// the coarse picture at fine pixel p, channel c (ink-compose.mjs: across first, then down)
fn up(p: u32, c: u32) -> f32 {
  let x = p % u.WH; let y = p / u.WH;
  let fx = clamp((f32(x) + 0.5) / f32(u.N) - 0.5, 0.0, f32(u.W2 - 1u)); let fy = clamp((f32(y) + 0.5) / f32(u.N) - 0.5, 0.0, f32(u.H2 - 1u));
  let x0 = u32(floor(fx)); let y0 = u32(floor(fy)); let x1 = min(u.W2 - 1u, x0 + 1u); let y1 = min(u.H2 - 1u, y0 + 1u);
  let tx = fx - f32(x0); let ty = fy - f32(y0);
  let a = byteOf((y0 * u.W2 + x0) * 3u + c) * (1.0 - tx) + byteOf((y0 * u.W2 + x1) * 3u + c) * tx;
  let b = byteOf((y1 * u.W2 + x0) * 3u + c) * (1.0 - tx) + byteOf((y1 * u.W2 + x1) * 3u + c) * tx;
  return a * (1.0 - ty) + b * ty;
}`;

const KERNELS = {
  // the wet paper darker: each byte of a cell with water on it times 1 - dark min(1, W / cap), blue a little less
  shade: { bind: ['LO', 'W', 'OUT'], code: `
@group(0) @binding(1) var<storage, read> LO: array<u32>;
@group(0) @binding(2) var<storage, read> W: array<f32>;
@group(0) @binding(3) var<storage, read_write> OUT: array<u32>;
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) g: vec3<u32>, @builtin(num_workgroups) nw: vec3<u32>) {
  let w = at(g, nw); if (4u * w >= 3u * u.n) { return; }
  var packed = 0u;
  for (var j = 0u; j < 4u; j++) {
    let i = 4u * w + j; if (i >= 3u * u.n) { break; }
    var v = byteOf(i); let wv = W[i / 3u];
    if (wv > 1e-4) { var f = 1.0 - u.dark * min(1.0, wv / u.cap); if (i % 3u == 2u) { f *= 1.01; } v = clamp(round(v * f), 0.0, 255.0); }
    packed |= u32(v) << (8u * j);
  }
  OUT[w] = packed;
}` },
  // the fine ink's transmittance over the carried ink's, per fine pixel and channel (ink-compose.mjs inkRatio)
  ratio: { bind: ['LO', 'HI', 'RATIO'], code: `
@group(0) @binding(1) var<storage, read> LO: array<u32>;
@group(0) @binding(2) var<storage, read> HI: array<u32>;
@group(0) @binding(3) var<storage, read_write> RATIO: array<f32>;
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) g: vec3<u32>, @builtin(num_workgroups) nw: vec3<u32>) {
  let p = at(g, nw); if (p >= u.count) { return; }
  for (var c = 0u; c < 3u; c++) { let i = 3u * p + c; RATIO[i] = f32((HI[i >> 2u] >> ((i & 3u) * 8u)) & 255u) / max(1.0, up(p, c)); }
}` },
  // the picture enlarged N times under the fine ink (ink-compose.mjs createInkComposer): four bytes a thread
  compose: { bind: ['LO', 'RATIO', 'OUT'], code: `
@group(0) @binding(1) var<storage, read> LO: array<u32>;
@group(0) @binding(2) var<storage, read> RATIO: array<f32>;
@group(0) @binding(3) var<storage, read_write> OUT: array<u32>;
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) g: vec3<u32>, @builtin(num_workgroups) nw: vec3<u32>) {
  let w = at(g, nw); if (4u * w >= 3u * u.count) { return; }
  var packed = 0u;
  for (var j = 0u; j < 4u; j++) {
    let i = 4u * w + j; if (i >= 3u * u.count) { break; }
    packed |= u32(clamp(floor(up(i / 3u, i % 3u) * RATIO[i] + 0.5), 0.0, 255.0)) << (8u * j);
  }
  OUT[w] = packed;
}` },
};

const words = bytes => Math.max(16, Math.ceil(bytes / 4) * 4);

export class FramePost {
  /** `n` the painting's cells, `W2` its width; `N` the fine ink's cells a cell (0: no fine ink). */
  constructor(device, { n, W2, N = 0 }) {
    const H2 = n / W2, WH = W2 * N, HH = H2 * N;
    Object.assign(this, { device, n, W2, H2, N, WH, HH, nH: WH * HH });
    this.uniform = device.createBuffer({ size: 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.pipes = {};
    for (const [name, k] of Object.entries(KERNELS)) {
      const module = device.createShaderModule({ code: HEAD + k.code });
      this.pipes[name] = device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'main' } });
    }
    const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
    this.shaded = device.createBuffer({ size: words(3 * n), usage });
    if (N > 1) { this.RATIO = device.createBuffer({ size: 12 * this.nH, usage }); this.fine = device.createBuffer({ size: words(3 * this.nH), usage }); }
  }
  setUniform({ count = 0, cap = 1, dark = 0 } = {}) {
    const a = new ArrayBuffer(48), U = new Uint32Array(a), F = new Float32Array(a);
    U.set([this.W2, this.H2, this.N, this.WH, this.HH, this.n, count, 0]); F[8] = cap; F[9] = dark;
    this.device.queue.writeBuffer(this.uniform, 0, a);
  }
  pass(enc, name, buffers, count) {
    const pipe = this.pipes[name], entries = [this.uniform, ...buffers].map((buffer, binding) => ({ binding, resource: { buffer } }));
    const pass = enc.beginComputePass(); pass.setPipeline(pipe); pass.setBindGroup(0, this.device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries }));
    dispatch1D(pass, count, 256); pass.end();
  }
  /** The ratio from the fine sheet's renders: `hi` the fine ink at the fine grid, `lo` what was carried, at the painting's. */
  ratio(lo, hi) {
    this.setUniform({ count: this.nH });
    const enc = this.device.createCommandEncoder(); this.pass(enc, 'ratio', [lo, hi, this.RATIO], this.nH); this.device.queue.submit([enc.finish()]);
  }
  /**
   * Encode what `frame` (packed 8-bit RGB of the painting's cells) gets: `wet` { W (the water buffer), cap, dark } and/or
   * `ink` (the ratio is current). Returns { buffer, bytes }: what to read. The uniform is written now, so encode one
   * frame at a time and submit it before the next.
   */
  encode(enc, frame, { wet = null, ink = false }) {
    let cur = frame;
    this.setUniform({ count: this.nH, cap: wet?.cap ?? 1, dark: wet?.dark ?? 0 });
    if (wet) { this.pass(enc, 'shade', [cur, wet.W, this.shaded], Math.ceil(3 * this.n / 4)); cur = this.shaded; }
    if (ink) { this.pass(enc, 'compose', [cur, this.RATIO, this.fine], Math.ceil(3 * this.nH / 4)); return { buffer: this.fine, bytes: 3 * this.nH }; }
    return { buffer: cur, bytes: 3 * this.n };
  }
  destroy() { for (const b of [this.uniform, this.shaded, this.RATIO, this.fine]) b?.destroy(); }
}

// A recording's frames by their changes (native-operation-recorder.mjs): the GPU keeps the last frame it was asked for
// (`mirror`), finds the box of pixels where the new one differs (each workgroup its own box, then one atomic each), packs
// the box's pixels row by row, and keeps the new frame. Only the box comes down, with its corners; a frame like the last
// one sends 16 bytes. The recorder holds the same last frame and patches the box in, so it ends with the whole frame.
const DELTA = /* wgsl */ `
struct U { W: u32, H: u32, pad0: u32, pad1: u32 }
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read> F: array<u32>;
@group(0) @binding(2) var<storage, read> M: array<u32>;
@group(0) @binding(3) var<storage, read_write> BOX: array<atomic<u32>>;
@group(0) @binding(4) var<storage, read_write> OUT: array<u32>;
fn byteF(i: u32) -> u32 { return (F[i >> 2u] >> ((i & 3u) * 8u)) & 255u; }
fn byteM(i: u32) -> u32 { return (M[i >> 2u] >> ((i & 3u) * 8u)) & 255u; }
var<workgroup> wb: array<atomic<u32>, 4>;
@compute @workgroup_size(256)
fn diff(@builtin(global_invocation_id) g: vec3<u32>, @builtin(num_workgroups) nw: vec3<u32>, @builtin(local_invocation_index) l: u32) {
  if (l == 0u) { atomicStore(&wb[0], u.W); atomicStore(&wb[1], 0u); atomicStore(&wb[2], u.H); atomicStore(&wb[3], 0u); }
  workgroupBarrier();
  let p = g.x + g.y * nw.x * 256u;
  if (p < u.W * u.H) {
    let i = 3u * p;
    if (byteF(i) != byteM(i) || byteF(i + 1u) != byteM(i + 1u) || byteF(i + 2u) != byteM(i + 2u)) {
      let x = p % u.W; let y = p / u.W;
      atomicMin(&wb[0], x); atomicMax(&wb[1], x + 1u); atomicMin(&wb[2], y); atomicMax(&wb[3], y + 1u);
    }
  }
  workgroupBarrier();
  if (l == 0u && atomicLoad(&wb[1]) > 0u) {
    atomicMin(&BOX[0], atomicLoad(&wb[0])); atomicMax(&BOX[1], atomicLoad(&wb[1])); atomicMin(&BOX[2], atomicLoad(&wb[2])); atomicMax(&BOX[3], atomicLoad(&wb[3]));
  }
}
// the box's pixels, row after row, four bytes a thread
@compute @workgroup_size(256)
fn pack(@builtin(global_invocation_id) g: vec3<u32>, @builtin(num_workgroups) nw: vec3<u32>) {
  let x0 = atomicLoad(&BOX[0]); let x1 = atomicLoad(&BOX[1]); let y0 = atomicLoad(&BOX[2]); let y1 = atomicLoad(&BOX[3]);
  if (x1 <= x0) { return; }
  let rw = 3u * (x1 - x0); let total = rw * (y1 - y0); let j = g.x + g.y * nw.x * 256u;
  if (4u * j >= total) { return; }
  var w = 0u;
  for (var k = 0u; k < 4u; k++) {
    let b = 4u * j + k; if (b >= total) { break; }
    let r = b / rw; let c = b - r * rw;
    w |= byteF(((y0 + r) * u.W + x0) * 3u + c) << (8u * k);
  }
  OUT[j] = w;
}`;

export class FrameDelta {
  /**
   * A recording of W x H frames of packed 8-bit RGB. The first frame is compared with black (the mirror starts zero).
   * Each of `slots` captures in flight has its own box and packed copy, so a box read later is still that frame's.
   */
  constructor(device, W, H, slots = 3) {
    Object.assign(this, { device, W, H, bytes: 3 * W * H, size: words(3 * W * H) });
    const S = GPUBufferUsage, d = device;
    this.mirror = d.createBuffer({ size: this.size, usage: S.STORAGE | S.COPY_DST });
    this.uniform = d.createBuffer({ size: 16, usage: S.UNIFORM | S.COPY_DST });
    d.queue.writeBuffer(this.uniform, 0, Uint32Array.of(W, H, 0, 0));
    const layout = d.createBindGroupLayout({ entries: [0, 1, 2, 3, 4].map(binding => ({ binding, visibility: GPUShaderStage.COMPUTE, buffer: { type: binding === 0 ? 'uniform' : binding < 3 ? 'read-only-storage' : 'storage' } })) });
    const module = d.createShaderModule({ code: DELTA }), pipelineLayout = d.createPipelineLayout({ bindGroupLayouts: [layout] });
    this.layout = layout;
    this.p = Object.fromEntries(['diff', 'pack'].map(entryPoint => [entryPoint, d.createComputePipeline({ label: 'frame-delta-' + entryPoint, layout: pipelineLayout, compute: { module, entryPoint } })]));
    this.slots = Array.from({ length: slots }, () => ({
      box: d.createBuffer({ size: 16, usage: S.STORAGE | S.COPY_SRC | S.COPY_DST }),
      packed: d.createBuffer({ size: this.size, usage: S.STORAGE | S.COPY_SRC }),
      header: d.createBuffer({ size: 16, usage: S.MAP_READ | S.COPY_DST }),
      read: null, busy: false,
    }));
    this.waiters = []; this.pending = new Set();
    // copied: bytes copied into mappable buffers; mapped: bytes mapped and read; payload: the boxes' pixel bytes
    this.stats = { frames: 0, unchanged: 0, copiedBytes: 0, mappedBytes: 0, payloadBytes: 0 };
  }
  async slot() {
    const free = this.slots.find(s => !s.busy);
    const slot = free ?? await new Promise(resolve => this.waiters.push(resolve));
    slot.busy = true; return slot;
  }
  release(slot) { const next = this.waiters.shift(); if (next) next(slot); else slot.busy = false; }
  /**
   * Encode into `enc` (which holds the frame's making) the compare of `frame` (a buffer of this.bytes packed bytes) with
   * the last, then submit it. Returns { ready } resolving to { rect: { x, y, width, height } or null, rgb (the box's bytes) }.
   * Two reads: the box's corners (16 bytes), then, if anything changed, just the box's bytes from this capture's own copy.
   */
  async capture(enc, frame) {
    const d = this.device, slot = await this.slot();
    d.queue.writeBuffer(slot.box, 0, Uint32Array.of(this.W, 0, this.H, 0));
    const group = d.createBindGroup({ layout: this.layout, entries: [this.uniform, frame, this.mirror, slot.box, slot.packed].map((buffer, binding) => ({ binding, resource: { buffer } })) });
    const run = (name, count) => { const p = enc.beginComputePass(); p.setPipeline(this.p[name]); p.setBindGroup(0, group); dispatch1D(p, count, 256); p.end(); };
    run('diff', this.W * this.H); run('pack', Math.ceil(this.bytes / 4));
    enc.copyBufferToBuffer(frame, 0, this.mirror, 0, this.size);
    enc.copyBufferToBuffer(slot.box, 0, slot.header, 0, 16);
    d.queue.submit([enc.finish()]);
    this.stats.copiedBytes += 16;
    const ready = this.answer(slot).finally(() => this.release(slot));
    this.pending.add(ready); ready.then(() => this.pending.delete(ready), () => this.pending.delete(ready));
    return { ready };
  }
  async answer(slot) {
    const d = this.device;
    await slot.header.mapAsync(GPUMapMode.READ, 0, 16);
    const [x0, x1, y0, y1] = new Uint32Array(slot.header.getMappedRange(0, 16).slice(0)); slot.header.unmap();
    this.stats.frames++; this.stats.mappedBytes += 16;
    if (x1 <= x0) { this.stats.unchanged++; return { rect: null, rgb: new Uint8Array(0) }; }
    const rect = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }, n = 3 * rect.width * rect.height, len = Math.ceil(n / 4) * 4;
    if (!slot.read || slot.read.size < len) { slot.read?.destroy(); slot.read = d.createBuffer({ size: Math.min(this.size, Math.max(len, 2 ** Math.ceil(Math.log2(len)))), usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }); }
    const enc = d.createCommandEncoder(); enc.copyBufferToBuffer(slot.packed, 0, slot.read, 0, len); d.queue.submit([enc.finish()]);
    await slot.read.mapAsync(GPUMapMode.READ, 0, len);
    try {
      const rgb = new Uint8Array(slot.read.getMappedRange(0, len), 0, n).slice();
      this.stats.copiedBytes += len; this.stats.mappedBytes += len; this.stats.payloadBytes += n;
      return { rect, rgb };
    } finally { slot.read.unmap(); }
  }
  async drain() { await Promise.all(this.pending); }
  destroy() { for (const b of [this.mirror, this.uniform, ...this.slots.flatMap(s => [s.box, s.packed, s.header, s.read])]) b?.destroy(); }
}
