// The finish (finish-gpu.mjs: the sheet at N times its resolution, the paper's grain under the paint) of the engine's own
// sheet, on the engine's device: every dried layer from the fix's archives (or, for a layer the host wrote, its planes),
// the top dried layer and the wet paint, each pigment spread inside its own bounding box as the CPU reference does. The
// boxes are found on the GPU; the picture comes back once.
import { renderSubgridLayersGpu } from './finish-gpu.mjs';
import { finishReliefAndGrainGpu } from './paper-gpu.mjs';

const WGSL = /* wgsl */ `
struct U { w: u32, h: u32, n: u32, k: u32, slot: u32, off: u32, p0: u32, p1: u32 }
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read> A: array<f32>;
@group(0) @binding(2) var<storage, read> B: array<f32>;
@group(0) @binding(3) var<storage, read> C: array<f32>;
@group(0) @binding(4) var<storage, read_write> DST: array<u32>;
@group(0) @binding(5) var<storage, read_write> BOX: array<atomic<u32>>;
fn cell(g: vec3<u32>) -> u32 { return g.x + g.y * 65535u * 256u; }
// G + D + P of pigment k into slot s
@compute @workgroup_size(256) fn wet_plane(@builtin(global_invocation_id) g: vec3<u32>) {
  let i = cell(g); if (i >= u.n) { return; }
  let a = u.k * u.n + i;
  DST[u.slot * u.n + i] = bitcast<u32>(A[a] + B[a] + C[a]);
}
// DST[slot] += the plane at A[off ..]
@compute @workgroup_size(256) fn add_plane(@builtin(global_invocation_id) g: vec3<u32>) {
  let i = cell(g); if (i >= u.n) { return; }
  DST[u.slot * u.n + i] = bitcast<u32>(bitcast<f32>(DST[u.slot * u.n + i]) + A[u.off + i]);
}
// DST[slot] += G + D + P of pigment k, the three summed first (u.off is 0: it hides their sum, or the compiler reorders it)
@compute @workgroup_size(256) fn add_wet(@builtin(global_invocation_id) g: vec3<u32>) {
  let i = cell(g); if (i >= u.n) { return; }
  let a = u.k * u.n + i; let wet = bitcast<f32>(bitcast<u32>(A[a] + B[a] + C[a]) ^ u.off);
  DST[u.slot * u.n + i] = bitcast<u32>(bitcast<f32>(DST[u.slot * u.n + i]) + wet);
}
// A passage's delivery (execution-delivery.mjs washDelivery) from the thickness planes now (A, u.slot of them) and, when
// u.off is 1, at its start (C); B the region over the plan grid (u.k sheet cells a side, u.p0 plan cells a row). Each of
// GROUPS workgroups strides over the sheet and writes 3 C + 3 sums: added per channel (whole sheet), inside the region,
// before inside the region, then the region's cells, those holding pigment, those that gained.
const GROUPS = 256u;
var<workgroup> part: array<f32, 256>;
fn reduce(l: u32, v: f32, at: u32) {
  part[l] = v; workgroupBarrier();
  for (var s = 128u; s > 0u; s = s >> 1u) { if (l < s) { part[l] = part[l] + part[l + s]; } workgroupBarrier(); }
  if (l == 0u) { DST[at] = bitcast<u32>(part[0]); }
  workgroupBarrier();
}
@compute @workgroup_size(256) fn delivery(@builtin(local_invocation_index) l: u32, @builtin(workgroup_id) wg: vec3<u32>) {
  let NC = u.slot; let width = 3u * NC + 3u; let base = wg.x * width;
  for (var c = 0u; c < NC; c++) {
    var added = 0.0; var inside = 0.0; var prior = 0.0;
    for (var i = wg.x * 256u + l; i < u.n; i += GROUPS * 256u) {
      let now = A[c * u.n + i]; var old = 0.0; if (u.off == 1u) { old = C_(c * u.n + i); }
      added += now - old;
      if (B[((i / u.w) / u.k) * u.p0 + (i % u.w) / u.k] > 0.0) { inside += now - old; prior += old; }
    }
    reduce(l, added, base + c); reduce(l, inside, base + NC + c); reduce(l, prior, base + 2u * NC + c);
  }
  var cells = 0.0; var covered = 0.0; var increased = 0.0;
  for (var i = wg.x * 256u + l; i < u.n; i += GROUPS * 256u) {
    if (!(B[((i / u.w) / u.k) * u.p0 + (i % u.w) / u.k] > 0.0)) { continue; }
    var now = 0.0; var old = 0.0;
    for (var c = 0u; c < NC; c++) { now += A[c * u.n + i]; if (u.off == 1u) { old += C_(c * u.n + i); } }
    cells += 1.0; if (now > 0.0) { covered += 1.0; } if (now > old) { increased += 1.0; }
  }
  reduce(l, cells, base + 3u * NC); reduce(l, covered, base + 3u * NC + 1u); reduce(l, increased, base + 3u * NC + 2u);
}
// The former host folded GROUPS float32 partials into a JS number sequentially. Keep the
// producer and that exact order; perform each signed binary64 addition using integer words.
struct DeliverySum { m: vec2u, ex: i32, sign: u32 }
fn shr_jam(v: vec2u, n: u32) -> vec2u {
  if (n == 0u) { return v; }
  if (n < 32u) { return vec2u((v.x >> n) | (v.y << (32u - n)) | select(0u, 1u, (v.x << (32u - n)) != 0u), v.y >> n); }
  if (n == 32u) { return vec2u(v.y | select(0u, 1u, v.x != 0u), 0u); }
  if (n < 64u) { let k = n - 32u; return vec2u((v.y >> k) | select(0u, 1u, ((v.y << (32u - k)) | v.x) != 0u), 0u); }
  return vec2u(select(0u, 1u, (v.x | v.y) != 0u), 0u);
}
fn shl(v: vec2u, n: u32) -> vec2u {
  if (n == 0u) { return v; }
  if (n < 32u) { return vec2u(v.x << n, (v.y << n) | (v.x >> (32u - n))); }
  return vec2u(0u, v.x << (n - 32u));
}
fn delivery_add(a: DeliverySum, bits: u32) -> DeliverySum {
  let magnitude = bits & 0x7fffffffu;
  if (magnitude == 0u) { return a; }
  let sign = bits & 0x80000000u;
  let field = (bits >> 23u) & 255u;
  var sig = bits & 0x7fffffu;
  if (field == 255u) {
    let nan = sig != 0u || (a.ex == 1024 && (a.m.y != 0u || sign != a.sign));
    return DeliverySum(vec2u(0u, select(0u, 0x80000u, nan)), 1024, select(sign, 0u, nan));
  }
  if (a.ex == 1024) { return a; }
  var ex = i32(field) - 127;
  if (field == 0u) { let shift = countLeadingZeros(sig) - 8u; sig <<= shift; ex = -126 - i32(shift); }
  else { sig |= 0x800000u; }
  let mantissa = vec2u(sig << 29u, sig >> 3u);
  if ((a.m.x | a.m.y) == 0u) { return DeliverySum(mantissa, ex, sign); }
  var e = max(ex, a.ex);
  var x = shr_jam(shl(a.m, 3u), u32(e - a.ex));
  var y = shr_jam(vec2u(0u, sig), u32(e - ex));
  var outSign = a.sign;
  var v: vec2u;
  if (a.sign == sign) {
    let lo = x.x + y.x;
    v = vec2u(lo, x.y + y.y + select(0u, 1u, lo < x.x));
    if (v.y >= 0x1000000u) { v = shr_jam(v, 1u); e++; }
  } else {
    if (x.y < y.y || (x.y == y.y && x.x < y.x)) { let swap = x; x = y; y = swap; outSign = sign; }
    v = vec2u(x.x - y.x, x.y - y.y - select(0u, 1u, x.x < y.x));
    if ((v.x | v.y) == 0u) { return DeliverySum(vec2u(0u), 0, 0u); }
    let shift = select(24u + countLeadingZeros(v.x), countLeadingZeros(v.y) - 8u, v.y != 0u);
    v = shl(v, shift); e -= i32(shift);
  }
  let discarded = v.x & 7u;
  var m = vec2u((v.x >> 3u) | (v.y << 29u), v.y >> 3u);
  if (discarded > 4u || (discarded == 4u && (m.x & 1u) != 0u)) {
    m.x++; if (m.x == 0u) { m.y++; }
    if (m.y >= 0x200000u) { m = vec2u((m.x >> 1u) | (m.y << 31u), m.y >> 1u); e++; }
  }
  return DeliverySum(m, e, outSign);
}
@compute @workgroup_size(256) fn delivery_fold(@builtin(global_invocation_id) g: vec3u) {
  let i = cell(g); if (i >= u.n) { return; }
  let width = u.slot;
  let base = (i / width) * GROUPS * width + i % width;
  var sum = DeliverySum(vec2u(0u), 0, 0u);
  for (var k = 0u; k < GROUPS; k++) { sum = delivery_add(sum, bitcast<u32>(A[base + k * width])); }
  let hi = ((sum.m.y & 0xfffffu) | (u32(sum.ex + 1023) << 20u) | sum.sign);
  DST[2u * i] = sum.m.x;
  DST[2u * i + 1u] = select(0u, hi, sum.ex == 1024 || (sum.m.x | sum.m.y) != 0u);
}
fn C_(i: u32) -> f32 { return C[i]; }
// Append exact pigment deltas only for changed cells. When the index and all channel bits fit in one word,
// put both in the header and omit only positive zero. Negative zero and other f32 words retain their bits.
@compute @workgroup_size(256) fn changed(@builtin(global_invocation_id) g: vec3<u32>) {
  let i = cell(g); if (i >= u.n) { return; }
  var any = false;
  var mask = 0u;
  var words = 1u;
  for (var c = 0u; c < u.slot; c++) {
    let a = A[c * u.n + i]; let b = C[c * u.n + i];
    if (a != b) { any = true; }
    if (u.off != 0u && bitcast<u32>(a - b) != 0u) { mask |= 1u << c; words++; }
  }
  if (!any) { return; }
  let packed = u.off != 0u;
  let at = atomicAdd(&BOX[0], select(u.slot + 1u, words, packed));
  atomicAdd(&BOX[1], 1u);
  DST[at] = select(i, i | (mask << u.off), packed);
  var dst = at + 1u;
  for (var c = 0u; c < u.slot; c++) {
    if (!packed || (mask & (1u << c)) != 0u) {
      DST[dst] = bitcast<u32>(A[c * u.n + i] - C[c * u.n + i]); dst++;
    }
  }
}
// Consecutive changed cells share one tile index and channel-presence bitsets. For isolated
// changes, keep the per-cell header when it is smaller. Both packet types copy the same f32 words.
var<workgroup> tileMasks: array<u32, 32>;
var<workgroup> tileOffset: array<u32, 32>;
var<workgroup> tileAt: u32;
var<workgroup> tileDense: u32;
@compute @workgroup_size(32) fn changed_tile(@builtin(local_invocation_index) lane: u32, @builtin(workgroup_id) wg: vec3u) {
  let first = (wg.x + wg.y * 65535u) * 32u;
  let i = first + lane;
  var mask = 0u;
  var activeCell = false;
  if (i < u.n) {
    for (var c = 0u; c < u.slot; c++) {
      let a = A[c * u.n + i]; let b = C[c * u.n + i];
      if (a != b) { activeCell = true; }
      if (bitcast<u32>(a - b) != 0u) { mask |= 1u << c; }
    }
  }
  tileMasks[lane] = select(0u, 0x80000000u | mask, activeCell);
  workgroupBarrier();
  if (lane == 0u) {
    var changedBits = 0u;
    for (var j = 0u; j < 32u; j++) { if (tileMasks[j] != 0u) { changedBits |= 1u << j; } }
    let changedCount = countOneBits(changedBits);
    if (changedCount > 0u) {
      let dense = changedCount > u.slot + 2u;
      var words = select(0u, u.slot + 2u, dense);
      for (var j = 0u; j < 32u; j++) {
        tileOffset[j] = words;
        if (tileMasks[j] != 0u) { words += countOneBits(tileMasks[j] & 0x7fffffffu) + select(1u, 0u, dense); }
      }
      let at = atomicAdd(&BOX[0], words);
      atomicAdd(&BOX[1], changedCount);
      tileAt = at; tileDense = select(0u, 1u, dense);
      if (dense) {
        DST[at] = 0x80000000u | first; DST[at + 1u] = changedBits;
        for (var c = 0u; c < u.slot; c++) {
          var plane = 0u;
          for (var j = 0u; j < 32u; j++) { plane |= ((tileMasks[j] >> c) & 1u) << j; }
          DST[at + 2u + c] = plane;
        }
      }
    }
  }
  workgroupBarrier();
  if (!activeCell) { return; }
  var at = tileAt + tileOffset[lane];
  if (tileDense == 0u) { DST[at] = i | (mask << u.off); at++; }
  for (var c = 0u; c < u.slot; c++) {
    if ((mask & (1u << c)) != 0u) { DST[at] = bitcast<u32>(A[c * u.n + i] - C[c * u.n + i]); at++; }
  }
}
// how much of the held lines (inkMoved, planner/drawing/ink-held.mjs) left their cells: for each of u.slot channels, each of
// GROUPS workgroups sums the thickness before (C), now (A) and what each cell lost
@compute @workgroup_size(256) fn held(@builtin(local_invocation_index) l: u32, @builtin(workgroup_id) wg: vec3<u32>) {
  let NC = u.slot; let base = wg.x * 3u * NC;
  for (var c = 0u; c < NC; c++) {
    var total = 0.0; var now = 0.0; var left = 0.0;
    for (var i = wg.x * 256u + l; i < u.n; i += GROUPS * 256u) {
      let b = C[c * u.n + i]; let a = A[c * u.n + i];
      total += b; now += a; if (a < b) { left += b - a; }
    }
    reduce(l, total, base + c); reduce(l, now, base + NC + c); reduce(l, left, base + 2u * NC + c);
  }
}
// a dried layer's plane at DST[off ..] keeps A[i] of each cell, none where A[i] is 0 (masking fluid off: sheet.mjs liftResist)
@compute @workgroup_size(256) fn keep_plane(@builtin(global_invocation_id) g: vec3<u32>) {
  let i = cell(g); if (i >= u.n) { return; }
  let keep = A[i]; if (keep >= 1.0) { return; }
  let q = u.off + i;
  if (keep == 0.0) { DST[q] = 0u; } else { DST[q] = bitcast<u32>(bitcast<f32>(DST[q]) * keep); }
}
// what a sheet gained over a kept thickness (finish.mjs subLayer, drawing.mjs ink layer): DST = max(0, A - C), with u.off 1,
// or max(0, A); planes whose bit is clear in u.p0 are zero (u.k planes of u.n cells). NaN gives 0, as v > 0 ? v : 0 does.
@compute @workgroup_size(256) fn gain(@builtin(global_invocation_id) g: vec3<u32>) {
  let i = cell(g); if (i >= u.n * u.k) { return; }
  if (((u.p0 >> (i / u.n)) & 1u) == 0u) { DST[i] = 0u; return; }
  var v = A[i]; if (u.off == 1u) { v = v - C[i]; }
  DST[i] = bitcast<u32>(select(0.0, v, v > 0.0));
}
// the box of the cells above zero of the plane at A[off ..]: min x, max x + 1, min y, max y + 1 into BOX[4 slot ..]
@compute @workgroup_size(256) fn bbox(@builtin(global_invocation_id) g: vec3<u32>) {
  let i = cell(g); if (i >= u.n) { return; }
  if (!(A[u.off + i] > 0.0)) { return; }
  let x = i % u.w; let y = i / u.w; let b = 4u * u.slot;
  atomicMin(&BOX[b], x); atomicMax(&BOX[b + 1u], x + 1u); atomicMin(&BOX[b + 2u], y); atomicMax(&BOX[b + 3u], y + 1u);
}`;

