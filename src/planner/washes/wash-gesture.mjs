// Unified Wash Gesture Planner: couples brush selection, flow-following paths,
// real loaded-tuft contact spacing, local held-edge & reserve handling, and
// whole-passage coverage acceptance on one native contact model.
// No subject names, no clipped pigment, no random jitter, no pixel-dab repairs.
import { createBrush, dip, candidateContact, ContactWorkspace } from '../../physics/brush.mjs';
import { roundHalfWidth } from '../../physics/round-width.mjs';
import { cellsBend } from './wash-form.mjs';
import { spineFill } from './sweep-fill.mjs';
import { traceOutlines } from './outline.mjs';
import { shapeGeometry, markFor } from './marks-index.mjs';
import { executableStroke, hasDepositedContact, strokeContactCells } from './wash-coverage.mjs';

const FATTEST = 1.3;
const MOST_LANES = 4;
const LONG_RATIO = 1.5;
const EDGE_COHERENT = 0.35;
const MAX_LANES_PER_STROKE = 2;
const RESIDUAL_ROUNDS = 2;
const MAX_RESIDUAL_COMPONENTS = 24;
/** Bare paper inside a wash that shows at arm's length: this large, and this wide across. A painter touches it in while
 *  the wash is wet; anything smaller or thinner is the broken edge of a brush, and stays. */
const SEEN_GAP_MM2 = 1.5;
const SEEN_GAP_WIDE_MM = 0.8;
const GAP_ROUNDS = 2;
// the edge stroke: how hard it is pressed, the bare share under it that calls for one, the turn (cosine) that ends it, the
// least new ground it is laid for, and the narrowest brush that lays one
const CUT_PRESS = 0.8, CUT_BARE = 0.08, CUT_TURN = 0.35, CUT_GAIN_MM2 = 6, CUT_LEAST_MM = 4;

// --- 1. Calibrated real contact width table (cached per mm & finalWidth) -----

const GAUGE_CACHE = new Map();
const GAUGE_PRESSURES = [0.06, 0.12, 0.2, 0.3, 0.4, 0.55, 0.7, 0.85, 1.0];

function measureBrushRow(diameterMm, mm, finalWidth) {
  const r = diameterMm / 2, radius = r / mm;
  const pad = Math.ceil(radius * 2.5) + 6;
  const lenCells = Math.max(16, Math.ceil((diameterMm * 2.5 + 8) / mm));
  const gw = lenCells + 2 * pad, gh = 2 * pad + 1;
  const sheet = { w: gw, h: gh, K: 1, paper: { mmPerCell: mm } };
  const workspace = new ContactWorkspace();
  const spacing = 0.7 * Math.max(1, finalWidth / 540);
  const widths = [];
  for (const p of GAUGE_PRESSURES) {
    const b = createBrush({
      model: 'section', radius, flat: false, bladeAngle: 90, variety: 0, seed: 31,
      capacity: 100, belly: 12, feed: 0.4, give: 0.9, free: 0.4, film: 0.25, stiffness: 8,
    });
    dip(b, { water: 0.76, conc: [1] });
    const y = pad + 0.5;
    const path = [
      { x: pad, y, r: radius, p },
      { x: pad + lenCells, y, r: radius, p },
    ];
    const c = candidateContact(b, sheet, path, { workspace, includeTouched: false, upright: false, spacing });
    const xA = Math.floor(pad + lenCells * 0.35), xB = Math.ceil(pad + lenCells * 0.75);
    let yMin = gh, yMax = -1;
    for (const q of c.cells) {
      if (!c.primaryMask[q]) continue;
      const cx = q % gw, cy = (q / gw) | 0;
      if (cx >= xA && cx <= xB) {
        if (cy < yMin) yMin = cy;
        if (cy > yMax) yMax = cy;
      }
    }
    const measured = yMax >= yMin ? (yMax - yMin + 1) * mm : 2 * roundHalfWidth(r, p);
    widths.push(measured);
  }
  for (let i = 1; i < widths.length; i++) if (widths[i] < widths[i - 1]) widths[i] = widths[i - 1];
  return widths;
}

function contactGauge(mm, finalWidth) {
  const key = `${mm.toFixed(4)}:${finalWidth}`;
  let cache = GAUGE_CACHE.get(key);
  if (!cache) { cache = new Map(); GAUGE_CACHE.set(key, cache); }
  const rowFor = diameterMm => {
    const dk = +diameterMm.toFixed(3);
    let row = cache.get(dk);
    if (!row) { row = measureBrushRow(diameterMm, mm, finalWidth); cache.set(dk, row); }
    return row;
  };
  const halfWidth = (diameterMm, p) => {
    const row = rowFor(diameterMm);
    const clamped = Math.max(GAUGE_PRESSURES[0], Math.min(1, p));
    for (let i = 1; i < GAUGE_PRESSURES.length; i++) {
      if (clamped <= GAUGE_PRESSURES[i]) {
        const t = (clamped - GAUGE_PRESSURES[i - 1]) / (GAUGE_PRESSURES[i] - GAUGE_PRESSURES[i - 1]);
        return 0.5 * (row[i - 1] + (row[i] - row[i - 1]) * t);
      }
    }
    return 0.5 * row[row.length - 1];
  };
  const pressureForHalf = (diameterMm, targetHalfMm) => {
    const row = rowFor(diameterMm);
    const targetW = Math.max(0, 2 * targetHalfMm);
    if (targetW <= row[0]) return GAUGE_PRESSURES[0];
    if (targetW >= row[row.length - 1]) return 1;
    for (let i = 1; i < row.length; i++) {
      if (targetW <= row[i]) {
        const span = row[i] - row[i - 1];
        const t = span > 1e-6 ? (targetW - row[i - 1]) / span : 0;
        return GAUGE_PRESSURES[i - 1] + (GAUGE_PRESSURES[i] - GAUGE_PRESSURES[i - 1]) * t;
      }
    }
    return 1;
  };
  const minHalf = diameterMm => 0.5 * rowFor(diameterMm)[0];
  const maxHalf = diameterMm => 0.5 * rowFor(diameterMm)[rowFor(diameterMm).length - 1];
  return { halfWidth, pressureForHalf, minHalf, maxHalf };
}

// --- 2. World-exact cropped held-contact field (zero crop-translation drift) -

const project = (x, y, a, b) => {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy || 1)));
  return [a[0] + t * dx, a[1] + t * dy];
};

