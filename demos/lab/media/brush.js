// Generated from src/media/brush.mjs by tools/lab/sync-site-media.mjs. Edit the source.
import { invalidatePaperCertificate, beginWetOperation, recordWetBox } from './paper-certificate.js';
import { censusMark } from './census.js';
import { laneFactors } from './brush-load-variance.js';
// A brush as a row of bristles across the stroke, based on "Hairy Brushes", with a belly
// reservoir as in DAB. Water and pigment move as separate masses. One contact model covers every load:
// paint reaches a cell when the hair's liquid spans the depth from the hair to the paper's tooth there.
import { deposit, soak, collectFlows } from './sheet.js';
import { toothRange, SURFACE_MM } from './paper.js';
import { localRowPlanBound } from './gpu/local-row-plan.js';
import { checkedStroke } from './gpu/stroke-check.js';
import { markCpuStrokeCell } from './cpu-stroke-dirty.js';
import { brushContactLookahead, sectionContactLookahead, sectionContactLookaheadStrip, lookaheadCount } from './cpu-contact-lookahead.js';
import { TUFT, REF_MM, tuftShape, contactShare, roundProfile, kappaOf, headOf, feedRate, moveChain, footprint, exchangeCell, toothReach } from './tuft-section.js';

export function createBrush(opts = {}) {
  const b = makeBrush(opts);
  if (BRUSHES) b._tapeId = brushId(opts);
  return b;
}
function makeBrush({ loadWater = 0, depositDepth = 0, bristles = 22, radius = 6, capacity = 20, give = 0.8, feed = 0.04, wetness = 0.9, flat = false, belly = 1.6, free = 0.4, film = 0.25, breakup = 1.5, bridge = 0, bridgeSoft = 0.25, bridgeStreak = 1, fine = 0.1, streak = 0.35, streakLength = 14, coarse = 0.3, splay = 0.03, stiffness, wetMix = 0, grainShift = 0, model = 'row', lag = 0.6, seed = 3, variety = null, merge = null, speed = TUFT.speed, bladeAngle = 90 } = {}) {
  if (!['row','tuft','section'].includes(model)) throw new RangeError('Invalid brush model');
  if (!Number.isFinite(lag) || lag < 0) throw new RangeError('Invalid tuft lag');
  if (!(speed > 0) || !Number.isFinite(bladeAngle)) throw new RangeError('Invalid brush speed or blade angle');
  const rs = { s: seed * 7919 + 13 }; const rnd = () => (rs.s = (rs.s * 16807) % 2147483647) / 2147483647; // rs: the generator's state, kept where a snapshot can reach it
  const hairs = [], clumps = []; let left = 0, c = -1;
  for (let j = 0; j < bristles; j++) {
    if (left <= 0) { c++; left = 2 + Math.floor(rnd() * 6); clumps.push({ lift: rnd() }); } // wet hairs stick in clumps
    left--;
    hairs.push({ len: flat ? 0.95 + 0.05 * rnd() : 1 - 0.55 * ((j / Math.max(1, bristles - 1)) * 2 - 1) ** 2 + 0.08 * (rnd() - 0.5), water: 0, pig: null, clump: c });
  }
  // Optional metered reservoir in cell-depth units: a tenth in the tips, the rest in the belly.
  if (loadWater > 0) capacity = loadWater / (10 * hairs.reduce((a, hr) => a + hr.len, 0));
  // grainShift: up to that many cells of offset in where the brush reads the paper's relief, stepped through as it
  // travels, so overlapping sweeps break up differently instead of compounding on the same cells.
  const gs = grainShift > 0 ? grainShift : 0;
  const grainTable = gs ? Array.from({ length: 8 }, () => [Math.round((rnd() * 2 - 1) * gs), Math.round((rnd() * 2 - 1) * gs)]) : null;
  return { loadWater, depositDepth, hairs, clumps, radius, capacity, give, feed, wetness, flat, belly, free, film, breakup, bridge, bridgeSoft, bridgeStreak, fine, streak, streakLength, coarse, splay, travel: 0, wetMix, grainTable, grainPeriod: 9, stiffness: stiffness ?? Math.max(4, Math.round(radius * 0.5)), rnd, rs, resW: 0, resP: null, K: 0, carry: 0, model, lag, tip: null, bend: 0, seed, dips: 0, sinceDip: 0, variety, merge, speed, bladeAngle };
}

/** Dip: water at a pigment concentration (per unit of water, per pigment), into the belly and every bristle. */
export function dip(brush, { water = 1, conc }) {
  // A pending GPU stroke's hair state is overwritten here; stroke() still restores the generator state.
  if (brush._pend) brush._pend.hairs = false;
  if (TAPE && brush._tapeId !== undefined) TAPE.push({ k: 'd', b: brush._tapeId, w: water, c: Array.from(conc) });
  brush.K = conc.length; brush.load = water; brush.carry = 0; brush.travel = 0;
  brush.dips = (brush.dips ?? 0) + 1; brush.sinceDip = 0; brush._onPaper = false;
  if (varietyOf(brush)) reclump(brush);
  // Reload the finite supply at the requested concentration, with a small gradient across the tips.
  const lane = laneFactors(brush.seed, brush.dips - 1, brush.hairs.map(hr => hr.len));
  brush.resW = water * brush.capacity * brush.hairs.length * brush.belly; brush.resP = conc.map(v => v * brush.resW);
  brush.hairs.forEach((hr, j) => { hr.water = water * brush.capacity * hr.len; hr.pig = conc.map(v => v * lane[j] * hr.water); });
  if (brush.loadWater > 0) {
    const total = water * brush.loadWater;
    const tipCap = brush.capacity * brush.hairs.reduce((a, hr) => a + hr.len, 0);
    // A blotted brush remains dry; a loaded belly keeps the tips saturated.
    const tip = Math.min(total, tipCap * (water < brush.free ? water : 1));
    brush.hairs.forEach((hr, j) => { hr.water = tip * hr.len * brush.capacity / tipCap; hr.pig = conc.map(v => v * lane[j] * hr.water); });
    brush.resW = total - tip; brush.resP = conc.map(v => v * brush.resW);
  }
  // the belly's capacity, for the section brush's capillary feed: what a dip at 1 puts there, or what this metered load did
  brush._capB = Math.max(brush.capacity * brush.hairs.length * brush.belly, brush.resW);
}

/** A thirsty brush: a dip at a little water and no pigment, damp with no free liquid, for lifting out of a wet wash.
 *  The lifting happens in `stroke`, where a hair below `free` saturation over a wet cell drinks water and pigment. */
export function thirsty(brush, { water = 0.15 } = {}) {
  if (!Number.isFinite(water) || water < 0) throw new RangeError('thirsty water must be finite and nonnegative');
  // zero concentration of the last dip's pigments keeps the hairs as wide as the sheet's pigment list
  dip(brush, { water, conc: new Array(brush.K || 1).fill(0) });
  return brush;
}

const moveMass = (from, to, water) => { // water and its share of pigment from one {water, pig} to another
  if (water <= 0 || from.water <= 0) return;
  const f = Math.min(1, water / from.water);
  for (let k = 0; k < from.pig.length; k++) { const q = from.pig[k] * f; from.pig[k] -= q; to.pig[k] += q; }
  const wq = from.water * f; from.water -= wq; to.water += wq;
};
// moveMass from the belly into a hair, without the accessor object: this runs for every hair on every step.
const feedHair = (brush, pig, hr, water) => {
  if (water <= 0 || brush.resW <= 0) return;
  const f = Math.min(1, water / brush.resW);
  for (let k = 0; k < pig.length; k++) { const q = pig[k] * f; pig[k] -= q; hr.pig[k] += q; }
  const wq = brush.resW * f; brush.resW -= wq; hr.water += wq;
};
const smooth = x => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));

// The paper under a hair: the tooth averaged over the contact length L (cells) behind the tip, plus fine fibre relief.
// The tooth is read in the height's own units (toothRange): a paper whose height is its relief in micrometres
// (paper-relief.mjs) has a height range far narrower than the tooth stretched to 0..1, and against the stretched tooth
// its coarse hills read as hollows and a dry brush touched the ground between them instead. A paper without units
// (value noise, both stretched to 0..1) keeps the stretched tooth its brushes were tuned on.
function groundAt(paper, xx, yy, tx, ty, L, fine, coarse = 0.3) {
  const { w, h, tooth, height, valley } = paper, [tlo, tspan] = paper.zUm ? toothRange(paper) : [0, 1]; let sum = 0, n = 0;
  for (let m = 0; m <= L; m++) {
    const bx = Math.round(xx - tx * m), by = Math.round(yy - ty * m); if (bx < 0 || by < 0 || bx >= w || by >= h) break;
    const j = by * w + bx; sum += height[j] - (1 - coarse) * (tlo + tspan * tooth[j]); n++;
  }
  const i = yy * w + xx; return sum / (n || 1) + fine * (height[i] - valley[i]);
}
// a smooth random value in [0, 1] along a line, one line per clump
const hash1 = (c, k) => { const v = Math.sin(c * 91.7 + k * 12.9898) * 43758.5453; return v - Math.floor(v); };
const along1 = (c, x) => { const k = Math.floor(x), f = x - k, u = f * f * (3 - 2 * f); return hash1(c, k) + (hash1(c, k + 1) - hash1(c, k)) * u; };
// a smooth random value in [0, 1] over the sheet (cells / scale): the hand's variance as a field over the paper
const hash2 = (c, i, j) => { const v = Math.sin(c * 91.7 + i * 12.9898 + j * 78.233) * 43758.5453; return v - Math.floor(v); };
const field2 = (c, x, y) => {
  const i = Math.floor(x), j = Math.floor(y), fx = x - i, fy = y - j, u = fx * fx * (3 - 2 * fx), w = fy * fy * (3 - 2 * fy);
  const a = hash2(c, i, j), b = hash2(c, i + 1, j), d = hash2(c, i, j + 1), e = hash2(c, i + 1, j + 1);
  return a + (b - a) * u + (d - a) * w + (a - b - d + e) * u * w;
};
// A section step samples many cells between the same few lattice knots. Keep
// those exact double-precision hashes once per footprint, without changing the
// interpolation or Math.sin argument order used by field2.
function sectionField(c) {
  let values = new Float64Array(64), x0 = 0, y0 = 0, width = 0;
  return {
    prepare(xa, ya, xb, yb, inv) {
      x0 = Math.floor(xa * inv); y0 = Math.floor(ya * inv);
      width = Math.floor(xb * inv) - x0 + 2;
      const height = Math.floor(yb * inv) - y0 + 2, n = width * height;
      if (values.length < n) values = new Float64Array(n + 64);
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) values[y * width + x] = hash2(c, x0 + x, y0 + y);
    },
    at(x, y) {
      const i = Math.floor(x), j = Math.floor(y), fx = x - i, fy = y - j, u = fx * fx * (3 - 2 * fx), w = fy * fy * (3 - 2 * fy);
      const q = (j - y0) * width + i - x0, a = values[q], b = values[q + 1], d = values[q + width], e = values[q + width + 1];
      return a + (b - a) * u + (d - a) * w + (a - b - d + e) * u * w;
    },
  };
}

