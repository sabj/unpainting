// Paint Lab's WebGPU paper and its live sheet (src/physics/gpu/live-sheet.mjs, the engine-core every demo paints on) against
// the CPU references: section strokes with clip and resist, fused small runs, edge-feed refresh, dry, and an interrupted step.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makePaper } from '../../demos/lab/media/paper.js';
import { makePaperGpu } from '../../demos/lab/media/gpu/paper-gpu.js';
import { openGpu } from '../../demos/lab/media/gpu/stepfull.js';
import { LiveSheet } from '../../demos/lab/media/gpu/live-sheet.js';
import { instrumentDispatches } from '../../demos/lab/media/gpu/dispatch-profile.js';
import { SURFACES, paperOptions } from '../../demos/lab/media/papers.js';
import { createSheet, deposit, dry, step, DEFAULTS } from '../../demos/lab/media/sheet.js';
import { BY_KEY } from '../../demos/lab/media/pigments.js';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const KEEP = [];
const worst = (a, b) => { let m = 0; for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i])); return m; };

async function getDevice() {
  try {
    const w = await import('webgpu');
    Object.assign(globalThis, w.globals);
    const gpu = w.create([]); KEEP.push(gpu);
    return (await openGpu(gpu, { hardware: true })).device;
  } catch (e) {
    if (process.env.GPU_REQUIRED === '1') throw e;
    return null;
  }
}
// The live sheet takes over the planes of the sheet it is made from; `out` (a sheet of the same size) gets them back.
const readInto = async (live, out) => { await live.idle(); await live.gpu.download(out); return out; };

test('demos/lab contains zero static Node-only imports (node:*, sharp, webgpu)', () => {
  const labDir = path.join(ROOT, 'demos', 'lab');
  const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => {
    if (e.name === 'examples' || e.name === 'fonts' || e.name === 'thumbnails') return [];
    const p = path.join(d, e.name);
    return e.isDirectory() ? walk(p) : p.endsWith('.js') ? [p] : [];
  });
  for (const file of walk(labDir)) {
    const code = fs.readFileSync(file, 'utf8');
    const rel = path.relative(ROOT, file);
    assert.ok(!/^\s*(?:import|export)\s[^'"]*from\s+'(?:node:|sharp|webgpu)/m.test(code), `${rel} has a static Node-only import`);
  }
});

test('Paint Lab browser makePaperGpu matches CPU makePaper across all surfaces (non-physical) and physical sheets', async t => {
  const device = await getDevice();
  if (!device) return t.skip('no WebGPU adapter');
  try {
    // 1. All 4 Paint Lab interactive surfaces (non-physical value-noise branch)
    const w = 96, h = 72, dpi = 160, seed = 7;
    for (const surface of Object.keys(SURFACES)) {
      const opts = paperOptions(surface, dpi, seed);
      const cpu = makePaper(w, h, opts);
      const got = await makePaperGpu(device, w, h, opts);
      for (const field of ['height', 'grainH', 'valley', 'capacity', 'proud', 'tooth', 'fdx', 'fdy', 'grain', 'hollow', 'throat']) {
        const a = cpu[field], b = got[field];
        assert.equal(b.length, a.length, `${surface}.${field} length`);
        let maxD = 0;
        for (let i = 0; i < a.length; i++) maxD = Math.max(maxD, Math.abs(a[i] - b[i]));
        const tol = field === 'throat' ? 5e-4 : 1e-4;
        assert.ok(maxD < tol, `${surface}.${field} max diff ${maxD} >= ${tol}`);
      }
      for (const scalar of ['toothLo', 'toothSpan', 'relief', 'subRelief', 'hollowUnit', 'fibreHalf']) {
        assert.ok(Math.abs(got[scalar] - cpu[scalar]) < 1e-4, `${surface}.${scalar}: gpu=${got[scalar]} cpu=${cpu[scalar]}`);
      }
    }

    // 2. Physical sheet (liveTape / mmPerCell branch)
    const pOpts = { mmPerCell: 0.25, seed: 9, scale: 1, toothScale: 0.2, fibres: 0.5, tooth: 0.5, proudBlur: 1, coldPress: { mmPerCell: 0.25 } };
    const pCpu = makePaper(w, h, pOpts);
    const pGpu = await makePaperGpu(device, w, h, pOpts);
    for (const field of ['height', 'grainH', 'valley', 'surface', 'capacity', 'proud', 'tooth', 'fdx', 'fdy', 'grain', 'hollow', 'throat']) {
      let maxD = 0;
      for (let i = 0; i < pCpu[field].length; i++) maxD = Math.max(maxD, Math.abs(pCpu[field][i] - pGpu[field][i]));
      const tol = field === 'throat' ? 5e-4 : 1e-4;
      assert.ok(maxD < tol, `physical.${field} max diff ${maxD} >= ${tol}`);
    }
  } finally {
    device.destroy();
  }
});


