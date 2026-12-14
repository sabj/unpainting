import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { makePaper } from '../paper.mjs';
import { createSheet, coherent, dry, step, thickness, DEFAULTS } from '../sheet.mjs';
import { createBrush, dip, stroke } from '../brush.mjs';
import { attachGpu } from './link.mjs';
import { assertDeviceHealthy } from './device-health.mjs';

const pigments = Array.from({ length: 5 }, () => ({
  K: [.35, .49, .66], S: [.06, .025, .014], rho: .05, omega: 1.4, gamma: .15,
}));
const O = { ...DEFAULTS, edgeEvap: 0, mmPerCell: .25, rewetLift: .08 };
const dryOptions = { levelMax: 12, dt: 14, analyticTail: true };

function environment(asyncDry, demandReadback = '1') {
  const values = { GPU_RESIDENT: '1', GPU_BATCH: '1', GPU_STROKES: '1', GPU_DEMAND_READBACK: demandReadback,
    GPU_ASYNC_DRY: asyncDry ? '1' : '0', GPU_SIGNED_ZERO: 'ignore',
    LAYER_CACHE: '1', LAYER_CACHE_CHECK: undefined };
  const saved = Object.keys(values).map(key => [key, process.env[key]]);
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  return () => { for (const [key, value] of saved) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  } };
}

function attach(t, sheet) {
  const info = attachGpu(sheet, O, { mode: process.env.GPU_REQUIRED === '1' ? 'on' : 'auto', log() {} });
  if (info.backend !== 'gpu') {
    assert.match(info.reason, /no WebGPU adapter/, 'only missing hardware may skip this regression');
    t.skip(info.reason); return null;
  }
  assert.equal(info.fallback, false);
  assert.equal(sheet._gpu.resident, true);
  return sheet._gpu;
}

// Bypass activeDownloadMask, freshness, wet sums and thickness caches. Copy every
// device plane, then sum it with every fixed layer in double precision.
function allPlaneReference(sheet) {
  const link = sheet._gpu, n = sheet.n, K = sheet.K;
  assert.equal(link.queuedDrys, 0);
  link.call({ op: 'down', rect: [0, 0, sheet.w, sheet.h] });
  const packed = link.rectData.slice(0, (4 + 3 * K) * n);
  link.syncLower(sheet);
  link.call({ op: 'topDown', mask: (1 << K) - 1 });
  const top = link.layerData.slice(0, K * n), layers = sheet.layers;
  const sums = Array.from({ length: K }, (_, k) => Float64Array.from({ length: n }, (_, i) => {
    let value = packed[(4 + k) * n + i] + packed[(4 + K + k) * n + i] + packed[(4 + 2 * K + k) * n + i];
    for (let l = 0; l < layers.length - 1; l++) value += layers[l][k][i];
    if (layers.length) value += top[k * n + i];
    return value;
  }));
  for (const plane of [packed, top, ...layers.flat(), ...sums])
    assert.ok(plane.every(Number.isFinite), 'all-plane reference must be finite');
  return { sums, packed };
}

function compare(actual, reference, label) {
  for (let i = 0; i < reference.length; i++) {
    const a = actual[i], r = reference[i];
    assert.ok(Number.isFinite(a) && Number.isFinite(r), `${label}, cell ${i}: finite values required`);
    assert.ok(Math.abs(a - r) <= 1e-5 * Math.max(1, Math.abs(r)), `${label}, cell ${i}: ${a} versus ${r}`);
  }
}

function readAndCompare(sheet, label) {
  const link = sheet._gpu;
  const one = thickness(sheet, { channels: [4] })[4].slice();
  const pair = thickness(sheet, { channels: [1, 4] }).map(a => a?.slice());
  // Exercise a partial plane download before the coherent whole-sheet reader.
  const rect = [18, 18, 1, 1], cell = 18 * sheet.w + 18;
  link.ensureFresh(sheet, rect);
  const partialG = sheet.G[4][cell];
  coherent(sheet);
  const whole = thickness(sheet).map(a => a.slice());
  const reference = allPlaneReference(sheet);
  compare(one, reference.sums[4], `${label} [4]`);
  for (const k of [1, 4]) compare(pair[k], reference.sums[k], `${label} [1,4] channel ${k}`);
  for (let k = 0; k < sheet.K; k++) compare(whole[k], reference.sums[k], `${label} coherent channel ${k}`);
  compare([partialG], [reference.packed[(4 + 4) * sheet.n + cell]], `${label} partial G4`);
  assertDeviceHealthy(sheet);
  return reference;
}

