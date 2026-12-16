// The sheet's colour on screen, from the GPU sheet's own buffers: Kubelka-Munk glazes of the dried layers over the paper,
// then the top dried layer and the wet paint, the pencil's graphite and the water's sheen, as one compute pass. The result
// sits in a buffer of packed RGBA8 rows, copied straight into a WebGPU canvas (or read back once, to save a picture).
// Dried layers older than the top one are glazed into BASE as they are retired (fold). The layers themselves stay in the
// engine (its archives), where lifts and masking fluid edit them; after such an edit BASE is glazed again from the paper.
const WGSL = /* wgsl */ `
struct C { w: u32, h: u32, n: u32, K: u32, hasTop: u32, pitch: u32, p0: u32, p1: u32, kk: array<vec4<f32>, 16>, ss: array<vec4<f32>, 16> }
@group(0) @binding(0) var<uniform> c: C;
@group(0) @binding(1) var<storage, read> G: array<f32>;
@group(0) @binding(2) var<storage, read> P: array<f32>;
@group(0) @binding(3) var<storage, read> D: array<f32>;
@group(0) @binding(4) var<storage, read> TOP: array<f32>;
@group(0) @binding(5) var<storage, read> W: array<f32>;
@group(0) @binding(6) var<storage, read_write> BASE: array<f32>;
@group(0) @binding(7) var<storage, read> GR: array<f32>;
@group(0) @binding(8) var<storage, read_write> OUT: array<u32>;
@group(0) @binding(9) var<storage, read_write> STACK: array<f32>;
@group(0) @binding(10) var<storage, read_write> OPT: array<f32>;

// reflectance and transmittance of a layer, as km.js rt(); b*b = q(q+2) keeps precision when K/S is small
fn layerRT(Kc: f32, Sc: f32, x: f32) -> vec2<f32> {
  if (Sc < 1e-7) { return vec2<f32>(0.0, exp(-Kc * x)); }
  if (Kc < 1e-7) { let t = Sc * x; return vec2<f32>(t / (1.0 + t), 1.0 / (1.0 + t)); }
  let q = Kc / Sc; let a = 1.0 + q; let b = sqrt(q * (q + 2.0)); let bSx = b * Sc * x;
  if (bSx > 20.0) { return vec2<f32>(a - b, 0.0); }
  let e = exp(bSx); let ei = 1.0 / e; let sh = 0.5 * (e - ei); let ch = 0.5 * (e + ei); let cc = a * sh + b * ch;
  return vec2<f32>(sh / cc, b / cc);
}
fn mass(i: u32, k: u32, top: bool) -> f32 {
  let j = k * c.n + i;
  if (top) { return TOP[j]; }
  return G[j] + D[j] + P[j];
}
fn glaze(R0: vec3<f32>, i: u32, top: bool) -> vec3<f32> {
  var xt = 0.0;
  for (var k = 0u; k < c.K; k++) { xt += mass(i, k, top); }
  if (xt <= 1e-7) { return R0; }
  var Kc = vec3<f32>(0.0); var Sc = vec3<f32>(0.0);
  for (var k = 0u; k < c.K; k++) { let f = mass(i, k, top) / xt; Kc += f * c.kk[k].xyz; Sc += f * c.ss[k].xyz; }
  var R = R0;
  for (var ch = 0u; ch < 3u; ch++) {
    let rt = layerRT(Kc[ch], Sc[ch], xt);
    R[ch] = rt.x + rt.y * rt.y * R[ch] / max(1.0 - rt.x * R[ch], 1e-6);
  }
  return R;
}
fn byte(v: f32) -> u32 { let s = select(0.0, v, v == v); return u32(floor(clamp(s, 0.0, 1.0) * 255.0 + 0.5)); }
@compute @workgroup_size(8, 8)
fn compose(@builtin(global_invocation_id) g: vec3<u32>) {
  if (g.x >= c.w || g.y >= c.h) { return; }
  let i = g.y * c.w + g.x;
  var R = vec3<f32>(BASE[3u * i], BASE[3u * i + 1u], BASE[3u * i + 2u]);
  if (c.hasTop == 1u) { R = glaze(R, i, true); }
  R = glaze(R, i, false);
  let gr = exp(-GR[i] * 0.9); let w = W[i];
  let sheen = select(1.0, 1.0 - min(0.025, w * 0.03), w > 0.02);
  let reflection = min(0.025, max(0.0, w) * 0.06);
  let rgb = R * gr * sheen + vec3<f32>(-reflection, 0.0, reflection);
  OUT[g.y * c.pitch + g.x] = byte(rgb.x) | (byte(rgb.y) << 8u) | (byte(rgb.z) << 16u) | (255u << 24u);
}
// Fold the superseded TOP dried wash directly into BASE reflectance on GPU (replaces CPU glaze(baseR, layer) + upload).
@compute @workgroup_size(8, 8)
fn fold_top(@builtin(global_invocation_id) g: vec3<u32>) {
  if (g.x >= c.w || g.y >= c.h) { return; }
  let i = g.y * c.w + g.x;
  var xt = 0.0;
  for (var k = 0u; k < c.K; k++) { xt += TOP[k * c.n + i]; }
  if (xt <= 1e-7) { return; }
  var Kc = vec3<f32>(0.0); var Sc = vec3<f32>(0.0);
  for (var k = 0u; k < c.K; k++) { let f = TOP[k * c.n + i] / xt; Kc += f * c.kk[k].xyz; Sc += f * c.ss[k].xyz; }
  var R = vec3<f32>(BASE[3u * i], BASE[3u * i + 1u], BASE[3u * i + 2u]);
  for (var ch = 0u; ch < 3u; ch++) {
    let rt = layerRT(Kc[ch], Sc[ch], xt);
    R[ch] = rt.x + rt.y * rt.y * R[ch] / max(1.0 - rt.x * R[ch], 1e-6);
  }
  BASE[3u * i] = R.x; BASE[3u * i + 1u] = R.y; BASE[3u * i + 2u] = R.z;
}
// The paint alone, for a host that lays it over its own ground (Spore Studies' ink): the stack's reflectance from above
// (R), from below (B) and transmittance (T), 3 floats a cell each, planes R, B, T one after the other.
struct Stack { R: vec3<f32>, B: vec3<f32>, T: vec3<f32> }
fn stackAt(i: u32) -> Stack {
  let n3 = 3u * c.n; var s: Stack;
  for (var ch = 0u; ch < 3u; ch++) { s.R[ch] = STACK[3u * i + ch]; s.B[ch] = STACK[n3 + 3u * i + ch]; s.T[ch] = STACK[2u * n3 + 3u * i + ch]; }
  return s;
}
// a layer laid over the stack, as mushrooms.mjs nativeOpticalFields
fn over(s0: Stack, i: u32, top: bool) -> Stack {
  var xt = 0.0;
  for (var k = 0u; k < c.K; k++) { xt += mass(i, k, top); }
  if (xt <= 1e-7) { return s0; }
  var Kc = vec3<f32>(0.0); var Sc = vec3<f32>(0.0);
  for (var k = 0u; k < c.K; k++) { let f = mass(i, k, top) / xt; Kc += f * c.kk[k].xyz; Sc += f * c.ss[k].xyz; }
  var s = s0;
  for (var ch = 0u; ch < 3u; ch++) {
    let rt = layerRT(Kc[ch], Sc[ch], xt); let d = 1.0 - rt.x * s0.R[ch];
    s.R[ch] = rt.x + rt.y * rt.y * s0.R[ch] / d; s.B[ch] = s0.B[ch] + s0.T[ch] * s0.T[ch] * rt.x / d; s.T[ch] = rt.y * s0.T[ch] / d;
  }
  return s;
}
fn put(buf: u32, i: u32, s: Stack) {
  let n3 = 3u * c.n;
  for (var ch = 0u; ch < 3u; ch++) {
    if (buf == 0u) { STACK[3u * i + ch] = s.R[ch]; STACK[n3 + 3u * i + ch] = s.B[ch]; STACK[2u * n3 + 3u * i + ch] = s.T[ch]; }
    else { OPT[3u * i + ch] = s.R[ch]; OPT[n3 + 3u * i + ch] = s.B[ch]; OPT[2u * n3 + 3u * i + ch] = s.T[ch]; }
  }
}
// a retired layer (in TOP's place: the scratch) laid over the stack
@compute @workgroup_size(8, 8)
fn fold_stack(@builtin(global_invocation_id) g: vec3<u32>) {
  if (g.x >= c.w || g.y >= c.h) { return; }
  let i = g.y * c.w + g.x;
  put(0u, i, over(stackAt(i), i, true));
}
// the stack with the top dried layer and the wet paint over it
@compute @workgroup_size(8, 8)
fn optics(@builtin(global_invocation_id) g: vec3<u32>) {
  if (g.x >= c.w || g.y >= c.h) { return; }
  let i = g.y * c.w + g.x;
  var s = stackAt(i);
  if (c.hasTop == 1u) { s = over(s, i, true); }
  put(1u, i, over(s, i, false));
}
`;

