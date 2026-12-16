// The dip pen (pen.mjs touch) on the GPU. One workgroup walks a stroke's touches in order, as the nib does; for each:
// the cells under the tines drink what they want; the ink then wicks out through the pores, the pen's Dijkstra search
// becoming relaxation over a window round the nib until the path distances settle (their conductances depend on how
// full each pore gets at its own distance, so the settled distances are the ones the search finds); the drop and the slit
// share out what all the cells want; dye travels less far than water, the fibres under the nib holding what the margin
// lost. The touches' positions are planned on the CPU (planPen); the ink left, the drop, the pen's clock and its per-cell
// drive and fill stay on the GPU. The paper's static fields go up once (paperFields).
const STALE = 60;
const WGSL = /* wgsl */ `
struct U { w: u32, h: u32, n: u32, K: u32, count: u32, stride: u32, xOff: u32, p1: u32,
  nib: f32, flex: f32, pad: f32, reach: f32, wick: f32, feed: f32, starve: f32, depth: f32,
  travel: f32, sizing: f32, strength: f32, capacity: f32, damp: f32, cTot: f32, refillBelow: f32, f1: f32,
  conc: array<vec4<f32>, 4> }
@group(0) @binding(0) var<uniform> u: U;
// the stroke: the pen's ink, drop, clock and where it stopped (4), its touches (x, y, p, dt, nw < 0 for none, and 1 where
// the CPU pen checks its ink first: 6 each), then the window's scratch from xOff: dist (two), sat, want, share, hold, role
@group(0) @binding(1) var<storage, read_write> B: array<f32>;
@group(0) @binding(3) var<storage, read_write> W: array<f32>;
@group(0) @binding(4) var<storage, read_write> S: array<f32>;
@group(0) @binding(5) var<storage, read_write> M: array<u32>;
@group(0) @binding(6) var<storage, read_write> EVER: array<u32>;
@group(0) @binding(7) var<storage, read_write> G: array<f32>;
@group(0) @binding(8) var<storage, read_write> P: array<f32>;
@group(0) @binding(9) var<storage, read_write> D: array<f32>;
// the pen's cells: the paper's capacity, height, tooth, valley, fdx, fdy, grain and pin (8n), then the pen's drive A, given
// and the clock it saw each cell at (3n from 8n)
@group(0) @binding(10) var<storage, read_write> PC: array<f32>;
@group(0) @binding(11) var<storage, read> RESIST: array<u32>;
var<workgroup> red: array<f32, 256>;
var<workgroup> redB: array<f32, 256>;
var<workgroup> redC: array<f32, 256>;
var<workgroup> flag: atomic<u32>;
var<workgroup> plain: u32;
var<workgroup> stv: vec4<f32>;
const INF = 3.0e38;
fn smoothstep01(x: f32) -> f32 { if (x <= 0.0) { return 0.0; } if (x >= 1.0) { return 1.0; } return x * x * (3.0 - 2.0 * x); }
fn cap(i: u32) -> f32 { return PC[8u * i]; }
fn dampOf(i: u32) -> f32 { var e = 0.0; if (EVER[i] != 0u) { e = S[i] / cap(i); } return min(1.0, max(u.damp, e + select(0.0, 1.0, M[i] != 0u))); }
fn concK(k: u32) -> f32 { return u.conc[k / 4u][k % 4u]; }
fn sumRed(li: u32) { workgroupBarrier(); for (var s = 128u; s > 0u; s /= 2u) { if (li < s) { red[li] += red[li + s]; redB[li] += redB[li + s]; redC[li] += redC[li + s]; } workgroupBarrier(); } }
// what an imbibed pore at path distance d takes: its fill target from the drive gathered so far (A and given as they are,
// or zero when the pen last saw the cell long ago); returns (want, sat, A after this touch's drive)
fn imbibe(j: u32, d: f32, Dv: f32, dt: f32, pull: f32, clock: f32) -> vec3<f32> {
  var A = PC[8u * u.n + 3u * j]; var given = PC[8u * u.n + 3u * j + 1u];
  if (PC[8u * u.n + 3u * j + 2u] < clock - ${STALE}.0) { A = 0.0; given = 0.0; }
  let damp = dampOf(j); let c = cap(j); let fj = c * (u.depth + (1.0 - u.depth) * damp);
  A += Dv * (1.0 + 3.0 * damp) * dt / (d + 0.5);
  let ratio = A / (d * PC[8u * j + 7u]); let fillTarget = fj * smoothstep01((ratio - 0.4) / 0.8);
  let limit = select(max(0.0, c - S[j]), c, damp > 0.05);
  var want = min(limit, max(0.0, fillTarget - given));
  if (M[j] != 0u && ratio > 0.4) { want += 0.04 * dt * pull; }
  var sat = 1.0; if (fj != 0.0) { sat = min(1.0, (given + want) / fj); } else { sat = min(1.0, given + want); }
  return vec3<f32>(want, sat, A);
}
@compute @workgroup_size(256)
fn pen(@builtin(local_invocation_index) li: u32) {
  let w = i32(u.w); let h = i32(u.h); let wn0 = u.stride;
  for (var q = 0u; q < u.count; q++) {
    let x = B[4u + 6u * q]; let y = B[4u + 6u * q + 1u]; let p = B[4u + 6u * q + 2u]; let dt = B[4u + 6u * q + 3u]; let nw = B[4u + 6u * q + 4u];
    // where pen.mjs checks the ink before a touch, a pen that wants refilling (below refillBelow of its capacity) or has run
    // dry stops here: B[3] says where, and the CPU dips it or ends the stroke
    if (li == 0u) {
      plain = select(1u, 0u, B[0] <= 0.0 && B[1] <= 0.0);
      if (B[4u + 6u * q + 5u] != 0.0 && (B[0] < u.refillBelow * u.capacity || plain == 0u)) { B[3] = f32(q); plain = 2u; }
    }
    if (workgroupUniformLoad(&plain) == 2u) { break; }
    if (workgroupUniformLoad(&plain) == 0u) { continue; }   // the nib has run dry: it touches nothing more
    if (li == 0u) { stv = vec4<f32>(B[0], B[1], B[2], 0.0); }
    let st = workgroupUniformLoad(&stv);
    let ink = st.x; let drop = st.y; let clock = st.z + 1.0;
    let fill = ink / u.capacity;
    var pull = 1.0; if (drop <= 0.0) { pull = smoothstep01((fill - 0.01) / u.starve); }
    var dropR = 0.0; if (drop > 0.0) { dropR = min(2.0, 0.6 * sqrt(drop)); }
    var rc = (u.nib + u.flex * p) / 2.0; if (nw >= 0.0) { rc = nw / 2.0; } rc += dropR + u.pad;
    let R = i32(ceil(rc + 1.0)); let Rw = i32(ceil(rc + u.reach));
    let cx0 = max(0, i32(floor(x - f32(R)))); let cx1 = min(w - 1, i32(ceil(x + f32(R)))); let cy0 = max(0, i32(floor(y - f32(R)))); let cy1 = min(h - 1, i32(ceil(y + f32(R))));
    let wx0 = max(0, i32(floor(x - f32(Rw)))); let wx1 = min(w - 1, i32(ceil(x + f32(Rw)))); let wy0 = max(0, i32(floor(y - f32(Rw)))); let wy1 = min(h - 1, i32(ceil(y + f32(Rw))));
    let ww = max(0, wx1 - wx0 + 1); let wn = u32(ww * max(0, wy1 - wy0 + 1));
    // contact: with ink bridging the hollows every cell under the tines drinks; a starving nib touches only high fibres
    var seeds = 0.0;
    for (var l = li; l < wn; l += 256u) {
      let xx = wx0 + i32(l) % ww; let yy = wy0 + i32(l) / ww; let j = u32(yy * w + xx);
      B[u.xOff + l] = INF; B[u.xOff + wn0 + l] = INF; B[u.xOff + 2u * wn0 + l] = 0.0; B[u.xOff + 3u * wn0 + l] = 0.0; B[u.xOff + 6u * wn0 + l] = 0.0;
      if (xx < cx0 || xx > cx1 || yy < cy0 || yy > cy1) { continue; }
      let cover = min(1.0, rc + 0.5 - length(vec2<f32>(f32(xx) + 0.5 - x, f32(yy) + 0.5 - y))); if (cover <= 0.0) { continue; }
      if (pull < 1.0) { let ground = 0.5 * PC[8u * j + 1u] + 0.5 * PC[8u * j + 2u]; if (ground < 1.0 - pull * (1.1 + 0.4 * p)) { continue; } }
      if (PC[8u * u.n + 3u * j + 2u] < clock - ${STALE}.0) { PC[8u * u.n + 3u * j] = 0.0; PC[8u * u.n + 3u * j + 1u] = 0.0; } PC[8u * u.n + 3u * j + 2u] = clock;
      let damp = dampOf(j); let c = cap(j); let room = max(0.0, c - S[j]); let deep = 1.0 - (0.5 * PC[8u * j + 3u] + 0.5 * PC[8u * j + 2u]);
      let tau = u.sizing * (0.3 + 3.0 * deep * deep) / (1.0 + 6.0 * damp);
      var want = min(select(room, c, damp > 0.05), max(0.0, c * (u.depth + (1.0 - u.depth) * damp) * cover - PC[8u * u.n + 3u * j + 1u])) * (1.0 - exp(-dt * pull / tau));
      if (M[j] != 0u) { want += cover * 0.08 * dt * pull; }
      B[u.xOff + l] = 0.0; B[u.xOff + wn0 + l] = 0.0; B[u.xOff + 2u * wn0 + l] = 1.0; B[u.xOff + 3u * wn0 + l] = want; B[u.xOff + 6u * wn0 + l] = 1.0; seeds += 1.0;
    }
    red[li] = seeds; redB[li] = 0.0; redC[li] = 0.0; sumRed(li);
    let anySeed = workgroupUniformLoad(&red[0]) > 0.0;
    if (!anySeed) { if (li == 0u) { B[2] = clock; } storageBarrier(); workgroupBarrier(); continue; }   // the nib is off the sheet
    // imbibition: path distances through inked pores, relaxed until they settle
    let Dv = u.wick * u.strength * pull;
    if (Dv > 0.0) {
      var cur = 0u;
      for (var it = 0u; it < 4096u; it++) {
        // each reached pore's fill at its present distance, and so whether and how well it conducts
        for (var l = li; l < wn; l += 256u) {
          let d = B[u.xOff + cur * wn0 + l]; if (d >= INF || B[u.xOff + 6u * wn0 + l] == 1.0) { continue; }
          let xx = wx0 + i32(l) % ww; let yy = wy0 + i32(l) / ww;
          B[u.xOff + 2u * wn0 + l] = imbibe(u32(yy * w + xx), d, Dv, dt, pull, clock).y;
        }
        if (li == 0u) { atomicStore(&flag, 0u); }
        storageBarrier(); workgroupBarrier();
        let nxt = 1u - cur;
        for (var l = li; l < wn; l += 256u) {
          let xx = wx0 + i32(l) % ww; let yy = wy0 + i32(l) / ww; let k = u32(yy * w + xx);
          var best = B[u.xOff + cur * wn0 + l];
          let dk = dampOf(k); let steer = 0.3 + 0.7 * dk;
          var EX = array<i32, 8>(1, -1, 0, 0, 1, 1, -1, -1); var EY = array<i32, 8>(0, 0, 1, -1, 1, -1, 1, -1);
          for (var e = 0; e < 8; e++) {
            let ex = EX[e]; let ey = EY[e];
            let jx = xx - ex; let jy = yy - ey;   // the neighbour the ink comes from, stepping (ex, ey) to here
            if (jx < wx0 || jy < wy0 || jx > wx1 || jy > wy1) { continue; }
            let lj = u32((jy - wy0) * ww + (jx - wx0)); let dj = B[u.xOff + cur * wn0 + lj]; if (dj >= INF) { continue; }
            let sat = B[u.xOff + 2u * wn0 + lj]; if (sat < 0.05) { continue; }   // dry pores do not conduct
            let j = u32(jy * w + jx); let len = select(1.0, 1.41421356237, e >= 4);
            let along = abs(PC[8u * j + 4u] * f32(ex) + PC[8u * j + 5u] * f32(ey)) / len * PC[8u * j + 6u];
            let cond = (1.0 - steer + steer * (0.55 + 1.6 * along)) * (1.0 + 2.0 * dk) * sat;
            let nd = dj + len / cond;
            if (nd < best && nd <= u.reach) { best = nd; }
          }
          B[u.xOff + nxt * wn0 + l] = best;
          if (best < B[u.xOff + cur * wn0 + l]) { atomicStore(&flag, 1u); }
        }
        storageBarrier(); workgroupBarrier();
        if (li == 0u) { plain = atomicLoad(&flag); }
        cur = nxt;
        if (workgroupUniformLoad(&plain) == 0u) { break; }
      }
      // the settled pores take their drive and say what they want
      for (var l = li; l < wn; l += 256u) {
        let d = B[u.xOff + cur * wn0 + l]; B[u.xOff + l] = d;
        if (d >= INF || B[u.xOff + 6u * wn0 + l] == 1.0) { continue; }
        let xx = wx0 + i32(l) % ww; let yy = wy0 + i32(l) / ww; let j = u32(yy * w + xx);
        let r = imbibe(j, d, Dv, dt, pull, clock);
        if (PC[8u * u.n + 3u * j + 2u] < clock - ${STALE}.0) { PC[8u * u.n + 3u * j + 1u] = 0.0; }
        PC[8u * u.n + 3u * j] = r.z; PC[8u * u.n + 3u * j + 2u] = clock;
        if (r.x > 0.0) { B[u.xOff + 3u * wn0 + l] = r.x; B[u.xOff + 6u * wn0 + l] = 2.0; }
      }
      storageBarrier(); workgroupBarrier();
    }
    // supply: the drop first, then what the slit can feed in this time
    var wantSum = 0.0;
    for (var l = li; l < wn; l += 256u) { if (B[u.xOff + 6u * wn0 + l] != 0.0) { wantSum += B[u.xOff + 3u * wn0 + l]; } }
    red[li] = wantSum; redB[li] = 0.0; redC[li] = 0.0; sumRed(li);
    let wantAll = workgroupUniformLoad(&red[0]);
    if (wantAll <= 0.0) { if (li == 0u) { B[2] = clock; } storageBarrier(); workgroupBarrier(); continue; }
    let slit = u.feed * u.strength * (0.3 + p) * dt * pull; let supply = drop + min(ink, slit); let scale = min(1.0, supply / wantAll);
    // dye: fibres adsorb a share as the ink travels; the fibres under the nib hold what the margin lost, up to their capacity
    var lost = 0.0; var room = 0.0; var margin = 0.0;
    for (var l = li; l < wn; l += 256u) {
      let role = B[u.xOff + 6u * wn0 + l]; if (role == 0.0) { continue; }
      let xx = wx0 + i32(l) % ww; let yy = wy0 + i32(l) / ww; let j = u32(yy * w + xx);
      let water = B[u.xOff + 3u * wn0 + l] * scale; let d = B[u.xOff + l];
      var share = water; var hold = 0.0;
      if (role == 2.0) { let keep = exp(-d / (u.travel * (1.0 + dampOf(j)))); lost += water * (1.0 - keep); share = water * keep; margin += share; }
      else { var held = 0.0; for (var k = 0u; k < u.K; k++) { held += D[k * u.n + j]; } hold = max(0.0, 1.5 * cap(j) - held / u.cTot); room += hold; }
      B[u.xOff + 4u * wn0 + l] = share; B[u.xOff + 5u * wn0 + l] = hold;
    }
    red[li] = lost; redB[li] = room; redC[li] = margin; sumRed(li);
    let lostAll = red[0]; let roomAll = redB[0]; let marginAll = redC[0];
    let into = min(lostAll, roomAll); let back = lostAll - into;
    for (var l = li; l < wn; l += 256u) {
      let role = B[u.xOff + 6u * wn0 + l]; if (role == 0.0) { continue; }
      let xx = wx0 + i32(l) % ww; let yy = wy0 + i32(l) / ww; let i = u32(yy * w + xx);
      let water = B[u.xOff + 3u * wn0 + l] * scale; let share = B[u.xOff + 4u * wn0 + l];
      PC[8u * u.n + 3u * i + 1u] += water;
      var dye = share;
      if (roomAll > 0.0) { dye += into * B[u.xOff + 5u * wn0 + l] / roomAll; }
      if (role == 2.0 && marginAll > 0.0) { dye += back * share / marginAll; }
      if (water > 0.0) {
        let damp = dampOf(i);
        if (damp < 0.05) {   // sheet.mjs soak: dry pores drink, their fibres take the dye
          if (RESIST[i] == 1u) { W[i] += water; M[i] = 1u; EVER[i] = 1u; for (var k = 0u; k < u.K; k++) { let v = concK(k) * dye; if (v != 0.0) { G[k * u.n + i] += v; } } }
          else {
            let roomI = max(0.0, cap(i) - S[i]); var into2 = min(roomI, water); if (M[i] != 0u) { into2 = min(0.3 * roomI, water); }
            let f = into2 / water; S[i] += into2;
            for (var k = 0u; k < u.K; k++) { let v = concK(k) * dye; if (v != 0.0) { D[k * u.n + i] += v * f; } }
            if (water > into2) { W[i] += water - into2; M[i] = 1u; EVER[i] = 1u; for (var k = 0u; k < u.K; k++) { let v = concK(k) * dye * (1.0 - f); if (v != 0.0) { G[k * u.n + i] += v; } } }
          }
        } else {             // damp pores take what room they have and the dye joins their water
          let into2 = min(max(0.0, cap(i) - S[i]), water); S[i] += into2;
          let dd = min(1.0, damp);
          for (var k = 0u; k < u.K; k++) { let v = concK(k) * dye; if (v != 0.0) { P[k * u.n + i] += v * dd; D[k * u.n + i] += v * (1.0 - dd); } }
          if (water > into2) { W[i] += water - into2; M[i] = 1u; EVER[i] = 1u; }
        }
      } else if (dye > 0.0) { for (var k = 0u; k < u.K; k++) { D[k * u.n + i] += concK(k) * dye; } }
    }
    if (li == 0u) { let used = wantAll * scale; let fromDrop = min(drop, used); B[1] = drop - fromDrop; B[0] = max(0.0, ink - (used - fromDrop)); B[2] = clock; }
    storageBarrier(); workgroupBarrier();
  }
}`;

