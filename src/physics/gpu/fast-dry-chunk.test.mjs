import test from 'node:test';import assert from 'node:assert/strict';import {GpuSheet} from './stepfull.mjs';import {fastDryChunk} from './stepfull.mjs';
import {createSheet,deposit,dry,step,thickness,DEFAULTS} from '../sheet.mjs';import {makePaper} from '../paper.mjs';import {filmMixStill} from '../film-mix.mjs';
const O={...DEFAULTS,dt:.1},DRY={level:60,levelMax:140,dt:14};
const block=()=>{const sheet=createSheet(makePaper(8,8,{seed:7}),[{K:[1,1,1],S:[.02,.02,.02],rho:.05,omega:1,gamma:0}]);for(let i=0;i<64;i++)deposit(sheet,i,4,[.03]);return sheet;};
/** The GPU's schedule with the reference simulator taking its steps. */
function host(forceWet=false){
 const sheet=block(),taken=[];filmMixStill(sheet); // (as dryBegin stills the GPU's film)
 return {sheet,taken,cfg:{},o:{...O},resident:false,epoch:0,elapsed:0,wet:true,noteCount(){},
  async surfaceLevel(){const {w,h,W,M}=sheet,height=sheet.paper.surface||sheet.paper.valley||sheet.paper.height,at=i=>W[i]+(this.o.slope??0)*height[i];let most=0;for(let i=0;i<64;i++)if(M[i])for(const k of [i%w<w-1?i+1:i,i+w<w*h?i+w:i])if(M[k])most=Math.max(most,Math.abs(at(i)-at(k)));return most;},
  setOptions(o){Object.assign(this.o,o);},step(n){for(let j=0;j<n;j++){taken.push(this.o.dt);this.wet=step(sheet,this.o,null,this.chunkDt);this.elapsed++;}},
  async counters(){const wet=forceWet||this.wet?1:0,c=Uint32Array.from([wet,wet,0,0,0,0,wet,0]);new Float32Array(c.buffer)[7]=Math.max(...sheet.W);return c;},
  dryBegin:GpuSheet.prototype.dryBegin,dryAdvance:GpuSheet.prototype.dryAdvance,dryEnd:GpuSheet.prototype.dryEnd};
}
test('a drying on the GPU takes the steps the reference takes, up to the leg in which the sheet is dry',async()=>{
 const h=host(),took=await GpuSheet.prototype.dry.call(h,30000,O,DRY),ref=block(),t=dry(ref,30000,O,DRY);
 assert.equal(took,h.elapsed);assert.ok(t<=took&&took-t<=50,`${t} and ${took}`);assert.deepEqual(thickness(h.sheet),thickness(ref));
 const level=h.taken.filter(dt=>dt<.5),seconds=level.reduce((a,b)=>a+b,0);assert.ok(seconds>=6-1e-9&&seconds<=14+1e-9,String(seconds));assert.deepEqual([...new Set(h.taken.filter(dt=>dt>.5))],[1,2,14]);
 assert.equal(h.dryTelemetry.calls,1);assert.equal(h.dryTelemetry.lastWetCounter,0);assert.equal(h.dryTelemetry.fastIterations,took-level.length);assert.equal(h.wet,false);
});
test('a drying cannot report success at a wet limit; the supported chunks are narrow',async()=>{await assert.rejects(GpuSheet.prototype.dry.call(host(true),150,O,DRY),/still wet/);assert.equal(fastDryChunk(),50);assert.equal(fastDryChunk('200'),200);assert.throws(()=>fastDryChunk(100),/opt-in/);});
test('a drying watched part way stops at the step asked for and takes the same steps',async()=>{
 const h=host(),whole=host();h.dryBegin(30000,O,DRY);
 for(const at of [31,65,71,165]){const r=await h.dryAdvance(at);assert.equal(r.t,at);assert.equal(h.elapsed,at);}
 await h.dryAdvance();assert.equal(await h.dryEnd(),h.elapsed);assert.equal(h.dryTelemetry.lastWetCounter,0);
 await GpuSheet.prototype.dry.call(whole,30000,O,DRY);assert.deepEqual(h.taken,whole.taken);assert.deepEqual(thickness(h.sheet),thickness(whole.sheet));
});
import {gpuStats} from './link.mjs';
test('dry telemetry mailbox preserves existing actual iteration counters and distinguishes wait timing',()=>{const ctrl=new Int32Array(16),sheet={_gpu:{options:{fastDryChunk:'200'},stats:{drySolverIterations:540,drySolverCalls:1},ctrl,rectData:new Float64Array(4),flushDrys(){},call(m){if(m.op==='memory')return;assert.equal(m.op,'dryStats');ctrl[1]=1;ctrl[4]=200;ctrl[6]=0;ctrl[12]=7;ctrl[13]=12345;ctrl[14]=400;ctrl[15]=2;}}};const r=gpuStats(sheet);assert.equal(r.drySolverIterations,540);assert.equal(r.fastDry.counterReadbacks,7);assert.equal(r.fastDry.counterReadWaitMs,12.345);assert.equal(r.fastDry.acceleratedIterations,400);assert.equal(r.fastDry.lastWetCounter,0);});

