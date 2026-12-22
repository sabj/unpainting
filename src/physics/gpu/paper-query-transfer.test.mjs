import test from 'node:test';
import assert from 'node:assert/strict';
import { GpuLink } from './link.mjs';
import { PAPER_SUMMARY_BYTES } from './paper-gate.mjs';
import { MOIST_CENTER } from './paper-cells.mjs';
import {
  beginWetOperation,
  certifyZeroPaper,
  hasZeroPaperCertificate,
  recordWetBox,
  recordWetCell,
  recordWetCells,
  syncWetReachVersion,
} from '../paper-certificate.mjs';
import { measurePaper, measurePaperBatch, measurePaperDry } from '../../planner/washes/wetdry.mjs';

const WORDS = PAPER_SUMMARY_BYTES / 4;

function summarizeCells(sheetWidth, getCell, indices, ranks) {
  const buf = new ArrayBuffer(PAPER_SUMMARY_BYTES);
  const f32 = new Float32Array(buf);
  const u32 = new Uint32Array(buf);
  const scratch = new Float32Array(3);
  const scratchBits = new Uint32Array(scratch.buffer);
  let waterMax = 0, bestPore = 0, bestCap = 1, bestSat = 0;
  let moist = 0, invalid = 0, sumX = 0n, sumY = 0n;
  const waters = ranks ? new Float32Array(indices.length) : null;

  for (let k = 0; k < indices.length; k++) {
    const i = indices[k];
    const cell = getCell(i);
    scratch[0] = cell.w;
    scratch[1] = cell.s;
    scratch[2] = cell.cap;
    const wb = scratchBits[0], sb = scratchBits[1], cb = scratchBits[2];
    const wExp = (wb >>> 23) & 255, sExp = (sb >>> 23) & 255, cExp = (cb >>> 23) & 255;
    if (wExp === 255 || sExp === 255 || (cExp === 255 && (cb & 0x7fffff) !== 0)) {
      invalid = 1;
      if (waters) waters[k] = scratch[0];
      continue;
    }
    const wPos = (wb & 0x80000000) !== 0 ? 0 : scratch[0];
    const sPos = cb === 0x7f800000 || (sb & 0x80000000) !== 0 ? 0 : scratch[1];
    const cap = scratch[2];
    if (waters) waters[k] = scratch[0];
    if (wPos > waterMax) waterMax = wPos;
    const sat = sPos / Math.max(1e-8, cap);
    if (sPos > 0 && sat > bestSat) {
      bestSat = sat;
      bestPore = sPos;
      bestCap = cap;
    }
    if (wPos >= Math.fround(0.015) || sat >= 0.6) {
      moist++;
      const y = Math.floor(i / sheetWidth), x = i - y * sheetWidth;
      sumX += BigInt(x);
      sumY += BigInt(y);
    }
  }

  f32[0] = waterMax;
  f32[1] = bestPore;
  f32[2] = bestCap;
  u32[3] = moist;
  u32[4] = invalid;
  if (ranks) {
    const sorted = Float32Array.from(waters).sort();
    for (let s = 0; s < 2; s++) {
      const r = ranks[s];
      if (r === -1) f32[5 + s] = 0;
      else if (r >= 0 && r < sorted.length) f32[5 + s] = sorted[r];
      else u32[4] = 1;
    }
  }
  u32[7] = Number(sumX & 0xffffffffn);
  u32[8] = Number(sumX >> 32n);
  u32[9] = Number(sumY & 0xffffffffn);
  u32[10] = Number(sumY >> 32n);
  return u32;
}