const TYPED_ARRAY_PROTO = Object.getPrototypeOf(Uint8Array.prototype);
const BYTE_VIEW_ITERATOR = TYPED_ARRAY_PROTO[Symbol.iterator];
const bindGetter = (proto, key) => Function.prototype.call.bind(Object.getOwnPropertyDescriptor(proto, key).get);
const taTag = bindGetter(TYPED_ARRAY_PROTO, Symbol.toStringTag);
const taBuffer = bindGetter(TYPED_ARRAY_PROTO, 'buffer');
const taByteOffset = bindGetter(TYPED_ARRAY_PROTO, 'byteOffset');
const taLength = bindGetter(TYPED_ARRAY_PROTO, 'length');
const dvBuffer = bindGetter(DataView.prototype, 'buffer');
const abDetached = bindGetter(ArrayBuffer.prototype, 'detached');
const abResizable = bindGetter(ArrayBuffer.prototype, 'resizable');
const encodeBit = v => (v ? 1 : 0);

function isLiveArrayBuffer(buf, n) {
  try {
    return !abDetached(buf) && !(abResizable(buf) && n === 0);
  } catch {
    return false;
  }
}

function viewedDataViewBuffer(value) {
  if (!ArrayBuffer.isView(value)) return null;
  try {
    return dvBuffer(value);
  } catch {
    return null;
  }
}