function croppedWorldField(loops, w, h, mm, edges, x0, y0, lw, lh) {
  const segments = loops.flatMap(l => l.points.map((a, i) => [a, l.points[(i + 1) % l.points.length], !l.soft?.[i]]));
  const cache = new Map(), bins = new Map(), bBins = new Map(), pitch = 4;
  const key = (x, y) => `${x},${y}`;
  for (const [i, [a, b]] of segments.entries()) {
    for (let y = Math.floor(Math.min(a[1], b[1]) / pitch); y <= Math.floor(Math.max(a[1], b[1]) / pitch); y++) {
      for (let x = Math.floor(Math.min(a[0], b[0]) / pitch); x <= Math.floor(Math.max(a[0], b[0]) / pitch); x++) {
        const k = key(x, y);
        if (!bins.has(k)) bins.set(k, []);
        bins.get(k).push(i);
      }
    }
  }
  const boundary = [];
  for (const b of edges?.boundaries ?? []) {
    for (const q of b.cells) {
      const px = (q % w + 0.5) * mm, py = (Math.floor(q / w) + 0.5) * mm;
      const entry = [px, py, b.kind === 'held', boundary.length];
      boundary.push(entry);
      const bk = key(Math.floor(px / pitch), Math.floor(py / pitch));
      if (!bBins.has(bk)) bBins.set(bk, []);
      bBins.get(bk).push(entry);
    }
  }
  // Exact world-coordinate scan conversion (bit-identical to full-sheet heldContactField)
  const inside = new Uint8Array(lw * lh);
  for (let ly = 0; ly < lh; ly++) {
    const wy = y0 + ly, Y = (wy + 0.5) * mm, xs = [];
    for (const [a, b] of segments) {
      if ((a[1] > Y) !== (b[1] > Y)) xs.push(a[0] + (Y - a[1]) * (b[0] - a[0]) / (b[1] - a[1]));
    }
    xs.sort((a, b) => a - b);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const wxA = Math.max(x0, Math.ceil(xs[i] / mm - 0.5));
      const wxB = Math.min(x0 + lw, Math.ceil(xs[i + 1] / mm - 0.5));
      for (let wx = wxA; wx < wxB; wx++) inside[ly * lw + (wx - x0)] = 1;
    }
  }
  const ox = x0 * mm, oy = y0 * mm;
  const nearestWorld = (wx, wy) => {
    const gx = Math.floor(wx / pitch), gy = Math.floor(wy / pitch);
    let best = null, d = Infinity;
    for (let r = 0; r < 100; r++) {
      for (let yy = gy - r; yy <= gy + r; yy++) {
        for (let xx = gx - r; xx <= gx + r; xx++) {
          if (!r || Math.abs(xx - gx) === r || Math.abs(yy - gy) === r) {
            for (const i of bins.get(key(xx, yy)) ?? []) {
              const [a, b, held] = segments[i], p = project(wx, wy, a, b), dd = Math.hypot(p[0] - wx, p[1] - wy);
              if (dd < d) { d = dd; best = { x: p[0], y: p[1], d, held }; }
            }
          }
        }
      }
      if (best && d < (r - 1) * pitch) break;
    }
    if (best && boundary.length) {
      const bx = Math.floor(best.x / pitch), by = Math.floor(best.y / pitch);
      let bd = Infinity, bestIdx = Infinity, proved = false;
      for (let r = 0; r < 32; r++) {
        for (let yy = by - r; yy <= by + r; yy++) {
          for (let xx = bx - r; xx <= bx + r; xx++) {
            if (!r || Math.abs(xx - bx) === r || Math.abs(yy - by) === r) {
              for (const p of bBins.get(key(xx, yy)) ?? []) {
                const dd = (p[0] - best.x) ** 2 + (p[1] - best.y) ** 2;
                if (dd < bd || (dd === bd && p[3] < bestIdx)) { bd = dd; bestIdx = p[3]; best.held = p[2]; }
              }
            }
          }
        }
        if (bestIdx < Infinity && r >= 2 && bd < ((r - 1) * pitch) ** 2) { proved = true; break; }
      }
      if (!proved) {
        for (const p of boundary) {
          const dd = (p[0] - best.x) ** 2 + (p[1] - best.y) ** 2;
          if (dd < bd || (dd === bd && p[3] < bestIdx)) { bd = dd; bestIdx = p[3]; best.held = p[2]; }
        }
      }
    }
    return best;
  };
  return {
    inside,
    at(q) {
      if (inside[q]) return null;
      if (!cache.has(q)) {
        const lx = q % lw, ly = (q / lw) | 0;
        const p = nearestWorld((x0 + lx + 0.5) * mm, (y0 + ly + 0.5) * mm);
        cache.set(q, p?.held ? { x: p.x - ox, y: p.y - oy, d: p.d, held: true } : null);
      }
      return cache.get(q);
    },
    atWorld(wq) {
      const wx = wq % w, wy = Math.floor(wq / w);
      const lx = wx - x0, ly = wy - y0;
      if (lx >= 0 && lx < lw && ly >= 0 && ly < lh) {
        const hit = this.at(ly * lw + lx);
        return hit ? { x: hit.x + ox, y: hit.y + oy, d: hit.d, held: true } : null;
      }
      const p = nearestWorld((wx + 0.5) * mm, (wy + 0.5) * mm);
      return p?.held ? p : null;
    },
  };
}

// --- 3. Fast chamfer distance transform (in mm) -----------------------------

function chamferDistMm(inside, gw, gh, mm, borderZero = true) {
  const bL = typeof borderZero === 'object' ? Boolean(borderZero.left) : Boolean(borderZero);
  const bR = typeof borderZero === 'object' ? Boolean(borderZero.right) : Boolean(borderZero);
  const bT = typeof borderZero === 'object' ? Boolean(borderZero.top) : Boolean(borderZero);
  const bB = typeof borderZero === 'object' ? Boolean(borderZero.bottom) : Boolean(borderZero);
  const n = gw * gh, D = new Float32Array(n), R2 = Math.SQRT2;
  for (let i = 0; i < n; i++) if (inside[i]) D[i] = 1e9;
  for (let y = 0; y < gh; y++) {
    const row = y * gw;
    for (let x = 0; x < gw; x++) {
      const i = row + x;
      let d = D[i];
      if (!d) continue;
      if (x) { const v = D[i - 1] + 1; if (v < d) d = v; }
      else if (bL && 1 < d) d = 1;
      if (y) {
        let v = D[i - gw] + 1; if (v < d) d = v;
        if (x) { v = D[i - gw - 1] + R2; if (v < d) d = v; }
        if (x < gw - 1) { v = D[i - gw + 1] + R2; if (v < d) d = v; }
      } else if (bT && 1 < d) d = 1;
      D[i] = d;
    }
  }
  for (let y = gh - 1; y >= 0; y--) {
    const row = y * gw;
    for (let x = gw - 1; x >= 0; x--) {
      const i = row + x;
      let d = D[i];
      if (!d) continue;
      if (x < gw - 1) { const v = D[i + 1] + 1; if (v < d) d = v; }
      else if (bR && 1 < d) d = 1;
      if (y < gh - 1) {
        let v = D[i + gw] + 1; if (v < d) d = v;
        if (x < gw - 1) { v = D[i + gw + 1] + R2; if (v < d) d = v; }
        if (x) { v = D[i + gw - 1] + R2; if (v < d) d = v; }
      } else if (bB && 1 < d) d = 1;
      D[i] = d;
    }
  }
  for (let i = 0; i < n; i++) D[i] = D[i] >= 1e8 ? 1e6 : D[i] * mm;
  return D;
}

// --- 4. Local native contact helpers ----------------------------------------

