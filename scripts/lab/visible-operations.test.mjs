import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {runTape} from '../../demos/lab/worker/live-tape.js';
import {applyHandOperation,footprint,footprintRect,handToolOperation} from '../../demos/lab/worker/operations.js';
import {makePaper} from '../../demos/lab/media/paper.js';
import {createSheet,liftResist} from '../../demos/lab/media/sheet.js';
import {PIGMENTS} from '../../demos/lab/media/pigments.js';
const fresh=()=>createSheet(makePaper(64,48,{seed:9}),[PIGMENTS[5]]);
const recording=marks=>({w:64,h:48,scale:10,brushes:[0],pens:[],brushOpts:[{radius:2,flat:true,capacity:20,variety:0}],penOpts:[],pigments:[PIGMENTS[5]],marks});
const api=sheet=>({sheet:()=>sheet,ready:async()=>true,begin:()=>{},end:()=>{},touch:async(p,r,fn)=>fn(),present:()=>{},progress:()=>{},mutate:async fn=>fn(),flow:()=>{}});

test('all recorded non-paint actions are named before mutation and have the actual area',async()=>{
 const sheet=fresh(),mask=Array.from(footprint(64,48,{x:20,y:20},{x:30,y:20},4));
 const marks=[{k:'r',m:mask},{k:'c',r:[0,640]},{k:'d',b:0,w:1,c:[.5]},{k:'y'},{k:'f'},{k:'b',m:mask,s:.8,p:.7},{k:'R'},{k:'c'}];
 const seen=[];
 await runTape(recording(marks),{...api(sheet),operation:async(e,apply)=>{
  seen.push(e.kind);assert.ok(e.label);
  if(e.kind==='mask'){assert.equal(sheet.resist,null);assert.deepEqual([...e.mask],mask);}
  if(e.kind==='unmask')assert.ok(sheet.resist);
  await apply();
  if(e.kind==='mask')assert.deepEqual([...sheet.resist],mask);
  if(e.kind==='unmask')assert.equal(sheet.resist,null);
 }});
 assert.deepEqual(seen,['mask','clip','dip','dry','flow','blot','unmask','unclip']);assert.equal(sheet.clip,null);
});

test('recorded large radii reach as far as the recorded radius',async()=>{
 const sheet=fresh();
 let farPaint=false,contacts=0;
 await runTape(recording([{k:'d',b:0,w:1,c:[.6]},{k:'s',b:0,lf:0,d:[[160,240,100,160],[460,240,100,160]]}]),{
 ...api(sheet),touch:async(points,reach,fn)=>{
  assert.ok(reach>=19,'reach must use the 16-cell recorded radius, not the 2-cell default');
  const before=sheet.G[0].slice();fn();
  for(let i=0;i<sheet.n;i++)if(sheet.G[0][i]!==before[i]&&Math.abs(Math.floor(i/64)-24)>8)farPaint=true;
  return null;
 },present:()=>{contacts++;}});
 assert.ok(farPaint,'wide paint lands well away from the path');assert.ok(contacts>0);
});

test('a fully clipped stroke changes no cell',async()=>{
 const sheet=fresh();sheet.clip=new Uint8Array(sheet.n);
 await runTape(recording([{k:'d',b:0,w:1,c:[.6]},{k:'s',b:0,d:[[160,240,100,100],[460,240,100,100]]}]),{
 ...api(sheet),touch:async(p,r,fn)=>{const before=[sheet.W.slice(),sheet.G[0].slice()];fn();assert.deepEqual([sheet.W,sheet.G[0]],before);return null;}
 });
});

