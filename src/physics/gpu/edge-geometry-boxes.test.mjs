import test from 'node:test';
import assert from 'node:assert/strict';
import { wetBoxes } from './edge-geometry.mjs';
import { GpuSheet } from './stepfull.mjs';
import { dryingPressure } from '../drying-pressure.mjs';
import { makePaper } from '../paper.mjs';
import { createSheet, deposit, step, DEFAULTS } from '../sheet.mjs';

const overlaps = (A, B) => A[0] <= B[2] && B[0] <= A[2] && A[1] <= B[3] && B[1] <= A[3];

function assertPairwiseDisjoint(boxes) {
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      assert.equal(overlaps(boxes[i], boxes[j]), false, `boxes ${i} [${boxes[i]}] and ${j} [${boxes[j]}] overlap`);
    }
  }
}

// Three 8-disjoint 32x32-tile clusters where B and C overlap in bounding box and (B union C) cuts into earlier A:
//   A (box 0): [132..180, 10..55]
//   B (box 1): [10..85, 36..180]   (disjoint from A: x1 < 130)
//   C (box 2): [70..150, 100..120] (disjoint from A: y0 > 57; overlaps B at x=[68..87], y=[98..122])
function makeThreeClusterSheet() {
  const w = 192, h = 192, n = w * h;
  const M = new Uint8Array(n), ever = new Uint8Array(n), s = new Float32Array(n);
  const cap = new Float32Array(n).fill(1), W = new Float32Array(n);
  const rect = (x0, y0, x1, y1, wv) => {
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const i = y * w + x; M[i] = 1; ever[i] = 1; s[i] = 0.2; W[i] = wv;
    }
  };
  rect(132, 10, 180, 55, 0.30);
  for (let y = 34; y <= 55; y++) for (let x = 132; x <= 152; x++) W[y * w + x] = 0.002;
  rect(10, 36, 28, 180, 0.25);
  rect(10, 165, 85, 180, 0.25);
  rect(70, 100, 150, 120, 0.25);
  return { w, h, n, M, ever, s, cap, W };
}

function packEdgeBits({ n, M, ever, s, cap, W }) {
  const bits = new Uint32Array(Math.ceil(n / 8));
  for (let i = 0; i < n; i++) {
    let b = 0;
    if (M[i]) b = 5;
    if (ever[i]) b |= 2;
    if (s[i] > 0.02 * cap[i]) b |= 4;
    if (W[i] > 0) b |= 8;
    bits[i >>> 3] |= b << (4 * (i & 7));
  }
  return bits;
}

// Run production GpuSheet.prototype.efRefreshNow against a stubbed queue and CPU dryingPressure.
async function runProductionEfRefresh(state, o) {
  const { w, h, n } = state;
  const EFL = new Uint32Array(1 + 2 * n);
  const b = { EFL: { name: 'EFL' }, EFG: { name: 'EFG' }, EFB: { name: 'EFB' }, EFP: null };
  const g = Object.assign(new GpuSheet(), {
    w, h, n, efOn: true, o, mmPerCell: 0.26, poreTime: { iters: 2 }, resistMask: null,
    ef: { stale: true, scratch: {} }, b,
    dryingPressure: { solve: async (...args) => dryingPressure(...args) },
    device: {
      limits: { maxStorageBufferBindingSize: 0, maxBufferSize: 0, maxComputeWorkgroupsPerDimension: 0 },
      queue: {
        writeBuffer(buf, byteOff, data, dataOff = 0, size = data.length - dataOff) {
          if (buf === b.EFL) EFL.set(data.subarray(dataOff, dataOff + size), byteOff / 4);
        },
      },
    },
  });
  await g.efRefreshNow(packEdgeBits(state));
  return { EFL, count: g.ef.count, boxes: g.ef.boxes };
}

test('wetBoxes merges transitive overlaps across three and four clusters', () => {
  const three = makeThreeClusterSheet();
  const boxes3 = wetBoxes({ w: three.w, h: three.h, M: three.M, s: three.s, capacity: three.cap }, 2);
  assertPairwiseDisjoint(boxes3);
  assert.deepEqual(boxes3, [[8, 8, 182, 182]]);

  // Four clusters where (C union D) overlaps A (index 0) while B (index 1) stays disjoint.
  const w = 256, h = 256, n = w * h;
  const M = new Uint8Array(n), s = new Float32Array(n), cap = new Float32Array(n).fill(1);
  const mark = (x0, y0, x1, y1) => { for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) M[y * w + x] = 1; };
  mark(10, 10, 20, 42);     // A (box 0): tiles (0,0)-(0,1)
  mark(200, 10, 210, 20);   // B (box 1): tile (6,0), completely disjoint from A, C, D
  mark(70, 34, 78, 42);     // C (box 2): L-shape in tiles (2,1)-(4,3)
  mark(70, 38, 145, 44);
  mark(138, 38, 145, 110);
  mark(10, 100, 18, 145);    // D (box 3): L-shape in tiles (0,3)-(2,4), overlaps C -> C union D covers A
  mark(10, 138, 80, 145);
  const boxes4 = wetBoxes({ w, h, M, s, capacity: cap }, 2);
  assertPairwiseDisjoint(boxes4);
  assert.deepEqual(boxes4, [[8, 8, 147, 147], [198, 8, 212, 22]]);
});

test('the edge feed schedules each cell once after a late merge', async () => {
  const state = makeThreeClusterSheet();
  const o = { edgeEvap: 0.02, edgeMm: 1.0, reachMm: 1.5, holeSpan: 0, wetEps: 0.004 };
  const { EFL, count, boxes } = await runProductionEfRefresh(state, o);
  const cells = new Set();
  for (let q = 0; q < count; q++) cells.add(EFL[1 + 2 * q]);
  assert.ok(count > 0);
  assert.equal(cells.size, count);
  assert.equal(boxes, 1);
});

test('CPU sheet.mjs wetBoxes merges transitive overlaps so cells are never stepped twice', () => {
  const w = 192, h = 192;
  const paper = makePaper(w, h, { seed: 1, mmPerCell: 0.26 });
  const sheet = createSheet(paper, [{ K: [1, 0.5, 0.2], S: [0.02, 0.02, 0.02], rho: 0.05, omega: 1, gamma: 0.2 }]);
  const rect = (x0, y0, x1, y1, wv, gv) => {
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) deposit(sheet, y * w + x, wv, [gv]);
  };
  rect(132, 10, 180, 55, 0.25, 0.1);
  rect(10, 36, 28, 180, 0.25, 0.0);
  rect(10, 165, 85, 180, 0.25, 0.0);
  rect(70, 100, 150, 120, 0.25, 0.0);

  const iIn = 45 * w + 140, iOut = 20 * w + 165;
  const wIn0 = sheet.W[iIn], wOut0 = sheet.W[iOut];
  step(sheet, { ...DEFAULTS, dt: 1.0, edgeEvap: 0, absorb: 0, flow: 0, diffuse: 0, filmDiff: 0, level: 0, evap: 0.01 });
  assertPairwiseDisjoint(sheet.tiles.boxes);
  assert.ok(Math.abs((wIn0 - sheet.W[iIn]) - 0.01) < 1e-6, `overlap cell evaporated ${wIn0 - sheet.W[iIn]}, expected 0.01`);
  assert.ok(Math.abs((wOut0 - sheet.W[iOut]) - 0.01) < 1e-6, `outer cell evaporated ${wOut0 - sheet.W[iOut]}, expected 0.01`);
});