function strokeCellsLocal(st, sheet, mm, water, spacing, workspace) {
  if (!(st.radiusMm > 0) || !st.points || st.points.length < 2) return [];
  const radius = st.radiusMm / mm;
  const b = createBrush({
    model: 'section', radius, flat: Boolean(st.flat), bladeAngle: st.angle ?? 90,
    variety: 0, seed: st.seed ?? 31, capacity: 100, belly: 12, feed: 0.4,
    give: 0.9, free: 0.4, film: 0.25, stiffness: 8,
  });
  dip(b, { water: st.waterLoad ?? water, conc: [1] });
  const path = st.points.map(p => ({ x: p[0] / mm, y: p[1] / mm, r: radius * (p[4] ?? 1), p: p[2] ?? 1 }));
  const c = candidateContact(b, sheet, path, { workspace, includeTouched: false, upright: st.held === 'fixed', spacing });
  const out = [];
  for (let i = 0; i < c.cells.length; i++) {
    const q = c.cells[i];
    if (c.primaryMask[q]) out.push(q);
  }
  return out;
}

function densifyNearHits(points, hits, lw, mm, radiusMm) {
  const step = Math.max(mm, radiusMm / 2);
  const reach = Math.max(3 * mm, 2.5 * radiusMm);
  const hitXY = hits.map(([q]) => [(q % lw + 0.5) * mm, (((q / lw) | 0) + 0.5) * mm]);
  const out = [points[0].slice()];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
    const near = len > step && hitXY.some(([hx, hy]) => Math.hypot(hx - mx, hy - my) <= reach + len / 2);
    if (near) {
      const n = Math.max(1, Math.ceil(len / step));
      for (let j = 1; j <= n; j++) out.push(a.map((v, k) => v + ((b[k] ?? v) - v) * j / n));
    } else {
      out.push(b.slice());
    }
  }
  return out;
}

// --- 5. Bounded local refinement (returns [{st, cells}] to avoid replays) ---

function makeCollisionLookup(field, barred, lw, lh, mm) {
  const barCache = new Map();
  return q => {
    if (barred?.[q]) {
      if (!barCache.has(q)) {
        const x = q % lw, y = (q / lw) | 0;
        let found = null;
        for (let r = 1; r < 60 && !found; r++) {
          let best = null, bd = Infinity;
          for (let yy = Math.max(0, y - r); yy <= Math.min(lh - 1, y + r); yy++) {
            for (let xx = Math.max(0, x - r); xx <= Math.min(lw - 1, x + r); xx++) {
              if (Math.abs(xx - x) !== r && Math.abs(yy - y) !== r) continue;
              const i = yy * lw + xx;
              if (!barred[i] && field.inside[i]) {
                const dd = Math.hypot(xx - x, yy - y);
                if (dd < bd) { bd = dd; best = { x: (xx + 0.5) * mm, y: (yy + 0.5) * mm, d: dd * mm, held: true }; }
              }
            }
          }
          if (best) found = best;
        }
        barCache.set(q, found ?? { x: (x + 0.5) * mm, y: (y + 0.5) * mm, d: mm, held: true });
      }
      return barCache.get(q);
    }
    return field.at(q);
  };
}

function refineStrokeLocal(original, collision, sheet, lw, mm, water, spacing, workspace, depth = 0) {
  const seed = original.seed ?? (31 + Math.abs(Math.round(original.points[0][0] * 1000 + original.points[0][1] * 10000)) % 100000);
  let st = { ...original, variety: 0, seed, points: original.points.map(p => [...p]) };
  let densified = false;
  let lastHits = null;
  let stalled = 0, least = Infinity, best = null;

  for (let attempt = 0; attempt < 24; attempt++) {
    const cells = strokeCellsLocal(st, sheet, mm, water, spacing, workspace);
    if (!cells.length) return [];
    const hits = [];
    for (let i = 0; i < cells.length; i++) {
      const q = cells[i], col = collision(q);
      if (col) hits.push([q, col]);
    }
    if (!hits.length) return [{ st, cells }];
    lastHits = hits;
    const score = hits.reduce((s, [, b]) => s + b.d + mm, 0);
    if (score < least) { least = score; best = { ...st, points: st.points.map(p => [...p]) }; stalled = 0; }
    else stalled++;

    if (!densified) {
      st.points = densifyNearHits(st.points, hits, lw, mm, st.radiusMm);
      densified = true;
    }

    const r = st.radiusMm;
    const localReach = Math.max(2 * mm, 1.6 * r);
    const changes = st.points.map(() => ({ x: 0, y: 0, d: 0 }));
    for (const [q, b] of hits) {
      const x = (q % lw + 0.5) * mm, y = (((q / lw) | 0) + 0.5) * mm;
      const dist = Math.hypot(b.x - x, b.y - y) || mm;
      const push = dist + mm * 0.55;
      const dx = (b.x - x) / dist * push, dy = (b.y - y) / dist * push;
      let at = 0, near = Infinity;
      for (let i = 0; i < st.points.length; i++) {
        const d = Math.hypot(st.points[i][0] - x, st.points[i][1] - y);
        if (d < near) { near = d; at = i; }
      }
      const stepEst = Math.max(mm, r / 2);
      const reachIdx = Math.max(1, Math.ceil(localReach / stepEst));
      for (let i = Math.max(0, at - reachIdx); i <= Math.min(st.points.length - 1, at + reachIdx); i++) {
        const pd = Math.hypot(st.points[i][0] - x, st.points[i][1] - y);
        if (pd > localReach * 1.5 && i !== at) continue;
        const f = 1 - Math.abs(i - at) / (reachIdx + 1);
        const wMag = dist * f;
        if (wMag > changes[i].d) changes[i] = { x: dx * f, y: dy * f, d: wMag };
      }
    }

    if (stalled >= 3 && best) {
      st = { ...best, points: best.points.map(p => [...p]) };
      const taperReach = Math.max(2 * mm, 1.5 * r + mm);
      for (const p of st.points) {
        if (hits.some(([q]) => Math.hypot((q % lw + 0.5) * mm - p[0], (((q / lw) | 0) + 0.5) * mm - p[1]) <= taperReach)) {
          p[2] = Math.max(0.025, (p[2] ?? 1) * 0.72);
        }
      }
      best = null; least = Infinity; stalled = 0;
    } else {
      st.points = st.points.map((p, i) => [p[0] + changes[i].x, p[1] + changes[i].y, ...p.slice(2)]);
    }
  }

  if (depth < 2 && lastHits?.length && st.points.length > 3) {
    const exciseReach = Math.max(1.5 * mm, 1.25 * st.radiusMm + mm);
    const keep = st.points.map(p => !lastHits.some(([q]) =>
      Math.hypot((q % lw + 0.5) * mm - p[0], (((q / lw) | 0) + 0.5) * mm - p[1]) <= exciseReach));
    const segments = [];
    let cur = [];
    for (let i = 0; i < st.points.length; i++) {
      if (keep[i]) cur.push(st.points[i]);
      else { if (cur.length >= 2) segments.push(cur); cur = []; }
    }
    if (cur.length >= 2) segments.push(cur);
    const results = [];
    for (const seg of segments) {
      let len = 0;
      for (let i = 1; i < seg.length; i++) len += Math.hypot(seg[i][0] - seg[i - 1][0], seg[i][1] - seg[i - 1][1]);
      if (len < 0.5 * mm) continue;
      results.push(...refineStrokeLocal({ ...st, points: seg }, collision, sheet, lw, mm, water, spacing, workspace, depth + 1));
    }
    return results;
  }

  if (depth === 0) {
    const rev = refineStrokeLocal({ ...original, points: [...original.points].reverse() }, collision, sheet, lw, mm, water, spacing, workspace, 2);
    if (rev.length) return rev;
  }
  return [];
}

