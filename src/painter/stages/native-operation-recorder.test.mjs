import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';
import {createNativeOperationRecorder,verifyNativeMarkCoverage} from './native-operation-recorder.mjs';
import {layVectorsOnSheet} from '../../planner/drawing/lay-vectors-sheet.mjs';
import {layVectors} from '../../planner/drawing/ink-vectors.mjs';
import {applyNativeOperation,playFilm} from '../../../demos/lab/targets/film.js';
import {makePaper} from '../../physics/paper.mjs';
import {createSheet,layersOf,dry,DEFAULTS as SHEET_DEFAULTS} from '../../physics/sheet.mjs';
// the GPU sheet has no pinned-edge feed (src/physics/edge-feed.mjs) and refuses one; these tests run both sheets without it
const DEFAULTS={...SHEET_DEFAULTS,edgeEvap:0};
import {createBrush,dip,stroke,recordMarks} from '../../physics/brush.mjs';
import {renderLayers} from '../../physics/km.mjs';
import {materialProfile,drawMaterial} from '../../planner/drawing/material-profiles.mjs';
import {makeInkRes} from '../../planner/drawing/ink-res.mjs';
import {drawFineMaterial} from '../../planner/config/fine-material.mjs';
import {tapeSheet} from '../../physics/sheet.mjs';
import {EpochCells} from '../../planner/config/epoch-cells.mjs';
import {frameFormat,encodeFrame} from '../../physics/frame-file.mjs';
import {framePolicy} from '../speed/frame-policy.mjs';
import {recordingPolicy} from './recording.mjs';
import {installDrawingExecution} from './drawing-execution.mjs';
import {installNativeRecording} from './sheet.mjs';
import {createFilmShooter} from './pen.mjs';
import {drawing} from './drawing.mjs';
import {paint} from './paint.mjs';
import {finalizeNativeRecording} from './finish.mjs';
// CPU-current observations can leave asynchronous pigment uploads queued. Drain
// them before terminating the worker, so Dawn is not torn down in shader creation.
function closeGpu(sheet){const link=sheet._gpu;if(!link)return;try{link.call({op:'idle'});}finally{link.close();}}
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const dir=t=>{const d=fs.mkdtempSync(path.join(os.tmpdir(),'native-operations-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));return d;};

test('exact GPU vector observations see each committed stroke and preserve the unobserved result', async () => {
 const {attachGpu}=await import('../../physics/gpu/link.mjs');
 const w=48,h=32,pigments=[materialProfile('black-ink').pigment];
 const doc={sheetMm:w,heightMm:h,strokes:[8,20].map((y,i)=>({seq:i,dark:.5,outline:[[[4,y],[42,y],[42,y+1],[4,y+1]]]}))};
 const run=observed=>{
  const sheet=createSheet(makePaper(w,h,{seed:17}),pigments),info=attachGpu(sheet,DEFAULTS,{mode:'on',log(){}}),frames=[];
  assert.equal(info.backend,'gpu');assert.equal(info.fallback,false);
  const view=()=>Buffer.from(renderLayers(layersOf(sheet),pigments,Buffer.alloc(w*h*3,255),w*h,1));
  try {
   layVectorsOnSheet(sheet,0,doc,w,h,1,d=>d,{afterStroke:observed?()=>frames.push(view()):null});
   return {pixels:view(),frames};
  } finally {closeGpu(sheet);}
 };
 const off=run(false),on=run(true);
 assert.deepEqual(on.pixels,off.pixels);assert.equal(on.frames.length,2);
 assert.notDeepEqual(on.frames[0],on.frames[1]);assert.deepEqual(on.frames[1],on.pixels);
});

test('fine exact vectors are visible before their grouped carry, without changing the final material', () => {
 const w=24,h=16,pigments=[materialProfile('black-ink').pigment];
 const doc={sheetMm:w,heightMm:h,strokes:[4,10].map((y,i)=>({seq:i,dark:.5,outline:[[[3,y],[20,y],[20,y+1],[3,y+1]]]}))};
 const run=observe=>{
  const main=createSheet(makePaper(w,h,{seed:19}),pigments),fine=makeInkRes({N:2,W2:w,H2:h,paperOpts:{seed:19},pigments,main}),frames=[];
  const view=()=>main._gpu?gpuPicture(main,fine,255):fine.compose(renderLayers(layersOf(main),pigments,Buffer.alloc(w*h*3,255),w*h,1));
  layVectors(doc,fine.fine.D[0],w*2,h*2,.5,d=>d,{each:observe?()=>{fine.changed();frames.push(view());}:null});
  fine.changed();fine.carry();
  return {pixels:view(),frames,D:fine.fine.D,main:main.D};
 };
 const off=run(false),on=run(true);
 assert.deepEqual(on.pixels,off.pixels);assert.deepEqual(on.D,off.D);assert.deepEqual(on.main,off.main);
 assert.equal(on.frames.length,2);assert.notDeepEqual(on.frames[0],on.frames[1]);
});
async function reconstruct(directory){
 const manifest=JSON.parse(fs.readFileSync(path.join(directory,'operations.json')));assert.equal(manifest.complete,true);
 const rgb=new Uint8Array(manifest.width*manifest.height*3);let prior=null;
 for(const [index,event]of manifest.events.entries()){
  assert.equal(event.index,index);assert.equal(event.previousSHA256,prior);
  let decoded=null;if(event.file){const bytes=fs.readFileSync(path.join(directory,event.file));assert.equal(hash(bytes),event.payloadSHA256);decoded=await sharp(bytes).raw().toBuffer();}
  applyNativeOperation(rgb,manifest.width,manifest.height,event,decoded);prior=hash(rgb);assert.equal(prior,event.pixelSHA256);
 }
 return {manifest,rgb};
}
test('lossless native rectangles, unchanged events, final keyframe and ordered backpressure',async t=>{
 const directory=dir(t),width=64,height=48,writer=createNativeOperationRecorder({directory,width,height,diskFloor:0});
 const rgb=Buffer.alloc(width*height*3,241);writer.capture(rgb,{operation:'initial'});writer.capture(rgb,{operation:'unchanged'});
 for(let i=0;i<12;i++){rgb[i*33]=i;writer.capture(rgb,{operation:'mark',ordinal:i});}
 writer.finish(rgb);const {manifest,rgb:actual}=await reconstruct(directory);assert.deepEqual(Buffer.from(actual),rgb);assert.equal(manifest.events.length,15);assert.equal(manifest.events[1].file,null);assert.equal(manifest.events.at(-1).keyframe,true);const film=JSON.parse(fs.readFileSync(path.join(directory,'film.json')));assert.equal(film.operationCount,15);assert.equal(film.keyframes.at(-1).fraction,1);assert(manifest.events.slice(2,-1).some(e=>e.rectangle.width<width||e.rectangle.height<height));
 assert.throws(()=>writer.capture(rgb),/closed/);
});
test('a disk that fills up while a painting is made does not end its recording until little is left',async t=>{
 const {bavail,bsize}=fs.statfsSync(dir(t)),free=bavail*bsize;if(free<4*1024**3){t.skip('under 4 GB free here');return;}
 const directory=dir(t),width=8,height=4,rgb=Buffer.alloc(width*height*3,240),ballast=path.join(directory,'ballast');
 // it starts with a little more than its floor free; then something else takes more than the difference
 const writer=createNativeOperationRecorder({directory:path.join(directory,'rec'),width,height,diskFloor:free-64*1024**2});writer.capture(rgb,{operation:'initial'});
 fs.writeFileSync(ballast,Buffer.alloc(96*1024**2,7));rgb[10]=45;writer.capture(rgb,{operation:'brush'});writer.finish(rgb);
 assert.equal((await reconstruct(path.join(directory,'rec'))).manifest.complete,true);
});
test('invalid dimensions, existing output and capacity/floor errors fail loudly',t=>{
 const directory=dir(t);assert.throws(()=>createNativeOperationRecorder({directory,width:0,height:4}),/dimensions/);
 assert.throws(()=>createNativeOperationRecorder({directory,width:16,height:16,diskFloor:0,byteCap:1}),/cap/);
 const other=dir(t);assert.throws(()=>createNativeOperationRecorder({directory:other,width:16,height:16,diskFloor:Number.MAX_SAFE_INTEGER}),/floor reached: [\d.]+ GB free, \d+ GB needed to start/);
 const saved=dir(t),w=createNativeOperationRecorder({directory:saved,width:2,height:2,diskFloor:0});w.finish(Buffer.alloc(12));const before=fs.readFileSync(path.join(saved,'operations.json'));
 assert.throws(()=>createNativeOperationRecorder({directory:saved,width:2,height:2,diskFloor:0}),/already exists/);assert.deepEqual(fs.readFileSync(path.join(saved,'operations.json')),before);
});
test('abort preserves incomplete evidence and rectangle decoder rejects malformed input',t=>{
 const directory=dir(t),w=createNativeOperationRecorder({directory,width:2,height:2,diskFloor:0});w.capture(Buffer.alloc(12),{operation:'initial'});w.abort('strict material failure');const m=JSON.parse(fs.readFileSync(path.join(directory,'operations.json')));assert.equal(m.complete,false);assert.equal(m.events.length,1);assert.match(m.error,/material/);
 assert.throws(()=>applyNativeOperation(new Uint8Array(12),2,2,{rectangle:{x:1,y:0,width:2,height:1},encoding:'replace'},new Uint8Array(6)),/rectangle/);
});
test('actual brush, graphite, drying and layer observations preserve physical output exactly',async t=>{
 const width=32,height=24,pigments=[materialProfile('graphite-HB').pigment],directory=dir(t);
 function run(record){
  const sheet=createSheet(makePaper(width,height,{seed:7}),pigments),base=Buffer.alloc(width*height*3,248),view=()=>renderLayers(layersOf(sheet),pigments,base,width*height,1);
  const writer=record?createNativeOperationRecorder({directory,width,height,diskFloor:0}):null;
  const capture=operation=>writer?.capture(view(),{operation});capture('initial');
  const brush=createBrush({radius:2,flat:true,capacity:10,seed:9});dip(brush,{water:.7,conc:[.3]});stroke(brush,sheet,[{x:3,y:5,p:.6},{x:25,y:15,p:.8}],{upright:'sweep'});capture('brush');
  dry(sheet,30000,DEFAULTS,{levelMax:90,dt:14,analyticTail:true});capture('dry');
  drawMaterial(sheet,[{points:[{x:4,y:19,s:.5},{x:25,y:20,s:.6}]},{points:[{x:5,y:3,s:.6},{x:25,y:5,s:.7}]}],new Float32Array(width*height),width,height,{medium:'graphite-HB',mmPerCell:1,O:DEFAULTS,afterStroke:record?()=>capture('graphite'):undefined});capture('layer');writer?.finish(view());
  return {sheet,pixels:view()};
 }
 const off=run(false),on=run(true);assert.deepEqual(on.pixels,off.pixels);for(const k of ['W','s','G','P','D','layers'])assert.deepEqual(on.sheet[k],off.sheet[k],k);
 const {manifest,rgb}=await reconstruct(directory);assert.deepEqual(Buffer.from(rgb),Buffer.from(on.pixels));assert.deepEqual(manifest.events.map(e=>e.operation),['initial','brush','dry','graphite','graphite','layer','final']);
});
test('fine ink captures each deposited gesture with fresh native rendering and unchanged physical state',async t=>{
 const w=30,h=20,pigments=[materialProfile('drawing-ink').pigment],directory=dir(t);
 function run(record){
  const main=createSheet(makePaper(w,h,{seed:9}),pigments),fine=makeInkRes({N:2,W2:w,H2:h,paperOpts:{seed:9},pigments,main});
  for(let i=0;i<main.n;i++){main.W[i]=.03;main.s[i]=.03;main.M[i]=main.ever[i]=1;}
  const writer=record?createNativeOperationRecorder({directory,width:w*2,height:h*2,diskFloor:0}):null,view=()=>fine.compose(renderLayers(layersOf(main),pigments,Buffer.alloc(w*h*3,255),w*h,1));
  writer?.capture(view(),{operation:'initial'});
  drawFineMaterial(fine,[7,13].map(y=>({points:[{x:3,y,s:.6,nw:.8},{x:22,y,s:.6,nw:.8}]})),{w,h,medium:'drawing-ink',sourceInk:true,mmPerCell:.25,O:DEFAULTS,...(record?{afterStroke:()=>writer.capture(view(),{operation:'ink'}),afterDry:()=>writer.capture(view(),{operation:'drawing-dry'})}:{})});
  writer?.finish(view());return {main,fine,pixels:view()};
 }
 const off=run(false),on=run(true);assert.deepEqual(on.pixels,off.pixels);for(const k of ['W','s','G','P','D','layers']){assert.deepEqual(on.main[k],off.main[k]);assert.deepEqual(on.fine.fine[k],off.fine.fine[k]);}
 const {manifest,rgb}=await reconstruct(directory);assert.deepEqual(Buffer.from(rgb),Buffer.from(on.pixels));assert.deepEqual(manifest.events.map(e=>e.operation),['initial','drawing-dry','ink','drawing-dry','ink','final']);const inkEvents=manifest.events.filter(e=>e.operation==='ink');assert.notEqual(inkEvents[0].pixelSHA256,inkEvents[1].pixelSHA256);
});

// Without a GPU the test is skipped and says so (GPU_REQUIRED=1: it fails instead). Time limit: 4 s idle, over the old 120 s
// when the GPU and the processors are shared with other work; a hang is still caught.
// A GPU sheet's picture as the painter takes it (sheet.mjs picture): composed on the GPU, the fine ink included.
function gpuPicture(sheet,fine,grey){
 const under=Object.assign(new Float64Array(sheet.n*3).fill(grey/255),{_immutable:true});
 sheet._gpu.initOptical(sheet,null);return Buffer.from(sheet._gpu.opticalFrame(sheet,under,{wet:null,ink:fine.version()}).buffer);
}
test('GPU recording parity through brush, fine carry, drawing dry and graphite', {skip:process.platform!=='darwin'&&'GPU recording parity is checked on macOS only',timeout:600000},async t=>{
 const {attachGpu}=await import('../../physics/gpu/link.mjs');
 const {coherent,step}=await import('../../physics/sheet.mjs');
 {const probe=createSheet(makePaper(8,8,{seed:15}),[materialProfile('graphite-HB').pigment]);let info;
  try{info=attachGpu(probe,DEFAULTS,{mode:'on',log:()=>{}});}catch(e){if(process.env.GPU_REQUIRED==='1')throw e;t.skip(`no GPU: ${e.message}`);return;}
  finally{closeGpu(probe);}
  if(info.backend!=='gpu'){if(process.env.GPU_REQUIRED==='1')assert.fail(`no GPU: ${info.reason}`);t.skip(`no GPU: ${info.reason}`);return;}}
 const width=48,height=32,pigments=[materialProfile('graphite-HB').pigment,materialProfile('drawing-ink').pigment],directory=dir(t);
 function run(record){
  const sheet=createSheet(makePaper(width,height,{seed:15}),pigments),info=attachGpu(sheet,DEFAULTS,{mode:'on',log:()=>{}});assert.equal(info.backend,'gpu');assert.equal(info.fallback,false);
  const fine=makeInkRes({N:2,W2:width,H2:height,paperOpts:{seed:15},pigments,main:sheet,inkAt:1});
  const view=()=>gpuPicture(sheet,fine,248);
  const writer=record?createNativeOperationRecorder({directory,width:width*2,height:height*2,diskFloor:10*1024**3}):null;
  const capture=operation=>writer?.capture(view(),{operation});
  if(record)for(const name of ['wet','carry','settle']){const original=fine[name];fine[name]=(...args)=>{const value=original(...args);capture('ink-'+name);return value;};}
  try{
   capture('initial');const brush=createBrush({model:'section',radius:3,flat:true,capacity:10,seed:17});dip(brush,{water:.7,conc:[.3,0]});stroke(brush,sheet,[{x:4,y:6,p:.6},{x:39,y:17,p:.8}],{upright:'sweep'});capture('brush');step(sheet,DEFAULTS);
   drawFineMaterial(fine,[10,17].map(y=>({points:[{x:4,y,s:.6,nw:.8},{x:39,y,s:.6,nw:.8}]})),{w:width,h:height,medium:'drawing-ink',sourceInk:true,mmPerCell:.25,O:DEFAULTS,...(record?{afterStroke:()=>capture('ink'),afterDry:()=>capture('drawing-dry')}:{})});
   dry(sheet,30000,DEFAULTS,{levelMax:90,dt:14,analyticTail:true});capture('dry');fine.settle();
   drawMaterial(sheet,[{points:[{x:5,y:25,s:.6},{x:38,y:26,s:.7}]}],new Float32Array(sheet.n),width,height,{medium:'graphite-HB',mmPerCell:1,O:DEFAULTS,...(record?{afterStroke:()=>capture('graphite'),afterDry:()=>capture('drawing-dry')}:{})});capture('layer');
   const pixels=view();writer?.finish(pixels);coherent(sheet);return {pixels,fields:Object.fromEntries(['W','s','G','P','D','layers'].map(k=>[k,structuredClone(sheet[k])])),fineFields:fine.exportState().fields};
  }finally{closeGpu(sheet);}
 }
 const off=run(false),on=run(true);assert.deepEqual(on.pixels,off.pixels);assert.deepEqual(on.fields,off.fields);assert.deepEqual(on.fineFields,off.fineFields);
 const {manifest,rgb}=await reconstruct(directory);assert.deepEqual(Buffer.from(rgb),Buffer.from(on.pixels));const kinds=manifest.events.map(e=>e.operation);for(const kind of ['brush','ink','ink-carry','ink-wet','ink-settle','drawing-dry','graphite','dry','layer','final'])assert(kinds.includes(kind),kind);
});

test('completion refuses any physical tape mark absent from native observations',()=>{
 const tape=[{k:'s'},{k:'P'},{k:'g'},{k:'y'}];assert.deepEqual(verifyNativeMarkCoverage(tape,{brush:1,ink:1,graphite:1}),{brush:1,ink:1,graphite:1});
 assert.throws(()=>verifyNativeMarkCoverage(tape,{brush:0,ink:1,graphite:1}),/Incomplete native recording: brush/);
 assert.throws(()=>verifyNativeMarkCoverage(tape,{brush:1,ink:1,graphite:2}),/Incomplete native recording: graphite/);
});

test('saved native prefix resumes complete chronology, verifies payloads and preserves final bytes',async t=>{
 const directory=dir(t),snapshot=path.join(dir(t),'prefix'),out=dir(t),rgb=Buffer.alloc(96,240);
 const a=createNativeOperationRecorder({directory,width:8,height:4,diskFloor:0});a.capture(rgb,{operation:'initial'});rgb[10]=45;a.capture(rgb,{operation:'ink'});a.checkpoint(snapshot);a.abort('saved boundary');
 const b=createNativeOperationRecorder({directory:out,width:8,height:4,diskFloor:0,resumeFrom:snapshot});rgb[42]=56;b.capture(rgb,{operation:'brush'});b.finish(rgb);
 const result=await reconstruct(out);assert.deepEqual(Buffer.from(result.rgb),rgb);assert.deepEqual(result.manifest.events.map(e=>e.operation),['initial','ink','brush','final']);assert(result.manifest.events.every((e,i,a)=>!i||e.elapsedMs>=a[i-1].elapsedMs));
 fs.writeFileSync(path.join(snapshot,'resume-frame.png'),Buffer.from('bad'));
 assert.throws(()=>createNativeOperationRecorder({directory:dir(t),width:8,height:4,diskFloor:0,resumeFrom:snapshot}),/Native recording failed/);
});


test('refill boundaries capture every physical ink segment without changing gesture audits or state',async t=>{
 const {attachGpu}=await import('../../physics/gpu/link.mjs');
 const {coherent}=await import('../../physics/sheet.mjs');
 const w=80,h=30,pigments=[materialProfile('drawing-ink').pigment],directory=dir(t);
 function run(record){
  const tape=recordMarks(true),main=createSheet(makePaper(w,h,{seed:19}),pigments);main._tape=true;
  if(process.platform==='darwin'){const info=attachGpu(main,DEFAULTS,{mode:'on',log:()=>{}});assert.equal(info.backend,'gpu');assert.equal(info.fallback,false);}
  const fine=makeInkRes({N:2,W2:w,H2:h,paperOpts:{seed:19},pigments,main}),audit=[],segments=[],gestureCallbacks=[];
  const view=()=>main._gpu?gpuPicture(main,fine,255):fine.compose(renderLayers(layersOf(main),pigments,Buffer.alloc(w*h*3,255),w*h,1));
  const writer=record?createNativeOperationRecorder({directory,width:w*2,height:h*2,diskFloor:0}):null;
  writer?.capture(view(),{operation:'initial'});
  try{
   drawFineMaterial(fine,[{points:[{x:3,y:12,s:.6,nw:.8},{x:74,y:12,s:.6,nw:.8}]}],{w,h,medium:'drawing-ink',sourceInk:true,mmPerCell:.25,O:DEFAULTS,pen:{reservoir:2},audit,afterStroke:e=>gestureCallbacks.push(e.reloads),...(record?{afterSegment:e=>{segments.push({reason:e.reason,pixels:Buffer.from(view())});writer.capture(view(),{operation:'ink',reason:e.reason});}}:{})});
   const pixels=Buffer.from(view());writer?.finish(pixels);coherent(main);
   return {pixels,tape:structuredClone(tape),audit,segments,gestureCallbacks,fields:fine.exportState().fields,mainFields:Object.fromEntries(['W','s','G','P','D','layers'].map(k=>[k,structuredClone(main[k])]))};
  }finally{recordMarks(false);closeGpu(main);}
 }
 const off=run(false),on=run(true);assert.deepEqual(on.pixels,off.pixels);assert.deepEqual(on.tape,off.tape);assert.deepEqual(on.fields,off.fields);assert.deepEqual(on.mainFields,off.mainFields);assert.deepEqual(on.audit,off.audit);assert.deepEqual(on.gestureCallbacks,off.gestureCallbacks);assert.equal(on.gestureCallbacks.length,1);
 const penMarks=on.tape.filter(m=>m.k==='P');assert(penMarks.length>1,'fixture must refill inside one gesture');assert.equal(new Set(penMarks.map(m=>m.gestureId)).size,1);assert.equal(on.segments.length,penMarks.length);assert.equal(on.segments.at(-1).reason,'gesture-end');assert(on.segments.slice(0,-1).every(e=>e.reason==='refill'));
 assert.equal(on.audit[0].reloadsWithinStroke,penMarks.length-1);for(let i=1;i<on.segments.length;i++)assert.notEqual(hash(on.segments[i-1].pixels),hash(on.segments[i].pixels),'each completed segment must deposit visible ink');
 verifyNativeMarkCoverage(on.tape,{ink:on.segments.length,brush:0,graphite:0});
 const {manifest,rgb}=await reconstruct(directory);assert.deepEqual(Buffer.from(rgb),on.pixels);assert.deepEqual(manifest.events.filter(e=>e.operation==='ink').map(e=>e.pixelSHA256),on.segments.map(e=>hash(e.pixels)));
});

test('empty first refill segment remains an explicit unchanged native event',async t=>{
 const w=30,h=20,pigments=[materialProfile('drawing-ink').pigment],sheet=createSheet(makePaper(w,h,{seed:4}),pigments),directory=dir(t),tape=recordMarks(true);sheet._tape=true;
 const view=()=>renderLayers(layersOf(sheet),pigments,Buffer.alloc(w*h*3,255),w*h,1),writer=createNativeOperationRecorder({directory,width:w,height:h,diskFloor:0});
 writer.capture(view(),{operation:'initial'});let segments=0,gestures=0;
 try{
  drawMaterial(sheet,[{points:[{x:3,y:10,s:.6},{x:25,y:10,s:.6}]}],new Float32Array(w*h),w,h,{medium:'drawing-ink',mmPerCell:.25,sourceInk:true,O:DEFAULTS,beforeStroke:({pen})=>{pen.ink=0;pen.drop=0;},afterSegment:e=>{segments++;writer.capture(view(),{operation:'ink',reason:e.reason});},afterStroke:()=>gestures++});
  writer.finish(view());verifyNativeMarkCoverage(tape,{ink:segments,brush:0,graphite:0});assert.equal(gestures,1);assert.equal(segments,2);
  const {manifest}=await reconstruct(directory);assert.equal(manifest.events[1].reason,'refill');assert.equal(manifest.events[1].file,null);assert.equal(manifest.events[1].pixelSHA256,manifest.events[0].pixelSHA256);assert.notEqual(manifest.events[2].pixelSHA256,manifest.events[1].pixelSHA256);
 }finally{recordMarks(false);}
});

test('native player awaits each exact native surface and rejects invalid seeks before fetching',async t=>{
 const directory=dir(t),width=8,height=4,rgb=Buffer.alloc(width*height*3,240),writer=createNativeOperationRecorder({directory,width,height,diskFloor:0});
 writer.capture(rgb,{operation:'initial'});writer.capture(rgb,{operation:'unchanged'});rgb[9]=25;writer.capture(rgb,{operation:'ink'});writer.finish(rgb);
 const manifest=JSON.parse(fs.readFileSync(path.join(directory,'operations.json'))),saved=new Map(['fetch','OffscreenCanvas','ImageData','createImageBitmap'].map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)]));
 t.after(()=>{for(const [k,d]of saved)if(d)Object.defineProperty(globalThis,k,d);else delete globalThis[k];});
 class Canvas{
  constructor(w,h){this.width=w;this.height=h;this.pixels=new Uint8ClampedArray(w*h*4);}
  getContext(){const c=this;return {putImageData(image){c.pixels=new Uint8ClampedArray(image.data);},getImageData(){return {data:new Uint8ClampedArray(c.pixels)};},fillRect(){},drawImage(image){c.pixels=new Uint8ClampedArray(image.pixels??image.data);}};}
 }
 let requests=0;
 globalThis.OffscreenCanvas=Canvas;globalThis.ImageData=class{constructor(data,w,h){this.data=data;this.width=w;this.height=h;}};
 globalThis.createImageBitmap=async blob=>{const d=await sharp(Buffer.from(await blob.arrayBuffer())).ensureAlpha().raw().toBuffer({resolveWithObject:true});return {width:d.info.width,height:d.info.height,data:d.data,close(){}};};
 globalThis.fetch=async url=>{requests++;const name=path.basename(new URL(url).pathname);if(name==='operations.json')return {ok:true,json:async()=>manifest};const b=fs.readFileSync(path.join(directory,name));return {ok:true,arrayBuffer:async()=>b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength)};};
 const film={operations:'https://fixture.invalid/operations.json'},options={progress:()=>{},skipped:()=>true,alive:()=>true};
 const surfaceRGB=surface=>{const a=surface.getContext('2d').getImageData().data,b=Buffer.alloc(a.length/4*3);for(let i=0,j=0;i<a.length;i+=4,j+=3){b[j]=a[i];b[j+1]=a[i+1];b[j+2]=a[i+2];}return b;};
 const order=[];
 const result=await playFilm(film,new Canvas(40,30),40,30,{...options,onFrame:async(surface,event)=>{
  order.push('start'+event.index);assert.equal(surface.width,width);assert.equal(surface.height,height);assert.equal(hash(surfaceRGB(surface)),event.pixelSHA256);
  await new Promise(resolve=>setTimeout(resolve,5));assert.equal(hash(surfaceRGB(surface)),event.pixelSHA256,'surface cannot advance before consumer finishes');order.push('end'+event.index);
 }});
 assert.deepEqual(order,manifest.events.flatMap(e=>['start'+e.index,'end'+e.index]));assert.deepEqual(surfaceRGB(result.final),rgb);
 const without=await playFilm(film,new Canvas(40,30),40,30,options);assert.deepEqual(surfaceRGB(without.final),rgb);
 for(const seek of [0,.5,1]){const seen=[];await playFilm(film,new Canvas(40,30),40,30,{...options,seek,onFrame:(_,e)=>seen.push(e.index)});assert.equal(seen[0],Math.floor(seek*(manifest.events.length-1)));assert.equal(seen.at(-1),manifest.events.length-1);}
 const before=requests;for(const seek of [NaN,Infinity,-Infinity,-.1,1.1])await assert.rejects(()=>playFilm(film,null,40,30,{...options,seek}),/seek must be finite/);assert.equal(requests,before);
 let rejected=0;await assert.rejects(()=>playFilm(film,new Canvas(40,30),40,30,{...options,onFrame:async()=>{rejected++;throw Error('consumer failed');}}),/consumer failed/);assert.equal(rejected,1);
});

