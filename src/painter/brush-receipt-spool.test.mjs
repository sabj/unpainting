import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createPaintLog } from './runtime.mjs';
import { createBrushReceiptJournal } from './brush-receipt-spool.mjs';
import { decodeBrushReceipt, receiptFloor, receiptStride, simulateReceiptAppend, SH_RECEIPT_IDX, SH_RECEIPT_FLOOR, RECEIPT_WGSL } from '../physics/gpu/brush-receipts.mjs';
import { SectionBrushGpu } from '../physics/gpu/section-brush-gpu.mjs';
import { GpuSheet } from '../physics/gpu/stepfull.mjs';

function readGzLines(file) {
  const raw = file.endsWith('.gz') ? zlib.gunzipSync(fs.readFileSync(file)).toString('utf8') : fs.readFileSync(file, 'utf8');
  return raw.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
}

function makeBstr({ lanes, K, capacity, idx, bellyW, bellyP, hairW, hairP }) {
  const H0 = 64, HS = 4 + K;
  const f32 = new Float32Array(H0 + (lanes + 1) * HS);
  const u32 = new Uint32Array(f32.buffer);
  u32[0] = lanes;
  u32[1] = K;
  f32[4] = capacity;
  u32[27] = H0;
  u32[29] = HS;
  u32[SH_RECEIPT_IDX] = idx;
  f32[SH_RECEIPT_FLOOR] = receiptFloor(capacity);
  for (let j = 0; j < lanes; j++) {
    const o = H0 + j * HS;
    f32[o] = hairW(j);
    for (let k = 0; k < K; k++) f32[o + 4 + k] = hairP(j, k);
  }
  const bb = H0 + lanes * HS;
  f32[bb] = bellyW;
  for (let k = 0; k < K; k++) f32[bb + 4 + k] = bellyP(k);
  return f32;
}

test('compact receipt reference preserves JS binary64 sums and readbackAmount faults', () => {
  const K = 16, lanes = 64, capacity = 100;
  const recBuf = new Float32Array(8 * receiptStride(K));

  // Large belly + many small hairs where naive f32 sum loses precision.
  const bstr = makeBstr({
    lanes, K, capacity, idx: 0,
    bellyW: 10000,
    bellyP: k => 5000 + k * 100,
    hairW: j => 0.0005 + (j % 5) * 0.0001,
    hairP: (j, k) => (k + 1) * 0.00025 + j * 0.00001,
  });
  simulateReceiptAppend(bstr, recBuf);
  const decoded = decodeBrushReceipt(recBuf, 0, K, K, capacity);

  // Reference JS f64 sum over the exact f32 BSTR entries.
  const H0 = 64, HS = 4 + K;
  let refW = bstr[H0 + lanes * HS];
  const refP = Array.from({ length: K }, (_, k) => bstr[H0 + lanes * HS + 4 + k]);
  for (let j = 0; j < lanes; j++) {
    refW += bstr[H0 + j * HS];
    for (let k = 0; k < K; k++) refP[k] += bstr[H0 + j * HS + 4 + k];
  }
  assert.equal(decoded.waterMass, refW);
  assert.deepEqual(decoded.pigmentMass, refP);

  // Sub-ULP negative float32 rounding (-1e-10) is clamped to 0, matching readbackAmount.
  const tinyNeg = makeBstr({
    lanes: 4, K: 2, capacity: 40, idx: 1,
    bellyW: 2.0, bellyP: k => (k === 0 ? -1e-10 : 0.5),
    hairW: () => -1e-10, hairP: () => -1e-10,
  });
  const smallBuf = new Float32Array(6 * receiptStride(2));
  simulateReceiptAppend(tinyNeg, smallBuf);
  const clamped = decodeBrushReceipt(smallBuf, 1, 2, 2, 40);
  assert.equal(clamped.waterMass, 2);
  assert.deepEqual(clamped.pigmentMass, [0, 0.5]);
  assert.deepEqual(clamped.pigmentConcentration, [0, 0.25]);

  // Negative value below -2^-23 * max(1, capacity) throws hair/belly fault matching readbackAmount.
  const badHair = makeBstr({
    lanes: 4, K: 2, capacity: 40, idx: 2,
    bellyW: 1, bellyP: () => 0,
    hairW: j => (j === 2 ? -0.01 : 0.5), hairP: () => 0,
  });
  simulateReceiptAppend(badHair, smallBuf);
  assert.throws(() => decodeBrushReceipt(smallBuf, 2, 2, 2, 40), /GPU brush readback: hair water/);

  const badBellyPig = makeBstr({
    lanes: 4, K: 2, capacity: 40, idx: 3,
    bellyW: 1, bellyP: k => (k === 1 ? NaN : 0),
    hairW: () => 0.5, hairP: () => 0,
  });
  simulateReceiptAppend(badBellyPig, smallBuf);
  assert.throws(() => decodeBrushReceipt(smallBuf, 3, 2, 2, 40), /GPU brush readback: belly pigment/);

  // brushK < K slices pigmentMass to brushK while validating all K channels.
  const sliced = decodeBrushReceipt(recBuf, 0, K, 3, capacity);
  assert.equal(sliced.pigmentMass.length, 3);
  assert.equal(sliced.pigmentConcentration.length, 3);

  // WGSL kernel text sanity checks for WebGPU/Metal validity.
  assert.match(RECEIPT_WGSL, /@compute @workgroup_size\(32\)/);
  assert.match(RECEIPT_WGSL, /fn section_receipt_append/);
  assert.match(RECEIPT_WGSL, /var<storage, read> BSTR/);
  assert.match(RECEIPT_WGSL, /var<storage, read_write> RECEIPTS/);
});