// Stroke variety, all deterministic: the hand lands and lifts, pressure, width and line wander (varyPath), hairs
// re-clump per dip, the wet edge breathes and follows the tooth (sidesAt, edgeShift), a stroke films a cell once,
// and the outer hairs merge with damp paint they overlap (mergePickup). Without it, overlapping strokes dry as ruled seams.
// Variety 0 (setStrokeVariety, a brush's variety, or STROKE_VARIETY=0) turns all of it off.
// Environment switches, read once; the browser (Paint Lab) has no process and runs with none set.
const ENV = typeof process !== 'undefined' ? process.env : {};
const ENV_V = ENV.STROKE_VARIETY === '0' ? 0 : 1;
let VARIETY = ENV_V, MERGE = ENV_V;
export const setStrokeVariety = (v = 1, { merge = v ? 1 : 0 } = {}) => { VARIETY = +v; MERGE = +merge; };
const varietyOf = b => b.variety ?? VARIETY;
export const mergeOf = b => b.merge ?? MERGE;
const hashu = (a, b, c) => {
  let h = Math.imul((a | 0) ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul((b | 0) + 0x632be5ab, 0xc2b2ae35) ^ Math.imul((c | 0) + 0x27d4eb2f, 0x165667b1);
  h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d); h ^= h >>> 12; h = Math.imul(h, 0x297a2d39); h ^= h >>> 15; return (h >>> 0) / 4294967296;
};
// A stroke's key comes from its planned path, so one pass per pigment over the same path lands as one stroke and the
// mixture does not fringe. A stroke laid in several calls keeps the key it landed with.
const pathKey = path => { const a = path[0], b = path[path.length - 1]; return [Math.round(a.x * 4) | 0, Math.round(a.y * 4) | 0, (Math.round(b.x * 4) ^ Math.imul(Math.round(b.y * 4), 65599) ^ Math.imul(path.length, 40503)) | 0]; };
const keyOf = (b, path) => (b._onPaper && b._strokeKey ? b._strokeKey : pathKey(path));
const strokePhase = key => Math.floor(4096 * hashu(key[0] + 7, key[1], key[2]));
// where along its wander a stroke starts: set as the brush lands (brush.travel drives the splay, clump wander and grain)
function land(b, path) {
  if (!varietyOf(b) || b._onPaper || !Array.isArray(path) || !path.length) return;
  b._strokeKey = pathKey(path); b.travel = strokePhase(b._strokeKey);
}
function nextStroke(b) { b._onPaper = false; b.sinceDip = (b.sinceDip ?? 0) + 1; }
// each dip clumps the hairs afresh without advancing the generator
function reclump(b) {
  const clumps = []; let left = 0, c = -1;
  for (let j = 0; j < b.hairs.length; j++) {
    if (left <= 0) { c++; left = 2 + Math.floor(hashu(b.seed ?? 3, b.dips, 1000 + j) * 6); clumps.push({ lift: hashu(b.seed ?? 3, b.dips, 5000 + c) }); }
    left--; b.hairs[j].clump = c;
  }
  b.clumps = clumps;
}
// The footprint's two half-widths here: the brush's splay, plus with variety a breathing edge at two scales. The
// breathing is a field over the paper so passes of one mixture over the same path keep their edges together.
function sidesAt(brush, half, x = 0, y = 0) {
  const v = varietyOf(brush), t = brush.travel;
  if (!v) return [half * (1 + brush.splay * (2 * along1(1001, t / 9) - 1)), half * (1 + brush.splay * (2 * along1(2003, t / 9) - 1))];
  const l1 = Math.max(3, 0.8 * half), l2 = Math.max(8, 3 * half);
  const s = c => brush.splay * (2 * along1(c, t / 9) - 1) + v * (0.05 * (2 * field2(c + 17, x / l1, y / l1) - 1) + 0.05 * (2 * field2(c + 29, x / l2, y / l2) - 1));
  return [half * (1 + s(1001)), half * (1 + s(2003))];
}
// the most sidesAt can add, as a share of half
export const sideReach = brush => Math.abs(brush.splay) + 0.1 * varietyOf(brush);
// How far from its path a flat brush's paint fades to half, in cells: the middle of its ragged edge, midway between where
// solid paint ends (the half-width the footprint lays at that pressure, footHalf, less the most its sides can wander,
// sideReach, less the fringe where the outer hairs touch only the high paper) and the furthest its sides can wander out.
// Strokes laid side by side at twice this apart overlap by the ragged edge: the fading edge of one fills the fading
// edge of the next, so there is neither a bare strip nor a doubled band between them.
export function edgeHalfWidth(radius, { pressure = 1, splay = 0, variety } = {}) {
  const half = footHalf({ flat: true, radius }, {}, {}, 0, pressure), wander = sideReach({ splay, variety });
  const solid = half * (1 - wander) - (1 + 0.08 * half), outer = half * (1 + wander);
  return Math.max(0, (solid + outer) / 2);
}
// How far the wet rim shifts with the tooth, in cells (0.08 mm, clamped at twice that); 0 without variety.
export const edgeTooth = (brush, paper) => { const v = varietyOf(brush); return v && paper?.height ? v * 0.08 / (paper.mmPerCell || 280 / 1086) : 0; };
// a cell's distance across the footprint, moved by the tooth there (towards the centre on high paper, away in hollows)
const edgeShift = (across, ET, height) => {
  if (!ET) return across;
  const e = ET * Math.max(-2, Math.min(2, (height - 0.54) / 0.16));
  return across < 0 ? Math.min(0, across + e) : Math.max(0, across - e);
};
// Paint brushed over paint still damp in the paper trades places with it: the hair takes up some of the old paint as
// it lays the new, so a same-load overlap nets out with no dark seam. Dry pores glaze as usual.
function mergePickup(m, sheet, i, hr, give, ks, edge = 1) {
  const cap = sheet.paper.capacity[i], si = sheet.s[i];
  if (!(cap > 0) || !(si > 0)) return;
  // the trade falls off with the cell's share of the brush's own pigments, so a different mixture keeps its hue
  let mine = 0, all = 0; for (let k = 0; k < sheet.K; k++) all += sheet.D[k][i]; for (const k of ks) mine += sheet.D[k][i];
  if (!(all > 0)) return;
  // damp paint only: full below a film of 0.005, none above 0.02, where wetMix trades with the standing film instead
  const wet = Math.min(1, Math.max(0, (0.02 - sheet.W[i]) / 0.015)), sim = mine / all, ft = Math.min(1, m * Math.min(1, si / cap) * give / si) * sim * sim * sim * sim * wet * edge;
  for (const k of ks) { const q = sheet.D[k][i] * ft; if (q > 0) { sheet.D[k][i] -= q; hr.pig[k] += q; } }
}
// The executed path is deterministic from brush state, so CPU and GPU contact agree;
// the tape keeps the planned path.
export function varyPath(brush, path, paper, lift = true) {
  const v = varietyOf(brush); if (!v || !Array.isArray(path) || path.length < 2) return path;
  const R0 = brush.radius, maxSeg = Math.max(1.5, 0.5 * R0), pts = [];
  for (let k = 0; k < path.length; k++) {
    const a = path[k];
    if (k) {
      const b = path[k - 1], L = Math.hypot(a.x - b.x, a.y - b.y), m = Math.min(400, Math.ceil(L / maxSeg));
      for (let j = 1; j < m; j++) {
        const u = j / m, q = { ...b, x: b.x + (a.x - b.x) * u, y: b.y + (a.y - b.y) * u };
        if (b.p != null || a.p != null) q.p = (b.p ?? 1) + ((a.p ?? 1) - (b.p ?? 1)) * u;
        if (b.r !== undefined) q.r = b.r + ((a.r ?? b.r) - b.r) * u;
        pts.push(q);
      }
    }
    pts.push({ ...a });
  }
  const n = pts.length, S = new Float64Array(n);
  for (let k = 1; k < n; k++) S[k] = S[k - 1] + Math.hypot(pts[k].x - pts[k - 1].x, pts[k].y - pts[k - 1].y);
  const L = S[n - 1]; if (!(L > 1)) return path;
  const mmc = paper?.mmPerCell || 280 / 1086;
  // wander, pressure and spread are fields over the paper (see sidesAt), so passes over one path register
  const lw = Math.max(6, 4 * R0), lp = Math.max(8, 5 * R0), lo = Math.max(8, 3 * R0);
  let pmin = Infinity, pmax = -Infinity; for (const q of path) { const p = q.p ?? 1; pmin = Math.min(pmin, p); pmax = Math.max(pmax, p); }
  // the hand lands where the brush was off the paper, and lifts where this call lifts it
  const sect = brush.model === 'section', flatP = pmax - pmin < 0.03, landOn = !brush._onPaper, liftOn = lift !== false, land = Math.min(0.15 * L, (sect ? 1.5 : 0.8) * R0), liftL = Math.min(sect ? 0.3 * L : 0.25 * L, (sect ? 2 : 1.5) * R0), capOff = 0.5 / mmc;
  const out = new Array(n);
  for (let k = 0; k < n; k++) {
    const a = pts[Math.max(0, k - 1)], b = pts[Math.min(n - 1, k + 1)], tl = Math.hypot(b.x - a.x, b.y - a.y) || 1, nx = -(b.y - a.y) / tl, ny = (b.x - a.x) / tl;
    const q = pts[k], rad = q.r ?? R0, s = S[k];
    let off = rad * (0.12 * (2 * field2(4001, q.x / lo, q.y / lo) - 1) + 0.06 * (2 * field2(4003, q.x / lw, q.y / lw) - 1)) * v;
    off = Math.max(-capOff, Math.min(capOff, off));
    const o = { ...q, x: q.x + nx * off, y: q.y + ny * off };
    let p = (q.p ?? 1) * (1 + 0.07 * v * (2 * field2(4005, q.x / lp, q.y / lp) - 1));
    if (sect) {
      // the section brush lands on its tip and lifts off it: the hand's pressure comes from nothing and goes back to it
      if (landOn) p *= 1 - v + v * (0.1 + 0.9 * smooth(s / land));
      if (liftOn) p *= 1 - v + v * (brush.flat ? 0.25 + 0.75 * smooth((L - s) / liftL) : smooth((L - s) / liftL)); // a flat tilts off its edge
    } else {
      if (flatP && landOn) p *= 1 - v + v * (0.6 + 0.4 * smooth(s / land));
      if (flatP && liftOn) p *= 1 - v + v * (0.45 + 0.55 * smooth((L - s) / liftL));
    }
    o.p = Math.max(0, Math.min(1.2, p));
    o.r = Math.max(0, rad * (1 + 0.05 * v * (2 * field2(4007, q.x / lw, q.y / lw) - 1)));
    out[k] = o;
  }
  return out;
}
// The heading the footprint lies across. Taking each path segment's own direction snapped the strip round at every
// vertex, and a wide footprint left a notch on the outside of each kink: a scalloped edge at the vertex spacing of a
// pointer or pixel-grid path. A real brush turns smoothly, so the heading eases towards the segment over half the
// footprint's half-width and swings the footprint's end at most 1.2 cells a step, which keeps successive strips
// overlapping. `head` is the previous step's heading ([x, y], null when the brush has just landed); a turn of 90 degrees
// or more starts afresh, as reversing a footprint lays it on the same line. A press on one point has no direction of
// its own: it keeps the heading it has, or the sheet's vertical, instead of a zero heading that passes every cell of
// the footprint's box. Returns a new [x, y].
export function turnHeading(head, tx, ty, half, spacing) {
  if (!tx && !ty) return head ?? [0, 1];
  if (!head || head[0] * tx + head[1] * ty <= 0) return [tx, ty];
  const a0 = Math.atan2(head[1], head[0]);
  let d = Math.atan2(ty, tx) - a0;
  if (d > Math.PI) d -= 2 * Math.PI; else if (d < -Math.PI) d += 2 * Math.PI;
  if (Math.abs(d) < 1e-9) return [tx, ty];
  const reach = Math.max(1, half), ease = 1 - Math.exp(-spacing / Math.max(spacing, 0.5 * reach)), cap = 1.2 / reach;
  const a = a0 + Math.max(-cap, Math.min(cap, d * ease));
  return [Math.cos(a), Math.sin(a)];
}
// The row footprint's half-width at a point of the path, as the step lays it (the tuft's own spread aside)
const footHalf = (brush, a, b, u, p) => {
  const radius = a.r === undefined ? brush.radius : a.r + ((b.r ?? a.r) - a.r) * u;
  return brush.flat ? radius * (0.9 + 0.1 * p) * Math.sqrt(Math.min(1, p / 0.5)) : radius * (0.25 + 0.75 * p);
};
// Quantiles of the ground for this paper and hair length, so a load maps to coverage whatever the paper's scale.
const GROUNDS = new WeakMap();
function groundQuantiles(paper, L, fine, coarse) {
  let byPaper = GROUNDS.get(paper); if (!byPaper) GROUNDS.set(paper, (byPaper = new Map()));
  const key = `${L}:${fine}:${coarse}`; if (byPaper.has(key)) return byPaper.get(key);
  const { w, h } = paper, gs = []; let s = 12345;
  const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  // a paper narrower than the contact length has no interior to sample: keep the samples on the sheet
  const spanX = Math.max(1, w - 2 * L), spanY = Math.max(1, h - 2 * L);
  // Scaled replay brushes have fractional stiffness; paper samples must still be integer cells.
  const at = (span, len, r) => Math.min(len - 1, Math.floor(L + r * span));
  for (let j = 0; j < 4000; j++) { const a = rnd() * 2 * Math.PI; gs.push(groundAt(paper, at(spanX, w, rnd()), at(spanY, h, rnd()), Math.cos(a), Math.sin(a), L, fine, coarse)); }
  gs.sort((x, y) => x - y);
  const q = Float32Array.from({ length: 201 }, (_, k) => gs[Math.round((k / 200) * (gs.length - 1))]);
  byPaper.set(key, q); return q;
}

// The mark tape: off unless a recorder is attached. It records calls (createBrush options, dips, strokes), never
// pixels, so a player can redraw the marks by making the same calls in order.
export let TAPE = null;
// One entry per createBrush call, since a brush carries residual paint between strokes; option sets are deduped.
export let BRUSHES = null;
export let BRUSHOPTS = null;
// The pen's own dictionary on the same tape, one entry per createPen call.
export let PENS = null;
export let PENOPTS = null;
const optKey = new Map();
const penKey = new Map();
export const recordMarks = on => {
  TAPE = on ? [] : null;
  BRUSHES = on ? [] : null; BRUSHOPTS = on ? [] : null; optKey.clear();
  PENS = on ? [] : null; PENOPTS = on ? [] : null; penKey.clear();
  return TAPE;
};
// Option sets dedupe into `opts`; one entry per call goes in `calls`, and the id is that call's index.
const instrumentId = (options, seen, calls, opts) => {
  const key = JSON.stringify(options);
  let o = seen.get(key);
  if (o === undefined) { o = opts.length; opts.push(options); seen.set(key, o); }
  calls.push(o);
  return calls.length - 1;
};
const brushId = options => instrumentId(options, optKey, BRUSHES, BRUSHOPTS);
export const penId = options => instrumentId(options, penKey, PENS, PENOPTS);
// A painting saved at a passage boundary and taken over by a fresh process (tools/aware/pause.mjs) keeps one tape. The
// instrument dictionaries are saved with it and refilled in place (pen.mjs holds live bindings to them).
export const tapeState = () => (TAPE ? { tape: TAPE.length, brushes: BRUSHES.slice(), brushOpts: BRUSHOPTS.slice(), pens: PENS.slice(), penOpts: PENOPTS.slice() } : null);
export const restoreTapeState = s => {
  if (!TAPE || !s) throw new Error('restoreTapeState: no tape recorder attached');
  const refill = (a, b) => { a.length = 0; for (const v of b) a.push(v); };
  refill(BRUSHES, s.brushes); refill(BRUSHOPTS, s.brushOpts); refill(PENS, s.pens); refill(PENOPTS, s.penOpts);
  optKey.clear(); BRUSHOPTS.forEach((o, i) => optKey.set(JSON.stringify(o), i));
  penKey.clear(); PENOPTS.forEach((o, i) => penKey.set(JSON.stringify(o), i));
};

// The rectangle a stroke can touch: its path's box plus the brush's widest reach.
// How far past its path a stroke of radius r can touch the paper, in cells.
export function strokeReach(brush, paper, r = brush.radius) {
  const vm = varietyOf(brush) ? 0.25 * r + 2 * edgeTooth(brush, paper) + 0.5 / (paper?.mmPerCell || 280 / 1086) : 0; // varyPath's wander and edgeShift
  if (brush.model === 'section') { const sh = tuftShape(brush.flat); return Math.ceil(r * Math.max(1.2, sh.cMax * 1.2 ** 0.85 * sh.length + sh.thick) * (1 + 0.1 * varietyOf(brush)) + 3 + vm); }
  return Math.ceil(r * (brush.model === 'tuft' ? 2.2 : 1) * (1 + (brush.splay ?? 0)) + 3 + vm);
}
function strokeRect(brush, sheet, path) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, r = brush.radius;
  for (const q of path) { if (q.x < x0) x0 = q.x; if (q.x > x1) x1 = q.x; if (q.y < y0) y0 = q.y; if (q.y > y1) y1 = q.y; if (q.r != null && q.r > r) r = q.r; }
  const b = strokeReach(brush, sheet.paper, r), X0 = Math.max(0, Math.floor(x0 - b)), Y0 = Math.max(0, Math.floor(y0 - b)), X1 = Math.min(sheet.w - 1, Math.ceil(x1 + b)), Y1 = Math.min(sheet.h - 1, Math.ceil(y1 + b));
  const A = Math.min(X0, sheet.w - 1), B = Math.min(Y0, sheet.h - 1); // a path wholly off the sheet touches nothing: one cell keeps the rectangle valid
  return [A, B, Math.max(1, X1 - A + 1), Math.max(1, Y1 - B + 1)];
}

