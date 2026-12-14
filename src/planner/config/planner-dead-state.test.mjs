import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('retired mark budgets and write-only planner state cannot return',()=>{
  const read=name=>fs.readFileSync(new URL(name,import.meta.url),'utf8');
  assert.ok(!/maxBins|ranked\.sort|LById|sheetAreaScale|legacyResFloor|WET_BASE_INSET_MM/.test(read('../coarse/study-washes.mjs')),'retired mark budget and write-only wash state');
  assert.ok(!/const sL[14] =/.test(read('../coarse/form-passages.mjs')),'unused smoothed lightness planes');
  assert.ok(!/wash: false|directional\s*:\s*false|spineMark: false|glazeL: null/.test(read('../washes/touch-layer.mjs')),'fixed mark metadata');
});