// GpuLink.recordSnap's answer made on the CPU: the engine keeps the last frame it was asked for and sends the box of pixels
// that differ (frame-post-gpu.mjs FrameDelta), packed row by row. It runs in its own thread in a painting; here the boxes
// are posted on this one, some before the recorder is told of the capture and some after.
function fakeEngineDelta(mirror,rgb,width,height){
 let x0=width,x1=0,y0=height,y1=0;
 for(let p=0;p<width*height;p++)if(rgb[3*p]!==mirror[3*p]||rgb[3*p+1]!==mirror[3*p+1]||rgb[3*p+2]!==mirror[3*p+2]){const x=p%width,y=(p-x)/width;x0=Math.min(x0,x);x1=Math.max(x1,x+1);y0=Math.min(y0,y);y1=Math.max(y1,y+1);}
 rgb.copy(mirror);
 if(x1<=x0)return {rect:null,rgb:new Uint8Array(0)};
 const rect={x:x0,y:y0,width:x1-x0,height:y1-y0},out=new Uint8Array(rect.width*rect.height*3);
 for(let y=0;y<rect.height;y++)out.set(rgb.subarray(((y0+y)*width+x0)*3,((y0+y)*width+x1)*3),y*rect.width*3);
 return {rect,rgb:out};
}
test('GPU captures sent as changed boxes write the same record as whole frames, around film captures and the final frame',async t=>{
 const {MessageChannel}=await import('node:worker_threads');
 const width=40,height=30,frames=[],rgb=Buffer.alloc(width*height*3,233);
 frames.push(['gpu',Buffer.from(rgb)]);frames.push(['gpu',Buffer.from(rgb)]);
 for(let i=0;i<6;i++){for(let j=0;j<5;j++)rgb[(i*97+j*131)%rgb.length]=(i*31+j*7)%256;frames.push([i===3?'cpu':'gpu',Buffer.from(rgb)]);}
 frames.push(['gpu',Buffer.from(rgb)]);rgb[3*(width*height-1)]^=1;frames.push(['gpu',Buffer.from(rgb)]);
 const whole=dir(t),boxed=dir(t),{port1,port2}=new MessageChannel(),mirror=Buffer.alloc(width*height*3);
 const plain=createNativeOperationRecorder({directory:whole,width,height,diskFloor:0}),gpu=createNativeOperationRecorder({directory:boxed,width,height,diskFloor:0,gpuPort:port2});
 let id=0;
 for(const [kind,frame] of frames){
  plain.capture(frame,{operation:kind});
  if(kind==='cpu')gpu.capture(frame,{operation:kind});
  else{const d=fakeEngineDelta(mirror,frame,width,height),at=++id,send=()=>port1.postMessage({id:at,...d},[d.rgb.buffer]);if(at%2)send();gpu.captureGpu(at,{operation:kind});if(!(at%2))send();}
 }
 plain.finish(rgb);gpu.finish(rgb);port1.close();
 const a=await reconstruct(whole),b=await reconstruct(boxed);
 assert.deepEqual(Buffer.from(b.rgb),rgb);
 const strip=e=>{const {elapsedMs,...rest}=e;return rest;};
 assert.deepEqual(b.manifest.events.map(strip),a.manifest.events.map(strip));
 assert.equal(a.manifest.events[1].rectangle,null);assert.equal(b.manifest.events.length,frames.length+1);
 for(const e of a.manifest.events)if(e.file)assert.deepEqual(fs.readFileSync(path.join(boxed,e.file)),fs.readFileSync(path.join(whole,e.file)));
});
test('a GPU capture failure reaches the painter instead of a hang',async t=>{
 const {MessageChannel}=await import('node:worker_threads');
 const directory=dir(t),{port1,port2}=new MessageChannel(),w=createNativeOperationRecorder({directory,width:2,height:2,diskFloor:0,gpuPort:port2,timeoutMs:20000});
 w.captureGpu(1,{operation:'initial'});port1.postMessage({error:'GPU device error: lost'});
 assert.throws(()=>w.finish(Buffer.alloc(12)),/lost/);port1.close();
});

