// How a painter fills a shape with one wash: parallel, overlapping sweeps in one direction, carrying the wet edge (the
// bead) down from one sweep to the next, so the sweeps merge into one even film. No concentric rings.
//
// The direction is the shape's long axis unless one is given. The brush is the widest of the kit that fits the shape.
// Its centre runs inside the outline by its own radius, so the outline is met by the edge of the brush. The sweeps go
// back and forth (a zigzag), each turn running along the outline from the end of one sweep to the start of the next:
// so a zigzag is one stroke with two ends, and the sides of the shape are laid by the brush's edge as it turns. A part of
// the shape the sweeps cannot reach (a corner, a narrow arm) is filled the same way with the next smaller brush.
// Every path is a smooth line in millimetres: nothing follows a grid's steps.
// Plan time only.
import { traceOutlines } from './outline.mjs';
import { cellsBend } from './wash-form.mjs';
import { roundHalfWidth as halfAt, roundPressure } from '../../physics/round-width.mjs';
import { ContactWorkspace } from '../../physics/brush.mjs';
import { strokeFootprint, reserveSafeStrokes } from './wash-coverage.mjs';
import { tuftShape, contactShare } from '../../physics/tuft-section.mjs';

/** Neighbouring sweeps overlap by this share of the brush's width, so the bead is carried. */
const SWEEP_OVERLAP = 0.3;
/** A brush fits a shape whose widest part is at least this many brush widths across. */
const BRUSH_FIT = 1.1;
/** A part left bare is filled when it is at least this share of a touch of the brush that fills it. */
const LEAST_BARE = 0.5;
/** The pressure a lane's end lifts to (a round brush at this pressure is a little over half as wide). */
const LIFT = 0.4;
/** The brush is recharged (a new stroke, from where the last one ended) every this many lanes. */
const LANES_PER_LOAD = 2;
/** A lane's square end may reach this far (mm, or this share of the brush's radius) past where the brush fits, at a slanting outline. */
const OVERSHOOT_MM = 2, OVERSHOOT_SHARE = 0.3;
/** Physical 0.4 mm rigger point footprint area (mm2): smallest bare wedge that still gets a stroke. */
const RIGGER_FOOTPRINT_MM2 = Math.PI * 0.2 * 0.2;
/** The first brush is the widest whose sweeps leave no more than this share of the shape to a smaller brush. */
const SWEPT_SHARE = 0.2;
/** The first brush leaves at least this many sweeps across the shape (a broad brush in a small shape is a blot). */
const LEAST_SWEEPS = 2.5;

/** A shape this many times longer than it is wide is swept along its length; any other across the sheet, top down. */
const ELONGATED = 2.5;

/**
 * The direction a painter sweeps a shape: along its long axis when it is clearly long (a post, a band, a slanting
 * shadow), else level, from the top down, the board tilted so the bead runs down. `points` are the outline's vertices.
 */
export function sweepAngle(points) {
  let sx = 0, sy = 0; for (const [x, y] of points) { sx += x; sy += y; }
  const n = points.length || 1, mx = sx / n, my = sy / n; let a = 0, b = 0, c = 0;
  for (const [x, y] of points) { const dx = x - mx, dy = y - my; a += dx * dx; b += dx * dy; c += dy * dy; }
  const mean = (a + c) / 2, d = Math.sqrt(((a - c) / 2) ** 2 + b * b), l1 = mean + d, l2 = Math.max(1e-9, mean - d);
  if (Math.sqrt(l1 / l2) < ELONGATED) return 0;
  let th = 0.5 * Math.atan2(2 * b, a - c);
  // a near-vertical shape is swept down its length, from the top
  if (th > Math.PI / 4) th -= Math.PI; else if (th < -3 * Math.PI / 4) th += Math.PI;
  return th;
}

// Sequential, callback-free transforms can share row workspace; returned fields
// still own their buffers because a plan keeps several distances alive at once.
let distanceLo = new Int32Array(0), distanceHi = new Int32Array(0);
function distance(inside, gw, gh, out = null, borderZero = true) {
  // two-pass chamfer distance (in grid cells) from each inside cell to the nearest outside cell
  const n = gw * gh, D = out ?? new Float32Array(n), R2 = Math.SQRT2;
  if (distanceLo.length < gh) { distanceLo = new Int32Array(gh); distanceHi = new Int32Array(gh); }
  const lo = distanceLo, hi = distanceHi;
  D.fill(0);
  for (let y = 0; y < gh; y++) {
    const row = y * gw, end = row + gw;
    let a = row, b = end - 1;
    while (a+3 < end && !(inside[a] || inside[a+1] || inside[a+2] || inside[a+3])) a += 4;
    while (a < end && !inside[a]) a++;
    while (b-3 >= a && !(inside[b] || inside[b-1] || inside[b-2] || inside[b-3])) b -= 4;
    while (b >= a && !inside[b]) b--;
    lo[y] = a-row; hi[y] = b-row;
    for (let i = a; i <= b; i++) if (inside[i]) D[i] = 1e9;
  }
  for (let y = 0; y < gh; y++) {
    const row = y * gw;
    for (let x = lo[y]; x <= hi[y]; x++) {
      const i = row + x;
      let d = D[i];
      if (!d) continue;
      if (x) { const v = D[i - 1] + 1; if (v < d) d = v; }
      if (y) {
        let v = D[i - gw] + 1; if (v < d) d = v;
        if (x) { v = D[i - gw - 1] + R2; if (v < d) d = v; }
        if (x < gw - 1) { v = D[i - gw + 1] + R2; if (v < d) d = v; }
      } else if (borderZero && 1 < d) d = 1;
      if (borderZero && (!x || x === gw - 1) && 1 < d) d = 1;
      D[i] = d;
    }
  }
  for (let y = gh - 1; y >= 0; y--) {
    const row = y * gw;
    for (let x = hi[y]; x >= lo[y]; x--) {
      const i = row + x;
      let d = D[i];
      if (!d) continue;
      if (x < gw - 1) { const v = D[i + 1] + 1; if (v < d) d = v; }
      if (y < gh - 1) {
        let v = D[i + gw] + 1; if (v < d) d = v;
        if (x < gw - 1) { v = D[i + gw + 1] + R2; if (v < d) d = v; }
        if (x) { v = D[i + gw - 1] + R2; if (v < d) d = v; }
      } else if (borderZero && 1 < d) d = 1;
      D[i] = d;
    }
  }
  return D;
}

/** Clears the 4-connected parts of `m` smaller than `least` cells. */
function dropSmall(m, gw, gh, least) {
  const n = m.length, seen = new Uint8Array(n), stack = new Int32Array(n), part = new Int32Array(n);
  for (let s0 = 0; s0 < n; s0++) {
    if (!m[s0] || seen[s0]) continue;
    let sp = 0, pp = 0; stack[sp++] = s0; seen[s0] = 1;
    while (sp) {
      const i = stack[--sp], x = i % gw;
      part[pp++] = i;
      if (x && m[i - 1] && !seen[i - 1]) { seen[i - 1] = 1; stack[sp++] = i - 1; }
      if (x < gw - 1 && m[i + 1] && !seen[i + 1]) { seen[i + 1] = 1; stack[sp++] = i + 1; }
      const u = i - gw; if (u >= 0 && m[u] && !seen[u]) { seen[u] = 1; stack[sp++] = u; }
      const d = i + gw; if (d < n && m[d] && !seen[d]) { seen[d] = 1; stack[sp++] = d; }
    }
    if (pp < least) for (let k = 0; k < pp; k++) m[part[k]] = 0;
  }
}

/** A brush runs over a speck, a hole in its shape or a dot of kept paper, narrower than this share of its own width. */
const SPECK = 1 / 20;

/**
 * Sets the parts of `m` that hold `value`, touch no edge of the grid and have fewer than `least` cells to the other value.
 * With `only`, a part any cell of which is set there is left as it is.
 */
