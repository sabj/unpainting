import test from 'node:test';
import assert from 'node:assert/strict';
import { inkKFromSource } from './ink-hue.mjs';

test('source line colour determines ink absorption while preserving profile strength', () => {
  const rgb = Uint8Array.from({length: 60 * 3}, (_, i) => [140, 90, 45][i % 3]);
  const mask = new Uint8Array(60).fill(1);
  const result = inkKFromSource(rgb, mask, [255, 255, 255], [0.4, 0.5, 0.6]);
  assert.equal(result.cells, 60);
  assert.ok(result.K[2] > result.K[1] && result.K[1] > result.K[0]);
  assert.ok(Math.abs(result.K.reduce((a, b) => a + b, 0) - 1.5) < 0.002);
  assert.equal(inkKFromSource(rgb, new Uint8Array(60), [255, 255, 255], [0.4, 0.5, 0.6]), null);
});
