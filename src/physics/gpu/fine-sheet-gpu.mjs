// The pens' fine sheet (planner/drawing/ink-res.mjs, --inkres N) on the GPU, beside the painting's GpuSheet `main`: its
// water, its pigment (G, P, D, and LSUM, the sum of its dried layers) for K channels, which carry the painting's channels
// `chans`. The pen kernel (pen-gpu.mjs) draws on it as on a sheet: `b` has the buffers it binds. The fine sheet has no
// water flow. Kernels: wet (the painting's water copied up), carry (new fine ink averaged down into the painting's G or
// D, as ink-res.mjs carryImpl does), settle (dried and fixed), deposit (a drawn vector's cells, the larger value kept),
// erase (each coarse cell's pencil scaled), render (Kubelka-Munk over white, 8-bit RGB: the fine ink, or what has been
// carried down). Reads and writes of whole fields are for checkpoints only.
import { dispatch1D } from './dispatch-1d.mjs';

const HEAD = /* wgsl */ `
struct U { W2: u32, H2: u32, N: u32, WH: u32, HH: u32, n: u32, nL: u32, K: u32,
  mainN: u32, kk: u32, count: u32, mode: u32, ch: vec4<u32>, kp: array<vec4<f32>, 4>, sp: array<vec4<f32>, 4> }
@group(0) @binding(0) var<uniform> u: U;
fn at(g: vec3<u32>, nw: vec3<u32>) -> u32 { return g.x + g.y * nw.x * 256u; }`;

