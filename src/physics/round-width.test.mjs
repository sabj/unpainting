import test from 'node:test';
import assert from 'node:assert/strict';
import { roundHalfWidth, roundPressure } from './round-width.mjs';
import { contactShare, roundProfile, tuftShape } from './tuft-section.mjs';

test('round coverage follows the section tuft at light pressure and has no zero-pressure disc', () => {
  const shape = tuftShape(false);
  assert.equal(roundHalfWidth(10, 0), 0);
  for (const p of [0.02, 0.05, 0.1, 0.2, 0.4, 0.8]) {
    const cr = contactShare(shape, p);
    assert.equal(roundHalfWidth(10, p), 10 * roundProfile(1 - cr, shape.belly));
  }
  assert.ok(roundHalfWidth(10, 0.05) < 1, 'a lightly held point cannot claim a quarter of the belly');
});

test('width-to-pressure inversion lays the requested width with the same section law', () => {
  for (const r of [0.2, 0.7, 2.5, 6.5, 19]) for (const share of [0.03, 0.1, 0.25, 0.5, 0.9, 1]) {
    const want = r * share;
    assert.ok(Math.abs(roundHalfWidth(r, roundPressure(want, r)) - want) < 1e-10);
  }
});