test('an interrupted step leaves paint untouched and resumes the same physical step', async t => {
  const device = await getDevice(); if (!device) return t.skip('no WebGPU adapter');
  const paper = makePaper(80, 72, { seed: 7, mmPerCell: .3 });
  const make = () => { const s = createSheet(paper, [BY_KEY.rose]); for (let y = 4; y < 68; y++) for (let x = 4; x < 76; x++) deposit(s, y * s.w + x, .3, [.07]); return s; };
  const o = { ...DEFAULTS, dt: .1, realtime: true }, before = make().W;
  const a = await LiveSheet.create(device, { sheet: make(), O: o }), b = await LiveSheet.create(device, { sheet: make(), O: o });
  try {
    const interrupted = new Error('pointerdown'); let slices = 0;
    // The third yield enters the first GPU box solve after discovery. Extra
    // convergence batches and their yield count depend on the wet shape.
    await assert.rejects(a.step(1, { yieldControl: async () => { if (++slices === 3) throw interrupted; } }), e => e === interrupted);
    assert.equal(slices, 3); assert.ok(a.gpu.edgeGeometryGpu);
    assert.equal(a.gpu.yieldControl, null); assert.equal(a.gpu.ef.stale, true);
    assert.deepEqual((await readInto(a, make())).W, before, 'a cancelled step submits nothing');
    await a.step(1); await b.step(1);
    const x = await readInto(a, make()), y = await readInto(b, make());
    for (const key of ['W', 's']) assert.ok(worst(x[key], y[key]) < 1e-6, key);
    for (const key of ['G', 'P', 'D']) assert.ok(worst(x[key][0], y[key][0]) < 1e-6, key);
  } finally { a.destroy(); b.destroy(); device.destroy(); }
});

test('a live sheet finds its wet cells and dries a wash to the CPU dry layer', async t => {
  const device = await getDevice(); if (!device) return t.skip('no WebGPU adapter');
  const pigments = [BY_KEY.rose, BY_KEY.ultramarine], w = 64, h = 48, mm = 0.25;
  const paper = await makePaperGpu(device, w, h, { mmPerCell: mm, seed: 7 });
  const make = () => { const s = createSheet(paper, pigments); for (let y = 10; y < 34; y++) for (let x = 10; x < 34; x++) deposit(s, y * w + x, 0.08, [0.35, 0]); return s; };
  const cpu = make(), live = await LiveSheet.create(device, { sheet: make(), O: { ...DEFAULTS, mmPerCell: mm } });
  try {
    const mask = await live.wetMask();
    assert.equal(mask[20 * w + 20], 1, 'the wet centre');
    assert.equal(mask[0], 0, 'a dry corner');
    await live.dry(20000, { dt: 2 });
    assert.ok(live.knownDry || live.wetTiles === 0, 'dry to zero wet tiles');
    dry(cpu, 20000, { ...DEFAULTS, mmPerCell: mm }, { dt: 2 });
    const { top } = await live.read(), ref = cpu.layers.at(-1);
    for (let k = 0; k < 2; k++) {
      let sum = 0, big = 0; for (let i = 0; i < top[k].length; i++) { sum += Math.abs(top[k][i] - ref[k][i]); big = Math.max(big, ref[k][i]); }
      t.diagnostic(`dried layer ${k}: max ${worst(top[k], ref[k])} of ${big}, mean ${sum / top[k].length}`);
      assert.ok(worst(top[k], ref[k]) < 0.05 * Math.max(big, 1e-3) && sum / top[k].length < 1e-3, `dried layer ${k}: max ${worst(top[k], ref[k])} of ${big}, mean ${sum / top[k].length}`);
    }
  } finally { live.destroy(); device.destroy(); }
});

