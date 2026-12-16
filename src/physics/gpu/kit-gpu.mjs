// Edits of one pigment through every plane that holds it (wet G, D, P, the top layer and the dried layers the fix left on
// the GPU), cell by cell, for the pencil and its erasers: the kit's pencil and eraser (kit-graphite.mjs layPencil, rubOut),
// the painter's prep erase and prep fade (pencil-erase.mjs, pencil-stage.mjs), and how wet the paper is where an eraser
// would pass (kit-graphite.mjs wetCells). The kit's record of what lies over its graphite (TRACK: graphite laid, and that
// graphite times the paint under it) stays here too. Nothing of the sheet comes down; sums come back.
const WGSL = /* wgsl */ `
struct U { n: u32, count: u32, off: u32, flag: u32, gmask: u32, smask: u32, K: u32, p0: u32 }
@group(0) @binding(0) var<uniform> u: U;
fn cell(g: vec3<u32>) -> u32 { return g.x + g.y * 65535u * 256u; }

// a plane at DST[off ..] times F per cell; with flag, only where it holds something (> 0)
@group(0) @binding(1) var<storage, read> F: array<f32>;
@group(0) @binding(2) var<storage, read_write> DST: array<f32>;
@compute @workgroup_size(256) fn scale_plane(@builtin(global_invocation_id) g: vec3<u32>) {
  let i = cell(g); if (i >= u.n) { return; }
  let f = F[i]; if (f == 1.0) { return; }
  let q = u.off + i; let a = DST[q];
  if (u.flag == 1u && !(a > 0.0)) { return; }
  DST[q] = a * f;
}`;

const WET = /* wgsl */ `
struct U { n: u32, count: u32, all: u32, p: u32 }
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read> W: array<f32>;
@group(0) @binding(2) var<storage, read> S: array<f32>;
@group(0) @binding(3) var<storage, read> M: array<u32>;
@group(0) @binding(4) var<storage, read> PAPER: array<vec4<f32>>;
@group(0) @binding(5) var<storage, read> CELLS: array<u32>;
@group(0) @binding(6) var<storage, read_write> OUT: array<atomic<u32>>;
// kit-graphite.mjs isWet: the cell's wet mask, surface water, or pores fuller than 2% of the paper's capacity
@compute @workgroup_size(256) fn wet_count(@builtin(global_invocation_id) g: vec3<u32>) {
  let j = g.x + g.y * 65535u * 256u; if (j >= u.count) { return; }
  var i = j; if (u.all == 0u) { i = CELLS[j]; }
  if (M[i] != 0u || W[i] > 0.0 || S[i] > 0.02 * PAPER[i].x) { atomicAdd(&OUT[0], 1u); }
}`;

