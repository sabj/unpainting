// The GPU brush kernel copies the CPU soak's contact rule (sheet.mjs soak): dry paper's sizing holds a loaded brush's
// free liquid out of the pores at the moment of contact.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULTS } from '../sheet.mjs';
import { SIZING } from '../sizing.mjs';
import { WGSL } from './section-brush-wgsl.mjs';

test('the GPU soak holds back the same share of free liquid as the CPU soak', () => {
  const m = WGSL.match(/const SOAK_SIZING: f32 = ([0-9.]+);/);
  assert.ok(m, 'SOAK_SIZING is declared');
  assert.equal(+m[1], SIZING);
  assert.equal(DEFAULTS.sizing, SIZING);
  assert.ok(WGSL.match(/SOAK_SIZING \* /g)?.length >= 2, 'the soak sites use it');
  assert.ok(!/select\(1\.0, 0\.3, M\[i\] == 1u\)/.test(WGSL), 'no soak site keeps the old contact rule');
});