test('worker dry masks retire successive clean pigments and retain residual pigment bits', () => {
  const source = readFileSync(new URL('./worker.mjs', import.meta.url), 'utf8').match(/^function driedMask\(.*$/m)[0];
  for (const residualG of [false, true]) {
    let activeMask;
    const worker = { asyncDry: true, workerWetMask: 0b01 | (residualG ? 1 << 4 : 0), workerTopMask: 0,
      gpu: { setAct(mask) { activeMask = mask; } } };
    runInNewContext(source, worker);
    worker.driedMask({ pushed: true, topMask: 0b01 }, !residualG);
    worker.workerWetMask |= 0b10;
    worker.driedMask({ pushed: true, topMask: 0b10 }, !residualG);
    assert.equal(worker.workerTopMask, 0b10);
    assert.equal(activeMask, residualG ? 0b10011 : 0b10);
    assert.equal(worker.workerWetMask, residualG ? 0b10011 : 0);
  }
});

test('section embedded flow keeps selective and coherent pigment reads current across queued layer pushes', t => {
  const restore = environment(true), sheet = createSheet(makePaper(48, 40, { seed: 19, mmPerCell: .25 }), pigments);
  try {
    for (let y = 10; y < 30; y++) for (let x = 12; x < 36; x++) {
      const i = y * sheet.w + x;
      sheet.D[4][i] = .8; sheet.s[i] = .03; sheet.ever[i] = 1;
    }
    const link = attach(t, sheet); if (!link) return;
    let embedded = 0, standalone = 0;
    const post = link.post;
    link.post = function(message, transfer) {
      if (message.op === 'sectionStroke') {
        const words = new Uint32Array(message.data.buffer);
        for (let s = 0; s < message.info.nSteps; s++) embedded += words[message.info.s0 + s * message.info.sp + 27];
      }
      if (message.op === 'step') standalone++;
      return post.call(this, message, transfer);
    };
    for (let pass = 0; pass < 2; pass++) {
      dry(sheet, 2000, O, dryOptions);
      assert.equal(link.queuedDrys, 1, 'dry must take the queued route');
      if (!pass) {
        link.flushDrys(sheet);
        assert.equal(sheet.layers.length, 1, 'first dry actually pushed a layer');
        assert.ok(link.topMask & (1 << 4), 'channel 4 was fixed into TOP');
      }
      const brush = createBrush({ model: 'section', flat: true, radius: 7, bristles: 18, capacity: 60,
        belly: 8, feed: .3, wetness: 1, free: .5, wetMix: .5, seed: 23 + pass });
      dip(brush, { water: 1, conc: [0, .4, 0, 0, 0] });
      const before = embedded;
      stroke(brush, sheet, [{ x: 15, y: 20, p: .9 }, { x: 33, y: 20, p: .9 }], {
        between: tick => { if (tick % 3 === 0) step(sheet, O); }, gpuBetween: true,
      });
      assert.ok(embedded > before, 'the section plan contains embedded flow');
      assert.equal(standalone, 0, 'no standalone step may repair the read masks');
      assert.equal(link.stats.sectionGpuStrokes, pass + 1);
      assert.equal(link.stats.cpuStrokes ?? 0, 0);
      assert.equal(link.topLifted, true, 'embedded flow must latch possible TOP lift');
      link.flushDrys(sheet);
      assert.equal(link.topLifted, true, 'installing queued TOP metadata must preserve later lift');
      assert.equal(sheet.layers.length, pass + 1, 'each dry actually pushed a layer');
      if (pass) assert.ok(link.pendingLayers.some(p => p.index === 0 && (p.mask & (1 << 4))),
        'channel 4 is also in an older deferred layer');
      const reference = readAndCompare(sheet, `push ${pass + 1}`);
      const lifted = reference.packed.subarray(8 * sheet.n, 9 * sheet.n).reduce((a, v) => a + v, 0);
      assert.ok(lifted > 1e-4, `channel 4 actually moved into G: ${lifted}`);
      t.diagnostic(`push ${pass + 1}: embedded flows=${embedded - before}, lifted G4=${lifted}`);
    }
    link.call({ op: 'prof' });
    const profile = JSON.parse(new TextDecoder().decode(new Uint8Array(link.rectData.buffer, 0, link.ctrl[1])));
    assert.ok(profile.sectionStats.smallDispatches + profile.sectionStats.largeSteps > 0, 'device section dispatch occurred');
  } finally {
    try { sheet._gpu?.close(); } finally { restore(); }
  }
});

test('section embedded flow latches TOP lift before the first queued dry installs its mask', t => {
  const restore = environment(true), sheet = createSheet(makePaper(48, 40, { seed: 19, mmPerCell: .25 }), pigments);
  for (let y = 10; y < 30; y++) for (let x = 12; x < 36; x++) {
    const i = y * sheet.w + x;
    sheet.D[4][i] = .8; sheet.s[i] = .03; sheet.ever[i] = 1;
  }
  try {
    const link = attach(t, sheet); if (!link) return;
    dry(sheet, 2000, O, dryOptions);
    assert.equal(link.queuedDrys, 1);
    assert.equal(link.topMask, 0, 'the first TOP mask has not been installed');
    assert.equal(link.topLifted, false, 'no earlier flow may pre-latch TOP lift');
    let embedded = 0, standalone = 0;
    const post = link.post;
    link.post = function(message, transfer) {
      if (message.op === 'sectionStroke') {
        assert.equal(this.queuedDrys, 1, 'the first dry must remain queued until stroke submission');
        assert.equal(this.topMask, 0);
        assert.equal(this.topLifted, false);
        const words = new Uint32Array(message.data.buffer);
        for (let s = 0; s < message.info.nSteps; s++) embedded += words[message.info.s0 + s * message.info.sp + 27];
      }
      if (message.op === 'step') standalone++;
      return post.call(this, message, transfer);
    };
    const brush = createBrush({ model: 'section', flat: true, radius: 7, bristles: 18, capacity: 60,
      belly: 8, feed: .3, wetness: 1, free: .5, wetMix: .5, seed: 23 });
    dip(brush, { water: 1, conc: [0, .4, 0, 0, 0] });
    stroke(brush, sheet, [{ x: 15, y: 20, p: .9 }, { x: 33, y: 20, p: .9 }], {
      between: tick => { if (tick % 3 === 0) step(sheet, O); }, gpuBetween: true,
    });
    assert.ok(embedded > 0, 'the section plan contains embedded flow');
    assert.equal(standalone, 0, 'no standalone step may repair the latch');
    assert.equal(link.stats.sectionGpuStrokes, 1);
    assert.equal(link.stats.cpuStrokes ?? 0, 0);
    assert.equal(link.queuedDrys, 1);
    assert.equal(link.topLifted, true, 'embedded flow must latch even with topMask === 0');
    link.flushDrys(sheet);
    assert.equal(link.topLifted, true, 'draining the earlier dry must preserve the later flow latch');
    assert.equal(link.cleanZeroBase, false, 'the later stroke invalidates the dry zero base');
    assert.equal(sheet.layers.length, 1);
    assert.ok(link.topMask & (1 << 4));
    const reference = readAndCompare(sheet, 'first queued dry plus section flow');
    const lifted = reference.packed.subarray(8 * sheet.n, 9 * sheet.n).reduce((a, v) => a + v, 0);
    assert.ok(lifted > 1e-4, `channel 4 actually moved into G: ${lifted}`);
    t.diagnostic(`first queued dry: embedded flows=${embedded}, lifted G4=${lifted}`);
  } finally {
    try { sheet._gpu?.close(); } finally { restore(); }
  }
});

for (const demandReadback of ['1', '0']) for (const asyncDry of [true, false]) test(`clean dry skips wet-field readback after a layer push (${asyncDry ? 'queued' : 'synchronous'}, GPU_DEMAND_READBACK=${demandReadback})`, t => {
  const restore = environment(asyncDry, demandReadback), sheet = createSheet(makePaper(64, 64, { seed: 7, mmPerCell: .25 }), pigments);
  const deposit = 24 * sheet.w + 32;
  sheet.D[1][deposit] = .75; sheet.s[deposit] = .03; sheet.ever[deposit] = 1;
  try {
    const link = attach(t, sheet); if (!link) return;
    dry(sheet, 2000, O, dryOptions);
    assert.equal(link.queuedDrys, asyncDry ? 1 : 0);
    const before = link.stats.downBytes ?? 0;
    coherent(sheet);
    const wetBytes = (link.stats.downBytes ?? 0) - before;
    assert.equal(wetBytes, 0, 'the next coherent read must download zero wet-field bytes');
    assert.equal(link.cleanZeroBase, true, 'the worker certified zero residual pigment');
    assert.equal(link.lastDryZero, true);
    assert.equal(link.wetMask, 0);
    assert.equal(link.topLifted, false);
    assert.equal(sheet.layers.length, 1, 'positive deposit forced a layer push');
    assert.equal(sheet.layers[0][1][deposit], .75);
    const reference = allPlaneReference(sheet);
    assert.ok(reference.packed.every(value => value === 0), 'all wet device planes are exactly zero');
    readAndCompare(sheet, 'clean dry');
    t.diagnostic(`clean dry (${asyncDry ? 'queued' : 'synchronous'}, GPU_DEMAND_READBACK=${demandReadback}): wet-field readback=${wetBytes} bytes`);
  } finally {
    try { sheet._gpu?.close(); } finally { restore(); }
  }
});

for (const demandReadback of ['1', '0']) for (const asyncDry of [true, false]) test(`dry preserves residual G outside M after a layer push (${asyncDry ? 'queued' : 'synchronous'}, GPU_DEMAND_READBACK=${demandReadback})`, t => {
  const restore = environment(asyncDry, demandReadback), sheet = createSheet(makePaper(48, 40, { seed: 7, mmPerCell: .25 }), pigments);
  const residual = 14 * sheet.w + 18, deposit = 24 * sheet.w + 32;
  sheet.G[4][residual] = .625;
  sheet.D[1][deposit] = .75; sheet.s[deposit] = .03; sheet.ever[deposit] = 1;
  assert.equal(sheet.M[residual], 0);
  try {
    const link = attach(t, sheet); if (!link) return;
    dry(sheet, 2000, O, dryOptions);
    assert.equal(link.queuedDrys, asyncDry ? 1 : 0);
    link.flushDrys(sheet);
    assert.equal(sheet.layers.length, 1, 'positive deposit forced a layer push');
    assert.ok(link.topMask & (1 << 1));
    assert.equal(link.topMask & (1 << 4), 0, 'residual G4 was not fixed into TOP');
    assert.equal(link.lastDryZero, true, 'the water-zero certificate was actually exercised');
    assert.equal(link.cleanZeroBase, false, 'residual G forbids the clean-zero shortcut');
    assert.equal(link.stale, true, 'zero water cannot certify CPU pigment freshness');
    const reference = readAndCompare(sheet, asyncDry ? 'queued residual' : 'synchronous residual');
    assert.equal(reference.packed[8 * sheet.n + residual], .625, 'inert G4 remains on the device');
    assert.equal(reference.sums[4][residual], .625);
    // Rewet without a CPU upload that could repair the worker's active mask.
    // ACT must still include residual channel 4 when it starts settling again.
    const brush = createBrush({ model: 'section', flat: true, radius: 4, capacity: 20, seed: 31 });
    dip(brush, { water: 1, conc: [0, .2, 0, 0, 0] });
    stroke(brush, sheet, [{ x: 16, y: 14, p: 1 }, { x: 22, y: 14, p: 1 }]);
    step(sheet, O);
    const rewetted = allPlaneReference(sheet);
    assert.ok(rewetted.packed[(4 + 2 * sheet.K + 4) * sheet.n + residual] > 1e-6,
      'the worker still processes residual channel 4 after rewetting');
    readAndCompare(sheet, 'rewetted residual');
    t.diagnostic(`residual G4=${reference.sums[4][residual]}, layers=${sheet.layers.length}, water zero=${link.lastDryZero}`);
  } finally {
    try { sheet._gpu?.close(); } finally { restore(); }
  }
});
