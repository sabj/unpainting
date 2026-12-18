// L4b-only selective importer of optional Auto washes or brush groups into an independent
// painting-script 2 author script. Pure module with no repository imports so it runs both
// in-repo and inside an isolated L4b session folder alongside auto-source.json.

export const AUTO_SOURCE_FORMAT = 'l4b-auto-source 1';
export const SCRIPT_FORMAT = 'painting-script 2';
export const SCRIPT_PAINTS_MOST = 14;

export const DILUTION_L = Object.freeze({
  'very pale': 88,
  pale: 79,
  medium: 66,
  strong: 52,
  rich: 40,
  dark: 30,
});

export const LOAD_WATER = Object.freeze({
  flooded: 0.88,
  loaded: 0.68,
  damp: 0.42,
  dry: 0.22,
});

const WRITTEN_PRESSURE_MIN = 0.05;
const WRITTEN_PRESSURE_MAX = 1.0;
const SCHEMA_PRESSURE_MAX = 1.2;
const WRITTEN_SPEED_MIN = 2;
const WRITTEN_SPEED_MAX = 400;
const WRITTEN_WAVER_MM = 0.06;
const WRITTEN_PRESSURE_WAVER = 0.04;
const SCRIPT_MIX_MIN_STRENGTH = 0.01;
const SCRIPT_MIX_MAX_STRENGTH = 32;

const VALID_KINDS = new Set(['wash', 'strokes', 'touches', 'lines']);
const VALID_PAPERS = new Set(['dry', 'damp', 'wet', 'glossy']);
const VALID_WAITS = new Set(['dry', 'damp', 'none']);
const VALID_EDGES = new Set(['found', 'mixed', 'lost']);
const VALID_SOFTEN = new Set(['top', 'bottom', 'left', 'right']);
const VALID_LOADS = new Set(Object.keys(LOAD_WATER));
const VALID_BRUSH_SHAPES = new Set(['round', 'flat', 'mop', 'rigger']);

/** Enforce L4b-only access. Honest shared L1-L4 and replay tracks are refused loudly. */
export function assertOpenBookLevel(level) {
  if (level === 'L4b') return;
  if (level && typeof level === 'object' && level.openBook === true) return;
  const label = typeof level === 'string' ? level : level?.name ?? String(level);
  throw new Error(
    `L4b-only importer: Auto wash import is refused at level "${label}"; honest L1-L4 retains access restrictions`,
  );
}

// --- Inline Kubelka-Munk & CIELAB optics (matches src/physics/km.mjs and src/palette/colour.mjs) ---

const LAB_M = [
  [0.4124564, 0.3575761, 0.1804375],
  [0.2126729, 0.7151522, 0.0721750],
  [0.0193339, 0.1191920, 0.9503041],
];
const LAB_WHITE = LAB_M.map(r => r[0] + r[1] + r[2]);
const LAB_EPS = 216 / 24389;
const LAB_K = 24389 / 27;
const labF = t => (t > LAB_EPS ? Math.cbrt(t) : (LAB_K * t + 16) / 116);
const toLinear = v => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};

function kmRT(Kc, Sc, x) {
  if (x <= 1e-9) return [0, 1];
  if (Sc < 1e-7) return [0, Math.exp(-Kc * x)];
  if (Kc < 1e-7) {
    const t = Sc * x;
    return [t / (1 + t), 1 / (1 + t)];
  }
  const a = 1 + Kc / Sc;
  const b = Math.sqrt(a * a - 1);
  const bSx = b * Sc * x;
  if (bSx > 20) return [a - b, 0];
  const sh = Math.sinh(bSx);
  const ch = Math.cosh(bSx);
  const denom = a * sh + b * ch;
  return [sh / denom, b / denom];
}

/** Single-layer Kubelka-Munk composite over paperRGB (0..255). */
export function filmRgbFromMix(amounts, pigments, paperRGB = [255, 255, 255]) {
  let x = 0;
  for (let k = 0; k < amounts.length; k++) x += amounts[k];
  if (x <= 1e-7) return [Math.round(paperRGB[0]), Math.round(paperRGB[1]), Math.round(paperRGB[2])];
  const out = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    let Kc = 0;
    let Sc = 0;
    for (let k = 0; k < amounts.length; k++) {
      const f = amounts[k] / x;
      Kc += f * pigments[k].K[c];
      Sc += f * (pigments[k].S?.[c] ?? 0);
    }
    const [R, T] = kmRT(Kc, Sc, x);
    const rPaper = paperRGB[c] / 255;
    const Rcomp = R + (T * T * rPaper) / (1 - R * rPaper);
    out[c] = Math.max(0, Math.min(255, Math.round(Rcomp * 255)));
  }
  return out;
}

/** CIELAB of sRGB [r, g, b] against paperRGB white point (matches src/palette/colour.mjs labOf). */
export function labFromRgb(rgb, paperRGB = [255, 255, 255]) {
  const p0 = Math.max(1e-6, toLinear(paperRGB[0]));
  const p1 = Math.max(1e-6, toLinear(paperRGB[1]));
  const p2 = Math.max(1e-6, toLinear(paperRGB[2]));
  const l0 = toLinear(rgb[0]);
  const l1 = toLinear(rgb[1]);
  const l2 = toLinear(rgb[2]);
  const r0 = l0 >= p0 ? 1 : l0 / p0;
  const r1 = l1 >= p1 ? 1 : l1 / p1;
  const r2 = l2 >= p2 ? 1 : l2 / p2;
  const fx = labF((LAB_M[0][0] * r0 + LAB_M[0][1] * r1 + LAB_M[0][2] * r2) / LAB_WHITE[0]);
  const fy = labF((LAB_M[1][0] * r0 + LAB_M[1][1] * r1 + LAB_M[1][2] * r2) / LAB_WHITE[1]);
  const fz = labF((LAB_M[2][0] * r0 + LAB_M[2][1] * r1 + LAB_M[2][2] * r2) / LAB_WHITE[2]);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

export function filmLabFromMix(amounts, pigments, paperRGB = [255, 255, 255]) {
  return labFromRgb(filmRgbFromMix(amounts, pigments, paperRGB), paperRGB);
}

export function rgbToHex([r, g, b]) {
  return '#' + [r, g, b].map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
}

export function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex ?? '').trim());
  if (!m) return null;
  const v = parseInt(m[1], 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

export function nearestDilution(L) {
  let bestWord = 'medium';
  let bestDiff = Infinity;
  for (const [word, targetL] of Object.entries(DILUTION_L)) {
    const diff = Math.abs(targetL - L);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestWord = word;
    }
  }
  return bestWord;
}

export function nearestLoadWord(water) {
  let bestWord = 'loaded';
  let bestDiff = Infinity;
  for (const [word, val] of Object.entries(LOAD_WATER)) {
    const diff = Math.abs(val - water);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestWord = word;
    }
  }
  return { word: bestWord, water: LOAD_WATER[bestWord], delta: +(LOAD_WATER[bestWord] - water).toFixed(4) };
}

/** Replicate src/planner/script/script-washes.mjs scriptMix() to measure exact optical round-trip fidelity. */
export function simulateScriptMix(paint, pigments) {
  const k = pigments.length;
  const keys = pigments.map(p => p.key);
  const white = [255, 255, 255];
  const base = new Array(k).fill(0);
  for (const [key, parts] of Object.entries(paint.pigments ?? {})) {
    const j = keys.indexOf(key);
    if (j < 0) throw new Error(`import-auto: pigment "${key}" is missing from optical table`);
    base[j] += Math.max(0, Number(parts) || 0);
  }
  const total = base.reduce((a, v) => a + v, 0);
  if (!(total > 0)) throw new Error('import-auto: pigment parts must be positive');
  const sw = hexToRgb(paint.swatch);
  const target = sw ? labFromRgb(sw, white) : null;
  const want = target ? target[0] : (DILUTION_L[paint.dilution] ?? DILUTION_L.medium);
  const atL = unit => {
    const Lat = s => filmLabFromMix(unit.map(v => v * s), pigments, white)[0];
    let lo = SCRIPT_MIX_MIN_STRENGTH;
    let hi = SCRIPT_MIX_MAX_STRENGTH;
    if (Lat(hi) > want) return unit.map(v => v * hi);
    if (Lat(lo) < want) return unit.map(v => v * lo);
    for (let it = 0; it < 14; it++) {
      const mid = Math.sqrt(lo * hi);
      if (Lat(mid) > want) lo = mid;
      else hi = mid;
    }
    return unit.map(v => v * Math.sqrt(lo * hi));
  };
  let unit = base.map(v => v / total);
  const named = base.map(v => v > 0);
  if (target && named.filter(Boolean).length > 1) {
    const err = u => {
      const m = atL(u);
      const c = filmLabFromMix(m, pigments, white);
      return Math.hypot(c[1] - target[1], c[2] - target[2]) + 0.5 * Math.abs(c[0] - target[0]);
    };
    let best = err(unit);
    let step = 0.5;
    for (let round = 0; round < 6; round++, step /= 2) {
      for (let j = 0; j < k; j++) {
        if (!named[j]) continue;
        for (const dir of [1, -1]) {
          const u = unit.map((v, q) => (q === j ? Math.max(0.1 * base[q] / total, v * (1 + dir * step)) : v));
          const su = u.reduce((a, v) => a + v, 0);
          const un = u.map(v => v / su);
          const e = err(un);
          if (e < best - 1e-3) {
            best = e;
            unit = un;
          }
        }
      }
    }
  }
  return atL(unit);
}

// --- Geometry & simplification helpers ---

const roundN = (v, decimals) => {
  const f = 10 ** decimals;
  const r = Math.round(v * f) / f;
  return Object.is(r, -0) ? 0 : r;
};

const deepClone = v => JSON.parse(JSON.stringify(v));

function strokeLengthMm(points) {
  let len = 0;
  for (let i = 1; i < points.length; i++) {
    len += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
  }
  return len;
}

function strokeBox(points) {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const pt of points) {
    if (pt[0] < x0) x0 = pt[0];
    if (pt[0] > x1) x1 = pt[0];
    if (pt[1] < y0) y0 = pt[1];
    if (pt[1] > y1) y1 = pt[1];
  }
  return [x0, y0, x1, y1];
}