// The painter's GPU path (sheet.mjs recordPicture): each operation's picture composed and compared on the GPU
// (GpuLink.recordSnap), only the changed box sent to the recorder. Its record must be the whole-frame record's, byte for byte.
test('GPU-compared captures write the same recording as whole GPU pictures', {skip:process.platform!=='darwin'&&'GPU recording parity is checked on macOS only',timeout:600000},async t=>{
 const {attachGpu}=await import('../../physics/gpu/link.mjs');
 const {MessageChannel}=await import('node:worker_threads');
 const width=48,height=32,pigments=[materialProfile('graphite-HB').pigment,materialProfile('drawing-ink').pigment],whole=dir(t),boxed=dir(t);
 const sheet=createSheet(makePaper(width,height,{seed:15}),pigments);let info;
 try{info=attachGpu(sheet,DEFAULTS,{mode:'on',log:()=>{}});}catch(e){if(process.env.GPU_REQUIRED==='1')throw e;t.skip(`no GPU: ${e.message}`);return;}
 if(info.backend!=='gpu'){closeGpu(sheet);if(process.env.GPU_REQUIRED==='1')assert.fail(`no GPU: ${info.reason}`);t.skip(`no GPU: ${info.reason}`);return;}
 const link=sheet._gpu,fine=makeInkRes({N:2,W2:width,H2:height,paperOpts:{seed:15},pigments,main:sheet,inkAt:1});
 const under=Object.assign(new Float64Array(sheet.n*3).fill(248/255),{_immutable:true}),{port1,port2}=new MessageChannel();
 link.recordPort(port1);
 const a=createNativeOperationRecorder({directory:whole,width:width*2,height:height*2,diskFloor:0}),b=createNativeOperationRecorder({directory:boxed,width:width*2,height:height*2,diskFloor:0,gpuPort:port2});
 let id=0;
 const capture=operation=>{a.capture(gpuPicture(sheet,fine,248),{operation});link.initOptical(sheet,null);link.recordSnap(sheet,++id,under,{wet:null,ink:fine.version()});b.captureGpu(id,{operation});};
 try{
  capture('initial');capture('unchanged');
  const brush=createBrush({model:'section',radius:3,flat:true,capacity:10,seed:17});dip(brush,{water:.7,conc:[.3,0]});stroke(brush,sheet,[{x:4,y:6,p:.6},{x:39,y:17,p:.8}],{upright:'sweep'});capture('brush');
  drawFineMaterial(fine,[10,17].map(y=>({points:[{x:4,y,s:.6,nw:.8},{x:39,y,s:.6,nw:.8}]})),{w:width,h:height,medium:'drawing-ink',sourceInk:true,mmPerCell:.25,O:DEFAULTS,afterStroke:()=>capture('ink'),afterDry:()=>capture('drawing-dry')});
  dry(sheet,30000,DEFAULTS,{levelMax:90,dt:14,analyticTail:true});capture('dry');
  const pixels=gpuPicture(sheet,fine,248);a.finish(pixels);b.finish(pixels);
 }finally{closeGpu(sheet);port1.close();}
 const ra=await reconstruct(whole),rb=await reconstruct(boxed),strip=({elapsedMs,...e})=>e;
 assert.deepEqual(rb.manifest.events.map(strip),ra.manifest.events.map(strip));assert.deepEqual(Buffer.from(rb.rgb),Buffer.from(ra.rgb));
 assert.equal(ra.manifest.events[1].rectangle,null);
});

