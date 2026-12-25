// The drying pressure of one box: conjugate gradients with a Galerkin multigrid V-cycle, in 16x16 tiles.
//
// Level 0 is the box's 5-point Neumann graph. A coarse cell covers 2x2; a cell takes 9/16 of its value from its own parent
// and 3/16, 3/16, 1/16 from the parents beside it that it is joined to, so nothing is carried across a dry gap. The large
// coarse levels are 5-point again, half the conductance their children have across each side. The small ones, where the
// cycle would otherwise lose most, are the exact products P'AP, 25 weights a cell. On ragged washes this takes 5 to 15
// iterations a round where giving each 2x2 one value takes 20 to 32.
//
// Each kernel does a whole leg of the cycle on a tile with its halo in workgroup memory (two smoothing sweeps, the residual
// and its restriction; or the correction and two sweeps), so an iteration is two dispatches a large level and five more.
//
// cell bits: 1 unknown here, 2 joined to the east, 4 joined to the south, 8/16/32 takes from the parent beside / above or
// below / across, 256.. the diagonal at level 0. x, y and cell hold every level; b and face (east, south, diagonal) start at
// level 1, full at the first small level.
const O1 = 0.56, O2 = 1.39; // Chebyshev weights for the upper three quarters of the spectrum
const TOL2 = 1e-8;          // a round ends at 1e-4 of its right side; double-single defect correction takes it on from there

// A times v at shared index i: level 0 from the join bits, the others from the stored weights.
const near0 = v => `(select(0.0, ${v}[i - 1u], (sC[i - 1u] & 2u) != 0u) + select(0.0, ${v}[i + 1u], (sC[i] & 2u) != 0u) + select(0.0, ${v}[i - 22u], (sC[i - 22u] & 4u) != 0u) + select(0.0, ${v}[i + 22u], (sC[i] & 4u) != 0u))`;
const near5 = v => `(sS[i].x * ${v}[i + 1u] + sS[i].y * ${v}[i + 22u] + sS[i - 1u].x * ${v}[i - 1u] + sS[i - 22u].y * ${v}[i - 22u])`;

const region = (halo, body) => `for (var k = li; k < ${(16 + 2 * halo) ** 2}u; k += 256u) { let i = (k / ${16 + 2 * halo}u + ${3 - halo}u) * 22u + k % ${16 + 2 * halo}u + ${3 - halo}u;
${body}
  }
  workgroupBarrier();`;

const load = (halo, zero, body) => `for (var k = li; k < ${(16 + 2 * halo) ** 2}u; k += 256u) {
    let lx = k % ${16 + 2 * halo}u + ${3 - halo}u; let ly = k / ${16 + 2 * halo}u + ${3 - halo}u; let i = ly * 22u + lx;
    let gx = i32(wid.x * 16u + lx) - 3; let gy = i32(wid.y * 16u + ly) - 3;
    var c = 0u; var q = 0u;
    if (gx >= 0 && gy >= 0 && gx < i32(L.w) && gy < i32(L.h)) { q = L.offset + u32(gy) * L.w + u32(gx); c = cell[q]; }
    sC[i] = c; ${zero}
    if ((c & 1u) != 0u) {
${body}
    }
  }
  workgroupBarrier();`;

const args = `@builtin(workgroup_id) wid: vec3<u32>, @builtin(local_invocation_index) li: u32`;
const own = `let ox = wid.x * 16u + li % 16u; let oy = wid.y * 16u + li / 16u; let oi = (li / 16u + 3u) * 22u + li % 16u + 3u;
  let mine = ox < L.w && oy < L.h && (sC[oi] & 1u) != 0u; let oq = L.offset + oy * L.w + ox;`;