function boxesIntersect(a, b) {
  return !(a[2] < b[0] || a[0] > b[2] || a[3] < b[1] || a[1] > b[3]);
}

function pointInBox(pt, box) {
  return pt[0] >= box[0] && pt[0] <= box[2] && pt[1] >= box[1] && pt[1] <= box[3];
}

function strokeMatchesBox(points, box, mode = 'any') {
  if (mode === 'all') return points.every(pt => pointInBox(pt, box));
  if (mode === 'centroid') {
    let sx = 0;
    let sy = 0;
    for (const pt of points) {
      sx += pt[0];
      sy += pt[1];
    }
    return pointInBox([sx / points.length, sy / points.length], box);
  }
  return points.some(pt => pointInBox(pt, box));
}

function pointSegMetrics(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  let t = 0;
  if (len2 > 1e-12) t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
  const px = a[0] + dx * t;
  const py = a[1] + dy * t;
  const dist = Math.hypot(p[0] - px, p[1] - py);
  const pa = a[2] ?? 1;
  const pb = b[2] ?? 1;
  const pInterp = pa + (pb - pa) * t;
  const pDiff = Math.abs((p[2] ?? 1) - pInterp);
  return { dist, pDiff };
}

/** Ramer-Douglas-Peucker simplification preserving xy within tolMm and pressure features within pressureTol. */
export function simplifyStrokePoints(points, tolMm, pressureTol = 0.08) {
  if (!(tolMm > 0) || points.length <= 2) {
    return { points: points.map(q => [...q]), removed: 0, maxDeviationMm: 0 };
  }
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [i0, i1] = stack.pop();
    if (i1 - i0 <= 1) continue;
    let worstIdx = -1;
    let worstScore = 0;
    for (let i = i0 + 1; i < i1; i++) {
      const { dist, pDiff } = pointSegMetrics(points[i], points[i0], points[i1]);
      const score = Math.max(dist / tolMm, pDiff / pressureTol);
      if (score > 1 && score > worstScore) {
        worstScore = score;
        worstIdx = i;
      }
    }
    if (worstIdx >= 0) {
      keep[worstIdx] = 1;
      stack.push([i0, worstIdx], [worstIdx, i1]);
    }
  }
  const out = [];
  let maxDev = 0;
  let prevKeep = 0;
  for (let i = 0; i < points.length; i++) {
    if (keep[i]) {
      if (i > prevKeep + 1) {
        for (let j = prevKeep + 1; j < i; j++) {
          const { dist } = pointSegMetrics(points[j], points[prevKeep], points[i]);
          if (dist > maxDev) maxDev = dist;
        }
      }
      out.push([...points[i]]);
      prevKeep = i;
    }
  }
  return { points: out, removed: points.length - out.length, maxDeviationMm: maxDev };
}

// --- Graded plane evaluation ---

function evalGradedPlaneMm(plane, xMm, yMm) {
  const xCell = xMm / plane.cellMm;
  const yCell = yMm / plane.cellMm;
  const raw = 1 + (plane.shift ?? 0) + plane.gx * (xCell - plane.cx) + plane.gy * (yCell - plane.cy);
  return Math.max(plane.lo, Math.min(plane.hi, raw));
}

function gradedFromPlane(plane, strokes, rotateDeg = 0) {
  if (!plane || (!plane.gx && !plane.gy) || !strokes.length) return null;
  const baseRad = Math.atan2(plane.gy, plane.gx);
  const rotRad = (rotateDeg * Math.PI) / 180;
  const dirDeg = +((((baseRad + rotRad) * 180) / Math.PI + 540) % 360 - 180).toFixed(2);
  const dx = Math.cos(baseRad);
  const dy = Math.sin(baseRad);

  // Project pre-transform stroke points along the plane gradient direction.
  let minU = Infinity;
  let maxU = -Infinity;
  const samples = [];
  for (const st of strokes) {
    for (const pt of st.points) {
      const u = pt[0] * dx + pt[1] * dy;
      const actual = evalGradedPlaneMm(plane, pt[0], pt[1]);
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      samples.push([u, actual]);
    }
  }
  const span = maxU - minU;
  if (!(span > 1e-6) || samples.length < 2) return null;

  // Least-squares linear ramp on [minU, maxU] to minimize approximation error when plane clamps.
  let sumT = 0;
  let sumY = 0;
  let sumTT = 0;
  let sumTY = 0;
  for (const [u, y] of samples) {
    const t = (u - minU) / span;
    sumT += t;
    sumY += y;
    sumTT += t * t;
    sumTY += t * y;
  }
  const m = samples.length;
  const det = m * sumTT - sumT * sumT;
  let start = 1;
  let end = 1;
  if (Math.abs(det) > 1e-12) {
    const a = (sumTT * sumY - sumT * sumTY) / det;
    const b = (m * sumTY - sumT * sumY) / det;
    start = a;
    end = a + b;
  }
  start = +Math.max(0, Math.min(4, start)).toFixed(3);
  end = +Math.max(0, Math.min(4, end)).toFixed(3);
  if (Math.abs(end - start) < 0.002) return null;

  let maxErr = 0;
  let sqErr = 0;
  let clampedPoints = 0;
  for (const [u, actual] of samples) {
    const t = (u - minU) / span;
    const pred = start + (end - start) * t;
    const err = Math.abs(pred - actual);
    if (err > maxErr) maxErr = err;
    sqErr += err * err;
    if (actual <= plane.lo + 1e-6 || actual >= plane.hi - 1e-6) clampedPoints++;
  }
  return {
    graded: { direction: dirDeg, start, end },
    residual: {
      maxFactorError: +maxErr.toFixed(4),
      rmsFactorError: +Math.sqrt(sqErr / samples.length).toFixed(4),
      clampedPoints,
      totalPoints: samples.length,
    },
  };
}

// --- Brush allocation ---

function brushWidthTag(widthMm) {
  return String(+widthMm.toFixed(2)).replace(/\.0+$/, '').replace('.', '_');
}

function allocateBrush(brushes, { shape, widthMm }) {
  const normW = +Number(widthMm).toFixed(3);
  for (const [name, b] of Object.entries(brushes)) {
    const bShape = b.shape ?? 'round';
    if (bShape === shape && Math.abs(b.widthMm - normW) <= 1e-3 && b.bladeAngle == null && b.held == null) {
      return name;
    }
  }
  const prefix = shape === 'flat' ? 'auto_flat' : shape === 'round' ? 'auto_round' : `auto_${shape}`;
  let name = `${prefix}_${brushWidthTag(normW)}`;
  let suffix = 2;
  while (Object.hasOwn(brushes, name)) {
    name = `${prefix}_${brushWidthTag(normW)}_${suffix++}`;
  }
  brushes[name] = { shape, widthMm: normW };
  return name;
}

// --- Source validation & catalog ---

function validateSource(source) {
  if (!source || typeof source !== 'object' || source.format !== AUTO_SOURCE_FORMAT) {
    throw new Error(`import-auto: expected an Auto source bundle with format "${AUTO_SOURCE_FORMAT}"`);
  }
  if (!Array.isArray(source.washes) || !source.sheet?.widthMm || !source.sheet?.heightMm) {
    throw new Error('import-auto: invalid Auto source bundle (missing sheet or washes)');
  }
  if (!source.pigmentSpecs || typeof source.pigmentSpecs !== 'object') {
    throw new Error('import-auto: invalid Auto source bundle (missing pigmentSpecs)');
  }
}

/**
 * Inspect available Auto washes and brush groups without importing anything.
 * L4b-only. Returns filtered summary rows so an author can choose what (if anything) to import.
 */
export function catalogAutoWashes(source, filter = {}, { level = 'L4b' } = {}) {
  assertOpenBookLevel(level);
  validateSource(source);
  const f = filter ?? {};
  const washSet = f.wash != null
    ? new Set([Number(f.wash)])
    : Array.isArray(f.washes)
      ? new Set(f.washes.map(Number))
      : null;
  const formNeedle = typeof f.form === 'string' && f.form.trim() ? f.form.trim().toLowerCase() : null;
  const rows = [];

  for (const w of source.washes) {
    if (washSet && !washSet.has(w.wash)) continue;
    if (f.autoId != null && w.autoId !== f.autoId) continue;
    if (f.refId != null && w.refId !== f.refId) continue;
    if (f.session != null && w.session !== Number(f.session)) continue;
    if (f.stage != null && w.stage !== Number(f.stage)) continue;
    if (f.kind != null && w.kind !== f.kind) continue;
    if (f.move != null && w.move !== f.move) continue;
    if (f.gradedOnly && !w.gradedPlane) continue;
    if (f.minStrokes != null && w.strokes.length < Number(f.minStrokes)) continue;
    if (f.maxStrokes != null && w.strokes.length > Number(f.maxStrokes)) continue;
    if (f.brushGroup != null && !w.brushGroups.some(g => g.key === f.brushGroup)) continue;
    if (formNeedle && !w.forms.some(fm => fm.name.toLowerCase().includes(formNeedle))) continue;
    if (Array.isArray(f.boxMm) && f.boxMm.length === 4) {
      if (!w.boxMm || !boxesIntersect(w.boxMm, f.boxMm.map(Number))) continue;
    }
    rows.push({
      wash: w.wash,
      autoId: w.autoId,
      refId: w.refId ?? null,
      session: w.session,
      stage: w.stage,
      phase: w.phase,
      kind: w.kind,
      move: w.move,
      what: w.what,
      areaMm2: w.areaMm2,
      boxMm: w.boxMm,
      strokes: w.strokes.length,
      graded: Boolean(w.gradedPlane),
      glaze: Boolean(w.glaze),
      dampParent: w.dampParent ?? null,
      forms: w.forms,
      paint: w.paintPreview ?? null,
      brushGroups: w.brushGroups,
      edges: w.edges
        ? {
            policy: w.edges.policy,
            softCells: w.edges.softCount,
            hardCells: w.edges.hardCount,
            bestSide: w.edges.bestSide ?? null,
          }
        : null,
      reserveOverlap: w.reserveOverlap ?? null,
    });
  }
  return rows;
}

// --- Target resolution ---

