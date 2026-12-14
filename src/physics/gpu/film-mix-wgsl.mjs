// The film's wet-in-wet spreading on the GPU: the same arithmetic as film-mix.mjs, in float32, on blocks of 4 x 4 cells
// (FM_B), 16 blocks to a 16-cell tile of the step's active list. Connected blocks keep the coarse block exchange; a
// block split by a dry or zero-water gap splits into its 4-connected wet (W > 0) components (at most FM_MAX_COMP = 8
// in a 4 x 4 bipartite grid, statically addressed at slot = 8 * b + c so neither CPU nor GPU can ever overflow or
// diverge), exchanging pigment per wet component with equal-and-opposite flux across wet micro-faces and prolonging
// strictly within each component.
import { FM_B, FM_FACE, FM_STILL, FM_T, FM_MAX_COMP } from '../film-mix.mjs';

if (FM_B !== 4 || FM_T !== 4) throw new Error('film-mix-wgsl: written for 4 x 4 blocks, 4 x 4 to a 16-cell tile');
const F = v => (Number.isInteger(v) ? `${v}.0` : `${v}`);
export const FM_K = 1;

const subStepKernel = (name, gFrom, fFrom, gTo, fTo) => `
@compute @workgroup_size(16, 8)
fn ${name}(@builtin(workgroup_id) wid: vec3<u32>, @builtin(local_invocation_id) lid: vec3<u32>) {
  let n = fmN(); if (wid.x >= n) { return; }
  let t = fmTile(wid.x);
  let wc = (u.w + 3u) / 4u; let hc = (u.h + 3u) / 4u; let nc = wc * hc;
  let bx = (t % u.tw) * 4u + (lid.x & 3u); let by = (t / u.tw) * 4u + (lid.x >> 2u);
  if (bx >= wc || by >= hc) { return; }
  let b = by * wc + bx;
  let nCompB = fmNComp(b);
  let c = lid.y; if (c >= nCompB) { return; }
  let k = klAt(wid.y);
  let nSlots = ${FM_MAX_COMP}u * nc; let PS = u.K * nSlots;
  let s = fmSlot(b, c);
  let wb = FMW[s];
  let gInOff = ${gFrom} * PS + k * nSlots; let fInOff = ${fFrom} * PS + k * nSlots;
  let gOutOff = ${gTo} * PS + k * nSlots; let fOutOff = ${fTo} * PS + k * nSlots;
  let gb = FMG[gInOff + s]; let fb = FMF[fInOff + s];
  if (!(wb > 0.0)) { FMG[gOutOff + s] = gb; FMF[fOutOff + s] = fb; return; }
  let cb = gb / wb; let sb = fmStir(gb, fb);
  let loB = fmCompLo(b); let hiB = fmCompHi(b);
  var acc = vec2<f32>(0.0);

  for (var d = 0u; d < 4u; d++) {
    let m4 = FMA[4u * b + d];
    if (!(m4.x > 0.0) && !(m4.y > 0.0) && !(m4.z > 0.0) && !(m4.w > 0.0)) { continue; }
    var j = b;
    if (d == 0u) { j = b - 1u; } else if (d == 1u) { j = b - wc; } else if (d == 2u) { j = b + 1u; } else { j = b + wc; }
    let left = d < 2u;
    let nCompJ = fmNComp(j);
    if (nCompB == 1u && nCompJ == 1u) {
      let a = (((m4.x + m4.y) + m4.z) + m4.w) * 0.25;
      let sjSlot = fmSlot(j, 0u);
      let wj = FMW[sjSlot];
      if (a > 0.0 && wj > 0.0) {
        let gj = FMG[gInOff + sjSlot]; let fj = FMF[fInOff + sjSlot];
        let cj = gj / wj; let sj = fmStir(gj, fj);
        if (left) { acc = acc + fmFace(a, wb, wj, cj, cb, sj, sb, ${F(FM_FACE)}); }
        else { acc = acc - fmFace(a, wb, wj, cb, cj, sb, sj, ${F(FM_FACE)}); }
      }
      continue;
    }
    let loJ = fmCompLo(j); let hiJ = fmCompHi(j);
    var p0b = -1; var p0j = -1; var p0w = 0.0;
    var p1b = -1; var p1j = -1; var p1w = 0.0;
    var nPairs = 0u;
    for (var tt = 0u; tt < 4u; tt++) {
      var wt = m4.x;
      if (tt == 1u) { wt = m4.y; } else if (tt == 2u) { wt = m4.z; } else if (tt == 3u) { wt = m4.w; }
      if (!(wt > 0.0)) { continue; }
      let cbt = fmCompAt(loB, hiB, fmBBit(d, tt));
      let cjt = fmCompAt(loJ, hiJ, fmJBit(d, tt));
      if (cbt < 0 || cjt < 0) { continue; }
      if (nPairs == 0u) { p0b = cbt; p0j = cjt; p0w = wt; nPairs = 1u; }
      else if (cbt == p0b && cjt == p0j) { p0w = p0w + wt; }
      else if (nPairs == 1u) { p1b = cbt; p1j = cjt; p1w = wt; nPairs = 2u; }
      else if (cbt == p1b && cjt == p1j) { p1w = p1w + wt; }
    }
    let capEff = select(${F(FM_FACE)}, ${F(0.5 * FM_FACE)}, nPairs > 1u);
    if (nPairs >= 1u && p0b == i32(c)) {
      let sjSlot = fmSlot(j, u32(p0j)); let wj = FMW[sjSlot]; let a = p0w * 0.25;
      if (a > 0.0 && wj > 0.0) {
        let gj = FMG[gInOff + sjSlot]; let fj = FMF[fInOff + sjSlot];
        let cj = gj / wj; let sj = fmStir(gj, fj);
        if (left) { acc = acc + fmFace(a, wb, wj, cj, cb, sj, sb, capEff); }
        else { acc = acc - fmFace(a, wb, wj, cb, cj, sb, sj, capEff); }
      }
    }
    if (nPairs >= 2u && p1b == i32(c)) {
      let sjSlot = fmSlot(j, u32(p1j)); let wj = FMW[sjSlot]; let a = p1w * 0.25;
      if (a > 0.0 && wj > 0.0) {
        let gj = FMG[gInOff + sjSlot]; let fj = FMF[fInOff + sjSlot];
        let cj = gj / wj; let sj = fmStir(gj, fj);
        if (left) { acc = acc + fmFace(a, wb, wj, cj, cb, sj, sb, capEff); }
        else { acc = acc - fmFace(a, wb, wj, cb, cj, sb, sj, capEff); }
      }
    }
  }
  let go = gb + acc.x; let fn0 = fb + acc.y; var fo = fn0;
  if (fn0 < 0.0) { fo = 0.0; } else if (fn0 > go) { fo = go; }
  FMG[gOutOff + s] = go; FMF[fOutOff + s] = fo;
}
`;