test('section strokes on a live sheet match the CPU brush, with continuation, clip and resist, and no Dawn warnings', async t => {
  const device = await getDevice(); if (!device) return t.skip('no WebGPU adapter');
  const { createBrush, dip, stroke, thirsty } = await import('../../demos/lab/media/brush.js');
  const pigments = [BY_KEY.rose, BY_KEY.ultramarine, BY_KEY.sienna];
  const errors = []; device.addEventListener('uncapturederror', e => errors.push(e.error.message));
  device.pushErrorScope('validation');
  try {
    const paper = makePaper(64, 48, { mmPerCell: 0.25, seed: 19, tooth: 0.75, coldPress: { mmPerCell: 0.25 } });
    const make = () => {
      const sh = createSheet(paper, pigments);
      sh.clip = Uint8Array.from({ length: sh.n }, (_, i) => Number(i % sh.w > 5 && i % sh.w < 60));
      sh.resist = Uint8Array.from({ length: sh.n }, (_, i) => Number(i % sh.w > 28 && i % sh.w < 32));
      for (let y = 10; y < 36; y++) for (let x = 8; x < 56; x++) { const i = y * sh.w + x; sh.W[i] = 0.1; sh.s[i] = 0.02; sh.M[i] = sh.ever[i] = 1; sh.G[1][i] = 0.03; }
      return sh;
    };
    for (const flat of [false, true]) {
      const a = make(), b = make(), live = await LiveSheet.create(device, { sheet: b, O: { ...DEFAULTS, edgeEvap: 0 } });
      try {
        live.setResist(b.resist);
        const brushes = [0, 1].map(() => {
          const br = createBrush({ model: 'section', flat, radius: 5, bristles: 18, seed: 23, capacity: 30, belly: 4, feed: 0.2, give: 0.8, free: 0.4, wetness: 0.9, wetMix: 0.5 });
          dip(br, { water: 0.8, conc: [0.25, 0.1, 0] }); return br;
        });
        for (const [path, options] of [
          [[{ x: 10, y: 18, p: 0.8 }, { x: 34, y: 24, p: 0.95 }], { lift: false }],
          [[{ x: 34, y: 24, p: 0.95 }, { x: 54, y: 34, p: 0.4 }], { lift: true }],
        ]) { stroke(brushes[0], a, path, options); await live.stroke(brushes[1], path, options); }
        for (const br of brushes) thirsty(br, { water: 0.1 });
        const liftPath = [{ x: 16, y: 34, p: 0.8 }, { x: 50, y: 18, p: 0.8 }];
        stroke(brushes[0], a, liftPath); await live.stroke(brushes[1], liftPath);
        assert.ok(live.gpu.sectionBrush.smallDispatches >= 3);
        const got = await readInto(live, make());
        for (const [name, x, y] of [['W', a.W, got.W], ['s', a.s, got.s], ['M', a.M, got.M], ['ever', a.ever, got.ever],
          ...a.G.map((x, k) => [`G${k}`, x, got.G[k]]), ...a.D.map((x, k) => [`D${k}`, x, got.D[k]])]) {
          let max = 0, sum = 0;
          for (let i = 0; i < x.length; i++) { const diff = Math.abs(x[i] - y[i]); max = Math.max(max, diff); sum += diff; }
          assert.ok(max < 2e-3 && sum / x.length < 5e-5, `${flat ? 'flat' : 'round'}.${name}: max=${max}, mean=${sum / x.length}`);
        }
        for (let j = 0; j < brushes[0].hairs.length; j++) {
          assert.ok(Math.abs(brushes[0].hairs[j].water - brushes[1].hairs[j].water) < 1e-3);
          for (let k = 0; k < pigments.length; k++) assert.ok(Math.abs(brushes[0].hairs[j].pig[k] - brushes[1].hairs[j].pig[k]) < 1e-3);
        }
      } finally { live.destroy(); }
    }
    assert.equal(await device.popErrorScope(), null);
    assert.deepEqual(errors, []);
  } finally { device.destroy(); }
});

