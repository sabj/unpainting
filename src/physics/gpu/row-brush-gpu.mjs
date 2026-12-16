// The row and tuft brushes (brush.mjs strokeImpl) on the GPU. brush.mjs planRowStroke walks the path and plans each step's
// footprint; here one workgroup walks the steps in order. At each step one thread feeds the hairs from the belly (and lets
// a dry hair take a little from a neighbour, with the brush's own generator), then every thread takes the hairs whose lane
// index falls to it and visits the footprint's cells in the CPU's order, touching only its own hairs' cells. A hair's
// cells meet its water and paint in the same order as on the CPU, so each hair empties as it does there; a brush that
// refills its tips from the belly at every contact (depositDepth) is walked by one thread. The lifting brush's bead is
// laid by one thread at the end. The hairs and belly go up before the stroke and come back after it (a few hundred
// floats); the paper's fields, the clip and each cell's last contact stay on the GPU (RC, 8 floats a cell).
import { SIZING } from '../sizing.mjs';
import { ROW_STEP } from '../brush.mjs';

const WG = 256, MAX_LANES = 1024;
const WGSL = /* wgsl */ `
struct U { w: u32, h: u32, n: u32, K: u32, lanes: u32, clumps: u32, first: u32, count: u32,
  stride: u32, tuft: u32, flat: u32, serial: u32, mergeK: u32, onceT0: i32, recent: i32, wetting: u32,
  bead: u32, hairOff: u32, resPOff: u32, qOff: u32, stepOff: u32, L: i32, p0: u32, p1: u32,
  capacity: f32, load: f32, feed: f32, free: f32, wetness: f32, give: f32, film: f32, breakup: f32,
  bridge: f32, bridgeSoft: f32, bridgeStreak: f32, relief: f32, tlo: f32, tspan: f32, gtlo: f32, gtspan: f32,
  depositDepth: f32, wetMix: f32, ET: f32, spacing: f32, mergeM: f32, fine: f32, coarse: f32, liquidShare: f32,
  sizing: f32, beadX: f32, beadY: f32, beadR: f32, beadP: f32, beadCap: f32, f0: f32, f1: f32 }
@group(0) @binding(0) var<uniform> u: U;
// the stroke: the generator's state (its high half, the belly's water, its low half), the hairs (water, length, clump, then K pigments each), the
// belly's pigments (K), the paper's ground quantiles (201), then the steps (planRowStroke)
@group(0) @binding(1) var<storage, read_write> PL: array<f32>;
@group(0) @binding(2) var<storage, read_write> W: array<f32>;
@group(0) @binding(3) var<storage, read_write> S: array<f32>;
@group(0) @binding(4) var<storage, read_write> M: array<u32>;
@group(0) @binding(5) var<storage, read_write> EVER: array<u32>;
@group(0) @binding(6) var<storage, read_write> G: array<f32>;
@group(0) @binding(7) var<storage, read_write> D: array<f32>;
@group(0) @binding(8) var<storage, read> RESIST: array<u32>;
// a cell's capacity, height, tooth, valley, proud, clip, the clock at its last contact and that contact's strength (the
// clock and the steps' integers are kept as floats, exact below 2^24)
@group(0) @binding(9) var<storage, read_write> RC: array<f32>;
var<workgroup> liquidOf: array<f32, ${MAX_LANES}>;

fn smooth01(x: f32) -> f32 { if (x <= 0.0) { return 0.0; } if (x >= 1.0) { return 1.0; } return x * x * (3.0 - 2.0 * x); }
fn hb(j: u32) -> u32 { return u.hairOff + j * (3u + u.K); }
fn stI(base: u32, j: u32) -> i32 { return i32(PL[base + j]); }
fn rnd() -> f32 {   // the brush's Park-Miller generator (16807 mod 2^31 - 1), by Schrage's method in 32 bits
  let s = i32(PL[0]) * 65536 + i32(PL[2]);   // its state in two 16-bit halves, exact as floats
  var t = 16807 * (s % 127773) - 2836 * (s / 127773);
  if (t <= 0) { t += 2147483647; }
  PL[0] = f32(t / 65536); PL[2] = f32(t % 65536);
  return f32(t) / 2147483647.0;
}
fn moveHair(src: u32, dst: u32, water: f32) {   // brush.mjs moveMass between two hairs
  let a = hb(src); let b = hb(dst); let fw = PL[a];
  if (water <= 0.0 || fw <= 0.0) { return; }
  let f = min(1.0, water / fw);
  for (var k = 0u; k < u.K; k++) { let q = PL[a + 3u + k] * f; PL[a + 3u + k] -= q; PL[b + 3u + k] += q; }
  let wq = fw * f; PL[a] = fw - wq; PL[b] += wq;
}
fn feedHair(j: u32, water: f32) {   // brush.mjs feedHair: the belly into a hair
  let resW = PL[1];
  if (water <= 0.0 || resW <= 0.0) { return; }
  let f = min(1.0, water / resW); let b = hb(j);
  for (var k = 0u; k < u.K; k++) { let q = PL[u.resPOff + k] * f; PL[u.resPOff + k] -= q; PL[b + 3u + k] += q; }
  let wq = resW * f; PL[1] = resW - wq; PL[b] += wq;
}
fn roundLiquid(j: u32) -> f32 {
  if (u.tuft == 0u || u.flat != 0u) { return 0.0; }
  let b = hb(j); var c = u.capacity * PL[b + 1u]; if (c == 0.0) { c = 1.0; }
  return smooth01((PL[b] / c - u.free) / (1.0 - u.free));
}
fn edgeShift(across: f32, height: f32) -> f32 {
  if (u.ET == 0.0) { return across; }
  let e = u.ET * max(-2.0, min(2.0, (height - 0.54) / 0.16));
  if (across < 0.0) { return min(0.0, across + e); } return max(0.0, across - e);
}
fn groundAt(xx: i32, yy: i32, tx: f32, ty: f32) -> f32 {
  let w = i32(u.w); let h = i32(u.h); var sum = 0.0; var n = 0.0;
  for (var m = 0; m <= u.L; m++) {
    let bx = i32(floor(f32(xx) - tx * f32(m) + 0.5)); let by = i32(floor(f32(yy) - ty * f32(m) + 0.5));
    if (bx < 0 || by < 0 || bx >= w || by >= h) { break; }
    let j = u32(by * w + bx); sum += RC[8u * j + 1u] - (1.0 - u.coarse) * (u.gtlo + u.gtspan * RC[8u * j + 2u]); n += 1.0;
  }
  let i = u32(yy * w + xx); return sum / max(n, 1.0) + u.fine * (RC[8u * i + 1u] - RC[8u * i + 3u]);
}
// sheet.mjs deposit and soak
fn deposit(i: u32, water: f32, pig: ptr<function, array<f32, 16>>, g: f32) {
  W[i] += water; M[i] = 1u; EVER[i] = 1u;
  for (var k = 0u; k < u.K; k++) { let v = (*pig)[k] * g; if (v != 0.0) { G[k * u.n + i] += v; } }
}
fn soak(i: u32, water: f32, pig: ptr<function, array<f32, 16>>, freeW: f32) {
  if (water <= 0.0) { return; }
  if (RESIST[i] == 1u) { deposit(i, water, pig, 1.0); return; }
  let room = max(0.0, RC[8u * i] - S[i]);
  var into = min(room, water - u.sizing * min(freeW, water)); if (M[i] != 0u) { into = min(0.3 * room, water); }
  let f = into / water; S[i] += into;
  if (u.wetting != 0u && into > 0.0) { EVER[i] = 1u; }
  for (var k = 0u; k < u.K; k++) { let v = (*pig)[k]; if (v != 0.0) { D[k * u.n + i] += v * f; } }
  if (water > into) { deposit(i, water - into, pig, 1.0 - f); }
}

@compute @workgroup_size(${WG})
fn row(@builtin(local_invocation_index) li: u32) {
  let w = i32(u.w); let h = i32(u.h); let lanes = u.lanes; let K = u.K;
  let lanesF = f32(lanes - 1u);
  for (var s = u.first; s < u.first + u.count; s++) {
    let base = u.stepOff + s * u.stride;
    // the belly feeds the bristles up to the dip's level; a dry bristle takes a little from its neighbours
    if (li == 0u) {
      for (var j = 0u; j < lanes; j++) {
        let b = hb(j); let tgt = u.capacity * PL[b + 1u] * min(1.0, u.load);
        if (PL[b] < tgt && PL[1] > 0.0) { feedHair(j, min(PL[1], (tgt - PL[b]) * u.feed)); }
        if (PL[b] < 0.05 * u.capacity) {
          if (rnd() < 0.05) {
            var nb = i32(j) + 1; if (rnd() < 0.5) { nb = i32(j) - 1; }
            nb = max(0, min(i32(lanes) - 1, nb));
            moveHair(u32(nb), j, PL[hb(u32(nb))] * 0.2);
          }
        }
        liquidOf[j] = roundLiquid(j);
      }
    }
    storageBarrier(); workgroupBarrier();
    let cxi = stI(base, 0u); let cxf = PL[base + 1u]; let cyi = stI(base, 2u); let cyf = PL[base + 3u];
    let tx = PL[base + 4u]; let ty = PL[base + 5u]; let qp = PL[base + 6u]; let half = PL[base + 7u];
    let sideL = PL[base + 8u]; let sideR = PL[base + 9u]; let fringe = PL[base + 10u]; let reachA = PL[base + 11u]; let reachS = PL[base + 12u];
    let X0 = stI(base, 13u); let X1 = stI(base, 14u); let Y0 = stI(base, 15u); let Y1 = stI(base, 16u);
    let clk = PL[base + 17u]; let gdx = stI(base, 18u); let gdy = stI(base, 19u);
    let offB = base + ${ROW_STEP}u; var wanB = offB; if (u.tuft != 0u) { wanB = offB + lanes; }
    let nx = -ty; let ny = tx;
    for (var yy = Y0; yy <= Y1; yy++) {
      let dy = f32(yy - cyi) + 0.5 - cyf;
      var lo = -3.0e38; var hi = 3.0e38;
      if (abs(tx) > 1e-6) { let c = dy * ty; let u1 = (-reachA - c) / tx; let u2 = (reachA - c) / tx; lo = max(lo, min(u1, u2)); hi = min(hi, max(u1, u2)); }
      if (abs(nx) > 1e-6) { let c = dy * ny; let u1 = (-reachS - c) / nx; let u2 = (reachS - c) / nx; lo = max(lo, min(u1, u2)); hi = min(hi, max(u1, u2)); }
      var xa = X0; var xb = X1;
      if (lo > -1.0e38) { xa = max(xa, i32(floor(lo + cxf - 0.5)) + cxi - 1); }
      if (hi < 1.0e38) { xb = min(xb, i32(ceil(hi + cxf - 0.5)) + cxi + 1); }
      for (var xx = xa; xx <= xb; xx++) {
        let i = u32(yy * w + xx);
        let dx = f32(xx - cxi) + 0.5 - cxf; let along = dx * tx + dy * ty;
        let across = edgeShift(dx * nx + dy * ny, RC[8u * i + 1u]);
        var side = sideR; if (across < 0.0) { side = sideL; }
        if ((u.tuft == 0u && abs(along) > u.spacing * 0.5 + 0.6) || abs(across) > side + 0.5) { continue; }
        var rel = 0.0; if (side > 0.0) { rel = across / side; }
        let laneAt = max(0.0, min(lanesF, ((rel + 1.0) / 2.0) * lanesF));
        let lane = u32(max(0.0, min(lanesF, floor(((rel + 1.0) / 2.0) * lanesF + 0.5))));
        if (u.serial != 0u) { if (li != 0u) { continue; } } else if (lane % ${WG}u != li) { continue; }
        if (RC[8u * i + 5u] == 0.0) { continue; }   // outside the clip
        let stamp = RC[8u * i + 6u]; let strength = RC[8u * i + 7u];
        let recentContact = clk - stamp < f32(u.recent);
        if (recentContact && (u.tuft == 0u || u.liquidShare <= 0.0 || strength >= 1.0)) { continue; }
        if (stamp >= f32(u.onceT0)) { continue; }
        if (u.tuft == 0u) { RC[8u * i + 6u] = clk; }
        let hr = hb(lane); let len = PL[hr + 1u];
        let outer = smooth01((abs(across) - (side - fringe)) / fringe);
        let lower = u32(floor(laneAt)); let upper = min(lanes - 1u, lower + 1u); let liquid = liquidOf[lane];
        var offset = 0.0; var cap = 0.0;
        if (u.tuft != 0u) {
          let hairOffset = PL[offB + lane];
          offset = hairOffset + liquid * (PL[offB + lower] + (PL[offB + upper] - PL[offB + lower]) * (laneAt - f32(lower)) - hairOffset);
          let ar = min(1.0, abs(rel)); cap = half * sqrt(max(0.0, 1.0 - ar * ar)) * liquid;
        }
        let alongLimit = u.spacing * 0.5 + 0.6 + cap;
        if (u.tuft != 0u && abs(along - offset) > alongLimit) { continue; }
        if (u.tuft != 0u && u.liquidShare <= 0.0) { RC[8u * i + 6u] = clk; }
        if (u.depositDepth > 0.0 && u.load >= u.free) { feedHair(lane, max(0.0, u.capacity * len - PL[hr])); }
        var water = PL[hr];
        if (water <= 1e-6) { continue; }
        if (u.flat == 0u && qp * (0.6 + 0.4 * len) < 0.18 + 0.5 * (1.0 - len)) { continue; }
        var capH = u.capacity * len; if (capH == 0.0) { capH = 1.0; }
        let sat = water / capH;
        let wander = PL[wanB + u32(PL[hr + 2u])];
        let fill = min(1.0, sat / u.free);
        let empty = max(0.0, min(1.0, max(0.0, 1.0 - sat / u.free) * wander - (0.15 * (qp - 0.7) - 0.6 * outer) * min(1.0, 1.5 * (1.0 - fill))));
        var contact = smooth01(side + 0.5 - abs(across));
        if (u.tuft != 0u && liquid > 0.0) { contact *= 1.0 - liquid + liquid * smooth01(alongLimit - abs(along - offset)); }
        if (contact <= 0.0) { continue; }
        if (u.bridge > 0.0 && u.bridge < 1.0) {
          var bb = u.bridge; if (u.depositDepth > 0.0) { bb = u.bridge + (1.0 - u.bridge) * fill; }
          let reach = bb * u.relief * (0.45 + 0.55 * fill) * (0.55 + 0.45 * qp) * (1.0 + u.bridgeStreak * (wander - 1.0));
          let bc = smooth01((RC[8u * i + 1u] - (u.tlo + u.tspan * RC[8u * i + 2u]) + reach) / (u.bridgeSoft * u.relief) + 0.5);
          if (u.depositDepth > 0.0) { contact *= fill + (1.0 - fill) * bc; } else { contact *= bc; }
          if (contact <= 0.0) { continue; }
        }
        if (empty > 0.0) {
          let cov = pow(1.0 - empty, u.breakup); let qi = (1.0 - cov) * 200.0; let lo2 = u32(min(199.0, floor(qi)));
          let g = PL[u.qOff + lo2] + (PL[u.qOff + lo2 + 1u] - PL[u.qOff + lo2]) * (qi - f32(lo2));
          contact *= smooth01((groundAt(xx, yy, tx, ty) - g) / 0.03 + 0.5);
          if (contact <= 0.0) { continue; }
        }
        let fullContact = contact;
        if (u.tuft != 0u && u.liquidShare > 0.0 && recentContact) { contact = max(0.0, contact - strength); }
        if (contact <= 0.0) { continue; }
        if (u.wetMix > 0.0 && W[i] > 0.03) {
          let wc = W[i]; let exchange = min(water, wc) * u.wetMix * contact;
          for (var k = 0u; k < K; k++) { let delta = exchange * (PL[hr + 3u + k] / water - G[k * u.n + i] / wc); PL[hr + 3u + k] -= delta; G[k * u.n + i] += delta; }
        }
        let Wi = W[i]; let freeL = max(0.0, (sat - u.free) / (1.0 - u.free)); let want = u.wetness * freeL;
        if (sat < u.free && Wi > 0.05 && M[i] != 0u) {   // a thirsty brush drinks from wetter paper, pigment and all
          let take = min(min((Wi - 0.05) * 0.3 * contact * (1.0 - fill), Wi * 0.5), u.capacity * len - water);
          if (take <= 0.0) { continue; }
          var outS = 0.0; if (water > 0.0) { outS = contact * Wi / (Wi + water); }
          let f = take / Wi; W[i] = Wi - take; PL[hr] = water + take;
          for (var k = 0u; k < K; k++) { let o = PL[hr + 3u + k] * outS; let g = G[k * u.n + i] * f; PL[hr + 3u + k] += g - o; G[k * u.n + i] += o - g; }
          if (u.tuft != 0u) { RC[8u * i + 6u] = clk; RC[8u * i + 7u] = fullContact; }
          continue;
        }
        var gi = i;
        if (gdx != 0 || gdy != 0) { gi = u32(min(h - 1, max(0, yy + gdy)) * w + min(w - 1, max(0, xx + gdx))); }
        let grain = 0.7 + 1.2 * RC[8u * gi + 4u] + 0.3 * RC[8u * gi + 3u];
        var smear = 0.0; var loose = 0.0;
        if (u.depositDepth > 0.0) { loose = max(0.0, u.depositDepth * (0.7 + 0.3 * qp) - Wi) * (fill + (1.0 - fill) * grain); }
        else { smear = u.film * grain * (0.7 + 0.3 * qp) * (1.0 - min(1.0, Wi / 0.2)); loose = u.give * max(0.0, want - Wi); }
        let give = min(water, contact * (smear + loose));
        var freeW = 0.0; if (smear + loose > 0.0) { freeW = give * loose / (smear + loose); }
        if (give <= 0.0) { continue; }
        if (u.mergeK != 0u) {   // brush.mjs mergePickup: the outer hairs take up damp paint of their own mixture
          let edge = min(1.0, max(0.0, (abs(across) / select(side, 1.0, side == 0.0) - 0.5) / 0.3));
          let capC = RC[8u * i]; let si = S[i];
          if (capC > 0.0 && si > 0.0) {
            var mine = 0.0; var allD = 0.0;
            for (var k = 0u; k < K; k++) { let v = D[k * u.n + i]; allD += v; if ((u.mergeK & (1u << k)) != 0u) { mine += v; } }
            if (allD > 0.0) {
              let wet = min(1.0, max(0.0, (0.02 - W[i]) / 0.015)); let sim = mine / allD;
              let ft = min(1.0, u.mergeM * min(1.0, si / capC) * give / si) * sim * sim * sim * sim * wet * edge;
              for (var k = 0u; k < K; k++) { if ((u.mergeK & (1u << k)) != 0u) { let q = D[k * u.n + i] * ft; if (q > 0.0) { D[k * u.n + i] -= q; PL[hr + 3u + k] += q; } } }
            }
          }
        }
        let f = give / water; var pig: array<f32, 16>;
        for (var k = 0u; k < K; k++) { pig[k] = PL[hr + 3u + k] * f; }
        PL[hr] = water - give; for (var k = 0u; k < K; k++) { PL[hr + 3u + k] -= pig[k]; }
        soak(i, give, &pig, freeW);
        if (u.tuft != 0u) { RC[8u * i + 6u] = clk; RC[8u * i + 7u] = fullContact; }
      }
    }
    storageBarrier(); workgroupBarrier();
  }
  // lifting off: hairs with free liquid leave a bead at the last contact, drawn from the tips only, as deep as one more
  // touch of them would lay (brush.mjs beadRoom); what the wet paper there cannot take goes back to the belly
  if (u.bead == 0u || li != 0u) { return; }
  var poolW = 0.0; var pool: array<f32, 16>; var freeSum = 0.0; var freeN = 0.0;
  for (var j = 0u; j < lanes; j++) {
    let b = hb(j); var c = u.capacity * PL[b + 1u]; if (c == 0.0) { c = 1.0; }
    let sat = PL[b] / c;
    if (sat > u.free) {
      freeSum += (sat - u.free) / (1.0 - u.free); freeN += 1.0;
      let fw = PL[b]; let water = min(fw, 0.0015 * u.beadCap);
      if (water > 0.0 && fw > 0.0) {
        let f = min(1.0, water / fw);
        for (var k = 0u; k < K; k++) { let q = PL[b + 3u + k] * f; PL[b + 3u + k] -= q; pool[k] += q; }
        let wq = fw * f; PL[b] = fw - wq; poolW += wq;
      }
    }
  }
  var freeM = 0.0; if (freeN > 0.0) { freeM = freeSum / freeN; }
  let p = u.beadP; let r = u.beadR;
  let y0 = i32(floor(u.beadY - r)); let y1 = i32(ceil(u.beadY + r)); let x0 = i32(floor(u.beadX - r)); let x1 = i32(ceil(u.beadX + r));
  var roomSum = 0.0;
  for (var ph = 0u; ph < 2u; ph++) {
    var lay = 0.0;
    if (ph == 1u) {
      lay = min(poolW, roomSum);
      if (!(lay > 0.0)) { break; }
      if (lay < poolW) {   // the part the paper cannot take goes back to the belly
        let f = min(1.0, (poolW - lay) / poolW);
        for (var k = 0u; k < K; k++) { let q = pool[k] * f; pool[k] -= q; PL[u.resPOff + k] += q; }
        let wq = poolW * f; poolW -= wq; PL[1] += wq;
      }
    }
    for (var yy = y0; yy <= y1; yy++) {
      for (var xx = x0; xx <= x1; xx++) {
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) { continue; }
        let ddx = f32(xx) - u.beadX; let ddy = f32(yy) - u.beadY;
        if (sqrt(ddx * ddx + ddy * ddy) > r) { continue; }
        let i = u32(yy * w + xx); if (M[i] == 0u) { continue; }
        var room = 0.0;
        if (u.depositDepth > 0.0) { room = max(0.0, u.depositDepth * (0.7 + 0.3 * p) - W[i]); }
        else { room = u.give * p * max(0.0, u.wetness * freeM * (0.6 + 0.4 * p) - W[i]); }
        if (ph == 0u) { roomSum += room; continue; }
        if (!(room > 0.0)) { continue; }
        let f = room / roomSum;
        W[i] += poolW * f; EVER[i] = 1u;
        for (var k = 0u; k < K; k++) { let v = pool[k] * f; if (v != 0.0) { G[k * u.n + i] += v; } }
      }
    }
    if (ph == 1u) { poolW = 0.0; }
  }
  if (poolW > 0.0) {   // nothing laid: all of it back to the belly
    for (var k = 0u; k < K; k++) { PL[u.resPOff + k] += pool[k]; }
    PL[1] += poolW;
  }
}`;

