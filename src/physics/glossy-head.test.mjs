import test from 'node:test';
import assert from 'node:assert/strict';
import { glossyHead } from './glossy-head.mjs';

test('glossyHead subtracts remaining pore deficit in float32', () => {
  assert.equal(glossyHead(0.25, 0.35, 0.35), Math.fround(0.25));
  assert.equal(glossyHead(0.25, 0.40, 0.35), Math.fround(0.25));
  assert.equal(glossyHead(0.22, 0.12, 0.37), Math.fround(0.22 - Math.fround(0.37 - 0.12)));
  assert.ok(glossyHead(0.22, 0.12, 0.37) < 0, 'absorbing wash on dry paper has negative glossy head');
});
