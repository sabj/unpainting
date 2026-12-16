import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
const tick=()=>new Promise(resolve=>setImmediate(resolve));

test('reruns release shared GPU before another attach and tag every message',async()=>{
 const source=(await fs.readFile(new URL('../../demos/lab/strokes/bench-worker.js',import.meta.url),'utf8')).replace(/^import .*;$/gm,'');
 const messages=[],calls=[];let release,attached=0;
 const pause=new Promise(resolve=>release=resolve);
 const context=vm.createContext({performance,setTimeout,Float32Array,Uint8Array,Uint8ClampedArray,
  BY_KEY:{ultramarine:{}},DEFAULTS:{},BENCH_STROKES:[{id:'one',paper:'cold'}],navigator:{gpu:{}},
  benchPigments:()=>[],layBenchStroke:async(s,{ops})=>{const sheet={n:1,w:1,h:1,paper:{mmPerCell:1}};await ops.attach(sheet);await ops.step(sheet,1,{});await ops.read(sheet);return {sheet,pigments:[],steps:1};},
  paperReflectance:()=>new Float32Array(3).fill(1),layersOf:()=>[],renderLayers:()=>new Uint8Array(3),
  postMessage:m=>messages.push(m)
 });
 vm.runInContext(source,context);
 const live={setOptions(){},step:async()=>calls.push('step'),idle:async()=>{},fix:async()=>{},pending:Promise.resolve(),setBase(){},readPixels:async()=>new Uint8ClampedArray(4),destroy(){}};
 context.loadEngine=async()=>({name:'mock',device:{},LiveSheet:{create:async()=>{attached++;calls.push('attach');if(attached===1)await pause;return live;}}});
 const run=gen=>context.onmessage({data:{type:'run',gen,mmPerCell:1,backends:['gpu']}});
 run(1);while(!attached)await tick();assert.equal(attached,1);
 run(2);run(3);await tick();assert.equal(attached,1,'old await owns GPU until it settles');
 release();await vm.runInContext('pending',context);
 assert.equal(attached,2,'queued superseded run never attaches');
 assert.deepEqual(calls,['attach','attach','step']);
 assert.ok(messages.every(m=>Number.isInteger(m.gen)));
 assert.deepEqual(messages.filter(m=>m.type==='stroke'||m.type==='done').map(m=>[m.type,m.gen]),[['stroke',3],['done',3]]);
});

test('GPU dampness is counted on the GPU in the engine turn, after the strokes are flushed, without a plane readback',async()=>{
 const source=(await fs.readFile(new URL('../../demos/lab/strokes/bench-worker.js',import.meta.url),'utf8')).replace(/^import .*;$/gm,'');
 const calls=[],W={plane:'W'};
 class StandingCounter{constructor(device){calls.push(['counter',device.id]);}async standing(buffer,n){calls.push(['count',buffer.plane,n]);return 3;}}
 const live={engine:{},gpu:{b:{W},flushStrokes(){calls.push(['flush']);}},run:async m=>{calls.push(['run',m.op]);return live.engine[m.op](m);},readRect:async()=>{throw Error('no plane readback');}};
 const context=vm.createContext({BY_KEY:{},Float32Array,g:{device:{id:'d'},StandingCounter,LiveSheet:{create:async()=>live}}});
 vm.runInContext(source,context);
 const ops=vm.runInContext('gpuOps(g)',context);await ops.attach({n:4},{});
 assert.equal(await ops.standing({n:4,w:4,h:1}),3);
 assert.equal(await ops.standing({n:4,w:4,h:1}),3);
 assert.equal(JSON.stringify(calls),JSON.stringify([['counter','d'],['run','standing'],['flush'],['count','W',4],['run','standing'],['flush'],['count','W',4]]));
});
