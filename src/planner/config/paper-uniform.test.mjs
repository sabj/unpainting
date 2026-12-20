import test from 'node:test';
import assert from 'node:assert/strict';
import { measurePaper, paperReady } from '../washes/wetdry.mjs';

test('uniform paper observation preserves all metrics, ties and material decisions', () => {
  const w = 17, h = 13, n = w * h, sheet = { w, h, W: new Float32Array(n), s: new Float32Array(n), paper: { capacity: new Float32Array(n).fill(1) } };
  for (let trial = 0; trial < 80; trial++) {
    for (let i = 0; i < n; i++) {
      sheet.W[i] = trial % 4 === 0 ? 0 : trial % 4 === 1 ? .031 : trial % 4 === 2 ? (i % 7) / 100 : i % 3 ? 0 : -0;
      sheet.s[i] = trial % 3 === 0 ? .01 : (i % 17) / 20;
    }
    const cells = Array.from({ length: trial % n }, (_, j) => j * 19 % n);
    const before = measurePaper(sheet, cells), after = measurePaper(sheet, cells, { uniform: true });
    assert.deepEqual(after, before);
    assert.equal(paperReady(after, 'dry layer'), paperReady(before, 'dry layer'));
    assert.equal(paperReady(after, 'wet blend'), paperReady(before, 'wet blend'));
  }
});

test('uniform observation uses fresh GPU summaries and rejects a missing or non-finite answer without host fallback', () => {
  const calls = [], device = { w: 3, h: 2, W: new Float32Array(6).fill(.02), s: new Float32Array(6), paper: { capacity: new Float32Array(6).fill(1) } };
  const sheet = { ...device, W: new Float32Array(6).fill(NaN), s: new Float32Array(6).fill(NaN),
    _gpu: { readPaper() { assert.fail('physical readback'); }, measurePaper(target, asked, reach, full) {
      assert.equal(target, sheet); assert.equal(full, true); calls.push(asked);
      const { cells, bounds, ...summary } = measurePaper(device, asked);
      return summary;
    } } };
  const cells = [1, 4, 5];
  assert.deepEqual(measurePaper(sheet, cells, { uniform: true }), measurePaper(device, cells));
  assert.deepEqual(calls, [cells]);
  for (const value of [NaN, Infinity, -Infinity]) {
    device.W[4] = value;
    assert.throws(() => measurePaper(sheet, cells, { uniform: true }), /Non-finite paper state/);
  }
  sheet._gpu.measurePaper = () => null;
  assert.throws(() => measurePaper(sheet, cells, { uniform: true }), /GPU paper observation unavailable/);
});
