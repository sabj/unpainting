// The section brush (brush model 'section'): a tuft with a spine that lies on the paper, and one film law for what
// passes between the tuft and the paper. BRUSH-PHYSICS.md stages S1 (units and the transfer law) and S2 (tuft geometry).
//
// Geometry. The tuft is a chain of TUFT.sections points on the paper, from where it first touches (at the hand) back to
// the tip. Pressure lays more of it down: the share of the tuft in contact grows from nothing (the tip alone) to cMax,
// and the chain's length with it. The chain is towed: each point follows the one before it at the segment length, so the
// tip trails the hand and swings round a turn late, as a tractrix does. A round is a cone of circles along the chain,
// widest at the belly and coming to a point at the tip; a flat is a blade held at an angle to the path, swept along
// the chain. Footprint cells are covered by their distance to that shape, so an edge is antialiased and never stepped.
//
// Liquid. Every amount is physical: a lane's water in the legacy hair units times kappa is mm^3, a cell's depth times its
// area (mm^2) is mm^3, and time is the distance the hand moved over its speed (mm/s). The tuft has a head, the depth of
// liquid it stands its film at: proportional to its free liquid above the retention share, and negative (it sucks)
// below it. The paper's head is its standing water. Over a contact of length dt the two films level at a rate set by
// pressure, and a dry sheet's pores pull through the sizing where no film stands. The same law lays a loaded brush's
// film on dry paper, pours paint into a wet wash, lets a damp clean brush lift a wet wash, and leaves a nearly dry brush's
// paint only where the pores pull it, on the tooth it reaches. Films in contact also trade equal volumes, so colours
// merge even where the two heads are level.
import { soak, deposit, depositDry } from './sheet.mjs';
import { SIZING } from './sizing.mjs';

export const REF_MM = 280 / 1086;          // the cell the legacy per-cell brush numbers were tuned at, mm
export const TUFT = Object.freeze({
  liftPressure: .02,  // existing section contact cutoff: below this the hand has lifted
  sections: 6,
  speed: 60,          // mm/s: the hand's speed when a stroke gives none
  rate: 30,           // 1/s: how fast the tuft's film and the paper's level at full pressure
  suck: 0.6,          // head (depth) of a bone-dry tuft
  pore: 0.15,         // head of a dry sheet's pores, through the sizing
  poreFilm: 0.03,     // mm: a standing film this deep keeps the tuft off the pores (1/e), the sheet's own film depth
  refSpeed: 60,       // the hand speed the legacy per-step feed was tuned at, mm/s
  wick: 60,           // 1/s: the slowest the belly refills the tips by capillary flow
  keep: 0.5,          // a tuft's retention share, of the legacy free threshold
  mix: 0.25,          // the share of the film under the hairs that the moving hairs stir into their own (the rest only levels)
  creep: 0.8,         // the share of a press's growth the tuft's tip slides out by (the rest it bows)
  // mm: the film a fully loaded tuft stands on dry sized paper, times the brush's wetness (0.9 by default, so 0.2 mm).
  // A loaded wash brush leaves 0.1 to 0.25 mm of liquid (100 to 250 g of water a square metre) with a bead at its
  // trailing edge; a puddle poured or flooded on stands deeper (0.3 mm and more). This was the wetness itself read as
  // millimetres (0.9 mm), so a five-sweep square stood 0.75 mm deep, two and a half times the poured puddle, and dried
  // with a heavy outline (rim 2.4 over interior; real brushed washes 1.03 to 1.29). The rim follows from it: the
  // thinner film loses more of its water to the pores, where the pinned edge's flow cannot carry its pigment.
  head: 0.22,
});

// The tuft's proportions, in belly half-widths (R): its length, the most of it pressure lays down, where the belly is
// (share of the length from the ferrule), and for a flat the blade's half-thickness.
export const tuftShape = flat => (flat ? { length: 2.4, cMax: 0.35, belly: 0, thick: 0.12 } : { length: 4.5, cMax: 0.62, belly: 0.45, thick: 0 });

/** The share of the tuft's length in contact at pressure p. */
export const contactShare = (shape, p) => (p > 0 ? shape.cMax * Math.min(1.2, p) ** 0.85 : 0);

/** A round tuft's half-width at s (0 at the ferrule, 1 at the tip), as a share of the belly's. */
export function roundProfile(s, belly = 0.45) {
  if (s <= belly) return 0.8 + 0.2 * (s / belly);
  return Math.max(0.03, (1 - s) / (1 - belly));
}

