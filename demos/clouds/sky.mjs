// Cloud Studies: a seeded sky as a painter's plan. DOM free; runs in the page's worker and in Node.
//
// The design and the painting order are those of scripts/lab/clouds-101-proof.mjs (v4b postcards): a procedural
// cloud field (cumulus clusters of overlapping lobes with flat condensation bases and ragged fbm edges, stratus
// banks that flatten toward the horizon), iso-contours smoothed with Chaikin corner cutting, and two painting flows:
//   fair weather  warm under-glaze, dry; the blue sky cut in round the clouds (negative painting); clean water
//                 into the cloud bodies; cool-violet shadow charged wet-in-wet; crumpled-tissue blot of the lit
//                 crowns; tucked undersides on damp paper; dry; landscape.
//   storm         soaked sheet, a graded glowing sky, dry; storm bank on damp paper with warm-lit rims, cool
//                 indigo cores wet-in-wet, tissue on the lit lobes, dry, a warm glaze into the sun-facing rims;
//                 landscape; for a breaking sky, light shafts lifted out with a damp flat brush.
// Here the plan is data: planSky() returns the brush strokes, lifts, blots, settles and dries in order, in
// millimetres on a 180 x 120 mm postcard, and paint.mjs carries them out on the physical sheet at any cell size.
// Nothing in a plan depends on the sheet, so a seed gives the same strokes at every resolution.
import { IDX, NK, PIG_KEYS } from './palette.js';

export const W_MM = 180, H_MM = 120;
/** The cloud field's own grid (mm per cell), fixed so a seed's design does not change with the paint resolution. */
export const FIELD_MM = 0.4;
export const REGIMES = Object.freeze(['cumulus', 'strato', 'storm', 'breaking']);
export const LANDS = Object.freeze(['downs', 'sea', 'mountains']);
export const REGIME_NAMES = Object.freeze({ cumulus: 'Cumulus', strato: 'Stratocumulus', storm: 'Storm', breaking: 'Breaking light' });
export const LAND_NAMES = Object.freeze({ downs: 'Downs', sea: 'Sea', mountains: 'Mountains' });

// ---------------------------------------------------------------------------------------------
// Small maths and deterministic noise (as the proof)
// ---------------------------------------------------------------------------------------------
export const clamp01 = x => (x < 0 ? 0 : x > 1 ? 1 : x);
export const smooth = (e0, e1, x) => { const t = clamp01((x - e0) / (e1 - e0)); return t * t * (3 - 2 * t); };
function hash2(ix, iy, seed) {
  let h = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
function vnoise(x, y, seed) {
  const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy, seed), b = hash2(ix + 1, iy, seed), c = hash2(ix, iy + 1, seed), d = hash2(ix + 1, iy + 1, seed);
  const ab = a + (b - a) * u, cd = c + (d - c) * u;
  return ab + (cd - ab) * v;
}
export function fbm(x, y, seed, oct = 4) {
  let s = 0, a = 0.5, f = 1, n = 0;
  for (let o = 0; o < oct; o++) { s += a * (vnoise(x * f, y * f, seed + o * 31) * 2 - 1); n += a; a *= 0.5; f *= 2.07; }
  return s / n;
}
function rng(seed) { let s = (seed * 9301 + 49297) % 233280 || 1; return () => (s = (s * 16807) % 2147483647) / 2147483647; }
/** Well-mixed seeded generator for the postcards (mulberry32 over a hashed seed). */
export function srng(seed) {
  let a = Math.imul((seed | 0) ^ 0x9e3779b9, 0x85ebca6b) ^ 0xc2b2ae35;
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

export function mixOf(parts, scale = 1) {
  const c = new Array(NK).fill(0);
  let sum = 0;
  for (const v of Object.values(parts)) sum += v;
  for (const [k, v] of Object.entries(parts)) {
    if (!(k in IDX)) throw new Error(`unknown paint ${k}`);
    c[IDX[k]] = (v / (sum || 1)) * scale;
  }
  return c;
}
const mixLerp = (a, b, t) => { const u = clamp01(t); return a.map((v, i) => v * (1 - u) + b[i] * u); };
const scaleMix = (a, s) => a.map(v => v * s);
const ZEROS = Object.freeze(new Array(NK).fill(0));

/** A seed typed by a person: digits are used as they are, anything else is hashed to a positive integer. */
export function seedOf(text) {
  const s = String(text ?? '').trim();
  if (/^\d{1,9}$/.test(s)) return Math.max(1, Number(s));
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return ((h >>> 0) % 999999999) + 1;
}

// ---------------------------------------------------------------------------------------------
// Cloud field: interlocking clusters of overlapping lobes -> coverage C, shade S, lit L
// ---------------------------------------------------------------------------------------------
const LIGHT = (() => { const v = [-0.55, -0.62, 0.56]; const m = Math.hypot(...v); return v.map(x => x / m); })();

function cumulus({ cx, base, width, height, seed, tower = 0.5, towerX = 0, dist = 0, lobes = 18, flatness = 1, ragged = 1, aspect = 1 }) {
  const r = rng(seed);
  const blobs = [];
  const nBase = Math.max(3, Math.round(Math.max(lobes * 0.35, width / (height * 0.42 * aspect))));
  for (let i = 0; i < nBase; i++) {
    const u = nBase === 1 ? 0.5 : i / (nBase - 1);
    const x = cx + (u - 0.5) * width * 0.82 + (r() - 0.5) * width * 0.08;
    const rad = height * (0.26 + 0.16 * r()) * (1 - 0.35 * Math.abs(u - 0.5) * 2);
    blobs.push({ x, y: base - rad * (0.55 + 0.2 * r()), r: rad });
  }
  const nUp = Math.max(2, lobes - Math.round(lobes * 0.35));
  const tx = cx + towerX * width;
  for (let i = 0; i < nUp; i++) {
    const t = (i + r() * 0.8) / nUp;
    const spread = width * 0.42 * (1 - t * (0.55 + 0.35 * tower));
    const x = tx + (cx - tx) * (1 - t) + (r() * 2 - 1) * spread;
    const rad = height * (0.30 - 0.17 * t) * (0.75 + 0.5 * r());
    const y = base - height * (0.32 + t * 0.62) * (0.85 + 0.25 * r()) + rad * 0.5;
    blobs.push({ x, y, r: rad });
  }
  const big = blobs.slice();
  for (const b of big) {
    const k = 2 + Math.floor(r() * 3);
    for (let i = 0; i < k; i++) {
      const ang = (-Math.PI / 2) + (r() * 2 - 1) * 1.25;
      const rr = b.r * (0.28 + 0.22 * r());
      const d = b.r * (0.78 + 0.12 * r());
      const y = b.y + Math.sin(ang) * d;
      if (y > base - rr * 0.9) continue;
      blobs.push({ x: b.x + Math.cos(ang) * d * aspect, y, r: rr });
    }
  }
  if (aspect !== 1) for (const b of blobs) { b.rx = b.r * aspect * (0.8 + 0.4 * r()); b.ry = b.r; }
  return { kind: 'cumulus', blobs, base, height, width, cx, dist, seed, flatness, ragged };
}

function bank({ x0, x1, y, thick, seed, dist = 0.5, slant = 0, lumps = 9, ragged = 1, shade = 0.7 }) {
  const r = rng(seed);
  const blobs = [];
  for (let i = 0; i < lumps; i++) {
    const u = (i + r() * 0.9) / lumps;
    const x = x0 + (x1 - x0) * u;
    const rx = (x1 - x0) / lumps * (0.9 + 0.9 * r());
    const ry = thick * (0.35 + 0.45 * r()) * (1 - 0.4 * Math.abs(u - 0.5));
    blobs.push({ x, y: y + slant * (u - 0.5) + (r() - 0.5) * thick * 0.4, rx, ry });
  }
  return { kind: 'bank', blobs, base: y + thick * 0.45, height: thick, width: x1 - x0, cx: (x0 + x1) / 2, dist, seed, ragged, shade };
}

export function buildField(clusters, { seed = 1, sun = null, bellyK = 0.4, sunReach = 40, lightDir = null, cell = FIELD_MM } = {}) {
  const w = Math.round(W_MM / cell), h = Math.round(H_MM / cell), n = w * h;
  const C = new Float32Array(n), S = new Float32Array(n), L = new Float32Array(n), B = new Float32Array(n);
  const cc = new Float32Array(n), cz = new Float32Array(n), cl = new Float32Array(n);
  for (const cl0 of clusters) {
    cc.fill(0); cz.fill(-1e9);
    let bx0 = 1e9, bx1 = -1e9, by0 = 1e9, by1 = -1e9;
    for (const b of cl0.blobs) {
      const rx = b.rx ?? b.r, ry = b.ry ?? b.r;
      const pad = 1.35;
      const x0 = Math.max(0, Math.floor((b.x - rx * pad) / cell)), x1 = Math.min(w - 1, Math.ceil((b.x + rx * pad) / cell));
      const y0 = Math.max(0, Math.floor((b.y - ry * pad) / cell)), y1 = Math.min(h - 1, Math.ceil((b.y + ry * pad) / cell));
      if (x1 < x0 || y1 < y0) continue;
      bx0 = Math.min(bx0, x0); bx1 = Math.max(bx1, x1); by0 = Math.min(by0, y0); by1 = Math.max(by1, y1);
      const sc = Math.max(4, Math.min(rx, ry));
      for (let j = y0; j <= y1; j++) {
        const ym = (j + 0.5) * cell;
        for (let i = x0; i <= x1; i++) {
          const xm = (i + 0.5) * cell;
          const dx = (xm - b.x) / rx, dy = (ym - b.y) / ry;
          const d = Math.sqrt(dx * dx + dy * dy);
          if (d > pad) continue;
          const warp = cl0.ragged * (0.16 * fbm(xm / (sc * 0.55), ym / (sc * 0.55), cl0.seed + 7, 3) + 0.07 * fbm(xm / 1.6, ym / 1.6, cl0.seed + 13, 2));
          const cov = smooth(1.0 + warp, 0.80 + warp, d);
          if (cov <= 0) continue;
          const q = j * w + i;
          if (cov > cc[q]) cc[q] = cov;
          const nz = Math.sqrt(Math.max(0, 1 - Math.min(1, d) ** 2));
          const z = nz * Math.min(rx, ry);
          if (z > cz[q]) {
            cz[q] = z;
            const nx = dx * 0.85, ny = dy * 0.85;
            const m = Math.hypot(nx, ny, nz) || 1;
            let lx = (lightDir ?? LIGHT)[0], ly = (lightDir ?? LIGHT)[1], lz = (lightDir ?? LIGHT)[2];
            if (sun) {
              const vx = (sun[0] - xm) / sunReach, vy = (sun[1] - ym) / sunReach, vz = 0.45, vm = Math.hypot(vx, vy, vz);
              lx = vx / vm; ly = vy / vm; lz = vz / vm;
            }
            cl[q] = Math.max(0, (nx * lx + ny * ly + nz * lz) / m);
          }
        }
      }
    }
    if (bx1 < bx0) continue;
    const dist = cl0.dist;
    // crevices between lobes: a point lower than the cloud's surface around it is shaded by the lobes beside it
    // (the dark folds of a cauliflower head); measured against the lobe heights blurred over a fifth of the cloud
    const crev = cl0.kind === 'cumulus' ? creviceField(cc, cz, w, h, bx0, bx1, by0, by1, Math.max(1.2, cl0.height * 0.16) / cell, cl0.height * 0.1) : null;
    for (let j = by0; j <= by1; j++) {
      const ym = (j + 0.5) * cell;
      for (let i = bx0; i <= bx1; i++) {
        const q = j * w + i;
        let cov = cc[q];
        if (cov <= 0) continue;
        const xm = (i + 0.5) * cell;
        const baseY = cl0.base + 0.9 * fbm(xm / 9, cl0.seed * 0.1, cl0.seed + 3, 2) * (cl0.kind === 'bank' ? 1.5 : 1);
        if (cl0.kind === 'cumulus') cov *= smooth(baseY + 1.6, baseY - 1.4, ym);
        if (cov <= 0) continue;
        const lit = cl[q];
        const belly = cl0.kind === 'cumulus' ? smooth(baseY - cl0.height * 0.13, baseY - 0.3, ym) : smooth(cl0.base - cl0.height * 0.9, cl0.base, ym);
        const inner = cl0.kind === 'cumulus' ? smooth(baseY - cl0.height * 0.6, baseY - cl0.height * 0.05, ym) : 0;
        const wob = 0.12 * fbm(xm / 7, ym / 7, cl0.seed + 21, 3);
        // the flat base's shadow gives way to lit lobes that bulge down through it, so the light and shadow meet in
        // scallops that follow the lobes rather than along a level line
        let shade = cl0.kind === 'cumulus'
          ? 0.8 * (1 - lit) ** 1.35 + 0.08 * inner + bellyK * belly * (1 - 0.6 * smooth(0.45, 0.85, lit)) + 0.32 * crev[(j - by0) * (bx1 - bx0 + 1) + (i - bx0)] + wob
          : sun ? (cl0.shade ?? 0.7) * 0.4 + 0.6 * (1 - lit) ** 1.3 + wob
            : (cl0.shade ?? 0.7) * (0.35 + 0.65 * belly) + 0.25 * (1 - lit) + wob;
        shade = clamp01(shade) * (1 - 0.45 * dist);
        const a = cov;
        C[q] = 1 - (1 - C[q]) * (1 - a);
        S[q] = S[q] * (1 - a) + shade * a;
        L[q] = L[q] * (1 - a) + lit * (sun ? 1 : 1 - belly) * a;
        B[q] = B[q] * (1 - a) + (cl0.kind === 'cumulus' ? smooth(baseY - cl0.height * 0.3, baseY - 0.5, ym) : 0) * a;
      }
    }
  }
  return { C, S: blurField(S, w, h, 0.6, cell), L: blurField(L, w, h, 0.6, cell), B: blurField(B, w, h, 1.2, cell), w, h, cell };
}

/** 0..1 depth of a fold below the blurred lobe surface, over one cluster's box. */
function creviceField(cc, cz, w, h, x0, x1, y0, y1, rCells, depth) {
  const bw = x1 - x0 + 1, bh = y1 - y0 + 1, z = new Float32Array(bw * bh), out = new Float32Array(bw * bh);
  let zmin = Infinity;
  for (let j = 0; j < bh; j++) for (let i = 0; i < bw; i++) { const q = (y0 + j) * w + x0 + i; if (cc[q] > 0 && cz[q] > -1e8) zmin = Math.min(zmin, cz[q]); }
  if (!Number.isFinite(zmin)) return out;
  for (let j = 0; j < bh; j++) for (let i = 0; i < bw; i++) { const q = (y0 + j) * w + x0 + i; z[j * bw + i] = cc[q] > 0 && cz[q] > -1e8 ? cz[q] : zmin; }
  const zb = blurBox(z, bw, bh, Math.max(1, Math.round(rCells)));
  for (let k = 0; k < z.length; k++) out[k] = smooth(0, depth, zb[k] - z[k]);
  return out;
}
function blurBox(F, w, h, r) {
  const tmp = new Float32Array(F.length), out = new Float32Array(F.length);
  for (let j = 0; j < h; j++) {
    let s = 0; const row = j * w;
    for (let i = -r; i <= r; i++) s += F[row + Math.max(0, Math.min(w - 1, i))];
    for (let i = 0; i < w; i++) { tmp[row + i] = s / (2 * r + 1); s += F[row + Math.min(w - 1, i + r + 1)] - F[row + Math.max(0, i - r)]; }
  }
  for (let i = 0; i < w; i++) {
    let s = 0;
    for (let j = -r; j <= r; j++) s += tmp[Math.max(0, Math.min(h - 1, j)) * w + i];
    for (let j = 0; j < h; j++) { out[j * w + i] = s / (2 * r + 1); s += tmp[Math.min(h - 1, j + r + 1) * w + i] - tmp[Math.max(0, j - r) * w + i]; }
  }
  return out;
}

function sampleMm(F, w, h, cell, xm, ym) {
  const x = xm / cell - 0.5, y = ym / cell - 0.5;
  if (x < 0 || y < 0 || x > w - 1 || y > h - 1) {
    const xi = Math.max(0, Math.min(w - 1, Math.round(x))), yi = Math.max(0, Math.min(h - 1, Math.round(y)));
    return F[yi * w + xi];
  }
  const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
  const i1 = Math.min(w - 1, ix + 1), j1 = Math.min(h - 1, iy + 1);
  const a = F[iy * w + ix], b = F[iy * w + i1], c = F[j1 * w + ix], d = F[j1 * w + i1];
  return (a + (b - a) * fx) + ((c + (d - c) * fx) - (a + (b - a) * fx)) * fy;
}

function blurField(F, w, h, rMm, cell) {
  const r = Math.max(1, Math.round(rMm / cell));
  const tmp = new Float32Array(F.length), out = new Float32Array(F.length);
  for (let j = 0; j < h; j++) {
    let s = 0; const row = j * w;
    for (let i = -r; i <= r; i++) s += F[row + Math.max(0, Math.min(w - 1, i))];
    for (let i = 0; i < w; i++) {
      tmp[row + i] = s / (2 * r + 1);
      s += F[row + Math.min(w - 1, i + r + 1)] - F[row + Math.max(0, i - r)];
    }
  }
  for (let i = 0; i < w; i++) {
    let s = 0;
    for (let j = -r; j <= r; j++) s += tmp[Math.max(0, Math.min(h - 1, j)) * w + i];
    for (let j = 0; j < h; j++) {
      out[j * w + i] = s / (2 * r + 1);
      s += tmp[Math.min(h - 1, j + r + 1) * w + i] - tmp[Math.max(0, j - r) * w + i];
    }
  }
  return out;
}

/** Two Chaikin corner-cutting passes: marching-squares chords become genuinely curved brush paths. */
export function chaikin(line, passes = 2) {
  let sm = line;
  for (let pass = 0; pass < passes && sm.length >= 3; pass++) {
    const next = [sm[0]];
    for (let q = 0; q < sm.length - 1; q++) {
      const [x0, y0] = sm[q], [x1, y1] = sm[q + 1];
      next.push([0.75 * x0 + 0.25 * x1, 0.75 * y0 + 0.25 * y1]);
      next.push([0.25 * x0 + 0.75 * x1, 0.25 * y0 + 0.75 * y1]);
    }
    next.push(sm[sm.length - 1]);
    sm = next;
  }
  return sm;
}

/** Marching-squares iso-contours of a mm-space field fn at `level`, chained, then Chaikin-smoothed. */
export function contours(fn, level, { g = 1, x0 = -2, x1 = W_MM + 2, y0 = -2, y1 = H_MM + 2, minLen = 5 } = {}) {
  const nx = Math.ceil((x1 - x0) / g) + 1, ny = Math.ceil((y1 - y0) / g) + 1;
  const v = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) v[j * nx + i] = fn(x0 + i * g, y0 + j * g) - level;
  const segs = [];
  const interp = (ax, ay, va, bx, by, vb) => { const t = va / (va - vb); return [ax + (bx - ax) * t, ay + (by - ay) * t]; };
  for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    const a = v[j * nx + i], b = v[j * nx + i + 1], c = v[(j + 1) * nx + i + 1], d = v[(j + 1) * nx + i];
    const X = x0 + i * g, Y = y0 + j * g;
    const e = [];
    if ((a > 0) !== (b > 0)) e.push(interp(X, Y, a, X + g, Y, b));
    if ((b > 0) !== (c > 0)) e.push(interp(X + g, Y, b, X + g, Y + g, c));
    if ((c > 0) !== (d > 0)) e.push(interp(X + g, Y + g, c, X, Y + g, d));
    if ((d > 0) !== (a > 0)) e.push(interp(X, Y + g, d, X, Y, a));
    if (e.length === 2) segs.push([e[0], e[1]]);
    else if (e.length === 4) { segs.push([e[0], e[1]]); segs.push([e[2], e[3]]); }
  }
  const key = p => `${Math.round(p[0] * 1000)},${Math.round(p[1] * 1000)}`;
  const adj = new Map();
  segs.forEach((s, k) => { for (const p of s) { const kk = key(p); if (!adj.has(kk)) adj.set(kk, []); adj.get(kk).push(k); } });
  const used = new Uint8Array(segs.length);
  const lines = [];
  for (let k = 0; k < segs.length; k++) {
    if (used[k]) continue;
    used[k] = 1;
    const line = [segs[k][0], segs[k][1]];
    for (const dirEnd of [1, 0]) {
      for (;;) {
        const end = dirEnd ? line[line.length - 1] : line[0];
        const nb = (adj.get(key(end)) ?? []).find(q => !used[q]);
        if (nb == null) break;
        used[nb] = 1;
        const s = segs[nb];
        const nxt = key(s[0]) === key(end) ? s[1] : s[0];
        if (dirEnd) line.push(nxt); else line.unshift(nxt);
      }
    }
    let len = 0;
    for (let q = 1; q < line.length; q++) len += Math.hypot(line[q][0] - line[q - 1][0], line[q][1] - line[q - 1][1]);
    // a contour through a grid vertex repeats the vertex; drop repeats before smoothing
    if (len >= minLen) lines.push(chaikin(line.filter((q, i) => i === 0 || Math.hypot(q[0] - line[i - 1][0], q[1] - line[i - 1][1]) > 1e-6), 2));
  }
  return lines;
}