function createMockHarness({ w, h, allocatePlanes = false, cells = new Map() } = {}) {
  const n = w * h;
  const sheet = {
    w, h, n, K: 1, layers: [], steps: 0,
    W: new Float32Array(allocatePlanes ? n : 0),
    s: new Float32Array(allocatePlanes ? n : 0),
    M: new Uint8Array(allocatePlanes ? n : 0),
    ever: new Uint8Array(allocatePlanes ? n : 0),
    G: [new Float32Array(allocatePlanes ? n : 0)],
    P: [new Float32Array(allocatePlanes ? n : 0)],
    D: [new Float32Array(allocatePlanes ? n : 0)],
    paper: { capacity: new Float32Array(allocatePlanes ? n : 0).fill(1) },
  };
  const getCell = i => {
    if (cells.has(i)) return cells.get(i);
    if (allocatePlanes) return { w: sheet.W[i], s: sheet.s[i], cap: sheet.paper.capacity[i] };
    return { w: 0, s: 0, cap: 1 };
  };

  const ctrl = new Int32Array(new SharedArrayBuffer(64));
  const rectWords = allocatePlanes ? Math.max(WORDS, n * 7) : WORDS;
  const rectData = new Float32Array(new SharedArrayBuffer(rectWords * 4));
  const messages = [];
  const storedReceipts = [];

  const worker = {
    postMessage(msg, transfer) {
      const record = { op: msg.op, msg, transfer };
      if (msg.op === 'paperGate') {
        record.indexByteLength = msg.indices.byteLength;
        record.bufferByteLength = msg.indices.buffer.byteLength;
        record.byteOffset = msg.indices.byteOffset;
        record.indicesCopy = Uint32Array.from(msg.indices);
        const summary = summarizeCells(w, getCell, msg.indices, msg.ranks);
        new Uint32Array(rectData.buffer, 0, WORDS).set(summary);
      } else if (msg.op === 'paperGateBatch') {
        record.queries = msg.queries.map(q => ({
          indexByteLength: q.indices.byteLength,
          bufferByteLength: q.indices.buffer.byteLength,
          byteOffset: q.indices.byteOffset,
          indicesCopy: Uint32Array.from(q.indices),
          ranks: q.ranks,
        }));
        msg.queries.forEach((q, idx) => {
          const summary = summarizeCells(w, getCell, q.indices, q.ranks);
          msg.out.set(summary, idx * WORDS);
        });
      } else if (msg.op === 'recordPaper') {
        assert.equal(msg.first, storedReceipts.length);
        record.queries = msg.queries.map(q => ({
          indexByteLength: q.indices.byteLength,
          bufferByteLength: q.indices.buffer.byteLength,
          byteOffset: q.indices.byteOffset,
          buffer: q.indices.buffer,
          indicesCopy: Uint32Array.from(q.indices),
          ranks: q.ranks,
        }));
        for (const q of msg.queries) {
          storedReceipts.push(summarizeCells(w, getCell, q.indices, q.ranks));
        }
      } else if (msg.op === 'paperReceipts') {
        assert.equal(msg.out.byteLength, storedReceipts.length * PAPER_SUMMARY_BYTES);
        storedReceipts.forEach((summary, idx) => msg.out.set(summary, idx * WORDS));
        storedReceipts.length = 0;
      }
      messages.push(record);
      Atomics.store(ctrl, 0, 1);
    },
  };

  const link = new GpuLink(worker, { ctrl, rectData }, sheet);
  sheet._gpu = link;
  link.stale = true;
  link.fresh.stale();
  return { sheet, link, messages, cells };
}

function measureUint32AllocBytes(fn) {
  const RealUint32Array = globalThis.Uint32Array;
  let allocatedBytes = 0;
  globalThis.Uint32Array = new Proxy(RealUint32Array, {
    construct(Target, args, newTarget) {
      const arr = Reflect.construct(Target, args, newTarget);
      if (!(args[0] instanceof ArrayBuffer) && !(args[0] instanceof SharedArrayBuffer)) {
        allocatedBytes += arr.byteLength;
      }
      return arr;
    },
  });
  try {
    return { value: fn(), allocatedBytes };
  } finally {
    globalThis.Uint32Array = RealUint32Array;
  }
}

