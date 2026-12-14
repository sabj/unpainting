import test from 'node:test';
import assert from 'node:assert/strict';
import {heldContactField,fitHeldStrokes} from './held-contact.mjs';
import {depositedContactCells} from '../washes/wash-coverage.mjs';
import {makePaper} from '../../physics/paper.mjs';

test('a loaded belly meets a held sloping boundary by its motion, with soft contact left open',()=>{
 const w=160,h=100,mm=.26,paper=makePaper(w,h,{mmPerCell:mm,seed:9,coldPress:{mmPerCell:mm}});
 const loops=[{points:[[3,3],[35,3],[27,22],[3,22]],soft:[true,false,true,true]}],field=heldContactField(loops,w,h,mm);
 for(const radiusMm of [.6,2.5]){
  const submitted=[{radiusMm,points:[[32,7,.8],[27,19,.8]]}],saved=JSON.stringify(submitted);
  const fitted=fitHeldStrokes(submitted,field,w,h,mm,{paper,kitMm:[1.2,3,5],water:.76});
  assert.equal(JSON.stringify(submitted),saved);
  const actual=depositedContactCells(fitted,paper,{water:.76});
  assert.ok(actual.length>0);
  assert.ok(actual.every(q=>!field.at(q)),'actual pigment obeys the held edge without a sheet clip');
 }
 const loose=[{radiusMm:.6,points:[[10,2.8,.8],[20,2.8,.8]]}];
 const fitted=fitHeldStrokes(loose,field,w,h,mm,{paper,water:.76,kitMm:[1.2,3,5]});
 assert.ok(depositedContactCells(fitted,paper).some(q=>!field.inside[q]),'the soft edge still admits physical paint outside the outline');
});

test('a live sub-cell light remains a deposited point inside its native paper window',()=>{
 const w=48,h=48,mm=.26,paper=makePaper(w,h,{mmPerCell:mm,seed:9,coldPress:{mmPerCell:mm}});
 const field=heldContactField([{points:[[2.6,2.6],[2.86,2.6],[2.86,2.86],[2.6,2.86]]}],w,h,mm);
 const original=[{radiusMm:.6,points:[[2.70,2.71,.02975],[2.72,2.71,.02975]]}];
 const fitted=fitHeldStrokes(original,field,w,h,mm,{paper,water:.76,kitMm:[1.2,3,5]});
 const actual=depositedContactCells(fitted,paper,{water:.76});
 assert.ok(actual.length>0,'the retained light carries real pigment');
 assert.ok(actual.every(q=>field.inside[q]),'no paint is clipped into the window');
});
