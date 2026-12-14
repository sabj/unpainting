#!/usr/bin/env node
// Measure each benchmark subject's registered source detail scale in physical sheet millimetres.
// Outputs whole-picture scalars only (enlargement, sourcePxPerSheetMm, mark-scale DoG spectrum on CIELAB L*,
// finest significant mark width, feature density per cm2, and source resolution/blur checks) to
// bench/detail-scales.json, with each source pinned by sha256. No per-region spatial map is written here.
//
// Usage:
//   node prepare/detail-scale.mjs                      write bench/detail-scales.json for all bench/run-sets.json subjects
//   node prepare/detail-scale.mjs --check              exit 1 if bench/detail-scales.json is stale or sha256-mismatched
//   node prepare/detail-scale.mjs --out FILE           write to FILE instead of bench/detail-scales.json
//   node prepare/detail-scale.mjs --subject ID         measure a single subject and print JSON
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { loadRegistry, resolveSubject } from '../harness/subjects.mjs';
import { realSizeOf } from '../harness/real-size.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_RUN_SETS = path.join(ROOT, 'bench', 'run-sets.json');
const DEFAULT_OUT = path.join(ROOT, 'bench', 'detail-scales.json');

/** Mark widths measured on the sheet, in millimetres (1-octave DoG bands). */
export const SCALES_MM = Object.freeze([0.25, 0.5, 1, 2, 4, 8, 16]);
/** Standard deviation (mm) of the lower Gaussian for a 1-octave DoG peaking at mark width s mm: s / (2 * sqrt(2)). */
const DOG_SIGMA_FACTOR = 1 / (2 * Math.SQRT2);
/** Local p95 |DoG| (L* units) floor below which a band is treated as flat / sub-visible noise. */
export const SIGNIFICANT_P95_L = 1.5;
/** Excess p95 above uniform Gaussian grain (p95 - 2.9 * p50, L* units) required for low-contrast fine bands. */
export const SIGNIFICANT_EXCESS_P95_L = 0.6;
/** Cumulative fine-to-coarse energy share threshold defining finestMarkMm. */
export const FINEST_ENERGY_SHARE = 0.10;
/** Perceptual CIELAB step (Delta E) counting one distinct value/hue change for feature density. */
export const FEATURE_DELTA_E = 8.0;
/** Physical sampling grid step (mm) for resolution-invariant feature-density counting. */
const FEATURE_STEP_MM = 0.5;
/** Pre-smooth sigma (mm) before feature-density counting to suppress sub-pixel scan/JPEG grain. */
const FEATURE_SMOOTH_MM = 0.35;
/** Tile size (mm) for local feature-density averaging so localized dense areas are not diluted quadratically. */
const FEATURE_TILE_MM = 8;

const TO_LINEAR_U8 = Float64Array.from({ length: 256 }, (_, v) => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});
const LAB_EPS = 216 / 24389;
const LAB_K = 24389 / 27;
const labF = t => (t > LAB_EPS ? Math.cbrt(t) : (LAB_K * t + 16) / 116);
const D65_X = 0.95047, D65_Y = 1.0, D65_Z = 1.08883;

const round = (v, digits = 4) => (v == null || !Number.isFinite(v) ? null : +v.toFixed(digits));

/** Abramowitz & Stegun 7.1.26 error function approximation (max error < 1.5e-7). */
function erf(x) {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t) * Math.exp(-ax * ax);
  return sign * y;
}

/** Pixel-integrated 1D Gaussian kernel so small sigma (< 1 px) stays physically accurate across resolutions. */
export function gaussianKernel(sigmaPx) {
  if (!(sigmaPx > 0.05)) return Float32Array.from([1]);
  const r = Math.max(1, Math.ceil(3.5 * sigmaPx));
  const k = new Float32Array(2 * r + 1);
  const inv = 1 / (Math.SQRT2 * sigmaPx);
  let sum = 0;
  for (let i = -r; i <= r; i++) {
    const w = 0.5 * (erf((i + 0.5) * inv) - erf((i - 0.5) * inv));
    k[i + r] = w;
    sum += w;
  }
  for (let i = 0; i < k.length; i++) k[i] /= sum;
  return k;
}

