import test from 'node:test';
import assert from 'node:assert/strict';
import {beginPassageGeometry} from './passage-geometry.mjs';
import {createSheet,deposit} from '../../physics/sheet.mjs';
import {makePaper} from '../../physics/paper.mjs';

test('outline evidence measures fractional edges, outside mass and later regional contamination explicitly',()=>{
  const pigment={K:[1,1,1],S:[0,0,0],rho:.02,omega:1,gamma:0};
  const sheet=createSheet(makePaper(12,10,{mmPerCell:1}),[pigment,pigment]);
  const rows=[],r=beginPassageGeometry({id:'shape',outline:[{points:[[2,2],[6,2],[6,6],[2,6]]}]},sheet,[0],row=>rows.push(row));
  deposit(sheet,3*12+3,.2,[2,0]);deposit(sheet,3*12+7,.2,[1,0]);deposit(sheet,8*12+8,.2,[0,100]);
  const observed=r.capture('after brush');
  assert.equal(observed.outlineAreaMm2,16);
  assert.equal(observed.holdingAreaMm2,2);
  assert.equal(observed.outsideGainShare,1/3);
  assert.match(observed.meaning,/not tagged-pigment provenance/);
});
