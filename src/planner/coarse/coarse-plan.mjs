import { shapeGeometry, markFor } from '../washes/marks-index.mjs';
import { fitSharedBoundaryGraph } from './form-passages.mjs';
import {heldContactField,fitHeldStrokes} from '../config/held-contact.mjs';
import { planWashGesture } from '../washes/wash-gesture.mjs';
import { GLAZE_STEP_L } from '../washes/touch-layer.mjs';
import { nearbyGroups, nestParents, outlineOf, under as descendants } from './study-families.mjs';
import { planStudyTouches } from './coarse-plan-details.mjs';
import { READ, studyShapes as readClusters } from './study-clusters.mjs';
import { formBases } from './form-base.mjs';
import { formRead, formOfCells } from './form-read.mjs';
import { namedForms, formCoverage } from './named-forms.mjs';
import { PAPER_CHROMA, PAPER_L, interiorLightReach, enclosedStudyFeatures, stackWhites } from './study-whites.mjs';
import { readDrawnGround, fitTransparentWash } from '../washes/wash-optics.mjs';
import { measureWashBoundaries } from '../washes/wash-boundaries.mjs';
// Coarse phase planner — Slice 1: wash phase only, guided by s1 + measured painting reading.
// Plans ONCE from prepared helpers with original boundary profiles available only during planning:
//   0. Read the painting (painting-reading.mjs): declared line medium, measured value/ramp distributions,
//      single planned reserve mask, monochrome/toned substrate -> grid- and technique-derived parameters.
//   1. From s1 (and its simplifier regions + ramp widths): bare-paper reserves, broad wash regions,
//      and pairwise soft vs hard boundary graph.
//   2. From unflattened s1 pixels inside each region:
//      - graded washes (linear optical-density plane -> sh._plane + per-lane strokes so each lane dips along the grade),
//      - wet-in-wet charges (hue/temperature/tonal shifts dropped into the host wash while still wet),
//      - soft wet-beside-wet joins (move: 'beside damp' in the same wet bin) vs crisp wet-on-dry (dried between bins).
//   3. Premix each wash over the accumulated film and the opening drawing.
import crypto from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

import { ContactWorkspace } from '../../physics/brush.mjs';
import { components } from '../config/raster.js';
import { passage } from './blockin.mjs';
import { labOf, labToRgb } from '../../palette/colour.mjs';
import { kitUnder } from './form-brush.mjs';
import { fitGradedPlane, planeAtCell } from '../config/graded-demand.mjs';
import { studyContrast } from './study-contrast.mjs';
import { readPaintingStyle } from '../config/painting-reading.mjs';
import { filmLab } from '../washes/puddles.mjs';
import { buildStructuralGuide } from '../drawing/structural-guide.mjs';
import { bufferedRuns, maskBounds, dilate, erode } from './study-shapes.mjs';
import { valueRefOf } from '../washes/value-mix.mjs';
import { reserveSafeStrokes, strokeContactCells, depositedContactCells, executableStroke } from '../washes/wash-coverage.mjs';
import { loopsMask, outlineLoops } from '../washes/wash-strokes.mjs';
import { lanesOfPath } from '../config/zigzag-lanes.mjs';
import { planSlice2Glazes, MAX_COATS_SLICE2 } from './coarse-plan-glazes.mjs';

export { MAX_COATS_SLICE2 };

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(MODULE_DIR, '../../..');
const SIMPLIFY_CLI = path.join(REPO_ROOT, 'prepare/simplify/simplify.py');

/** Coarse planning grid target cell size in mm (plan-in-phases.md: 0.6-1.0 mm/cell). */
const COARSE_CELL_MM = 0.75;
/** Hard planner memory ceiling in MB (fails loudly if exceeded). */
const PLANNER_MAX_RSS_MB = 4096;
/** Default ramp saturation ceiling matching prepare/simplify/ramps.py. */
const RAMP_MAX_MM = 10.0;
/** True when two visibly chromatic colours lie in opposing hue quadrants (angle > 90 deg in a*b*). */
function isChromaticClash(labA, labB) {
  const [, a1, b1] = labA, [, a2, b2] = labB;
  return a1 * a2 + b1 * b2 < 0;
}

const POW22_U8 = Float32Array.from({ length: 256 }, (_, v) => (v / 255) ** 2.2);

function assertMemoryCeiling(stage) {
  const rssMb = process.memoryUsage().rss / (1024 * 1024);
  if (rssMb > PLANNER_MAX_RSS_MB) {
    throw new Error(`coarse-plan memory ceiling exceeded at ${stage}: ${rssMb.toFixed(0)} MB > ${PLANNER_MAX_RSS_MB} MB`);
  }
  return rssMb;
}

/** Mean linear-light downsample/resample of w x h sRGB onto pw x ph. */
function toGrid(rgb, w, h, pw, ph) {
  if (pw === w && ph === h) return Uint8ClampedArray.from(rgb);
  if (pw >= w && ph >= h) {
    const out = new Uint8ClampedArray(pw * ph * 3);
    for (let y = 0; y < ph; y++) for (let x = 0; x < pw; x++) {
      const q = Math.min(h - 1, Math.floor((y + 0.5) * h / ph)) * w + Math.min(w - 1, Math.floor((x + 0.5) * w / pw));
      out.set(rgb.subarray(q * 3, q * 3 + 3), (y * pw + x) * 3);
    }
    return out;
  }
  const pn = pw * ph, lin0 = new Float32Array(pn), lin1 = new Float32Array(pn), lin2 = new Float32Array(pn), cnt = new Float32Array(pn);
  const pxOf = new Int32Array(w);
  for (let x = 0; x < w; x++) pxOf[x] = Math.min(pw - 1, ((x + 0.5) * pw / w) | 0);
  for (let y = 0; y < h; y++) {
    const pyRow = Math.min(ph - 1, ((y + 0.5) * ph / h) | 0) * pw, sRow = y * w * 3;
    for (let x = 0; x < w; x++) {
      const q = pyRow + pxOf[x], i3 = sRow + x * 3;
      cnt[q]++;
      lin0[q] += POW22_U8[rgb[i3]];
      lin1[q] += POW22_U8[rgb[i3 + 1]];
      lin2[q] += POW22_U8[rgb[i3 + 2]];
    }
  }
  const out = new Uint8ClampedArray(pn * 3), inv22 = 1 / 2.2;
  for (let q = 0; q < pn; q++) {
    const c = cnt[q] > 1 ? cnt[q] : 1, q3 = q * 3;
    out[q3] = Math.round(255 * (lin0[q] / c) ** inv22);
    out[q3 + 1] = Math.round(255 * (lin1[q] / c) ** inv22);
    out[q3 + 2] = Math.round(255 * (lin2[q] / c) ** inv22);
  }
  return out;
}

/** A registered opening study keeps its role among custom guides. Authors can also supply their own ordered stack. */
export function selectWashStudyIndex(studies) {
  const opening = studies?.findIndex(study => study.level === 'study_1') ?? -1;
  return opening >= 0 ? opening : 0;
}

/** Separable 3x3 box smooth for a Float32Array plane (helper passed to glaze phase). */
function smoothPlane3x3(src, pw, ph) {
  const tmp = new Float32Array(pw * ph), out = new Float32Array(pw * ph);
  for (let y = 0; y < ph; y++) {
    const row = y * pw;
    for (let x = 0; x < pw; x++) {
      const xm = x > 0 ? x - 1 : x, xp = x + 1 < pw ? x + 1 : x;
      tmp[row + x] = (src[row + xm] + src[row + x] + src[row + xp]) / 3;
    }
  }
  for (let y = 0; y < ph; y++) {
    const ym = y > 0 ? (y - 1) * pw : y * pw, y0 = y * pw, yp = y + 1 < ph ? (y + 1) * pw : y * pw;
    for (let x = 0; x < pw; x++) out[y0 + x] = (tmp[ym + x] + tmp[y0 + x] + tmp[yp + x]) / 3;
  }
  return out;
}

/** Zero-dependency synchronous 8-bit grayscale PNG reader (for ramps.png / accents.png). */
export function readGrayPngSync(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.length < 33 || buf.readUInt32BE(0) !== 0x89504e47) {
    throw new Error(`readGrayPngSync: invalid PNG signature in ${filePath}`);
  }
  let pos = 8, width = 0, height = 0, bitDepth = 0, colorType = 0;
  const idats = [];
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const dataStart = pos + 8;
    if (type === 'IHDR') {
      width = buf.readUInt32BE(dataStart);
      height = buf.readUInt32BE(dataStart + 4);
      bitDepth = buf[dataStart + 8];
      colorType = buf[dataStart + 9];
    } else if (type === 'IDAT') {
      idats.push(buf.subarray(dataStart, dataStart + len));
    } else if (type === 'IEND') {
      break;
    }
    pos = dataStart + len + 4;
  }
  if (bitDepth !== 8 || (colorType !== 0 && colorType !== 2)) {
    throw new Error(`readGrayPngSync: expected 8-bit grayscale/RGB PNG (got depth=${bitDepth}, colorType=${colorType}) in ${filePath}`);
  }
  const bpp = colorType === 2 ? 3 : 1;
  const raw = zlib.inflateSync(Buffer.concat(idats));
  const out = new Uint8Array(width * height);
  const rowBytes = width * bpp;
  const stride = rowBytes + 1;
  const prevRow = new Uint8Array(rowBytes);
  const curRow = new Uint8Array(rowBytes);
  const paeth = (a, b, c) => {
    const p = a + b - c;
    const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  for (let y = 0; y < height; y++) {
    const f = raw[y * stride];
    const srcOff = y * stride + 1;
    for (let x = 0; x < rowBytes; x++) {
      const v = raw[srcOff + x];
      const a = x >= bpp ? curRow[x - bpp] : 0;
      const b = y > 0 ? prevRow[x] : 0;
      const c = x >= bpp && y > 0 ? prevRow[x - bpp] : 0;
      let val = v;
      if (f === 1) val = (v + a) & 255;
      else if (f === 2) val = (v + b) & 255;
      else if (f === 3) val = (v + ((a + b) >> 1)) & 255;
      else if (f === 4) val = (v + paeth(a, b, c)) & 255;
      else if (f !== 0) throw new Error(`readGrayPngSync: unsupported PNG filter ${f}`);
      curRow[x] = val;
    }
    const rowOff = y * width;
    if (bpp === 1) out.set(curRow, rowOff);
    else for (let x = 0; x < width; x++) out[rowOff + x] = curRow[x * bpp];
    prevRow.set(curRow);
  }
  return { width, height, data: out };
}

/** Resolve Python interpreter with numpy/cv2/scipy/skimage for prepare/simplify/simplify.py. */
function findSimplifyPython() {
  const candidates = [
    process.env.PAINTER_SEG_PYTHON,
    path.join(REPO_ROOT, '.venv-seg/bin/python'),
    path.join(REPO_ROOT, '../../.venv-seg/bin/python'),
  ].filter(Boolean);
  for (const cand of candidates) {
    if (fs.existsSync(cand)) return cand;
  }
  return null;
}

/** Decode row-major RLE from simplify.py regions.json directly onto coarse grid (pw x ph). */
function decodeRleToGrid(rle, srcW, srcH, pw, ph) {
  const ids = rle.ids, counts = rle.counts;
  const full = new Uint16Array(srcW * srcH);
  let p = 0;
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i], end = p + counts[i];
    full.fill(id, p, end);
    p = end;
  }
  const out = new Uint16Array(pw * ph);
  for (let y = 0; y < ph; y++) {
    const fy = Math.min(srcH - 1, Math.floor((y + 0.5) * srcH / ph));
    const fRow = fy * srcW, oRow = y * pw;
    for (let x = 0; x < pw; x++) {
      const fx = Math.min(srcW - 1, Math.floor((x + 0.5) * srcW / pw));
      out[oRow + x] = full[fRow + fx];
    }
  }
  return out;
}

/** Downsample full-res ramps.png (uint8 -> mm) to coarse grid (pw x ph) using mean of non-flat edge pixels. */
function downsampleRampsToGrid(ramps, scaleMmPerLevel, pw, ph) {
  const { width: rw, height: rh, data } = ramps;
  const out = new Float32Array(pw * ph);
  const sxStep = rw / pw, syStep = rh / ph;
  for (let y = 0; y < ph; y++) {
    const fy0 = Math.max(0, Math.floor(y * syStep));
    const fy1 = Math.min(rh, Math.max(fy0 + 1, Math.ceil((y + 1) * syStep)));
    const oRow = y * pw;
    for (let x = 0; x < pw; x++) {
      const fx0 = Math.max(0, Math.floor(x * sxStep));
      const fx1 = Math.min(rw, Math.max(fx0 + 1, Math.ceil((x + 1) * sxStep)));
      let sum = 0, cnt = 0;
      for (let fy = fy0; fy < fy1; fy++) {
        const fRow = fy * rw;
        for (let fx = fx0; fx < fx1; fx++) {
          const v = data[fRow + fx];
          if (v < 255) { sum += v; cnt++; }
        }
      }
      out[oRow + x] = cnt > 0 ? (sum / cnt) * scaleMmPerLevel : 255 * scaleMmPerLevel;
    }
  }
  return out;
}

