import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';

// Execute the real worker frame with an asynchronous GPU stand-in. Check queue
// ordering and tick accounting, rather than matching source strings or budgets.
const source=await readFile(new URL('../../demos/lab/worker.js',import.meta.url),'utf8');
const frameSource=source.slice(source.indexOf('const handInterrupted ='),source.indexOf('// Whether water still stands'));
function worker(overrides={}) {
 const calls=[],context=vm.createContext({performance,setTimeout,calls,...overrides});
 vm.runInContext(`
 let sheet={},pendingInput=0,demoPlaying=null,active=null,quiet=true,dirty=true,skipRender=false;
 let quality='fast',det=false,fastScript=false,dryWait=null,paused=false,quickDry=false,dryer=false;
 let res=1,speed=2,stepDebt=0,lastDt=null,lastDryBoost=1,skipping=false,chunkSteps=2,inputArrived=false;
 let lastWet=true,wasWet=true,gpuFrameMs=0,ticks=0,stepMs=0,stepCount=0,simTime=0,frameCount=0,frameMs=0,lastDryDraw=0;
 const DEFAULTS={evap:.001,edgeEvap:.01,paperDry:.001},FRAME_MS=16,DRY_RENDER_MS=500,DRY_CHUNK_MS=8,CHUNK_MS=8;
 const GPU_BUDGET_MS={idle:8,stroke:4,play:250,drying:1500};
 const sleep=()=>new Promise(r=>setTimeout(r,0)),inputQuiet=()=>quiet;
 const canSectionGpu=()=>true,nextChunkSteps=n=>n,render=async()=>calls.push('render');
 const locked=fn=>Promise.resolve().then(fn),setInterval=()=>{},onFailure=e=>{throw e;};
 let phys={sheet:{o:{realtime:true},knownDry:false},setOptions(){},async step(n,options){calls.push({n,options});if(options.yieldControl)await options.yieldControl();return true;}};
 `+frameSource,context);
 return {calls,run:code=>vm.runInContext(code,context)};
}
test('held pointer and 250 ms lift grace present contacts without advancing physics',async()=>{
 const w=worker();w.run("active={kind:'brush'}");await w.run('frame()');
 assert.deepEqual(w.calls,['render']);assert.equal(w.run('ticks'),0);
 w.run('active=null;quiet=false;dirty=true');await w.run('frame()');
 assert.deepEqual(w.calls,['render','render']);assert.equal(w.run('ticks'),0);
 w.run('quiet=true');await w.run('frame()');
 assert.ok(w.calls.some(c=>c.options?.yieldControl));assert.ok(w.run('ticks')>0);
});
test('input already queued ahead of a timer prevents background work',async()=>{
 const w=worker();w.run('pendingInput=1');await w.run('frame()');assert.deepEqual(w.calls,[]);
});
test('input arriving inside a background slice cancels before the first physical step',async()=>{
 const w=worker();w.run('phys.step=async(n,options)=>{pendingInput=1;await options.yieldControl();throw Error("must cancel");}');
 await w.run('frame()');assert.equal(w.run('ticks'),0);assert.equal(w.run('stepCount'),0);
 assert.deepEqual(w.calls,[]);
});
test('scripted replay and exact checks retain their physical schedule',async()=>{
 for(const exact of [false,true]){
  const w=worker();w.run("demoPlaying='play';active={kind:'brush'};quiet=false;speed=5");await w.run(`frame(false,${exact})`);
  const steps=w.calls.filter(c=>c.options);assert.ok(steps.length);assert.ok(steps.every(c=>c.options.yieldControl===null));
 }
});
test('an explicit step still advances while drying is paused',async()=>{
 const w=worker();w.run('paused=true;quiet=false;speed=5');await w.run('frame(true)');
 assert.ok(w.run('ticks')>0);assert.ok(w.calls.filter(c=>c.options).every(c=>c.options.yieldControl===null));
});
test('pausing drying still permits idle undo encoding',async()=>{
 const w=worker();w.run('paused=true;inputArrived=true');await w.run('yieldToInput()');
 await assert.rejects(w.run('yieldPhysicsToInput()'));
});

