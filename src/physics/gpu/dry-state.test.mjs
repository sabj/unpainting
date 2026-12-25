import test from 'node:test';
import assert from 'node:assert/strict';
import { GpuSheet } from './stepfull.mjs';
import { Engine } from './engine-core.mjs';
import { DEFAULTS } from '../sheet.mjs';
import {
  isDryAtEpoch,
  canSkipDry,
  canSkipWake,
  canSkipFix,
  markDryDone,
  markDryFixed,
  invalidateDryState,
  invalidateFixedState,
} from './dry-state.mjs';

test('dry-state certificates gate threshold vs analytic drys and invalidate on epoch or mutation', () => {
  const gpu = { epoch: 0, knownDry: false };
  assert.equal(isDryAtEpoch(gpu), false);
  assert.equal(canSkipDry(gpu), false);
  assert.equal(canSkipFix(gpu), false);

  // Threshold dry (full mode): skips subsequent threshold drys, refuses analyticTail drys.
  markDryDone(gpu, { dryZero: false, woken: true });
  assert.equal(isDryAtEpoch(gpu), true);
  assert.equal(canSkipDry(gpu, { analyticTail: false }), true);
  assert.equal(canSkipDry(gpu, { analyticTail: true }), false);
  assert.equal(canSkipWake(gpu), true);
  assert.equal(canSkipFix(gpu), false);

  markDryFixed(gpu, { clean: false });
  assert.equal(canSkipFix(gpu, { dryZero: false }), true);
  assert.equal(canSkipFix(gpu, { dryZero: true }), false);

  // Pigment-only edit clears fixation while leaving dry status intact.
  invalidateFixedState(gpu);
  assert.equal(canSkipFix(gpu, { dryZero: false }), false);
  assert.equal(canSkipDry(gpu, { analyticTail: false }), true);

  // Analytic dry certifies exact zero and clean fixation.
  markDryDone(gpu, { dryZero: true, woken: true });
  markDryFixed(gpu, { clean: true });
  assert.equal(canSkipDry(gpu, { analyticTail: true }), true);
  assert.equal(canSkipFix(gpu, { dryZero: true }), true);

  // Any epoch increment invalidates even without explicit invalidateDryState.
  gpu.epoch++;
  assert.equal(isDryAtEpoch(gpu), false);
  assert.equal(canSkipDry(gpu), false);
  assert.equal(canSkipFix(gpu), false);

  // Explicit invalidation clears knownDry and all epochs.
  markDryDone(gpu, { dryZero: true, woken: true });
  markDryFixed(gpu, { clean: true });
  invalidateDryState(gpu);
  assert.equal(gpu.knownDry, false);
  assert.equal(isDryAtEpoch(gpu), false);
  assert.equal(canSkipDry(gpu), false);
  assert.equal(canSkipFix(gpu), false);
});

test('GpuSheet.dry skips empty-tile solver work on consecutive full-mode dry calls until next write', async () => {
  let stepCalls = 0, counterReads = 0, wakeSubmits = 0, setOptCalls = 0;
  const h = Object.assign(Object.create(GpuSheet.prototype), {
    resident: false,
    epoch: 0,
    knownDry: false,
    w: 16,
    h: 16,
    K: 1,
    o: { ...DEFAULTS },
    bg: { fmix_wake: 'bg' },
    p: { fmix_wake: 'pipe' },
    device: {
      createCommandEncoder() {
        return {
          beginComputePass() {
            return { setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} };
          },
          finish() { return {}; },
        };
      },
      queue: { submit() { wakeSubmits++; } },
    },
    setOptions(o) { setOptCalls++; Object.assign(this.o, o); },
    step(n) { stepCalls += n; },
    noteCount() {},
    async surfaceLevel() { return 0; },
    async counters() { counterReads++; return new Uint32Array(8); },
  });

  // First dry runs its full chunk and marks the sheet dry + woken.
  const first = await h.dry(30000, DEFAULTS, { level: 60, levelMax: 140, dt: 14, analyticTail: false });
  assert.equal(first, 20); // 6 s, in steps of 0.3 s
  assert.equal(stepCalls, 20);
  assert.equal(wakeSubmits, 1);
  assert.equal(h.knownDry, true);

  // Immediate second full-mode dry skips steps, counters, wake and setOptions.
  const beforeReads = counterReads, beforeOpt = setOptCalls;
  const second = await h.dry(30000, DEFAULTS, { level: 60, levelMax: 140, dt: 2, analyticTail: false });
  assert.equal(second, 0);
  assert.equal(stepCalls, 20);
  assert.equal(counterReads, beforeReads);
  assert.equal(wakeSubmits, 1);
  assert.equal(setOptCalls, beforeOpt);
  assert.equal(h.dryTelemetry.skippedCalls, 1);

  // Watched dry on an already-dry sheet finishes immediately with 0 steps (matching CPU dryCpu).
  h.dryBegin(30000, DEFAULTS, { level: 60, levelMax: 140, dt: 2, analyticTail: false });
  const watched = await h.dryAdvance(1);
  assert.deepEqual(watched, { t: 0, done: true });
  assert.equal(await h.dryEnd(), 0);
  assert.equal(stepCalls, 20);

  // After a write invalidates dry state, dry runs normally again.
  h.epoch++;
  invalidateDryState(h);
  const third = await h.dry(30000, DEFAULTS, { level: 60, levelMax: 140, dt: 14, analyticTail: false });
  assert.equal(third, 20);
  assert.equal(stepCalls, 40);
  assert.equal(wakeSubmits, 2);
});