// Splats (--washsplat), based on Sudo Aquarelle (https://sudoaquarelle.com/, no code copied): a loaded
// wash brush (capacity >= 50, dipped at >= 0.3) lays soft round splats every max(0.38 r, 1.5) cells instead of hairs.
// Each cell gets water by smoothstep(r, 0.25 r) of its distance, at the brush's concentration.
// `water` scales each splat's water (1: the film a hair aims for at the middle of a sweep).
let WASH_SPLAT = false, SPLAT_WATER = 1;
export const setWashSplat = (on, { water = 1 } = {}) => { WASH_SPLAT = !!on; SPLAT_WATER = water; };
export const splatWater = () => SPLAT_WATER;
const splats = brush => brush.model !== 'section' && WASH_SPLAT && brush.capacity >= 50 && (brush.load ?? 0) >= 0.3;
const sstep = (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
// the brush as one reservoir: water, the paint's concentration, and the water it would hold dipped at 1
function reservoir(brush, K) {
  let W = brush.resW, len = 0; const P = new Float64Array(K);
  for (let k = 0; k < K; k++) P[k] = brush.resP?.[k] ?? 0;
  for (const hr of brush.hairs) { W += hr.water; len += hr.len; if (hr.pig) for (let k = 0; k < K; k++) P[k] += hr.pig[k]; }
  const conc = Float64Array.from(P, v => (W > 0 ? v / W : 0));
  return { W, conc, cap: brush.capacity * (len + brush.hairs.length * brush.belly) };
}
// what the brush keeps after giving water: every hair and the belly by the same share
function drain(brush, f) {
  if (f === 1) return;
  for (const hr of brush.hairs) { hr.water *= f; if (hr.pig) for (let k = 0; k < hr.pig.length; k++) hr.pig[k] *= f; }
  brush.resW *= f; if (brush.resP) for (let k = 0; k < brush.resP.length; k++) brush.resP[k] *= f;
}
// The splats of a path, with the flows `between` asks for after each (walked as strokeImpl walks: a step every `spacing`)
function splatWalk(brush, path, spacing, between, onSplat, onFlow) {
  let t = brush.carry, k = 1, steps = 0, lx = NaN, ly = NaN, lsp = 0;
  const put = (x, y, r, p) => { const sp = Math.max(0.38 * r, 1.5); if (lx === lx && Math.hypot(x - lx, y - ly) < Math.max(sp, lsp)) return; onSplat(x, y, r, p, sp); lx = x; ly = y; lsp = sp; };
  let lastQ = null;
  while (k < path.length) {
    const a = path[k - 1], b = path[k], seg = Math.hypot(b.x - a.x, b.y - a.y) || 1e-6;
    if (t > seg) { t -= seg; k++; continue; }
    const u = t / seg, q = { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u, p: (a.p ?? 1) + ((b.p ?? 1) - (a.p ?? 1)) * u };
    const radius = a.r === undefined ? brush.radius : a.r + ((b.r ?? a.r) - a.r) * u;
    const half = brush.flat ? radius * (0.9 + 0.1 * q.p) * Math.sqrt(Math.min(1, q.p / 0.5)) : radius * (0.25 + 0.75 * q.p);
    put(q.x, q.y, half + 0.5, q.p); lastQ = { x: q.x, y: q.y, r: half + 0.5, p: q.p };
    steps++; if (between) { onFlow(); between(steps); }
    t += spacing; brush.travel += spacing;
  }
  const e = path[path.length - 1];
  if (lastQ && path.length > 1) put(e.x, e.y, lastQ.r, lastQ.p);
  brush.carry = t;
  return steps;
}
// One splat on a CPU sheet; returns the water given. `c` is one splat's share of a touch: a cell on the stroke's
// line sits under about 1.25 r / spacing splats.
function splatCpu(sheet, x, y, r, want, c, brush, p, conc, pig) {
  const { w, h } = sheet, clip = sheet.clip ?? null, K = sheet.K;
  const x0 = Math.max(0, Math.floor(x - r)), x1 = Math.min(w - 1, Math.ceil(x + r)), y0 = Math.max(0, Math.floor(y - r)), y1 = Math.min(h - 1, Math.ceil(y + r));
  let used = 0;
  for (let yy = y0; yy <= y1; yy++) for (let xx = x0; xx <= x1; xx++) {
    const i = yy * w + xx; if (clip && !clip[i]) continue;
    const fall = sstep(r, 0.25 * r, Math.hypot(xx + 0.5 - x, yy + 0.5 - y)); if (fall <= 0) continue;
    // wetMix trades paint with a wet film; the brush's own concentration is held, as its belly dwarfs one stroke
    if (brush.wetMix && sheet.W[i] > 0.03) {
      const water = sheet.W[i], ex = water * brush.wetMix * fall * c;
      for (let k = 0; k < K; k++) sheet.G[k][i] = Math.max(0, sheet.G[k][i] + ex * (conc[k] - sheet.G[k][i] / water));
    }
    // the paint smeared off the hairs, and the free liquid a loaded brush lets go (it stands: sheet.mjs soak)
    const Wi = sheet.W[i], free = fall * c * brush.give * Math.max(0, want - Wi), give = fall * c * brush.film * (0.7 + 0.3 * p) * (1 - Math.min(1, Wi / 0.2)) + free;
    if (give <= 0) continue;
    for (let k = 0; k < K; k++) pig[k] = conc[k] * give;
    soak(sheet, i, give, pig, free); used += give;
  }
  return used;
}
// the water a hair aims for here (strokeImpl's `want`), from the brush's free liquid
const splatWant = (brush, Wb, cap, p) => {
  const sat = cap > 0 ? Wb / cap : 0, freeL = Math.max(0, (sat - brush.free) / (1 - brush.free));
  return brush.wetness * freeL;
};
function splatStroke(brush, sheet, path, { spacing = 0.7, between, lift = true, upright = false } = {}) {
  const link = sheet._gpu, prior = brush._pend;
  if (prior && !(link?.resident && prior.splat && prior.link === link && !link.paused && path.length)) prior.link.settleBrush(brush);
  if (link && !link.paused && path.length) return splatStrokeGpu(brush, sheet, path, { spacing, between, lift, upright });
  const rec = tapeStroke(brush, sheet, path, { spacing, lift, upright, splat: true });
  land(brush, path); path = varyPath(brush, path, sheet.paper, lift);
  if (rec) collectFlows(rec, () => steps);
  const K = sheet.K, R = reservoir(brush, K), pig = new Float64Array(K), W0 = R.W;
  let Wb = R.W, steps = 0;
  const pending = [];
  splatWalk(brush, path, spacing, between ? s => { steps = s; between(s); } : null, (x, y, r, p, sp) => {
    if (Wb <= 0) return;
    Wb = Math.max(0, Wb - splatCpu(sheet, x, y, r, splatWant(brush, Wb, R.cap, p), SPLAT_WATER * sp / (1.25 * r), brush, p, R.conc, pig));
  }, () => {});
  if (rec) collectFlows(null, null);
  drain(brush, W0 > 0 ? Wb / W0 : 1);
  if (lift) { brush.carry = 0; nextStroke(brush); } else brush._onPaper = true;
  return Wb;
}
// GPU splats: planned here, laid by stepfull.wgsl splat_run.
function splatStrokeGpu(brush, sheet, path, { spacing, between, lift, upright }) {
  const link = sheet._gpu, rec = tapeStroke(brush, sheet, path, { spacing, lift, upright, splat: true });
  land(brush, path); path = varyPath(brush, path, sheet.paper, lift);
  let steps = 0;
  if (rec) collectFlows(rec, () => steps);
  const K = sheet.K, R = reservoir(brush, K), recs = [];
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, flowsBefore = 0;
  const plan = { flows: () => { if (recs.length) recs[recs.length - 1][5]++; else flowsBefore++; } };
  link.splatPlanning = plan;
  splatWalk(brush, path, spacing, between ? s => { steps = s; link.planning = plan; try { between(s); } finally { link.planning = null; } } : null, (x, y, r, p, sp) => {
    recs.push([x, y, r, p, sp, 0]);
    x0 = Math.min(x0, Math.floor(x - r)); x1 = Math.max(x1, Math.ceil(x + r)); y0 = Math.min(y0, Math.floor(y - r)); y1 = Math.max(y1, Math.ceil(y + r));
  }, () => {});
  link.splatPlanning = null;
  if (rec) collectFlows(null, null);
  link.postSplats(sheet, brush, { recs, flowsBefore, rect: [x0, y0, x1, y1], conc: R.conc, W: R.W, cap: R.cap, scale: SPLAT_WATER });
  if (lift) { brush.carry = 0; nextStroke(brush); } else brush._onPaper = true;
  return undefined;
}

// A private snapshot of nearby GPU tiles lets a section brush widen its CPU window without another transfer.
const sectionPrefetchMargin = Math.max(0, Math.floor(Number(ENV.GPU_SECTION_PREFETCH ?? 4)) || 0);
// CPU_STROKE_TRACE=1: count why strokes stayed on the CPU copy, printed at exit
const CPU_TRACE = ENV.CPU_STROKE_TRACE === '1' ? new Map() : null;
if (CPU_TRACE) process.on('exit', () => { for (const [k, n] of CPU_TRACE) console.error(`CPUSTROKE ${n} ${k}`); });
export function stroke(brush, sheet, path, options = {}) {
  if (brush.model === 'section' && sheet._sectionStroke && !sheet._gpu && (!options.between || options.gpuBetween !== false)) {
    return sheet._sectionStroke(brush, path, options);
  }
  beginWetOperation(sheet);
  censusMark();
  if (brush.model !== 'tuft' && !brush.depositDepth && splats(brush)) return splatStroke(brush, sheet, path, options);
  const link = sheet._gpu;
  // A stroke goes to the GPU when its `between` only flows the sheet; gpuBetween: false keeps it on the CPU copy.
  // The link throws if a `between` reads the sheet during planning.
  const betweenOk = !options.between || options.gpuBetween === true || (options.gpuBetween !== false && link?.anyBetween);
  // The GPU contact kernel handles row and section models; tufts use CPU contact; metered row tips require GPU_RESIDENT=1.
  const planLimit=link?.strokePlanCapacity??3900000;
  const isSection = brush.model === 'section';
  const variedForFit = varyPath(brush, path, sheet.paper, options.lift);
  let fits = isSection
    ? sectionPlanFits(brush, sheet, variedForFit, options.spacing ?? 0.7, planLimit)
    : planFits(brush, variedForFit, options.spacing ?? 0.7, planLimit);
  if(!fits&&link&&!link.paused&&link.brushGpu&&betweenOk&&brush.model!=='tuft'&&!isSection&&(!brush.depositDepth||ENV.GPU_RESIDENT==='1')&&ENV.GPU_LOCAL_ROW_PLAN==='1'&&onGpu(brush,sheet)){
    const bound=localRowPlanBound(brush,sheet,path,options,planLimit);fits=bound.eligible;
    const stats=link.stats??(link.stats={});stats.localRowPlanChecks=(stats.localRowPlanChecks??0)+1;
    if(fits){stats.localRowPlanAdmitted=(stats.localRowPlanAdmitted??0)+1;stats.localRowPlanWords=(stats.localRowPlanWords??0)+bound.words;stats.localRowPlanEmptySteps=(stats.localRowPlanEmptySteps??0)+bound.emptySteps;}
  }
  const gpuOk = brush.model !== 'tuft' && (isSection || !brush.depositDepth || ENV.GPU_RESIDENT === '1') && !!link && !link.paused && path.length > 0 && link.brushGpu && betweenOk && onGpu(brush, sheet) && fits;
  const p = brush._pend;
  if (p) {
    // A pending GPU stroke: continue on the GPU when possible (_cont 2 when hairs and belly are still there, 1 for the
    // generator only), otherwise settle the brush's state back first.
    if (gpuOk && !link.check && link.resident && !p.splat && p.link === link && !!p.section === isSection) {
      brush._cont = p.hairs ? 2 : 1; brush._restore = p.state;
    } else if (gpuOk && !link.check && !p.splat && link.lastPend === p && p.link === link && !!p.section === isSection) brush._cont = p.hairs ? 2 : 1;
    else p.link.settleBrush(brush);
  }
  if (CPU_TRACE && link && !gpuOk) { const k = JSON.stringify({ tuft: brush.model === 'tuft', depth: !!brush.depositDepth, paused: !!link.paused, empty: !path.length, brushGpu: !!link.brushGpu, betweenOk, onGpu: onGpu(brush, sheet), fits, model: brush.model, pathLen: path.length > 2000 ? '>2000' : path.length > 200 ? '>200' : 'small' }); CPU_TRACE.set(k, (CPU_TRACE.get(k) ?? 0) + 1); }
  if (!link || link.paused || !path.length) return strokeImpl(brush, sheet, path, options);
  if (gpuOk) {
    const gpuFn = isSection ? sectionStrokeGpu : strokeGpu;
    if (link.check) { invalidatePaperCertificate(sheet); return checkedStroke(brush, sheet, path, options, { cpuStroke: strokeImpl, gpuStroke: gpuFn, rect: link.validRect(strokeRect(brush, sheet, path)) }); }
    return gpuFn(brush, sheet, path, options);
  }
  const transport = {
    tracked: !options.between || options.gpuBetween === true, instrument: 'brush',
    planOverflow: !!link.brushGpu && onGpu(brush, sheet) && !fits,
    periodic: options.gpuBetween === true && typeof options.between === 'function', flowEvery: options.flowEvery ?? 0,
  };
  if(brush.model==='section'&&transport.tracked){
    let mask=0;
    for(let k=0;k<sheet.K;k++)if(brush.resP?.[k]!==0||brush.hairs.some(hr=>hr.pig?.[k]!==0))mask|=1<<k;
    transport.pigmentMask=mask;
  }
  if (brush.model === 'section' && brush.radius > 0 && sectionPrefetchMargin > 0) {
    transport.prefetch = Math.ceil(brush.radius) + sectionPrefetchMargin;
  }
  link.beginStroke(sheet, strokeRect(brush, sheet, path), transport);
  try { return strokeImpl(brush, sheet, path, options); } finally { link.endStroke(sheet); }
}

// The stroke's entry on the mark tape (nothing when no tape is recording); returns the list its flows are collected into.
function tapeStroke(brush, sheet, path, { spacing, lift, upright, splat = false, speed }) {
  let rec = TAPE && brush._tapeId !== undefined && sheet._tape ? [] : null;
  // Only the painting's own sheet records; scrap test sheets do not.
  if (TAPE && brush._tapeId !== undefined && sheet._tape) TAPE.push({
    k: 's', b: brush._tapeId, ...(sheet._commandId !== undefined ? { cid: sheet._commandId } : {}), points: path.map(p=>({...p})),
    u: upright === false ? 0 : upright === true ? 1 : 2,
    // prewet strokes: sheet.wetting marks sheet.ever, which bounds where later washes creep
    ...(sheet.wetting ? { wt: 1 } : {}),
    // defaults (lift, spacing 0.7) are left off the tape
    ...(lift ? {} : { lf: 0 }),
    ...(spacing === 0.7 ? {} : { sp: spacing }),
    ...(splat ? { splat: 1 } : {}),
    // the hand's speed in mm/s, when the stroke gives one (the section brush reads it)
    ...(speed !== undefined ? { vs: speed } : {}),
    // step indices where this stroke flowed the sheet
    fl: rec,
    // points as integers: x and y in tenths of a cell, pressure in hundredths, and the point's own radius in tenths
    // when the path carries one (contained wash sweeps taper)
    d: path.some(q => q.r != null)
      ? path.map(q => [Math.round(q.x * 10), Math.round(q.y * 10), q.p == null ? -1 : Math.round(q.p * 100), q.r == null ? -1 : Math.round(q.r * 10)])
      : path.map(q => [Math.round(q.x * 10), Math.round(q.y * 10), q.p == null ? -1 : Math.round(q.p * 100)]),
  });
  return rec;
}

const unionRect = (a, b) => { const x0 = Math.min(a[0], b[0]), y0 = Math.min(a[1], b[1]); return [x0, y0, Math.max(a[0] + a[2], b[0] + b[2]) - x0, Math.max(a[1] + a[3], b[1] + b[3]) - y0]; };
function strokeContacts(sheet) {
  const state = sheet._strokeContacts ??= { stamps: new Uint32Array(sheet.n), epoch: 0 };
  state.epoch = (state.epoch + 1) >>> 0;
  if (!state.epoch) { state.stamps.fill(0); state.epoch = 1; }
  sheet._lastStrokeContacts = 0;
  return i => { if (state.stamps[i] !== state.epoch) { state.stamps[i] = state.epoch; sheet._lastStrokeContacts++; } };
}

/** The water a lifted brush's bead may leave in each wet cell under its last contact, from the cells' standing water `W`:
 *  what one more touch of the hairs that hold free liquid would lay there at the lift's pressure `p` (strokeImpl's
 *  `loose`, with `freeL` their mean free-liquid share). A depth-filling brush fills to its own depth. Shared with the
 *  GPU's stroke_end (stepfull.wgsl), which computes the same. */
function beadRoom(brush, p, freeL, W) {
  return W.map(Wi => brush.depositDepth ? Math.max(0, brush.depositDepth * (0.7 + 0.3 * p) - Wi) : brush.give * p * Math.max(0, brush.wetness * freeL * (0.6 + 0.4 * p) - Wi));
}
// The line across a path at its first point (or its last, `atEnd`): the point and the unit direction into the path, from
// the first point at least half a cell away. Null for a path that never leaves its point (a dab).
function endLine(path, atEnd) {
  const n = path.length, a = path[atEnd ? n - 1 : 0];
  for (let k = 1; k < n; k++) {
    const b = path[atEnd ? n - 1 - k : k], dx = b.x - a.x, dy = b.y - a.y, m = Math.hypot(dx, dy);
    if (m >= 0.5) return { x: a.x, y: a.y, tx: dx / m, ty: dy / m, atEnd };
  }
  return null;
}
function countSectionSteps(path, carry, spacing) {
  let t = carry, n = 0;
  for (let k = 1; k < path.length; k++) {
    const a = path[k - 1], b = path[k], seg = Math.hypot(b.x - a.x, b.y - a.y) || 1e-6;
    while (t <= seg) { n++; t += spacing; }
    t -= seg;
  }
  return n;
}
function setEndGuards(ends, path, brush, paper, spacing) {
  if (!ends.length) return;
  const near = 1.2 * path.reduce((m, q) => Math.max(m, q.r ?? brush.radius), 0) + 2 * edgeTooth(brush, paper) + 3;
  const totalSteps = countSectionSteps(path, brush.carry, spacing);
  const guardSteps = Math.ceil(near / spacing);
  for (const e of ends) {
    e.r2 = near * near;
    if (e.atEnd) { e.s0 = Math.max(0, totalSteps - 1 - guardSteps); e.s1 = Math.max(0, totalSteps - 1); }
    else { e.s0 = 0; e.s1 = Math.max(0, totalSteps - 1); }
  }
}
// Latch the landing endLine off as soon as either the towed tuft has fully cleared the landing line
// or the stroke reverses onto a return lane (so short-lane zigzags never self-clip while straight starts never leak a nub).
function startGuardCleared(e, pts, S, rad, margin, tx, ty, hold, steps) {
  if (steps >= 1 && tx * e.tx + ty * e.ty < -0.25) return true;
  if (hold) return false;
  for (let j = 0; j < S; j++) {
    if ((pts[2 * j] - e.x) * e.tx + (pts[2 * j + 1] - e.y) * e.ty <= rad[j] + margin) return false;
  }
  return true;
}
// The section brush's stroke (tuft-section.mjs): a towed tuft on the CPU, one film law between it and the paper.
// `speed` (mm/s) sets how long each cell is in contact; a point's own `v` overrides it.
function sectionStroke(brush, sheet, path, { spacing = 0.7, between, lift = true, upright = false, speed, candidateMask = null, candidateMark = null, flowEvery = 0 } = {}) {
  const countContact = candidateMask ? null : strokeContacts(sheet);
  const rec = candidateMask ? null : tapeStroke(brush, sheet, path, { spacing, lift, upright, speed });
  land(brush, path); path = varyPath(brush, path, sheet.paper, lift);
  // The stroke lays inside its planned ends: nothing behind the line across it where the brush lands, nothing past the
  // one where it lifts. Only near those ends, so a ring that comes back round past its start is not cut.
  const ends = [!brush._onPaper ? endLine(path, false) : null, lift !== false ? endLine(path, true) : null].filter(Boolean);
  setEndGuards(ends, path, brush, sheet.paper, spacing);
  let startEnd = ends[0] && !ends[0].atEnd ? ends[0] : null;
  const liftEnd = ends.find(e => e.atEnd) ?? null;
  const { w, h, paper } = sheet, K = sheet.K, mmc = paper.mmPerCell > 0 ? paper.mmPerCell : REF_MM, S = TUFT.sections;
  const shape = tuftShape(brush.flat), lanes = brush.hairs.length, hairs = brush.hairs, v0 = speed ?? brush.speed ?? TUFT.speed;
  const g = mmc * mmc / kappaOf(brush, mmc), kF = feedRate(brush.feed), Hb = brush.depositDepth || TUFT.head * brush.wetness;
  // the share of a hair's load it keeps when it has nothing left to give (retention): half the legacy free threshold,
  // below which the row brush still smeared paint
  const keep = TUFT.keep * brush.free;
  // soft: the bridge's own softness, widened by the relief finer than a cell (paper.mjs subRelief), so a cell is touched
  // by the share of its area above the liquid's reach on any grid
  const [tlo, tspan] = paper.toothSpan > 0 ? [paper.toothLo, paper.toothSpan] : [0, 0], relief = paper.relief ?? 0.2, soft = Math.hypot(Math.max(0.05, brush.bridgeSoft) * relief, 2.5 * (paper.subRelief ?? 0));
  const ET = edgeTooth(brush, paper), vr = varietyOf(brush), clip = sheet.clip ?? null;
  const capB = brush._capB ?? brush.capacity * lanes * brush.belly, buf = new Float64Array(K);
  const sat = new Float64Array(lanes), hb = new Float64Array(lanes), reach = new Float64Array(lanes), capL = new Float64Array(lanes);
  for (let j = 0; j < lanes; j++) capL[j] = brush.capacity * hairs[j].len;
  let hx = 0, hy = 1;
  if (upright === 'sweep' && path.length > 1) {
    const ex = path[path.length - 1].x - path[0].x, ey = path[path.length - 1].y - path[0].y, em = Math.hypot(ex, ey);
    if (em > 1e-6) { hx = ex / em; hy = ey / em; }
  }
  // a brush that lands holds its tip where it touched until the hand has drawn the tuft out behind it (moveChain)
  if (!brush._onPaper) { brush._chain = null; brush._blade = null; brush._seg = 0; brush._hold = true; }
  let t = brush.carry, k = 1, steps = 0;
  if (rec) collectFlows(rec, () => steps);
  sheet.clock = sheet.clock ?? 0;
  sheet._contactBrush = brush;
  const rad = new Float64Array(S), geom = { pts: null, S, rad, flat: brush.flat, bx: 1, by: 0, thick: 0, onBox: null, observedMask: candidateMask };
  // A footprint outside the fresh window reads, with it, where the hand goes next (flowEvery steps, the most a stroke lays
  // before the sheet flows and the window goes stale; 256 when the stroke does not flow mid-stroke), so a stroke reads once
  // per flow epoch rather than splitting into many sequential GPU waits.
  const ahead = lookaheadCount(flowEvery) || 256;
  const laReach = brush.flat ? 1.5 : Math.max(1.8, shape.length + 0.5);
  const stripReach = brush.flat ? 1.5 : 2.1;
  const stripFirst = brush.flat ? 1.5 : 3.2;
  const laPad = Math.ceil(2 * ET + 4);
  if (sheet._cpuDemandWindow) geom.onBox = (x0, y0, x1, y1) => {
    const r = [x0, y0, x1 - x0 + 1, y1 - y0 + 1];
    if (sheet._cpuDemandWindow.covers(r)) return;
    if (sheet._cpuDemandWindow.sparse) {
      const strip = ahead ? sectionContactLookaheadStrip(brush, path, { k, t, spacing, count: ahead, w, h, reach: stripReach, firstReach: stripFirst, pad: laPad }) : [];
      strip.unshift(r);
      sheet._cpuDemandWindow.preloadRects(strip);
      return;
    }
    const la = ahead ? sectionContactLookahead(brush, path, { k, t, spacing, count: ahead, w, h, reach: laReach, pad: laPad }) : null;
    sheet._cpuDemandWindow.require(la ? unionRect(la, r) : r);
  };
  const noise1 = vr ? sectionField(1046) : null, noise2 = vr ? sectionField(1058) : null;
  let noiseInv1 = 0, noiseInv2 = 0;
  if (vr) {
    const demandBox = geom.onBox;
    geom.onBox = (x0, y0, x1, y1) => {
      demandBox?.(x0, y0, x1, y1);
      noise1.prepare(x0, y0, x1, y1, noiseInv1);
      noise2.prepare(x0, y0, x1, y1, noiseInv2);
    };
  }
  while (k < path.length) {
    const a = path[k - 1], b = path[k], seg = Math.hypot(b.x - a.x, b.y - a.y) || 1e-6;
    if (t > seg) { t -= seg; k++; continue; }
    const u = t / seg, p = (a.p ?? 1) + ((b.p ?? 1) - (a.p ?? 1)) * u, qx = a.x + (b.x - a.x) * u, qy = a.y + (b.y - a.y) * u;
    const tx = (b.x - a.x) / seg, ty = (b.y - a.y) / seg, R = a.r === undefined ? brush.radius : a.r + ((b.r ?? a.r) - a.r) * u;
    const vel = (a.v ?? v0) + ((b.v ?? a.v ?? v0) - (a.v ?? v0)) * u, dt = spacing * mmc / Math.max(1e-3, vel);
    if (p < 0.02 || !(R > 0)) { brush._chain = null; brush._seg = 0; brush._hold = true; }
    else {
      // the tuft: how much of it lies down, the towed chain, and its section widths
      const c = contactShare(shape, p), segLen = c * shape.length * R / (S - 1);
      const tipX = brush._chain?.[2 * S - 2], tipY = brush._chain?.[2 * S - 1];
      brush._chain = moveChain(brush._chain, S, qx, qy, segLen, brush._seg ?? 0, -tx, -ty, brush._hold); brush._seg = segLen;
      // the tip is held until the tow first pulls it off the point where it landed
      if (brush._hold && tipX !== undefined && (brush._chain[2 * S - 2] !== tipX || brush._chain[2 * S - 1] !== tipY)) brush._hold = false;
      geom.pts = brush._chain;
      if (brush.flat) {
        const a0 = R * (0.9 + 0.1 * p) * Math.sqrt(Math.min(1, p / 0.05)); // a flat lands and lifts on its whole edge; the corners leave only at the last
        rad.fill(a0); geom.thick = Math.max(0.5, shape.thick * R);
        // the blade, held at bladeAngle to the heading (the path's, or the fixed one upright), turns after the path; a point's
        // own `blade` (degrees, the same measure) overrides it there, eased between points: the wrist twisting the flat
        const bladeDeg = a.blade === undefined ? brush.bladeAngle : a.blade + ((b.blade ?? a.blade) - a.blade) * u;
        const [fx, fy] = upright ? [hx, hy] : [tx, ty], ang = bladeDeg * Math.PI / 180;
        let gx = fx * Math.cos(ang) - fy * Math.sin(ang), gy = fx * Math.sin(ang) + fy * Math.cos(ang);
        const bl = brush._blade;
        if (bl && gx * bl[0] + gy * bl[1] < 0) { gx = -gx; gy = -gy; }
        if (!bl || upright) brush._blade = [gx, gy];
        else { const e = 1 - Math.exp(-spacing / Math.max(spacing, R)); let nx = bl[0] + (gx - bl[0]) * e, ny = bl[1] + (gy - bl[1]) * e; const m = Math.hypot(nx, ny) || 1; brush._blade = [nx / m, ny / m]; }
        [geom.bx, geom.by] = brush._blade;
      } else {
        // a round that has just landed lies on the paper only as far as the hand has drawn it out from its tip: the part of
        // its profile in contact is that length, so it lands on its point and opens to its belly as the hand moves off
        let cr = c;
        if (brush._hold) { let lying = 0; for (let j = 1; j < S; j++) lying += brush._chain[2 * S + j - 1]; cr = Math.min(c, lying / Math.max(1e-9, shape.length * R)); }
        for (let j = 0; j < S; j++) rad[j] = R * roundProfile(1 - cr + cr * j / (S - 1), shape.belly) * (1 + 0.15 * Math.max(0, p - 1));
      }
      if (!candidateMask) {
        // the belly feeds the lanes by capillary flow, both ways, towards one saturation
        const ef = 1 - Math.exp(-kF * dt);
        for (let j = 0; j < lanes; j++) {
          const hr = hairs[j], sB = capB > 0 ? brush.resW / capB : 0, sL = hr.water / (capL[j] || 1);
          const q = ef * (sB - sL) * capL[j] * capB / (capL[j] + capB || 1);
          if (q > 0) feedHair(brush, brush.resP, hr, Math.min(q, brush.resW));
          else if (q < 0 && hr.water > 0) { const f = Math.min(1, -q / hr.water); for (let kk = 0; kk < K; kk++) { const m = hr.pig[kk] * f; hr.pig[kk] -= m; brush.resP[kk] += m; } brush.resW += hr.water * f; hr.water -= hr.water * f; }
          sat[j] = hr.water / (capL[j] || 1); hb[j] = headOf(sat[j], keep, Hb);
          const cl = brush.clumps[hr.clump], wander = cl && brush.streak ? 1 + brush.streak * (2 * along1(hr.clump + cl.lift * 7, brush.travel * mmc / (brush.streakLength * REF_MM)) - 1) : 1;
          reach[j] = toothReach(sat[j], p, brush.bridge, wander) * relief;
        }
      }
      const ka = TUFT.rate * brush.give / 0.9, half = brush.flat ? rad[0] : R, band = vr ? 0.1 * half + 2 * ET + 1 : 2 * ET + 1;
      const l1 = Math.max(3, 0.8 * half), l2 = Math.max(8, 3 * half), invL1 = 1 / l1, invL2 = 1 / l2, invSoft = 1 / soft;
      noiseInv1 = invL1; noiseInv2 = invL2;
      const kadt = -ka * dt, flatAa = brush.flat ? 1 - Math.exp(kadt * (0.35 + 0.65 * Math.min(1, p))) : 0;
      if (startEnd && startGuardCleared(startEnd, brush._chain, S, rad, band + 0.5, tx, ty, brush._hold, steps)) startEnd = null;
      const e0 = startEnd;
      const e1 = liftEnd && steps >= liftEnd.s0 && steps <= liftEnd.s1 ? liftEnd : null;
      const nEnds = e0 || e1 ? 1 : 0;
      const pHeight = paper.height, pTooth = paper.tooth, sheetW = sheet.W, lanesM1 = lanes - 1, halfVr = half * vr;
      footprint(geom, w, h, band, (i, d, across, x, y) => {
        if (candidateMask && candidateMask[i]) return;
        if (d > band + 0.5) return;
        // the wet edge breathes at two scales, as fields over the paper, and follows the tooth
        if (d > -band - 0.5) {
          if (vr) d -= halfVr * (0.05 * (2 * noise1.at(x * invL1, y * invL1) - 1) + 0.05 * (2 * noise2.at(x * invL2, y * invL2) - 1));
          if (ET) { const hNorm = (pHeight[i] - 0.54) / 0.16; d -= ET * (hNorm < -2 ? -2 : hNorm > 2 ? 2 : hNorm); }
        }
        let cov = 0.5 - d; if (cov > 1) cov = 1;
        if (nEnds) {
          const px = x + 0.5, py = y + 0.5;
          if (e0) { const ex = px - e0.x, ey = py - e0.y; if (ex * ex + ey * ey <= e0.r2) { const c0 = 0.5 + ex * e0.tx + ey * e0.ty; if (c0 < cov) cov = c0; } }
          if (e1) { const ex = px - e1.x, ey = py - e1.y; if (ex * ex + ey * ey <= e1.r2) { const c1 = 0.5 + ex * e1.tx + ey * e1.ty; if (c1 < cov) cov = c1; } }
        }
        if (cov <= 0) return;
        if (clip && !clip[i]) return;
        if (candidateMask) { if (candidateMark) candidateMark(i); else candidateMask[i] = 1; return; }
        let j = Math.round((across + 1) * 0.5 * lanesM1); if (j < 0) j = 0; else if (j > lanesM1) j = lanesM1;
        const hr = hairs[j];
        // A free film on the paper can meet the tuft above a hollow that its bristles cannot reach. The first
        // poreFilm is held in the tooth; only the liquid standing above it bridges the gap (mm to height units).
        const wi = sheetW[i], filmReach = wi > TUFT.poreFilm ? (wi - TUFT.poreFilm) / SURFACE_MM : 0;
        const rel = tspan ? pHeight[i] - (tlo + tspan * pTooth[i]) : 0, tooth = smooth((rel + reach[j] + filmReach) * invSoft + 0.5);
        const contact = cov * tooth; if (contact <= 0) return;
        // a round presses hardest along its spine, a flat evenly along its blade
        let aa;
        if (brush.flat) aa = flatAa;
        else { const pl = p * (0.6 + 0.4 * (1 - across * across)); aa = 1 - Math.exp(kadt * (0.35 + 0.65 * (pl < 1 ? pl : 1))); }
        countContact(i); markCpuStrokeCell(sheet, i);
        exchangeCell(sheet, i, hr, capL[j], keep * capL[j], aa, contact, hb[j], g, buf);
        // the lane's head follows what it gave or took
        sat[j] = hr.water / (capL[j] || 1); hb[j] = headOf(sat[j], keep, Hb);
      }, band + 0.5);
    }
    steps++; if (between) between(steps);
    t += spacing; brush.travel += spacing; sheet.clock++;
  }
  brush.carry = t;
  if (rec) collectFlows(null, null);
  if (candidateMask) return;
  if (!lift) { brush._onPaper = true; return brush.hairs.reduce((s2, hr) => s2 + hr.water, 0) + brush.resW; }
  brush.carry = 0; nextStroke(brush); brush._chain = null; brush._blade = null; brush._seg = 0;
  sheet._contactBrush = null; sheet._lastPoint = path[path.length - 1];
  return brush.hairs.reduce((s2, hr) => s2 + hr.water, 0) + brush.resW;
}
function strokeImpl(brush, sheet, path, { spacing = 0.7, between, lift = true, upright = false, flowEvery = 0, candidateMask = null, candidateMark = null } = {}) {
  if (brush.model === 'section') return sectionStroke(brush, sheet, path, arguments[3] ?? {});
  const countContact = candidateMask ? null : strokeContacts(sheet);
  const rec = candidateMask ? null : tapeStroke(brush, sheet, path, { spacing, lift, upright });
  land(brush, path); path = varyPath(brush, path, sheet.paper, lift);
  const { w, h, paper } = sheet, K = sheet.K, L = brush.stiffness, Q = candidateMask ? null : groundQuantiles(paper, L, brush.fine, brush.coarse);
  const ET = edgeTooth(brush, paper), sideX = ET ? 0.1 * varietyOf(brush) : 0, mergeM = mergeOf(brush);
  // the pigments this brush carries (the GPU's brushPigmentAt list): the ones it can take up from damp paint
  const mergeK = mergeM > 0 && !candidateMask && brush.resP ? Array.from({ length: K }, (_, k) => k).filter(k => brush.resP[k] > 0 || brush.hairs.some(hr => hr.pig && hr.pig[k] > 0)) : null;
  const belly = { get water() { return brush.resW; }, set water(v) { brush.resW = v; }, pig: brush.resP };
  const lanes = brush.hairs.length;
  // heading: the sheet's vertical, or with upright 'sweep' the run from the path's first point to its last
  let hx = 0, hy = 1;
  if (upright === 'sweep' && path.length > 1) {
    const ex = path[path.length - 1].x - path[0].x, ey = path[path.length - 1].y - path[0].y, em = Math.hypot(ex, ey);
    if (em > 1e-6) { hx = ex / em; hy = ey / em; }
  }
  let t = brush.carry, k = 1, steps = 0;
  if (rec) collectFlows(rec, () => steps);
  // a cell touched in the last few steps is not touched again; a stroke that loops back still paints over itself
  if (!sheet.touched || sheet.touched.length !== w * h) sheet.touched = new Int32Array(w * h).fill(-1e9);
  const tuft = brush.model === 'tuft';
  const roundLiquid = hr => !tuft || brush.flat ? 0 : smooth((hr.water / (brush.capacity * hr.len || 1) - brush.free) / (1 - brush.free));
  const liquidShare = brush.hairs.reduce((v,hr)=>Math.max(v,roundLiquid(hr)),0);
  const maxRadius = path.reduce((v,pt)=>Math.max(v,pt.r ?? brush.radius),0);
  const stamp = sheet.touched, recent = Math.ceil((tuft ? Math.max(4,liquidShare*(2.2*maxRadius+2)) : 4) / spacing);
  if (tuft && (!sheet.contactStrength || sheet.contactStrength.length !== w*h)) sheet.contactStrength = new Float32Array(w*h);
  const strengths = sheet.contactStrength;
  // the wash edge a painter holds the bead to (sheet.mjs setClip); unset, the brush reaches wherever it touches
  const clip = sheet.clip ?? null;
  sheet.clock = sheet.clock ?? 0; // shared by every instrument on this sheet
  // recent-contact suppression lasts one uninterrupted stroke; drying does not advance this clock
  if (sheet._contactBrush !== brush) sheet.clock += recent;
  // With variety, one stroke films a cell once until the brush lifts: fibres it has just wetted wick no more film.
  if (varietyOf(brush) && (!brush._onPaper || brush._strokeT0 === undefined)) brush._strokeT0 = sheet.clock;
  const onceT0 = varietyOf(brush) && brush.model !== 'tuft' ? brush._strokeT0 : Infinity;
  sheet._contactBrush = brush;
  // a clump's wander is computed once per step, not per cell
  const hairs = brush.hairs, nClumps = brush.clumps.length, wanderOf = new Float64Array(nClumps), wanderAt = new Int32Array(nClumps).fill(-1);
  let pigBuf = new Float64Array(0), stepNo = 0;
  const offs = tuft ? new Float64Array(lanes) : null, liquidOf = new Float64Array(lanes);
  let head = brush._onPaper ? brush.heading ?? null : null;
  while (k < path.length) {
    const a = path[k - 1], b = path[k], seg = Math.hypot(b.x - a.x, b.y - a.y) || 1e-6;
    if (t > seg) { t -= seg; k++; continue; }
    const u = t / seg, q = { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u, p: (a.p ?? 1) + ((b.p ?? 1) - (a.p ?? 1)) * u };
    let tx = upright ? hx : (b.x-a.x)/seg, ty = upright ? hy : (b.y-a.y)/seg;
    // a tuft turns with its trailing tip below, which already eases the heading
    if (!upright && !tuft) { head = turnHeading(head, tx, ty, footHalf(brush, a, b, u, q.p), spacing); [tx, ty] = head; }
    let cx=q.x,cy=q.y,reachOff=0,pe=q.p;
    if (tuft) {
      const tp=brush.tip ?? (brush.tip={x:q.x,y:q.y});
      brush.bend += (q.p-brush.bend)*(1-Math.exp(-spacing/(brush.radius*(q.p>brush.bend?.9:.35))));
      pe=brush.bend;
      const lagLen=Math.max(.3,(a.r===undefined?brush.radius:a.r)*brush.lag*(.25+.75*pe)),kTip=1-Math.exp(-spacing/lagLen);
      tp.x+=(q.x-tp.x)*kTip;tp.y+=(q.y-tp.y)*kTip;
      const sx=q.x-tp.x,sy=q.y-tp.y,sm=Math.hypot(sx,sy);
      if (!upright && sm>.25) { const wgt=Math.min(1,sm/(.5*lagLen+.5));let ux=tx+(sx/sm-tx)*wgt,uy=ty+(sy/sm-ty)*wgt;const um=Math.hypot(ux,uy)||1;tx=ux/um;ty=uy/um; }
      cx=tp.x;cy=tp.y;
    }
    const nx=-ty,ny=tx;
    // a flat brush keeps its width under pressure; as it lifts, the corners leave the paper first and the end rounds off
    const radius = a.r === undefined ? brush.radius : a.r + ((b.r ?? a.r) - a.r) * u;
    let half = brush.flat ? radius * (0.9 + 0.1 * q.p) * Math.sqrt(Math.min(1, q.p / 0.5)) : radius * (0.25 + 0.75 * q.p);
    if (tuft) {
      half=brush.flat?radius*(.9+.1*pe)*Math.sqrt(Math.min(1,pe/.5))*(1+.1*pe):radius*(.2+.65*pe+.2*pe*pe);
      const reach=radius*.9*(.15+.85*pe);
      for(let j=0;j<lanes;j++){const rel=lanes>1?2*j/(lanes-1)-1:0;offs[j]=brush.flat?-radius*.35*pe*rel*rel:reach*(1-hairs[j].len);reachOff=Math.max(reachOff,Math.abs(offs[j]));}
    }
    // the outer hairs press less, so in the fringe they touch only where the paper stands high
    const [sideL, sideR] = sidesAt(brush, half, cx, cy);
    const fringe = 1 + 0.08 * half;

    // the belly feeds the bristles up to the dip's level; a dry bristle takes a little from its neighbours
    for (let j = 0; j < lanes; j++) {
      const hr = hairs[j];
      if (candidateMask) { liquidOf[j]=roundLiquid(hr); continue; }
      const target = brush.capacity * hr.len * Math.min(1, brush.load ?? 1);
      if (hr.water < target && brush.resW > 0) feedHair(brush, belly.pig, hr, Math.min(brush.resW, (target - hr.water) * brush.feed));
      if (hr.water < 0.05 * brush.capacity && brush.rnd() < 0.05) { const nb = hairs[Math.max(0, Math.min(lanes - 1, j + (brush.rnd() < 0.5 ? -1 : 1)))]; moveMass(nb, hr, nb.water * 0.2); }
      liquidOf[j]=roundLiquid(hr);
    }

    const roundReach=brush.flat?0:half*liquidShare;
    const R = Math.ceil(half * (1 + sideX) + 1 + reachOff + 2 * ET), thin = spacing * 0.5 + 1.1 + reachOff + roundReach;
    // an upright brush touches a thin strip across its heading, not its whole bounding square
    const rx = upright ? Math.abs(ty) * R + Math.abs(tx) * thin : R, ry = upright ? Math.abs(tx) * R + Math.abs(ty) * thin : R;
    // Each row is cut to the strip a step can touch, a cell wider than the exact per-cell tests below.
    const reachA = spacing * 0.5 + 0.6 + reachOff + roundReach, reachS = Math.max(sideL, sideR) + 0.5 + 2 * ET, clk = sheet.clock;
    const X0 = Math.max(0, Math.floor(cx - rx)), X1 = Math.min(w - 1, Math.ceil(cx + rx)), Y1 = Math.min(h - 1, Math.ceil(cy + ry));
    const demandY0 = Math.max(0, Math.floor(cy - ry));
    if (sheet._cpuDemandWindow && X1 >= X0 && Y1 >= demandY0)
      {
        const contact=[X0,demandY0,X1-X0+1,Y1-demandY0+1],count=tuft?0:lookaheadCount(flowEvery);
        if(!sheet._cpuDemandWindow.covers(contact)){const la=count?brushContactLookahead(brush,path,{k,t,spacing,upright,hx,hy,count,w,h}):null;
          sheet._cpuDemandWindow.require(la?unionRect(la,contact):contact);}
      }
    stepNo++;
    for (let yy = Math.max(0, Math.floor(cy - ry)); yy <= Y1; yy++) {
      const dy = yy + 0.5 - cy;
      let lo = -Infinity, hi = Infinity;
      if (Math.abs(tx) > 1e-6) { const c = dy * ty, u1 = (-reachA - c) / tx, u2 = (reachA - c) / tx; lo = Math.max(lo, Math.min(u1, u2)); hi = Math.min(hi, Math.max(u1, u2)); }
      if (Math.abs(nx) > 1e-6 && reachS === reachS) { const c = dy * ny, u1 = (-reachS - c) / nx, u2 = (reachS - c) / nx; lo = Math.max(lo, Math.min(u1, u2)); hi = Math.min(hi, Math.max(u1, u2)); }
      let xa = X0, xb = X1;
      if (lo === lo && hi === hi) {
        if (lo > -Infinity) xa = Math.max(xa, Math.floor(lo + cx - 0.5) - 1);
        if (hi < Infinity) xb = Math.min(xb, Math.ceil(hi + cx - 0.5) + 1);
      }
      for (let xx = xa; xx <= xb; xx++) {
        const dx = xx + 0.5 - cx, along = dx * tx + dy * ty, across = edgeShift(dx * nx + dy * ny, ET, paper.height[yy * w + xx]);
        const side = across < 0 ? sideL : sideR;
        if ((!tuft && Math.abs(along) > spacing * .5 + .6) || Math.abs(across) > side + .5) continue;
        if (clip && !clip[yy * w + xx]) continue;
        const recentContact=clk-stamp[yy*w+xx]<recent;
        if (recentContact && (!tuft || liquidShare<=0 || strengths[yy*w+xx]>=1)) continue;
        if (stamp[yy * w + xx] >= onceT0) continue;
        if (!tuft) stamp[yy*w+xx]=clk;
        const rel = side > 0 ? across / side : 0; // a flat brush lifted to no pressure has no width: everything is the centre lane
        const lane = Math.max(0, Math.min(lanes - 1, Math.round(((rel + 1) / 2) * (lanes - 1)))), hr = hairs[lane], outer = smooth((Math.abs(across) - (side - fringe)) / fringe);
        const laneAt=Math.max(0,Math.min(lanes-1,((rel+1)/2)*(lanes-1))),lower=Math.floor(laneAt),upper=Math.min(lanes-1,lower+1),liquid=liquidOf[lane];
        const hairOffset=tuft?offs[lane]:0,offset=tuft?hairOffset+liquid*(offs[lower]+(offs[upper]-offs[lower])*(laneAt-lower)-hairOffset):0;
        const cap=tuft?half*Math.sqrt(Math.max(0,1-Math.min(1,Math.abs(rel))**2))*liquid:0,alongLimit=spacing*.5+.6+cap;
        if (tuft && Math.abs(along-offset)>alongLimit) continue;
        if (tuft && liquidShare<=0) stamp[yy*w+xx]=clk;
        if (candidateMask) {
          if (q.p>0 && (brush.flat || q.p*(.6+.4*hr.len)>=.18+.5*(1-hr.len))) { if (candidateMark) candidateMark(yy*w+xx); else candidateMask[yy*w+xx]=1; }
          continue;
        }
        // metered tips refill from the belly's finite mass at contact
        if (brush.depositDepth && (brush.load ?? 0) >= brush.free)
          feedHair(brush, belly.pig, hr, Math.max(0, brush.capacity * hr.len - hr.water));
        if (hr.water <= 1e-6) continue;
        if (!brush.flat && q.p * (0.6 + 0.4 * hr.len) < 0.18 + 0.5 * (1 - hr.len)) continue; // only the point touches when light
        const i = yy * w + xx, sat = hr.water / (brush.capacity * hr.len || 1);

        // Coverage shrinks as the hair empties (fill^breakup); each clump's share wanders along the stroke, so gaps streak.
        const cl = hr.clump;
        if (wanderAt[cl] !== stepNo) { wanderAt[cl] = stepNo; wanderOf[cl] = 1 + brush.streak * (2 * along1(cl + brush.clumps[cl].lift * 7, brush.travel / brush.streakLength) - 1); }
        const fill = Math.min(1, sat / brush.free), wander = wanderOf[cl];
        const empty = Math.max(0, Math.min(1, Math.max(0, 1 - sat / brush.free) * wander - (0.15 * (q.p - 0.7) - 0.6 * outer) * Math.min(1, 1.5 * (1 - fill))));
        let contact = smooth(side + 0.5 - Math.abs(across));
        if (tuft && liquid>0) contact*=1-liquid+liquid*smooth(alongLimit-Math.abs(along-offset));
        if (contact <= 0) continue;
        // `bridge`: the share of the paper's relief a loaded hair's liquid reaches down into (1 every pit, 0 off).
        // Deeper pits stay paper until the wash flows in. Fuller hairs, harder pressure and a fuller clump reach further.
        if (brush.bridge > 0 && brush.bridge < 1) {
          const relief = paper.relief ?? 0.2;
          const reach = (brush.depositDepth ? brush.bridge + (1 - brush.bridge) * fill : brush.bridge) * relief * (0.45 + 0.55 * fill) * (0.55 + 0.45 * q.p)
            * (1 + brush.bridgeStreak * (wander - 1));
          // bridgeSoft: how sharply the liquid stops; narrow gives scattered dots, wide gives graded cover
          const [tlo, tspan] = toothRange(paper), bridgeContact = smooth((paper.height[i] - (tlo + tspan * paper.tooth[i]) + reach) / (brush.bridgeSoft * relief) + 0.5);
          contact *= brush.depositDepth ? fill + (1 - fill) * bridgeContact : bridgeContact;
          if (contact <= 0) continue;
        }
        if (empty > 0) {
          const cov = (1 - empty) ** brush.breakup, qi = (1 - cov) * 200, lo = Math.min(199, Math.floor(qi)), g = Q[lo] + (Q[lo + 1] - Q[lo]) * (qi - lo);
          contact *= smooth((groundAt(paper, xx, yy, tx, ty, L, brush.fine, brush.coarse) - g) / 0.03 + 0.5);
          if (contact <= 0) continue;
        }

        const fullContact=contact;
        if (tuft && liquidShare>0 && recentContact) contact=Math.max(0,contact-strengths[i]);
        if (contact<=0) continue;
        countContact(i);
        markCpuStrokeCell(sheet, i);
        // wetMix: bristles in a wet film exchange equal volumes with it, charging prewet paper without a second puddle
        if (brush.wetMix && sheet.W[i] > 0.03) {
          const water = sheet.W[i], exchange = Math.min(hr.water, water) * brush.wetMix * contact;
          for (let kk = 0; kk < K; kk++) {
            const delta = exchange * (hr.pig[kk] / hr.water - sheet.G[kk][i] / water);
            hr.pig[kk] -= delta; sheet.G[kk][i] += delta;
          }
        }
        const Wi = sheet.W[i], freeL = Math.max(0, (sat - brush.free) / (1 - brush.free));
        // a hair lets its free liquid go by contact: pressure is already in the footprint, the contact share and the
        // bridge, and counting it again here made a landing or lifting hand lay a pale band (scrap-seam.mjs)
        const want = brush.wetness * freeL;
        if (sat < brush.free && Wi > 0.05 && sheet.M[i]) { // a thirsty brush (no free liquid) drinks from wetter paper, pigment and all
          const take = Math.min((Wi - 0.05) * 0.3 * contact * (1 - fill), Wi * 0.5, brush.capacity * hr.len - hr.water); if (take <= 0) continue;
          // the hair's own paint is joined to the cell's water by the touch: it spreads over the liquid they share
          // (the cell's part of it, Wi of Wi + hair water), so a damp brush carrying paint charges a wet wash as it drinks
          const out = hr.water > 0 ? contact * Wi / (Wi + hr.water) : 0;
          const f = take / Wi; sheet.W[i] -= take; hr.water += take;
          for (let kk = 0; kk < K; kk++) { const o = hr.pig[kk] * out, g = sheet.G[kk][i] * f; hr.pig[kk] += g - o; sheet.G[kk][i] += o - g; }
          if (tuft) { stamp[i]=clk;strengths[i]=fullContact; }
          continue;
        }
        // a film of paint where it touches, plus free water towards the brush's wetness; proud fibres take more film,
        // read at the brush's grain offset
        let gi = i;
        if (brush.grainTable) {
          const [gdx, gdy] = brush.grainTable[((brush.travel / brush.grainPeriod) | 0) % brush.grainTable.length];
          gi = Math.min(paper.h - 1, Math.max(0, ((i / paper.w) | 0) + gdy)) * paper.w + Math.min(paper.w - 1, Math.max(0, (i % paper.w) + gdx));
        }
        const proud = paper.proud ? paper.proud[gi] : paper.height[gi] - paper.valley[gi];
        const grain = 0.7 + 1.2 * proud + 0.3 * paper.valley[gi];
        // the paint smeared off the hairs and the free liquid let go (it stands: sheet.mjs soak); a depth-filling brush
        // lays liquid only
        const smear = brush.depositDepth ? 0 : brush.film * grain * (0.7 + 0.3 * q.p) * (1 - Math.min(1, Wi / 0.2));
        const loose = brush.depositDepth ? Math.max(0, brush.depositDepth * (0.7 + 0.3 * q.p) - Wi) * (fill + (1 - fill) * grain) : brush.give * Math.max(0, want - Wi);
        const give = Math.min(hr.water, contact * (smear + loose)), free = smear + loose > 0 ? give * loose / (smear + loose) : 0;
        if (give <= 0) continue;
        // only the outer hairs merge, where a stroke laps over its neighbour; merging the whole body stripes overlapping lanes
        if (mergeK) mergePickup(mergeM, sheet, i, hr, give, mergeK, Math.min(1, Math.max(0, (Math.abs(across) / (side || 1) - 0.5) / 0.3)));
        const f = give / hr.water, hp = hr.pig;
        if (pigBuf.length !== hp.length) pigBuf = new Float64Array(hp.length);
        const pig = pigBuf; for (let kk = 0; kk < hp.length; kk++) pig[kk] = hp[kk] * f;
        hr.water -= give; for (let kk = 0; kk < K; kk++) hr.pig[kk] -= pig[kk];
        soak(sheet, i, give, pig, free);
        if (tuft) { stamp[i]=clk;strengths[i]=fullContact; }
      }
    }
    steps++; if (between) between(steps);
    t += spacing; brush.travel += spacing; sheet.clock++;
  }
  brush.carry = t; // how far past the last point the next touch falls
  brush.heading = lift ? null : head;
  if (rec) collectFlows(null, null);
  if (candidateMask) return;
  if (!lift) { brush._onPaper = true; return brush.hairs.reduce((s2, hr) => s2 + hr.water, 0) + brush.resW; }
  brush.carry = 0; nextStroke(brush);
  if (tuft) { brush.tip=null;brush.bend=0; }
  sheet._contactBrush = null;
  // lifting off: hairs with free liquid leave a bead at the last contact, drawn from the tips only
  const last = path[path.length - 1], r = Math.max(1.5, brush.radius * 0.35), pool = { water: 0, pig: new Array(brush.K || K).fill(0) }; // sized to the hairs' pigment count so the bead can go back to the belly
  let freeSum = 0, freeN = 0;
  for (const hr of brush.hairs) { const sat = hr.water / (brush.capacity * hr.len || 1); if (sat > brush.free) { freeSum += (sat - brush.free) / (1 - brush.free); freeN++; moveMass(hr, pool, Math.min(hr.water, 0.0015 * (brush.depositDepth || brush.capacity))); } }
  const cells = [];
  if (sheet._cpuDemandWindow) {
    const x0=Math.max(0,Math.floor(last.x-r)),x1=Math.min(w-1,Math.ceil(last.x+r));
    const y0=Math.max(0,Math.floor(last.y-r)),y1=Math.min(h-1,Math.ceil(last.y+r));
    if(x1>=x0 && y1>=y0)sheet._cpuDemandWindow.require([x0,y0,x1-x0+1,y1-y0+1]);
  }
  for (let yy = Math.floor(last.y - r); yy <= Math.ceil(last.y + r); yy++) for (let xx = Math.floor(last.x - r); xx <= Math.ceil(last.x + r); xx++) if (xx >= 0 && yy >= 0 && xx < w && yy < h && Math.hypot(xx - last.x, yy - last.y) <= r && sheet.M[yy * w + xx]) cells.push(yy * w + xx);
  // The bead joins the wet paint there as one more touch of those hairs at the lift would (beadRoom): no deeper than their
  // free liquid lays. What the paper there cannot take stays on the brush, as it does off the sheet or over dry paper.
  const room = beadRoom(brush, path[path.length - 1].p ?? 1, freeN ? freeSum / freeN : 0, cells.map(i => sheet.W[i]));
  let roomSum = 0; for (const v of room) roomSum += v;
  const lay = Math.min(pool.water, roomSum);
  if (lay > 0) {
    if (lay < pool.water) moveMass(pool, belly, pool.water - lay);
    const water = pool.water, pig = pool.pig.slice();
    for (let q = 0; q < cells.length; q++) { if (!(room[q] > 0)) continue; const i = cells[q], f = room[q] / roomSum; countContact(i); markCpuStrokeCell(sheet, i); deposit(sheet, i, water * f, pig.map(v => v * f)); }
  } else if (pool.water > 0) moveMass(pool, belly, pool.water);
  return brush.hairs.reduce((s2, hr) => s2 + hr.water, 0) + brush.resW;
}

// The section brush's GPU stroke: plans compact per-step tuft geometry on CPU (zero per-cell CPU work)
// and executes capillary feed, SDF footprint, edge breathing/tooth and per-lane exchange on Metal WebGPU.
function sectionStrokeGpu(brush, sheet, path, { spacing = 0.7, between, lift = true, upright = false, speed, _wetCells = null } = {}) {
  const link = sheet._gpu;
  const rec = tapeStroke(brush, sheet, path, { spacing, lift, upright, speed });
  land(brush, path); path = varyPath(brush, path, sheet.paper, lift);
  const ends = [!brush._onPaper ? endLine(path, false) : null, lift !== false ? endLine(path, true) : null].filter(Boolean);
  setEndGuards(ends, path, brush, sheet.paper, spacing);
  let startEnd = ends[0] && !ends[0].atEnd ? ends[0] : null, startLast = -1;
  const { w, h, paper } = sheet, K = sheet.K, mmc = paper.mmPerCell > 0 ? paper.mmPerCell : REF_MM, S = TUFT.sections;
  const shape = tuftShape(brush.flat), lanes = brush.hairs.length, nClumps = brush.clumps.length;
  const v0 = speed ?? brush.speed ?? TUFT.speed;
  const g = mmc * mmc / kappaOf(brush, mmc), kF = feedRate(brush.feed), Hb = brush.depositDepth || TUFT.head * brush.wetness;
  const keep = TUFT.keep * brush.free;
  const [tlo, tspan] = paper.toothSpan > 0 ? [paper.toothLo, paper.toothSpan] : [0, 0];
  const relief = paper.relief ?? 0.2, soft = Math.hypot(Math.max(0.05, brush.bridgeSoft) * relief, 2.5 * (paper.subRelief ?? 0));
  const ET = edgeTooth(brush, paper), vr = varietyOf(brush);
  const capB = brush._capB ?? brush.capacity * lanes * brush.belly;
  const ka = TUFT.rate * brush.give / 0.9;
  let hx = 0, hy = 1;
  if (upright === 'sweep' && path.length > 1) {
    const ex = path[path.length - 1].x - path[0].x, ey = path[path.length - 1].y - path[0].y, em = Math.hypot(ex, ey);
    if (em > 1e-6) { hx = ex / em; hy = ey / em; }
  }
  if (!brush._onPaper) { brush._chain = null; brush._blade = null; brush._seg = 0; brush._hold = true; }
  let t = brush.carry, k = 1, steps = 0;
  if (rec) collectFlows(rec, () => steps);
  sheet.clock = sheet.clock ?? 0;
  sheet._contactBrush = brush;
  const plan = link.beginSectionPlan(sheet, brush, { K, lanes, nClumps, capB, keep, Hb, g, kF, ka, relief, soft, tlo, tspan, ET, vr, ends, wetCells: _wetCells });
  const rad = new Float64Array(S);
  const travelScale = mmc / (brush.streakLength * REF_MM);
  while (k < path.length) {
    const a = path[k - 1], b = path[k], seg = Math.hypot(b.x - a.x, b.y - a.y) || 1e-6;
    if (t > seg) { t -= seg; k++; continue; }
    const u = t / seg, p = (a.p ?? 1) + ((b.p ?? 1) - (a.p ?? 1)) * u, qx = a.x + (b.x - a.x) * u, qy = a.y + (b.y - a.y) * u;
    const tx = (b.x - a.x) / seg, ty = (b.y - a.y) / seg, R = a.r === undefined ? brush.radius : a.r + ((b.r ?? a.r) - a.r) * u;
    const vel = (a.v ?? v0) + ((b.v ?? a.v ?? v0) - (a.v ?? v0)) * u, dt = spacing * mmc / Math.max(1e-3, vel);
    const o = plan.step(), F = plan.F, U = plan.U;
    F[o + 18] = p; F[o + 19] = dt; U[o + 27] = 0;
    if (p < 0.02 || !(R > 0)) {
      brush._chain = null; brush._seg = 0; brush._hold = true;
      U[o + 28] = 0xFFFFFFFF;
    } else {
      const c = contactShare(shape, p), segLen = c * shape.length * R / (S - 1);
      const tipX = brush._chain?.[2 * S - 2], tipY = brush._chain?.[2 * S - 1];
      brush._chain = moveChain(brush._chain, S, qx, qy, segLen, brush._seg ?? 0, -tx, -ty, brush._hold); brush._seg = segLen;
      if (brush._hold && tipX !== undefined && (brush._chain[2 * S - 2] !== tipX || brush._chain[2 * S - 1] !== tipY)) brush._hold = false;
      let bx = 1, by = 0, thick = 0;
      if (brush.flat) {
        const a0 = R * (0.9 + 0.1 * p) * Math.sqrt(Math.min(1, p / 0.05));
        rad.fill(a0); thick = Math.max(0.5, shape.thick * R);
        const bladeDeg = a.blade === undefined ? brush.bladeAngle : a.blade + ((b.blade ?? a.blade) - a.blade) * u;
        const [fx, fy] = upright ? [hx, hy] : [tx, ty], ang = bladeDeg * Math.PI / 180;
        let gx = fx * Math.cos(ang) - fy * Math.sin(ang), gy = fx * Math.sin(ang) + fy * Math.cos(ang);
        const bl = brush._blade;
        if (bl && gx * bl[0] + gy * bl[1] < 0) { gx = -gx; gy = -gy; }
        if (!bl || upright) brush._blade = [gx, gy];
        else { const e = 1 - Math.exp(-spacing / Math.max(spacing, R)); let nx = bl[0] + (gx - bl[0]) * e, ny = bl[1] + (gy - bl[1]) * e; const m = Math.hypot(nx, ny) || 1; brush._blade = [nx / m, ny / m]; }
        [bx, by] = brush._blade;
      } else {
        let cr = c;
        if (brush._hold) { let lying = 0; for (let j = 1; j < S; j++) lying += brush._chain[2 * S + j - 1]; cr = Math.min(c, lying / Math.max(1e-9, shape.length * R)); }
        for (let j = 0; j < S; j++) rad[j] = R * roundProfile(1 - cr + cr * j / (S - 1), shape.belly) * (1 + 0.15 * Math.max(0, p - 1));
      }
      const pts = brush._chain, half = brush.flat ? rad[0] : R, band = vr ? 0.1 * half + 2 * ET + 1 : 2 * ET + 1;
      if (startEnd) {
        if (startGuardCleared(startEnd, pts, S, rad, band + 0.5, tx, ty, brush._hold, steps)) startEnd = null;
        else startLast = steps;
      }
      const l1 = Math.max(3, 0.8 * half), l2 = Math.max(8, 3 * half);
      const edgeLim = 0.5 + 0.1 * half * vr + 2 * ET + 0.5;
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      if (brush.flat) {
        const ax = Math.abs(bx) * rad[0] + Math.abs(by) * thick + edgeLim;
        const ay = Math.abs(by) * rad[0] + Math.abs(bx) * thick + edgeLim;
        for (let j = 0; j < S; j++) {
          const px = pts[2 * j], py = pts[2 * j + 1];
          F[o + 2 * j] = px; F[o + 2 * j + 1] = py; F[o + 12 + j] = rad[j];
          if (px - ax < x0) x0 = px - ax; if (px + ax > x1) x1 = px + ax;
          if (py - ay < y0) y0 = py - ay; if (py + ay > y1) y1 = py + ay;
        }
      } else {
        for (let j = 0; j < S; j++) {
          const px = pts[2 * j], py = pts[2 * j + 1], rj = rad[j] + edgeLim;
          F[o + 2 * j] = px; F[o + 2 * j + 1] = py; F[o + 12 + j] = rad[j];
          if (px - rj < x0) x0 = px - rj; if (px + rj > x1) x1 = px + rj;
          if (py - rj < y0) y0 = py - rj; if (py + rj > y1) y1 = py + rj;
        }
      }
      F[o + 20] = half; F[o + 21] = band; F[o + 22] = l1; F[o + 23] = l2;
      F[o + 24] = bx; F[o + 25] = by; F[o + 26] = thick;
      const X0 = Math.max(0, Math.floor(x0)), X1 = Math.min(w - 1, Math.ceil(x1));
      const Y0 = Math.max(0, Math.floor(y0)), Y1 = Math.min(h - 1, Math.ceil(y1));
      if (X1 < X0 || Y1 < Y0) {
        U[o + 28] = 0xFFFFFFFE;
      } else {
        U[o + 28] = X0; U[o + 29] = Y0; U[o + 30] = X1; U[o + 31] = Y1;
        if (X0 < plan.x0) plan.x0 = X0; if (Y0 < plan.y0) plan.y0 = Y0;
        if (X1 > plan.x1) plan.x1 = X1; if (Y1 > plan.y1) plan.y1 = Y1;
      }
      const tv = brush.travel * travelScale;
      for (let ci = 0; ci < nClumps; ci++) {
        const cl = brush.clumps[ci];
        F[o + 32 + ci] = cl && brush.streak ? 1 + brush.streak * (2 * along1(ci + cl.lift * 7, tv) - 1) : 1;
      }
    }
    steps++;
    if (between) {
      if (!plan.wetRecorded && plan.x1 >= plan.x0) recordWetBox(sheet, plan.x0, plan.y0, plan.x1, plan.y1, 0);
      link.planning = plan; try { between(steps); } finally { link.planning = null; }
    }
    t += spacing; brush.travel += spacing; sheet.clock++;
  }
  brush.carry = t;
  if (ends[0] && !ends[0].atEnd) plan.F[47] = startLast;
  if (rec) collectFlows(null, null);
  if (!lift) { brush._onPaper = true; link.endSectionPlan(sheet, brush, plan, strokeRect(brush, sheet, path)); return undefined; }
  brush.carry = 0; nextStroke(brush); brush._chain = null; brush._blade = null; brush._seg = 0;
  sheet._contactBrush = null; sheet._lastPoint = path[path.length - 1];
  link.endSectionPlan(sheet, brush, plan, strokeRect(brush, sheet, path));
  return undefined;
}
function sectionPlanFits(brush, sheet, path, spacing, limit = 3900000) {
  let len = 0;
  for (let i = 1; i < path.length; i++) len += Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y);
  const s0 = 64 + (brush.hairs.length + 1) * (4 + sheet.K);
  const sp = 32 + brush.clumps.length;
  const estSteps = Math.ceil(len / Math.max(1e-6, spacing)) + path.length + 4;
  const clipWords = sheet.clip ? Math.ceil(sheet.n / 32) : 0;
  return s0 + estSteps * sp + clipWords < limit;
}
// The strokeImpl stroke with cell work on the GPU (gpu/stepfull.wgsl, stroke_run). Geometry and cell selection are
// planned here in the same double arithmetic as strokeImpl, so edge cells go the same way as on the CPU.
function strokeGpu(brush, sheet, path, { spacing = 0.7, between, lift = true, upright = false } = {}, observational = false) {
  if (brush.model === 'section') throw new Error('strokeGpu: the section brush has no GPU contact kernel until BRUSH-PHYSICS.md stage 4; its contact runs on the CPU');
  const countContact = observational ? null : strokeContacts(sheet);
  const link = sheet._gpu, rec = observational ? null : tapeStroke(brush, sheet, path, { spacing, lift, upright });
  land(brush, path); path = varyPath(brush, path, sheet.paper, lift);
  const { w, h, paper } = sheet, K = sheet.K, L = brush.stiffness, Q = observational ? null : groundQuantiles(paper, L, brush.fine, brush.coarse);
  const ET = edgeTooth(brush, paper), sideX = ET ? 0.1 * varietyOf(brush) : 0;
  const hairs = brush.hairs, lanes = hairs.length, nClumps = brush.clumps.length;
  let hx = 0, hy = 1;
  if (upright === 'sweep' && path.length > 1) {
    const ex = path[path.length - 1].x - path[0].x, ey = path[path.length - 1].y - path[0].y, em = Math.hypot(ex, ey);
    if (em > 1e-6) { hx = ex / em; hy = ey / em; }
  }
  let t = brush.carry, k = 1, steps = 0;
  if (rec) collectFlows(rec, () => steps);
  if (!sheet.touched || sheet.touched.length !== w * h) sheet.touched = new Int32Array(w * h).fill(-1e9);
  const stamp = sheet.touched, recent = Math.ceil(4 / spacing), clip = sheet.clip ?? null;
  sheet.clock = sheet.clock ?? 0;
  if (sheet._contactBrush !== brush) sheet.clock += recent;
  // With variety, one stroke films a cell once until the brush lifts: fibres it has just wetted wick no more film.
  if (varietyOf(brush) && (!brush._onPaper || brush._strokeT0 === undefined)) brush._strokeT0 = sheet.clock;
  const onceT0 = varietyOf(brush) && brush.model !== 'tuft' ? brush._strokeT0 : Infinity;
  sheet._contactBrush = brush;
  const plan = link.beginPlan(sheet, brush, { K, lanes, nClumps, Q });
  // Mask-only observation needs a cell once, regardless of subsequent stamps.
  const observedMask = observational ? sheet._observedMask : null;
  const cI = [], cL = [], cA = []; // one step's cells: index, hair, distance across the brush
  let head = brush._onPaper ? brush.heading ?? null : null;
  while (k < path.length) {
    const a = path[k - 1], b = path[k], seg = Math.hypot(b.x - a.x, b.y - a.y) || 1e-6;
    if (t > seg) { t -= seg; k++; continue; }
    const u = t / seg, q = { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u, p: (a.p ?? 1) + ((b.p ?? 1) - (a.p ?? 1)) * u };
    let tx = upright ? hx : (b.x - a.x) / seg, ty = upright ? hy : (b.y - a.y) / seg;
    if (!upright) { head = turnHeading(head, tx, ty, footHalf(brush, a, b, u, q.p), spacing); [tx, ty] = head; }
    const nx = -ty, ny = tx;
    const radius = a.r === undefined ? brush.radius : a.r + ((b.r ?? a.r) - a.r) * u;
    const half = brush.flat ? radius * (0.9 + 0.1 * q.p) * Math.sqrt(Math.min(1, q.p / 0.5)) : radius * (0.25 + 0.75 * q.p);
    const [sideL, sideR] = sidesAt(brush, half, q.x, q.y);
    const fringe = 1 + 0.08 * half;
    let o = 0, F = null, U = null;
    if (!observational) {
      let gdx = 0, gdy = 0;
      if (brush.grainTable) [gdx, gdy] = brush.grainTable[((brush.travel / brush.grainPeriod) | 0) % brush.grainTable.length];
      o = plan.step(); F = plan.F; U = plan.U;
      F[o] = q.p; F[o + 1] = fringe; F[o + 2] = sideL; F[o + 3] = sideR; U[o + 4] = gdx + 1000000; U[o + 5] = gdy + 1000000; U[o + 6] = 0;
      F[o + 9] = tx; F[o + 10] = ty;
      for (let c = 0; c < nClumps; c++) F[o + 16 + c] = 1 + brush.streak * (2 * along1(c + brush.clumps[c].lift * 7, brush.travel / brush.streakLength) - 1);
    }
    // strokeImpl's geometric tests, without reading what the cell holds
    const R = Math.ceil(half * (1 + sideX) + 1 + 2 * ET), thin = spacing * 0.5 + 1.1;
    const rx = upright ? Math.abs(ty) * R + Math.abs(tx) * thin : R, ry = upright ? Math.abs(tx) * R + Math.abs(ty) * thin : R;
    const reachA = spacing * 0.5 + 0.6, reachS = Math.max(sideL, sideR) + 0.5 + 2 * ET, clk = sheet.clock;
    const X0 = Math.max(0, Math.floor(q.x - rx)), X1 = Math.min(w - 1, Math.ceil(q.x + rx)), Y1 = Math.min(h - 1, Math.ceil(q.y + ry));
    const pHeight = paper.height, snapshot = sheet._contactSnapshot, touchEpoch = snapshot?.work.touchEpoch, snapEpoch = snapshot?.work.epoch ?? 0, snapSource = snapshot?.source, readCells = snapshot?.recordReads ? snapshot.work.readCells : null;
    let cnt = 0;
    for (let yy = Math.max(0, Math.floor(q.y - ry)); yy <= Y1; yy++) {
      const dy = yy + 0.5 - q.y, row = yy * w;
      let lo = -Infinity, hi = Infinity;
      if (Math.abs(tx) > 1e-6) { const c = dy * ty, u1 = (-reachA - c) / tx, u2 = (reachA - c) / tx; lo = Math.max(lo, Math.min(u1, u2)); hi = Math.min(hi, Math.max(u1, u2)); }
      if (Math.abs(nx) > 1e-6 && reachS === reachS) { const c = dy * ny, u1 = (-reachS - c) / nx, u2 = (reachS - c) / nx; lo = Math.max(lo, Math.min(u1, u2)); hi = Math.min(hi, Math.max(u1, u2)); }
      let xa = X0, xb = X1;
      if (lo === lo && hi === hi) {
        if (lo > -Infinity) xa = Math.max(xa, Math.floor(lo + q.x - 0.5) - 1);
        if (hi < Infinity) xb = Math.min(xb, Math.ceil(hi + q.x - 0.5) + 1);
      }
      for (let xx = xa; xx <= xb; xx++) {
        const dx = xx + 0.5 - q.x, along = dx * tx + dy * ty;
        if (Math.abs(along) > reachA) continue;
        const i = row + xx;
        if (observedMask?.[i]) continue;
        const across = edgeShift(dx * nx + dy * ny, ET, pHeight[i]);
        const side = across < 0 ? sideL : sideR;
        if (Math.abs(across) > side + 0.5) continue;
        if (clip && !clip[i]) continue;
        if (snapshot && touchEpoch[i] !== snapEpoch) {
          touchEpoch[i] = snapEpoch; stamp[i] = snapSource[i]; if (readCells) readCells.push(i);
        }
        if (clk - stamp[i] < recent || stamp[i] >= onceT0) continue;
        stamp[i] = clk;
        if (observational) { cI[cnt++] = i; continue; }
        const rel = side > 0 ? across / side : 0;
        countContact?.(i);
        cI[cnt] = i; cL[cnt] = Math.max(0, Math.min(lanes - 1, Math.round(((rel + 1) / 2) * (lanes - 1)))); cA[cnt++] = across;
      }
    }
    if (observational) plan.emit(cI, cL, cA, cnt);
    else U[o + 7] = plan.emit(cI, cL, cA, cnt);
    steps++;
    if (between) { link.planning = plan; try { between(steps); } finally { link.planning = null; } }
    t += spacing; brush.travel += spacing; sheet.clock++;
  }
  brush.carry = t; brush.heading = lift ? null : head;
  if (rec) collectFlows(null, null);
  if (observational) { sheet._lastPoint = path[path.length - 1]; if (lift) { brush.carry = 0; sheet._contactBrush = null; } return undefined; }
  // the paint left on the brush is still on the GPU, so nothing is returned
  if (!lift) { brush._onPaper = true; link.endPlan(sheet, brush, plan, null, strokeRect(brush, sheet, path)); return undefined; }
  brush.carry = 0; nextStroke(brush);
  sheet._contactBrush = null;
  // lift-off bead cells; the GPU keeps the wet ones
  const last = path[path.length - 1], r = Math.max(1.5, brush.radius * 0.35), cells = [];
  for (let yy = Math.floor(last.y - r); yy <= Math.ceil(last.y + r); yy++) for (let xx = Math.floor(last.x - r); xx <= Math.ceil(last.x + r); xx++) if (xx >= 0 && yy >= 0 && xx < w && yy < h && Math.hypot(xx - last.x, yy - last.y) <= r) cells.push(yy * w + xx);
  plan.F[36] = last.p ?? 1;   // the lift's pressure, for the bead's room (beadRoom)
  link.endPlan(sheet, brush, plan, cells, strokeRect(brush, sheet, path));
  return undefined;
}