/** Separable 2D Gaussian blur on a Float32Array plane with clamped borders. */
export function gaussianBlur(plane, w, h, sigmaPx) {
  if (!(sigmaPx > 0.05)) return Float32Array.from(plane);
  const k = gaussianKernel(sigmaPx);
  const r = (k.length - 1) >> 1;
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let i = -r; i <= r; i++) {
        const xi = x + i < 0 ? 0 : x + i >= w ? w - 1 : x + i;
        s += k[i + r] * plane[row + xi];
      }
      tmp[row + x] = s;
    }
  }
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let i = -r; i <= r; i++) {
        const yi = y + i < 0 ? 0 : y + i >= h ? h - 1 : y + i;
        s += k[i + r] * tmp[yi * w + x];
      }
      out[row + x] = s;
    }
  }
  return out;
}

/** Point-decimate a band-limited plane by 2x (aliasing < 0.005% when current sigma >= 2 px). */
function decimate2x(plane, w, h) {
  const nw = Math.floor(w / 2), nh = Math.floor(h / 2);
  const out = new Float32Array(nw * nh);
  for (let y = 0; y < nh; y++) {
    const srcRow = (y * 2) * w;
    const dstRow = y * nw;
    for (let x = 0; x < nw; x++) out[dstRow + x] = plane[srcRow + x * 2];
  }
  return { data: out, w: nw, h: nh };
}

/** Convert interleaved sRGB bytes (3 channels) to D65 CIELAB planes { L, a, b }. */
export function rgbToLabPlanes(rgb, w, h) {
  const n = w * h;
  const L = new Float32Array(n), a = new Float32Array(n), b = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const idx = i * 3;
    const r = TO_LINEAR_U8[rgb[idx]];
    const g = TO_LINEAR_U8[rgb[idx + 1]];
    const bl = TO_LINEAR_U8[rgb[idx + 2]];
    const fx = labF((0.4124564 * r + 0.3575761 * g + 0.1804375 * bl) / D65_X);
    const fy = labF((0.2126729 * r + 0.7151522 * g + 0.0721750 * bl) / D65_Y);
    const fz = labF((0.0193339 * r + 0.1191920 * g + 0.9503041 * bl) / D65_Z);
    L[i] = 116 * fy - 16;
    a[i] = 500 * (fx - fy);
    b[i] = 200 * (fy - fz);
  }
  return { L, a, b };
}

/** Fast approximate 95th percentile of |values| via 2048-bin histogram on [0, 100] L* range. */
function absQuantileL(arr, q = 0.95) {
  const bins = 2048, maxVal = 100;
  const hist = new Uint32Array(bins);
  const scale = (bins - 1) / maxVal;
  for (let i = 0; i < arr.length; i++) {
    const v = Math.abs(arr[i]);
    const b = v >= maxVal ? bins - 1 : Math.floor(v * scale);
    hist[b]++;
  }
  const target = arr.length * q;
  let acc = 0;
  for (let b = 0; b < bins; b++) {
    acc += hist[b];
    if (acc >= target) return (b + 0.5) / scale;
  }
  return maxVal;
}

/**
 * Compute finest significant mark width (mm) from a scale spectrum: the smallest scale where cumulative
 * fine-to-coarse energy share over significant bands reaches FINEST_ENERGY_SHARE, log2-interpolated
 * between adjacent octave bands. A band is significant if p95 >= SIGNIFICANT_P95_L and either it carries
 * localized mark contrast above uniform Gaussian paper grain (p95 - 2.9 * p50 >= SIGNIFICANT_EXCESS_P95_L)
 * or strong dense contrast (p95 >= 5.0 L*). Returns null if no band is significant.
 */