function vectorStrip(seq,y,medium,dark){
 return {seq,dark,fitDark:dark,part:'outline',medium,path:[[4,y],[28,y]],outline:[[[4,y-.5],[28,y-.5],[28,y+.5],[4,y+.5]]]};
}

function makeVectorStageFixture(inputsDir,outDir,{recording='medium',resumestate='',resumeAt=null,closingStrokes=null,makeRecordLink=null}={}){
 fs.mkdirSync(inputsDir,{recursive:true});fs.mkdirSync(outDir,{recursive:true});
 const w=32,h=24,n=w*h,paperOpts={seed:23},stem=path.join(inputsDir,'opening'),closingStem=path.join(inputsDir,'closing'),imgFile=path.join(inputsDir,'src.png');
 const openingDoc={medium:'ink',sheetMm:w,heightMm:h,chosen:'lines edit',strokes:[vectorStrip(1,5,'graphite',.35),vectorStrip(2,9,'graphite',.35),vectorStrip(3,13,'ink',.6),vectorStrip(4,17,'ink',.6),vectorStrip(5,21,'ink',.6)]};
 fs.writeFileSync(`${stem}-vectors.json`,JSON.stringify(openingDoc));
 fs.writeFileSync(`${stem}-lines.json`,JSON.stringify({medium:'ink',lines:[]}));
 if(closingStrokes){
  fs.writeFileSync(`${closingStem}-vectors.json`,JSON.stringify({medium:'ink',sheetMm:w,heightMm:h,chosen:'lines edit',strokes:closingStrokes}));
  fs.writeFileSync(`${closingStem}-lines.json`,JSON.stringify({medium:'ink',lines:[]}));
 }
 fs.writeFileSync(imgFile,Buffer.from('stub'));
 const washPig={name:'wash-grey',K:Float64Array.of(.25,.22,.2),S:Float64Array.of(0,0,0)},inkPig=materialProfile('black-ink').pigment,graphitePig=materialProfile('graphite-HB').pigment;
 const PIGS=[washPig],SHEET_PIGS=[washPig,inkPig,graphitePig],GRAPHITE_AT=2;
 const sheet=createSheet(makePaper(w,h,paperOpts),SHEET_PIGS);
 const MARKTAPE=recordMarks(true);sheet._tape=true;tapeSheet(MARKTAPE);
 const INKRES=makeInkRes({N:2,W2:w,H2:h,paperOpts,pigments:SHEET_PIGS,main:sheet,inkAt:1,graphiteAt:GRAPHITE_AT});
 const OUT_W=INKRES.width,OUT_H=INKRES.height,base=Buffer.alloc(n*3,248),PENDING_IO=[],FRAMES=[];
 const opts={marks:'1',recording,draw:'1',drawing:closingStrokes?'both':'first',drawingfile:stem,...(closingStrokes?{drawinglast:closingStem}:{}),drawingorder:'file',frames:'25',drawingfilm:'.2',sheetmm:String(w),image:imgFile,inkprofile:'black-ink',outlinemedium:'ink',mode:'fast',...(resumestate?{resumestate}:{})};
 const opt=(k,d='')=>(k in opts?String(opts[k]):d),num=(k,d=0)=>(k in opts?Number(opts[k]):d);
 const FORMAT=frameFormat(true,Boolean(sharp.format.webp?.output?.file));
 let pictureCalls=0;
 const view=()=>Buffer.from(renderLayers(layersOf(ctx.sheet),SHEET_PIGS,base,n,1));
 const picture=()=>{pictureCalls++;return INKRES.compose(renderLayers(layersOf(ctx.sheet),SHEET_PIGS,base,n,1));};
 const writeFrame=async(rgb,name)=>{PENDING_IO.push(encodeFrame(sharp(Buffer.from(rgb),{raw:{width:OUT_W,height:OUT_H,channels:3}}),name).toFile(path.join(outDir,name)));};
 const ctx={
  JSONL:{append(){},flush(){}},argv:['--recording',recording,'--drawing',opts.drawing],OPTS_READ:new Set(),opt,num,optTrack:null,
  NATIVE_PAINT_MODE:{mode:'fast'},SPEED_COVERAGE:true,measurePaper:()=>({dry:true,waterMax:0,saturationMax:0}),liftResist:()=>{},
  FRAME_POLICY:framePolicy({video:1}),RECORDING:recordingPolicy(recording),SPEED_PROFILE:null,root:inputsDir,out:outDir,RUN_CACHE:{enabled:false},
  FAST_BODY_ENABLED:true,FAST_BODY_SPACING:1.4,BODY_CADENCE_RECORD:{},VALUE_CONFIG:null,VALUE_COUNTS:Array.from({length:5},(_,i)=>({band:i+1,strokes:0,contacts:0})),
  VALUE_OWN_CONTACT:new EpochCells(n),VALUE_PIGMENT_CONTACT:new EpochCells(n),VALUE_ACTIVE:null,VALUE_COMMAND:0,
  SOFT_WET_MM:0,WASH_SESSION:0,phaseMark(){},PX_RAW:new Uint8Array(n*3).fill(248),
  TARGET_GUARD:{mode:'off',beginPaint(){},assertCleanContext(){},exportState:()=>({looks:{count:0}}),importState(){}},
  paintingLook:()=>null,STEP_BACKS:null,w,h,n,createBrush,candidateContact:()=>null,ANCHORS:null,paperRGB:[248,248,248],
  planContentHashes:()=>({}),CODE_HASH:'test-code',PIGS,COLOUR_BUDGET:null,GOUACHE_LIGHTS:false,setClip(){},
  COLOUR_TRACE:false,maskBox:null,FULLBOX:null,FINISH:null,SEP:{ink:new Uint8Array(n)},PREP_ERASE:null,STAGE_PLAN:null,
  STYLE_ON:()=>false,INKLOAD:()=>1,OUTLINE_MEDIUM:'ink',INK:inkPig,PENCIL:false,PENCIL_STAGE:false,GRAPHITE:true,SHEET_PIGS,GRAPHITE_AT,
  dry:(sh,...rest)=>{const r=dry(sh,...rest);if(sh===ctx.sheet)ctx.NATIVE_CAPTURE?.('dry');return r;},
  dip,dipLoad:(_,l)=>l,productionDip:()=>null,
  stroke:(b,sh,p,o)=>{const r=stroke(b,sh,p,o);if(sh===ctx.sheet)ctx.NATIVE_CAPTURE?.('brush');return r;},
  pencilDraw(){},SC:1,W2:w,H2:h,N2:n,PB:{mm:w},CP_MM:null,SHADE:0,GFLOOR:0,GCHUNK:0,PAPER_OPTS:paperOpts,PROBE:null,
  INKRES,PEN_STATE_AUDIT:null,drawingCapsFor:()=>({pressure:.5}),penDraw:()=>({drawn:0}),OUT_W,OUT_H,O:DEFAULTS,
  GPU_INFO:{backend:'cpu'},base,render:view,view,picture,
  colourTrace:[],traceCells:null,colourMass(){},BRUSH:null,UPRIGHT:'sweep',highlights:new Uint8Array(n),
  expected:new Float32Array(n*PIGS.length),DCAL:null,TCAL:null,sheetDensity:null,marks:[],PENDING_IO,
  FRAMER:null,framer:()=>ctx.FRAMER,
  drainFrames:async()=>{if(PENDING_IO.length)await Promise.all(PENDING_IO.splice(0));},
  mark(){},WET:false,MIX:null,washBridge:null,CAL:null,instrumentOf:()=>null,
  FRAMES,MARKTAPE,FULL_TAPE:true,AWARE_DIR:'',RESUME_DIR:resumestate,RESUME_AT:resumeAt,RESUMING:Boolean(resumestate),
  WETFRAMES:0,PASSFRAMES:0,WET_STEPS:new Set(),FILM_BY_PAINT:true,PEN_FRAMES:1,SOURCE_INK:0,planPen:async()=>null,
  STAGE:{stage:'paper',pass:0,value:0},LAST_FRAME_STAGE:null,frame:0,filmLaid:0,filmNext:1,drawnCount:0,prepDrawn:0,masked:0,
  layers:[],sheet,getPictureCalls:()=>pictureCalls,
 };
 installDrawingExecution(ctx,{geometry:()=>({w,h,mm:1}),out:outDir});
 const {snap,shoot}=createFilmShooter(ctx,{frameFormat:FORMAT,writeFrame,markTape:MARKTAPE,frames:FRAMES});
 ctx.snap=snap;ctx.shoot=shoot;
 const recordLink=makeRecordLink?.(ctx)??null;
 installNativeRecording(ctx,{recorderOptions:{diskFloor:0},...(recordLink?{recordLink}:{})});
 return ctx;
}