test('fullSheet 10x10 reach.bounds on 2000x1500 sheet allocates <= 400 B, skips iterator, and preserves total', () => {
  const w = 2000, h = 1500, total = w * h;
  const cellsMap = new Map();
  const bx0 = 410, by0 = 720, bx1 = 419, by1 = 729;
  let moistCount = 0;
  for (let y = by0; y <= by1; y++) {
    for (let x = bx0; x <= bx1; x++) {
      const i = y * w + x;
      const wet = (x - bx0 + y - by0) % 4 === 0;
      if (wet) {
        cellsMap.set(i, { w: 0.08, s: 0.7, cap: 1 });
        moistCount++;
      }
    }
  }
  const { sheet, link, messages } = createMockHarness({ w, h, cells: cellsMap });

  let iteratorInvocations = 0;
  const fullCells = {
    length: total,
    fullSheet: true,
    *[Symbol.iterator]() {
      iteratorInvocations++;
      throw new Error('fullSheet iterator was called');
    },
  };
  const reach = { bounds: [bx0, by0, bx1, by1] };

  const { value: query, allocatedBytes } = measureUint32AllocBytes(() => link.paperQuery(fullCells, reach, true));
  assert.equal(iteratorInvocations, 0);
  assert.ok(allocatedBytes <= 400, `expected <= 400 B allocated, got ${allocatedBytes}`);
  assert.equal(allocatedBytes, 400);
  assert.equal(query.total, 3_000_000);
  assert.equal(query.indices.length, 100);
  assert.equal(query.indices.byteOffset, 0);
  assert.equal(query.indices.byteLength, 400);
  assert.equal(query.indices.buffer.byteLength, 400);
  assert.deepEqual(query.bounds, [bx0, by0, bx1, by1]);
  assert.deepEqual(link.paperRanks(query), [-1, -1]);

  const expectedOrder = [];
  for (let y = by0; y <= by1; y++) for (let x = bx0; x <= bx1; x++) expectedOrder.push(y * w + x);
  assert.deepEqual([...query.indices], expectedOrder);

  const measured = link.measurePaper(sheet, fullCells, reach, true);
  assert.equal(iteratorInvocations, 0);
  assert.equal(measured.waterMax, Math.fround(0.08));
  assert.equal(measured.saturationMax, Math.fround(0.7));
  assert.equal(measured.waterP95, 0);
  assert.equal(measured.waterP50, 0);
  assert.equal(measured.moistShare, moistCount / 3_000_000);
  assert.equal(measured.dry, false);
  assert.ok(Array.isArray(measured[MOIST_CENTER]));

  const gates = messages.filter(m => m.op === 'paperGate');
  assert.equal(gates.length, 1);
  assert.equal(gates[0].indexByteLength, 400);
  assert.equal(gates[0].bufferByteLength, 400);
  assert.equal(gates[0].byteOffset, 0);
  assert.equal(link.stats.paperGateIndexBytes, 400);
  assert.equal(link.stats.paperGateBytes, PAPER_SUMMARY_BYTES);

  // Verify wetdry.mjs measurePaperDry integration with paper-certificate.mjs on 2000x1500.
  certifyZeroPaper(sheet);
  beginWetOperation(sheet);
  recordWetBox(sheet, bx0, by0, bx1, by1, 0);
  link.paper.forget(link.version);
  const dryCheck = measurePaperDry(sheet);
  assert.equal(dryCheck.cells, 3_000_000);
  assert.equal(dryCheck.moistShare, moistCount / 3_000_000);
  assert.equal(dryCheck.dry, false);
  assert.equal(messages.filter(m => m.op === 'paperGate').length, 2);
  assert.equal(messages.at(-1).bufferByteLength, 400);
});

