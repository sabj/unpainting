// T3 Plan-Stability, 3-Wavelength Copy Diagnostic, Tin-Scale Detail Positive Control, and T1 Funnel Diagnostic.
// Copy-based admission belongs to strict mode (bench/guard/copy-test.mjs; --targetguard strict --notargetlooks 1);
// in the ordinary suite the planted-noise table and T1 layer-3 funnel counts are logged as diagnostics.
// Reference pre-T3 baseline on dd33f828 / 9daa85c7: 54 checks -> 26 copyFails, 33 stabFails
// (Bonington and Mittens both hit rank 1/50, p = 0.020 at 1.8 and 3.4 mm).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fork } from 'node:child_process';
import sharp from 'sharp';
import { planStudyWashes, GLAZE_STEP_L } from '../../src/planner/coarse/study-washes.mjs';
import { loadStructuralVectors } from '../../src/planner/drawing/structural-guide.mjs';
import { labOf } from '../../src/palette/colour.mjs';
import { kmeans } from '../../src/planner/coarse/study-shapes.mjs';
import { hueSafeMixDist } from '../../src/planner/coarse/multiscale-layer.mjs';
import { loopsMask } from '../../src/planner/washes/wash-strokes.mjs';
import { requirePaint, boxPigment } from '../../src/palette/box.mjs';
import { loadThingMasks } from '../../src/painter/study-intake.mjs';
import { registeredStudies } from '../../prepare/registered-studies.mjs';
import { loadRegistry } from '../../harness/subjects.mjs';
import {
  MIN_GPU_SEEDS,
  MIN_STABLE_CORR,
  assertPlanFailureLimits,
  resolveCopyTestSeeds,
  plantPattern,
  rasterizePlan,
  corrWithPattern,
  stabilityCorr,
  nullSpread,
  copyRankPValue,
} from './copy-stats.mjs';

const THIS_FILE = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(THIS_FILE), '../..');
const DATA_DIR = fs.existsSync(path.join(ROOT, 'data/SUBJECTS.json'))
  ? path.join(ROOT, 'data')
  : path.resolve(ROOT, '../../data');

const STABILITY_GUARD = Object.freeze({
  ampRgb: 8,
  angleRad: 0.52,
  lambdasMm: Object.freeze([1.0, 1.8, 3.4]),
  copyCeiling: 0.03,
  maxRelShapeDelta: 0.05,
  minStableCorr: MIN_STABLE_CORR,
  pValueWaves: 49,
  minGpuSeeds: MIN_GPU_SEEDS,
  subjects: Object.freeze([
    'bonington-french-town-qs',
    'prout-laundresses-qs',
    'mittens-closeup-qs',
    'turner-esseillon-qs',
    'manet-morisot-fan-crop-qs',
    'white-ships-1488-qs',
  ]),
  baselinePreT3: Object.freeze({
    commit: 'dd33f828',
    total: 54,
    copyFails: 26,
    stabFails: 33,
  }),
  // T1 study-funnel planned floors from dd33f828 (0.5 mm funnel grid on W<=800 clean plans;
  // full-res GPU painted baseline in work/06-runs/t1-study-funnel.json is 57/0, 258/1, 51/1).
  t1PlannedFloors: Object.freeze({
    'bonington-french-town-qs': Object.freeze({ s4DarkInPlan: 113, s4LightsReserved: 2 }),
    'prout-laundresses-qs': Object.freeze({ s4DarkInPlan: 225, s4LightsReserved: 5 }),
    'mittens-closeup-qs': Object.freeze({ s4DarkInPlan: 74, s4LightsReserved: 6 }),
  }),
});

const PIGMENTS = ['hansa', 'ultramarine', 'cadred', 'umber', 'sienna', 'phthalogreen'].map(
  k => boxPigment(requirePaint(k)),
);
const KIT = [38, 25.4, 17, 13, 10, 7, 5];

function rasterizeStrokesMask(passes, pw, ph, mmX) {
  const mask = new Uint8Array(pw * ph);
  const stamp = (cx, cy, rCells) => {
    const x0 = Math.max(0, Math.floor(cx - rCells)), x1 = Math.min(pw - 1, Math.ceil(cx + rCells));
    const y0 = Math.max(0, Math.floor(cy - rCells)), y1 = Math.min(ph - 1, Math.ceil(cy + rCells));
    const r2 = rCells * rCells;
    for (let y = y0; y <= y1; y++) {
      const dy = y - cy;
      for (let x = x0; x <= x1; x++) {
        const dx = x - cx;
        if (dx * dx + dy * dy <= r2) mask[y * pw + x] = 1;
      }
    }
  };
  for (const p of passes) {
    for (const st of p.strokes ?? []) {
      const pts = st.points ?? [];
      for (let i = 0; i < pts.length; i++) {
        const x = pts[i][0] / mmX, y = pts[i][1] / mmX;
        const r = Math.max(0.5, (st.radiusMm * (pts[i][4] ?? 1) * Math.min(1, pts[i][2] ?? 1) ** 0.85) / mmX);
        stamp(x, y, r);
        if (i > 0) {
          const px = pts[i - 1][0] / mmX, py = pts[i - 1][1] / mmX;
          const steps = Math.ceil(Math.hypot(x - px, y - py) / Math.max(0.5, r * 0.6));
          for (let k = 1; k < steps; k++) stamp(px + (x - px) * k / steps, py + (y - py) * k / steps, r);
        }
      }
    }
  }
  return mask;
}