function paintWash(ctx){
 const brush=createBrush({radius:2,flat:true,capacity:10,seed:9});
 dip(brush,{water:.7,conc:[.35,0,0]});
 ctx.stroke(brush,ctx.sheet,[{x:4,y:12,p:.7},{x:28,y:12,p:.7}],{upright:'sweep'});
 ctx.dry(ctx.sheet,30000,DEFAULTS,{levelMax:90,dt:14,analyticTail:true});
}

async function finishFixture(ctx){
 await ctx.drainFrames();
 const finalPixels=ctx.picture();
 const paintingPngP=sharp(finalPixels,{raw:{width:ctx.OUT_W,height:ctx.OUT_H,channels:3}}).png().toFile(path.join(ctx.out,'painting.png'));
 await finalizeNativeRecording(ctx,{markTape:ctx.MARKTAPE,finalPixels,paintingPngP,out:ctx.out});
 await paintingPngP.catch(()=>{});
 return finalPixels;
}

test('medium --inkres 2 vector ink, graphite lay-in and brush wash keep marks.ink zero, report cumulative vectors across film and final, and exit 4 on mismatch',async t=>{
 const work=dir(t),inputs=path.join(work,'in'),out=path.join(work,'out');
 let finalPixels;
 const ctx=makeVectorStageFixture(inputs,out,{recording:'medium'});
 try{
  await ctx.shoot();
  await drawing(ctx);
  paintWash(ctx);
  ctx.STAGE={stage:'paint',pass:1,of:1,value:1};await ctx.shoot();
  ctx.STAGE={stage:'finished'};await ctx.shoot();
  finalPixels=await finishFixture(ctx);
 }finally{recordMarks(false);tapeSheet(null);}
 assert.equal(ctx.MARKTAPE.filter(m=>m.k==='P'||m.k==='g').length,0);
 assert.equal(ctx.MARKTAPE.filter(m=>m.k==='s').length,1);
 assert.deepEqual(ctx.NATIVE_MARK_COUNTS,{brush:1,ink:0,graphite:0});
 assert.deepEqual(ctx.NATIVE_VECTOR_COUNTS,{ink:3,graphite:2});
 assert.deepEqual(ctx.NATIVE_VECTOR_EXPECTED,{ink:3,graphite:2});
 const recDir=path.join(out,'native-operations'),{manifest,rgb}=await reconstruct(recDir);
 assert.deepEqual(Buffer.from(rgb),finalPixels);
 const jsonl=fs.readFileSync(path.join(recDir,'events.jsonl'),'utf8').trim().split('\n').map(l=>JSON.parse(l));
 assert.deepEqual(jsonl,manifest.events);
 for(const e of manifest.events){assert.equal(e.marks.ink,0);assert.equal(e.marks.graphite,0);}
 const filmEvents=manifest.events.filter(e=>e.operation==='film');
 assert.deepEqual(filmEvents.map(e=>e.vectors),[
  {ink:0,graphite:0},
  {ink:0,graphite:1},{ink:0,graphite:2},
  {ink:1,graphite:2},{ink:2,graphite:2},{ink:3,graphite:2},
  {ink:3,graphite:2},{ink:3,graphite:2},
 ]);
 assert.deepEqual(filmEvents.map(e=>e.marks.brush),[0,0,0,0,0,0,1,1]);
 const finalEvent=manifest.events.at(-1);
 assert.equal(finalEvent.operation,'final');
 assert.deepEqual(finalEvent.marks,{brush:1,ink:0,graphite:0});
 assert.deepEqual(finalEvent.vectors,{ink:3,graphite:2});
 assert.equal((finalEvent.marks?.ink??0)+(finalEvent.vectors?.ink??0),3);
 assert.equal((finalEvent.marks?.graphite??0)+(finalEvent.vectors?.graphite??0),2);

 // Optical framer path in pen.mjs snapshots vectors synchronously when queuing a film frame.
 const opticalEvents=[];
 const opticalCtx={
  frame:0,STAGE:{stage:'paint',pass:1,value:1},LAST_FRAME_STAGE:null,RESUMING:false,
  FRAME_POLICY:framePolicy({video:1}),NATIVE_PAINT_MODE:{mode:'fast'},RECORDING:recordingPolicy('medium'),
  NATIVE_MARK_COUNTS:{brush:2,ink:0,graphite:0},NATIVE_VECTOR_COUNTS:{ink:3,graphite:2},
  NATIVE_FILM_CAPTURE:()=>{},picture:()=>Buffer.alloc(12,255),drainFrames:async()=>{},
  FRAMER:{optical:true,capture:()=>1,name:(_id,_name,ev)=>opticalEvents.push(ev)},framer:()=>opticalCtx.FRAMER,
 };
 const {shoot:opticalShoot}=createFilmShooter(opticalCtx,{frameFormat:'png',writeFrame:async()=>{},markTape:[],frames:[]});
 await opticalShoot();
 opticalCtx.NATIVE_VECTOR_COUNTS.ink=99;
 assert.deepEqual(opticalEvents,[{operation:'film',stage:{stage:'paint',pass:1,value:1},marks:{brush:2,ink:0,graphite:0},vectors:{ink:3,graphite:2}}]);

 // Vector expected mismatch fails the run with exit code 4 and retains failure evidence.
 const badOut=path.join(work,'bad'),savedExit=process.exitCode;
 let observedExit;
 const badCtx=makeVectorStageFixture(path.join(work,'in-bad'),badOut,{recording:'medium'});
 try{
  await badCtx.shoot();
  await drawing(badCtx);
  badCtx.NATIVE_VECTOR_EXPECTED.ink=4;
  process.exitCode=0;
  await finishFixture(badCtx);
  observedExit=process.exitCode;
 }finally{recordMarks(false);tapeSheet(null);process.exitCode=savedExit;}
 assert.equal(observedExit,4);
 const failure=JSON.parse(fs.readFileSync(path.join(badOut,'native-recording-failure.json'),'utf8'));
 assert.equal(failure.complete,false);assert.equal(failure.paintingRetained,true);
 assert.match(failure.error,/Incomplete native vector recording: ink submitted=4 captured=3/);
 const aborted=JSON.parse(fs.readFileSync(path.join(badOut,'native-operations','operations.json'),'utf8'));
 assert.equal(aborted.complete,false);assert.match(aborted.error,/Incomplete native vector recording/);
});

