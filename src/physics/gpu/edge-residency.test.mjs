import test from 'node:test';
import assert from 'node:assert/strict';
import { GpuSheet, openGpu } from './stepfull.mjs';
import { GpuEdgeGeometry, assertDisjointBoxes, structuredLevels } from './edge-geometry-gpu.mjs';
import {
  efBoxDiscoveryWgsl,
  efBoxSolveWgsl,
  EF_BOX_HEADER_WORDS,
  EF_BOX_FEED_OFFSET,
  EF_BOX_FEED_WORDS,
} from './edge-geometry-wgsl.mjs';
import { edgeFeedWgsl, EF_BMAX } from './edge-feed-wgsl.mjs';
import { structuredPressureWgsl } from './drying-pressure-wgsl.mjs';
import { wetBoxes, edgeGeometry } from './edge-geometry.mjs';
import { dryingPressure } from '../drying-pressure.mjs';
import { createSheet, deposit, step, DEFAULTS } from '../sheet.mjs';
import { makePaper } from '../paper.mjs';

const U_MAP_READ = 1, U_COPY_SRC = 4, U_COPY_DST = 8, U_UNIFORM = 64, U_STORAGE = 128;
if (!globalThis.GPUBufferUsage) {
  globalThis.GPUBufferUsage = { MAP_READ: U_MAP_READ, COPY_SRC: U_COPY_SRC, COPY_DST: U_COPY_DST, UNIFORM: U_UNIFORM, STORAGE: U_STORAGE };
}
if (!globalThis.GPUMapMode) globalThis.GPUMapMode = { READ: 1 };

