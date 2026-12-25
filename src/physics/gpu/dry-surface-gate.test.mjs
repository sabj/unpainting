import test from 'node:test';
import assert from 'node:assert/strict';
import { canSkipSurfacePasses, dryPoreMode } from './dry-surface-gate.mjs';
import { GpuSheet, openGpu } from './stepfull.mjs';
import { createSheet, deposit, step, dry, fix, quietDryTail, DEFAULTS, thickness } from '../sheet.mjs';
import { makePaper } from '../paper.mjs';
import { createBrush, dip, stroke } from '../brush.mjs';
import { filmMixStill, filmMixWake } from '../film-mix.mjs';
import { poreTime } from '../flow-time.mjs';
import { fastLevelPlan, planStepAt, thinDryWarmup, timeChunks, DRY_TAIL_CHUNK_DT } from '../time-chunks.mjs';
import { SIZING } from '../sizing.mjs';

const FUSED = new Set(['p5c_wetfrontier', 'p5c_wetscan', 'p5ab', 'apply_f0_p3a_dep', 'apply_f1_p3a_dep']);

test('canSkipSurfacePasses requires exact +0.0 maxW, unwatched dry, and safe options', () => {
  const zero = new Uint32Array(8);
  assert.equal(canSkipSurfacePasses(zero, DEFAULTS, Infinity), true);
  assert.equal(canSkipSurfacePasses(zero, DEFAULTS, 20), false);
  assert.equal(canSkipSurfacePasses(null, DEFAULTS, Infinity), false);
  assert.equal(canSkipSurfacePasses(zero, null, Infinity), false);

  for (const val of [1e-12, 0.004, -0, NaN]) {
    const c = new Uint32Array(8);
    new Float32Array(c.buffer)[7] = val;
    assert.equal(canSkipSurfacePasses(c, DEFAULTS, Infinity), false, `maxW=${Object.is(val, -0) ? '-0' : val}`);
  }
  for (const bad of [
    { ...DEFAULTS, hold: Infinity },
    { ...DEFAULTS, holdDepth: 0 },
    { ...DEFAULTS, film: -0.01 },
    { ...DEFAULTS, levelFloor: -0.01 },
    { ...DEFAULTS, wetEps: -0.01 },
  ]) {
    assert.equal(canSkipSurfacePasses(zero, bad, Infinity), false);
  }
});

test('dryPoreMode prioritizes dampOnly over surfaceDry and requires resident mode', () => {
  assert.equal(dryPoreMode(false, { dampOnly: true, surfaceDry: true }), 'none');
  assert.equal(dryPoreMode(true, null), 'none');
  assert.equal(dryPoreMode(true, {}), 'none');
  assert.equal(dryPoreMode(true, { surfaceDry: true }), 'surfaceDry');
  assert.equal(dryPoreMode(true, { dampOnly: true, surfaceDry: true }), 'dampOnly');
});