test('full and medium --inkres 2 produce bit-identical pixels with zero per-stroke recordSnap calls in medium',async t=>{
 const tmp=dir(t);
 async function runLevel(level){
  const out=path.join(tmp,level);let port=null,snaps=0;
  const mirror=Buffer.alloc(64*48*3);
  const ctx=makeVectorStageFixture(path.join(tmp,'in-'+level),out,{
   recording:level,
   makeRecordLink:c=>({
    recordPort(p){port=p;},
    initOptical(){},
    recordSnap(_sh,id){snaps++;const d=fakeEngineDelta(mirror,c.picture(),c.OUT_W,c.OUT_H);port.postMessage({id,...d},[d.rgb.buffer]);},
   }),
  });
  const snapsAfterInitial=snaps;
  try{
   await ctx.shoot();
   await drawing(ctx);
   paintWash(ctx);
   ctx.STAGE={stage:'paint',pass:1,of:1,value:1};await ctx.shoot();
   ctx.STAGE={stage:'finished'};await ctx.shoot();
   const beforeFinishCalls=ctx.getPictureCalls(),framesWritten=ctx.FRAMES.length;
   const finalPixels=await finishFixture(ctx);
   const {manifest,rgb}=await reconstruct(path.join(out,'native-operations'));
   return {
    snaps,snapsAfterInitial,perStrokeSnaps:snaps-snapsAfterInitial,beforeFinishCalls,framesWritten,finalPixels,rgb:Buffer.from(rgb),manifest,
    sheetFields:Object.fromEntries(['W','s','G','P','D','layers'].map(k=>[k,structuredClone(ctx.sheet[k])])),
    fineFields:ctx.INKRES.exportState().fields,
   };
  }finally{recordMarks(false);tapeSheet(null);port?.close();}
 }
 const medium=await runLevel('medium'),full=await runLevel('full'),light=await runLevel('light');
 assert.equal(medium.snapsAfterInitial,1,'initial keyframe uses one snapshot');
 assert.equal(medium.perStrokeSnaps,0,'zero per-stroke recordSnap calls in medium');
 assert.equal(light.perStrokeSnaps,0,'zero per-stroke recordSnap calls in light');
 assert.equal(medium.beforeFinishCalls,light.beforeFinishCalls,'medium film capture reuses shoot rgb with zero extra frame renders');
 assert.ok(full.perStrokeSnaps>=8,'full snapshots each vector, inkres step, brush stroke and dry');
 assert.equal(full.manifest.events.filter(e=>e.operation==='film').length,0);
 assert.deepEqual(medium.finalPixels,full.finalPixels);
 assert.deepEqual(light.finalPixels,full.finalPixels);
 assert.deepEqual(medium.rgb,full.rgb);
 assert.deepEqual(light.rgb,full.rgb);
 assert.deepEqual(medium.sheetFields,full.sheetFields);
 assert.deepEqual(medium.fineFields,full.fineFields);
 assert.deepEqual(medium.manifest.events.at(-1).marks,full.manifest.events.at(-1).marks);
 assert.deepEqual(medium.manifest.events.at(-1).vectors,full.manifest.events.at(-1).vectors);
 assert.deepEqual(light.manifest.events.at(-1).vectors,{ink:3,graphite:2});
 assert.deepEqual(medium.manifest.events.at(-1).vectors,{ink:3,graphite:2});
});