function dropSpecks(m, value, gw, gh, least, only = null) {
  const seen = new Uint8Array(m.length), stack = [];
  for (let s = 0; s < m.length; s++) {
    if (m[s] !== value || seen[s]) continue;
    const cells = []; let keep = false;
    stack.push(s); seen[s] = 1;
    while (stack.length) {
      const i = stack.pop(), x = i % gw, y = (i / gw) | 0;
      if (cells.length <= least) cells.push(i);
      if (!x || !y || x === gw - 1 || y === gh - 1 || only?.[i]) keep = true;
      for (const j of [x ? i - 1 : -1, x < gw - 1 ? i + 1 : -1, i - gw, i + gw]) if (j >= 0 && j < m.length && m[j] === value && !seen[j]) { seen[j] = 1; stack.push(j); }
    }
    if (!keep && cells.length < least) for (const i of cells) m[i] = 1 - value;
  }
}

function invertMask(m) {
  const o = new Uint8Array(m.length);
  for (let i = 0; i < o.length; i++) o[i] = 1 - m[i];
  return o;
}

/** A polyline with points no closer than `gap` (its ends kept). */
function thin(P, gap) {
  const out = [P[0]];
  for (let q = 1; q < P.length - 1; q++) if (Math.hypot(P[q][0] - out[out.length - 1][0], P[q][1] - out[out.length - 1][1]) >= gap) out.push(P[q]);
  if (P.length > 1) out.push(P[P.length - 1]);
  return out;
}

/** A polyline smoothed by corner cutting (Chaikin), its two ends kept. */
function smoothLine(P, passes = 2) {
  let Q = P;
  for (let s = 0; s < passes && Q.length > 2; s++) {
    const R = [Q[0]];
    for (let i = 0; i + 1 < Q.length; i++) { const a = Q[i], b = Q[i + 1]; R.push([.75 * a[0] + .25 * b[0], .75 * a[1] + .25 * b[1]], [.25 * a[0] + .75 * b[0], .25 * a[1] + .75 * b[1]]); }
    R.push(Q[Q.length - 1]); Q = R;
  }
  return Q;
}

/**
 * The strokes that fill `loops` (closed outlines in mm, even-odd) as one wash.
 * @param kitMm brush widths (mm) the painter has for washes; @param angle the sweeps' direction (radians), or the long axis
 * @param growMm the wash is laid this far past its outline (to meet a neighbour); never onto `keepOut` (loops)
 * @returns {{strokes: Array<{kind:'sweep', radiusMm:number, points:number[][]}>, brushMm:number, angle:number, depthMm:number, areaMm2:number, uncovered:number}}
 */
