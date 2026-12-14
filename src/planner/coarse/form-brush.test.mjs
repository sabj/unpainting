import test from 'node:test';
import assert from 'node:assert/strict';
import { kitUnder } from './form-brush.mjs';

test('the kit under a ceiling: the brushes no wider, the kit itself when all fit, the smallest alone when none does', () => {
  assert.deepEqual(kitUnder([38, 25.4, 17, 13, 10, 7, 5], 17), [17, 13, 10, 7, 5]);
  const kit = [38, 25.4, 7, 5]; assert.equal(kitUnder(kit, Infinity), kit);
  assert.deepEqual(kitUnder([38, 25.4], 17), [25.4]);
});