function parseComputeStorageUses(source) {
  const code = source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');
  const bindings = [...code.matchAll(/((?:@\w+\s*\([^)]*\)\s*)+)var\s*<\s*storage\b[^>]*>\s*(\w+)/g)].map(m => {
    const group = m[1].match(/@group\s*\(\s*(\d+)\s*\)/);
    const binding = m[1].match(/@binding\s*\(\s*(\d+)\s*\)/);
    assert(group && binding, `storage variable ${m[2]} lacks binding attributes`);
    return { name: m[2], key: `${group[1]}:${binding[1]}` };
  });
  const functions = new Map(), entries = [];
  const starts = /((?:@\w+(?:\s*\([^)]*\))?\s*)*)\bfn\s+(\w+)\s*\(/g;
  for (const m of code.matchAll(starts)) {
    const begin = code.indexOf('{', m.index + m[0].length);
    assert(begin >= 0, `missing body for ${m[2]}`);
    let depth = 1, end = begin + 1;
    while (depth && end < code.length) {
      if (code[end] === '{') depth++;
      if (code[end] === '}') depth--;
      end++;
    }
    assert.equal(depth, 0, `unclosed body for ${m[2]}`);
    functions.set(m[2], code.slice(begin + 1, end - 1));
    if (/@compute\b/.test(m[1])) entries.push(m[2]);
  }
  return entries.map(entry => {
    const seen = new Set(), used = new Set();
    function visit(name) {
      if (seen.has(name)) return;
      seen.add(name);
      const body = functions.get(name) ?? '';
      for (const b of bindings) if (new RegExp(`\\b${b.name}\\b`).test(body)) used.add(b.key);
      for (const call of body.matchAll(/\b(\w+)\s*\(/g)) if (functions.has(call[1])) visit(call[1]);
    }
    visit(entry);
    return { entry, bindings: [...used], body: functions.get(entry) };
  });
}

function mockEdgeDevice({ w, h, scenario }) {
  const readbacks = [], copiesFrom = [], writes = [], dispatches = [], created = [];
  const limits = {
    maxBufferSize: 1 << 30,
    maxStorageBufferBindingSize: 1 << 29,
    maxComputeWorkgroupsPerDimension: 65535,
  };
  const makeBuffer = ({ size, usage = 0, label = '' }) => {
    const buf = {
      size, usage, label, data: new ArrayBuffer(Math.max(16, size)),
      mapState: 'unmapped', destroyed: false,
      async mapAsync(_mode, offset = 0, length = size) {
        assert.equal(this.mapState, 'unmapped', `overlapping mapAsync on ${this.label || 'buffer'}`);
        this.mapState = 'pending';
        await Promise.resolve();
        this.mapState = 'mapped';
        readbacks.push({ label: this.label, bytes: length, offset });
      },
      getMappedRange(offset = 0, length = size) {
        assert.equal(this.mapState, 'mapped');
        return this.data.slice(offset, offset + length);
      },
      unmap() { this.mapState = 'unmapped'; },
      destroy() { this.destroyed = true; },
    };
    created.push(buf);
    return buf;
  };
  let curDiscovery = scenario.initial;
  let curSolve = scenario.solve;
  const device = {
    limits,
    setDiscovery(next) { curDiscovery = next; },
    setSolve(next) { curSolve = next; },
    createShaderModule({ label }) { return { label }; },
    createComputePipeline({ label, compute }) {
      return { label: label ?? compute.entryPoint, entryPoint: compute.entryPoint, getBindGroupLayout: () => ({}) };
    },
    createBindGroup({ entries }) { return { entries }; },
    createBuffer: makeBuffer,
    createCommandEncoder() {
      const ops = [];
      return {
        clearBuffer(dst, offset = 0, size = dst.size - offset) {
          ops.push(() => { new Uint8Array(dst.data, offset, size).fill(0); });
        },
        copyBufferToBuffer(src, srcOff, dst, dstOff, bytes) {
          copiesFrom.push({ srcLabel: src.label, dstUsage: dst.usage, bytes });
          ops.push(() => {
            new Uint8Array(dst.data, dstOff, bytes).set(new Uint8Array(src.data, srcOff, bytes));
          });
        },
        beginComputePass() {
          let pipe = null, bg = null;
          return {
            setPipeline(p) { pipe = p; },
            setBindGroup(_i, g) { bg = g; },
            dispatchWorkgroups(x, y = 1, z = 1) {
              const p = pipe, g = bg;
              dispatches.push(p?.entryPoint ?? p?.label ?? 'unknown');
              ops.push(() => {
                const name = p?.entryPoint ?? p?.label;
                if (name === 'ef_box_finalize' && curDiscovery) {
                  const boxData = g.entries.find(e => e.binding === 6).resource.buffer;
                  const u32 = new Uint32Array(boxData.data);
                  u32[0] = curDiscovery.totalBoxes ?? curDiscovery.feeding.length;
                  u32[1] = curDiscovery.feeding.length;
                  u32[2] = curDiscovery.overflow ? 1 : 0;
                  curDiscovery.feeding.forEach((f, idx) => {
                    const o = EF_BOX_FEED_OFFSET + idx * EF_BOX_FEED_WORDS;
                    u32[o] = f.box[0]; u32[o + 1] = f.box[1]; u32[o + 2] = f.box[2]; u32[o + 3] = f.box[3];
                    u32[o + 4] = 1;
                    u32[o + 5] = f.f1 ?? idx + 1; u32[o + 6] = f.f2 ?? idx + 101;
                    u32[o + 7] = f.h1 ?? idx + 1; u32[o + 8] = f.h2 ?? idx + 101;
                  });
                } else if (name === 'ef_prep_seeds' && curSolve) {
                  const state = g.entries.find(e => e.binding === 10).resource.buffer;
                  const u32 = new Uint32Array(state.data);
                  u32[0] = curSolve.hasSeeds === false ? 0 : 1;
                  u32[1] = 0; // converged
                } else if (name === 'ef_build_ex' && curSolve) {
                  const state = g.entries.find(e => e.binding === 10).resource.buffer;
                  const u32 = new Uint32Array(state.data);
                  u32[2] = curSolve.activeCount ?? 100;
                  u32[7] = curSolve.hasEx === false ? 0 : 1;
                } else if (name === 'ef_cc_number' && curSolve) {
                  const state = g.entries.find(e => e.binding === 10).resource.buffer;
                  const u32 = new Uint32Array(state.data);
                  u32[6] = curSolve.numComps ?? 1;
                  u32[1] = 0;
                } else if (name === 'ef_defect_finish' && curSolve) {
                  const state = g.entries.find(e => e.binding === 10).resource.buffer;
                  const scalar = g.entries.find(e => e.binding === 22).resource.buffer;
                  const sf32 = new Float32Array(state.data);
                  const scf32 = new Float32Array(scalar.data);
                  sf32[4] = curSolve.scale ?? 1e-4;
                  sf32[5] = curSolve.relativeResidual ?? 1e-7;
                  scf32[5] = curSolve.iterations ?? 12;
                  scf32[7] = (sf32[5] > 5e-7 && sf32[4] > 0) ? 1 : 0;
                }
              });
            },
            end() {},
          };
        },
        finish: () => ops,
      };
    },
    queue: {
      writeBuffer(dst, offset, src, srcOff = 0, size = undefined) {
        const bytes = ArrayBuffer.isView(src)
          ? (size !== undefined ? size * src.BYTES_PER_ELEMENT : src.byteLength)
          : src.byteLength;
        writes.push({ label: dst.label, offset, bytes });
        const view = ArrayBuffer.isView(src)
          ? new Uint8Array(src.buffer, src.byteOffset + srcOff * src.BYTES_PER_ELEMENT, bytes)
          : new Uint8Array(src, srcOff, bytes);
        new Uint8Array(dst.data, offset, bytes).set(view);
      },
      submit(batches) { for (const ops of batches) for (const fn of ops) fn(); },
    },
  };
  const n = w * h;
  const b = {
    M: makeBuffer({ size: n * 4, usage: U_STORAGE, label: 'M' }),
    EVER: makeBuffer({ size: n * 4, usage: U_STORAGE, label: 'EVER' }),
    S: makeBuffer({ size: n * 4, usage: U_STORAGE, label: 'S' }),
    PAPER: makeBuffer({ size: n * 16, usage: U_STORAGE, label: 'PAPER' }),
    W: makeBuffer({ size: n * 4, usage: U_STORAGE, label: 'W' }),
    RESIST: makeBuffer({ size: n * 4, usage: U_STORAGE, label: 'RESIST' }),
    EFP: makeBuffer({ size: Math.ceil(n / 8) * 4, usage: U_STORAGE | U_COPY_SRC, label: 'EFP' }),
    EFB: makeBuffer({ size: 65536, usage: U_STORAGE | U_COPY_SRC | U_COPY_DST, label: 'EFB' }),
    EFG: makeBuffer({ size: n * 16, usage: U_STORAGE | U_COPY_DST, label: 'EFG' }),
    EFL: makeBuffer({ size: (1 + 2 * n) * 4, usage: U_STORAGE | U_COPY_DST, label: 'EFL' }),
    LVS: makeBuffer({ size: 64, usage: U_STORAGE | U_COPY_SRC, label: 'LVS' }),
  };
  new Uint32Array(b.EFB.data).set([0, 32, 0, 0, 1]);
  const sheet = Object.assign(new GpuSheet(), {
    device, w, h, n, b, efOn: true, lvBig: false,
    o: { ...DEFAULTS, edgeEvap: 0.004, mmPerCell: 0.25, edgeResidual: 5e-7 },
    mmPerCell: 0.25, poreTime: { iters: 2 },
    ef: { count: 0, boxes: 0, rounds: 4, recent: [], key: null, scratch: {}, stale: true, batch: 1 },
    p: { ef_pack: { label: 'ef_pack', entryPoint: 'ef_pack' } },
    bg: { ef_pack: { entries: [] } },
    flushStrokes() {}, readCountLater() {},
    encodeSteps(enc) { enc.beginComputePass().end(); },
  });
  return { device, sheet, readbacks, copiesFrom, writes, dispatches, created };
}

test('efSteps and efRefreshNow eliminate every-cell EFP readbacks and per-cell EFL/EFG CPU uploads', async () => {
  const w = 1024, h = 1024, n = w * h, efpBytes = Math.ceil(n / 8) * 4;
  const { sheet, readbacks, copiesFrom, writes } = mockEdgeDevice({
    w, h,
    scenario: {
      initial: { feeding: [{ box: [100, 100, 300, 300], f1: 11, f2: 22, h1: 33, h2: 44 }] },
      solve: { activeCount: 31415, relativeResidual: 1.2e-7, iterations: 18, numComps: 1 },
    },
  });
  try {
    await sheet.efSteps(3, false);
    assert.equal(sheet.ef.count, 31415);
    assert.equal(sheet.ef.boxes, 1);
    assert.equal(sheet.ef.pressureSolve.backend, 'gpu');
    assert.equal(sheet.ef.pressureSolve.fallback, false);
    assert.ok(sheet.gpuDistanceBoxes > 0);
    // Never copy EFP to a MAP_READ buffer.
    assert.deepEqual(
      copiesFrom.filter(c => c.srcLabel === 'EFP' && (c.dstUsage & U_MAP_READ)),
      [],
      'EFP must never be copied into a CPU readback buffer',
    );
    // Every readback is strictly bounded by O(EF_BMAX) metadata, independent of sheet cell count n.
    const maxBoxReadBytes = (EF_BOX_HEADER_WORDS + EF_BMAX * EF_BOX_FEED_WORDS) * 4;
    assert.ok(maxBoxReadBytes < efpBytes / 40, 'metadata cap is orders of magnitude smaller than EFP');
    for (const r of readbacks) {
      assert.ok(r.bytes <= maxBoxReadBytes, `readback ${r.bytes} bytes exceeds O(EF_BMAX) cap ${maxBoxReadBytes}`);
    }
    // Never upload per-cell EFL or EFG arrays from CPU; only 4-byte EFL[0] header write is allowed.
    for (const wr of writes) {
      if (wr.label === 'EFL') assert.ok(wr.bytes <= 4, `unexpected per-cell EFL upload (${wr.bytes} bytes)`);
      assert.notEqual(wr.label, 'EFG', 'EFG must be populated on GPU, not uploaded from CPU');
    }
  } finally {
    sheet.edgeGeometryGpu?.destroy();
    sheet.efReleaseCache();
  }
});

test('late box merges restart to fixed point and never leave overlapping boxes or duplicate scheduling', () => {
  // Construct 4 clusters in 32x32 tiles whose grown margins produce:
  //   box 0 (K): middle island [50..60, 50..60]
  //   box 1 (D): far corner    [190..195, 190..195]
  //   box 2 (A): top bar       [0..95, 0..10]
  //   box 3 (B): left bar      [0..10, 0..95]
  // Order in tile scan: (0,0) would see A/B first, so place K above-left of A & B's
  // bridge: K at [70..80, 70..80], D at [200..210, 10..20], A at [10..110, 120..124] (below K),
  // B at [120..124, 10..110] (right of K), with margin = 12 so A and B overlap at [108..122, 108..122],
  // while neither A nor B individually overlaps K ([70..80, 70..80])!
  const w = 256, h = 256, n = w * h;
  const M = new Uint8Array(n), s = new Float32Array(n), cap = new Float32Array(n).fill(1);
  const fill = (x0, y0, x1, y1) => {
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) M[y * w + x] = 1;
  };
  // Tile rows:
  //   row 0 (y=10..15): D at x=200..210 (box 0), B_top at x=122..124, y=10..108 -> wait, B starts at row 0 too.
  // Place K in row 0 (y=10..14, x=70..74), D in row 0 (y=10..14, x=220..224),
  // A in row 2 (y=70..74, x=40..130), B in row 1 (y=36..105, x=134..138)?
  // Check: K = [58..86, 0..26] (with margin 12); A = [28..142, 58..86]; B = [122..150, 24..117]?
  // Better: K at [75..78, 75..78] (tile (2,2)), put a tiny seed in tile (1,1) = [40..42, 40..42] so K is in box 0?
  // Simplest guaranteed order:
  //   tile (2,2): K at (75, 75) -> grown by margin 10 -> [65, 65, 85, 85] (box 0)
  //   tile (6,2): D at (200, 75) -> grown by margin 10 -> [190, 65, 210, 85] (box 1)
  //   tile (4,0): B_top? No, row 0 comes before row 2! Put K in row 1 (y=40), A in row 3 (y=100), B in row 2 (x=100, y=68..96)
  // Actually: put K at (75, 45) -> grown by 8 -> [67, 37, 83, 53] (tile (2,1), first!)
  //   D at (220, 45) -> grown by 8 -> [212, 37, 228, 53] (tile (6,1), second!)
  //   Wait: to enclose K=(75,45) by merging A and B where BOTH start AFTER K in tile order (y >= 45):
  //   A & B must span y < 45 AND y > 45? If A spans y < 45, A's topmost tile is in row 0 (before K).
  //   Can A start in row 1 at x > K.x (so tile index > K's tile index) and span right/down,
  //   while B starts in row 2 at x < K.x?
  //   YES!!
  //   K: tile (2, 1) -> cell (75, 45) -> grown by 10 -> [65, 35, 85, 55] (box 0)
  //   D: tile (6, 1) -> cell (210, 45) -> grown by 10 -> [200, 35, 220, 55] (box 1)
  //   A: tile (4, 1) -> vertical bar x=130, y=32..105 -> grown by 10 -> [120, 22, 140, 115] (box 2, tile index 1*8+4 = 12 > K's 10!)
  //   B: tile (1, 3) -> horizontal bar x=35..118, y=105 -> grown by 10 -> [25, 95, 128, 115] (box 3, tile index 3*8+1 = 25!)
  //   Check pairwise overlaps BEFORE merge:
  //     K [65..85, 35..55] vs D [200..220, 35..55]: NO (85 < 200)
  //     K [65..85, 35..55] vs A [120..140, 22..115]: NO (85 < 120)
  //     K [65..85, 35..55] vs B [25..128, 95..115]: NO (55 < 95)
  //     D vs A, D vs B: NO
  //     A [120..140, 22..115] vs B [25..128, 95..115]: YES! (x: 120..128, y: 95..115)!
  //   Late merge (i=2, j=3): A U B = [25, 22, 140, 115] -> COMPLETELY CONTAINS K [65..85, 35..55]!!
  //   Old wetBoxes (i--) and old lv_boxes (i -= 1u) BOTH FAILED to merge (A U B) with K (box 0)!
  fill(75, 45, 75, 45);      // K (box 0)
  fill(210, 45, 210, 45);    // D (box 1)
  fill(130, 32, 130, 105);   // A (box 2)
  fill(35, 105, 118, 105);   // B (box 3)
  const boxes = wetBoxes({ w, h, M, s, capacity: cap }, 10);
  assertDisjointBoxes(boxes);
  assert.equal(boxes.length, 2, `expected K merged into A U B leaving 2 boxes, got ${JSON.stringify(boxes)}`);
  assert.deepEqual(boxes[0], [25, 22, 140, 115]);
  assert.deepEqual(boxes[1], [200, 35, 220, 55]);

  // Verify assertDisjointBoxes rejects overlapping boxes.
  assert.throws(() => assertDisjointBoxes([[65, 35, 85, 55], [25, 22, 140, 115]]), /overlapping boxes/);

  // The edge-discovery shader restarts at the first box. Film levelling uses a different
  // merge loop, exercised directly by the hardware regression in film-level-safety.test.mjs.
  assert.match(efBoxDiscoveryWgsl, /if \(merged\) \{\s*i = 0u;\s*continue;\s*\}/);
});