// a brush the GPU path can take: dipped to the sheet's pigment count and within the shader's limits
function onGpu(brush, sheet) {
  const K = sheet.K, hs = brush.hairs;
  // 576 hairs: FEED_MAX in stepfull.wgsl
  return K <= 16 && hs.length > 0 && hs.length <= 576 && (hs.length + 2) * (4 + K) <= 4000 && Array.isArray(brush.resP) && brush.resP.length === K && hs.every(hr => hr.pig && hr.pig.length === K);
}
// the plan has to fit the GPU's plan buffer (4M floats)
function planFits(brush, path, spacing,limit=3900000) {
  let len = 0, rmax = brush.radius; for (let i = 1; i < path.length; i++) len += Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y);
  for (const q of path) if (q.r != null && q.r > rmax) rmax = q.r;
  // a step's record, and its cells at three words each: a strip of about three cells along the stroke over the brush's width
  const perStep = 16 + brush.clumps.length + brush.hairs.length + 1 + (brush.depositDepth ? 3 : 2) * 3.2 * (2.2 * rmax + 4);
  return (len / spacing + 2) * perStep + 400 + (brush.hairs.length + 2) * (4 + (brush.K || 16)) + 3 * (4 * rmax + 20) ** 2 < limit;
}

/** Reusable observation buffers. A result using this workspace is valid until
 * the next prediction using it. Live sheet arrays are never used as scratch. */