function resolveWashTargets(source, sel, selIndex) {
  const specs = ['wash', 'washes', 'autoId', 'refId'].filter(k => sel[k] != null);
  if (specs.length !== 1) {
    throw new Error(
      `selection ${selIndex + 1}: specify exactly one of "wash", "washes", "autoId", or "refId"`,
    );
  }
  const byWash = new Map(source.washes.map(w => [w.wash, w]));
  const byAutoId = new Map(source.washes.map(w => [w.autoId, w]));
  const byRefId = new Map(source.washes.filter(w => w.refId).map(w => [w.refId, w]));

  const lookupWash = n => {
    const hit = byWash.get(Number(n));
    if (!hit) throw new Error(`selection ${selIndex + 1}: Auto wash ${n} does not exist (1..${source.washes.length})`);
    return hit;
  };
  if (sel.wash != null) return [lookupWash(sel.wash)];
  if (sel.washes != null) {
    if (!Array.isArray(sel.washes) || !sel.washes.length) {
      throw new Error(`selection ${selIndex + 1}: "washes" must be a non-empty array of wash numbers`);
    }
    return sel.washes.map(lookupWash);
  }
  if (sel.autoId != null) {
    const hit = byAutoId.get(String(sel.autoId));
    if (!hit) throw new Error(`selection ${selIndex + 1}: Auto id "${sel.autoId}" not found`);
    return [hit];
  }
  const hit = byRefId.get(String(sel.refId));
  if (!hit) throw new Error(`selection ${selIndex + 1}: Auto refId "${sel.refId}" not found`);
  return [hit];
}

// --- Stroke filtering and spatial/pressure transformation ---

function filterStrokes(wash, sel, who) {
  let list = wash.strokes.map((st, idx) => ({ st, idx }));
  const totalBefore = list.length;

  const knownGroups = new Set(wash.brushGroups.map(g => g.key));
  const wantedGroups = sel.brushGroup != null
    ? [String(sel.brushGroup)]
    : Array.isArray(sel.brushGroups)
      ? sel.brushGroups.map(String)
      : null;

  if (wantedGroups) {
    for (const g of wantedGroups) {
      if (!knownGroups.has(g)) {
        throw new Error(
          `${who}: brushGroup "${g}" not found in Auto wash ${wash.wash} (available: ${[...knownGroups].join(', ') || 'none'})`,
        );
      }
    }
    const wantSet = new Set(wantedGroups);
    list = list.filter(({ st }) => wantSet.has(st.brushGroup));
  }

  if (Array.isArray(sel.dropBrushGroups) && sel.dropBrushGroups.length) {
    const dropSet = new Set(sel.dropBrushGroups.map(String));
    for (const g of dropSet) {
      if (!knownGroups.has(g)) {
        throw new Error(
          `${who}: dropBrushGroups "${g}" not found in Auto wash ${wash.wash} (available: ${[...knownGroups].join(', ') || 'none'})`,
        );
      }
    }
    list = list.filter(({ st }) => !dropSet.has(st.brushGroup));
  }

  if (Array.isArray(sel.strokeIndices)) {
    const picked = [];
    for (const rawIdx of sel.strokeIndices) {
      const i = Number(rawIdx);
      if (!Number.isInteger(i) || i < 0 || i >= wash.strokes.length) {
        throw new Error(`${who}: strokeIndex ${rawIdx} out of range (0..${wash.strokes.length - 1})`);
      }
      const found = list.find(e => e.idx === i);
      if (found) picked.push(found);
    }
    list = picked;
  }

  if (Array.isArray(sel.dropStrokeIndices) && sel.dropStrokeIndices.length) {
    const dropIdx = new Set();
    for (const rawIdx of sel.dropStrokeIndices) {
      const i = Number(rawIdx);
      if (!Number.isInteger(i) || i < 0 || i >= wash.strokes.length) {
        throw new Error(`${who}: dropStrokeIndex ${rawIdx} out of range (0..${wash.strokes.length - 1})`);
      }
      dropIdx.add(i);
    }
    list = list.filter(({ idx }) => !dropIdx.has(idx));
  }

  if (Array.isArray(sel.marks) && sel.marks.length) {
    const markSet = new Set(sel.marks.map(String));
    list = list.filter(({ st }) => st.mark != null && markSet.has(st.mark));
  }

  if (Array.isArray(sel.keepBoxMm)) {
    if (sel.keepBoxMm.length !== 4 || !sel.keepBoxMm.every(Number.isFinite)) {
      throw new Error(`${who}: keepBoxMm must be [x0, y0, x1, y1]`);
    }
    const mode = sel.boxMode ?? 'any';
    list = list.filter(({ st }) => strokeMatchesBox(st.points, sel.keepBoxMm, mode));
  }

  if (Array.isArray(sel.excludeBoxMm)) {
    if (sel.excludeBoxMm.length !== 4 || !sel.excludeBoxMm.every(Number.isFinite)) {
      throw new Error(`${who}: excludeBoxMm must be [x0, y0, x1, y1]`);
    }
    const mode = sel.excludeBoxMode ?? 'any';
    list = list.filter(({ st }) => !strokeMatchesBox(st.points, sel.excludeBoxMm, mode));
  }

  if (sel.minStrokeLengthMm != null) {
    const minL = Number(sel.minStrokeLengthMm);
    list = list.filter(({ st }) => strokeLengthMm(st.points) >= minL);
  }
  if (sel.maxStrokeLengthMm != null) {
    const maxL = Number(sel.maxStrokeLengthMm);
    list = list.filter(({ st }) => strokeLengthMm(st.points) <= maxL);
  }

  if (sel.stride != null) {
    const stride = Number(sel.stride);
    if (!Number.isInteger(stride) || stride < 1) throw new Error(`${who}: stride must be a positive integer`);
    list = list.filter((_, k) => k % stride === 0);
  }

  if (sel.maxStrokes != null) {
    const cap = Number(sel.maxStrokes);
    if (!Number.isInteger(cap) || cap < 1) throw new Error(`${who}: maxStrokes must be a positive integer`);
    list = list.slice(0, cap);
  }

  if (!list.length) {
    throw new Error(
      `${who}: selection matched 0 strokes from Auto wash ${wash.wash} (${totalBefore} available); refusing silent fallback`,
    );
  }

  return {
    selected: list,
    totalBefore,
    droppedByAuthor: totalBefore - list.length,
  };
}

function resolveTransform(sel, strokes, who) {
  const translate = sel.translateMm ?? [0, 0];
  if (!Array.isArray(translate) || translate.length !== 2 || !translate.every(Number.isFinite)) {
    throw new Error(`${who}: translateMm must be [dx, dy]`);
  }
  let sx = 1;
  let sy = 1;
  if (sel.scale != null) {
    if (typeof sel.scale === 'number' && Number.isFinite(sel.scale) && sel.scale > 0) {
      sx = sel.scale;
      sy = sel.scale;
    } else if (Array.isArray(sel.scale) && sel.scale.length === 2 && sel.scale.every(v => Number.isFinite(v) && v > 0)) {
      [sx, sy] = sel.scale;
    } else {
      throw new Error(`${who}: scale must be a positive number or [sx, sy]`);
    }
  }
  const rotateDeg = sel.rotateDeg != null ? Number(sel.rotateDeg) : 0;
  if (!Number.isFinite(rotateDeg)) throw new Error(`${who}: rotateDeg must be finite`);

  let ox = 0;
  let oy = 0;
  if (sel.originMm != null) {
    if (!Array.isArray(sel.originMm) || sel.originMm.length !== 2 || !sel.originMm.every(Number.isFinite)) {
      throw new Error(`${who}: originMm must be [ox, oy]`);
    }
    [ox, oy] = sel.originMm;
  } else if (sx !== 1 || sy !== 1 || rotateDeg !== 0) {
    let cx = 0;
    let cy = 0;
    let count = 0;
    for (const { st } of strokes) {
      for (const pt of st.points) {
        cx += pt[0];
        cy += pt[1];
        count++;
      }
    }
    if (count > 0) {
      ox = cx / count;
      oy = cy / count;
    }
  }

  const brushScale = sel.brushScale != null ? Number(sel.brushScale) : 1;
  if (!(Number.isFinite(brushScale) && brushScale > 0)) throw new Error(`${who}: brushScale must be positive`);
  const brushWidthMm = sel.brushWidthMm != null ? Number(sel.brushWidthMm) : null;
  if (brushWidthMm != null && !(Number.isFinite(brushWidthMm) && brushWidthMm > 0)) {
    throw new Error(`${who}: brushWidthMm must be positive`);
  }
  const brushShape = sel.brushShape ?? null;
  if (brushShape != null && !VALID_BRUSH_SHAPES.has(brushShape)) {
    throw new Error(`${who}: brushShape must be one of ${[...VALID_BRUSH_SHAPES].join(', ')}`);
  }

  const pressureScale = sel.pressureScale != null ? Number(sel.pressureScale) : 1;
  const pressureBias = sel.pressureBias != null ? Number(sel.pressureBias) : 0;
  if (!(Number.isFinite(pressureScale) && pressureScale > 0) || !Number.isFinite(pressureBias)) {
    throw new Error(`${who}: invalid pressureScale/pressureBias`);
  }

  const simplifyTolMm = sel.simplifyTolMm != null ? Number(sel.simplifyTolMm) : 0;
  if (!(Number.isFinite(simplifyTolMm) && simplifyTolMm >= 0)) {
    throw new Error(`${who}: simplifyTolMm must be >= 0`);
  }

  const coordDecimals = sel.coordDecimals != null ? Number(sel.coordDecimals) : 2;
  const pressureDecimals = sel.pressureDecimals != null ? Number(sel.pressureDecimals) : 2;
  if (!Number.isInteger(coordDecimals) || coordDecimals < 0 || coordDecimals > 6) {
    throw new Error(`${who}: coordDecimals must be an integer 0..6`);
  }
  if (!Number.isInteger(pressureDecimals) || pressureDecimals < 1 || pressureDecimals > 5) {
    throw new Error(`${who}: pressureDecimals must be an integer 1..5`);
  }

  const scaleBrush = sel.scaleBrush !== false;
  const spatialBrushFactor = scaleBrush ? Math.sqrt(sx * sy) : 1;

  return {
    dx: translate[0],
    dy: translate[1],
    sx,
    sy,
    ox,
    oy,
    rotateDeg,
    cos: Math.cos((rotateDeg * Math.PI) / 180),
    sin: Math.sin((rotateDeg * Math.PI) / 180),
    clampToSheet: Boolean(sel.clampToSheet),
    brushScale: brushScale * spatialBrushFactor,
    brushWidthMm,
    brushShape,
    pressureScale,
    pressureBias,
    simplifyTolMm,
    coordDecimals,
    pressureDecimals,
    reverseStrokes: sel.reverseStrokes ?? false,
  };
}