// --- 6. PCA flow + midline + brush choice on open mass ----------------------

function measureFlow(mask, lw, lh, mm, allowBend = true) {
  const cells = [];
  for (let i = 0; i < mask.length; i++) if (mask[i]) cells.push(i);
  if (!cells.length) return null;
  const stride = Math.max(1, Math.floor(cells.length / 4000));
  const P = [];
  let mx = 0, my = 0;
  for (let idx = 0; idx < cells.length; idx += stride) {
    const i = cells[idx], x = (i % lw + 0.5) * mm, y = (((i / lw) | 0) + 0.5) * mm;
    P.push([x, y]); mx += x; my += y;
  }
  mx /= P.length; my /= P.length;
  let a = 0, b = 0, c = 0;
  for (let idx = 0; idx < P.length; idx++) {
    const dx = P[idx][0] - mx, dy = P[idx][1] - my;
    a += dx * dx; b += dx * dy; c += dy * dy;
  }
  const mean = (a + c) / 2, d = Math.sqrt(((a - c) / 2) ** 2 + b * b);
  const long = Math.sqrt((mean + d) / Math.max(1e-9, mean - d));
  let th = long >= LONG_RATIO ? 0.5 * Math.atan2(2 * b, a - c) : 0;
  if (!th) {
    let jxx = 0, jxy = 0, jyy = 0;
    for (let idx = 0; idx < cells.length; idx += stride) {
      const i = cells[idx], x = i % lw;
      const gx = (x < lw - 1 ? mask[i + 1] : 0) - (x ? mask[i - 1] : 0);
      const gy = (i + lw < mask.length ? mask[i + lw] : 0) - (i >= lw ? mask[i - lw] : 0);
      if (gx || gy) { jxx += gx * gx; jxy += gx * gy; jyy += gy * gy; }
    }
    const tr = jxx + jyy, dd = Math.sqrt(((jxx - jyy) / 2) ** 2 + jxy * jxy);
    if (tr > 0 && 2 * dd / tr >= EDGE_COHERENT) th = 0.5 * Math.atan2(2 * jxy, jxx - jyy) + Math.PI / 2;
  }
  const tx = Math.cos(th), ty = Math.sin(th);
  let nx = -ty, ny = tx;
  if (ny < -1e-6 || (Math.abs(ny) <= 1e-6 && nx < 0)) { nx = -nx; ny = -ny; }
  return { cells, P, mx, my, th, tx, ty, nx, ny, allowBend };
}

function chooseBellyBrush(kit, across, deepMm, meanDMm, paintable, dHeld, gauge) {
  const small = kit[0];
  const fat = Math.min(2 * deepMm, 4 * meanDMm) * FATTEST;
  let total = 0;
  for (let i = 0; i < paintable.length; i++) if (paintable[i]) total++;
  const fits = kit.filter(wd => {
    if (wd === small) return true;
    if (wd > fat) return false;
    const need = Math.max(gauge.minHalf(wd) + 0.2, 0.28 * wd);
    let open = 0;
    for (let i = 0; i < paintable.length; i++) if (paintable[i] && dHeld[i] >= need) open++;
    return open / Math.max(1, total) >= 0.22;
  });
  if (!fits.length) return small;
  const lap = 1 / 3;
  return fits.find(wd => Math.ceil(Math.max(0, across - wd) / (wd * (1 - lap))) + 1 <= MOST_LANES) ?? fits[fits.length - 1];
}

// --- 7. Front-advancing, contact-spaced pulls along the form flow -----------