import {adaptiveFastDryChunk} from './stepfull.mjs';
test('adaptive chunks amortize early/wet Fast reads and return to 50 near dry',()=>{
 assert.equal(adaptiveFastDryChunk({analyticTail:true,lastWetCounter:200,fastChunks:3},1000),200);
 assert.equal(adaptiveFastDryChunk({analyticTail:true,lastWetCounter:200,fastChunks:3,adaptiveUsed:true},1000),50);
 assert.equal(adaptiveFastDryChunk({analyticTail:true,lastWetCounter:1,fastChunks:0},1000),50);
 assert.equal(adaptiveFastDryChunk({analyticTail:true,lastWetCounter:1,fastChunks:1},1000),150);
 assert.equal(adaptiveFastDryChunk({analyticTail:true,lastWetCounter:1,fastChunks:3},1000),50);
});

test('the first fast observation probes before the measured evaporation horizon, without claiming a dry state', async () => {
 const counters=new Uint32Array(8);new Float32Array(counters.buffer)[7]=.025;
 const state={analyticTail:true,fastChunks:0,lastCounters:counters,dt:14};
 assert.equal(adaptiveFastDryChunk(state,1000,{evap:.0003}),6);
 for(const evap of [0,-1,undefined])assert.equal(adaptiveFastDryChunk(state,1000,{evap}),50);
 assert.equal(adaptiveFastDryChunk({...state,fastChunks:1,lastWetCounter:1000},1000,{evap:.0003}),6);
 assert.equal(adaptiveFastDryChunk({...state,fastChunks:1,lastWetCounter:1000},1000),200);
 const run=async(forceWet=false)=>{
  const h=Object.assign(Object.create(GpuSheet.prototype),{
   resident:true,ntiles:64,epoch:0,o:{...DEFAULTS,levelFloor:.01},elapsed:0,chunks:[],
   setOptions(o){Object.assign(this.o,o);},step(n){this.chunks.push(n);this.elapsed+=n;},noteCount(){},
   async surfaceLevel(){return 0;},
   async counters(){const c=new Uint32Array(8);c[0]=1;c[1]=forceWet||this.elapsed<16?1:0;c[6]=1;new Float32Array(c.buffer)[7]=.025;return c;},
  });
  h.dryBegin(30,DEFAULTS,{level:10,levelMax:10,analyticTail:true,dt:14});
  await h.dryAdvance();return h;
 };
 const dry=await run();assert.deepEqual(dry.chunks,[5,5,4,6]);assert.equal(await dry.dryEnd(),20);
 const stillWet=await run(true);assert.equal(stillWet.elapsed,30);assert.equal(stillWet.dryS.done,false);
 await assert.rejects(stillWet.dryEnd(),/still wet/);
});

test('adaptive long wet chunks cut maps over 3x while retaining measured termination and limits',async()=>{
 const run=async({override=null,max=1000,until=Infinity}={})=>{
  const h=Object.assign(Object.create(GpuSheet.prototype),{
   resident:true,ntiles:64,epoch:0,o:{wetEps:.003},elapsed:0,
   setOptions(){},step(n){this.elapsed+=n;},noteCount(){},
   async counters(){const c=new Uint32Array(8);c[0]=64;c[1]=this.elapsed<625?32:0;c[6]=c[1];new Float32Array(c.buffer)[7]=1;return c;},
  });
  h.dryBegin(max,DEFAULTS,{level:0,levelMax:0,analyticTail:true});h.dryS.chunkOverride=override;
  await h.dryAdvance(until);return h;
 };
 const fixed=await run({override:50}),adaptive=await run();
 assert.equal(await adaptive.dryEnd(),650);assert.equal(await fixed.dryEnd(),650);
 assert.equal(adaptive.dryTelemetry.lastWetCounter,0);
 assert(fixed.dryTelemetry.counterReads/adaptive.dryTelemetry.counterReads>=3);
 const limited=await run({max:600});assert.equal(limited.elapsed,600);
 await assert.rejects(limited.dryEnd(),/still wet/);
 const watched=await run({until:123});assert.equal(watched.elapsed,123);assert.equal(watched.dryS.done,false);
});
