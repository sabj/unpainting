import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makePaper } from '../paper.mjs';
import { createSheet, deposit, step, dry, coherent, layersChanged, DEFAULTS, totals, setThreads } from '../sheet.mjs';
import { attachGpu } from './link.mjs';
import { GpuSheet, openGpu } from './stepfull.mjs';
import { createBrush, dip, thirsty, stroke } from '../brush.mjs';
import { liftStroke } from '../lift.mjs';
import { glossyHead } from '../glossy-head.mjs';
import { prepareWetBed } from '../../painter/wet-steps.mjs';
import { layIntoWetBed } from '../../painter/wet-steps.mjs';
import { measurePaper } from '../../planner/washes/wetdry.mjs';

const pig = { K: [0.4625, 0.2934, 0.0496], S: [0.02, 0.02, 0.02], rho: 0.047, omega: 0.5, gamma: 0.85, floc: 0.3 };

function makeGlossyPool(w = 64, h = 64, mm = 0.2, depth = 0.28, fillPores = true, withPigment = true) {
  const paper = makePaper(w, h, { seed: 7, mmPerCell: mm });
  const sheet = createSheet(paper, [pig]);
  for (let y = 6; y < h - 6; y++) for (let x = 6; x < w - 6; x++) {
    const i = y * w + x;
    if (fillPores) sheet.s[i] = paper.capacity[i];
    const r = Math.hypot(x - w / 2, y - h / 2);
    deposit(sheet, i, depth, withPigment ? [r < 4 ? 0.12 : 0] : [0]);
  }
  return sheet;
}

test('glossy wet-in-wet pool blooms softly, conserves mass, and matches CPU/GPU/parallel', async t => {
  const cpu = makeGlossyPool(64, 64, 0.2, 0.28, true);
  const noGlossy = makeGlossyPool(64, 64, 0.2, 0.28, true);
  const before = totals(cpu).pig[0];
  // the glossy pass alone: the stir fresh paint sets in the film (film-mix.mjs, its own parity test) also blooms this pool
  const o = { ...DEFAULTS, dt: 1, filmMix: 0 };
  const oOff = { ...o, glossyDiffuse: 0 };
  for (let k = 0; k < 25; k++) {
    step(cpu, o);
    step(noGlossy, oOff);
  }
  const afterCpu = totals(cpu).pig[0];
  assert.ok(Math.abs(afterCpu - before) / before < 1e-4, `CPU mass conservation: ${before} -> ${afterCpu}`);

  // Check spread well beyond original r=4 drop (2.0-4.4 mm out): glossy diffusion must feather far wider than base filmDiffuse
  const ringMass = s => {
    let m = 0;
    for (let y = 6; y < 58; y++) for (let x = 6; x < 58; x++) {
      const r = Math.hypot(x - 32, y - 32);
      if (r >= 10 && r <= 22) m += s.G[0][y * 64 + x] + s.D[0][y * 64 + x];
    }
    return m;
  };
  const bloomOn = ringMass(cpu), bloomOff = ringMass(noGlossy);
  assert.ok(bloomOn > 5 * bloomOff, `glossy pool must bloom strongly (${bloomOn.toFixed(4)} vs ${bloomOff.toFixed(4)})`);

  // Parallel CPU threads parity
  const par = makeGlossyPool(64, 64, 0.2, 0.28, true);
  await setThreads(2);
  t.after(() => setThreads(1));
  for (let k = 0; k < 25; k++) step(par, o);
  let maxParDiff = 0;
  for (let i = 0; i < cpu.n; i++) {
    maxParDiff = Math.max(maxParDiff, Math.abs((cpu.G[0][i] + cpu.D[0][i]) - (par.G[0][i] + par.D[0][i])));
  }
  assert.ok(maxParDiff < 1e-6, `CPU serial vs parallel glossy parity maxDiff=${maxParDiff}`);

  // GPU parity when WebGPU is available (fails loudly when GPU_REQUIRED=1)
  const gpu = makeGlossyPool(64, 64, 0.2, 0.28, true);
  const info = attachGpu(gpu, DEFAULTS, { mode: process.env.GPU_REQUIRED === '1' ? 'on' : 'auto', log: () => {} });
  if (info?.backend === 'gpu' && gpu._gpu) {
    t.after(() => gpu._gpu?.close());
    for (let k = 0; k < 25; k++) step(gpu, o);
    gpu._gpu.syncAll(gpu);
    const afterGpu = totals(gpu).pig[0];
    assert.ok(Math.abs(afterGpu - before) / before < 1e-4, `GPU mass conservation: ${before} -> ${afterGpu}`);
    let maxDiff = 0;
    for (let i = 0; i < cpu.n; i++) {
      const a = cpu.G[0][i] + cpu.D[0][i] + cpu.P[0][i];
      const b = gpu.G[0][i] + gpu.D[0][i] + gpu.P[0][i];
      maxDiff = Math.max(maxDiff, Math.abs(a - b));
    }
    assert.ok(maxDiff < 5e-4, `CPU/GPU glossy parity maxDiff=${maxDiff}`);
  }
});

