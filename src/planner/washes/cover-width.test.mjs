import test from 'node:test';
import assert from 'node:assert/strict';
import { countedPressed,contactSweeps } from './cover-width.mjs';

const dry = { separate: false, intoWet: false, softened: false, round: true };

test('overlap excludes lifted travel and interpolates pressure before counting contact',()=>{
 const path=[{x:0,y:0,r:3,p:0},{x:30,y:0,r:3,p:0}];
 assert.deepEqual(contactSweeps(path),[]);
 const points=contactSweeps([...path,{x:60,y:0,r:3,p:.4}]).flat();
 assert.ok(points.length>1);
 assert.ok(points.every(p=>p.p>=.02));
 assert.ok(points.some(p=>p.p<.4),'the pressure ramp is retained');
});

test('an Auto round stroke laid on dry paper is counted at its pressed width', () => {
  assert.equal(countedPressed({ ...dry, kind: 'sweep' }), true);
  assert.equal(countedPressed({ ...dry, kind: undefined }), true);
  assert.equal(countedPressed({ ...dry, kind: 'contour', side: true }), true);
  assert.equal(countedPressed({ ...dry, kind: 'shoulder', side: true }), true);
});

test('a side-held sweep and a flat keep their full width; wet rounds keep their pressed contact', () => {
  assert.equal(countedPressed({ ...dry, kind: 'sweep', side: true }), false);
  assert.equal(countedPressed({ ...dry, kind: 'sweep', round: false }), false);
  assert.equal(countedPressed({ ...dry, kind: 'sweep', intoWet: true }), true);
  assert.equal(countedPressed({ ...dry, kind: 'sweep', softened: true }), true);
  assert.equal(countedPressed({ ...dry, kind: 'rub' }), false);
});

test('separate marks are always counted pressed', () => {
  assert.equal(countedPressed({ ...dry, separate: true, intoWet: true, kind: 'sweep', round: false }), true);
});

test('BASE authored lanes retain their full bead while authored separate marks remain pressed', () => {
  assert.equal(countedPressed({ ...dry, authoredLane: true, kind: 'sweep' }), false);
  assert.equal(countedPressed({ ...dry, authoredLane: true, separate: true, kind: 'sweep' }), true);
});