export function sweepFill(loops, { kitMm, angle = null, growMm = 0, keepOut = null, overlap = SWEEP_OVERLAP }) {
  const kit = [...kitMm].sort((a, b) => b - a), small = kit[kit.length - 1];
  const all = loops.flatMap(l => l.points);
  if (all.length < 3) return { strokes: [], brushMm: 0, angle: 0, depthMm: 0, areaMm2: 0, uncovered: 0 };
  if (angle == null) { const spine = spineFill(loops, kit); if (spine) return spine; }
  const th = angle ?? sweepAngle(all), c = Math.cos(th), s = Math.sin(th);
  // the frame turned so the sweeps run along u
  const toU = ([x, y]) => [x * c + y * s, -x * s + y * c], toXY = ([u, v]) => [+(u * c - v * s).toFixed(3), +(u * s + v * c).toFixed(3)];
  const pitch = Math.max(0.2, Math.min(0.5, small / 10));
  let u0 = Infinity, v0 = Infinity, u1 = -Infinity, v1 = -Infinity;
  for (const p of all) { const [u, v] = toU(p); if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v; }
  const pad = 2 + Math.ceil(growMm / pitch), ou = u0 - pad * pitch, ov = v0 - pad * pitch, gw = Math.ceil((u1 - u0) / pitch) + 2 * pad + 1, gh = Math.ceil((v1 - v0) / pitch) + 2 * pad + 1, gn = gw * gh;
  const fill = ls => {
    const m = new Uint8Array(gn);
    for (let gy = 0; gy < gh; gy++) {
      const v = ov + (gy + .5) * pitch, xs = [];
      for (const l of ls) for (let q = 0; q < l.points.length; q++) { const P = toU(l.points[q]), Q = toU(l.points[(q + 1) % l.points.length]); if ((P[1] <= v) !== (Q[1] <= v)) xs.push(P[0] + (v - P[1]) / (Q[1] - P[1]) * (Q[0] - P[0])); }
      xs.sort((a, b) => a - b);
      for (let q = 0; q + 1 < xs.length; q += 2) for (let gx = Math.max(0, Math.ceil((xs[q] - ou) / pitch - .5)); gx < gw && ou + (gx + .5) * pitch < xs[q + 1]; gx++) m[gy * gw + gx] = 1;
    }
    return m;
  };
  const inside = fill(loops);
  if (growMm > 0) {
    const out = distance(Uint8Array.from(inside, v => 1 - v), gw, gh, null, false), barred = keepOut?.length ? fill(keepOut) : null;
    for (let i = 0; i < gn; i++) if (!inside[i] && out[i] * pitch <= growMm && !barred?.[i]) inside[i] = 1;
  }
  let area = 0; for (let i = 0; i < gn; i++) area += inside[i];
  if (!area) return { strokes: [], brushMm: 0, angle: th, depthMm: 0, areaMm2: 0, uncovered: 0 };
  const D = distance(inside, gw, gh); let deepest = 0; for (let i = 0; i < gn; i++) if (D[i] * pitch > deepest) deepest = D[i] * pitch;
  const covered = new Uint8Array(gn);
  // A stroke's footprint as the engine lays it: the brush is a band across its heading as wide as itself, so each
  // segment of the path lays a rectangle (a stroke's end is cut square across its heading, not rounded).
  const stamp = (pts, r) => {
    const rc = r / pitch;
    for (let q = 0; q + 1 < pts.length; q++) {
      const A = pts[q], B = pts[q + 1], dx = B[0] - A[0], dy = B[1] - A[1], len = Math.hypot(dx, dy); if (len < 1e-9) continue;
      const tx = dx / len, ty = dy / len;
      for (let y = Math.max(0, Math.floor(Math.min(A[1], B[1]) - rc)); y <= Math.min(gh - 1, Math.ceil(Math.max(A[1], B[1]) + rc)); y++) for (let x = Math.max(0, Math.floor(Math.min(A[0], B[0]) - rc)); x <= Math.min(gw - 1, Math.ceil(Math.max(A[0], B[0]) + rc)); x++) {
        const px = x + .5 - A[0], py = y + .5 - A[1], along = px * tx + py * ty, across = Math.abs(-px * ty + py * tx);
        if (along >= -.5 && along <= len + .5 && across <= rc) covered[y * gw + x] = 1;
      }
    }
  };
  const strokes = [];
  // One brush's sweeps over `region`: level lanes, top down, each overlapping the one above by `overlap` of the brush,
  // each run from one side of the shape to the other. The brush is held across its heading, so a lane's end is square:
  // it stops where its end meets the outline (where the outline slants, at the first corner of its end to meet it).
  const zigzag = (radius, region) => {
    const rc = radius / pitch, fit = new Uint8Array(gn), band = new Uint8Array(gn), R = Math.round(rc);
    for (let i = 0; i < gn; i++) if (region[i] && D[i] >= rc) fit[i] = 1;
    // where the brush's whole width fits across a lane (the inside cells from rc above to rc below)
    for (let x = 0; x < gw; x++) { let run = 0; const up = new Int32Array(gh); for (let y = 0; y < gh; y++) { run = inside[y * gw + x] ? run + 1 : 0; up[y] = run; } for (let y = R; y < gh - R; y++) if (region[y * gw + x] && up[y + R] >= 2 * R + 1) band[y * gw + x] = 1; }
    let top = -1, bottom = -1; for (let i = 0; i < gn; i++) if (band[i]) { const y = (i / gw) | 0; if (top < 0) top = y; bottom = y; }
    if (top < 0) return 0;
    const span = bottom - top, step = 2 * rc * (1 - overlap), lanes = Math.max(1, Math.ceil(span / step - 1e-9) + 1), gap = lanes > 1 ? span / (lanes - 1) : 0;
    // the runs of each lane where the brush's width fits across
    const rows = [];
    for (let q = 0; q < lanes; q++) {
      const gy = Math.round(top + q * gap), runs = []; let from = -1;
      for (let gx = 0; gx <= gw; gx++) {
        const ok = gx < gw && band[gy * gw + gx];
        if (ok && from < 0) from = gx;
        else if (!ok && from >= 0) {
          let a = from, b = gx - 1; from = -1;
          // where the outline slants the square end reaches on past the band's fit, up to OVERSHOOT_MM, half of it outside
          // the outline and half filling the corner the slant leaves
          let a0 = a, b0 = b; while (a0 > 0 && inside[gy * gw + a0 - 1]) a0--; while (b0 < gw - 1 && inside[gy * gw + b0 + 1]) b0++;
          const over = (keepOut?.length ? Math.min(OVERSHOOT_MM, OVERSHOOT_SHARE * radius) : Math.max(OVERSHOOT_MM, OVERSHOOT_SHARE * radius)) / pitch; a -= Math.min((a - a0) / 2, over); b += Math.min((b0 - b) / 2, over);
          if ((b - a) * pitch >= radius) runs.push([a, b]);   // a stroke, not a dab
        }
      }
      rows.push({ gy, runs });
    }
    // The lanes of one part of the shape are one stroke, back and forth, top down, the bead carried from each lane to
    // the next: at a lane's end the brush steps in by its radius, runs down beside the outline (so its band, held across
    // its heading, reaches the outline and lays the side), and steps out to the next lane's end.
    const chains = []; let open = [];
    for (const { gy, runs } of rows) {
      const next = [], taken = new Set();
      for (const run of runs) {
        let best = null, bo = 0;
        for (const ch of open) { if (taken.has(ch)) continue; const [a, b] = ch.runs[ch.runs.length - 1].run, o = Math.min(b, run[1]) - Math.max(a, run[0]); if (o > bo) { bo = o; best = ch; } }
        if (best) { taken.add(best); best.runs.push({ gy, run }); next.push(best); } else { const ch = { runs: [{ gy, run }] }; chains.push(ch); next.push(ch); }
      }
      open = next;
    }
    let made = 0;
    // a point may carry the hand's pressure as a third number (a lane's end lifts, so its end is round, not square)
    const emit = line => { stamp(line, radius); strokes.push({ kind: 'sweep', radiusMm: +radius.toFixed(3), points: line.map(([gx2, gy2, p]) => (p == null ? toXY([ou + gx2 * pitch, ov + gy2 * pitch]) : [...toXY([ou + gx2 * pitch, ov + gy2 * pitch]), p])) }); made++; };
    const insideLine = (A, B) => { for (let t = 0; t <= 8; t++) { const x = Math.round(A[0] + (B[0] - A[0]) * t / 8 - .5), y = Math.round(A[1] + (B[1] - A[1]) * t / 8 - .5); if (!(D[y * gw + x] >= .8 * rc)) return false; } return true; };
    for (const ch of chains) {
      let line = [];
      ch.runs.forEach(({ gy, run: [a, b] }, k) => {
        const rightward = k % 2 === 0, start = rightward ? a : b, end = rightward ? b : a, y = gy + .5;
        if (line.length) {
          // the turn: in from the last lane's end, down beside the outline, out to this lane's end
          // each turn point is where the brush's whole disc first fits, walking in from the lane's end
          const fitFrom = (x0, yy, dir) => { let x = x0; for (let t = 0; t < 3 * rc && !(D[Math.round(yy - .5) * gw + Math.round(x - .5)] >= rc); t++) x += dir; return [x, yy]; };
          const last = line[line.length - 1], inA = fitFrom(last[0], last[1], rightward ? 1 : -1), inB = fitFrom(start + .5, y, rightward ? 1 : -1);
          if (insideLine(inA, inB)) line.push(inA, inB);
          else { if (line.length >= 2) emit(line); line = []; }
        }
        // the hand eases off over the last radius of a lane, so its end is rounded by the brush, not cut square
        const dir = end > start ? 1 : -1, ease = Math.min(rc, Math.abs(end - start) / 3);
        line.push([start + .5, y, k ? 1 : LIFT], [start + .5 + dir * ease, y, 1], [end + .5 - dir * ease, y, 1], [end + .5, y, LIFT]);
        // the brush is recharged every LANES_PER_LOAD lanes: the next load starts where this one ended, on the bead
        if ((k + 1) % LANES_PER_LOAD === 0 && k + 1 < ch.runs.length) { const at = line[line.length - 1]; emit(line); line = [at]; }
      });
      if (line.length >= 2) emit(line);
    }
    return made;
  };
  // the first brush: the widest of the kit that fits the shape; the smallest for a small shape
  let lo = Infinity, hi = -Infinity; for (let i = 0; i < gn; i++) if (inside[i]) { const y = (i / gw) | 0; if (y < lo) lo = y; if (y > hi) hi = y; }
  const across = (hi - lo + 1) * pitch;
  // and whose sweeps lay most of it: a broad brush in a shape it cannot sweep leaves its whole edge to a small brush,
  // which then runs round it as a ring
  // (a shape full of holes, which no broad brush sweeps cleanly, takes the broad brush that leaves least, if it leaves
  // under twice that share)
  let brush = small, best = null;
  for (const width of kit.filter(w => w > small && BRUSH_FIT * w <= 2 * deepest && w * (1 + (LEAST_SWEEPS - 1) * (1 - overlap)) <= across)) {
    zigzag(width / 2, inside);
    let left = 0; for (let i = 0; i < gn; i++) if (inside[i] && !covered[i]) left++;
    const share = left / area;
    if (!best || share < best.share - 0.02) best = { width, share };
    strokes.length = 0; covered.fill(0);
    if (share <= SWEPT_SHARE) break;
  }
  if (best && best.share <= 2 * SWEPT_SHARE) brush = best.width;
  zigzag(brush / 2, inside);
  // Where the lanes' square ends leave the outline bare (a slanting or curved side, a corner), a smaller brush runs along
  // the outline, its edge on it, over the stretches that are bare: an edge laid once, not a ring inside a ring. A bare
  // part far from the outline (rare) is swept in lanes of that brush.
  for (const width of kit) {
    if (width >= brush) continue;
    const r = width / 2, rc = r / pitch;
    // open by a brush-relative fraction of the smallest wash brush to ignore wet capillary edge fringes
    const raw = Uint8Array.from(inside, (v, i) => (v && !covered[i] ? 1 : 0)), o = (0.25 * small) / pitch;
    const shrunk = Uint8Array.from(distance(raw, gw, gh), d => (d > o ? 1 : 0)), back = distance(Uint8Array.from(shrunk, v => 1 - v), gw, gh, null, false);
    const bare = Uint8Array.from(raw, (v, i) => (v && back[i] <= o + 1 ? 1 : 0));
    dropSmall(bare, gw, gh, LEAST_BARE * Math.PI * rc * rc);
    if (!bare.some(v => v)) continue;
    const near = distance(Uint8Array.from(bare, v => 1 - v), gw, gh, null, false), ring = Uint8Array.from(D, v => (v >= rc ? 1 : 0));
    for (const c of traceOutlines(ring, gw, gh, { minLength: Math.max(2, Math.round(rc)), step: 1 })) {
      const pts = c.points.map(p => [p.x + .5, p.y + .5]);
      if (pts.length > 4 && Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]) <= 2) pts.push(pts[0]);
      // the stretches of this line whose brush reaches bare paper
      let run = [];
      const flush = () => {
        let len = 0; for (let q = 1; q < run.length; q++) len += Math.hypot(run[q][0] - run[q - 1][0], run[q][1] - run[q - 1][1]);
        if (len >= 2 * rc) { const line = smoothLine(thin(run, Math.max(1, rc / 2)), 2); stamp(line, r); strokes.push({ kind: 'sweep', radiusMm: +r.toFixed(3), points: line.map(([gx, gy]) => toXY([ou + gx * pitch, ov + gy * pitch])) }); }
        run = [];
      };
      for (const q of pts) { const i = Math.floor(q[1]) * gw + Math.floor(q[0]); if (near[i] <= rc) run.push(q); else flush(); }
      flush();
    }
    const left = Uint8Array.from(inside, (v, i) => (v && !covered[i] ? 1 : 0));
    dropSmall(left, gw, gh, LEAST_BARE * Math.PI * rc * rc * 4);
    if (left.some(v => v)) { const far = distance(Uint8Array.from(left, v => 1 - v), gw, gh, null, false), region = Uint8Array.from(far, (d, i) => (inside[i] && d <= rc ? 1 : 0)); zigzag(r, region); }
  }
  // a part too narrow for the smallest brush to fit inside is laid by its middle line: one stroke of the smallest brush
  if (!strokes.length) {
    let best = -1; for (let i = 0; i < gn; i++) if (inside[i] && (best < 0 || D[i] > D[best])) best = i;
    let a = gw, b = -1; const gy = (best / gw) | 0; for (let gx = 0; gx < gw; gx++) if (inside[gy * gw + gx]) { a = Math.min(a, gx); b = Math.max(b, gx); }
    const line = [[a + .5 + Math.min(small / 2 / pitch, (b - a) / 3), gy + .5], [b + .5 - Math.min(small / 2 / pitch, (b - a) / 3), gy + .5]];
    stamp(line, small / 2); strokes.push({ kind: 'sweep', radiusMm: small / 2, points: line.map(([gx, gy2]) => toXY([ou + gx * pitch, ov + gy2 * pitch])) });
  }
  let cov = 0; for (let i = 0; i < gn; i++) if (inside[i] && covered[i]) cov++;
  return { strokes, brushMm: brush, angle: th, depthMm: deepest, areaMm2: area * pitch * pitch, uncovered: 1 - cov / area };
}

