// The damp brush lifting (lift.mjs liftStroke) on the GPU sheet. The CPU plans the stroke (each cell the brush reaches, in
// order, with the contact it had and is swept to); one workgroup walks that plan in order, as the brush's water and
// thirst change cell by cell: thread k lifts pigment k, every thread follows the water the same way and thread 0 writes
// it. The dried layers of the cells the stroke reaches are gathered from the fix's archives into one buffer first and
// put back after. Sums come back; nothing of the sheet does.
const WALK = /* wgsl */ `
struct U { n: u32, K: u32, count: u32, NL: u32, slots: u32, hasTop: u32, outAt: u32, pig: u32,
           strength: f32, capWater: f32, water0: f32, budgetWater: f32, scrubBudget: f32, p0: f32, p1: f32, p2: f32 }
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read> EV: array<f32>;  // per pigment (loose, dried, ink, 0), then events of 8
@group(0) @binding(2) var<storage, read_write> W: array<f32>;
@group(0) @binding(3) var<storage, read_write> S: array<f32>;
@group(0) @binding(4) var<storage, read_write> M: array<u32>;
@group(0) @binding(5) var<storage, read_write> G: array<f32>;
@group(0) @binding(6) var<storage, read_write> D: array<f32>;
@group(0) @binding(7) var<storage, read_write> P: array<f32>;
@group(0) @binding(8) var<storage, read_write> TOP: array<f32>;
@group(0) @binding(9) var<storage, read_write> LAY: array<f32>; // [slot][layer][k], then the sums
const WET_EPS = 0.004;
fn inc(prev: f32, v: f32, rate: f32) -> f32 {
  let r = clamp(rate, 0.0, 0.98); let p0 = prev * r; let p1 = v * r;
  if (p1 > p0) { return min(1.0, (p1 - p0) / max(1e-6, 1.0 - p0)); }
  return 0.0;
}
@compute @workgroup_size(64) fn walk(@builtin(local_invocation_index) k: u32) {
  let on = k < u.K;
  var loose = 0.0; var dried = 0.0; var ink = true;
  if (on) { loose = EV[4u * k]; dried = EV[4u * k + 1u]; ink = EV[4u * k + 2u] != 0.0; }
  var bw = u.water0; var scrub = 0.0; var waterLifted = 0.0; var waterRedep = 0.0;
  var carried = 0.0; var pigLifted = 0.0; var pigRedep = 0.0; var before = 0.0;
  let NL = u.NL; let n = u.n;
  for (var e = 0u; e < u.count; e++) {
    let at = u.pig + 8u * e;
    let i = u32(EV[at]); let prev = EV[at + 1u]; let v = EV[at + 2u]; let dc = EV[at + 3u]; let first = EV[at + 4u] != 0.0;
    let slot = u32(EV[at + 5u]); let cap = EV[at + 6u];
    let wi = W[i]; let si = S[i]; let mi = M[i];
    let q = k * n + i;
    if (first && on) {
      var l0 = 0.0;
      for (var L = 0u; L < NL; L++) { l0 += LAY[(slot * NL + L) * u.K + k]; }
      if (u.hasTop != 0u) { l0 += TOP[q]; }
      before += G[q] + D[q] + P[q] + l0;
    }
    storageBarrier(); workgroupBarrier();
    let deficit = max(0.0, u.capWater - bw);
    let waterThirst = clamp(deficit / u.budgetWater, 0.0, 1.0);
    let scrubThirst = clamp(1.0 - scrub / u.scrubBudget, 0.0, 1.0);
    let tm = min(waterThirst, scrubThirst);
    var thirst = 0.0; if (tm > 0.0) { thirst = pow(tm, 0.65); }
    let hasSurface = mi != 0u && wi > WET_EPS;
    let isDamp = hasSurface || si > 0.2 * cap;
    let rateScale = min(1.0, u.strength * thirst);
    var wNow = wi; var mNow = mi;
    if (rateScale > 1e-6) {
      var drank = 0.0; var uptake = 1.0;
      if (hasSurface) {
        let wantW = wi * inc(prev, v, min(0.94, rateScale * 0.92));
        drank = min(deficit, wantW);
        wNow = max(0.0, wi - drank);
        drank = wi - wNow; bw += drank; waterLifted += drank;
        if (wNow <= WET_EPS) { mNow = 0u; }
        if (wantW > 1e-9) { uptake = min(1.0, drank / wantW); }
        if (k == 0u) { W[i] = wNow; M[i] = mNow; }
      } else if (!isDamp && (NL > 0u || u.hasTop != 0u)) {
        let give = min(bw * 0.02, max(0.0, min(cap * 0.28, si + 0.05 * dc * rateScale) - si));
        if (give > 0.0) { let s1 = si + give; let actual = s1 - si; bw = max(0.0, bw - actual); waterRedep += actual; if (k == 0u) { S[i] = s1; } }
      }
      scrub += max(drank, 0.07 * dc * rateScale);
      let pigRate = rateScale * uptake;
      if (on && !ink) {
        var took = 0.0;
        let g0 = G[q]; if (g0 > 0.0) { let x = g0 * inc(prev, v, min(0.96, pigRate * 0.95)); let g1 = max(0.0, g0 - x); G[q] = g1; took += g0 - g1; }
        let d0 = D[q]; if (d0 > 0.0) { var damp = 0.85; if (isDamp) { damp = 1.0; } let x = d0 * inc(prev, v, min(0.95, pigRate * loose * damp)); let d1 = max(0.0, d0 - x); D[q] = d1; took += d0 - d1; }
        let p0 = P[q]; if (p0 > 0.0 && isDamp) { let x = p0 * inc(prev, v, min(0.75, pigRate * loose * 0.55)); let p1 = max(0.0, p0 - x); P[q] = p1; took += p0 - p1; }
        if ((NL > 0u || u.hasTop != 0u) && dried > 0.0) {
          var depth = 1.0;
          if (u.hasTop != 0u) {
            let val = TOP[q];
            if (val > 0.0) { let x = val * inc(prev, v, min(0.55, pigRate * dried * depth)); let v1 = max(0.0, val - x); TOP[q] = v1; took += val - v1; }
            depth *= 0.5;
          }
          for (var L = NL; L > 0u; L--) {
            let a = (slot * NL + L - 1u) * u.K + k; let val = LAY[a];
            if (val > 0.0) { let x = val * inc(prev, v, min(0.55, pigRate * dried * depth)); let v1 = max(0.0, val - x); LAY[a] = v1; took += val - v1; }
            depth *= 0.5;
          }
        }
        if (took > 0.0) { carried += took; pigLifted += took; }
      }
      if (hasSurface && mNow == 0u && on) { let rem = G[q]; if (rem > 0.0) { D[q] += rem; G[q] = 0.0; } }
    }
    if (hasSurface && wNow > WET_EPS && thirst < 0.25 && bw > 1e-6 && on) {
      let exch = 0.24 * ((0.25 - thirst) / 0.25) * dc;
      let cBrush = carried / bw; let cCell = G[q] / wNow;
      if (cBrush > cCell) {
        let give = min(carried, (cBrush - cCell) * wNow * exch);
        if (give > 0.0) { let g0 = G[q]; let g1 = g0 + give; G[q] = g1; let actual = g1 - g0; carried -= actual; pigRedep += actual; }
      }
    }
    storageBarrier(); workgroupBarrier();
  }
  if (k == 0u) { LAY[u.outAt] = waterLifted; LAY[u.outAt + 1u] = waterRedep; LAY[u.outAt + 2u] = scrub; LAY[u.outAt + 3u] = bw; }
  if (on) { let o = u.outAt + 4u + 4u * k; LAY[o] = carried; LAY[o + 1u] = pigLifted; LAY[o + 2u] = pigRedep; LAY[o + 3u] = before; }
}`;