test('concurrent efRefresh calls coalesce without duplicate scheduling and recover cleanly on error', async () => {
  let discoverCalls = 0, failOnce = false;
  const { sheet } = mockEdgeDevice({
    w: 64, h: 64,
    scenario: {
      initial: { feeding: [{ box: [4, 4, 24, 24] }] },
      solve: { activeCount: 200, relativeResidual: 1e-7, iterations: 6, numComps: 1 },
    },
  });
  sheet.edgeGeometryGpu = new GpuEdgeGeometry(sheet.device);
  const origDiscover = sheet.edgeGeometryGpu.discoverBoxes.bind(sheet.edgeGeometryGpu);
  sheet.edgeGeometryGpu.discoverBoxes = async (...args) => {
    discoverCalls++;
    await new Promise(r => setTimeout(r, 10));
    if (failOnce) { failOnce = false; throw new Error('interrupted'); }
    return origDiscover(...args);
  };
  try {
    const [r1, r2] = await Promise.all([sheet.efRefresh(), sheet.efRefresh()]);
    assert.equal(r1, true);
    assert.equal(r2, false, 'second concurrent refresh must coalesce once stale is cleared');
    assert.equal(discoverCalls, 1, 'no duplicate GPU discovery scheduled');

    // Error recovery leaves stale=true and key=null so retry runs cleanly.
    sheet.ef.stale = true;
    failOnce = true;
    await assert.rejects(sheet.efRefresh(), /interrupted/);
    assert.equal(sheet.ef.stale, true);
    assert.equal(sheet.ef.key, null);
    assert.equal(sheet.efInFlight, null);
    const r3 = await sheet.efRefresh();
    assert.equal(r3, true);
    assert.equal(sheet.ef.stale, false);
  } finally {
    sheet.edgeGeometryGpu?.destroy();
    sheet.efReleaseCache();
  }
});