export class ContactWorkspace {
  prepare(n, w = 0, h = 0) {
    if (this.n !== n) {
      this.n = n;
      for (const key of ['mask', 'primaryMask', 'liftMask', 'neighbors']) this[key] = new Uint8Array(n);
      this.touched = new Int32Array(n);
      this.touchEpoch = new Uint32Array(n); this.epoch = 0;
      this.w = 0; this.h = 0; this.ny0 = 0; this.ny1 = -1;
    } else if (this.nrowLo && this.ny1 >= this.ny0) {
      const rw = this.w, rLo = this.rowLo, rHi = this.rowHi, nrLo = this.nrowLo, nrHi = this.nrowHi;
      for (let y = this.ny0; y <= this.ny1; y++) {
        const a = nrLo[y], b = nrHi[y];
        if (b >= a) {
          const i0 = y * rw + a, i1 = y * rw + b + 1;
          this.mask.fill(0, i0, i1);
          this.primaryMask.fill(0, i0, i1);
          this.liftMask.fill(0, i0, i1);
          this.neighbors.fill(0, i0, i1);
        }
        rLo[y] = rw; rHi[y] = -1; nrLo[y] = rw; nrHi[y] = -1;
      }
      this.ny0 = 0; this.ny1 = -1;
    } else if (this.hi >= this.lo) {
      for (const key of ['mask', 'primaryMask', 'liftMask', 'neighbors']) this[key].fill(0, this.lo, this.hi + 1);
      if (this.rowLo) { this.rowLo.fill(this.w); this.rowHi.fill(-1); this.nrowLo.fill(this.w); this.nrowHi.fill(-1); }
    }
    if (w > 0 && h > 0 && (this.w !== w || this.h !== h)) {
      this.w = w; this.h = h;
      this.rowLo = new Int32Array(h).fill(w);
      this.rowHi = new Int32Array(h).fill(-1);
      this.nrowLo = new Int32Array(h).fill(w);
      this.nrowHi = new Int32Array(h).fill(-1);
      this.ny0 = 0; this.ny1 = -1;
    }
    this.epoch = (this.epoch + 1) >>> 0;
    if (!this.epoch) { this.touchEpoch.fill(0); this.epoch = 1; }
    this.readCells = [];
    this.lo = n; this.hi = -1;
    return this;
  }
}

