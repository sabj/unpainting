import test from 'node:test';import assert from 'node:assert/strict';
import {plannedLineBackground,firstLaidStrokes} from './planned-line-background.mjs';
import {strengthFor} from './drawing-strength.mjs';
const p={K:[.2,.2,.2],S:[0,0,0]},paper=[252,251,248];
const doc={sheetMm:120,heightMm:90,strokes:[{seq:0,fitDark:.5,dark:.5,path:[[10,20],[100,20]],outline:[[[10,19.85],[100,19.85],[100,20.15],[10,20.15]]]}]};
test('the same faint line needs greater attenuation over a darker OWN planned wash, with zero load at zero contrast',()=>{
 const layers=t=>[{shapes:[{mix:[t],_runs:[0,120*90]}]}];
 const a=plannedLineBackground(layers(.1),[p],paper,120,90),b=plannedLineBackground(layers(.6),[p],paper,120,90);
 assert.ok(b.data[0]<a.data[0]);
 const d={kind:'pencil',contrast:10.7};const s0=strengthFor(doc,d,{long:360}),s1=strengthFor(doc,d,{long:360,background:a}),s2=strengthFor(doc,d,{long:360,background:b});
 assert.ok(s2.share>s1.share&&s1.share>s0.share);
 assert.ok(Math.abs(s2.predictedContrast-10.7)<.001);
 assert.equal(strengthFor(doc,{...d,contrast:0},{long:360,background:b}).share,0);
});
test('booked reserves stay paper and graded own washes supply spatially distinct optical backgrounds',()=>{
 const ids=Uint8Array.of(1,0,1,0),graded=Float32Array.of(.2,1,.8,1);
 const b=plannedLineBackground([{shapes:[{mix:[.5],amount:1,graded,ids,id:1,box:{x0:0,y0:0,x1:1,y1:1}}]}],[p],paper,2,2);
 assert.deepEqual([...b.data.slice(3,6)],paper);assert.deepEqual([...b.data.slice(9,12)],paper);assert.ok(b.data[6]<b.data[0]);
});

import {renderLayers} from '../src/physics/km.mjs';
import {MATERIAL_PROFILES} from '../src/physics/drawing-materials.mjs';
import {layVectors,inkForDarkness} from '../src/planner/drawing/ink-vectors.mjs';
import {labOf} from '../src/palette/colour.mjs';
test('a line calibrated against the booked wash reads its requested L* after an actual transparent KM glaze',()=>{
 const W=360,H=270,N=W*H,base=new Uint8Array(N*3);for(let i=0;i<N;i++)base.set(paper,i*3);
 const drawn={...doc,strokes:[{...doc.strokes[0],outline:[[[10,19.8],[100,19.8],[100,20.2],[10,20.2]]]}]};
 for(const profile of ['graphite-HB','sepia-ink'])for(const wash of [.15,.3]) {
  const kind=profile==='sepia-ink'?'ink':'pencil',request={kind,inkProfile:profile,contrast:10.7};
  const background=plannedLineBackground([{shapes:[{mix:[wash],_runs:[0,N]}]}],[p],paper,W,H);
  const strength=strengthFor(drawn,request,{long:360,paperRGB:paper,background});
  const pig=MATERIAL_PROFILES[profile].pigment,white=Uint8Array.of(255,255,255),dark=t=>{const rgb=renderLayers([[Float32Array.of(t)]],[pig],white,1,1);return 1-(rgb[0]+rgb[1]+rgb[2])/765;};
  const field=new Float32Array(N);layVectors({...drawn,strokes:drawn.strokes.map(s=>({...s,dark:s.fitDark*strength.share}))},field,W,H,120/W,inkForDarkness(dark));
  const zero=new Float32Array(N),washField=new Float32Array(N).fill(wash),after=renderLayers([[field,zero],[zero,washField]],[pig,p],base,N,1),i=60*W+180;
  const C=labOf(background.data,i,[255,255,255])[0]-labOf(after,i,[255,255,255])[0];
  assert.ok(Math.abs(C-10.7)<1.2,`${profile} wash ${wash}: ${C}`);
 }
});

test('future pencil on a darker background does not overcharge the opening phase',()=>{
 const opening=doc.strokes[0],later=Array.from({length:5},(_,i)=>({...opening,seq:i+1,path:[[10,60+i],[100,60+i]],outline:[[[10,59.85+i],[100,59.85+i],[100,60.15+i],[10,60.15+i]]]})),whole={...doc,strokes:[opening,...later]},schedule={opening:[opening],phases:[{strokes:later}]};
 const data=new Uint8Array(360*270*3);for(let y=0;y<270;y++)for(let x=0;x<360;x++)data.fill(y<120?230:110,(y*360+x)*3,(y*360+x+1)*3);
 const request={kind:'pencil',contrast:10.7},background={data,width:360,height:270};
 const first=strengthFor({...whole,strokes:firstLaidStrokes(whole,schedule)},request,{long:360,background}),all=strengthFor(whole,request,{long:360,background});
 assert.ok(first.share<all.share,'later dark-wash lines must not increase the opening dose');
 assert.ok(Math.abs(first.predictedContrast-10.7)<.001);
});