test('SectionBrushGpu appends compact receipts in-batch, grows buffer with GPU copy, and resolves in one readback', async () => {
  globalThis.GPUBufferUsage = { COPY_SRC: 1, COPY_DST: 2, MAP_READ: 4, STORAGE: 128 };
  globalThis.GPUMapMode = { READ: 1 };
  globalThis.GPUShaderStage = { COMPUTE: 4 };

  const K = 2, stride = receiptStride(K);
  let maps = 0, receiptDispatches = 0, copyBetweenReceipts = 0;
  const buffers = [];
  const d = {
    limits: { maxStorageBufferBindingSize: 64 * 1024 * 1024, maxBufferSize: 64 * 1024 * 1024 },
    queue: {
      writeBuffer(dst, off, src) {
        new Uint8Array(dst._data, off, src.byteLength).set(new Uint8Array(src.buffer, src.byteOffset, src.byteLength));
      },
      submit(cmds) {
        for (const cmd of cmds) for (const op of cmd) op();
      },
      async onSubmittedWorkDone() {},
    },
    createBindGroupLayout(desc) { return { desc }; },
    createPipelineLayout(desc) { return { desc }; },
    createShaderModule(desc) { return { desc }; },
    createComputePipeline(desc) { return { label: desc.label }; },
    createBindGroup(desc) { return { entries: desc.entries }; },
    createBuffer({ size, usage }) {
      const buf = {
        size, usage, destroyed: false, _data: new ArrayBuffer(size),
        async mapAsync() { maps++; },
        getMappedRange(off = 0, len = size) { return this._data.slice(off, off + len); },
        unmap() {},
        destroy() { this.destroyed = true; },
      };
      buffers.push(buf);
      return buf;
    },
    createCommandEncoder() {
      const ops = [];
      let curPipe = null, curBg = null;
      return {
        copyBufferToBuffer(src, so, dst, doff, bytes) {
          ops.push(() => {
            if (src.usage & GPUBufferUsage.STORAGE && dst.usage & GPUBufferUsage.STORAGE) copyBetweenReceipts++;
            new Uint8Array(dst._data, doff, bytes).set(new Uint8Array(src._data, so, bytes));
          });
        },
        beginComputePass() {
          return {
            setBindGroup(_slot, bg) { ops.push(() => { curBg = bg; }); },
            setPipeline(pipe) { ops.push(() => { curPipe = pipe; }); },
            dispatchWorkgroups() {
              ops.push(() => {
                if (curPipe?.label === 'section_receipt_append') {
                  receiptDispatches++;
                  const bstr = curBg.entries.find(e => e.binding === 0).resource.buffer;
                  const rec = curBg.entries.find(e => e.binding === 1).resource.buffer;
                  simulateReceiptAppend(new Float32Array(bstr._data), new Float32Array(rec._data));
                }
              });
            },
            end() {},
          };
        },
        finish() { return ops; },
      };
    },
  };

  const bstrBuf = d.createBuffer({ size: 4096, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
  const sh = {
    device: d, batch: true, SB: 1000, K, b: { BSTR: bstrBuf },
    timestamps: { begin: e => e.beginComputePass() },
    batchItems: [], brushSlots: new Map(), epoch: 0,
    stepsInPass() {},
    brushBuffer: GpuSheet.prototype.brushBuffer,
    flushStrokes: GpuSheet.prototype.flushStrokes,
  };
  const sb = Object.assign(Object.create(SectionBrushGpu.prototype), {
    sheet: sh, dataWords: Infinity, pSmall: [{}, {}, {}, {}], bgFused: { entries: [] },
  });

  // Queue slot 0, then slot 2048 (forces receipt buffer growth from 2048 -> 4096 with GPU copy).
  const H0 = 64, HS = 4 + K, S0 = H0 + 2 * HS, SP = 33;
  const makeStrokeData = (water, pig0, pig1) => {
    const f = new Float32Array(S0 + SP), u = new Uint32Array(f.buffer);
    u[0] = 1; u[1] = K; f[4] = 40; u[24] = 1; u[26] = SP; u[27] = H0; u[28] = S0; u[29] = HS;
    f[H0] = water * 0.25; f[H0 + 4] = pig0 * 0.25; f[H0 + 5] = pig1 * 0.25;
    f[H0 + HS] = water * 0.75; f[H0 + HS + 4] = pig0 * 0.75; f[H0 + HS + 5] = pig1 * 0.75;
    u[S0 + 28] = 0xFFFFFFFF;
    return f;
  };

  await sb.run(makeStrokeData(10, 4, 1), { planFloats: S0, nSteps: 1, sp: SP, s0: S0, cont: 0, h0: H0, slot: 0, seq: 1, state: 1, receiptIndex: 0 });
  assert.equal(maps, 0, 'queueing receipt-recorded stroke does not map GPU memory');
  await sb.run(makeStrokeData(6, 2, 0.5), { planFloats: S0, nSteps: 1, sp: SP, s0: S0, cont: 0, h0: H0, slot: 0, seq: 2, state: 1, receiptIndex: 2048 });
  assert.equal(maps, 0, 'growing receipt buffer does not map GPU memory');
  assert.equal(copyBetweenReceipts, 1, 'growth copies prior GPU receipt buffer');
  assert.equal(receiptDispatches, 1, 'second stroke remains batched until readReceipts flushes');

  const raw = await sb.readReceipts(2049, K);
  assert.equal(receiptDispatches, 2, 'readReceipts flushes batched strokes before single mapAsync');
  assert.equal(maps, 1, 'single host readback resolves all receipts');
  assert.equal(raw.length, 2049 * stride);
  const r0 = decodeBrushReceipt(raw, 0, K, K, 40);
  const r2048 = decodeBrushReceipt(raw, 2048, K, K, 40);
  assert.equal(r0.waterMass, 10);
  assert.deepEqual(r0.pigmentMass, [4, 1]);
  assert.equal(r2048.waterMass, 6);
  assert.deepEqual(r2048.pigmentMass, [2, 0.5]);

  const activeReceiptBuf = sb.bReceipts;
  sb.destroy();
  assert.equal(activeReceiptBuf.destroyed, true, 'destroy releases GPU receipt buffer');
});

test('createBrushReceiptJournal preserves exact command order, joins continuation chains and wash deliveries, and cleans up spool', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brush-receipt-journal-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const JSONL = createPaintLog();
  t.after(() => JSONL.close());

  const resolvedBatches = [
    [
      // Slot 0: after stroke 1 (pigment brush dropped from [2, 0] to [1.2, 0])
      { waterMass: 8, pigmentMass: [1.2, 0], pigmentConcentration: [0.15, 0] },
      // Slot 1: after stroke 2 (undipped continuation of stroke 1: dropped from [1.2, 0] to [0.5, 0.1])
      { waterMass: 5, pigmentMass: [0.5, 0.1], pigmentConcentration: [0.1, 0.02] },
      // Slot 2: after stroke 3 (clean-water stroke picked up [0, 0.2])
      { waterMass: 4, pigmentMass: [0, 0.2], pigmentConcentration: [0, 0.05] },
    ],
    [
      // Second resolve batch (after a mid-run boundary)
      { waterMass: 7, pigmentMass: [0.4, 0], pigmentConcentration: [0.4 / 7, 0] },
    ],
  ];
  let readCalls = 0;
  const mockLink = {
    receiptMeta: [{}, {}, {}],
    readBrushReceipts({ reset }) {
      const batch = resolvedBatches[readCalls++];
      if (reset) this.receiptMeta = [];
      return batch;
    },
  };
  const sheet = { _gpu: mockLink };
  const journal = createBrushReceiptJournal({ out: dir, JSONL, sheet });
  const commandsPath = path.join(dir, 'value-commands.jsonl');
  const washPath = path.join(dir, 'wash-delivery.jsonl');

  // Pre-stroke event written directly before spool starts.
  JSONL.append(commandsPath, JSON.stringify({ kind: 'sitting-start', pass: 1 }) + '\n');

  // Stroke 1: dipped pigment brush.
  const dip1 = { waterMass: 10, pigmentMass: [2, 0], pigmentConcentration: [0.2, 0] };
  journal.recordStroke({
    record: { id: 'value-contact-1', commandId: 1, intent: 'sky', kind: 'pigment', brushBefore: dip1, geometry: [{ x: 1, y: 1 }] },
    beforeIndex: null,
    afterIndex: 0,
  });

  // Interleaved non-stroke command while spooling is active.
  JSONL.append(commandsPath, JSON.stringify({ kind: 'rewet', intent: 'sky' }) + '\n');

  // Stroke 2: undipped continuation of stroke 1 (beforeIndex = 0, afterIndex = 1).
  journal.recordStroke({
    record: { id: 'value-contact-2', commandId: 2, intent: 'sky', kind: 'pigment', brushBefore: null, geometry: [{ x: 2, y: 2 }] },
    beforeIndex: 0,
    afterIndex: 1,
  });

  // Stroke 3: clean-water stroke.
  const dipWater = { waterMass: 6, pigmentMass: [0, 0], pigmentConcentration: [0, 0] };
  journal.recordStroke({
    record: { id: 'value-contact-3', commandId: 3, intent: 'sky', kind: 'clean-water', brushBefore: dipWater, geometry: [{ x: 3, y: 3 }] },
    beforeIndex: null,
    afterIndex: 2,
  });

  // Passage 1 wash delivery with deferred deltas, followed by Passage 2 with 0 strokes (order preserved).
  journal.deferWashReceipt(
    { intent: 'sky', pass: 1, brushReleasedPigment: [0, 0], waterBrushPigmentChange: [0, 0], pigmentStrokes: 2, waterStrokes: 1 },
    [
      { paint: true, brushToSheet: 2, beforePigment: dip1.pigmentMass, beforeIndex: null, afterIndex: 0 },
      { paint: true, brushToSheet: 2, beforePigment: null, beforeIndex: 0, afterIndex: 1 },
      { paint: false, brushToSheet: 2, beforePigment: dipWater.pigmentMass, beforeIndex: null, afterIndex: 2 },
    ],
  );
  journal.deferWashReceipt({ intent: 'empty-passage', pass: 2, brushReleasedPigment: [0, 0], waterBrushPigmentChange: [0, 0], pigmentStrokes: 0, waterStrokes: 0 }, []);

  // Trailing non-stroke event before resolve.
  JSONL.append(commandsPath, JSON.stringify({ kind: 'checkpoint', pass: 1 }) + '\n');

  const stats1 = await journal.resolve();
  assert.deepEqual(stats1, { resolved: 3, commands: 3, washes: 2 });
  assert.equal(readCalls, 1);

  // Mid-run continued painting (second batch) and post-paint event.
  mockLink.receiptMeta = [{}];
  const dip2 = { waterMass: 9, pigmentMass: [1, 0], pigmentConcentration: [1 / 9, 0] };
  journal.recordStroke({
    record: { id: 'value-contact-4', commandId: 4, intent: 'ground', kind: 'pigment', brushBefore: dip2, geometry: [{ x: 4, y: 4 }] },
    beforeIndex: null,
    afterIndex: 0,
  });
  const stats2 = await journal.resolve();
  assert.deepEqual(stats2, { resolved: 1, commands: 1, washes: 0 });
  assert.equal(readCalls, 2);

  // Post-paint event written directly after spooling stops.
  JSONL.append(commandsPath, JSON.stringify({ kind: 'physical-film-remove' }) + '\n');
  JSONL.flush();

  // No stray temp spool files left behind.
  const files = fs.readdirSync(dir);
  assert.equal(files.some(f => f.includes('pending')), false, `stray spool files: ${files}`);

  const commands = readGzLines(path.join(dir, 'value-commands.jsonl.gz'));
  assert.deepEqual(
    commands.map(c => c.id ?? c.kind),
    ['sitting-start', 'value-contact-1', 'rewet', 'value-contact-2', 'value-contact-3', 'checkpoint', 'value-contact-4', 'physical-film-remove'],
    'exact chronological order preserved across spooled strokes and interleaved events',
  );

  // Verify joined brushBefore & brushAfter values (including continuation stroke 2!).
  const c1 = commands[1], c2 = commands[3], c3 = commands[4], c4 = commands[6];
  assert.equal(c1.status, 'EXECUTED');
  assert.deepEqual(c1.brushBefore, dip1);
  assert.deepEqual(c1.brushAfter, resolvedBatches[0][0]);
  assert.equal(c2.status, 'EXECUTED');
  assert.deepEqual(c2.brushBefore, resolvedBatches[0][0], 'undipped continuation joins prior stroke GPU state as brushBefore');
  assert.deepEqual(c2.brushAfter, resolvedBatches[0][1]);
  assert.deepEqual(c3.brushBefore, dipWater);
  assert.deepEqual(c3.brushAfter, resolvedBatches[0][2]);
  assert.deepEqual(c4.brushBefore, dip2);
  assert.deepEqual(c4.brushAfter, resolvedBatches[1][0]);

  // Verify wash-delivery.jsonl deltas and passage ordering.
  const washes = readGzLines(washPath);
  assert.equal(washes.length, 2);
  assert.equal(washes[0].intent, 'sky');
  assert.equal(washes[1].intent, 'empty-passage');
  // Pigment delta: stroke 1 (2 - 1.2)*2 + stroke 2 (1.2 - 0.5)*2 = 3.0; ch1: (0 - 0)*2 + (0 - 0.1)*2 = -0.2
  assert.ok(Math.abs(washes[0].brushReleasedPigment[0] - 3.0) < 1e-12);
  assert.ok(Math.abs(washes[0].brushReleasedPigment[1] - (-0.2)) < 1e-12);
  // Water stroke delta: (0 - 0)*2 = 0; ch1: (0 - 0.2)*2 = -0.4
  assert.ok(Math.abs(washes[0].waterBrushPigmentChange[0] - 0) < 1e-12);
  assert.ok(Math.abs(washes[0].waterBrushPigmentChange[1] - (-0.4)) < 1e-12);
});

test('paper samples keep their stroke, field, and order across a journal flush', async t => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'paper-receipts-'));
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  const JSONL = createPaintLog();
  t.after(() => JSONL.close());
  const brushAfter = { waterMass: 2 };
  const link = {
    receiptMeta: [{}],
    readBrushReceipts() { this.receiptMeta = []; return [brushAfter]; },
    paperReceiptCount: 2,
    readPaperReceipts() { this.paperReceiptCount = 0; return ({ index }) => ({ cells: 7 + index }); },
  };
  const journal = createBrushReceiptJournal({ out, JSONL, sheet: { _gpu: link } });
  const record = { brushBefore: { waterMass: 3 }, primary: { cells: 0 }, neighbors: null };
  journal.recordStroke({ record, afterIndex: 0, paperRefs: [{ slot: 1, index: 0 }] });
  journal.recordStroke({ record: { ...record, primary: null, neighbors: { cells: 1 } },
    afterIndex: null, brushAfter, paperRefs: [{ slot: 0, index: 1 }] });
  assert.equal(journal.hasPending(), true);
  assert.deepEqual(await journal.resolve(), { resolved: 1, commands: 2, washes: 0 });
  assert.equal(journal.hasPending(), false);
  JSONL.flush();
  const commands = readGzLines(path.join(out, 'value-commands.jsonl.gz'));
  assert.deepEqual(commands, [
    { ...record, neighbors: { cells: 7 }, status: 'EXECUTED', brushAfter },
    { ...record, primary: { cells: 8 }, neighbors: { cells: 1 }, status: 'EXECUTED', brushAfter },
  ]);
  link.paperReceiptCount = 1;
  journal.recordStroke({ record, afterIndex: null, brushAfter, paperRefs: [{ slot: 1, index: 1 }] });
  await assert.rejects(journal.resolve(), /out-of-order GPU paper receipt/);
});