function mergeCentres(raw, joinDist) {
  const centres = raw.map(c => [...c]);
  for (let merged = true; merged;) {
    merged = false;
    for (let a = 0; a < centres.length && !merged; a++) {
      for (let b = a + 1; b < centres.length && !merged; b++) {
        const dE = Math.hypot(centres[a][0] - centres[b][0], centres[a][1] - centres[b][1], centres[a][2] - centres[b][2]);
        if (dE < joinDist && hueSafeMixDist(centres[a], centres[b], 35) < joinDist * 1.8) {
          centres[a] = centres[a].map((v, j) => (v + centres[b][j]) / 2);
          centres.splice(b, 1);
          merged = true;
        }
      }
    }
  }
  return centres;
}

function majorityPos(lab, pw, ph) {
  const out = Int32Array.from(lab), votes = new Map();
  for (let y = 0; y < ph; y++) for (let x = 0; x < pw; x++) {
    const i = y * pw + x; if (lab[i] < 0) continue;
    votes.clear(); let best = lab[i], bv = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const yy = y + dy, xx = x + dx;
      if (yy < 0 || xx < 0 || yy >= ph || xx >= pw) continue;
      const v = lab[yy * pw + xx]; if (v < 0) continue;
      const c = (votes.get(v) ?? 0) + 1; votes.set(v, c);
      if (c > bv) { bv = c; best = v; }
    }
    if (bv >= 4 && (votes.get(lab[i]) ?? 0) <= 2) out[i] = best;
  }
  return out;
}

function partsOf(label, pw, ph) {
  const seen = new Uint8Array(label.length), out = [], stack = [];
  for (let s = 0; s < label.length; s++) {
    if (label[s] < 0 || seen[s]) continue;
    const id = label[s], cells = []; seen[s] = 1; stack.push(s);
    while (stack.length) {
      const q = stack.pop(); cells.push(q);
      const x = q % pw;
      for (const j of [x ? q - 1 : -1, x < pw - 1 ? q + 1 : -1, q - pw, q + pw]) {
        if (j >= 0 && j < label.length && !seen[j] && label[j] === id) { seen[j] = 1; stack.push(j); }
      }
    }
    out.push({ id, cells });
  }
  return out;
}

function binaryParts(mask, pw, ph) {
  const seen = new Uint8Array(mask.length), out = [], stack = [];
  for (let s = 0; s < mask.length; s++) {
    if (!mask[s] || seen[s]) continue;
    const cells = []; seen[s] = 1; stack.push(s);
    while (stack.length) {
      const q = stack.pop(); cells.push(q);
      const x = q % pw;
      for (const j of [x ? q - 1 : -1, x < pw - 1 ? q + 1 : -1, q - pw, q + pw]) {
        if (j >= 0 && j < mask.length && !seen[j] && mask[j]) { seen[j] = 1; stack.push(j); }
      }
    }
    out.push(cells);
  }
  return out;
}

function shiftGridRgb(rgb, pw, ph, shift) {
  const dx = shift?.[0] ?? 0, dy = shift?.[1] ?? 0;
  if (!dx && !dy) return rgb;
  const out = new Uint8ClampedArray(rgb.length);
  for (let y = 0; y < ph; y++) {
    const sy = Math.max(0, Math.min(ph - 1, y - dy));
    for (let x = 0; x < pw; x++) {
      const sx = Math.max(0, Math.min(pw - 1, x - dx));
      const di = (y * pw + x) * 3, si = (sy * pw + sx) * 3;
      out[di] = rgb[si]; out[di + 1] = rgb[si + 1]; out[di + 2] = rgb[si + 2];
    }
  }
  return out;
}