/** The paper's fields the pen reads, eight floats a cell (capacity, height, tooth, valley, fdx, fdy, grain, pin), for `patchy`. */
function paperFields(paper, patchy) {
  const { capacity, height, tooth, valley, fdx, fdy, grain } = paper, n = capacity.length, out = new Float32Array(8 * n);
  for (let i = 0; i < n; i++) {
    out.set([capacity[i], height[i], tooth[i], valley[i], fdx[i], fdy[i], grain[i], 1 + patchy * (Math.min(1, Math.max(0, (height[i] - valley[i]) * 2.5 + 0.5)) - 0.5)], 8 * i);
  }
  return out;
}

export const TOUCH = 6;
/**
 * The touches pen.mjs penStroke makes along `path`, TOUCH floats each (x, y, p, dt, nw or -1, and 1 where pen.mjs checks
 * the ink before the touch). `at` says, for those, the path's segment k and the step q of m it is at (for the mark tape).
 */
export function planPen(path, { spacing = 0.5 } = {}, at = null) {
  const out = [];
  const add = (x, y, p, dt, nw, check = 0) => out.push(x, y, p, dt, nw == null ? -1 : nw, check);
  for (let k = 0; k < path.length; k++) {
    const a = path[k];
    if (a.dwell) { for (let t = 0; t < a.dwell; t++) add(a.x, a.y, a.p ?? 0.5, Math.min(1, a.dwell - t)); continue; }
    const b = path[k + 1];
    if (!b || b.dwell) { if (path.length === 1) add(a.x, a.y, a.p ?? 0.5, spacing / Math.max(0.05, a.v ?? 1), a.nw); continue; }
    const L = Math.hypot(b.x - a.x, b.y - a.y), m = Math.max(1, Math.ceil(L / spacing)), va = a.v ?? 1, vb = b.v ?? va, na = a.nw, nb = b.nw ?? na;
    for (let q = 0; q < m; q++) {
      const u = q / m, v = Math.max(0.05, va + (vb - va) * u);
      if (at) at[out.length / TOUCH] = [k, q, m];
      add(a.x + (b.x - a.x) * u, a.y + (b.y - a.y) * u, (a.p ?? 0.5) + ((b.p ?? 0.5) - (a.p ?? 0.5)) * u, L / m / v, na == null ? undefined : na + (nb - na) * u, 1);
    }
  }
  return new Float32Array(out);
}