// A tile's sum of value(i): sixteen rows, then the rows.
const tileSum = value => `if (li < 16u) { var t = 0.0; for (var a = 0u; a < 16u; a++) { let i = (li + 3u) * 22u + a + 3u; t += ${value}; } sT[li] = t; }
  workgroupBarrier();
  var sum = 0.0; if (li == 0u) { for (var a = 0u; a < 16u; a++) { sum += sT[a]; } }`;

const down = (A, D) => `${region(2, `    if ((sC[i] & 1u) != 0u) { let D = ${D}; sY[i] = sX[i] + ${O2} * ((sR[i] + ${A('sX')}) / D - sX[i]); } else { sY[i] = 0.0; }`)}
  ${region(1, `    if ((sC[i] & 1u) != 0u) { sX[i] = sR[i] + ${A('sY')} - ${D} * sY[i]; } else { sX[i] = 0.0; }`)}
  if (li < 64u) {
    let X = wid.x * 8u + li % 8u; let Y = wid.y * 8u + li / 8u;
    if (X < L.cw && Y < L.ch) {
      var t = 0.0;
      for (var a = 0u; a < 16u; a++) {
        let i = (2u * (li / 8u) + a / 4u + 2u) * 22u + 2u * (li % 8u) + a % 4u + 2u;
        t += share(sC[i], a % 4u, a / 4u) * sX[i];
      }
      b[L.coarse + Y * L.cw + X - L.n0] = t;
    }
  }`;

const up = (A, D) => `for (var k = li; k < 144u; k += 256u) {
    let gx = i32(wid.x * 8u + k % 12u) - 2; let gy = i32(wid.y * 8u + k / 12u) - 2; var v = 0.0;
    if (gx >= 0 && gy >= 0 && gx < i32(L.cw) && gy < i32(L.ch)) { let q = L.coarse + u32(gy) * L.cw + u32(gx); if ((cell[q] & 1u) != 0u) { v = y[q]; } }
    sG[k] = v;
  }
  workgroupBarrier();
  ${region(2, `    let c = sC[i];
    if ((c & 1u) != 0u) {
      // coarse coordinates in the 12x12 patch; odd cells lean right and down
      let lx = i % 22u + 1u; let ly = i / 22u + 1u; let g = (ly / 2u) * 12u + lx / 2u;
      let gx = select(g - 1u, g + 1u, lx % 2u == 1u); let gy = select(g - 12u, g + 12u, ly % 2u == 1u);
      sX[i] += taken(c, sG[g], sG[gx], sG[gy], sG[gy + gx - g]);
    }`)}
  ${region(1, `    if ((sC[i] & 1u) != 0u) { let D = ${D}; sY[i] = sX[i] + ${O2} * ((sR[i] + ${A('sX')}) / D - sX[i]); } else { sY[i] = 0.0; }`)}
  ${own}
  if (mine) { let i = oi; let D = ${D}; sX[i] = sY[i] + ${O1} * ((sR[i] + ${A('sY')}) / D - sY[i]); y[oq] = sX[i]; }`;

