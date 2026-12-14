import test from 'node:test';
import assert from 'node:assert/strict';
import {planStudyWashes,READ} from '../coarse/study-washes.mjs';

test('explicit global and per-form default values produce the implicit default plan',()=>{
  const w=48,h=32,rgb=new Uint8ClampedArray(w*h*3).fill(255);
  for(let y=4;y<28;y++)for(let x=4;x<44;x++)rgb.set([185,160,125],(y*w+x)*3);
  const thingMasks={width:w,height:h,ids:Uint8Array.from({length:w*h},(_,i)=>i%w>=4&&i%w<44&&i/w>=4&&i/w<28?1:0),names:['form'],kinds:['building']};
  const run=(read,forms)=>{
    const log=console.log;console.log=()=>{};
    try{return planStudyWashes({k:1,w,h,studies:[{file:'study',rgb,read,forms}],thingMasks,
      pigments:[{K:[.35,.49,.66],S:[.06,.025,.014]}],paperRGB:[255,255,255],sheetWidthMm:12,washBrushMm:1.4,washKitMm:[1.4,3,5]});}
    finally{console.log=log;}
  };
  const implicit=run(),global=run({...READ}),local=run(null,{1:{clusters:READ.clusters,join:READ.join}});
  for(const p of [global,local]) {
    assert.equal(p.summary.reader,implicit.summary.reader);
    assert.deepEqual(p.instructions,implicit.instructions);
    assert.deepEqual(p.summary,implicit.summary);
  }
});