function splitStrokes(line, { lenMm = 30, overlapMm = 4, stepMm = 0.6, seed = 1 } = {}) {
  const r = rng(seed);
  const pts = [line[0]];
  let acc = 0;
  for (let q = 1; q < line.length; q++) {
    acc += Math.hypot(line[q][0] - line[q - 1][0], line[q][1] - line[q - 1][1]);
    if (acc >= stepMm) { pts.push(line[q]); acc = 0; }
  }
  const out = [];
  let i = 0;
  while (i < pts.length - 1) {
    const L = Math.max(3, Math.round(lenMm * (0.7 + 0.6 * r()) / stepMm));
    const j = Math.min(pts.length - 1, i + L);
    out.push(pts.slice(i, j + 1));
    if (j >= pts.length - 1) break;
    i = Math.max(i + 1, j - Math.round(overlapMm / stepMm));
  }
  return out;
}

function hand(pts, { amp = 1.2, phase = 0, per = 6 } = {}) {
  const out = [];
  for (let s = 0; s < pts.length - 1; s++) {
    const [x0, y0, p0 = 0.8] = pts[s], [x1, y1, p1 = 0.8] = pts[s + 1];
    const n = s === pts.length - 2 ? per : per - 1;
    for (let k = 0; k <= n; k++) {
      const t = k / per, u = (s + t) / (pts.length - 1);
      const wob = amp * (0.65 * Math.sin(u * 15.7 + phase) + 0.35 * Math.sin(u * 37.1 + phase * 2.3));
      const dx = x1 - x0, dy = y1 - y0, len = Math.hypot(dx, dy) || 1;
      out.push([x0 + dx * t - dy / len * wob, y0 + dy * t + dx / len * wob, p0 + (p1 - p0) * t]);
    }
  }
  return out;
}

function fieldAccess(F) {
  const { w, h, cell } = F;
  const Cb = blurField(F.C, w, h, 1.4, cell);
  const Cnear = blurField(F.C, w, h, 6, cell);
  return {
    C: (x, y) => sampleMm(Cb, w, h, cell, x, y),
    Cn: (x, y) => sampleMm(Cnear, w, h, cell, x, y),
    S: (x, y) => sampleMm(F.S, w, h, cell, x, y),
    L: (x, y) => sampleMm(F.L, w, h, cell, x, y),
    B: (x, y) => sampleMm(F.B, w, h, cell, x, y),
    // the grids C, L and S are sampled from, for a mask made on the GPU (blot-mask.mjs)
    grid: { w, h, cell, C: Cb, L: F.L, S: F.S },
  };
}

function carveField(F, maskFn) {
  const { w, h, C, cell } = F;
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) C[j * w + i] *= maskFn((i + 0.5) * cell, (j + 0.5) * cell);
  return F;
}

function ridgeProfile(base, peaks, seed, { rough = 2.2, scale = 7 } = {}) {
  return x => {
    let y = base;
    for (const [px, ph, pw] of peaks) y -= ph * Math.exp(-(((x - px) / pw) ** 2));
    const n = 1 - Math.abs(fbm(x / scale, 0.5, seed, 4));
    return y - rough * n + 0.6 * fbm(x / 1.8, 1.3, seed + 1, 2);
  };
}

// ---------------------------------------------------------------------------------------------
// The spec: regime, landscape, sun, wind, horizon, palette and cloud population from a seed
// ---------------------------------------------------------------------------------------------
const REGIME_DRAW = ['cumulus', 'strato', 'storm', 'breaking', 'cumulus', 'strato'];

/**
 * Draw a sky from `seed`. `regime` / `land` ('auto' or a name) override the seed's own choice without changing
 * any other draw, so Auto and an explicit choice of the same regime give the same sky.
 */