export const edgePressureWgsl = `
struct Level { offset: u32, n: u32, w: u32, h: u32, coarse: u32, cw: u32, ch: u32, tiles: u32, n0: u32, start: u32, last: u32, pad: u32, dims: array<vec4<u32>, 16> }
@group(0) @binding(0) var<uniform> L: Level;
@group(0) @binding(1) var<storage, read_write> cell: array<u32>;
@group(0) @binding(2) var<storage, read_write> face: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read_write> full: array<f32>;
@group(0) @binding(4) var<storage, read_write> r: array<f32>;
@group(0) @binding(5) var<storage, read_write> b: array<f32>;
@group(0) @binding(6) var<storage, read_write> x: array<f32>;
@group(0) @binding(7) var<storage, read_write> y: array<f32>;
@group(0) @binding(8) var<storage, read_write> p: array<f32>;
@group(0) @binding(9) var<storage, read_write> ap: array<f32>;
@group(0) @binding(10) var<storage, read_write> out: array<f32>;
@group(0) @binding(11) var<storage, read_write> part: array<vec4<f32>>;
@group(0) @binding(12) var<storage, read_write> sc: array<f32>;
@group(0) @binding(13) var<storage, read_write> inv: array<f32>;
@group(0) @binding(14) var<storage, read> mask: array<u32>;
// sc: 0 r.z, 1 alpha, 2 beta, 3 the round's |b|^2, 4 running, 5 iterations, 6 and 7 the defect kernels' scale and run flag

fn diag0(c: u32) -> f32 { return f32(c >> 8u); }
fn whole(c: u32) -> f32 { return 9.0 + f32((c >> 3u) & 1u) * 3.0 + f32((c >> 4u) & 1u) * 3.0 + f32((c >> 5u) & 1u); }
// What a fine cell gives the coarse cell whose 4x4 patch it sits in at (a, b): the inner 2x2 are its own.
fn share(c: u32, a: u32, b: u32) -> f32 {
  if ((c & 1u) == 0u) { return 0.0; }
  let ix = a == 1u || a == 2u; let iy = b == 1u || b == 2u; var w = 9.0;
  if (!ix && !iy) { w = f32((c >> 5u) & 1u); } else if (!ix) { w = 3.0 * f32((c >> 3u) & 1u); } else if (!iy) { w = 3.0 * f32((c >> 4u) & 1u); }
  return w / whole(c);
}
fn taken(c: u32, o: f32, s: f32, t: f32, d: f32) -> f32 {
  return (9.0 * o + 3.0 * f32((c >> 3u) & 1u) * s + 3.0 * f32((c >> 4u) & 1u) * t + f32((c >> 5u) & 1u) * d) / whole(c);
}

// ---- Building the levels ----
// Level 0: 0 absent, 1 unknown, 2 gauge in the mask. A face on the gauge stays in the diagonal and joins nothing.
@compute @workgroup_size(256)
fn cells(@builtin(global_invocation_id) id: vec3<u32>) {
  let q = id.x; if (q >= L.n) { return; }
  let X = q % L.w; let Y = q / L.w; var c = 0u;
  if (mask[q] == 1u) {
    var m = 0u; c = 1u;
    if (X > 0u && mask[q - 1u] != 0u) { m++; }
    if (Y > 0u && mask[q - L.w] != 0u) { m++; }
    if (X + 1u < L.w && mask[q + 1u] != 0u) { m++; if (mask[q + 1u] == 1u) { c |= 2u; } }
    if (Y + 1u < L.h && mask[q + L.w] != 0u) { m++; if (mask[q + L.w] == 1u) { c |= 4u; } }
    c |= max(m, 1u) << 8u;
  }
  cell[q] = c;
}
var<workgroup> on: atomic<u32>;
@compute @workgroup_size(16, 16)
fn tiles(${args}, @builtin(num_workgroups) nwg: vec3<u32>) {
  let X = wid.x * 16u + li % 16u; let Y = wid.y * 16u + li / 16u;
  if (X < L.w && Y < L.h && (cell[Y * L.w + X] & 1u) != 0u) { atomicStore(&on, 1u); }
  workgroupBarrier();
  if (li == 0u) { part[wid.y * nwg.x + wid.x] = vec4<f32>(0.0, 0.0, 0.0, f32(atomicLoad(&on))); }
}
// The bits of the next coarser level: unknown if a child is, joined where a child is joined across the side.
@compute @workgroup_size(256)
fn joins(@builtin(global_invocation_id) id: vec3<u32>) {
  let X = id.x % L.cw; let Y = id.x / L.cw; if (Y >= L.ch) { return; }
  var c = 0u;
  for (var a = 0u; a < 4u; a++) {
    let fx = 2u * X + a % 2u; let fy = 2u * Y + a / 2u; if (fx >= L.w || fy >= L.h) { continue; }
    let f = cell[L.offset + fy * L.w + fx]; c |= f & 1u;
    if (a % 2u == 1u) { c |= f & 2u; }
    if (a / 2u == 1u) { c |= f & 4u; }
  }
  cell[L.coarse + id.x] = c;
}
fn coarseBit(X: i32, Y: i32, bit: u32) -> bool {
  if (X < 0 || Y < 0 || X >= i32(L.cw) || Y >= i32(L.ch)) { return false; }
  return (cell[L.coarse + u32(Y) * L.cw + u32(X)] & bit) != 0u;
}
@compute @workgroup_size(256)
fn leans(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.x >= L.n) { return; }
  let q = L.offset + id.x; let c = cell[q]; if ((c & 1u) == 0u) { return; }
  let fx = id.x % L.w; let fy = id.x / L.w; let X = i32(fx / 2u); let Y = i32(fy / 2u);
  let right = fx % 2u == 1u; let low = fy % 2u == 1u; let sx = select(-1, 1, right); let sy = select(-1, 1, low);
  let ax = select(X - 1, X, right); let ay = select(Y - 1, Y, low);
  let jx = coarseBit(ax, Y, 2u); let jy = coarseBit(X, ay, 4u);
  let jd = (jx && coarseBit(X + sx, ay, 4u)) || (jy && coarseBit(ax, Y + sy, 2u));
  cell[q] = (c & ~56u) | select(0u, 8u, jx) | select(0u, 16u, jy) | select(0u, 32u, jd);
}
fn fineBits(X: i32, Y: i32) -> u32 {
  if (X < 0 || Y < 0 || X >= i32(L.w) || Y >= i32(L.h)) { return 0u; }
  return cell[L.offset + u32(Y) * L.w + u32(X)];
}
// The next coarser level with one value to a 2x2 and half the conductance, the right one for a bilinear step.
@compute @workgroup_size(256)
fn halve(@builtin(global_invocation_id) id: vec3<u32>) {
  let X = id.x % L.cw; let Y = id.x / L.cw; if (Y >= L.ch) { return; }
  var t = vec3<f32>(0.0);
  for (var a = 0u; a < 4u; a++) {
    let fx = 2u * X + a % 2u; let fy = 2u * Y + a / 2u; if (fx >= L.w || fy >= L.h) { continue; }
    let f = fineRow(L.offset + fy * L.w + fx); t.z += f.z;
    if (a % 2u == 1u) { t.x += f.x; } else { t.z -= 2.0 * f.x; }
    if (a / 2u == 1u) { t.y += f.y; } else { t.z -= 2.0 * f.y; }
  }
  face[L.coarse + id.x - L.n0] = vec4<f32>(0.5 * t, 0.0);
}
// East, south and diagonal of a cell on a 5-point level.
fn fineRow(q: u32) -> vec3<f32> {
  if (L.offset != 0u) { return face[q - L.n0].xyz; }
  let c = cell[q]; return vec3<f32>(f32((c >> 1u) & 1u), f32((c >> 2u) & 1u), diag0(c));
}
var<private> acc: array<f32, 25>;
// v lands on the coarse parents of fine cell (X, Y), counted from the 5x5 patch around coarse cell C.
fn land(X: i32, Y: i32, c: u32, C: vec2<i32>, v: f32) {
  let P = vec2<i32>(X >> 1u, Y >> 1u) - C + 2; let s = vec2<i32>(select(-1, 1, (X & 1) == 1), select(-1, 1, (Y & 1) == 1)); let u = v / whole(c);
  put(P.x, P.y, 9.0 * u);
  if ((c & 8u) != 0u) { put(P.x + s.x, P.y, 3.0 * u); }
  if ((c & 16u) != 0u) { put(P.x, P.y + s.y, 3.0 * u); }
  if ((c & 32u) != 0u) { put(P.x + s.x, P.y + s.y, u); }
}
fn put(X: i32, Y: i32, v: f32) { if (X >= 0 && Y >= 0 && X < 5 && Y < 5) { acc[u32(Y * 5 + X)] += v; } }
fn fullAt(i: u32) -> u32 { return (i - L.dims[L.start].x) * 25u; }
// The next coarser level's matrix, P'AP, gathered by coarse cell: 25 weights, row by row, the diagonal in the middle. Eight
// coarse cells a group and a thread to each of a cell's sixteen children, their parts added up at the end: a cell a thread
// left the smallest levels to a few threads, 0.2 ms each.
var<workgroup> gP: array<f32, 3200>;
@compute @workgroup_size(128)
fn galerkin(@builtin(workgroup_id) wid: vec3<u32>, @builtin(local_invocation_index) li: u32) {
  let n = L.cw * L.ch; let mine = wid.x * 8u + li / 16u; let a = li % 16u; let five = L.offset < L.dims[L.start].x;
  for (var e = 0u; e < 25u; e++) { acc[e] = 0.0; }
  let C = vec2<i32>(i32(mine % L.cw), i32(mine / L.cw));
  let fx = 2 * C.x - 1 + i32(a % 4u); let fy = 2 * C.y - 1 + i32(a / 4u);
  let c = fineBits(fx, fy); let w = select(0.0, share(c, a % 4u, a / 4u), mine < n);
  if (w != 0.0) {
    let q = L.offset + u32(fy) * L.w + u32(fx);
    if (five) {
      let f = fineRow(q); land(fx, fy, c, C, w * f.z);
      if (f.x != 0.0) { land(fx + 1, fy, cell[q + 1u], C, -w * f.x); }
      if (f.y != 0.0) { land(fx, fy + 1, cell[q + L.w], C, -w * f.y); }
      if (fx > 0) { let e = fineRow(q - 1u).x; if (e != 0.0) { land(fx - 1, fy, cell[q - 1u], C, -w * e); } }
      if (fy > 0) { let n = fineRow(q - L.w).y; if (n != 0.0) { land(fx, fy - 1, cell[q - L.w], C, -w * n); } }
    } else {
      let k = fullAt(q);
      for (var e = 0u; e < 25u; e++) {
        let v = full[k + e]; if (v == 0.0) { continue; }
        let nx = fx + i32(e % 5u) - 2; let ny = fy + i32(e / 5u) - 2; land(nx, ny, fineBits(nx, ny), C, w * v);
      }
    }
  }
  for (var e = 0u; e < 25u; e++) { gP[li * 25u + e] = acc[e]; }
  workgroupBarrier();
  for (var k = li; k < 200u; k += 128u) {
    let to = wid.x * 8u + k / 25u; if (to >= n) { continue; }
    var t = 0.0; for (var b = 0u; b < 16u; b++) { t += gP[((k / 25u) * 16u + b) * 25u + k % 25u]; }
    full[fullAt(L.coarse + to) + k % 25u] = t;
  }
}
// The inverse of the last level's matrix, 16 cells at most: a thread to a row.
var<workgroup> gA: array<f32, 256>;
var<workgroup> gV: array<f32, 256>;
@compute @workgroup_size(16)
fn invert(@builtin(local_invocation_index) q: u32) {
  let D = L.dims[L.last]; let m = D.y; let mine = q < m;
  if (mine) {
    let k = fullAt(D.x + q); let X = i32(q % D.z); let Y = i32(q / D.z);
    for (var e = 0u; e < 25u; e++) {
      let x = X + i32(e % 5u) - 2; let y = Y + i32(e / 5u) - 2; if (x < 0 || y < 0 || x >= i32(D.z) || y >= i32(D.w)) { continue; }
      gA[q * m + u32(y) * D.z + u32(x)] = full[k + e];
    }
    gV[q * m + q] = 1.0; if (!(gA[q * m + q] > 0.0)) { gA[q * m + q] = 1.0; }
  }
  workgroupBarrier();
  for (var k = 0u; k < 16u; k++) {
    if (q == k && k < m) { let d = gA[k * m + k]; for (var j = 0u; j < m; j++) { gA[k * m + j] /= d; gV[k * m + j] /= d; } }
    workgroupBarrier();
    if (mine && q != k && k < m) { let f = gA[q * m + k]; for (var j = 0u; j < m; j++) { gA[q * m + j] -= f * gA[k * m + j]; gV[q * m + j] -= f * gV[k * m + j]; } }
    workgroupBarrier();
  }
  if (mine) { for (var j = 0u; j < m; j++) { inv[q * m + j] = gV[q * m + j]; } }
}

// ---- One iteration ----
var<workgroup> sC: array<u32, 484>;
var<workgroup> sS: array<vec2<f32>, 484>;
var<workgroup> sD: array<f32, 484>;
var<workgroup> sR: array<f32, 484>;
var<workgroup> sX: array<f32, 484>;
var<workgroup> sY: array<f32, 484>;
var<workgroup> sG: array<f32, 144>;
var<workgroup> sT: array<f32, 16>;
var<workgroup> go: u32;
override PAR: u32 = 0u; // which half of r and p is current
fn tileOf(wid: vec3<u32>) -> u32 { return wid.y * ((L.w + 15u) / 16u) + wid.x; }

// Take the last step (r - alpha Ap, out + alpha p), smooth r twice from nothing, and hand the residual down.
@compute @workgroup_size(16, 16)
fn down0(${args}) {
  if (li == 0u) { go = select(0u, 1u, sc[4] != 0.0 && part[tileOf(wid)].w != 0.0); }
  if (workgroupUniformLoad(&go) == 0u) { return; }
  let alpha = sc[1]; let at = PAR * L.n0;
  ${load(3, 'sR[i] = 0.0; sX[i] = 0.0;', `      var v = r[at + q]; if (alpha != 0.0) { v -= alpha * ap[q]; }
      sR[i] = v; sX[i] = ${O1} * v / diag0(c);`)}
  ${own}
  if (mine) { r[L.n0 - at + oq] = sR[oi]; if (alpha != 0.0) { out[oq] += alpha * p[at + oq]; } }
  ${down(near0, 'diag0(sC[i])')}
  if (mine) { x[oq] = sY[oi]; }
  ${tileSum('sR[i] * sR[i]')}
  if (li == 0u) { part[tileOf(wid)].x = sum; }
}
@compute @workgroup_size(16, 16)
fn down1(${args}) {
  if (li == 0u) { go = select(0u, 1u, sc[4] != 0.0); }
  if (workgroupUniformLoad(&go) == 0u) { return; }
  ${load(3, 'sR[i] = 0.0; sX[i] = 0.0; sS[i] = vec2<f32>(0.0);', `      let k = q - L.n0; let v = b[k]; let D = face[k].z; sS[i] = face[k].xy; sD[i] = D; sR[i] = v; sX[i] = ${O1} * v / D;`)}
  ${own}
  ${down(near5, 'sD[i]')}
  if (mine) { x[oq] = sY[oi]; }
}
@compute @workgroup_size(16, 16)
fn up1(${args}) {
  if (li == 0u) { go = select(0u, 1u, sc[4] != 0.0); }
  if (workgroupUniformLoad(&go) == 0u) { return; }
  ${load(2, 'sR[i] = 0.0; sX[i] = 0.0; sS[i] = vec2<f32>(0.0);', `      let k = q - L.n0; sS[i] = face[k].xy; sD[i] = face[k].z; sR[i] = b[k]; sX[i] = x[q];`)}
  ${up(near5, 'sD[i]')}
}
// The top of the cycle: the preconditioned residual z into y, and its product with r.
@compute @workgroup_size(16, 16)
fn up0(${args}) {
  if (li == 0u) { go = select(0u, 1u, sc[4] != 0.0 && part[tileOf(wid)].w != 0.0); }
  if (workgroupUniformLoad(&go) == 0u) { return; }
  let at = PAR * L.n0;
  ${load(2, 'sR[i] = 0.0; sX[i] = 0.0;', `      sR[i] = r[at + q]; sX[i] = x[q];`)}
  ${up(near0, 'diag0(sC[i])')} else { sX[oi] = 0.0; }
  workgroupBarrier();
  ${tileSum('sR[i] * sX[i]')}
  if (li == 0u) { part[tileOf(wid)].y = sum; }
}
// The next direction, z + beta p, its product with the matrix, and the product of the two.
@compute @workgroup_size(16, 16)
fn along(${args}) {
  if (li == 0u) { go = select(0u, 1u, sc[4] != 0.0 && part[tileOf(wid)].w != 0.0); }
  if (workgroupUniformLoad(&go) == 0u) { return; }
  let beta = sc[2]; let at = PAR * L.n0;
  ${load(1, 'sX[i] = 0.0;', `      var v = y[q]; if (beta != 0.0) { v += beta * p[at + q]; }
      sX[i] = v;`)}
  ${own}
  sY[oi] = 0.0;
  if (mine) { let i = oi; let v = diag0(sC[i]) * sX[i] - ${near0('sX')}; sY[i] = v; ap[oq] = v; p[L.n0 - at + oq] = sX[i]; }
  workgroupBarrier();
  ${tileSum('sX[i] * sY[i]')}
  if (li == 0u) { part[tileOf(wid)].z = sum; }
}

// The small levels, one workgroup. b is a level's right side, x its scratch, y its answer.
fn residual(i: u32, D: vec4<u32>, fromX: bool) -> f32 {
  let q = i - D.x; let X = i32(q % D.z); let Y = i32(q / D.z); let k = fullAt(i); var t = b[i - L.n0];
  for (var e = 0u; e < 25u; e++) {
    let v = full[k + e]; if (v == 0.0) { continue; }
    let j = u32(i32(i) + (i32(e / 5u) - 2) * i32(D.z) + i32(e % 5u) - 2);
    if (fromX) { t -= v * x[j]; } else { t -= v * y[j]; }
  }
  return t;
}
@compute @workgroup_size(256)
fn small(@builtin(local_invocation_index) li: u32) {
  if (li == 0u) { go = select(0u, 1u, sc[4] != 0.0); }
  if (workgroupUniformLoad(&go) == 0u) { return; }
  for (var l = L.start; l < L.last; l++) {
    let D = L.dims[l]; let C = L.dims[l + 1u];
    for (var q = li; q < D.y; q += 256u) { let i = D.x + q; let d = full[fullAt(i) + 12u]; x[i] = 0.0; if (d > 0.0) { x[i] = ${O1} * b[i - L.n0] / d; } }
    storageBarrier();
    for (var q = li; q < D.y; q += 256u) { let i = D.x + q; let d = full[fullAt(i) + 12u]; y[i] = 0.0; if (d > 0.0) { y[i] = x[i] + ${O2} * residual(i, D, true) / d; } }
    storageBarrier();
    for (var q = li; q < D.y; q += 256u) { let i = D.x + q; x[i] = 0.0; if ((cell[i] & 1u) != 0u) { x[i] = residual(i, D, false); } }
    storageBarrier();
    for (var q = li; q < C.y; q += 256u) {
      let X = q % C.z; let Y = q / C.z; var t = 0.0;
      for (var a = 0u; a < 16u; a++) {
        let fx = i32(2u * X + a % 4u) - 1; let fy = i32(2u * Y + a / 4u) - 1;
        if (fx < 0 || fy < 0 || fx >= i32(D.z) || fy >= i32(D.w)) { continue; }
        let i = D.x + u32(fy) * D.z + u32(fx); t += share(cell[i], a % 4u, a / 4u) * x[i];
      }
      b[C.x + q - L.n0] = t;
    }
    storageBarrier();
  }
  let E = L.dims[L.last];
  for (var q = li; q < E.y; q += 256u) { var t = 0.0; for (var a = 0u; a < E.y; a++) { t += inv[q * E.y + a] * b[E.x + a - L.n0]; } y[E.x + q] = t; }
  storageBarrier();
  for (var l = L.last; l > L.start; l--) {
    let D = L.dims[l - 1u]; let C = L.dims[l];
    for (var q = li; q < D.y; q += 256u) {
      let i = D.x + q; let c = cell[i]; if ((c & 1u) == 0u) { continue; }
      let fx = q % D.z; let fy = q / D.z; let g = C.x + (fy / 2u) * C.z + fx / 2u; var s = 0.0; var t = 0.0; var d = 0.0;
      let gx = select(g - 1u, g + 1u, fx % 2u == 1u); let gy = select(g - C.z, g + C.z, fy % 2u == 1u);
      if ((c & 8u) != 0u) { s = y[gx]; } if ((c & 16u) != 0u) { t = y[gy]; } if ((c & 32u) != 0u) { d = y[gy + gx - g]; }
      y[i] += taken(c, y[g], s, t, d);
    }
    storageBarrier();
    for (var q = li; q < D.y; q += 256u) { let i = D.x + q; let d = full[fullAt(i) + 12u]; if (d > 0.0) { x[i] = y[i] + ${O2} * residual(i, D, false) / d; } }
    storageBarrier();
    for (var q = li; q < D.y; q += 256u) { let i = D.x + q; let d = full[fullAt(i) + 12u]; if (d > 0.0) { y[i] = x[i] + ${O1} * residual(i, D, true) / d; } }
    storageBarrier();
  }
}

// ---- The numbers between them ----
var<workgroup> sV: array<vec3<f32>, 256>;
fn total(li: u32) -> vec3<f32> {
  var v = vec3<f32>(0.0); for (var t = li; t < L.tiles; t += 256u) { v += part[t].xyz; }
  sV[li] = v; workgroupBarrier();
  if (li < 16u) { var s = vec3<f32>(0.0); for (var a = li; a < 256u; a += 16u) { s += sV[a]; } sV[li] = s; }
  workgroupBarrier();
  var s = vec3<f32>(0.0); if (li == 0u) { for (var a = 0u; a < 16u; a++) { s += sV[a]; } } return s;
}
@compute @workgroup_size(256)
fn measure(@builtin(local_invocation_index) li: u32) {
  if (li == 0u) { go = select(0u, 1u, sc[4] != 0.0); }
  if (workgroupUniformLoad(&go) == 0u) { return; }
  let v = total(li); if (li != 0u) { return; }
  if (sc[3] == 0.0) { sc[3] = v.x; if (!(v.x > 0.0)) { sc[4] = 0.0; } return; }
  sc[5] += 1.0; if (!(v.x > ${TOL2} * sc[3])) { sc[4] = 0.0; }
}
@compute @workgroup_size(256)
fn turn(@builtin(local_invocation_index) li: u32) {
  if (li == 0u) { go = select(0u, 1u, sc[4] != 0.0); }
  if (workgroupUniformLoad(&go) == 0u) { return; }
  let v = total(li); if (li != 0u) { return; }
  sc[2] = select(0.0, v.y / sc[0], sc[0] > 0.0); sc[0] = v.y; if (!(v.y > 0.0)) { sc[4] = 0.0; }
}
@compute @workgroup_size(256)
fn stride(@builtin(local_invocation_index) li: u32) {
  if (li == 0u) { go = select(0u, 1u, sc[4] != 0.0); }
  if (workgroupUniformLoad(&go) == 0u) { return; }
  let v = total(li); if (li != 0u) { return; }
  if (v.z > 0.0) { sc[1] = sc[0] / v.z; } else { sc[1] = 0.0; sc[4] = 0.0; }
}
`;