const TRACKS = /* wgsl */ `
struct U { n: u32, K: u32, gmask: u32, smask: u32 }
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read> T: array<f32>;       // the thickness of every pigment, K planes
@group(0) @binding(2) var<storage, read> V: array<f32>;       // per cell: graphite laid (track) or rub strength (rub)
@group(0) @binding(3) var<storage, read_write> R: array<f32>; // tg, under, keep of graphite, keep of paint (4 planes), then sums
fn sums(i: u32) -> vec3<f32> {
  var paint = 0.0; var gr = 0.0; var soft = 0.0;
  for (var k = 0u; k < u.K; k++) {
    let t = T[k * u.n + i];
    if (((u.gmask >> k) & 1u) != 0u) { gr += t; } else { paint += t; }
    if (((u.smask >> k) & 1u) != 0u && t > 0.0) { soft += t; }
  }
  return vec3<f32>(paint, gr, soft);
}
@group(0) @binding(4) var<storage, read> W: array<f32>;
@group(0) @binding(5) var<storage, read> S: array<f32>;
@group(0) @binding(6) var<storage, read> M: array<u32>;
@group(0) @binding(7) var<storage, read> PAPER: array<vec4<f32>>;
@group(0) @binding(8) var<storage, read_write> COUNTS: array<atomic<u32>>;
// layPencil: the graphite a stroke laid, and that graphite times the paint under it
@compute @workgroup_size(256) fn track(@builtin(global_invocation_id) g: vec3<u32>) {
  let i = g.x + g.y * 65535u * 256u; if (i >= u.n) { return; }
  let dg = V[i]; if (dg == 0.0) { return; }
  atomicAdd(&COUNTS[0], 1u);
  if (M[i] != 0u || W[i] > 0.0 || S[i] > 0.02 * PAPER[i].x) { atomicAdd(&COUNTS[1], 1u); }
  if (dg < 0.0) { return; }
  R[i] += dg; R[u.n + i] += dg * sums(i).x;
}
// rubOut: each rubbed cell's keep of graphite (under the paint laid over it since) and of paint, and the sums lifted
const ERASE_BARE = 0.85; const ERASE_HOLD = 0.05; const ERASE_TRACE = 0.02;
const GROUPS = 256u;
var<workgroup> part: array<vec3<f32>, 256>;
@compute @workgroup_size(256) fn rub(@builtin(local_invocation_index) l: u32, @builtin(workgroup_id) wg: vec3<u32>) {
  var acc = vec3<f32>(0.0);
  for (var i = wg.x * 256u + l; i < u.n; i += GROUPS * 256u) {
    let v = V[i];
    if (!(v > 0.0)) { R[2u * u.n + i] = 1.0; R[3u * u.n + i] = 1.0; continue; }
    let s = sums(i); let tg = R[i];
    var over = s.x; if (tg > 0.0) { over = max(0.0, s.x - R[u.n + i] / tg); }
    let keep = 1.0 - ERASE_BARE * v * ERASE_HOLD / (ERASE_HOLD + over);
    let tr = 1.0 - ERASE_TRACE * v;
    R[i] = tg * keep; R[u.n + i] = R[u.n + i] * keep;
    R[2u * u.n + i] = keep; R[3u * u.n + i] = tr;
    acc += vec3<f32>(s.y, s.y * (1.0 - keep), s.z * (1.0 - tr));
  }
  part[l] = acc; workgroupBarrier();
  for (var st = 128u; st > 0u; st = st >> 1u) { if (l < st) { part[l] = part[l] + part[l + st]; } workgroupBarrier(); }
  if (l == 0u) { let at = 4u * u.n + 3u * wg.x; R[at] = part[0].x; R[at + 1u] = part[0].y; R[at + 2u] = part[0].z; }
}
// what each cell kept of a pigment between two readings of its thickness (before V, now T): the fine sheet's eraser
// follows it (fine-erase.mjs); 1 where there was none or it kept all
@compute @workgroup_size(256) fn ratio(@builtin(global_invocation_id) g: vec3<u32>) {
  let i = g.x + g.y * 65535u * 256u; if (i >= u.n) { return; }
  let b = V[i]; var f = 1.0;
  if (b > 0.0) { let v = clamp(T[i] / b, 0.0, 1.0); if (v < 1.0 - 1e-7) { f = v; } }
  R[i] = f;
}
// the cells a factor F (< 1) lifts that hold pigment k (T at its plane): count and the summed lift, per workgroup
@compute @workgroup_size(256) fn lifted(@builtin(local_invocation_index) l: u32, @builtin(workgroup_id) wg: vec3<u32>) {
  var acc = vec3<f32>(0.0);
  for (var i = wg.x * 256u + l; i < u.n; i += GROUPS * 256u) {
    let f = V[i]; if (f < 1.0 && T[u.gmask * u.n + i] > 0.0) { acc += vec3<f32>(1.0, 1.0 - f, 0.0); }
  }
  part[l] = acc; workgroupBarrier();
  for (var st = 128u; st > 0u; st = st >> 1u) { if (l < st) { part[l] = part[l] + part[l + st]; } workgroupBarrier(); }
  if (l == 0u) { R[3u * wg.x] = part[0].x; R[3u * wg.x + 1u] = part[0].y; }
}`;

const storage = () => GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC;