// --- Paint mapping & optical loss analysis ---

function buildPaint(wash, sel, source, allowedPalette, allowPaletteAdd, who) {
  const pigmentSpecs = source.pigmentSpecs;
  const pigmentMap = sel.pigmentMap ?? {};
  const strengthScale = sel.strengthScale != null ? Number(sel.strengthScale) : 1;
  if (!(Number.isFinite(strengthScale) && strengthScale > 0)) {
    throw new Error(`${who}: strengthScale must be positive`);
  }

  // Transform Auto's per-pigment amounts vector.
  const mappedAmounts = new Map();
  for (let j = 0; j < source.paints.length; j++) {
    const rawAmt = Number(wash.mix[j] ?? 0) * strengthScale;
    if (!(rawAmt > 1e-7)) continue;
    const origKey = source.paints[j];
    const targetKey = Object.hasOwn(pigmentMap, origKey) ? pigmentMap[origKey] : origKey;
    if (!Object.hasOwn(pigmentSpecs, targetKey)) {
      throw new Error(`${who}: pigment "${targetKey}" is not in the pigment optical table`);
    }
    mappedAmounts.set(targetKey, (mappedAmounts.get(targetKey) ?? 0) + rawAmt);
  }

  const explicitPaint = sel.paint ?? null;
  let paint;
  let opticalLoss = null;
  const usedPigments = [];

  if (explicitPaint && explicitPaint.pigments) {
    paint = deepClone(explicitPaint);
    for (const [k, v] of Object.entries(paint.pigments)) {
      if (!(Number.isFinite(Number(v)) && Number(v) > 0)) {
        throw new Error(`${who}: paint.pigments.${k} must be positive`);
      }
      if (!Object.hasOwn(pigmentSpecs, k)) {
        throw new Error(`${who}: paint pigment "${k}" is not in the pigment optical table`);
      }
      usedPigments.push(k);
    }
    if (!paint.dilution && !paint.swatch) paint.dilution = 'medium';
    opticalLoss = {
      overriddenByAuthor: true,
      note: 'author supplied explicit paint override',
    };
  } else {
    if (!mappedAmounts.size) {
      throw new Error(`${who}: Auto wash ${wash.wash} has zero pigment mass`);
    }
    const keys = [...mappedAmounts.keys()];
    const amounts = keys.map(k => mappedAmounts.get(k));
    const totalStrength = amounts.reduce((a, v) => a + v, 0);
    const pigments = keys.map(k => ({ key: k, ...pigmentSpecs[k] }));
    const white = [255, 255, 255];

    const origRgb = filmRgbFromMix(amounts, pigments, white);
    const origLab = labFromRgb(origRgb, white);
    const swatch = explicitPaint?.swatch ?? rgbToHex(origRgb);
    if (!hexToRgb(swatch)) throw new Error(`${who}: paint.swatch "${swatch}" must be #rrggbb`);
    const dilution = explicitPaint?.dilution ?? nearestDilution(origLab[0]);
    if (!Object.hasOwn(DILUTION_L, dilution)) throw new Error(`${who}: unknown dilution "${dilution}"`);

    const pigmentObj = {};
    for (let i = 0; i < keys.length; i++) {
      const share = amounts[i] / totalStrength;
      if (share > 1e-5) {
        pigmentObj[keys[i]] = +share.toFixed(4);
        usedPigments.push(keys[i]);
      }
    }
    if (!usedPigments.length) {
      const maxI = amounts.indexOf(Math.max(...amounts));
      pigmentObj[keys[maxI]] = 1;
      usedPigments.push(keys[maxI]);
    }
    paint = { pigments: pigmentObj, dilution, swatch };

    // Compute true Auto film Lab BEFORE pigmentMap (when strengthScale == 1 or after strengthScale)
    // so opticalLoss reports both quantization error and any pigmentMap hue/value shift.
    const unmappedKeys = [];
    const unmappedAmounts = [];
    for (let j = 0; j < source.paints.length; j++) {
      const amt = Number(wash.mix[j] ?? 0) * strengthScale;
      if (amt > 1e-7) {
        unmappedKeys.push(source.paints[j]);
        unmappedAmounts.push(amt);
      }
    }
    const unmappedPigments = unmappedKeys.map(k => ({ key: k, ...pigmentSpecs[k] }));
    const unmappedLab = unmappedKeys.length ? labFromRgb(filmRgbFromMix(unmappedAmounts, unmappedPigments, white), white) : origLab;

    // Exact round-trip simulation through scriptMix() to quantify quantization & search bounds loss.
    const simPigments = usedPigments.map(k => ({ key: k, ...pigmentSpecs[k] }));
    const recovered = simulateScriptMix(paint, simPigments);
    const recStrength = recovered.reduce((a, v) => a + v, 0);
    const recLab = filmLabFromMix(recovered, simPigments, white);
    const dE = Math.hypot(origLab[0] - recLab[0], origLab[1] - recLab[1], origLab[2] - recLab[2]);
    const dEFromAuto = Math.hypot(unmappedLab[0] - recLab[0], unmappedLab[1] - recLab[1], unmappedLab[2] - recLab[2]);
    const clampedFloor = totalStrength < SCRIPT_MIX_MIN_STRENGTH;
    const clampedCeiling = totalStrength > SCRIPT_MIX_MAX_STRENGTH;

    opticalLoss = {
      originalStrength: +totalStrength.toFixed(5),
      recoveredStrength: +recStrength.toFixed(5),
      relativeStrengthError: +(Math.abs(recStrength - totalStrength) / Math.max(1e-9, totalStrength)).toFixed(4),
      filmDeltaE: +dE.toFixed(3),
      ...(Object.keys(pigmentMap).length ? { filmDeltaEFromUnmappedAuto: +dEFromAuto.toFixed(3) } : {}),
      swatchHex: swatch,
      clampedFloor,
      clampedCeiling,
      ...(explicitPaint?.swatch ? { swatchOverriddenByAuthor: true } : {}),
      ...(Object.keys(pigmentMap).length ? { pigmentMapApplied: { ...pigmentMap } } : {}),
      ...(strengthScale !== 1 ? { strengthScaleApplied: strengthScale } : {}),
    };
  }

  for (const key of usedPigments) {
    if (!allowedPalette.includes(key)) {
      if (!allowPaletteAdd) {
        throw new Error(
          `${who}: pigment "${key}" is not in target palette [${allowedPalette.join(', ')}] and allowPaletteAdd is false`,
        );
      }
      allowedPalette.push(key);
    }
  }
  if (allowedPalette.length > SCRIPT_PAINTS_MOST) {
    throw new Error(
      `${who}: adding Auto pigments brings palette to ${allowedPalette.length} paints (maximum is ${SCRIPT_PAINTS_MOST})`,
    );
  }

  return { paint, opticalLoss };
}

// --- Edge mapping ---

function mapEdges(wash, move, sel) {
  if (sel.edges != null) {
    if (!VALID_EDGES.has(sel.edges)) throw new Error(`edges must be one of ${[...VALID_EDGES].join(', ')}`);
    const soften = sel.soften ?? null;
    if (soften != null && !VALID_SOFTEN.has(soften)) throw new Error(`soften must be one of ${[...VALID_SOFTEN].join(', ')}`);
    if (soften != null && (sel.edges === 'found' || sel.edges === 'lost')) {
      throw new Error('soften requires edges "mixed"');
    }
    return { edges: sel.edges, soften, edgeLoss: { overriddenByAuthor: true } };
  }

  const info = wash.edges ?? { softCount: 0, hardCount: 0, policy: null, bestSide: null, softOnBestSide: 0, hardOnBestSide: 0 };
  if (move === 'wet on wet' || move === 'beside damp') {
    return {
      edges: 'lost',
      soften: null,
      edgeLoss: info.hasSoftEdges
        ? { softEdgePolylinesLost: info.softEdgesCount }
        : null,
    };
  }

  if (info.softCount === 0) {
    return {
      edges: 'found',
      soften: null,
      edgeLoss: info.hasSoftEdges ? { softEdgePolylinesLost: info.softEdgesCount } : null,
    };
  }

  // On wet-on-dry, painting-script 2 can only soften one cardinal side (edges: 'mixed', soften: side);
  // setting edges: 'lost' on dry paper would change the move to wet-on-wet.
  const softShareOnBest = info.softCount > 0 ? info.softOnBestSide / info.softCount : 0;
  const hardShareOnBest = info.hardCount > 0 ? info.hardOnBestSide / info.hardCount : 0;
  if (info.bestSide && info.hardCount > 0 && softShareOnBest >= 0.6 && hardShareOnBest <= 0.25) {
    return {
      edges: 'mixed',
      soften: info.bestSide,
      edgeLoss: {
        kind: 'cardinal-side-approximation',
        autoSoftCells: info.softCount,
        autoHardCells: info.hardCount,
        mappedSide: info.bestSide,
        unsoftenedAutoSoftCells: info.softCount - info.softOnBestSide,
        overSoftenedAutoHardCells: info.hardOnBestSide,
        ...(info.hasSoftEdges ? { softEdgePolylinesLost: info.softEdgesCount } : {}),
      },
    };
  }

  return {
    edges: 'found',
    soften: null,
    edgeLoss: {
      kind: 'per-cell-soft-edges-unrepresentable',
      autoSoftCells: info.softCount,
      autoHardCells: info.hardCount,
      policy: info.policy ?? null,
      reason:
        info.hardCount === 0
          ? 'setting edges "lost" on dry paper would switch the move to wet-on-wet; kept "found"'
          : 'Auto soft boundary spans multiple sides and cannot be expressed by a single cardinal soften side',
      ...(info.hasSoftEdges ? { softEdgePolylinesLost: info.softEdgesCount } : {}),
    },
  };
}

// --- Convert one selected Auto wash (or brush-group slice) into a painting-script 2 passage ---