test('rapid lifts free GPU staging without compressing checkpoints behind input',async()=>{
 const calls=[],snapshot={fields:{W:Float32Array.of(.3)},top:false};
 const history=Array.from({length:2},()=>({value:{fields:{layers:[]}},capture:{bytes:64,read:async()=>{calls.push('read');return snapshot;}}}));
 const c=vm.createContext({history,structuredClone,Uint8Array,INPUT_IDLE_MS:250,checkpointTimer:null,SHEET_FIELDS:[],sheet:{},baseIsBare:true,baseR:null,
  stateValue:fields=>({fields}),appendHistory:entry=>history.push(entry),cancelCheckpointTimer(){},setTimeout(){},
  encodeState:async()=>{calls.push('encode');throw Error('input must not wait for gzip');},
  phys:{sheet:{hasTop:false},captureStateBytes:()=>64,captureBase:()=>false,captureState:()=>{calls.push('capture');return {bytes:64};}}});
 vm.runInContext(source.slice(source.indexOf('async function downloadCheckpoint'),source.indexOf('const reportSaveError')),c);
 await vm.runInContext('deferStrokeCheckpoint()',c);
 assert.deepEqual(calls,['read','capture']);assert.equal(history[0].capture,null);
 assert.deepEqual(history[0].value.fields.W,Float32Array.of(.3));assert.equal(history.length,3);
});

test('idle readback resumes between bounded staging groups without losing the captured sheet',async()=>{
 const {GpuPhysics}=await import('../../demos/lab/gpu/gpu-physics.js');
 const previous={usage:globalThis.GPUBufferUsage,map:globalThis.GPUMapMode};
 globalThis.GPUBufferUsage={MAP_READ:1,COPY_DST:2};globalThis.GPUMapMode={READ:1};
 try {
  const n=700000,make=Type=>new Type(n).fill(1),W=make(Float32Array),s=make(Float32Array),M=make(Uint8Array);
  const sheet={W,s,M,ever:M,G:[W],P:[s],D:[W],layers:[]},allocations=[];
  const buffer=a=>({data:new Uint8Array(a.buffer.slice(0)),destroyed:false});
  const device={limits:{maxBufferSize:2**30},queue:{submit(){}},
   createBuffer({size}){const b={...buffer(new Uint8Array(size)),size,async mapAsync(){assert.equal(this.destroyed,false);this.ranged=false;},getMappedRange(){assert.equal(this.ranged,false,'mapped ranges cannot overlap');this.ranged=true;return this.data.buffer;},unmap(){},destroy(){this.destroyed=true;}};allocations.push(b);return b;},
   createCommandEncoder(){return {copyBufferToBuffer(a,offset,b,at,size){b.data.set(a.data.subarray(offset,offset+size),at);},finish(){return {};}};}};
  const b={W:buffer(W),S:buffer(s),M:buffer(make(Uint32Array)),EVER:buffer(make(Uint32Array)),G:buffer(W),P:buffer(s),D:buffer(W)};
  const base=new Float32Array(n*3).fill(.75);
  const host={device,n,K:1,sheet:{b,hasTop:false},composer:{base:buffer(base)},captureBase:()=>true};
  const capture=GpuPhysics.prototype.captureState.call(host,sheet,{});
  assert.ok(allocations.length>=3);assert.ok(allocations.every(b=>b.size<=8*1024*1024));
  const interrupted=new Error('pointerdown');let slices=0;
  await assert.rejects(capture.read(async()=>{if(++slices===5)throw interrupted;}),e=>e===interrupted);
  assert.ok(allocations.every(b=>!b.destroyed),'paused readback remains available for undo');
  b.W.data.fill(0); // later physical writes cannot alter the captured boundary
  const actual=await capture.read();
  assert.deepEqual(actual.fields.W,W);assert.deepEqual(actual.fields.M,M);assert.deepEqual(actual.fields.D[0],W);assert.deepEqual(actual.baseR,base);
  assert.ok(allocations.every(b=>b.destroyed),'completed readback releases all staging buffers');
 } finally {
  if(previous.usage===undefined)delete globalThis.GPUBufferUsage;else globalThis.GPUBufferUsage=previous.usage;
  if(previous.map===undefined)delete globalThis.GPUMapMode;else globalThis.GPUMapMode=previous.map;
 }
});