/** The paper's fields a row brush reads, 8 floats a cell (capacity, height, tooth, valley, proud, clip, last contact, its strength). */
function rowCells(paper, clip, n) {
  const out = new Float32Array(8 * n), { capacity, height, tooth, valley, proud } = paper;
  for (let i = 0; i < n; i++) {
    const o = 8 * i;
    out[o] = capacity[i]; out[o + 1] = height[i]; out[o + 2] = tooth[i]; out[o + 3] = valley[i];
    out[o + 4] = proud ? proud[i] : height[i] - valley[i]; out[o + 5] = clip ? (clip[i] ? 1 : 0) : 1; out[o + 6] = -1e9; out[o + 7] = 0;
  }
  return out;
}

export class RowBrushGpu {
  constructor(device, { w, h, paper }) {
    const d = this.device = device; Object.assign(this, { w, h, n: w * h, paper, clip: null });
    this.pipeline = d.createComputePipeline({ label: 'row brush', layout: 'auto', compute: { module: d.createShaderModule({ code: WGSL }), entryPoint: 'row' } });
    const data = rowCells(paper, null, this.n);
    this.cells = d.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
    d.queue.writeBuffer(this.cells, 0, data);
  }
  /** The clip (sheet.mjs setClip, a 0/1 mask or null) the next strokes keep to: its column rewritten from one bit a cell,
   *  each cell's last contact kept. */
  setClip(clip) {
    if (clip === this.clip) return;
    this.clip = clip;
    const d = this.device, n = this.n, bits = new Uint32Array(Math.ceil(n / 32));
    for (let i = 0; i < n; i++) if (!clip || clip[i]) bits[i >>> 5] |= 1 << (i & 31);
    const tmp = d.createBuffer({ size: Math.max(16, bits.byteLength), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    d.queue.writeBuffer(tmp, 0, bits);
    this.clipKernel ??= d.createComputePipeline({ label: 'row clip', layout: 'auto', compute: { module: d.createShaderModule({ code: CLIP_WGSL }), entryPoint: 'clip' } });
    const enc = d.createCommandEncoder(), pass = enc.beginComputePass(); pass.setPipeline(this.clipKernel);
    pass.setBindGroup(0, d.createBindGroup({ layout: this.clipKernel.getBindGroupLayout(0), entries: [tmp, this.cells].map((buffer, binding) => ({ binding, resource: { buffer } })) }));
    pass.dispatchWorkgroups(Math.ceil(n / 256)); pass.end(); d.queue.submit([enc.finish()]);
    d.queue.onSubmittedWorkDone().then(() => tmp.destroy());
  }
  /** Forget every cell's last contact (a sheet put back from a copy without them). */
  resetContacts() { this.device.queue.writeBuffer(this.cells, 0, rowCells(this.paper, this.clip, this.n)); }
  /**
   * Put the plan's steps from `first` (count steps; all with count undefined) of `brush` on GpuSheet `gs`. The hairs go
   * up with the first part (`upload`); `last` lays the bead and brings the hairs back (resolves to them, settled on the brush).
   */
  begin(gs, brush, plan) {
    const d = this.device, K = gs.K, lanes = plan.lanes;
    if (lanes > MAX_LANES) throw new Error(`row brush: ${lanes} bristles, at most ${MAX_LANES} on the GPU`);
    if (K > 16) throw new Error('row brush: at most 16 pigments');
    const HS = 3 + K, hairOff = 3, resPOff = hairOff + lanes * HS, qOff = resPOff + K, stepOff = qOff + 201;
    const head = new Float32Array(stepOff);
    head[0] = Math.floor(brush.rs.s / 65536); head[1] = brush.resW; head[2] = brush.rs.s % 65536;
    brush.hairs.forEach((hr, j) => { const o = hairOff + j * HS; head[o] = hr.water; head[o + 1] = hr.len; head[o + 2] = hr.clump; if (hr.pig) for (let k = 0; k < Math.min(K, hr.pig.length); k++) head[o + 3 + k] = hr.pig[k]; });
    if (brush.resP) for (let k = 0; k < Math.min(K, brush.resP.length); k++) head[resPOff + k] = brush.resP[k];
    head.set(plan.Q, qOff);
    const PL = d.createBuffer({ size: (stepOff + plan.data.length) * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
    d.queue.writeBuffer(PL, 0, head); d.queue.writeBuffer(PL, stepOff * 4, plan.data);
    const paper = this.paper, raw = new ArrayBuffer(256), U = new Uint32Array(raw), I = new Int32Array(raw), F = new Float32Array(raw);
    U.set([this.w, this.h, this.n, K, lanes, plan.nClumps, 0, 0, plan.stride, plan.tuft ? 1 : 0, brush.flat ? 1 : 0, plan.serial ? 1 : 0, plan.mergeK >>> 0]);
    I[13] = plan.onceT0; I[14] = plan.recent; U[15] = plan.wetting ? 1 : 0; U[16] = 0; U.set([hairOff, resPOff, qOff, stepOff], 17); I[21] = Math.floor(plan.L);
    F.set([brush.capacity, brush.load ?? 1, brush.feed, brush.free, brush.wetness, brush.give, brush.film, brush.breakup,
      brush.bridge, brush.bridgeSoft, brush.bridgeStreak, paper.relief ?? 0.2, plan.tlo, plan.tspan, plan.gtlo, plan.gtspan,
      brush.depositDepth || 0, brush.wetMix || 0, plan.ET, plan.spacing, plan.mergeM, brush.fine, brush.coarse, plan.liquidShare,
      SIZING, plan.bead?.x ?? 0, plan.bead?.y ?? 0, plan.bead?.r ?? 0, plan.bead?.p ?? 1, brush.depositDepth || brush.capacity], 24);
    return { PL, raw, HS, hairOff, resPOff, gs, brush, plan };
  }
  /** Steps [first, first + count) of a begun stroke; `bead` after the last of them. */
  run(st, first, count, bead) {
    // a long stroke goes in parts of 128 steps, so no one dispatch runs long enough for the driver to stop it
    while (count > 128) { this.run(st, first, 128, false); first += 128; count -= 128; }
    const d = this.device, U = new Uint32Array(st.raw.slice(0)); U[6] = first; U[7] = count; U[16] = bead && st.plan.bead ? 1 : 0;
    const ub = d.createBuffer({ size: 256, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }); d.queue.writeBuffer(ub, 0, U);
    const b = st.gs.b, enc = d.createCommandEncoder(), pass = enc.beginComputePass();
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, d.createBindGroup({ layout: this.pipeline.getBindGroupLayout(0), entries: [[0, ub], [1, st.PL], [2, b.W], [3, b.S], [4, b.M], [5, b.EVER], [6, b.G], [7, b.D], [8, b.RESIST], [9, this.cells]].map(([binding, buffer]) => ({ binding, resource: { buffer } })) }));
    pass.dispatchWorkgroups(1); pass.end(); d.queue.submit([enc.finish()]);
    d.queue.onSubmittedWorkDone().then(() => ub.destroy());
  }
  /** The hairs, belly and generator back onto the brush. */
  async end(st) {
    const d = this.device, bytes = (st.resPOff + st.gs.K) * 4, rb = d.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const enc = d.createCommandEncoder(); enc.copyBufferToBuffer(st.PL, 0, rb, 0, bytes); d.queue.submit([enc.finish()]);
    await rb.mapAsync(GPUMapMode.READ); const raw = rb.getMappedRange().slice(0); rb.destroy(); st.PL.destroy();
    const F = new Float32Array(raw), { brush } = st, K = st.gs.K;
    brush.rs.s = F[0] * 65536 + F[2]; brush.resW = F[1];
    brush.hairs.forEach((hr, j) => { const o = st.hairOff + j * st.HS; hr.water = F[o]; if (hr.pig) for (let k = 0; k < hr.pig.length; k++) hr.pig[k] = k < K ? F[o + 3 + k] : 0; });
    if (brush.resP) for (let k = 0; k < brush.resP.length; k++) brush.resP[k] = k < K ? F[st.resPOff + k] : 0;
    return brush.hairs.reduce((s, hr) => s + hr.water, 0) + brush.resW;
  }
  destroy() { this.cells.destroy(); }
}

// the paper and clip from `src`, the contact history kept
const CLIP_WGSL = /* wgsl */ `
@group(0) @binding(0) var<storage, read> BITS: array<u32>;
@group(0) @binding(1) var<storage, read_write> RC: array<f32>;
@compute @workgroup_size(256)
fn clip(@builtin(global_invocation_id) id: vec3<u32>) {
  let i = id.x; if (i >= arrayLength(&RC) / 8u) { return; }
  RC[8u * i + 5u] = f32((BITS[i >> 5u] >> (i & 31u)) & 1u);
}`;

/** What a row stroke needs of a brush on the GPU thread (RowBrushGpu.begin): its numbers, hairs and belly, as plain data. */
export function rowBrushState(b) {
  const keys = ['resW', 'capacity', 'load', 'feed', 'free', 'wetness', 'give', 'film', 'breakup', 'bridge', 'bridgeSoft', 'bridgeStreak', 'depositDepth', 'wetMix', 'fine', 'coarse', 'flat'];
  return { ...Object.fromEntries(keys.map(k => [k, b[k]])), rs: { s: b.rs.s }, resP: b.resP ? Array.from(b.resP) : null,
    hairs: b.hairs.map(hr => ({ water: hr.water, len: hr.len, clump: hr.clump, pig: hr.pig ? Array.from(hr.pig) : null })) };
}
/** The brush after a row stroke (RowBrushGpu.end), packed: the generator's high and low halves, the belly's water, each
 *  hair's water and pigments, the belly's pigments. */
export function rowBrushAnswer(b) {
  const out = [Math.floor(b.rs.s / 65536), b.rs.s % 65536, b.resW];
  for (const hr of b.hairs) { out.push(hr.water); if (hr.pig) out.push(...hr.pig); }
  if (b.resP) out.push(...b.resP);
  return Float32Array.from(out);
}
/** rowBrushAnswer's numbers `F` onto `brush`. Returns the water left on it, as RowBrushGpu.end does. */
export function settleRowBrush(brush, F) {
  brush.rs.s = F[0] * 65536 + F[1]; brush.resW = F[2];
  let at = 3;
  for (const hr of brush.hairs) { hr.water = F[at++]; if (hr.pig) for (let k = 0; k < hr.pig.length; k++) hr.pig[k] = F[at++]; }
  if (brush.resP) for (let k = 0; k < brush.resP.length; k++) brush.resP[k] = F[at++];
  return brush.hairs.reduce((s, hr) => s + hr.water, 0) + brush.resW;
}
