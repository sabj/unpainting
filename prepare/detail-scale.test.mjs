import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  SCALES_MM,
  gaussianKernel,
  measureDetailFromRgb,
  enlargementOf,
  assessSourceQuality,
} from './detail-scale.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Synthetic vertical cosine/square grating of half-period `barMm` on a sheet `widthMm x heightMm`. */
function makeBarsRgb(w, h, widthMm, barMm, { lo = 60, hi = 230 } = {}) {
  const rgb = new Uint8Array(w * h * 3);
  const mmPerPx = widthMm / w;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const xMm = (x + 0.5) * mmPerPx;
      const v = Math.floor(xMm / barMm) % 2 === 0 ? lo : hi;
      const i = (y * w + x) * 3;
      rgb[i] = v; rgb[i + 1] = v; rgb[i + 2] = v;
    }
  }
  return rgb;
}

/** Synthetic checkerboard of cell size `cellMm` on a sheet `widthMm x heightMm`. */
function makeCheckerRgb(w, h, widthMm, cellMm, { lo = 50, hi = 235 } = {}) {
  const rgb = new Uint8Array(w * h * 3);
  const mmPerPx = widthMm / w;
  for (let y = 0; y < h; y++) {
    const cy = Math.floor(((y + 0.5) * mmPerPx) / cellMm);
    for (let x = 0; x < w; x++) {
      const cx = Math.floor(((x + 0.5) * mmPerPx) / cellMm);
      const v = (cx + cy) % 2 === 0 ? lo : hi;
      const i = (y * w + x) * 3;
      rgb[i] = v; rgb[i + 1] = v; rgb[i + 2] = v;
    }
  }
  return rgb;
}

test('gaussianKernel is symmetric, normalized, and handles tiny sigma', () => {
  const k0 = gaussianKernel(0.01);
  assert.equal(k0.length, 1);
  assert.equal(k0[0], 1);

  for (const s of [0.35, 1.0, 2.5]) {
    const k = gaussianKernel(s);
    assert.equal(k.length % 2, 1);
    let sum = 0;
    for (let i = 0; i < k.length; i++) {
      sum += k[i];
      assert.ok(Math.abs(k[i] - k[k.length - 1 - i]) < 1e-6);
    }
    assert.ok(Math.abs(sum - 1) < 1e-5, `sum=${sum}`);
  }
});

test('flat image has zero energy, null finestMarkMm, and zero feature density', () => {
  const w = 160, h = 120;
  const rgb = new Uint8Array(w * h * 3).fill(210);
  const m = measureDetailFromRgb(rgb, w, h, 80);
  assert.equal(m.spectrum.totalEnergy, 0);
  assert.equal(m.finestMarkMm, null);
  assert.equal(m.featureDensityPerCm2, 0);
  assert.equal(m.tileGrid, undefined);
});

test('mark-scale spectrum localizes 1 mm, 4 mm, and 8 mm bars at their physical scales', () => {
  const widthMm = 96;
  const w = 384, h = 256; // 4 px/mm
  const m1 = measureDetailFromRgb(makeBarsRgb(w, h, widthMm, 1), w, h, widthMm);
  const m4 = measureDetailFromRgb(makeBarsRgb(w, h, widthMm, 4), w, h, widthMm);
  const m8 = measureDetailFromRgb(makeBarsRgb(w, h, widthMm, 8), w, h, widthMm);

  const peakOf = m => SCALES_MM.reduce((best, s) => (m.spectrum.rms[String(s)] > m.spectrum.rms[String(best)] ? s : best), SCALES_MM[0]);
  assert.equal(peakOf(m1), 1);
  assert.equal(peakOf(m4), 4);
  assert.equal(peakOf(m8), 8);
  assert.ok(m1.finestMarkMm < m4.finestMarkMm && m4.finestMarkMm < m8.finestMarkMm,
    `expected monotonic finestMarkMm: ${m1.finestMarkMm}, ${m4.finestMarkMm}, ${m8.finestMarkMm}`);
});