export class PenGpu {
  constructor(device) {
    const d = this.device = device;
    this.pipeline = d.createComputePipeline({ label: 'pen', layout: 'auto', compute: { module: d.createShaderModule({ code: WGSL }), entryPoint: 'pen' } });
    this.uniform = d.createBuffer({ size: 160, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.papers = new Map();
  }
  paperField(paper, patchy) {
    const key = patchy; let byPaper = this.papers.get(paper);
    if (!byPaper) this.papers.set(paper, byPaper = new Map());
    let b = byPaper.get(key);
    if (!b) { const data = paperFields(paper, patchy); b = this.device.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC }); this.device.queue.writeBuffer(b, 0, data); byPaper.set(key, b); }
    return b;
  }
  /** The pen's state on the GPU: ink, drop and clock, and a buffer of its cells (the paper's fields, its drive and fill). */
  state(pen, paper, n) {
    let s = pen._gpu;
    if (!s || s.device !== this.device || s.n !== n || s.paper !== paper) {
      const d = this.device, usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC;
      s = pen._gpu = { device: d, n, paper, scalars: d.createBuffer({ size: 16, usage }), cells: d.createBuffer({ size: 44 * n, usage }) };
      const init = new Float32Array(3 * n); for (let i = 0; i < n; i++) init[3 * i + 2] = -1e9;
      d.queue.writeBuffer(s.cells, 32 * n, init);
      const enc = d.createCommandEncoder(); enc.copyBufferToBuffer(this.paperField(paper, pen.patchy), 0, s.cells, 0, 32 * n); d.queue.submit([enc.finish()]);
      // a few pens keep their cells; an older one is dropped (a new stroke with it starts its cells afresh)
      this.live = (this.live ?? []).filter(q => q._gpu && q !== pen); this.live.push(pen);
      while (this.live.length > 3) { const old = this.live.shift(); old._gpu.scalars.destroy(); old._gpu.cells.destroy(); old._gpu = null; }
      s.synced = false;
    }
    // a dip on the CPU (dipPen) refills the reservoir: the GPU takes the new ink and drop
    if (!s.synced || s.ink !== pen.ink || s.drop !== pen.drop || s.clock !== pen.clock) this.device.queue.writeBuffer(s.scalars, 0, new Float32Array([pen.ink, pen.drop, pen.clock, 0]));
    s.synced = true;
    return s;
  }
  /**
   * Draw `pen` along `path` on GpuSheet `gs` (its paper `paper`, masking fluid in gs.b.RESIST). Resolves when the pen's ink,
   * drop and clock are back on the pen (12 bytes).
   */
  stroke(gs, paper, pen, path, options = {}) { return this.run(gs, paper, pen, planPen(path, options)); }
  /**
   * The same with the touches planned (planPen). `refillBelow` (0: never): at a checked touch where the ink is below this
   * share of the capacity, or the pen is dry, the stroke stops; resolves to that touch's index, or -1.
   */
  async run(gs, paper, pen, touches, refillBelow = 0) {
    const count = touches.length / TOUCH;
    if (!pen.conc || !count) return -1;
    const d = this.device, { n, w, h, K } = gs, s = this.state(pen, paper, n);
    let rcMax = 0;
    for (let q = 0; q < count; q++) rcMax = Math.max(rcMax, touches[TOUCH * q + 4] >= 0 ? touches[TOUCH * q + 4] / 2 : (pen.nib + pen.flex * touches[TOUCH * q + 2]) / 2);
    const Rw = Math.ceil(rcMax + 2 + pen.pad + pen.reach), stride = (2 * Rw + 2) ** 2, xOff = 4 + touches.length;
    const raw = new ArrayBuffer(160), U = new Uint32Array(raw), F = new Float32Array(raw);
    U.set([w, h, n, K, count, stride, xOff, 0]);
    F.set([pen.nib, pen.flex, pen.pad, pen.reach, pen.wick, pen.feed, pen.starve, pen.depth, pen.travel, pen.sizing, pen.strength, pen.capacity, pen.damp, pen.conc.reduce((a, v) => a + v, 0) || 1, refillBelow, 0], 8);
    F.set(pen.conc, 24);
    d.queue.writeBuffer(this.uniform, 0, raw);
    const bytes = (xOff + 7 * stride) * 4, B = d.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
    d.queue.writeBuffer(B, 16, touches);
    const b = gs.b, enc = d.createCommandEncoder();
    d.queue.writeBuffer(B, 12, Float32Array.of(-1));
    enc.copyBufferToBuffer(s.scalars, 0, B, 0, 12);
    const pass = enc.beginComputePass();
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, d.createBindGroup({ layout: this.pipeline.getBindGroupLayout(0), entries: [[0, this.uniform], [1, B], [3, b.W], [4, b.S], [5, b.M], [6, b.EVER], [7, b.G], [8, b.P], [9, b.D], [10, s.cells], [11, b.RESIST]].map(([binding, buffer]) => ({ binding, resource: { buffer } })) }));
    pass.dispatchWorkgroups(1); pass.end();
    const rb = d.createBuffer({ size: 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    enc.copyBufferToBuffer(B, 0, s.scalars, 0, 16); enc.copyBufferToBuffer(B, 0, rb, 0, 16); d.queue.submit([enc.finish()]);
    await rb.mapAsync(GPUMapMode.READ); const [ink, drop, clock, stop] = new Float32Array(rb.getMappedRange().slice(0)); rb.destroy(); B.destroy();
    Object.assign(pen, { ink, drop, clock }); Object.assign(s, { ink, drop, clock });
    return stop;
  }
  destroy() { this.uniform.destroy(); for (const q of this.live ?? []) { q._gpu?.scalars.destroy(); q._gpu?.cells.destroy(); q._gpu = null; } for (const m of this.papers.values()) for (const b of m.values()) b.destroy(); }
}