function layFront(partMask, bellyMm, flow, dOut, dHeld, dBar, lw, lh, mm, gauge, collision, sheet, water, spacing, workspace, graded, softBlend = false, sheetBox = null) {
  const r = bellyMm / 2;
  const minH = gauge.minHalf(bellyMm), maxH = gauge.maxHalf(bellyMm);
  const pTip = Math.max(0.06, gauge.pressureForHalf(bellyMm, minH));
  const { P, tx, ty, nx, ny, cells } = flow;

  let deep = 0, meanD = 0;
  for (let idx = 0; idx < cells.length; idx++) {
    const di = dOut[cells[idx]];
    if (di > deep) deep = di;
    meanD += di / cells.length;
  }
  const bend = flow.allowBend && P.length >= 16 ? cellsBend(P, tx, ty, nx, ny, Math.max(0.5, mm), Math.min(2 * deep, 4 * meanD)) : null;
  const bend_ = bend ? bend.c : () => 0;

  let v0 = Infinity, v1 = -Infinity, u0 = Infinity, u1 = -Infinity;
  for (let idx = 0; idx < P.length; idx++) {
    const x = P[idx][0], y = P[idx][1];
    const u = x * tx + y * ty, v = x * nx + y * ny - bend_(u);
    if (v < v0) v0 = v; if (v > v1) v1 = v;
    if (u < u0) u0 = u; if (u > u1) u1 = u;
  }
  v0 -= mm; v1 += mm; u0 -= mm; u1 += mm;
  const across = v1 - v0;
  // Wet-bead lane advance keeps continuous contact without excessive overlap inflation.
  const overlapShare = bellyMm >= 13 ? 0.38 : 0.34;
  const at = (x, y) => {
    const gx = Math.floor(x / mm), gy = Math.floor(y / mm);
    return gx >= 0 && gy >= 0 && gx < lw && gy < lh ? gy * lw + gx : -1;
  };
  const du = Math.max(mm, Math.min(0.6, r / 3));
  const sampleStepPt = Math.max(1, Math.round(Math.max(mm, r / 2.5) / du));

  const rawLanes = [];
  const edgeInset = Math.min(across / 2, Math.max(minH, 0.62 * maxH));
  let vCur = v0 + edgeInset;
  const vEnd = v1 - edgeInset;
  let laneIdx = 0;
  const maxLanes = Math.max(4, Math.ceil(across / Math.max(0.35, minH)) + 4);

  while (laneIdx < maxLanes) {
    const v = Math.min(vCur, v1 - Math.min(across / 2, minH));
    const wv = u => v + bend_(u);

    const runs = [];
    let cur = null;
    for (let u = u0; u <= u1 + 1e-6; u += du) {
      const vu = wv(u), x = u * tx + vu * nx, y = u * ty + vu * ny;
      const idx = at(x, y);
      if (idx >= 0 && partMask[idx]) {
        const clrH = dHeld ? dHeld[idx] : Infinity, clrO = dOut[idx];
        const safeBar = dBar ? Math.max(0, dBar[idx] - 0.55 * mm) : Infinity;
        // Paper reserves keep full 0.55-cell safety; shared painted-wash boundaries
        // sit cleanly on the seam, and all-soft wet/damp blends overlap slightly (+0.35 mm).
        const safeHeld = Math.min(safeBar, Number.isFinite(clrH) ? Math.max(0, clrH - (softBlend ? 0.15 : 0.55) * mm) : Infinity);
        const isSoftEdge = softBlend || !Number.isFinite(clrH) || clrH > clrO + 0.35;
        const reachOut = isSoftEdge ? clrO + 0.35 : clrO;
        const targetHalf = Math.min(maxH, safeHeld, Math.max(reachOut, minH));
        if (safeHeld >= minH + (softBlend ? 0 : 0.15 * mm)) {
          const p = Math.max(pTip, Math.min(1, gauge.pressureForHalf(bellyMm, targetHalf)));
          (cur ??= []).push({ u, x, y, p, half: gauge.halfWidth(bellyMm, p) });
        } else if (cur) { runs.push(cur); cur = null; }
      } else if (cur) { runs.push(cur); cur = null; }
    }
    if (cur) runs.push(cur);

    const halves = [];
    const laneRuns = [];
    for (const run of runs) {
      const len = run[run.length - 1].u - run[0].u;
      if (len < Math.min(0.4 * bellyMm, 1.0) && runs.length > 1) continue;
      const pts = [];
      for (let q = 0; q < run.length; q++) {
        const sm = run[q];
        halves.push(sm.half);
        const atEdge = q === 0 || q === run.length - 1;
        const nearPinch = sm.half < 0.85 * maxH;
        const stride = nearPinch ? 1 : sampleStepPt;
        if (!atEdge && q % stride !== 0) continue;
        if (!bend && pts.length >= 2 && !atEdge && Math.abs(pts[pts.length - 1][2] - sm.p) < 0.03 && Math.abs(pts[pts.length - 2][2] - sm.p) < 0.03) pts.pop();
        pts.push([sm.x, sm.y, +sm.p.toFixed(4)]);
      }
      if (pts.length === 1) {
        const p0 = pts[0], reach = Math.min(0.5 * mm, r / 4);
        pts.unshift([p0[0] - tx * reach, p0[1] - ty * reach, p0[2]]);
        pts.push([p0[0] + tx * reach, p0[1] + ty * reach, p0[2]]);
      }
      // Pull lanes that meet an actual sheet border slightly past the paper edge
      // (taped margin) so semicircular round-brush end caps do not carve saw-tooth
      // white wedges between parallel strokes along x=0, x=W, y=0, or y=H.
      if (pts.length >= 2 && sheetBox) {
        const { ox, oy, wMm, hMm } = sheetBox;
        const marginTol = Math.max(2 * mm, 0.8);
        const onSheetBorder = pt => {
          const wx = pt[0] + ox, wy = pt[1] + oy;
          return wx <= marginTol || wx >= wMm - marginTol || wy <= marginTol || wy >= hMm - marginTol;
        };
        const safeFromBar = pt => {
          if (!dBar) return true;
          const idx = at(pt[0], pt[1]);
          return idx < 0 || dBar[idx] > r;
        };
        const ext = 1.4 * r;
        const first = pts[0], second = pts[1];
        if (onSheetBorder(first) && safeFromBar(first)) {
          const dx = first[0] - second[0], dy = first[1] - second[1], L = Math.hypot(dx, dy) || 1;
          pts.unshift([first[0] + (dx / L) * ext, first[1] + (dy / L) * ext, first[2]]);
        }
        const last = pts[pts.length - 1], prev = pts[pts.length - 2];
        if (onSheetBorder(last) && safeFromBar(last)) {
          const dx = last[0] - prev[0], dy = last[1] - prev[1], L = Math.hypot(dx, dy) || 1;
          pts.push([last[0] + (dx / L) * ext, last[1] + (dy / L) * ext, last[2]]);
        }
      }
      if (pts.length >= 2) laneRuns.push(pts);
    }
    if (laneRuns.length) rawLanes.push({ li: laneIdx, v, runs: laneRuns });

    if (vCur >= vEnd - 1e-4) break;
    halves.sort((a, b) => a - b);
    const effHalf = halves.length ? halves[Math.floor(halves.length * 0.5)] : maxH;
    // Subtle deterministic hand cadence (~±6% via golden-angle phase) avoids
    // mechanical repeating comb/wedge geometry while remaining 100% reproducible.
    const cadence = bellyMm >= 20 ? 1 - 0.05 * Math.sin(laneIdx * 2.39996 + (flow.mx + flow.my) * 0.13) : 1;
    const stepV = Math.max(Math.max(0.65, 2.2 * mm), 2 * effHalf * (1 - overlapShare) * cadence);
    vCur = Math.min(vEnd, vCur + stepV);
    laneIdx++;
  }

  const candidateStrokes = [];
  let open = [];
  for (const lane of rawLanes) {
    const next = [];
    let k = 0;
    for (const fwd of lane.runs) {
      let joined = null;
      if (!graded) {
        for (const st of open) {
          if (st._lanes >= MAX_LANES_PER_STROKE) continue;
          const end = st.points[st.points.length - 1];
          for (const rev of [false, true]) {
            const first = rev ? fwd[fwd.length - 1] : fwd[0];
            const dist = Math.hypot(first[0] - end[0], first[1] - end[1]);
            if (dist > 3.2 * bellyMm) continue;
            let ok = true;
            const steps = Math.max(2, Math.ceil(dist / mm));
            for (let s = 1; s < steps; s++) {
              const idx = at(end[0] + (first[0] - end[0]) * s / steps, end[1] + (first[1] - end[1]) * s / steps);
              if (idx < 0 || !partMask[idx] || (dHeld && dHeld[idx] < minH) || (dBar && dBar[idx] < minH)) { ok = false; break; }
            }
            if (!ok) continue;
            if (!joined || dist < joined.dist) joined = { st, rev, dist };
          }
        }
      }
      if (joined) {
        const suffix = joined.rev ? [...fwd].reverse() : fwd;
        const candPts = [...joined.st.points, ...suffix];
        const testSt = { kind: 'sweep', radiusMm: +r.toFixed(3), points: candPts };
        const cells = strokeCellsLocal(testSt, sheet, mm, water, spacing, workspace);
        if (!cells.some(q => collision(q))) {
          joined.st.points = candPts;
          joined.st._lanes++;
          joined.st._cells = cells;
          open.splice(open.indexOf(joined.st), 1);
          next.push(joined.st);
          k++;
          continue;
        }
      }
      const rev = !graded && (k % 2 === 1);
      const st = { kind: 'sweep', radiusMm: +r.toFixed(3), points: rev ? [...fwd].reverse() : fwd, _lanes: 1 };
      candidateStrokes.push(st);
      next.push(st);
      k++;
    }
    open = next;
  }

  // Refine every stroke locally and return cached {st, cells} pairs (no redundant replay!)
  const refined = [];
  for (const st of candidateStrokes) {
    const cachedCells = st._cells;
    delete st._lanes;
    delete st._cells;
    if (cachedCells?.length) {
      refined.push({ st: { ...st, variety: 0, seed: st.seed ?? (31 + Math.abs(Math.round(st.points[0][0] * 1000 + st.points[0][1] * 10000)) % 100000) }, cells: cachedCells });
    } else {
      refined.push(...refineStrokeLocal(st, collision, sheet, lw, mm, water, spacing, workspace));
    }
  }
  return refined;
}

// --- 8. Connected component finder for bare residual wedges -----------------