test('spectrum and feature density are resolution-invariant across 3.85 px/mm and 9.6 px/mm', () => {
  const widthMm = 80;
  const lo = measureDetailFromRgb(makeBarsRgb(308, 231, widthMm, 2), 308, 231, widthMm); // 3.85 px/mm
  const hi = measureDetailFromRgb(makeBarsRgb(768, 576, widthMm, 2), 768, 576, widthMm); // 9.6 px/mm

  const ratio2 = lo.spectrum.rms['2'] / hi.spectrum.rms['2'];
  assert.ok(ratio2 > 0.92 && ratio2 < 1.08, `2mm RMS ratio across resolutions: ${ratio2}`);
  const densRatio = lo.featureDensityPerCm2 / hi.featureDensityPerCm2;
  assert.ok(densRatio > 0.85 && densRatio < 1.15, `feature density ratio across resolutions: ${densRatio}`);
});

test('feature density scales physically with checker pitch', () => {
  const widthMm = 80, w = 320, h = 240; // 4 px/mm
  const c5 = measureDetailFromRgb(makeCheckerRgb(w, h, widthMm, 5), w, h, widthMm);
  const c2 = measureDetailFromRgb(makeCheckerRgb(w, h, widthMm, 2), w, h, widthMm);
  // 5 mm checker => ~4 features/cm2, 2 mm checker => ~25 features/cm2
  assert.ok(c5.featureDensityPerCm2 >= 2.5 && c5.featureDensityPerCm2 <= 6, `5mm density=${c5.featureDensityPerCm2}`);
  assert.ok(c2.featureDensityPerCm2 >= 18 && c2.featureDensityPerCm2 <= 32, `2mm density=${c2.featureDensityPerCm2}`);
  assert.ok(c2.featureDensityPerCm2 > c5.featureDensityPerCm2 * 4);
});

test('enlargementOf reports measured, nominal, part, sheet, and none cleanly', () => {
  const bon = enlargementOf(289.9, { heightCm: 18.1, widthCm: 14.3, nominal: false, part: false });
  assert.equal(bon.kind, 'measured');
  assert.ok(Math.abs(bon.factor - 2.027) < 0.002);

  const nom = enlargementOf(282.36, { heightCm: 30.5, widthCm: 23, nominal: true, part: false });
  assert.equal(nom.kind, 'nominal');
  assert.equal(nom.nominal, true);

  const part = enlargementOf(355.42, { heightCm: 20.9, widthCm: 16.8, nominal: false, part: true });
  assert.equal(part.kind, 'part');
  assert.equal(part.part, true);

  const sh = enlargementOf(339.56, { heightCm: 20, widthCm: 28, nominal: false, part: false, sheet: true });
  assert.equal(sh.kind, 'sheet');
  assert.equal(sh.sheet, true);

  const none = enlargementOf(300, null);
  assert.equal(none.kind, 'none');
  assert.equal(none.factor, null);
});

test('assessSourceQuality flags upscaled sources below 1 source px per sheet cell', () => {
  const q = assessSourceQuality(
    { px: [896, 1200], nyquistMm: 0.629, spectrum: { rms: { '0.25': 1, '0.5': 3, '1': 5 }, share: { '0.25': 0.02, '0.5': 0.08, '1': 0.15 } } },
    { cells: 1084 },
  );
  assert.ok(q.flags.includes('upscaled-below-sheet-cell'));
  assert.ok(q.flags.includes('coarse-source-pixels'));
});

test('bench/detail-scales.json covers every run-sets subject with whole-picture scalars only', () => {
  const file = path.join(ROOT, 'bench', 'detail-scales.json');
  if (!fs.existsSync(file)) return;
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  const runSets = JSON.parse(fs.readFileSync(path.join(ROOT, 'bench', 'run-sets.json'), 'utf8'));
  for (const pic of runSets.pictures) {
    const s = doc.subjects[pic.id];
    assert.ok(s, `missing subject ${pic.id} in bench/detail-scales.json`);
    assert.match(s.sha256, /^[0-9a-f]{64}$/);
    assert.ok(s.sourcePxPerSheetMm > 0);
    assert.equal(s.regionMap, undefined, `${pic.id} must not store a spatial regionMap`);
    assert.equal(s.tileGrid, undefined, `${pic.id} must not store a spatial tileGrid`);
    const shareSum = SCALES_MM.reduce((acc, sc) => acc + s.spectrum.share[String(sc)], 0);
    assert.ok(Math.abs(shareSum - 1) < 0.01, `${pic.id} spectrum shares sum to ${shareSum}`);
  }
});
