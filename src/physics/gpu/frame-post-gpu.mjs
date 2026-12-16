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