function findComponents(mask, lw, lh) {
  const n = lw * lh, seen = new Uint8Array(n), stack = new Int32Array(n);
  const comps = [];
  for (let s0 = 0; s0 < n; s0++) {
    if (!mask[s0] || seen[s0]) continue;
    let sp = 0; stack[sp++] = s0; seen[s0] = 1;
    const cells = [];
    while (sp) {
      const i = stack[--sp], x = i % lw;
      cells.push(i);
      if (x && mask[i - 1] && !seen[i - 1]) { seen[i - 1] = 1; stack[sp++] = i - 1; }
      if (x < lw - 1 && mask[i + 1] && !seen[i + 1]) { seen[i + 1] = 1; stack[sp++] = i + 1; }
      const u = i - lw; if (u >= 0 && mask[u] && !seen[u]) { seen[u] = 1; stack[sp++] = u; }
      const d = i + lw; if (d < n && mask[d] && !seen[d]) { seen[d] = 1; stack[sp++] = d; }
    }
    comps.push(cells);
  }
  return comps;
}

// --- 9. Final world-coordinate verification (guarantees 0 held/barred hits) --

function verifyWorldStrokes(worldStrokes, field, barred, w, h, mm, water, finalWidth, paper, workspace) {
  const worldSheet = { w, h, K: 1, paper: { mmPerCell: mm } };
  const spacing = 0.7 * Math.max(1, finalWidth / 540);
  const worldCol = wq => {
    if (barred?.[wq]) {
      const x = wq % w, y = Math.floor(wq / w);
      for (let r = 1; r < 60; r++) {
        let best = null, bd = Infinity;
        for (let yy = Math.max(0, y - r); yy <= Math.min(h - 1, y + r); yy++) {
          for (let xx = Math.max(0, x - r); xx <= Math.min(w - 1, x + r); xx++) {
            if (Math.abs(xx - x) !== r && Math.abs(yy - y) !== r) continue;
            const i = yy * w + xx;
            if (!barred[i] && !field.atWorld(i)) {
              const dd = Math.hypot(xx - x, yy - y);
              if (dd < bd) { bd = dd; best = { x: (xx + 0.5) * mm, y: (yy + 0.5) * mm, d: dd * mm, held: true }; }
            }
          }
        }
        if (best) return best;
      }
      return { x: (x + 0.5) * mm, y: (y + 0.5) * mm, d: mm, held: true };
    }
    return field.atWorld(wq);
  };

  const verified = [];
  for (const st of worldStrokes) {
    const cells = strokeContactCells([st], w, h, mm, { workspace, water });
    let clean = cells.length > 0;
    if (clean) {
      for (let i = 0; i < cells.length; i++) {
        if (barred?.[cells[i]] || field.atWorld(cells[i])) { clean = false; break; }
      }
    }
    const candidates = clean
      ? [st]
      : refineStrokeLocal(st, worldCol, worldSheet, w, mm, water, spacing, workspace).map(x => x.st);

    for (const c of candidates) {
      if (paper) {
        const a = c.points[0], b = c.points[c.points.length - 1];
        if (Math.hypot(b[0] - a[0], b[1] - a[1]) <= 2 * c.radiusMm) {
          if (!hasDepositedContact([c], paper, { water, finalWidth })) continue;
        }
      }
      verified.push(c);
    }
  }
  return verified;
}

// --- 10. Main entry: planWashGesture ----------------------------------------

