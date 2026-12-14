// Structural vector guidance for watercolor washes and Stage 4 brushwork (plan time only; zero target pixels read).
// Consumes the prepared drawing vectors (*-vectors.json) even when --drawing none lays zero visible ink or graphite.
// Provides three subject-neutral geometric cues:
//   (a) boundary discipline: tighten ROUND_MM / GROW_MM where wash outlines meet strong structural contours;
//   (b) narrow corridor sizing: step down to 1-4 mm brushes where structural contours enclose a narrow corridor;
//   (c) Stage 4 tangent alignment: refine stroke tangents toward nearby coherent vectors ONLY on study-confirmed marks.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/** Physical rigger point width (mm) and footprint (mm2) for vector guidance scale floors. */
const RIGGER_POINT_MM = 0.4;
const RIGGER_FOOTPRINT_MM2 = Math.PI * (RIGGER_POINT_MM / 2) ** 2;
/** Boundary discipline thresholds: ramp tightening from 18% to 60% contour-aligned perimeter. */
const BOUNDARY_CONTOUR_MIN = 0.40;
const BOUNDARY_SHARE_START = 0.18;
const BOUNDARY_SHARE_SPAN = 0.42;
/** Narrow corridor thresholds (mm) and fine corridor brush kit. */
const CORRIDOR_MAX_WIDTH_MM = 4.5;
const CORRIDOR_MAX_MASK_WIDTH_MM = 6.5;
const CORRIDOR_RAY_MAX_MM = 7.0;
const CORRIDOR_CONTOUR_WALL = 0.30;
const CORRIDOR_KIT_MM = Object.freeze([4, 3, 2, 1.2]);

const AXIS_PAIRS = Object.freeze([
  [1, 0],
  [0.70710678, 0.70710678],
  [0, 1],
  [-0.70710678, 0.70710678],
]);

/** Wrap an undirected angle difference into (-pi/2, pi/2]. */
function wrapPiHalf(d) {
  let a = d;
  while (a > Math.PI / 2) a -= Math.PI;
  while (a <= -Math.PI / 2) a += Math.PI;
  return a;
}

/** Orient a stroke angle consistently downward or rightward (matching multiscale-layer flowAt). */
function orientPull(angle) {
  let a = angle;
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a <= -Math.PI) a += 2 * Math.PI;
  if (Math.sin(a) < -0.15 || (Math.abs(Math.sin(a)) <= 0.15 && Math.cos(a) < 0)) a += Math.PI;
  while (a > Math.PI) a -= 2 * Math.PI;
  return a;
}

/** Build a sorted-descending narrow corridor kit capped at `ceilMm` (down to physical rigger point). */
export function corridorKitFor(ceilMm, maxMm = 4.0) {
  const cap = Math.max(RIGGER_POINT_MM, Math.min(maxMm, ceilMm));
  const kit = CORRIDOR_KIT_MM.filter(b => b <= cap + 1e-6);
  return kit.length ? kit : [Math.min(1.2, cap)];
}

/**
 * Load prepared drawing vectors for plan-time structural guidance, resolving weighed stems (`-asdrawn-NNN-vN`
 * or `prepare-drawing.mjs` cache entries carrying `structuralSource`) back to the full unweighed sibling/base
 * `*-vectors.json` while keeping `drawingDoc` on the exact weighed stem for visible drawing execution.
 */
