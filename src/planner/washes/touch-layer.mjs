// Brush-tip detail layer from a richer study, laid over the dry washes.
// Reads a registered study, never target pixels. Connected changed cells within a glaze step stay grouped
// into coherent brush marks rather than per-cell scrawls, with no contrast or area veto dropping genuine features.
import { labOf } from '../../palette/colour.mjs';
import { studyContrast } from '../coarse/study-contrast.mjs';
import { shapeGeometry, markFor, makeMark } from './marks-index.mjs';
import { strokeContactCells, executableStroke } from './wash-coverage.mjs';
import { ContactWorkspace } from '../../physics/brush.mjs';
import { hueSafeMixDist } from '../coarse/multiscale-layer.mjs';
import { studyInventory } from '../coarse/study-inventory.mjs';

/** R7 darkening step: one watercolour glaze step in CIE L* (matches study-washes.mjs GLAZE_STEP_L). */
export const GLAZE_STEP_L = 7;
/** R7 off-hue step: CIE a*b* chroma distance matching one pigment step when not lighter than laid. */
const HUE_OFF = 9.5;
/** Physical diameter (mm) of the smallest #1 rigger brush tip; defines the sole R7 size floor. */
const RIGGER_POINT_MM = 0.4;
export const RIGGER_FOOTPRINT_MM2 = Math.PI * (RIGGER_POINT_MM / 2) ** 2;
/** Physical round brush belly diameters (mm) in the default watercolour detail kit. */
const DEFAULT_KIT_MM = [0.8, 1.4, 2.4, 4, 6.5, 10];
/** Leaf-green Lab hue sector (degrees) and chroma used only to pick foliage brush handling (drops nothing). */
const GREEN_HUE_DEG = [95, 148], GREEN_CHROMA = 8;
/** 4-connected components of a binary mask. */
function connectedParts(mask, pw, ph) {
  const n = pw * ph, seen = new Uint8Array(n), out = [], stack = [];
  for (let s = 0; s < n; s++) {
    if (!mask[s] || seen[s]) continue;
    const cells = []; seen[s] = 1; stack.push(s);
    while (stack.length) {
      const q = stack.pop(); cells.push(q);
      const x = q % pw;
      if (x > 0 && mask[q - 1] && !seen[q - 1]) { seen[q - 1] = 1; stack.push(q - 1); }
      if (x + 1 < pw && mask[q + 1] && !seen[q + 1]) { seen[q + 1] = 1; stack.push(q + 1); }
      if (q >= pw && mask[q - pw] && !seen[q - pw]) { seen[q - pw] = 1; stack.push(q - pw); }
      if (q + pw < n && mask[q + pw] && !seen[q + pw]) { seen[q + pw] = 1; stack.push(q + pw); }
    }
    out.push(cells);
  }
  return out;
}

/**
 * Partition one R7-passing component into homogeneous value/hue sub-features (seeded darkest-first so dark windows
 * and dots inside a lighter shadow band keep their own shape and value). Sub-parts are never absorbed into siblings.
 */
function partitionComponent(cells, L, A, B, pw, ph, cellIdxMap, within) {
  const n = cells.length;
  for (let i = 0; i < n; i++) cellIdxMap[cells[i]] = i;
  const cleanup = () => { for (let i = 0; i < n; i++) cellIdxMap[cells[i]] = -1; };

  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => L[cells[a]] - L[cells[b]]);
  const label = new Int32Array(n).fill(-1);
  const parts = [];
  const stack = [];
  for (let oi = 0; oi < n; oi++) {
    const start = order[oi];
    if (label[start] >= 0) continue;
    const pid = parts.length;
    const sq = cells[start], sL = L[sq], sA = A[sq], sB = B[sq];
    const part = [];
    label[start] = pid;
    stack.push(start);
    while (stack.length) {
      const i = stack.pop();
      part.push(i);
      const q = cells[i], x = q % pw;
      const nbrs = [x > 0 ? q - 1 : -1, x + 1 < pw ? q + 1 : -1, q >= pw ? q - pw : -1, q + pw < pw * ph ? q + pw : -1];
      for (let d = 0; d < 4; d++) {
        const nq = nbrs[d];
        if (nq < 0) continue;
        const ni = cellIdxMap[nq];
        if (ni < 0 || label[ni] >= 0) continue;
        // Measure an edge between neighbours. A smooth ramp can span several
        // neighbour steps while staying within a single glaze of its seed.
        if (Math.hypot(L[nq] - L[q], A[nq] - A[q], B[nq] - B[q]) <= within &&
            Math.abs(L[nq] - sL) <= GLAZE_STEP_L && Math.hypot(A[nq] - sA, B[nq] - sB) <= HUE_OFF) {
          label[ni] = pid;
          stack.push(ni);
        }
      }
    }
    parts.push(part);
  }

  cleanup();
  return parts.filter(p => p.length > 0).map(p => p.map(i => cells[i]));
}