test('absorbing wash on dry paper (pores unfilled) stays bit-identical to glossyDiffuse=0 on CPU and GPU', t => {
  const a = makeGlossyPool(48, 48, 0.2, 0.22, false);
  const b = makeGlossyPool(48, 48, 0.2, 0.22, false);
  const oOn = { ...DEFAULTS, dt: 1 };
  const oOff = { ...oOn, glossyDiffuse: 0 };
  for (let k = 0; k < 10; k++) { step(a, oOn); step(b, oOff); }
  assert.deepEqual(a.G[0], b.G[0], 'dry-pore wash must be bit-identical with glossyDiffuse on vs off');
  assert.deepEqual(a.D[0], b.D[0], 'dry-pore deposit must be bit-identical');

  const gpu = makeGlossyPool(48, 48, 0.2, 0.22, false);
  const info = attachGpu(gpu, DEFAULTS, { mode: process.env.GPU_REQUIRED === '1' ? 'on' : 'auto', log: () => {} });
  if (info?.backend === 'gpu' && gpu._gpu) {
    t.after(() => gpu._gpu?.close());
    for (let k = 0; k < 10; k++) step(gpu, oOn);
    gpu._gpu.syncAll(gpu);
    let maxDiff = 0;
    for (let i = 0; i < a.n; i++) maxDiff = Math.max(maxDiff, Math.abs((a.G[0][i] + a.D[0][i]) - (gpu.G[0][i] + gpu.D[0][i])));
    assert.ok(maxDiff < 5e-4, `GPU dry-pore parity maxDiff=${maxDiff}`);
  }
});