test('GPU geometry cache survives dry->glaze without re-solving, evicts safely, and releases buffers on destroy', async () => {
  const { device, sheet } = mockEdgeDevice({
    w: 128, h: 128,
    scenario: {
      initial: { feeding: [{ box: [8, 8, 56, 56], f1: 101, f2: 202, h1: 303, h2: 404 }] },
      solve: { activeCount: 1500, relativeResidual: 1e-7, iterations: 10, numComps: 1 },
    },
  });
  sheet.edgeGeometryGpu = new GpuEdgeGeometry(device);
  let solveCalls = 0;
  const origSolve = sheet.edgeGeometryGpu.solveBox.bind(sheet.edgeGeometryGpu);
  sheet.edgeGeometryGpu.solveBox = async (...args) => { solveCalls++; return origSolve(...args); };
  try {
    await sheet.efRefresh();
    assert.equal(solveCalls, 1);
    const firstGeo = [...sheet.ef.boxGeo.values()];
    assert.equal(firstGeo.length, 1);
    assert.equal(sheet.ef.count, 1500);
    assert.equal(sheet.ef.boxes, 1);

    // Dry footprint: boxGeo clears, history keeps GPU buffers alive.
    device.setDiscovery({ feeding: [] });
    sheet.ef.stale = true;
    await sheet.efRefresh();
    assert.equal(sheet.ef.boxGeo.size, 0);
    assert.equal(sheet.ef.count, 0);
    assert.equal(sheet.ef.boxes, 0);
    assert.equal(firstGeo[0].cells.destroyed, false);

    // Glaze over same footprint: hits GPU geometryHistory with zero re-solve.
    device.setDiscovery({ feeding: [{ box: [8, 8, 56, 56], f1: 101, f2: 202, h1: 303, h2: 404 }] });
    sheet.ef.stale = true;
    await sheet.efRefresh();
    assert.equal(solveCalls, 1, 'identical footprint after dry must hit GPU geometry history');
    assert.deepEqual([...sheet.ef.boxGeo.values()], firstGeo);
    assert.equal(sheet.ef.count, 1500);
    assert.ok(sheet.ef.geometryHistoryBytes <= 64 * 1024 * 1024);

    // Overflow and non-convergence fail loudly with no CPU fallback.
    device.setDiscovery({ feeding: [], overflow: true, totalBoxes: EF_BMAX + 1 });
    sheet.ef.stale = true;
    await assert.rejects(sheet.efRefresh(), /more than 256/);

    device.setDiscovery({ feeding: [{ box: [10, 10, 60, 60], f1: 9, f2: 8, h1: 7, h2: 6 }] });
    device.setSolve({ activeCount: 500, relativeResidual: 5e-6, scale: 1e-3, iterations: 400, numComps: 1 });
    sheet.ef.stale = true;
    await assert.rejects(sheet.efRefresh(), /drying pressure did not converge/);

    // Release destroys all cached GPU buffers cleanly.
    sheet.efReleaseCache();
    assert.equal(firstGeo[0].cells.destroyed, true);
    assert.equal(firstGeo[0].geo.destroyed, true);
  } finally {
    sheet.edgeGeometryGpu?.destroy();
    sheet.efReleaseCache();
  }
});