/** A shape this many times (at least) as long as its widest cross-section is laid down its spine. */
const SPINE_LONG = 1.6;
/** A shape is laid down its spine only when this share of its cross-sections are one piece. */
const SPINE_SIMPLE = 0.9;
/** The spine's brush is at most this many times as wide as the shape. */
const SPINE_FATTEST = 1.6;
/** A shape at least this share of the smallest brush's width, and narrower than it, is pulled with it held light. */
const SPINE_THINNEST = 0.3;
/** The least pressure down the spine and at its ends. */
const SPINE_TIP = 0.3;

/**
 * A shape a brush can lay in one pull: the brush whose belly is about the shape's widest part, drawn down the shape's
 * spine (its middle line along its length) from one end to the other, pressed wide where the shape is wide and eased to
 * the tip where it narrows and in its ends. Null when the shape is wider than the widest brush, not long enough, or
 * branches (its cross-sections are not one piece each).
 */
export function spineFill(loops, kit) {
  const all = loops.flatMap(l => l.points);
  let sx = 0, sy = 0; for (const [x, y] of all) { sx += x; sy += y; }
  const n = all.length, mx = sx / n, my = sy / n; let a = 0, b = 0, cc = 0;
  for (const [x, y] of all) { const dx = x - mx, dy = y - my; a += dx * dx; b += dx * dy; cc += dy * dy; }
  const th = 0.5 * Math.atan2(2 * b, a - cc), c = Math.cos(th), s = Math.sin(th);
  const toU = ([x, y]) => [x * c + y * s, -x * s + y * c], toXY = ([u, v]) => [+(u * c - v * s).toFixed(3), +(u * s + v * c).toFixed(3)];
  const pitch = 0.25;
  let u0 = Infinity, u1 = -Infinity; for (const p of all) { const [u] = toU(p); if (u < u0) u0 = u; if (u > u1) u1 = u; }
  // the cross-sections across the long axis, every pitch along it
  const cols = [];
  for (let u = u0 + pitch / 2; u < u1; u += pitch) {
    const vs = [];
    for (const l of loops) for (let q = 0; q < l.points.length; q++) { const P = toU(l.points[q]), Q = toU(l.points[(q + 1) % l.points.length]); if ((P[0] <= u) !== (Q[0] <= u)) vs.push(P[1] + (u - P[0]) / (Q[0] - P[0]) * (Q[1] - P[1])); }
    vs.sort((p, q) => p - q);
    cols.push({ u, spans: vs.length >= 2 ? Array.from({ length: vs.length >> 1 }, (_, k) => [vs[2 * k], vs[2 * k + 1]]) : [] });
  }
  if (cols.length < 4) return null;
  const single = cols.filter(col => col.spans.length === 1).length / cols.length;
  const widest = Math.max(...cols.flatMap(col => col.spans.map(([p, q]) => q - p))), length = u1 - u0;
  if (single < SPINE_SIMPLE || length < SPINE_LONG * widest || widest > kit[0] * 1.05) return null;
  // the brush whose belly is about the shape's width: the smallest that is at least nine tenths of it, or the widest
  // (but not one more than SPINE_FATTEST times as wide: pressed that lightly it hardly lays paint; the widest narrower one instead,
  const asc = [...kit].sort((p, q) => p - q), over = asc.find(w => w >= 0.9 * widest);
  // (or not one less than two thirds as wide; else the shape is no spine stroke)
  // (and a shape narrower than any brush, a mast or a rope, is pulled with the smallest held light, if it is at least
  // SPINE_THINNEST of that brush's width: in lanes it would come out as a row of dots)
  const under = [...asc].reverse().find(w => w < 0.9 * widest), brush = over != null && over <= SPINE_FATTEST * widest ? over : under != null && under >= 0.66 * widest ? under : over === asc[0] && widest >= SPINE_THINNEST * asc[0] ? asc[0] : null;
  if (brush == null) return null;
  const r = brush / 2;
  // A point every half radius down the spine, pressed to its width by the section tuft law.
  const pts = [], step = Math.max(1, Math.round(r / 2 / pitch));
  for (let k = 0; k < cols.length; k++) {
    if (k % step && k !== cols.length - 1) continue;
    const col = cols[k], span = col.spans.reduce((best, sp) => (sp[1] - sp[0] > best[1] - best[0] ? sp : best), [0, 0]); if (!(span[1] > span[0])) continue;
    const half = (span[1] - span[0]) / 2, p = Math.max(SPINE_TIP, Math.min(1, roundPressure(half, r)));
    pts.push([...toXY([col.u, (span[0] + span[1]) / 2]), +p.toFixed(3)]);
  }
  if (pts.length < 2) return null;
  // Land and lift inside the pull. A fresh tuft opens only after its contact
  // length has unrolled; starting at the outline leaves a wedge the pull can
  // never reach. Travel back along the same spine first, then carry the wet
  // stroke forward, returning inside for the lift. These are planned motions,
  // using the tuft's physical length, with no extra contacts from the executor.
  const shape = tuftShape(false), contactLength = shape.length * contactShare(shape, Math.max(...pts.map(p => p[2]))) * r;
  const prefix = [], suffix = [];
  let travelled = 0;
  for (let i = 1; i < pts.length && travelled < contactLength; i++) {
    travelled += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); prefix.push(pts[i]);
  }
  travelled = 0;
  for (let i = pts.length - 2; i >= 0 && travelled < contactLength; i--) {
    travelled += Math.hypot(pts[i][0] - pts[i + 1][0], pts[i][1] - pts[i + 1][1]); suffix.push(pts[i]);
  }
  pts.unshift(...prefix.reverse()); pts.push(...suffix);
  return { strokes: [{ kind: 'sweep', radiusMm: +r.toFixed(3), points: pts }], brushMm: brush, angle: th, depthMm: widest / 2, areaMm2: 0, uncovered: 0, spine: true };
}