test('ordinary paper:"wet" bed + 0.88 wash + layIntoWetBed + double 0.88 charges has 0 glossy cells and stays bit-identical to glossyDiffuse=0', () => {
  const mm = 0.25, w = 120, h = 90;
  const paper = makePaper(w, h, { relief: 'cold', mmPerCell: mm, seed: 7, coldPress: { mmPerCell: mm } });
  const settings = { model: 'section', flat: true, radius: 20, capacity: 110, belly: 14, feed: 0.45, give: 0.9, free: 0.4, film: 0.25, splay: 0.03, stiffness: 8, wetMix: 0.35, bridge: 0.75, bridgeSoft: 2.5 };
  const pts = [{ x: 16, y: 45, p: 0.9 }, { x: 104, y: 45, p: 0.9 }];
  const chargePts = [{ x: 30, y: 45, p: 0.9 }, { x: 90, y: 45, p: 0.9 }];
  const cells = [];
  for (let y = 28; y < 62; y++) for (let x = 20; x < 100; x++) cells.push(y * w + x);

  const run = glossyDiffuse => {
    const s = createSheet(paper, [pig]);
    const O = { ...DEFAULTS, glossyDiffuse };
    const obs = () => measurePaper(s, cells);
    let maxHead = -Infinity, glossyCells = 0;
    const scan = () => {
      for (let i = 0; i < s.n; i++) {
        const hv = glossyHead(s.W[i], s.s[i], paper.capacity[i]);
        if (hv > maxHead) maxHead = hv;
        if (hv > O.glossyFloor) glossyCells++;
      }
    };
    prepareWetBed({ settings, bristles: 40, seed: 1, pigments: 1, target: s, points: pts, prepOpts: { upright: 'sweep' }, observe: obs, gate: obs, advance: () => { step(s, { ...O, dt: 1 }); scan(); }, createBrush, dip, thirsty, stroke, glossy: false });
    scan();
    const b = createBrush({ ...settings, bristles: 40, seed: 2 });
    dip(b, { water: 0.88, conc: [2.0] }); stroke(b, s, pts, { upright: 'sweep' });
    scan();
    layIntoWetBed({ paper: obs(), observe: obs, step: o => { step(s, { ...o, glossyDiffuse }); scan(); }, O, glossy: false });
    for (let c = 0; c < 2; c++) {
      dip(b, { water: 0.88, conc: [3.0] }); stroke(b, s, chargePts, { upright: 'sweep' });
      scan();
      for (let t = 0; t < 15; t++) { step(s, O); scan(); }
    }
    return { s, maxHead, glossyCells };
  };

  const on = run(DEFAULTS.glossyDiffuse), off = run(0);
  assert.equal(on.glossyCells, 0, `ordinary paper:"wet" + charges must cross glossyFloor 0 times (got ${on.glossyCells}, maxHead=${on.maxHead.toFixed(4)})`);
  assert.deepEqual(on.s.G[0], off.s.G[0], 'ordinary wet-bed + double charge G must be bit-identical');
  assert.deepEqual(on.s.D[0], off.s.D[0], 'ordinary wet-bed + double charge D must be bit-identical');
});

test('uploadTop and worker topUp never pass a SharedArrayBuffer-backed view to queue.writeBuffer', () => {
  const sab = new SharedArrayBuffer(16);
  const view = new Float32Array(sab);
  view.set([0.25, 0.5, 0.75, 1.0]);
  const calls = [];
  const gpu = {
    resident: false,
    b: { TOP: {} },
    flushStrokes() { calls.push('flush'); },
    setOptions() { calls.push('opts'); },
    device: {
      queue: {
        writeBuffer(_buf, _off, data) {
          calls.push('write');
          assert.ok(!(data.buffer instanceof SharedArrayBuffer), 'queue.writeBuffer must receive a non-shared ArrayBuffer view');
          assert.deepEqual(Array.from(data), [0.25, 0.5, 0.75, 1.0]);
        },
      },
    },
  };
  GpuSheet.prototype.uploadTop.call(gpu, view);
  assert.deepEqual(calls, ['flush', 'write', 'opts']);

  // what the host leaves in shared memory is copied before the engine writes it to the GPU
  assert.match(readFileSync(new URL('./node-host.mjs', import.meta.url), 'utf8'), /m\.op === 'topUp'\) m\.planes = layer\.slice\(\)/);

  const sectionWgsl = readFileSync(new URL('./section-brush-wgsl.mjs', import.meta.url), 'utf8');
  const markWetBody = sectionWgsl.match(/fn markWet\(t: u32\) \{[\s\S]*?\n\}/)?.[0] ?? '';
  assert.ok(markWetBody.includes('atomicExchange(&FLAGS2[t], 1u) == 0u && u.p3 != 0u'), 'section-brush markWet must set FLAGS2[t]=1u even when u.p3 == 0u (non-resident GPU)');
  assert.ok(!markWetBody.includes('u.p3 != 0u && atomicLoad(&FLAGS2[t])'), 'section-brush markWet must not gate FLAGS2[t] behind u.p3 != 0u');
});