/** mm^3 per unit of lane water. A metered brush (loadWater) was loaded in mm^3 / mmPerCell^2; a legacy brush's
 *  capacity was tuned at REF_MM cells, with hair counts in proportion to its radius in cells, so its volume in mm^3 is
 *  its legacy total times mmPerCell x REF_MM whatever the cell. */
export const kappaOf = (brush, mmPerCell) => (brush.loadWater > 0 ? mmPerCell * mmPerCell : mmPerCell * REF_MM);

/** The head (depth) of a lane at saturation sat: the film it stands with free liquid above the retention share `free`, or
 *  its suction below it. */
export function headOf(sat, free, Hb, suck = TUFT.suck) {
  // A tuft holds its film near full head while it has liquid to spare and loses it fast as the last of it goes: its
  // capillary pressure curve is flat over most of the load (1 - (1 - x)^3 of the free share x).
  return sat >= free ? Hb * (1 - (1 - Math.min(1, (sat - free) / Math.max(1e-6, 1 - free))) ** 3) : suck * (sat - free) / Math.max(1e-6, free);
}

/** Feed rate (1/s) from the legacy per-step feed share, no slower than a tuft wicks (TUFT.wick). */
export const feedRate = feed => Math.max(TUFT.wick, -Math.log(1 - Math.min(0.99, Math.max(0, feed))) / (0.7 * REF_MM / TUFT.refSpeed));

/** Move the towed chain `pts` (x0, y0, x1, y1 ... in cells, the hand first, then each segment's length) for the hand
 *  at (hx, hy), segment length seg (cells), the previous step's seg0, and the direction (dx, dy) a chain lies in when
 *  it has none. A point further than seg from the one before it is pulled in along the line between them (towed); a
 *  segment shorter than seg grows by TUFT.creep of the growth of seg that the hand's travel does not take up, as pressure
 *  bends the tuft over and its tip slides. With `hold` the tip is held where it landed: nothing slides, and the tuft
 *  only unrolls between the landing point and the hand as the hand moves away from it.
 *  Returns pts (made, gathered at the hand, when null). */
export function moveChain(pts, S, hx, hy, seg, seg0, dx, dy, hold = false) {
  const moved = pts ? Math.hypot(hx - pts[0], hy - pts[1]) : 0;
  if (!pts) { pts = new Float64Array(3 * S); for (let j = 0; j < S; j++) { pts[2 * j] = hx; pts[2 * j + 1] = hy; } }
  pts[0] = hx; pts[1] = hy;
  // what the press grows the tuft by that the hand's own travel does not take up slides the tip out: all of it in a tap,
  // little of it when the brush lands on the move (its tip holds where it touched and the hand draws the belly down)
  const grow = hold ? 0 : Math.max(0, seg - seg0 - moved / (S - 1));
  for (let j = 1; j < S; j++) {
    const ax = pts[2 * j - 2], ay = pts[2 * j - 1];
    let ex = pts[2 * j] - ax, ey = pts[2 * j + 1] - ay, L = Math.hypot(ex, ey);
    const previousLength = L;
    if (L > 1e-9) { ex /= L; ey /= L; }
    // the line of the chain before this point (the lie direction at the hand)
    let px = dx, py = dy;
    if (j > 1) { const qx = ax - pts[2 * j - 4], qy = ay - pts[2 * j - 3], q = Math.hypot(qx, qy); if (q > 1e-9) { px = qx / q; py = qy / q; } }
    const own = pts[2 * S + j - 1];
    if (L <= 1e-9 || (own <= 0 && !hold)) { ex = px; ey = py; L = 0; } // gathered at the one before: it lies on in the chain's line
    const to = L > seg ? seg : Math.min(seg, Math.max(L, own + TUFT.creep * grow));
    if (L < to && ex * px + ey * py < 0) { ex = px; ey = py; } // a segment growing under a press lies on in the chain's line
    // A stationary held point must remain exactly where it landed. Rebuilding
    // it from a normalized vector round-tripped its coordinates by a few ulps;
    // the stroke mistook that arithmetic noise for the tip being towed and
    // released the entire held chain at a different step in a translated ROI.
    if (to !== previousLength) { pts[2 * j] = ax + ex * to; pts[2 * j + 1] = ay + ey * to; }
    pts[2 * S + j - 1] = to;
  }
  return pts;
}