/** Lightweight deterministic JS simplifier fallback for synthetic in-memory studies (no disk file). */
function simplifyStudyInMemory(rgb, pw, ph, mmX, paperCol) {
  const pn = pw * ph;
  const valueRef = valueRefOf(paperCol);
  const L = new Float32Array(pn), A = new Float32Array(pn), B = new Float32Array(pn);
  for (let q = 0; q < pn; q++) {
    const c = labOf(rgb, q, valueRef);
    L[q] = c[0]; A[q] = c[1]; B[q] = c[2];
  }
  const withinStep = studyContrast(L, A, B, pw, ph);
  const labels = new Uint32Array(pn);
  const queue = new Int32Array(pn);
  const regions = [];
  let nextId = 0;
  for (let s0 = 0; s0 < pn; s0++) {
    if (labels[s0]) continue;
    nextId++;
    let qh = 0, qt = 0;
    queue[qt++] = s0;
    labels[s0] = nextId;
    let sL = L[s0], sA = A[s0], sB = B[s0], cnt = 1;
    let x0 = s0 % pw, x1 = x0, y0 = (s0 / pw) | 0, y1 = y0;
    while (qh < qt) {
      const q = queue[qh++], x = q % pw, y = (q / pw) | 0;
      const mL = sL / cnt, mA = sA / cnt, mB = sB / cnt;
      const nbs = [x > 0 ? q - 1 : -1, x + 1 < pw ? q + 1 : -1, y > 0 ? q - pw : -1, y + 1 < ph ? q + pw : -1];
      for (let k = 0; k < 4; k++) {
        const nb = nbs[k];
        if (nb < 0 || labels[nb]) continue;
        // Use the low-contrast population measured on this study grid.
        const dMean = Math.hypot(L[nb] - mL, A[nb] - mA, B[nb] - mB);
        const dStep = Math.hypot(L[nb] - L[q], A[nb] - A[q], B[nb] - B[q]);
        if (dStep <= withinStep || dMean <= withinStep) {
          labels[nb] = nextId;
          queue[qt++] = nb;
          sL += L[nb]; sA += A[nb]; sB += B[nb]; cnt++;
          const nx = nb % pw, ny = (nb / pw) | 0;
          if (nx < x0) x0 = nx; if (nx > x1) x1 = nx;
          if (ny < y0) y0 = ny; if (ny > y1) y1 = ny;
        }
      }
    }
    const meanLab = [sL / cnt, sA / cnt, sB / cnt];
    regions.push({
      id: nextId,
      meanLab,
      meanRgb: labToRgb(meanLab, valueRef),
      areaPx: cnt,
      areaMm2: cnt * mmX * mmX,
      bbox: [x0, y0, x1 + 1, y1 + 1],
      parent: null,
      depth: 0,
      neighbors: [],
    });
  }
  const rampMm = new Float32Array(pn).fill(RAMP_MAX_MM);
  const dLab = (i, j) => Math.hypot(L[i] - L[j], A[i] - A[j], B[i] - B[j]);
  for (let y = 1; y < ph - 1; y++) {
    for (let x = 1; x < pw - 1; x++) {
      const q = y * pw + x;
      const d1 = Math.max(dLab(q, q - 1), dLab(q, q + 1), dLab(q, q - pw), dLab(q, q + pw));
      if (d1 === 0) continue;
      const xLo = Math.max(0, x - 2), xHi = Math.min(pw - 1, x + 2);
      const yLo = Math.max(0, y - 2), yHi = Math.min(ph - 1, y + 2);
      const span = Math.max(dLab(y * pw + xLo, y * pw + xHi), dLab(yLo * pw + x, yHi * pw + x), d1);
      rampMm[q] = Math.min(RAMP_MAX_MM, Math.max(mmX, (span / d1) * mmX));
    }
  }
  return { labels, regions, rampMm, rampMaxMm: RAMP_MAX_MM, srcMmPerPx: mmX, source: 'in-memory' };
}

/** Where simplify.py's reading of a study is kept: by the file's content and the sheet's width. */
function studyReadDir(filePath, sheetWidthMm, cacheRoot = null) {
  const hash = crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex').slice(0, 16);
  const base = cacheRoot || (process.env.W2_CACHE_DIR ? path.join(process.env.W2_CACHE_DIR, 'simplify') : path.join(os.tmpdir(), 'unpaint-simplify-cache'));
  return path.join(base, `${hash}-${sheetWidthMm.toFixed(2)}`);
}
const readsUnderWay = new Map(); // the directory a reading will be in -> the one it is being written to
/**
 * Read studies side by side while the painter does other things. The plan needs them one after another and waits for each
 * (simplifyStudySync). A reading is put in its place only when it is whole; one that fails is done again by the plan,
 * which then says why.
 */
export function startStudyReads(files, sheetWidthMm) {
  const py = findSimplifyPython(); if (!py) return;
  for (const file of new Set(files)) {
    if (!fs.existsSync(file)) continue;
    const dir = studyReadDir(file, sheetWidthMm), part = `${dir}.part-${process.pid}`;
    if (fs.existsSync(dir) || readsUnderWay.has(dir)) continue;
    fs.mkdirSync(part, { recursive: true });
    const child = spawn('/bin/sh', ['-c', '"$0" -B "$1" "$2" --out "$3" --sheet-mm "$4" && [ ! -d "$5" ] && mv "$3" "$5" || : > "$3.failed"', py, SIMPLIFY_CLI, file, part, String(sheetWidthMm), dir], { stdio: 'ignore' });
    child.on('error', () => {}); child.unref(); readsUnderWay.set(dir, part);
  }
}
/** Wait for a reading under way. This thread is stopped meanwhile, so it looks for the directory: no event can reach it. */
function awaitStudyRead(dir, most = 120000) {
  const part = readsUnderWay.get(dir); if (!part) return;
  const still = new Int32Array(new SharedArrayBuffer(4)), end = performance.now() + most;
  while (!fs.existsSync(dir) && !fs.existsSync(`${part}.failed`) && performance.now() < end) Atomics.wait(still, 0, 0, 10);
  readsUnderWay.delete(dir); fs.rmSync(`${part}.failed`, { force: true });
}

/** Run prepare/simplify/simplify.py on a study file (cached by content hash + sheetWidthMm). */
function simplifyStudySync({ filePath, rgb, pw, ph, mmX, sheetWidthMm, paperCol, wantRamps = true, cacheRoot = null }) {
  if (!filePath) return simplifyStudyInMemory(rgb, pw, ph, mmX, paperCol);
  if (!fs.existsSync(filePath)) throw new Error(`missing registered study: ${filePath}`);
  if (!fs.existsSync(SIMPLIFY_CLI)) throw new Error('missing study simplifier');
  const py = findSimplifyPython();
  if (!py) throw new Error('missing Python environment for study simplification');

  const outDir = studyReadDir(filePath, sheetWidthMm, cacheRoot);
  awaitStudyRead(outDir);
  const regionsFile = path.join(outDir, 'regions.json');
  const rampsFile = path.join(outDir, 'ramps.png');

  if (!fs.existsSync(regionsFile) || (wantRamps && !fs.existsSync(rampsFile))) {
    fs.mkdirSync(outDir, { recursive: true });
    execFileSync(py, ['-B', SIMPLIFY_CLI, filePath, '--out', outDir, '--sheet-mm', String(sheetWidthMm)], {
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 16 * 1024 * 1024,
    });
  }

  const doc = JSON.parse(fs.readFileSync(regionsFile, 'utf8'));
  const labels = decodeRleToGrid(doc.idMap.rle, doc.width, doc.height, pw, ph);
  let rampMm = null;
  let rampMaxMm = RAMP_MAX_MM;
  if (wantRamps && fs.existsSync(rampsFile)) {
    const ramps = readGrayPngSync(rampsFile);
    const scale = doc.encodings?.rampsPng?.scaleMmPerLevel ?? (RAMP_MAX_MM / 255.0);
    rampMaxMm = scale * 255.0;
    rampMm = downsampleRampsToGrid(ramps, scale, pw, ph);
  }
  return { labels, regions: doc.regions, rampMm, rampMaxMm, srcMmPerPx: sheetWidthMm / doc.width, source: 'simplify-cli', outDir };
}

/** Median Lab & sRGB + tonal spread of a cell list on the coarse grid (uses unflattened s1 Lab planes). */
function statsOfCells(cells, L, A, B, valueRef) {
  const n = cells.length;
  if (!n) return { lab: [100, 0, 0], rgb: [255, 255, 255], p10L: 100, p25L: 100, p50L: 100, p75L: 100, p90L: 100, spreadDe: 0 };
  const ls = new Float32Array(n), as = new Float32Array(n), bs = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const q = cells[i];
    ls[i] = L[q]; as[i] = A[q]; bs[i] = B[q];
  }
  ls.sort(); as.sort(); bs.sort();
  const mid = n >> 1;
  const p10 = Math.floor(0.1 * (n - 1)), p25 = Math.floor(0.25 * (n - 1)), p75 = Math.floor(0.75 * (n - 1)), p90 = Math.floor(0.9 * (n - 1));
  const lab = [ls[mid], as[mid], bs[mid]];
  const spreadDe = Math.hypot(ls[p90] - ls[p10], as[p90] - as[p10], bs[p90] - bs[p10]);
  return { lab, rgb: labToRgb(lab, valueRef), p10L: ls[p10], p25L: ls[p25], p50L: ls[mid], p75L: ls[p75], p90L: ls[p90], spreadDe };
}

// Exact majority colour of a registered region. If a study supplies a
// gradient or mixed surface, keep the existing measured region fit.
function majorityColour(rgb, cells) {
  let colour = 0, balance = 0;
  const at = q => rgb[3*q]*65536 + rgb[3*q+1]*256 + rgb[3*q+2];
  for (const q of cells) {
    const v = at(q);
    if (!balance) colour = v;
    balance += v === colour ? 1 : -1;
  }
  let votes = 0;
  for (const q of cells) if (at(q) === colour) votes++;
  return 2*votes > cells.length ? colour : null;
}

/**
 * Clean connected components of a label grid (0 = paper) strictly from measured colour and ramp widths:
 *  1. Absorb fragments smaller than one smallest-wash-brush footprint into the Lab-nearest adjacent region
 *     (preferring non-opposing hues).
 *  2. Coalesce adjacent non-clashing components that are perceptually indistinguishable or share a soft
 *     boundary within distinct-colour distance, and fold majority-enclosed soft-bordered darker sub-lobes
 *     back into their larger lighter parent so wet-in-wet charge analysis handles them cleanly.
 */
function cleanAndCoalesceRegions(labelGrid, pw, ph, L, A, B, rampMm, rampMaxMm, minCells, softRampMm, withinStep, retainGeometry = false, protectedIds = null) {
  const pn = pw * ph;
  const rampCeil = rampMaxMm - 1e-3;
  const compId = new Int32Array(pn);
  const stack = new Int32Array(pn);
  const comps = [null];
  for (let s0 = 0; s0 < pn; s0++) {
    const lbl = labelGrid[s0];
    if (!lbl || compId[s0]) continue;
    const id = comps.length;
    let sp = 0;
    stack[sp++] = s0; compId[s0] = id;
    const cells = [];
    let sL = 0, sA = 0, sB = 0;
    while (sp) {
      const q = stack[--sp];
      cells.push(q);
      sL += L[q]; sA += A[q]; sB += B[q];
      const x = q % pw, y = (q / pw) | 0;
      const nbs = [x > 0 ? q - 1 : -1, x + 1 < pw ? q + 1 : -1, y > 0 ? q - pw : -1, y + 1 < ph ? q + pw : -1];
      for (let d = 0; d < 4; d++) {
        const nb = nbs[d];
        if (nb >= 0 && !compId[nb] && labelGrid[nb] === lbl) { compId[nb] = id; stack[sp++] = nb; }
      }
    }
    const c = cells.length;
    comps.push({ id, cells, lab: [sL / c, sA / c, sB / c], alive: true, protected: protectedIds?.[s0] > 0 });
  }

  const mergeInto = (src, dst) => {
    const n1 = dst.cells.length, n2 = src.cells.length, tot = n1 + n2;
    dst.lab = [
      (dst.lab[0] * n1 + src.lab[0] * n2) / tot,
      (dst.lab[1] * n1 + src.lab[1] * n2) / tot,
      (dst.lab[2] * n1 + src.lab[2] * n2) / tot,
    ];
    for (let i = 0; i < src.cells.length; i++) {
      const q = src.cells[i];
      compId[q] = dst.id;
      dst.cells.push(q);
    }
    src.alive = false;
    src.cells = [];
  };

  const neighborStats = c => {
    const map = new Map();
    let perim = 0;
    for (let i = 0; i < c.cells.length; i++) {
      const q = c.cells[i], x = q % pw, y = (q / pw) | 0;
      const nbs = [x > 0 ? q - 1 : -1, x + 1 < pw ? q + 1 : -1, y > 0 ? q - pw : -1, y + 1 < ph ? q + pw : -1];
      for (let d = 0; d < 4; d++) {
        const nb = nbs[d];
        if (nb < 0) { perim++; continue; }
        const nid = compId[nb];
        if (nid === c.id) continue;
        perim++;
        if (!c.protected && nid > 0 && comps[nid].alive && !comps[nid].protected) {
          let st = map.get(nid);
          if (!st) { st = { count: 0, rampSum: 0, rampCnt: 0 }; map.set(nid, st); }
          st.count++;
          if (rampMm) {
            const r1 = rampMm[q], r2 = rampMm[nb];
            if (r1 < rampCeil) { st.rampSum += r1; st.rampCnt++; }
            if (r2 < rampCeil) { st.rampSum += r2; st.rampCnt++; }
          }
        }
      }
    }
    return { map, perim };
  };

  // 1. Absorb fragments smaller than one wash-brush footprint into Lab-nearest neighbor (preferring non-clashing hue)
  const smallIds = comps.slice(1).filter(c => c.cells.length < minCells).sort((a, b) => a.cells.length - b.cells.length);
  for (const c of smallIds) {
    if (!c.alive || c.cells.length >= minCells) continue;
    const { map } = neighborStats(c);
    if (!map.size) continue;
    let bestCleanId = 0, bestCleanDe = Infinity;
    let bestAnyId = 0, bestAnyDe = Infinity;
    for (const [nid] of map) {
      const nb = comps[nid];
      const de = Math.hypot(c.lab[0] - nb.lab[0], c.lab[1] - nb.lab[1], c.lab[2] - nb.lab[2]);
      if (de < bestAnyDe) { bestAnyDe = de; bestAnyId = nid; }
      if (!isChromaticClash(c.lab, nb.lab) && de < bestCleanDe) { bestCleanDe = de; bestCleanId = nid; }
    }
    const targetId = bestCleanId || bestAnyId;
    if (targetId) mergeInto(c, comps[targetId]);
  }

  // 2. Ramp-aware coalescing of adjacent components and majority-enclosed soft interior sub-lobes
  let mergedAny = !retainGeometry;
  while (mergedAny) {
    mergedAny = false;
    const bySize = comps.slice(1).filter(c => c.alive).sort((a, b) => a.cells.length - b.cells.length);
    for (const c of bySize) {
      if (!c.alive) continue;
      const { map, perim } = neighborStats(c);
      let bestId = 0, bestDe = Infinity;
      for (const [nid, st] of map) {
        const nb = comps[nid];
        if (isChromaticClash(c.lab, nb.lab)) continue;
        const de = Math.hypot(c.lab[0] - nb.lab[0], c.lab[1] - nb.lab[1], c.lab[2] - nb.lab[2]);
        const meanRamp = st.rampCnt > 0 ? st.rampSum / st.rampCnt : rampMaxMm;
        const sameColourMerge = de === 0 || (de <= withinStep && meanRamp >= softRampMm);
        const softInteriorMerge = meanRamp >= softRampMm
          && 2 * st.count > perim
          && nb.cells.length > c.cells.length
          && nb.lab[0] >= c.lab[0];
        if ((sameColourMerge || softInteriorMerge) && de < bestDe) {
          bestDe = de;
          bestId = nid;
        }
      }
      if (bestId) {
        mergeInto(c, comps[bestId]);
        mergedAny = true;
      }
    }
  }

  const outGrid = new Int32Array(pn);
  const outComps = [];
  for (let i = 1; i < comps.length; i++) {
    const c = comps[i];
    if (!c.alive || !c.cells.length) continue;
    const newId = outComps.length + 1;
    for (let k = 0; k < c.cells.length; k++) outGrid[c.cells[k]] = newId;
    outComps.push({ id: newId, cells: c.cells });
  }
  return { grid: outGrid, regions: outComps };
}