export function makeSpec(seed, { regime: wantRegime = 'auto', land: wantLand = 'auto' } = {}) {
  seed = Math.max(1, Math.floor(Number(seed) || 1));
  const r = srng(seed * 7919 + 17);
  const pick = a => a[Math.floor(r() * a.length)];
  const lerp = (a, b) => a + (b - a) * r();
  const drawn = REGIME_DRAW[Math.floor(r() * REGIME_DRAW.length)];
  const regime = REGIMES.includes(wantRegime) ? wantRegime : drawn;
  const stormy = regime === 'storm' || regime === 'breaking';
  const horizon = lerp(84, 104);
  const landDrawn = stormy ? pick(['mountains', 'mountains', 'downs', 'sea']) : pick(['downs', 'downs', 'sea', 'mountains']);
  const land = LANDS.includes(wantLand) ? wantLand : landDrawn;
  const sunX = lerp(25, 155);
  const sunY = regime === 'breaking' ? lerp(24, Math.min(50, horizon - 30)) : regime === 'storm' ? horizon - lerp(4, 18) : lerp(-60, -10);
  const wind = lerp(4, 13) * (r() < 0.5 ? -1 : 1);
  const warmth = r(), storminess = stormy ? lerp(0.55, 1) : lerp(0, 0.5);
  const bluePick = pick([{ cerulean: 0.45, ultramarine: 0.35, phthaloblue: 0.2 }, { ultramarine: 0.55, cerulean: 0.3, paynes: 0.15 }, { cerulean: 0.55, phthaloblue: 0.3, ultramarine: 0.15 }]);
  const scale = lerp(0.75, 1.25);
  const clusters = makeClusters(regime, horizon, scale, r, seed);
  return { seed, regime, stormy, horizon, land, sun: [sunX, sunY], wind, warmth, storminess, bluePick, scale, clusters };
}

/** Sun direction as a painter would describe it: azimuth across the view (left negative) and altitude. */
export function sunAngles(spec) {
  const [sx, sy] = spec.sun;
  const azimuth = Math.round((sx - W_MM / 2) / (W_MM / 2) * 50);
  const altitude = Math.round(Math.atan2(spec.horizon - sy, 110) * 180 / Math.PI);
  return { azimuth, altitude };
}

function makeClusters(regime, horizon, scale, r, seed) {
  const lerp = (a, b) => a + (b - a) * r();
  const out = [];
  let sd = seed * 100 + 1;
  const persp = base => clamp01((horizon - base) / horizon);
  const flatClump = (cx, base, width) => {
    const p = persp(base);
    return cumulus({ cx, base, width: width * (0.5 + 0.5 * p) * scale, height: (4 + 18 * p) * scale, seed: sd++, dist: 1 - p, lobes: 10 + Math.round(8 * p), tower: 0.25 * p, ragged: lerp(1.4, 1.8), aspect: 1.25 + 1.5 * (1 - p) });
  };
  if (regime === 'cumulus') {
    const nBig = 1 + (r() < 0.45 ? 1 : 0);
    for (let i = 0; i < nBig; i++) {
      const base = lerp(42, Math.min(66, horizon - 22));
      out.push(cumulus({ cx: lerp(30, 150), base, width: lerp(60, 100) * scale, height: lerp(32, 58) * scale * (nBig > 1 ? 0.8 : 1), seed: sd++, dist: 0.05 * i, lobes: 22 + Math.round(8 * r()), tower: lerp(0.4, 0.85), towerX: lerp(-0.2, 0.2), ragged: lerp(1, 1.4), aspect: lerp(1, 1.25) }));
    }
    const nMid = 1 + Math.floor(r() * 3);
    for (let i = 0; i < nMid; i++) {
      const base = horizon - lerp(14, 30);
      out.unshift(cumulus({ cx: lerp(0, 180), base, width: lerp(36, 64) * scale, height: lerp(14, 28) * scale, seed: sd++, dist: 0.35, lobes: 14 + Math.round(6 * r()), tower: lerp(0.2, 0.6), ragged: 1.2, aspect: lerp(1.1, 1.6) }));
    }
    const nFar = 2 + Math.floor(r() * 3);
    for (let i = 0; i < nFar; i++) out.unshift(flatClump(lerp(-10, 190), horizon - lerp(3, 12), lerp(30, 70)));
    if (r() < 0.5) out.push(bank({ x0: lerp(-20, 90), x1: lerp(120, 200), y: lerp(8, 20), thick: lerp(5, 9), seed: sd++, dist: 0.2, lumps: 7, slant: lerp(-6, 6), ragged: 1.6, shade: 0.45 }));
  } else if (regime === 'strato') {
    if (r() < 0.7) out.push(bank({ x0: -20, x1: lerp(90, 200), y: lerp(2, 10), thick: lerp(10, 18), seed: sd++, dist: 0, lumps: 7, slant: lerp(-8, 10), ragged: 1.8, shade: 0.7 }));
    for (let y = lerp(26, 36); y < horizon - 3; y += lerp(11, 16) * (0.45 + 0.55 * persp(y))) {
      const n = 1 + (r() < 0.6 ? 1 : 0);
      for (let i = 0; i < n; i++) out.push(flatClump(lerp(-10, 190), y, lerp(60, 110)));
    }
  } else {
    out.push(bank({ x0: -20, x1: 200, y: lerp(4, 12), thick: lerp(26, 38), seed: sd++, dist: 0, lumps: 11 + Math.floor(r() * 5), slant: lerp(-14, 14), ragged: lerp(2, 2.6), shade: 0.75 }));
    const nRoll = 2 + Math.floor(r() * 2);
    for (let i = 0; i < nRoll; i++) {
      out.push(cumulus({ cx: lerp(10, 170), base: lerp(32, Math.min(54, horizon - 26)), width: lerp(50, 90) * scale, height: lerp(16, 28) * scale, seed: sd++, dist: 0.1 + 0.05 * i, lobes: 14 + Math.floor(r() * 5), tower: lerp(0, 0.25), ragged: 1.6, aspect: lerp(1.4, 1.9) }));
    }
    const nFrag = 1 + Math.floor(r() * 3);
    for (let i = 0; i < nFrag; i++) out.push(flatClump(lerp(0, 180), horizon - lerp(6, 28), lerp(40, 80)));
  }
  return out;
}

/** The spec's own cloud field (coverage, shade, lit), carved for a breaking sky. */
export function skyField(spec, cell = FIELD_MM) {
  const { regime, sun } = spec;
  let F;
  if (spec.stormy) {
    F = buildField(spec.clusters, { sun, bellyK: 0.12, sunReach: regime === 'breaking' ? 38 : 55, cell });
    if (regime === 'breaking') {
      carveField(F, (x, y) => smooth(12, 26, Math.hypot((x - sun[0]) / 1.4, (y - sun[1]) * 1.1) + 11 * fbm(x / 10, y / 10, spec.seed + 4700, 3) + 3 * fbm(x / 3, y / 3, spec.seed + 4701, 2)));
    }
  } else {
    // side light: one flank of each tower turns into shadow, so the form reads, not just a dark base
    const dx = (sun[0] - 90) / 90, side = (dx < 0 ? -1 : 1) * Math.max(0.6, Math.min(0.95, Math.abs(dx) * 1.3));
    const v = [side, -0.62, 0.5], m = Math.hypot(...v);
    F = buildField(spec.clusters, { lightDir: v.map(c => c / m), cell });
  }
  return F;
}

// ---------------------------------------------------------------------------------------------
// The plan: brush passages as data
// ---------------------------------------------------------------------------------------------
/**
 * Plan the painting of `spec`. Operations, in order:
 *   { op: 'stage', id, label }
 *   { op: 'sweep', brush, pts: [[x, y, p], ...] mm, conc: [NK], water, upright, speed }
 *   { op: 'lift', brush, pts, strength, feather }
 *   { op: 'blot', mask(xm, ym) -> 0..1, tissue (the mask as data, blot-mask.mjs), strength, pigmentShare, looseShare: [NK] }
 *   { op: 'settle', seconds, dt }
 *   { op: 'dry' }
 * Every operation carries `pass`: 'base' for the washes, 'detail' for the fine brushwork painted afterwards on a
 * finer sheet over the dried washes (paint.mjs). A brush is { id, widthMm, flat, seed, depositDepth, wetMix,
 * capacity }; sweeps that share an id share one physical brush (it carries what it picked up from stroke to stroke).
 */