// Signed distance from (X, Y) in a cone segment's frame (X across, >= 0; Y along from A) to a cone of radii r1 at A and
// r2 at h (Quilez's uneven capsule), with precomputed b = (r1 - r2) / h and a = sqrt(1 - b^2) (a < 0 when degenerate).
// Endcap distances use world-frame squared distances (d1sq, d2sq) so adjacent segments sharing a joint get bit-identical distances.
function coneDist(X, Y, h, r1, r2, b, a, d1sq, d2sq) {
  if (a < 0) { const d1 = Math.sqrt(d1sq) - r1, d2 = Math.sqrt(d2sq) - r2; return d1 < d2 ? d1 : d2; }
  const k = -b * X + a * Y;
  if (k < 0) return Math.sqrt(d1sq) - r1;
  if (k > a * h) return Math.sqrt(d2sq) - r2;
  return X * a + Y * b - r1;
}
// Signed distance to a box of half-extents (a, b) with corners rounded at rc.
function boxDist(u, v, a, b, rc) {
  const qx = (u < 0 ? -u : u) - a + rc, qy = (v < 0 ? -v : v) - b + rc, mx = qx > 0 ? qx : 0, my = qy > 0 ? qy : 0;
  return (my === 0 ? mx : mx === 0 ? my : Math.hypot(mx, my)) + (qx > qy ? (qx < 0 ? qx : 0) : (qy < 0 ? qy : 0)) - rc;
}

/**
 * Visit every cell the tuft may cover: visit(i, d, across, x, y) with d the cell centre's signed distance to the
 * shape in cells and across its place across the tuft (-1 .. 1). `g` is { pts, S, rad (per point: a round's
 * half-width, a flat's blade half-length), flat, bx, by (blade direction), thick (blade half-thickness), onBox }; onBox,
 * when set, is told the box before any cell is visited. `pad` widens
 * the box the cells are taken from (edge noise). With `cut`, a cell further than cut from the shape is not visited: each
 * row is walked only where some part of the shape can come within cut, and only the parts that can are measured; a cell
 * that is visited gets the same distance and place across as without it. Cells set in `observedMask` are not visited; with
 * `solid` ({lo, end} per row, kept by the caller between steps) the stretch they cover is passed over in one go.
 * Returns [x0, y0, x1, y1], the box visited.
 */
