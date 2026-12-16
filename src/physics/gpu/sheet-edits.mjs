// Whole-sheet edits that are no step and no stroke: masking fluid coming off (sheet.mjs liftResist), a tissue press
// (sheet.mjs blot), a damp lifting tool's pull on the pores and the hair dryer (dryer.mjs blow), done on the GPU's own planes. `press` holds n floats for the edit (the share each cell keeps, or the
// tissue's contact) and n more for the blot's relief.
const SOURCE = /* wgsl */ `
struct Edit { n: u32, K: u32, top: u32, hasTooth: u32, strength: f32, share: f32, film: f32, wick: f32, coupled: f32, toothLo: f32, toothSpan: f32, relScale: f32, loose: array<vec4<f32>, 4> }
@group(0) @binding(0) var<uniform> e: Edit;
@group(0) @binding(1) var<storage, read_write> press: array<f32>;
@group(0) @binding(2) var<storage, read_write> W: array<f32>;
@group(0) @binding(3) var<storage, read_write> M: array<u32>;
@group(0) @binding(4) var<storage, read_write> G: array<f32>;
@group(0) @binding(5) var<storage, read_write> D: array<f32>;
@group(0) @binding(6) var<storage, read_write> P: array<f32>;
@group(0) @binding(7) var<storage, read_write> TOP: array<f32>;
@group(0) @binding(8) var<storage, read_write> S: array<f32>;
@group(0) @binding(9) var<storage, read_write> taken: array<f32>;
@group(0) @binding(10) var<storage, read> BPAP: array<vec4<f32>>;
fn kept(v: f32, keep: f32) -> f32 { if (keep == 0.0) { return 0.0; } return v * keep; }
// one pigment a row of the dispatch; the first row also takes the water
@compute @workgroup_size(256)
fn lift(@builtin(global_invocation_id) id: vec3<u32>) {
  let i = id.x; if (i >= e.n) { return; }
  let keep = press[i]; if (keep >= 1.0) { return; }
  if (id.y == 0u) { W[i] = kept(W[i], keep); if (keep == 0.0) { M[i] = 0u; } }
  let q = id.y * e.n + i;
  G[q] = kept(G[q], keep); D[q] = kept(D[q], keep); P[q] = kept(P[q], keep);
  if (e.top != 0u) { TOP[q] = kept(TOP[q], keep); }
}
// a wash dried where it lies (no flow): the water goes and the suspended and pore pigment settle into the deposit
@compute @workgroup_size(256)
fn settle(@builtin(global_invocation_id) id: vec3<u32>) {
  let i = id.x; if (i >= e.n) { return; }
  if (id.y == 0u) { W[i] = 0.0; S[i] = 0.0; M[i] = 0u; }
  let q = id.y * e.n + i;
  D[q] = D[q] + G[q] + P[q]; G[q] = 0.0; P[q] = 0.0;
}
// the lifting tool: the pore pigment of each cell keeps press[i] (one pigment a row of the dispatch)
@compute @workgroup_size(256)
fn pores(@builtin(global_invocation_id) id: vec3<u32>) {
  let i = id.x; if (i >= e.n) { return; }
  let keep = press[i]; if (keep >= 1.0) { return; }
  let q = id.y * e.n + i; P[q] = kept(P[q], keep);
}
@compute @workgroup_size(256)
fn relief(@builtin(global_invocation_id) id: vec3<u32>) {
  let i = id.x; if (i >= e.n) { return; }
  let tooth = select(0.5, e.toothLo + e.toothSpan * BPAP[i].y, e.hasTooth != 0u);
  press[e.n + i] = 0.45 + 0.55 / (1.0 + exp(-1.8 * (BPAP[i].x - tooth) / e.relScale));
}
// what the press took (water, each pigment), then what lay under its wet contact: all pigment, the suspended part, cells
var<workgroup> sums: array<array<f32, 20>, 64>;
@compute @workgroup_size(64)
fn blot(@builtin(workgroup_id) wid: vec3<u32>, @builtin(num_workgroups) groups: vec3<u32>, @builtin(local_invocation_index) li: u32) {
  let group = wid.y * groups.x + wid.x; let i = group * 64u + li;
  for (var c = 0u; c < e.K + 4u; c++) { sums[li][c] = 0.0; }
  if (i < e.n) { pressCell(i, li); }
  workgroupBarrier();
  for (var stride = 32u; stride > 0u; stride /= 2u) {
    if (li < stride) { for (var c = 0u; c < e.K + 4u; c++) { sums[li][c] += sums[li + stride][c]; } }
    workgroupBarrier();
  }
  if (li == 0u && group * 64u < e.n) { for (var c = 0u; c < e.K + 4u; c++) { taken[group * (e.K + 4u) + c] = sums[0][c]; } }
}
// sheet.mjs blot, one cell
fn pressCell(i: u32, li: u32) {
  let contact = min(1.0, press[i]); if (!(contact > 0.0)) { return; }
  if (M[i] == 0u || W[i] < e.film) { return; }
  sums[li][e.K + 3u] = 1.0;
  for (var k = 0u; k < e.K; k++) { let q = k * e.n + i; sums[li][e.K + 1u] += contact * (G[q] + D[q] + P[q]); sums[li][e.K + 2u] += contact * G[q]; }
  let eff = e.strength * contact; if (!(eff > 0.0)) { return; }
  let free = (W[i] - e.film) * min(1.0, eff / e.wick); W[i] -= free; var water = free;
  if (eff > e.coupled) {
    let deep = min(1.0, (eff - e.coupled) / (1.0 - e.coupled)); let proud = press[e.n + i];
    let thin = W[i] * min(1.0, deep * proud); W[i] -= thin; water += thin;
    if (S[i] > 0.0) {
      let pores = min(0.75, deep * 0.65 * proud); let ds = S[i] * pores; S[i] -= ds; water += ds;
      for (var k = 0u; k < e.K; k++) { let q = k * e.n + i; let p = P[q] * pores; if (p > 0.0) { P[q] -= p; sums[li][k + 1u] += p; } }
    }
  }
  sums[li][0] = water;
  for (var k = 0u; k < e.K; k++) {
    let q = k * e.n + i; let g = G[q] * e.share * contact; G[q] -= g;
    let d = D[q] * e.loose[k / 4u][k % 4u] * contact; D[q] -= d; sums[li][k + 1u] += g + d;
  }
  if (W[i] <= 0.0) { W[i] = 0.0; for (var k = 0u; k < e.K; k++) { let q = k * e.n + i; D[q] += G[q]; G[q] = 0.0; } M[i] = 0u; }
}`;