test('non-resident SectionBrushGpu marks wet tiles so subsequent step() and dry() actually soak and fix W/G into Layer 0', { timeout: 120000 }, t => {
  const O = { ...DEFAULTS, fixedBed: 1, granFill: 0, slideCap: 1 };
  const savedRes = process.env.GPU_RESIDENT;
  process.env.GPU_RESIDENT = '0';
  try {
    const run = mode => {
      const paper = makePaper(64, 48, { relief: 'cold', seed: 19, mmPerCell: 0.2, coldPress: { mmPerCell: 0.2 } });
      const sheet = createSheet(paper, [pig]);
      if (mode !== 'off') {
        const info = attachGpu(sheet, O, { mode, log: () => {} });
        if (info.backend !== 'gpu') return { skipped: info.reason };
        assert.equal(sheet._gpu.resident, false, 'must exercise non-resident u.p3 == 0u path');
      }
      try {
        const b = createBrush({ model: 'section', flat: true, radius: 16, bristles: 32, capacity: 110, belly: 14, feed: 0.45, give: 0.9, free: 0.4, film: 0.25, splay: 0.03, stiffness: 8, wetMix: 0.4, bridge: 0.75, bridgeSoft: 2.5, depositDepth: 0.30, seed: 5 });
        dip(b, { water: 0.96, conc: [3.0] });
        stroke(b, sheet, [{ x: 6, y: 24, p: 0.95 }, { x: 58, y: 24, p: 0.95 }], { upright: 'sweep', speed: 90 });
        for (let q = 0; q < 6; q++) step(sheet, { ...O, dt: 5 });
        coherent(sheet);
        const sSoaked = sheet.s.reduce((a, v) => a + v, 0) / sheet.n;
        const mBefore = totals(sheet).pig[0] / sheet.n;
        dry(sheet, 200000, O, { levelMax: 150, dt: 14, analyticTail: true });
        coherent(sheet);
        const wAfter = sheet.W.reduce((a, v) => a + v, 0) / sheet.n;
        const gAfter = sheet.G[0].reduce((a, v) => a + v, 0) / sheet.n;
        const l0 = sheet.layers[0]?.[0].reduce((a, v) => a + v, 0) / sheet.n || 0;
        return { sSoaked, mBefore, wAfter, gAfter, l0, layers: sheet.layers.length };
      } finally {
        sheet._gpu?.close();
      }
    };
    const gpuRes = run(process.env.GPU_REQUIRED === '1' ? 'on' : 'auto');
    if (gpuRes.skipped) { t.skip(`no GPU: ${gpuRes.skipped}`); return; }
    const cpuRes = run('off');
    assert.equal(gpuRes.layers, 1);
    assert.ok(cpuRes.sSoaked > 0.02 && Math.abs(gpuRes.sSoaked - cpuRes.sSoaked) / cpuRes.sSoaked < 0.01, `step() must soak pores after sectionStrokeGpu (gpu=${gpuRes.sSoaked}, cpu=${cpuRes.sSoaked})`);
    assert.equal(gpuRes.wAfter, 0, `dry() must drain W to 0 (got ${gpuRes.wAfter})`);
    assert.ok(gpuRes.gAfter < 1e-3 && Math.abs(gpuRes.gAfter - cpuRes.gAfter) < 1e-4, `dry() must drain G and match CPU residual (gpu=${gpuRes.gAfter}, cpu=${cpuRes.gAfter})`);
    assert.ok(Math.abs(gpuRes.l0 - cpuRes.l0) / cpuRes.l0 < 0.03, `Layer 0 mass must match CPU (gpu=${gpuRes.l0}, cpu=${cpuRes.l0})`);
  } finally {
    if (savedRes === undefined) delete process.env.GPU_RESIDENT; else process.env.GPU_RESIDENT = savedRes;
  }
});