// one plane of an archive to and from the gathered layers: LAY[(slot NL + l) K + k] and A[off + cell of slot]
const MOVE = /* wgsl */ `
struct U { slots: u32, NL: u32, K: u32, l: u32, k: u32, off: u32, back: u32, p: u32 }
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read> CELLS: array<u32>;
@group(0) @binding(2) var<storage, read_write> A: array<f32>;
@group(0) @binding(3) var<storage, read_write> LAY: array<f32>;
@compute @workgroup_size(256) fn shift(@builtin(global_invocation_id) g: vec3<u32>) {
  let s = g.x + g.y * 65535u * 256u; if (s >= u.slots) { return; }
  let a = u.off + CELLS[s]; let b = (s * u.NL + u.l) * u.K + u.k;
  if (u.back == 0u) { LAY[b] = A[a]; } else { A[a] = LAY[b]; }
}`;

/** The engine op's arguments for lift.mjs's `plan` on `sheet` (the cells first reached, their capacity, each pigment's shares). */
export function liftArgs(sheet, { events, strength, capWater, water0, budgetWater, dryScrubBudget, looseOf, driedOf }) {
  const { w, h, K } = sheet, cells = [], cap = [];
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let e = 0; e < events.length; e += 5) if (events[e + 4]) {
    const i = events[e], y = (i / w) | 0, x = i - y * w; cells.push(i); cap.push(sheet.paper.capacity[i]);
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  const pig = new Float32Array(4 * K); sheet.pigments.forEach((p, k) => pig.set([looseOf[k], driedOf[k], p.omega >= 60 ? 1 : 0, 0], 4 * k));
  return { op: 'liftStroke', events, cells, cap, pig, strength, capWater, water0, budgetWater, scrubBudget: dryScrubBudget, rect: [x0, y0, x1 - x0 + 1, y1 - y0 + 1] };
}
/** The walk's sums (LiftGpu.stroke) as liftCpu returns them; `layers` the dried layers it edited. */
export function liftSums(v, K, layers) {
  const per = j => Array.from({ length: K }, (_, k) => v[4 + 4 * k + j]), pigmentLifted = per(1), pigmentRedeposited = per(2);
  return { waterLifted: v[0], waterRedeposited: v[1], scrubUsed: v[2], carriedPigment: per(0), pigmentLifted, pigmentRedeposited, before: per(3).reduce((a, x) => a + x, 0),
    lifted: pigmentLifted.reduce((a, x) => a + x, 0) - pigmentRedeposited.reduce((a, x) => a + x, 0), layers };
}