test('checkpoint plus awareSave and awareRestore preserves vectors and NATIVE_VECTOR_EXPECTED across resume',async t=>{
 const work=dir(t),inputs=path.join(work,'inputs'),closing=[vectorStrip(6,15,'ink',.75)];
 // Reference uninterrupted run
 const wholeOut=path.join(work,'whole');let wholePixels;
 const wholeCtx=makeVectorStageFixture(inputs,wholeOut,{recording:'medium',closingStrokes:closing});
 try{
  await wholeCtx.shoot();
  await drawing(wholeCtx);
  await paint(wholeCtx);
  paintWash(wholeCtx);
  wholeCtx.STAGE={stage:'paint',pass:1,of:1,value:1};await wholeCtx.shoot();
  await wholeCtx.drawPass(null);
  wholeCtx.STAGE={stage:'finished'};await wholeCtx.shoot();
  wholePixels=await finishFixture(wholeCtx);
 }finally{recordMarks(false);tapeSheet(null);}

 // Run 1: opening vectors -> awareSave + NATIVE_RECORDER.checkpoint at start boundary
 const part1Out=path.join(work,'part1'),checkpointDir=path.join(work,'saved-start');
 const ctx1=makeVectorStageFixture(inputs,part1Out,{recording:'medium',closingStrokes:closing});
 try{
  await ctx1.shoot();
  await drawing(ctx1);
  await paint(ctx1);
  assert.deepEqual(ctx1.NATIVE_VECTOR_COUNTS,{ink:3,graphite:2});
  assert.deepEqual(ctx1.NATIVE_VECTOR_EXPECTED,{ink:3,graphite:2});
  await ctx1.awareSave(checkpointDir,{kind:'start'});
  ctx1.NATIVE_RECORDER.abort('saved boundary');
 }finally{recordMarks(false);tapeSheet(null);}

 // Run 2: fresh context takes over from checkpointDir via awareRestore, paints wash + closing vector, and finishes
 const part2Out=path.join(work,'part2');let resumedPixels;
 const ctx2=makeVectorStageFixture(inputs,part2Out,{recording:'medium',resumestate:checkpointDir,resumeAt:{kind:'start'},closingStrokes:closing});
 try{
  assert.deepEqual(ctx2.NATIVE_VECTOR_COUNTS,{ink:0,graphite:0});
  assert.equal(ctx2.NATIVE_VECTOR_EXPECTED,undefined);
  await ctx2.shoot();
  await drawing(ctx2);
  assert.deepEqual(ctx2.NATIVE_VECTOR_COUNTS,{ink:0,graphite:0},'resuming skips opening drawPass');
  assert.equal(ctx2.NATIVE_VECTOR_EXPECTED,undefined);
  await paint(ctx2);
  assert.equal(ctx2.RESUMING,false);
  assert.deepEqual(ctx2.NATIVE_VECTOR_COUNTS,{ink:3,graphite:2});
  assert.deepEqual(ctx2.NATIVE_VECTOR_EXPECTED,{ink:3,graphite:2});
  assert.deepEqual(ctx2.NATIVE_MARK_COUNTS,{brush:0,ink:0,graphite:0});
  paintWash(ctx2);
  ctx2.STAGE={stage:'paint',pass:1,of:1,value:1};await ctx2.shoot();
  await ctx2.drawPass(null);
  assert.deepEqual(ctx2.NATIVE_VECTOR_COUNTS,{ink:4,graphite:2});
  assert.deepEqual(ctx2.NATIVE_VECTOR_EXPECTED,{ink:4,graphite:2});
  ctx2.STAGE={stage:'finished'};await ctx2.shoot();
  resumedPixels=await finishFixture(ctx2);
 }finally{recordMarks(false);tapeSheet(null);}

 assert.deepEqual(resumedPixels,wholePixels);
 const {manifest,rgb}=await reconstruct(path.join(part2Out,'native-operations'));
 assert.deepEqual(Buffer.from(rgb),wholePixels);
 const washFilm=manifest.events.find(e=>e.operation==='film'&&e.stage?.stage==='paint');
 assert.deepEqual(washFilm.marks,{brush:1,ink:0,graphite:0});
 assert.deepEqual(washFilm.vectors,{ink:3,graphite:2});
 const closingFilm=manifest.events.find(e=>e.operation==='film'&&e.stage?.stage==='ink');
 assert.deepEqual(closingFilm.vectors,{ink:4,graphite:2});
 const finalEvent=manifest.events.at(-1);
 assert.equal(finalEvent.operation,'final');
 assert.deepEqual(finalEvent.marks,{brush:1,ink:0,graphite:0});
 assert.deepEqual(finalEvent.vectors,{ink:4,graphite:2});
});