export function finestMarkFromSpectrum(scales, energies, p95s, p50s = null) {
  let total = 0;
  const sig = scales.map((_, i) => {
    if (p95s[i] < SIGNIFICANT_P95_L) return false;
    if (!p50s) return true;
    const excess = Math.max(0, p95s[i] - 2.9 * p50s[i]);
    return excess >= SIGNIFICANT_EXCESS_P95_L || p95s[i] >= 5.0;
  });
  for (let i = 0; i < scales.length; i++) if (sig[i]) total += energies[i];
  if (!(total > 0)) return null;
  let cum = 0;
  let prevSigIdx = -1;
  for (let i = 0; i < scales.length; i++) {
    if (!sig[i]) continue;
    const prevCum = cum;
    cum += energies[i] / total;
    if (cum >= FINEST_ENERGY_SHARE) {
      if (prevSigIdx < 0 || prevCum === 0) return scales[i];
      const frac = (FINEST_ENERGY_SHARE - prevCum) / Math.max(1e-12, cum - prevCum);
      const logPrev = Math.log2(scales[prevSigIdx]);
      const logCur = Math.log2(scales[i]);
      return 2 ** (logPrev + frac * (logCur - logPrev));
    }
    prevSigIdx = i;
  }
  return scales[scales.length - 1];
}

/**
 * Measure whole-image DoG mark-scale spectrum on CIELAB L* in physical sheet millimetres.
 * Accepts an optional `onBand(scaleIndex, diff, bw, bh, scaleMm)` callback for evaluation-only callers.
 */
export function measureSpectrumFromL(L, w, h, widthMm, { scales = SCALES_MM, onBand = null } = {}) {
  if (!(w > 0 && h > 0 && widthMm > 0)) throw new Error(`measureSpectrumFromL: need positive w, h, widthMm, got ${w}x${h}, ${widthMm}`);
  const sigmasMm = [...scales, scales[scales.length - 1] * 2].map(s => s * DOG_SIGMA_FACTOR);
  let cur = L;
  let curW = w, curH = h;
  let curPxPerMm = w / widthMm;
  let curSigmaMm = 0;
  let prev = null;

  const energies = new Float64Array(scales.length);
  const rmsVals = new Float64Array(scales.length);
  const p50Vals = new Float64Array(scales.length);
  const p95Vals = new Float64Array(scales.length);

  for (let k = 0; k < sigmasMm.length; k++) {
    const targetSigmaMm = sigmasMm[k];
    const deltaSigmaMm = Math.sqrt(Math.max(0, targetSigmaMm * targetSigmaMm - curSigmaMm * curSigmaMm));
    const stepSigmaPx = deltaSigmaMm * curPxPerMm;
    const blurred = gaussianBlur(cur, curW, curH, stepSigmaPx);
    cur = blurred;
    curSigmaMm = targetSigmaMm;

    if (k > 0) {
      const idx = k - 1;
      const n = curW * curH;
      const diff = new Float32Array(n);
      let sumSq = 0;
      for (let i = 0; i < n; i++) {
        const d = prev[i] - cur[i];
        diff[i] = d;
        sumSq += d * d;
      }
      const energy = sumSq / n;
      energies[idx] = energy;
      rmsVals[idx] = Math.sqrt(energy);
      p50Vals[idx] = absQuantileL(diff, 0.50);
      p95Vals[idx] = absQuantileL(diff, 0.95);
      if (onBand) onBand(idx, diff, curW, curH, scales[idx]);
    }
    prev = cur;

    if (k < sigmasMm.length - 1 && curSigmaMm * curPxPerMm >= 2.0 && curW >= 64 && curH >= 64) {
      const dec = decimate2x(cur, curW, curH);
      cur = dec.data;
      prev = cur;
      curW = dec.w;
      curH = dec.h;
      curPxPerMm /= 2;
    }
  }

  let totalEnergy = 0;
  for (let i = 0; i < scales.length; i++) totalEnergy += energies[i];
  const share = {}, rms = {}, energy = {}, p50 = {}, p95 = {}, excessP95 = {};
  for (let i = 0; i < scales.length; i++) {
    const key = String(scales[i]);
    share[key] = round(totalEnergy > 0 ? energies[i] / totalEnergy : 0, 4);
    rms[key] = round(rmsVals[i], 3);
    energy[key] = round(energies[i], 3);
    p50[key] = round(p50Vals[i], 2);
    p95[key] = round(p95Vals[i], 2);
    excessP95[key] = round(Math.max(0, p95Vals[i] - 2.9 * p50Vals[i]), 2);
  }
  const finestMarkMm = finestMarkFromSpectrum(scales, energies, p95Vals, p50Vals);
  return {
    scalesMm: [...scales],
    share,
    rms,
    energy,
    p50,
    p95,
    excessP95,
    totalEnergy: round(totalEnergy, 3),
    finestMarkMm: round(finestMarkMm, 2),
  };
}