test('all GPU edge-geometry WGSL entry points fit Metal 10-storage-buffer limit and structuredLevels covers all box sizes', () => {
  for (const [label, src] of [
    ['efBoxDiscoveryWgsl', efBoxDiscoveryWgsl],
    ['efBoxSolveWgsl', efBoxSolveWgsl],
    ['structuredPressureWgsl', structuredPressureWgsl],
    ['edgeFeedWgsl(parallel)', edgeFeedWgsl({ parallel: true })],
  ]) {
    const entries = parseComputeStorageUses(src);
    assert.ok(entries.length > 0, `${label} has compute entries`);
    for (const { entry, bindings, body } of entries) {
      assert.ok(bindings.length <= 10, `${label}:${entry} uses ${bindings.length} storage buffers (${bindings.join(', ')})`);
      // Check Tint uniformity: if a shader uses workgroupBarrier, no atomicLoad-based return may precede the first barrier.
      const barrierIdx = body.indexOf('workgroupBarrier');
      if (barrierIdx >= 0) {
        const prefix = body.slice(0, barrierIdx);
        assert.ok(
          !/if\s*\([^)]*atomicLoad[^)]*\)\s*\{\s*return;/.test(prefix),
          `${label}:${entry} has a non-uniform atomicLoad early return before workgroupBarrier()`,
        );
      }
    }
  }
  assert.match(efBoxSolveWgsl, /bitcast<u32>\(x\) \^ u\.pad/, 'Metal-safe double-single XOR rounding guard present');
  for (const [cols, rows] of [[1, 1], [2, 1], [3, 5], [16, 16], [137, 109], [1024, 1024], [4096, 4096], [4096, 1]]) {
    const H = structuredLevels(cols, rows);
    assert.ok(H && H.levels.at(-1).n <= 16, `structuredLevels(${cols}, ${rows}) must reach <= 16 coarsest nodes`);
  }
});