function convertSlice({ wash, selectedStrokes, droppedByAuthor, authorId, sel, source, brushes, palette, allowPaletteAdd, prevContext }) {
  const who = `passage ${authorId} (Auto wash ${wash.wash})`;
  const tr = resolveTransform(sel, selectedStrokes, who);
  const { paint, opticalLoss } = buildPaint(wash, sel, source, palette, allowPaletteAdd, who);

  const stage = sel.stage != null ? Number(sel.stage) : Math.max(1, Math.min(5, Math.round(wash.stage ?? 2)));
  if (!Number.isInteger(stage) || stage < 1 || stage > 5) throw new Error(`${who}: stage must be integer 1..5`);

  const defaultKind = wash.kind === 'strokes' ? 'strokes' : 'wash';
  const kind = sel.kind ?? defaultKind;
  if (!VALID_KINDS.has(kind)) throw new Error(`${who}: kind must be one of ${[...VALID_KINDS].join(', ')}`);

  // Determine wetness, session continuity, and move.
  const preserveSession = sel.preserveSessionWetness !== false;
  const sameAutoSessionAsPrev = Boolean(
    preserveSession && prevContext && prevContext.autoSession === wash.session && prevContext.id,
  );

  let paper = sel.paper ?? null;
  let wait = sel.wait ?? null;
  let into = sel.into !== undefined ? sel.into : undefined;
  let loadWord = sel.load !== undefined ? sel.load : undefined;
  const wetnessLosses = [];

  if (paper == null) {
    if (wash.move === 'dry on dry') {
      paper = 'dry';
      if (loadWord === undefined) loadWord = 'dry';
    } else if (wash.move === 'wet on wet') {
      paper = wash.glossy ? 'glossy' : 'wet';
    } else if (wash.move === 'beside damp') {
      if (sameAutoSessionAsPrev || (into != null && prevContext?.id === into)) {
        paper = 'damp';
      } else {
        paper = 'dry';
        wetnessLosses.push({
          kind: 'beside-damp-downgraded',
          reason: 'Auto "beside damp" requires an immediately preceding passage in the same wet session; downgraded to wet on dry',
        });
      }
    } else {
      paper = 'dry';
    }
  }
  if (!VALID_PAPERS.has(paper)) throw new Error(`${who}: paper must be one of ${[...VALID_PAPERS].join(', ')}`);

  if (wait == null) {
    if (into != null) {
      wait = paper === 'damp' ? 'damp' : 'none';
    } else if (sameAutoSessionAsPrev) {
      wait = paper === 'damp' ? 'damp' : 'none';
      if (paper === 'damp' || (wash.move === 'wet on wet' && wash.dampParent)) {
        into = prevContext.id;
      }
    } else {
      wait = 'dry';
    }
  }
  if (!VALID_WAITS.has(wait)) throw new Error(`${who}: wait must be one of ${[...VALID_WAITS].join(', ')}`);

  if (into === undefined) into = null;
  if (paper === 'damp' && (!prevContext?.id || wait === 'dry')) {
    throw new Error(`${who}: paper "damp" requires an immediately preceding passage and wait "damp" or "none"`);
  }
  if (into != null && (!prevContext?.id || prevContext.id !== into || wait === 'dry')) {
    throw new Error(`${who}: "into" must name the immediately preceding passage ("${prevContext?.id ?? 'none'}") with wait "damp" or "none"`);
  }

  // Record dampParent semantics loss when importing a charge.
  if (wash.dampParent) {
    const hostImmediate = Boolean(prevContext && prevContext.autoId === wash.dampParent && wait !== 'dry');
    wetnessLosses.push({
      kind: 'charge-damp-parent',
      autoKind: wash.kind,
      dampParent: wash.dampParent,
      hostImmediatelyPreceded: hostImmediate,
      note: hostImmediate
        ? 'imported into same wet session via linear "into", but script passages run as wash rather than Auto kind "charge" with explicit dampParent handle'
        : 'Auto charge dampParent host does not immediately precede this passage; wet-host coupling is broken or indirect',
    });
  }

  // Match passage water load to Auto's q.load.water without distorting explicit strokes.
  const effectiveMove =
    loadWord === 'dry'
      ? 'dry on dry'
      : paper === 'wet' || paper === 'glossy'
        ? 'wet on wet'
        : paper === 'damp' && wait !== 'dry'
          ? 'beside damp'
          : 'wet on dry';

  const defaultScriptWater =
    effectiveMove === 'dry on dry'
      ? LOAD_WATER.dry
      : effectiveMove === 'wet on wet'
        ? 0.88
        : effectiveMove === 'beside damp'
          ? 0.62
          : stage === 3
            ? 0.58
            : 0.62;

  if (loadWord === undefined && Number.isFinite(wash.loadWater)) {
    const defaultDiff = Math.abs(defaultScriptWater - wash.loadWater);
    if (defaultDiff > 0.005) {
      const cand = nearestLoadWord(wash.loadWater);
      // Only set handling.load if it improves on moveOf's default and does not switch to dry-on-dry unintentionally.
      const safe = cand.word !== 'dry' || wash.move === 'dry on dry';
      if (safe && Math.abs(cand.delta) + 1e-6 < defaultDiff) {
        loadWord = cand.word;
      }
    }
  }
  if (loadWord != null && !VALID_LOADS.has(loadWord)) {
    throw new Error(`${who}: load must be one of ${[...VALID_LOADS].join(', ')}`);
  }

  const effectiveWater = loadWord != null ? LOAD_WATER[loadWord] : defaultScriptWater;
  if (Number.isFinite(wash.loadWater) && Math.abs(effectiveWater - wash.loadWater) > 0.005) {
    wetnessLosses.push({
      kind: 'passage-water-quantized',
      autoWater: wash.loadWater,
      scriptWater: effectiveWater,
      delta: +(effectiveWater - wash.loadWater).toFixed(4),
      loadWord: loadWord ?? '(move default)',
    });
  }

  // Glaze / phase / uptake divergence (value-shared.mjs: glaze = phase==='shadow' || overUnder || glaze).
  const autoIsGlaze = wash.phase === 'shadow' || Boolean(wash.overUnder || wash.glaze);
  const scriptPhase = stage === 3 || stage === 5 ? 'shadow' : stage <= 2 ? 'light' : 'mid';
  const scriptIsGlaze = scriptPhase === 'shadow';
  if (autoIsGlaze && !scriptIsGlaze && effectiveMove === 'wet on dry') {
    wetnessLosses.push({
      kind: 'glaze-technique-uptake',
      autoPhase: wash.phase,
      autoGlaze: Boolean(wash.glaze),
      autoOverUnder: Boolean(wash.overUnder),
      stage,
      note: 'planScriptWashes maps stage 4 to phase "mid" (wet on dry uptake 0.02 ml/cm2) instead of "glazed" (0.015 ml/cm2)',
    });
  }

  // Transform strokes and collect exact path/field loss counters.
  let workList = selectedStrokes.map(({ st, idx }) => ({ st, idx }));
  if (tr.reverseStrokes === true || tr.reverseStrokes === 'order' || tr.reverseStrokes === 'both') {
    workList.reverse();
  }

  const strokeStats = {
    inputStrokes: workList.length,
    outputStrokes: 0,
    droppedShortStrokes: 0,
    inputPoints: 0,
    outputPoints: 0,
    simplifiedPointsRemoved: 0,
    maxSimplifyDeviationMm: 0,
    widthMultiplierDroppedNonOne: 0,
    widthMultiplierRange: [Infinity, -Infinity],
    widthMultiplierDroppedUnit: 0,
    pressureClampedSchemaAbove12: 0,
    pressureClampedExecutorBelow005: 0,
    pressureClampedExecutorAbove10: 0,
    speedClampedBelow2: 0,
    speedClampedAbove400: 0,
    outOfSheetPoints: 0,
    clampedToSheetPoints: 0,
    laneStrokesConvertedToFlatSweep: 0,
    strokeWaterLoadQuantized: 0,
    maxStrokeWaterLoadDelta: 0,
    strokeWaterMultiplierLost: 0,
    strokeChargeLost: 0,
    strokeVarietyZeroLost: 0,
    strokeVarietyNonZeroLost: 0,
    strokeSeedLost: 0,
    strokeMarkTagDropped: 0,
    strokeFeatureIdsDropped: 0,
    bladeAngleDroppedNonFlat: 0,
    fixedHoldDroppedNonFlat: 0,
    brushWidthsUsed: new Set(),
    nonStandardKitCapacityBrushes: new Set(),
  };

  const brushUsageCount = new Map();
  const convertedStrokes = [];
  const sheetW = source.sheet.widthMm;
  const sheetH = source.sheet.heightMm;

  for (const { st } of workList) {
    if (!Array.isArray(st.points) || st.points.length < 2) {
      strokeStats.droppedShortStrokes++;
      continue;
    }
    strokeStats.inputPoints += st.points.length;

    const isLane = st.kind === 'lane';
    if (isLane) strokeStats.laneStrokesConvertedToFlatSweep++;

    const rawFlat = Boolean(st.flat) || isLane;
    const shape = tr.brushShape ?? (rawFlat ? 'flat' : 'round');
    const widthMm = tr.brushWidthMm ?? Math.max(0.2, +(2 * st.radiusMm * tr.brushScale).toFixed(3));
    const brushName = allocateBrush(brushes, { shape, widthMm });
    brushUsageCount.set(brushName, (brushUsageCount.get(brushName) ?? 0) + 1);
    strokeStats.brushWidthsUsed.add(`${shape}:${widthMm}`);

    // Track brushes whose kitBrushOf water capacity differs from Auto's no-kit strokeLoadCellsFor.
    if (shape === 'round' && (widthMm < 3 - 1e-3 || widthMm > 17 + 1e-3)) {
      strokeStats.nonStandardKitCapacityBrushes.add(`${shape}:${widthMm}`);
    }

    let pts = st.points.map(q => {
      const rx = (q[0] - tr.ox) * tr.sx;
      const ry = (q[1] - tr.oy) * tr.sy;
      let x = tr.ox + rx * tr.cos - ry * tr.sin + tr.dx;
      let y = tr.oy + rx * tr.sin + ry * tr.cos + tr.dy;

      if (x < 0 || x > sheetW || y < 0 || y > sheetH) {
        strokeStats.outOfSheetPoints++;
        if (tr.clampToSheet) {
          x = Math.max(0, Math.min(sheetW, x));
          y = Math.max(0, Math.min(sheetH, y));
          strokeStats.clampedToSheetPoints++;
        }
      }

      const rawP = q[2] != null ? Number(q[2]) : 0.7;
      let p = rawP * tr.pressureScale + tr.pressureBias;
      if (p > SCHEMA_PRESSURE_MAX) {
        strokeStats.pressureClampedSchemaAbove12++;
        p = SCHEMA_PRESSURE_MAX;
      }
      if (p < 0) p = 0;
      if (p < WRITTEN_PRESSURE_MIN) strokeStats.pressureClampedExecutorBelow005++;
      if (p > WRITTEN_PRESSURE_MAX) strokeStats.pressureClampedExecutorAbove10++;

      const outPt = [roundN(x, tr.coordDecimals), roundN(y, tr.coordDecimals), roundN(p, tr.pressureDecimals)];

      if (q.length >= 4 && Number.isFinite(q[3]) && q[3] > 0) {
        const v = Number(q[3]);
        if (v < WRITTEN_SPEED_MIN) strokeStats.speedClampedBelow2++;
        if (v > WRITTEN_SPEED_MAX) strokeStats.speedClampedAbove400++;
        outPt.push(roundN(v, 1));
      }

      if (q.length >= 5 && q[4] != null) {
        const wScale = Number(q[4]);
        if (Math.abs(wScale - 1) > 1e-6) {
          strokeStats.widthMultiplierDroppedNonOne++;
          strokeStats.widthMultiplierRange[0] = Math.min(strokeStats.widthMultiplierRange[0], wScale);
          strokeStats.widthMultiplierRange[1] = Math.max(strokeStats.widthMultiplierRange[1], wScale);
        } else {
          strokeStats.widthMultiplierDroppedUnit++;
        }
      }
      return outPt;
    });

    if (tr.reverseStrokes === 'points' || tr.reverseStrokes === 'both') {
      pts.reverse();
    }

    if (tr.simplifyTolMm > 0 && pts.length > 2) {
      const simp = simplifyStrokePoints(pts, tr.simplifyTolMm);
      pts = simp.points;
      strokeStats.simplifiedPointsRemoved += simp.removed;
      if (simp.maxDeviationMm > strokeStats.maxSimplifyDeviationMm) {
        strokeStats.maxSimplifyDeviationMm = simp.maxDeviationMm;
      }
    }

    strokeStats.outputPoints += pts.length;
    const outSt = { points: pts, _brushName: brushName };

    if (st.angle != null) {
      if (shape === 'flat') {
        outSt.bladeAngle = roundN(Number(st.angle) + tr.rotateDeg, 1);
      } else {
        strokeStats.bladeAngleDroppedNonFlat++;
      }
    }
    if (st.held === 'fixed') {
      if (shape === 'flat') {
        outSt.held = 'fixed';
      } else {
        strokeStats.fixedHoldDroppedNonFlat++;
      }
    }
    if (st.waterLoad != null && Number.isFinite(st.waterLoad)) {
      const cand = nearestLoadWord(Number(st.waterLoad));
      outSt.load = cand.word;
      if (Math.abs(cand.delta) > 0.005) {
        strokeStats.strokeWaterLoadQuantized++;
        strokeStats.maxStrokeWaterLoadDelta = Math.max(strokeStats.maxStrokeWaterLoadDelta, Math.abs(cand.delta));
      }
    }
    if (st.water != null && Math.abs(Number(st.water) - 1) > 1e-4) strokeStats.strokeWaterMultiplierLost++;
    if (st.charge != null && Math.abs(Number(st.charge) - 1) > 1e-4) strokeStats.strokeChargeLost++;
    if (st.variety === 0) strokeStats.strokeVarietyZeroLost++;
    else if (st.variety != null) strokeStats.strokeVarietyNonZeroLost++;
    if (st.seed != null) strokeStats.strokeSeedLost++;
    if (st.mark != null) strokeStats.strokeMarkTagDropped++;
    if (st.featureIds != null) strokeStats.strokeFeatureIdsDropped++;

    convertedStrokes.push(outSt);
  }

  if (!convertedStrokes.length) {
    throw new Error(`${who}: no valid strokes with >= 2 points remained after filtering`);
  }
  strokeStats.outputStrokes = convertedStrokes.length;

  // Choose the most frequent brush as passage default; only write per-stroke `brush` when it differs.
  let passageBrush = null;
  let bestCount = -1;
  for (const [bName, cnt] of brushUsageCount.entries()) {
    if (cnt > bestCount) {
      bestCount = cnt;
      passageBrush = bName;
    }
  }
  const cleanStrokes = convertedStrokes.map(({ _brushName, ...rest }) =>
    _brushName === passageBrush ? rest : { ...rest, brush: _brushName },
  );

  // Graded plane conversion (only valid on kind === 'wash').
  let graded = null;
  let gradedLoss = null;
  if (sel.graded !== undefined) {
    if (sel.graded !== null) {
      if (kind !== 'wash') throw new Error(`${who}: graded is only supported on kind "wash"`);
      graded = deepClone(sel.graded);
      gradedLoss = { overriddenByAuthor: true };
    } else if (wash.gradedPlane) {
      gradedLoss = { kind: 'dropped-by-author' };
    }
  } else if (wash.gradedPlane) {
    if (kind !== 'wash') {
      gradedLoss = {
        kind: 'unrepresentable-on-non-wash',
        passageKind: kind,
        autoRange: wash.gradedPlane.range,
        reason: 'painting-script 2 only allows "graded" on kind "wash"',
      };
    } else {
      const rawStrokes = selectedStrokes.map(e => e.st);
      const fit = gradedFromPlane(wash.gradedPlane, rawStrokes, tr.rotateDeg);
      if (fit) {
        graded = fit.graded;
        gradedLoss = {
          kind: 'plane-approximated-by-linear-ramp',
          autoRange: wash.gradedPlane.range,
          scriptGraded: fit.graded,
          residual: fit.residual,
          pressureModulationLost: true,
          reason:
            'script graded scales concentration between physical loads without sh._plane clamp or gradeLoadPressure per-load pressure shaping',
        };
      }
    }
  }

  // Edges mapping.
  const { edges, soften, edgeLoss } = mapEdges(wash, effectiveMove, sel);

  // Build schema-clean passage object (never leak Auto-only fields).
  const passage = {
    id: authorId,
    what: sel.what ?? `Imported from Auto wash ${wash.wash}${sel.brushGroup ? ` [${sel.brushGroup}]` : ''}: ${wash.what}`,
    stage,
    kind,
    brush: passageBrush,
    paper,
    wait,
    ...(into != null ? { into } : {}),
    edges,
    ...(soften != null ? { soften } : {}),
    ...(graded ? { graded } : {}),
    ...(wash.glaze && sel.glaze !== null
      ? { glaze: [Math.max(1, wash.glazeRound ?? 1), Math.max(wash.glazeRound ?? 1, wash.glazeRounds ?? 1)] }
      : {}),
    paint,
    ...(loadWord != null ? { handling: { load: loadWord } } : {}),
    ...(sel.why ? { why: sel.why } : {}),
    ...(sel.leave ? { leave: sel.leave } : {}),
    strokes: cleanStrokes,
  };

  // Assemble exact per-passage preservation and loss record.
  const losses = [];
  if (opticalLoss && !opticalLoss.overriddenByAuthor) {
    if (opticalLoss.clampedFloor || opticalLoss.clampedCeiling || opticalLoss.filmDeltaE > 0.05 || opticalLoss.relativeStrengthError > 0.01) {
      losses.push({
        category: 'paint-mix-quantization',
        ...opticalLoss,
      });
    }
  }
  losses.push({
    category: 'written-stroke-hand-waver',
    xyMm: WRITTEN_WAVER_MM,
    pressureFraction: WRITTEN_PRESSURE_WAVER,
    note: 'planScriptWashes compiles explicit strokes through written(), adding deterministic +-0.06 mm xy and +-4% pressure waver',
  });
  if (strokeStats.widthMultiplierDroppedNonOne > 0) {
    losses.push({
      category: 'point-width-multiplier-dropped',
      points: strokeStats.widthMultiplierDroppedNonOne,
      range: strokeStats.widthMultiplierRange.map(v => +v.toFixed(4)),
      reason: 'painting-script 2 point tuples allow at most 4 elements [x, y, p, v]; 5th element q[4] width scale is not representable',
    });
  }
  if (strokeStats.pressureClampedSchemaAbove12 > 0 || strokeStats.pressureClampedExecutorBelow005 > 0 || strokeStats.pressureClampedExecutorAbove10 > 0) {
    losses.push({
      category: 'point-pressure-clamped',
      clampedAboveSchema12: strokeStats.pressureClampedSchemaAbove12,
      clampedByWrittenBelow005: strokeStats.pressureClampedExecutorBelow005,
      clampedByWrittenAbove10: strokeStats.pressureClampedExecutorAbove10,
      note: 'script-marks.mjs written() clamps point pressure to [0.05, 1.0]',
    });
  }
  if (strokeStats.speedClampedBelow2 > 0 || strokeStats.speedClampedAbove400 > 0) {
    losses.push({
      category: 'point-speed-clamped',
      below2MmPerS: strokeStats.speedClampedBelow2,
      above400MmPerS: strokeStats.speedClampedAbove400,
    });
  }
  if (strokeStats.droppedShortStrokes > 0) {
    losses.push({ category: 'degenerate-strokes-dropped', count: strokeStats.droppedShortStrokes });
  }
  if (strokeStats.simplifiedPointsRemoved > 0) {
    losses.push({
      category: 'author-path-simplification',
      toleranceMm: tr.simplifyTolMm,
      pointsRemoved: strokeStats.simplifiedPointsRemoved,
      maxDeviationMm: +strokeStats.maxSimplifyDeviationMm.toFixed(4),
    });
  }
  if (strokeStats.laneStrokesConvertedToFlatSweep > 0) {
    losses.push({
      category: 'lane-kind-converted-to-flat-sweep',
      count: strokeStats.laneStrokesConvertedToFlatSweep,
      reason: 'written() emits kind "sweep"; flat brush radius is used directly without edgeHalfWidth splay inversion',
    });
  }
  if (strokeStats.strokeWaterLoadQuantized > 0) {
    losses.push({
      category: 'stroke-waterLoad-quantized',
      strokes: strokeStats.strokeWaterLoadQuantized,
      maxDelta: +strokeStats.maxStrokeWaterLoadDelta.toFixed(4),
    });
  }
  if (strokeStats.strokeWaterMultiplierLost > 0) {
    losses.push({ category: 'stroke-water-multiplier-lost', strokes: strokeStats.strokeWaterMultiplierLost });
  }
  if (strokeStats.strokeChargeLost > 0) {
    losses.push({ category: 'stroke-charge-multiplier-lost', strokes: strokeStats.strokeChargeLost });
  }
  if (strokeStats.strokeVarietyZeroLost > 0 || strokeStats.strokeVarietyNonZeroLost > 0) {
    losses.push({
      category: 'stroke-variety-lost',
      strokesWithVarietyZero: strokeStats.strokeVarietyZeroLost,
      strokesWithNonZeroVariety: strokeStats.strokeVarietyNonZeroLost,
      reason: 'painting-script 2 has no per-stroke variety field; script strokes execute with global stroke variety instead of Auto variety=0',
    });
  }
  if (strokeStats.strokeSeedLost > 0) {
    losses.push({ category: 'stroke-seed-lost', strokes: strokeStats.strokeSeedLost });
  }
  if (strokeStats.strokeMarkTagDropped > 0) {
    losses.push({
      category: 'stroke-mark-tag-dropped',
      strokes: strokeStats.strokeMarkTagDropped,
      note: 'path coordinates, pressures, and speeds of each mark are preserved in points; only the metadata tag is dropped',
    });
  }
  if (strokeStats.bladeAngleDroppedNonFlat > 0 || strokeStats.fixedHoldDroppedNonFlat > 0) {
    losses.push({
      category: 'flat-blade-attributes-dropped-on-round-override',
      bladeAngleDropped: strokeStats.bladeAngleDroppedNonFlat,
      fixedHoldDropped: strokeStats.fixedHoldDroppedNonFlat,
    });
  }
  if (kind === 'wash') {
    losses.push({
      category: 'wash-calibration-regime-difference',
      autoBrushGroupCount: brushUsageCount.size,
      multiBrushGroup: brushUsageCount.size > 1,
      reason:
        'planScriptWashes tags intent.script, so paint.mjs uses standard script wash calibration rather than Auto washInstrumentsByGroup/roundWash per-brush-size calibration',
    });
  }
  if (strokeStats.nonStandardKitCapacityBrushes.size > 0) {
    losses.push({
      category: 'kit-water-capacity-interpolation',
      brushes: [...strokeStats.nonStandardKitCapacityBrushes].sort(),
      reason:
        'script strokes attach kit:{shape,widthMm} (extrapolated linearly outside round4..round24), while Auto strokes without kit round up to the nearest brushes.json entry',
    });
  }
  for (const wl of wetnessLosses) losses.push({ category: wl.kind, ...wl });
  if (gradedLoss) losses.push({ category: 'graded-demand', ...gradedLoss });
  if (edgeLoss) losses.push({ category: 'edge-softening', ...edgeLoss });
  losses.push({
    category: 'raster-mask-reconstructed-from-strokes',
    autoAreaMm2: wash.areaMm2,
    reason: 'planScriptWashes builds passage cells from footprint(strokes) rather than Auto sh.mask/outline',
  });
  if (wash.laneLap != null) {
    losses.push({ category: 'lane-lap-dropped', autoLaneLap: wash.laneLap });
  }
  if (wash.moistureDecision?.locked) {
    losses.push({ category: 'moisture-lock-metadata-dropped', moistureDecision: wash.moistureDecision });
  }
  if (wash.reserveOverlap?.overlappingWashCells > 0) {
    losses.push({
      category: 'auto-reserve-mask-not-inherited',
      overlappingWashCells: wash.reserveOverlap.overlappingWashCells,
      overlappingShare: wash.reserveOverlap.overlappingShare,
      reason: 'Auto plan.protectedCells is never auto-inherited into script.lights; author controls lights explicitly',
    });
  }

  return {
    passage,
    context: { id: authorId, autoSession: wash.session, autoId: wash.autoId },
    record: {
      authorId,
      autoWash: wash.wash,
      autoId: wash.autoId,
      refId: wash.refId ?? null,
      autoSession: wash.session,
      brushGroupsSelected: [...new Set(selectedStrokes.map(e => e.st.brushGroup))],
      droppedStrokesByAuthor: droppedByAuthor,
      preserved: {
        kind,
        stage,
        move: effectiveMove,
        paper,
        wait,
        into,
        strokes: strokeStats.outputStrokes,
        points: strokeStats.outputPoints,
        brushes: [...strokeStats.brushWidthsUsed].sort(),
        graded: Boolean(graded),
        edges,
        soften,
        paint,
      },
      optical: opticalLoss,
      losses,
    },
  };
}