const KERNELS = {
  // the painting's water on the fine sheet, before a pen call: pores hold the same share of their capacity
  wet: { bind: ['mW', 'mS', 'mM', 'mEVER', 'mPAPER', 'W', 'S', 'M', 'EVER', 'CAP'], code: `
@group(0) @binding(1) var<storage, read> mW: array<f32>;
@group(0) @binding(2) var<storage, read> mS: array<f32>;
@group(0) @binding(3) var<storage, read> mM: array<u32>;
@group(0) @binding(4) var<storage, read> mEVER: array<u32>;
@group(0) @binding(5) var<storage, read> mPAPER: array<f32>;
@group(0) @binding(6) var<storage, read_write> W: array<f32>;
@group(0) @binding(7) var<storage, read_write> S: array<f32>;
@group(0) @binding(8) var<storage, read_write> M: array<u32>;
@group(0) @binding(9) var<storage, read_write> EVER: array<u32>;
@group(0) @binding(10) var<storage, read> CAP: array<f32>;
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) g: vec3<u32>, @builtin(num_workgroups) nw: vec3<u32>) {
  let j = at(g, nw); if (j >= u.n) { return; }
  let x = j % u.WH; let y = j / u.WH; let i = (y / u.N) * u.W2 + x / u.N;
  M[j] = mM[i]; EVER[j] = mEVER[i]; W[j] = mW[i];
  let cm = mPAPER[4u * i]; let ms = mS[i];
  if (cm > 0.0 && ms != 0.0) { S[j] = ms * CAP[j] / cm; } else { S[j] = 0.0; }
}` },
  // the new fine ink of each coarse cell (what changed by 1e-6 or more since it was last carried), averaged, into the
  // painting's G where its water stands, else its D; never below zero. INKLO keeps what was carried.
  carry: { bind: ['LSUM', 'G', 'D', 'P', 'SEEN', 'INKLO', 'mM', 'mG', 'mD'], code: `
@group(0) @binding(1) var<storage, read> LSUM: array<f32>;
@group(0) @binding(2) var<storage, read> G: array<f32>;
@group(0) @binding(3) var<storage, read> D: array<f32>;
@group(0) @binding(4) var<storage, read> P: array<f32>;
@group(0) @binding(5) var<storage, read_write> SEEN: array<f32>;
@group(0) @binding(6) var<storage, read_write> INKLO: array<f32>;
@group(0) @binding(7) var<storage, read> mM: array<u32>;
@group(0) @binding(8) var<storage, read_write> mG: array<f32>;
@group(0) @binding(9) var<storage, read_write> mD: array<f32>;
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) g: vec3<u32>, @builtin(num_workgroups) nw: vec3<u32>) {
  let i = at(g, nw); if (i >= u.nL) { return; }
  let xl = i % u.W2; let yl = i / u.W2;
  for (var k = 0u; k < u.K; k++) {
    var add = 0.0;
    for (var dy = 0u; dy < u.N; dy++) {
      for (var dx = 0u; dx < u.N; dx++) {
        let j = k * u.n + (yl * u.N + dy) * u.WH + xl * u.N + dx;
        let t = LSUM[j] + (G[j] + D[j] + P[j]); let d = t - SEEN[j];
        if (d >= 1e-6 || d <= -1e-6) { add += d; SEEN[j] = t; }
      }
    }
    if (add == 0.0) { continue; }
    let a = add / f32(u.N * u.N); let p = u.ch[k] * u.mainN + i;
    var applied = 0.0;
    if (mM[i] != 0u) { let prev = mG[p]; let next = max(0.0, prev + a); mG[p] = next; applied = next - prev; }
    else { let prev = mD[p]; let next = max(0.0, prev + a); mD[p] = next; applied = next - prev; }
    INKLO[k * u.nL + i] += applied;
  }
}` },
  // dried: water gone, the wet and suspended ink settled, and that fixed into the dried layers
  settle: { bind: ['G', 'P', 'D', 'LSUM', 'W', 'S', 'M', 'EVER'], code: `
@group(0) @binding(1) var<storage, read_write> G: array<f32>;
@group(0) @binding(2) var<storage, read_write> P: array<f32>;
@group(0) @binding(3) var<storage, read_write> D: array<f32>;
@group(0) @binding(4) var<storage, read_write> LSUM: array<f32>;
@group(0) @binding(5) var<storage, read_write> W: array<f32>;
@group(0) @binding(6) var<storage, read_write> S: array<f32>;
@group(0) @binding(7) var<storage, read_write> M: array<u32>;
@group(0) @binding(8) var<storage, read_write> EVER: array<u32>;
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) g: vec3<u32>, @builtin(num_workgroups) nw: vec3<u32>) {
  let j = at(g, nw); if (j >= u.n) { return; }
  for (var k = 0u; k < u.K; k++) {
    let q = k * u.n + j; var d = D[q];
    if (G[q] != 0.0) { d += G[q]; G[q] = 0.0; }
    if (P[q] != 0.0) { d += P[q]; P[q] = 0.0; }
    if (d != 0.0) { LSUM[q] += d; D[q] = 0.0; }
  }
  W[j] = 0.0; S[j] = 0.0; M[j] = 0u; EVER[j] = 0u;
}` },
  // a drawn vector's cells on channel kk: the larger of what is there and what it lays (mode 1: added, a pencil line)
  deposit: { bind: ['D', 'CELLS', 'VALS'], code: `
@group(0) @binding(1) var<storage, read_write> D: array<f32>;
@group(0) @binding(2) var<storage, read> CELLS: array<u32>;
@group(0) @binding(3) var<storage, read> VALS: array<f32>;
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) g: vec3<u32>, @builtin(num_workgroups) nw: vec3<u32>) {
  let q = at(g, nw); if (q >= u.count) { return; }
  let p = u.kk * u.n + CELLS[q]; if (u.mode == 1u) { D[p] += VALS[q]; } else { D[p] = max(D[p], VALS[q]); }
}` },
  // dried under a nib, in rect (count = x0 | y0 << 16, kk = width | height << 16): water gone, its ink settled, not fixed
  dryRect: { bind: ['G', 'P', 'D', 'W', 'S', 'M'], code: `
@group(0) @binding(1) var<storage, read_write> G: array<f32>;
@group(0) @binding(2) var<storage, read_write> P: array<f32>;
@group(0) @binding(3) var<storage, read_write> D: array<f32>;
@group(0) @binding(4) var<storage, read_write> W: array<f32>;
@group(0) @binding(5) var<storage, read_write> S: array<f32>;
@group(0) @binding(6) var<storage, read_write> M: array<u32>;
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) g: vec3<u32>, @builtin(num_workgroups) nw: vec3<u32>) {
  let t = at(g, nw); let rw = u.kk & 0xffffu; let rh = u.kk >> 16u; if (t >= rw * rh) { return; }
  let j = ((u.count >> 16u) + t / rw) * u.WH + (u.count & 0xffffu) + t % rw;
  W[j] = 0.0; S[j] = 0.0; M[j] = 0u;
  for (var k = 0u; k < u.K; k++) { let q = k * u.n + j; D[q] += G[q] + P[q]; G[q] = 0.0; P[q] = 0.0; }
}` },
  // the eraser: channel kk of each coarse cell scaled by its factor (1: untouched)
  erase: { bind: ['FACT', 'G', 'P', 'D', 'LSUM', 'SEEN', 'INKLO'], code: `
@group(0) @binding(1) var<storage, read> FACT: array<f32>;
@group(0) @binding(2) var<storage, read_write> G: array<f32>;
@group(0) @binding(3) var<storage, read_write> P: array<f32>;
@group(0) @binding(4) var<storage, read_write> D: array<f32>;
@group(0) @binding(5) var<storage, read_write> LSUM: array<f32>;
@group(0) @binding(6) var<storage, read_write> SEEN: array<f32>;
@group(0) @binding(7) var<storage, read_write> INKLO: array<f32>;
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) g: vec3<u32>, @builtin(num_workgroups) nw: vec3<u32>) {
  let j = at(g, nw); if (j >= u.n) { return; }
  let x = j % u.WH; let y = j / u.WH; let i = (y / u.N) * u.W2 + x / u.N; let f = FACT[i];
  if (f >= 1.0) { return; }
  let q = u.kk * u.n + j;
  G[q] *= f; P[q] *= f; D[q] *= f; LSUM[q] *= f; SEEN[q] *= f;
  if (x % u.N == 0u && y % u.N == 0u) { INKLO[u.kk * u.nL + i] *= f; }
}` },
  // 8-bit RGB of K channels over white (km.mjs renderLayers, one layer): mode 0 the fine totals (A + B + C + E, planes
  // of u.n), mode 1 plane A alone (planes of u.count cells: what was carried down, per coarse cell), mode 2 the fine
  // total of channel kk alone.
  // A thread writes four pixels, three words.
  render: { bind: ['A', 'B', 'C', 'E', 'OUT'], code: `
@group(0) @binding(1) var<storage, read> A: array<f32>;
@group(0) @binding(2) var<storage, read> B: array<f32>;
@group(0) @binding(3) var<storage, read> C: array<f32>;
@group(0) @binding(4) var<storage, read> E: array<f32>;
@group(0) @binding(5) var<storage, read_write> OUT: array<u32>;
fn rt(Kc: f32, Sc: f32, x: f32) -> vec2<f32> {
  if (x <= 1e-9) { return vec2<f32>(0.0, 1.0); }
  if (Sc < 1e-7) { return vec2<f32>(0.0, exp(-Kc * x)); }
  if (Kc < 1e-7) { let t = Sc * x; return vec2<f32>(t / (1.0 + t), 1.0 / (1.0 + t)); }
  let a = 1.0 + Kc / Sc; let b = sqrt(a * a - 1.0); let bSx = b * Sc * x;
  if (bSx > 20.0) { return vec2<f32>(a - b, 0.0); }
  let sh = sinh(bSx); let ch = cosh(bSx); let c = a * sh + b * ch;
  return vec2<f32>(sh / c, b / c);
}
fn total(k: u32, i: u32) -> f32 {
  if (u.mode == 1u) { return A[k * u.count + i]; }
  let q = k * u.n + i; return A[q] + (B[q] + C[q] + E[q]);
}
fn pixel(i: u32) -> vec3<u32> {
  var R = vec3<f32>(1.0, 1.0, 1.0);
  let k0 = select(0u, u.kk, u.mode == 2u); let k1 = select(u.K, u.kk + 1u, u.mode == 2u);
  var x0 = 0.0; for (var k = k0; k < k1; k++) { x0 += total(k, i); }
  if (x0 > 1e-7) {
    var Kc = vec3<f32>(0.0); var Sc = vec3<f32>(0.0);
    for (var k = k0; k < k1; k++) { let f = total(k, i) / x0; Kc += f * u.kp[k].xyz; Sc += f * u.sp[k].xyz; }
    for (var c = 0u; c < 3u; c++) { let r = rt(Kc[c], Sc[c], x0); R[c] = r.x + r.y * r.y * R[c] / (1.0 - r.x * R[c]); }
  }
  return vec3<u32>(clamp(round(R * 255.0), vec3<f32>(0.0), vec3<f32>(255.0)));
}
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) g: vec3<u32>, @builtin(num_workgroups) nw: vec3<u32>) {
  let t = at(g, nw); let m = select(u.n, u.count, u.mode == 1u);
  if (4u * t >= m) { return; }
  var by: array<u32, 12>;
  for (var p = 0u; p < 4u; p++) { var v = vec3<u32>(0u); if (4u * t + p < m) { v = pixel(4u * t + p); } by[3u * p] = v.x; by[3u * p + 1u] = v.y; by[3u * p + 2u] = v.z; }
  for (var w = 0u; w < 3u; w++) { OUT[3u * t + w] = by[4u * w] | (by[4u * w + 1u] << 8u) | (by[4u * w + 2u] << 16u) | (by[4u * w + 3u] << 24u); }
}` },
};