test('topUp introducing a new pigment survives a queued dry under GPU_RESIDENT=1 GPU_ASYNC_DRY=1', { timeout: 120000 }, t => {
  const warmPig = { K: [0.04, 0.32, 0.85], S: [0.02, 0.02, 0.02], rho: 0.02, omega: 20, gamma: 0.1, floc: 0.1 };
  const stormPig = pig;
  const O = { ...DEFAULTS, fixedBed: 1, granFill: 0, slideCap: 1 };
  const saved = { GPU_RESIDENT: process.env.GPU_RESIDENT, GPU_ASYNC_DRY: process.env.GPU_ASYNC_DRY };
  process.env.GPU_RESIDENT = '1';
  process.env.GPU_ASYNC_DRY = '1';
  try {
    const run = mode => {
      const paper = makePaper(48, 48, { seed: 23, mmPerCell: 0.25 });
      const sheet = createSheet(paper, [warmPig, stormPig]);
      if (mode !== 'off') {
        const info = attachGpu(sheet, O, { mode, log: () => {} });
        if (info.backend !== 'gpu') return { skipped: info.reason };
        assert.equal(sheet._gpu.resident, true, 'must run under GPU_RESIDENT=1');
      }
      try {
        // Stage 1: deposit ONLY pigment 0, dry into Layer 0 (gpu.topMask = 0b01)
        for (let y = 8; y < 40; y++) for (let x = 8; x < 40; x++) deposit(sheet, y * 48 + x, 0.14, [0.25, 0]);
        sheet._gpu?.cpuWroteAll();
        dry(sheet, 200000, O, { levelMax: 120, dt: 14, analyticTail: true });
        coherent(sheet);

        // CPU replacement introduces pigment 1 into the top dried layer (triggers topUp with mask 0b11)
        const added = new Float32Array(sheet.n);
        for (let y = 12; y < 36; y++) for (let x = 12; x < 36; x++) added[y * 48 + x] = 0.35;
        sheet.layers[0][1] = added;
        layersChanged(sheet, [sheet.layers[0]]);
        sheet._gpu?.cpuWroteAll();

        // Stage 2: deposit pigment 1, run queued dry (dryQueued) so Layer 0 is archived using gpu.topMask
        for (let y = 14; y < 34; y++) for (let x = 14; x < 34; x++) deposit(sheet, y * 48 + x, 0.14, [0, 0.4]);
        sheet._gpu?.cpuWroteAll();
        dry(sheet, 200000, O, { levelMax: 120, dt: 14, analyticTail: true });
        if (sheet._gpu) assert.ok(sheet._gpu.stats.queuedDrys >= 1, 'must exercise queued dry path under GPU_ASYNC_DRY=1');
        coherent(sheet);
        sheet._gpu?.syncLower?.(sheet, Infinity);

        const sum = pl => pl.reduce((a, b) => a + b, 0) / sheet.n;
        return { l0p0: sum(sheet.layers[0][0]), l0p1: sum(sheet.layers[0][1]), l1p1: sum(sheet.layers[1][1]), count: sheet.layers.length };
      } finally {
        sheet._gpu?.close();
      }
    };

    const gpuRes = run(process.env.GPU_REQUIRED === '1' ? 'on' : 'auto');
    if (gpuRes.skipped) { t.skip(`no GPU: ${gpuRes.skipped}`); return; }
    const cpuRes = run('off');
    assert.equal(gpuRes.count, 2);
    assert.ok(gpuRes.l0p1 > 0.05, `newly introduced Layer 0 pigment 1 must survive queued dry archive (got ${gpuRes.l0p1})`);
    assert.ok(Math.abs(gpuRes.l0p0 - cpuRes.l0p0) / cpuRes.l0p0 < 0.02, `Layer 0 pig 0 mismatch: gpu=${gpuRes.l0p0} cpu=${cpuRes.l0p0}`);
    assert.ok(Math.abs(gpuRes.l0p1 - cpuRes.l0p1) / cpuRes.l0p1 < 0.02, `Layer 0 pig 1 mismatch: gpu=${gpuRes.l0p1} cpu=${cpuRes.l0p1}`);
    assert.ok(Math.abs(gpuRes.l1p1 - cpuRes.l1p1) / cpuRes.l1p1 < 0.03, `Layer 1 pig 1 mismatch: gpu=${gpuRes.l1p1} cpu=${cpuRes.l1p1}`);
  } finally {
    if (saved.GPU_RESIDENT === undefined) delete process.env.GPU_RESIDENT; else process.env.GPU_RESIDENT = saved.GPU_RESIDENT;
    if (saved.GPU_ASYNC_DRY === undefined) delete process.env.GPU_ASYNC_DRY; else process.env.GPU_ASYNC_DRY = saved.GPU_ASYNC_DRY;
  }
});