export class LiftGpu {
  constructor(device) {
    const d = this.device = device, pipe = (code, entryPoint) => d.createComputePipeline({ label: 'lift ' + entryPoint, layout: 'auto', compute: { module: d.createShaderModule({ code }), entryPoint } });
    this.p = { walk: pipe(WALK, 'walk'), shift: pipe(MOVE, 'shift') };
  }
  run(enc, name, buffers, U, groups) {
    const d = this.device, ub = d.createBuffer({ size: U.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }); d.queue.writeBuffer(ub, 0, U);
    const p = this.p[name], pass = enc.beginComputePass(); pass.setPipeline(p);
    pass.setBindGroup(0, d.createBindGroup({ layout: p.getBindGroupLayout(0), entries: [ub, ...buffers].map((buffer, binding) => ({ binding, resource: { buffer } })) }));
    pass.dispatchWorkgroups(Math.min(groups, 65535), Math.ceil(groups / 65535)); pass.end(); d.queue.onSubmittedWorkDone().then(() => ub.destroy());
  }
  /**
   * Lift along `plan` (events of 5: cell, prev, v, dc, first; with `cells` the stroke's cells in the order first reached,
   * `cap` their paper capacity, `pig` per pigment loose share, dried share, ink) over engine `e`'s sheet, its dried
   * layers `ids` (archives, oldest first) and its top. Returns [water lifted, water given, scrub, brush water, then per
   * pigment carried, lifted, given back, before].
   */
  async stroke(e, { events, cells, cap, pig, strength, capWater, water0, budgetWater, scrubBudget, ids }) {
    const g = e.gpu, d = this.device, { n, K, b } = g, NL = ids.length, slots = cells.length, count = events.length / 5;
    if (K > 64) throw new Error('lift: at most 64 pigments');
    const slotOf = new Map(); cells.forEach((i, j) => slotOf.set(i, j));
    const ev = new Float32Array(4 * K + 8 * count); ev.set(pig);
    for (let q = 0; q < count; q++) { const i = events[5 * q], at = 4 * K + 8 * q; ev[at] = i; for (let c = 1; c < 5; c++) ev[at + c] = events[5 * q + c]; ev[at + 5] = slotOf.get(i); ev[at + 6] = cap[slotOf.get(i)]; }
    const mk = (size, usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC) => d.createBuffer({ size: Math.max(16, size), usage });
    const EV = mk(ev.byteLength), CELLS = mk(slots * 4), outAt = slots * NL * K, LAY = mk((outAt + 4 + 4 * K) * 4);
    d.queue.writeBuffer(EV, 0, ev); d.queue.writeBuffer(CELLS, 0, Uint32Array.from(cells));
    g.flushStrokes(); g.edited();
    const moves = (enc, back) => ids.forEach((id, l) => { const item = g.archives.get(id); if (!item) throw new Error(`no GPU layer ${id}`); item.ks.forEach((k, q) => this.run(enc, 'shift', [CELLS, item.buffer, LAY], Uint32Array.of(slots, NL, K, l, k, q * n, back, 0), Math.ceil(slots / 256))); });
    const enc = d.createCommandEncoder(); enc.clearBuffer(LAY);
    if (slots) moves(enc, 0);
    const U = new ArrayBuffer(64); new Uint32Array(U, 0, 8).set([n, K, count, NL, slots, g.hasTop ? 1 : 0, outAt, 4 * K]); new Float32Array(U, 32, 8).set([strength, capWater, water0, budgetWater, scrubBudget, 0, 0, 0]);
    this.run(enc, 'walk', [EV, b.W, b.S, b.M, b.G, b.D, b.P, b.TOP, LAY], new Uint8Array(U), 1);
    if (slots) moves(enc, 1);
    const bytes = (4 + 4 * K) * 4, rb = mk(bytes, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST);
    enc.copyBufferToBuffer(LAY, outAt * 4, rb, 0, bytes); d.queue.submit([enc.finish()]);
    await rb.mapAsync(GPUMapMode.READ); const out = Float64Array.from(new Float32Array(rb.getMappedRange()));
    rb.destroy(); EV.destroy(); CELLS.destroy(); LAY.destroy();
    return out;
  }
}
