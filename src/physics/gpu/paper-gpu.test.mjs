import test from 'node:test';
import assert from 'node:assert/strict';
import { getAuxGpuDevice, destroyAuxGpuDevice } from './aux-device.mjs';
import { paperReliefGpu, makePaperGpu, finishReliefAndGrainGpu, fineDeltaZFromHeightGpu } from './paper-gpu.mjs';
import { paperRelief, reliefFieldData, HEIGHT_SPAN_UM } from '../paper-relief.mjs';
import { reliefFieldGpu, reliefWordsGpu } from './relief-gpu.mjs';
import { rngStart, xorshift } from '../paper-relief.mjs';
import { makePaper } from '../paper.mjs';
import { finishGrainSigma, gaussianField, grainUnit } from '../grain-field.mjs';

test('paper-gpu paperReliefGpu, makePaperGpu, and finishReliefAndGrainGpu match CPU tightly with zero Dawn warnings', async t => {
  const ctx = await getAuxGpuDevice('on').catch(e => { if (process.env.GPU_REQUIRED === '1') throw e; return null; });
  if (!ctx) { t.skip('no WebGPU adapter'); return; }
  const { device } = ctx;

  const w = 128, h = 96, mm = 0.25;
  const opts = { mmPerCell: mm, seed: 9, scale: 1, toothScale: 0.2, fibres: 0.5, tooth: 0.5, proudBlur: 1, coldPress: { mmPerCell: mm } };

  // 1. paperReliefGpu parity
  const rCpu = paperRelief(w, h, mm, { seed: 9, relief: 'cold' });
  const rGpu = await paperReliefGpu(device, w, h, mm, { seed: 9, relief: 'cold' });
  assert.equal(rGpu.rmsUm, rCpu.rmsUm);
  assert.ok(Math.abs(rGpu.hollowRmsUm / rCpu.hollowRmsUm - 1) < 1e-6, `hollowRmsUm gpu=${rGpu.hollowRmsUm} cpu=${rCpu.hollowRmsUm}`);
  let maxZ = 0, maxH = 0;
  for (let i = 0; i < w * h; i++) {
    maxZ = Math.max(maxZ, Math.abs(rGpu.zUm[i] - rCpu.zUm[i]));
    maxH = Math.max(maxH, Math.abs(rGpu.height[i] - rCpu.height[i]));
  }
  assert.ok(maxZ < 1e-3, `paperRelief zUm max diff=${maxZ}`);
  assert.ok(maxH < 1e-5, `paperRelief height max diff=${maxH}`);

  // 2. makePaperGpu parity across EVERY field
  const pCpu = makePaper(w, h, opts);
  const pGpu = await makePaperGpu(device, w, h, opts);
  for (const field of ['height', 'grainH', 'capacity', 'valley', 'surface', 'proud', 'tooth', 'fdx', 'fdy', 'grain', 'hollow', 'throat', 'zUm']) {
    const a = pCpu[field], b = pGpu[field];
    assert.ok(a && b && a.length === b.length, `field ${field} length mismatch`);
    let maxD = 0;
    for (let i = 0; i < a.length; i++) maxD = Math.max(maxD, Math.abs(a[i] - b[i]));
    const tol = field === 'zUm' ? 1e-3 : field === 'fdx' || field === 'fdy' ? 1e-4 : 1e-4;
    assert.ok(maxD < tol, `makePaper ${field} max diff=${maxD} >= ${tol}`);
  }
  for (const scalar of ['toothLo', 'toothSpan', 'relief', 'subRelief', 'hollowUnit', 'reliefUm', 'mmPerCell']) {
    assert.ok(Math.abs(pGpu[scalar] - pCpu[scalar]) < 1e-5, `makePaper ${scalar}: gpu=${pGpu[scalar]} cpu=${pCpu[scalar]}`);
  }

  // Non-physical surfaces must retain their fibre entry heads too.
  for (const npOpts of [{ seed: 9 }, { seed: 9, scale: 2, toothScale: 0.5 }]) {
    const cpu = makePaper(24, 16, npOpts), gpu = await makePaperGpu(device, 24, 16, npOpts);
    assert.ok(gpu.throat instanceof Float32Array);
    let maxD = 0;
    for (let i = 0; i < cpu.throat.length; i++) maxD = Math.max(maxD, Math.abs(cpu.throat[i] - gpu.throat[i]));
    assert.ok(maxD < 5e-4, `non-physical throat max diff=${maxD}`);
  }

  // 3. finishReliefAndGrainGpu parity
  const N = 2, FW = w * N, FH = h * N;
  for (const pixelMm of [mm / N, 0.5]) {
    const fg = await finishReliefAndGrainGpu(device, FW, FH, pixelMm, N, { seed: 9, relief: 'cold' });
    const rfFine = paperRelief(FW, FH, pixelMm, { seed: 9, relief: 'cold' });
    const zCpu = gaussianField(rfFine.zUm, FW, FH, finishGrainSigma(pixelMm));
    const zrefCpu = gaussianField(zCpu, FW, FH, N);
    const unit = grainUnit({ seed: 9, relief: 'cold' }) * HEIGHT_SPAN_UM;
    let maxDZ = 0;
    for (let i = 0; i < FW * FH; i++) {
      maxDZ = Math.max(maxDZ, Math.abs(fg.deltaZ[i] - (zrefCpu[i] - zCpu[i]) / unit));
    }
    assert.ok(maxDZ < 1e-4, `finishReliefAndGrainGpu deltaZ max diff=${maxDZ}`);
  }

  // 4. fineDeltaZFromHeightGpu smoke check (non-physical papers)
  const dzNp = await fineDeltaZFromHeightGpu(device, pCpu.height, w, h, N, pCpu.hollowUnit);
  assert.equal(dzNp.length, FW * FH);
  assert.ok(dzNp.every(Number.isFinite), 'fineDeltaZFromHeightGpu produces finite values');

  destroyAuxGpuDevice();
});

