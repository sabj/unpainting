import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('optical calibration retains zero-strength paths and dots in every phase', { todo: 'fails on 0.6.0 (open fault)' }, async () => {
  const code=fs.readFileSync(new URL('../../painter/stages/drawing.mjs',import.meta.url),'utf8');
  assert.ok(!/filter\([^\n]*\.dark\s*>\s*0/.test(code),'production selection must retain zero darkness');
  assert.ok(!/num\('inkfill'/.test(code),'retired CLI control cannot alter geometry or ink load');
  const {drawingStrength}=await import('./drawing-strength.mjs');
  const strokes = [{seq:0,path:[[1,2]],dark:0,fitDark:0}, {seq:1,path:[[1,2],[3,4]],dark:.5}];
  for (const share of [0, 1]) {
    const actual = drawingStrength(strokes,{kind:'ink',share,cap:.9});
    assert.equal(actual.length, strokes.length);
    assert.deepEqual(actual.map(s=>[s.seq,s.path]), strokes.map(s=>[s.seq,s.path]));
    assert.equal(actual[0].dark,0);
  }
});
