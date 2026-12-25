// Browser-safe WGSL kernels for GPU-resident pinned-edge geometry and drying pressure.
// Keeps box discovery, contact-line quadrature, chamfer/dryShare weights, 4-connected
// component gauges, double-single defect correction and EFL/EFG assembly on the GPU,
// eliminating per-cell EFP/flux/pressure readbacks and CPU fallbacks in efRefreshNow.
// Every compute entry point stays within Metal's 10-storage-buffer limit.
import { EF_BMAX, EF_TAIL } from './edge-feed-wgsl.mjs';

export const EF_PRE_BMAX = 1024;
export const EF_BOX_HEADER_WORDS = 16;
export const EF_BOX_RAW_OFFSET = EF_BOX_HEADER_WORDS;
export const EF_BOX_FEED_WORDS = 10;
export const EF_BOX_FEED_OFFSET = EF_BOX_RAW_OFFSET + EF_PRE_BMAX * 4;
export const EF_BOX_STACK_OFFSET = EF_BOX_FEED_OFFSET + EF_BMAX * EF_BOX_FEED_WORDS;
export const EF_BOX_READ_WORDS = EF_BOX_FEED_OFFSET + EF_BMAX * EF_BOX_FEED_WORDS;

/** Words required for the sheet-wide box discovery buffer (BOX_DATA). */
export function efBoxDataWords(nt32) {
  return EF_BOX_STACK_OFFSET + Math.max(16, nt32);
}