test('createBrushReceiptJournal propagates GPU receipt faults without writing corrupted receipts', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brush-receipt-fault-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const JSONL = createPaintLog();
  const sheet = {
    _gpu: {
      receiptMeta: [{}],
      readBrushReceipts() {
        throw new Error('GPU brush readback: hair water -0.05 is below zero by more than float32 rounding (-0.000004768)');
      },
    },
  };
  const journal = createBrushReceiptJournal({ out: dir, JSONL, sheet });
  journal.recordStroke({
    record: { id: 'value-contact-1', commandId: 1, intent: 'bad', kind: 'pigment', brushBefore: { waterMass: 5, pigmentMass: [1], pigmentConcentration: [0.2] }, geometry: [{ x: 1, y: 1 }] },
    beforeIndex: null,
    afterIndex: 0,
  });
  journal.deferWashReceipt({ intent: 'bad', brushReleasedPigment: [0], waterBrushPigmentChange: [0], pigmentStrokes: 1, waterStrokes: 0 }, [
    { paint: true, brushToSheet: 1, beforePigment: [1], beforeIndex: null, afterIndex: 0 },
  ]);

  await assert.rejects(() => journal.resolve(), /GPU brush readback: hair water/);
  JSONL.close();
  assert.equal(fs.existsSync(path.join(dir, 'value-commands.jsonl.gz')), false, 'corrupted commands are not written');
  assert.equal(fs.existsSync(path.join(dir, 'wash-delivery.jsonl')), false, 'corrupted wash receipts are not written');
  assert.equal(fs.readdirSync(dir).some(f => f.includes('pending')), false, 'close removes temp spool after fault');
});