export function planWashGesture(loops, {
  w, h, mm, edges = null, barred = null, kitMm, water = 0.76,
  paper = null, finalWidth = w, graded = false, softBlend = false, workspace = new ContactWorkspace(),
}) {
  if (!kitMm?.length) throw Error('wash gesture planner needs a declared brush kit');
  const kit = [...new Set(kitMm)].filter(v => v > 0 && Number.isFinite(v)).sort((a, b) => a - b);
  const small = kit[0], big = kit[kit.length - 1];
  const allPts = loops.flatMap(l => l.points);
  if (allPts.length < 3) return { strokes: [], brushMm: 0, angle: 0, depthMm: 0, areaMm2: 0, uncovered: 0 };

  let ax = Infinity, ay = Infinity, bx = -Infinity, by = -Infinity;
  for (const [x, y] of allPts) { if (x < ax) ax = x; if (x > bx) bx = x; if (y < ay) ay = y; if (y > by) by = y; }
  const pad = Math.max(8, Math.ceil((big * 0.75 + 2) / mm));
  const x0 = Math.max(0, Math.floor(ax / mm) - pad);
  const y0 = Math.max(0, Math.floor(ay / mm) - pad);
  const x1 = Math.min(w, Math.ceil(bx / mm) + pad);
  const y1 = Math.min(h, Math.ceil(by / mm) + pad);
  const lw = x1 - x0, lh = y1 - y0, ln = lw * lh;
  const ox = x0 * mm, oy = y0 * mm;

  const loopsLocal = loops.map(l => ({ ...l, points: l.points.map(p => [p[0] - ox, p[1] - oy]) }));
  // Exact world-coordinate field sliced onto [x0..x1, y0..y1] (zero ULP translation drift!)
  const field = croppedWorldField(loops, w, h, mm, edges, x0, y0, lw, lh);

  let barredLocal = null;
  if (barred) {
    let anyBar = false;
    barredLocal = new Uint8Array(ln);
    for (let y = 0; y < lh; y++) {
      const srcRow = (y + y0) * w + x0, dstRow = y * lw;
      for (let x = 0; x < lw; x++) {
        if (barred[srcRow + x]) { barredLocal[dstRow + x] = 1; anyBar = true; }
      }
    }
    if (!anyBar) barredLocal = null;
  }

  const paintable = new Uint8Array(ln);
  let paintableCount = 0, reserveInside = false;
  for (let i = 0; i < ln; i++) {
    if (!field.inside[i]) continue;
    if (barredLocal?.[i]) { reserveInside = true; continue; }
    paintable[i] = 1;
    paintableCount++;
  }
  if (!paintableCount) return { strokes: [], brushMm: 0, angle: 0, depthMm: 0, areaMm2: 0, uncovered: 0 };

  const areaMm2 = paintableCount * mm * mm;
  const sheet = { w: lw, h: lh, K: 1, paper: { mmPerCell: mm } };
  const spacing = 0.7 * Math.max(1, finalWidth / 540);
  const gauge = contactGauge(mm, finalWidth);
  const collision = makeCollisionLookup(field, barredLocal, lw, lh, mm);

  const freeFromHeld = new Uint8Array(ln).fill(1);
  let anyHeldSeed = false;
  if (barredLocal) {
    for (let i = 0; i < ln; i++) if (barredLocal[i]) { freeFromHeld[i] = 0; anyHeldSeed = true; }
  }
  for (let y = 0; y < lh; y++) {
    const row = y * lw;
    for (let x = 0; x < lw; x++) {
      const i = row + x;
      if (field.inside[i]) continue;
      let touches = false;
      for (let dy = -1; dy <= 1 && !touches; dy++) {
        const yy = y + dy; if (yy < 0 || yy >= lh) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx; if (xx < 0 || xx >= lw) continue;
          if (field.inside[yy * lw + xx]) { touches = true; break; }
        }
      }
      if (touches && field.at(i)) { freeFromHeld[i] = 0; anyHeldSeed = true; }
    }
  }
  const freeFromBar = barredLocal ? Uint8Array.from(barredLocal, v => (v ? 0 : 1)) : null;
  const dBar = freeFromBar ? chamferDistMm(freeFromBar, lw, lh, mm, false) : null;
  // Sheet borders (x0===0, x1===w, y0===0, y1===h) are open paper margins, not held walls.
  const dOut = chamferDistMm(paintable, lw, lh, mm, { left: x0 > 0, right: x1 < w, top: y0 > 0, bottom: y1 < h });
  const dHeld = anyHeldSeed ? chamferDistMm(freeFromHeld, lw, lh, mm, false) : null;

  // Padding for the largest brush can include a distant paper light.
  // Only an interior reserve rules out the pull. Check its actual contact below.
  if (!reserveInside && !graded) {
    const spine = spineFill(loopsLocal, [...kit].reverse());
    if (spine?.strokes?.length) {
      const refined = [];
      for (const st of spine.strokes) refined.push(...refineStrokeLocal(st, collision, sheet, lw, mm, water, spacing, workspace));
      if (refined.length && (!barredLocal || refined.length === 1)) {
        const cov = new Uint8Array(ln);
        for (const { cells } of refined) for (let k = 0; k < cells.length; k++) cov[cells[k]] = 1;
        let hit = 0;
        for (let i = 0; i < ln; i++) if (paintable[i] && cov[i]) hit++;
        if (hit / paintableCount >= 0.90) {
          const rawWorld = refined.map(({ st }) => ({ ...st, points: st.points.map(p => [p[0] + ox, p[1] + oy, ...p.slice(2)]) }));
          const verified = verifyWorldStrokes(rawWorld, field, barred, w, h, mm, water, finalWidth, paper, workspace);
          if (verified.length && (!barredLocal || verified.length === 1)) {
            return { strokes: verified, brushMm: spine.brushMm, angle: spine.angle, depthMm: spine.depthMm, areaMm2, uncovered: 1 - hit / paintableCount, spine: true };
          }
        }
      }
    }
  }

  const flow = measureFlow(paintable, lw, lh, mm, true);
  let deep = 0, meanD = 0;
  for (let idx = 0; idx < flow.cells.length; idx++) {
    const di = dOut[flow.cells[idx]];
    if (di > deep) deep = di;
    meanD += di / flow.cells.length;
  }
  let v0 = Infinity, v1 = -Infinity;
  for (const [x, y] of flow.P) {
    const v = x * flow.nx + y * flow.ny;
    if (v < v0) v0 = v; if (v > v1) v1 = v;
  }
  const across = v1 - v0 + mm;
  const primaryBelly = chooseBellyBrush(kit, across, deep, meanD, paintable, dHeld ?? dOut, gauge);

  const sheetBox = { ox, oy, wMm: w * mm, hMm: h * mm };
  const attemptWithBelly = bellyMm => {
    const rawBelly = layFront(paintable, bellyMm, flow, dOut, dHeld, dBar, lw, lh, mm, gauge, collision, sheet, water, spacing, workspace, graded, softBlend, sheetBox);
    const strokes = [];
    const covered = new Uint8Array(ln);
    const minNewCells = Math.max(3, Math.ceil(0.30 / (mm * mm)));
    for (const { st, cells } of rawBelly) {
      let newHit = 0;
      for (let k = 0; k < cells.length; k++) if (paintable[cells[k]] && !covered[cells[k]]) newHit++;
      if (newHit >= Math.min(minNewCells, paintableCount) || !strokes.length) {
        strokes.push(st);
        for (let k = 0; k < cells.length; k++) covered[cells[k]] = 1;
      }
    }

    const smallerKit = kit.filter(wd => wd < bellyMm - 1e-6);
    const midPoint = smallerKit.length
      ? (smallerKit.find(wd => wd >= Math.min(10, 0.32 * bellyMm)) ?? smallerKit[smallerKit.length - 1])
      : small;
    const finePoint = smallerKit.length
      ? (smallerKit.find(wd => wd < midPoint - 1e-6 && wd >= Math.min(3.5, 0.16 * bellyMm)) ?? small)
      : small;
    // Cut the wash in, as a hand does: along its edge, wherever the lanes ended short of it. Filled gap by gap, the notches
    // between the ends of wide lanes at a slanting edge became rows of small wedges beside Manet's face, each with its own
    // rim, and half the strokes of a wash.
    // Small strokes are laid first, and the lanes into them while they are wet: laid after the lanes, whose ends had begun to set, the
    // notches drained into them and dried pale and blue inside a brown rim.
    const edge = [];
    const cutIn = brush => {
      const half = CUT_PRESS * gauge.maxHalf(brush), mask = new Uint8Array(ln);
      for (let i = 0; i < ln; i++) if (paintable[i] && dOut[i] >= half) mask[i] = 1;
      const near = Math.max(1, Math.round(0.9 * half / mm)), step = Math.max(1, Math.round(0.25 * brush / mm));
      // the bare share of the ground in a square about a point, from running sums taken once
      const W1 = lw + 1, ground = new Int32Array(W1 * (lh + 1)), open = new Int32Array(W1 * (lh + 1));
      for (let y = 0; y < lh; y++) for (let x = 0, g = 0, o = 0; x < lw; x++) {
        const q = y * lw + x; if (paintable[q]) { g++; if (!covered[q]) o++; }
        const k = (y + 1) * W1 + x + 1; ground[k] = ground[k - W1] + g; open[k] = open[k - W1] + o;
      }
      const sum = (S, ax, ay, bx, by) => S[by * W1 + bx] - S[ay * W1 + bx] - S[by * W1 + ax] + S[ay * W1 + ax];
      const bareNear = (x, y) => {
        const cx = Math.floor(x / mm), cy = Math.floor(y / mm), box = [Math.max(0, cx - near), Math.max(0, cy - near), Math.min(lw, cx + near + 1), Math.min(lh, cy + near + 1)], all = sum(ground, ...box);
        return all ? sum(open, ...box) / all : 0;
      };
      for (const { points } of traceOutlines(mask, lw, lh, { minLength: Math.ceil(brush / mm), step })) {
        const P = points.map(q => [(q.x + .5) * mm, (q.y + .5) * mm]), at = [0];
        for (let i = 1; i < P.length; i++) at.push(at[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]));
        const bare = P.map(([x, y]) => bareNear(x, y) >= CUT_BARE), want = P.map((_, i) => bare.some((b, j) => b && Math.abs(at[j] - at[i]) <= 0.5 * bellyMm));
        // a corner tighter than the brush can turn ends the stroke
        const turns = i => { let a = i, b = i; while (a > 0 && at[i] - at[a] < half) a--; while (b < P.length - 1 && at[b] - at[i] < half) b++; const u = [P[i][0] - P[a][0], P[i][1] - P[a][1]], v = [P[b][0] - P[i][0], P[b][1] - P[i][1]], m = Math.hypot(...u) * Math.hypot(...v); return m > 0 && (u[0] * v[0] + u[1] * v[1]) / m < CUT_TURN; };
        // a graded wash is charged stroke by stroke for the tone where it lies, so its edge is cut in by lengths
        const most = graded ? 1.2 * bellyMm : Infinity, runs = []; let run = [];
        for (let i = 0; i <= P.length; i++) { if (i < P.length && want[i] && !(run.length > 1 && (turns(i) || at[i] - at[run[0]] > most))) { run.push(i); continue; } if (run.length > 1 && at[run.at(-1)] - at[run[0]] >= 0.75 * brush) runs.push(run); run = []; }
        for (const r of runs) {
          const line = r.map(i => { const c = Math.floor(P[i][1] / mm) * lw + Math.floor(P[i][0] / mm), room = Math.min(dHeld ? dHeld[c] : Infinity, dOut[c]); return [...P[i], Math.max(0.12, gauge.pressureForHalf(brush, Math.min(half, room)))]; });
          for (const { st, cells } of refineStrokeLocal({ kind: 'sweep', radiusMm: brush / 2, points: line, cutIn: true }, collision, sheet, lw, mm, water, spacing, workspace)) {
            let hit = 0; for (const q of cells) if (paintable[q] && !covered[q]) hit++;
            if (hit * mm * mm < CUT_GAIN_MM2) continue;
            edge.push(st); for (const q of cells) covered[q] = 1;
          }
        }
      }
    };
    for (let b = bellyMm, k = 0; k < 2; k++) { b = smallerKit.findLast(wd => wd <= 0.5 * b); if (!(b >= CUT_LEAST_MM)) break; cutIn(b); }
    const lanes = strokes.splice(0); strokes.push(...edge);
    const minBareMm2 = Math.max(0.55, 0.38 * small * small);
    // how wide a bare part is across: twice the deepest cell's distance to its edge
    const gapWidth = comp => {
      let left = Infinity, right = -1, top = Infinity, bottom = -1;
      for (const q of comp) { const x = q % lw, y = (q / lw) | 0; left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y); }
      const gw = right - left + 3, gh = bottom - top + 3, part = new Uint8Array(gw * gh);
      for (const q of comp) part[(((q / lw) | 0) - top + 1) * gw + q % lw - left + 1] = 1;
      const d = chamferDistMm(part, gw, gh, mm); let deepest = 0; for (let i = 0; i < d.length; i++) if (part[i] && d[i] > deepest) deepest = d[i];
      return 2 * deepest;
    };
    for (let round = 0; round < RESIDUAL_ROUNDS + GAP_ROUNDS; round++) {
      const bare = new Uint8Array(ln);
      let bareCount = 0;
      for (let i = 0; i < ln; i++) if (paintable[i] && !covered[i]) { bare[i] = 1; bareCount++; }
      // The wash is closed once little of it is bare. What is left is looked at gap by gap: a whole wash can be 99%
      // laid and still show a sharp white triangle in the middle of a flat sky.
      const closed = round >= RESIDUAL_ROUNDS || (bareCount / paintableCount <= 0.015 && bareCount * mm * mm <= 240);
      const comps = findComponents(bare, lw, lh)
        .filter(c => c.length * mm * mm >= (closed ? Math.max(minBareMm2, SEEN_GAP_MM2) : minBareMm2) && (!closed || gapWidth(c) >= SEEN_GAP_WIDE_MM))
        .sort((a, b) => b.length - a.length)
        .slice(0, closed ? Infinity : MAX_RESIDUAL_COMPONENTS);
      if (!comps.length) { if (closed) break; continue; }

      const preferredBrush = round === 0 ? midPoint : finePoint;
      const added = [];
      for (const comp of comps) {
        let maxClr = 0;
        const clrField = dHeld ?? dOut;
        for (let k = 0; k < comp.length; k++) if (clrField[comp[k]] > maxClr) maxClr = clrField[comp[k]];
        // a gap is touched in with a brush about as wide as it is, never one much wider
        let resBrush = closed ? (smallerKit.find(wd => wd >= gapWidth(comp)) ?? preferredBrush) : preferredBrush;
        if (gauge.minHalf(resBrush) > maxClr + 0.25 * mm) {
          const resBrush0 = resBrush; resBrush = small;
          for (let i = smallerKit.length - 1; i >= 0; i--) {
            if (smallerKit[i] < resBrush0 && gauge.minHalf(smallerKit[i]) <= maxClr + 0.25 * mm) {
              resBrush = smallerKit[i]; break;
            }
          }
        }
        const growCells = Math.max(2, Math.ceil(Math.min(1.2, Math.max(0.6, 0.3 * resBrush)) / mm));
        const grown = new Uint8Array(ln);
        for (let k = 0; k < comp.length; k++) {
          const q = comp[k], cx = q % lw, cy = (q / lw) | 0;
          for (let dy = -growCells; dy <= growCells; dy++) {
            const yy = cy + dy; if (yy < 0 || yy >= lh) continue;
            for (let dx = -growCells; dx <= growCells; dx++) {
              if (dx * dx + dy * dy > growCells * growCells) continue;
              const xx = cx + dx; if (xx < 0 || xx >= lw) continue;
              const j = yy * lw + xx;
              if (paintable[j]) grown[j] = 1;
            }
          }
        }
        const subFlow = measureFlow(grown, lw, lh, mm, false);
        if (!subFlow) continue;
        // Preserve `graded` so graded washes keep separate reload lanes through closure
        let subPairs = layFront(grown, resBrush, subFlow, dOut, dHeld, dBar, lw, lh, mm, gauge, collision, sheet, water, spacing, workspace, graded, softBlend, sheetBox);
        if (!subPairs.length) {
          const geom = shapeGeometry(comp, lw, mm);
          const mk = markFor(geom, { what: '', edge: 'crisp', kit: [resBrush], seed: comp[0] });
          for (const ms of mk.strokes) {
            const ex = executableStroke(ms);
            subPairs.push(...refineStrokeLocal(ex, collision, sheet, lw, mm, water, spacing, workspace));
          }
        }
        for (const { st, cells } of subPairs) {
          let newHit = 0;
          for (let k = 0; k < cells.length; k++) {
            const q = cells[k];
            if (paintable[q] && !covered[q]) newHit++;
          }
          if (newHit >= minNewCells) {
            added.push(st);
            for (let k = 0; k < cells.length; k++) covered[cells[k]] = 1;
          }
        }
      }
      if (!added.length) break;
      strokes.push(...added);
    }

    let covCount = 0;
    for (let i = 0; i < ln; i++) if (paintable[i] && covered[i]) covCount++;
    // the edge, the small parts, then the wide lanes through them all
    return { strokes: [...strokes, ...lanes], brushMm: bellyMm, uncovered: 1 - covCount / paintableCount, covCount };
  };

  let best = attemptWithBelly(primaryBelly);
  const bellyIdx = kit.indexOf(primaryBelly);
  if (best.uncovered > 0.05 && bellyIdx > 0) {
    const retry = attemptWithBelly(kit[bellyIdx - 1]);
    if (retry.strokes.length && retry.uncovered < best.uncovered - 0.015) best = retry;
  }

  if (!best.strokes.length) {
    const geom = shapeGeometry(flow.cells, lw, mm);
    const mk = markFor(geom, { what: '', edge: 'crisp', kit, seed: flow.cells[0] });
    for (const ms of mk.strokes) {
      const ex = executableStroke(ms);
      best.strokes.push(...refineStrokeLocal(ex, collision, sheet, lw, mm, water, spacing, workspace).map(x => x.st));
    }
  }

  const rawWorld = best.strokes.map(st => ({
    ...st,
    points: st.points.map(p => [p[0] + ox, p[1] + oy, ...p.slice(2)]),
  }));
  const worldStrokes = verifyWorldStrokes(rawWorld, field, barred, w, h, mm, water, finalWidth, paper, workspace);

  return {
    strokes: worldStrokes,
    brushMm: best.brushMm,
    angle: flow.th,
    depthMm: deep,
    areaMm2,
    uncovered: best.uncovered,
  };
}