function isOrdinaryByteView(mask, tag) {
  if (tag !== 'Uint8Array' && tag !== 'Uint8ClampedArray') return false;
  const proto = Object.getPrototypeOf(mask);
  if (proto !== (tag === 'Uint8Array' ? Uint8Array.prototype : Uint8ClampedArray.prototype)) return false;
  if (Object.hasOwn(mask, Symbol.iterator) || Object.hasOwn(proto, Symbol.iterator) || Object.getPrototypeOf(proto) !== TYPED_ARRAY_PROTO) return false;
  const iterDesc = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, Symbol.iterator);
  return iterDesc !== undefined && iterDesc.value === BYTE_VIEW_ITERATOR;
}

function getSafeScratchBuffer(scratch, n, maskBuffer) {
  if (taTag(scratch) !== 'Float32Array' || Object.getPrototypeOf(scratch) !== Float32Array.prototype) return null;
  if (taByteOffset(scratch) !== 0) return null;
  const cap = taLength(scratch);
  if (cap < n) return null;
  const buf = taBuffer(scratch);
  if (buf === maskBuffer || !isLiveArrayBuffer(buf, cap)) return null;
  return buf;
}

export function encodeDeliveryMask(mask, scratch) {
  const tag = taTag(mask);
  if (isOrdinaryByteView(mask, tag)) {
    const maskBuf = taBuffer(mask);
    const n = taLength(mask);
    if (isLiveArrayBuffer(maskBuf, n)) {
      const scratchBuf = getSafeScratchBuffer(scratch, n, maskBuf);
      const out = scratchBuf !== null ? new Float32Array(scratchBuf, 0, n) : new Float32Array(n);
      if (tag === 'Uint8Array') {
        for (let i = 0; i < n; i++) out[i] = mask[i] === 0 ? 0 : 1;
      } else {
        for (let i = 0; i < n; i++) out[i] = mask[i] === 0 ? 0 : 1;
      }
      return out;
    }
  }
  const encoded = Float32Array.from(mask, encodeBit);
  const maskBuf = tag !== undefined ? taBuffer(mask) : viewedDataViewBuffer(mask);
  const scratchBuf = getSafeScratchBuffer(scratch, encoded.length, maskBuf);
  if (scratchBuf === null) return encoded;
  const out = new Float32Array(scratchBuf, 0, encoded.length);
  out.set(encoded);
  return out;
}