test('hardware compact receipts match the JS reference at every bit, including mixed exponents and ties', async t => {
  let device;
  try {
    const w = await import('webgpu'); Object.assign(globalThis,w.globals);
    const { openGpu }=await import('../physics/gpu/stepfull.mjs');
    ({device}=await openGpu(w.create([]),{hardware:process.env.GPU_REQUIRED==='1'}));
  }catch(error){if(process.env.GPU_REQUIRED==='1')throw error;return t.skip(error.message);}
  const K=6, lanes=129, N=12, expected=new Uint32Array(N*receiptStride(K));
  const actual=device.createBuffer({size:expected.byteLength,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC});
  const read=device.createBuffer({size:expected.byteLength,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST});
  const buffers=[];
  try{
    device.pushErrorScope('validation');
    const module=device.createShaderModule({code:RECEIPT_WGSL});
    assert.deepEqual((await module.getCompilationInfo()).messages.filter(m=>m.type==='error').map(m=>m.message),[]);
    const pipeline=await device.createComputePipelineAsync({layout:'auto',compute:{module,entryPoint:'section_receipt_append'}});
    const enc=device.createCommandEncoder(),pass=enc.beginComputePass();pass.setPipeline(pipeline);
    for(let idx=0;idx<N;idx++){
      const value=(j,k)=>{
        if(idx===0)return j===7?2**-149:0;
        if(idx===1)return j===0?1:2**-53;
        if(idx===2)return j===0?1+2**-23:j%2?2**-53:2**-52;
        const exp=(Math.imul(j+idx*17,2591)+k*313)%269-149;
        return 2**exp*(1+(j%13)/16);
      };
      const bstr=makeBstr({lanes,K,capacity:40.25,idx,bellyW:idx===3?2**120:0,bellyP:k=>idx===4?2**(-100+k):0,hairW:j=>value(j,0),hairP:(j,k)=>value(j,k+1)});
      simulateReceiptAppend(bstr,expected);
      const buffer=device.createBuffer({size:bstr.byteLength,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});buffers.push(buffer);
      device.queue.writeBuffer(buffer,0,bstr);
      pass.setBindGroup(0,device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:[{binding:0,resource:{buffer}},{binding:1,resource:{buffer:actual}}]}));
      pass.dispatchWorkgroups(1);
    }
    pass.end();enc.copyBufferToBuffer(actual,0,read,0,expected.byteLength);device.queue.submit([enc.finish()]);
    await read.mapAsync(GPUMapMode.READ);const got=new Uint32Array(read.getMappedRange()).slice();read.unmap();
    const err=await device.popErrorScope();assert.equal(err,null,err?.message);assert.deepEqual(got,expected);
  }finally{await device.queue.onSubmittedWorkDone();for(const b of [...buffers,actual,read])b.destroy();device.destroy();}
});