/** The fields a checkpoint carries, with their element type and planes. */
export const FINE_FIELDS = { W: ['f', 1], S: ['f', 1], M: ['u', 1], EVER: ['u', 1], G: ['f', 'K'], P: ['f', 'K'], D: ['f', 'K'], LSUM: ['f', 'K'], SEEN: ['f', 'K'], INKLO: ['f', 'KL'] };

export class FineSheetGpu {
  /**
   * `main` the painting's GpuSheet (stepfull.mjs); the fine sheet is N times its width and height; `chans` the painting's
   * channel of each of its K channels; `pigments` their K and S; `capacity` the fine paper's.
   */
  constructor(device, main, { N, chans, pigments, capacity }) {
    const W2 = main.w, H2 = main.h, WH = W2 * N, HH = H2 * N, n = WH * HH, nL = W2 * H2, K = chans.length;
    Object.assign(this, { device, main, N, W2, H2, w: WH, h: HH, n, nL, K, chans, pigments });
    const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC;
    const mk = bytes => device.createBuffer({ size: Math.max(16, bytes), usage });
    const b = this.b = {};
    for (const k of ['W', 'M', 'EVER', 'RESIST', 'CAP']) b[k] = mk(4 * n);
    b.S = mk(4 * n);
    for (const k of ['G', 'P', 'D', 'LSUM', 'SEEN']) b[k] = mk(4 * n * K);
    b.INKLO = mk(4 * nL * K);
    device.queue.writeBuffer(b.CAP, 0, capacity);
    this.uniform = device.createBuffer({ size: 192, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.pipes = {};
    for (const [name, { code }] of Object.entries(KERNELS)) this.pipes[name] = device.createComputePipeline({ label: `fine-${name}`, layout: 'auto', compute: { module: device.createShaderModule({ code: HEAD + code }), entryPoint: 'main' } });
  }
  setUniform({ kk = 0, count = 0, mode = 0 } = {}) {
    const raw = new ArrayBuffer(192), U = new Uint32Array(raw), F = new Float32Array(raw);
    U.set([this.W2, this.H2, this.N, this.w, this.h, this.n, this.nL, this.K, this.main.n, kk, count, mode]);
    U.set(this.chans, 12);
    this.pigments.forEach((p, k) => { F.set(p.K, 16 + 4 * k); F.set(p.S, 32 + 4 * k); });
    this.device.queue.writeBuffer(this.uniform, 0, raw);
  }
  buffer(name) {
    const m = this.main.b, f = this.b;
    return { mW: m.W, mS: m.S, mM: m.M, mEVER: m.EVER, mPAPER: m.PAPER, mG: m.G, mD: m.D }[name] ?? f[name] ?? this.extra[name];
  }
  /** One kernel over `count` threads, in its own submit. */
  dispatch(name, count, extra = {}, u = {}) {
    this.extra = extra; this.setUniform(u);
    const d = this.device, pipe = this.pipes[name];
    const entries = [{ binding: 0, resource: { buffer: this.uniform } }, ...KERNELS[name].bind.map((key, i) => ({ binding: i + 1, resource: { buffer: this.buffer(key) } }))];
    const enc = d.createCommandEncoder(), pass = enc.beginComputePass();
    pass.setPipeline(pipe); pass.setBindGroup(0, d.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries }));
    dispatch1D(pass, count, 256); pass.end();
    this.extra = {};
    return enc;
  }
  wet() { this.main.flushStrokes(); this.device.queue.submit([this.dispatch('wet', this.n).finish()]); }
  /** Carries the new ink down into the painting, inside `rect` of it (the cells the pens touched since the last carry). */
  carry(rect) {
    const m = this.main;
    if (m.lv) m.lv.light = false;
    if (m.ef) { m.ef.stale = true; m.ef.batch = 1; }
    m.flushStrokes();
    const enc = this.dispatch('carry', this.nL);
    if (rect) { this.device.queue.writeBuffer(m.b.RC, 0, new Uint32Array(rect)); m.rectPass(enc, 'mark_rect', rect); }
    this.device.queue.submit([enc.finish()]);
    if (rect) m.bumpFor(rect);
  }
  settle() { this.device.queue.submit([this.dispatch('settle', this.n).finish()]); }
  dryRect([x0, y0, rw, rh]) { this.device.queue.submit([this.dispatch('dryRect', rw * rh, {}, { count: x0 | (y0 << 16), kk: rw | (rh << 16) }).finish()]); }
  deposit(kk, cells, values, add = false) {
    if (!cells.length) return;
    const d = this.device, usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST;
    const CELLS = d.createBuffer({ size: cells.byteLength, usage }), VALS = d.createBuffer({ size: values.byteLength, usage });
    d.queue.writeBuffer(CELLS, 0, cells); d.queue.writeBuffer(VALS, 0, values);
    d.queue.submit([this.dispatch('deposit', cells.length, { CELLS, VALS }, { kk, count: cells.length, mode: add ? 1 : 0 }).finish()]);
    CELLS.destroy(); VALS.destroy();
  }
  erase(kk, factors) {
    const d = this.device, given = !ArrayBuffer.isView(factors), FACT = given ? factors : d.createBuffer({ size: factors.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    if (!given) d.queue.writeBuffer(FACT, 0, factors);
    d.queue.submit([this.dispatch('erase', this.n, { FACT }, { kk }).finish()]);
    FACT.destroy();
  }
  /** 8-bit RGB over white, packed, into a buffer kept on the GPU: `which` 'fine' the fine ink, 'ink' its channel 0 alone,
   *  'carried' what has been carried down (the painting's grid). The buffer is reused by the next render of that kind. */
  renderInto(which) {
    const fine = which !== 'carried', m = fine ? this.n : this.nL, bytes = Math.ceil(3 * m / 12) * 12, d = this.device;
    const key = fine ? 'renderFine' : 'renderCarried';
    this[key] ??= d.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    const OUT = this[key], src = fine ? { A: this.b.LSUM, B: this.b.G, C: this.b.D, E: this.b.P } : { A: this.b.INKLO, B: this.b.INKLO, C: this.b.INKLO, E: this.b.INKLO };
    d.queue.submit([this.dispatch('render', Math.ceil(m / 4), { ...src, OUT }, { mode: which === 'fine' ? 0 : which === 'ink' ? 2 : 1, count: fine ? 0 : this.nL, kk: 0 }).finish()]);
    return OUT;
  }
  /** renderInto, brought down: the fine ink alone, for the run's ink picture. */
  async render(which) {
    const m = which !== 'carried' ? this.n : this.nL, OUT = this.renderInto(which), d = this.device;
    const rb = d.createBuffer({ size: OUT.size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const enc = d.createCommandEncoder(); enc.copyBufferToBuffer(OUT, 0, rb, 0, OUT.size); d.queue.submit([enc.finish()]);
    await rb.mapAsync(GPUMapMode.READ);
    const out = new Uint8Array(rb.getMappedRange().slice(0, 3 * m)); rb.destroy();
    return out;
  }
  /** Floats or words [offset, offset + count) of field `name` (FINE_FIELDS): for a checkpoint. */
  async read(name, offset, count) {
    const d = this.device, rb = d.createBuffer({ size: 4 * count, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const enc = d.createCommandEncoder(); enc.copyBufferToBuffer(this.b[name], 4 * offset, rb, 0, 4 * count); d.queue.submit([enc.finish()]);
    await rb.mapAsync(GPUMapMode.READ);
    const raw = rb.getMappedRange().slice(0); rb.destroy();
    return FINE_FIELDS[name][0] === 'u' ? new Uint32Array(raw) : new Float32Array(raw);
  }
  write(name, offset, data) { this.device.queue.writeBuffer(this.b[name], 4 * offset, data); }
  destroy() { for (const b of Object.values(this.b)) b.destroy(); this.uniform.destroy(); this.renderFine?.destroy(); this.renderCarried?.destroy(); }
}