test('2-stage glossy under-glaze + storm + liftStroke + dry preserves Layer 0 and Layer 1 on GPU vs CPU', { timeout: 120000 }, t => {
  const warmPig = { K: [0.04, 0.32, 0.85], S: [0.02, 0.02, 0.02], rho: 0.02, omega: 20, gamma: 0.1, floc: 0.1 };
  const stormPig = pig;
  const O = { ...DEFAULTS, fixedBed: 1, granFill: 0, slideCap: 1 };
  const run = mode => {
    const paper = makePaper(80, 60, { relief: 'cold', cockle: { rmsMm: 0.015 }, seed: 44, mmPerCell: 0.2, coldPress: { mmPerCell: 0.2 } });
    const sheet = createSheet(paper, [warmPig, stormPig]);
    let info = { backend: 'cpu' };
    if (mode !== 'off') {
      info = attachGpu(sheet, O, { mode, log: () => {} });
      if (info.backend !== 'gpu') return { skipped: info.reason };
    }
    const mkB = (wMm, flat, seed, dep = 0) => {
      const r = (wMm / 2) / 0.2;
      return createBrush({ model: 'section', flat, radius: r, bristles: Math.max(14, Math.ceil(r * 2)), capacity: 110, belly: 14, feed: 0.45, give: 0.9, free: 0.4, film: 0.25, splay: 0.03, stiffness: 8, wetMix: 0.45, bridge: 0.75, bridgeSoft: 2.5, depositDepth: dep, seed });
    };
    const fillGlossy = () => {
      const b = mkB(16, true, 1, 0.34);
      dip(b, { water: 0.98, conc: [0, 0] });
      stroke(b, sheet, [{ x: -4, y: 30, p: 0.95 }, { x: 84, y: 30, p: 0.95 }], { upright: 'sweep', speed: 95 });
      for (let q = 0; q < 8; q++) step(sheet, { ...O, dt: 5 });
      dip(b, { water: 0.98, conc: [0, 0] });
      stroke(b, sheet, [{ x: 84, y: 30, p: 0.95 }, { x: -4, y: 30, p: 0.95 }], { upright: 'sweep', speed: 95 });
    };
    try {
      // Stage 1: warm staining under-glaze dried into Layer 0
      fillGlossy();
      const wb = mkB(16, true, 2);
      dip(wb, { water: 0.94, conc: [2.8, 0] });
      stroke(wb, sheet, [{ x: -4, y: 30, p: 0.94 }, { x: 84, y: 30, p: 0.94 }], { upright: 'sweep', speed: 90 });
      dry(sheet, 200000, O, { levelMax: 200, dt: 14, analyticTail: true });

      // Stage 2: glossy rewet + storm wash + 2 liftStroke passes (triggers coherent + layersChanged + fullUp + topUp) + dry
      fillGlossy();
      const sb = mkB(16, true, 3);
      dip(sb, { water: 0.94, conc: [0, 4.2] });
      stroke(sb, sheet, [{ x: -4, y: 30, p: 0.94 }, { x: 84, y: 30, p: 0.94 }], { upright: 'sweep', speed: 90 });
      for (let q = 0; q < 10; q++) step(sheet, { ...O, dt: 1 });

      const lb = mkB(8, false, 4);
      liftStroke(sheet, lb, [{ x: 20, y: 28, p: 0.9 }, { x: 60, y: 28, p: 0.9 }], { strength: 0.9, feather: 0.5 });
      liftStroke(sheet, lb, [{ x: 20, y: 34, p: 0.9 }, { x: 60, y: 34, p: 0.9 }], { strength: 0.9, feather: 0.5 });
      for (let q = 0; q < 10; q++) step(sheet, { ...O, dt: 1 });
      dry(sheet, 200000, O, { levelMax: 200, dt: 14, analyticTail: true });
      coherent(sheet);
      sheet._gpu?.syncLower?.(sheet, Infinity);

      const sumLayer = L => L.map(pl => pl.reduce((a, b) => a + b, 0) / sheet.n);
      return { layers: sheet.layers.map(sumLayer) };
    } finally {
      sheet._gpu?.close();
    }
  };

  const gpuRes = run(process.env.GPU_REQUIRED === '1' ? 'on' : 'auto');
  if (gpuRes.skipped) { t.skip(`no GPU: ${gpuRes.skipped}`); return; }
  const cpuRes = run('off');
  assert.equal(gpuRes.layers.length, 2, 'GPU must retain both Layer 0 (warm under-glaze) and Layer 1 (storm)');
  assert.equal(cpuRes.layers.length, 2);
  assert.ok(gpuRes.layers[0][0] > 0.05, `Layer 0 warm glaze must survive GPU lift+dry (got ${gpuRes.layers[0][0]})`);
  const rel0 = Math.abs(gpuRes.layers[0][0] - cpuRes.layers[0][0]) / cpuRes.layers[0][0];
  const rel1 = Math.abs(gpuRes.layers[1][1] - cpuRes.layers[1][1]) / cpuRes.layers[1][1];
  assert.ok(rel0 < 0.03, `Layer 0 GPU vs CPU mismatch: gpu=${gpuRes.layers[0][0]} cpu=${cpuRes.layers[0][0]} (rel=${rel0})`);
  assert.ok(rel1 < 0.05, `Layer 1 GPU vs CPU mismatch: gpu=${gpuRes.layers[1][1]} cpu=${cpuRes.layers[1][1]} (rel=${rel1})`);
});

