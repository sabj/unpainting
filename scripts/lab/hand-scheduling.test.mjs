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
 const nextChunkSteps=n=>n,render=async()=>calls.push('render');
 const locked=fn=>Promise.resolve().then(fn),setInterval=()=>{},onFailure=e=>{throw e;};
 let live={o:{realtime:true},knownDry:false,gpu:{},surfaceWet:true,setOptions(){},async fix(){return false;},async step(n,options){calls.push({n,options});if(options.yieldControl)await options.yieldControl();return true;}};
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
 const w=worker();w.run('live.step=async(n,options)=>{pendingInput=1;await options.yieldControl();throw Error("must cancel");}');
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