/**
 * Resample a Float32Array plane by bilinear interpolation onto a physical grid of size gw x gh.
 */
function resampleBilinear(plane, w, h, gw, gh) {
  const out = new Float32Array(gw * gh);
  const sx = w / gw, sy = h / gh;
  for (let y = 0; y < gh; y++) {
    const fy = Math.min(h - 1, Math.max(0, (y + 0.5) * sy - 0.5));
    const y0 = Math.floor(fy), y1 = Math.min(h - 1, y0 + 1), wy = fy - y0;
    const row0 = y0 * w, row1 = y1 * w, dst = y * gw;
    for (let x = 0; x < gw; x++) {
      const fx = Math.min(w - 1, Math.max(0, (x + 0.5) * sx - 0.5));
      const x0 = Math.floor(fx), x1 = Math.min(w - 1, x0 + 1), wx = fx - x0;
      const top = plane[row0 + x0] * (1 - wx) + plane[row0 + x1] * wx;
      const bot = plane[row1 + x0] * (1 - wx) + plane[row1 + x1] * wx;
      out[dst + x] = top * (1 - wy) + bot * wy;
    }
  }
  return out;
}

/**
 * Measure perceptual value/hue feature density (distinct Delta E >= FEATURE_DELTA_E transitions per cm2).
 * Pre-smooths at FEATURE_SMOOTH_MM, resamples to a fixed physical grid (FEATURE_STEP_MM), and computes
 * tile-averaged (nx^2 + ny^2) / 2 over FEATURE_TILE_MM tiles (exact units: features / cm2).
 */