// --- Edit & validate independent author script ---

function applyBaseEdits(passages, edits) {
  if (!Array.isArray(edits) || !edits.length) return [];
  const applied = [];
  for (const edit of edits) {
    if (!edit || typeof edit !== 'object' || typeof edit.id !== 'string') {
      throw new Error('edits: each entry requires a passage "id"');
    }
    const p = passages.find(x => x.id === edit.id);
    if (!p) throw new Error(`edits: passage "${edit.id}" not found in base script`);
    if (edit.set && typeof edit.set === 'object') {
      for (const [k, v] of Object.entries(edit.set)) {
        if (k === 'id' && v !== p.id && passages.some(x => x.id === v)) {
          throw new Error(`edits: cannot rename "${p.id}" to existing id "${v}"`);
        }
        p[k] = deepClone(v);
      }
    }
    if (Array.isArray(edit.remove)) {
      for (const k of edit.remove) delete p[k];
    }
    applied.push(edit.id);
  }
  return applied;
}

function validatePassageChain(passages) {
  if (!passages.length) {
    throw new Error('import-auto: resulting script has 0 passages (no base passages and no Auto selections)');
  }
  const seenIds = new Set();
  let previous = null;
  let prevPaint = null;
  for (const p of passages) {
    if (!p?.id || typeof p.id !== 'string') throw new Error('import-auto: every passage needs a string id');
    if (seenIds.has(p.id)) throw new Error(`import-auto: duplicate passage id "${p.id}"`);
    seenIds.add(p.id);
    const afterWetLift =
      previous?.kind === 'blot' ||
      (previous?.kind === 'lift' && (previous.wait === 'damp' || previous.wait === 'none' || previous.into != null));
    const intoOk =
      previous != null &&
      previous.kind !== 'erase' &&
      p.wait !== 'dry' &&
      (p.into === previous.id || (afterWetLift && p.into === prevPaint?.id));
    if (p.into != null && !intoOk) {
      throw new Error(
        `import-auto: passage "${p.id}" has dangling into "${p.into}" (immediately preceding passage is "${previous?.id ?? 'none'}"); delete it or update it via "edits"`,
      );
    }
    if (p.paper === 'damp' && (!previous || p.wait === 'dry' || (p.into == null && !['damp', 'none'].includes(p.wait)))) {
      throw new Error(
        `import-auto: passage "${p.id}" has paper "damp" without a preceding wet passage; update it via "edits"`,
      );
    }
    previous = p;
    if (p.kind !== 'erase' && p.kind !== 'lift' && p.kind !== 'blot') prevPaint = p;
  }
}