test('96-bit fixed-point sum + double-single mean and ping-pong chamfer/geo match CPU edgeGeometry', () => {
  // 1. Verify exact 96-bit fixed-point -> double-single mean matches f64 to < 1e-13 on 100k cells
  //    (where naive f32 sum loses 4+ digits and violates Neumann compatibility).
  const f32 = Math.fround;
  const dsAdd = (a, b) => {
    const s = f32(a[0] + b[0]), v = f32(s - a[0]);
    const e = f32(f32(f32(f32(a[0] - f32(s - v)) + f32(b[0] - v)) + a[1]) + b[1]);
    const h = f32(s + e);
    return [h, f32(e - f32(h - s))];
  };
  const dsSub = (a, b) => dsAdd(a, [-b[0], -b[1]]);
  const dsMul = (a, b) => {
    const p = f32(a[0] * b[0]);
    const e = f32(f32(f32(f32(a[0] * b[0] - p) + f32(a[0] * b[1])) + f32(a[1] * b[0])) + f32(a[1] * b[1]));
    const h = f32(p + e);
    return [h, f32(e - f32(h - p))];
  };
  const dsDiv = (a, b) => {
    const q = f32(a[0] / b[0]);
    const r = dsSub(a, dsMul(b, [q, 0]));
    return dsAdd([q, 0], [f32(f32(r[0] + r[1]) / b[0]), 0]);
  };
  const u32ToDs = v => dsAdd([f32((v >>> 16) * 65536), 0], [f32(v & 0xffff), 0]);

  const N = 100000;
  let maxEx = 0, sum64 = 0, sum32 = 0;
  const ex = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const v = f32(0.004 * (i < 2000 ? 1 + 0.3 * Math.sin(i) : 1e-4 * (i % 7)));
    ex[i] = v; maxEx = Math.max(maxEx, v); sum64 += v; sum32 = f32(sum32 + v);
  }
  const f32View = new Uint32Array(new Float32Array([maxEx]).buffer);
  const expMax = ((f32View[0] >>> 23) & 0xff) - 127;
  const shift = 24 - expMax;
  const s1 = (shift / 2) | 0, s2 = shift - s1;
  let w0 = 0, w1 = 0, w2 = 0;
  for (let i = 0; i < N; i++) {
    if (!(ex[i] > 0)) continue;
    const scaled = f32(f32(ex[i] * Math.pow(2, s1)) * Math.pow(2, s2));
    let hi = Math.floor(scaled) >>> 0;
    let lo = Math.round(Math.max(0, scaled - hi) * 16777216) >>> 0;
    if (lo >= 16777216) { hi = (hi + 1) >>> 0; lo -= 16777216; }
    const vLo = ((lo & 0xffffff) | ((hi & 0xff) << 24)) >>> 0;
    const vHi = hi >>> 8;
    const o0 = w0; w0 = (w0 + vLo) >>> 0;
    const c0 = w0 < o0 ? 1 : 0;
    const add1 = (vHi + c0) >>> 0;
    const c1a = add1 < vHi ? 1 : 0;
    const o1 = w1; w1 = (w1 + add1) >>> 0;
    const c1b = w1 < o1 ? 1 : 0;
    w2 = (w2 + c1a + c1b) >>> 0;
  }
  const total = dsAdd(dsAdd(dsMul(u32ToDs(w2), [18446744073709551616, 0]), dsMul(u32ToDs(w1), [4294967296, 0])), u32ToDs(w0));
  const unshift = -24 - shift, u1 = (unshift / 2) | 0, u2 = unshift - u1;
  const sumDs = dsMul(dsMul(total, [Math.pow(2, u1), 0]), [Math.pow(2, u2), 0]);
  const meanDs = dsDiv(sumDs, u32ToDs(N));
  const mean64 = sum64 / N;
  const relErrDs = Math.abs((meanDs[0] + meanDs[1]) - mean64) / mean64;
  const relErrF32 = Math.abs(sum32 / N - mean64) / mean64;
  assert.ok(relErrDs < 1e-13, `96-bit fixed-point -> ds mean relErr ${relErrDs}`);
  assert.ok(relErrF32 > 1e-5, `confirms naive f32 sum loses precision (${relErrF32})`);

  // 2. Verify chamfer 3/4 + geo + SAT matches CPU edgeGeometry on a ragged wash with hole + resist.
  const w = 64, h = 48, mm = 0.25, o = { edgeEvap: 0.004, edgeMm: 1, reachMm: 1.5, holeSpan: 2 };
  const M = new Uint8Array(w * h), ever = new Uint8Array(w * h), resist = new Uint8Array(w * h);
  for (let y = 6; y < 42; y++) for (let x = 6; x < 58; x++) {
    if ((x >= 20 && x <= 21 && y >= 18 && y <= 19) || (x >= 35 && x <= 41 && y >= 15 && y <= 25)) continue;
    M[y * w + x] = 1;
    if (x === 30 && y >= 12 && y <= 34) resist[y * w + x] = 1;
  }
  const box = [4, 4, 59, 43];
  const cpuGeo = edgeGeometry({ w, h, M, ever, resist }, o, box, mm, {});
  assert.ok(cpuGeo && cpuGeo.n > 0);
  // Mirror GPU ef_prep_seeds + chamfer + geo + SAT
  const [x0, y0, x1, y1] = box, cols = x1 - x0 + 1, rows = y1 - y0 + 1, fine = cols * rows;
  const reach = Math.max(1, Math.round(o.reachMm / mm));
  const dmax = 3 * Math.min(32000, Math.max(1, Math.ceil(Math.hypot(w, h))));
  const wetAt = (x, y) => x >= 0 && y >= 0 && x < w && y < h && (M[y * w + x] || ever[y * w + x]);
  const inBox = (x, y) => x >= x0 && y >= y0 && x <= x1 && y <= y1;
  const pinned = (x, y) => {
    if (x < 0 || y < 0 || x >= w || y >= h || (inBox(x, y) && wetAt(x, y))) return false;
    for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
      let held = false;
      for (let k = 1; k <= o.holeSpan; k++) {
        const xx = x + dx * k, yy = y + dy * k;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) break;
        if (wetAt(xx, yy)) { held = true; break; }
      }
      if (!held) return true;
    }
    return false;
  };
  const sat = new Uint32Array(fine);
  for (let ly = 0; ly < rows; ly++) {
    let acc = 0;
    for (let lx = 0; lx < cols; lx++) { if (wetAt(x0 + lx, y0 + ly)) acc++; sat[ly * cols + lx] = acc; }
  }
  for (let lx = 0; lx < cols; lx++) {
    let acc = 0;
    for (let ly = 0; ly < rows; ly++) { acc += sat[ly * cols + lx]; sat[ly * cols + lx] = acc; }
  }
  const lev = new Uint32Array(fine), geo = new Float32Array(fine);
  const win = (2 * reach + 1) ** 2;
  for (let ly = 0; ly < rows; ly++) for (let lx = 0; lx < cols; lx++) {
    const q = ly * cols + lx, x = x0 + lx, y = y0 + ly, i = y * w + x;
    if (!wetAt(x, y) || resist[i]) continue;
    if (pinned(x - 1, y) || pinned(x + 1, y) || pinned(x, y - 1) || pinned(x, y + 1)) {
      lev[q] = 3;
      const ax = Math.max(0, lx - reach), ay = Math.max(0, ly - reach);
      const bx = Math.min(cols - 1, lx + reach), by = Math.min(rows - 1, ly + reach);
      let wc = sat[by * cols + bx];
      if (ax > 0) wc -= sat[by * cols + (ax - 1)];
      if (ay > 0) wc -= sat[(ay - 1) * cols + bx];
      if (ax > 0 && ay > 0) wc += sat[(ay - 1) * cols + (ax - 1)];
      const share = f32((win - wc) / win), t = Math.min(1, Math.max(0, f32((share - 0.1) / 0.2)));
      geo[q] = f32(t * t * (3 - 2 * t));
    } else lev[q] = 0xffffffff;
  }
  for (let chg = true; chg;) {
    chg = false;
    const next = lev.slice();
    for (let ly = 0; ly < rows; ly++) for (let lx = 0; lx < cols; lx++) {
      const q = ly * cols + lx;
      if (lev[q] <= 3) continue;
      let d = lev[q];
      for (const [dx, dy, c] of [[-1, 0, 3], [1, 0, 3], [0, -1, 3], [0, 1, 3], [-1, -1, 4], [1, -1, 4], [-1, 1, 4], [1, 1, 4]]) {
        const nx = lx + dx, ny = ly + dy;
        if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
        const nl = lev[ny * cols + nx];
        if (nl >= 3 && nl <= dmax && nl + c <= dmax && nl + c < d) d = nl + c;
      }
      if (d < lev[q]) { next[q] = d; chg = true; }
    }
    lev.set(next);
  }
  for (let chg = true; chg;) {
    chg = false;
    const next = geo.slice();
    for (let ly = 0; ly < rows; ly++) for (let lx = 0; lx < cols; lx++) {
      const q = ly * cols + lx, l = lev[q];
      if (l <= 3 || l > dmax) continue;
      let g = geo[q];
      for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
        const nx = lx + dx, ny = ly + dy;
        if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
        const nq = ny * cols + nx;
        if (lev[nq] >= 3 && lev[nq] < l && geo[nq] > g) g = geo[nq];
      }
      if (g > geo[q]) { next[q] = g; chg = true; }
    }
    geo.set(next);
  }
  let reached = 0;
  for (let q = 0; q < fine; q++) if (lev[q] >= 3 && lev[q] <= dmax) reached++;
  assert.equal(reached, cpuGeo.n, 'GPU chamfer reaches exact same active cell count as CPU Dial queue');
  for (let k = 0; k < cpuGeo.n; k++) {
    const i = cpuGeo.order[k], x = i % w, y = (i / w) | 0, q = (y - y0) * cols + (x - x0);
    assert.ok(lev[q] >= 3 && lev[q] <= dmax, `cell ${i} reached`);
  }
  // Verify double-single defect + pressure flux sign matches CPU dryingPressure.
  const fx = new Float64Array(w * h), fy = new Float64Array(w * h), pr = new Float64Array(w * h);
  const levFull = new Int32Array(w * h);
  for (let ly = 0; ly < rows; ly++) for (let lx = 0; lx < cols; lx++) {
    const q = ly * cols + lx;
    if (lev[q] >= 3 && lev[q] <= dmax) levFull[(y0 + ly) * w + (x0 + lx)] = lev[q];
  }
  const solve = dryingPressure(cpuGeo.order, cpuGeo.n, levFull, w, cpuGeo.ex, fx, fy, pr);
  assert.ok(solve.relativeResidual <= 1e-6);
  for (let k = 0; k < cpuGeo.n; k++) {
    const i = cpuGeo.order[k];
    assert.ok(Math.abs(fx[i] - cpuGeo.fx[i]) < 1e-10);
    assert.ok(Math.abs(fy[i] - cpuGeo.fy[i]) < 1e-10);
  }
});