/** Median sRGB colour of `cells` in `grid`. */
function medianRgb(grid, cells) {
  return [0, 1, 2].map(ch => {
    const hist = new Int32Array(256);
    for (let i = 0; i < cells.length; i++) hist[grid[cells[i] * 3 + ch]]++;
    const target = cells.length >> 1; let acc = 0;
    for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc > target) return v; }
    return 255;
  });
}

/**
 * Brush-tip detail marks a richer study adds over what is already laid.
 * Connected changed cells within a glaze step are grouped into coherent marks without an area or contrast veto,
 * while whole-region registration-shift halos along existing reference boundaries are suppressed.
 * Returns groups, lightest first, with `.funnel` per size class (`<0.13`, `0.13-0.2`, `0.2-1`, `1-3`, `3-10`, `10+`).
 */
export function touchesFrom({
  grid, ref, paper, pw, ph, mmX, paperRGB, valueRef = paperRGB,
  kit = DEFAULT_KIT_MM, salt = 0, nonFoliageMask = null, structuralGuide = null,
  acceptFeature = null, inkCarriedMask = null, satisfiedMask = null, formIds = null, namedFormsMeta = null,
}) {
  const pn = pw * ph, cellMm2 = mmX * mmX;
  const L = new Float32Array(pn), A = new Float32Array(pn), B = new Float32Array(pn);
  const changed = new Uint8Array(pn), lighter = new Uint8Array(pn);
  for (let q = 0; q < pn; q++) {
    const [l, a, b] = labOf(grid, q, valueRef); L[q] = l; A[q] = a; B[q] = b;
    if (paper?.[q] || satisfiedMask?.[q] || inkCarriedMask?.[q]) continue;
    const dl = ref.L[q] - l, dh = Math.hypot(a - ref.A[q], b - ref.B[q]);
    if (dl >= -1e-4 && (dl > 1e-4 || dh > 1e-4)) changed[q] = 1;
    if (dl < -1e-4) lighter[q] = 1;
  }

  // A lighter island can be tinted on its reserved ground. A whole-field
  // change of exposure, or a light rim beside a displaced edge, cannot.
  // The registered studies must agree all the way around the island.
  for (const cells of connectedParts(lighter, pw, ph)) {
    const closed = cells.every(q => {
      const x = q % pw;
      if (!x || x === pw - 1 || q < pw || q >= pn - pw) return false;
      return [q - 1, q + 1, q - pw, q + pw].every(n => lighter[n] ||
        (Math.hypot(ref.L[n] - L[n], ref.A[n] - A[n], ref.B[n] - B[n]) < 1e-4 &&
         (L[n] !== L[q] || A[n] !== A[q] || B[n] !== B[q])));
    });
    if (closed) for (const q of cells) changed[q] = 1;
  }

  // Suppress pure registration-shift boundary halos: when an observed study region matches an existing reference
  // region (>=80% reciprocal overlap, same colour within one glaze step) AND a non-zero rigid shift within
  // registration uncertainty strictly reduces their symmetric difference |F Δ R_shifted| < |F Δ R|, clear ONLY the
  // non-overlapping cells that lie in the displaced ribbon (never in-place darkened cells or attached protrusions).
  const refLabels = new Int32Array(pn), refQueue = new Int32Array(pn);
  const refCounts = [], refSeed = [], refSumX = [], refSumY = [], refMinX = [], refMaxX = [], refMinY = [], refMaxY = [];
  for (let start = 0; start < pn; start++) {
    if (refLabels[start]) continue;
    const id = refCounts.length + 1;
    let head = 0, tail = 0;
    refLabels[start] = id; refQueue[tail++] = start;
    const sL = ref.L[start], sA = ref.A[start], sB = ref.B[start];
    let sx = 0, sy = 0, x0 = pw, x1 = 0, y0 = ph, y1 = 0;
    while (head < tail) {
      const q = refQueue[head++], x = q % pw, y = (q / pw) | 0;
      sx += x; sy += y;
      if (x < x0) x0 = x; if (x > x1) x1 = x;
      if (y < y0) y0 = y; if (y > y1) y1 = y;
      const visit = nq => {
        if (nq < 0 || nq >= pn || refLabels[nq]) return;
        if (Math.abs(ref.L[nq] - sL) < 1e-4 && Math.hypot(ref.A[nq] - sA, ref.B[nq] - sB) < 1e-4) {
          refLabels[nq] = id; refQueue[tail++] = nq;
        }
      };
      if (x) visit(q - 1);
      if (x + 1 < pw) visit(q + 1);
      visit(q - pw); visit(q + pw);
    }
    refCounts.push(tail); refSeed.push(start);
    refSumX.push(sx); refSumY.push(sy);
    refMinX.push(x0); refMaxX.push(x1); refMinY.push(y0); refMaxY.push(y1);
  }
  const uncertainty = Math.ceil(0.02 * Math.max(pw, ph)) + 1;
  const featSeen = new Uint8Array(pn);
  const featQueue = refQueue; // reuse buffer after refLabels pass
  for (let start = 0; start < pn; start++) {
    if (!changed[start] || featSeen[start]) continue;
    const r0 = grid[start * 3], g0 = grid[start * 3 + 1], b0 = grid[start * 3 + 2], f0 = formIds ? formIds[start] : 0;
    let head = 0, tail = 0;
    featSeen[start] = 1; featQueue[tail++] = start;
    let fSumX = 0, fSumY = 0, fMinX = pw, fMaxX = 0, fMinY = ph, fMaxY = 0;
    while (head < tail) {
      const q = featQueue[head++], x = q % pw, y = (q / pw) | 0;
      fSumX += x; fSumY += y;
      if (x < fMinX) fMinX = x; if (x > fMaxX) fMaxX = x;
      if (y < fMinY) fMinY = y; if (y > fMaxY) fMaxY = y;
      const visit = nq => {
        if (nq < 0 || nq >= pn || featSeen[nq]) return;
        if (formIds && formIds[nq] !== f0) return;
        if (grid[nq * 3] === r0 && grid[nq * 3 + 1] === g0 && grid[nq * 3 + 2] === b0) {
          featSeen[nq] = 1; featQueue[tail++] = nq;
        }
      };
      if (x) visit(q - 1);
      if (x + 1 < pw) visit(q + 1);
      visit(q - pw); visit(q + pw);
    }
    const fLen = tail;
    if (fLen < 2) continue;
    const counts = new Map();
    for (let i = 0; i < fLen; i++) { const rid = refLabels[featQueue[i]]; counts.set(rid, (counts.get(rid) ?? 0) + 1); }
    let bestId = 0, overlap = 0;
    for (const [rid, c] of counts) if (c > overlap) { bestId = rid; overlap = c; }
    if (!bestId || overlap === fLen) continue; // zero displacement (no spill outside bestId)
    const ri = bestId - 1, rLen = refCounts[ri], rs = refSeed[ri];
    if (overlap / fLen < 0.8 || overlap / rLen < 0.8) continue;
    if (Math.abs(L[start] - ref.L[rs]) >= GLAZE_STEP_L || Math.hypot(A[start] - ref.A[rs], B[start] - ref.B[rs]) >= HUE_OFF) continue;

    const rMinX = refMinX[ri], rMaxX = refMaxX[ri], rMinY = refMinY[ri], rMaxY = refMaxY[ri];
    const dMeanX = fSumX / fLen - refSumX[ri] / rLen, dMeanY = fSumY / fLen - refSumY[ri] / rLen;
    const cand = list => [...new Set(list.filter(v => Number.isFinite(v) && Math.abs(v) <= uncertainty))];
    const dxs = cand([0, Math.round(dMeanX), Math.round(2 * dMeanX), fMinX - rMinX, fMaxX - rMaxX, Math.round(dMeanX) - 1, Math.round(dMeanX) + 1]);
    const dys = cand([0, Math.round(dMeanY), Math.round(2 * dMeanY), fMinY - rMinY, fMaxY - rMaxY, Math.round(dMeanY) - 1, Math.round(dMeanY) + 1]);

    const zeroDiff = (fLen - overlap) + (rLen - overlap);
    let bestDx = 0, bestDy = 0, bestDiff = zeroDiff;
    for (const dx of dxs) {
      for (const dy of dys) {
        if (dx === 0 && dy === 0) continue;
        let ovShift = 0;
        for (let i = 0; i < fLen; i++) {
          const q = featQueue[i], x = q % pw, y = (q / pw) | 0;
          const sx = x - dx < 0 ? 0 : x - dx >= pw ? pw - 1 : x - dx;
          const sy = y - dy < 0 ? 0 : y - dy >= ph ? ph - 1 : y - dy;
          if (refLabels[sy * pw + sx] === bestId) ovShift++;
        }
        const sMinX = rMinX === 0 && dx > 0 ? 0 : Math.max(0, rMinX + dx);
        const sMaxX = rMaxX === pw - 1 && dx < 0 ? pw - 1 : Math.min(pw - 1, rMaxX + dx);
        const sMinY = rMinY === 0 && dy > 0 ? 0 : Math.max(0, rMinY + dy);
        const sMaxY = rMaxY === ph - 1 && dy < 0 ? ph - 1 : Math.min(ph - 1, rMaxY + dy);
        let rShiftLen = 0;
        for (let y = sMinY; y <= sMaxY; y++) {
          const sy = y - dy < 0 ? 0 : y - dy >= ph ? ph - 1 : y - dy;
          const row = sy * pw;
          for (let x = sMinX; x <= sMaxX; x++) {
            const sx = x - dx < 0 ? 0 : x - dx >= pw ? pw - 1 : x - dx;
            if (refLabels[row + sx] === bestId) rShiftLen++;
          }
        }
        const diff = (fLen - ovShift) + (rShiftLen - ovShift);
        if (diff < bestDiff || (diff === bestDiff && Math.abs(dx) + Math.abs(dy) < Math.abs(bestDx) + Math.abs(bestDy))) {
          bestDiff = diff; bestDx = dx; bestDy = dy;
        }
      }
    }
    if ((bestDx === 0 && bestDy === 0) || bestDiff >= zeroDiff) continue;
    for (let i = 0; i < fLen; i++) {
      const q = featQueue[i];
      if (refLabels[q] === bestId) continue; // never clear in-place overlapping cells
      const x = q % pw, y = (q / pw) | 0;
      const sx = x - bestDx < 0 ? 0 : x - bestDx >= pw ? pw - 1 : x - bestDx;
      const sy = y - bestDy < 0 ? 0 : y - bestDy >= ph ? ph - 1 : y - bestDy;
      if (refLabels[sy * pw + sx] === bestId) changed[q] = 0;
    }
  }

  const bucketOf = area => (area < RIGGER_FOOTPRINT_MM2 ? '<0.13' : area < 0.2 ? '0.13-0.2' : area < 1 ? '0.2-1' : area < 3 ? '1-3' : area < 10 ? '3-10' : '10+');
  const makeRec = () => ({ candidates: 0, droppedFootprint: 0, excludedInk: 0, kept: 0, strokes: 0 });
  const funnel = {
    '<0.13': makeRec(),
    '0.13-0.2': makeRec(),
    '0.2-1': makeRec(),
    '1-3': makeRec(),
    '3-10': makeRec(),
    '10+': makeRec(),
  };
  const byForm = {};
  const formBucket = fid => {
    const key = fid > 0 && namedFormsMeta?.[fid - 1] ? `${fid}:${namedFormsMeta[fid - 1].name} [${namedFormsMeta[fid - 1].kind}]` : '0:unnamed';
    return (byForm[key] ??= makeRec());
  };
  const within = studyContrast(L, A, B, pw, ph);
  // A deficit at a displaced edge is continuous with the same observed colour
  // already present on its other side. Keep a faint closed accent when its rim
  // returns to the preceding study or it has a distinct local chromaticity.
  const admits = cells => {
    let decisive = false, returnsToGround = false, chromaticEdge = false;
    let boundary = false;
    for (const q of cells) {
      const dl = ref.L[q] - L[q], dh = Math.hypot(ref.A[q] - A[q], ref.B[q] - B[q]);
      if (dl >= GLAZE_STEP_L || dh >= HUE_OFF) decisive = true;
      for (const d of [-1, 1, -pw, pw]) {
        const n = q + d;
        if (n < 0 || n >= pn || (d === -1 && q % pw === 0) || (d === 1 && n % pw === 0)) continue;
        const same = L[n] === L[q] && A[n] === A[q] && B[n] === B[q];
        if (same) {
          if (!changed[n] && !paper?.[n] && Math.abs(ref.L[n] - L[n]) < GLAZE_STEP_L && dl >= GLAZE_STEP_L) return false;
          continue;
        }
        boundary = true;
        if (Math.hypot(ref.L[n] - L[n], ref.A[n] - A[n], ref.B[n] - B[n]) < 1e-4) returnsToGround = true;
        // A perceptual chroma step distinguishes a hue accent from 1-bit RGB
        // quantization noise on a coloured raster study.
        if (Math.hypot(A[q] - A[n], B[q] - B[n]) >= 4.0) chromaticEdge = true;
      }
    }
    return boundary && (decisive || returnsToGround || chromaticEdge);
  };

  const rawParts = connectedParts(changed, pw, ph);
  if (!rawParts.length) { const empty = []; empty.funnel = funnel; empty.markAudit = { bySize: funnel, byForm }; return empty; }

  const cellIdxMap = new Int32Array(pn).fill(-1);
  const detailKit = kit.length ? kit : DEFAULT_KIT_MM, contactWorkspace = new ContactWorkspace();
  const hasContact=strokes=>strokeContactCells(strokes,pw,ph,mmX,{workspace:contactWorkspace}).length>0;

  const hasReserves = paper?.some(Boolean);
  const clipStrokesToPaper = strokes => {
    if (!hasReserves) return strokes;
    const out = [];
    for (const st of strokes) {
      const submitted = st.points;
      if (!submitted?.length) throw Error('detail stroke has no submitted points');
      const pts = [submitted[0]];
      for (let i = 1; i < submitted.length; i++) {
        const a = submitted[i - 1], b = submitted[i], steps = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / (mmX / 2)));
        for (let j = 1; j <= steps; j++) { const t = j / steps; pts.push(a.map((v,k) => v + ((b[k] ?? v) - v) * t)); }
      }
      let cur = [];
      const flush = () => { if (cur.length) out.push(executableStroke({ ...st, points: cur })); cur = []; };
      for (let i = 0; i < pts.length; i++) {
        const pt = pts[i], x = pt[0], y = pt[1], p0 = pt[2] ?? 1, s = pt[4] ?? 1;
        const rMax = st.radiusMm * s * Math.min(1, p0) ** 0.85;
        const cx = x / mmX, cy = y / mmX, radC = Math.ceil((rMax + mmX) / mmX);
        const x0 = Math.max(0, Math.floor(cx - radC)), x1 = Math.min(pw - 1, Math.ceil(cx + radC));
        const y0 = Math.max(0, Math.floor(cy - radC)), y1 = Math.min(ph - 1, Math.ceil(cy + radC));
        let minD2 = Infinity;
        for (let py = y0; py <= y1; py++) {
          const row = py * pw, dy = (py + 0.5) * mmX - y;
          for (let px = x0; px <= x1; px++) {
            if (!paper[row + px]) continue;
            const dx = (px + 0.5) * mmX - x, d2 = dx * dx + dy * dy;
            if (d2 < minD2) minD2 = d2;
          }
        }
        if (minD2 === Infinity) { cur.push(pt); continue; }
        const dMm = Math.sqrt(minD2);
        const qx = Math.floor(x / mmX), qy = Math.floor(y / mmX);
        if (qx < 0 || qy < 0 || qx >= pw || qy >= ph || paper[qy * pw + qx]) { flush(); continue; }
        if (dMm < rMax + 0.15) {
          const allowR = Math.max(0.2, dMm - 0.15);
          const pClamp = Math.max(0.05, Math.min(p0, Math.pow(Math.min(1, allowR / Math.max(1e-6, st.radiusMm * s)), 1 / 0.85)));
          const copy = [...pt]; copy[2] = +pClamp.toFixed(3);
          cur.push(copy);
        } else {
          cur.push(pt);
        }
      }
      flush();
    }
    return out;
  };

  const compileMarks = (subCells, what, seedBase) => {
    const g0 = shapeGeometry(subCells, pw, mmX);
    let g = g0, alignedCount = 0;
    if (structuralGuide?.patchTangent && g0.elong >= 2.2) {
      const tg = structuralGuide.patchTangent(subCells);
      if (tg != null && Number.isFinite(tg.angle)) {
        const sp = g0.spine;
        const baseAng = sp?.length > 1 ? Math.atan2(sp[sp.length - 1][1] - sp[0][1], sp[sp.length - 1][0] - sp[0][0]) : g0.angle;
        let dAng = tg.angle - baseAng;
        while (dAng > Math.PI / 2) dAng -= Math.PI;
        while (dAng <= -Math.PI / 2) dAng += Math.PI;
        const cs = Math.cos(dAng), sn = Math.sin(dAng);
        const spine = sp?.length > 1
          ? sp.map(([px, py]) => [g0.cx + (px - g0.cx) * cs - (py - g0.cy) * sn, g0.cy + (px - g0.cx) * sn + (py - g0.cy) * cs])
          : sp;
        g = { ...g0, angle: g0.angle + dAng, spine };
        alignedCount = 1;
      }
    }
    let m = markFor(g, { what, edge: 'crisp', kit: detailKit, seed: seedBase });
    if (/leaf/.test(m.name) && what !== 'foliage' && m.params) {
      const alt = g.elong >= 2.2 ? 'taper' : 'touch';
      m = { name: alt, params: m.params, strokes: makeMark(alt, m.params) };
    }
    // A solid point needs connected liquid through cold-press tooth; keep its
    // light pressure and calibrate the wetter load on its own swatch.
    if (m.name === 'dot') for (const st of m.strokes) st.waterLoad=.88;
    let strokes = clipStrokesToPaper(m.strokes.map(executableStroke));
    strokes = strokes.filter(st => hasContact([st]));
    return { name: m.name, strokes, g, alignedCount };
  };

  const groups = [];
  for (let pi = 0; pi < rawParts.length; pi++) {
    const comp = rawParts[pi];
    const compArea = comp.length * cellMm2;
    const compBucket = bucketOf(compArea);
    let domFid = 0;
    if (formIds) {
      const fc = new Map();
      for (let i = 0; i < comp.length; i++) { const f = formIds[comp[i]]; fc.set(f, (fc.get(f) ?? 0) + 1); }
      let bv = 0; for (const [f, c] of fc) if (c > bv) { bv = c; domFid = f; }
    }
    const fRec = formBucket(domFid);
    funnel[compBucket].candidates++;
    fRec.candidates++;
    const subParts = partitionComponent(comp, L, A, B, pw, ph, cellIdxMap, Math.max(1e-4, Math.min(within, GLAZE_STEP_L)));
    for (let si = 0; si < subParts.length; si++) {
      const cells = subParts[si];
      if (!admits(cells)) continue;
      const area = cells.length * cellMm2;
      const sorted = [...cells].sort((a, b) => L[a] - L[b]);
      const coreN = Math.max(1, Math.ceil(0.5 * sorted.length));
      const coreCells = sorted.slice(0, coreN);

      let coreL = 0, coreDL = 0, coreDB = 0, coreDH = 0, gain = 0;
      for (let i = 0; i < coreN; i++) {
        const q = coreCells[i];
        coreL += L[q]; coreDL += ref.L[q] - L[q]; coreDB += ref.B[q] - B[q];
        coreDH += Math.hypot(A[q] - ref.A[q], B[q] - ref.B[q]);
      }
      coreL /= coreN; coreDL /= coreN; coreDB /= coreN; coreDH /= coreN;
      if (acceptFeature && !acceptFeature(cells, area, coreL, coreDL, coreDH)) continue;
      for (let i = 0; i < cells.length; i++) {
        const q = cells[i], dLq = Math.max(0, ref.L[q] - L[q]);
        gain += Math.hypot(dLq, A[q] - ref.A[q], B[q] - ref.B[q]);
      }
      gain *= cellMm2;

      const tCol = medianRgb(grid, coreCells);
      const tLab = labOf(tCol, 0, valueRef);
      const hue = (Math.atan2(tLab[2], tLab[1]) * 180 / Math.PI + 360) % 360;
      const chroma = Math.hypot(tLab[1], tLab[2]);
      let nonFol = 0;
      if (nonFoliageMask) { for (let i = 0; i < cells.length; i++) if (nonFoliageMask[cells[i]]) nonFol++; }
      const greenFoliage = chroma >= GREEN_CHROMA && hue >= GREEN_HUE_DEG[0] && hue <= GREEN_HUE_DEG[1] && nonFoliageMask && nonFol < 0.5 * cells.length;
      const what = greenFoliage ? 'foliage' : coreDL >= GLAZE_STEP_L && coreDB >= 3 ? 'shadow' : '';

      const featureId = `${salt}:${cells.reduce((m,q) => Math.min(m,q), Infinity)}`;
      const res = compileMarks(cells, what, (salt * 7919 + cells[0]) | 0);
      if (!res.strokes.length) continue;
      for (const stroke of res.strokes) stroke.featureIds = [featureId];
      if (si === 0) { funnel[compBucket].kept++; fRec.kept++; }
      funnel[compBucket].strokes += res.strokes.length;
      fRec.strokes += res.strokes.length;

      // Group strokes into mixes within one glaze step in L* and hue-safe HUE_OFF (drops nothing).
      let matched = null, bestD = Infinity;
      for (let gi = 0; gi < groups.length; gi++) {
        const gr0 = groups[gi];
        if (Math.abs(tLab[0] - gr0.seedLab[0]) > GLAZE_STEP_L) continue;
        const d = hueSafeMixDist(tLab, gr0.seedLab, 25);
        if (d <= HUE_OFF && d < bestD) { bestD = d; matched = gr0; }
      }
      if (!matched) {
        matched = { id: groups.length, seedLab: tLab, cells: [], coreCells: [], touches: [] };
        groups.push(matched);
      }
      for (let i = 0; i < cells.length; i++) matched.cells.push(cells[i]);
      for (let i = 0; i < coreCells.length; i++) matched.coreCells.push(coreCells[i]);
      matched.touches.push({
        featureId, name: res.name, strokes: res.strokes, cells, gain, what, alignedCount: res.alignedCount,
        meanL: coreL, meanDL: coreDL, areaMm2: area, length: res.g.length, width: res.g.width,
      });
    }
  }

  const out = groups.map(gr => {
    const colour = medianRgb(grid, gr.coreCells);
    gr.touches.sort((a, b) => b.gain - a.gain);
    return { id: gr.id, cells: gr.cells, touches: gr.touches, colour, lab: labOf(colour, 0, valueRef) };
  });
  out.sort((a, b) => b.lab[0] - a.lab[0]);
  out.funnel = funnel;
  out.markAudit = { bySize: funnel, byForm };
  return out;
}

/** Exact connected study features, independent of delivery or admission thresholds. */
function studyFeatures(grid, w, h, salt = 0, formIds = null) {
  return studyInventory(grid, w, h, formIds).features(salt);
}
