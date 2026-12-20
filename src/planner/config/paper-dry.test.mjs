import test from 'node:test';
import assert from 'node:assert/strict';
import { measurePaper, measurePaperBatch, measurePaperDry } from '../washes/wetdry.mjs';

const sample = () => ({ w: 3, h: 2, n: 6, W: Float32Array.from([0, .003, .002, 0, 0, 0]),
  s: Float32Array.from([0, 0, .03, 0, 0, 0]), paper: { capacity: new Float32Array(6).fill(1) } });
const summary = (device, cells, full) => {
  const { cells: n, bounds, ...answer } = measurePaper(device, cells, { stats: full ? 'full' : 'gate' });
  return answer;
};
const forbiddenRead = () => assert.fail('GPU observation must not materialize paper or pigment planes');

test('whole-sheet dry certificate matches full measurements without materializing planes', () => {
  const sheet = sample(), device = sample(), cellsAsked = [0,1,2,3,4,5];
  const { waterP95, waterP50, ...gate } = measurePaper(device, cellsAsked);
  let reads = 0;
  sheet.W.fill(NaN); sheet.s.fill(NaN);
  sheet._gpu = { measurePaper(target, cells, reach, full) {
    assert.equal(target, sheet); assert.deepEqual([...cells], cellsAsked); assert.equal(full, false); reads++;
    return summary(device, cells, full);
  }, ensureFresh: forbiddenRead, readPaper: forbiddenRead };
  const actual = measurePaperDry(sheet);
  assert.deepEqual(actual, gate);
  assert.equal(actual.dry, false, 'pore saturation must still reject a dry surface');
  device.s.fill(0);
  assert.equal(measurePaperDry(sheet).dry, true);
  device.W[5] = NaN;
  assert.throws(() => measurePaperDry(sheet), /Non-finite/);
  assert.equal(reads, 3);
  sheet._gpu.measurePaper = () => null;
  assert.throws(() => measurePaperDry(sheet), /GPU paper observation unavailable/);
});

test('same-instant groups keep independent statistics and share one compact readback request', () => {
  const sheet=sample(), device=sample();
  device.W.set([.3,.1,0,.01,.004,.006]); device.s.fill(0);
  const groups=[{cells:[0,1,1,4]},{cells:[2,5],stats:'gate'},{cells:[],stats:'gate'}];
  const expected=groups.map(({cells,stats})=>measurePaper(device,cells,{stats}));
  let calls=0;
  sheet.W.fill(NaN); sheet.s.fill(NaN);
  sheet._gpu={ readPaper: forbiddenRead, ensureFresh: forbiddenRead, measurePaper: forbiddenRead,
    measurePaperBatch(s,queries) {
      calls++; assert.equal(s,sheet); assert.deepEqual(queries.map(({cells,full})=>({cells,full})),[
        {cells:[0,1,1,4],full:true},{cells:[2,5],full:false}]);
      return queries.map(({cells,full})=>summary(device,cells,full));
    } };
  assert.deepEqual(measurePaperBatch(sheet,groups),expected);
  assert.equal(calls,1);
  assert.equal('waterP95' in expected[1],false); assert.equal('waterP95' in expected[2],false);
  sheet._gpu.measurePaperBatch = () => [null, null];
  assert.throws(() => measurePaperBatch(sheet,groups), /GPU paper observation unavailable/);
});
