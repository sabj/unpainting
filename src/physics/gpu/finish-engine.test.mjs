// The finish rendered on the engine's device from its own layers (archives, top, wet paint) against the finish of the same
// layers brought down to the CPU (renderSubgridLayersGpu with sheetLayers, the painter's former path).
import test from 'node:test';
import assert from 'node:assert/strict';
import { makePaper } from '../paper.mjs';
import { createSheet, dry, step, layersOf, DEFAULTS } from '../sheet.mjs';
import { createBrush, dip, stroke } from '../brush.mjs';
import { attachGpu, gpuStats } from './link.mjs';
import { getAuxGpuDevice } from './aux-device.mjs';
import { finishReliefAndGrainGpu } from './paper-gpu.mjs';
import { renderSubgridLayersGpu } from './finish-gpu.mjs';

const pigments = [
  { K: [.35, .49, .66], S: [.06, .025, .014], rho: .05, omega: 1.4, gamma: .15 },
  { K: [.12, .4, .9], S: [.03, .03, .02], rho: .05, omega: 1.4, gamma: .6 },
  { K: [.8, .3, .1], S: [.02, .04, .05], rho: .05, omega: 1.4, gamma: .2 },
];
const O = { ...DEFAULTS, edgeEvap: 0, mmPerCell: .25 };

function paint(sheet, k, y, seed, dryAfter = true) {
  const brush = createBrush({ model: 'section', flat: true, radius: 5, bristles: 18, capacity: 60, belly: 8, feed: .3, wetness: 1, free: .5, wetMix: .5, seed });
  dip(brush, { water: 1, conc: pigments.map((_, j) => (j === k ? .5 : 0)) });
  stroke(brush, sheet, [{ x: 12, y, p: .9 }, { x: 40, y: y + 5, p: .9 }], { between: t => { if (t % 3 === 0) step(sheet, O); }, gpuBetween: true });
  if (dryAfter) dry(sheet, 3000, O, { levelMax: 12, dt: 14, analyticTail: true });
}