test('fullSheet query respects exactEpoch when wetCells accompanies reach.bounds and keeps exact paperRanks', () => {
  // First verify exactEpoch filtering inside a 10x10 reach.bounds on a 2000x1500 sheet.
  const w = 2000, h = 1500, total = w * h;
  const cellsMap = new Map();
  const { sheet, link, messages } = createMockHarness({ w, h, cells: cellsMap });
  const wetCells = new Uint32Array(total);
  const picked = [721 * w + 412, 724 * w + 415, 728 * w + 419];
  for (const i of picked) {
    wetCells[i] = 9;
    cellsMap.set(i, { w: 0.02, s: 0.05, cap: 1 });
  }
  // Stale epoch inside the same 10x10 box must be excluded.
  wetCells[722 * w + 413] = 8;
  cellsMap.set(722 * w + 413, { w: 0.9, s: 0.9, cap: 1 });

  const fullCells = {
    length: total,
    fullSheet: true,
    *[Symbol.iterator]() { throw new Error('fullSheet iterator was called'); },
  };
  const reach = { bounds: [410, 720, 419, 729], wetCells, exactEpoch: 9 };
  const { value: q, allocatedBytes } = measureUint32AllocBytes(() => link.paperQuery(fullCells, reach, false));
  assert.equal(allocatedBytes, picked.length * 4);
  assert.ok(allocatedBytes <= 400);
  assert.deepEqual([...q.indices], picked);
  assert.equal(q.indices.buffer.byteLength, picked.length * 4);
  assert.deepEqual(q.bounds, [412, 721, 419, 728]);

  const res = link.measurePaper(sheet, fullCells, reach, false);
  assert.equal(res.waterMax, Math.fround(0.02));
  assert.equal(res.moistShare, 3 / total);
  assert.equal(messages.at(-1).bufferByteLength, 12);

  // Also check paperRanks when omitted = total - count leaves p95 inside indices and p50 in omitted dry cells.
  const small = createMockHarness({ w: 10, h: 10, allocatePlanes: true });
  for (let y = 0; y < 2; y++) {
    for (let x = 0; x < 10; x++) {
      const i = y * 10 + x;
      small.sheet.W[i] = (i + 1) * 0.001;
    }
  }
  const smallFull = {
    length: 100,
    fullSheet: true,
    *[Symbol.iterator]() { throw new Error('small fullSheet iterator was called'); },
  };
  const fullRes = small.link.measurePaper(small.sheet, smallFull, { bounds: [0, 0, 9, 1] }, true);
  // total = 100, count = 20, omitted = 80 => floor(0.95*100)-80 = 15 (16th value = 0.016), floor(0.5*100)-80 = -1 (0).
  assert.deepEqual(small.messages.at(-1).msg.ranks, [15, -1]);
  assert.equal(fullRes.waterP95, Math.fround(0.016));
  assert.equal(fullRes.waterP50, 0);
});