// --- lanes ---------------------------------------------------------------------------------------------------------
// Why the zigzag above leaves a stepped edge: each lane is a band 2r tall that has to stop at ONE place, read on the
// lane's centre row (where the brush's whole width fits, plus a little overshoot). Where the outline slants, the lane's
// upper and lower edges meet the outline at different places, so every lane ends in a step one lane tall. The steps were
// then covered by a smaller brush steered along the outline, which laid the outline twice (a dark rim) and, round a
// whole shape, a ring.
// laneFill instead lays each lane as its own stroke along the shape's long axis, from outline to outline on its own
// centre line, landing and lifting on the brush's tip: the end of a lane is a taper the width of the tip, so the ends of
// neighbouring lanes follow the slant instead of stepping. Nothing runs along the outline. What the lanes leave bare (a
// corner, an arm) is laid the same way with a smaller brush along that part's own long axis.

/** The least pressure a lane is laid at; lighter, it hardly lays paint. */
const TIP = 0.35;
/** A lane runs on, at the tip's pressure, until the outline is this share of the tip's half-width away: its end reaches
 * the outline (overrunning it by at most half the tip's half-width) instead of stopping a round's radius short. */
const END_REACH = 0.5;
/** Lanes overlap by this share of the brush's width; wide wash brushes (>= 13 mm) overlap slightly tighter so broad
 *  Stage 1-2 washes coalesce continuously instead of showing comb stripes. */
const LANE_OVERLAP = 1 / 3, WIDE_LANE_OVERLAP = 0.42, WIDE_LANE_MM = 13;
/** A shape is laid along its long axis when it is at least this many times as long as it is wide; else level (a tall window
 * laid in level lanes is a stack of short strokes, each end a cap). */
const LONG = 1.5;
/** A part the lanes left bare (a wedge along a slanting side, a corner) is laid along its own length when it is this long. */
const LEFT_LONG = 1.3;
/** The brush is the smallest of the kit that lays the shape in at most this many lanes... */
const MOST_LANES = 4;
/** ... and is never wider than this many times the shape's widest inscribed width. */
const FATTEST = 1.3;

/** ... or when its edges run one way this strongly (coherence of the outline's directions, 0 to 1). */
const EDGE_COHERENT = 0.35;


/**
 * The strokes that fill `loops` (closed outlines in mm, even-odd) as one wash, in lanes along its long axis.
 * @returns {{strokes: Array<{kind:'sweep', radiusMm:number, points:number[][]}>, brushMm:number, angle:number, depthMm:number, areaMm2:number, uncovered:number}}
 */
