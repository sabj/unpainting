import test from 'node:test';
import assert from 'node:assert/strict';
import { bitsOf, clearOrder } from './pass-order.mjs';

const w = 80, h = 40, box = (x0, x1, pad = 0) => { const c = []; for (let y = 0; y < h; y++) for (let x = Math.max(0, x0 - pad); x < Math.min(w, x1 + pad); x++) c.push(y * w + x); return bitsOf(c, { w, h }); };
const at = (x0, x1) => ({ body: box(x0, x1), reach: box(x0, x1, 4) });
const [left, leftOver, right, rightOver] = [at(0, 20), at(4, 16), at(50, 70), at(54, 66)];

test('a passage clear of the wet paint is laid while it dries', () => {
  assert.deepEqual(clearOrder([left, leftOver, right, rightOver]), [0, 2, 1, 3]);
});
test('a passage laid into another follows it at once', () => {
  // the host and its charge keep their places, whatever lies clear of them
  assert.deepEqual(clearOrder([left, leftOver, null, null, right]), [0, 1, 2, 3, 4]);
});
test('a passage stays behind those it lies on', () => {
  const order = clearOrder([left, leftOver, at(8, 12), right]);
  assert.ok(order.indexOf(0) < order.indexOf(1) && order.indexOf(1) < order.indexOf(2));
});
test('one that keeps its place is passed by nothing', () => {
  assert.deepEqual(clearOrder([left, null, right, leftOver]), [0, 1, 2, 3]);
});
test('it reaches only so far ahead', () => {
  // the last is out of reach at first; a sheet dried once later, it is not
  assert.deepEqual(clearOrder([left, leftOver, leftOver, leftOver, right], 2), [0, 1, 4, 2, 3]);
  assert.deepEqual(clearOrder([left, leftOver, leftOver, leftOver, right], 3), [0, 4, 1, 2, 3]);
});
