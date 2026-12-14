import test from 'node:test';import assert from 'node:assert/strict';import {strokePlanBudget,strokePlanShader} from './stroke-plan-budget.mjs';import {WGSL} from './section-brush-wgsl.mjs';
test('bounded plan capacity agrees with shader paper offset and reserves CPU/GPU transient memory',()=>{const source=WGSL,old=strokePlanBudget(16,409600),large=strokePlanBudget(64,409600,{maxStorageBufferBindingSize:128*1024**2,maxBufferSize:256*1024**2});assert.equal(old.words,4194304);assert.equal(old.fitLimitWords,3900000);assert.equal(large.words,16777216);assert.equal(large.fitLimitWords,15600000);assert.equal(large.paperOffsetBytes,large.words*4);assert.equal(large.gpuBufferBytes,(large.words+409600)*4);assert.equal(large.extraMemoryReserveBytes,8*48*1024**2);assert.equal(strokePlanShader(source,old.words),source);const changed=strokePlanShader(source,large.words);assert.equal(changed.replace('const SB = 16777216u;','const SB = 4194304u;'),source);});
test('unsupported device capacity safely uses original route and impossible original allocation fails',()=>{const b=strokePlanBudget(64,409600,{maxStorageBufferBindingSize:32*1024**2,maxBufferSize:128*1024**2});assert(b.fallback&&b.effectiveMiB===16&&b.fitLimitWords===3900000);const c=strokePlanBudget(64,409600,{maxStorageBufferBindingSize:128*1024**2,maxBufferSize:32*1024**2});assert(c.fallback);assert.throws(()=>strokePlanBudget(64,409600,{maxStorageBufferBindingSize:8*1024**2,maxBufferSize:128*1024**2}),/original/);assert.throws(()=>strokePlanBudget(128),/bounded/);assert.throws(()=>strokePlanShader('wrong storage layout',4194304),/ABI/);});

import {GpuLink} from './link.mjs';
import {createBrush,dip} from '../brush.mjs';
test('a section plan past 16 MiB drains the bounded queue using its captured pre-detach bytes',()=>{
  for(const budget of [64,16]){
    const sheet={w:8,h:8,n:64,K:1},link=new GpuLink({}, {},sheet);link.resident=false;link.strokePlanMiB=budget;link.pendingPlanBytes=0;
    const calls=[];let detachedBytes=null;
    link.post=(message,transfer)=>{const cloned=structuredClone(message,{transfer});assert.equal(cloned.data.byteLength,16*1024**2);detachedBytes=message.data.byteLength;};
    link.call=message=>{calls.push(message.op);};
    const brush=createBrush({bristles:1,radius:1});dip(brush,{water:0,conc:[.1]});
    const words=16*1024**2/4,H0=64,HS=5,lanes=1,S0=H0+(lanes+1)*HS,F=new Float32Array(words);
    const plan={F,U:new Uint32Array(F.buffer),S0,SP:words-S0,H0,HS,lanes,K:1,n:1,x0:8,y0:8,x1:-1,y1:-1,wetRecorded:false};
    const previous=process.env.GPU_SYNCSTROKES;process.env.GPU_SYNCSTROKES='0';
    try{link.endSectionPlan(sheet,brush,plan,[0,0,8,8]);}finally{if(previous===undefined)delete process.env.GPU_SYNCSTROKES;else process.env.GPU_SYNCSTROKES=previous;}
    assert.equal(detachedBytes,0);
    // only a plan budget past 16 MiB can queue more plan memory than the GPU holds at once
    assert.deepEqual(calls,budget>16?['idle']:[]);assert.equal(link.pendingPlanBytes,0);assert.equal(link.stats.planQueueFlushes,budget>16?1:undefined);
    assert.equal(link.stats.strokes,1);assert.equal(link.stats.sectionGpuStrokes,1);
  }
});