export function loadStructuralVectors(base, root) {
  if (!base) return { drawingDoc: null, structuralVectors: null, structuralSha: null, structuralFile: null };
  const stem = base.endsWith('-lines.json') ? base.slice(0, -'-lines.json'.length) : base;
  const drawnFile = path.resolve(root, `${stem}-vectors.json`);
  let drawingDoc = null, drawnRaw = null;
  if (!fs.existsSync(drawnFile)) throw new Error(`structuralVectors: missing submitted drawing ${drawnFile}; no vector strokes beside it`);
  if (fs.existsSync(drawnFile)) {
    drawnRaw = fs.readFileSync(drawnFile, 'utf8');
    drawingDoc = JSON.parse(drawnRaw);
  }
  const baseStem = stem.replace(/-asdrawn(?:-\d+)?-v\d+$/, '');
  const siblingFile = baseStem !== stem ? path.resolve(root, `${baseStem}-vectors.json`) : null;
  const sourceRef = drawingDoc?.structuralSource ? path.resolve(root, drawingDoc.structuralSource) : null;
  if (sourceRef && !fs.existsSync(sourceRef)) {
    throw new Error(`structuralVectors: ${drawnFile} declares structuralSource "${drawingDoc.structuralSource}", but ${sourceRef} does not exist`);
  }
  const isWeighed = Boolean(drawingDoc?.weighed) || /as drawn/.test(String(drawingDoc?.chosen ?? ''));
  let structuralFile = null;
  if (siblingFile && fs.existsSync(siblingFile)) structuralFile = siblingFile;
  else if (sourceRef) structuralFile = sourceRef;
  else if (isWeighed) {
    throw new Error(`structuralVectors: weighed drawing ${drawnFile} has no unweighed sibling base or structuralSource`);
  } else if (drawnRaw != null) structuralFile = drawnFile;
  if (!structuralFile) return { drawingDoc, structuralVectors: null, structuralSha: null, structuralFile: null };
  const raw = structuralFile === drawnFile ? drawnRaw : fs.readFileSync(structuralFile, 'utf8');
  const structuralVectors = structuralFile === drawnFile ? drawingDoc : JSON.parse(raw);
  const structuralSha = crypto.createHash('sha256').update(raw).digest('hex');
  return { drawingDoc, structuralVectors, structuralSha, structuralFile };
}

/**
 * Build a plan-grid structural guidance field from a prepared `*-vectors.json` document.
 * Returns null if `structuralVectors` is missing or contains no usable structural strokes.
 */