test('fused small runs match parallel GPU exchange across radius changes, NONE/OFFSHEET and signed zero', async t => {
  const { SMALL_CELLS, SMALL_LANES } = await import('../../demos/lab/media/gpu/section-brush-wgsl.js');
  const device = await getDevice(); if (!device) return t.skip('no WebGPU adapter');
  const { createBrush, dip } = await import('../../demos/lab/media/brush.js');
  const pigments = [BY_KEY.rose, BY_KEY.ultramarine, BY_KEY.sienna];
  const paper = makePaper(120, 80, { mmPerCell: 0.25, seed: 19 }), O = { ...DEFAULTS, edgeEvap: 0 };
  const validation = [];
  device.addEventListener('uncapturederror', e => validation.push(e.error.message));
  let la, lb;
  try {
    la = await LiveSheet.create(device, { sheet: createSheet(paper, pigments), O });
    let plan, info, fusedBrush;
    const run = la.gpu.runSectionStroke.bind(la.gpu);
    la.gpu.runSectionStroke = (data, meta) => {
      plan = data.slice(); info = meta;
      return run(data, meta).then(out => { fusedBrush = out; return out; });
    };
    const br = createBrush({ model: 'section', radius: 5, bristles: 24, capacity: 20, seed: 37 });
    dip(br, { water: 0.8, conc: [0.3, 0.1, -0] });
    for (const hr of br.hairs) hr.pig[2] = -0; br.resP[2] = -0;
    await la.stroke(br, [
      { x: -35, y: 30, r: 3, p: 0.8 }, { x: 25, y: 30, r: 3, p: 0.8 },
      { x: 38, y: 35, r: 30, p: 0.9 }, { x: 60, y: 35, r: 30, p: 0.9 },
      { x: 75, y: 40, r: 3, p: 0.8 }, { x: 85, y: 40, r: 3, p: 0 },
      { x: 100, y: 40, r: 3, p: 0.8 },
    ]);
    const a = await readInto(la, createSheet(paper, pigments));
    assert.ok(la.gpu.sectionBrush.smallDispatches > 0 && la.gpu.sectionBrush.largeSteps > 0);
    lb = await LiveSheet.create(device, { sheet: createSheet(paper, pigments), O }); await lb.gpu.ensureReady();
    const runB = lb.gpu.runSectionStroke.bind(lb.gpu);
    // Build the driver without painting, then encode each step through the four-stage path.
    await runB(plan, { ...info, nSteps: 0 });
    const driver = lb.gpu.sectionBrush;
    driver.encodeRuns = function* (getPass, U, nSteps, sp, s0, pipes) {
      for (let s = 0; s < nSteps; s++) {
        const pass = getPass(), cells = this.cells(U, s0 + s * sp);
        pass.setBindGroup(0, this.bgEval);
        // commit preps the next large step; small steps intentionally initialize locally.
        if (s === 0 || (U[0] <= SMALL_LANES && cells <= SMALL_CELLS)) { pass.setPipeline(pipes.pInit); pass.dispatchWorkgroups(1); }
        if (cells) {
          const count = Math.min(128, Math.ceil(cells / 256));
          pass.setPipeline(pipes.pEval); pass.dispatchWorkgroups(count);
          pass.setPipeline(pipes.pScale); pass.dispatchWorkgroups(1);
          pass.setBindGroup(0, this.bgApply); pass.setPipeline(pipes.pApply); pass.dispatchWorkgroups(count);
          pass.setBindGroup(0, this.bgEval);
        }
        pass.setPipeline(pipes.pCommit); pass.dispatchWorkgroups(1);
        yield { s, flows: 0 };
      }
    };
    const parallelBrush = await runB(plan, info);
    const b = await readInto(lb, createSheet(paper, pigments));
    for (const [x, y] of [[a.W, b.W], [a.s, b.s], [a.M, b.M], [a.ever, b.ever],
      ...a.G.map((x, k) => [x, b.G[k]]), ...a.D.map((x, k) => [x, b.D[k]])]) {
      let max = 0; for (let i = 0; i < x.length; i++) max = Math.max(max, Math.abs(x[i] - y[i]));
      assert.ok(max < 5e-5, `fused vs parallel sheet max=${max}`);
    }
    // Header bit fields may encode NaNs; compare only numerical hair/belly state.
    for (let j = 0; j <= br.hairs.length; j++) for (const word of [0, 3, 4, 5, 6]) {
      const at = 64 + j * 7 + word;
      assert.ok(Math.abs(fusedBrush[at] - parallelBrush[at]) < 5e-5, `brush state at ${at}`);
    }
    assert.deepEqual(validation, []);
  } finally { la?.destroy(); lb?.destroy(); device.destroy(); }
});

