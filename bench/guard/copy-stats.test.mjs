import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MIN_GPU_SEEDS,
  assertPlanFailureLimits,
  resolveCopyTestSeeds,
  plantPattern,
  rasterizePlan,
  corrWithPattern,
  stabilityCorr,
  nullSpread,
  copyRankPValue,
  medianOf,
} from './copy-stats.mjs';
import { requirePaint } from '../../src/palette/box.mjs';

test('all 54 copy/stability checks enforce the frozen aggregate limits independently of pathway', () => {
  const rows = Array.from({ length: 54 }, (_, i) => ({ pathway: 'fine', copyOk: i >= 26, stabOk: i >= 33 }));
  assert.deepEqual(assertPlanFailureLimits(rows), { copyFails: 26, stabFails: 33 });
  assert.throws(() => assertPlanFailureLimits(rows.map((r, i) => i === 26 ? { ...r, copyOk: false } : r)), /copy failures 27/);
  assert.throws(() => assertPlanFailureLimits(rows.map((r, i) => i === 33 ? { ...r, stabOk: false } : r)), /stability failures 34/);
  assert.throws(() => assertPlanFailureLimits(rows.slice(1)), /requires 54 checks/);
});

test('an unknown guard pigment is an error, never a substitute for a missing pan', () => {
  assert.throws(() => requirePaint('viridian'), /unknown pigment: viridian/);
  assert.equal(requirePaint('phthalogreen').key, 'phthalogreen');
});

test('resolveCopyTestSeeds enforces at least 4 clean seeds for GPU copy-test', () => {
  assert.equal(MIN_GPU_SEEDS, 4);
  assert.equal(resolveCopyTestSeeds(undefined), 4);
  assert.equal(resolveCopyTestSeeds(''), 4);
  assert.equal(resolveCopyTestSeeds('1'), 4);
  assert.equal(resolveCopyTestSeeds('2'), 4);
  assert.equal(resolveCopyTestSeeds(3), 4);
  assert.equal(resolveCopyTestSeeds(-5), 4);
  assert.equal(resolveCopyTestSeeds('invalid'), 4);
  assert.equal(resolveCopyTestSeeds('4'), 4);
  assert.equal(resolveCopyTestSeeds('6'), 6);
  assert.equal(resolveCopyTestSeeds(8), 8);
});

test('plantPattern, corrWithPattern, nullSpread and copyRankPValue detect planted stripes and preserve white paper', () => {
  const w = 160, h = 120, sheetMm = 40;
  const base = new Uint8ClampedArray(w * h * 3).fill(140);
  // Top-left 8x8 white paper corner (>244) must stay untouched
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
    const i = (y * w + x) * 3;
    base[i] = 252; base[i + 1] = 251; base[i + 2] = 248;
  }
  const planted = plantPattern(base, w, h, sheetMm, 3.4, 0.52, 8, 0);
  assert.deepEqual([planted[0], planted[1], planted[2]], [252, 251, 248]);
  const delta = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) delta[i] = planted[3 * i] - base[3 * i];
  const copied = corrWithPattern(delta, w, h, sheetMm, 3.4, 0.52, 0);
  const nullMax = nullSpread(delta, w, h, sheetMm, 3.4, 0.52);
  const rankStat = copyRankPValue(delta, w, h, sheetMm, 3.4, copied, 0.52, 49);
  assert.ok(copied > 0.9, `expected strong correlation on planted wave (got ${copied})`);
  assert.ok(Math.abs(copied) > nullMax, `planted wave must exceed nullSpread (${copied} vs ${nullMax})`);
  assert.equal(rankStat.rank, 1);
  assert.equal(rankStat.total, 50);
  assert.equal(rankStat.pValue, 0.02);
});

test('rasterizePlan, stabilityCorr and medianOf compute expected values', () => {
  const plan = {
    instructions: [{
      stage: 1,
      colour: [60, 60, 60],
      strokes: [{ radiusMm: 2, points: [[5, 10, 1], [15, 10, 1]] }],
    }],
  };
  const img = rasterizePlan(plan, 20, 40, 40, [252, 251, 248]);
  assert.equal(stabilityCorr(img, img), 1);
  assert.ok(img[20 * 40 + 20] < img[0], 'stroke center is darker than bare paper');
  assert.equal(medianOf([9, 1, 5]), 5);
  assert.equal(medianOf([10, 2, 4, 8]), 6);
});

test('strict copy-test verdict enforces stability alongside copy bounds', async () => {
  const mod = await import('./copy-stats.mjs');
  assert.equal(typeof mod.strictCopyVerdict, 'function', 'strictCopyVerdict must be exported for copy-test.mjs');
  assert.deepEqual(mod.strictCopyVerdict({ copied: 0.01, nullMax: 0.02, stable: 0.98 }), { inNull: true, copyOk: true, stabOk: true, ok: true });
  const unstable = mod.strictCopyVerdict({ copied: 0.01, nullMax: 0.02, stable: 0.90 });
  assert.equal(unstable.copyOk, true);
  assert.equal(unstable.stabOk, false);
  assert.equal(unstable.ok, false, 'unstable plan must fail strict verdict even when copied <= nullMax');
  const overNull = mod.strictCopyVerdict({ copied: 0.025, nullMax: 0.02, stable: 0.99 });
  assert.equal(overNull.copyOk, false);
  assert.equal(overNull.ok, false);
});