export function measureFeatureDensityFromLab(lab, w, h, widthMm, { stepMm = FEATURE_STEP_MM, smoothMm = FEATURE_SMOOTH_MM, deltaE = FEATURE_DELTA_E, tileMm = FEATURE_TILE_MM } = {}) {
  const heightMm = widthMm * h / w;
  const pxPerMm = w / widthMm;
  const sigmaPx = smoothMm * pxPerMm;
  const Ls = gaussianBlur(lab.L, w, h, sigmaPx);
  const as = gaussianBlur(lab.a, w, h, sigmaPx);
  const bs = gaussianBlur(lab.b, w, h, sigmaPx);

  const gw = Math.max(2, Math.round(widthMm / stepMm));
  const gh = Math.max(2, Math.round(heightMm / stepMm));
  const gL = resampleBilinear(Ls, w, h, gw, gh);
  const ga = resampleBilinear(as, w, h, gw, gh);
  const gb = resampleBilinear(bs, w, h, gw, gh);

  const actualStepXCm = (widthMm / gw) / 10;
  const actualStepYCm = (heightMm / gh) / 10;
  const threshSq = deltaE * deltaE;

  // Compute 1D perceptual step gradients along X and Y on the physical 0.5 mm grid.
  // Counting local maxima of step gradient with span jump >= deltaE counts each distinct
  // value/hue transition exactly once regardless of edge contrast or source pixel resolution.
  const gx = new Float32Array(gw * gh);
  const gy = new Float32Array(gw * gh);
  for (let y = 0; y < gh; y++) {
    const base = y * gw;
    for (let x = 0; x < gw - 1; x++) {
      const i = base + x;
      const dL = gL[i + 1] - gL[i], da = ga[i + 1] - ga[i], db = gb[i + 1] - gb[i];
      gx[i] = Math.hypot(dL, da, db);
    }
  }
  for (let y = 0; y < gh - 1; y++) {
    const base = y * gw, next = base + gw;
    for (let x = 0; x < gw; x++) {
      const dL = gL[next + x] - gL[base + x], da = ga[next + x] - ga[base + x], db = gb[next + x] - gb[base + x];
      gy[base + x] = Math.hypot(dL, da, db);
    }
  }

  const cols = Math.max(1, Math.ceil(widthMm / tileMm));
  const rows = Math.max(1, Math.ceil(heightMm / tileMm));
  const tileDensities = new Float64Array(cols * rows);

  let sumDensity = 0;
  let activeTiles = 0;
  let sumActiveDensity = 0;

  for (let tr = 0; tr < rows; tr++) {
    const y0 = Math.floor(tr * gh / rows);
    const y1 = Math.min(gh, Math.floor((tr + 1) * gh / rows));
    const tileRows = Math.max(1, y1 - y0);
    for (let tc = 0; tc < cols; tc++) {
      const x0 = Math.floor(tc * gw / cols);
      const x1 = Math.min(gw, Math.floor((tc + 1) * gw / cols));
      const tileCols = Math.max(1, x1 - x0);

      let cx = 0;
      if (tileCols >= 2) {
        const xe = Math.min(gw - 1, x1);
        for (let y = y0; y < y1; y++) {
          const base = y * gw;
          for (let x = x0; x < xe; x++) {
            const g = gx[base + x];
            if (g <= 0) continue;
            const prevG = x > 0 ? gx[base + x - 1] : 0;
            const nextG = x + 1 < gw - 1 ? gx[base + x + 1] : 0;
            if (g >= prevG && g > nextG) {
              const xl = Math.max(0, x - 1), xr = Math.min(gw - 1, x + 2);
              const dL = gL[base + xr] - gL[base + xl], da = ga[base + xr] - ga[base + xl], db = gb[base + xr] - gb[base + xl];
              if (dL * dL + da * da + db * db >= threshSq) cx++;
            }
          }
        }
      }
      let cy = 0;
      if (tileRows >= 2) {
        const ye = Math.min(gh - 1, y1);
        for (let x = x0; x < x1; x++) {
          for (let y = y0; y < ye; y++) {
            const g = gy[y * gw + x];
            if (g <= 0) continue;
            const prevG = y > 0 ? gy[(y - 1) * gw + x] : 0;
            const nextG = y + 1 < gh - 1 ? gy[(y + 1) * gw + x] : 0;
            if (g >= prevG && g > nextG) {
              const yt = Math.max(0, y - 1), yb = Math.min(gh - 1, y + 2);
              const dL = gL[yb * gw + x] - gL[yt * gw + x], da = ga[yb * gw + x] - ga[yt * gw + x], db = gb[yb * gw + x] - gb[yt * gw + x];
              if (dL * dL + da * da + db * db >= threshSq) cy++;
            }
          }
        }
      }

      const lenXCm = tileRows * Math.max(1, Math.min(gw - 1, x1) - x0) * actualStepXCm;
      const lenYCm = tileCols * Math.max(1, Math.min(gh - 1, y1) - y0) * actualStepYCm;
      const nx = lenXCm > 0 ? cx / lenXCm : 0;
      const ny = lenYCm > 0 ? cy / lenYCm : 0;
      const dens = 0.5 * (nx * nx + ny * ny);
      tileDensities[tr * cols + tc] = dens;
      sumDensity += dens;
      if (dens > 0) {
        activeTiles++;
        sumActiveDensity += dens;
      }
    }
  }

  return {
    densityPerCm2: round(sumDensity / (cols * rows), 2),
    activeDensityPerCm2: round(activeTiles > 0 ? sumActiveDensity / activeTiles : 0, 2),
    activeTileShare: round(activeTiles / (cols * rows), 3),
    tileGrid: { cellMm: tileMm, cols, rows, densities: tileDensities },
  };
}

/** Load an image file as raw 3-channel sRGB bytes flattened onto white. */
export async function loadImageRgb(filePath) {
  const { data, info } = await sharp(filePath)
    .flatten({ background: '#ffffff' })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { rgb: data, width: info.width, height: info.height };
}

/**
 * Measure whole-image detail spectrum and feature density for any RGB buffer + physical sheet width (mm).
 * Whole-picture scalars only (no spatial map returned unless callers explicitly request `includeTileGrid`).
 */