export class KitGpu {
  constructor(device) {
    const d = this.device = device, mk = (code, entries) => { const module = d.createShaderModule({ code }); return Object.fromEntries(entries.map(e => [e, d.createComputePipeline({ label: 'kit ' + e, layout: 'auto', compute: { module, entryPoint: e } })])); };
    this.p = { ...mk(WGSL, ['scale_plane']), ...mk(WET, ['wet_count']), ...mk(TRACKS, ['track', 'rub', 'lifted', 'ratio']) };
    this.tracks = null;
  }
  run(enc, name, buffers, U, groups) {
    const d = this.device, ub = d.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    d.queue.writeBuffer(ub, 0, new Uint32Array([...U, 0, 0, 0, 0, 0, 0, 0, 0].slice(0, 8)));
    const p = this.p[name], pass = enc.beginComputePass(); pass.setPipeline(p);
    pass.setBindGroup(0, d.createBindGroup({ layout: p.getBindGroupLayout(0), entries: [ub, ...buffers].map((buffer, binding) => ({ binding, resource: { buffer } })) }));
    if (typeof groups === 'number') pass.dispatchWorkgroups(groups); else { const g = Math.ceil(groups.cells / 256); pass.dispatchWorkgroups(Math.min(g, 65535), Math.ceil(g / 65535)); }
    pass.end(); d.queue.onSubmittedWorkDone().then(() => ub.destroy());
  }
  upload(data) { const b = this.device.createBuffer({ size: Math.max(16, data.byteLength), usage: storage() }); if (data.byteLength) this.device.queue.writeBuffer(b, 0, data); return b; }
  async read(buffer, offset, bytes) {
    const d = this.device, rb = d.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }), enc = d.createCommandEncoder();
    enc.copyBufferToBuffer(buffer, offset, rb, 0, bytes); d.queue.submit([enc.finish()]);
    await rb.mapAsync(GPUMapMode.READ); const v = rb.getMappedRange().slice(0); rb.destroy(); return v;
  }
  /** Every plane of the pigments `ks` of engine `e`'s sheet that a call names, times `factor` (a buffer of n floats). */
  scale(e, ks, factor, { ids = [], top = false, wet = true, positive = false }) {
    const g = e.gpu, { n, b } = g, enc = this.device.createCommandEncoder();
    const plane = (buffer, off) => this.run(enc, 'scale_plane', [factor, buffer], [n, 0, off, positive ? 1 : 0], { cells: n });
    for (const k of ks) {
      if (wet) for (const buffer of [b.G, b.D, b.P]) plane(buffer, k * n);
      if (top && g.hasTop) plane(b.TOP, k * n);
      for (const id of ids) { const item = g.archives.get(id); if (!item) throw new Error(`no GPU layer ${id}`); const q = item.ks.indexOf(k); if (q >= 0) plane(item.buffer, q * n); }
    }
    g.flushStrokes(); this.device.queue.submit([enc.finish()]);
  }
  /** kit-graphite.mjs wetCells: how many of `cells` (all with null) hold water. */
  async wetCount(e, cells) {
    const g = e.gpu, { n, b } = g, count = cells ? cells.length : n, CELLS = this.upload(cells ?? new Uint32Array(0)), OUT = this.upload(new Uint32Array(4)), enc = this.device.createCommandEncoder();
    g.flushStrokes();
    if (count) this.run(enc, 'wet_count', [b.W, b.S, b.M, b.PAPER, CELLS, OUT], [n, count, cells ? 0 : 1], { cells: count });
    this.device.queue.submit([enc.finish()]);
    const v = new Uint32Array(await this.read(OUT, 0, 4)); CELLS.destroy(); OUT.destroy(); return v[0];
  }
  trackBuffer(n) { return (this.tracks ??= this.upload(new Float32Array(4 * n + 3 * 256))); }
  /** layPencil's record: graphite `dg` (n floats) laid now over the paint in thickness `T` (K planes). */
  async track(e, T, V, gmask, out) {
    const { n, K, b } = e.gpu, enc = this.device.createCommandEncoder(), counts = this.upload(new Uint32Array(2));
    this.run(enc, 'track', [T, V, this.trackBuffer(n), b.W, b.S, b.M, b.PAPER, counts], [n, K, gmask, 0], { cells: n });
    this.device.queue.submit([enc.finish()]); V.destroy();
    try { out.set(new Uint32Array(await this.read(counts, 0, 8))); } finally { counts.destroy(); }
  }
  /** rubOut at rub strengths `v` (n floats): per cell keeps into the track buffer; returns [graphite before, lifted, paint lifted]. */
  async rub(e, T, v, gmask, smask) {
    const { n, K } = e.gpu, V = this.upload(v), R = this.trackBuffer(n), enc = this.device.createCommandEncoder();
    this.run(enc, 'rub', [T, V, R], [n, K, gmask, smask], 256);
    this.device.queue.submit([enc.finish()]);
    const part = new Float32Array(await this.read(R, 16 * n, 3 * 256 * 4)); V.destroy();
    const sum = [0, 0, 0]; for (let q = 0; q < 256; q++) for (let c = 0; c < 3; c++) sum[c] += part[3 * q + c];
    return sum;
  }
  /** The keep planes rub() left: graphite's and paint's, as buffers the caller scales with (views into the track buffer). */
  keeps(e) {
    const { n } = e.gpu, R = this.trackBuffer(n), d = this.device, out = [0, 1].map(() => d.createBuffer({ size: n * 4, usage: storage() })), enc = d.createCommandEncoder();
    out.forEach((buffer, j) => enc.copyBufferToBuffer(R, (2 + j) * n * 4, buffer, 0, n * 4)); d.queue.submit([enc.finish()]);
    return out;
  }
  /** The cells factor F (< 1) lifts that hold pigment c of thickness T: { cells, lift } (lift summed over them). */
  async lifted(e, T, c, F) {
    const { n, K } = e.gpu, R = this.upload(new Float32Array(3 * 256)), enc = this.device.createCommandEncoder();
    this.run(enc, 'lifted', [T, F, R], [n, K, c, 0], 256); this.device.queue.submit([enc.finish()]);
    const part = new Float32Array(await this.read(R, 0, 3 * 256 * 4)); R.destroy();
    let cells = 0, lift = 0; for (let q = 0; q < 256; q++) { cells += part[3 * q]; lift += part[3 * q + 1]; }
    return { cells, lift };
  }
  /** The share of pigment each cell kept between thickness planes `before` and `now`, as a new buffer of n floats. */
  ratio(e, now, before) {
    const { n } = e.gpu, F = this.device.createBuffer({ size: n * 4, usage: storage() }), enc = this.device.createCommandEncoder();
    this.run(enc, 'ratio', [now, before, F], [n, 0, 0, 0], { cells: n }); this.device.queue.submit([enc.finish()]);
    return F;
  }
  destroy() { this.tracks?.destroy(); }
}