export function planSky(spec, { field = null } = {}) {
  const ops = [];
  let brushes = 0, pass = 'base';
  const F = field ?? skyField(spec);
  const A = fieldAccess(F);
  const { regime, horizon: hz, sun, wind, warmth, storminess, bluePick } = spec;
  // the shade field's own distribution inside the clouds: the shadow passages take its darker part, whatever the light
  const shadeQ = (() => {
    const v = [];
    for (let i = 0; i < F.C.length; i += 3) if (F.C[i] > 0.6) v.push(F.S[i]);
    v.sort((a, b) => a - b);
    return p => (v.length ? v[Math.floor(p * (v.length - 1))] : 0.4 + 0.3 * p);
  })();

  const makeBrush = (widthMm, { flat = false, seed = 1, depositDepth = 0, wetMix = 0.42, capacity = 110 } = {}) =>
    ({ id: brushes++, widthMm, flat, seed, depositDepth, wetMix, capacity });
  const stage = (id, label) => ops.push({ op: 'stage', id, label, pass });
  const sweep = (brush, pts, conc, { water = 0.92, upright = false, speed = 85 } = {}) => {
    if (pts.length < 2) return;
    ops.push({ op: 'sweep', pass, brush, pts: pts.map(([x, y, p = 0.9]) => [x, y, Math.max(0, Math.min(1.2, p))]), conc: conc.slice(), water, upright, speed });
  };
  const settle = (seconds, dt = 1) => ops.push({ op: 'settle', pass, seconds, dt });
  const dryAll = () => ops.push({ op: 'dry', pass });
  const lift = (widthMm, pts, { flat = false, strength = 0.9, feather = 0.5, seed = 10 } = {}) =>
    ops.push({ op: 'lift', pass, brush: makeBrush(widthMm, { flat, seed }), pts: pts.map(([x, y, p = 0.9]) => [x, y, p]), strength, feather });
  // where the tissue touches: lit crowns, smooth(C) * smooth(L) * (1 - smooth(S)) over the edges in `where` ({ C, L, S:
  // [e0, e1] }), crumpled. `mask` is the CPU's; `tissue` the same mask as data, for the GPU (blot-mask.mjs).
  const tissueBlot = (where, { strength = 0.9, pigmentShare = 0.85, seed = 5, loose = 0.5 } = {}) => {
    const looseShare = PIG_KEYS.map(k => (['phthaloblue', 'rose', 'hansa'].includes(k) ? loose * 0.4 : loose));
    const maskFn = (x, y) => smooth(where.C[0], where.C[1], A.C(x, y)) * smooth(where.L[0], where.L[1], A.L(x, y)) * (1 - smooth(where.S[0], where.S[1], A.S(x, y)));
    const mask = (xm, ym) => {
      const v = maskFn(xm, ym);
      if (v <= 0) return 0;
      // crumpled tissue: creased ridges touch, folds do not
      const cr = 0.5 + 0.5 * fbm(xm / 2.2, ym / 2.2, seed, 3);
      const ridge = 1 - Math.abs(fbm(xm / 5.5, ym / 5.5, seed + 9, 2));
      return clamp01(v * (0.45 + 0.55 * smooth(0.25, 0.75, cr * 0.6 + ridge * 0.5)));
    };
    ops.push({ op: 'blot', pass, mask, tissue: { grid: A.grid, C: where.C.slice(), L: where.L.slice(), S: where.S.slice(), seed }, strength, pigmentShare, looseShare });
  };
  /** Fine brushwork: painted after the washes, on the finer sheet. */
  const detail = fn => { const was = pass; pass = 'detail'; try { fn(); } finally { pass = was; } };

  /**
   * Rows of a brush across the sheet, pressed where weightFn is high and lifted where it is not. `clear` (mm) keeps
   * the brush's own half-width clear of anything clearFn marks (a cloud): the row stops while the bristles, not just
   * the centre line, are still outside it, so its end never bites a square notch into the shape. Row ends taper.
   */
  function scanRows(brush, weightFn, concFn, {
    y0 = -4, y1 = H_MM + 4, pitch = 6, slope = 0, jitter = 1.2, seed = 1, minW = 0.22, pMin = 0.3, pMax = 0.95,
    water = 0.9, speed = 85, minLen = 4, x0 = -6, x1 = W_MM + 6, maxLen = 1e9, clear = 0, clearFn = null, taper = 2.5,
  } = {}) {
    const r = rng(seed);
    let row = 0;
    const ring = clear > 0 ? [0, 1, 2, 3, 4, 5, 6, 7].map(k => [Math.cos(k * Math.PI / 4) * clear, Math.sin(k * Math.PI / 4) * clear]) : null;
    for (let y = y0; y <= y1; y += pitch * (0.85 + 0.3 * r()), row++) {
      const rev = row % 2 === 1;
      const ph = r() * 6.28;
      const xs = [];
      for (let x = x0; x <= x1; x += 1.0) xs.push(x);
      if (rev) xs.reverse();
      let seg = [];
      const flush = () => {
        if (seg.length >= 2) {
          const len = Math.hypot(seg[seg.length - 1][0] - seg[0][0], seg[seg.length - 1][1] - seg[0][1]);
          if (len >= minLen) {
            const mid = seg[Math.floor(seg.length / 2)];
            const pts = seg.filter((_, k) => k % 2 === 0 || k === seg.length - 1);
            if (taper > 0 && pts.length > 2) {
              let acc = 0; const along = [0];
              for (let k = 1; k < pts.length; k++) along.push(acc += Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]));
              for (let k = 0; k < pts.length; k++) {
                const inside = pts[k][0] > 0 && pts[k][0] < W_MM;
                const e = Math.min(along[k], acc - along[k]);
                if (inside) pts[k] = [pts[k][0], pts[k][1], pts[k][2] * (0.3 + 0.7 * smooth(0, Math.min(taper, acc / 3), e))];
              }
            }
            sweep(brush, pts, concFn(mid[0], mid[1], pts), { water, speed });
          }
        }
        seg = [];
      };
      for (const x of xs) {
        const yy = y + slope * (x - W_MM / 2) / W_MM + jitter * (0.7 * Math.sin(x / 17 + ph) + 0.3 * Math.sin(x / 6.3 + ph * 1.7));
        let wgt = weightFn(x, yy);
        if (ring && wgt >= minW) { let m = 0; for (const [dx, dy] of ring) m = Math.max(m, clearFn(x + dx, yy + dy)); wgt = Math.min(wgt, 1 - smooth(0.1, 0.28, m)); }
        if (wgt >= minW) {
          seg.push([x, yy, pMin + (pMax - pMin) * smooth(minW, Math.min(1, minW + 0.45), wgt)]);
          if (seg.length > maxLen) { const tail = seg.slice(-4); flush(); seg = tail; }
        } else flush();
      }
      flush();
    }
  }

  function prewet({ seed = 1, y0 = -8, y1 = H_MM + 8, pitch = 13, passes = 2, slope = 0, soak = 80, water = 0.98, x0 = -12, x1 = W_MM + 12 } = {}) {
    const b = makeBrush(32, { flat: true, seed, depositDepth: 0.34, wetMix: 0.2 });
    for (let pass = 0; pass < passes; pass++) {
      let row = 0;
      for (let y = y0; y <= y1; y += pitch, row++) {
        const rev = (row + pass) % 2 === 1;
        const pts = [];
        for (let k = 0; k <= 16; k++) {
          const u = k / 16, x = rev ? x1 + (x0 - x1) * u : x0 + (x1 - x0) * u;
          pts.push([x, y + slope * (x - W_MM / 2) / W_MM + 1.2 * Math.sin(u * 6.28 + row), 0.95]);
        }
        sweep(b, pts, ZEROS, { water, upright: 'sweep', speed: 95 });
      }
      if (pass < passes - 1) settle(soak, 5);
    }
  }

  /** Strokes along an iso-line of fn, offset `off` mm toward increasing fn (negative: away), in hand-length pieces. */
  function alongContour(fn, level, brush, colFn, { seed, off = 0, y1 = H_MM, lenMm = 22, press = [0.5, 0.85], water = 0.86, speed = 72, g = 0.65, keep = null, minLen = 4, pressAt = null } = {}) {
    contours(fn, level, { g, y1: y1 + 2, minLen }).forEach((line, li) => {
      for (const part of splitStrokes(line, { lenMm, overlapMm: 3, stepMm: 0.6, seed: seed + li })) {
        const pts = [];
        const np = part.length;
        for (let k = 0; k < np; k++) {
          const [x, y] = part[k];
          if (y > y1 || (keep && !keep(x, y))) { if (pts.length >= 3) { flushPts(); } pts.length = 0; continue; }
          // Smooth polyline normal over +/-2 neighbors so concave cusps never flip the offset into shark-fin spikes
          const a = part[Math.max(0, k - 2)], b = part[Math.min(np - 1, k + 2)];
          const tx = b[0] - a[0], ty = b[1] - a[1], tm = Math.hypot(tx, ty) || 1;
          let nx = -ty / tm, ny = tx / tm;
          const gx = fn(x + 1.0, y) - fn(x - 1.0, y), gy = fn(x, y + 1.0) - fn(x, y - 1.0);
          if (nx * gx + ny * gy < 0) { nx = -nx; ny = -ny; }
          const p = (press[0] + (press[1] - press[0]) * (0.5 + 0.5 * fbm(x / 7, y / 7, seed + 3, 2))) * (pressAt ? pressAt(x, y) : 1);
          pts.push([x + nx * off, y + ny * off, p]);
        }
        flushPts();
        function flushPts() {
          if (pts.length < 3) return;
          // Smooth the offset stroke (eliminates residual cusp kinks) and taper landing/lift
          const sm = chaikin(pts.map(([x, y]) => [x, y]), 2);
          const n = sm.length, pn = pts.length;
          const q = sm.map(([x, y], k) => {
            const p0 = pts[Math.min(pn - 1, Math.round(k * (pn - 1) / Math.max(1, n - 1)))][2];
            return [x, y, p0 * (0.35 + 0.65 * smooth(0, 4, Math.min(k, n - 1 - k)))];
          });
          const mid = q[Math.floor(n / 2)];
          sweep(brush, q, colFn(mid[0], mid[1]), { water, speed });
        }
      }
    });
  }

  function cutInSky(skyCol, { yTop = -4, yBot = 92, fadeY0 = 80, fadeY1 = 94, slope = -6, seed = 1, big = 15, small = 7, water = 0.9, open = 0.4, level = 0.3 } = {}) {
    const fade = y => 1 - smooth(fadeY0, fadeY1, y);
    const eb = makeBrush(small, { seed: seed + 4 });
    // the edge: a round carried along every cloud's sky side, its bristles just touching the cloud, then a second
    // carry a brush-width further out that joins it to the open sky; both fade out toward the horizon
    const pressAt = (x, y) => Math.max(0.45, fade(y));
    const keep = (x, y) => fade(y) > 0.05;
    alongContour(A.C, level, eb, skyCol, { seed, off: -small * 0.42, y1: fadeY1, lenMm: 26, press: [0.5, 0.85], water, keep, pressAt });
    alongContour(A.C, level, makeBrush(small, { seed: seed + 5 }), skyCol, { seed: seed + 900, off: -small * 1.15, y1: fadeY1, lenMm: 30, press: [0.55, 0.9], water, keep, pressAt });
    const openW = (x, y) => (1 - smooth(0.08, open, A.Cn(x, y))) * fade(y);
    const bayW = (x, y) => (1 - smooth(0.08, 0.3, A.C(x, y))) * smooth(open * 0.6, open + 0.25, A.Cn(x, y)) * fade(y);
    scanRows(makeBrush(big, { seed }), openW, skyCol, { y0: yTop, y1: yBot, pitch: big * 0.52, slope, seed: seed + 1, minW: 0.28, water, minLen: 5, clear: big * 0.34, clearFn: A.C });
    scanRows(makeBrush(small, { seed: seed + 2 }), bayW, skyCol, { y0: yTop, y1: yBot, pitch: small * 0.55, slope, seed: seed + 3, minW: 0.32, pMin: 0.32, water, minLen: 3, jitter: 0.7, clear: small * 0.26, clearFn: A.C });
  }

  function wetCloudBodies({ seed = 1, width = 12, slope = -4, y0 = 0, y1 = 96, cMin = 0.55, sMin = 0.24 } = {}) {
    // only where the shadow will go: the lit lobes stay dry, so light meets shadow along their found edges
    scanRows(makeBrush(width, { seed }), (x, y) => smooth(cMin, cMin + 0.25, A.C(x, y)) * smooth(sMin, sMin + 0.22, A.S(x, y)), () => ZEROS,
      { y0, y1, pitch: width * 0.55, slope, seed: seed + 1, minW: 0.3, pMin: 0.4, pMax: 0.9, water: 0.85, minLen: 2 });
  }

  function softenEdges({ seed = 1, width = 6, slope = -4, y0 = 0, y1 = 96, sMin = 0.3 } = {}) {
    const edgeW = (x, y) => smooth(0.12, 0.4, A.C(x, y)) * (1 - smooth(0.55, 0.85, A.C(x, y))) * smooth(sMin, sMin + 0.3, A.S(x, y));
    scanRows(makeBrush(width, { seed }), edgeW, () => ZEROS, { y0, y1, pitch: width * 0.6, slope, seed: seed + 1, minW: 0.3, water: 0.7, minLen: 2 });
  }

  /**
   * Model the shadow side of the clouds as a painter does: carry the brush along the edge where light turns to
   * shadow (an iso-line of the shade field inside the cloud, so it scallops round each lobe), on its dark side,
   * then work round the form inside it with strokes along nested shade contours, each a little darker.
   */
  function modelShadows(col, { seed, level, width, y1, water = 0.84, press = [0.45, 0.85], rings = 3 }) {
    const Sc = (x, y) => A.S(x, y) * smooth(0.38, 0.68, A.C(x, y));
    alongContour(Sc, level, makeBrush(width, { seed, wetMix: 0.5 }), col, { seed: seed + 7, off: width * 0.42, y1, lenMm: 18, press, water, speed: 70, g: 0.6, minLen: 5 });
    const fb = makeBrush(width * 1.5, { seed: seed + 1, wetMix: 0.5 });
    const top = Math.max(level + 0.08, shadeQ(0.985));
    for (let k = 1; k <= rings; k++) {
      const lv = level + (top - level) * k / (rings + 0.6);
      alongContour(Sc, lv, fb, (x, y) => scaleMix(col(x, y), 0.85 + 0.12 * k), { seed: seed + 100 * k, y1, lenMm: 22, press: [0.55, 0.85], water, speed: 75, g: 0.7, minLen: 3 });
    }
  }

  function fillBelow(prof, conc, { width = 10, edge = null, y0, y1, seed = 1, water = 0.88, pitch = null, extra = null, slope = 0, minLen = 3, x0 = -6, x1 = W_MM + 6 } = {}) {
    const ew = edge ?? Math.min(6, width * 0.6);
    const eb = makeBrush(ew, { seed: seed + 7 });
    const r = rng(seed + 9);
    const line = [];
    for (let x = x0; x <= x1; x += 1.2) line.push([x, prof(x)]);
    for (const part of splitStrokes(line, { lenMm: 34, overlapMm: 4, stepMm: 1.2, seed })) {
      const pts = part.map(([x, y]) => [x, y + ew * 0.42, 0.7 + 0.25 * r()]);
      const mid = pts[Math.floor(pts.length / 2)];
      sweep(eb, pts, conc(mid[0], mid[1]), { water, speed: 70 });
    }
    scanRows(makeBrush(width, { seed }), (x, y) => smooth(ew * 0.5, ew * 0.9, y - prof(x)) * (extra ? extra(x, y) : 1), conc,
      { y0, y1, pitch: pitch ?? width * 0.55, slope, seed: seed + 1, minW: 0.3, pMin: 0.35, pMax: 0.95, water, minLen, jitter: 0.3, x0, x1 });
  }

  function fillBelowSealed(prof, conc, { width = 9, edge = 4, y0, y1, seed = 1, water = 0.88, slope = 0, x0 = -6, x1 = W_MM + 6, mistY = null, mistMm = 6 } = {}) {
    const r = rng(seed + 9);
    const line = [];
    for (let x = x0; x <= x1; x += 0.3) line.push([x, prof(x)]);
    const nrm = x => { const d = (prof(x + 0.4) - prof(x - 0.4)) / 0.8, m = Math.hypot(1, d); return [-d / m, 1 / m]; };
    for (const depth of [0.42, 1.05]) {
      const eb = makeBrush(edge, { seed: seed + 7 + depth * 10 });
      for (const part of splitStrokes(line, { lenMm: 54, overlapMm: 6, stepMm: 0.7, seed: seed + Math.round(depth * 10) })) {
        const pts = part.map(([x, y]) => {
          const [nx, ny] = nrm(x);
          const p = 0.8 + 0.08 * fbm(x / 18, 1.5, seed + Math.round(depth * 17), 2);
          return [x + nx * edge * depth, y + ny * edge * depth, p];
        });
        const mid = pts[Math.floor(pts.length / 2)];
        sweep(eb, pts, conc(mid[0], mid[1]), { water, speed: 65 });
      }
    }
    scanRows(makeBrush(width, { seed }), (x, y) => smooth(edge * 0.7, edge * 1.2, y - prof(x)), conc,
      { y0, y1, pitch: width * 0.5, slope, seed: seed + 1, minW: 0.3, pMin: 0.45, pMax: 0.95, water, minLen: 3, jitter: 0.3, x0, x1, taper: 0 });
    if (mistY != null) {
      scanRows(makeBrush(10, { seed: seed + 20, depositDepth: 0.2 }), (x, y) => smooth(mistY - mistMm, mistY, y) * (1 - smooth(mistY + 2, mistY + 5, y)), () => ZEROS,
        { y0: mistY - mistMm - 2, y1: mistY + 4, pitch: 4, slope: 0, seed: seed + 21, minW: 0.25, water: 0.9, minLen: 4, x0, x1 });
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Sky passages
  // ---------------------------------------------------------------------------------------------
  /**
   * Cirrus and mackerel sky lifted out of the dried blue with a damp brush: long hooked mares' tails drawn with the
   * wind, or rows of small lifted dabs. High and thin, so only where the blue is open.
   */
  function highCloud({ seed }) {
    const r = srng(seed);
    const lerp = (a, b) => a + (b - a) * r();
    const open = (x, y) => (1 - smooth(0.05, 0.25, A.Cn(x, y))) * (1 - smooth(hz * 0.45, hz * 0.7, y));
    const kind = r() < 0.55 ? 'cirrus' : 'mackerel';
    const dir = wind < 0 ? -1 : 1;
    if (kind === 'cirrus') {
      const groups = 1 + Math.floor(r() * 3);
      for (let g = 0; g < groups; g++) {
        const gx = lerp(15, 165), gy = lerp(6, hz * 0.4), n = 5 + Math.floor(r() * 7), ang = lerp(-0.35, 0.15);
        for (let k = 0; k < n; k++) {
          const x0 = gx + lerp(-18, 18), y0 = gy + lerp(-6, 6) + k * 1.4, len = lerp(18, 48), hook = lerp(2, 7);
          if (open(x0, y0) < 0.5) continue;
          const pts = [];
          for (let q = 0; q <= 10; q++) {
            const u = q / 10, x = x0 + dir * len * u * Math.cos(ang), y = y0 + len * u * Math.sin(ang) - hook * u * u;
            if (open(x, y) < 0.3) break;
            pts.push([x, y, (0.25 + 0.55 * Math.sin(Math.PI * Math.min(1, u * 1.15)) ** 0.7)]);
          }
          if (pts.length >= 4) lift(lerp(1.2, 2.8), pts, { flat: true, strength: lerp(0.65, 0.85), feather: 0.75, seed: seed + 10 + g * 20 + k });
        }
      }
    } else {
      const rows = 3 + Math.floor(r() * 4), y0 = lerp(8, hz * 0.3), x0 = lerp(10, 90), span = lerp(50, 90), slant = lerp(-0.12, 0.12);
      for (let j = 0; j < rows; j++) {
        const y = y0 + j * lerp(3.2, 4.6), n = 8 + Math.floor(r() * 8);
        for (let i = 0; i < n; i++) {
          const x = x0 + (i + lerp(-0.3, 0.3)) * span / n + j * 2, yy = y + (x - x0) * slant;
          if (open(x, yy) < 0.5) continue;
          const len = lerp(2, 4.5) * (1 - 0.1 * j);
          lift(lerp(1.4, 2.4), [[x - len / 2, yy + lerp(-0.3, 0.3), 0.5], [x + len / 2, yy, 0.8]], { flat: false, strength: 0.7, feather: 0.8, seed: seed + 100 + j * 30 + i });
        }
      }
    }
  }

  /** Soft horizontal haze bands near the horizon: clean water, then a dilute warm grey laid into it. */
  function hazeBands({ seed, warm }) {
    const r = srng(seed);
    const lerp = (a, b) => a + (b - a) * r();
    const wet = makeBrush(10, { seed, depositDepth: 0.2, wetMix: 0.2 });
    const tint = makeBrush(8, { seed: seed + 1, wetMix: 0.6 });
    const bands = 2 + Math.floor(r() * 2);
    for (let b = 0; b < bands; b++) {
      const y = hz - lerp(2.5, 12), x0 = lerp(-10, 60), x1 = x0 + lerp(80, 180), ph = lerp(0, 6);
      const line = k => { const u = k / 14, x = x0 + (x1 - x0) * u; return [x, y + 0.8 * Math.sin(x / 19 + ph), 0.55 + 0.3 * Math.sin(Math.PI * u)]; };
      const pts = Array.from({ length: 15 }, (_, k) => line(k));
      sweep(wet, pts, ZEROS, { water: 0.95, speed: 90 });
      sweep(tint, pts.map(([x, yy, p]) => [x, yy + 0.4, p * 0.8]), mixOf({ rose: 0.3, cerulean: 0.3, ochre: 0.25, paynes: 0.15 }, 0.5 + 0.4 * warm), { water: 0.9, speed: 80 });
    }
  }

  /** Warm light bounced up from the ground into the base of each cumulus: charged wet-in-wet along the bellies. */
  function bouncedLight({ seed, y1 }) {
    const w = (x, y) => A.B(x, y) * smooth(0.45, 0.75, A.C(x, y));
    alongContour(w, 0.45, makeBrush(4.5, { seed, wetMix: 0.6 }), (x, y) => mixOf({ ochre: 0.55, hansa: 0.3, rose: 0.15 }, 0.45 + 0.3 * warmth),
      { seed: seed + 5, off: 1.2, y1, lenMm: 20, press: [0.45, 0.7], water: 0.82, g: 0.7, minLen: 5 });
  }

  function paintStorm({ seed = 1, y1 = 90, slope = -8, level = 0.28, rimMm = 2.4, lit, core, deep, rimGlow, glowWet, waitS = 80, big = 14, dryFacing = true } = {}) {
    const r = rng(seed);
    const fade = y => 1 - smooth(y1 - 5, y1, y);
    const facingOut = (x, y) => {
      const gx = A.Cn(x + 1, y) - A.Cn(x - 1, y), gy = A.Cn(x, y + 1) - A.Cn(x, y - 1), m = Math.hypot(gx, gy);
      if (m < 1e-4) return 0;
      const vx = sun[0] - x, vy = sun[1] - y, vm = Math.hypot(vx, vy) || 1;
      return -(gx * vx + gy * vy) / (m * vm);
    };
    stage('storm-damp', 'Damping the storm bank');
    const wb = makeBrush(14, { seed: seed + 1, depositDepth: 0.34, wetMix: 0.2 });
    scanRows(wb, (x, y) => Math.max(smooth(level + 0.08, level + 0.3, A.C(x, y)),
      smooth(0.06, 0.3, A.Cn(x, y)) * (1 - smooth(level - 0.06, level + 0.08, A.C(x, y))) * (dryFacing ? smooth(0.05, 0.4, -facingOut(x, y)) : 1)) * fade(y),
    () => ZEROS, { y0: -6, y1, pitch: 7, slope, seed: seed + 2, minW: 0.3, pMin: 0.55, water: 0.95, minLen: 2 });
    settle(waitS, 5);
    stage('storm-tone', 'Warm-lit first tone');
    // the first tone carries the light: warm and pale where the bank faces the sun, cool and heavier in its body,
    // and uneven, as a big wet tone always is
    const tone = (x, y) => scaleMix(mixLerp(lit, core, smooth(0.2, 0.85, A.S(x, y)) * 0.75), 0.7 + 0.55 * (0.5 + 0.5 * fbm(x / 16, y / 9, seed + 31, 3)));
    scanRows(makeBrush(big, { seed: seed + 3, wetMix: 0.5 }),
      (x, y) => smooth(level + 0.1, level + 0.3, A.C(x, y)) * (1 - 0.75 * smooth(0.55, 0.9, A.L(x, y)) * (1 - smooth(0.3, 0.6, A.S(x, y)))) * fade(y),
      tone, { y0: -6, y1, pitch: big * 0.55, slope, seed: seed + 4, minW: 0.3, pMin: 0.4, water: 0.88, minLen: 3, jitter: 1.4, maxLen: 18 });
    stage('storm-edge', 'Carrying the edge, leaving a lit rim');
    const eb = makeBrush(6, { seed: seed + 5 });
    let k = 0;
    for (const line of contours(A.C, level, { g: 0.8, y1, minLen: 4 })) {
      for (const part of splitStrokes(line, { lenMm: 16, overlapMm: 2.5, stepMm: 1.2, seed: seed + 6 + (k++) })) {
        const pts = [];
        for (const [x, y] of part) {
          const gx = A.C(x + 0.6, y) - A.C(x - 0.6, y), gy = A.C(x, y + 0.6) - A.C(x, y - 0.6), m = Math.hypot(gx, gy) || 1;
          const f = Math.max(0, facingOut(x, y));
          const inset = 2.7 + rimMm * smooth(0.15, 0.6, f) * (0.6 + 0.8 * r());
          pts.push([x + gx / m * inset, y + gy / m * inset, (0.5 + 0.35 * (0.5 + 0.5 * fbm(x / 8, y / 8, seed + 7, 2))) * (1 - 0.4 * f) * fade(y)]);
        }
        if (pts.length < 3) continue;
        const mid = pts[Math.floor(pts.length / 2)];
        sweep(eb, pts.map(q => [q[0], q[1], Math.max(0.2, q[2])]), tone(mid[0], mid[1]), { water: 0.86, speed: 75 });
      }
    }
    stage('storm-glow', 'Warm light charged into the sunward edges');
    // sunlit lower and sunward edges: a warm glow dropped into the damp tone just inside each edge that faces the sun
    const glowW = (x, y) => smooth(level, level + 0.25, A.C(x, y)) * (1 - smooth(level + 0.35, level + 0.6, A.C(x, y))) * smooth(0.15, 0.55, facingOut(x, y)) * fade(y);
    alongContour(glowW, 0.3, makeBrush(5, { seed: seed + 40, wetMix: 0.6 }), () => glowWet, { seed: seed + 41, off: 0.8, y1, lenMm: 16, press: [0.5, 0.8], water: 0.85, g: 0.8, minLen: 4 });
    stage('storm-cores', 'Indigo cores wet-in-wet');
    modelShadows((x, y) => scaleMix(core, (0.7 + 0.6 * A.S(x, y)) * (0.75 + 0.5 * (0.5 + 0.5 * fbm(x / 14, y / 8, seed + 33, 3)))), { seed: seed + 8, level: shadeQ(0.55), width: 7, y1, water: 0.84, rings: 2 });
    settle(12, 2);
    modelShadows(() => deep, { seed: seed + 10, level: shadeQ(0.88), width: 4, y1, water: 0.74, press: [0.4, 0.75], rings: 1 });
    stage('storm-blot', 'Tissue on the lit lobes');
    tissueBlot({ C: [level, level + 0.25], L: [0.55, 0.85], S: [0.35, 0.6] }, { strength: 0.75, pigmentShare: 0.7, seed: seed + 12 });
    settle(20, 2);
    stage('storm-dry', 'Drying');
    dryAll();
    if (rimGlow) {
      stage('storm-rims', 'Warm glaze into the sunlit rims');
      const gb = makeBrush(4, { seed: seed + 13 });
      for (const line of contours(A.C, level + 0.05, { g: 0.8, y1, minLen: 4 })) {
        for (const part of splitStrokes(line, { lenMm: 12, overlapMm: 0, stepMm: 1.2, seed: seed + 14 + (k++) })) {
          const pts = part.filter(([x, y]) => facingOut(x, y) > 0.25).map(([x, y]) => {
            const gx = A.C(x + 0.6, y) - A.C(x - 0.6, y), gy = A.C(x, y + 0.6) - A.C(x, y - 0.6), m = Math.hypot(gx, gy) || 1;
            return [x + gx / m * 1.6, y + gy / m * 1.6, 0.65];
          });
          if (pts.length < 4 || r() < 0.2) continue;
          sweep(gb, pts, rimGlow, { water: 0.85, speed: 80 });
        }
      }
    }
  }

  /** Ragged wind-torn scud: dark fragments flicked across the glow with a half-dry brush, broken by the tooth. */
  function scud({ seed, col }) {
    const r = srng(seed);
    const lerp = (a, b) => a + (b - a) * r();
    const bs = [2.2, 3.4, 4.6].map((wd, i) => makeBrush(wd, { seed: seed + i, wetMix: 0.35, capacity: 80 }));
    const clusters = 2 + Math.floor(r() * 3), dir = wind < 0 ? -1 : 1;
    for (let c = 0; c < clusters; c++) {
      const cx = lerp(10, 170), cy = lerp(hz * 0.45, hz - 9), n = 6 + Math.floor(r() * 9), scale = 1 - 0.5 * clamp01((cy - hz * 0.45) / (hz * 0.55));
      for (let i = 0; i < n; i++) {
        const x = cx + lerp(-22, 22) * scale, y = cy + lerp(-4, 4) * scale, len = lerp(5, 16) * scale, tilt = lerp(-0.18, 0.05);
        const pts = [];
        for (let q = 0; q <= 6; q++) { const u = q / 6; pts.push([x + dir * len * u, y + len * tilt * u + 0.6 * Math.sin(u * 5 + i), 0.25 + 0.4 * Math.sin(Math.PI * u) * lerp(0.7, 1.1)]); }
        sweep(bs[Math.min(2, Math.floor(r() * 3 * scale + 0.2))], pts, scaleMix(col, lerp(0.7, 1.2)), { water: 0.55, speed: 150 });
      }
    }
  }

  /** Rain trailing from a storm base: thin diagonal veils of dilute grey, soft as they fall. */
  function rainVeils({ seed }) {
    const r = srng(seed);
    const lerp = (a, b) => a + (b - a) * r();
    const b = makeBrush(2.4, { seed, wetMix: 0.5 });
    const veils = 1 + Math.floor(r() * 2), dir = wind < 0 ? -1 : 1;
    for (let v = 0; v < veils; v++) {
      const vx = lerp(20, 160), top = lerp(hz * 0.4, hz * 0.6), n = 10 + Math.floor(r() * 10);
      for (let i = 0; i < n; i++) {
        const x = vx + lerp(-16, 16), y0 = top + lerp(-3, 3), y1 = hz - lerp(0, 6), lean = dir * lerp(0.12, 0.3);
        sweep(b, [[x, y0, 0.15], [x + lean * (y1 - y0) * 0.5, (y0 + y1) / 2, 0.45], [x + lean * (y1 - y0), y1, 0.1]], mixOf({ paynes: 0.5, ultramarine: 0.35, rose: 0.15 }, lerp(0.8, 1.6)), { water: 0.8, speed: 120 });
      }
    }
  }

  /**
   * Crepuscular rays: from the gap of light, wedges fanning down to the ground, each lifted out of the dried washes
   * with a damp flat brush in several passes (each pass takes roughly a third of what is left of non-staining paint),
   * then a dilute warm glaze laid down the beam.
   */
  function lightShafts({ seed, glaze, shade }) {
    const r = srng(seed);
    const lerp = (a, b) => a + (b - a) * r();
    // Crepuscular rays as a painter makes them: the beams of light are what is left between cool shadow beams
    // glazed down from the cloud gap through the lit air; over the dark land and cloud the light beams are also
    // lifted with a damp flat brush, and each takes a breath of warm glaze.
    const n = 6 + Math.floor(r() * 4);
    const fan = Array.from({ length: n }, (_, i) => -0.75 + 1.5 * (i + lerp(0.3, 0.7)) / n);
    const ray = (ang, L) => {
      const x0 = sun[0] + Math.sin(ang) * 8, y0 = sun[1] + Math.cos(ang) * 8;
      return u => [x0 + Math.sin(ang) * L * u, y0 + Math.cos(ang) * L * u];
    };
    const reach = ang => Math.min(120, (hz + 14 - sun[1]) / Math.cos(ang));
    fan.forEach((ang, i) => {
      const at = ray(ang, reach(ang));
      if (i % 2 === 0) {
        // a shadow beam: dilute cool grey, widening and fading as it falls
        const wd = lerp(7, 13);
        sweep(makeBrush(wd, { flat: true, seed: seed + 60 + i, wetMix: 0.6 }), [[...at(0.18), 0.05], [...at(0.35), 0.5], [...at(0.7), 0.6], [...at(1), 0.12]],
          scaleMix(shade, lerp(0.8, 1.2)), { water: 0.95, upright: 'sweep', speed: 100 });
      } else {
        const wd = lerp(3, 6.5);
        const path = [[...at(0.15), 0.35], [...at(0.45), 0.8], [...at(0.8), 0.85], [...at(1), 0.35]];
        for (let pass = 0; pass < 3; pass++) lift(wd * (1 + 0.3 * pass), path, { flat: true, strength: 0.9, feather: 0.95, seed: seed + 30 * i + pass + 20 });
        sweep(makeBrush(wd, { flat: true, seed: seed + 90 + i, wetMix: 0.7 }), [[...at(0.05), 0.3], [...at(0.5), 0.55], [...at(0.95), 0.2]], glaze, { water: 0.92, upright: 'sweep', speed: 110 });
      }
    });
  }

  // ---------------------------------------------------------------------------------------------
  // Landscape passages
  // ---------------------------------------------------------------------------------------------
  /** Grass and stubble flicked up with a near-dry rigger, denser and larger toward the viewer. */
  function foregroundFlicks({ seed, y0, col, count = 160, maxLen = 6 }) {
    const r = srng(seed);
    const lerp = (a, b) => a + (b - a) * r();
    const bs = [0.4, 0.6, 0.9].map((wd, k) => makeBrush(wd, { seed: seed + k, wetMix: 0.2, capacity: 60 }));
    for (let k = 0; k < count; k++) {
      const t = Math.sqrt(r()), y = y0 + t * (H_MM + 2 - y0), x = lerp(-4, W_MM + 4);
      const len = maxLen * (0.35 + 0.65 * t) * lerp(0.5, 1.2), lean = lerp(-0.45, 0.45) + 0.15 * wind / 10;
      const pts = [[x, y, 0.6], [x + lean * len * 0.5, y - len * 0.55, 0.45], [x + lean * len, y - len, 0.15]];
      // detail is near-paste paint: a small brush lays little, so its load is many times a wash's
      sweep(bs[Math.min(2, Math.floor(t * 3))], pts, scaleMix(col, lerp(5, 9)), { water: 0.5, speed: 140 });
    }
  }

  /** A tree: a rounded or upright crown dabbed in, then a darker shadow side and underside charged into it wet. */
  function tree(x, y, size, { seed, upright = false, col, dark }) {
    const r = srng(seed);
    const lerp = (a, b) => a + (b - a) * r();
    const crown = makeBrush(Math.max(0.9, size * (upright ? 0.5 : 0.6)), { seed, wetMix: 0.4, capacity: 90 });
    const away = sun[0] > x ? -1 : 1;
    const h = upright ? size * 2.6 : size * 1.4, wdt = upright ? size * 0.55 : size;
    const pts = [];
    for (let q = 0; q <= 9; q++) {
      const a = Math.PI * q / 9, rr = 1 + 0.18 * Math.sin(q * 2.3 + seed);
      pts.push([x + Math.cos(a) * wdt * 0.5 * rr, y - h * 0.5 - Math.sin(a) * h * 0.5 * rr + h * 0.25, 0.85]);
    }
    pts.push([x - wdt * 0.3, y - h * 0.2, 0.8], [x + wdt * 0.3, y - h * 0.3, 0.8]);
    sweep(crown, pts, scaleMix(col, lerp(0.85, 1.15)), { water: 0.62, speed: 60 });
    const sh = makeBrush(Math.max(0.7, size * 0.38), { seed: seed + 1, wetMix: 0.5, capacity: 90 });
    sweep(sh, [[x + away * wdt * 0.35, y - h * 0.75, 0.5], [x + away * wdt * 0.42, y - h * 0.35, 0.8], [x, y - h * 0.05, 0.85], [x - away * wdt * 0.3, y - h * 0.1, 0.5]], dark, { water: 0.6, speed: 60 });
    // trunk and cast shadow on the grass
    sweep(makeBrush(Math.max(0.35, size * 0.12), { seed: seed + 2, wetMix: 0.3 }), [[x, y - h * 0.1, 0.6], [x + 0.1, y + size * 0.15, 0.7]], dark, { water: 0.5, speed: 80 });
    sweep(makeBrush(Math.max(0.6, size * 0.25), { seed: seed + 3, wetMix: 0.4 }), [[x, y + 0.2, 0.55], [x + away * size * 1.2, y + 0.4, 0.3]], scaleMix(dark, 0.45), { water: 0.6, speed: 90 });
  }

  /**
   * Downland in the English manner: pale blue far downs; a middle distance of fields in varied greens and ochres,
   * laid as wet bands so they melt into each other; cloud shadows glazed across them; a near field darker and
   * warmer toward the viewer. Then the fine work: hedgerows, round and upright trees with shadowed undersides,
   * dry-brush stubble.
   */
  function downsPassage({ seed, top }) {
    const r = srng(seed);
    const lerp = (a, b) => a + (b - a) * r();
    const far = mixOf({ cerulean: 0.36, ultramarine: 0.3, rose: 0.12, paynes: 0.22 }, 1.6);
    const farP = x => top - 1.6 - 2.4 * (0.5 + 0.5 * fbm(x / 38, 0.3, seed, 3)) - 1.2 * Math.sin(x / 31 + seed);
    fillBelowSealed(farP, (x, y) => scaleMix(far, 1 - 0.3 * smooth(top - 3, top + 3, y)), { width: 8, edge: 4, y0: top - 8, y1: top + 4, seed: seed + 1 });
    dryAll();
    const fieldMixes = [
      mixOf({ hansa: 0.46, phthaloblue: 0.2, ochre: 0.18, paynes: 0.16 }, 2.4),
      mixOf({ ochre: 0.5, hansa: 0.2, rawsienna: 0.15, paynes: 0.15 }, 1.9),
      mixOf({ hansa: 0.4, ultramarine: 0.25, phthaloblue: 0.1, umber: 0.25 }, 2.7),
    ];
    const hedge = mixOf({ paynes: 0.4, phthaloblue: 0.15, umber: 0.25, hansa: 0.2 }, 5.5);
    const treeCol = mixOf({ hansa: 0.35, phthaloblue: 0.25, paynes: 0.25, umber: 0.15 }, 5);
    const ridges = [top + 1.2 + lerp(0, 1.5), top + 5 + lerp(0, 2.5)];
    const profs = ridges.map((base, ri) => {
      const amp = 1.4 + ri * 1.2, ph = lerp(0, 6.28);
      return { base, amp, prof: x => base - amp * (0.5 + 0.5 * Math.sin(x / (26 + 10 * ri) + ph)) - 0.6 * fbm(x / 9, ri, seed + 7, 2) };
    });
    profs.forEach(({ base, amp, prof }, ri) => {
      const patch = (x, y) => {
        const v = 0.5 + 0.5 * fbm(x / (14 + 6 * ri), y / 4 + ri * 9, seed + 11 + ri, 2);
        const a = fieldMixes[ri % 3], b = fieldMixes[(ri + 1) % 3];
        return scaleMix(mixLerp(a, b, smooth(0.35, 0.65, v)), (0.85 + 0.3 * ri) * (0.9 + 0.25 * smooth(base, base + 10, y)));
      };
      fillBelowSealed(prof, patch, { width: 7, edge: 3.5, y0: prof(90) - amp - 2, y1: H_MM + 4, seed: seed + 20 + ri * 10 });
      settle(10, 2);
      dryAll();
    });
    const nearTop = top + 13 + lerp(0, 3);
    const nearP = x => nearTop - 1.5 * (0.5 + 0.5 * Math.sin(x / 47 + seed)) - 0.5 * fbm(x / 11, 5, seed + 60, 2);
    const near = (x, y) => {
      const v = 0.5 + 0.5 * fbm(x / 22, y / 6, seed + 61, 3);
      return scaleMix(mixLerp(mixOf({ hansa: 0.42, phthaloblue: 0.16, ochre: 0.2, paynes: 0.1, umber: 0.12 }, 2.6), mixOf({ hansa: 0.25, umber: 0.25, paynes: 0.25, phthaloblue: 0.25 }, 3.4), v), 0.85 + 0.6 * smooth(nearTop, H_MM, y));
    };
    fillBelowSealed(nearP, near, { width: 10, edge: 4, y0: nearTop - 3, y1: H_MM + 4, seed: seed + 70, slope: 2 });
    settle(8, 2);
    dryAll();
    // cloud shadows drifting across the fields: broad cool glazes with soft ends, on dry paper
    const shadowB = makeBrush(14, { seed: seed + 75, wetMix: 0.6 });
    for (let c = 0; c < 2 + Math.floor(r() * 2); c++) {
      const x0 = lerp(-20, 150), len = lerp(30, 80), y = lerp(top + 3, H_MM - 8), th = 0.5 + 0.5 * clamp01((y - top) / (H_MM - top));
      sweep(shadowB, Array.from({ length: 9 }, (_, k) => { const u = k / 8; return [x0 + len * u, y + 1.5 * Math.sin(u * 3 + c), (0.3 + 0.55 * Math.sin(Math.PI * u)) * th]; }),
        mixOf({ ultramarine: 0.5, rose: 0.25, paynes: 0.25 }, 0.9), { water: 0.88, speed: 80 });
    }
    settle(6, 2);
    dryAll();
    detail(() => {
      stage('hedges', 'Hedgerows and trees');
      profs.forEach(({ prof }, ri) => {
        const hb = makeBrush(0.6 + 0.3 * ri, { seed: seed + 40 + ri, wetMix: 0.3 });
        const rows = 2 + Math.floor(r() * 2);
        for (let h = 0; h < rows; h++) {
          const dy = (h + 0.6) * (3 + 2 * ri) + lerp(-0.6, 0.6);
          let x = lerp(-10, 20);
          while (x < W_MM + 6) {
            const len = Math.min(lerp(18, 60), W_MM + 8 - x);
            if (r() < 0.75 && len > 4) {
              const pts = [];
              for (let k = 0; k <= 12; k++) { const px = x + len * k / 12; pts.push([px, prof(px) + dy + 0.25 * fbm(px / 3, h, seed + 50, 2), 0.5 + 0.3 * r()]); }
              sweep(hb, pts, scaleMix(hedge, 4), { water: 0.55, speed: 90 });
              for (let c = 0; c < 1 + Math.floor(r() * 3); c++) {
                const cx = x + lerp(0.1, 0.9) * len;
                tree(cx, prof(cx) + dy + 0.3, (1.0 + 1.3 * ri) * lerp(0.6, 1.3), { seed: seed + 300 + Math.round(cx * 10) + h, upright: r() < 0.25, col: treeCol, dark: scaleMix(hedge, 4.5) });
              }
            }
            x += len + lerp(4, 16);
          }
        }
      });
      // a few near trees, larger, standing in the field
      for (let t = 0; t < 1 + Math.floor(r() * 3); t++) {
        const tx = lerp(8, 172), ty = nearP(tx) + lerp(2, 6);
        tree(tx, ty, lerp(3, 5.5), { seed: seed + 500 + t, upright: r() < 0.3, col: treeCol, dark: scaleMix(hedge, 5) });
      }
      settle(4, 2);
      dryAll();
      stage('stubble', 'Dry-brush stubble');
      foregroundFlicks({ seed: seed + 80, y0: nearTop + 2, col: mixOf({ umber: 0.4, paynes: 0.3, ochre: 0.3 }, 5), count: 240 });
      dryAll();
    });
  }

  /**
   * Mountains: a jagged, pale far range dissolving into valley mist; a middle range lit on its sunward faces with
   * cool shadowed facets and gullies cut down the far side; a dark near slope with pines.
   */
  function mountainsPassage({ seed }) {
    const r = srng(seed * 31 + 5);
    const lerp = (a, b) => a + (b - a) * r();
    const toSun = sun[0];
    const nPk = 2 + Math.floor(r() * 3), farPk = [], midPk = [], nearPk = [];
    for (let i = 0; i < nPk; i++) farPk.push([lerp(10, 170), lerp(8, 22), lerp(7, 15)]);
    for (let i = 0; i < 3; i++) midPk.push([lerp(0, 180), lerp(5, 13), lerp(9, 20)]);
    for (let i = 0; i < 2; i++) nearPk.push([lerp(0, 180), lerp(3, 9), lerp(12, 24)]);
    const farP = ridgeProfile(hz - 2, farPk, seed + 7, { rough: lerp(2, 3.2), scale: lerp(3.5, 5.5) });
    fillBelowSealed(farP, (x, y) => scaleMix(mixOf({ cerulean: 0.28, ultramarine: 0.36, rose: 0.22, paynes: 0.14 }, 1.4), 1 - 0.5 * smooth(hz - 10, hz + 4, y)),
      { width: 8, edge: 3, y0: hz - 28, y1: hz + 6, seed: seed + 8, mistY: hz + 3, mistMm: 6 });
    settle(20, 2);
    dryAll();
    const midP = ridgeProfile(hz + 4, midPk, seed + 9, { rough: 2.2, scale: 4.5 });
    fillBelowSealed(midP, (x, y) => scaleMix(mixOf({ ultramarine: 0.38, rose: 0.2, paynes: 0.22, ochre: 0.2 }, 2.2), 1 - 0.4 * smooth(hz + 2, hz + 10, y)),
      { width: 8, edge: 3, y0: hz - 12, y1: hz + 12, seed: seed + 10, mistY: hz + 9, mistMm: 4 });
    settle(10, 2);
    dryAll();
    const nearP = ridgeProfile(hz + 12, nearPk, seed + 11, { rough: 1.6, scale: 5 });
    fillBelowSealed(nearP, (x, y) => mixLerp(mixOf({ paynes: 0.3, ultramarine: 0.3, umber: 0.2, hansa: 0.2 }, 3.4), mixOf({ umber: 0.35, paynes: 0.35, phthaloblue: 0.15, hansa: 0.15 }, 4.4), smooth(hz + 12, H_MM, y)),
      { width: 9, edge: 4, y0: hz + 2, y1: H_MM + 4, seed: seed + 12 });
    settle(8, 2);
    dryAll();
    detail(() => {
      stage('facets', 'Shadowed facets and gullies');
      // on each range, the faces turned from the sun: strokes run down the fall line from the crest
      [[farP, 2.6, 2.2, 0.6], [midP, 3.4, 3.2, 1]].forEach(([prof, wd, conc, depth], ri) => {
        const b = makeBrush(wd, { seed: seed + 200 + ri, wetMix: 0.6 });
        const col = mixOf({ ultramarine: 0.45, paynes: 0.3, rose: 0.25 }, conc);
        for (let x = -4; x < W_MM + 4; x += lerp(1.2, 3.2)) {
          const slope = (prof(x + 0.8) - prof(x - 0.8)) / 1.6;   // + when the ground falls to the right
          const away = (toSun < x ? 1 : -1) * Math.sign(slope);  // the face looks away from the sun
          if (away <= 0 || Math.abs(slope) < 0.25) continue;
          const len = lerp(4, 14) * depth, dx = Math.sign(slope) * lerp(0.25, 0.7);
          const y0 = prof(x) + 0.6;
          sweep(b, [[x, y0, 0.7], [x + dx * len * 0.4, y0 + len * 0.4, 0.55], [x + dx * len, y0 + len, 0.1]], scaleMix(col, lerp(0.7, 1.3)), { water: 0.75, speed: 80 });
        }
      });
      // sunlit crests: a damp brush lifts a thread of light along the sunward edge of the middle range
      const lb = 1.4;
      for (let x = 0; x < W_MM; x += lerp(10, 22)) {
        const len = lerp(6, 16), pts = [];
        for (let k = 0; k <= 6; k++) { const px = x + len * k / 6; pts.push([px, midP(px) + 0.9, 0.6]); }
        const s = (midP(x + len) - midP(x)) / len;
        if ((toSun > x ? 1 : -1) * s > 0.1) lift(lb, pts, { strength: 0.7, feather: 0.6, seed: seed + 260 + Math.round(x) });
      }
      settle(4, 2);
      dryAll();
      stage('pines', 'Pines on the near slope');
      const pine = mixOf({ paynes: 0.35, phthaloblue: 0.25, umber: 0.2, hansa: 0.2 }, 22);
      const groups = 3 + Math.floor(r() * 4);
      for (let g = 0; g < groups; g++) {
        const gx = lerp(0, 180), n = 6 + Math.floor(r() * 10);
        for (let i = 0; i < n; i++) {
          const x = gx + lerp(-12, 12), base = nearP(x) + lerp(1.5, 7), h = lerp(5, 12) * (0.8 + 0.4 * clamp01((base - hz) / 30));
          const b = makeBrush(lerp(1.6, 2.8), { seed: seed + 400 + g * 20 + i, wetMix: 0.3, capacity: 80 });
          sweep(b, [[x, base, 0.95], [x + 0.1, base - h * 0.5, 0.6], [x, base - h, 0.05]], scaleMix(pine, lerp(0.7, 1.1)), { water: 0.55, speed: 90 });
        }
      }
      dryAll();
      stage('stubble', 'Dry-brush foreground');
      foregroundFlicks({ seed: seed + 13, y0: Math.min(H_MM - 6, hz + 18), col: mixOf({ umber: 0.4, paynes: 0.4, ochre: 0.2 }, 5.5), count: 180 });
      dryAll();
    });
  }

  /**
   * The sea: a graded wash, dried; then, in the fine pass, layered swell troughs with a drier brush, finer and closer
   * near the horizon, leaving the sun's path open, a sparkle of wavelets lifted along it, and perhaps a sail.
   */
  function seaPassage({ seed, dark = 1 }) {
    const r = srng(seed * 13 + 3);
    const lerp = (a, b) => a + (b - a) * r();
    const sx = sun[0];
    if (r() < 0.65) {
      // a distant headland of rock, its foot in the sea line
      const left = r() < 0.5, x0 = left ? -10 : lerp(100, 140), x1 = left ? lerp(40, 80) : W_MM + 10, hH = lerp(3, 7);
      const bump = x => smooth(x0, x0 + (x1 - x0) * 0.35, x) * (1 - smooth(x1 - (x1 - x0) * 0.3, x1, x));
      const prof = x => hz + 0.4 - bump(x) * (hH + 1.2 * fbm(x / 5, 1, seed, 3));
      fillBelowSealed(prof, (x, y) => scaleMix(mixOf({ ultramarine: 0.34, umber: 0.2, rose: 0.16, paynes: 0.3 }, 2.2), 0.8 + 0.4 * smooth(hz - hH, hz, y)),
        { width: 5, edge: 2.5, y0: hz - hH - 3, y1: hz + 0.6, seed: seed + 3, x0: Math.max(-6, x0), x1: Math.min(W_MM + 6, x1) });
      dryAll();
      detail(() => {
        stage('headland', 'Rock faces and surf');
        const rb = makeBrush(1.2, { seed: seed + 5, wetMix: 0.4 });
        for (let x = Math.max(0, x0 + 4); x < Math.min(W_MM, x1 - 4); x += lerp(2, 5)) {
          if (bump(x) < 0.3) continue;
          const y0 = prof(x) + 0.5, len = (hz - y0) * lerp(0.4, 0.9);
          sweep(rb, [[x, y0, 0.7], [x + lerp(-0.6, 0.6), y0 + len, 0.3]], mixOf({ paynes: 0.5, umber: 0.3, ultramarine: 0.2 }, 12), { water: 0.55, speed: 90 });
        }
        for (let k = 0; k < 6; k++) {
          const x = lerp(Math.max(0, x0 + 6), Math.min(W_MM, x1 - 6));
          if (bump(x) < 0.4) continue;
          lift(0.9, [[x - 2, hz + 0.1, 0.6], [x + 2, hz + 0.2, 0.7]], { flat: true, strength: 0.8, feather: 0.6, seed: seed + 600 + k });
        }
      });
    }
    const baseCol = (x, y) => scaleMix(mixOf({ ultramarine: 0.34, cerulean: 0.34, paynes: 0.2, ochre: 0.12 }, 1.5 * dark), 0.55 + 0.8 * smooth(hz, H_MM, y));
    fillBelowSealed(x => hz + 0.15 * fbm(x / 30, 2, seed, 2), baseCol, { width: 12, edge: 4, y0: hz, y1: H_MM + 4, seed: seed + 4, slope: 0 });
    settle(16, 2);
    dryAll();
    detail(() => {
      stage('swell', 'Swell and wave troughs');
      const waveCol = t => mixOf({ ultramarine: 0.4, paynes: 0.3, cerulean: 0.18, sienna: 0.12 }, (9 + 14 * t) * dark);
      const brushes = [0.5, 0.75, 1.1, 1.6, 2.3].map((wd, k) => makeBrush(wd, { seed: seed + 60 + k, wetMix: 0.25, capacity: 70 }));
      for (let y = hz + 1.2; y < H_MM + 1;) {
        const t = clamp01((y - hz) / (H_MM - hz));
        const brush = brushes[Math.min(brushes.length - 1, Math.floor(t * brushes.length))];
        const glitter = 3 + 26 * t;
        for (let x = lerp(-14, 0); x < W_MM + 6;) {
          const len = (10 + 46 * t) * lerp(0.4, 1.2);
          const mid = x + len / 2;
          const inPath = Math.abs(mid - sx) < glitter * lerp(0.6, 1.2);
          if (!inPath && r() < 0.72) {
            const pts = [];
            const yy = y + lerp(-0.4, 0.4), ph = lerp(0, 6.28);
            for (let k = 0; k <= 10; k++) {
              const u = k / 10, px = x + len * u;
              pts.push([px, yy + (0.2 + 0.5 * t) * Math.sin(px / (3 + 6 * t) + ph), (0.28 + 0.32 * Math.sin(Math.PI * u) ** 0.6) * lerp(0.85, 1.15)]);
            }
            sweep(brush, pts, scaleMix(waveCol(t), lerp(0.7, 1.2)), { water: 0.5 + 0.1 * t, speed: 160 });
          }
          x += len + lerp(2, 9) * (0.5 + t);
        }
        y += 0.7 + 3.4 * t ** 1.3;
      }
      settle(6, 2);
      dryAll();
      stage('sparkle', 'Sparkle lifted along the sun path');
      for (let k = 0; k < 34; k++) {
        const t = r() ** 1.4, y = hz + 0.8 + t * (H_MM - hz - 3), half = 0.6 + 4.5 * t * lerp(0.3, 1);
        const cx = sx + lerp(-1, 1) * (2 + 20 * t);
        lift(0.5 + 1.5 * t, [[cx - half, y, 0.6], [cx + half, y + lerp(-0.2, 0.2), 0.85]], { flat: true, strength: 0.9, feather: 0.4, seed: seed + 80 + k });
      }
      if (r() < 0.6) {
        stage('sail', 'A distant sail');
        const bx = (sx > 90 ? lerp(20, 70) : lerp(110, 160)), by = hz + lerp(2.5, 6), sh = lerp(2.5, 4.5);
        for (let k = 0; k < 4; k++) lift(0.7, [[bx + k * 0.35, by - 0.3, 0.7], [bx + k * 0.18, by - sh * (1 - k * 0.18), 0.6]], { strength: 0.95, feather: 0.3, seed: seed + 700 + k });
        sweep(makeBrush(0.6, { seed: seed + 710, wetMix: 0.3 }), [[bx - 0.8, by, 0.7], [bx + 2.2, by + 0.1, 0.7]], mixOf({ paynes: 0.6, umber: 0.4 }, 20), { water: 0.5, speed: 80 });
        sweep(makeBrush(0.35, { seed: seed + 711, wetMix: 0.3 }), [[bx - 0.2, by, 0.6], [bx - 0.1, by - sh * 1.05, 0.4]], mixOf({ paynes: 0.6, umber: 0.4 }, 20), { water: 0.5, speed: 80 });
      }
      dryAll();
    });
  }

  function landscape() {
    const { seed, land } = spec;
    if (land === 'downs') downsPassage({ seed: seed * 10 + 140, top: hz });
    else if (land === 'sea') seaPassage({ seed: seed + 5, dark: spec.stormy ? 1.35 : 1 });
    else mountainsPassage({ seed });
  }

  // ---- the painting, after scripts/lab/clouds-101-proof.mjs paintPostcard ----
  const warmA = mixOf({ ochre: 0.5, rose: 0.25 + 0.15 * warmth, hansa: 0.25 - 0.1 * warmth }, 0.3 + 0.25 * warmth);
  const warmB = mixOf({ ochre: 0.45, rose: 0.3 + 0.1 * warmth, rawsienna: 0.2 }, 0.6 + 0.5 * warmth);
  if (!spec.stormy) {
    stage('prewet', 'Damping the sheet');
    prewet({ seed: spec.seed + 1, passes: 1 });
    stage('warm', 'Warm under-glaze');
    scanRows(makeBrush(30, { flat: true, seed: spec.seed + 2 }), (x, y) => smooth(10, hz * 0.6, y), (x, y) => mixLerp(warmA, warmB, smooth(hz * 0.5, hz, y)),
      { y0: 8, y1: hz + 2, pitch: 11, slope: wind * 0.4, seed: spec.seed + 3, minW: 0.05, pMin: 0.6, pMax: 0.95, water: 0.95, taper: 0 });
    stage('dry-warm', 'Drying the under-glaze');
    dryAll();
    stage('sky', 'Cutting the sky in round the clouds');
    const zen = mixOf(bluePick, 3.6 + 1.0 * (1 - warmth)), mid = mixOf({ ...bluePick, cerulean: (bluePick.cerulean ?? 0) + 0.2 }, 2.2), low = mixOf({ cerulean: 0.6, ultramarine: 0.2, rose: 0.12, ochre: 0.08 }, 0.55);
    const skyCol = (x, y) => {
      const u = smooth(-5, hz - 2, y);
      const c = u < 0.5 ? mixLerp(zen, mid, u * 2) : mixLerp(mid, low, u * 2 - 1);
      return scaleMix(c, 0.82 + 0.36 * (0.5 + 0.5 * fbm(x / 24, y / 13, spec.seed + 61, 3)));
    };
    cutInSky(skyCol, { seed: spec.seed + 10, yBot: hz + 1, fadeY0: hz - 6, fadeY1: hz + 2, slope: wind, big: regime === 'strato' ? 13 : 15, small: regime === 'strato' ? 6 : 7 });
    stage('bodies', 'Clean water into the cloud bodies');
    wetCloudBodies({ seed: spec.seed + 14, cMin: regime === 'strato' ? 0.45 : 0.55, y1: hz, sMin: shadeQ(0.45) });
    softenEdges({ seed: spec.seed + 15, y1: hz, sMin: regime === 'strato' ? 0.25 : 0.3 });
    stage('shade', 'Shadow charged wet-in-wet');
    const kk0 = 1.25 + 0.6 * storminess;
    // cool blue-violet in the shadow, warming and lightening toward the base where the ground's light bounces in
    const shadeCol = kk => (x, y) => {
      const sh = A.S(x, y), b = A.B(x, y);
      const cool = mixOf({ ultramarine: 0.38, rose: 0.14, paynes: 0.18, cerulean: 0.18, sienna: 0.12 }, kk * (0.8 + 1.5 * sh));
      const warm = mixOf({ ultramarine: 0.3, sienna: 0.28, rose: 0.1, ochre: 0.2, paynes: 0.12 }, kk * (0.7 + 1.2 * sh));
      return scaleMix(mixLerp(cool, warm, smooth(0.2, 0.8, b) * 0.85 + smooth(hz * 0.5, hz, y) * 0.15), 1 - 0.35 * smooth(0.4, 0.9, b));
    };
    modelShadows(shadeCol(kk0 * 0.85), { seed: spec.seed + 30, level: Math.max(0.25, shadeQ(0.6)), width: 5, y1: hz });
    if (regime === 'cumulus') bouncedLight({ seed: spec.seed + 34, y1: hz });
    stage('blot', 'Crumpled tissue on the lit crowns');
    tissueBlot({ C: [0.45, 0.8], L: [0.25, 0.7], S: [0.25, 0.5] }, { strength: 0.85, seed: spec.seed + 20 });
    settle(24, 2);
    stage('undersides', 'Tucked shadows on damp paper');
    modelShadows((x, y) => scaleMix(shadeCol(kk0 * 1.45)(x, y), 1 - 0.55 * smooth(0.3, 0.85, A.B(x, y))), { seed: spec.seed + 31, level: Math.max(0.4, shadeQ(0.86)), width: 3.5, y1: hz, water: 0.74, press: [0.4, 0.75] });
    settle(16, 2);
    stage('dry-sky', 'Drying the sky');
    dryAll();
    stage('haze', 'Haze along the horizon');
    hazeBands({ seed: spec.seed + 40, warm: warmth });
    settle(10, 2);
    dryAll();
    detail(() => {
      stage('cirrus', 'High cloud lifted from the blue');
      highCloud({ seed: spec.seed + 50 });
    });
  } else {
    stage('prewet', 'Soaking the sheet');
    prewet({ seed: spec.seed + 1, passes: 2, slope: wind });
    stage('glow', 'Graded glowing sky');
    const top = mixOf({ ultramarine: 0.42, rose: 0.22, paynes: 0.22, cerulean: 0.14 }, 1.6 + 0.8 * storminess);
    const glow = mixOf({ hansa: 0.36 + 0.1 * warmth, ochre: 0.4, rose: 0.24 - 0.1 * warmth }, 0.9 + 0.7 * warmth);
    const low = mixOf({ rose: 0.34, ochre: 0.3, ultramarine: 0.26, cerulean: 0.1 }, 1.1);
    scanRows(makeBrush(30, { flat: true, seed: spec.seed + 2 }), () => 1, (x, y) => {
      const d = Math.hypot(x - sun[0], (y - sun[1]) * 1.4);
      return regime === 'breaking' ? mixLerp(glow, top, smooth(10, 80, d)) : (y < sun[1] ? mixLerp(top, glow, smooth(10, sun[1], y)) : mixLerp(glow, low, smooth(sun[1], hz + 6, y)));
    }, { y0: -6, y1: hz + 4, pitch: 10, slope: wind, seed: spec.seed + 3, minW: 0.1, pMin: 0.85, pMax: 0.95, water: 0.94, taper: 0 });
    settle(20, 2);
    stage('dry-glow', 'Drying the glow');
    dryAll();
    paintStorm({ seed: spec.seed + 20, y1: hz - 2, slope: wind, rimMm: 2.6 + 0.6 * warmth, dryFacing: regime === 'breaking',
      lit: mixOf({ rose: 0.3 + 0.12 * warmth, ochre: 0.22, ultramarine: 0.32, paynes: 0.16 - 0.06 * warmth }, 1.3),
      core: mixOf({ paynes: 0.3, ultramarine: 0.46, rose: 0.14, umber: 0.1 }, 3.2 + 1.3 * storminess),
      deep: mixOf({ paynes: 0.5, ultramarine: 0.36, umber: 0.14 }, 6 + 1.6 * storminess),
      glowWet: mixOf({ hansa: 0.4, rose: 0.32, ochre: 0.28 }, 1.6 + 0.6 * warmth),
      rimGlow: mixOf({ hansa: 0.45, rose: 0.3, ochre: 0.25 }, 1.1) });
    stage('scud', 'Wind-torn scud');
    scud({ seed: spec.seed + 60, col: mixOf({ paynes: 0.45, ultramarine: 0.35, rose: 0.1, umber: 0.1 }, 3.2 + 1.2 * storminess) });
    if (regime === 'storm') rainVeils({ seed: spec.seed + 70 });
    settle(8, 2);
    dryAll();
  }
  stage('land', `Landscape: ${LAND_NAMES[spec.land].toLowerCase()}`);
  landscape();
  settle(10, 2);
  stage('dry-land', 'Drying the landscape');
  dryAll();
  if (regime === 'breaking') {
    // broad soft lifts: on the wash sheet, before the fine work
    stage('rays', 'Lifting shafts of light');
    lightShafts({ seed: spec.seed + 99, glaze: mixOf({ hansa: 0.55, ochre: 0.3, rose: 0.15 }, 0.5), shade: mixOf({ ultramarine: 0.45, paynes: 0.3, rose: 0.25 }, 0.75 + 0.4 * storminess) });
    dryAll();
  }
  stage('done', 'Finished');
  return ops;
}

/** Counts and a rough cost per operation (brush travel x width), for progress and the caption. */
export function planStats(ops) {
  let sweeps = 0, lifts = 0, blots = 0, dries = 0, travelMm = 0;
  for (const o of ops) {
    if (o.op === 'sweep' || o.op === 'lift') {
      if (o.op === 'sweep') sweeps++; else lifts++;
      for (let i = 1; i < o.pts.length; i++) travelMm += Math.hypot(o.pts[i][0] - o.pts[i - 1][0], o.pts[i][1] - o.pts[i - 1][1]);
    } else if (o.op === 'blot') blots++;
    else if (o.op === 'dry') dries++;
  }
  return { sweeps, lifts, blots, dries, strokes: sweeps + lifts, travelMm: Math.round(travelMm) };
}

/** Relative cost of one operation, used to drive the progress bar. */
export function opCost(o) {
  if (o.op === 'sweep' || o.op === 'lift') {
    let len = 0;
    for (let i = 1; i < o.pts.length; i++) len += Math.hypot(o.pts[i][0] - o.pts[i - 1][0], o.pts[i][1] - o.pts[i - 1][1]);
    return 0.6 + len * (o.brush.widthMm + 6) / 2500;
  }
  if (o.op === 'settle') return 0.4 + o.seconds / o.dt * 0.15;
  if (o.op === 'dry' && o.pass === 'detail') return 4;
  if (o.op === 'dry') return 6;
  if (o.op === 'blot') return 3;
  return 0;
}

/** A short stable digest of a plan (FNV-1a over rounded geometry and loads), for determinism checks. */
export function planDigest(ops) {
  let h = 2166136261;
  const mix = v => { const s = String(v); for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } };
  for (const o of ops) {
    mix(o.op);
    if (o.op === 'sweep' || o.op === 'lift') {
      mix(o.brush.widthMm.toFixed(3)); mix(o.brush.flat ? 1 : 0); mix(o.brush.seed);
      for (const [x, y, p] of o.pts) { mix(x.toFixed(3)); mix(y.toFixed(3)); mix(p.toFixed(3)); }
      if (o.conc) for (const c of o.conc) mix(c.toFixed(4));
    } else if (o.op === 'settle') { mix(o.seconds); mix(o.dt); }
    else if (o.op === 'stage') mix(o.id);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}
