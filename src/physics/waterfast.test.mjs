import test from 'node:test';
import assert from 'node:assert/strict';
import {makePaper} from './paper.mjs';
import {createSheet,step,DEFAULTS} from './sheet.mjs';
import {attachGpu} from './gpu/link.mjs';
import {MATERIAL_PROFILES} from './drawing-materials.mjs';

test('a set material remains bound under a fresh wet film on CPU and GPU; soluble ink still rewets', {
 skip: process.platform !== 'darwin' && process.env.GPU_REQUIRED !== '1' && 'Metal proof runs on macOS; GPU_REQUIRED=1 requires a device elsewhere',
}, () => {
 for(const gpu of [false,true])for(const rewets of [false,true]) {
  const pigment={...MATERIAL_PROFILES['sepia-ink'].pigment,rewets};
  const sheet=createSheet(makePaper(16,16,{mmPerCell:.25,seed:9}),[pigment]);
  sheet.W.fill(.1);sheet.M.fill(1);sheet.ever.fill(1);
  const bound=new Float32Array(sheet.n);bound[8*16+8]=1;const before=bound.slice();sheet.layers.push([bound]);
  const options={...DEFAULTS,edgeEvap:0,flow:0,diffuse:0,level:0,evap:0,absorb:0,capRate:0,paperDry:0};
  if(gpu){const r=attachGpu(sheet,options,{mode:'on',log(){}});assert.equal(r.backend,'gpu');assert.equal(r.fallback,false);}
  try{
   step(sheet,options);sheet._gpu?.syncAll(sheet);
   if(rewets)assert.ok(sheet.layers[0][0][8*16+8]<1,'the soluble control remains soluble');
   else {assert.deepEqual(sheet.layers[0][0],before);assert.equal(sheet.G[0].reduce((a,b)=>a+b,0),0);}
  }finally{if(sheet._gpu){sheet._gpu.call({op:'idle'});sheet._gpu.close();}}
 }
});