export function footprint(g, w, h, pad, visit, cut = Infinity) {
  const { pts, S, rad, flat } = g;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, rmax = 0;
  for (let j = 0; j < S; j++) { const x = pts[2 * j], y = pts[2 * j + 1]; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); rmax = Math.max(rmax, rad[j]); }
  const m = rmax + (flat ? g.thick : 0) + pad + 1;
  const X0 = Math.max(0, Math.floor(x0 - m)), X1 = Math.min(w - 1, Math.ceil(x1 + m)), Y0 = Math.max(0, Math.floor(y0 - m)), Y1 = Math.min(h - 1, Math.ceil(y1 + m));
  if (X1 < X0 || Y1 < Y0) return null;
  g.onBox?.(X0, Y0, X1, Y1);
  if (flat) return flatFootprint(g, w, X0, Y0, X1, Y1, visit, cut);
  // per segment: origin, axis, length, end radii, precomputed cone slope (b, a), and end vertex (11 numbers a segment)
  const ns = S - 1, seg = g._seg && g._seg.length === 11 * ns ? g._seg : (g._seg = new Float64Array(11 * ns));
  const on = g._on && g._on.length >= ns ? g._on : (g._on = new Int32Array(ns));
  for (let j = 0; j < ns; j++) {
    const ax = pts[2 * j], ay = pts[2 * j + 1], bx = pts[2 * j + 2], by = pts[2 * j + 3], ex = bx - ax, ey = by - ay, L = Math.sqrt(ex * ex + ey * ey), o = 11 * j;
    const r1 = rad[j], r2 = rad[j + 1];
    seg[o] = ax; seg[o + 1] = ay; seg[o + 2] = L > 1e-9 ? ex / L : 1; seg[o + 3] = L > 1e-9 ? ey / L : 0; seg[o + 4] = L; seg[o + 5] = r1; seg[o + 6] = r2;
    if (L > 1e-6 && Math.abs(r1 - r2) < L) { const cb = (r1 - r2) / L; seg[o + 7] = cb; seg[o + 8] = Math.sqrt(1 - cb * cb); }
    else { seg[o + 7] = 0; seg[o + 8] = -1; }
    seg[o + 9] = bx; seg[o + 10] = by;
  }
  // Per active segment of a row, kept contiguously (stride RS) so the cell loop reads one run of numbers: the segment's origin,
  // axis, length, end radii, cone slope, the row's own terms, and the x-span within which it can come within `cut` of a cell.
  const RS = 16, rs = g._rs && g._rs.length >= RS * ns ? g._rs : (g._rs = new Float64Array(RS * ns));
  const spLo = g._spLo && g._spLo.length >= ns ? g._spLo : (g._spLo = new Float64Array(ns)), spHi = g._spHi && g._spHi.length >= ns ? g._spHi : (g._spHi = new Float64Array(ns));
  const start = cut < Infinity ? cut + 1e-9 : Infinity, obs = g.observedMask ?? null, solid = obs ? g.solid ?? null : null;
  for (let y = Y0; y <= Y1; y++) {
    const py = y + 0.5, row = y * w;
    // the segments whose capsule (wider radius, widened by cut) reaches this row, and the span of the row they can reach
    let n = 0, xa = X0, xb = X1;
    if (start < Infinity) {
      let lo = Infinity, hi = -Infinity;
      for (let j = 0; j < ns; j++) {
        const o = 11 * j, ax = seg[o], ay = seg[o + 1], bx = seg[o + 9], by = seg[o + 10], Rc = (seg[o + 5] > seg[o + 6] ? seg[o + 5] : seg[o + 6]) + start + 1e-6;
        if (py < (ay < by ? ay : by) - Rc || py > (ay > by ? ay : by) + Rc) continue;
        // the part of the axis within Rc of the row in y, then Rc either side in x
        let ta = 0, tb = 1;
        if (by !== ay) { const t1 = (py - Rc - ay) / (by - ay), t2 = (py + Rc - ay) / (by - ay); ta = Math.max(0, Math.min(t1, t2)); tb = Math.min(1, Math.max(t1, t2)); }
        const xA = ax + (bx - ax) * ta, xB = ax + (bx - ax) * tb;
        const xLo = (xA < xB ? xA : xB) - Rc, xHi = (xA > xB ? xA : xB) + Rc;
        if (xLo < lo) lo = xLo; if (xHi > hi) hi = xHi;
        spLo[n] = xLo; spHi[n] = xHi;
        on[n++] = o;
      }
      if (!n) continue;
      xa = Math.max(X0, Math.floor(lo - 0.5)); xb = Math.min(X1, Math.ceil(hi - 0.5));
    } else for (let j = 0; j < ns; j++) { spLo[n] = -Infinity; spHi[n] = Infinity; on[n++] = 11 * j; }
    for (let q = 0; q < n; q++) {
      const o = on[q], r = RS * q, dy = py-seg[o+1], dy2 = py-seg[o+10];
      rs[r] = seg[o]; rs[r+1] = seg[o+2]; rs[r+2] = seg[o+3]; rs[r+3] = seg[o+4]; rs[r+4] = seg[o+5]; rs[r+5] = seg[o+6];
      rs[r+6] = seg[o+7]; rs[r+7] = seg[o+8]; rs[r+8] = seg[o+9];
      rs[r+9] = dy*seg[o+3]; rs[r+10] = dy*seg[o+2]; rs[r+11] = dy*dy; rs[r+12] = dy2*dy2;
      rs[r+13] = seg[o+5] > seg[o+6] ? seg[o+5] : seg[o+6]; rs[r+14] = spLo[q]; rs[r+15] = spHi[q];
    }
    const run0 = solid ? solid.lo[y] : 0, run1 = solid ? solid.end[y] : 0;
    for (let x = xa; x <= xb; x++) {
      // A read-only union prediction has already accounted for this cell. The
      // physical brush always evaluates every contact and has no observed mask.
      if (x >= run0 && x < run1) { x = run1 - 1; continue; }
      if (obs && obs[row + x]) continue;
      const px = x + 0.5;
      let best = start, across = 0;
      for (let q = 0, r = 0; q < n; q++, r += RS) {
        // a segment whose span (its capsule widened by cut, in x) does not reach this cell cannot come nearer than the
        // cut, so the test below would pass it over
        if (px < rs[r+14] || px > rs[r+15]) continue;
        const ax = rs[r], ex = rs[r+1], ey = rs[r+2], L = rs[r+3], r1 = rs[r+4], r2 = rs[r+5];
        const dx = px - ax, Y = dx * ex + rs[r+9], Xs = -dx * ey + rs[r+10];
        // the cone lies inside the capsule of its wider radius round its axis: a segment that cannot come nearer than the
        // nearest so far is passed over (the result is the same)
        const Yc = Y < 0 ? Y : Y > L ? Y - L : 0;
        const lim = best + rs[r+13];
        if (lim <= 0 || Xs * Xs + Yc * Yc >= lim * lim) continue;
        const d1sq = dx * dx + rs[r+11], dx2 = px - rs[r+8], d2sq = dx2 * dx2 + rs[r+12];
        const d = L > 1e-6 ? coneDist(Xs < 0 ? -Xs : Xs, Y, L, r1, r2, rs[r+6], rs[r+7], d1sq, d2sq) : Math.sqrt(d1sq) - (r1 > r2 ? r1 : r2);
        if (d < best) { best = d; const t = L > 1e-6 ? (Y <= 0 ? 0 : Y >= L ? 1 : Y / L) : 0, rr = r1 + (r2 - r1) * t; across = rr > 1e-6 ? Math.max(-1, Math.min(1, Xs / rr)) : 0; }
      }
      if (best === start && start < Infinity) continue;
      visit(row + x, best, across, x, y);
    }
    if (solid) growRun(obs, solid, y, row, w, xa, xb);
  }
  return [X0, Y0, X1, Y1];
}
// The stretch of a row a stroke's prediction has already covered without a gap, `lo` up to but not including `end`: the next
// step passes over it in one go, so a step costs as its edge does and not as its area. It starts at the middle of the row's span.
function growRun(obs, solid, y, row, w, xa, xb) {
  let lo = solid.lo[y], end = solid.end[y];
  if (lo === end) { lo = end = (xa + xb) >> 1; if (!obs[row + lo]) return; }
  while (lo > 0 && obs[row + lo - 1]) lo--;
  while (end < w && obs[row + end]) end++;
  solid.lo[y] = lo; solid.end[y] = end;
}
function flatFootprint(g, w, X0, Y0, X1, Y1, visit, cut) {
  const { pts, S, rad, bx, by, thick } = g, nx = -by, ny = bx;
  // sub-points along the chain no further apart than the blade is thick, so the swept blade has no gaps: x, y, the
  // blade's half-length there, the radius of its box's circumcircle, and where it lies along and across the blade
  let n = 0;
  for (let j = 0; j + 1 < S; j++) n += Math.max(1, Math.ceil(Math.hypot(pts[2 * j + 2] - pts[2 * j], pts[2 * j + 3] - pts[2 * j + 1]) / Math.max(0.35, 0.7 * thick)));
  n++;
  const sub = g._sub && g._sub.length >= 6 * n ? g._sub : (g._sub = new Float64Array(6 * n + 96));
  const on = g._on && g._on.length >= n ? g._on : (g._on = new Int32Array(n + 16));
  const ord = g._ord && g._ord.length >= n ? g._ord : (g._ord = new Int32Array(n + 16)), vsS = g._vs && g._vs.length >= n ? g._vs : (g._vs = new Float64Array(n + 16));
  let o = 0;
  const put = (x, y, a) => { sub[o] = x; sub[o + 1] = y; sub[o + 2] = a; sub[o + 3] = Math.sqrt(a * a + thick * thick); sub[o + 4] = x * bx + y * by; sub[o + 5] = x * nx + y * ny; o += 6; };
  for (let j = 0; j + 1 < S; j++) {
    const ax = pts[2 * j], ay = pts[2 * j + 1], ex = pts[2 * j + 2] - ax, ey = pts[2 * j + 3] - ay, m = Math.max(1, Math.ceil(Math.hypot(ex, ey) / Math.max(0.35, 0.7 * thick)));
    for (let q = 0; q < m; q++) { const t = q / m; put(ax + ex * t, ay + ey * t, rad[j] + (rad[j + 1] - rad[j]) * t); }
  }
  put(pts[2 * S - 2], pts[2 * S - 1], rad[S - 1]);
  const start = cut < Infinity ? cut + 1e-9 : Infinity, obs = g.observedMask ?? null, solid = obs ? g.solid ?? null : null;
  for (let y = Y0; y <= Y1; y++) {
    const py = y + 0.5;
    // the sub-points whose box can come within cut of this row, and the span of the row their circles reach
    let k = 0, xa = X0, xb = X1;
    if (start < Infinity) {
      let lo = Infinity, hi = -Infinity;
      for (let q = 0; q < o; q += 6) {
        const Rc = sub[q + 3] + start + 1e-5, dy = py - sub[q + 1];
        if (dy > Rc || dy < -Rc) continue;
        const half = Math.sqrt(Rc * Rc - dy * dy);
        if (sub[q] - half < lo) lo = sub[q] - half;
        if (sub[q] + half > hi) hi = sub[q] + half;
        on[k++] = q;
      }
      if (!k) continue;
      xa = Math.max(X0, Math.floor(lo - 0.5)); xb = Math.min(X1, Math.ceil(hi - 0.5));
    } else for (let q = 0; q < o; q += 6) on[k++] = q;
    // the sub-points sorted by where they lie across the blade: a cell measures them outward from its own place across,
    // and stops once the rest lie further across than the nearest so far (a tie goes to the earliest on the chain, so
    // the first nearest wins as before)
    for (let r = 0; r < k; r++) {
      const q = on[r], v = sub[q + 5];
      let s2 = r;
      while (s2 > 0 && vsS[s2 - 1] > v) { vsS[s2] = vsS[s2 - 1]; ord[s2] = ord[s2 - 1]; s2--; }
      vsS[s2] = v; ord[s2] = r;
    }
    let p = 0;
    const run0 = solid ? solid.lo[y] : 0, run1 = solid ? solid.end[y] : 0;
    for (let x = xa; x <= xb; x++) {
      if (x >= run0 && x < run1) { x = run1 - 1; continue; }
      if (obs && obs[y * w + x]) continue;
      const px = x + 0.5, U = px * bx + py * by, V = px * nx + py * ny;
      while (p > 0 && vsS[p - 1] >= V) p--;
      while (p < k && vsS[p] < V) p++;
      let best = start, across = 0, won = k;
      for (let side = 0; side < 2; side++) {
        for (let s2 = side ? p - 1 : p; side ? s2 >= 0 : s2 < k; side ? s2-- : s2++) {
          const lv = (side ? V - vsS[s2] : vsS[s2] - V) - thick - 1e-6;
          if (lv > best) break;
          const at = ord[s2], q = on[at], a = sub[q + 2], lu = Math.abs(U - sub[q + 4]) - a - 1e-6;
          // the blade lies within its box: one whose box cannot come nearer than the nearest so far is passed over (with
          // a margin over rounding, so the result is the same)
          if (lu > best || ((lu === best || lv === best) && at > won)) continue;
          const dx = px - sub[q], dy = py - sub[q + 1];
          const u = dx * bx + dy * by, v = dx * nx + dy * ny;
          const d = boxDist(u, v, a, thick, Math.min(thick, a));
          if (d < best || (d === best && at < won)) { best = d; across = a > 1e-6 ? Math.max(-1, Math.min(1, u / a)) : 0; won = at; }
        }
      }
      if (best === start && start < Infinity) continue;
      visit(y * w + x, best, across, x, y);
    }
    if (solid) growRun(obs, solid, y, y * w, w, xa, xb);
  }
  return [X0, Y0, X1, Y1];
}