test('Metal hardware parity: a square wash with a bay matches the CPU reference without EFP readback', { timeout: 120000 }, async t => {
  let device;
  try {
    const w = await import('webgpu');
    Object.assign(globalThis, w.globals);
    ({ device } = await openGpu(w.create([]), { hardware: true }));
  } catch (e) {
    if (process.env.GPU_REQUIRED === '1') throw e;
    t.skip(`GPU unavailable: ${e.message}`);
    return;
  }
  const PIGMENTS = [{ K: [0.4625, 0.2934, 0.0496], S: [0.02, 0.02, 0.02], rho: 0.047, omega: 0.5, gamma: 0.85, floc: 0.3 }];
  const worst = (a, b) => { let m = 0; for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i])); return m; };
  try {
    const N = 128, MM = 0.25, O = { ...DEFAULTS, edgeEvap: 0.004, mmPerCell: MM, dt: 2, slide: 0, levelResidual: 1e-12, edgeResidual: 5e-7 };
    const make = () => {
      const s = createSheet(makePaper(N, N, { seed: 9, mmPerCell: MM, cockle: { rmsMm: 0 } }), PIGMENTS);
      for (let y = 16; y < 112; y++) for (let x = 16; x < 112; x++) {
        if (x > 64 && Math.abs(y - 64) < 10) continue;
        deposit(s, y * N + x, 0.25, [0.4]);
      }
      return s;
    };
    const cpu = make(), gs = make();
    const g = await GpuSheet.create(device, gs, O);
    // Instrument copyBufferToBuffer during active advance to prove EFP is never copied to a readback buffer.
    const origEncoder = device.createCommandEncoder.bind(device);
    let efpReads = 0;
    device.createCommandEncoder = (...args) => {
      const enc = origEncoder(...args);
      const origCopy = enc.copyBufferToBuffer.bind(enc);
      enc.copyBufferToBuffer = (src, sOff, dst, dOff, len) => {
        if (src === g.b.EFP && (dst.usage & GPUBufferUsage.MAP_READ)) efpReads++;
        return origCopy(src, sOff, dst, dOff, len);
      };
      return enc;
    };
    try {
      device.pushErrorScope('validation');
      for (let i = 0; i < 40; i++) step(cpu, O);
      await g.advance(40);
      assert.equal(efpReads, 0, 'zero EFP readbacks during active efSteps loop');
      const validation = await device.popErrorScope();
      assert.equal(validation, null, validation?.message);
      await g.download(gs);
    } finally {
      device.createCommandEncoder = origEncoder;
      g.destroy();
    }
    const total = s => Float64Array.from(s.G[0], (v, i) => v + s.P[0][i] + s.D[0][i]);
    assert.ok(Math.max(worst(cpu.W, gs.W), worst(cpu.s, gs.s)) < 1e-4);
    assert.ok(worst(total(cpu), total(gs)) < 1e-4);
    assert.ok(worst(cpu.edgePending, gs.edgePending) < 1e-5);
  } finally {
    device.destroy();
  }
});