export function measureDetailFromRgb(rgb, width, height, widthMm, { scales = SCALES_MM, onBand = null, includeTileGrid = false } = {}) {
  const lab = rgbToLabPlanes(rgb, width, height);
  const spectrum = measureSpectrumFromL(lab.L, width, height, widthMm, { scales, onBand });
  const feat = measureFeatureDensityFromLab(lab, width, height, widthMm);
  const out = {
    px: [width, height],
    pxPerSheetMm: round(width / widthMm, 3),
    nyquistMm: round(2 * widthMm / width, 3),
    spectrum,
    finestMarkMm: spectrum.finestMarkMm,
    featureDensityPerCm2: feat.densityPerCm2,
    activeFeatureDensityPerCm2: feat.activeDensityPerCm2,
    activeTileShare: feat.activeTileShare,
  };
  if (includeTileGrid) out.tileGrid = feat.tileGrid;
  return out;
}

/** Measure whole-image detail directly from an image path and physical sheet width (mm). */
export async function measureDetailFromFile(filePath, widthMm, opts = {}) {
  const { rgb, width, height } = await loadImageRgb(filePath);
  return measureDetailFromRgb(rgb, width, height, widthMm, opts);
}

/** Compute enlargement record from sheet width (mm) and realSizeOf() output. */
export function enlargementOf(sheetWidthMm, realSize) {
  if (!realSize) {
    return { factor: null, realWidthMm: null, realHeightMm: null, kind: 'none', nominal: false, part: false, sheet: false };
  }
  const realWidthMm = +(realSize.widthCm * 10).toFixed(1);
  const realHeightMm = +(realSize.heightCm * 10).toFixed(1);
  const kind = realSize.nominal ? 'nominal' : realSize.part ? 'part' : realSize.sheet ? 'sheet' : 'measured';
  return {
    factor: round(sheetWidthMm / realWidthMm, 3),
    realWidthMm,
    realHeightMm,
    kind,
    nominal: realSize.nominal === true,
    part: realSize.part === true,
    sheet: realSize.sheet === true,
  };
}

/**
 * Assess whether a registered source has adequate physical resolution and crispness at sheet scale.
 * Flags upscaled sources (< 1 source px per 0.26 mm cell) and soft/blurred high-res sources.
 */
export function assessSourceQuality(measurement, sheet) {
  const pxPerCell = measurement.px[0] / sheet.cells;
  const rms025 = measurement.spectrum.rms['0.25'] ?? 0;
  const rms05 = measurement.spectrum.rms['0.5'] ?? 0;
  const rms1 = measurement.spectrum.rms['1'] ?? 0;
  const fineShareLe1 = (measurement.spectrum.share['0.25'] ?? 0) + (measurement.spectrum.share['0.5'] ?? 0) + (measurement.spectrum.share['1'] ?? 0);
  const flags = [];
  if (pxPerCell < 0.99) flags.push('upscaled-below-sheet-cell');
  if (measurement.nyquistMm > 0.55) flags.push('coarse-source-pixels');
  if (rms1 > 0 && rms05 / rms1 < 0.35 && pxPerCell >= 1.5) flags.push('soft-at-0.5mm');
  if (rms1 > 0 && rms025 > rms1 * 1.05 && rms05 > rms1 * 1.05) flags.push('source-grain-above-1mm');
  else if (rms05 > 0 && rms025 > rms05 * 1.02) flags.push('source-grain-at-0.25mm');
  if (fineShareLe1 < 0.08) flags.push('broad-low-fine-energy');
  return {
    sourcePxPerCell: round(pxPerCell, 3),
    fineShareLe1Mm: round(fineShareLe1, 4),
    rolloff05To1: rms1 > 0 ? round(rms05 / rms1, 3) : null,
    rolloff025To05: rms05 > 0 ? round(rms025 / rms05, 3) : null,
    flags,
  };
}