test('dry after advance() skips solver steps but still wakes film-mix once', async () => {
  let stepCalls = 0, wakeSubmits = 0;
  const h = Object.assign(Object.create(GpuSheet.prototype), {
    resident: false,
    epoch: 3,
    knownDry: false,
    w: 16,
    h: 16,
    K: 1,
    o: { ...DEFAULTS },
    bg: { fmix_wake: 'bg' },
    p: { fmix_wake: 'pipe' },
    device: {
      createCommandEncoder() {
        return {
          beginComputePass() {
            return { setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} };
          },
          finish() { return {}; },
        };
      },
      queue: { submit() { wakeSubmits++; } },
    },
    setOptions(o) { Object.assign(this.o, o); },
    step(n) { stepCalls += n; },
    noteCount() {},
    async counters() { return new Uint32Array(8); },
  });

  // Simulate advance() finding zero wet tiles without waking film-mix.
  markDryDone(h);
  const steps = await h.dry(30000, DEFAULTS, { level: 60, levelMax: 140, dt: 2, analyticTail: false });
  assert.equal(steps, 0);
  assert.equal(stepCalls, 0);
  assert.equal(wakeSubmits, 1);

  // A subsequent dry at the same epoch skips fmix_wake too.
  assert.equal(await h.dry(30000, DEFAULTS, { level: 60, levelMax: 140, dt: 2, analyticTail: false }), 0);
  assert.equal(wakeSubmits, 1);
});

test('Engine.dryQueued skips redundant gpu.dry and gpu.fix on already-dry fixed sheets', async () => {
  let dryCalls = 0, fixCalls = 0;
  const gpu = {
    epoch: 0,
    knownDry: false,
    hasTop: false,
    topMask: 0,
    lastDryZero: false,
    o: { ...DEFAULTS },
    setOptions(o) { Object.assign(this.o, o); },
    setAct() {},
    async dry(_max, _o, params) {
      if (canSkipDry(this, params)) return 0;
      dryCalls++;
      this.lastDryZero = Boolean(params.analyticTail);
      markDryDone(this, { dryZero: this.lastDryZero, woken: true });
      return 125;
    },
    async fix() {
      fixCalls++;
      this.hasTop = true;
      this.topMask = 3;
      return { hadTop: false, pushed: true, topMask: 3, archive: 0 };
    },
    async uploadMetadata() { return { mask: 0, signedZero: false }; },
  };
  const engine = Object.assign(Object.create(Engine.prototype), {
    gpu,
    options: { asyncDry: true, ignoreSignedZero: true },
    wetMask: 3,
    topMask: 0,
    queuedDrys: [],
    queuedZero: null,
  });

  // End-of-layer full-mode dry runs solver and fixation once.
  await engine.dryQueued({ max: 20000, o: DEFAULTS, params: { levelMax: 140, dt: 14, analyticTail: false }, initialTopMask: 0 });
  assert.equal(dryCalls, 1);
  assert.equal(fixCalls, 1);
  assert.equal(engine.queuedDrys[0].steps, 125);
  assert.equal(engine.queuedDrys[0].pushed, true);

  // Start-of-next-layer scriptSitting full-mode dry skips both solver and fixation.
  await engine.dryQueued({ max: 30000, o: DEFAULTS, params: { levelMax: 140, dt: 2, analyticTail: false }, initialTopMask: 3 });
  assert.equal(dryCalls, 1);
  assert.equal(fixCalls, 1);
  assert.equal(engine.queuedDrys[1].steps, 0);
  assert.equal(engine.queuedDrys[1].pushed, false);
  assert.equal(engine.queuedDrys[1].topMask, 3);

  // Analytic dry after a threshold dry still executes to certify exact zero.
  await engine.dryQueued({ max: 30000, o: DEFAULTS, params: { levelMax: 140, dt: 14, analyticTail: true }, initialTopMask: 3 });
  assert.equal(dryCalls, 2);
  assert.equal(fixCalls, 2);
  assert.equal(engine.queuedZero.dryZero, true);
  assert.equal(engine.queuedZero.clean, true);

  // A subsequent analytic dry at the same epoch skips both and preserves exact zero/clean flags.
  await engine.dryQueued({ max: 30000, o: DEFAULTS, params: { levelMax: 140, dt: 14, analyticTail: true }, initialTopMask: 3 });
  assert.equal(dryCalls, 2);
  assert.equal(fixCalls, 2);
  assert.equal(engine.queuedZero.dryZero, true);
  assert.equal(engine.queuedZero.clean, true);
});