export function buildStructuralGuide(structuralVectors, pw, ph, mmX) {
  const raw = structuralVectors?.strokes;
  if (!Array.isArray(raw) || !raw.length || !(pw > 0) || !(ph > 0) || !(mmX > 0)) return null;

  const sheetW = pw * mmX, sheetH = ph * mmX;
  const sx = structuralVectors.sheetMm > 0 ? sheetW / structuralVectors.sheetMm : 1;
  const sy = structuralVectors.heightMm > 0 ? sheetH / structuralVectors.heightMm : sx;

  const selected = [];
  const rawDarks = [];
  for (let i = 0; i < raw.length; i++) {
    const s = raw[i];
    if (!s || !Array.isArray(s.path) || !s.path.length) continue;
    const part = s.part ?? '';
    const rawDark = Number.isFinite(s.fitDark) ? s.fitDark : Number.isFinite(s.dark) ? s.dark : 0.25;
    const partGain = part === 'outline' || part === 'layin' ? 1.0 : part === 'inner' ? 0.9 : 0.75;
    selected.push({ path: s.path, rawDark, partGain });
    rawDarks.push(rawDark);
  }
  if (!selected.length) return null;

  rawDarks.sort((a, b) => a - b);
  const darkRef = Math.max(0.15, rawDarks[Math.min(rawDarks.length - 1, Math.floor(0.9 * rawDarks.length))]);

  const pn = pw * ph;
  const contour = new Float32Array(pn);
  const tx = new Float32Array(pn);
  const ty = new Float32Array(pn);
  const tw = new Float32Array(pn);

  const contourRadMm = Math.max(0.6, 2.5 * mmX);
  const tangentRadMm = Math.max(0.8, 3.5 * mmX);
  const rMax = Math.max(1, Math.ceil(tangentRadMm / mmX));
  const offsets = [];
  for (let dy = -rMax; dy <= rMax; dy++) {
    for (let dx = -rMax; dx <= rMax; dx++) {
      const dMm = Math.hypot(dx, dy) * mmX;
      if (dMm > tangentRadMm) continue;
      const tFall = 1 - dMm / tangentRadMm;
      const cFall = dMm <= contourRadMm ? 1 - dMm / contourRadMm : 0;
      offsets.push({ dx, dy, cFall, tFall });
    }
  }
  const nOff = offsets.length;
  const stepMm = Math.max(mmX, 0.45);

  for (let si = 0; si < selected.length; si++) {
    const { path: P, rawDark, partGain } = selected[si];
    const w = Math.max(0.2, Math.min(1.0, rawDark / darkRef)) * partGain;
    for (let k = 1; k < Math.max(2, P.length); k++) {
      const x0 = P[k - 1][0] * sx, y0 = P[k - 1][1] * sy;
      const x1 = P[Math.min(k, P.length - 1)][0] * sx, y1 = P[Math.min(k, P.length - 1)][1] * sy;
      const dxMm = x1 - x0, dyMm = y1 - y0, segLen = Math.hypot(dxMm, dyMm);
      const ux = segLen ? dxMm / segLen : 0, uy = segLen ? dyMm / segLen : 0;
      const c2 = ux * ux - uy * uy, s2 = 2 * ux * uy;
      const steps = Math.max(1, Math.ceil(segLen / stepMm));
      for (let st = 0; st <= steps; st++) {
        const u = st / steps;
        const gx = Math.floor((x0 + dxMm * u) / mmX);
        const gy = Math.floor((y0 + dyMm * u) / mmX);
        if (gx < -rMax || gy < -rMax || gx >= pw + rMax || gy >= ph + rMax) continue;
        for (let oi = 0; oi < nOff; oi++) {
          const o = offsets[oi];
          const xx = gx + o.dx, yy = gy + o.dy;
          if (xx < 0 || yy < 0 || xx >= pw || yy >= ph) continue;
          const q = yy * pw + xx;
          if (o.cFall > 0) {
            const cv = w * o.cFall;
            if (cv > contour[q]) contour[q] = cv;
          }
          const tv = w * o.tFall;
          if (segLen > 0) { tx[q] += tv * c2; ty[q] += tv * s2; tw[q] += tv; }
        }
      }
    }
  }

  /** Build a tight local bounding-box mask for `cells` when the caller does not already hold a full-grid mask. */
  const localMaskOf = cells => {
    let x0 = pw, y0 = ph, x1 = -1, y1 = -1;
    for (let i = 0; i < cells.length; i++) {
      const q = cells[i], x = q % pw, y = (q / pw) | 0;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    const loc = new Uint8Array(bw * bh);
    for (let i = 0; i < cells.length; i++) {
      const q = cells[i];
      loc[(((q / pw) | 0) - y0) * bw + (q % pw) - x0] = 1;
    }
    return { x0, y0, x1, y1, bw, bh, loc };
  };

  /** Share of a region's boundary cells (0..1) that sit on a strong structural contour. */
  const boundaryContourShare = (cells, fullMask = null) => {
    if (!cells?.length) return 0;
    const stride = Math.max(1, Math.floor(cells.length / 4000));
    let rim = 0, hits = 0;
    if (fullMask) {
      for (let i = 0; i < cells.length; i += stride) {
        const q = cells[i], x = q % pw, y = (q / pw) | 0;
        const isRim = x === 0 || x === pw - 1 || y === 0 || y === ph - 1
          || !fullMask[q - 1] || !fullMask[q + 1] || !fullMask[q - pw] || !fullMask[q + pw];
        if (!isRim) continue;
        rim++;
        if (contour[q] >= BOUNDARY_CONTOUR_MIN) hits++;
      }
    } else {
      const { x0, y0, x1, y1, bw, loc } = localMaskOf(cells);
      for (let i = 0; i < cells.length; i += stride) {
        const q = cells[i], x = q % pw, y = (q / pw) | 0;
        const lx = x - x0, ly = y - y0;
        const isRim = x === x0 || x === x1 || y === y0 || y === y1
          || !loc[ly * bw + lx - 1] || !loc[ly * bw + lx + 1]
          || !loc[(ly - 1) * bw + lx] || !loc[(ly + 1) * bw + lx];
        if (!isRim) continue;
        rim++;
        if (contour[q] >= BOUNDARY_CONTOUR_MIN) hits++;
      }
    }
    return rim >= 4 ? hits / rim : 0;
  };

  const tightness = (cells, fullMask = null) => {
    const share = boundaryContourShare(cells, fullMask);
    return share <= BOUNDARY_SHARE_START ? 0 : Math.min(1, (share - BOUNDARY_SHARE_START) / BOUNDARY_SHARE_SPAN);
  };

  /** (a) Tighten ROUND_MM where wash outlines meet strong structural contours. */
  const roundMmFor = (cells, baseRoundMm, fullMask = null) => {
    const t = tightness(cells, fullMask);
    if (!(t > 0)) return { mm: baseRoundMm, tightened: false, t: 0 };
    const mm = baseRoundMm * (1 - 0.55 * t);
    return { mm, tightened: mm < baseRoundMm - 1e-4, t };
  };

  /** (a) Tighten GROW_MM where wash edges meet strong structural contours. */
  const growMmFor = (cells, baseGrowMm, fullMask = null) => {
    const t = tightness(cells, fullMask);
    if (!(t > 0)) return { mm: baseGrowMm, tightened: false, t: 0 };
    const mm = Math.max(0.10, Math.min(baseGrowMm, baseGrowMm * (1 - 0.65 * t)));
    return { mm, tightened: mm < baseGrowMm - 0.03, t };
  };

  /**
   * (b) Measure narrow structural corridor width (mm) across `cells`.
   * Returns median corridor width in [1.0, 4.5] mm ONLY when the wash part itself is narrow (median mask span <= 6.5 mm)
   * and bounded on its narrow axis by structural contours; otherwise returns null so broad washes keep broad brushes.
   */
  const corridorWidthMm = cells => {
    if (!cells || cells.length * mmX * mmX < RIGGER_FOOTPRINT_MM2) return null;
    const { x0, y0, x1, y1, bw, loc } = localMaskOf(cells);
    const inPart = (x, y) => x >= x0 && x <= x1 && y >= y0 && y <= y1 && loc[(y - y0) * bw + (x - x0)] === 1;
    const maxSteps = Math.max(2, Math.ceil(CORRIDOR_RAY_MAX_MM / mmX));
    const minWallStep = Math.max(2, Math.round(0.5 / mmX));
    const stride = Math.max(1, Math.floor(cells.length / 48));

    const structSpans = [], maskSpans = [];
    let wallBounded = 0, sampled = 0;

    const castRay = (sx0, sy0, dx, dy) => {
      let maskDist = CORRIDOR_RAY_MAX_MM, structDist = CORRIDOR_RAY_MAX_MM, hitContour = false;
      for (let s = 1; s <= maxSteps; s++) {
        const xx = Math.round(sx0 + dx * s), yy = Math.round(sy0 + dy * s);
        const dist = s * mmX;
        if (xx < 0 || yy < 0 || xx >= pw || yy >= ph) {
          maskDist = dist;
          if (dist < structDist) structDist = dist;
          break;
        }
        const q = yy * pw + xx;
        if (!inPart(xx, yy)) {
          maskDist = dist;
          if (dist < structDist) {
            structDist = dist;
            if (contour[q] >= CORRIDOR_CONTOUR_WALL) hitContour = true;
            else {
              const px = Math.round(sx0 + dx * (s - 1)), py = Math.round(sy0 + dy * (s - 1));
              if (px >= 0 && py >= 0 && px < pw && py < ph && contour[py * pw + px] >= CORRIDOR_CONTOUR_WALL) hitContour = true;
            }
          }
          break;
        }
        if (s >= minWallStep && structDist === CORRIDOR_RAY_MAX_MM && contour[q] >= CORRIDOR_CONTOUR_WALL) {
          structDist = dist;
          hitContour = true;
        }
      }
      return { maskDist, structDist, hitContour };
    };

    for (let i = 0; i < cells.length; i += stride) {
      const q = cells[i];
      if (contour[q] >= CORRIDOR_CONTOUR_WALL) continue;
      const cx = q % pw, cy = (q / pw) | 0;
      let bestStruct = Infinity, bestMask = Infinity, bestHit = false;
      for (let a = 0; a < AXIS_PAIRS.length; a++) {
        const [dx, dy] = AXIS_PAIRS[a];
        const pos = castRay(cx, cy, dx, dy);
        const neg = castRay(cx, cy, -dx, -dy);
        const mSpan = pos.maskDist + neg.maskDist;
        const sSpan = pos.structDist + neg.structDist;
        if (mSpan < bestMask) bestMask = mSpan;
        if (sSpan < bestStruct) {
          bestStruct = sSpan;
          bestHit = pos.hitContour && neg.hitContour;
        }
      }
      sampled++;
      maskSpans.push(bestMask);
      structSpans.push(bestStruct);
      if (bestHit) wallBounded++;
    }
    if (sampled < 3 || wallBounded < 3 || wallBounded / sampled < 0.35) return null;
    maskSpans.sort((a, b) => a - b);
    structSpans.sort((a, b) => a - b);
    const medMask = maskSpans[maskSpans.length >> 1];
    const medStruct = structSpans[structSpans.length >> 1];
    if (medMask > CORRIDOR_MAX_MASK_WIDTH_MM || medStruct > CORRIDOR_MAX_WIDTH_MM) return null;
    return Math.max(1.0, medStruct);
  };

  /** Local structural vector tangent at plan cell `q`: { angle, coherence, strength } or null. */
  const tangentAt = q => {
    const wSum = tw[q];
    if (!(wSum > 1e-6)) return null;
    const x = tx[q], y = ty[q], mag = Math.hypot(x, y);
    const coherence = mag / wSum;
    const strength = Math.min(1, wSum / 0.8);
    return { angle: 0.5 * Math.atan2(y, x), coherence, strength };
  };

  /**
   * (c) Align a study-confirmed Stage 4 stroke tangent toward a coherent nearby structural vector.
   * Never creates strokes; never overrides strongly coherent contradicting study flow (> 45 deg).
   */
  const alignAngle = (q, studyAngle, studyCoherence = 0) => {
    const t = tangentAt(q);
    if (!t || t.strength < 0.35 || t.coherence < 0.55) return { angle: studyAngle, aligned: false };
    const d = wrapPiHalf(t.angle - studyAngle);
    if (studyCoherence >= 0.55 && Math.abs(d) > Math.PI / 4) return { angle: studyAngle, aligned: false };
    const blend = t.coherence * t.strength * (studyCoherence >= 0.45 ? 0.55 : 0.78);
    const shift = blend * d;
    return { angle: orientPull(studyAngle + shift), aligned: Math.abs(shift) >= 0.03 };
  };

  /** (c) Aggregate coherent structural tangent across a study-confirmed discrete mark's cells. */
  const patchTangent = cells => {
    if (!cells?.length) return null;
    let sx2 = 0, sy2 = 0, sw = 0, covered = 0;
    for (let i = 0; i < cells.length; i++) {
      const q = cells[i], wSum = tw[q];
      if (wSum > 0.25) {
        sx2 += tx[q];
        sy2 += ty[q];
        sw += wSum;
        covered++;
      }
    }
    if (covered < 2 || covered / cells.length < 0.25 || !(sw > 0.5)) return null;
    const mag = Math.hypot(sx2, sy2), coherence = mag / sw;
    if (coherence < 0.55) return null;
    return { angle: 0.5 * Math.atan2(sy2, sx2), coherence, coverShare: covered / cells.length };
  };

  return {
    strokeCount: selected.length,
    contour,
    tx,
    ty,
    tw,
    boundaryContourShare,
    roundMmFor,
    growMmFor,
    corridorWidthMm,
    tangentAt,
    alignAngle,
    patchTangent,
  };
}

/** Credit only confirmed executed ink, in the same sheet units and outlines as
 * the ink executor. An empty receipt (including --draw 0) earns no credit.
 * Structural vectors and recipe names are never evidence of execution. */
export function executedInkCredit(executedPaths, w, h, mm) {
  if (!executedPaths?.length) return null;
  const ink = executedPaths.filter(s => (s.medium === 'ink' || s.medium?.endsWith('-ink')) && s.dark > 0);
  if (!ink.length) return null;
  if (ink.some(s => !s.outline?.length)) throw Error('executed ink receipt needs its deposited outline in sheet units');
  const field = new Float32Array(w * h);
  for(const stroke of ink) {
    if(!stroke.deposited)throw Error('executed ink receipt needs measured native deposited cells');
    const {width,height,mm:cell,indices}=stroke.deposited;
    if(!(Number.isInteger(width)&&width>0&&Number.isInteger(height)&&height>0&&Number.isFinite(cell)&&cell>0)||!Array.isArray(indices)||indices.some(i=>!Number.isInteger(i)||i<0||i>=width*height))throw Error('executed ink receipt has an invalid deposited grid');
    const ratio=Math.abs(width*cell-w*mm)<1e-9?w/width:cell/mm;
    const boundary=t=>Math.abs(t-Math.round(t))<1e-10?Math.round(t):t;
    for(const q of indices) {
      const X=q%width,Y=Math.floor(q/width);
      for(let y=Math.max(0,Math.floor(boundary(Y*ratio)));y<Math.min(h,Math.ceil(boundary((Y+1)*ratio)));y++)
        for(let x=Math.max(0,Math.floor(boundary(X*ratio)));x<Math.min(w,Math.ceil(boundary((X+1)*ratio)));x++)field[y*w+x]=1;
    }
  }
  return Uint8Array.from(field, v => v > 0 ? 1 : 0);
}
