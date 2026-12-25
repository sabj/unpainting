import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {createOpticalFramer} from './optical-framer.mjs';
import {planDensityOver} from '../../palette/plan-optics.mjs';
import {execution} from '../../palette/composite.mjs';
import {gaussian} from '../../planner/config/density.mjs';

// The picture is composed on the GPU (frame-post-gpu.mjs); the framer asks for the fine ink's version as it stood at capture.
test('optical film asks for capture-time ink, keeps native metadata, applies backpressure and drains completed marks',async()=>{
 const out=fs.mkdtempSync(path.join(os.tmpdir(),'optical-framer-')),raw=Uint8Array.from({length:8*8*3},(_,i)=>i*5%256),base=new Float64Array(4*4*3).fill(1);base._immutable=true;
 let version=0;const ink={version:()=>version},events=[],calls=[],posts=[],kinds=[];let port;
 const link={stats:{},n:16,frameBytes:post=>post?.ink!=null?8*8*3:16*3,post(message){calls.push(message.op);if(message.op==='opticalPort')port=message.port;else if(message.op==='opticalSnap'){posts.push(message.post);const rgb=(message.post?raw:raw.subarray(0,48)).slice();setTimeout(()=>port.postMessage({id:message.id,rgb},[rgb.buffer]),message.id%2?10:0);}}};
 const sheet={_gpu:link},F=createOpticalFramer({sheet,prepare:kind=>{kinds.push(kind);return base;},ink,out,outW:8,outH:8,n:16,w:4,h:4,W2:4,SC:1,paperRGB:[255,255,255],onFrame:(rgb,event)=>events.push({rgb,event})});
 try{
  const first=F.capture();F.name(first,'f0000.webp',{stage:{pass:1},marks:{brush:3}});
  version++;
  for(let i=1;i<6;i++)F.name(F.capture(),`f000${i}.webp`,{stage:{pass:i+1}});
  await F.ready();
  const pigments=[{K:[.4,.3,.1],S:[.03,.03,.03]},{K:[.1,.2,.9],S:[.02,.02,.02]}],expected=Float32Array.from({length:32},(_,i)=>(i*7%11)/9),planD=planDensityOver(expected,pigments,[255,255,255],16);
  const mark=F.capture('mark');F.mark(mark,'test',{expected,pigments,under:null});
  const marks=await F.drain();assert.equal(marks.length,1);assert.equal(marks[0].id,mark);
  assert.deepEqual(marks[0].numbers,execution(planD,marks[0].paintedD,4,4,gaussian),'marked against the plan its worker worked out');
  assert.deepEqual(posts.map(p=>p?.ink??null),[0,1,1,1,1,1,null],'each frame the ink as it was at capture; a mark none');
  assert.deepEqual(kinds,['frame','frame','frame','frame','frame','frame','mark'],'a mark asks for its own paper (the ordinary one, not the look)');
  assert.deepEqual(await sharp(path.join(out,'f0000.webp')).raw().toBuffer(),Buffer.from(raw));
  assert.deepEqual(events[0].event,{stage:{pass:1},marks:{brush:3}});assert.deepEqual(Buffer.from(events[0].rgb),Buffer.from(raw));
  assert.deepEqual(events.map(e=>e.event.stage.pass),[1,2,3,4,5,6]);
  assert(!calls.includes('opticalFrame'));assert.equal(link.stats.opticalAsyncFrames,7);
  assert.deepEqual(await F.drain(),[]);
  sheet._layerVer=1;assert.equal(F.active,false);
 }finally{F.close();port.close();fs.rmSync(out,{recursive:true,force:true});}
});

test('a GPU frame failure rejects pending work instead of leaving drain blocked',async()=>{
 const out=fs.mkdtempSync(path.join(os.tmpdir(),'optical-error-'));let port;
 const link={stats:{},n:1,frameBytes:()=>3,post(message){if(message.op==='opticalPort')port=message.port;else if(message.op==='opticalSnap')port.postMessage({error:'capture failed'});}};
 const F=createOpticalFramer({sheet:{_gpu:link},prepare:()=>new Float64Array(3),out,outW:1,outH:1,n:1,w:1,h:1,W2:1,SC:1,paperRGB:[255,255,255]});
 try{F.name(F.capture(),'f0000.webp');await assert.rejects(F.drain(),/capture failed/);}finally{await F.close();port.close();fs.rmSync(out,{recursive:true,force:true});}
});