// The hair dryer (dryer.mjs blow): evaporation under the nozzle, then passes that push standing water and the pigment in it
// one cell outward. Each pass works out every cell's change from the sheet before it (dry_delta, into T over the nozzle's
// box and a border of one cell), then applies it (dry_apply), so the order of the cells does not matter.
const DRYER = `
struct Air { x0: i32, y0: i32, x1: i32, y1: i32, w: i32, h: i32, n: u32, K: u32, ax: f32, ay: f32, R: f32, share: f32, evap: f32, pores: f32, film: f32, p: f32 }
@group(0) @binding(0) var<uniform> a: Air;
@group(0) @binding(1) var<storage, read_write> W: array<f32>;
@group(0) @binding(2) var<storage, read_write> S: array<f32>;
@group(0) @binding(3) var<storage, read_write> M: array<u32>;
@group(0) @binding(4) var<storage, read_write> EVER: array<u32>;
@group(0) @binding(5) var<storage, read_write> G: array<f32>;
@group(0) @binding(6) var<storage, read_write> T: array<f32>;
fn dist(x: i32, y: i32) -> f32 { return length(vec2<f32>(f32(x) - a.ax, f32(y) - a.ay)) / a.R; }
@compute @workgroup_size(8, 8)
fn dry_evap(@builtin(global_invocation_id) g: vec3<u32>) {
  let x = a.x0 + i32(g.x); let y = a.y0 + i32(g.y); if (x > a.x1 || y > a.y1) { return; }
  let d = dist(x, y); if (d >= 1.0) { return; }
  let f = (1.0 - d) * (1.0 - d); let i = u32(y * a.w + x);
  if (W[i] > 0.0) { W[i] = max(0.0, W[i] - a.evap * f); }
  if (S[i] > 0.0) { S[i] = max(0.0, S[i] - a.pores * f); }
}
// what cell (x, y) sends: the amount, and its share across (to x + sx) and along (to y + sy); zero when it sends nothing
struct Out { q: f32, px: f32, py: f32, sx: i32, sy: i32 }
fn sends(x: i32, y: i32) -> Out {
  var o = Out(0.0, 0.0, 0.0, 0, 0);
  if (x < a.x0 || y < a.y0 || x > a.x1 || y > a.y1) { return o; }
  let water = W[u32(y * a.w + x)]; if (water <= a.film) { return o; }
  let d = dist(x, y); if (d >= 1.0) { return o; }
  var dx = f32(x) - a.ax; var dy = f32(y) - a.ay; let r = length(vec2<f32>(dx, dy)); if (r < 0.5) { return o; }
  dx /= r; dy /= r;
  let sum = abs(dx) + abs(dy);
  o.q = (water - a.film) * a.share * (1.0 - d); o.px = abs(dx) / sum; o.py = abs(dy) / sum; o.sx = i32(sign(dx)); o.sy = i32(sign(dy));
  if (o.px == 0.0 || x + o.sx < 0 || x + o.sx >= a.w) { o.px = 0.0; }
  if (o.py == 0.0 || y + o.sy < 0 || y + o.sy >= a.h) { o.py = 0.0; }
  return o;
}
@compute @workgroup_size(8, 8)
fn dry_delta(@builtin(global_invocation_id) g: vec3<u32>) {
  let bw = a.x1 - a.x0 + 3; let bh = a.y1 - a.y0 + 3;
  if (i32(g.x) >= bw || i32(g.y) >= bh) { return; }
  let x = a.x0 - 1 + i32(g.x); let y = a.y0 - 1 + i32(g.y); let l = u32(i32(g.y) * bw + i32(g.x)); let cells = u32(bw * bh);
  var dW = 0.0;
  for (var k = 0u; k <= a.K; k++) { T[k * cells + l] = 0.0; }
  if (x < 0 || y < 0 || x >= a.w || y >= a.h) { return; }
  let me = sends(x, y);
  if (me.q > 0.0) {
    let i = u32(y * a.w + x); let water = W[i]; let moved = me.q * (me.px + me.py); dW -= moved;
    for (var k = 0u; k < a.K; k++) { T[(k + 1u) * cells + l] -= G[k * a.n + i] * (me.q * me.px / water) + G[k * a.n + i] * (me.q * me.py / water); }
  }
  // what the four neighbours send here
  for (var j = 0; j < 4; j++) {
    let nx = x + select(select(0, 1, j == 1), -1, j == 0); let ny = y + select(select(0, 1, j == 3), -1, j == 2);
    if (nx < 0 || ny < 0 || nx >= a.w || ny >= a.h) { continue; }
    let o = sends(nx, ny); if (o.q <= 0.0) { continue; }
    var part = 0.0;
    if (j < 2 && nx + o.sx == x && o.px > 0.0) { part = o.px; }
    if (j >= 2 && ny + o.sy == y && o.py > 0.0) { part = o.py; }
    if (part == 0.0) { continue; }
    let src = u32(ny * a.w + nx); let moved = o.q * part; let frac = moved / W[src]; dW += moved;
    for (var k = 0u; k < a.K; k++) { T[(k + 1u) * cells + l] += G[k * a.n + src] * frac; }
  }
  T[l] = dW;
}
@compute @workgroup_size(8, 8)
fn dry_apply(@builtin(global_invocation_id) g: vec3<u32>) {
  let bw = a.x1 - a.x0 + 3; let bh = a.y1 - a.y0 + 3;
  if (i32(g.x) >= bw || i32(g.y) >= bh) { return; }
  let x = a.x0 - 1 + i32(g.x); let y = a.y0 - 1 + i32(g.y); if (x < 0 || y < 0 || x >= a.w || y >= a.h) { return; }
  let l = u32(i32(g.y) * bw + i32(g.x)); let cells = u32(bw * bh); let i = u32(y * a.w + x); let d = T[l];
  if (d != 0.0) { W[i] = max(0.0, W[i] + d); if (d > 0.0) { M[i] = 1u; EVER[i] = 1u; } }
  for (var k = 0u; k < a.K; k++) { let gk = T[(k + 1u) * cells + l]; if (gk != 0.0) { G[k * a.n + i] = max(0.0, G[k * a.n + i] + gk); } }
}`;
const USES = { lift: [0, 1, 2, 3, 4, 5, 6, 7], settle: [0, 2, 3, 4, 5, 6, 8], pores: [0, 1, 6], relief: [0, 1, 10], blot: [0, 1, 2, 3, 4, 5, 6, 8, 9] };
const BYTES = 112;