// ---- Sheet-wide box discovery, merging (fixed-point, no late-merge overlap), water filter & footprint hash ----
export const efBoxDiscoveryWgsl = `
struct BoxU {
  w: u32, h: u32, n: u32, tw32: u32,
  th32: u32, nt32: u32, margin: u32, holeSpan: u32,
  hasResist: u32, pad0: u32, pad1: u32, pad2: u32,
}
const EF_BMAX: u32 = ${EF_BMAX}u;
const EF_PRE_BMAX: u32 = ${EF_PRE_BMAX}u;
const EF_TAIL: u32 = ${EF_TAIL}u;
const EF_NONE: u32 = 0xffffffffu;
const RAW_OFF: u32 = ${EF_BOX_RAW_OFFSET}u;
const FEED_OFF: u32 = ${EF_BOX_FEED_OFFSET}u;
const FEED_STRIDE: u32 = ${EF_BOX_FEED_WORDS}u;
const STACK_OFF: u32 = ${EF_BOX_STACK_OFFSET}u;

@group(0) @binding(0) var<uniform> bu: BoxU;
@group(0) @binding(1) var<storage, read> M: array<u32>;
@group(0) @binding(2) var<storage, read> EVER: array<u32>;
@group(0) @binding(3) var<storage, read> S: array<f32>;
@group(0) @binding(4) var<storage, read> PAPER: array<vec4<f32>>;
@group(0) @binding(5) var<storage, read_write> TILE_SUM: array<u32>;
@group(0) @binding(6) var<storage, read_write> BOX_DATA: array<atomic<u32>>;
@group(0) @binding(7) var<storage, read> EFP: array<u32>;
@group(0) @binding(8) var<storage, read> RESIST: array<u32>;
@group(0) @binding(9) var<storage, read_write> EFB: array<atomic<u32>>;

// Initialize BOX_DATA header before tile scan.
@compute @workgroup_size(1)
fn ef_box_clear() {
  atomicStore(&BOX_DATA[0], 0u);
  atomicStore(&BOX_DATA[1], 0u);
  atomicStore(&BOX_DATA[2], 0u);
  atomicStore(&BOX_DATA[3], 0u);
  atomicStore(&BOX_DATA[4], 0u);
  atomicStore(&BOX_DATA[5], EF_NONE);
  atomicStore(&BOX_DATA[6], EF_NONE);
  atomicStore(&BOX_DATA[7], 0u);
  atomicStore(&BOX_DATA[8], 0u);
}

var<workgroup> tsLoc: array<atomic<u32>, 7>;
// One 16x16 workgroup per 32x32 tile (each thread inspects 2x2 cells).
// Storage bindings: M, EVER, S, PAPER, TILE_SUM, BOX_DATA (6 <= 10).
@compute @workgroup_size(16, 16)
fn ef_tile_scan(
  @builtin(workgroup_id) wid: vec3<u32>,
  @builtin(local_invocation_id) lid: vec3<u32>,
  @builtin(local_invocation_index) li: u32,
) {
  let tx = wid.x; let ty = wid.y;
  if (tx >= bu.tw32 || ty >= bu.th32) { return; }
  if (li < 7u) {
    atomicStore(&tsLoc[li], select(0u, EF_NONE, li == 1u || li == 2u));
  }
  workgroupBarrier();
  let bx = tx * 32u + lid.x * 2u;
  let by = ty * 32u + lid.y * 2u;
  var hasDamp = 0u;
  var lx0 = EF_NONE; var ly0 = EF_NONE; var lx1 = 0u; var ly1 = 0u;
  var lFoot = 0u; var lFootDamp = 0u;
  for (var dy = 0u; dy < 2u; dy++) {
    let y = by + dy;
    if (y >= bu.h) { continue; }
    let row = y * bu.w;
    for (var dx = 0u; dx < 2u; dx++) {
      let x = bx + dx;
      if (x >= bu.w) { continue; }
      let i = row + x;
      let mi = M[i] == 1u;
      let ei = EVER[i] == 1u;
      let di = mi || S[i] > 0.02 * PAPER[i].x;
      if (mi || ei) {
        lFoot += 1u;
        if (di) { lFootDamp += 1u; }
      }
      if (di) {
        hasDamp = 1u;
        lx0 = min(lx0, x); ly0 = min(ly0, y);
        lx1 = max(lx1, x); ly1 = max(ly1, y);
      }
    }
  }
  if (hasDamp != 0u) {
    atomicStore(&tsLoc[0], 1u);
    atomicMin(&tsLoc[1], lx0); atomicMin(&tsLoc[2], ly0);
    atomicMax(&tsLoc[3], lx1); atomicMax(&tsLoc[4], ly1);
  }
  if (lFoot != 0u) { atomicAdd(&tsLoc[5], lFoot); }
  if (lFootDamp != 0u) { atomicAdd(&tsLoc[6], lFootDamp); }
  workgroupBarrier();
  if (li == 0u) {
    let t = ty * bu.tw32 + tx;
    let base = t * 8u;
    let d = atomicLoad(&tsLoc[0]);
    let x0 = atomicLoad(&tsLoc[1]); let y0 = atomicLoad(&tsLoc[2]);
    let x1 = atomicLoad(&tsLoc[3]); let y1 = atomicLoad(&tsLoc[4]);
    TILE_SUM[base] = d;
    TILE_SUM[base + 1u] = x0; TILE_SUM[base + 2u] = y0;
    TILE_SUM[base + 3u] = x1; TILE_SUM[base + 4u] = y1;
    TILE_SUM[base + 5u] = EF_NONE;
    TILE_SUM[base + 6u] = 0u;
    TILE_SUM[base + 7u] = 0u;
    let ft = atomicLoad(&tsLoc[5]);
    let fd = atomicLoad(&tsLoc[6]);
    if (ft != 0u) { atomicAdd(&BOX_DATA[3], ft); }
    if (fd != 0u) { atomicAdd(&BOX_DATA[4], fd); }
    if (d != 0u) {
      atomicMin(&BOX_DATA[5], x0); atomicMin(&BOX_DATA[6], y0);
      atomicMax(&BOX_DATA[7], x1); atomicMax(&BOX_DATA[8], y1);
    }
  }
}

fn boxOverlap(a: u32, b: u32) -> bool {
  let A = RAW_OFF + a * 4u;
  let B = RAW_OFF + b * 4u;
  let ax0 = atomicLoad(&BOX_DATA[A]); let ay0 = atomicLoad(&BOX_DATA[A + 1u]);
  let ax1 = atomicLoad(&BOX_DATA[A + 2u]); let ay1 = atomicLoad(&BOX_DATA[A + 3u]);
  let bx0 = atomicLoad(&BOX_DATA[B]); let by0 = atomicLoad(&BOX_DATA[B + 1u]);
  let bx1 = atomicLoad(&BOX_DATA[B + 2u]); let by1 = atomicLoad(&BOX_DATA[B + 3u]);
  return ax0 <= bx1 && bx0 <= ax1 && ay0 <= by1 && by0 <= ay1;
}

var<workgroup> bmCounts: array<u32, 256>;
var<workgroup> bmTotal: u32;
// 8-connected clustering of damp 32x32 tiles, growth by margin, and fixed-point
// box merging (restarting from i = 0 after any merge so late merges can never
// leave overlapping boxes or cause duplicate cell scheduling).
// Storage bindings: TILE_SUM, BOX_DATA (2 <= 10).
@compute @workgroup_size(256)
fn ef_box_merge(@builtin(local_invocation_index) li: u32) {
  let nt = bu.nt32;
  let tw = bu.tw32;
  let th = bu.th32;
  let span = (nt + 255u) / 256u;
  let ra = min(nt, li * span);
  let re = min(nt, ra + span);
  var wc = 0u;
  for (var t = ra; t < re; t++) {
    if (TILE_SUM[t * 8u] != 0u) { wc += 1u; }
  }
  bmCounts[li] = wc;
  workgroupBarrier();
  if (li == 0u) {
    var acc = 0u;
    for (var k = 0u; k < 256u; k++) {
      let c = bmCounts[k];
      bmCounts[k] = acc;
      acc += c;
    }
    bmTotal = acc;
  }
  workgroupBarrier();
  var wo = bmCounts[li];
  for (var t = ra; t < re; t++) {
    if (TILE_SUM[t * 8u] != 0u) {
      TILE_SUM[wo * 8u + 6u] = t;
      wo += 1u;
    }
  }
  storageBarrier(); workgroupBarrier();
  if (li != 0u) { return; }
  let nw = bmTotal;
  var nb = 0u;
  var overflow = 0u;
  let m = bu.margin;
  for (var wIdx = 0u; wIdx < nw; wIdx++) {
    let t0 = TILE_SUM[wIdx * 8u + 6u];
    if (TILE_SUM[t0 * 8u + 5u] != EF_NONE) { continue; }
    if (nb >= EF_PRE_BMAX) { overflow = 1u; break; }
    var top = 0u;
    atomicStore(&BOX_DATA[STACK_OFF], t0);
    top = 1u;
    TILE_SUM[t0 * 8u + 5u] = nb;
    var ax = EF_NONE; var ay = EF_NONE; var bx = 0u; var by = 0u;
    while (top > 0u) {
      top -= 1u;
      let q = atomicLoad(&BOX_DATA[STACK_OFF + top]);
      let r = q * 8u;
      ax = min(ax, TILE_SUM[r + 1u]); ay = min(ay, TILE_SUM[r + 2u]);
      bx = max(bx, TILE_SUM[r + 3u]); by = max(by, TILE_SUM[r + 4u]);
      let qx = i32(q % tw); let qy = i32(q / tw);
      for (var dy = -1; dy <= 1; dy++) {
        for (var dx = -1; dx <= 1; dx++) {
          let xx = qx + dx; let yy = qy + dy;
          if (xx < 0 || yy < 0 || xx >= i32(tw) || yy >= i32(th)) { continue; }
          let v = u32(yy) * tw + u32(xx);
          let rv = v * 8u;
          if (TILE_SUM[rv] != 0u && TILE_SUM[rv + 5u] == EF_NONE) {
            TILE_SUM[rv + 5u] = nb;
            atomicStore(&BOX_DATA[STACK_OFF + top], v);
            top += 1u;
          }
        }
      }
    }
    let B = RAW_OFF + nb * 4u;
    atomicStore(&BOX_DATA[B], select(0u, ax - m, ax >= m));
    atomicStore(&BOX_DATA[B + 1u], select(0u, ay - m, ay >= m));
    atomicStore(&BOX_DATA[B + 2u], min(bu.w - 1u, bx + m));
    atomicStore(&BOX_DATA[B + 3u], min(bu.h - 1u, by + m));
    nb += 1u;
  }
  if (overflow != 0u) {
    atomicStore(&BOX_DATA[0], nb);
    atomicStore(&BOX_DATA[1], 0u);
    atomicStore(&BOX_DATA[2], 1u);
    return;
  }
  // Fixed-point merge: after any merge (i, j), restart from i = 0 so a newly
  // expanded box is re-checked against every earlier box k < i.
  var i = 0u;
  loop {
    if (i >= nb) { break; }
    var merged = false;
    for (var j = i + 1u; j < nb; j++) {
      if (!boxOverlap(i, j)) { continue; }
      let A = RAW_OFF + i * 4u;
      let Bj = RAW_OFF + j * 4u;
      atomicStore(&BOX_DATA[A], min(atomicLoad(&BOX_DATA[A]), atomicLoad(&BOX_DATA[Bj])));
      atomicStore(&BOX_DATA[A + 1u], min(atomicLoad(&BOX_DATA[A + 1u]), atomicLoad(&BOX_DATA[Bj + 1u])));
      atomicStore(&BOX_DATA[A + 2u], max(atomicLoad(&BOX_DATA[A + 2u]), atomicLoad(&BOX_DATA[Bj + 2u])));
      atomicStore(&BOX_DATA[A + 3u], max(atomicLoad(&BOX_DATA[A + 3u]), atomicLoad(&BOX_DATA[Bj + 3u])));
      for (var k = j; k + 1u < nb; k++) {
        let dst = RAW_OFF + k * 4u;
        let src = RAW_OFF + (k + 1u) * 4u;
        for (var e = 0u; e < 4u; e++) {
          atomicStore(&BOX_DATA[dst + e], atomicLoad(&BOX_DATA[src + e]));
        }
      }
      nb -= 1u;
      merged = true;
      break;
    }
    if (merged) {
      i = 0u;
      continue;
    }
    i += 1u;
  }
  atomicStore(&BOX_DATA[0], nb);
  if (nb > EF_BMAX) {
    atomicStore(&BOX_DATA[1], 0u);
    atomicStore(&BOX_DATA[2], 1u);
    return;
  }
  for (var b = 0u; b < nb; b++) {
    let src = RAW_OFF + b * 4u;
    let dst = FEED_OFF + b * FEED_STRIDE;
    atomicStore(&BOX_DATA[dst], atomicLoad(&BOX_DATA[src]));
    atomicStore(&BOX_DATA[dst + 1u], atomicLoad(&BOX_DATA[src + 1u]));
    atomicStore(&BOX_DATA[dst + 2u], atomicLoad(&BOX_DATA[src + 2u]));
    atomicStore(&BOX_DATA[dst + 3u], atomicLoad(&BOX_DATA[src + 3u]));
    for (var e = 4u; e < FEED_STRIDE; e++) {
      atomicStore(&BOX_DATA[dst + e], 0u);
    }
  }
}

fn mixA(v: u32) -> u32 {
  var x = v ^ 0x9e3779b9u;
  x = (x ^ (x >> 16u)) * 0x7feb352du;
  x = (x ^ (x >> 15u)) * 0x846ca68bu;
  return x ^ (x >> 16u);
}
fn mixB(v: u32) -> u32 {
  var x = v ^ 0x85ebca6bu;
  x = (x ^ (x >> 16u)) * 0x45d9f3bu;
  x = (x ^ (x >> 16u)) * 0x45d9f3bu;
  return x ^ (x >> 16u);
}

var<workgroup> bfActive: u32;
var<workgroup> bfWater: array<u32, 256>;
var<workgroup> bfF1: array<u32, 256>;
var<workgroup> bfF2: array<u32, 256>;
var<workgroup> bfH1: array<u32, 256>;
var<workgroup> bfH2: array<u32, 256>;
// Inspect each merged box's halo in parallel: check surface water (W > 0 in box)
// and compute commutative/associative 64-bit footprint and box-halo hashes.
// Dispatch: (16, EF_BMAX, 1). Storage bindings: EFP, RESIST, BOX_DATA (3 <= 10).
@compute @workgroup_size(256)
fn ef_box_filter(
  @builtin(workgroup_id) wid: vec3<u32>,
  @builtin(num_workgroups) nwg: vec3<u32>,
  @builtin(local_invocation_index) li: u32,
) {
  let b = wid.y;
  if (li == 0u) {
    bfActive = select(0u, 1u, b < atomicLoad(&BOX_DATA[0]) && atomicLoad(&BOX_DATA[2]) == 0u);
  }
  if (workgroupUniformLoad(&bfActive) == 0u) { return; }
  let rec = FEED_OFF + b * FEED_STRIDE;
  let x0 = atomicLoad(&BOX_DATA[rec]);
  let y0 = atomicLoad(&BOX_DATA[rec + 1u]);
  let x1 = atomicLoad(&BOX_DATA[rec + 2u]);
  let y1 = atomicLoad(&BOX_DATA[rec + 3u]);
  let g = 1u + bu.holeSpan;
  let a0 = select(0u, x0 - g, x0 >= g);
  let b0 = select(0u, y0 - g, y0 >= g);
  let a1 = min(bu.w - 1u, x1 + g);
  let b1 = min(bu.h - 1u, y1 + g);
  let hw = a1 - a0 + 1u;
  let hh = b1 - b0 + 1u;
  let total = hw * hh;
  let tid = wid.x * 256u + li;
  let stride = nwg.x * 256u;
  var hasW = 0u;
  var f1 = 0u; var f2 = 0u;
  var h1 = 0u; var h2 = 0u;
  for (var q = tid; q < total; q += stride) {
    let x = a0 + (q % hw);
    let y = b0 + (q / hw);
    let i = y * bu.w + x;
    let bits = (EFP[i >> 3u] >> (4u * (i & 7u))) & 15u;
    let inFoot = (bits & 3u) != 0u;
    let inBox = x >= x0 && x <= x1 && y >= y0 && y <= y1;
    if (inBox && (bits & 8u) != 0u) { hasW = 1u; }
    let res = inBox && bu.hasResist != 0u && RESIST[i] != 0u;
    if (inFoot) {
      h1 += mixA(i);
      h2 ^= mixB(i);
      if (inBox) {
        let key = select(i, ~i, res);
        f1 += mixA(key);
        f2 ^= mixB(key);
      }
    }
    if (res) {
      let rk = (~i) ^ 0x55aa55aau;
      h1 += mixA(rk);
      h2 ^= mixB(rk);
    }
  }
  bfWater[li] = hasW;
  bfF1[li] = f1; bfF2[li] = f2;
  bfH1[li] = h1; bfH2[li] = h2;
  workgroupBarrier();
  for (var k = 128u; k > 0u; k >>= 1u) {
    if (li < k) {
      bfWater[li] |= bfWater[li + k];
      bfF1[li] += bfF1[li + k]; bfF2[li] ^= bfF2[li + k];
      bfH1[li] += bfH1[li + k]; bfH2[li] ^= bfH2[li + k];
    }
    workgroupBarrier();
  }
  if (li == 0u) {
    if (bfWater[0] != 0u) { atomicOr(&BOX_DATA[rec + 4u], 1u); }
    if (bfF1[0] != 0u) { atomicAdd(&BOX_DATA[rec + 5u], bfF1[0]); }
    if (bfF2[0] != 0u) { atomicXor(&BOX_DATA[rec + 6u], bfF2[0]); }
    if (bfH1[0] != 0u) { atomicAdd(&BOX_DATA[rec + 7u], bfH1[0]); }
    if (bfH2[0] != 0u) { atomicXor(&BOX_DATA[rec + 8u], bfH2[0]); }
  }
}

// Compact feeding boxes (hasWater != 0) and write ef_watch baseline directly to EFB.
// Storage bindings: BOX_DATA, EFB (2 <= 10).
@compute @workgroup_size(1)
fn ef_box_finalize() {
  if (atomicLoad(&BOX_DATA[2]) != 0u) { return; }
  let nb = atomicLoad(&BOX_DATA[0]);
  var nf = 0u;
  for (var b = 0u; b < nb; b++) {
    let src = FEED_OFF + b * FEED_STRIDE;
    if (atomicLoad(&BOX_DATA[src + 4u]) == 0u) { continue; }
    if (nf != b) {
      let dst = FEED_OFF + nf * FEED_STRIDE;
      for (var e = 0u; e < FEED_STRIDE; e++) {
        atomicStore(&BOX_DATA[dst + e], atomicLoad(&BOX_DATA[src + e]));
      }
    }
    nf += 1u;
  }
  atomicStore(&BOX_DATA[1], nf);
  let foot = atomicLoad(&BOX_DATA[3]);
  let footDamp = atomicLoad(&BOX_DATA[4]);
  let bx0 = atomicLoad(&BOX_DATA[5]);
  let by0 = atomicLoad(&BOX_DATA[6]);
  let bx1 = atomicLoad(&BOX_DATA[7]);
  let by1 = atomicLoad(&BOX_DATA[8]);
  // EFB[4..15): cleared moved flag, reset watch accumulators, and new watch baseline.
  atomicStore(&EFB[4], 0u);
  atomicStore(&EFB[5], 0u);
  atomicStore(&EFB[6], EF_NONE);
  atomicStore(&EFB[7], EF_NONE);
  atomicStore(&EFB[8], 0u);
  atomicStore(&EFB[9], 0u);
  atomicStore(&EFB[10], foot);
  atomicStore(&EFB[11], bx0);
  atomicStore(&EFB[12], by0);
  atomicStore(&EFB[13], bx1);
  atomicStore(&EFB[14], by1);
  if (arrayLength(&EFB) >= EF_TAIL + 3u) {
    let fastWatch = select(0u, 1u, nb == 1u && nf == 1u && foot > 0u && footDamp == foot);
    atomicStore(&EFB[EF_TAIL], fastWatch);
    atomicStore(&EFB[EF_TAIL + 1u], 0u);
    atomicStore(&EFB[EF_TAIL + 2u], footDamp);
  }
}
`;