function insertPassage(passages, passage, placement, who) {
  const keys = ['before', 'after', 'replace', 'atIndex'].filter(k => placement[k] != null);
  if (keys.length > 1) throw new Error(`${who}: choose at most one of before, after, replace, atIndex`);
  if (!keys.length) {
    passages.push(passage);
    return passages.length - 1;
  }
  if (placement.atIndex != null) {
    const idx = Number(placement.atIndex);
    if (!Number.isInteger(idx) || idx < 0 || idx > passages.length) {
      throw new Error(`${who}: atIndex ${placement.atIndex} out of range (0..${passages.length})`);
    }
    passages.splice(idx, 0, passage);
    return idx;
  }
  const anchorId = placement.before ?? placement.after ?? placement.replace;
  const idx = passages.findIndex(p => p.id === anchorId);
  if (idx < 0) throw new Error(`${who}: placement anchor "${anchorId}" not found`);
  if (placement.replace != null) {
    passages.splice(idx, 1, passage);
    return idx;
  }
  const at = placement.before != null ? idx : idx + 1;
  passages.splice(at, 0, passage);
  return at;
}

function summarizeLosses(passageReports) {
  const byCategory = {};
  for (const pr of passageReports) {
    for (const item of pr.losses) {
      const cat = item.category;
      if (!byCategory[cat]) byCategory[cat] = { passages: 0, examples: [] };
      byCategory[cat].passages++;
      if (byCategory[cat].examples.length < 3) {
        byCategory[cat].examples.push({ authorId: pr.authorId, autoWash: pr.autoWash, ...item });
      }
    }
  }
  return byCategory;
}

/**
 * Selectively import OPTIONAL author-chosen Auto washes or brush groups into an independent
 * painting-script 2 author script. Enforces L4b-only access, zero automatic inheritance,
 * and zero mandatory fallback.
 */
