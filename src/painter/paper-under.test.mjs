// runtime.mjs paperUnder: one reflectance per base, kept as the same object, so the link sends each base once even when
// frames (the look's paper) and marks (the ordinary paper) take turns.
import test from 'node:test';
import assert from 'node:assert/strict';
import { paperUnder } from './runtime.mjs';

test('the ordinary paper and the look keep their own reflectance objects', () => {
  const under = paperUnder(), plain = Buffer.from([255, 0, 51]), look = Buffer.from([102, 204, 255]);
  const a = under(plain), b = under(look);
  assert.deepEqual(Array.from(a), [1, 0, 0.2]); assert.equal(a._immutable, true);
  assert.deepEqual(Array.from(b), [0.4, 0.8, 1]);
  assert.equal(under(plain), a); assert.equal(under(look), b);
});
