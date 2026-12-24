import test from 'node:test';
import assert from 'node:assert/strict';
import { lookBox, REACH_MM } from './look-box.mjs';

const at = (x, y, r = 2) => ({ x, y, r });
test('the whole sheet has no box, and a box that is none is refused', () => {
  assert.equal(lookBox('sheet', { cellMm: 0.25, w: 100 }), null);
  for (const bad of ['1,2,3', '5,5,5,9', 'left', '']) assert.throws(() => lookBox(bad, { cellMm: 0.25, w: 100 }), /--lookbox/);
});
test('a stroke is laid when any of it comes within reach of the box', () => {
  const box = lookBox('50,50,60,60', { cellMm: 0.5, w: 400 }), edge = (50 - REACH_MM) / 0.5;
  assert.equal(box.near([at(0, 110), at(300, 110)]), true, 'a long lane across the box');
  assert.equal(box.near([at(edge - 1, 110)]), true, 'its brush reaches in');
  assert.equal(box.near([at(edge - 3, 110)]), false);
  assert.equal(box.near([at(0, 0), at(300, 0)]), false);
});
test('paper is read where paint was laid', () => {
  const box = lookBox('5,5,6,6', { cellMm: 1, w: 40, reachMm: 1 }), row = Array.from({ length: 40 }, (_, x) => 5 * 40 + x);
  assert.deepEqual(box.cells(row).map(i => i % 40), [4, 5, 6, 7]);
  const far = [30 * 40, 30 * 40 + 1];
  assert.equal(box.cells(far), far, 'none within reach: read as it is');
});