// ---- Per-box contact distance (all sizes, any radius including > 64), edge weights,
//      4-connected components, centroid gauges, double-single defect correction, and EFL/EFG assembly ----
/** How many corner shapes ef_contact_flux remembers (a power of two), five words each. */
export const CORNER_ENTRIES = 32768;
export const efBoxSolveWgsl = `
struct SolveU {
  w: u32, h: u32, x0: u32, y0: u32,
  cols: u32, rows: u32, fine: u32, holeSpan: u32,
  reach: u32, dmax: u32, radius: u32, samplesPerSide: u32,
  mm: f32, edgeMm: f32, edgeEvap: f32, pad: u32,
  hasResist: u32, numComps: u32, stamp: u32, useSat: u32,
  stop: f32, padA: u32, padB: u32, padC: u32,
}
@group(0) @binding(0) var<uniform> u: SolveU;

// Metal-safe double-single arithmetic (matches optical-gpu.wgsl): u.pad is 0 at runtime
// so bitcast xor prevents fast-math algebraic cancellation of Dekker error terms.
fn rounded(x: f32) -> f32 { return bitcast<f32>(bitcast<u32>(x) ^ u.pad); }
fn plus(a: f32, b: f32) -> f32 { return rounded(a + b); }
fn minus(a: f32, b: f32) -> f32 { return rounded(a - b); }
fn times(a: f32, b: f32) -> f32 { return rounded(a * b); }
fn ds(x: f32) -> vec2<f32> { return vec2<f32>(x, 0.0); }
fn dsAdd(a: vec2<f32>, b: vec2<f32>) -> vec2<f32> {
  let s = plus(a.x, b.x);
  let v = minus(s, a.x);
  let e = plus(plus(plus(minus(a.x, minus(s, v)), minus(b.x, v)), a.y), b.y);
  let h = plus(s, e);
  return vec2<f32>(h, minus(e, minus(h, s)));
}
fn dsSub(a: vec2<f32>, b: vec2<f32>) -> vec2<f32> { return dsAdd(a, -b); }
fn dsMul(a: vec2<f32>, b: vec2<f32>) -> vec2<f32> {
  let p = times(a.x, b.x);
  let e = plus(plus(plus(rounded(fma(a.x, b.x, -p)), times(a.x, b.y)), times(a.y, b.x)), times(a.y, b.y));
  let h = plus(p, e);
  return vec2<f32>(h, minus(e, minus(h, p)));
}
fn dsDiv(a: vec2<f32>, b: vec2<f32>) -> vec2<f32> {
  let q = rounded(a.x / b.x);
  let r = dsSub(a, dsMul(b, ds(q)));
  return dsAdd(ds(q), ds(rounded(plus(r.x, r.y) / b.x)));
}

fn onSheet(p: vec2<i32>) -> bool {
  return all(p >= vec2<i32>(0)) && all(p < vec2<i32>(i32(u.w), i32(u.h)));
}
fn inBox(p: vec2<i32>) -> bool {
  let rel = p - vec2<i32>(i32(u.x0), i32(u.y0));
  return all(rel >= vec2<i32>(0)) && all(rel < vec2<i32>(i32(u.cols), i32(u.rows)));
}
const DIRS = array<vec2<i32>, 4>(vec2<i32>(-1, 0), vec2<i32>(1, 0), vec2<i32>(0, -1), vec2<i32>(0, 1));

@group(0) @binding(1) var<storage, read> EFP: array<u32>;
@group(0) @binding(2) var<storage, read> RESIST: array<u32>;
@group(0) @binding(3) var<storage, read_write> sides: array<u32>;
@group(0) @binding(4) var<storage, read_write> field: array<u32>;
@group(0) @binding(5) var<storage, read_write> vertical: array<u32>;
@group(0) @binding(6) var<storage, read_write> fluxOut: array<f32>;
@group(0) @binding(7) var<storage, read_write> sat: array<u32>;
@group(0) @binding(8) var<storage, read_write> lev: array<u32>;
@group(0) @binding(9) var<storage, read_write> geo: array<f32>;
@group(0) @binding(10) var<storage, read_write> state: array<atomic<u32>>;
@group(0) @binding(11) var<storage, read_write> exBuf: array<f32>;
@group(0) @binding(12) var<storage, read_write> comp: array<atomic<u32>>;
@group(0) @binding(13) var<storage, read_write> compId: array<u32>;
@group(0) @binding(14) var<storage, read_write> compStats: array<atomic<u32>>;
@group(0) @binding(15) var<storage, read_write> compMean: array<vec4<f32>>;
@group(0) @binding(16) var<storage, read_write> maskOut: array<u32>;
@group(0) @binding(17) var<storage, read_write> rhsDs: array<vec2<f32>>;
@group(0) @binding(18) var<storage, read_write> solDs: array<vec2<f32>>;
@group(0) @binding(19) var<storage, read_write> resDs: array<vec2<f32>>;
@group(0) @binding(20) var<storage, read_write> pcgB: array<f32>;
@group(0) @binding(21) var<storage, read_write> pcgOut: array<f32>;
@group(0) @binding(22) var<storage, read_write> pcgScalar: array<f32>;
@group(0) @binding(23) var<storage, read_write> cacheCells: array<u32>;
@group(0) @binding(24) var<storage, read_write> cacheGeo: array<vec4<f32>>;
@group(0) @binding(25) var<storage, read_write> EFG: array<vec4<f32>>;
@group(0) @binding(26) var<storage, read_write> EFL: array<u32>;

fn wet(p: vec2<i32>) -> bool {
  if (!onSheet(p)) { return false; }
  let i = u32(p.y) * u.w + u32(p.x);
  return ((EFP[i >> 3u] >> (4u * (i & 7u))) & 3u) != 0u;
}
fn pinned(p: vec2<i32>) -> bool {
  if (!onSheet(p) || (inBox(p) && wet(p))) { return false; }
  if (u.holeSpan == 0u) { return true; }
  for (var d = 0u; d < 4u; d++) {
    var held = false;
    for (var k = 1u; k <= u.holeSpan; k++) {
      let q = p + DIRS[d] * i32(k);
      if (!onSheet(q)) { break; }
      if (wet(q)) { held = true; break; }
    }
    if (!held) { return true; }
  }
  return false;
}
fn gid1d(gid: vec3<u32>, nwg: vec3<u32>, wgSize: u32) -> u32 {
  return gid.x + gid.y * nwg.x * wgSize;
}

// ---- Contact distance & cell-averaged edge flux (matches contact-distance-wgsl.mjs) ----
// Storage: EFP, sides (2 <= 10).
@compute @workgroup_size(128)
fn ef_contact_faces(@builtin(global_invocation_id) gid: vec3<u32>, @builtin(num_workgroups) nwg: vec3<u32>) {
  let i = gid1d(gid, nwg, 128u);
  if (i >= u.fine) { return; }
  let p = vec2<i32>(i32(i % u.cols + u.x0), i32(i / u.cols + u.y0));
  var m = 0u;
  if (wet(p)) {
    for (var d = 0u; d < 4u; d++) {
      if (pinned(p + DIRS[d])) { m |= 1u << d; }
    }
  }
  sides[i] = m;
}
fn sideAt(x: i32, y: i32) -> u32 {
  if (x < 0 || y < 0 || x >= i32(u.cols) || y >= i32(u.rows)) { return 0u; }
  return sides[u32(y) * u.cols + u32(x)];
}
// Storage: sides, field (2 <= 10).
@compute @workgroup_size(128)
fn ef_contact_seeds(@builtin(global_invocation_id) gid: vec3<u32>, @builtin(num_workgroups) nwg: vec3<u32>) {
  let width = 2u * u.cols + 1u;
  let height = 2u * u.rows + 1u;
  let i = gid1d(gid, nwg, 128u);
  if (i >= width * height) { return; }
  let x = i % width; let y = i / width;
  let a = i32(x / 2u); let b = i32(y / 2u);
  let evenX = x % 2u == 0u; let evenY = y % 2u == 0u;
  let here = sideAt(a, b);
  var f = 0u;
  if (evenX) { f |= (here & 1u) | (sideAt(a - 1, b) & 2u); }
  if (evenY) { f |= (here & 4u) | (sideAt(a, b - 1) & 8u); }
  if (evenX && evenY) {
    f |= (sideAt(a - 1, b - 1) & 10u) | (sideAt(a, b - 1) & 1u) | (sideAt(a - 1, b) & 4u);
  }
  field[i] = f;
}
// Storage: field, vertical (2 <= 10). Used when radius <= 64.
@compute @workgroup_size(128)
fn ef_contact_vert(@builtin(global_invocation_id) gid: vec3<u32>, @builtin(num_workgroups) nwg: vec3<u32>) {
  let width = 2u * u.cols + 1u; let height = 2u * u.rows + 1u;
  let i = gid1d(gid, nwg, 128u);
  if (i >= width * height) { return; }
  let y = i / width;
  var nearest = u.radius;
  for (var d = 0u; d < u.radius; d++) {
    if ((d <= y && field[i - d * width] != 0u) || (y + d < height && field[i + d * width] != 0u)) {
      nearest = d; break;
    }
  }
  vertical[i] = nearest * nearest;
}
// Exact O(height) vertical sweep per column for radius > 64. Storage: field, vertical (2 <= 10).
@compute @workgroup_size(128)
fn ef_contact_vert_sweep(@builtin(global_invocation_id) gid: vec3<u32>, @builtin(num_workgroups) nwg: vec3<u32>) {
  let width = 2u * u.cols + 1u; let height = 2u * u.rows + 1u;
  let x = gid1d(gid, nwg, 128u);
  if (x >= width) { return; }
  var last = u.radius;
  for (var y = 0u; y < height; y++) {
    let idx = y * width + x;
    last = select(min(last + 1u, u.radius), 0u, field[idx] != 0u);
    vertical[idx] = last;
  }
  last = u.radius;
  for (var ry = 0u; ry < height; ry++) {
    let y = height - 1u - ry;
    let idx = y * width + x;
    last = select(min(last + 1u, u.radius), 0u, field[idx] != 0u);
    let d = min(vertical[idx], last);
    vertical[idx] = d * d;
  }
}
// Storage: field, vertical (2 <= 10).
@compute @workgroup_size(128)
fn ef_contact_horiz(@builtin(global_invocation_id) gid: vec3<u32>, @builtin(num_workgroups) nwg: vec3<u32>) {
  let width = 2u * u.cols + 1u; let height = 2u * u.rows + 1u;
  let i = gid1d(gid, nwg, 128u);
  if (i >= width * height) { return; }
  let x = i % width;
  var best = vertical[i];
  for (var d = 1u; d * d < best; d++) {
    if (x >= d) { best = min(best, vertical[i - d] + d * d); }
    if (x + d < width) { best = min(best, vertical[i + d] + d * d); }
  }
  field[i] = best;
}
// A cell's flux is a function of its nine distances alone, whole numbers squared, and away from a straight edge it takes up
// to 4,096 samples. A wash has the same few hundred corners everywhere, so what one has cost is kept for the painting:
// entries of (stamp, key, key, key, flux), found by hash. An entry is read only by a later dispatch than wrote it.
@group(0) @binding(27) var<storage, read_write> corners: array<atomic<u32>>;
const CORNERS = ${CORNER_ENTRIES}u;
// Storage: EFP, field, fluxOut, corners (4 <= 10).
@compute @workgroup_size(128)
fn ef_contact_flux(@builtin(global_invocation_id) gid: vec3<u32>, @builtin(num_workgroups) nwg: vec3<u32>) {
  let i = gid1d(gid, nwg, 128u);
  if (i >= u.fine) { return; }
  fluxOut[i] = 0.0;
  let x = i % u.cols; let y = i / u.cols;
  if (!wet(vec2<i32>(i32(x + u.x0), i32(y + u.y0)))) { return; }
  let width = 2u * u.cols + 1u;
  let base = 2u * y * width + 2u * x;
  let mm = u.mm; let E = u.edgeMm;
  if (0.5 * sqrt(f32(field[base + width + 1u])) * mm > E + sqrt(2.0) * mm) { return; }
  var d: array<f32, 9>;
  for (var yy = 0u; yy < 3u; yy++) {
    for (var xx = 0u; xx < 3u; xx++) {
      d[3u * yy + xx] = 0.5 * sqrt(f32(field[base + yy * width + xx]));
    }
  }
  let gx = 0.5 * (d[2] - d[0]); let gy = 0.5 * (d[6] - d[0]);
  var straight = (abs(abs(2.0 * gx) - 1.0) < 1e-12 && abs(gy) < 1e-12) ||
                 (abs(abs(2.0 * gy) - 1.0) < 1e-12 && abs(gx) < 1e-12);
  for (var yy = 0u; yy < 3u; yy++) {
    for (var xx = 0u; xx < 3u; xx++) {
      if (abs(d[3u * yy + xx] - d[0] - f32(xx) * gx - f32(yy) * gy) > 1e-12) { straight = false; }
    }
  }
  let tail = inverseSqrt(1.02);
  let norm = 2.0 * (sqrt(1.02) - sqrt(0.02)) - tail;
  if (straight) {
    let a = min(min(d[0], d[2]), min(d[6], d[8])) * mm;
    let b = max(max(d[0], d[2]), max(d[6], d[8])) * mm;
    if (a < E) {
      let c = min(b, E);
      fluxOut[i] = max(0.0, (2.0 * (sqrt(c / E + 0.02) - sqrt(a / E + 0.02)) * E - tail * (c - a)) / norm / (b - a));
    }
    return;
  }
  var slot = 0xffffffffu; var key = vec3<u32>(0u);
  if (u.radius <= 31u) {
    for (var yy = 0u; yy < 3u; yy++) { for (var xx = 0u; xx < 3u; xx++) { key[yy] |= field[base + yy * width + xx] << (10u * xx); } }
    let hash = (((((key.x * 0x9e3779b1u) ^ key.y) * 0x85ebca6bu) ^ key.z)) * 0xc2b2ae35u;
    for (var probe = 0u; probe < 4u; probe++) {
      let e = 5u * (((hash >> 12u) + probe) & (CORNERS - 1u)); let stamp = atomicLoad(&corners[e]);
      if (stamp == 0u) { if (atomicCompareExchangeWeak(&corners[e], 0u, u.stamp).exchanged) { slot = e; } break; }
      if (stamp == u.stamp) { break; }
      if (atomicLoad(&corners[e + 1u]) == key.x && atomicLoad(&corners[e + 2u]) == key.y && atomicLoad(&corners[e + 3u]) == key.z) {
        fluxOut[i] = bitcast<f32>(atomicLoad(&corners[e + 4u])); return;
      }
    }
  }
  let count = u.samplesPerSide;
  var sum = 0.0;
  for (var yy = 0u; yy < count; yy++) {
    let yq = 2.0 * (f32(yy) + 0.5) / f32(count); let ay = u32(yq); let fy = yq - f32(ay);
    for (var xx = 0u; xx < count; xx++) {
      let xq = 2.0 * (f32(xx) + 0.5) / f32(count); let ax = u32(xq); let fx = xq - f32(ax);
      let k = 3u * ay + ax;
      let dist = ((1.0 - fy) * ((1.0 - fx) * d[k] + fx * d[k + 1u]) + fy * ((1.0 - fx) * d[k + 3u] + fx * d[k + 4u])) * mm;
      if (dist < E) { sum += (inverseSqrt(dist / E + 0.02) - tail) / norm; }
    }
  }
  let flux = sum / f32(count * count); fluxOut[i] = flux;
  if (slot != 0xffffffffu) {
    atomicStore(&corners[slot + 1u], key.x); atomicStore(&corners[slot + 2u], key.y); atomicStore(&corners[slot + 3u], key.z);
    atomicStore(&corners[slot + 4u], bitcast<u32>(flux));
  }
}

// ---- Optional 2D summed-area table for dryShare when reach > 24 ----
// Storage: EFP, sat (2 <= 10).
@compute @workgroup_size(128)
fn ef_sat_rows(@builtin(global_invocation_id) gid: vec3<u32>, @builtin(num_workgroups) nwg: vec3<u32>) {
  let ly = gid1d(gid, nwg, 128u);
  if (ly >= u.rows) { return; }
  let y = i32(u.y0 + ly);
  var acc = 0u;
  for (var lx = 0u; lx < u.cols; lx++) {
    if (wet(vec2<i32>(i32(u.x0 + lx), y))) { acc += 1u; }
    sat[ly * u.cols + lx] = acc;
  }
}
// Storage: sat (1 <= 10).
@compute @workgroup_size(128)
fn ef_sat_cols(@builtin(global_invocation_id) gid: vec3<u32>, @builtin(num_workgroups) nwg: vec3<u32>) {
  let lx = gid1d(gid, nwg, 128u);
  if (lx >= u.cols) { return; }
  var acc = 0u;
  for (var ly = 0u; ly < u.rows; ly++) {
    let idx = ly * u.cols + lx;
    acc += sat[idx];
    sat[idx] = acc;
  }
}

// ---- Prepare seeds, chamfer 3/4 distance, geo propagation, ex ----
// state[0]=hasSeeds, [1]=running, [2]=activeCount, [3]=maxExBits, [4]=scaleBits,
// [5]=maxRelResBits, [6]=numComps, [7]=hasEx, [8]=normShift, [9]=nextChanged, [10]=extractCounter, [11]=unsettled.
// Storage: state (1 <= 10).
@compute @workgroup_size(1)
fn ef_state_reset() {
  for (var k = 0u; k < 16u; k++) { atomicStore(&state[k], 0u); }
  atomicStore(&state[1], 1u);
}
// Storage: state (1 <= 10).
@compute @workgroup_size(1)
fn ef_step_gate() {
  atomicStore(&state[1], atomicLoad(&state[9]));
  atomicStore(&state[9], 0u);
}
// Storage: state (1 <= 10).
@compute @workgroup_size(1)
fn ef_restart_gate() {
  // [11]: a relaxation the encoded passes left unfinished.
  atomicOr(&state[11], atomicLoad(&state[1]));
  atomicStore(&state[1], select(0u, 1u, atomicLoad(&state[0]) != 0u));
  atomicStore(&state[9], 0u);
}

// Storage: EFP, RESIST, lev, geo, state, sat (6 <= 10).
@compute @workgroup_size(256)
fn ef_prep_seeds(@builtin(global_invocation_id) gid: vec3<u32>, @builtin(num_workgroups) nwg: vec3<u32>) {
  let q = gid1d(gid, nwg, 256u);
  if (q >= u.fine) { return; }
  let lx = q % u.cols; let ly = q / u.cols;
  let x = u.x0 + lx; let y = u.y0 + ly;
  let i = y * u.w + x;
  let p = vec2<i32>(i32(x), i32(y));
  let cellActive = wet(p) && !(u.hasResist != 0u && RESIST[i] != 0u);
  if (!cellActive) {
    lev[q] = 0u;
    geo[q] = 0.0;
    return;
  }
  let isSeed = pinned(p + DIRS[0]) || pinned(p + DIRS[1]) || pinned(p + DIRS[2]) || pinned(p + DIRS[3]);
  if (!isSeed) {
    lev[q] = 0xffffffffu;
    geo[q] = 0.0;
    return;
  }
  lev[q] = 3u;
  atomicStore(&state[0], 1u);
  let r = i32(u.reach);
  let side = 2u * u.reach + 1u;
  let win = side * side;
  var wetCnt = 0u;
  let ax = max(0, i32(lx) - r);
  let ay = max(0, i32(ly) - r);
  let bx = min(i32(u.cols) - 1, i32(lx) + r);
  let by = min(i32(u.rows) - 1, i32(ly) + r);
  if (u.useSat != 0u) {
    wetCnt = sat[u32(by) * u.cols + u32(bx)];
    if (ax > 0) { wetCnt -= sat[u32(by) * u.cols + u32(ax - 1)]; }
    if (ay > 0) { wetCnt -= sat[u32(ay - 1) * u.cols + u32(bx)]; }
    if (ax > 0 && ay > 0) { wetCnt += sat[u32(ay - 1) * u.cols + u32(ax - 1)]; }
  } else {
    for (var yy = ay; yy <= by; yy++) {
      for (var xx = ax; xx <= bx; xx++) {
        if (wet(vec2<i32>(i32(u.x0) + xx, i32(u.y0) + yy))) { wetCnt += 1u; }
      }
    }
  }
  let share = f32(win - wetCnt) / f32(win);
  let t = clamp((share - 0.1) / 0.2, 0.0, 1.0);
  geo[q] = t * t * (3.0 - 2.0 * t);
}

var<workgroup> shRun: u32;
var<workgroup> shChg: atomic<u32>;
var<workgroup> shLev: array<u32, 324>;
var<workgroup> shGeo: array<f32, 324>;
// Race-free ping-pong chamfer 3/4 tile relaxation (par=0: half 0 -> half 1, par=1: half 1 -> half 0).
// Storage: lev, state (2 <= 10).
override PAR: u32 = 0u;
@compute @workgroup_size(16, 16)
fn ef_chamfer_tile(
  @builtin(workgroup_id) wid: vec3<u32>,
  @builtin(local_invocation_id) lid: vec3<u32>,
  @builtin(local_invocation_index) li: u32,
) {
  if (li == 0u) {
    shRun = select(0u, 1u, atomicLoad(&state[0]) != 0u && atomicLoad(&state[1]) != 0u);
    atomicStore(&shChg, 0u);
  }
  if (workgroupUniformLoad(&shRun) == 0u) { return; }
  let tx = wid.x * 16u; let ty = wid.y * 16u;
  let srcOff = PAR * u.fine;
  let dstOff = (1u - PAR) * u.fine;
  for (var idx = li; idx < 324u; idx += 256u) {
    let gx = i32(tx) + i32(idx % 18u) - 1;
    let gy = i32(ty) + i32(idx / 18u) - 1;
    if (gx >= 0 && gy >= 0 && gx < i32(u.cols) && gy < i32(u.rows)) {
      shLev[idx] = lev[srcOff + u32(gy) * u.cols + u32(gx)];
    } else {
      shLev[idx] = 0u;
    }
  }
  workgroupBarrier();
  let lx = tx + lid.x; let ly = ty + lid.y;
  let inB = lx < u.cols && ly < u.rows;
  let sIdx = (lid.y + 1u) * 18u + (lid.x + 1u);
  let orig = shLev[sIdx];
  var cur = orig;
  for (var it = 0u; it < 16u; it++) {
    var next = cur;
    if (inB && cur > 3u) {
      let n0 = shLev[sIdx - 1u]; if (n0 >= 3u && n0 <= u.dmax) { next = min(next, n0 + 3u); }
      let n1 = shLev[sIdx + 1u]; if (n1 >= 3u && n1 <= u.dmax) { next = min(next, n1 + 3u); }
      let n2 = shLev[sIdx - 18u]; if (n2 >= 3u && n2 <= u.dmax) { next = min(next, n2 + 3u); }
      let n3 = shLev[sIdx + 18u]; if (n3 >= 3u && n3 <= u.dmax) { next = min(next, n3 + 3u); }
      let n4 = shLev[sIdx - 19u]; if (n4 >= 3u && n4 <= u.dmax) { next = min(next, n4 + 4u); }
      let n5 = shLev[sIdx - 17u]; if (n5 >= 3u && n5 <= u.dmax) { next = min(next, n5 + 4u); }
      let n6 = shLev[sIdx + 17u]; if (n6 >= 3u && n6 <= u.dmax) { next = min(next, n6 + 4u); }
      let n7 = shLev[sIdx + 19u]; if (n7 >= 3u && n7 <= u.dmax) { next = min(next, n7 + 4u); }
      if (next > u.dmax) { next = cur; }
    }
    workgroupBarrier();
    if (inB && next < cur) { cur = next; shLev[sIdx] = cur; }
    workgroupBarrier();
  }
  if (inB) {
    lev[dstOff + ly * u.cols + lx] = cur;
    if (cur < orig) { atomicStore(&shChg, 1u); }
  }
  workgroupBarrier();
  if (li == 0u && atomicLoad(&shChg) != 0u) { atomicStore(&state[9], 1u); }
}

// Race-free ping-pong geo propagation along strictly increasing chamfer lev.
// Storage: lev, geo, state (3 <= 10).
@compute @workgroup_size(16, 16)
fn ef_geo_tile(
  @builtin(workgroup_id) wid: vec3<u32>,
  @builtin(local_invocation_id) lid: vec3<u32>,
  @builtin(local_invocation_index) li: u32,
) {
  if (li == 0u) {
    shRun = select(0u, 1u, atomicLoad(&state[0]) != 0u && atomicLoad(&state[1]) != 0u);
    atomicStore(&shChg, 0u);
  }
  if (workgroupUniformLoad(&shRun) == 0u) { return; }
  let tx = wid.x * 16u; let ty = wid.y * 16u;
  let srcOff = PAR * u.fine;
  let dstOff = (1u - PAR) * u.fine;
  for (var idx = li; idx < 324u; idx += 256u) {
    let gx = i32(tx) + i32(idx % 18u) - 1;
    let gy = i32(ty) + i32(idx / 18u) - 1;
    if (gx >= 0 && gy >= 0 && gx < i32(u.cols) && gy < i32(u.rows)) {
      let q = u32(gy) * u.cols + u32(gx);
      shLev[idx] = lev[q];
      shGeo[idx] = geo[srcOff + q];
    } else {
      shLev[idx] = 0u;
      shGeo[idx] = 0.0;
    }
  }
  workgroupBarrier();
  let lx = tx + lid.x; let ly = ty + lid.y;
  let inB = lx < u.cols && ly < u.rows;
  let sIdx = (lid.y + 1u) * 18u + (lid.x + 1u);
  let l = shLev[sIdx];
  let orig = shGeo[sIdx];
  var cur = orig;
  for (var it = 0u; it < 16u; it++) {
    var next = cur;
    if (inB && l > 3u && l <= u.dmax) {
      let l0 = shLev[sIdx - 1u]; if (l0 >= 3u && l0 < l) { next = max(next, shGeo[sIdx - 1u]); }
      let l1 = shLev[sIdx + 1u]; if (l1 >= 3u && l1 < l) { next = max(next, shGeo[sIdx + 1u]); }
      let l2 = shLev[sIdx - 18u]; if (l2 >= 3u && l2 < l) { next = max(next, shGeo[sIdx - 18u]); }
      let l3 = shLev[sIdx + 18u]; if (l3 >= 3u && l3 < l) { next = max(next, shGeo[sIdx + 18u]); }
    }
    workgroupBarrier();
    if (inB && next > cur) { cur = next; shGeo[sIdx] = cur; }
    workgroupBarrier();
  }
  if (inB) {
    geo[dstOff + ly * u.cols + lx] = cur;
    if (cur > orig) { atomicStore(&shChg, 1u); }
  }
  workgroupBarrier();
  if (li == 0u && atomicLoad(&shChg) != 0u) { atomicStore(&state[9], 1u); }
}

// Finalize lev (clear unreached 0xffffffff to 0), build ex = edgeEvap * geo * flux,
// count active cells, max(ex), and initialize 4-connected component labels.
// Storage: lev, geo, fluxOut, exBuf, comp, state (6 <= 10).
@compute @workgroup_size(256)
fn ef_build_ex(@builtin(global_invocation_id) gid: vec3<u32>, @builtin(num_workgroups) nwg: vec3<u32>) {
  let q = gid1d(gid, nwg, 256u);
  if (q >= u.fine) { return; }
  let l = lev[q];
  if (l < 3u || l > u.dmax) {
    lev[q] = 0u;
    exBuf[q] = 0.0;
    atomicStore(&comp[q], 0xffffffffu);
    return;
  }
  atomicStore(&comp[q], q);
  atomicAdd(&state[2], 1u);
  let g = geo[q];
  let e = select(0.0, u.edgeEvap * g * fluxOut[q], g > 0.0);
  exBuf[q] = e;
  if (e > 0.0) {
    atomicMax(&state[3], bitcast<u32>(e));
    atomicStore(&state[7], 1u);
  }
}

// ---- 4-connected components (Shiloach-Vishkin hook + jump) ----
// Storage: lev, comp, state (3 <= 10).
@compute @workgroup_size(256)
fn ef_cc_hook(@builtin(global_invocation_id) gid: vec3<u32>, @builtin(num_workgroups) nwg: vec3<u32>) {
  if (atomicLoad(&state[1]) == 0u) { return; }
  let q = gid1d(gid, nwg, 256u);
  if (q >= u.fine || lev[q] == 0u) { return; }
  let lx = q % u.cols; let ly = q / u.cols;
  var r1 = atomicLoad(&comp[q]);
  if (lx + 1u < u.cols && lev[q + 1u] != 0u) {
    let r2 = atomicLoad(&comp[q + 1u]);
    if (r1 != r2) {
      let lo = min(r1, r2); let hi = max(r1, r2);
      if (atomicMin(&comp[hi], lo) > lo) { atomicStore(&state[9], 1u); }
      r1 = min(r1, lo);
    }
  }
  if (ly + 1u < u.rows && lev[q + u.cols] != 0u) {
    let r2 = atomicLoad(&comp[q + u.cols]);
    if (r1 != r2) {
      let lo = min(r1, r2); let hi = max(r1, r2);
      if (atomicMin(&comp[hi], lo) > lo) { atomicStore(&state[9], 1u); }
    }
  }
}
// Storage: lev, comp, state (3 <= 10).
@compute @workgroup_size(256)
fn ef_cc_jump(@builtin(global_invocation_id) gid: vec3<u32>, @builtin(num_workgroups) nwg: vec3<u32>) {
  if (atomicLoad(&state[1]) == 0u) { return; }
  let q = gid1d(gid, nwg, 256u);
  if (q >= u.fine || lev[q] == 0u) { return; }
  let orig = atomicLoad(&comp[q]);
  var r = orig;
  for (var k = 0u; k < 16u; k++) {
    let p = atomicLoad(&comp[r]);
    if (p == r) { break; }
    r = p;
  }
  if (r != orig) {
    atomicStore(&comp[q], r);
    atomicStore(&state[9], 1u);
  }
}
// Number dense component IDs 0..numComps-1 on roots. Storage: lev, comp, compId, state (4 <= 10).
@compute @workgroup_size(256)
fn ef_cc_number(@builtin(global_invocation_id) gid: vec3<u32>, @builtin(num_workgroups) nwg: vec3<u32>) {
  let q = gid1d(gid, nwg, 256u);
  if (q >= u.fine || lev[q] == 0u) { return; }
  if (atomicLoad(&comp[q]) == q) {
    compId[q] = atomicAdd(&state[6], 1u);
  }
}
// Broadcast dense component ID to all active cells. Storage: lev, comp, compId (3 <= 10).
@compute @workgroup_size(256)
fn ef_cc_assign(@builtin(global_invocation_id) gid: vec3<u32>, @builtin(num_workgroups) nwg: vec3<u32>) {
  let q = gid1d(gid, nwg, 256u);
  if (q >= u.fine || lev[q] == 0u) { return; }
  compId[q] = compId[atomicLoad(&comp[q])];
}

// ---- Per-component exact 96-bit sink sum, 64-bit centroid sums, and gauge selection ----
// compStats layout per component c (16 atomic<u32>, stride 16):
// [0] count, [1..2] sumX (64b), [3..4] sumY (64b), [5..7] sumEx (96b fixed-point),
// [8] bestDistBits, [9] gaugeCell, [10] res2Bits (f32), [11] norm2Bits (f32).
fn atomicAdd64(base: u32, val: u32) {
  let old = atomicAdd(&compStats[base], val);
  if (old + val < old) { atomicAdd(&compStats[base + 1u], 1u); }
}
fn atomicAdd96(base: u32, vLo: u32, vHi: u32) {
  let o0 = atomicAdd(&compStats[base], vLo);
  let c0 = select(0u, 1u, o0 + vLo < o0);
  let add1 = vHi + c0;
  let o1 = atomicAdd(&compStats[base + 1u], add1);
  let c1 = select(0u, 1u, (add1 < vHi) || (o1 + add1 < o1));
  if (c1 != 0u) { atomicAdd(&compStats[base + 2u], c1); }
}
fn atomicAddF32(idx: u32, val: f32) {
  if (!(val > 0.0)) { return; }
  var old = atomicLoad(&compStats[idx]);
  loop {
    let next = bitcast<u32>(bitcast<f32>(old) + val);
    let res = atomicCompareExchangeWeak(&compStats[idx], old, next);
    if (res.exchanged) { break; }
    old = res.old_value;
  }
}
// 2 to a whole power, from its bits. A GPU may round exp2, and an M1's is off in the last place at half the whole numbers:
// a puddle's mean was then a little wrong, its pressure had no answer, and the painting stopped.
fn pow2(k: i32) -> f32 { return bitcast<f32>(u32(clamp(k, -126, 127) + 127) << 23u); }
fn pow2Scale(v: f32, shift: i32) -> f32 {
  let s1 = shift / 2;
  let s2 = shift - s1;
  return (v * pow2(s1)) * pow2(s2);
}
fn dsPow2Scale(v: vec2<f32>, shift: i32) -> vec2<f32> {
  let s1 = shift / 2;
  let s2 = shift - s1;
  return dsMul(dsMul(v, ds(pow2(s1))), ds(pow2(s2)));
}
fn u32ToDs(v: u32) -> vec2<f32> {
  return dsAdd(ds(f32(v >> 16u) * 65536.0), ds(f32(v & 0xffffu)));
}

// Storage: lev, compId, exBuf, compStats, state (5 <= 10).
@compute @workgroup_size(256)
fn ef_comp_accum(@builtin(global_invocation_id) gid: vec3<u32>, @builtin(num_workgroups) nwg: vec3<u32>) {
  let q = gid1d(gid, nwg, 256u);
  if (q >= u.fine || lev[q] == 0u) { return; }
  let c = compId[q];
  let base = c * 16u;
  let lx = q % u.cols; let ly = q / u.cols;
  atomicAdd(&compStats[base], 1u);
  atomicAdd64(base + 1u, lx);
  atomicAdd64(base + 3u, ly);
  let e = exBuf[q];
  if (e > 0.0) {
    let maxBits = atomicLoad(&state[3]);
    let expMax = i32((maxBits >> 23u) & 0xffu) - 127;
    let shift = 24 - expMax;
    let scaled = pow2Scale(e, shift);
    var hi = u32(floor(scaled));
    var lo = u32(round(max(0.0, scaled - f32(hi)) * 16777216.0));
    if (lo >= 16777216u) { hi += 1u; lo -= 16777216u; }
    let vLo = (lo & 0xffffffu) | ((hi & 0xffu) << 24u);
    let vHi = hi >> 8u;
    atomicAdd96(base + 5u, vLo, vHi);
  }
}

// Compute double-single mean sink and centroid per component.
// Storage: compStats, compMean, state (3 <= 10).
@compute @workgroup_size(256)
fn ef_comp_centroid(@builtin(global_invocation_id) gid: vec3<u32>, @builtin(num_workgroups) nwg: vec3<u32>) {
  let c = gid1d(gid, nwg, 256u);
  if (c >= u.numComps) { return; }
  let base = c * 16u;
  let cnt = atomicLoad(&compStats[base]);
  if (cnt == 0u) {
    compMean[c] = vec4<f32>(0.0);
    return;
  }
  let sx = dsAdd(dsMul(u32ToDs(atomicLoad(&compStats[base + 2u])), ds(4294967296.0)), u32ToDs(atomicLoad(&compStats[base + 1u])));
  let sy = dsAdd(dsMul(u32ToDs(atomicLoad(&compStats[base + 4u])), ds(4294967296.0)), u32ToDs(atomicLoad(&compStats[base + 3u])));
  let cntDs = u32ToDs(cnt);
  let cx = dsDiv(sx, cntDs).x;
  let cy = dsDiv(sy, cntDs).x;
  let w0 = atomicLoad(&compStats[base + 5u]);
  let w1 = atomicLoad(&compStats[base + 6u]);
  let w2 = atomicLoad(&compStats[base + 7u]);
  var meanEx = ds(0.0);
  if (w0 != 0u || w1 != 0u || w2 != 0u) {
    let maxBits = atomicLoad(&state[3]);
    let expMax = i32((maxBits >> 23u) & 0xffu) - 127;
    let shift = 24 - expMax;
    let d2 = dsMul(u32ToDs(w2), ds(18446744073709551616.0));
    let d1 = dsMul(u32ToDs(w1), ds(4294967296.0));
    let d0 = u32ToDs(w0);
    let total = dsAdd(dsAdd(d2, d1), d0);
    let sumEx = dsPow2Scale(total, -24 - shift);
    meanEx = dsDiv(sumEx, cntDs);
  }
  compMean[c] = vec4<f32>(meanEx.x, meanEx.y, cx, cy);
  atomicStore(&compStats[base + 8u], 0xffffffffu);
  atomicStore(&compStats[base + 9u], 0xffffffffu);
  atomicStore(&compStats[base + 10u], 0u);
  atomicStore(&compStats[base + 11u], 0u);
}

// Storage: lev, compId, compMean, compStats (4 <= 10).
@compute @workgroup_size(256)
fn ef_gauge_dist(@builtin(global_invocation_id) gid: vec3<u32>, @builtin(num_workgroups) nwg: vec3<u32>) {
  let q = gid1d(gid, nwg, 256u);
  if (q >= u.fine || lev[q] == 0u) { return; }
  let c = compId[q];
  let m = compMean[c];
  let dx = f32(q % u.cols) - m.z;
  let dy = f32(q / u.cols) - m.w;
  let d2 = dx * dx + dy * dy;
  atomicMin(&compStats[c * 16u + 8u], bitcast<u32>(d2));
}
// Storage: lev, compId, compMean, compStats (4 <= 10).
@compute @workgroup_size(256)
fn ef_gauge_pick(@builtin(global_invocation_id) gid: vec3<u32>, @builtin(num_workgroups) nwg: vec3<u32>) {
  let q = gid1d(gid, nwg, 256u);
  if (q >= u.fine || lev[q] == 0u) { return; }
  let c = compId[q];
  let m = compMean[c];
  let dx = f32(q % u.cols) - m.z;
  let dy = f32(q / u.cols) - m.w;
  let d2 = dx * dx + dy * dy;
  if (bitcast<u32>(d2) == atomicLoad(&compStats[c * 16u + 8u])) {
    atomicMin(&compStats[c * 16u + 9u], q);
  }
}

// Add each cell's value to its puddle's total. A 16x16 tile seldom holds more than two puddles: it sums the cells of one,
// adds that once, and does so for three puddles; a cell of a fourth goes by itself. When every cell went by itself a large
// wash spent tens of milliseconds waiting its turn at one number, more than on the pressure it was checking.
var<workgroup> wgComp: atomic<u32>;
var<workgroup> wgSum: array<f32, 256>;
fn addByPuddle(li: u32, c: u32, v: f32, word: u32) {
  var left = v;
  for (var turn = 0u; turn < 3u; turn++) {
    if (left > 0.0) { atomicMax(&wgComp, c + 1u); }
    workgroupBarrier();
    let puddle = atomicLoad(&wgComp);
    let mine = left > 0.0 && c + 1u == puddle;
    wgSum[li] = select(0.0, left, mine);
    if (mine) { left = 0.0; }
    workgroupBarrier();
    if (li % 16u == 0u) { var t = 0.0; for (var a = 0u; a < 16u; a++) { t += wgSum[li + a]; } wgSum[li] = t; }
    workgroupBarrier();
    if (li == 0u) {
      var t = 0.0; for (var a = 0u; a < 16u; a++) { t += wgSum[16u * a]; }
      if (puddle > 0u) { atomicAddF32((puddle - 1u) * 16u + word, t); }
      atomicStore(&wgComp, 0u);
    }
    workgroupBarrier();
  }
  if (left > 0.0) { atomicAddF32(c * 16u + word, left); }
}
// Build mask (0=absent, 1=unknown, 2=gauge), double-single rhs = mean_c - ex,
// zero sol, and scale-normalized per-component rhs norm squared.
// Storage: lev, compId, compStats, compMean, exBuf, maskOut, rhsDs, solDs, state (9 <= 10).
@compute @workgroup_size(256)
fn ef_init_rhs_mask(@builtin(workgroup_id) tile: vec3<u32>, @builtin(local_invocation_index) li: u32) {
  let lx = tile.x * 16u + li % 16u; let ly = tile.y * 16u + li / 16u; let q = ly * u.cols + lx;
  var n2 = 0.0;
  var c = 0u;
  if (lx < u.cols && ly < u.rows) {
    solDs[q] = ds(0.0);
    if (lev[q] == 0u) {
      maskOut[q] = 0u;
      rhsDs[q] = ds(0.0);
    } else {
      c = compId[q];
      let gCell = atomicLoad(&compStats[c * 16u + 9u]);
      maskOut[q] = select(1u, 2u, q == gCell);
      let r = dsSub(compMean[c].xy, ds(exBuf[q]));
      rhsDs[q] = r;
      let maxBits = atomicLoad(&state[3]);
      let expMax = i32((maxBits >> 23u) & 0xffu) - 127;
      let rn = pow2Scale(r.x, -expMax);
      n2 = rn * rn;
    }
  }
  addByPuddle(li, c, n2, 11u);
}

// ---- Double-single defect correction around GPU structured MG-PCG ----
// Storage: compStats, state (2 <= 10).
@compute @workgroup_size(256)
fn ef_defect_clear(@builtin(global_invocation_id) gid: vec3<u32>, @builtin(num_workgroups) nwg: vec3<u32>) {
  let c = gid1d(gid, nwg, 256u);
  if (c == 0u) {
    atomicStore(&state[4], 0u);
    atomicStore(&state[5], 0u);
  }
  if (c < u.numComps) {
    atomicStore(&compStats[c * 16u + 10u], 0u);
  }
}

var<workgroup> wgMax: array<f32, 256>;
// Compute double-single residual v = rhs - L * sol, scale = max |res|, and per-component ||v||^2.
// Storage: maskOut, compId, rhsDs, solDs, resDs, compStats, state (7 <= 10).
@compute @workgroup_size(256)
fn ef_defect(@builtin(workgroup_id) tile: vec3<u32>, @builtin(local_invocation_index) li: u32) {
  let lx = tile.x * 16u + li % 16u; let ly = tile.y * 16u + li / 16u; let q = ly * u.cols + lx;
  var v2 = 0.0;
  var c = 0u;
  var localMax = 0.0;
  if (lx < u.cols && ly < u.rows) {
    let m = maskOut[q];
    if (m == 0u) {
      resDs[q] = ds(0.0);
    } else {
      let s = solDs[q];
      var deg = 0.0;
      var nbrSum = ds(0.0);
      if (lx > 0u && maskOut[q - 1u] != 0u) { deg += 1.0; nbrSum = dsAdd(nbrSum, solDs[q - 1u]); }
      if (lx + 1u < u.cols && maskOut[q + 1u] != 0u) { deg += 1.0; nbrSum = dsAdd(nbrSum, solDs[q + 1u]); }
      if (ly > 0u && maskOut[q - u.cols] != 0u) { deg += 1.0; nbrSum = dsAdd(nbrSum, solDs[q - u.cols]); }
      if (ly + 1u < u.rows && maskOut[q + u.cols] != 0u) { deg += 1.0; nbrSum = dsAdd(nbrSum, solDs[q + u.cols]); }
      let lap = dsSub(dsMul(ds(deg), s), nbrSum);
      let v = dsSub(rhsDs[q], lap);
      let rv = select(v, ds(0.0), m == 2u);
      resDs[q] = rv;
      localMax = abs(rv.x);
      let maxBits = atomicLoad(&state[3]);
      let expMax = i32((maxBits >> 23u) & 0xffu) - 127;
      let vn = pow2Scale(v.x, -expMax);
      v2 = vn * vn;
      c = compId[q];
    }
  }
  wgMax[li] = localMax;
  addByPuddle(li, c, v2, 10u);
  if (li < 16u) { for (var a = li + 16u; a < 256u; a += 16u) { wgMax[li] = max(wgMax[li], wgMax[a]); } }
  workgroupBarrier();
  if (li == 0u) {
    for (var a = 1u; a < 16u; a++) { wgMax[0] = max(wgMax[0], wgMax[a]); }
    if (wgMax[0] > 0.0) { atomicMax(&state[4], bitcast<u32>(wgMax[0])); }
  }
}

var<workgroup> wgRel: array<f32, 256>;
// Reduce max per-component relative residual; arm or halt next MG-PCG pass in pcgScalar.
// Storage: compStats, state, pcgScalar (3 <= 10).
@compute @workgroup_size(256)
fn ef_defect_finish(@builtin(local_invocation_index) li: u32) {
  var worst = 0.0;
  for (var c = li; c < u.numComps; c += 256u) {
    let base = c * 16u;
    let res2 = bitcast<f32>(atomicLoad(&compStats[base + 10u]));
    let norm2 = bitcast<f32>(atomicLoad(&compStats[base + 11u]));
    var rel = 1e30;
    if (res2 >= 0.0 && norm2 >= 0.0) {
      rel = select(sqrt(res2 / max(norm2, 1e-30)), 0.0, res2 <= 1e-24 && norm2 <= 1e-24);
    }
    worst = max(worst, rel);
  }
  wgRel[li] = worst;
  workgroupBarrier();
  for (var k = 128u; k > 0u; k >>= 1u) {
    if (li < k) { wgRel[li] = max(wgRel[li], wgRel[li + k]); }
    workgroupBarrier();
  }
  if (li == 0u) {
    let rel = wgRel[0];
    let scale = bitcast<f32>(atomicLoad(&state[4]));
    atomicStore(&state[5], bitcast<u32>(rel));
    let run = rel > u.stop && scale > 0.0;
    pcgScalar[0] = 0.0;
    pcgScalar[1] = 0.0;
    pcgScalar[2] = 0.0;
    pcgScalar[3] = 0.0;
    pcgScalar[4] = select(0.0, 1.0, run);
    pcgScalar[6] = scale;
    pcgScalar[7] = select(0.0, 1.0, run);
  }
}

// Load scaled residual into pcgB and clear pcgOut before a GPU MG-PCG pass.
// Storage: maskOut, resDs, pcgB, pcgOut, pcgScalar, state (6 <= 10).
@compute @workgroup_size(256)
fn ef_prep_b(@builtin(global_invocation_id) gid: vec3<u32>, @builtin(num_workgroups) nwg: vec3<u32>) {
  if (pcgScalar[7] == 0.0) { return; }
  let q = gid1d(gid, nwg, 256u);
  if (q >= u.fine) { return; }
  if (q == 0u) { atomicAdd(&state[12], 1u); } // rounds that ran
  pcgOut[q] = 0.0;
  let scale = pcgScalar[6];
  pcgB[q] = select(0.0, resDs[q].x / scale, maskOut[q] == 1u && scale > 0.0);
}

// Accumulate GPU MG-PCG correction into double-single solDs.
// Storage: maskOut, pcgOut, solDs, pcgScalar (4 <= 10).
@compute @workgroup_size(256)
fn ef_update_sol(@builtin(global_invocation_id) gid: vec3<u32>, @builtin(num_workgroups) nwg: vec3<u32>) {
  if (pcgScalar[7] == 0.0) { return; }
  let q = gid1d(gid, nwg, 256u);
  if (q >= u.fine || maskOut[q] != 1u) { return; }
  solDs[q] = dsAdd(solDs[q], dsMul(ds(pcgOut[q]), ds(pcgScalar[6])));
}

// Extract compact cache entry (global cell index + vec4(ex, fxE, fyS, outgoingDemand)).
// Storage: lev, exBuf, solDs, cacheCells, cacheGeo, state (6 <= 10).
@compute @workgroup_size(256)
fn ef_extract_box(@builtin(global_invocation_id) gid: vec3<u32>, @builtin(num_workgroups) nwg: vec3<u32>) {
  let q = gid1d(gid, nwg, 256u);
  if (q >= u.fine || lev[q] == 0u) { return; }
  let lx = q % u.cols; let ly = q / u.cols;
  let i = (u.y0 + ly) * u.w + (u.x0 + lx);
  let s = solDs[q];
  var fxE = 0.0; var fxW = 0.0; var fyS = 0.0; var fyN = 0.0;
  if (lx + 1u < u.cols && lev[q + 1u] != 0u) { fxE = dsSub(s, solDs[q + 1u]).x; }
  if (lx > 0u && lev[q - 1u] != 0u) { fxW = dsSub(solDs[q - 1u], s).x; }
  if (ly + 1u < u.rows && lev[q + u.cols] != 0u) { fyS = dsSub(s, solDs[q + u.cols]).x; }
  if (ly > 0u && lev[q - u.cols] != 0u) { fyN = dsSub(solDs[q - u.cols], s).x; }
  let dem = max(0.0, fxE) + max(0.0, -fxW) + max(0.0, fyS) + max(0.0, -fyN);
  let slot = atomicAdd(&state[10], 1u);
  cacheCells[slot] = i;
  cacheGeo[slot] = vec4<f32>(exBuf[q], fxE, fyS, dem);
}

// Scatter a cached GPU box directly into EFG and EFL.
// Uses u.cols=count, u.x0=offset, u.y0=boxIndex.
// Storage: cacheCells, cacheGeo, EFG, EFL (4 <= 10).
@compute @workgroup_size(256)
fn ef_scatter_box(@builtin(global_invocation_id) gid: vec3<u32>, @builtin(num_workgroups) nwg: vec3<u32>) {
  let slot = gid1d(gid, nwg, 256u);
  if (slot >= u.cols) { return; }
  let i = cacheCells[slot];
  EFG[i] = cacheGeo[slot];
  let pos = u.x0 + slot;
  EFL[1u + 2u * pos] = i;
  EFL[2u + 2u * pos] = u.y0;
}
`;