test('non-fullSheet wetCells queries preserve order and duplicates, ignore approximate bounds, and slice exact buffers across paperGate, paperGateBatch, and recordPaper', () => {
  const { sheet, link, messages } = createMockHarness({ w: 32, h: 32, allocatePlanes: true });
  const cA = 20 * 32 + 25; // outside approximate bounds [0, 0, 5, 5]
  const cB = 2 * 32 + 3;
  const cC = 1 * 32 + 1;
  const cStale = 3 * 32 + 4;
  const cDry = 10 * 32 + 10;

  sheet.W[cA] = 0.05; sheet.s[cA] = 0.1;
  sheet.W[cB] = 0.002; sheet.s[cB] = 0.01;
  sheet.W[cC] = 0.02; sheet.s[cC] = 0.01;
  sheet.W[cStale] = 0.5; sheet.s[cStale] = 0.9;

  const wetCells = new Uint32Array(sheet.n);
  wetCells[cA] = 4;
  wetCells[cB] = 4;
  wetCells[cC] = 4;
  wetCells[cStale] = 3;

  // Unsorted input with duplicates of cA and cB, plus stale/dry cells that get filtered out.
  const queryA = [cA, cDry, cB, cA, cStale, cC, cB];
  const expectedA = [cA, cB, cA, cC, cB];
  const approxReach = { wetCells, exactEpoch: 4, bounds: [0, 0, 5, 5] };

  // 1. Single paperGate
  const single = link.measurePaper(sheet, queryA, approxReach, true);
  const gateMsg = messages.find(m => m.op === 'paperGate');
  assert.ok(gateMsg);
  assert.deepEqual([...gateMsg.indicesCopy], expectedA);
  assert.equal(gateMsg.bufferByteLength, expectedA.length * 4);
  assert.equal(gateMsg.indexByteLength, expectedA.length * 4);
  assert.equal(gateMsg.byteOffset, 0);
  // cA appears twice (moist), cC once (moist) => 3 moist entries out of total 7 input entries.
  assert.equal(single.moistShare, 3 / queryA.length);
  assert.equal(single.waterMax, Math.fround(0.05));

  // 2. paperGateBatch with two distinct wetCells-filtered non-fullSheet queries
  link.paper.forget(link.version);
  const queryB = Uint32Array.of(cStale, cC, cDry, cB, cDry);
  const expectedB = [cC, cB];
  const batchRes = link.measurePaperBatch(sheet, [
    { cells: queryA, reach: approxReach, full: false, slot: 0, bounds: [0, 0, 31, 31] },
    { cells: queryB, reach: { wetCells, exactEpoch: 4 }, full: true, slot: 1, bounds: [0, 0, 31, 31] },
  ]);
  assert.equal(batchRes.length, 2);
  assert.equal(batchRes[0].moistShare, 3 / queryA.length);
  assert.equal(batchRes[1].moistShare, 1 / queryB.length);
  const batchMsg = messages.find(m => m.op === 'paperGateBatch');
  assert.ok(batchMsg);
  assert.equal(batchMsg.queries.length, 2);
  assert.deepEqual([...batchMsg.queries[0].indicesCopy], expectedA);
  assert.equal(batchMsg.queries[0].bufferByteLength, expectedA.length * 4);
  assert.equal(batchMsg.queries[0].indexByteLength, expectedA.length * 4);
  assert.equal(batchMsg.queries[0].byteOffset, 0);
  assert.deepEqual([...batchMsg.queries[1].indicesCopy], expectedB);
  assert.equal(batchMsg.queries[1].bufferByteLength, expectedB.length * 4);
  assert.equal(batchMsg.queries[1].indexByteLength, expectedB.length * 4);
  assert.equal(batchMsg.queries[1].byteOffset, 0);

  // 3. recordPaper + readPaperReceipts
  link.paper.forget(link.version);
  const receipts = [];
  const pendingRes = link.measurePaperBatch(sheet, [
    { cells: queryA, reach: approxReach, full: false, slot: 0, bounds: [1, 1, 25, 20] },
    { cells: queryB, reach: { wetCells, exactEpoch: 4 }, full: true, slot: 1, bounds: [1, 1, 3, 2] },
  ], receipts);
  assert.deepEqual(pendingRes, [null, null]);
  assert.equal(receipts.length, 2);
  const recMsg = messages.find(m => m.op === 'recordPaper');
  assert.ok(recMsg);
  assert.equal(recMsg.transfer.length, 2);
  assert.equal(recMsg.queries[0].buffer, recMsg.transfer[0]);
  assert.equal(recMsg.queries[1].buffer, recMsg.transfer[1]);
  assert.equal(recMsg.queries[0].bufferByteLength, expectedA.length * 4);
  assert.equal(recMsg.queries[0].indexByteLength, expectedA.length * 4);
  assert.equal(recMsg.queries[1].bufferByteLength, expectedB.length * 4);
  assert.equal(recMsg.queries[1].indexByteLength, expectedB.length * 4);

  const resolveReceipt = link.readPaperReceipts();
  const r0 = resolveReceipt(receipts[0]);
  const r1 = resolveReceipt(receipts[1]);
  assert.equal(r0.moistShare, 3 / queryA.length);
  assert.equal(r1.moistShare, 1 / queryB.length);

  // Direct reducePaper with a subarray view still slices an exact backing buffer for IPC.
  const backing = new Uint32Array(200);
  backing[10] = cA; backing[11] = cC;
  const subReduced = link.reducePaper(backing.subarray(10, 12), 2, false);
  assert.equal(subReduced.moistShare, 1);
  assert.equal(messages.at(-1).bufferByteLength, 8);
  assert.equal(messages.at(-1).indexByteLength, 8);
  assert.equal(messages.at(-1).byteOffset, 0);
});