// after the sub-steps, back to the cells from the planes the last dispatch wrote: g=2 / f=1 after an odd count, g=1 / f=0
// after an even one
const prolong = `
@compute @workgroup_size(16, 16)
fn fmix_prolong(@builtin(workgroup_id) wid: vec3<u32>, @builtin(local_invocation_id) lid: vec3<u32>) {
  let c = fmCx(wid, lid);
  let wc = (u.w + 3u) / 4u; let hc = (u.h + 3u) / 4u; let nc = wc * hc;
  let nSlots = ${FM_MAX_COMP}u * nc; let PS = u.K * nSlots; let baseFR = 3u * PS;
  let odd = (u32(u.fmIters) & 1u) == 1u;
  let gp = select(1u, 2u, odd); let fp = select(0u, 1u, odd);
  let bx = c.x >> 2u; let by = c.y >> 2u; let b = by * wc + bx;
  let validBlk = wid.x < fmN() && bx < wc && by < hc;
  // the block's fresh pigment after the exchange (summed over its components)
  if ((lid.x & 3u) == 0u && (lid.y & 3u) == 0u && validBlk) {
    let nComp = fmNComp(b);
    let fr = FMG[baseFR + c.z * nc + b];
    if (nComp == 1u) {
      let s0 = fmSlot(b, 0u);
      let g0 = FMG[c.z * nSlots + s0]; var f0 = fr; if (fr > g0) { f0 = g0; }
      FMG[baseFR + c.z * nc + b] = fr + (FMF[fp * PS + c.z * nSlots + s0] - f0);
    } else if (nComp > 1u) {
      var gBlk = 0.0;
      for (var ci = 0u; ci < nComp; ci++) { gBlk = gBlk + FMG[c.z * nSlots + fmSlot(b, ci)]; }
      var fBlk = fr; if (fr > gBlk) { fBlk = gBlk; }
      var share = 0.0; if (gBlk > 0.0) { share = fBlk / gBlk; }
      var dF = 0.0;
      for (var ci = 0u; ci < nComp; ci++) {
        let sl = fmSlot(b, ci);
        let f0 = FMG[c.z * nSlots + sl] * share;
        dF = dF + (FMF[fp * PS + c.z * nSlots + sl] - f0);
      }
      FMG[baseFR + c.z * nc + b] = fr + dF;
    }
  }
  if (!c.ok || M[c.i] != 1u) { return; }
  let wi = W[c.i]; if (!(wi > 0.0)) { return; }
  let ci = fmCompAt(fmCompLo(b), fmCompHi(b), ((c.y & 3u) << 2u) | (c.x & 3u));
  if (ci < 0) { return; }
  let sl = fmSlot(b, u32(ci));
  let o = c.z * nSlots + sl;
  let g0 = FMG[o]; let d = FMG[gp * PS + o] - g0;
  let q = c.z * u.n + c.i;
  if (d > 0.0) { G[q] = G[q] + d * (wi / FMW[sl]); }
  else if (d < 0.0) { G[q] = max(0.0, G[q] + d * (G[q] / g0)); }
}
`;