/** Measure pairwise boundary ramp widths & structural contour hits across every adjacent pair of regions in labelGrid. */
function measurePairwiseBoundaries(labelGrid, nodes, rampMm, rampMaxMm, mmX, guide, pw, ph, Ls, As, Bs) {
  const rampCeil = rampMaxMm - 1e-3;
  const pairs = new Map();
  const totalPerim = new Int32Array(nodes.length + 1);
  const addPairCell = (a, b, q1, q2) => {
    const lo = a < b ? a : b, hi = a < b ? b : a;
    const key = lo * 1000000 + hi;
    let p = pairs.get(key);
    if (!p) { p = { a: lo, b: hi, count: 0, ramps: [], stepDes: [], contourHits: 0 }; pairs.set(key, p); }
    p.count++;
    const stepDe = Math.hypot(Ls[q1] - Ls[q2], As[q1] - As[q2], Bs[q1] - Bs[q2]);
    p.stepDes.push(stepDe);
    if (rampMm) {
      const r1 = rampMm[q1], r2 = rampMm[q2];
      if (r1 < rampCeil && r2 < rampCeil) p.ramps.push(0.5 * (r1 + r2));
      else if (r1 < rampCeil) p.ramps.push(r1);
      else if (r2 < rampCeil) p.ramps.push(r2);
    }
    if (guide?.contour && (guide.contour[q1] > 0 || guide.contour[q2] > 0)) p.contourHits++;
  };
  for (let y = 0; y < ph; y++) {
    const row = y * pw;
    for (let x = 0; x < pw; x++) {
      const q = row + x, a = labelGrid[q];
      if (!a) continue;
      if (x === 0 || x === pw - 1) totalPerim[a]++;
      if (y === 0 || y === ph - 1) totalPerim[a]++;
      if (x + 1 < pw) {
        const b = labelGrid[q + 1];
        if (b !== a) {
          totalPerim[a]++;
          if (b) { totalPerim[b]++; addPairCell(a, b, q, q + 1); }
        }
      }
      if (y + 1 < ph) {
        const b = labelGrid[q + pw];
        if (b !== a) {
          totalPerim[a]++;
          if (b) { totalPerim[b]++; addPairCell(a, b, q, q + pw); }
        }
      }
    }
  }
  for (const p of pairs.values()) {
    p.stepDes.sort((u, v) => u - v);
    const medStepDe = p.stepDes.length ? p.stepDes[p.stepDes.length >> 1] : 0;
    if (p.ramps.length) {
      p.ramps.sort((u, v) => u - v);
      p.medianRampMm = p.ramps[p.ramps.length >> 1];
    } else {
      p.medianRampMm = medStepDe > 0 ? mmX : rampMaxMm;
    }
    p.contourShare = p.contourHits / Math.max(1, p.count);
  }
  return { pairs, totalPerim };
}

/**
 * Analyze unflattened s1 pixels inside one wash region strictly from measured Lab/optical-density fields
 * and declared brush geometry to extract:
 *  1. Linear optical-density graded plane (for graded washes), AND
 *  2. Cohesive wet-in-wet charge lobes (for darker hue/tonal shifts dropped into the wet host wash).
 */