test('section brush on true glossy bed (W > Hb) is resolution-invariant across 0.6 vs 0.2 mm/cell', { timeout: 120000 }, () => {
  const O = { ...DEFAULTS, fixedBed: 1, granFill: 0, slideCap: 1 };
  const runAt = cell => {
    const w = Math.round(36 / cell), h = Math.round(24 / cell);
    const paper = makePaper(w, h, { relief: 'cold', cockle: { rmsMm: 0.015 }, seed: 11, mmPerCell: cell, coldPress: { mmPerCell: cell } });
    const sh = createSheet(paper, [pig]);
    const mkB = (wm, flat, dep = 0) => {
      const r = (wm / 2) / cell;
      return createBrush({ model: 'section', flat, radius: r, bristles: Math.max(14, Math.ceil(r * 2)), capacity: 110, belly: 14, feed: 0.45, give: 0.9, free: 0.4, film: 0.25, splay: 0.03, stiffness: 8, wetMix: 0.48, bridge: 0.75, bridgeSoft: 2.5, depositDepth: dep, seed: 1 });
    };
    const sw = (b, pts, conc, wtr = 0.94, spd = 90) => {
      dip(b, { water: wtr, conc });
      const dt = (0.7 * cell) / spd;
      let el = 0;
      stroke(b, sh, pts.map(([x, y]) => ({ x: x / cell, y: y / cell, p: 0.94 })), {
        upright: 'sweep', speed: spd,
        between: () => { for (el += dt; el >= O.dt - 1e-12; el -= O.dt) step(sh, O); },
      });
    };
    const pb = mkB(28, true, 0.34);
    for (let pass = 0; pass < 2; pass++) {
      for (let y = -4; y <= 28; y += 12) sw(pb, [[-8, y], [44, y]], [0], 0.98, 95);
      if (pass === 0) for (let q = 0; q < 12; q++) step(sh, { ...O, dt: 5 });
      else for (let q = 0; q < 2; q++) step(sh, { ...O, dt: 0.5 });
    }
    const fb = mkB(28, true);
    sw(fb, [[-6, 12], [42, 12]], [4.0], 0.94, 85);
    const m = totals(sh).pig[0] / sh.n;
    return m;
  };
  const m06 = runAt(0.6), m02 = runAt(0.2);
  const rel = Math.abs(m02 - m06) / m06;
  assert.ok(rel < 0.05, `0.2 vs 0.6 mm/cell glossy wash mass/cell must agree within 5% (0.6=${m06.toFixed(4)}, 0.2=${m02.toFixed(4)}, rel=${(rel * 100).toFixed(2)}%)`);
});