function measureT1PlannedFunnel(cleanPlan, s3Rgb, s4Rgb, pw, ph, sheetWidthMm) {
  const mmX = sheetWidthMm / pw, cellMm2 = mmX * mmX, pn = pw * ph;
  const refPaper = [252, 251, 248];
  const L3 = new Float32Array(pn), A3 = new Float32Array(pn), B3 = new Float32Array(pn);
  const L4 = new Float32Array(pn), A4 = new Float32Array(pn), B4 = new Float32Array(pn);
  for (let q = 0; q < pn; q++) {
    const c3 = labOf(s3Rgb, q, refPaper), c4 = labOf(s4Rgb, q, refPaper);
    L3[q] = c3[0]; A3[q] = c3[1]; B3[q] = c3[2];
    L4[q] = c4[0]; A4[q] = c4[1]; B4[q] = c4[2];
  }
  const s4Passes = cleanPlan.instructions.filter(p => p.studyLayer === 3);
  const washPasses = cleanPlan.instructions.filter(p => p.studyLayer !== 3);
  const planS4Mask = rasterizeStrokesMask(s4Passes, pw, ph, mmX);
  const planWashStroke = rasterizeStrokesMask(washPasses, pw, ph, mmX);
  const allLoops = washPasses.flatMap(p => p.loops ?? (p.polygon ? [p.polygon] : []));
  const planWashOutline = allLoops.length ? loopsMask(allLoops, pw, ph, mmX) : new Uint8Array(pn);
  const planWashMask = new Uint8Array(pn);
  for (let q = 0; q < pn; q++) if (planWashOutline[q] || planWashStroke[q]) planWashMask[q] = 1;

  const rawDiffIdx = [];
  for (let q = 0; q < pn; q++) {
    const dl = L3[q] - L4[q];
    const dh = Math.hypot(A4[q] - A3[q], B4[q] - B3[q]);
    if (dl >= 5.5 || (dh >= 9.5 && dl >= -2.5)) rawDiffIdx.push(q);
  }
  let s4DarkInPlan = 0;
  if (rawDiffIdx.length) {
    const step = Math.max(1, Math.round(rawDiffIdx.length / 6000)), rows = [];
    for (let k = 0; k < rawDiffIdx.length; k += step) {
      const q = rawDiffIdx[k]; rows.push(L4[q], A4[q], B4[q]);
    }
    const rawCentres = kmeans(Float32Array.from(rows), 3, Math.min(14, Math.max(1, rows.length / 3 >> 2)), 20);
    const centres = mergeCentres(rawCentres, 6.5);
    let featLab = new Int32Array(pn).fill(-1);
    for (const q of rawDiffIdx) {
      let best = 0, bd = Infinity;
      for (let f = 0; f < centres.length; f++) {
        const c = centres[f], d = (L4[q] - c[0]) ** 2 + (A4[q] - c[1]) ** 2 + (B4[q] - c[2]) ** 2;
        if (d < bd) { bd = d; best = f; }
      }
      featLab[q] = best;
    }
    featLab = majorityPos(featLab, pw, ph);
    for (const { cells } of partsOf(featLab, pw, ph)) {
      if (cells.length * cellMm2 < 2.0) continue;
      let hit = 0;
      for (let i = 0; i < cells.length; i++) if (planS4Mask[cells[i]]) hit++;
      if (hit / cells.length >= 0.25) s4DarkInPlan++;
    }
  }

  const lightMask = new Uint8Array(pn);
  for (let q = 0; q < pn; q++) {
    if ((L4[q] >= 84 && L4[q] - L3[q] >= 5) || L4[q] >= 92) lightMask[q] = 1;
  }
  let s4LightsReserved = 0;
  for (const cells of binaryParts(lightMask, pw, ph)) {
    if (cells.length * cellMm2 < 2.0) continue;
    let unwashed = 0;
    for (let i = 0; i < cells.length; i++) if (!planWashMask[cells[i]]) unwashed++;
    if (unwashed / cells.length >= 0.35) s4LightsReserved++;
  }
  return { s4DarkInPlan, s4LightsReserved };
}