/** Read-only upper bound of the cells a stroke can touch, from the GPU planner's geometry and stamp tests, plus the
 *  unclipped lift-off disk. Neighbours are unclipped because wet paint can flow across a passage boundary. */
export function candidateContact(brush, sheet, path, { spacing = 0.7, lift = true, upright = false, neighborRadius = 0, sparseRow = false, workspace = null, includeTouched = true, clip = sheet.clip } = {}) {
  if (brush.model !== 'tuft' && !brush.depositDepth && splats(brush)) throw new Error('candidate contact does not support the active wash-splat route');
  if (!Number.isFinite(spacing) || spacing <= 0) throw new Error('candidate contact spacing must be positive');
  if (!Number.isInteger(neighborRadius) || neighborRadius < 0) throw new Error('candidate neighbor radius must be a nonnegative integer');
  if (!Array.isArray(path)) throw new Error('candidate contact path must be an array');
  for (const q of path) if (!q || !Number.isFinite(q.x) || !Number.isFinite(q.y) || (q.p !== undefined && (!Number.isFinite(q.p) || q.p < 0)) || (q.r !== undefined && (!Number.isFinite(q.r) || q.r < 0))) throw new Error('candidate contact path coordinates, pressure and radius must be finite and valid');
  if (![brush.radius, brush.splay, brush.carry, brush.travel].every(Number.isFinite) || brush.radius < 0 || brush.carry < 0) throw new Error('candidate contact instrument geometry must be finite and valid');
  for (let k = 1; k < path.length; k++) if (!Number.isFinite(Math.hypot(path[k].x - path[k - 1].x, path[k].y - path[k - 1].y))) throw new Error('candidate contact path segment must be finite');
  const tuft = brush.model === 'tuft' || brush.model === 'section', sw = sheet.w, sh = sheet.h;
  const n = sw * sh, work = workspace instanceof ContactWorkspace ? workspace.prepare(n, sw, sh) : null;
  const mask = work?.mask ?? new Uint8Array(n), copy = tuft ? { ...brush, tip:brush.tip?{...brush.tip}:null, _chain:brush._chain?.slice()??null, _blade:brush._blade?.slice()??null, hairs:brush.hairs.map(hr=>({...hr,pig:hr.pig?.slice()})), resP:brush.resP?.slice() } : { ...brush, tip:null };
  const sparse = sparseRow === true && !tuft, emitted = sparse ? [] : null;
  const rLo = work?.rowLo ?? null, rHi = work?.rowHi ?? null, nrLo = work?.nrowLo ?? null, nrHi = work?.nrowHi ?? null;
  // row-major index range of the set cells, so dense passes scan only that range
  let lo = n, hi = -1, primaryCount = 0, neighborCount = 0;
  const markPrimary = i => {
    if (!mask[i]) {
      if (sparse) emitted.push(i);
      primaryCount++;
      if (i < lo) lo = i; if (i > hi) hi = i;
      if (rLo) { const y = (i / sw) | 0, x = i - y * sw; if (x < rLo[y]) rLo[y] = x; if (x > rHi[y]) rHi[y] = x; }
      mask[i] = 1;
    }
  };
  const link = {
    beginPlan() { return { emit(indices, lanes, across, count) { for (let j = 0; j < count; j++) markPrimary(indices[j]); return 0; } }; },
    endPlan() {},
  };
  const scratch = { w: sw, h: sh, K: sheet.K, paper: sheet.paper, clip, _gpu: link, clock: sheet.clock,
    touched: sheet.touched ? (tuft ? (brush.model === 'section' && !includeTouched ? undefined : sheet.touched.slice()) : work?.touched ?? sheet.touched.slice()) : undefined,
    _observedMask: !includeTouched && !tuft ? mask : null,
    _contactSnapshot: work && !tuft && sheet.touched ? { work, source: sheet.touched, recordReads: includeTouched } : null,
    contactStrength:brush.model === 'tuft' ? sheet.contactStrength?.slice() : undefined,
    _contactBrush: sheet._contactBrush === brush ? copy : null };
  // an undipped tuft is treated as full, the widest footprint
  if (tuft && !brush.K) for (const hr of copy.hairs) hr.water=brush.capacity*hr.len;
  if (path.length > 1) {
    if (tuft) strokeImpl(copy,scratch,path,{spacing,lift,upright,candidateMask:mask,candidateMark:work ? markPrimary : null});
    else strokeGpu(copy,scratch,path,{spacing,lift,upright},true);
  }
  if (tuft && !work) { lo = 0; hi = n - 1; } // the independent prediction writes the mask directly
  const primaryMask = work?.primaryMask ?? mask.slice(), liftMask = work?.liftMask ?? new Uint8Array(n), sparseCells = sparse ? emitted.slice() : null, sparseNeighbors = sparse ? [] : null;
  if (work && hi >= lo) {
    for (let y = (lo / sw) | 0, yEnd = (hi / sw) | 0; y <= yEnd; y++) {
      const a = rLo[y], b = rHi[y];
      if (b >= a) { const i0 = y * sw + a; primaryMask.set(mask.subarray(i0, y * sw + b + 1), i0); }
    }
  }
  let liftCount=0;
  if (lift && path.length > 1) {
    const last = scratch._lastPoint ?? varyPath(brush, path, sheet.paper, lift).at(-1), r = Math.max(1.5, brush.radius * 0.35);
    for (let yy = Math.max(0, Math.floor(last.y - r)); yy <= Math.min(sh - 1, Math.ceil(last.y + r)); yy++)
      for (let xx = Math.max(0, Math.floor(last.x - r)); xx <= Math.min(sw - 1, Math.ceil(last.x + r)); xx++)
        if (Math.hypot(xx - last.x, yy - last.y) <= r) { const i=yy*sw+xx; liftMask[i]=1; liftCount++; if(sparse&&!mask[i])sparseCells.push(i); if(i<lo)lo=i; if(i>hi)hi=i; if(rLo){if(xx<rLo[yy])rLo[yy]=xx;if(xx>rHi[yy])rHi[yy]=xx;} mask[i]=1; }
  }
  const neighbors = work?.neighbors ?? new Uint8Array(n);
  let nlo = lo, nhi = hi, y0 = hi >= lo ? (lo / sw) | 0 : 0, y1 = hi >= lo ? (hi / sw) | 0 : -1, ny0 = y0, ny1 = y1;
  if (work && hi >= lo) {
    for (let y = y0; y <= y1; y++) if (rHi[y] >= rLo[y]) { nrLo[y] = rLo[y]; nrHi[y] = rHi[y]; }
  }
  if (work && neighborRadius && hi >= lo) {
    // The union of a disk halo around a horizontal run is one interval on
    // each halo row. Fill those intervals instead of visiting the disk for
    // every interior contact cell. The final scan removes the contact itself.
    const reach = [];
    for (let dy = -neighborRadius; dy <= neighborRadius; dy++) {
      let dx = neighborRadius;
      while (dx * dx + dy * dy > neighborRadius * neighborRadius) dx--;
      reach.push(dx);
    }
    for (let row = y0; row <= y1; row++) {
      if (rHi[row] < rLo[row]) continue;
      const rowBase = row * sw, end = rowBase + rHi[row] + 1;
      for (let i = rowBase + rLo[row]; i < end;) {
        if (!mask[i]) { i++; continue; }
        const start = i;
        while (i < end && mask[i]) i++;
        const xa = start - rowBase, xb = i - rowBase;
        for (let dy = -neighborRadius; dy <= neighborRadius; dy++) {
          const yy = row + dy;
          if (yy < 0 || yy >= sh) continue;
          const dx = reach[dy + neighborRadius], ax = Math.max(0, xa - dx), bx = Math.min(sw, xb + dx), a = yy * sw + ax, b = yy * sw + bx;
          neighbors.fill(1, a, b);
          if (ax < nrLo[yy]) nrLo[yy] = ax;
          if (bx - 1 > nrHi[yy]) nrHi[yy] = bx - 1;
          if (yy < ny0) ny0 = yy;
          if (yy > ny1) ny1 = yy;
          if (a < nlo) nlo = a;
          if (b - 1 > nhi) nhi = b - 1;
        }
      }
    }
    for (let y = ny0; y <= ny1; y++) {
      const a = nrLo[y], b = nrHi[y]; if (b < a) continue;
      for (let i = y * sw + a, end = y * sw + b; i <= end; i++) {
        if (mask[i]) neighbors[i] = 0;
        else if (neighbors[i]) { neighborCount++; if (sparse) sparseNeighbors.push(i); }
      }
    }
  } else if (neighborRadius) for (let k=sparse?0:Math.max(0,lo), count=sparse?sparseCells.length:hi+1; k<count; k++) { const i=sparse?sparseCells[k]:k; if (!mask[i]) continue;
    const x = i % sw, y = Math.floor(i / sw);
    for (let dy = -neighborRadius; dy <= neighborRadius; dy++) for (let dx = -neighborRadius; dx <= neighborRadius; dx++) {
      if (dx * dx + dy * dy > neighborRadius * neighborRadius) continue;
      const xx = x + dx, yy = y + dy;
      if (xx < 0 || yy < 0 || xx >= sw || yy >= sh) continue;
      const j = yy * sw + xx;
      if (!mask[j]) { if(!neighbors[j]){if(sparse)sparseNeighbors.push(j);neighborCount++;if(j<nlo)nlo=j;if(j>nhi)nhi=j;} neighbors[j]=1; }
    }
  }
  const indices = [], neighborIndices = [];
  if(sparse) { sparseCells.sort((a,b)=>a-b); sparseNeighbors.sort((a,b)=>a-b); for(const i of sparseCells)indices.push(i); for(const i of sparseNeighbors)neighborIndices.push(i); }
  else if (work && hi >= lo) {
    for (let y = ny0; y <= ny1; y++) {
      const a = nrLo[y], b = nrHi[y]; if (b < a) continue;
      for (let i = y * sw + a, end = y * sw + b; i <= end; i++) { if (mask[i]) indices.push(i); else if (neighbors[i]) neighborIndices.push(i); }
    }
  }
  else for (let i = Math.max(0, Math.min(lo, nlo)), end = Math.min(n - 1, Math.max(hi, nhi)); i <= end; i++) { if (mask[i]) indices.push(i); if (neighbors[i]) neighborIndices.push(i); }
  if (work) { work.lo = Math.min(lo, nlo); work.hi = Math.max(hi, nhi); work.ny0 = hi >= lo ? ny0 : 0; work.ny1 = hi >= lo ? ny1 : -1; }
  // Production admission needs masks, not the full continuation stamp plane.
  // Preserve the public snapshot when requested without ever copying the source
  // into the workspace on the hot prediction path.
  let touched;
  if (includeTouched) {
    touched = scratch.touched;
    if (scratch._contactSnapshot) {
      touched = sheet.touched.slice();
      for (const i of work.readCells) touched[i] = work.touched[i];
    }
  }
  // a stable identity for the contract and instrument, not a source hash
  const source = 'brush-primary-contact-v1:' + JSON.stringify({ model:brush.model??'row', lag:brush.lag??.6, flat: !!brush.flat, radius: brush.radius, splay: brush.splay, spacing, upright, lift, neighborRadius, ...(varietyOf(brush) ? { variety: varietyOf(brush) } : {}) });
  return { kind: 'instrument-candidate-contact', source, cells: indices, mask, primaryMask, liftMask, neighbors, neighborIndices,
    contact: { kind: 'instrument-candidate-contact', source, cells: indices },
    cellCount: indices.length, primaryCellCount: sparse ? emitted.length : tuft && !work ? primaryMask.reduce((sum, value) => sum + value, 0) : primaryCount, liftCellCount: liftCount, neighborCells: sparse ? sparseNeighbors.length : neighborCount,
    continuation: { carry: copy.carry, travel: copy.travel, clock: scratch.clock, touched } };
}