test('surfaceDry encodes only sparse list, pores, p5ab (or p5a+p5b) and finish, skipping all surface passes', () => {
  for (const fused of [false, true]) {
    for (const mode of ['none', 'surfaceDry', 'dampOnly']) {
      const events = [];
      let efCalls = 0, lvCalls = 0, watchCalls = 0;
      const pass = {
        setPipeline(name) { events.push(name); },
        setBindGroup() {}, dispatchWorkgroups() {}, dispatchWorkgroupsIndirect() {},
      };
      const h = Object.assign(Object.create(GpuSheet.prototype), {
        timeChunks: 2, flowTime: { iters: 11 }, poreTime: { iters: 6 }, glossyTime: { iters: 4 },
        glossyPossible: true, glossyArmed: false, fmStill: true,
        resident: true, persistent: true, cap: 4, workers: 2, ntiles: 4, K: 1, act: [0],
        o: { ...DEFAULTS, dt: 14 },
        dryS: mode === 'none' ? {} : mode === 'surfaceDry' ? { surfaceDry: true } : { dampOnly: true, surfaceDry: true },
        b: { CTR: {}, ARGS: {} }, bg: {},
        p: new Proxy({}, { get: (_, key) => (!fused && FUSED.has(key) ? undefined : key) }),
        efEncode() { efCalls++; },
        lvEncode() { lvCalls++; },
        efWatch() { watchCalls++; },
      });
      h.stepsInPass(pass, 3, true);
      const count = name => events.filter(x => x === name).length;
      if (mode === 'none') {
        assert.equal(efCalls, 6);
        assert.equal(lvCalls, 6);
        assert.equal(watchCalls, 1);
        assert.equal(count('faces_pflux'), 66);
        assert.equal(count('slide_out_all'), 6);
      } else {
        assert.equal(efCalls, 0);
        assert.equal(lvCalls, 0);
        assert.equal(watchCalls, 0);
        assert.equal(count('edge_phase1'), 0);
        assert.equal(count('faces_pflux'), 0);
        assert.equal(count('apply_f0'), 0);
        assert.equal(count('apply_f1'), 0);
        assert.equal(count('p3a_dep'), 0);
        assert.equal(count('slide_out_all'), 0);
        assert.equal(count('slide_apply_all'), 0);
        assert.equal(count('sparse_all'), 6);
        assert.equal(count('cap_sp'), 36);
        assert.equal(count('cap_commit'), 30);
        assert.equal(count(fused ? 'p5c_wetfrontier' : 'wetfrontier'), 5);
        assert.equal(count(fused ? 'p5c_wetscan' : 'wetscan'), 1);
        if (mode === 'surfaceDry') {
          assert.equal(count(fused ? 'p5ab' : 'p5a'), 6);
          assert.equal(count('p5b'), fused ? 0 : 6);
        } else {
          assert.equal(count('p5a'), 6);
          assert.equal(count('p5b'), 0);
          assert.equal(count('p5ab'), 0);
        }
      }
    }
  }
});

test('dryAdvance switches to surfaceDry on CTR[7] === 0 with M > 0, skips efSteps/readEdge/readLevel, and marks ef stale at dryEnd', async () => {
  const trace = [];
  // Chunk 1 (t=0..4): W>0, M>0. Chunk 2 (t=4..20): W===0, M>0 -> surfaceDry=true.
  // Chunk 3 (t=20..36): runs under surfaceDry -> M drops to 0, quietBlocked=0 -> quietDryTail finishes.
  const reads = [
    { w: 0.08, m: 4, wet: 4, quietBlocked: 1 },
    { w: 0, m: 3, wet: 3, quietBlocked: 1 },
    { w: 0, m: 0, wet: 2, quietBlocked: 0 },
  ];
  let idx = 0, efStepsCalls = 0, encodeStepsCalls = 0, evapCalls = 0;
  const h = Object.assign(Object.create(GpuSheet.prototype), {
    resident: true, ntiles: 64, epoch: 0, efOn: true, lvBig: true,
    ef: { stale: false, batch: 8, statusFresh: true },
    lv: { light: false },
    o: { ...DEFAULTS, dt: 14 },
    b: { CTR: {} },
    flushStrokes() {}, noteCount() {}, setGlossyState() {},
    setOptions(o) { Object.assign(this.o, o); },
    device: { createCommandEncoder() { return {}; } },
    async efSteps(n, measure, opts) {
      efStepsCalls++;
      trace.push({ op: 'efSteps', n, measure, defer: opts?.deferSubmit, surfaceDry: !!this.dryS.surfaceDry });
      return {};
    },
    encodeSteps(_enc, n, measure) {
      encodeStepsCalls++;
      trace.push({ op: 'encodeSteps', n, measure, surfaceDry: !!this.dryS.surfaceDry, dampOnly: !!this.dryS.dampOnly });
    },
    async readDryChunk(_enc, opts) {
      const r = reads[idx++];
      const c = new Uint32Array(8);
      c[0] = r.wet; c[1] = r.wet; c[6] = r.m;
      new Float32Array(c.buffer)[7] = r.w;
      trace.push({ op: 'readDryChunk', readEdge: opts.readEdge, readLevel: opts.readLevel, needLevel: opts.needLevel });
      return { c, edge: opts.readEdge ? new Uint32Array(5) : null, level: opts.readLevel ? new Uint32Array(12) : null, glossySeen: false, quietBlocked: r.quietBlocked };
    },
    async applyEdgeStatus() {},
    async lvAdapt() {},
    evaporateInPlace(poresOnly) { assert.equal(poresOnly, true); evapCalls++; this.epoch++; },
  });
  h.dryBegin(100, DEFAULTS, { level: 0, levelMax: 0, dt: 14, analyticTail: true });
  await h.dryAdvance();
  const steps = await h.dryEnd();

  assert.equal(steps, 36);
  assert.equal(efStepsCalls, 2, 'only chunks while W > 0 run efSteps');
  assert.equal(encodeStepsCalls, 1, 'chunk after W === 0 bypasses efSteps');
  assert.equal(evapCalls, 1);
  assert.equal(h.ef.stale, true, 'dryEnd marks ef stale when surfaceDry skipped ef_watch');
  assert.equal(h.ef.batch, 1);
  assert.deepEqual(trace, [
    { op: 'efSteps', n: 4, measure: true, defer: true, surfaceDry: false },
    { op: 'readDryChunk', readEdge: true, readLevel: true, needLevel: false },
    { op: 'efSteps', n: 16, measure: true, defer: true, surfaceDry: false },
    { op: 'readDryChunk', readEdge: true, readLevel: true, needLevel: false },
    { op: 'encodeSteps', n: 16, measure: true, surfaceDry: true, dampOnly: false },
    { op: 'readDryChunk', readEdge: false, readLevel: false, needLevel: false },
  ]);
});

