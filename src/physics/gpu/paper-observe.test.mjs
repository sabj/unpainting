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

test('one physical map transports independent compact Metal observations of same-instant groups', async t => {
  const { makePaper } = await import('../paper.mjs');
  const { createSheet, DEFAULTS } = await import('../sheet.mjs');
  const { attachGpu, gpuStats } = await import('./link.mjs');
  const { measurePaper, measurePaperBatch } = await import('../../planner/washes/wetdry.mjs');
  const w=48,h=36,n=w*h, pigment={K:[.1,.2,.7],S:[.01,.03,.04],rho:.05,omega:1.4};
  const sheet = createSheet(makePaper(w,h,{seed:9,mmPerCell:.26}),[pigment]);
  for(let i=0;i<n;i++){sheet.W[i]=i%31===0 ? -0 : (i%19)/63; sheet.s[i]=sheet.paper.capacity[i]*(i%5)/5;}
  const groups=[{cells:[8,4,4,1,0]}, {cells:[2,5,2,6],stats:'gate'}, {cells:[],stats:'gate'},
    {cells:Array.from({length:363},(_,i)=>((i*13)%n))}];
  const ref=groups.map(({cells,stats})=>measurePaper(sheet,cells,{stats}));
  const saved=process.env.GPU_PROF; process.env.GPU_PROF='1';
  let link;
  try {
    let info;
    try { info=attachGpu(sheet,DEFAULTS,{mode:'on',log(){}}); }
    catch(e){if(process.env.GPU_REQUIRED==='1')throw e;return t.skip(e.message);}
    link=sheet._gpu; assert.equal(info.backend,'gpu');
    // The main thread must not use these stale copies or populate them from the GPU.
    sheet.W.fill(NaN); sheet.s.fill(NaN);
    const pending=[];
    const delayed=measurePaperBatch(sheet,groups,{},pending);
    assert.deepEqual(pending.map(r=>r.slot),[0,1,3]);
    assert.deepEqual(delayed,[null,null,ref[2],null]);
    assert.deepEqual(measurePaperBatch(sheet,groups),ref);
    assert.deepEqual(measurePaperBatch(sheet,groups),ref,'same-version repeats reuse compact answers');
    const hit=[];
    assert.deepEqual(measurePaperBatch(sheet,groups,{},hit),ref);
    assert.deepEqual(hit,[]);
    assert.ok(sheet.W.every(Number.isNaN)&&sheet.s.every(Number.isNaN));
    const stats=gpuStats(sheet), maps=stats.gpuProf.dispatchBatches.readbacks;
    assert.deepEqual(maps.paperGateBatch,{n:1,bytes:3*44});
    assert.equal(stats.paperGate,1);assert.equal(stats.paperGateSummaries,3);assert.equal(stats.paperGateBytes,132);
    assert.equal(maps.paperCells,undefined);
    assert.equal(maps.recordPaper,undefined);
    assert.equal(maps.paperReceipts,undefined);
    // Change the device state before joining. The first rows must keep their original values.
    sheet.W.fill(0);sheet.s.fill(0);link.cpuWroteAll();
    const second=[];
    const zero=measurePaperBatch(sheet,groups.slice(0,1),{},second);
    assert.equal(second[0].index,3);
    const read=link.readPaperReceipts();
    for(const r of pending) delayed[r.slot]=read(r);
    zero[0]=read(second[0]);
    assert.deepEqual(delayed,ref);
    assert.equal(zero[0].waterMax,0);
    assert.equal(link.paperReceiptCount,0);
    assert.deepEqual(gpuStats(sheet).gpuProf.dispatchBatches.readbacks.paperReceipts,{n:1,bytes:4*44});
    t.diagnostic('3 independent nonempty groups, one actual 132-byte GPU map; no physical paper map');
    // Turn an actual uploaded GPU cell nonfinite. A bad summary may not fall back to W/S.
    sheet.W.fill(0);sheet.s.fill(0);sheet.W[4]=NaN;link.cpuWroteAll();
    measurePaperBatch(sheet,groups,{},[]);
    assert.throws(()=>link.readPaperReceipts(),/Non-finite paper state/);
    assert.throws(()=>measurePaperBatch(sheet,groups),/Non-finite paper state/);
  } finally {link?.close();if(saved===undefined)delete process.env.GPU_PROF;else process.env.GPU_PROF=saved;}
});

test('a dry check of a widely wet sheet, scanned whole on the GPU, answers as the list of its cells does', { timeout: 120000 }, async t => {
  const { createSheet, deposit, step, DEFAULTS: O } = await import('../sheet.mjs'), { makePaper } = await import('../paper.mjs'), { attachGpu } = await import('./link.mjs'), { measurePaper, measurePaperDry } = await import('../../planner/washes/wetdry.mjs');
  const w = 320, h = 260, s = createSheet(makePaper(w, h, { seed: 9, mmPerCell: 0.4 }), [{ K: [0.46, 0.29, 0.05], S: [0.02, 0.02, 0.02], rho: 0.047, omega: 0.5, gamma: 0.85 }]), ops = [];
  for (let y = 6; y < h - 6; y++) for (let x = 6; x < w - 6; x++) deposit(s, y * w + x, 0.2 + 0.1 * Math.sin(x / 9) * Math.cos(y / 7), [0.2]);
  try { attachGpu(s, { ...O, mmPerCell: 0.4, dt: 0.1 }, { mode: 'on', log() {} }); } catch (e) { if (process.env.GPU_REQUIRED === '1') throw e; return t.skip(`no GPU: ${e.message}`); }
  try {
    const link = s._gpu, call = link.call.bind(link); link.call = m => { ops.push(m.op); return call(m); };
    for (let i = 0; i < 5; i++) step(s, { ...O, mmPerCell: 0.4, dt: 0.1 });
    const whole = measurePaperDry(s), listed = measurePaper(s, Array.from({ length: w * h }, (_, i) => i), { stats: 'gate' });
    assert.ok(ops.includes('sheetGate') && ops.includes('paperGate'), ops.join(' '));
    for (const k of ['cells', 'waterMax', 'saturationMax', 'moistShare', 'dry']) assert.equal(whole[k], listed[k], k);
    assert.equal(whole.dry, false); assert.ok(whole.waterMax > 0.1);
    ops.length = 0; assert.deepEqual(measurePaperDry(s), whole); assert.deepEqual(ops, [], 'asked again of the same sheet, it is not measured again');
  } finally { s._gpu.close(); }
});