test('unarmed glossy_fallback matches armed parallel glossy diffusion bit-for-bit, flags CTR[13], and catches leveled saturated-pore strokes', { timeout: 120000 }, async t => {
  const webgpu = await import('webgpu'); Object.assign(globalThis, webgpu.globals);
  let device;
  try { ({ device } = await openGpu(webgpu.create([]))); }
  catch (e) { if (process.env.GPU_REQUIRED === '1') throw e; t.skip(e.message); return; }
  try {
    const o = { ...DEFAULTS, dt: 1 };
    const armed = makeGlossyPool(64, 64, 0.2, 0.28, true);
    const unarmed = makeGlossyPool(64, 64, 0.2, 0.28, true);
    const gArmed = await GpuSheet.create(device, armed, o);
    const gUnarmed = await GpuSheet.create(device, unarmed, o);
    try {
      assert.equal(gArmed.glossyPossible, true);
      assert.equal(gArmed.glossyArmed, true, 'glossy upload pre-arms parallel glossy path');
      gUnarmed.glossyArmed = false;
      await gArmed.advance(10); await gUnarmed.advance(10);
      await gArmed.download(armed); await gUnarmed.download(unarmed);
      const ctr = new Uint32Array(await gUnarmed.readWords('CTR', 64));
      assert.equal(ctr[13], 1, 'glossy_fallback must flag CTR[13] when glossy cells diffuse');
      assert.deepEqual(unarmed.W, armed.W, 'glossy_fallback W must match parallel path bit-for-bit');
      assert.deepEqual(unarmed.G[0], armed.G[0], 'glossy_fallback G must match parallel path bit-for-bit');
      assert.deepEqual(unarmed.D[0], armed.D[0], 'glossy_fallback D must match parallel path bit-for-bit');
    } finally { gArmed.destroy(); gUnarmed.destroy(); }

    // Saturated-pore ordinary stroke (depositDepth=0, Hb=0.198): starts unarmed, then leveling piles water > glossyFloor.
    const paper = makePaper(96, 64, { relief: 'cold', mmPerCell: 0.25, seed: 7, coldPress: { mmPerCell: 0.25 } });
    const makeSat = () => {
      const s = createSheet(paper, [pig]);
      for (let i = 0; i < s.n; i++) s.s[i] = paper.capacity[i];
      const b = createBrush({ model: 'section', flat: true, radius: 16, bristles: 32, capacity: 110, belly: 14, feed: 0.45, give: 0.9, free: 0.4, film: 0.25, splay: 0.03, stiffness: 8, wetMix: 0.35, bridge: 0.75, bridgeSoft: 2.5, seed: 2 });
      dip(b, { water: 1.0, conc: [2.0] });
      stroke(b, s, [{ x: 14, y: 32, p: 0.9 }, { x: 82, y: 32, p: 0.9 }], { upright: 'sweep' });
      return s;
    };
    const cpuSat = makeSat(), cpuNoGlossy = makeSat(), gpuSat = makeSat();
    const gSat = await GpuSheet.create(device, gpuSat, o);
    try {
      assert.equal(gSat.glossyArmed, false, 'pre-leveled stroke starts unarmed');
      for (let k = 0; k < 8; k++) { step(cpuSat, o); step(cpuNoGlossy, { ...o, glossyDiffuse: 0 }); }
      await gSat.advance(8); await gSat.download(gpuSat);
      const ctrSat = new Uint32Array(await gSat.readWords('CTR', 64));
      assert.equal(ctrSat[13], 1, 'leveled saturated-pore stroke must trigger glossy_fallback and flag CTR[13]');
      let maxDiff = 0, glossySignal = 0;
      for (let i = 0; i < cpuSat.n; i++) {
        maxDiff = Math.max(maxDiff, Math.abs((cpuSat.G[0][i] + cpuSat.D[0][i]) - (gpuSat.G[0][i] + gpuSat.D[0][i])));
        glossySignal = Math.max(glossySignal, Math.abs((cpuSat.G[0][i] + cpuSat.D[0][i]) - (cpuNoGlossy.G[0][i] + cpuNoGlossy.D[0][i])));
      }
      assert.ok(glossySignal > 2e-3, `fixture must exercise glossy diffusion (signal=${glossySignal})`);
      assert.ok(maxDiff < 5e-4, `unarmed GPU must match CPU when leveling crosses glossyFloor (maxDiff=${maxDiff})`);
    } finally { gSat.destroy(); }
  } finally { device.destroy(); }
});