test('watched dryAdvance does not activate surfaceDry even when CTR[7] === 0', async () => {
  let encodeStepsCalls = 0, efStepsCalls = 0;
  const h = Object.assign(Object.create(GpuSheet.prototype), {
    resident: true, ntiles: 64, epoch: 0, efOn: true, lvBig: true,
    ef: { stale: false, batch: 1, statusFresh: true },
    lv: { light: false },
    o: { ...DEFAULTS, dt: 14 },
    b: { CTR: {} },
    flushStrokes() {}, noteCount() {}, setGlossyState() {},
    setOptions(o) { Object.assign(this.o, o); },
    device: { createCommandEncoder() { return {}; } },
    async efSteps() { efStepsCalls++; return {}; },
    encodeSteps() { encodeStepsCalls++; },
    async readDryChunk(_enc, opts) {
      assert.equal(opts.readEdge, true);
      const c = new Uint32Array(8); c[0] = 1; c[1] = 1; c[6] = 1;
      return { c, edge: new Uint32Array(5), level: new Uint32Array(12), glossySeen: false, quietBlocked: undefined };
    },
    async applyEdgeStatus() {},
  });
  h.dryBegin(20, DEFAULTS, { level: 0, levelMax: 0, dt: 14, analyticTail: true });
  await h.dryAdvance(2);
  await h.dryAdvance(4);
  assert.ok(!h.dryS.surfaceDry);
  assert.equal(efStepsCalls, 2);
  assert.equal(encodeStepsCalls, 0);
});