/**
 * One lane against one cell for one step. `a` is the share of the difference that levels in this step (1 - exp(-k dt)),
 * `share` the share of the cell's area the tuft's liquid touches (its footprint's cover of the cell, and the tooth it
 * reaches), `hb` the lane's head, `g` lane units per depth unit of one cell, `lane` { water, pig } with its capacity
 * `capL` and retention `freeAt` (lane units). The cell's water is its mean depth, so where the tuft wets a share of it
 * the film levels towards that share of the head: an edge cell, or a pitted one, holds less. Returns the water the lane
 * lost (lane units, negative when it took up). Conserves water and every pigment between lane and cell.
 */
export function exchangeCell(sheet, i, lane, capL, freeAt, a, share, hb, g, buf) {
  const K = sheet.K, W = sheet.W[i], start = lane.water, G = sheet.G, lp = lane.pig;
  // 1. the films in contact trade equal volumes: colour passes even where the heads are level
  if (W > 1e-9 && lane.water > 1e-12 && hb > 0) {
    const X = TUFT.mix * a * share * Math.min(W, hb, lane.water / g), invLw = 1 / lane.water, invW = 1 / W;
    for (let k = 0; k < K; k++) {
      const lpk = lp[k], gpk = G[k][i];
      if (lpk === 0 && gpk === 0) continue;
      let d = X * (lpk * invLw - gpk * invW);
      if (d > 0) { const capG = lpk / g; if (d > capG) d = capG; }
      else if (d < -gpk) d = -gpk;
      G[k][i] = gpk + d; lp[k] = lpk - d * g;
    }
  }
  // 2. the films level: the tuft pours into a lower film and drinks from a higher one
  const J = hb * share > W ? a * (hb * share - W) : hb < W ? a * share * (hb - W) : 0;
  if (J > 0) {
    const give = Math.min(J, Math.max(0, lane.water - freeAt) / g);
    if (give > 0) {
      const f = give / lane.water;
      for (let k = 0; k < K; k++) {
        const lpk = lp[k];
        if (lpk !== 0) { const bk = lpk * f; buf[k] = bk; lp[k] = lpk - bk * g; } else buf[k] = 0;
      }
      lane.water -= give * g;
      if (sheet.M[i]) deposit(sheet, i, give, buf); else soak(sheet, i, give, buf, give);
    }
  } else if (J < 0 && W > 1e-9) {
    const take = Math.min(-J, W, Math.max(0, capL - lane.water) / g);
    if (take > 0) {
      const f = take / W;
      for (let k = 0; k < K; k++) { const gpk = G[k][i]; if (gpk !== 0) { const q = gpk * f; G[k][i] = gpk - q; lp[k] += q * g; } }
      sheet.W[i] -= take; lane.water += take * g; sheet.wetDirty = 1;
    }
  }
  // 3. a dry sheet's pores pull from the tuft through the sizing where they touch it; a film standing between them
  //    feeds them instead (the sheet's own absorption), and the tuft keeps that film up. The sizing holds a loaded
  //    tuft's free liquid out of the pores as soak does (only 1 - SIZING of its head pushes in), and the pores drink
  //    through a standing film only once it is thinner than the sheet's film (poreFilm). Both pulled at full head, a
  //    loaded flat's first touch filled the pores (0.32 of 0.375 mm) and fixed the paint they drank on the fibres where
  //    each lane and each sweep laid it, so a wash laid in sweeps dried in lanes and bands the film could not level.
  //    Below retention, the dry pores still draw from connected liquid among the damp hairs. TUFT.pore is the
  //    effective head after sizing, not the full capillary suction: scale its conductance by the retained liquid
  //    share (1 + hb / suck), which vanishes only for a bone-dry tuft.
  const cap = sheet.paper.capacity[i], si = sheet.s[i], dryness = cap > 0 ? Math.max(0, 1 - si / cap) : 0;
  if (dryness > 0 && lane.water > 1e-12 && share * cap > si) {
    const free = hb > 0 ? hb : 0, push = free * (1 - SIZING * free / (free + TUFT.poreFilm));
    const pull = TUFT.pore * dryness * (hb < 0 ? Math.max(0, 1 + hb / TUFT.suck) : 1);
    const wNow = sheet.W[i], expW = wNow > 0 ? Math.exp(-wNow / TUFT.poreFilm) : 1;
    const Jp = Math.min(a * share * (push + pull) * expW, lane.water / g, share * cap - si); // only the pores it touches
    if (Jp > 1e-12) {
      const f = Jp / lane.water;
      for (let k = 0; k < K; k++) {
        const lpk = lp[k];
        if (lpk !== 0) { const bk = lpk * f; buf[k] = bk; lp[k] = lpk - bk * g; } else buf[k] = 0;
      }
      lane.water -= Jp * g;
      depositDry(sheet, i, Jp, buf);
    }
  }
  return start - lane.water;
}

/** Reach below the paper's local mean, in relief units. Pressure bends bristles onto crests even with no free film.
 *  Liquid bridges their gaps as the tuft fills: the connected liquid share grows as saturation cubed. Film head
 *  alone cannot set contact (its capillary curve is already almost flat at half load). A loaded tuft spans the pits;
 *  a damp one leaves their hollows white. */
export function toothReach(sat, p, bridge, wander = 1) {
  const pressure = Math.max(0, Math.min(1, p)), contact = -0.7 + 0.5 * pressure;
  const full = (bridge > 0 ? bridge : 3) * (0.55 + 0.45 * pressure) * wander;
  return contact + (full - contact) * Math.max(0, Math.min(1, sat)) ** 3;
}
