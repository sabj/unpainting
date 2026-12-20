import test from 'node:test';
import assert from 'node:assert/strict';
import {PaperGate} from './paper-gate.mjs';

test('paper gates reuse bindings across request counts and rebuild them after allocation growth',async()=>{
 const saved=[globalThis.GPUBufferUsage,globalThis.GPUMapMode];globalThis.GPUBufferUsage={UNIFORM:1,COPY_DST:2,STORAGE:4,COPY_SRC:8,MAP_READ:16};globalThis.GPUMapMode={READ:1};
 let binds=0;const counts=[];
 let allocations=0;const copied=[];
 const device={createShaderModule(){return {};},createComputePipeline(){return {getBindGroupLayout(){return {};}};},createBuffer({size}){const id=++allocations;return {id,size,destroy(){},async mapAsync(){},getMappedRange(_offset,bytes){return new ArrayBuffer(bytes);},unmap(){}};},createBindGroup(){binds++;return {};},queue:{writeBuffer(buffer,_offset,data){if(buffer.id===1)counts.push(data[0]);},submit(){}},createCommandEncoder(){return {beginComputePass(){return {setPipeline(){},setBindGroup(){},dispatchWorkgroups(){},end(){}};},clearBuffer(){},copyBufferToBuffer(_a,_ax,_b,_bx,bytes){copied.push(bytes);},finish(){return {};}};}};
 const gate=new PaperGate(device),sheet={w:100,b:{W:{},S:{},PAPER:{}}};
 try{
   for(const n of [33,44])await gate.read(sheet,new Uint32Array(n));assert.equal(binds,2);
   await gate.read(sheet,new Uint32Array(44),[37,20]);const full=binds;assert.ok(full>2);
   await gate.read(sheet,new Uint32Array(44),[36,19]);assert.equal(binds,full);
   await gate.read(sheet,new Uint32Array(100));assert.equal(binds,full+1,'growth rebuilds the cell pass but not the summary pass');
   await gate.gather(sheet,new Uint32Array(9));await gate.gather(sheet,new Uint32Array(7));assert.equal(binds,full+2);
   assert.deepEqual(counts,[33,44,44,44,100,9,7]);assert.deepEqual(copied,[44,44,44,44,44,72,56]);
 }finally{gate.destroy();[globalThis.GPUBufferUsage,globalThis.GPUMapMode]=saved;}
});