// Exact CPU analogue of the GPU surfaceDry substep: pores (cap_sp + cap_commit), p5a, p5b (W===0), p5c.
function surfaceDrySubstepCpu(s, o) {
  const { w, h, n, K, W, s: S, M, ever, G, P, D, paper } = s;
  const { capacity, grain, fdx, fdy } = paper;
  const pt = poreTime(s, o);
  const { capEps, capDelta, capSigma, wetEps, paperDry } = o;
  const sizing = o.sizing ?? SIZING, wickFilter = o.wickFilter ?? 0.2;
  const S2 = new Float32Array(n);
  const P2 = Array.from({ length: K }, () => new Float32Array(n));
  const DD = Array.from({ length: K }, () => new Float32Array(n));
  const capflux = (a, b, horiz) => {
    const sa = S[a]; if (sa <= capEps * capacity[a]) return 0;
    const sb = S[b]; if (sa <= sb) return 0;
    const along = Math.abs(horiz ? fdx[a] : fdy[a]) * grain[a];
    const rate = 0.5 + along;
    const open = sb > capDelta * capacity[b] ? 1 : (1 - sizing) * (0.4 + 0.6 * along);
    return Math.max(0, (Math.max(0, Math.min(sa - sb, capacity[b] - sb)) / 4) * pt.fraction * rate * open);
  };
  for (let p = 0; p < pt.iters; p++) {
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      let o0 = 0, o1 = 0, o2 = 0, o3 = 0, i0 = 0, i1 = 0, i2 = 0, i3 = 0;
      if (x < w - 1) { o0 = capflux(i, i + 1, true); i0 = capflux(i + 1, i, true); }
      if (x > 0) { o1 = capflux(i, i - 1, true); i1 = capflux(i - 1, i, true); }
      if (y < h - 1) { o2 = capflux(i, i + w, false); i2 = capflux(i + w, i, false); }
      if (y > 0) { o3 = capflux(i, i - w, false); i3 = capflux(i - w, i, false); }
      const si = S[i];
      S2[i] = si - o0 - o1 - o2 - o3 + i0 + i1 + i2 + i3;
      const catchF = ever[i] && si > capDelta * capacity[i] ? 0 : wickFilter;
      const nbs = [x < w - 1 ? i + 1 : -1, x > 0 ? i - 1 : -1, y < h - 1 ? i + w : -1, y > 0 ? i - w : -1];
      const ofs = [o0, o1, o2, o3], ifs = [i0, i1, i2, i3];
      for (let k = 0; k < K; k++) {
        const pi = P[k][i]; let out = 0, inn = 0, dep = 0;
        for (let e = 0; e < 4; e++) {
          const nb = nbs[e]; if (nb < 0) continue;
          if (ofs[e] > 0) {
            const q = pi * Math.min(1, ofs[e] / si);
            out += q;
            const catchOut = ever[nb] && S[nb] > capDelta * capacity[nb] ? 0 : wickFilter;
            dep += q * catchOut;
          }
          if (ifs[e] > 0) inn += P[k][nb] * Math.min(1, ifs[e] / S[nb]) * (1 - catchF);
        }
        P2[k][i] = Math.max(0, pi - out + inn);
        DD[k][i] = dep;
      }
    }
    if (p + 1 < pt.iters) {
      for (let i = 0; i < n; i++) {
        S[i] = Math.max(0, S2[i]);
        for (let k = 0; k < K; k++) { P[k][i] = P2[k][i]; D[k][i] += DD[k][i]; }
      }
    }
  }
  const wetFlag = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (M[i] || S[i] > 0.02 * capacity[i]) wetFlag[i] = 1;
  const nearWet = (x, y) => {
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const gx = x + dx, gy = y + dy;
      if (gx >= 0 && gy >= 0 && gx < w && gy < h && wetFlag[gy * w + gx]) return true;
    }
    return false;
  };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    for (let k = 0; k < K; k++) { P[k][i] = P2[k][i]; D[k][i] += DD[k][i]; }
    let sv = Math.max(0, S2[i]);
    if (W[i] <= wetEps && sv > 0 && (M[i] || nearWet(x, y))) {
      let d = Math.min(sv, o.dt * paperDry);
      if (d > 0 && sv - d <= 0.02 * capacity[i]) d = sv;
      const f = d / sv; sv -= d;
      for (let k = 0; k < K; k++) { const qq = P[k][i] * f; P[k][i] -= qq; D[k][i] += qq; }
    }
    S[i] = sv;
    if (M[i] && sv < capSigma * capacity[i]) {
      for (let k = 0; k < K; k++) { D[k][i] += G[k][i]; G[k][i] = 0; }
      M[i] = 0;
    }
  }
}

