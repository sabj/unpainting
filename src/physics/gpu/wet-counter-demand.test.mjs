import test from 'node:test';
import assert from 'node:assert/strict';
import {GpuSheet} from './stepfull.mjs';

// fused: a device with the storage buffers for the fused finishing kernels (stepfull.mjs buildShaderSources)
const FUSED=new Set(['p5c_wetfrontier','p5c_wetscan','p5ab','apply_f0_p3a_dep','apply_f1_p3a_dep']);
function host({resident=true,persistent=false,dampOnly=false,fused=true}={}) {
  const events=[];
  const pass={setPipeline(name){events.push(name);},setBindGroup(){},dispatchWorkgroups(){},dispatchWorkgroupsIndirect(){},end(){}};
  const h=Object.assign(Object.create(GpuSheet.prototype),{
    timeChunks:1,flowTime:{iters:2},poreTime:{iters:1},resident,persistent,cap:4,workers:2,ntiles:4,K:1,act:[0],o:{edgeWidth:2,flowIters:2,slide:1},
    dryS:dampOnly?{dampOnly:true}:null,b:{CTR:{},ARGS:{}},
    p:new Proxy({}, {get:(_,key)=>!fused&&FUSED.has(key)?undefined:key}),bg:{},timestamps:{begin(){return pass;}},
    device:{createCommandEncoder(){return {clearBuffer(_,offset,size){events.push(['clear',offset,size]);},finish(){return {};}};},queue:{submit(){events.push('submit');}}}
  });
  return {h,pass,events};
}

test('steps preserve the frontier every time and measure counters only on demand',()=>{
  for(const fused of [false,true])for(const options of [{},{resident:false},{persistent:true},{dampOnly:true}]) {
    const {h,pass,events}=host({...options,fused});
    h.stepsInPass(pass,200);
    assert.equal(events.filter(x=>x===(fused?'p5c_wetfrontier':'wetfrontier')).length,200);
    assert.equal(events.filter(x=>x==='wetscan').length,0);
    h.measureWetCounters(); h.measureWetCounters();
    assert.equal(events.filter(x=>x==='wetmeasure').length,1);
    assert.deepEqual(events.filter(Array.isArray),[['clear',4,4],['clear',24,8]]);
    h.stepsInPass(pass,1); h.measureWetCounters();
    assert.equal(events.filter(x=>x==='wetmeasure').length,2);
  }
});

test('a requested chunk result scans only its last step, without another submission',()=>{
  for(const fused of [false,true]) {
    const {h,pass,events}=host({fused});
    h.stepsInPass(pass,200,true); h.measureWetCounters();
    assert.equal(events.filter(x=>x===(fused?'p5c_wetscan':'wetscan')).length,1);
    assert.equal(events.filter(x=>x===(fused?'p5c_wetfrontier':'wetfrontier')).length,199);
    assert.equal(events.filter(x=>x==='submit').length,0);
    assert.equal(h.wetCountersDirty,false);
  }
});