export class SheetEdits {
  constructor(device) {
    this.device = device;
    const module = device.createShaderModule({ code: SOURCE });
    this.p = Object.fromEntries(Object.keys(USES).map(entryPoint => [entryPoint, device.createComputePipeline({ label: `edit-${entryPoint}`, layout: 'auto', compute: { module, entryPoint } })]));
    this.uniform = device.createBuffer({ size: BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  }
  // `press` n floats, or a function that encodes a pass writing them on the GPU (encoder, pressBuffer) and returns its
  // temporary buffers (Cloud Studies' tissue, blot-mask.mjs); they are freed after the edit's submit as this.temps
  begin(gpu, press, values) {
    const d = this.device, n = gpu.n;
    this.press ??= d.createBuffer({ size: 2 * n * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    const encoder = d.createCommandEncoder();
    if (typeof press === 'function') this.temps = press(encoder, this.press) ?? [];
    else d.queue.writeBuffer(this.press, 0, press);
    const raw = new ArrayBuffer(BYTES), U = new Uint32Array(raw), F = new Float32Array(raw);
    U[0] = n; U[1] = gpu.K; U[2] = values.top ? 1 : 0; U[3] = values.hasTooth ? 1 : 0;
    F.set([values.strength, values.share, values.film, values.wick, values.coupled, values.toothLo, values.toothSpan, values.relScale].map(v => v ?? 0), 4);
    F.set(values.loose ?? [], 12); d.queue.writeBuffer(this.uniform, 0, raw);
    return encoder;
  }
  pass(gpu, encoder, name, x, y = 1) {
    const b = gpu.b, buffers = [this.uniform, this.press, b.W, b.M, b.G, b.D, b.P, b.TOP, b.S, this.taken, b.BPAP];
    const pass = encoder.beginComputePass(); pass.setPipeline(this.p[name]);
    pass.setBindGroup(0, this.device.createBindGroup({ layout: this.p[name].getBindGroupLayout(0), entries: USES[name].map(binding => ({ binding, resource: { buffer: buffers[binding] } })) }));
    pass.dispatchWorkgroups(x, y); pass.end();
  }
  /** Each cell keeps `keep` (0 to 1) of its water and pigment, and of the top dried layer's with `top`. */
  lift(gpu, keep, top) {
    const encoder = this.begin(gpu, keep, { top });
    this.pass(gpu, encoder, 'lift', Math.ceil(gpu.n / 256), gpu.K);
    this.device.queue.submit([encoder.finish()]);
  }
  /** Dry the wet paint where it lies: no water left, the suspended and pore pigment added to the deposit. */
  settle(gpu) {
    const encoder = this.begin(gpu, new Float32Array(0), {});
    this.pass(gpu, encoder, 'settle', Math.ceil(gpu.n / 256), gpu.K);
    this.device.queue.submit([encoder.finish()]);
  }
  /** The lifting tool's pull on the pores: each cell's pore pigment keeps `keep` (n floats, 1 where it does not reach). */
  pores(gpu, keep) {
    const encoder = this.begin(gpu, keep, {});
    this.pass(gpu, encoder, 'pores', Math.ceil(gpu.n / 256), gpu.K);
    this.device.queue.submit([encoder.finish()]);
  }
  /** Blow `dryer` (dryer.mjs) at `at` for `seconds`. */
  blow(gpu, { radius: R, passes }, at, seconds, { EVAP, PORES, PUSH, FILM }) {
    const d = this.device, { w, h, n, K } = gpu;
    const x0 = Math.max(0, Math.floor(at.x - R)), x1 = Math.min(w - 1, Math.ceil(at.x + R)), y0 = Math.max(0, Math.floor(at.y - R)), y1 = Math.min(h - 1, Math.ceil(at.y + R));
    if (x1 < x0 || y1 < y0) return;
    if (!this.air) {
      const module = d.createShaderModule({ code: DRYER });
      this.air = Object.fromEntries(['dry_evap', 'dry_delta', 'dry_apply'].map(entryPoint => [entryPoint, d.createComputePipeline({ label: `edit-${entryPoint}`, layout: 'auto', compute: { module, entryPoint } })]));
      this.airUniform = d.createBuffer({ size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    }
    const bw = x1 - x0 + 3, bh = y1 - y0 + 3, bytes = (K + 1) * bw * bh * 4;
    if (!this.airT || this.airT.size < bytes) { this.airT?.destroy(); this.airT = d.createBuffer({ size: Math.max(16, bytes), usage: GPUBufferUsage.STORAGE }); }
    const raw = new ArrayBuffer(64), I = new Int32Array(raw), U = new Uint32Array(raw), F = new Float32Array(raw);
    I.set([x0, y0, x1, y1, w, h]); U[6] = n; U[7] = K;
    F.set([at.x, at.y, R, Math.min(0.6, PUSH * seconds), EVAP * seconds, PORES * seconds, FILM], 8);
    d.queue.writeBuffer(this.airUniform, 0, raw);
    const b = gpu.b, buffers = [this.airUniform, b.W, b.S, b.M, b.EVER, b.G, this.airT], encoder = d.createCommandEncoder();
    const go = (name, x, y, uses) => {
      const pass = encoder.beginComputePass(); pass.setPipeline(this.air[name]);
      pass.setBindGroup(0, d.createBindGroup({ layout: this.air[name].getBindGroupLayout(0), entries: uses.map(binding => ({ binding, resource: { buffer: buffers[binding] } })) }));
      pass.dispatchWorkgroups(Math.ceil(x / 8), Math.ceil(y / 8)); pass.end();
    };
    go('dry_evap', x1 - x0 + 1, y1 - y0 + 1, [0, 1, 2]);
    for (let p = 0; p < passes; p++) { go('dry_delta', bw, bh, [0, 1, 5, 6]); go('dry_apply', bw, bh, [0, 1, 3, 4, 5, 6]); }
    d.queue.submit([encoder.finish()]);
  }
  /** A tissue press (sheet.mjs blot). Returns [water and each pigment taken, pigment under it, suspended pigment under it, wet cells]. */
  async blot(gpu, contact, values) {
    const d = this.device, { n, K } = gpu, groups = Math.ceil(n / 64), columns = K + 4, bytes = groups * columns * 4, x = Math.min(groups, 65535);
    this.taken ??= d.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    const encoder = this.begin(gpu, contact, values), rb = d.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    this.pass(gpu, encoder, 'relief', Math.ceil(n / 256)); this.pass(gpu, encoder, 'blot', x, Math.ceil(groups / x));
    encoder.copyBufferToBuffer(this.taken, 0, rb, 0, bytes); d.queue.submit([encoder.finish()]);
    for (const b of this.temps ?? []) b.destroy();
    this.temps = null;
    try {
      await rb.mapAsync(GPUMapMode.READ);
      const part = new Float32Array(rb.getMappedRange()), out = new Float64Array(columns);
      for (let g = 0; g < groups; g++) for (let c = 0; c < columns; c++) out[c] += part[g * columns + c];
      return out;
    } finally { rb.destroy(); }
  }
  destroy() { for (const b of [this.uniform, this.press, this.taken, this.airUniform, this.airT]) b?.destroy(); }
}
