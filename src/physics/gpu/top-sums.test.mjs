import test from 'node:test';
import assert from 'node:assert/strict';
import {GpuLink} from './link.mjs';

for (const resident of [false,true]) test(`top and sums observation preserves cache validity (${resident?'paired':'ordinary'})`,()=>{
 const n=2,K=3,ops=[],sheet={layers:[Array.from({length:K},()=>new Float32Array(n))]};
 const link=Object.assign(Object.create(GpuLink.prototype),{resident,n,K,version:7,topMask:1,wetMask:2,topStale:true,stale:true,stats:{},
   topData:Float32Array.of(.5,.25,0,0,0,0),ctrl:new Int32Array(16),sumData:Float32Array.of(.125,.0625,.75,.875,0,0),
   sums:Array.from({length:K},()=>new Float32Array(n).fill(99)),sumsLive:7,
   flushDrys(){},syncLower(){},notPlanning(){},call(m){assert.equal(m.op,'delta');ops.push([m.topMask??0,m.sumMask??0]);}});
 link.syncTop(sheet,true);
 assert.deepEqual(Array.from(sheet.layers[0][0]),[.5,.25]);
 assert.equal(link.topStale,false);assert.equal(link.stale,true);assert.equal(link.version,7);
 const sums=link.wetSums(sheet);
 assert.deepEqual(sums.map(a=>Array.from(a)),[[.125,.0625],[.75,.875],[0,0]]);
 assert.deepEqual(ops,resident?[[1,3]]:[[1,0],[0,3]]);
 if(resident){link.wetSums(sheet);assert.deepEqual(ops,[[1,3]]);}
 link.version++;link.topStale=true;link.needFullUp=true;link.syncTop(sheet,true);
 assert.deepEqual(ops.at(-1),[1,0],'a pending CPU upload cannot cache GPU wet sums');
 assert.equal(link.wetSums(sheet),null);
});