test('hand masking persists across strokes; removal, blotting and lifting change only their area',()=>{
 const sheet=fresh(),a=footprint(64,48,{x:10,y:10},{x:20,y:10},3),b=footprint(64,48,{x:40,y:30},{x:50,y:30},3);
 applyHandOperation(sheet,'mask',a);applyHandOperation(sheet,'mask',b);
 assert.ok(sheet.resist[10*64+10]&&sheet.resist[30*64+40]);
 sheet.W.fill(2);sheet.M.fill(1);sheet.G[0].fill(1);sheet.P[0].fill(1);
 liftResist(sheet);assert.equal(sheet.resist,null);assert.equal(sheet.G[0][10*64+10],0);assert.equal(sheet.G[0][0],1);
 applyHandOperation(sheet,'blot',a);assert.equal(sheet.W[0],2);
 sheet.G[0].fill(1);sheet.P[0].fill(1);applyHandOperation(sheet,'lift',b);
 assert.ok(sheet.P[0][30*64+40]<1);assert.equal(sheet.P[0][0],1);
});

test('complete shipped live paintings preserve masks and their actual removal',()=>{
 const manifest=JSON.parse(fs.readFileSync(new URL('../../demos/lab/examples/recorded.json',import.meta.url)));
 let masked=0;
 for(const file of manifest.examples.flatMap(ex=>Object.values(ex.live??{}))){
  const tape=JSON.parse(gunzipSync(fs.readFileSync(new URL(`../../demos/lab/${file}`,import.meta.url))));
  assert.equal(tape.complete,true);
  const masks=tape.marks.filter(m=>m.k==='r').length,removals=tape.marks.filter(m=>m.k==='R').length;
  assert.equal(removals,masks,'every recorded mask has its actual removal');
  masked+=masks;
  assert.ok(tape.marks.some(m=>m.k==='y'),'the complete run includes drying');
 }
 assert.ok(masked>0,'the gallery exercises physical mask removal');
});

test('carrying on mid-stroke never deposits a lift bead at the unvisited endpoint',async()=>{
 const sheet=fresh();let running=true,touches=0,progress=0;
 const done=await runTape(recording([{k:'d',b:0,w:1,c:[.6]},{k:'s',b:0,d:[[100,240,100,30],[600,240,100,30]]}]),{
  ...api(sheet),ready:async()=>running,
  touch:async(p,r,fn)=>{touches++;fn();},present:()=>{running=false;},progress:()=>progress++
 });
 assert.equal(touches,1);assert.equal(done,0);assert.equal(progress,0);
 assert.equal(sheet.G[0][24*64+60],0,'the far endpoint was never visited');
});