export class FinishEngine {
  #maskScratch = null;
  spare = []; sums = new Map(); // (take, below)
  constructor(device) {
    const d = this.device = device, module = d.createShaderModule({ code: WGSL });
    this.layout = d.createBindGroupLayout({ entries: [0, 1, 2, 3, 4, 5].map(binding => ({ binding, visibility: GPUShaderStage.COMPUTE, buffer: { type: binding === 0 ? 'uniform' : binding < 4 ? 'read-only-storage' : 'storage' } })) });
    const layout = d.createPipelineLayout({ bindGroupLayouts: [this.layout] });
    this.p = Object.fromEntries(['wet_plane', 'bbox', 'add_plane', 'add_wet', 'delivery', 'delivery_fold', 'changed', 'changed_tile', 'held', 'keep_plane', 'gain'].map(e => [e, d.createComputePipeline({ label: 'finish-engine ' + e, layout, compute: { module, entryPoint: e } })]));
    this.blank = d.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE }); this.blankW = d.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE });
  }
  pass(enc, name, U, n, { a = this.blank, b = this.blank, c = this.blank, dst = this.blankW, box = this.blankW, workgroupSize = 256 } = {}) {
    const d = this.device, ub = d.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    d.queue.writeBuffer(ub, 0, new Uint32Array([...U, 0, 0, 0, 0, 0, 0, 0, 0].slice(0, 8)));
    const pass = enc.beginComputePass(); pass.setPipeline(this.p[name]);
    pass.setBindGroup(0, d.createBindGroup({ layout: this.layout, entries: [ub, a, b, c, dst, box].map((buffer, binding) => ({ binding, resource: { buffer } })) }));
    const groups = Math.ceil(n / workgroupSize); pass.dispatchWorkgroups(Math.min(groups, 65535), Math.ceil(groups / 65535)); pass.end();
    d.queue.onSubmittedWorkDone().then(() => ub.destroy());
  }
  /** Boxes of planes [{ buffer, offset (floats) }] of a w x h sheet: [{ x0, x1, y0, y1 }], x1 < 0 when the plane is empty. */
  async boxes(planes, w, h) {
    if (!planes.length) return [];
    const d = this.device, n = w * h, bytes = planes.length * 16;
    const box = d.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
    d.queue.writeBuffer(box, 0, new Uint32Array(planes.length * 4).map((_, i) => (i % 2 === 0 ? 0xffffffff : 0)));
    const rb = d.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }), enc = d.createCommandEncoder();
    planes.forEach((p, slot) => this.pass(enc, 'bbox', [w, h, n, 0, slot, p.offset], n, { a: p.buffer, box }));
    enc.copyBufferToBuffer(box, 0, rb, 0, bytes); d.queue.submit([enc.finish()]);
    await rb.mapAsync(GPUMapMode.READ); const v = new Uint32Array(rb.getMappedRange().slice(0)); rb.destroy(); box.destroy();
    return planes.map((_, s) => (v[4 * s + 1] === 0 ? { x0: w, x1: -1, y0: h, y1: -1 } : { x0: v[4 * s], x1: v[4 * s + 1] - 1, y0: v[4 * s + 2], y1: v[4 * s + 3] - 1 }));
  }
  /**
   * Render engine `e`'s sheet. `lower`: the dried layers under the top, oldest first, each { id } of an archive or K
   * planes. `relief`: { seed, relief, mm } of the paper (cold-press, mm a cell). Returns { fine, coarse } as packed RGB.
   */
  /** Every layer of engine `e`'s sheet as planes [{ k, buffer, offset }], oldest first; `owned` the buffers made for it. */
  stack(e, { lower, topMask, wetMask }, owned) {
    const g = e.gpu, d = this.device, { w, h, n, K, b } = g;
    const bits = m => Array.from({ length: K }, (_, k) => k).filter(k => (m >>> k) & 1);
    const stack = [];
    for (const layer of lower) {
      if (layer.id) { const item = g.archives.get(layer.id); if (!item) throw new Error(`no GPU layer ${layer.id}`); stack.push(item.ks.map((k, q) => ({ k, buffer: item.buffer, offset: q * n }))); continue; }
      const ks = layer.map((a, k) => (a && a.some(v => v > 0) ? k : -1)).filter(k => k >= 0);
      if (!ks.length) continue;
      const buffer = d.createBuffer({ size: ks.length * n * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST }); owned.push(buffer);
      ks.forEach((k, q) => d.queue.writeBuffer(buffer, q * n * 4, layer[k]));
      stack.push(ks.map((k, q) => ({ k, buffer, offset: q * n })));
    }
    g.flushStrokes();
    if (g.hasTop) stack.push(bits(topMask).map(k => ({ k, buffer: b.TOP, offset: k * n })));
    const wet = bits(wetMask);
    if (wet.length) {
      const buffer = d.createBuffer({ size: wet.length * n * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST }); owned.push(buffer);
      const enc = d.createCommandEncoder(); wet.forEach((k, s) => this.pass(enc, 'wet_plane', [w, h, n, k, s], n, { a: b.G, b: b.D, c: b.P, dst: buffer })); d.queue.submit([enc.finish()]);
      stack.push(wet.map((k, s) => ({ k, buffer, offset: s * n })));
    }
    return stack;
  }
  /** A buffer for thickness planes, one given back if there is one that size. A fresh one costs 5 ms at a final's size. */
  take(bytes) {
    const size = Math.max(16, bytes), at = this.spare.findIndex(x => x.size === size);
    return at < 0 ? this.device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC }) : this.spare.splice(at, 1)[0];
  }
  /** Done with a buffer of `take`, once the work that reads it has been submitted. */
  give(buffer) { if (this.spare.length < 3) this.spare.push(buffer); else this.device.queue.onSubmittedWorkDone().then(() => buffer.destroy()); }
  /**
   * `channels` of the dried layers under the top, summed oldest first, and how many of `lower` are in the sum. It is kept
   * from call to call and given only the layers new since: a final asks 460 times, and has 70 of them at the end. An
   * operation that may edit a dried layer drops it (engine-core.mjs KEEPS_LAYERS).
   */
  below(e, lower, channels) {
    const g = e.gpu, d = this.device, { w, h, n } = g, key = channels.join(), here = lower.findIndex(l => !l.id), ids = (here < 0 ? lower : lower.slice(0, here)).map(l => l.id);
    let B = this.sums.get(key);
    if (B && (B.ids.length > ids.length || B.ids.some((id, i) => id !== ids[i]))) { this.sums.delete(key); this.give(B.buffer); B = null; }
    if (!B && this.sums.size >= 2) { const [old, { buffer }] = this.sums.entries().next().value; this.sums.delete(old); this.give(buffer); }
    const enc = d.createCommandEncoder();
    if (!B) { B = { ids: [], buffer: this.take(channels.length * n * 4) }; enc.clearBuffer(B.buffer); this.sums.set(key, B); }
    for (const id of ids.slice(B.ids.length)) {
      const item = g.archives.get(id); if (!item) throw new Error(`no GPU layer ${id}`);
      item.ks.forEach((k, q) => { const c = channels.indexOf(k); if (c >= 0) this.pass(enc, 'add_plane', [w, h, n, 0, c, q * n], n, { a: item.buffer, dst: B.buffer }); });
      B.ids.push(id);
    }
    d.queue.submit([enc.finish()]);
    return { buffer: B.buffer, count: ids.length };
  }
  forgetLayers() { for (const { buffer } of this.sums.values()) this.give(buffer); this.sums.clear(); }
  /** The thickness (every layer and the wet paint, summed in order) of `channels`, as C planes in a buffer of `take`. */
  thickness(e, { lower, topMask, wetMask, channels }) {
    const g = e.gpu, d = this.device, { w, h, n, K, b } = g, owned = [], C = channels.length, bytes = C * n * 4;
    const { buffer, count } = this.below(e, lower, channels), T = this.take(bytes), rest = lower.slice(count);
    const planes = rest.length ? this.stack(e, { lower: rest, topMask: 0, wetMask: 0 }, owned).flat() : [];
    g.flushStrokes(); const enc = d.createCommandEncoder(); if (bytes) enc.copyBufferToBuffer(buffer, 0, T, 0, bytes);
    if (g.hasTop) for (let k = 0; k < K; k++) if ((topMask >>> k) & 1) planes.push({ k, buffer: b.TOP, offset: k * n });
    for (const p of planes) { const c = channels.indexOf(p.k); if (c >= 0) this.pass(enc, 'add_plane', [w, h, n, 0, c, p.offset], n, { a: p.buffer, dst: T }); }
    channels.forEach((k, c) => { if ((wetMask >>> k) & 1) this.pass(enc, 'add_wet', [w, h, n, k, c, 0], n, { a: b.G, b: b.D, c: b.P, dst: T }); });
    d.queue.submit([enc.finish()]); if (owned.length) d.queue.onSubmittedWorkDone().then(() => owned.forEach(x => x.destroy()));
    return T;
  }
  /**
   * washDelivery's numbers for each region of `masks` (plan cells, `w` a row, SC sheet cells a side) from thickness planes
   * `now` and `before` (or none): R x (3 C + 3) numbers, added, inside and prior per channel, then cells, covered and
   * increased. The work is queued at once; the promise resolves when the sums are back.
   */
  deliveries(e, { now, before = null, masks, SC, w: pw, C }) {
    const g = e.gpu, d = this.device, { w, h, n } = g, width = 3 * C + 3, part = 256 * width * 4, R = masks.length, owned = [];
    if (!R) return Promise.resolve(new Float64Array(0));
    const P = d.createBuffer({ size: R * part, usage: GPUBufferUsage.STORAGE });
    const enc = d.createCommandEncoder();
    masks.forEach((mask, r) => {
      const encoded = encodeDeliveryMask(mask, this.#maskScratch);
      if (!this.#maskScratch || abDetached(taBuffer(this.#maskScratch)) || encoded.length > taLength(this.#maskScratch)) this.#maskScratch = encoded;
      const B = d.createBuffer({ size: Math.ceil(encoded.length / 4) * 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST }); d.queue.writeBuffer(B, 0, encoded);
      const ub = d.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }); d.queue.writeBuffer(ub, 0, Uint32Array.of(w, h, n, SC, C, before ? 1 : 0, pw, 0));
      owned.push(B, ub);
      const pass = enc.beginComputePass(); pass.setPipeline(this.p.delivery);
      pass.setBindGroup(0, d.createBindGroup({ layout: this.layout, entries: [ub, now, B, before ?? this.blank, { buffer: P, offset: r * part, size: part }, this.blankW].map((x, binding) => ({ binding, resource: x.buffer ? x : { buffer: x } })) }));
      pass.dispatchWorkgroups(256); pass.end();
    });
    return this.foldDeliveries(enc, P, R, width).finally(() => { P.destroy(); owned.forEach(x => x.destroy()); });
  }
  /** Fold the just-encoded float32 delivery partials in order; only compact binary64 totals cross back. */
  async foldDeliveries(enc, partials, regions, width) {
    const d = this.device, n = regions * width, bytes = n * 8;
    const out = d.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    const rb = d.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    try {
      this.pass(enc, 'delivery_fold', [0, 0, n, 0, width], n, { a: partials, dst: out });
      enc.copyBufferToBuffer(out, 0, rb, 0, bytes); d.queue.submit([enc.finish()]);
      await rb.mapAsync(GPUMapMode.READ);
      return new Float64Array(rb.getMappedRange().slice(0));
    } finally { rb.destroy(); out.destroy(); }
  }
  /**
   * A new buffer of K planes of n floats: max(0, `a` - `b`) per value (`b` null: max(0, a)), zero in the planes whose bit
   * is clear in `mask`. The CPU's subtraction of two floats rounded to a float is the GPU's float subtraction.
   */
  gain(a, b, K, n, mask) {
    const d = this.device, out = d.createBuffer({ size: Math.max(16, K * n * 4), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
    const enc = d.createCommandEncoder(); this.pass(enc, 'gain', [0, 0, n, K, 0, b ? 1 : 0, mask >>> 0, 0], K * n, { a, c: b ?? this.blank, dst: out }); d.queue.submit([enc.finish()]);
    return out;
  }
  /** inkMoved's sums for each of C channels, from thickness planes `now` and `before`: [{ total, now, left }]. */
  async held(e, { now, before, C }) {
    const d = this.device, { w, h, n } = e.gpu, width = 3 * C, bytes = Math.max(16, 256 * width * 4);
    const P = d.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC }), rb = d.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const enc = d.createCommandEncoder(), ub = d.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    d.queue.writeBuffer(ub, 0, Uint32Array.of(w, h, n, 0, C, 0, 0, 0));
    const pass = enc.beginComputePass(); pass.setPipeline(this.p.held);
    pass.setBindGroup(0, d.createBindGroup({ layout: this.layout, entries: [ub, now, this.blank, before, P, this.blankW].map((buffer, binding) => ({ binding, resource: { buffer } })) }));
    pass.dispatchWorkgroups(256); pass.end(); enc.copyBufferToBuffer(P, 0, rb, 0, bytes); d.queue.submit([enc.finish()]);
    await rb.mapAsync(GPUMapMode.READ); const v = new Float32Array(rb.getMappedRange().slice(0)); rb.destroy(); P.destroy(); ub.destroy();
    const sum = new Float64Array(width); for (let q = 0; q < 256; q++) for (let c = 0; c < width; c++) sum[c] += v[q * width + c];
    return Array.from({ length: C }, (_, c) => ({ total: sum[c], now: sum[C + c], left: sum[2 * C + c] }));
  }
  /** Dried layers (archive ids of engine `e`) each keep `keep` (n floats) of every cell, none where it is 0. */
  keepLayers(e, ids, keep) {
    const g = e.gpu, d = this.device, { w, h, n } = g;
    const K = d.createBuffer({ size: n * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST }); d.queue.writeBuffer(K, 0, keep);
    g.flushStrokes(); const enc = d.createCommandEncoder();
    for (const id of ids) { const item = g.archives.get(id); if (!item) throw new Error(`no GPU layer ${id}`); item.ks.forEach((_, q) => this.pass(enc, 'keep_plane', [w, h, n, 0, 0, q * n], n, { a: K, dst: item.buffer })); }
    d.queue.submit([enc.finish()]); d.queue.onSubmittedWorkDone().then(() => K.destroy());
  }
  /**
   * The fixed bed (DEP's third plane: every dried layer under the top summed, oldest first, pigment by pigment, as
   * fixed-bed.mjs does on the CPU) rebuilt from `lower` ({ id } or K planes each) after a layer under the top changed.
   */
  fixedBed(e, lower) {
    const g = e.gpu, d = this.device, { w, h, n, b } = g, owned = [];
    g.flushStrokes(); const enc = d.createCommandEncoder(); enc.clearBuffer(b.DEP, 2 * n * 4, n * 4);
    for (const layer of lower) {
      if (layer.id) { const item = g.archives.get(layer.id); if (!item) throw new Error(`no GPU layer ${layer.id}`); item.ks.forEach((_, q) => this.pass(enc, 'add_plane', [w, h, n, 0, 2, q * n], n, { a: item.buffer, dst: b.DEP })); continue; }
      for (const plane of layer) {
        if (!plane || plane.every(v => v === 0)) continue; // adding zeros to a sum that starts at +0 changes no bit
        const buffer = d.createBuffer({ size: n * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST }); owned.push(buffer); d.queue.writeBuffer(buffer, 0, plane);
        this.pass(enc, 'add_plane', [w, h, n, 0, 2, 0], n, { a: buffer, dst: b.DEP });
      }
    }
    d.queue.submit([enc.finish()]); d.queue.onSubmittedWorkDone().then(() => owned.forEach(x => x.destroy()));
  }
  /** Cells where thickness changed (C planes), in order, with bitwise f32 deltas. */
  async changedCells(e, { now, before, C }) {
    const d = this.device, { w, h, n } = e.gpu;
    const indexBits = Math.max(1, 32 - Math.clz32(n - 1));
    const tiled = C > 0 && indexBits + C <= 31;
    const packed = indexBits + C <= 32;
    const out = d.createBuffer({ size: Math.max(16, n * (C + 1) * 4), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    const count = d.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
    const rb = d.createBuffer({ size: 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    let data;
    try {
      const enc = d.createCommandEncoder(); enc.clearBuffer(count);
      this.pass(enc, tiled ? 'changed_tile' : 'changed', [w, h, n, 0, C, packed ? indexBits : 0], n, { a: now, c: before, dst: out, box: count, workgroupSize: tiled ? 32 : 256 });
      enc.copyBufferToBuffer(count, 0, rb, 0, 16); d.queue.submit([enc.finish()]);
      await rb.mapAsync(GPUMapMode.READ);
      const [words, m] = new Uint32Array(rb.getMappedRange(), 0, 2); rb.unmap();
      if (!words) return { cells: new Uint32Array(0), deposits: Array.from({ length: C }, () => new Float32Array(0)) };
      if (!m || m > n || words > m * (C + 1)) throw new Error('invalid measured delivery cell count');
      const bytes = words * 4;
      data = d.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
      const copy = d.createCommandEncoder(); copy.copyBufferToBuffer(out, 0, data, 0, bytes); d.queue.submit([copy.finish()]);
      await data.mapAsync(GPUMapMode.READ);
      const values = new Uint32Array(data.getMappedRange());
      const indices = new Uint32Array(m), headers = new Uint32Array(m), offsets = new Uint32Array(m);
      const indexMask = (2 ** indexBits - 1) >>> 0;
      let at = 0, j = 0;
      const add = (index, channels) => {
        indices[j] = index; headers[j] = channels; offsets[j++] = at;
        for (let c = 0; c < C; c++) if (!packed || (channels & (1 << c))) at++;
      };
      while (at < words && j < m) {
        const head = values[at++];
        if (tiled && (head >>> 31)) {
          const first = head & 0x7fffffff, changed = values[at++], planesAt = at; at += C;
          for (let lane = 0; lane < 32; lane++) if (changed & (1 << lane)) {
            let channels = 0;
            for (let c = 0; c < C; c++) if (values[planesAt + c] & (1 << lane)) channels |= 1 << c;
            add(first + lane, channels);
          }
        } else {
          add(packed ? head & indexMask : head, packed ? head >>> indexBits : 0);
        }
      }
      if (at !== words || j !== m) throw new Error('invalid measured delivery cell packet');
      const order = Uint32Array.from({ length: m }, (_, j) => j).sort((a, b) => indices[a] - indices[b]);
      const cells = order.map(j => indices[j]);
      const deposits = Array.from({ length: C }, () => new Uint32Array(m));
      for (let to = 0; to < m; to++) {
        const j = order[to], channels = headers[j];
        let pos = offsets[j];
        for (let c = 0; c < C; c++) if (!packed || (channels & (1 << c))) deposits[c][to] = values[pos++];
      }
      data.unmap();
      return { cells, deposits: deposits.map(a => new Float32Array(a.buffer)) };
    } finally { data?.destroy(); rb.destroy(); count.destroy(); out.destroy(); }
  }
  /**
   * `inkRatio` a buffer of the fine ink's ratio at this N (frame-post-gpu.mjs): the pen composed over the fine picture.
   * `look` { k, grain } the look's paper under the paint (finish-gpu.mjs); with `relief` null (a paper with no cold
   * press) the look's paper and the layers are the sheet's enlarged bilinearly.
   */
  async render(e, { lower, N, gain, shade, paperRGB, relief, wantCoarse, topMask, wetMask, inkRatio = null, look = null }) {
    const g = e.gpu, d = this.device, { w, h, n } = g, owned = [];
    const stack = this.stack(e, { lower, topMask, wetMask }, owned);
    const flat = stack.flat(), boxes = await this.boxes(flat, w, h);
    let at = 0;
    const gpuLayers = [];
    for (const planes of stack) {
      const live = planes.map((p, q) => ({ ...p, box: boxes[at + q] })).filter(p => p.box.x1 >= 0); at += planes.length;
      if (!live.length) continue;
      gpuLayers.push({ ks: live.map(p => p.k), boxes: live.map(p => p.box), fill: (enc, dst) => live.forEach((p, s) => enc.copyBufferToBuffer(p.buffer, p.offset * 4, dst, s * n * 4, n * 4)) });
    }
    if (!relief && !look) throw new Error('finish: a paper with no cold press has no sub-cell finish; render its look');
    if (!relief && !(g.paper?.height?.length === n)) throw new Error('finish: the look of a paper with no cold press needs its height on the GPU thread');
    const FW = w * N, FH = h * N;
    let fg;
    try {
      if (relief) fg = await finishReliefAndGrainGpu(d, FW, FH, relief.mm / N, N, { seed: relief.seed, relief: relief.relief, resident: true });
      return await renderSubgridLayersGpu({ device: d, sheetLayers: [], gpuLayers, pigments: g.pigments, paper: null, heightBuffer: fg?.heightBuffer ?? null, deltaZBuffer: fg?.deltaZBuffer ?? null,
        look, coarseHeight: fg ? null : g.paper.height,
        paperRGB, shade, W2: w, H2: h, N, gain, wantCoarse, inkRatioGpu: inkRatio ? (enc, dst) => enc.copyBufferToBuffer(inkRatio, 0, dst, 0, inkRatio.size) : null });
    } finally {
      const release = () => { owned.forEach(x => x.destroy()); fg?.destroy(); };
      d.queue.onSubmittedWorkDone().then(release, release);
    }
  }
  destroy() { this.#maskScratch = null; this.forgetLayers(); for (const x of this.spare.splice(0)) x.destroy(); this.blank.destroy(); this.blankW.destroy(); }
}