export function importAutoToScript({ source, baseScript = null, request = {}, level = 'L4b' }) {
  assertOpenBookLevel(level);
  validateSource(source);
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    throw new Error('import-auto: request must be a JSON object');
  }

  let script;
  if (baseScript != null) {
    if (baseScript.format !== SCRIPT_FORMAT) {
      throw new Error(`import-auto: baseScript format must be "${SCRIPT_FORMAT}"`);
    }
    if (Math.abs((baseScript.sheet?.widthMm ?? 0) - source.sheet.widthMm) > 0.5) {
      throw new Error(
        `import-auto: sheet width mismatch (baseScript ${baseScript.sheet?.widthMm} mm vs Auto ${source.sheet.widthMm} mm)`,
      );
    }
    script = deepClone(baseScript);
    script.palette = [...(script.palette ?? [])];
    script.brushes = { ...(script.brushes ?? {}) };
    script.passages = [...(script.passages ?? [])];
    if (script.lights) script.lights = [...script.lights];
  } else {
    script = {
      format: SCRIPT_FORMAT,
      author: request.author ?? 'L4b author (selective Auto import)',
      ...(request.subject ? { subject: request.subject } : {}),
      ...(request.approach ? { approach: request.approach } : {}),
      sheet: {
        widthMm: source.sheet.widthMm,
        heightMm: source.sheet.heightMm,
      },
      palette: Array.isArray(request.palette) ? [...request.palette] : [],
      brushes: request.brushes && typeof request.brushes === 'object' ? deepClone(request.brushes) : {},
      ...(Array.isArray(request.lights) ? { lights: deepClone(request.lights) } : {}),
      passages: [],
    };
  }

  if (request.author && baseScript) script.author = request.author;
  if (request.approach && baseScript) script.approach = request.approach;

  // Apply explicit author deletions on baseScript.
  const deletedPassages = [];
  for (const id of request.deletePassages ?? []) {
    const idx = script.passages.findIndex(p => p.id === id);
    if (idx < 0) throw new Error(`import-auto: deletePassages id "${id}" not found in base script`);
    script.passages.splice(idx, 1);
    deletedPassages.push(id);
  }

  const deletedLights = [];
  if (Array.isArray(request.deleteLights) && request.deleteLights.length) {
    if (!Array.isArray(script.lights)) throw new Error('import-auto: base script has no lights to delete');
    const removeIdx = new Set();
    for (const ref of request.deleteLights) {
      if (typeof ref === 'number' && Number.isInteger(ref) && ref >= 0 && ref < script.lights.length) {
        removeIdx.add(ref);
      } else if (typeof ref === 'string') {
        const idx = script.lights.findIndex(l => l?.what === ref);
        if (idx < 0) throw new Error(`import-auto: deleteLights "${ref}" not found`);
        removeIdx.add(idx);
      } else {
        throw new Error(`import-auto: invalid deleteLights entry ${JSON.stringify(ref)}`);
      }
    }
    script.lights = script.lights.filter((l, i) => {
      if (removeIdx.has(i)) {
        deletedLights.push(l?.what ?? i);
        return false;
      }
      return true;
    });
  }

  const editedPassages = applyBaseEdits(script.passages, request.edits);

  const deletedPigments = [];
  if (Array.isArray(request.deletePigments) && request.deletePigments.length) {
    const usedInBase = new Set();
    for (const p of script.passages) {
      for (const k of Object.keys(p.paint?.pigments ?? {})) usedInBase.add(k);
      for (const c of p.charges ?? []) for (const k of Object.keys(c.pigments ?? {})) usedInBase.add(k);
    }
    for (const k of request.deletePigments) {
      const idx = script.palette.indexOf(k);
      if (idx < 0) throw new Error(`import-auto: deletePigments "${k}" not found in base palette`);
      if (usedInBase.has(k)) throw new Error(`import-auto: cannot delete pigment "${k}" because a kept base passage still uses it`);
      script.palette.splice(idx, 1);
      deletedPigments.push(k);
    }
  }

  const allowPaletteAdd = request.allowPaletteAdd !== false;
  const selections = request.selections ?? [];
  if (!Array.isArray(selections)) throw new Error('import-auto: "selections" must be an array');

  const passageReports = [];
  const replacedPassages = [];
  const existingIds = new Set(script.passages.map(p => p.id));
  const autoContextById = new Map();

  for (let si = 0; si < selections.length; si++) {
    const sel = selections[si];
    if (!sel || typeof sel !== 'object' || Array.isArray(sel)) {
      throw new Error(`selection ${si + 1}: must be an object`);
    }
    const targets = resolveWashTargets(source, sel, si);

    // Expand targets into (wash, strokes, authorId) slices.
    const slices = [];
    for (let ti = 0; ti < targets.length; ti++) {
      const wash = targets[ti];
      const who = `selection ${si + 1} (Auto wash ${wash.wash})`;
      const { selected, droppedByAuthor } = filterStrokes(wash, sel, who);

      if (sel.splitByBrushGroup) {
        const grouped = new Map();
        for (const entry of selected) {
          const k = entry.st.brushGroup;
          if (!grouped.has(k)) grouped.set(k, []);
          grouped.get(k).push(entry);
        }
        for (const [groupKey, groupEntries] of grouped.entries()) {
          const safeTag = groupKey.replace(/[^A-Za-z0-9_-]+/g, '_');
          let authorId = null;
          if (sel.ids && typeof sel.ids === 'object' && !Array.isArray(sel.ids)) {
            authorId = sel.ids[groupKey] ?? sel.ids[`${wash.wash}:${groupKey}`] ?? null;
          } else if (typeof sel.idPrefix === 'string' && sel.idPrefix.trim()) {
            authorId = targets.length > 1
              ? `${sel.idPrefix}_w${wash.wash}_${safeTag}`
              : `${sel.idPrefix}_${safeTag}`;
          }
          if (!authorId) {
            throw new Error(
              `${who}: splitByBrushGroup requires explicit author "idPrefix" or "ids" map (missing id for group "${groupKey}")`,
            );
          }
          slices.push({ wash, selectedStrokes: groupEntries, droppedByAuthor, authorId, groupKey });
        }
      } else {
        let authorId = null;
        if (targets.length === 1) {
          authorId = sel.id ?? (typeof sel.idPrefix === 'string' && sel.idPrefix.trim() ? `${sel.idPrefix}_w${wash.wash}` : null);
        } else if (Array.isArray(sel.ids)) {
          authorId = sel.ids[ti] ?? null;
        } else if (sel.ids && typeof sel.ids === 'object') {
          authorId = sel.ids[String(wash.wash)] ?? sel.ids[wash.autoId] ?? null;
        } else if (typeof sel.idPrefix === 'string' && sel.idPrefix.trim()) {
          authorId = `${sel.idPrefix}_w${wash.wash}`;
        }
        if (typeof authorId !== 'string' || !authorId.trim()) {
          throw new Error(
            `${who}: author must choose an explicit passage "id" (or "ids"/"idPrefix" for multi-wash selection)`,
          );
        }
        slices.push({ wash, selectedStrokes: selected, droppedByAuthor, authorId: authorId.trim(), groupKey: null });
      }
    }

    // Track placement so multi-slice selections stay in order at the chosen anchor.
    let anchor = {
      before: sel.before ?? null,
      after: sel.after ?? null,
      replace: sel.replace ?? null,
      atIndex: sel.atIndex ?? null,
    };

    for (let k = 0; k < slices.length; k++) {
      const slice = slices[k];
      const who = `selection ${si + 1} -> "${slice.authorId}"`;
      if (anchor.replace && k === 0) {
        if (slice.authorId !== anchor.replace && existingIds.has(slice.authorId)) {
          throw new Error(`${who}: duplicate passage id "${slice.authorId}"`);
        }
        existingIds.delete(anchor.replace);
        replacedPassages.push({ replaced: anchor.replace, with: slice.authorId });
      } else if (existingIds.has(slice.authorId)) {
        throw new Error(`${who}: duplicate passage id "${slice.authorId}"`);
      }

      // Inspect what passage will immediately precede this insertion position.
      let insertIdx;
      if (anchor.atIndex != null) insertIdx = Number(anchor.atIndex);
      else if (anchor.before != null) insertIdx = script.passages.findIndex(p => p.id === anchor.before);
      else if (anchor.after != null) {
        const ai = script.passages.findIndex(p => p.id === anchor.after);
        insertIdx = ai >= 0 ? ai + 1 : -1;
      } else if (anchor.replace != null) {
        insertIdx = script.passages.findIndex(p => p.id === anchor.replace);
      } else {
        insertIdx = script.passages.length;
      }
      if (insertIdx < 0) {
        throw new Error(`${who}: placement anchor "${anchor.before ?? anchor.after ?? anchor.replace}" not found`);
      }

      const prevPassage = insertIdx > 0 ? script.passages[insertIdx - 1] : null;
      const prevContext = prevPassage
        ? autoContextById.get(prevPassage.id) ?? { id: prevPassage.id, autoSession: null, autoId: null }
        : null;

      const converted = convertSlice({
        wash: slice.wash,
        selectedStrokes: slice.selectedStrokes,
        droppedByAuthor: slice.droppedByAuthor,
        authorId: slice.authorId,
        sel,
        source,
        brushes: script.brushes,
        palette: script.palette,
        allowPaletteAdd,
        prevContext,
      });

      const placedAt = insertPassage(script.passages, converted.passage, anchor, who);
      existingIds.add(slice.authorId);
      autoContextById.set(slice.authorId, converted.context);
      passageReports.push({ ...converted.record, placedAt });

      // Subsequent slices of the same selection follow directly after the slice just inserted.
      anchor = { after: slice.authorId };
    }
  }

  validatePassageChain(script.passages);

  const importedStrokes = passageReports.reduce((a, r) => a + r.preserved.strokes, 0);
  const importedPoints = passageReports.reduce((a, r) => a + r.preserved.points, 0);
  const report = {
    format: 'l4b-auto-import-report 1',
    level: 'L4b',
    mode: baseScript ? 'merge-into-author-script' : 'new-independent-script',
    autoSource: {
      hash: source.hash ?? null,
      totalAutoWashes: source.washes.length,
      totalAutoStrokes: source.summary?.plannedStrokes ?? source.washes.reduce((a, w) => a + w.strokes.length, 0),
      sheet: source.sheet,
      grid: source.grid ?? null,
      protectedReserveCells: source.reserve?.protectedCells ?? 0,
      autoReserveInherited: false,
    },
    counts: {
      basePassagesBefore: baseScript?.passages?.length ?? 0,
      deletedBasePassages: deletedPassages.length,
      replacedBasePassages: replacedPassages.length,
      editedBasePassages: editedPassages.length,
      importedPassages: passageReports.length,
      finalPassages: script.passages.length,
      importedStrokes,
      importedPoints,
      finalPaletteSize: script.palette.length,
      finalBrushesCount: Object.keys(script.brushes).length,
    },
    deletedPassages,
    deletedLights,
    deletedPigments,
    replacedPassages,
    editedPassages,
    passages: passageReports,
    lossesByCategory: summarizeLosses(passageReports),
  };

  return { script, report };
}