test('CPU reference proves surfaceDry matches full dry step count and dried pigment within float32 rounding', () => {
  const pig = [
    { K: [0.6, 0.4, 0.1], S: [0.02, 0.02, 0.02], rho: 0.05, omega: 1, gamma: 0.2 },
    { K: [0.2, 0.5, 0.8], S: [0.02, 0.02, 0.02], rho: 0.04, omega: 1.5, gamma: 0.1 },
  ];
  const o = { ...DEFAULTS, mmPerCell: 0.25 };
  const cases = [
    ['flooded', () => {
      const s = createSheet(makePaper(40, 32, { seed: 7, mmPerCell: 0.25 }), pig);
      for (let y = 5; y < 27; y++) for (let x = 5; x < 35; x++) deposit(s, y * s.w + x, 0.35, [0.04, 0.02]);
      return s;
    }],
    ['brush-wash', () => {
      const s = createSheet(makePaper(64, 48, { seed: 11, mmPerCell: 0.25 }), pig);
      const b = createBrush({ radius: 10, bristles: 16, capacity: 60 });
      for (let r = 0; r < 2; r++) {
        dip(b, { water: 0.70, conc: [0.1, 0.05] });
        stroke(b, s, [{ x: 10, y: 16 + r * 14, p: 1 }, { x: 54, y: 18 + r * 14, p: 0.9 }], { o, between: () => step(s, o) });
      }
      return s;
    }],
    ['resist', () => {
      const s = createSheet(makePaper(40, 32, { seed: 7, mmPerCell: 0.25 }), pig);
      s.resist = new Uint8Array(s.n);
      for (let y = 10; y < 22; y++) for (let x = 14; x < 26; x++) s.resist[y * s.w + x] = 1;
      for (let y = 5; y < 27; y++) for (let x = 5; x < 35; x++) deposit(s, y * s.w + x, 0.30, [0.04, 0.02]);
      return s;
    }],
  ];
  for (const [label, make] of cases) {
    const ref = make(), testSheet = make();
    const refT = dry(ref, 30000, o, { level: 60, levelMax: 140, dt: 14, analyticTail: true });
    filmMixStill(testSheet);
    const plan = fastLevelPlan(o.dt, 60, 140);
    let t = 0, fast = false, warmup = null, chunkDt, surfaceDry = false, surfaceDrySteps = 0;
    for (; t < 30000; t++) {
      if (!fast && !warmup && t === 5) {
        let maxW = 0; for (let i = 0; i < testSheet.n; i++) maxW = Math.max(maxW, testSheet.W[i]);
        warmup = thinDryWarmup(maxW, o.levelFloor, o.dt, 60 - t, o.wetEps);
      }
      if (warmup?.steps === 0) { fast = true; chunkDt = warmup.tailChunkDt; }
      const onCheck = !warmup && t >= plan.levelStep && (t >= plan.levelMaxStep || (t - plan.levelStep) % plan.postCheckEvery === 0);
      if (!fast && onCheck) {
        let most = 0; const ht = testSheet.paper.surface || testSheet.paper.height;
        for (let y = 0; y < testSheet.h; y++) for (let x = 0; x < testSheet.w; x++) {
          const i = y * testSheet.w + x; if (!testSheet.M[i]) continue;
          if (x < testSheet.w - 1 && testSheet.M[i + 1]) most = Math.max(most, Math.abs(testSheet.W[i] + o.slope * ht[i] - testSheet.W[i + 1] - o.slope * ht[i + 1]));
          if (y < testSheet.h - 1 && testSheet.M[i + testSheet.w]) most = Math.max(most, Math.abs(testSheet.W[i] + o.slope * ht[i] - testSheet.W[i + testSheet.w] - o.slope * ht[i + testSheet.w]));
        }
        if (t >= plan.levelMaxStep || most < 0.02) { fast = true; chunkDt = DRY_TAIL_CHUNK_DT; }
      }
      if (quietDryTail(testSheet, o)) break;
      let maxW = 0, anyWet = false;
      for (let i = 0; i < testSheet.n; i++) {
        if (testSheet.W[i] > maxW) maxW = testSheet.W[i];
        if (testSheet.M[i] || testSheet.s[i] > 0.02 * testSheet.paper.capacity[i]) anyWet = true;
      }
      if (!anyWet) break;
      if (maxW === 0) surfaceDry = true;
      const dt = fast ? 14 : warmup ? warmup.dt : planStepAt(plan, t).dt;
      if (surfaceDry) {
        surfaceDrySteps++;
        const tc = timeChunks(dt, fast ? chunkDt : undefined);
        for (let c = 0; c < tc; c++) surfaceDrySubstepCpu(testSheet, { ...o, dt: dt / tc });
      } else if (!step(testSheet, { ...o, dt }, null, fast ? chunkDt : undefined)) break;
      if (warmup && !fast) warmup.steps--;
    }
    filmMixWake(testSheet);
    fix(testSheet);

    assert.equal(t, refT, `${label}: exact step count`);
    assert.ok(surfaceDrySteps > 0, `${label}: surfaceDry engaged (${surfaceDrySteps} steps)`);
    assert.deepEqual(testSheet.M, ref.M, `${label}: final M matches`);
    const a = thickness(ref), b = thickness(testSheet);
    let maxDiff = 0;
    for (let k = 0; k < ref.K; k++) for (let i = 0; i < ref.n; i++) maxDiff = Math.max(maxDiff, Math.abs(a[k][i] - b[k][i]));
    assert.ok(maxDiff < 5e-7, `${label}: max cellwise pigment diff ${maxDiff}`);
  }
});