test('playFilm plays back legacy operations.json recordings lacking vectors',async t=>{
 const width=8,height=4,saved=new Map(['fetch','OffscreenCanvas','ImageData','createImageBitmap'].map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)]));
 t.after(()=>{for(const [k,d]of saved)if(d)Object.defineProperty(globalThis,k,d);else delete globalThis[k];});
 class Canvas{
  constructor(w,h){this.width=w;this.height=h;this.pixels=new Uint8ClampedArray(w*h*4);}
  getContext(){const c=this;return {putImageData(image){c.pixels=new Uint8ClampedArray(image.data);},getImageData(){return {data:new Uint8ClampedArray(c.pixels)};},fillRect(){},drawImage(image){c.pixels=new Uint8ClampedArray(image.pixels??image.data);}};}
 }
 globalThis.OffscreenCanvas=Canvas;globalThis.ImageData=class{constructor(data,w,h){this.data=data;this.width=w;this.height=h;}};
 globalThis.createImageBitmap=async blob=>{const d=await sharp(Buffer.from(await blob.arrayBuffer())).ensureAlpha().raw().toBuffer({resolveWithObject:true});return {width:d.info.width,height:d.info.height,data:d.data,close(){}};};
 const surfaceRGB=surface=>{const a=surface.getContext('2d').getImageData().data,b=Buffer.alloc(a.length/4*3);for(let i=0,j=0;i<a.length;i+=4,j+=3){b[j]=a[i];b[j+1]=a[i+1];b[j+2]=a[i+2];}return b;};

 for(const style of ['pre-vector','legacy-0.6-medium']){
  const directory=dir(t),rgb=Buffer.alloc(width*height*3,242),expectedFrames=[],writer=createNativeOperationRecorder({directory,width,height,diskFloor:0});
  writer.capture(rgb,style==='pre-vector'?{operation:'initial',marks:{brush:0,ink:0,graphite:0}}:{operation:'initial',marks:{brush:0,ink:0,graphite:0},vectors:{ink:0,graphite:0}});
  expectedFrames.push(Buffer.from(rgb));
  writer.capture(rgb,{operation:style==='pre-vector'?'drawing-dry':'film',marks:{brush:0,ink:0,graphite:0}});
  expectedFrames.push(Buffer.from(rgb));
  rgb[6]=18;rgb[7]=22;
  writer.capture(rgb,{operation:style==='pre-vector'?'ink':'film',marks:{brush:0,ink:style==='pre-vector'?2:0,graphite:0}});
  expectedFrames.push(Buffer.from(rgb));
  rgb[33]=90;
  writer.capture(rgb,{operation:style==='pre-vector'?'brush':'film',marks:{brush:1,ink:style==='pre-vector'?2:0,graphite:0}});
  expectedFrames.push(Buffer.from(rgb));
  writer.finish(rgb,{stage:{stage:'finished'}});
  expectedFrames.push(Buffer.from(rgb));

  const manifest=JSON.parse(fs.readFileSync(path.join(directory,'operations.json'),'utf8'));
  assert.equal(manifest.events.at(-1).vectors,undefined);
  if(style==='pre-vector')assert.ok(manifest.events.every(e=>!('vectors' in e)));
  else{assert.deepEqual(manifest.events[0].vectors,{ink:0,graphite:0});assert.ok(manifest.events.slice(1).every(e=>!('vectors' in e)));}

  globalThis.fetch=async url=>{const name=path.basename(new URL(url).pathname);if(name==='operations.json')return {ok:true,json:async()=>manifest};const b=fs.readFileSync(path.join(directory,name));return {ok:true,arrayBuffer:async()=>b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength)};};
  const film={operations:'https://fixture.invalid/operations.json'},options={progress:()=>{},skipped:()=>true,alive:()=>true};
  const seen=[];
  const played=await playFilm(film,new Canvas(32,16),32,16,{...options,onFrame:(surface,e)=>{seen.push({index:e.index,rgb:surfaceRGB(surface),ink:(e.marks?.ink??0)+(e.vectors?.ink??0)});}});
  assert.deepEqual(seen.map(s=>s.index),[0,1,2,3,4]);
  for(let i=0;i<expectedFrames.length;i++)assert.deepEqual(seen[i].rgb,expectedFrames[i]);
  assert.deepEqual(surfaceRGB(played.final),rgb);
  if(style==='pre-vector')assert.deepEqual(seen.map(s=>s.ink),[0,0,2,2,0]);

  const seeked=[];
  await playFilm(film,new Canvas(32,16),32,16,{...options,seek:.5,onFrame:(surface,e)=>seeked.push({index:e.index,rgb:surfaceRGB(surface)})});
  assert.deepEqual(seeked.map(s=>s.index),[2,3,4]);
  for(const s of seeked)assert.deepEqual(s.rgb,expectedFrames[s.index]);
 }
});
