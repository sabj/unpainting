import test from 'node:test';
import assert from 'node:assert/strict';
import { PaperGate, PAPER_SUMMARY_BYTES } from './paper-gate.mjs';
import { openGpu } from './stepfull.mjs';

const bits = new ArrayBuffer(4), u32 = new Uint32Array(bits), f32 = new Float32Array(bits);
function next(value, direction) { f32[0] = value; u32[0] += direction; return f32[0]; }

test('hardware paper summaries preserve exact moisture thresholds, signed-f32 quantiles and centroid with 44 bytes back', async t => {
  let device;
  try {
    const { create, globals } = await import('webgpu'); Object.assign(globalThis, globals);
    ({ device } = await openGpu(create([]), { hardware: process.env.GPU_REQUIRED === '1' }));
  } catch (error) { if (process.env.GPU_REQUIRED === '1') throw error; return t.skip(error.message); }
  const gate = new PaperGate(device), n = 132100, w = 547;
  const water = new Float32Array(n), pore = new Float32Array(n), paper = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    const cap = paper[4*i] = i % 31 === 0 ? 2**-140 : (Math.imul(i+11, 2654435761) >>> 0) / 0xffffffff * 2 + .001;
    water[i] = i % 31 === 0 ? 2**-149 : i % 23 === 1 ? -0 : i % 23 === 0 ? -1 : i % 13 === 0 ? .015 : (i % 101)/5000;
    pore[i] = next(Math.max(1e-8, cap) * [0, .02, .5, .6, .6, .6, 1, 1.001][i % 8], i % 3 - 1);
    if ((i % 8) === 0) pore[i] = 0;
  }
  const buffer = data => {
    const buf=device.createBuffer({size:data.byteLength,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});device.queue.writeBuffer(buf,0,data);return buf;
  };
  const sheet = { w, b: { W: buffer(water), S: buffer(pore), PAPER: buffer(paper) } };
  const measure = async (indices, omitted = 0, full = true) => {
    const total=indices.length+omitted, ranks=full?[.95,.5].map(q=>Math.max(-1,Math.floor(q*total)-omitted)):null;
    device.pushErrorScope('validation');
    const response = await gate.read(sheet, indices, ranks);
    const validation = await device.popErrorScope();assert.equal(validation,null,validation?.message);
    assert.equal(response.byteLength,PAPER_SUMMARY_BYTES);
    const words=new Uint32Array(response.buffer);assert.equal(words[4],0);
    let waterMax=0,satMax=0,moist=0,x=0,y=0;
    for(const i of indices) {
      const s=pore[i]/Math.max(1e-8,paper[4*i]);waterMax=Math.max(waterMax,water[i]);satMax=Math.max(satMax,s);
      if(water[i]>=.015||s>=.6){moist++;x+=i%w;y+=Math.floor(i/w);}
    }
    assert.equal(response[0],waterMax);assert.equal(response[1]/Math.max(1e-8,response[2]),satMax);assert.equal(words[3],moist);
    assert.equal(words[7]+2**32*words[8],x);assert.equal(words[9]+2**32*words[10],y);
    if(full){const sorted=Float32Array.from(indices,i=>water[i]).sort();for(let j=0;j<2;j++)assert.ok(Object.is(response[5+j],ranks[j]<0?0:sorted[ranks[j]]),`rank ${j}: ${response[5+j]} versus ${sorted[ranks[j]]}`);}
  };
  try {
    await measure(Uint32Array.of(0),0);
    await measure(Uint32Array.of(1,1,31,32,9,16,17,18,19,20,38),3);
    await measure(Uint32Array.of(31,62,93,124),100);
    await measure(Uint32Array.from({length:4099},(_,i)=>(i*23)%n),29,false);
    await measure(Uint32Array.from({length:n},(_,i)=>(i*19)%n),125,true);
    // Check NaN as a failure flag rather than letting a comparator silently turn it into zero.
    device.queue.writeBuffer(sheet.b.W,0,Float32Array.of(NaN));
    const invalid=await gate.read(sheet,Uint32Array.of(0),null);
    assert.equal(new Uint32Array(invalid.buffer)[4],1);
  } finally { await device.queue.onSubmittedWorkDone();gate.destroy();Object.values(sheet.b).forEach(b=>b.destroy());device.destroy(); }
});