function analyzeRegionTransitions(node, { Ls, As, Bs, Ds, pw, ph, mmX, valueRef, washBellyMm2, paperMask, withinStep, glazes = true }) {
  const cells = node.ownCells;
  const cellMm2 = mmX * mmX;
  const areaMm2 = cells.length * cellMm2;

  // Compute centroid (in mm) for plan annotation
  let cx = 0, cy = 0;
  for (let i = 0; i < cells.length; i++) {
    cx += (cells[i] % pw + 0.5) * mmX;
    cy += (((cells[i] / pw) | 0) + 0.5) * mmX;
  }
  node.centroidMm = [+(cx / Math.max(1, cells.length)).toFixed(2), +(cy / Math.max(1, cells.length)).toFixed(2)];
  node.gradedPlane = null;
  node.gradeMeta = null;
  node.charges = [];

  if (cells.length < 4) return;

  // --- 1. Fit linear optical-density plane on unflattened study ---
  let gradedPlane = null;
  let gradeMeta = null;
  if (areaMm2 >= washBellyMm2) {
    const plane = fitGradedPlane(cells, Ds, pw);
    if (plane && (plane.gx !== 0 || plane.gy !== 0)) {
      let meanD = 0;
      for (let i = 0; i < cells.length; i++) meanD += Ds[cells[i]];
      meanD /= cells.length;
      let ssTot = 0, ssRes = 0;
      const preds = new Float32Array(cells.length);
      for (let i = 0; i < cells.length; i++) {
        const q = cells[i];
        const f = planeAtCell(plane, q, pw);
        const predD = meanD * f;
        preds[i] = predD;
        const d0 = Ds[q] - meanD, dr = Ds[q] - predD;
        ssTot += d0 * d0;
        ssRes += dr * dr;
      }
      const r2 = ssTot > 0 ? Math.max(0, 1 - ssRes / ssTot) : 0;
      preds.sort();
      const dLo = preds[Math.floor(0.05 * (cells.length - 1))];
      const dHi = preds[Math.floor(0.95 * (cells.length - 1))];
      const lOfD = d => Math.max(0, Math.min(100, 116 * Math.exp(-d / 3) - 16));
      const spanL = Math.abs(lOfD(dLo) - lOfD(dHi));
      // Compare the plane with a constant using BIC for its two additional slopes.
      if (spanL > 0 && ssRes < ssTot && cells.length * Math.log(ssTot / Math.max(Number.MIN_VALUE, ssRes)) > 2 * Math.log(cells.length)) {
        gradedPlane = plane;
        gradeMeta = {
          gx: +plane.gx.toFixed(5),
          gy: +plane.gy.toFixed(5),
          range: [+plane.range[0].toFixed(2), +plane.range[1].toFixed(2)],
          spanL: +spanL.toFixed(1),
          r2: +r2.toFixed(2),
        };
      }
    }
  }

  // --- 2. Detect wet-in-wet charge zones (split cooler/warmer relative to host b*) ---
  const minChargeCells = Math.max(4, Math.round(washBellyMm2 / cellMm2));
  if (cells.length >= minChargeCells * 2) {
    const stAll = statsOfCells(cells, Ls, As, Bs, valueRef);
    let baseLab = stAll.lab;
    // Start from the lighter half when the interquartile range resolves distinct values.
    if (stAll.p75L > stAll.p25L) {
      const litCells = [];
      for (let i = 0; i < cells.length; i++) if (Ls[cells[i]] >= stAll.p50L) litCells.push(cells[i]);
      if (litCells.length >= minChargeCells) {
        baseLab = statsOfCells(litCells, Ls, As, Bs, valueRef).lab;
      }
    }
    const baseD = -3 * Math.log((baseLab[0] + 16) / 116);

    let x0 = pw, y0 = ph, x1 = -1, y1 = -1;
    for (let i = 0; i < cells.length; i++) {
      const x = cells[i] % pw, y = (cells[i] / pw) | 0;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    const ownLocal = new Uint8Array(bw * bh);
    const candCool = new Uint8Array(bw * bh);
    const candWarm = new Uint8Array(bw * bh);
    let coolCnt = 0, warmCnt = 0;
    for (let i = 0; i < cells.length; i++) {
      const q = cells[i], lx = (q % pw) - x0, ly = ((q / pw) | 0) - y0;
      const li = ly * bw + lx;
      ownLocal[li] = 1;
      const f = gradedPlane ? planeAtCell(gradedPlane, q, pw) : 1.0;
      const predD = baseD * f;
      const predL = Math.max(0, Math.min(100, 116 * Math.exp(-predD / 3) - 16));
      const predA = baseLab[1] * f;
      const predB = baseLab[2] * f;
      const dL = predL - Ls[q];
      const dE = Math.hypot(dL, As[q] - predA, Bs[q] - predB);
      if (dL >= 0 && dE > withinStep) {
        if (Bs[q] < baseLab[2]) { candCool[li] = 1; coolCnt++; }
        else { candWarm[li] = 1; warmCnt++; }
      }
    }

    const innerHost = bw > 3 && bh > 3 ? erode(ownLocal, bw, bh, 1) : ownLocal;
    const extractLobes = (candLocal, count, tag) => {
      if (count < minChargeCells) return [];
      const cleaned = new Uint8Array(bw * bh);
      for (let ly = 0; ly < bh; ly++) {
        for (let lx = 0; lx < bw; lx++) {
          const li = ly * bw + lx;
          if (!candLocal[li] || !innerHost[li]) continue;
          let nb = 0;
          if (lx > 0 && candLocal[li - 1]) nb++;
          if (lx + 1 < bw && candLocal[li + 1]) nb++;
          if (ly > 0 && candLocal[li - bw]) nb++;
          if (ly + 1 < bh && candLocal[li + bw]) nb++;
          if (nb >= 2) cleaned[li] = 1;
        }
      }
      const cc = components(cleaned, bw, bh, 4);
      const out = [];
      for (let cid = 1; cid <= cc.count; cid++) {
        const lCells = [];
        for (let ly = 0; ly < bh; ly++) {
          for (let lx = 0; lx < bw; lx++) {
            if (cc.labels[ly * bw + lx] === cid) {
              const gq = (y0 + ly) * pw + (x0 + lx);
              if (!paperMask[gq]) lCells.push(gq);
            }
          }
        }
        if (lCells.length < minChargeCells || 2 * lCells.length >= cells.length) continue;
        const cst = statsOfCells(lCells, Ls, As, Bs, valueRef);
        const deFromBase = Math.hypot(cst.lab[0] - baseLab[0], cst.lab[1] - baseLab[1], cst.lab[2] - baseLab[2]);
        const dLFromBase = baseLab[0] - cst.lab[0];
        const dAbFromBase = Math.hypot(cst.lab[1] - baseLab[1], cst.lab[2] - baseLab[2]);
        const areaMm2 = lCells.length * cellMm2;
        // High-contrast small dark accents (dL >= 12, dE >= 35, < 80 mm^2)
        // wash out if charged into a soaked opening bed; when dry glazes are
        // enabled, leave them uncredited so Slice 2 paints them crisply dry.
        if (dLFromBase >= 0 && deFromBase > withinStep && !(glazes !== false && dLFromBase >= 12 && deFromBase >= 35 && areaMm2 < 80)) {
          let ccx = 0, ccy = 0;
          for (let k = 0; k < lCells.length; k++) {
            ccx += (lCells[k] % pw + 0.5) * mmX;
            ccy += (((lCells[k] / pw) | 0) + 0.5) * mmX;
          }
          out.push({
            cells: lCells,
            lab: cst.lab,
            rgb: cst.rgb,
            temp: tag,
            deFromBase: +deFromBase.toFixed(1),
            dAbFromBase: +dAbFromBase.toFixed(1),
            dLFromBase: +dLFromBase.toFixed(1),
            areaMm2: +(lCells.length * cellMm2).toFixed(1),
            centroidMm: [+(ccx / lCells.length).toFixed(2), +(ccy / lCells.length).toFixed(2)],
          });
        }
      }
      out.sort((a, b) => (b.cells.length * b.deFromBase) - (a.cells.length * a.deFromBase));
      return out;
    };

    const coolLobes = extractLobes(candCool, coolCnt, 'cool');
    const warmLobes = extractLobes(candWarm, warmCnt, 'warm');
    const kept = [...coolLobes, ...warmLobes]
      .sort((a, b) => (b.cells.length * b.deFromBase) - (a.cells.length * a.deFromBase));

    if (kept.length) {
      node.charges = kept;
      const chargeSet = new Set();
      for (const ch of kept) for (let i = 0; i < ch.cells.length; i++) chargeSet.add(ch.cells[i]);
      const uncharged = cells.filter(q => !chargeSet.has(q));
      if (uncharged.length >= minChargeCells) {
        const ust = statsOfCells(uncharged, Ls, As, Bs, valueRef);
        if (ust.lab[0] >= baseLab[0]) {
          node.lab = ust.lab;
          node.rgb = ust.rgb;
        }
      }
    }
  }

  node.gradedPlane = gradedPlane;
  node.gradeMeta = gradeMeta;
}

/** Pass-through stroke helper retained for glaze-module helper contract. */
function pruneBroadFillDabs(strokes) {
  return strokes;
}

/** Split zigzag strokes into individual lane strokes so each lane dips at its own sh._plane concentration. */
function splitStrokesIntoLanes(strokes) {
  const out = [];
  for (const st of strokes) {
    if (!st.points || st.points.length <= 3) { out.push(st); continue; }
    const asObj = st.points.map(p => ({ x: p[0], y: p[1], r: st.radiusMm, p: p[2] ?? 1 }));
    const lanes = lanesOfPath(asObj);
    if (lanes.length <= 1) { out.push(st); continue; }
    for (const lane of lanes) {
      if (lane.length < 2) continue;
      out.push(executableStroke({
        ...st,
        points: lane.map(q => [+q.x.toFixed(3), +q.y.toFixed(3), +(q.p ?? 1).toFixed(3)]),
      }));
    }
  }
  return out;
}

/** Scale a coarse-grid (pw x ph) graded plane onto native sheet coordinates (w x h). */
function scalePlaneToSheet(plane, pw, ph, w, h) {
  const sx = w / pw, sy = h / ph;
  return {
    cx: plane.cx * sx,
    cy: plane.cy * sy,
    gx: plane.gx / sx,
    gy: plane.gy / sy,
    shift: plane.shift,
    lo: plane.lo,
    hi: plane.hi,
    range: [...plane.range],
  };
}

/** Compute tight native bounding box and cell count from a coarse footprint (zero full-sheet scans). */
function nativeBoundsFromCoarse(footMask, pw, ph, w, h) {
  const cBox = maskBounds(footMask, pw, ph);
  if (!cBox) return null;
  const box = {
    x0: Math.max(0, Math.floor(cBox.x0 * w / pw)),
    y0: Math.max(0, Math.floor(cBox.y0 * h / ph)),
    x1: Math.min(w - 1, Math.ceil((cBox.x1 + 1) * w / pw) - 1),
    y1: Math.min(h - 1, Math.ceil((cBox.y1 + 1) * h / ph) - 1),
  };
  if (box.x1 < box.x0 || box.y1 < box.y0) return null;
  let nativeArea = 0;
  for (let y = box.y0; y <= box.y1; y++) {
    const py = Math.min(ph - 1, Math.floor((y + 0.5) * ph / h));
    const pRow = py * pw;
    for (let x = box.x0; x <= box.x1; x++) {
      const px = Math.min(pw - 1, Math.floor((x + 0.5) * pw / w));
      if (footMask[pRow + px]) nativeArea++;
    }
  }
  return nativeArea ? { box, nativeArea } : null;
}

/**
 * Pack washes (each with its attached wet-in-wet charges, and soft-join pairs kept together in order)
 * into spatially disjoint GPU bin layers separated by sepCells, guaranteeing hard neighbours dry between bins.
 */
function packWetJoinBins(items, pw, ph, sepCells) {
  const pn = pw * ph;
  const occupies = (runs,cell) => {
    let lo=0, hi=runs.length/2;
    while (lo<hi) {
      const mid=(lo+hi)>>>1;
      if (runs[2*mid+1] <= cell) lo=mid+1; else hi=mid;
    }
    return lo<runs.length/2 && runs[2*lo] <= cell;
  };
  const occupy = (mask,runs) => {
    for(let i=0;i<runs.length;i+=2) mask.fill(1,runs[i],runs[i+1]);
    return mask;
  };
  const bins = [];
  const downgradeToDry = item => {
    item.sh._valuePlan.move = 'wet on dry';
    item.sh._valuePlan.paperBefore = 'dry (hard neighbor separation)';
    item.sh._valuePlan.baseBefore = 'dry';
    item.sh._valuePlan.edges.policy = 'wet on dry';
    item.sh.dryAfter = true;
  };
  for (const item of items) {
    // Soft `beside damp` item MUST immediately follow its damp sibling in the same wet bin
    if (item.dampSiblingId != null) {
      const host = bins.find(b => b.ids.has(item.dampSiblingId));
      if (host) {
        let hardConflict = false;
        const allowed = new Set([item.dampSiblingId, ...(item.softNeighborIds ?? [])]);
        for (const other of host.items) {
          if (allowed.has(other.nodeId)) continue;
          for (let i = 0; i < item.footCells.length; i++) {
            if (occupies(other.separation,item.footCells[i])) { hardConflict = true; break; }
          }
          if (hardConflict) break;
        }
        if (!hardConflict) {
          host.items.push(item);
          host.ids.add(item.nodeId);
          occupy(host.occupied,item.separation);
          continue;
        }
      }
      // Could not join sibling's bin safely -> downgrade to wet-on-dry in its own bin
      downgradeToDry(item);
    }
    let placed = false;
    for (const bin of bins) {
      let conflict = false;
      for (let i = 0; i < item.footCells.length; i++) {
        if (bin.occupied[item.footCells[i]]) { conflict = true; break; }
      }
      if (!conflict) {
        bin.items.push(item);
        bin.ids.add(item.nodeId);
        occupy(bin.occupied,item.separation);
        placed = true;
        break;
      }
    }
    if (!placed) {
      bins.push({ items: [item], ids: new Set([item.nodeId]), occupied: occupy(new Uint8Array(pn),item.separation) });
    }
  }
  return bins;
}

/**
 * Coarse phase planner — Slice 1 (wash phase only, guided by s1 + painting reading).
 * Same input/output contract as planStudyWashes so paint-plate.mjs executes it with the existing GPU painter & physics.
 */
export function planCoarseWashes({
  k, w, h, studies, executionPaper = null, boundaryReference = null, preparedDrawing = null, preparedLines = null, drawingScale = 1, drawingInk = null, drawingGraphite = null, drawingFill = 1, flat = false, density = null, paperRGB = null, pigments = [],
  sheetWidthMm = 280, washBrushMm, washKitMm = [washBrushMm], subject = null,
  shaped = true, drawn = false, drawingMedium = null, inkValue = null, mono = null,
  thingMasks = null, structuralVectors = null, structuralVectorsSha = null,
  glazes = true,
}) {
  const tStart = performance.now();
  if (boundaryReference != null) {
    throw new Error('Supply a registered study for wash boundaries. The planner does not accept a separate reference image.');
  }
  const n = w * h, cellMm = sheetWidthMm / w, paperCol = paperRGB ?? [252, 251, 248];
  if (!studies?.length || studies.some(st => !st?.rgb || st.rgb.length !== n * 3)) {
    throw new Error('coarse-plan needs studies registered to the sheet (w x h x 3)');
  }
  if (pigments.length !== k || k < 1) throw new Error('coarse-plan needs declared pigments');
  if (!(washBrushMm > 0)) throw new Error('coarse-plan needs washBrushMm');
  if (!washKitMm?.length || washKitMm.some(v => !(v > 0) || !Number.isFinite(v))) {
    throw new Error('coarse-plan needs a valid washKitMm');
  }

  // Coarse planning grid (~0.75 mm/cell, never wider than sheet width w)
  const singleRead = glazes && studies.length === 1;
  const authoredGeometry = singleRead || studies.some(st => st.forms || ['clusters', 'shapes', 'join', 'floor'].some(key => st.read?.[key] != null));
  const pw = authoredGeometry ? w : Math.min(w, Math.max(1, Math.round(sheetWidthMm / COARSE_CELL_MM)));
  const ph = Math.max(1, Math.round(h * pw / w));
  const pn = pw * ph, mmX = sheetWidthMm / pw, cellMm2 = mmX * mmX;
  const smallestWashMm = Math.min(...washKitMm);
  const washBellyMm2 = Math.PI * (0.5 * smallestWashMm) ** 2;
  const tolMm = 0.5 * mmX;
  const valueRef = valueRefOf(paperCol);
  const MONO = mono?.mono ? mono : null;

  const drawnGround = drawingMedium === 'none' ? null : readDrawnGround({
    doc: preparedDrawing, lines: preparedLines, ink: drawingInk, graphite: drawingGraphite, fill: drawingFill,
    paper: paperCol, w: w * drawingScale, h: h * drawingScale, pw, ph, sheetWidthMm,
  });
  const opticalLimits = {};
  const fitWash = (rgb, under, cells, peak = 1) => fitTransparentWash(rgb, under, {
    pigments, paper: paperCol, reference: valueRef, mono: MONO, peak,
    drawing: drawnGround?.region(cells),
    record: reason => { opticalLimits[reason] = (opticalLimits[reason] ?? 0) + 1; },
  });

  const guide = !flat ? buildStructuralGuide(structuralVectors, pw, ph, mmX) : null;

  // --- Stage 1: Select s1 wash study and simplify once with measured ramps ---
  const tSimp0 = performance.now();
  const s1Idx = studies.some(st => st.read?.lay != null || st.forms) ? 0 : selectWashStudyIndex(studies);
  const s1Study = studies[s1Idx];
  const named = namedForms(thingMasks, pw, ph);
  let firstRead = formRead(s1Study.forms, named, { first: true });
  let read = s1Study.read ?? {};
  if (singleRead) {
    // A single block-in is already the finest registered geometry. Spelling
    // out its default reading cannot introduce a second segmentation or base.
    const defaults = { ...READ, formbase: Number(!drawn) };
    const changed = values => Object.fromEntries(Object.entries(values ?? {}).filter(([k,v]) =>
      v != null && v !== defaults[k]));
    read = changed(read);
    const forms = Object.entries(s1Study.forms ?? {}).map(([id,set]) => [id,changed(set)])
      .filter(([,set]) => Object.keys(set).length);
    firstRead = formRead(Object.fromEntries(forms),named,{first:true});
  }
  const shapeKeys = ['clusters','join','shapes','floor'];
  const authored = singleRead || shapeKeys.some(key => read[key] != null) || firstRead.any(shapeKeys);
  const grids = studies.map(st => st.fineRgb
    ? toGrid(st.fineRgb, st.fineW, st.fineH, pw, ph)
    : toGrid(st.rgb, w, h, pw, ph));
  const later = studies.map((_, i) => i).filter(i => i !== s1Idx);
  const openingSimp = simplifyStudySync({
    filePath: s1Study.filePath ?? null, rgb: grids[s1Idx], pw, ph, mmX, sheetWidthMm, paperCol, wantRamps: true,
  });
  const { grid: gS1, paperMask, reread, washedCells } = stackWhites({
    opening: grids[s1Idx], richer: s1Idx < studies.length - 1 ? later.map(i => grids[i]) : [], pw, ph, valueRef, paperRGB: paperCol, openingLabels: openingSimp.labels,
    share: s1Study.read?.whites ?? 0.7, smallLightCells: washBellyMm2 / cellMm2,
  });

  // A form ID can split a uniform light field along a source contour.
  // Keep the single-study paper read independent of those IDs. Enclosed
  // tints measured in the study itself still take precedence below.
  if (authored && studies.length === 1) {
    for (let q = 0; q < pn; q++) {
      if (paperMask[q]) continue;
      const [l, a, b] = labOf(gS1, q, valueRef);
      if (l >= PAPER_L && Math.hypot(a, b) <= PAPER_CHROMA) paperMask[q] = 1;
    }
  }
  const observed = enclosedStudyFeatures(studies, s1Idx, w, h, pw, ph, valueRef, paperCol);
  for (let q = 0; q < pn; q++) if (observed.paper[q]) paperMask[q] = 1;
  const lightAt = new Int32Array(pn);
  if ((read.whites ?? 0.7) <= 1) for (const [i, tint] of observed.tints.entries()) {
    // Enclosed measured tints take precedence over a broad near-white
    // classification. Actual paper cells retain their native reserve.
    if (tint.cells) for (const q of tint.coarse) {
      if (!observed.paper[q]) paperMask[q] = 0;
    }
    for (const q of tint.coarse) if (!paperMask[q]) {
      lightAt[q] = i+1;
      gS1.set(tint.colour, 3*q);
    }
  }

  const s1Simp = simplifyStudySync({
    filePath: s1Study.filePath ?? null,
    rgb: gS1,
    pw, ph, mmX, sheetWidthMm, paperCol,
    wantRamps: true,
  });
  const simplifySec = (performance.now() - tSimp0) / 1000;
  let peakRssMb = assertMemoryCeiling('simplify');

  // Unflattened s1 Lab & optical-density planes (in study-relative coordinates against valueRef)
  const Ls = new Float32Array(pn), As = new Float32Array(pn), Bs = new Float32Array(pn), Ds = new Float32Array(pn);
  const refLum = 0.2126 * valueRef[0] + 0.7152 * valueRef[1] + 0.0722 * valueRef[2];
  for (let q = 0; q < pn; q++) {
    const c = labOf(gS1, q, valueRef);
    Ls[q] = c[0]; As[q] = c[1]; Bs[q] = c[2];
    const q3 = q * 3;
    const yLum = 0.2126 * gS1[q3] + 0.7152 * gS1[q3 + 1] + 0.0722 * gS1[q3 + 2];
    Ds[q] = -Math.log(Math.min(1, Math.max(0.5, yLum) / refLum));
  }

  // --- Stage 2: Bare-paper reserve mask (single named measurement) & measured painting reading ---
  const tHier0 = performance.now();
  const withinStep = studyContrast(Ls, As, Bs, pw, ph);
  const protectedCells = new Uint8Array(n);
  for (let y = 0; y < h; y++) {
    const row = Math.floor((y + 0.5) * ph / h) * pw;
    for (let x = 0; x < w; x++) protectedCells[y * w + x] = paperMask[row + Math.floor((x + 0.5) * pw / w)];
  }
  const reserveBasis = 'connected opening lights checked against the registered study stack';
  const reading = readPaintingStyle({
    L: Ls, A: As, B: Bs,
    paperMask,
    reserveBasis, reserveMask: protectedCells,
    rampMm: s1Simp.rampMm,
    rampMaxMm: s1Simp.rampMaxMm,
    pw, ph, mmX,
    drawn,
    drawingMedium,
    mono: MONO,
    paperRGB: paperCol,
    guide,
  });
  const knobs = reading.knobs;
  console.log(`painting reading: ${reading.oneLine}`);
  for (const eff of reading.planEffects) console.log(`  reading -> plan: ${eff}`);

  // --- Stage 3: Build wash regions strictly from measured s1 simplifier labels and ramps ---
  const minRegionCells = Math.max(4, Math.round(washBellyMm2 / cellMm2));
  const rawLabels = new Int32Array(pn);
  for (let q = 0; q < pn; q++) {
    if (!paperMask[q]) rawLabels[q] = s1Simp.labels[q] || 1;
  }

  if (washedCells) {
    const middle = later[Math.floor((later.length - 1) / 2)];
    const middleSimp = simplifyStudySync({ filePath: studies[middle].filePath ?? null,
      rgb: grids[middle], pw, ph, mmX, sheetWidthMm, paperCol, wantRamps: false });
    const offset = s1Simp.regions.length + 1;
    for (let q = 0; q < pn; q++) if (reread[q] && !paperMask[q]) rawLabels[q] = offset + middleSimp.labels[q];
  }
  let clusterRead;
  if (authored) {
    const opts = { sliverCells: Math.max(1, (read.floor ?? s1Study.minMm2 ?? washBellyMm2) / cellMm2),
      most: read.shapes, ...read,
      forms: firstRead.any(shapeKeys) ? { ids: named.ids, having: firstRead.ids,
        per: (id,key,fallback) => key === 'floorCells' ? firstRead.per(id,'floor',fallback*cellMm2)/cellMm2
          : firstRead.per(id,key,fallback) } : null };
    const first = readClusters(grids[s1Idx], pw, ph, valueRef, opts);
    clusterRead = washedCells ? readClusters(gS1, pw, ph, valueRef, { ...opts,
      again: { centres: first.centres, cells: reread } }) : first;
    for (let q = 0; q < pn; q++) {
      if (paperMask[q]) { rawLabels[q] = 0; continue; }
      let id = clusterRead.label[q];
      // The cluster majority filter can move paper across an observed corner.
      // Restore the adjacent painted cluster at the colour of this study cell.
      if (clusterRead.shapes[id].paper) {
        let nearest = Infinity;
        for (const j of [q % pw ? q-1 : -1, q % pw < pw-1 ? q+1 : -1, q-pw, q+pw]) {
          if (j < 0 || j >= pn) continue;
          const other = clusterRead.shapes[clusterRead.label[j]];
          if (other.paper) continue;
          const distance = Math.hypot(other.lab[0]-Ls[q], other.lab[1]-As[q], other.lab[2]-Bs[q]);
          if (distance < nearest) { nearest = distance; id = clusterRead.label[j]; }
        }
      }
      rawLabels[q] = 1 + id;
    }
  }
  const maxLabel = rawLabels.reduce((max,id) => Math.max(max,id),0);
  for (let q = 0; q < pn; q++) if (lightAt[q]) rawLabels[q] = maxLabel + lightAt[q];
  const cleaned = cleanAndCoalesceRegions(rawLabels, pw, ph, Ls, As, Bs, s1Simp.rampMm,
    s1Simp.rampMaxMm, authored ? 1 : minRegionCells, knobs.softRampMm, withinStep, authored, lightAt);
  const baseGrid = cleaned.grid;
  // The first registered mass may be split into detached pieces by a
  // confirmed light. Keep pieces of the same observed colour in one sitting.
  const openingRegions = [], sameSurface = new Map();
  const byCluster = new Map();
  if (clusterRead) for (const [i, region] of cleaned.regions.entries()) {
    const q = region.cells[0];
    if (lightAt[q]) continue;
    const cluster = clusterRead.shapes[rawLabels[q]-1].cluster;
    if (!byCluster.has(cluster)) byCluster.set(cluster, []);
    byCluster.get(cluster).push(i);
  }
  const nearby = nearbyGroups(byCluster, cleaned.regions, pw, ph, Math.max(1,Math.round(smallestWashMm/(4*mmX))));
  for (const [i, region] of cleaned.regions.entries()) {
    const material = studies.length >= 3 && !authored && !lightAt[region.cells[0]]
      ? majorityColour(grids[0], region.cells) : null;
    const colour = material != null ? majorityColour(gS1, region.cells) : null;
    const key = nearby.has(i) ? nearby.get(i) : colour == null ? null : `${material}/${colour}`;
    let group = key == null ? null : sameSurface.get(key);
    if (!group) {
      group = {id:openingRegions.length+1, material, cells:[]};
      openingRegions.push(group);
      if (key != null) sameSurface.set(key,group);
    }
    for (const q of region.cells) {group.cells.push(q); baseGrid[q] = group.id;}
  }
  const baseNodes = openingRegions.map(r => {
    const st = statsOfCells(r.cells, Ls, As, Bs, valueRef);
    const fineColour = r.material != null ? majorityColour(grids.at(-1), r.cells) : null;
    if (fineColour != null) {
      st.rgb = [fineColour >> 16, (fineColour >> 8) & 255, fineColour & 255];
      st.lab = labOf(st.rgb,0,valueRef);
    }
    return {
      material:r.material, id: r.id,
      depth: 0,
      parent: null,
      source: 's1',
      ownCells: r.cells,
      cells: r.cells,
      lab: st.lab,
      tint: lightAt[r.cells[0]] ? observed.tints[lightAt[r.cells[0]]-1] : null,
      rgb: lightAt[r.cells[0]] ? observed.tints[lightAt[r.cells[0]]-1].colour
        : clusterRead ? clusterRead.shapes[rawLabels[r.cells[0]] - 1].colour : st.rgb,
      spreadDe: st.spreadDe,
      children: [],
      softNeighbors: [],
      softBorderShare: 0,
      boundaryRampMm: null,
    };
  });

  // --- Stage 4: Pairwise soft vs crisp boundary graph from s1 ramps + contours ---
  const { pairs, totalPerim } = measurePairwiseBoundaries(baseGrid, baseNodes, s1Simp.rampMm, s1Simp.rampMaxMm, mmX, guide, pw, ph, Ls, As, Bs);
  const boundaryInputs = {
    pw, ph, w, h, study: gS1,
    source: grids[later.at(-1)],
    radius: Math.max(1, Math.ceil(washBrushMm / (2 * mmX))),
  };
  const boundaryGraph = measureWashBoundaries({ ...boundaryInputs, labels: baseGrid });
  const nodeById = new Map(baseNodes.map(nd => [nd.id, nd]));
  const softAdj = new Map(baseNodes.map(nd => [nd.id, new Set()]));
  const pairSoftFlag = new Map(); // key -> boolean
  const softPerimOf = new Int32Array(baseNodes.length + 1);
  const rampAccum = Array.from({ length: baseNodes.length + 1 }, () => []);

  for (const [key, p] of pairs) {
    rampAccum[p.a].push(p.medianRampMm);
    rampAccum[p.b].push(p.medianRampMm);
    const boundary = boundaryGraph.get(p.a).boundaries.filter(edge => edge.neighbor === p.b);
    const lengthOf = kind => boundary.filter(edge => edge.kind === kind).reduce((n, edge) => n + edge.cells.length, 0);
    const isSoftPair = lengthOf('softened') + lengthOf('lost') > lengthOf('held') + lengthOf('spill');
    pairSoftFlag.set(key, isSoftPair);
    if (isSoftPair) {
      softAdj.get(p.a).add(p.b);
      softAdj.get(p.b).add(p.a);
      softPerimOf[p.a] += p.count;
      softPerimOf[p.b] += p.count;
    }
  }
  for (const nd of baseNodes) {
    nd.softBorderShare = +(softPerimOf[nd.id] / Math.max(1, totalPerim[nd.id])).toFixed(3);
    const rs = rampAccum[nd.id].sort((a, b) => a - b);
    nd.boundaryRampMm = rs.length ? +rs[rs.length >> 1].toFixed(2) : null;
    nd.edge = nd.softBorderShare > 0.5 ? 'soft' : 'hard';
  }

  // A held border can nest by hue and shared perimeter. A differently
  // coloured inset can also belong to the surrounding lighter wash.
  const shapes = baseNodes.map(nd => ({
    lab: nd.lab, chroma: Math.hypot(nd.lab[1], nd.lab[2]), rim: totalPerim[nd.id], border: new Map(),
  }));
  for (const [key, p] of pairs) if (!pairSoftFlag.get(key)) {
    shapes[p.a - 1].border.set(p.b - 1, p.count);
    shapes[p.b - 1].border.set(p.a - 1, p.count);
  }
  const parents = nestParents(shapes);
  for (const [i,p] of parents.entries()) baseNodes[i].castShadow = p >= 0 && baseNodes[p].ownCells.length >= baseNodes[i].ownCells.length;
  const surfaceLeaders = new Set();
  for (const group of Map.groupBy(baseNodes.filter(nd => nd.material != null), nd => nd.material).values()) {
    const leader = group.reduce((a,b) => a.lab[0] >= b.lab[0] ? a : b);
    surfaceLeaders.add(leader);
    parents[leader.id-1] = -1;
    for (const nd of group) if (nd !== leader) parents[nd.id-1] = leader.id-1;
  }
  // Authored form readings can begin with one shared wash. The selected
  // shape and its members come from the actual study colours and occupancy.
  if (named && ((authored && read.clusters == null && !firstRead.any(shapeKeys)) || firstRead.any(['formbase']) || read.formbase != null)) {
    const labels = Int32Array.from(baseGrid,id => id);
    const models = [{paper:true,lab:[100,0,0],cells:[]}, ...baseNodes.map(nd =>
      ({ paper:Boolean(nd.tint), lab:nd.lab, cells:nd.ownCells }))];
    // An arbitrary annotation can cut across a wash. Only a mask that
    // follows the measured painted shapes supplies an automatic base.
    const splitForms = new Set();
    for (const node of baseNodes) {
      const counts = new Map();
      for (const q of node.ownCells) {
        if ([q-1,q+1,q-pw,q+pw].some(j => j>=0 && j<pn && baseGrid[j] !== node.id)) continue;
        counts.set(named.ids[q],(counts.get(named.ids[q]) ?? 0)+1);
      }
      const substantial = [...counts].filter(([,count]) => count*cellMm2 >= washBellyMm2);
      if (substantial.length > 1) for (const [id] of substantial) splitForms.add(id);
    }
    const { bases, baseOf } = formBases(named, labels, models, paperMask, cellMm2, {
      on:false, per:id => firstRead.per(id,'formbase',read.formbase ?? Number(!drawn && !splitForms.has(id))),
      minBrushMm:smallestWashMm,
    });
    for (const [i,b] of bases.entries()) {
      const leader = baseNodes[b.light-1];
      if (!leader) continue;
      leader.base = b;
      parents[b.light-1] = -1;
      for (let j = 1; j < baseOf.length; j++) if (baseOf[j] === i && j !== b.light) parents[j-1] = b.light-1;
    }
  }
  // An inset of another hue can touch several shapes of one family. Sum
  // their common perimeter before deciding whether the root runs under it.
  const familyOf = i => { while (parents[i] >= 0) i = parents[i]; return i; };
  for (const [i,nd] of baseNodes.entries()) {
    if (parents[i]>=0 || nd.base || nd.tint || surfaceLeaders.has(nd)) continue;
    const border = new Map();
    for (const [j,n] of shapes[i].border) {
      const root = familyOf(j);
      if (root !== i) border.set(root,(border.get(root) ?? 0)+n);
    }
    for (const [j,n] of border) {
      if (n >= shapes[i].rim/2 && baseNodes[j].lab[0] > nd.lab[0] &&
          baseNodes[j].ownCells.length > nd.ownCells.length) { parents[i]=j; break; }
    }
  }
  const rootNodes = [], embedded = [];
  for (const [i, nd] of baseNodes.entries()) {
    let parent = baseNodes[parents[i]];
    if (!parent && !nd.base && !surfaceLeaders.has(nd)) for (const [j, count] of shapes[i].border) {
      const candidate = baseNodes[j];
      if (count > shapes[i].rim / 2 && candidate.lab[0] > nd.lab[0]
          && candidate.ownCells.length > nd.ownCells.length) parent = candidate;
    }
    if (parent?.tint || nd.tint || nd.base || surfaceLeaders.has(nd)) parent = null;
    if (parent) {
      nd.parent = parent;
      nd.source = 's1-embedded';
      parent.children.push(nd);
      embedded.push(nd);
    } else rootNodes.push(nd);
  }
  for (const root of rootNodes) {
    const family = [root];
    for (let i = 0; i < family.length; i++) {
      const nd = family[i];
      if (nd.children.length) nd.cells = outlineOf([nd], root => descendants(root, n => n.children), n => n.ownCells, pw, ph).cells;
      for (const child of nd.children) { child.depth = nd.depth + 1; family.push(child); }
    }
  }

  // A dark base with a separately observed lighter inset needs a lit first
  // coat before the dark coat. Divide that value travel between the two sittings.
  for (const nd of rootNodes) if (nd.base) {
    const lighter = rootNodes.filter(other => other.tint && other.lab[0] > nd.lab[0] &&
      formOfCells(other.ownCells,named) === nd.base.id);
    if (!lighter.length) continue;
    const openingL = Math.max((100+nd.lab[0])/2,...lighter.map(other => other.lab[0]));
    nd.openingRgb = labToRgb([openingL,nd.lab[1],nd.lab[2]],valueRef);
    nd.openingL = openingL;
  }

  // Order Level 0: soft-connected chains (lightest-first inside each chain), then Level 1 (light to dark)
  const sortLightToDark = (a, b) => ((b.openingL ?? b.lab[0]) - (a.openingL ?? a.lab[0])) || (b.cells.length - a.cells.length);
  const rootSorted = [...rootNodes].sort(sortLightToDark);
  const rootSet = new Set(rootNodes.map(nd => nd.id));
  const visited = new Set();
  const orderedRoots = [];
  const rootSoftSibling = new Map(); // oldId -> oldId of already-ordered soft sibling in same chain
  for (const seed of rootSorted) {
    if (visited.has(seed.id)) continue;
    // Follow the measured connected passage, including every reachable sibling.
    const chain = [seed];
    visited.add(seed.id);
    let idx = 0;
    while (idx < chain.length) {
      const cur = chain[idx++];
      const nbs = [...(softAdj.get(cur.id) ?? [])]
        .filter(nid => rootSet.has(nid) && !visited.has(nid))
        .map(nid => nodeById.get(nid))
        .sort(sortLightToDark);
      for (const nb of nbs) {
        visited.add(nb.id);
        rootSoftSibling.set(nb.id, cur.id);
        chain.push(nb);
      }
    }
    for (const member of chain) member.continuityRoot = seed;
    orderedRoots.push(...chain);
  }
  embedded.sort((a, b) => a.depth - b.depth || sortLightToDark(a, b));

  // Assign dense sequential IDs & remap soft sibling references
  const allNodes = [...orderedRoots, ...embedded];
  const oldToNew = new Map();
  allNodes.forEach((nd, i) => { oldToNew.set(nd.id, i + 1); nd.oldId = nd.id; nd.id = i + 1; });
  for (const nd of allNodes) {
    const measured = boundaryGraph.get(nd.oldId);
    if (measured) nd.edges = { ...measured, boundaries: measured.boundaries.map(edge => {
      const neighbor = oldToNew.get(edge.neighbor);
      const nb = neighbor >= 1 ? allNodes[neighbor - 1] : null;
      // Transparent light-to-dark watercolor: an earlier/lighter painted wash
      // carries slightly under a darker or later-painted adjacent wash so no
      // bare-paper crack opens between them; the darker/later wash still holds
      // the sharp edge, and bare paper (nb === null) always stays strictly held.
      const yieldUnder = edge.kind === 'held' && nb != null
        && (nb.lab[0] < nd.lab[0] - 2 || (Math.abs(nb.lab[0] - nd.lab[0]) <= 2 && nd.id < nb.id));
      return { ...edge, neighbor, ...(yieldUnder ? { kind: 'softened' } : {}) };
    }) };
    const oldSib = rootSoftSibling.get(nd.oldId);
    nd.dampSiblingId = oldSib != null ? oldToNew.get(oldSib) : null;
    nd.softNeighbors = [...(softAdj.get(nd.oldId) ?? [])].filter(o => oldToNew.has(o)).map(o => oldToNew.get(o));
  }

  // --- Stage 5: Analyze unflattened study pixels inside each wash for GRADED WASHES + WET-IN-WET CHARGES ---
  for (const nd of allNodes) {
    analyzeRegionTransitions(nd, { Ls, As, Bs, Ds, pw, ph, mmX, valueRef, washBellyMm2, paperMask, withinStep, glazes });
  }

  // Build visible region label map on coarse grid (0 = paper, 1..M = deepest wash)
  const visibleLabel = new Int32Array(pn);
  for (const nd of allNodes) for (let i = 0; i < nd.cells.length; i++) visibleLabel[nd.cells[i]] = nd.id;

  // Compare the later studies to the lit ground of the same family. A change
  // in strength of the same colour can be charged into a wet host. A cooling
  // turn confirmed in both readings can be glazed over the dried washes.
  const verifiedShadow = new Uint8Array(pn);
  const groundLight = new Float32Array(pn);
  const hostIds = new Int32Array(pn);
  const volume = new Uint8Array(pn);
  const guideIndex = Math.max(1, s1Idx);
  const hasPair = guideIndex < studies.length-1;
  const guideRead = hasPair ? formRead(studies[guideIndex].forms, named) : null;
  for (const node of allNodes) {
    let host = node;
    while (host.parent) host = host.parent;
    for (const q of node.ownCells) {
      hostIds[q] = host.id;
      groundLight[q] = host.openingL ?? host.lab[0];
      if (!hasPair || lightAt[q] || paperMask[q] ||
          !guideRead.per(named?.ids[q] ?? 0, 'lay', studies[guideIndex].read?.lay ?? 1)) continue;
      const target = labOf(grids.at(-1), q, valueRef);
      const middle = labOf(grids[guideIndex], q, valueRef);
      if (host.lab[0] - Math.max(target[0], middle[0]) < GLAZE_STEP_L) continue;
      const [l,a,b] = host.lab;
      // Under neutral attenuation a* and b* scale with L* + 16.
      const scale = (target[0]+16)/(l+16);
      const da = target[1] - a*scale, db = target[2] - b*scale;
      const radial = a*da + b*db, across = Math.abs(a*db - b*da);
      const sameHue = radial > across && Math.hypot(da,db) < Math.hypot(a,b);
      if (sameHue && node === host && guideIndex !== s1Idx) volume[q] = 1;
      else if (db < 0 && middle[2] < b * (middle[0]+16)/(l+16)) verifiedShadow[q] = 1;
    }
  }
  if (volume.some(Boolean)) {
    const cc = components(volume, pw, ph, 4);
    const groups = Array.from({length:cc.count+1}, () => []);
    for (let q = 0; q < pn; q++) if (cc.labels[q]) groups[cc.labels[q]].push(q);
    for (const cells of groups) {
      if (cells.length*cellMm2 < washBellyMm2) continue;
      const host = allNodes[hostIds[cells[0]]-1];
      if (cells.some(q => hostIds[q] !== host.id)) continue;
      const rgb = [0,1,2].map(c => {
        const values = cells.map(q => grids[guideIndex][3*q+c]).sort((a,b) => a-b);
        return values[values.length >> 1];
      });
      const lab = labOf(rgb,0,valueRef);
      const deFromBase = Math.hypot(...lab.map((v,c)=>v-host.lab[c]));
      const dLFromBase = host.lab[0] - lab[0];
      if (glazes !== false && dLFromBase >= 12 && deFromBase >= 35 && cells.length * cellMm2 < 80) continue;
      host.charges.push({ cells, rgb, lab, studyLayer:guideIndex+1, deFromBase });
    }
  }

  const hierarchySec = (performance.now() - tHier0) / 1000;
  peakRssMb = Math.max(peakRssMb, assertMemoryCeiling('hierarchy'));

  // Release simplifier label buffer immediately; keep rampMm until Slice 2 finishes
  s1Simp.labels = null;

  // --- Stage 6: Compile Slice 1 washes, graded lanes, and wet-in-wet charges ---
  const tCompile0 = performance.now();
  const laid = Array.from({ length: k }, () => new Float32Array(pn));
  const coats = new Uint8Array(pn);
  const mixes = [], instructions = [], polygons = [];
  const byStage = [0, 0, 0, 0];
  let strokeCount = 0, gradedCount = 0, chargeCount = 0, softJoinCount = 0, wetBedCount = 0, hardCount = 0, skippedSatisfied = 0;
  let narrowCorridors = 0, tightenedBoundaries = 0, wetGuardDowngrades = 0;
  const guard = interiorLightReach(paperMask,pw,ph,mmX,washKitMm);

  // Fit each shared boundary once at its family depth. Children overlap only
  // their ancestors, so adjacent siblings use exactly the same chain vertices.
  const fine = grids.at(-1);
  const L4 = new Float32Array(pn), A4 = new Float32Array(pn), B4 = new Float32Array(pn);
  for (let q = 0; q < pn; q++) [L4[q], A4[q], B4[q]] = labOf(fine, q, valueRef);
  const nodesByDepth = Map.groupBy(allNodes, nd => nd.depth);
  for (const nodes of nodesByDepth.values()) {
    const map = new Int32Array(pn);
    for (const [i, node] of nodes.entries()) for (const q of node.cells) map[q] = i+1;
    const fitted = fitSharedBoundaryGraph(map, nodes.length, pw, ph, mmX, {
      L4, A4, B4, reserveMask: paperMask, smallestWashMm, tolMm, structuralGuide: guide,
      onTighten: () => { tightenedBoundaries++; },
    });
    for (const [i, node] of nodes.entries()) node.loops = fitted.loopsByRegion[i+1];
  }

  const kitForNode = node => {
    let kit = washKitMm;
    const fid = formOfCells(node.ownCells ?? node.cells, named);
    const ceiling = firstRead.per(fid, 'formbrush', read.formbrush);
    if (ceiling > 0) kit = kitUnder(kit, ceiling);
    const lightCeiling = node.cells.reduce((limit, q) => Math.min(limit, guard[q] || Infinity), Infinity);
    // Step broad mops (> 13 mm) down to a nimble wash belly near interior lights,
    // without clamping the entire wash down to a 1.2-3 mm detail brush; local
    // reserve clearance is handled per-span by planWashGesture.
    if (Number.isFinite(lightCeiling)) kit = kitUnder(kit, Math.max(lightCeiling, 13));
    if (guide) {
      const cw = guide.corridorWidthMm(node.cells);
      if (cw != null) {
        narrowCorridors++;
        kit = kitUnder(kit, cw);
      }
    }
    return kit;
  };
  const underMixOf = cells => {
    const u = new Array(k).fill(0);
    if (!cells.length) return u;
    for (let i = 0; i < cells.length; i++) {
      const q = cells[i];
      for (let j = 0; j < k; j++) u[j] += laid[j][q];
    }
    for (let j = 0; j < k; j++) u[j] /= cells.length;
    return u;
  };

  const levelItems = Array.from({ length: (embedded.at(-1)?.depth ?? 0) + 1 }, () => []);
  const emittedNodeIds = new Set();
  const coarseWorkspace = new ContactWorkspace();
  const keepLights = Uint8Array.from(paperMask, (v,q) => v || Boolean(lightAt[q]));
  const keepOutGrid = keepLights.some(Boolean) ? { mask: keepLights, width: pw, height: ph, mm: mmX } : null;
  const nativeWorkspace = new ContactWorkspace();
  const nativeContacts = new WeakMap();
  const coarseAt = q => Math.floor((Math.floor(q/w)+0.5)*ph/h)*pw + Math.floor((q%w+0.5)*pw/w);
  const protectedLights = Uint8Array.from({length:n},(_,q) => keepLights[coarseAt(q)]);
  let reserveClips = 0;
  const admit = (fill, barred = protectedLights, loops = null, edges = null, water = .76, kit = washKitMm, { preFitted = false } = {}) => {
    const options = { workspace:nativeWorkspace,water,paper:executionPaper };
    if (!preFitted) {
      const field = loops?.length ? heldContactField(loops,w,h,cellMm,edges) : null;
      fill.strokes = fitHeldStrokes(fill.strokes,field,w,h,cellMm,{...options,barred,water,kitMm:kit,paper:executionPaper});
    }
    const rawTouched = executionPaper ? depositedContactCells(fill.strokes,executionPaper,{water,finalWidth:w}) : strokeContactCells(fill.strokes,w,h,cellMm,options);
    const touched = executionPaper && (executionPaper.w !== w || executionPaper.h !== h)
      ? [...new Set(rawTouched.map(q => Math.min(h-1, Math.floor((Math.floor(q/executionPaper.w)+0.5)*h/executionPaper.h))*w + Math.min(w-1, Math.floor((q%executionPaper.w+0.5)*w/executionPaper.w))))]
      : rawTouched;
    nativeContacts.set(fill.strokes, Uint32Array.from(touched));
    const footCells = [...new Set(touched.map(coarseAt))];
    const footMask = new Uint8Array(pn);
    for (const q of footCells) footMask[q] = 1;
    return {footMask,footCells};
  };
  const planWash = (loops, { edges = null, barred = protectedLights, kit = washKitMm, water = knobs.firstWashWater, graded = false, softBlend = false } = {}) =>
    planWashGesture(loops, { w, h, mm: cellMm, edges, barred, kitMm: kit, water, paper: executionPaper, finalWidth: w, graded, softBlend, workspace: nativeWorkspace });
  // Spatial bin separation: at least the wetOnDryGate 3-cell native ring and one smallest wash brush width
  const sepCells = Math.max(1, Math.ceil(Math.max(3 * cellMm, smallestWashMm) / mmX));

  for (const node of allNodes) {
    const stage = node.depth === 0 ? 1 : 3;
    const phase = node.depth === 0 ? 'light' : 'mid';

    let bx0 = pw, by0 = ph, bx1 = -1, by1 = -1, maskArea = 0;
    for (let i = 0; i < node.cells.length; i++) {
      const q = node.cells[i];
      if (paperMask[q]) continue;
      const x = q % pw, y = (q / pw) | 0;
      if (x < bx0) bx0 = x; if (x > bx1) bx1 = x;
      if (y < by0) by0 = y; if (y > by1) by1 = y;
      maskArea++;
    }
    if (!maskArea || bx1 < bx0) continue;

    const bw = bx1 - bx0 + 1, bh = by1 - by0 + 1;
    const localMask = new Uint8Array(bw * bh);
    for (let i = 0; i < node.cells.length; i++) {
      const q = node.cells[i];
      if (paperMask[q]) continue;
      localMask[(((q / pw) | 0) - by0) * bw + (q % pw) - bx0] = 1;
    }

    const loops = node.loops;
    if (!loops.length) throw new Error(`wash region ${node.id} has no fitted boundary`);
    const inMask = q => {
      const x = (q % pw) - bx0, y = ((q / pw) | 0) - by0;
      return x >= 0 && x < bw && y >= 0 && y < bh && localMask[y * bw + x] === 1;
    };
    const evalCells = node.ownCells.filter(inMask);
    const sampleCells = evalCells.length ? evalCells : node.cells.filter(inMask);
    const under = underMixOf(sampleCells);
    const underLab = filmLab(under, pigments, paperCol, valueRef);
    const curDe = Math.hypot(underLab[0] - node.lab[0], underLab[1] - node.lab[1], underLab[2] - node.lab[2]);
    if (curDe === 0 || (node.depth > 0 && underLab[0] <= node.lab[0])) {
      skippedSatisfied++;
      continue;
    }

    let mix;
    // Leave the remaining value deficit for the drying rounds. The parent
    // film and the maximum number of transparent coats bound the first step.
    const remaining = MAX_COATS_SLICE2 - Math.max(0, ...new Set(sampleCells.map(q => coats[q])));
    const steps = node.parent && glazes ? Math.max(1, Math.min(remaining,
      Math.ceil((underLab[0] - node.lab[0]) / GLAZE_STEP_L))) : 1;
    node.firstGlaze = steps > 1;
    node.steps = steps;
    const mixRgb = steps === 1 ? (node.openingRgb ?? node.rgb) : labToRgb([
      underLab[0] + (node.lab[0] - underLab[0]) / steps, node.lab[1], node.lab[2],
    ], valueRef);
    try {
      mix = fitWash(mixRgb, under, sampleCells, node.gradedPlane?.range[1] ?? 1);
    } catch (error) {
      throw new Error(`wash region ${node.id}: ${error.message}`, { cause: error });
    }
    const strength = mix.reduce((a, v) => a + v, 0);
    if (!(strength > 0)) continue;

    // Decide edge move strictly from measured structural contours, charges, and pairwise soft-join graph.
    const hasContour = Boolean(guide?.contour && node.cells.some(q => guide.contour[q]));
    const hasInkInside = reading.lineMedium === 'ink' && (drawnGround ? Boolean(drawnGround.region(node.cells)) : hasContour);
    const hasEmittedDampSibling = !hasInkInside && node.depth === 0 && node.dampSiblingId != null && emittedNodeIds.has(node.dampSiblingId);
    const areaEstMm2 = maskArea * cellMm2;
    const needsWetForCharges = !hasInkInside && node.charges.length > 0 && areaEstMm2 >= washBellyMm2;
    const isSoftBed = !hasInkInside && ((node.softNeighbors.length && !hasEmittedDampSibling) || needsWetForCharges || (!hasEmittedDampSibling && node.depth === 0 && node.edge === 'soft' && areaEstMm2 >= washBellyMm2));
    const nearLight = node.cells.some(q => guard[q]);
    const wantsBed = Boolean(node.base) || isSoftBed;
    if (nearLight && (wantsBed || hasEmittedDampSibling)) wetGuardDowngrades++;
    const move = nearLight ? 'wet on dry' : wantsBed ? 'wet on wet' : hasEmittedDampSibling ? 'beside damp' : 'wet on dry';

    const kit = kitForNode(node);
    const barredNative = node.tint ? protectedCells : protectedLights;
    const nativeLight = node.tint?.cells && node.tint.cells.length * cellMm**2 < Math.max(washBellyMm2,cellMm2);
    const smallPale = !node.tint && node.lab[0] >= PAPER_L && node.cells.length * cellMm2 < washBellyMm2;
    let fill, preFitted = false;
    if (nativeLight || smallPale) {
      // A small light needs a centred gesture per connected island. Thin fill
      // lanes can land on the edge of its reserve and be reduced to a lifted,
      // empty touch, while joining disconnected islands invents a stroke across
      // empty space.
      const cells = nativeLight ? node.tint.cells : node.cells;
      const gw = nativeLight ? w : pw, gh = nativeLight ? h : ph, gmm = nativeLight ? cellMm : mmX;
      const cellSet = new Set(cells), seen = new Set(), islands = [];
      for (const start of cells) {
        if (seen.has(start)) continue;
        const part = [], stack = [start]; seen.add(start);
        while (stack.length) {
          const q = stack.pop(); part.push(q);
          const x = q % gw, y = (q / gw) | 0;
          for (const j of [x ? q - 1 : -1, x + 1 < gw ? q + 1 : -1, y ? q - gw : -1, y + 1 < gh ? q + gw : -1]) {
            if (j >= 0 && cellSet.has(j) && !seen.has(j)) { seen.add(j); stack.push(j); }
          }
        }
        islands.push(part);
      }
      fill = {
        brushMm: Math.min(...kit),
        strokes: islands.flatMap(part => {
          const geometry = shapeGeometry(part, gw, gmm);
          const mark = markFor(geometry, { what:'',edge:'crisp',kit,seed:part[0] });
          return mark.strokes.map(st => ({ ...executableStroke(st), ...(mark.name === 'dot' ? {waterLoad:0.88} : {}), ...(nativeLight ? {featureIds:[node.tint.id]} : {}) }));
        }),
      };
    } else {
      fill = planWash(loops, {
        edges: node.edges, barred: barredNative, kit, water: knobs.firstWashWater, graded: Boolean(node.gradedPlane),
        softBlend: move === 'wet on wet' || move === 'beside damp',
      });
      preFitted = true;
    }
    if (!fill.strokes.length) continue;
    fill.strokes = fill.strokes.map(executableStroke);

    const {footMask,footCells} = admit(fill,barredNative,loops,node.edges,knobs.firstWashWater,kit,{ preFitted });
    if (!footCells.length) continue;

    const nativeMask = nativeBoundsFromCoarse(footMask, pw, ph, w, h);
    if (!nativeMask) continue;

    if (move === 'beside damp') softJoinCount++;
    else if (move === 'wet on wet') wetBedCount++;
    else hardCount++;
    if (node.gradedPlane) gradedCount++;

    const areaMm2 = footCells.length * cellMm2;
    const tagParts = [node.base ? `base wash of ${node.base.name}` : node.tint ? 'tinted light' : node.children.length ? `under-wash of r${node.id}` : `r${node.id}`, move];
    if (node.gradedPlane) tagParts.push(`graded dL${node.gradeMeta.spanL}`);
    if (node.charges.length) tagParts.push(`${node.charges.length} charge${node.charges.length > 1 ? 's' : ''}`);
    const what = tagParts.filter(Boolean).join(' · ');

    const separation = bufferedRuns(footMask, pw, ph, sepCells);
    const coatWater = move === 'wet on wet'
      ? knobs.softWater
      : move === 'beside damp'
        ? knobs.firstWashWater
        : node.depth === 0
          ? knobs.firstWashWater
          : knobs.baseWater;
    const coatDepth = node.depth;

    for (let i = 0; i < footCells.length; i++) {
      const q = footCells[i];
      if (inMask(q)) coats[q]++;
      const grade = node.gradedPlane ? planeAtCell(node.gradedPlane, q, pw) : 1;
      for (let j = 0; j < k; j++) laid[j][q] += mix[j] * grade;
    }

    const mixId = mixes.length;
    mixes.push({ mix: mix.map(v => v / strength), strength, stage });

    const sh = passage(null, 1, nativeMask.box, strength, nativeMask.nativeArea, w);
    sh.mix = [...mix];
    sh.graded = null;
    if (node.gradedPlane) {
      sh._plane = scalePlaneToSheet(node.gradedPlane, pw, ph, w, h);
    }
    sh._follow = true;
    sh.firstWash = node.depth === 0;
    sh._opening = 1;
    sh.dryAfter = move !== 'beside damp' && node.charges.length === 0;

    const intentId = `${phase}/d${node.depth}/r${node.id}/m${mixId}`;
    const intent = {
      id: intentId,
      phase,
      colour: mixRgb.map(Math.round),
      valueBand: stage,
      stage,
      depth: node.depth,
      regionId: node.id,
      parentRegionId: node.parent?.id ?? null,
      continuityRegionId: node.continuityRoot?.id ?? node.id,
      mixId,
      thing: what,
      kind: node.depth === 0 ? 'first wash' : 'wash over',
      ...(node.depth > 0 ? { overUnder: true } : {}),
      ...(node.firstGlaze ? {glaze:true, firstFamilyGlaze:true, glazeRound:1, glazeRounds:steps, targetColour:node.rgb,
        castShadow:node.castShadow, familyId:node.id} : MONO && node.depth > 0 && move === 'wet on dry' ? { glaze: true } : {}),
      studyLayer: 1,
      areaMm2: +areaMm2.toFixed(1),
      regions: [node.id],
      crossesRegions: false,
      cool: node.depth === 0 && node.lab[2] < 0,
      shaped,
      subject,
      move,
      paperBefore: move === 'wet on wet' ? 'wet bed prepared for soft edge' : move === 'beside damp' ? 'damp sibling in same bin' : 'dry',
      baseBefore: move === 'wet on dry' ? 'dry' : 'damp',
      brush: { kind: 'wash brush kit', contact: 'side/belly', widthMm: fill.brushMm },
      resolution: { question: 'wash', minimumWashBodyCells: 4, mmPerCell: cellMm },
      layer: stage,
      load: { water: coatWater, pigment: 'premixed to s1 Lab (unflattened)' },
      ...(node.gradeMeta ? { graded: node.gradeMeta, centroidMm: node.centroidMm } : {}),
      edges: {
        ...(node.edges ?? {boundaries: [], hardCells: [], softCells: []}),
        cutStrokes: 0,
        policy: move,
        rampMm: node.boundaryRampMm,
        softBorderShare: node.softBorderShare,
      },
      outline: loops,
      strokes: fill.strokes,
      softEdges: [],
      widestBrushMm: fill.brushMm,
    };
    if (named) intent.forms = formCoverage(node.cells, named);
    if (node.tint) intent.formLight = true;
    if (nearLight) intent.moistureDecision = {locked:true, source:'reserve contact geometry'};
    sh._valuePlan = intent;
    instructions.push(Object.assign(intent, { area: nativeMask.nativeArea, plannedPigmentMass: strength * nativeMask.nativeArea }));
    polygons.push({
      stage, depth: node.depth, regionId: node.id, kind: 'wash', move,
      thing: what, colour: node.rgb, centroidMm: node.centroidMm,
      ...(node.gradeMeta ? { graded: node.gradeMeta } : {}),
      loops,
    });
    byStage[stage - 1]++;
    strokeCount += fill.strokes.length;

    const primaryHostItem = {
      nodeId: node.id,
      dampSiblingId: move === 'beside damp' && hasEmittedDampSibling ? node.dampSiblingId : null,
      softNeighborIds: node.softNeighbors,
      sh,
      charges: [],
      footCells,
      separation,
      stage,
      phase,
    };
    levelItems[coatDepth].push(primaryHostItem);
    const primaryHostIntentId = intentId;

    // --- Compile wet-in-wet CHARGES attached directly to primaryHostItem (same wet bin, no dry between!) ---
    if (node.charges.length) {
      const hostMaxBrush = fill.brushMm || smallestWashMm;
      const effectiveChargeKit = kitUnder(kit, hostMaxBrush);
      const innerHostFoot = erode(footMask, pw, ph, 1);
      for (let ci = 0; ci < node.charges.length; ci++) {
        const ch = node.charges[ci];
        let cx0 = pw, cy0 = ph, cx1 = -1, cy1 = -1, chArea = 0;
        for (let i = 0; i < ch.cells.length; i++) {
          const q = ch.cells[i];
          if (!innerHostFoot[q] || paperMask[q]) continue;
          const x = q % pw, y = (q / pw) | 0;
          if (x < cx0) cx0 = x; if (x > cx1) cx1 = x;
          if (y < cy0) cy0 = y; if (y > cy1) cy1 = y;
          chArea++;
        }
        if (chArea < 4 || cx1 < cx0) continue;

        const cbw = cx1 - cx0 + 1, cbh = cy1 - cy0 + 1;
        const cLocal = new Uint8Array(cbw * cbh);
        const validCells = [];
        for (let i = 0; i < ch.cells.length; i++) {
          const q = ch.cells[i];
          if (!innerHostFoot[q] || paperMask[q]) continue;
          cLocal[(((q / pw) | 0) - cy0) * cbw + (q % pw) - cx0] = 1;
          validCells.push(q);
        }
        const ccc = components(cLocal, cbw, cbh, 4);
        const cLoops = [];
        for (let cid = 1; cid <= ccc.count; cid++) {
          let lx0 = cbw, ly0 = cbh, lx1 = -1, ly1 = -1;
          for (let y = 0; y < cbh; y++) {
            const row = y * cbw;
            for (let x = 0; x < cbw; x++) if (ccc.labels[row + x] === cid) {
              if (x < lx0) lx0 = x; if (x > lx1) lx1 = x; if (y < ly0) ly0 = y; if (y > ly1) ly1 = y;
            }
          }
          if (lx1 >= 0) cLoops.push(...outlineLoops(ccc.labels, cid, { x0: lx0, y0: ly0, x1: lx1, y1: ly1 }, cbw, cbh, { cellMm: mmX, tolMm, xOff: cx0, yOff: cy0 }));
        }
        if (!cLoops.length) continue;

        const cUnder = underMixOf(validCells);
        const cUnderLab = filmLab(cUnder, pigments, paperCol, valueRef);
        const cDe = Math.hypot(cUnderLab[0] - ch.lab[0], cUnderLab[1] - ch.lab[1], cUnderLab[2] - ch.lab[2]);
        if (cDe === 0 || cUnderLab[0] <= ch.lab[0]) continue;

        let cMix;
        const cMixRgb = ch.rgb;
        try {
          cMix = fitWash(cMixRgb, cUnder, validCells);
        } catch (error) {
          throw new Error(`wash region ${node.id} charge: ${error.message}`, { cause: error });
        }
        const cStrength = cMix.reduce((a, v) => a + v, 0);
        if (!(cStrength > 0)) continue;

        const chargeLabel = allNodes.length + 1;
        const labels = visibleLabel.slice();
        for (const q of validCells) labels[q] = chargeLabel;
        const chargeEdges = measureWashBoundaries({
          ...boundaryInputs, labels, regionCells: validCells,
        }).get(chargeLabel);
        const cFill = planWash(cLoops, {
          edges: chargeEdges, barred: protectedLights, kit: effectiveChargeKit, water: knobs.softWater, graded: false, softBlend: true,
        });
        if (!cFill.strokes.length) continue;
        cFill.strokes = cFill.strokes.map(executableStroke);

        const {footMask:cFoot,footCells:cFootCells} = admit(cFill,protectedLights,cLoops,chargeEdges,knobs.softWater,effectiveChargeKit,{ preFitted: true });
        let cInHost = 0;
        for (const q of cFootCells) {
          if (footMask[q]) cInHost++;
        }
        // Require strict majority of charge footprint to lie inside its wet host wash
        if (!cFootCells.length || 2 * cInHost <= cFootCells.length) continue;

        const cNative = nativeBoundsFromCoarse(cFoot, pw, ph, w, h);
        if (!cNative) continue;

        for (let i = 0; i < cFootCells.length; i++) {
          const q = cFootCells[i];
          if (footMask[q]) coats[q]++;
          for (let j = 0; j < k; j++) laid[j][q] += cMix[j];
        }

        const cMixId = mixes.length;
        mixes.push({ mix: cMix.map(v => v / cStrength), strength: cStrength, stage });

        const cSh = passage(null, 1, cNative.box, cStrength, cNative.nativeArea, w);
        cSh.mix = [...cMix];
        cSh.graded = null;
        cSh._follow = true;
        cSh.firstWash = false;
        cSh._opening = 1;
        cSh.dryAfter = false;
        // Inform damp-swatch.mjs of the planned wet host film already under this charge (zero GPU readbacks!)
        cSh._dampCharge = { underShare: 1.0, underFilm: cUnder.reduce((a, v) => a + v, 0) };

        // A charge overlays its host. Measure only the perimeter actually admitted for this charge.
        const cIntent = {
          id: `${phase}/d${node.depth}/r${node.id}/charge${ci + 1}/m${cMixId}`,
          phase,
          colour: ch.rgb.map(Math.round),
          valueBand: stage,
          stage: ch.studyLayer ? 2 : stage,
          depth: node.depth,
          regionId: node.id,
          parentRegionId: node.id,
          dampParent: primaryHostIntentId,
          mixId: cMixId,
          thing: `r${node.id} ${ch.temp ? `${ch.temp} ` : ''}charge ${ci + 1} (dE ${ch.deFromBase})`,
          kind: 'charge',
          studyLayer: ch.studyLayer ?? 1,
          areaMm2: +(cFootCells.length * cellMm2).toFixed(1),
          regions: [node.id],
          crossesRegions: false,
          cool: ch.lab[2] < 0,
          shaped,
          subject,
          move: 'wet on wet',
          markEdge: { edge: 'soft' },
          paperBefore: 'still-wet host wash in same bin (wet-in-wet charge)',
          baseBefore: 'damp',
          brush: { kind: 'wash brush kit', contact: 'side/belly', widthMm: cFill.brushMm },
          resolution: { question: 'charge', minimumWashBodyCells: 4, mmPerCell: cellMm },
          layer: stage,
          load: { water: knobs.softWater, pigment: 'wet-in-wet charge into active wet host wash' },
          edges: { ...(chargeEdges ?? { boundaries: [], hardCells: [], softCells: [] }), policy: 'charge into wet host' },
          outline: cLoops,
          strokes: cFill.strokes,
          softEdges: [],
          widestBrushMm: cFill.brushMm,
          centroidMm: ch.centroidMm,
        };
        cSh._valuePlan = cIntent;
        if (named) cIntent.forms = formCoverage(validCells, named);
        instructions.push(cIntent);
        polygons.push({
          stage, depth: node.depth, regionId: node.id, kind: 'charge', move: 'wet on wet',
          thing: cIntent.thing, colour: ch.rgb, centroidMm: ch.centroidMm, loops: cLoops,
        });
        byStage[stage - 1]++;
        strokeCount += cFill.strokes.length;
        chargeCount++;
        primaryHostItem.charges.push({ sh: cSh });
      }
    }

    emittedNodeIds.add(node.id);
  }

  // --- Stage 6b: Slice 2 — deliberate glazes (structure & darks over dry first washes) ---
  const tGlaze0 = performance.now();
  let glazeRes = null;
  if (glazes) {
    const held = new Map();
    for (const nd of allNodes) for (const q of nd.edges?.hardCells ?? []) {
      const cell = coarseAt(q);
      if (!held.has(cell)) held.set(cell,new Set());
      held.get(cell).add(q);
    }
    glazeRes = planSlice2Glazes({
      studies, s1Idx,
      Ls, As, Bs,
      s1RampMm: s1Simp.rampMm,
      paperMask: keepLights,
      reading, knobs,
      guide, fineGrid: grids.at(-1), verifiedShadow, groundLight, hostIds, familyGlaze:Int32Array.from(visibleLabel,id => id && (allNodes[id-1].firstGlaze || allNodes[id-1].openingRgb || MONO) ? id : 0),
      familyNodes:allNodes,
      laid, coats,
      pigments, k, paperCol, valueRef,
      pw, ph, w, h, mmX, cellMm, areaScale: 1, tolMm, sheetWidthMm,
      washKitMm, subject, shaped,
      keepOutGrid, sepCells, coarseWorkspace,
      fitWash, kitForNode, admit, planWash, held,
      mixes, instructions, polygons, byStage,
      helpers: {
        toGrid, simplifyStudySync, smoothPlane3x3, statsOfCells,
        isChromaticClash, labToRgb, nativeBoundsFromCoarse, pruneBroadFillDabs,
        splitStrokesIntoLanes, scalePlaneToSheet,
      },
    });
    levelItems.push(...glazeRes.rounds);
    strokeCount += glazeRes.stats.glazeStrokes;
  }
  const details = planStudyTouches({ studies, nativeContacts, later: glazes ? later.filter(i => i > s1Idx) : [], opening: gS1,
    named, paperMask: keepLights, guide, structuralVectors, lineMedium: reading.lineMedium, openingStudy: s1Study, accents: glazes ? observed.accents : [], reread, valueRef, paperCol, pigments, pw, ph, w, h, mmX, sepCells, coarseWorkspace,
    nativeBoundsFromCoarse, fitWash, underMixOf, laid, mixes, instructions, polygons, byStage, levelItems });
  strokeCount += details.strokes;
  const glazeSec = (performance.now() - tGlaze0) / 1000;
  s1Simp.rampMm = null;

  // --- Stage 7: Count coats actually booked on the sheet ---

  let maxCoats = 0, coatSum = 0;
  const coatHist = [];
  for (let q = 0; q < pn; q++) {
    const c = coats[q];
    if (c > maxCoats) maxCoats = c;
    coatSum += c;
    coatHist[c] = (coatHist[c] ?? 0) + 1;
  }

  // --- Stage 8: Pack each depth level into disjoint wet-join GPU bin layers ---
  const VALUE = [0, 1, 1, 3, 5];
  const layers = [];
  // Disjoint passages can share a label plane across drying rounds. Each
  // passage keeps a distinct ID and its own box for the lazy native mask.
  const planes = [];
  for (let depth = 0; depth < levelItems.length; depth++) {
    const items = levelItems[depth];
    if (!items.length) continue;
    const bins = packWetJoinBins(items, pw, ph, sepCells);
    for (const bin of bins) {
      // Overlapping contacts occupy separate planes, including a charge on its host.
      const bindMask = sh => {
        const intent = sh._valuePlan;
        const cells = nativeContacts.get(intent.strokes);
        if (!cells?.length) throw new Error(`wash has no native brush contact: ${intent.id}`);
        let plane = planes.find(pl => pl.nextId < 65535 && cells.every(q => !pl.ids[q]));
        if (!plane) {
          plane = { ids: new Uint16Array(n), nextId: 0 };
          planes.push(plane);
        }
        const slot = ++plane.nextId;
        const box = { x0: w, x1: -1, y0: h, y1: -1 };
        for (const q of cells) {
          const x = q % w, y = Math.floor(q / w);
          box.x0 = Math.min(box.x0, x); box.x1 = Math.max(box.x1, x);
          box.y0 = Math.min(box.y0, y); box.y1 = Math.max(box.y1, y);
          plane.ids[q] = slot;
        }
        sh.ids = plane.ids;
        sh.id = slot;
        sh.box = box;
        sh.area = intent.area = cells.length;
        intent.areaMm2 = cells.length * cellMm * cellMm;
        intent.plannedPigmentMass = sh.amount * cells.length;
        // An intended outline can extend beyond the brush contact on any side.
        let x0 = w, x1 = -1, y0 = h, y1 = -1;
        for (const loop of intent.outline) for (const [x,y] of loop.points) {
          x0 = Math.min(x0,Math.floor(x/cellMm)); x1 = Math.max(x1,Math.ceil(x/cellMm));
          y0 = Math.min(y0,Math.floor(y/cellMm)); y1 = Math.max(y1,Math.ceil(y/cellMm));
        }
        x0 = Math.max(0,x0); x1 = Math.min(w-1,x1);
        y0 = Math.max(0,y0); y1 = Math.min(h-1,y1);
        const bw = x1-x0+1, bh = y1-y0+1;
        const local = intent.outline.map(loop => ({ points:loop.points.map(([x,y]) => [x-x0*cellMm,y-y0*cellMm]) }));
        const wanted = loopsMask(local,bw,bh,cellMm);
        const missing = [];
        let intended = 0;
        for (let i = 0; i < wanted.length; i++) if (wanted[i]) {
          intended++;
          const q = (y0+Math.floor(i/bw))*w + x0 + i%bw;
          if (plane.ids[q] !== slot) missing.push(q);
        }
        intent.unresolvedCells = missing;
        intent.unresolvedAreaMm2 = missing.length * cellMm * cellMm;
        intent.uncoveredShare = intended ? missing.length / intended : 0;
      };
      // Emit each wash followed immediately by its wet-in-wet charges in the same wet bin!
      const list = [];
      for (const it of bin.items) {
        bindMask(it.sh);
        list.push(it.sh);
        for (const cEntry of it.charges) {
          bindMask(cEntry.sh);
          list.push(cEntry.sh);
        }
      }
      const stage = bin.items[0].stage;
      const area = list.reduce((a, s) => a + s.area, 0);
      const mixAvg = new Array(k).fill(0);
      for (const s of list) s.mix.forEach((v, j) => { mixAvg[j] += v * s.area / Math.max(1, area); });
      const tot = mixAvg.reduce((a, v) => a + v, 0) || 1;
      layers.push({
        value: VALUE[stage],
        pigment: mixAvg.indexOf(Math.max(...mixAvg)),
        mixIndex: layers.length, // unique per bin so paint.mjs settles & dries completely between bins
        mixId: list[0]._valuePlan.mixId,
        shapes: list,
        mix: mixAvg.map(v => v / tot),
        amount: list.reduce((a, s) => a + s.amount * s.area, 0) / Math.max(1, area),
        area,
        _keepWet: true, // soft joins + charges stay wet inside one bin; disjoint washes sit >= 6mm apart
        _order: { phase: depth === 0 ? 'ground' : depth >= 4 ? 'dark' : 'mid', region: 0, shoot: true },
        _valuePhase: list[0]._valuePlan.phase,
      });
    }
  }
  if (named) for (const layer of layers) for (const sh of layer.shapes) {
    const vp = sh._valuePlan;
    if (vp.forms) continue;
    const coverage = [];
    for (let y=sh.box.y0; y<=sh.box.y1; y++) for (let x=sh.box.x0; x<=sh.box.x1; x++) {
      if (sh.ids[y*w+x] === sh.id) coverage.push(Math.floor((y+0.5)*ph/h)*pw + Math.floor((x+0.5)*pw/w));
    }
    vp.forms = formCoverage(coverage, named);
  }
  const compileSec = (performance.now() - tCompile0) / 1000;
  peakRssMb = Math.max(peakRssMb, assertMemoryCeiling('compile'));

  // Build studyShapes & reserve outputs matching paint-plate.mjs / studyReserve / target-independence.test.mjs
  const paperCellsCount = paperMask.reduce((a, v) => a + v, 0);
  const shapesOut = [
    { colour: paperCol, formId: 0, cells: paperCellsCount, paper: true, light: true, parent: -1 },
    ...allNodes.map(node => ({
      colour: node.rgb,
      cells: node.ownCells.length,
      formId: formOfCells(node.ownCells, named),
      loops: node.loops ?? [],
      paper: false,
      light: false,
      parent: node.parent ? node.parent.id : -1,
      depth: node.depth,
      edge: node.edge,
      rampMm: node.boundaryRampMm,
      graded: Boolean(node.gradedPlane),
      charges: node.charges.length,
    })),
  ];

  // Upsample bare-paper reserve cleanly to sheet grid (w x h)
  const sheetLabels = new Int32Array(n);
  for (let y = 0; y < h; y++) {
    const py = Math.min(ph - 1, Math.floor((y + 0.5) * ph / h));
    const pRow = py * pw, sRow = y * w;
    for (let x = 0; x < w; x++) {
      const px = Math.min(pw - 1, Math.floor((x + 0.5) * pw / w));
      const pq = pRow + px;
      sheetLabels[sRow + x] = visibleLabel[pq] + 1;
    }
  }

  const lc = components(protectedCells, w, h);
  const lightShapes = Array.from({ length: lc.count }, (_, j) => ({
    id: j + 1,
    category: 'bare paper',
    reason: reserveBasis,
    toneAt: 'retain paper',
    cells: 0,
  }));
  for (const id of lc.labels) if (id) lightShapes[id - 1].cells++;

  const reserve = reading.reserve;
  const paintedCells = coats.reduce((a, v) => a + (v > 0 ? 1 : 0), 0);
  const totalSec = (performance.now() - tStart) / 1000;

  const summary = {
    source: 'study',
    reader: 'coarse-regions',
    slice: glazes ? 2 : 1,
    phaseName: glazes ? 'wash-and-glaze' : 'wash-phase-only',
    flat: false,
    files: studies.map(st => st.file ?? null),
    washStudy: s1Study.file ?? null,
    studiesUsed: [
      {
        file: s1Study.file ?? null,
        role: 'wash phase (s1)',
        simplifier: s1Simp.source,
        simplifiedRegions: s1Simp.regions.length,
      },
      ...(glazeRes?.studiesUsed ?? []),
    ],
    reading,
    shapes: shapesOut.length,
    clusters: clusterRead?.clusters ?? s1Simp.regions.length,
    charges: chargeCount,
    consolidatedGlazes:glazeRes?.stats.consolidated ?? 0,
    ...(named ? {namedForms:{provenance:thingMasks.provenance ?? null, forms:named.forms.map(({id,name,kind,cells}) => ({id,name,kind,share:cells/pn}))}} : {}),
    wedgeFills: 0,
    formBases: baseNodes.filter(nd => nd.base).length, wetGuardDowngrades,
    paperShapes: paperCellsCount ? 1 : 0,
    nested: embedded.length,
    opticalLimits, reserveClips,
    illumGlazes: glazeRes?.stats.illumGlazes ?? 0,
    touchLog: details.touchLog,
    markAudit: details.markAudit,
    formLights: { nearWhite: lc.count, tinted: baseNodes.filter(n => n.tint).length, total: lc.count + baseNodes.filter(n => n.tint).length },
    layersOfStudy: [
      ...studies.slice(0, s1Idx).map(st => ({ study: st.file ?? null, shapes: 0, washes: 0 })),
      { study: s1Study.file ?? null, shapes: baseNodes.length },
      ...details.layersOfStudy,
    ],
    ...(drawnGround ? { openingLineCoverage: drawnGround.coverage } : {}),
    unreachableMixes: Object.entries(opticalLimits).map(([reason, count]) => ({ reason, count })),
    planGrid: { pw, ph, cellMm: +mmX.toFixed(3) },
    hierarchy: {
      total: allNodes.length,
      level0: orderedRoots.length,
      level1: embedded.filter(nd => nd.depth === 1).length,
      level2: glazeRes?.stats.glazes ?? 0,
      gradedWashes: gradedCount,
      wetCharges: chargeCount,
      softJoins: softJoinCount,
      wetBeds: wetBedCount,
      hardWashes: hardCount,
      skippedSatisfied,
    },
    ...(glazeRes ? { glazeStats: glazeRes.stats } : {}),
    coatStats: {
      maxCoats,
      meanCoats: +(coatSum / pn).toFixed(3),
      histogram: coatHist,
    },
    stages: layers.length,
    washesByStage: byStage,
    mixes: mixes.length,
    washes: instructions.length,
    bins: layers.length,
    plannedStrokes: strokeCount,
    reserve,
    reservedShare: reserve.share,
    whitesWashedMm2: washedCells && pw !== w ? cellMm**2 * stackWhites({
      opening:s1Study.rgb, richer:later.map(i => studies[i].rgb), pw:w, ph:h, valueRef, paperRGB:paperCol,
      share:read.whites ?? 0.7, smallLightCells:washBellyMm2/cellMm**2,
    }).washedCells : washedCells*cellMm2,
    paintedShare: +(paintedCells / pn).toFixed(4),
    drawn,
    ...(guide ? {
      structuralGuide: {
        sha: structuralVectorsSha,
        strokes: structuralVectors?.strokes?.length ?? 0,
        tightenedBoundaries,
        narrowCorridors,
        alignedMarks: details.alignedMarks,
      },
    } : {}),
  };

  const profile = {
    timings: {
      simplifySec: +simplifySec.toFixed(3),
      hierarchySec: +hierarchySec.toFixed(3),
      glazeSec: +glazeSec.toFixed(3),
      compileSec: +compileSec.toFixed(3),
      totalSec: +totalSec.toFixed(3),
    },
    peakRssMb: +peakRssMb.toFixed(1),
  };

  console.log(
    `coarse-plan (slice ${summary.slice}, ${s1Study.file ?? 's1'}): ${s1Simp.regions.length} simplified -> ${allNodes.length} washes ` +
    `(L0=${orderedRoots.length}, L1=${embedded.filter(nd => nd.depth === 1).length}; graded=${gradedCount}, charges=${chargeCount}, ` +
    `beside-damp=${softJoinCount}, wet-bed=${wetBedCount}, wet-on-dry=${hardCount})` +
    (glazeRes ? ` + ${glazeRes.stats.glazes} glazes (mid=${glazeRes.stats.midGlazes}, dark=${glazeRes.stats.darkGlazes}, soft=${glazeRes.stats.softGlazes}, firm=${glazeRes.stats.firmGlazes}, graded=${glazeRes.stats.gradedGlazes}, ${glazeRes.stats.glazeStrokes} strokes)` : '') +
    ` -> ${instructions.length} passages in ${layers.length} bins, ${strokeCount} strokes; ` +
    `maxCoats=${maxCoats}, meanCoats=${summary.coatStats.meanCoats}, ` +
    `time=${profile.timings.totalSec}s, rss=${profile.peakRssMb}MB`
  );

  const regions = {
    source: 'coarse s1 wash plan (reading + graded + charges + soft joins)',
    labels: sheetLabels,
    regions: shapesOut.map((s, i) => ({
      id: i + 1,
      colour: s.colour,
      paper: s.paper,
      parent: s.parent >= 0 ? s.parent + 1 : null,
      share: +(s.cells / pn).toFixed(4),
    })),
  };

  const studyShapes = {
    pw, ph, cellMm: mmX,
    label: visibleLabel,
    shapes: shapesOut,
    named: named ? { ids:named.ids, forms:named.forms.map(({id,name,kind}) => ({id,name,kind})) } : null,
  };

  return {
    opticsReport: null,
    paper: null,
    style: null,
    layers,
    instructions,
    protectedCells,
    value: inkValue ?? { values: density ?? new Float32Array(n) },
    regions,
    omittedDemand: 0,
    lightShapes,
    summary,
    profile,
    mixes,
    polygons,
    studyShapes,
    geometry: 'Slice 1 wash plan from s1 + painting reading: reserved whites, broad graded washes, wet-in-wet charges, soft beside-damp joins, crisp wet-on-dry edges, premixed darks.',
  };
}