test('transfer counters track genuine IPC index sends once, skip cache hits and empty or direct-mode paths, and preserve texture-write counters', () => {
  const { sheet, link, messages } = createMockHarness({ w: 16, h: 16, allocatePlanes: true });
  sheet.W[5] = 0.03;
  sheet.W[6] = 0.01;
  sheet.W[7] = 0.02;

  const wetCells = new Uint32Array(sheet.n);
  wetCells[5] = 1;
  wetCells[6] = 1;
  wetCells[7] = 1;
  const reach = { wetCells, exactEpoch: 1 };

  // Direct paperQuery call sends no IPC and records no transfer counters.
  const directQ = link.paperQuery([5, 9, 6], reach, false);
  assert.equal(directQ.indices.buffer.byteLength, 8);
  assert.equal(link.stats.paperGateIndex, undefined);
  assert.equal(link.stats.paperGateIndexBytes, undefined);

  // Empty reach-filtered query sends no IPC and records no transfer counters.
  const emptyRes = link.measurePaper(sheet, [9, 10, 11], reach, false);
  assert.equal(emptyRes.dry, true);
  assert.equal(messages.length, 0);
  assert.equal(link.stats.paperGateIndexBytes, undefined);

  // 1st genuine IPC: paperGate with 2 filtered cells (8 B).
  link.measurePaper(sheet, [5, 9, 6], reach, false);
  assert.equal(link.stats.paperGate, 1);
  assert.equal(link.stats.paperGateSummaries, 1);
  assert.equal(link.stats.paperGateBytes, 44);
  assert.equal(link.stats.paperGateIndex, 1);
  assert.equal(link.stats.paperGateIndexBytes, 8);

  // Cache hit sends no IPC and adds 0 bytes.
  link.measurePaper(sheet, [5, 9, 6], reach, false);
  assert.equal(link.stats.paperGateReuse, 1);
  assert.equal(link.stats.paperGate, 1);
  assert.equal(link.stats.paperGateIndex, 1);
  assert.equal(link.stats.paperGateIndexBytes, 8);

  // 2nd genuine IPC: paperGateBatch with 1 cached group, 1 empty group, and 2 missing groups (4 B + 8 B = 12 B).
  link.measurePaperBatch(sheet, [
    { cells: [5, 9, 6], reach, full: false, slot: 0, bounds: [0, 0, 15, 15] },
    { cells: [12, 13], reach, full: false, slot: 1, bounds: [0, 0, 15, 15] },
    { cells: [7, 14], reach, full: false, slot: 2, bounds: [0, 0, 15, 15] },
    { cells: [5, 7, 15], reach, full: true, slot: 3, bounds: [0, 0, 15, 15] },
  ]);
  assert.equal(link.stats.paperGate, 2);
  assert.equal(link.stats.paperGateSummaries, 3);
  assert.equal(link.stats.paperGateBytes, 3 * 44);
  assert.equal(link.stats.paperGateIndex, 2);
  assert.equal(link.stats.paperGateIndexBytes, 8 + 12);

  // 3rd genuine IPC: recordPaper with 1 cached group and 2 missing groups (4 B + 12 B = 16 B).
  const receipts = [];
  link.measurePaperBatch(sheet, [
    { cells: [7, 14], reach, full: false, slot: 0, bounds: [0, 0, 15, 15] },
    { cells: [6, 10], reach, full: false, slot: 1, bounds: [0, 0, 15, 15] },
    { cells: [5, 6, 7], reach, full: false, slot: 2, bounds: [0, 0, 15, 15] },
  ], receipts);
  assert.equal(receipts.length, 2);
  // recordPaper leaves immediate paperGate summary readback counters unchanged.
  assert.equal(link.stats.paperGate, 2);
  assert.equal(link.stats.paperGateSummaries, 3);
  assert.equal(link.stats.paperGateBytes, 3 * 44);
  assert.equal(link.stats.paperGateIndex, 3);
  assert.equal(link.stats.paperGateIndexBytes, 8 + 12 + 16);

  // Prior texture/sheet write counters stay untouched until an actual link.up() runs.
  const phase = link.stats.transferPhases['outside-stroke'];
  assert.equal(link.stats.up, 0);
  assert.equal(link.stats.upBytes, undefined);
  assert.equal(phase.up, 0);
  assert.equal(phase.upBytes, 0);
  assert.equal(phase.paperGate, 2);
  assert.equal(phase.paperGateBytes, 3 * 44);
  assert.equal(phase.paperGateIndex, 3);
  assert.equal(phase.paperGateIndexBytes, 36);

  link.up(sheet, [0, 0, 2, 2]);
  assert.equal(link.stats.up, 1);
  assert.equal(link.stats.upBytes, 4 * 7 * 4);
  assert.equal(phase.up, 1);
  assert.equal(phase.upBytes, 4 * 7 * 4);
  assert.equal(link.stats.paperGateIndexBytes, 36);

  // Direct-mode link (no worker IPC) records summary readback without charging nonexistent IPC index uploads.
  const directRect = new Float32Array(WORDS);
  const directLink = new GpuLink(null, { rectData: directRect }, sheet);
  directLink.stale = true;
  directLink.fresh.stale();
  directLink.call = msg => {
    const summary = summarizeCells(sheet.w, i => ({ w: sheet.W[i], s: sheet.s[i], cap: 1 }), msg.indices, msg.ranks);
    new Uint32Array(directRect.buffer, 0, WORDS).set(summary);
  };
  directLink.post = () => {};
  directLink.measurePaper(sheet, [5, 6], reach, false);
  const directReceipts = [];
  directLink.measurePaperBatch(sheet, [{ cells: [6, 7], reach, full: false, slot: 0, bounds: [0, 0, 15, 15] }], directReceipts);
  assert.equal(directLink.stats.paperGate, 1);
  assert.equal(directLink.stats.paperGateBytes, 44);
  assert.equal(directLink.stats.paperGateIndex, undefined);
  assert.equal(directLink.stats.paperGateIndexBytes, undefined);
});