test('a live sheet\'s efRefresh uses browser GPU distance and pressure on a 40 mm wash with CPU parity', async t => {
  const device = await getDevice(); if (!device) return t.skip('no WebGPU adapter');
  const errors = []; device.addEventListener('uncapturederror', e => errors.push(e.error.message));
  device.pushErrorScope('validation');
  let live;
  try {
    const pigments = [BY_KEY.ultramarine], mm = .25;
    const paper = makePaper(160, 160, { mmPerCell: mm, seed: 9, cockle: { rmsMm: 0 } });
    const make = () => {
      const s = createSheet(paper, pigments);
      for (let y = 5; y < 155; y++) for (let x = 5; x < 155; x++) {
        if (x > 60 && x < 85 && y > 45 && y < 95 || x < 20 && y % 23 < 7) continue;
        deposit(s, y * s.w + x, .12, [.054]);
      }
      return s;
    };
    const cpu = make(), o = { ...DEFAULTS, mmPerCell: mm, edgeEvap: .004, dt: .1, slide: 0 };
    live = await LiveSheet.create(device, { sheet: make(), O: o }); const g = live.gpu;
    const profile = instrumentDispatches(device), mapBytes = [];
    const create = device.createBuffer.bind(device);
    device.createBuffer = desc => {
      const buffer = create(desc), map = buffer.mapAsync.bind(buffer);
      buffer.mapAsync = (mode, offset=0, size) => { if (profile.op === 'lab-resident-edge-refresh') mapBytes.push(size ?? buffer.size - offset); return map(mode,offset,size); };
      return buffer;
    };
    profile.op = 'lab-resident-edge-refresh';
    assert.equal(await g.efRefresh(), true, 'real edge geometry discovered on the first sheet refresh');
    const readbacks = profile.readbacks[profile.op];
    assert.ok(readbacks?.n === mapBytes.length && readbacks.n > 0, 'observe actual compact control maps');
    assert.ok(mapBytes.every(size => size < Math.ceil(g.n / 8) * 4), `a whole packed EFP or physical plane was mapped: ${mapBytes}`);
    assert.ok(g.ef.refreshProfile.pressure.gpu.calls > 0, 'GPU pressure kernels actually ran');
    profile.op = 'lab-physical-parity-test';
    await live.step(2); const actual = await readInto(live, make());
    step(cpu, o); step(cpu, o);
    assert.ok(g.gpuDistanceBoxes > 0);
    assert.equal(g.ef.pressureSolve.backend, 'gpu', JSON.stringify(g.ef.pressureSolve));
    assert.equal(g.ef.pressureSolve.fallback, false);
    for (const [name, a, b] of [['W', cpu.W, actual.W], ['s', cpu.s, actual.s],
      ['G', cpu.G[0], actual.G[0]], ['P', cpu.P[0], actual.P[0]], ['D', cpu.D[0], actual.D[0]]]) {
      let error = 0; for (let i = 0; i < a.length; i++) error = Math.max(error, Math.abs(a[i] - b[i]));
      assert.ok(error < 1e-4, `${name}: ${error}`);
    }
    // Same footprint reuses the device-resident geometry. Destroy really releases
    // that solver, rather than inspecting the obsolete separate solver properties.
    const geometry = g.edgeGeometryGpu, cached = [...g.ef.boxGeo.values()], solves = g.ef.refreshProfile.solves;
    assert.ok(cached.some(Boolean));
    g.ef.stale = true; await g.efRefresh();
    assert.equal(g.edgeGeometryGpu, geometry); assert.deepEqual([...g.ef.boxGeo.values()], cached);
    assert.equal(g.ef.refreshProfile.solves, solves);
    await device.queue.onSubmittedWorkDone(); live.destroy(); live = null; assert.equal(g.edgeGeometryGpu, null);
    assert.equal(g.ef.boxGeo.size, 0);
    t.diagnostic(`edge refresh: ${readbacks.n} compact maps / ${readbacks.bytes} B; largest ${Math.max(...mapBytes)} B`);
    assert.equal(await device.popErrorScope(), null); assert.deepEqual(errors, []);
    t.diagnostic(JSON.stringify(g.ef.pressureSolve));
  } finally { live?.destroy(); device.destroy(); }
});