// each block's suspended pigment over its wet cells (fmV, row by row), for fmix_begin and fmix_end
const sums = `
  let c = cx(wid, lid);
  let wet = c.ok && M[c.i] == 1u;
  var g = 0.0; if (wet) { g = G[c.z * u.n + c.i]; }
  fmV[li] = g;
  workgroupBarrier();
  let wc = (u.w + 3u) / 4u; let hc = (u.h + 3u) / 4u; let nc = wc * hc;
  let PB = u.K * nc; let baseFR = 3u * u.K * (${FM_MAX_COMP}u * nc);
  let b = (c.y >> 2u) * wc + (c.x >> 2u); let o = c.z * nc + b;
  if (!((lid.x & 3u) == 0u && (lid.y & 3u) == 0u && wid.x < TL[u.ntiles] && (c.x >> 2u) < wc && (c.y >> 2u) < hc)) { return; }
  var s = 0.0;
  for (var r = 0u; r < 4u; r++) { for (var q = 0u; q < 4u; q++) { s = s + fmV[(lid.y + r) * 16u + lid.x + q]; } }
  let id = f32(atomicLoad(&CTR[15]));
`;

export const filmMixWgsl = () => `
// ---- the film's wet-in-wet spreading (film-mix.mjs) ----
@group(0) @binding(60) var<storage, read_write> FMW: array<f32>;         // per-component water (8 * nc static slots)
@group(0) @binding(61) var<storage, read_write> FMA: array<vec4<f32>>;   // per-block 4 faces x 4 unscaled micro-face weights (4 * nc)
@group(0) @binding(62) var<storage, read_write> FMG: array<f32>;         // 3 per-slot planes (g0,gA,gB) + 3 block planes (FR,GE,ST)
@group(0) @binding(63) var<storage, read_write> FMT: array<atomic<u32>>; // tile tables + per-block (compLo, compHi, nComp)
@group(0) @binding(64) var<storage, read_write> FMF: array<f32>;         // 2 per-slot fresh-pigment planes (fA,fB)
fn fmWeight(h: f32) -> f32 { let x = h / u.fmHalf; let x3 = (x * x) * x; return (x3 / (1.0 + x3)) * h; }
fn fmN() -> u32 { return atomicLoad(&FMT[3u * u.ntiles]); }
fn fmTile(a: u32) -> u32 { return atomicLoad(&FMT[2u * u.ntiles + a]); }
fn fmBlkBase() -> u32 { return 3u * u.ntiles + 1u; }
fn fmCompLo(b: u32) -> u32 { return atomicLoad(&FMT[fmBlkBase() + 3u * b]); }
fn fmCompHi(b: u32) -> u32 { return atomicLoad(&FMT[fmBlkBase() + 3u * b + 1u]); }
fn fmNComp(b: u32) -> u32 { return atomicLoad(&FMT[fmBlkBase() + 3u * b + 2u]); }
fn fmCompAt(lo: u32, hi: u32, bit: u32) -> i32 {
  var nib = 0u;
  if (bit < 8u) { nib = (lo >> (bit * 4u)) & 15u; } else { nib = (hi >> ((bit - 8u) * 4u)) & 15u; }
  return i32(nib) - 1;
}
fn fmSlot(b: u32, c: u32) -> u32 { return b * ${FM_MAX_COMP}u + c; }
fn fmBBit(d: u32, t: u32) -> u32 { if (d == 0u) { return t << 2u; } if (d == 1u) { return t; } if (d == 2u) { return (t << 2u) | 3u; } return 12u + t; }
fn fmJBit(d: u32, t: u32) -> u32 { if (d == 0u) { return (t << 2u) | 3u; } if (d == 1u) { return 12u + t; } if (d == 2u) { return t << 2u; } return t; }
fn fmFlood4x4(seed: u32, m: u32) -> u32 {
  var r = seed & m;
  for (var i = 0u; i < 15u; i++) {
    let next = (r | (((r & 0x7777u) << 1u) | ((r & 0xEEEEu) >> 1u) | ((r << 4u) & 0xFFFFu) | (r >> 4u))) & m;
    if (next == r) { break; }
    r = next;
  }
  return r;
}
// a cell of the a-th tile the exchange runs on (cx() for that list)
fn fmCx(wid: vec3<u32>, lid: vec3<u32>) -> Cx {
  if (wid.x >= fmN()) { return Cx(0u, 0u, 0u, 0u, false); }
  let t = fmTile(wid.x);
  let x = (t % u.tw) * 16u + lid.x; let y = (t / u.tw) * 16u + lid.y;
  return Cx(y * u.w + x, x, y, klAt(wid.y), x < u.w && y < u.h);
}
// whether the exchange runs on the tile of block (bx, by) this step
fn fmRuns(bx: u32, by: u32) -> bool { return atomicLoad(&FMT[u.ntiles + (by >> 2u) * u.tw + (bx >> 2u)]) == atomicLoad(&CTR[15]); }
// the tiles the exchange runs on this step: the step's tiles in the ring around one holding a stirred block
@compute @workgroup_size(256)
fn fmix_args(@builtin(local_invocation_index) li: u32) {
  let st = atomicLoad(&CTR[15]); let nt = u.ntiles; let n = TL[nt];
  for (var a = li; a < n; a = a + 256u) {
    let t = TL[a]; let tx = t % u.tw; let ty = t / u.tw; var near = false;
    for (var y = max(ty, 1u) - 1u; y <= ty + 1u && y < u.th; y++) {
      for (var x = max(tx, 1u) - 1u; x <= tx + 1u && x < u.tw; x++) { if (atomicLoad(&FMT[y * u.tw + x]) == st) { near = true; } }
    }
    if (near) { atomicStore(&FMT[nt + t], st); let r = atomicAdd(&FMT[3u * nt], 1u); atomicStore(&FMT[2u * nt + r], t); }
  }
  storageBarrier(); workgroupBarrier();
  if (li == 0u) {
    let nr = atomicLoad(&FMT[3u * nt]);
    ARGS[18] = nr; ARGS[19] = u.nAct; ARGS[20] = 1u;
  }
}
// a new step the film moves in (none in a dry), after the step's tile list: its number, the dispatch of fmix_begin and
// fmix_end, and an empty run list
@compute @workgroup_size(1)
fn fmix_tick() {
  atomicAdd(&CTR[15], 1u);
  atomicStore(&FMT[3u * u.ntiles], 0u);
  ARGS[21] = ARGS[3]; ARGS[22] = u.nAct; ARGS[23] = 1u;
}
var<workgroup> fmV: array<f32, 256>;
var<workgroup> fmL: array<f32, 256>;
var<workgroup> fmU: array<f32, 256>;
var<workgroup> fmR: array<f32, 256>;
var<workgroup> fmD: array<f32, 256>;

// Partition each block's W > 0 cells into 4-connected components (0..8), sum component water into FMW, and record micro-faces in FMA.
@compute @workgroup_size(16, 16)
fn fmix_blocks(@builtin(workgroup_id) wid: vec3<u32>, @builtin(local_invocation_id) lid: vec3<u32>, @builtin(local_invocation_index) li: u32) {
  if (wid.y != 0u) { return; }
  let c = fmCx(wid, lid);
  let wet = c.ok && M[c.i] == 1u;
  var v = 0.0; var fl = 0.0; var fu = 0.0; var fr = 0.0; var fd = 0.0;
  if (wet) {
    let i = c.i; let wi = W[i];
    if (wi > 0.0) {
      v = wi;
      if ((c.x & 3u) == 0u && c.x > 0u && M[i - 1u] == 1u) { let wj = W[i - 1u]; if (wj > 0.0) { fl = fmWeight(min(wi, wj)); } }
      if ((c.y & 3u) == 0u && c.y > 0u && M[i - u.w] == 1u) { let wj = W[i - u.w]; if (wj > 0.0) { fu = fmWeight(min(wi, wj)); } }
      if ((c.x & 3u) == 3u && c.x < u.w - 1u && M[i + 1u] == 1u) { let wj = W[i + 1u]; if (wj > 0.0) { fr = fmWeight(min(wi, wj)); } }
      if ((c.y & 3u) == 3u && c.y < u.h - 1u && M[i + u.w] == 1u) { let wj = W[i + u.w]; if (wj > 0.0) { fd = fmWeight(min(wi, wj)); } }
    }
  }
  fmV[li] = v; fmL[li] = fl; fmU[li] = fu; fmR[li] = fr; fmD[li] = fd;
  workgroupBarrier();
  let wc = (u.w + 3u) / 4u; let hc = (u.h + 3u) / 4u; let nc = wc * hc;
  let bx = c.x >> 2u; let by = c.y >> 2u; let b = by * wc + bx;
  let lead = (lid.x & 3u) == 0u && (lid.y & 3u) == 0u && wid.x < fmN() && bx < wc && by < hc;
  if (!lead) { return; }
  var m16 = 0u;
  for (var r = 0u; r < 4u; r++) { for (var q = 0u; q < 4u; q++) {
    if (fmV[(lid.y + r) * 16u + lid.x + q] > 0.0) { m16 = m16 | (1u << (r * 4u + q)); }
  } }
  var rem = m16; var nComp = 0u; var lo = 0u; var hi = 0u;
  while (rem != 0u) {
    let comp = fmFlood4x4(rem & (~rem + 1u), m16);
    let nib = nComp + 1u;
    for (var bit = 0u; bit < 16u; bit++) {
      if ((comp & (1u << bit)) != 0u) {
        if (bit < 8u) { lo = lo | (nib << (bit * 4u)); } else { hi = hi | (nib << ((bit - 8u) * 4u)); }
      }
    }
    nComp = nComp + 1u;
    rem = rem ^ comp;
  }
  let off = fmBlkBase() + 3u * b;
  atomicStore(&FMT[off], lo);
  atomicStore(&FMT[off + 1u], hi);
  atomicStore(&FMT[off + 2u], nComp);
  for (var ci = 0u; ci < nComp; ci++) {
    var sw = 0.0;
    for (var r = 0u; r < 4u; r++) { for (var q = 0u; q < 4u; q++) {
      if (fmCompAt(lo, hi, r * 4u + q) == i32(ci)) { sw = sw + fmV[(lid.y + r) * 16u + lid.x + q]; }
    } }
    FMW[fmSlot(b, ci)] = sw;
  }
  if (nComp == 0u) { FMW[fmSlot(b, 0u)] = 0.0; }
  var al = vec4<f32>(fmL[lid.y * 16u + lid.x], fmL[(lid.y + 1u) * 16u + lid.x], fmL[(lid.y + 2u) * 16u + lid.x], fmL[(lid.y + 3u) * 16u + lid.x]);
  var au = vec4<f32>(fmU[lid.y * 16u + lid.x], fmU[lid.y * 16u + lid.x + 1u], fmU[lid.y * 16u + lid.x + 2u], fmU[lid.y * 16u + lid.x + 3u]);
  var ar = vec4<f32>(fmR[lid.y * 16u + lid.x + 3u], fmR[(lid.y + 1u) * 16u + lid.x + 3u], fmR[(lid.y + 2u) * 16u + lid.x + 3u], fmR[(lid.y + 3u) * 16u + lid.x + 3u]);
  var ad = vec4<f32>(fmD[(lid.y + 3u) * 16u + lid.x], fmD[(lid.y + 3u) * 16u + lid.x + 1u], fmD[(lid.y + 3u) * 16u + lid.x + 2u], fmD[(lid.y + 3u) * 16u + lid.x + 3u]);
  if ((bx & 3u) == 0u && bx > 0u && !fmRuns(bx - 1u, by)) { al = vec4<f32>(0.0); }
  if ((by & 3u) == 0u && by > 0u && !fmRuns(bx, by - 1u)) { au = vec4<f32>(0.0); }
  if ((bx & 3u) == 3u && bx + 1u < wc && !fmRuns(bx + 1u, by)) { ar = vec4<f32>(0.0); }
  if ((by & 3u) == 3u && by + 1u < hc && !fmRuns(bx, by + 1u)) { ad = vec4<f32>(0.0); }
  FMA[4u * b] = al; FMA[4u * b + 1u] = au; FMA[4u * b + 2u] = ar; FMA[4u * b + 3u] = ad;
}

// Each component's suspended pigment and initial fresh pigment (per active pigment slot).
@compute @workgroup_size(16, 16)
fn fmix_restrict(@builtin(workgroup_id) wid: vec3<u32>, @builtin(local_invocation_id) lid: vec3<u32>, @builtin(local_invocation_index) li: u32) {
  let c = fmCx(wid, lid);
  let wet = c.ok && M[c.i] == 1u;
  var g = 0.0;
  if (wet && W[c.i] > 0.0) { g = G[c.z * u.n + c.i]; }
  fmV[li] = g;
  workgroupBarrier();
  let wc = (u.w + 3u) / 4u; let hc = (u.h + 3u) / 4u; let nc = wc * hc;
  let bx = c.x >> 2u; let by = c.y >> 2u; let b = by * wc + bx;
  let lead = (lid.x & 3u) == 0u && (lid.y & 3u) == 0u && wid.x < fmN() && bx < wc && by < hc;
  if (!lead) { return; }
  let nComp = fmNComp(b);
  let nSlots = ${FM_MAX_COMP}u * nc; let PS = u.K * nSlots; let baseFR = 3u * PS;
  let fr = FMG[baseFR + c.z * nc + b];
  if (nComp == 0u) {
    let s0 = fmSlot(b, 0u);
    FMG[c.z * nSlots + s0] = 0.0; FMG[PS + c.z * nSlots + s0] = 0.0; FMF[c.z * nSlots + s0] = 0.0;
    return;
  }
  if (nComp == 1u) {
    var s = 0.0;
    for (var r = 0u; r < 4u; r++) { for (var q = 0u; q < 4u; q++) { s = s + fmV[(lid.y + r) * 16u + lid.x + q]; } }
    let s0 = fmSlot(b, 0u);
    FMG[c.z * nSlots + s0] = s; FMG[PS + c.z * nSlots + s0] = s;
    var f0 = fr; if (fr > s) { f0 = s; }
    FMF[c.z * nSlots + s0] = f0;
    return;
  }
  let lo = fmCompLo(b); let hi = fmCompHi(b);
  var gBlk = 0.0;
  for (var ci = 0u; ci < nComp; ci++) {
    var sg = 0.0;
    for (var r = 0u; r < 4u; r++) { for (var q = 0u; q < 4u; q++) {
      if (fmCompAt(lo, hi, r * 4u + q) == i32(ci)) { sg = sg + fmV[(lid.y + r) * 16u + lid.x + q]; }
    } }
    let sl = fmSlot(b, ci);
    FMG[c.z * nSlots + sl] = sg;
    FMG[PS + c.z * nSlots + sl] = sg;
    gBlk = gBlk + sg;
  }
  var fBlk = fr; if (fr > gBlk) { fBlk = gBlk; }
  var share = 0.0; if (gBlk > 0.0) { share = fBlk / gBlk; }
  for (var ci = 0u; ci < nComp; ci++) {
    let sl = fmSlot(b, ci);
    FMF[c.z * nSlots + sl] = FMG[c.z * nSlots + sl] * share;
  }
}

// the start of a step: paint come in since the end of the last step is fresh; a block outside that step's tiles is all
// fresh; a loss takes fresh and old alike.
@compute @workgroup_size(16, 16)
fn fmix_begin(@builtin(workgroup_id) wid: vec3<u32>, @builtin(local_invocation_id) lid: vec3<u32>, @builtin(local_invocation_index) li: u32) {
${sums}
  let ge = FMG[baseFR + PB + o]; var F = 0.0;
  if (FMG[baseFR + 2u * PB + o] != id - 1.0) { F = s; }
  else { let gain = s - ge; if (gain > 0.0) { F = FMG[baseFR + o] + gain; } else if (ge > 0.0) { F = FMG[baseFR + o] * (s / ge); } }
  if (F > s) { F = s; }
  if (F < ${F(FM_STILL)} * s) { F = 0.0; }
  FMG[baseFR + o] = F; FMG[baseFR + 2u * PB + o] = -1.0;
  if (F > 0.0) { atomicStore(&FMT[TL[wid.x]], atomicLoad(&CTR[15])); }
}

// the end of a step: each block the step began with keeps its suspended pigment, and its stir decays for the step
@compute @workgroup_size(16, 16)
fn fmix_end(@builtin(workgroup_id) wid: vec3<u32>, @builtin(local_invocation_id) lid: vec3<u32>, @builtin(local_invocation_index) li: u32) {
${sums}
  if (FMG[baseFR + 2u * PB + o] != -1.0) { return; }
  var F = FMG[baseFR + o]; if (F > s) { F = s; }
  FMG[baseFR + o] = F * u.fmKeep; FMG[baseFR + PB + o] = s; FMG[baseFR + 2u * PB + o] = id;
}

// the dry over (stepfull.mjs dryEnd; the film is still through it): no pigment is fresh, and the next step takes what
// stands as laid, each block's suspended pigment over its wet cells, row by row, as the last step's (film-mix.mjs
// filmMixWake).
@compute @workgroup_size(64)
fn fmix_wake(@builtin(global_invocation_id) gid: vec3<u32>) {
  let wc = (u.w + 3u) / 4u; let nc = wc * ((u.h + 3u) / 4u); let PB = u.K * nc; if (gid.x >= PB) { return; }
  let baseFR = 3u * u.K * (${FM_MAX_COMP}u * nc);
  let k = gid.x / nc; let b = gid.x % nc; let x0 = (b % wc) * 4u; let y0 = (b / wc) * 4u;
  var s = 0.0;
  for (var y = y0; y < y0 + 4u && y < u.h; y++) {
    for (var x = x0; x < x0 + 4u && x < u.w; x++) { let i = y * u.w + x; if (M[i] == 1u) { s = s + G[k * u.n + i]; } }
  }
  FMG[baseFR + gid.x] = 0.0; FMG[baseFR + PB + gid.x] = s; FMG[baseFR + 2u * PB + gid.x] = f32(atomicLoad(&CTR[15]));
}

fn fmStir(g: f32, f: f32) -> f32 { if (g > 0.0) { return f / g; } return 0.0; }
fn fmFace(a: f32, wb: f32, wj: f32, cl: f32, cr: f32, sl: f32, sr: f32, capEff: f32) -> vec2<f32> {
  let q = min((u.fmRate * a) * max(sl, sr), capEff * min(wb, wj));
  let flux = q * (cl - cr);
  return vec2<f32>(flux, flux * select(sr, sl, flux > 0.0));
}
${subStepKernel('fmix_ab', '1u', '0u', '2u', '1u')}${subStepKernel('fmix_ba', '2u', '1u', '1u', '0u')}${prolong}`;