test('dry-certificate and non-finite cases match 9db801bb semantics across measurePaper, measurePaperDry, measurePaperBatch, and receipts', () => {
  const { sheet, link, messages } = createMockHarness({ w: 16, h: 16, allocatePlanes: true });

  // Zero-paper certificate returns exact zero state with zero worker calls.
  certifyZeroPaper(sheet);
  assert.deepEqual(measurePaper(sheet, [1, 2, 3]), {
    cells: 3, bounds: [1, 0, 3, 0], waterMax: 0, saturationMax: 0, waterP95: 0, waterP50: 0, moistShare: 0, dry: true,
  });
  assert.deepEqual(measurePaperDry(sheet), {
    cells: 256, bounds: [0, 0, 15, 15], waterMax: 0, saturationMax: 0, moistShare: 0, dry: true,
  });
  assert.equal(messages.length, 0);

  // Disjoint wet reach (allZero) returns exact zero state without touching a non-finite out-of-reach cell.
  recordWetCell(sheet, 0);
  sheet.W[0] = 0;
  sheet.W[255] = Number.NaN;
  assert.deepEqual(measurePaper(sheet, [255]), {
    cells: 1, bounds: [15, 15, 15, 15], waterMax: 0, saturationMax: 0, waterP95: 0, waterP50: 0, moistShare: 0, dry: true,
  });
  assert.equal(messages.length, 0);

  // Subnormal water on measurePaperDry prevents false zero-paper certification; exact zero certifies it.
  sheet.W[255] = 0;
  sheet.W[0] = 2 ** -149;
  const subnormal = measurePaperDry(sheet);
  assert.equal(subnormal.waterMax, 2 ** -149);
  assert.equal(subnormal.dry, true);
  assert.equal(hasZeroPaperCertificate(sheet), false);

  sheet.W[0] = 0;
  link.paper.forget(link.version);
  const exactZero = measurePaperDry(sheet);
  assert.equal(exactZero.waterMax, 0);
  assert.equal(exactZero.saturationMax, 0);
  assert.equal(hasZeroPaperCertificate(sheet), true);

  // Non-finite state in a reached cell throws on paperGate, paperGateBatch, and readPaperReceipts without poisoning cache.
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    recordWetCell(sheet, 10);
    syncWetReachVersion(sheet);
    link.paper.forget(link.version);
    sheet.W[10] = bad;
    assert.throws(() => measurePaper(sheet, [10]), /Non-finite paper state/);
    assert.equal(link.paper.gates.length, 0);

    sheet.W[10] = 0.001;
    assert.equal(measurePaper(sheet, [10]).waterMax, Math.fround(0.001));
  }

  // Non-finite pore saturation and capacity NaN in paperGateBatch and receipts.
  beginWetOperation(sheet);
  recordWetCells(sheet, [18, 19]);
  syncWetReachVersion(sheet);
  link.paper.forget(link.version);
  sheet.W[18] = 0;
  sheet.s[18] = Number.NaN;
  assert.throws(() => measurePaperBatch(sheet, [{ cells: [18, 19] }]), /Non-finite paper state/);
  assert.equal(link.paper.gates.length, 0);

  sheet.s[18] = 0.01;
  sheet.paper.capacity[19] = Number.NaN;
  const receipts = [];
  const queued = measurePaperBatch(sheet, [{ cells: [18, 19] }], {}, receipts);
  assert.deepEqual(queued, [null]);
  assert.equal(receipts.length, 1);
  assert.throws(() => link.readPaperReceipts(), /Non-finite paper state in receipt/);
});