// The device draws the CPU's xorshift words bit for bit: every word of a tile's stream (2^23) and of a strength seed's.
test('relief-gpu draws the CPU xorshift stream exactly', async t => {
  const ctx = await getAuxGpuDevice('on').catch(e => { if (process.env.GPU_REQUIRED === '1') throw e; return null; });
  if (!ctx) { t.skip('no WebGPU adapter'); return; }
  for (const [seed, chunks] of [[1, 131072], [102, 131072], [9 * 977 + 13, 2048], [0, 64]]) {
    const w = await reliefWordsGpu(ctx.device, seed, chunks);
    let s = rngStart(seed), bad = 0;
    for (let i = 0; i < w.length; i++) { s = xorshift(s); if (w[i] !== s) bad++; }
    assert.equal(bad, 0, `seed ${seed}: ${bad} of ${w.length} words differ`);
  }
  destroyAuxGpuDevice();
});

// The tiles, strength field and hollowRms made on the device against the CPU reference (f64 FFT; f32 on the device).
// Measured 2026-12-15 (Apple M-series, Metal; xorshift words exact): tile max 2.9e-6 (RMS 0.71), strength max 5.4e-7,
// hollowRms 8e-8 relative.
test('relief-gpu makes the CPU reference relief: tiles, strength field, hollowRms, offsets', async t => {
  const ctx = await getAuxGpuDevice('on').catch(e => { if (process.env.GPU_REQUIRED === '1') throw e; return null; });
  if (!ctx) { t.skip('no WebGPU adapter'); return; }
  const { device } = ctx;
  const read = async (buf, n) => {
    const rd = device.createBuffer({ size: n * 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }), enc = device.createCommandEncoder();
    enc.copyBufferToBuffer(buf, 0, rd, 0, n * 4); device.queue.submit([enc.finish()]); await rd.mapAsync(GPUMapMode.READ);
    const out = new Float32Array(rd.getMappedRange()).slice(); rd.destroy(); return out;
  };
  const maxDiff = (a, b) => a.reduce((m, v, i) => Math.max(m, Math.abs(v - b[i])), 0);
  for (const [relief, seed] of [['cold', 1], ['rough', 3], ['hot', 9]]) {
    device.pushErrorScope('validation');
    const G = await reliefFieldGpu(device, relief, seed), C = reliefFieldData(relief, seed);
    assert.equal(await device.popErrorScope(), null);
    for (let j = 0; j < 2; j++) {
      const d = maxDiff(await read(G.tiles[j].buf, C.tiles[j].z.length), C.tiles[j].z);
      t.diagnostic(`${relief} tile ${j} max ${d}`); assert.ok(d < 1e-5, `${relief} tile ${j} ${d}`);
    }
    const ds = maxDiff(await read(G.strength.buf, C.strength.z.length), C.strength.z);
    t.diagnostic(`${relief} strength max ${ds} hollow ${G.hollowRmsUm / C.hollowRmsUm - 1}`); assert.ok(ds < 2e-6, `${relief} strength ${ds}`);
    assert.ok(Math.abs(G.hollowRmsUm / C.hollowRmsUm - 1) < 1e-6, `${relief} hollowRmsUm gpu=${G.hollowRmsUm} cpu=${C.hollowRmsUm}`);
    assert.deepEqual(G.off, C.off);
  }
  destroyAuxGpuDevice();
});

test('CLI relief marker saves one real map and leaves every used paper plane, including fibre throats, unchanged', async t => {
  const { instrumentDispatches } = await import('./dispatch-profile.mjs');
  const ctx = await getAuxGpuDevice('on').catch(e => { if (process.env.GPU_REQUIRED === '1') throw e; return null; });
  if (!ctx) { t.skip('no WebGPU adapter'); return; }
  const { device } = ctx, p = instrumentDispatches(device);
  const w = 72, h = 72, options = { seed: 19, mmPerCell: .26, coldPress: { mmPerCell: .26, relief: 'cold' } };
  try {
    // Warm up static relief on the same device so first-use calibration does not change the comparison.
    await makePaperGpu(device, w, h, options);
    p.op = 'startup-paper-all';
    const { zUm, ...all } = await makePaperGpu(device, w, h, options);
    p.op = 'startup-paper-cli';
    const { zUm: physical, ...used } = await makePaperGpu(device, w, h, options, { reliefSamples: false });
    assert.equal(physical, true);
    assert.ok(zUm instanceof Float32Array && zUm.length === w * h);
    assert.deepEqual(used, all, 'no measured paper field used for paint changed');
    const full = p.readbacks['startup-paper-all'], cli = p.readbacks['startup-paper-cli'];
    assert.equal(full.n - cli.n, 1);
    assert.equal(full.bytes - cli.bytes, zUm.byteLength);
    t.diagnostic(`${full.n} maps / ${full.bytes} bytes → ${cli.n} maps / ${cli.bytes} bytes`);
  } finally { p.op = 'init'; }
});
