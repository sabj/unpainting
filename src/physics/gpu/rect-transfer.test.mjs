import test from 'node:test';
import assert from 'node:assert/strict';
import {createSheet,DEFAULTS} from '../sheet.mjs';
import {makePaper} from '../paper.mjs';
import {openGpu,GpuSheet} from './stepfull.mjs';
const fields=s=>[s.W,s.s,s.M,s.ever,...s.G,...s.P,...s.D];

test('Metal disjoint reads equal individual rectangles',async t=>{
  const {create,globals}=await import('webgpu');Object.assign(globalThis,globals);
  let device;
  try{({device}=await openGpu(create([])));}catch(error){if(process.env.GPU_REQUIRED==='1')throw error;t.skip(error.message);return;}
  const sheet=createSheet(makePaper(67,51,{seed:9}),Array.from({length:8},()=>({K:[.3,.5,.8],S:[.02,.02,.02],rho:.05,omega:1,gamma:.2})));
  fields(sheet).forEach((plane,k)=>{for(let i=0;i<sheet.n;i++)plane[i]=plane instanceof Float32Array?Math.fround((i+k*5)/10000):i%2;});
  const gpu=await GpuSheet.create(device,sheet,{...DEFAULTS,edgeEvap:0});
  try{
    const rects=[[1,2,5,3],[20,12,3,7],[60,45,7,6]];
    const expected=[];for(const r of rects)expected.push(...await gpu.readRect(r));
    const actual=await gpu.readRects(rects);assert.deepEqual(actual,Float32Array.from(expected));
  }finally{gpu.destroy();device.destroy();}
});