export class Composer {
  constructor(device) {
    const d = this.device = device;
    d.pushErrorScope('validation');
    const module = d.createShaderModule({ code: WGSL });
    this.p = Object.fromEntries(['compose', 'fold_top', 'fold_stack', 'optics'].map(entryPoint => [entryPoint, d.createComputePipeline({ layout: 'auto', compute: { module, entryPoint } })]));
    this.ubo = d.createBuffer({ size: 32 + 16 * 16 * 2, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.ubytes = new ArrayBuffer(32 + 16 * 16 * 2); this.uhead = new Uint32Array(this.ubytes, 0, 8);
    this.ready = d.popErrorScope().then(err => { if (err) throw new Error(`compose shader: ${err.message.slice(0, 200)}`); });
  }
  /** The pigments' K and S, for a sheet of K pigments. */
  setPigments(pigments) {
    const F = new Float32Array(this.ubytes, 32), K = pigments.length;
    pigments.forEach((p, k) => { F.set([...p.K, 0], k * 4); F.set([...p.S, 0], 64 + k * 4); });
    this.device.queue.writeBuffer(this.ubo, 32, this.ubytes, 32);
    this.K = K;
  }
  buffer(size) { return this.device.createBuffer({ size: Math.max(16, size), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC }); }
  retireBuffer(b) { this.device.queue.onSubmittedWorkDone().then(() => b.destroy()); }
  /** Room for a w x h sheet: the paper's reflectance (n x 3) under every layer, the pencil's graphite, the frame. */
  size(w, h) {
    this.release(); const n = w * h;
    Object.assign(this, { w, h, n, pitchBytes: Math.ceil((w * 4) / 256) * 256 }); this.pitch = this.pitchBytes / 4;
    this.base = this.buffer(n * 12); this.paper = this.buffer(n * 12); this.gr = this.buffer(n * 4); this.out = this.buffer(this.pitchBytes * h);
  }
  /** Draw from this GpuSheet's buffers. */
  bind(gs) {
    this.gs = gs; const b = gs.b, e = (binding, buffer) => ({ binding, resource: { buffer } });
    this.group = this.device.createBindGroup({ layout: this.p.compose.getBindGroupLayout(0), entries: [
      e(0, this.ubo), e(1, b.G), e(2, b.P), e(3, b.D), e(4, b.TOP), e(5, b.W), e(6, this.base), e(7, this.gr), e(8, this.out)] });
  }
  /** Keep the dried layers' stack too (R, B, T a cell, without the paper), for optics(). */
  keepStack() { if (this.stack) return; this.stack = this.buffer(this.n * 36); this.opt = this.buffer(this.n * 36); this.clearStack(); }
  clearStack(enc = null) {
    const n3 = 3 * this.n, ones = new Float32Array(n3).fill(1);
    if (enc) enc.clearBuffer(this.stack, 0, n3 * 8); else this.device.queue.writeBuffer(this.stack, 0, new Float32Array(2 * n3));
    this.device.queue.writeBuffer(this.stack, n3 * 8, ones);
  }
  /** The paint's R, B and T planes (3n floats each) for the sheet as it is now, in `opt` (keepStack first). */
  optics(enc) {
    this.head(this.gs.hasTop);
    const b = this.gs.b;
    this.pass(enc, 'optics', { 0: this.ubo, 1: b.G, 2: b.P, 3: b.D, 4: b.TOP, 9: this.stack, 10: this.opt }, Math.ceil(this.w / 8), Math.ceil(this.h / 8));
    return this.opt;
  }
  release() { for (const k of ['base', 'paper', 'gr', 'out', 'rb', 'scratch', 'stack', 'opt']) { this[k]?.destroy(); this[k] = null; } }
  /** The paper's reflectance (n x 3), with any layers the engine does not hold glazed in. */
  setBase(baseR) { this.device.queue.writeBuffer(this.base, 0, baseR); this.device.queue.writeBuffer(this.paper, 0, baseR); }
  setGraphite(g, rect = null) {
    if (!rect) { this.device.queue.writeBuffer(this.gr, 0, g); return; }
    const [x, y, w, h] = rect;
    for (let r = y; r < y + h; r++) this.device.queue.writeBuffer(this.gr, (r * this.w + x) * 4, g, r * this.w + x, w);
  }
  head(hasTop, bed = 0) { this.uhead.set([this.w, this.h, this.n, this.K, hasTop ? 1 : 0, this.pitch, bed, 0]); this.device.queue.writeBuffer(this.ubo, 0, this.ubytes, 0, 32); }
  pass(enc, name, entries, x, y = 1) {
    const pass = enc.beginComputePass();
    pass.setPipeline(this.p[name]);
    pass.setBindGroup(0, this.device.createBindGroup({ layout: this.p[name].getBindGroupLayout(0), entries: Object.entries(entries).map(([binding, buffer]) => ({ binding: +binding, resource: { buffer } })) }));
    pass.dispatchWorkgroups(x, y); pass.end();
  }
  // glaze an engine layer ({ buffer, ks }: the planes of the pigments it holds) into `target`, through a K-plane scratch
  fold(enc, { buffer, ks }, target) {
    const bytes = this.n * 4;
    if (!this.scratch || this.scratch.size < this.K * bytes) { this.scratch?.destroy(); this.scratch = this.buffer(this.K * bytes); }
    enc.clearBuffer(this.scratch); ks.forEach((k, q) => enc.copyBufferToBuffer(buffer, q * bytes, this.scratch, k * bytes, bytes));
    this.pass(enc, 'fold_top', { 0: this.ubo, 4: this.scratch, 6: target }, Math.ceil(this.w / 8), Math.ceil(this.h / 8));
    if (this.stack) this.pass(enc, 'fold_stack', { 0: this.ubo, 1: this.gs.b.G, 2: this.gs.b.P, 3: this.gs.b.D, 4: this.scratch, 9: this.stack, 10: this.opt }, Math.ceil(this.w / 8), Math.ceil(this.h / 8));
  }
  /** A dried layer leaves the top (the engine's { buffer, ks }): it is glazed into the base. */
  retire(layer) { const enc = this.device.createCommandEncoder(); this.head(true); this.fold(enc, layer, this.base); this.device.queue.submit([enc.finish()]); }
  /** The base glazed again from the paper: `layers` (the engine's { buffer, ks }, oldest first) after one of them was edited. */
  refold(layers) {
    const enc = this.device.createCommandEncoder(); this.head(true);
    enc.copyBufferToBuffer(this.paper, 0, this.base, 0, this.n * 12);
    if (this.stack) this.clearStack(enc);
    for (const layer of layers) this.fold(enc, layer, this.base);
    this.device.queue.submit([enc.finish()]);
  }
  /** Copies of the base and the graphite, for undo; restore() puts them back. */
  save() {
    const enc = this.device.createCommandEncoder(), copy = (b, size) => { const c = this.device.createBuffer({ size: Math.max(16, size), usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST }); enc.copyBufferToBuffer(b, 0, c, 0, size); return c; };
    const s = { base: copy(this.base, this.n * 12), gr: copy(this.gr, this.n * 4), K: this.K };
    this.device.queue.submit([enc.finish()]);
    s.bytes = this.n * 16; s.destroy = () => { s.base.destroy(); s.gr.destroy(); };
    return s;
  }
  restore(s) {
    const enc = this.device.createCommandEncoder();
    enc.copyBufferToBuffer(s.base, 0, this.base, 0, this.n * 12); enc.copyBufferToBuffer(s.gr, 0, this.gr, 0, this.n * 4);
    this.device.queue.submit([enc.finish()]);
  }
  /** Draw into `ctx` (a configured WebGPU canvas context) when given; otherwise only fill the output buffer. */
  draw(ctx = null) {
    const d = this.device, { w, h } = this;
    this.head(this.gs.hasTop);
    const enc = d.createCommandEncoder(), pass = enc.beginComputePass();
    pass.setPipeline(this.p.compose); pass.setBindGroup(0, this.group); pass.dispatchWorkgroups(Math.ceil(w / 8), Math.ceil(h / 8)); pass.end();
    if (ctx) enc.copyBufferToTexture({ buffer: this.out, bytesPerRow: this.pitchBytes, rowsPerImage: h }, { texture: ctx.getCurrentTexture() }, { width: w, height: h });
    d.queue.submit([enc.finish()]);
  }
  /** The last drawn pixels, top row first (RGBA). Waits for the GPU: for saving a picture and for tests, not for display. */
  async readPixels() {
    const d = this.device, { w, h, pitchBytes } = this, enc = d.createCommandEncoder();
    this.rb ??= d.createBuffer({ size: pitchBytes * h, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    enc.copyBufferToBuffer(this.out, 0, this.rb, 0, pitchBytes * h); d.queue.submit([enc.finish()]);
    await this.rb.mapAsync(GPUMapMode.READ);
    const all = new Uint8Array(this.rb.getMappedRange().slice(0)); this.rb.unmap();
    const out = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) out.set(all.subarray(y * pitchBytes, y * pitchBytes + w * 4), y * w * 4);
    return out;
  }
  destroy() { this.release(); this.ubo.destroy(); }
}
