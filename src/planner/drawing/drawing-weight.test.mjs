import test from 'node:test';
import assert from 'node:assert/strict';
import {measuredDrawingWeight} from './drawing-weight.mjs';
import {layVectors} from './ink-vectors.mjs';

test('prepared pen and graphite widths reach the sheet independently of darkness',()=>{
  for(const medium of ['ink','graphite']) {
    const stroke={seq:7,medium,drawn:'path',path:[[2,5],[18,5]],widths:[.2,.2],outline:[[[2,4.9],[18,4.9],[18,5.1],[2,5.1]]],dark:.5,sourceLine:{widthMm:1.2}};
    const doc={strokes:[stroke]},weighted=measuredDrawingWeight(doc),field=new Float32Array(80*40);
    layVectors(weighted,field,80,40,.25,d=>d);
    assert.deepEqual(weighted.strokes[0].path,stroke.path);
    assert.equal(weighted.strokes[0].dark,.5);
    assert.deepEqual(weighted.strokes[0].widths,[1.2,1.2]);
    assert.ok(field.filter(v=>v>0).length>16/.25*4,'the native footprint is broad, not merely darker');
    assert.deepEqual(measuredDrawingWeight(weighted),weighted,'already prepared geometry is not widened twice');
    assert.equal(doc.strokes[0],stroke);
    assert.equal(measuredDrawingWeight({...doc,chosen:'lines edit'}).strokes[0],stroke);
  }
});

test('outlined line pieces retain their lifted gaps when their prepared weight is applied',()=>{
 const s={seq:3,path:[[2,5],[18,5]],widths:[.2,.2],dark:.5,sourceLine:{widthMm:.8},
   outline:[[[2,4.9],[7,4.9],[7,5.1],[2,5.1]],[[12,4.9],[18,4.9],[18,5.1],[12,5.1]]]};
 const weighted=measuredDrawingWeight({strokes:[s]}),field=new Float32Array(80*40);
 layVectors(weighted,field,80,40,.25,d=>d);
 assert.equal(weighted.strokes[0].outline.length,2);
 assert.equal(field[20*80+40],0,'no connecting ribbon across the gap');
 assert.ok(field[19*80+16]>0,'the outlined line is wider on paper');
});

test('detached outline islands do not explode outward under high line-weight ratios',()=>{
 const s={seq:9,path:[[2,5],[18,5]],widths:[.08,.08],dark:.6,sourceLine:{widthMm:1.2},
   outline:[
     [[2,4.96],[18,4.96],[18,5.04],[2,5.04]],
     [[8,6.0],[9,6.0],[9,6.4],[8,6.4]],
   ]};
 const weighted=measuredDrawingWeight({strokes:[s]});
 assert.deepEqual(weighted.strokes[0].outline[1],s.outline[1],'detached island stays un-exploded');
 const ys=weighted.strokes[0].outline[0].map(p=>p[1]);
 assert.ok(Math.max(...ys)-Math.min(...ys)<=1.55,'ribbon width stays bounded by measured target');
});