test('the GPU hand blot and lift match the CPU tools',async t=>{
 const {create,globals}=await import('webgpu');Object.assign(globalThis,globals);
 const {openGpu}=await import('../../demos/lab/media/gpu/stepfull.js'),{LiveSheet}=await import('../../demos/lab/media/gpu/live-sheet.js');
 let device;try{({device}=await openGpu(create([])));}catch(e){if(process.env.GPU_REQUIRED==='1')throw e;return t.skip(e.message);}
 const {DEFAULTS}=await import('../../demos/lab/media/sheet.js');
 for(const kind of ['blot','lift'])for(const [a,b,r] of [[{x:20.2,y:15.5},{x:30,y:20},3.2],[{x:-2,y:0},{x:2,y:3},4]]){
  const cpu=fresh(),gpu=fresh();
  for(const sheet of [cpu,gpu]){
   sheet.W.fill(2);sheet.M.fill(1);sheet.G[0].fill(.7);sheet.P[0].fill(.9);sheet.D[0].fill(.2);sheet.s.fill(.3);
   sheet.resist=new Uint8Array(sheet.n);sheet.resist[15*64+20]=1;
  }
  const live=await LiveSheet.create(device,{sheet:gpu,O:DEFAULTS});
  applyHandOperation(cpu,kind,footprint(64,48,a,b,r));
  const local=await handToolOperation(gpu,live,kind,a,b,r);
  assert.equal(local.mask.length,footprintRect(64,48,a,b,r).reduce((w,v,i)=>i===2?v:i===3?w*v:w,0));
  const {fields}=await live.read();live.destroy();
  for(const name of ['W','s'])for(let i=0;i<cpu.n;i++)assert.ok(Math.abs(fields[name][i]-cpu[name][i])<1e-6,`${kind} ${name} ${i}`);
  for(const name of ['G','D','P'])for(let i=0;i<cpu.n;i++)assert.ok(Math.abs(fields[name][0][i]-cpu[name][0][i])<1e-6,`${kind} ${name} ${i}`);
  assert.deepEqual(fields.M,Uint8Array.from(cpu.M));
 }
 device.destroy();
});
test('a recorded fractional blot (thousandths) replays to the sheet it was recorded on; a binary one replays as before',async()=>{
 const {blot,tapeSheet,DEFAULTS}=await import('../../demos/lab/media/sheet.js');
 const wet=()=>{const sheet=fresh();sheet.W.fill(.4);sheet.M.fill(1);sheet.G[0].fill(.7);sheet.D[0].fill(.2);return sheet;};
 const live=wet(),tape=[],rect=[20,12,16,16],mask=new Float32Array(16*16);
 for(let y=0;y<16;y++)for(let x=0;x<16;x++)mask[y*16+x]=+Math.max(0,1-Math.hypot(x-7.5,y-7.5)/8).toFixed(3);
 const binary=Array.from(footprint(64,48,{x:48,y:36},{x:54,y:36},3));
 live._tape=true;tapeSheet(tape);
 try{blot(live,mask,{strength:.5,pigmentShare:.85,looseShare:[.6],rect});blot(live,Uint8Array.from(binary),{strength:.5,pigmentShare:.75});}finally{tapeSheet(null);}
 assert.deepEqual([tape[0].div,tape[1].div],[1000,undefined]);
 const replayed=wet();await runTape(recording(tape),api(replayed));
 for(const plane of [s=>s.W,s=>s.G[0],s=>s.D[0],s=>s.s])for(let i=0;i<live.n;i++)assert.ok(Math.abs(plane(live)[i]-plane(replayed)[i])<1e-4,`cell ${i}`);
 const partial=(12+3)*64+20+3,full=36*64+51;
 assert.ok(replayed.W[partial]>DEFAULTS.film+1e-3&&replayed.W[partial]<.4,'a partial contact wicks part of the free film');
 assert.ok(replayed.W[full]<=DEFAULTS.film+1e-6,'a strength-0.5 full contact wicks all the free film');
 assert.equal(replayed.D[0][full],Math.fround(.2),'without a loose share settled pigment stays');
 assert.ok(replayed.D[0][(12+8)*64+20+8]<.2*(1-.6*.8),'the recorded loose share is replayed');
});
test('localized mask extends film without resetting resistFrom and sends the GPU only real changes',async()=>{
 const sheet=fresh(),calls=[],live={setResist:()=>calls.push('resist')};
 const a={x:10,y:10},b={x:30,y:30};
 sheet.layers.push([new Float32Array(sheet.n)]);
 await handToolOperation(sheet,live,'mask',a,a,3);const from=sheet.resistFrom;
 await handToolOperation(sheet,live,'mask',a,a,3);assert.deepEqual(calls,[]);
 sheet.layers.push([new Float32Array(sheet.n)]);
 await handToolOperation(sheet,live,'mask',b,b,3);assert.equal(sheet.resistFrom,from);assert.deepEqual(calls,['resist']);
 sheet.G[0].fill(1);liftResist(sheet);assert.equal(sheet.G[0][10*64+10],0);assert.equal(sheet.G[0][30*64+30],0);assert.equal(sheet.G[0][0],1);
});

test('localized hand tools retain full-sheet mask geometry in recorded tapes',async()=>{
 const {tapeSheet}=await import('../../demos/lab/media/sheet.js');
 const sheet=fresh(),tape=[],a={x:8,y:10},b={x:14,y:12},mask=Array.from(footprint(64,48,a,b,3));
 sheet._tape=true;tapeSheet(tape);
 try{
  await handToolOperation(sheet,null,'mask',a,b,3);
  assert.deepEqual(tape[0],{k:'r',m:mask});
  await handToolOperation(sheet,null,'blot',a,b,3);
  assert.deepEqual(tape[1].m,mask);assert.equal(tape[1].k,'b');
 }finally{tapeSheet(null);}
});