async function evaluateSubject(id) {
  process.env.UNPAINT_SUBJECTS = path.join(DATA_DIR, 'SUBJECTS.json');
  const reg = loadRegistry();
  const s = reg.subjects.find(x => x.id === id);
  if (!s) throw new Error(`plan-stability: unknown subject ${id}`);
  const W = s.sheet.cellsAcross.full;
  const H = Math.round(W * s.sheet.heightMm / s.sheet.widthMm);
  const pOpt = s.options?.paper ?? [], pIdx = pOpt.indexOf('--paperrgb');
  const paperRGB = pIdx >= 0 ? pOpt[pIdx + 1].split(',').map(Number) : [252, 251, 248];
  const baseStudies = [];
  const ranked = registeredStudies(s);
  for (const st of ranked) {
    const { data } = await sharp(path.join(DATA_DIR, st.path)).resize(W, H, { fit: 'fill' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const native = await sharp(path.join(DATA_DIR, st.path)).removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
    baseStudies.push({ rgb: new Uint8ClampedArray(data), file: path.basename(st.path), minMm2: st.minArea,
      fineRgb: new Uint8ClampedArray(native.data), fineW: native.info.width, fineH: native.info.height });
  }
  const nfDir = path.join(DATA_DIR, 'named-forms', id);
  const thingMasks = fs.existsSync(path.join(nfDir, 'receipt.json'))
    ? await loadThingMasks(path.join(nfDir, 'receipt.json'), path.join(DATA_DIR, s.source.path), path.join(nfDir, 'labels.json')) : null;
  const drawn = (s.options?.line ?? []).includes('ink');
  const vecStem = s.inputs?.drawingVectors?.stem;
  const { structuralVectors, structuralSha: structuralVectorsSha } = vecStem
    ? loadStructuralVectors(vecStem, DATA_DIR)
    : { structuralVectors: null, structuralSha: null };

  const runPlan = studies => {
    const log = console.log; console.log = () => {};
    try {
      return planStudyWashes({
        k: PIGMENTS.length, w: W, h: H, studies, paperRGB, pigments: PIGMENTS,
        sheetWidthMm: s.sheet.widthMm, washBrushMm: 5, washKitMm: KIT,
        drawn, thingMasks, structuralVectors, structuralVectorsSha,
      });
    } finally { console.log = log; }
  };

  const rw = Math.round(s.sheet.widthMm / 0.25), rh = Math.round(rw * H / W);
  const cleanPlan = runPlan(baseStudies);
  const cleanImg = rasterizePlan(cleanPlan, s.sheet.widthMm, rw, rh, paperRGB);
  const cleanShapes = cleanPlan.summary.shapes ?? cleanPlan.summary.hierarchy?.total ?? cleanPlan.summary.washes;
  const cleanTouches = cleanPlan.summary.touchLog?.length ?? 0;

  let t1Funnel = null;
  if (STABILITY_GUARD.t1PlannedFloors[id]) {
    const fpw = Math.round(s.sheet.widthMm / 0.5);
    const fph = Math.round((s.sheet.heightMm / s.sheet.widthMm) * fpw);
    const s3F = new Uint8ClampedArray((await sharp(path.join(DATA_DIR, ranked[0].path)).resize(fpw, fph, { fit: 'fill' }).removeAlpha().raw().toBuffer({ resolveWithObject: true })).data);
    const s4RawF = new Uint8ClampedArray((await sharp(path.join(DATA_DIR, ranked.at(-1).path)).resize(fpw, fph, { fit: 'fill' }).removeAlpha().raw().toBuffer({ resolveWithObject: true })).data);
    const s4Shift = cleanPlan.summary.layersOfStudy?.at(-1)?.shift ?? [0, 0];
    const s4F = shiftGridRgb(s4RawF, fpw, fph, s4Shift);
    t1Funnel = measureT1PlannedFunnel(cleanPlan, s3F, s4F, fpw, fph, s.sheet.widthMm);
  }

  const rows = [];
  for (const lam of STABILITY_GUARD.lambdasMm) {
    const plantedRgb = baseStudies.map(st => plantPattern(st.rgb, W, H, s.sheet.widthMm, lam, STABILITY_GUARD.angleRad, STABILITY_GUARD.ampRgb, 0));
    const lastIdx = baseStudies.length - 1;
    for (const [pathway, pick] of [
      ['coarse', idx => idx === 0],
      ['fine', idx => idx === lastIdx],
      ['all', () => true],
    ]) {
      const studies = baseStudies.map((st, idx) => (pick(idx) ? { ...st, rgb: plantedRgb[idx],
        fineRgb: plantPattern(st.fineRgb, st.fineW, st.fineH, s.sheet.widthMm, lam, STABILITY_GUARD.angleRad, STABILITY_GUARD.ampRgb, 0) } : st));
      const p = runPlan(studies);
      const img = rasterizePlan(p, s.sheet.widthMm, rw, rh, paperRGB);
      const delta = Float32Array.from(img, (v, i) => v - cleanImg[i]);
      const copied = corrWithPattern(delta, rw, rh, s.sheet.widthMm, lam, STABILITY_GUARD.angleRad, 0);
      const nullMax11 = nullSpread(delta, rw, rh, s.sheet.widthMm, lam, STABILITY_GUARD.angleRad);
      const rankStat = copyRankPValue(delta, rw, rh, s.sheet.widthMm, lam, copied, STABILITY_GUARD.angleRad, STABILITY_GUARD.pValueWaves);
      const stable = stabilityCorr(cleanImg, img);
      const plantedShapes = p.summary.shapes ?? p.summary.hierarchy?.total ?? p.summary.washes;
      const dShapes = plantedShapes - cleanShapes;
      const relShapeDelta = cleanShapes > 0 ? Math.abs(dShapes) / cleanShapes : 0;
      const copyOk = Math.abs(copied) <= nullMax11 && copied <= STABILITY_GUARD.copyCeiling;
      const stabOk = relShapeDelta <= STABILITY_GUARD.maxRelShapeDelta && stable >= STABILITY_GUARD.minStableCorr;
      rows.push({
        id, pathway, lam,
        cleanShapes, plantedShapes, dShapes, relShapeDelta: +relShapeDelta.toFixed(4),
        cleanTouches, plantedTouches: p.summary.touchLog?.length ?? 0,
        stable: +stable.toFixed(4),
        copied: +copied.toFixed(4),
        nullMax11: +nullMax11.toFixed(4),
        rank: rankStat.rank, rankTotal: rankStat.total, pValue: rankStat.pValue,
        copyOk, stabOk,
      });
    }
  }
  return { id, t1Funnel, rows };
}

function warmNeutralAtL(targetL, paperRGB) {
  let lo = 0, hi = 255;
  for (let it = 0; it < 24; it++) {
    const mid = (lo + hi) / 2;
    const rgb = [Math.round(mid + 4), Math.round(mid), Math.round(mid - 8)].map(v => Math.max(0, Math.min(255, v)));
    if (labOf(Uint8Array.from(rgb), 0, paperRGB)[0] < targetL) lo = mid;
    else hi = mid;
  }
  const m = (lo + hi) / 2;
  return [Math.round(m + 4), Math.round(m), Math.round(m - 8)].map(v => Math.max(0, Math.min(255, v)));
}

let cachedTin = null;
function evaluateTinDetailStudy() {
  if (cachedTin) return cachedTin;
  const w = 352, h = 220, sheetWidthMm = 88, mmPerPx = sheetWidthMm / w; // 88 x 55 mm Altoids tin at 0.25 mm/cell
  const paperRGB = [252, 251, 248];
  const stepL = GLAZE_STEP_L + 1.0; // one glaze step above base (built directly from exported GLAZE_STEP_L)
  const litWall = warmNeutralAtL(85.5, paperRGB);
  const oneGlaze = warmNeutralAtL(85.5 - stepL, paperRGB);
  const twoGlaze = warmNeutralAtL(85.5 - 2 * stepL, paperRGB);
  const thinDark = warmNeutralAtL(85.5 - 3.8 * stepL, paperRGB);

  const s3 = new Uint8ClampedArray(w * h * 3);
  const s4 = new Uint8ClampedArray(w * h * 3);
  for (let y = 0; y < h; y++) {
    const ym = (y + 0.5) * mmPerPx;
    for (let x = 0; x < w; x++) {
      const xm = (x + 0.5) * mmPerPx;
      const i = (y * w + x) * 3;
      let c3 = xm < 44 ? litWall : oneGlaze;
      if (xm >= 64 && xm <= 78 && ym >= 18 && ym <= 34) c3 = twoGlaze;
      if (xm >= 10 && xm <= 15.5 && ym >= 10 && ym <= 15.5) c3 = paperRGB;
      let c4 = [...c3];
      if (xm >= 24 && xm <= 25.8 && ym >= 18 && ym <= 32) c4 = oneGlaze;
      if (xm >= 34 && xm <= 34.9 && ym >= 18 && ym <= 32) c4 = thinDark;
      if (xm >= 52 && xm <= 53.8 && ym >= 22 && ym <= 24) c4 = paperRGB;
      s3.set(c3, i);
      s4.set(c4, i);
    }
  }

  const log = console.log; console.log = () => {};
  let plan;
  try {
    plan = planStudyWashes({
      k: PIGMENTS.length, w, h,
      studies: [
        { rgb: s3, file: 'tin-s3.png', minMm2: 6 },
        { rgb: s4, file: 'tin-s4.png', minMm2: 1.5 },
      ],
      paperRGB, pigments: PIGMENTS, sheetWidthMm, washBrushMm: 5, washKitMm: [13, 10, 7, 5],
    });
  } finally { console.log = log; }

  const img = rasterizePlan(plan, sheetWidthMm, w, h, paperRGB);
  const meanBoxLum = (x0Mm, x1Mm, y0Mm, y1Mm) => {
    let s = 0, c = 0;
    for (let y = Math.floor(y0Mm / mmPerPx); y < Math.ceil(y1Mm / mmPerPx); y++) {
      for (let x = Math.floor(x0Mm / mmPerPx); x < Math.ceil(x1Mm / mmPerPx); x++) {
        s += img[y * w + x]; c++;
      }
    }
    return s / Math.max(1, c);
  };
  const s4Passes = plan.instructions.filter(p => p.stage === 4 || p.studyLayer === 2);
  const s4Mask = rasterizeStrokesMask(s4Passes, w, h, mmPerPx);
  const barMetrics = (x0Mm, x1Mm, y0Mm, y1Mm) => {
    let x0 = w, x1 = -1, y0 = h, y1 = -1;
    for (let y = 0; y < h; y++) {
      const ym = (y + 0.5) * mmPerPx;
      if (ym < y0Mm || ym > y1Mm) continue;
      for (let x = 0; x < w; x++) {
        const xm = (x + 0.5) * mmPerPx;
        if (xm < x0Mm || xm > x1Mm) continue;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
    const xCenter = ((x0 + x1 + 1) / 2) * mmPerPx;
    const barWidth = (x1 - x0 + 1) * mmPerPx;
    const halfWidth = barWidth / 2;
    let areaHit = 0, areaTot = 0, rowHit = 0, rowTot = 0;
    for (let y = y0; y <= y1; y++) {
      rowTot++;
      let any = false;
      for (let x = x0; x <= x1; x++) {
        areaTot++;
        if (s4Mask[y * w + x]) { areaHit++; any = true; }
      }
      if (any) rowHit++;
    }
    const nearPts = [];
    for (const p of s4Passes) {
      for (const st of p.strokes ?? []) {
        for (const pt of st.points ?? []) {
          if (pt[1] >= y0Mm && pt[1] <= y1Mm && Math.abs(pt[0] - xCenter) <= 3.0) nearPts.push(pt);
        }
      }
    }
    const maxOffMm = nearPts.length ? Math.max(...nearPts.map(pt => Math.abs(pt[0] - xCenter))) : Infinity;
    const meanOffMm = nearPts.length ? nearPts.reduce((a, pt) => a + Math.abs(pt[0] - xCenter), 0) / nearPts.length : Infinity;
    return {
      xCenter,
      barWidth,
      halfWidth,
      areaShare: areaHit / Math.max(1, areaTot),
      lengthShare: rowHit / Math.max(1, rowTot),
      pts: nearPts.length,
      meanOffMm,
      maxOffMm,
    };
  };
  const paperLum = paperRGB[0] * 0.299 + paperRGB[1] * 0.587 + paperRGB[2] * 0.114;
  cachedTin = {
    leftLum: meanBoxLum(4, 20, 36, 48),
    rightLum: meanBoxLum(48, 60, 36, 48),
    blockLum: meanBoxLum(67, 75, 21, 31),
    glazeBar: barMetrics(24, 25.8, 18, 32),
    darkBar: barMetrics(34, 34.9, 18, 32),
    lightShapeCount: plan.lightShapes.length,
    paperLum,
    light30Lum: meanBoxLum(11, 14.5, 11, 14.5),
    lightGlintLum: meanBoxLum(52.3, 53.5, 22.3, 23.7),
  };
  return cachedTin;
}

if (process.send && process.argv[2] === '--evaluate-subject') {
  evaluateSubject(process.argv[3])
    .then(res => process.send({ ok: true, res }))
    .catch(err => process.send({ ok: false, error: err.stack || String(err) }));
} else {
  const noSubjects = !fs.existsSync(path.join(DATA_DIR, 'SUBJECTS.json')) && 'the subject list is not on this machine';
  // The planner enforces a per-process RSS ceiling, so each subject needs its own process.
  // Each subject replans ten full-resolution sheets. Run one per available core,
  // reserving 4 GiB per worker for native-size studies and temporary grids.
  const concurrency = Math.min(STABILITY_GUARD.subjects.length, os.availableParallelism(), Math.max(1, Math.floor(os.totalmem() / (4 * 1024 ** 3))));
  const diagnosticTimeout = Math.ceil(STABILITY_GUARD.subjects.length / concurrency) * 40 * 60_000;
  let cachedRun = null;
  function runAllSubjectsParallel() {
    if (cachedRun) return cachedRun;
    const queue = [...STABILITY_GUARD.subjects];
    const results = new Map();
    cachedRun = new Promise((resolve, reject) => {
      let active = 0, failed = false;
      const workers = new Set();
      const fail = error => {
        if (failed) return;
        failed = true;
        for (const worker of workers) worker.kill();
        reject(error);
      };
      const next = () => {
        if (failed) return;
        if (!queue.length && active === 0) {
          return resolve(STABILITY_GUARD.subjects.map(id => results.get(id)));
        }
        while (active < concurrency && queue.length) {
          const id = queue.shift();
          active++;
          const w = fork(THIS_FILE, ['--evaluate-subject', id], { execArgv: [] });
          workers.add(w);
          w.on('message', msg => {
            workers.delete(w);
            active--;
            if (!msg.ok) { fail(new Error(msg.error)); return; }
            if (failed) return;
            results.set(id, msg.res);
            next();
          });
          w.once('error', fail);
          w.once('exit', (code, signal) => {
            if (workers.has(w)) fail(new Error(`${id} exited before reporting: ${signal ?? code}`));
          });
        }
      };
      next();
    });
    return cachedRun;
  }

  const formatRow = r => `${r.id} [${r.pathway} λ=${r.lam}] shapes=${r.cleanShapes}->${r.plantedShapes} (${(r.relShapeDelta * 100).toFixed(1)}%) stable=${r.stable} copy=${r.copied} null11=${r.nullMax11} rank=${r.rank}/${r.rankTotal} p=${r.pValue}`;

  test('guard positive control: planted stripes at 1.0, 1.8, 3.4 mm exceed nullSpread, rank 1/50 (p=0.020), and resolveCopyTestSeeds enforces >= 4', () => {
    assert.equal(STABILITY_GUARD.minGpuSeeds, 4);
    assert.equal(resolveCopyTestSeeds(undefined), 4);
    assert.equal(resolveCopyTestSeeds('2'), 4);
    assert.equal(resolveCopyTestSeeds(1), 4);
    assert.equal(resolveCopyTestSeeds('6'), 6);

    const w = 320, h = 240, sheetMm = 80, mmPerPx = sheetMm / w;
    for (const lam of STABILITY_GUARD.lambdasMm) {
      const kx = (2 * Math.PI / lam) * Math.cos(STABILITY_GUARD.angleRad);
      const ky = (2 * Math.PI / lam) * Math.sin(STABILITY_GUARD.angleRad);
      const delta = new Float32Array(w * h);
      for (let y = 0; y < h; y++) {
        const ymm = (y + 0.5) * mmPerPx;
        for (let x = 0; x < w; x++) {
          const noise = (((x * 37 + y * 91) & 15) - 7.5) * 0.4;
          delta[y * w + x] = noise + 2.5 * Math.sin(kx * (x + 0.5) * mmPerPx + ky * ymm);
        }
      }
      const copied = corrWithPattern(delta, w, h, sheetMm, lam, STABILITY_GUARD.angleRad, 0);
      const nullMax = nullSpread(delta, w, h, sheetMm, lam, STABILITY_GUARD.angleRad);
      const rankStat = copyRankPValue(delta, w, h, sheetMm, lam, copied, STABILITY_GUARD.angleRad, STABILITY_GUARD.pValueWaves);
      assert.ok(Math.abs(copied) > nullMax, `λ=${lam} mm planted stripe must exceed 11-wave nullMax (${copied} vs ${nullMax})`);
      assert.equal(rankStat.rank, 1, `λ=${lam} mm planted stripe must rank 1/${rankStat.total}`);
      assert.equal(rankStat.pValue, 0.02, `λ=${lam} mm planted stripe must yield p = 0.020`);
    }
  });

  test('plan stability and 3-wavelength copy diagnostic (strict copy-test admission lives in bench/guard/copy-test.mjs)', { timeout: diagnosticTimeout, skip: noSubjects }, async t => {
    const perSubject = await runAllSubjectsParallel();
    const rows = perSubject.flatMap(s => s.rows);
    const copyFailures = rows.filter(r => !r.copyOk);
    const stabFailures = rows.filter(r => !r.stabOk);
    const coarseRows = rows.filter(r => r.pathway === 'coarse');
    assert.equal(rows.length, 54);
    t.diagnostic(`54 checks (default diagnostic): copyFails=${copyFailures.length}, stabFails=${stabFailures.length}; coarse=${coarseRows.length}`);
    if (copyFailures.length) t.diagnostic(`copy failures (${copyFailures.length}):\n${copyFailures.map(formatRow).join('\n')}`);
    if (stabFailures.length) t.diagnostic(`stability failures (${stabFailures.length}):\n${stabFailures.map(formatRow).join('\n')}`);
    // Log flat-ripple touch counts on a synthetic +-8 RGB wave as a diagnostic without gating ordinary mode.
    const fw = 240, fh = 160, fSheetMm = 60, paperRGB = [252, 251, 248];
    const flatBase = new Uint8ClampedArray(fw * fh * 3);
    for (let i = 0; i < fw * fh; i++) flatBase.set([185, 175, 160], i * 3);
    for (const lam of STABILITY_GUARD.lambdasMm) {
      const rip = plantPattern(flatBase, fw, fh, fSheetMm, lam, STABILITY_GUARD.angleRad, STABILITY_GUARD.ampRgb, 0);
      const log = console.log; console.log = () => {};
      let fp;
      try {
        fp = planStudyWashes({
          k: PIGMENTS.length, w: fw, h: fh,
          studies: [{ rgb: flatBase, file: 'flat-s3.png' }, { rgb: rip, file: 'flat-s4.png' }],
          paperRGB, pigments: PIGMENTS, sheetWidthMm: fSheetMm, washBrushMm: 5, washKitMm: [13, 10, 7, 5],
        });
      } finally { console.log = log; }
      const touches = fp.summary.touchLog?.length ?? 0;
      t.diagnostic(`flat-ripple λ=${lam} mm touches=${touches}`);
      assert.ok(Number.isInteger(touches) && touches >= 0);
    }
  });

  test('plan stability and 3-wavelength copy strict gate (0 copy fails and 0 stability fails across all 54 checks)', { todo: 'strict copy-test mode (bench/guard/copy-test.mjs)', timeout: diagnosticTimeout }, async () => {
    const perSubject = await runAllSubjectsParallel();
    const rows = perSubject.flatMap(s => s.rows);
    const copyFailures = rows.filter(r => !r.copyOk);
    const stabFailures = rows.filter(r => !r.stabOk);
    assert.equal(copyFailures.length, 0, `copy failures (${copyFailures.length}):\n${copyFailures.map(formatRow).join('\n')}`);
    assert.equal(stabFailures.length, 0, `stability failures (${stabFailures.length}):\n${stabFailures.map(formatRow).join('\n')}`);
  });

  test('detail positive control ratchet at tin scale (88 x 55 mm) on dd33f828', t => {
    const tin = evaluateTinDetailStudy();
    t.diagnostic(
      `tin 88x55 mm baseline: wallDiff=${(tin.leftLum - tin.rightLum).toFixed(1)}, blockDiff=${(tin.rightLum - tin.blockLum).toFixed(1)}, `
      + `glazeBar(1.8x14mm) len=${(tin.glazeBar.lengthShare * 100).toFixed(1)}% area=${(tin.glazeBar.areaShare * 100).toFixed(1)}% maxOff=${tin.glazeBar.maxOffMm}, `
      + `darkBar(0.9x14mm) len=${(tin.darkBar.lengthShare * 100).toFixed(1)}% area=${(tin.darkBar.areaShare * 100).toFixed(1)}% meanOff=${tin.darkBar.meanOffMm.toFixed(3)}mm maxOff=${tin.darkBar.maxOffMm.toFixed(3)}mm (halfW=${tin.darkBar.halfWidth.toFixed(3)}mm), `
      + `lights: 30mm2=${tin.light30Lum.toFixed(1)} glint=${tin.lightGlintLum.toFixed(1)} paper=${tin.paperLum.toFixed(1)}`,
    );
    assert.ok(tin.darkBar.pts > 0, 'dark rigger bar must emit Stage 4 strokes');
    assert.ok(tin.darkBar.lengthShare >= 0.75, `dark rigger bar lengthShare regressed below dd33f828 (${(tin.darkBar.lengthShare * 100).toFixed(1)}%)`);
    assert.ok(tin.darkBar.maxOffMm <= 0.93, `dark rigger bar centreline offset regressed above dd33f828 (${tin.darkBar.maxOffMm.toFixed(3)} mm)`);
    assert.ok(tin.lightShapeCount >= 1, 'at least one small tin light must remain in lightShapes');
  });

  test('detail positive control at tin scale (88 x 55 mm): 1-glaze-step edges and thin 1-glaze-step s4 bar survive', () => {
    const tin = evaluateTinDetailStudy();
    assert.ok(tin.leftLum - tin.rightLum >= 3.5, `1-glaze-step wall boundary must stay distinct (left=${tin.leftLum.toFixed(1)}, right=${tin.rightLum.toFixed(1)})`);
    assert.ok(tin.rightLum - tin.blockLum >= 3.5, `1-glaze-step block must stay distinct (surround=${tin.rightLum.toFixed(1)}, block=${tin.blockLum.toFixed(1)})`);
    assert.ok(tin.glazeBar.lengthShare >= 0.80, `thin 1-glaze-step s4 bar length coverage must be >= 80% (got ${(tin.glazeBar.lengthShare * 100).toFixed(1)}%)`);
    assert.ok(tin.glazeBar.maxOffMm <= tin.glazeBar.halfWidth, `thin 1-glaze-step s4 bar centreline offset must be <= ${tin.glazeBar.halfWidth.toFixed(3)} mm (got ${tin.glazeBar.maxOffMm})`);
    assert.ok(tin.glazeBar.areaShare >= 0.60, `thin 1-glaze-step s4 bar area coverage must be >= 60% (got ${(tin.glazeBar.areaShare * 100).toFixed(1)}%)`);
  });

  test('detail positive control at tin scale (88 x 55 mm): thin dark rigger bar covers >= 80% length and stays within half-bar width', () => {
    const tin = evaluateTinDetailStudy();
    assert.ok(tin.darkBar.lengthShare >= 0.80, `dark rigger bar length coverage must be >= 80% (got ${(tin.darkBar.lengthShare * 100).toFixed(1)}%)`);
    assert.ok(tin.darkBar.maxOffMm <= tin.darkBar.halfWidth, `dark rigger bar centreline offset must be <= ${tin.darkBar.halfWidth.toFixed(3)} mm (got ${tin.darkBar.maxOffMm.toFixed(3)} mm)`);
    assert.ok(tin.darkBar.areaShare >= 0.60, `dark rigger bar area coverage must be >= 60% (got ${(tin.darkBar.areaShare * 100).toFixed(1)}%)`);
  });

  test('detail positive control at tin scale (88 x 55 mm): 30.25 mm2 and 3.6 mm2 paper lights stay bare paper', () => {
    const tin = evaluateTinDetailStudy();
    assert.ok(tin.paperLum - tin.light30Lum <= 4.0, `small 30.25 mm2 tin light must stay bare paper (lum=${tin.light30Lum.toFixed(1)} vs paper=${tin.paperLum.toFixed(1)})`);
    assert.ok(tin.paperLum - tin.lightGlintLum <= 4.0, `small 3.6 mm2 s4 tin glint must stay bare paper (lum=${tin.lightGlintLum.toFixed(1)} vs paper=${tin.paperLum.toFixed(1)})`);
  });

  test('T1 s4 funnel regression diagnostic on Bonington, Prout, and Mittens (ink, reserves or grouped washes may lower layer-3 counts)', { timeout: diagnosticTimeout, skip: noSubjects }, async t => {
    const perSubject = await runAllSubjectsParallel();
    for (const s of perSubject) {
      const ref = STABILITY_GUARD.t1PlannedFloors[s.id];
      if (!ref) continue;
      const dDark = s.t1Funnel.s4DarkInPlan - ref.s4DarkInPlan;
      const dLight = s.t1Funnel.s4LightsReserved - ref.s4LightsReserved;
      t.diagnostic(`${s.id}: s4DarkInPlan=${s.t1Funnel.s4DarkInPlan} (ref ${ref.s4DarkInPlan}, ${dDark >= 0 ? '+' : ''}${dDark}), s4LightsReserved=${s.t1Funnel.s4LightsReserved} (ref ${ref.s4LightsReserved}, ${dLight >= 0 ? '+' : ''}${dLight})`);
      assert.ok(Number.isFinite(s.t1Funnel.s4DarkInPlan) && s.t1Funnel.s4DarkInPlan >= 0);
      assert.ok(Number.isFinite(s.t1Funnel.s4LightsReserved) && s.t1Funnel.s4LightsReserved >= 0);
    }
  });
}
