// Support threshold keeps each line whole, never cut where support lapses.
import test from 'node:test';
import assert from 'node:assert/strict';
import { holdLinesToTarget } from '../../src/planner/drawing/ink-lines.mjs';

test('holdLinesToTarget keeps a mostly supported line whole', () => {
  const pts = (on, total = 40) => Array.from({ length: total }, (_, k) => [10 + k * 1.5, k < on ? 20 : 30]);
  const w = 80, h = 40, L = new Float32Array(w * h).fill(90);
  for (let x = 0; x < w; x++) L[20 * w + x] = 30;
  const r = holdLinesToTarget([{ points: pts(30).map(([x, y]) => [x, y + 0.5]) }], L, w, h, { threshold: 6 });
  assert.equal(r.lines.length, 1);
  assert.equal(r.lines[0].points.length, 40, 'the support threshold keeps the line whole');
});
