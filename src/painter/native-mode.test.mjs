import test from 'node:test';
import assert from 'node:assert/strict';
import {nativeDryOptions} from './runtime.mjs';
test('full mode keeps the ordinary dry options',()=>{
 const opts={dt:2,levelMax:140};assert.strictEqual(nativeDryOptions('full',opts),opts);
});

test('fast mode lets the edge feed\'s geometry trail a stroke\'s outline; full mode remakes it at once', async () => {
  const { nativeEdgeLagPolicy, FAST_EDGE_LAG } = await import('./runtime.mjs');
  assert.deepEqual(nativeEdgeLagPolicy('fast'), { environmentVariable: 'GPU_EDGE_LAG', value: String(FAST_EDGE_LAG) });
  assert.equal(nativeEdgeLagPolicy('full').value, '0');
  assert.throws(() => nativeEdgeLagPolicy('other'));
});