test('the finish from the engine\'s own layers matches the finish of the layers read down', async t => {
  const saved = { GPU_RESIDENT: process.env.GPU_RESIDENT, GPU_BATCH: process.env.GPU_BATCH, GPU_PROF: process.env.GPU_PROF };
  process.env.GPU_RESIDENT = '1'; process.env.GPU_BATCH = '1'; process.env.GPU_PROF = '1';
  const sheet = createSheet(makePaper(56, 40, { seed: 5, mmPerCell: .25 }), pigments);
  try {
    const info = attachGpu(sheet, O, { mode: process.env.GPU_REQUIRED === '1' ? 'on' : 'auto', log() {} });
    if (info.backend !== 'gpu') { t.skip(info.reason); return; }
    const link = sheet._gpu, aux = await getAuxGpuDevice('on');
    paint(sheet, 0, 6, 1); paint(sheet, 1, 14, 2); paint(sheet, 2, 20, 3); paint(sheet, 1, 26, 4, false);
    for (let i = 0; i < 20; i++) step(sheet, O);
    link.flushDrys(sheet);
    assert.ok(link.pendingLayers.length >= 2, 'some dried layers are only on the GPU');
    const N = 2, paperRGB = [246, 241, 228], shade = .05, gain = 1.2, relief = { seed: 5, relief: 'cold', mm: .25 };
    const lowerBefore = link.stats.lowerBytes ?? 0;
    const got = link.finish(sheet, { N, gain, shade, paperRGB, relief, wantCoarse: true });
    assert.equal(link.stats.lowerBytes ?? 0, lowerBefore, 'no dried layer came down');
    const finishMaps = gpuStats(sheet).gpuProf.dispatchBatches.readbacks.finish;
    const outputBytes = got.fine.byteLength + got.coarse.byteLength;
    const mapBytes = finishMaps.bytes;
    assert.ok(mapBytes >= outputBytes && mapBytes - outputBytes < sheet.n * N * N * 4, `finish maps ${mapBytes} bytes, output ${outputBytes}, neither physical fine paper plane should map`);
    t.diagnostic(`finish: ${finishMaps.n} maps / ${mapBytes} bytes; ${outputBytes} bytes packed RGB`);
    const fg = await finishReliefAndGrainGpu(aux.device, sheet.w * N, sheet.h * N, relief.mm / N, N, relief);
    const opts = { device: aux.device, sheetLayers: layersOf(sheet), pigments, paper: sheet.paper, paperRGB, shade, W2: sheet.w, H2: sheet.h, N, gain, wantCoarse: true, zeroLayer: sheet._zeroLayer };
    const resident = await finishReliefAndGrainGpu(aux.device, sheet.w * N, sheet.h * N, relief.mm / N, N, { ...relief, resident: true });
    let ref;
    try {
      for (const look of [null, { k: .25, grain: .2 }]) {
        const viaHost = await renderSubgridLayersGpu({ ...opts, look, heightFine: fg.height, deltaZFine: fg.deltaZ });
        const viaGpu = await renderSubgridLayersGpu({ ...opts, look, heightBuffer: resident.heightBuffer, deltaZBuffer: resident.deltaZBuffer });
        assert.deepEqual(viaGpu, viaHost, 'resident path preserves every packed output byte');
        if (!look) ref = viaHost;
      }
    } finally { resident.destroy(); }
    for (const [name, a, b] of [['fine', got.fine, ref.fine], ['coarse', got.coarse, ref.coarse]]) {
      let worst = 0, off = 0;
      for (let i = 0; i < b.length; i++) { const d = Math.abs(a[i] - b[i]); worst = Math.max(worst, d); if (d) off++; }
      t.diagnostic(`${name}: worst ${worst}, ${off} of ${b.length} channels differ`);
      // the wet paint is summed in f32 on the GPU (rounded twice) and in f64 on the CPU (once): one byte at most
      assert.ok(worst <= 1, `${name} worst ${worst}`);
    }
  } finally {
    sheet._gpu?.close();
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

test('a passage\'s delivery summed on the GPU matches washDelivery on the CPU copy', async t => {
  const { washDelivery, washDeliveryOf } = await import('../../planner/config/execution-delivery.mjs');
  const { thickness } = await import('../sheet.mjs');
  const saved = { GPU_RESIDENT: process.env.GPU_RESIDENT, GPU_BATCH: process.env.GPU_BATCH };
  process.env.GPU_RESIDENT = '1'; process.env.GPU_BATCH = '1';
  const sheet = createSheet(makePaper(56, 40, { seed: 6, mmPerCell: .25 }), pigments);
  try {
    const info = attachGpu(sheet, O, { mode: process.env.GPU_REQUIRED === '1' ? 'on' : 'auto', log() {} });
    if (info.backend !== 'gpu') { t.skip(info.reason); return; }
    const link = sheet._gpu, channels = [0, 1, 2], SC = 2, pw = 28;
    paint(sheet, 0, 6, 1); paint(sheet, 1, 14, 2);
    const mask = Uint8Array.from({ length: pw * 20 }, (_, i) => ((i % pw) > 5 && (i % pw) < 22 && (i / pw | 0) > 3 && (i / pw | 0) < 15 ? 1 : 0));
    const before = thickness(sheet, { channels }).map(a => a.slice());
    link.thicknessKeep(sheet, 'wash', channels);
    paint(sheet, 2, 18, 3, false); paint(sheet, 0, 24, 4, false);
    const ref = washDelivery(before, thickness(sheet, { channels }), mask, [.2, .3, .5], { width: 56, scale: SC, share: .8 });
    const got = washDeliveryOf(link.deliveries(sheet, { before: 'wash', masks: [mask], SC, w: pw, channels, drop: true })[0], [.2, .3, .5], .8);
    for (const key of ['cells', 'coveredCells', 'increasedCells']) assert.equal(got[key], ref[key], key);
    for (const key of ['netSheetPigment', 'netFootprintPigment', 'priorFootprintPigment', 'commandedPigment']) {
      const worst = Math.max(...ref[key].map((v, j) => Math.abs(v - got[key][j]) / Math.max(1e-6, Math.abs(v))));
      t.diagnostic(`${key}: ${ref[key].map(v => v.toFixed(4))} worst relative ${worst.toExponential(2)}`);
      assert.ok(worst < 1e-4, key);
    }
  } finally {
    sheet._gpu?.close();
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

test('the running sum of the dried layers is the sum made afresh, and follows an edit of one of them', async t => {
  const { thickness } = await import('../sheet.mjs');
  const saved = { GPU_RESIDENT: process.env.GPU_RESIDENT, GPU_BATCH: process.env.GPU_BATCH };
  process.env.GPU_RESIDENT = '1'; process.env.GPU_BATCH = '1';
  const sheet = createSheet(makePaper(56, 40, { seed: 8, mmPerCell: .25 }), pigments);
  try {
    const info = attachGpu(sheet, O, { mode: process.env.GPU_REQUIRED === '1' ? 'on' : 'auto', log() {} });
    if (info.backend !== 'gpu') { t.skip(info.reason); return; }
    const link = sheet._gpu, channels = [0, 1, 2], total = a => a.reduce((x, y) => x + y, 0);
    const read = () => { link.thicknessKeep(sheet, 'now', channels); return link.keptRead('now', 3); };
    paint(sheet, 0, 6, 1); paint(sheet, 1, 14, 2); const two = read();
    paint(sheet, 2, 18, 3); paint(sheet, 0, 10, 4); paint(sheet, 1, 24, 5, false); const running = read();
    assert.ok(total(running[2]) > 0 && total(running[0]) > total(two[0]), 'the washes since are in it');
    link.syncAll(sheet); // no operation of KEEPS_LAYERS: the next sum starts from nothing
    const afresh = read(); assert.deepEqual(running, afresh);
    link.keepLayers(sheet, [0], new Float32Array(sheet.n).fill(.5)); const edited = read(), copy = thickness(sheet, { channels });
    assert.ok(total(edited[0]) < .8 * total(afresh[0]), 'half of the first wash is gone');
    for (const k of channels) for (let i = 0; i < sheet.n; i++) assert.ok(Math.abs(edited[k][i] - copy[k][i]) < 1e-6, `pigment ${k} cell ${i}: ${edited[k][i]} against ${copy[k][i]}`);
  } finally {
    sheet._gpu?.close();
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

test('the cells a passage changed, found on the GPU, match deliveryRecord on the CPU copy', async t => {
  const { deliveryRecord } = await import('../../planner/config/execution-delivery.mjs');
  const { thickness } = await import('../sheet.mjs');
  const saved = { GPU_RESIDENT: process.env.GPU_RESIDENT, GPU_BATCH: process.env.GPU_BATCH };
  process.env.GPU_RESIDENT = '1'; process.env.GPU_BATCH = '1';
  const sheet = createSheet(makePaper(56, 40, { seed: 7, mmPerCell: .25 }), pigments);
  try {
    const info = attachGpu(sheet, O, { mode: process.env.GPU_REQUIRED === '1' ? 'on' : 'auto', log() {} });
    if (info.backend !== 'gpu') { t.skip(info.reason); return; }
    const link = sheet._gpu, channels = [0, 1, 2];
    paint(sheet, 0, 6, 1);
    const before = thickness(sheet, { channels }).map(a => a.slice());
    link.thicknessKeep(sheet, 'pass', channels);
    paint(sheet, 1, 16, 2); paint(sheet, 2, 22, 3, false);
    const ref = deliveryRecord('p', before, thickness(sheet, { channels }));
    const got = link.deliveryCells(sheet, 'pass', channels);
    let extra = 0, worst = 0;
    const at = new Map(Array.from(got.cells, (q, j) => [q, j]));
    for (const [j, q] of ref.cells.entries()) { const g = at.get(q); if (g === undefined) { extra++; continue; } for (let c = 0; c < 3; c++) worst = Math.max(worst, Math.abs(ref.deposits[c][j] - got.deposits[c][g])); }
    t.diagnostic(`cells cpu ${ref.cells.length} gpu ${got.cells.length}, missing ${extra}, worst deposit difference ${worst}`);
    // the wet paint is summed in f32 on the GPU: a cell can differ by one rounding, and one only just changed may differ in membership
    assert.ok(Math.abs(ref.cells.length - got.cells.length) <= ref.cells.length * 0.01);
    assert.ok(extra <= ref.cells.length * 0.01);
    assert.ok(worst < 1e-5, `worst ${worst}`);
    assert.equal(link.deliveryCells(sheet, 'pass', channels).cells.length, 0, 'nothing changed since');
  } finally {
    sheet._gpu?.close();
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

test('how much of the held lines the washes moved, summed on the GPU, matches inkMoved on the CPU copy', async t => {
  const { inkMoved, movedShare } = await import('../../planner/drawing/ink-held.mjs');
  const { thickness } = await import('../sheet.mjs');
  const saved = { GPU_RESIDENT: process.env.GPU_RESIDENT, GPU_BATCH: process.env.GPU_BATCH };
  process.env.GPU_RESIDENT = '1'; process.env.GPU_BATCH = '1';
  const sheet = createSheet(makePaper(56, 40, { seed: 7, mmPerCell: .25 }), pigments);
  try {
    const info = attachGpu(sheet, O, { mode: process.env.GPU_REQUIRED === '1' ? 'on' : 'auto', log() {} });
    if (info.backend !== 'gpu') { t.skip(info.reason); return; }
    const link = sheet._gpu, channels = [0, 2];
    paint(sheet, 0, 8, 1); paint(sheet, 2, 16, 2);
    const before = thickness(sheet, { channels }).map(a => a?.slice());
    link.thicknessKeep(sheet, 'held', channels);
    paint(sheet, 1, 15, 3, false); paint(sheet, 1, 7, 4, false); for (let i = 0; i < 30; i++) step(sheet, O);
    const lower = link.stats.lowerBytes ?? 0;
    const got = link.heldMoved(sheet, 'held', channels, true).map(movedShare);
    assert.equal(link.stats.lowerBytes ?? 0, lower, 'no dried layer came down');
    const now = thickness(sheet, { channels });
    channels.forEach((k, c) => {
      const ref = inkMoved(before[k], now[k]);
      t.diagnostic(`channel ${k}: moved ${ref.moved.toExponential(4)} / ${got[c].moved.toExponential(4)}, lost ${ref.lost.toExponential(4)} / ${got[c].lost.toExponential(4)}`);
      for (const key of ['moved', 'lost', 'total']) assert.ok(Math.abs(ref[key] - got[c][key]) <= 1e-5 * Math.max(1, ref.total), `${key} ${ref[key]} ${got[c][key]}`);
    });
  } finally {
    sheet._gpu?.close();
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

test('resident delivery fold rounds signed f32 partials exactly as the ordered JS receipt fold', async () => {
  const { FinishEngine } = await import('./finish-engine.mjs');
  const { instrumentDispatches } = await import('./dispatch-profile.mjs');
  const { device } = await getAuxGpuDevice('on');
  const p = instrumentDispatches(device), engine = new FinishEngine(device), groups = 256, regions = 3, width = 73;
  const values = new Float32Array(groups * width * regions);
  const words = new Uint32Array(values.buffer);
  let seed = 0x52dce729;
  const rand = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return seed >>> 0; };
  for (let i = 0; i < words.length; i++) words[i] = rand() % 3 ? rand() & 0xfeffffff : 0;
  for (const [col, seq] of [
    [0, [1, 2 ** -53, 2 ** -53, -(2 ** -52), 2 ** -52]],
    [1, [-(2 ** 100), 2 ** 100, -(2 ** -149), 2 ** -148, 2 ** -149]],
    [2, [2 ** 100, -(2 ** 47), -(2 ** 47), -(2 ** 100), 2 ** 46]],
    [3, [1, -(2 ** -54), -(2 ** -53), -1]],
    [4, [Infinity, 1, -Infinity, 2]],
    [5, [-0, -Infinity, -1]],
    [6, [Infinity, -0, Infinity]],
    [7, [NaN, 4, 5]],
  ]) for (let g = 0; g < groups; g++) values[g * width + col] = seq[g] ?? 0;
  const partials = device.createBuffer({ size: values.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  try {
    device.queue.writeBuffer(partials, 0, values);
    p.op = 'delivery-fold-test';
    const got = await engine.foldDeliveries(device.createCommandEncoder(), partials, regions, width);
    const expected = new Float64Array(regions * width);
    for (let r = 0; r < regions; r++) for (let q = 0; q < groups; q++) for (let c = 0; c < width; c++) expected[r*width+c] += values[(r*groups+q)*width+c];
    for (let i = 0; i < expected.length; i++) assert.equal(got[i], expected[i], `signed ordered receipt ${i}`);
    assert.deepEqual(p.readbacks['delivery-fold-test'], { n: 1, bytes: expected.byteLength });
  } finally { p.op = 'init'; partials.destroy(); engine.destroy(); }
});

test('the changed-cell packet preserves exact deltas and cell order in sparse, tiled, and full channel formats', async t => {
  const { FinishEngine } = await import('./finish-engine.mjs');
  const { instrumentDispatches } = await import('./dispatch-profile.mjs');
  const { device } = await getAuxGpuDevice('on');
  const p = instrumentDispatches(device), engine = new FinishEngine(device);
  const w = 23, h = 17, n = w * h;
  for (const C of [8, 32]) {
    const a = new Float32Array(n*C), b = new Float32Array(a.length);
    a[4*n+17] = 3.625; b[4*n+17] = 1.125;
    a[n+10] = .03125; b[n+10] = 1;
    a[n*7+10] = -0;
    b[0] = 1; a[17] = .125;
    a[2*n+6] = b[2*n+6] = 10;
    for (let i = 48; i < 64; i++) a[3*n+i] = i / 16;
    const upload = v => { const b = device.createBuffer({size:v.byteLength,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST}); device.queue.writeBuffer(b,0,v); return b; };
    const now = upload(a), before = upload(b), op = `delivery-cells-test-${C}`;
    try {
      p.op = op;
      const got = await engine.changedCells({ gpu: { w, h, n } }, { now, before, C });
      const expected = Uint32Array.of(0, 10, 17, ...Array.from({ length: 16 }, (_, k) => 48 + k));
      assert.deepEqual(got.cells, expected);
      for (let c = 0; c < C; c++) assert.deepEqual(got.deposits[c], Float32Array.from(expected, i => a[c*n+i] - b[c*n+i]), `exact delta plane ${c}`);
      const sparseWords = 8, denseTileWords = 2 + C + 16;
      assert.deepEqual(p.readbacks[op], { n: 2, bytes: 16 + 4 * (C === 8 ? sparseWords + denseTileWords : (C+1)*expected.length) });
      t.diagnostic(`${C} channels: ${p.readbacks[op].bytes} bytes for ${expected.length} exact changed cells`);
    } finally { p.op = 'init'; now.destroy(); before.destroy(); }
  }
  engine.destroy();
});