test('a wet mark that comes back into view while only damp paper dries is cleared, and the sheet dries', { timeout: 60000 }, async t => {
  let device; try { const webgpu = await import('webgpu'); Object.assign(globalThis, webgpu.globals); device = (await openGpu(webgpu.create([]))).device; } catch (e) { if (process.env.GPU_REQUIRED === '1') throw e; return t.skip(`no GPU: ${e.message}`); }
  // damp paper in one tile, no film anywhere
  const w = 64, h = 48, O = { ...DEFAULTS, dt: 0.3, fixedBed: 1, mmPerCell: 0.25 }, paper = makePaper(w, h, { seed: 9, mmPerCell: 0.25 }), left = 24 * w + 36;
  const sheet = createSheet(paper, [{ K: [0.4625, 0.2934, 0.0496], S: [0.02, 0.02, 0.02], rho: 0.047, omega: 0.5, gamma: 0.85 }]);
  for (let y = 21; y < 27; y++) for (let x = 18; x < 26; x++) { const i = y * w + x; sheet.s[i] = 0.55 * paper.capacity[i]; sheet.ever[i] = 1; }
  sheet.wetDirty = 1;
  const g = await GpuSheet.create(device, sheet, O, { resident: true }), marks = async () => new Uint32Array(await g.readWords('M', w * h * 4)).reduce((a, v) => a + v, 0);
  g.dryBegin(400, O, { level: 0, levelMax: 20, dt: 14 }); await g.dryAdvance(30);
  assert.equal(g.dryS.dampOnly, true); assert.equal(g.dryS.done, false);
  // as the edge feed leaves a cell it wetted and dried again: marked, without water, in the tile beside it, which is off the
  // list until the longer steps of the end reach further through the pores
  device.queue.writeBuffer(g.b.M, 4 * left, new Uint32Array([1])); assert.equal(await marks(), 1);
  await g.dryAdvance(); await g.dryEnd();   // "Sheet is still wet after dry() limit" when damp-only was for good
  assert.equal(await marks(), 0, 'no wet mark is left');
});