const sha256File = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/** Measure one registered subject and return its bench/detail-scales.json entry (whole-picture scalars only). */
export async function measureSubject(registry, id) {
  const spec = resolveSubject(registry, id);
  const rec = registry.subjects.find(s => s.id === spec.id);
  const realSize = realSizeOf(rec);
  if (!fs.existsSync(spec.source.abs)) throw new Error(`subject ${spec.id}: missing source ${spec.source.abs}`);
  const actualSha = sha256File(spec.source.abs);
  if (spec.source.sha256 && actualSha !== spec.source.sha256) {
    throw new Error(`subject ${spec.id}: source sha256 mismatch (disk ${actualSha.slice(0, 12)}, registry ${spec.source.sha256.slice(0, 12)})`);
  }
  const m = await measureDetailFromFile(spec.source.abs, spec.sheet.widthMm);
  if (spec.source.px && (m.px[0] !== spec.source.px[0] || m.px[1] !== spec.source.px[1])) {
    throw new Error(`subject ${spec.id}: source px mismatch (disk ${m.px.join('x')}, registry ${spec.source.px.join('x')})`);
  }
  return {
    id: spec.id,
    sourcePath: spec.source.path,
    sha256: actualSha,
    sourcePx: m.px,
    sheet: {
      widthMm: spec.sheet.widthMm,
      heightMm: spec.sheet.heightMm,
      cells: spec.sheet.cells,
      rows: spec.sheet.rows,
      cellMm: spec.sheet.cellMm,
    },
    enlargement: enlargementOf(spec.sheet.widthMm, realSize),
    sourcePxPerSheetMm: m.pxPerSheetMm,
    sourcePxPerCell: round(m.px[0] / spec.sheet.cells, 3),
    nyquistMm: m.nyquistMm,
    finestMarkMm: m.finestMarkMm,
    featureDensityPerCm2: m.featureDensityPerCm2,
    activeFeatureDensityPerCm2: m.activeFeatureDensityPerCm2,
    activeTileShare: m.activeTileShare,
    spectrum: m.spectrum,
    sourceQuality: assessSourceQuality(m, spec.sheet),
  };
}

/** Build the complete bench/detail-scales.json document for all subjects in run-sets.json. */
export async function buildDetailScales({ runSetsPath = DEFAULT_RUN_SETS, registry = loadRegistry() } = {}) {
  const runSets = JSON.parse(fs.readFileSync(runSetsPath, 'utf8'));
  const subjects = {};
  for (const pic of runSets.pictures) {
    subjects[pic.id] = await measureSubject(registry, pic.id);
  }
  return {
    _about: 'Whole-picture source detail scale in physical sheet millimetres for every -qs benchmark subject (prepare/detail-scale.mjs). Pinned by source sha256. Whole-picture scalars only: enlargement, sourcePxPerSheetMm, 1-octave CIELAB L* DoG mark-scale spectrum (0.25..16 mm), finest significant mark width (mm), and perceptual feature density (Delta E >= 8 transitions per cm2). No per-region spatial maps and no pixel data.',
    version: 1,
    scalesMm: [...SCALES_MM],
    parameters: {
      dogSigmaFactor: round(DOG_SIGMA_FACTOR, 6),
      significantP95L: SIGNIFICANT_P95_L,
      significantExcessP95L: SIGNIFICANT_EXCESS_P95_L,
      finestEnergyShare: FINEST_ENERGY_SHARE,
      featureDeltaE: FEATURE_DELTA_E,
      featureStepMm: FEATURE_STEP_MM,
      featureSmoothMm: FEATURE_SMOOTH_MM,
      featureTileMm: FEATURE_TILE_MM,
    },
    subjects,
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const argv = process.argv.slice(2);
  const opt = (k, d = null) => { const i = argv.indexOf(k); return i < 0 ? d : argv[i + 1]; };
  const single = opt('--subject');
  const outFile = path.resolve(opt('--out', DEFAULT_OUT));
  const check = argv.includes('--check');

  if (single) {
    const entry = await measureSubject(loadRegistry(), single);
    console.log(JSON.stringify(entry, null, 2));
  } else {
    const doc = await buildDetailScales();
    const json = JSON.stringify(doc, null, 2) + '\n';
    if (check) {
      if (!fs.existsSync(outFile)) { console.error(`missing ${outFile}`); process.exit(1); }
      const existing = fs.readFileSync(outFile, 'utf8');
      if (existing !== json) { console.error(`stale ${path.relative(ROOT, outFile)} — run: node prepare/detail-scale.mjs`); process.exit(1); }
      console.log(`ok: ${path.relative(ROOT, outFile)} matches all ${Object.keys(doc.subjects).length} subjects`);
    } else {
      fs.mkdirSync(path.dirname(outFile), { recursive: true });
      fs.writeFileSync(outFile, json);
      console.log(`wrote ${path.relative(ROOT, outFile)} (${Object.keys(doc.subjects).length} subjects)`);
    }
  }
}