export function laneFill(loops, { kitMm, growMm = 0, keepOut = null, keepOutGrid = null, spine = true, mmPerCell = null, paper = null }) {
  if (!kitMm?.length || kitMm.some(v => !(v > 0) || !Number.isFinite(v))) throw Error('lane fill needs a declared brush kit');
  const kit = [...new Set(kitMm)].sort((a, b) => a - b), small = kit[0];
  const all = loops.flatMap(l => l.points);
  if (all.length < 3) return { strokes: [], brushMm: 0, angle: 0, depthMm: 0, areaMm2: 0, uncovered: 0 };
  const spinePlan = spine && !keepOut?.length && !keepOutGrid ? spineFill(loops, [...kit].reverse()) : null;
  const pitch = mmPerCell ?? Math.max(0.2, Math.min(0.5, small / 10));
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of all) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  const pad = 2 + Math.ceil(growMm / pitch), ox = Math.floor(x0 / pitch - pad) * pitch, oy = Math.floor(y0 / pitch - pad) * pitch;
  const gw = Math.ceil((x1 - ox) / pitch) + pad + 1, gh = Math.ceil((y1 - oy) / pitch) + pad + 1, gn = gw * gh;
  const fill = ls => {
    const m = new Uint8Array(gn);
    if (!ls.length) return m;
    let allY0 = Infinity, allY1 = -Infinity;
    const spans = new Array(ls.length);
    for (let k = 0; k < ls.length; k++) {
      const P = ls[k].points;
      let ly0 = Infinity, ly1 = -Infinity;
      for (let q = 0; q < P.length; q++) { const y = P[q][1]; if (y < ly0) ly0 = y; if (y > ly1) ly1 = y; }
      spans[k] = [ly0, ly1];
      if (ly0 < allY0) allY0 = ly0;
      if (ly1 > allY1) allY1 = ly1;
    }
    const gy0 = Math.max(0, Math.floor((allY0 - oy) / pitch - 0.5));
    const gy1 = Math.min(gh - 1, Math.ceil((allY1 - oy) / pitch - 0.5));
    const xs = [];
    for (let gy = gy0; gy <= gy1; gy++) {
      const v = oy + (gy + .5) * pitch;
      xs.length = 0;
      for (let k = 0; k < ls.length; k++) {
        const [ly0, ly1] = spans[k];
        if (v < ly0 || v > ly1) continue;
        const P = ls[k].points;
        for (let q = 0, len = P.length; q < len; q++) {
          const A = P[q], B = P[q + 1 < len ? q + 1 : 0];
          if ((A[1] <= v) !== (B[1] <= v)) xs.push(A[0] + (v - A[1]) / (B[1] - A[1]) * (B[0] - A[0]));
        }
      }
      if (xs.length < 2) continue;
      xs.sort((a, b) => a - b);
      const row = gy * gw;
      for (let q = 0; q + 1 < xs.length; q += 2) for (let gx = Math.max(0, Math.ceil((xs[q] - ox) / pitch - .5)); gx < gw && ox + (gx + .5) * pitch < xs[q + 1]; gx++) m[row + gx] = 1;
    }
    return m;
  };
  const inside = fill(loops);
  let barred = null;
  if (keepOut?.length) {
    const bx0 = ox - pitch, bx1 = ox + gw * pitch + pitch, by0 = oy - pitch, by1 = oy + gh * pitch + pitch;
    const localKeepOut = [];
    for (let k = 0; k < keepOut.length; k++) {
      const P = keepOut[k].points;
      let lx0 = Infinity, lx1 = -Infinity, ly0 = Infinity, ly1 = -Infinity;
      for (let q = 0; q < P.length; q++) {
        const px = P[q][0], py = P[q][1];
        if (px < lx0) lx0 = px; if (px > lx1) lx1 = px;
        if (py < ly0) ly0 = py; if (py > ly1) ly1 = py;
      }
      if (lx1 >= bx0 && lx0 <= bx1 && ly1 >= by0 && ly0 <= by1) localKeepOut.push(keepOut[k]);
    }
    if (localKeepOut.length) barred = fill(localKeepOut);
  }
  if (keepOutGrid) {
    const {mask,width,height,mm}=keepOutGrid;
    if (!(width>0&&height>0&&mm>0)||mask?.length!==width*height) throw Error('reserve grid needs declared dimensions and cell size');
    barred ??= new Uint8Array(gn);
    for(let gy=0;gy<gh;gy++) for(let gx=0;gx<gw;gx++) {
      const x0=Math.max(0,Math.floor((ox+gx*pitch)/mm)),x1=Math.min(width,Math.ceil((ox+(gx+1)*pitch)/mm));
      const y0=Math.max(0,Math.floor((oy+gy*pitch)/mm)),y1=Math.min(height,Math.ceil((oy+(gy+1)*pitch)/mm));
      for(let y=y0;y<y1;y++) for(let x=x0;x<x1;x++) if(mask[y*width+x]) barred[gy*gw+gx]=1;
    }
  }
  // The widest brush this shape takes runs over its specks. Steering round one lifted a 38 mm brush for four of its
  // radii, and small brushes filled the gap as a slab with dark rims (Manet's wall). A small shape takes a small brush,
  // so the light in an eye is kept.
  const room = 2 * distance(inside, gw, gh).reduce((a, b) => Math.max(a, b), 0) * pitch * FATTEST;
  const speck = ((kit.findLast(w => w <= room) ?? small) * SPECK / pitch) ** 2;
  if (barred) dropSpecks(barred, 1, gw, gh, speck);
  if (barred) for (let i = 0; i < gn; i++) if (barred[i]) inside[i] = 0;
  const dBar = barred ? distance(invertMask(barred), gw, gh, null, false) : null;
  if (growMm > 0) {
    const out = distance(invertMask(inside), gw, gh, null, false);
    for (let i = 0; i < gn; i++) if (!inside[i] && out[i] * pitch <= growMm && !barred?.[i]) inside[i] = 1;
  }
  dropSpecks(inside, 0, gw, gh, speck, barred);
  let area = 0; for (let i = 0; i < gn; i++) area += inside[i];
  if (!area) return { strokes: [], brushMm: 0, angle: 0, depthMm: 0, areaMm2: 0, uncovered: 0 };
  const covered = new Uint8Array(gn); let strokes = [];
  // Predict the towed section tuft, including its landing and lift, on this
  // planning grid. Discs about the hand overcounted corners and lead-ins.
  const contactWorkspace = new ContactWorkspace();
  const stampStroke = st => strokeFootprint([st], gw, gh, pitch,
    { origin: [ox, oy], mask: covered, workspace: contactWorkspace, paper });
  const turnMask = new Uint8Array(gn), baselineTurnMask = new Uint8Array(gn), turnWorkspace = new ContactWorkspace();
  const turnFits = (points, radiusMm, outside, baseline) => {
    turnMask.fill(0);
    strokeFootprint([{ points, radiusMm }], gw, gh, pitch,
      { origin: [ox, oy], mask: turnMask, workspace: turnWorkspace });
    // A turn must add no new out-of-form contact. Independent lanes can
    // already reach a boundary cell with the towed belly; that contact is
    // still booked by the final footprint, rather than blamed on the turn.
    baselineTurnMask.fill(0);
    strokeFootprint(baseline.map(points=>({points,radiusMm})),gw,gh,pitch,{origin:[ox,oy],mask:baselineTurnMask,workspace:turnWorkspace});
    for (let i = 0; i < gn; i++) if (turnMask[i] && !baselineTurnMask[i] && outside[i] > 1) return false;
    return true;
  };
  const at = (x, y) => { const gx = Math.floor((x - ox) / pitch), gy = Math.floor((y - oy) / pitch); return gx >= 0 && gy >= 0 && gx < gw && gy < gh ? gy * gw + gx : -1; };
  const turnOnPart = (A, B, off, reach) => {
    const len = Math.hypot(B[0] - A[0], B[1] - A[1]), steps = Math.ceil(len / (pitch / 2));
    for (let s = 1; s < steps; s++) { const i = at(A[0] + (B[0] - A[0]) * s / steps, A[1] + (B[1] - A[1]) * s / steps); if (i < 0 || off[i] * pitch > reach + pitch) return false; }
    return true;
  };
  const trimEnd=(points,reach)=>{
    const out=points.map(p=>[...p]);
    while(out.length>1&&reach>0){const b=out.pop(),a=out.at(-1),length=Math.hypot(b[0]-a[0],b[1]-a[1]);if(length>reach){const t=(length-reach)/length;out.push(a.map((v,k)=>v+((b[k]??v)-v)*t));reach=0;}else reach-=length;}
    return out;
  };
  const tipAtEnd=(points,r)=>{
    const out=points.map(p=>[...p]);let distance=0;
    for(let i=out.length-1;i>=0;i--){if(i+1<out.length)distance+=Math.hypot(out[i+1][0]-out[i][0],out[i+1][1]-out[i][1]);out[i][2]=Math.min(out[i][2]??1,.06+.94*Math.min(1,distance/(2.5*r)));}
    return out;
  };
  let first = null;
  const scratchStack = new Int32Array(gn);
  const fillBare = (part, brush, depth, strokeStart) => {
    for (let i = strokeStart; i < strokes.length; i++) stampStroke(strokes[i]);
    // Any remaining paintable part gets planned strokes along its own flow.
    // The smallest declared belly can still be used on its point. Retain
    // short boundary fragments instead of declaring them below a size floor.
    const left = kit.filter(wd => wd < brush - 1e-6);
    if (!left.length && depth < kit.length) left.push(brush);
    if (!left.length) return;
    const bare = Uint8Array.from(part, (v, i) => v && !covered[i] ? 1 : 0);
    // each bare part on its own, a little grown into what is laid so its lanes meet the wash
    const seen = new Uint8Array(gn);
    const compCells = [];
    for (let s0 = 0; s0 < gn; s0++) {
      if (!bare[s0] || seen[s0]) continue;
      compCells.length = 0;
      let sp = 0;
      scratchStack[sp++] = s0; seen[s0] = 1;
      while (sp) {
        const i = scratchStack[--sp], x = i % gw;
        compCells.push(i);
        if (x && bare[i - 1] && !seen[i - 1]) { seen[i - 1] = 1; scratchStack[sp++] = i - 1; }
        if (x < gw - 1 && bare[i + 1] && !seen[i + 1]) { seen[i + 1] = 1; scratchStack[sp++] = i + 1; }
        const u = i - gw; if (u >= 0 && bare[u] && !seen[u]) { seen[u] = 1; scratchStack[sp++] = u; }
        const d2 = i + gw; if (d2 < gn && bare[d2] && !seen[d2]) { seen[d2] = 1; scratchStack[sp++] = d2; }
      }
      const grown = new Uint8Array(gn), reach = Math.ceil(1 / pitch);
      // Grow only around this component. A distance transform of its inverse
      // visits the entire sheet for every tiny corner left by a broad wash.
      for (const q of compCells) {
        const x = q % gw, y = Math.floor(q / gw);
        for (let dy = -reach; dy <= reach; dy++) for (let dx = -reach; dx <= reach; dx++) {
          if (Math.hypot(dx, dy) * pitch > 1) continue;
          const xx = x + dx, yy = y + dy;
          if (xx >= 0 && xx < gw && yy >= 0 && yy < gh && part[yy * gw + xx]) grown[yy * gw + xx] = 1;
        }
      }
      layPart(grown, Math.max(...left), depth + 1);
    }
  };
  // one part (a 0/1 grid) laid in lanes by the brushes of `kit` that are no wider than `widest`
  const layPart = (part, widest, depth) => {
    const strokeStart = strokes.length;
    const cells = []; for (let i = 0; i < gn; i++) if (part[i]) cells.push(i);
    if (!cells.length) return;
    if (depth === 0 && spinePlan) {
      strokes.push(...spinePlan.strokes);
      first = { brush: spinePlan.brushMm, th: spinePlan.angle, deep: spinePlan.depthMm };
      fillBare(part, spinePlan.brushMm, depth, strokeStart);
      return;
    }
    const P = new Array(cells.length);
    let mx = 0, my = 0;
    for (let idx = 0; idx < cells.length; idx++) {
      const i = cells[idx], x = ox + (i % gw + .5) * pitch, y = oy + (((i / gw) | 0) + .5) * pitch;
      P[idx] = [x, y]; mx += x; my += y;
    }
    mx /= P.length; my /= P.length;
    let a = 0, b = 0, c = 0; for (let idx = 0; idx < P.length; idx++) { const dx = P[idx][0] - mx, dy = P[idx][1] - my; a += dx * dx; b += dx * dy; c += dy * dy; }
    const mean = (a + c) / 2, d = Math.sqrt(((a - c) / 2) ** 2 + b * b), long = Math.sqrt((mean + d) / Math.max(1e-9, mean - d));
    let th = long >= (depth ? LEFT_LONG : LONG) ? 0.5 * Math.atan2(2 * b, a - c) : 0;
    // a part that is not long overall but whose edges mostly run one way (a mass of slanting shadow streaks) is laid along
    // its edges: level lanes would end in a step at every slanting edge
    if (!th && !depth) {
      let jxx = 0, jxy = 0, jyy = 0;
      for (let idx = 0; idx < cells.length; idx++) { const i = cells[idx], x = i % gw; const gx = (x < gw - 1 ? part[i + 1] : 0) - (x ? part[i - 1] : 0), gy = (i + gw < gn ? part[i + gw] : 0) - (i >= gw ? part[i - gw] : 0); if (gx || gy) { jxx += gx * gx; jxy += gx * gy; jyy += gy * gy; } }
      const tr = jxx + jyy, dd = Math.sqrt(((jxx - jyy) / 2) ** 2 + jxy * jxy);
      if (tr > 0 && 2 * dd / tr >= EDGE_COHERENT) th = 0.5 * Math.atan2(2 * jxy, jxx - jyy) + Math.PI / 2;
    }
    const tx = Math.cos(th), ty = Math.sin(th);
    // the lanes' normal points down the sheet (or right, for an upright shape), so the lanes go top down
    let nx = -ty, ny = tx; if (ny < -1e-6 || (Math.abs(ny) <= 1e-6 && nx < 0)) { nx = -nx; ny = -ny; }
    const D = distance(part, gw, gh); let deep = 0, meanD = 0; for (let idx = 0; idx < cells.length; idx++) { const di = D[cells[idx]]; if (di > deep) deep = di; meanD += di / cells.length; }
    // the part's own flow (the main part of a wash, not a bare corner laid again): its lanes bent along its middle line
    // (wash-form.mjs cellsBend), so they run round a curving shape instead of straight across it, each with its own waver
    const bend = depth ? null : cellsBend(P, tx, ty, nx, ny, pitch, Math.min(2 * deep, 4 * meanD) * pitch);
    const bend_ = bend ? bend.c : () => 0;
    let v0 = Infinity, v1 = -Infinity, u0 = Infinity, u1 = -Infinity;
    for (let idx = 0; idx < P.length; idx++) { const x = P[idx][0], y = P[idx][1], u = x * tx + y * ty, v = x * nx + y * ny - bend_(u); if (v < v0) v0 = v; if (v > v1) v1 = v; if (u < u0) u0 = u; if (u > u1) u1 = u; }
    v0 -= pitch / 2; v1 += pitch / 2; u0 -= pitch; u1 += pitch;
    // the brush is held to the part's typical width (four times its mean depth: a strip's width), not its widest: a mass of
    // shadow streaks with lit stone between them is laid streak by streak, not blotted over with a mop
    const across = v1 - v0, fat = Math.min(2 * deep, 4 * meanD) * pitch * FATTEST;
    // the brush: the smallest that lays the part in MOST_LANES lanes, never much fatter than the part
    const available = kit;
    const fits = available.filter(wd => wd <= widest && (wd <= fat || wd === Math.min(...available)));
    if (!fits.length) return;
    let brush = fits.find(wd => Math.ceil(Math.max(0, across - wd) / (wd * (1 - LANE_OVERLAP))) + 1 <= MOST_LANES) ?? fits[fits.length - 1];
    const laneLap = brush >= WIDE_LANE_MM ? WIDE_LANE_OVERLAP : LANE_OVERLAP;
    const r = brush / 2;
    if (!first) first = { brush, th, deep: deep * pitch };
    // lane centres: nine tenths of the brush's radius in so outer lanes reach painted edges cleanly;
    // local spill is clamped to zero against keepOut reserves (dBar) so bare-paper holes are never touched.
    const inset = Math.min(across / 2, 0.9 * r), lanes = Math.max(1, Math.ceil(Math.max(0, across - 2 * inset) / (2 * r * (1 - laneLap))) + 1);
    // the lanes sit on a grid fixed to the sheet (multiples of their spacing), so a small change to the outline moves
    // only the outermost lanes, not every one; the outermost lie on the part's edges
    const step = 2 * r * (1 - laneLap), a0 = v0 + inset, a1 = v1 - inset, vs = [];
    if (lanes === 1 || a1 - a0 < step) vs.push(...(a1 - a0 < 0.2 * step ? [(v0 + v1) / 2] : [a0, a1]));
    else { for (let g = Math.ceil(a0 / step) * step; g <= a1 + 1e-9; g += step) vs.push(g); if (vs[0] - a0 > 0.5 * step) vs.unshift(a0); if (a1 - vs[vs.length - 1] > 0.5 * step) vs.push(a1); }
    // `open`: the strokes that ended in the lane before, each of which the next lane may carry on
    let k = 0, open = [], off = null;
    vs.forEach((v, li) => {
      // a bent lane's own small waver about the shape's flow, seeded by the part, so no two lie exactly alike
      const own = bend ? bend.own(li, r) : () => 0, wv = u => v + bend_(u) + own(u);
      const next = [];
      // along the lane's centre line the hand presses as wide as the part allows there (half-width no more than the
      // distance to the outline), so where the outline slants or narrows the lane narrows and ends on its tip: the lane
      // never runs past the outline and its end follows the slant. Where not even the tip fits, the lane lifts.
      const pTip = Math.max(0.06, Math.min(TIP, roundPressure(0.2, Math.max(0.2, r))));
      const tipHalf = halfAt(r, pTip);
      const samples = [];
      for (let u = u0; u <= u1 + 1e-9; u += pitch / 2) {
        const vu = wv(u), x = u * tx + vu * nx, y = u * ty + vu * ny, i = at(x, y), dmm = i >= 0 && part[i] ? D[i] * pitch : 0;
        // The fitted outline is the edge. Extra width outside it paints the
        // adjacent form twice and can cut a continuous later shadow in two.
        const locSpill = 0;
        samples.push({ u, dmm, locSpill, in: dmm + locSpill >= tipHalf && dmm > 0 });
      }
      const runs = []; let cur = null;
      for (const sm of samples) { if (sm.in) (cur ??= []).push(sm); else if (cur) { runs.push(cur); cur = null; } }
      if (cur) runs.push(cur);
      for (const run0 of runs) {
        const len = run0[run0.length - 1].u - run0[0].u;
        // On dry paper with keepOut reserves, never extend lane ends into reserved paper holes (R3).
        const ext = END_REACH * tipHalf, a0 = run0[0], a1 = run0[run0.length - 1];
        const canExt = u => {
          const vu = wv(u), i = at(u * tx + vu * nx, u * ty + vu * ny);
          return i >= 0 && part[i] && !barred?.[i] && D[i] * pitch >= tipHalf;
        };
        const run = [...(samples[0].u < a0.u && canExt(a0.u - ext) ? [{ u: a0.u - ext, dmm: a0.dmm, locSpill: a0.locSpill, in: true, ext: true }] : []), ...run0, ...(a1.u < samples[samples.length - 1].u && canExt(a1.u + ext) ? [{ u: a1.u + ext, dmm: a1.dmm, locSpill: a1.locSpill, in: true, ext: true }] : [])];
        const every = Math.max(1, Math.round(r / 3 / (pitch / 2))), taperEvery = Math.min(every, 2), fwd = [];
        run.forEach((sm, q) => {
          const vu0 = wv(sm.u), bi = dBar ? at(sm.u * tx + vu0 * nx, sm.u * ty + vu0 * ny) : -1;
          const nearBar = bi >= 0 && dBar[bi] * pitch <= r + 2 * pitch;
          const stepQ = nearBar ? 1 : sm.dmm < r ? taperEvery : every;
          if (q % stepQ && q !== run.length - 1) return;
          let p = Math.max(pTip, Math.min(1, roundPressure(sm.dmm + sm.locSpill, r)));
          if (nearBar) {
            const pSafe = roundPressure(Math.max(0, 0.91 * dBar[bi] * pitch - 1.5 * pitch), r);
            p = Math.max(pTip, Math.min(p, pSafe));
          }
          // drop a point between two of the same pressure on a straight run
          if (!bend && fwd.length >= 2 && Math.abs(fwd[fwd.length - 1][2] - p) < 0.03 && Math.abs(fwd[fwd.length - 2][2] - p) < 0.03 && q !== run.length - 1) fwd.pop();
          const vu = wv(sm.u);
          fwd.push([+(sm.u * tx + vu * nx).toFixed(3), +(sm.u * ty + vu * ny).toFixed(3), +p.toFixed(3)]);
        });
        if (fwd.length === 1) {
          const p = fwd[0], reach = Math.min(pitch / 4, r / 4);
          fwd.unshift([p[0] - tx * reach, p[1] - ty * reach, p[2]]);
          fwd.push([p[0] + tx * reach, p[1] + ty * reach, p[2]]);
        }
        if (fwd.length < 2) continue;
        // The next lane goes on without lifting, turning at the outline where a stroke of the lane before ended (a
        // zigzag; round a hole, one on each side), when the turn is short and stays on the part: the brush lands on its
        // tip and opens to its width only over the length of tuft it lays down (about 2.5 radii), and lifts off over two
        // radii, so a lane laid as its own stroke left a wedge of paper at each start and a point at each end (white gaps
        // where washes meet; src/physics/tuft-section.mjs). A turn is laid by the brush's side at the tip's pressure, so
        // the lane ends that meet in a turn are not carried past the outline as an end that lifts is (the brush going
        // round would push the wash out past it).
        off ??= distance(invertMask(part), gw, gh, null, false);
        // the turn is judged between the ends as they will be laid (an end carried past the outline is not kept in a
        // turn) and must stay on the part to within a grid cell: a turn across a gap (a window's glazing bar, the paper
        // between two panes) would paint it
        let join = null;
        for (const st of open) for (const rev of [false, true]) {
          const pe = st.points, end = st._endExt && pe.length > 2 ? pe[pe.length - 2] : pe[pe.length - 1];
          const ext0 = (rev ? run[run.length - 1] : run[0]).ext && fwd.length > 2, first = rev ? fwd[fwd.length - 1 - (ext0 ? 1 : 0)] : fwd[ext0 ? 1 : 0];
          const d = Math.hypot(first[0] - end[0], first[1] - end[1]);
          if (d <= 3 * step && (!join || d < join.d) && turnOnPart(end, first, off, 0)) {
            const prefix = st._endExt && pe.length > 2 ? pe.slice(0, -1) : pe;
            const suffix = rev ? [...fwd].reverse() : fwd;
            const points = [...prefix, ...(ext0 ? suffix.slice(1) : suffix)];
            // A centreline that fits does not prove the towed tuft can make
            // the turn. Lift and start the next lane when it cannot.
            if (turnFits(points, r, off,[prefix,suffix])) join = { st, rev, d, points };
            else for(const share of [.25,.5,1,1.5,2]) {
              // Turn before the border, after drawing the belly back onto its
              // point over the tuft's travel. Smaller strokes fill the ends.
              const a=tipAtEnd(trimEnd(prefix,share*r),r), b=tipAtEnd(trimEnd([...suffix].reverse(),share*r),r).reverse();
              if(a.length<2||b.length<2||!turnOnPart(a.at(-1),b[0],off,0))continue;
              const candidate=[...a,...b];
              if(turnFits(candidate,r,off,[prefix,suffix])){join={st,rev,d,points:candidate};break;}
            }
          }
        }
        const rev = join ? join.rev : k % 2 === 1, pts = rev ? [...fwd].reverse() : fwd;
        const endExt = (rev ? run[0] : run[run.length - 1]).ext;
        if (join) {
          const st = join.st;
          st.points=join.points; st._endExt = endExt;
          open.splice(open.indexOf(st), 1); next.push(st);
        } else { const st = { kind: 'sweep', radiusMm: +r.toFixed(3), points: pts, _endExt: endExt, _lane0: li, _u0: pts[0][0] * tx + pts[0][1] * ty }; strokes.push(st); next.push(st); }
        k++;
      }
      open = next;
    });
    // Non-empty fallback on depth 0: a tiny wash shorter than 0.6 * r still gets one chord stroke along its axis instead of vanishing.
    if (strokes.length === strokeStart) {
      const rMin = small / 2, halfLen = Math.max(0.25 * small, 0.5 * (u1 - u0 - 2 * pitch));
      const p = Math.max(TIP, Math.min(1, roundPressure(deep * pitch, rMin)));
      const p0 = [+(mx - tx * halfLen).toFixed(3), +(my - ty * halfLen).toFixed(3), +p.toFixed(3)];
      const p1 = [+(mx + tx * halfLen).toFixed(3), +(my + ty * halfLen).toFixed(3), +p.toFixed(3)];
      strokes.push({ kind: 'sweep', radiusMm: +rMin.toFixed(3), points: [p0, p1] });
      first = { brush: small, th, deep: deep * pitch };
    }
    // Keep top-level strokes ordered top-to-bottom by their true curved-flow lane index (_lane0), never scrambled by bend_(u).
    if (depth === 0 && strokes.length > 1) {
      strokes.sort((a, b) => (a._lane0 - b._lane0) || (a._u0 - b._u0));
    }
    fillBare(part, brush, depth, strokeStart);
  };
  layPart(inside, Infinity, 0);
  for (const st of strokes) { delete st._endExt; delete st._lane0; delete st._u0; }
  strokes = reserveSafeStrokes(strokes, barred, gw, gh, pitch, {origin:[ox,oy]});
  // Recompute from the final commanded strokes, including all nested fills.
  covered.fill(0);
  strokeFootprint(strokes, gw, gh, pitch, { origin: [ox, oy], mask: covered, workspace: contactWorkspace, paper });
  const unresolved = new Uint8Array(gn);
  let cov = 0;
  for (let i = 0; i < gn; i++) if (inside[i]) { if (covered[i]) cov++; else unresolved[i] = 1; }
  const missed = [], seen = new Uint8Array(gn);
  for (let q = 0; q < gn; q++) {
    if (!unresolved[q] || seen[q]) continue;
    const stack = [q], cells = []; seen[q] = 1;
    while (stack.length) {
      const i = stack.pop(), x = i % gw;
      cells.push([ox + (x + .5) * pitch, oy + (Math.floor(i / gw) + .5) * pitch]);
      for (const j of [x ? i - 1 : -1, x + 1 < gw ? i + 1 : -1, i - gw, i + gw]) {
        if (j >= 0 && j < gn && unresolved[j] && !seen[j]) { seen[j] = 1; stack.push(j); }
      }
    }
    missed.push({ cells, areaMm2: cells.length * pitch * pitch });
  }
  return { strokes, brushMm: first?.brush ?? 0, angle: first?.th ?? 0, depthMm: first?.deep ?? 0, areaMm2: area * pitch * pitch,
    uncovered: 1 - cov / area, unresolved: missed, unresolvedAreaMm2: (area - cov) * pitch * pitch, ...(spinePlan ? { spine: true } : {}) };
}
