import test from 'node:test';
import assert from 'node:assert/strict';
import { getAuxGpuDevice, destroyAuxGpuDevice } from './aux-device.mjs';
import { renderSubgridLayersGpu } from './finish-gpu.mjs';
import { renderSubgridLayers } from '../../painter/stages/subcell-finish.mjs';
import { subcellSpread, SUBCELL_GAIN } from '../subcell-grain.mjs';
import { paperRelief } from '../paper-relief.mjs';
import { BOX, boxPigment } from '../../palette/box.mjs';
import { renderCells } from '../km.mjs';

test('finish-gpu matches CPU renderSubgridLayers within max |dRGB| <= 1 across sparse, multi-pigment, granulating, empty and corner layers', async t => {
  const ctx = await getAuxGpuDevice('on').catch(e => { if (process.env.GPU_REQUIRED === '1') throw e; return null; });
  if (!ctx) { t.skip('no WebGPU adapter'); return; }
  const { device } = ctx;

  const W2 = 64, H2 = 48, N = 2, FW = W2 * N, FH = H2 * N, FN = FW * FH, N2 = W2 * H2;
  const pigments = ['rose', 'ultramarine', 'cadyellow', 'sienna'].map(k => ({
    ...boxPigment(BOX.find(p => p.key === k)),
    gamma: k === 'ultramarine' ? 0.85 : k === 'sienna' ? 0.55 : 0.15,
  }));
  const mm = 0.25;
  const paper = { w: W2, h: H2, mmPerCell: mm, reliefOf: { seed: 9, relief: 'cold' } };
  const hF = paperRelief(FW, FH, mm / N, { seed: 9, relief: 'cold' }).height;
  const paperRGB = [252, 250, 245], shade = 0.04;
  const fbase = new Uint8Array(FN * 3);
  for (let i = 0; i < FN; i++) {
    const sh = 1 - shade + shade * hF[i], o = i * 3;
    fbase[o] = Math.round(Math.min(255, paperRGB[0] * sh));
    fbase[o + 1] = Math.round(Math.min(255, paperRGB[1] * sh));
    fbase[o + 2] = Math.round(Math.min(255, paperRGB[2] * sh));
  }
  const zero = new Float32Array(N2);

  const l0 = pigments.map(() => new Float32Array(N2));
  for (let y = 4; y < 22; y++) for (let x = 6; x < 34; x++) l0[0][y * W2 + x] = 0.35 * (0.5 + 0.5 * Math.sin(x * 0.2));
  const l1 = [zero, zero, zero, zero];
  const l2 = [new Float32Array(N2), new Float32Array(N2), zero, new Float32Array(N2)];
  for (let y = 14; y < 44; y++) for (let x = 12; x < 58; x++) {
    l2[0][y * W2 + x] = 0.12;
    l2[1][y * W2 + x] = 0.42;
    l2[3][y * W2 + x] = 0.18;
  }
  const l3 = [zero, zero, new Float32Array(N2), zero];
  l3[2][0] = 0.5;
  l3[2][N2 - 1] = 0.25;
  l3[2][20 * W2 + 30] = 0.8; // isolated 1-cell core
  const sheetLayers = [l0, l1, l2, l3];

  const spread = subcellSpread(pigments, paper, N, { gain: SUBCELL_GAIN });
  const cpu = renderSubgridLayers({ sheetLayers, spread, pigments, fbase, W2, H2, N, wantCoarse: true, zeroLayer: zero });
  const gpu = await renderSubgridLayersGpu({ device, sheetLayers, pigments, paper, fbase, W2, H2, N, gain: SUBCELL_GAIN, wantCoarse: true, zeroLayer: zero });

  assert.equal(gpu.fine.length, cpu.fine.length);
  assert.equal(gpu.coarse.length, cpu.coarse.length);
  let maxFine = 0, diffFine = 0;
  for (let i = 0; i < cpu.fine.length; i++) {
    const d = Math.abs(gpu.fine[i] - cpu.fine[i]);
    if (d > 0) diffFine++;
    if (d > maxFine) maxFine = d;
  }
  let maxCoarse = 0;
  for (let i = 0; i < cpu.coarse.length; i++) {
    const d = Math.abs(gpu.coarse[i] - cpu.coarse[i]);
    if (d > maxCoarse) maxCoarse = d;
  }
  assert.ok(maxFine <= 1, `max fine |dRGB|=${maxFine} (diff bytes=${diffFine}/${cpu.fine.length})`);
  assert.ok(maxCoarse <= 1, `max coarse |dRGB|=${maxCoarse}`);

  // Also test heightFine + paperRGB + inkRatio fusion path
  const inkRatio = new Float32Array(FN * 3);
  for (let i = 0; i < inkRatio.length; i++) inkRatio[i] = i % 17 === 0 ? 0.65 : 1.0;
  const gpuFused = await renderSubgridLayersGpu({
    device, sheetLayers, pigments, paper, heightFine: hF, paperRGB, shade, W2, H2, N, gain: SUBCELL_GAIN, wantCoarse: false, zeroLayer: zero, inkRatio,
  });
  assert.equal(gpuFused.coarse, null);
  let maxFused = 0;
  for (let i = 0; i < cpu.fine.length; i++) {
    const expected = Math.max(0, Math.min(255, Math.round(cpu.fine[i] * inkRatio[i])));
    const d = Math.abs(gpuFused.fine[i] - expected);
    if (d > maxFused) maxFused = d;
  }
  assert.ok(maxFused <= 1, `max fused |dRGB|=${maxFused}`);

  destroyAuxGpuDevice();
});


test('finish preflight rejects active coarse planes before any GPU calls or allocations', async () => {
  const W2 = 16, H2 = 16, n = W2 * H2;
  const layer = Array.from({ length: 16 }, () => new Float32Array(n).fill(0.1));
  for (const limited of ['maxStorageBufferBindingSize', 'maxBufferSize']) {
    let calls = 0;
    const device = {
      limits: { maxStorageBufferBindingSize: 65536, maxBufferSize: 65536, [limited]: 12288 },
      createBuffer() { calls++; throw new Error('allocation before preflight'); },
      pushErrorScope() { calls++; throw new Error('pipeline before preflight'); },
    };
    await assert.rejects(renderSubgridLayersGpu({ device, sheetLayers: [layer], pigments: Array(16).fill({}),
      paper: {}, W2, H2, N: 1 }), /buffers exceed device binding limit/);
    assert.equal(calls, 0);
  }
});

// --renderres's look (sheet.mjs renderFine) on the GPU against the CPU renderFine it replaced (lookBase, lookUp and
// renderCells at 1a1420e, copied here as the reference): relief-lit cold press, and a paper with no cold press enlarged
// bilinearly. Grain is a per-pixel tone of the same size, from its own hash: checked by its statistics.
const lookBaseRef = (hgt, FW, FH, { relief, grain = 0, mm, shade, paperRGB }) => {
  const FN = FW * FH, sh = new Float32Array(FN), k = (3.5 * relief * 0.5) / mm;
  let mean = 0;
  for (let y = 0; y < FH; y++) for (let x = 0; x < FW; x++) {
    const i = y * FW + x, h0 = hgt[i];
    const v = relief > 0 ? Math.max(0.9, Math.min(1.05, 0.985 - k * ((hgt[y * FW + Math.min(FW - 1, x + 1)] - h0) + (hgt[Math.max(0, y - 1) * FW + x] - h0)))) : 1 - shade + shade * h0;
    sh[i] = v; mean += v;
  }
  mean = relief > 0 ? mean / FN : 1;
  const b = new Uint8Array(FN * 3);
  for (let i = 0; i < FN; i++) for (let c = 0; c < 3; c++) b[i * 3 + c] = Math.min(255, paperRGB[c] * (sh[i] / mean + grain));
  return b;
};
const lookUpRef = (a, w0, h0, N) => {
  const FW = w0 * N, FH = h0 * N, o = new Float32Array(FW * FH);
  for (let fy = 0; fy < FH; fy++) {
    const sy = (fy + 0.5) / N - 0.5, y0 = Math.max(0, Math.floor(sy)), y1 = Math.min(h0 - 1, y0 + 1), ty = Math.max(0, Math.min(1, sy - y0));
    for (let fx = 0; fx < FW; fx++) {
      const sx = (fx + 0.5) / N - 0.5, x0 = Math.max(0, Math.floor(sx)), x1 = Math.min(w0 - 1, x0 + 1), tx = Math.max(0, Math.min(1, sx - x0));
      o[fy * FW + fx] = (a[y0 * w0 + x0] * (1 - tx) + a[y0 * w0 + x1] * tx) * (1 - ty) + (a[y1 * w0 + x0] * (1 - tx) + a[y1 * w0 + x1] * tx) * ty;
    }
  }
  return o;
};
const lookScene = () => {
  const W2 = 48, H2 = 36, N = 3, N2 = W2 * H2;
  const pigments = ['ultramarine', 'sienna'].map(k => ({ ...boxPigment(BOX.find(p => p.key === k)), gamma: k === 'ultramarine' ? 0.85 : 0.3 }));
  const l0 = pigments.map(() => new Float32Array(N2)), l1 = pigments.map(() => new Float32Array(N2));
  for (let y = 4; y < 30; y++) for (let x = 5; x < 40; x++) l0[0][y * W2 + x] = 0.3 * (0.6 + 0.4 * Math.sin(x * 0.3 + y * 0.1));
  for (let y = 12; y < 34; y++) for (let x = 20; x < 46; x++) l1[1][y * W2 + x] = 0.25;
  const height = Float32Array.from({ length: N2 }, (_, i) => 0.5 + 0.4 * Math.sin(i * 0.37) * Math.cos(i * 0.11));
  return { W2, H2, N, N2, FW: W2 * N, FH: H2 * N, pigments, sheetLayers: [l0, l1], height, paperRGB: [246, 245, 239], shade: 0.04, mm: 0.3 };
};
const compare = (a, b) => { let max = 0, off = 0; for (let i = 0; i < a.length; i++) { const d = Math.abs(a[i] - b[i]); max = Math.max(max, d); if (d > 1) off++; } return { max, off }; };

test('--renderres on cold press: the GPU finish over the relief-lit look matches the CPU renderFine', async t => {
  const ctx = await getAuxGpuDevice('on').catch(e => { if (process.env.GPU_REQUIRED === '1') throw e; return null; });
  if (!ctx) { t.skip('no WebGPU adapter'); return; }
  const S = lookScene(), { W2, H2, N, FW, FH, pigments, sheetLayers, paperRGB, shade, mm } = S;
  const paper = { w: W2, h: H2, mmPerCell: mm, reliefOf: { seed: 9, relief: 'cold' } };
  const hF = paperRelief(FW, FH, mm / N, { seed: 9, relief: 'cold' }).height;
  for (const relief of [0, 1.5]) {
    const fbase = lookBaseRef(hF, FW, FH, { relief, mm: mm / N, shade, paperRGB });
    const spread = subcellSpread(pigments, paper, N, { gain: SUBCELL_GAIN });
    const cpu = renderSubgridLayers({ sheetLayers, spread, pigments, fbase, W2, H2, N, wantCoarse: false });
    const gpu = await renderSubgridLayersGpu({ device: ctx.device, sheetLayers, pigments, paper, heightFine: hF, paperRGB, shade, W2, H2, N, gain: SUBCELL_GAIN, wantCoarse: false,
      look: { k: relief > 0 ? (3.5 * relief * 0.5) / (mm / N) : 0, grain: 0 } });
    const d = compare(gpu.fine, cpu.fine);
    t.diagnostic(`relief ${relief}: max |dRGB| ${d.max}, ${d.off} of ${cpu.fine.length} over 1`);
    assert.ok(d.max <= 2 && d.off <= cpu.fine.length * 1e-4, `relief ${relief}: ${JSON.stringify(d)}`);
  }
  // relief lights the sheet: the fine paper varies far more than shading by height alone
  const flat = await renderSubgridLayersGpu({ device: ctx.device, sheetLayers: [], pigments, paper, heightFine: hF, paperRGB, shade, W2, H2, N, wantCoarse: false, look: { k: 0, grain: 0 } });
  const lit = await renderSubgridLayersGpu({ device: ctx.device, sheetLayers: [], pigments, paper, heightFine: hF, paperRGB, shade, W2, H2, N, wantCoarse: false, look: { k: (3.5 * 1.5 * 0.5) / (mm / N), grain: 0 } });
  const spreadOf = a => { let lo = 255, hi = 0; for (let i = 0; i < a.length; i += 3) { lo = Math.min(lo, a[i]); hi = Math.max(hi, a[i]); } return hi - lo; };
  assert.ok(spreadOf(lit.fine) > spreadOf(flat.fine) + 4, 'the relief shows');
  // grain: a +-g/2 tone, mean zero, uniform: its standard deviation is paper x g / sqrt(12)
  const g = 0.06, grained = await renderSubgridLayersGpu({ device: ctx.device, sheetLayers: [], pigments, paper, heightFine: hF, paperRGB, shade, W2, H2, N, wantCoarse: false, look: { k: 0, grain: g } });
  let sum = 0, sq = 0, m = 0; for (let i = 0; i < flat.fine.length; i += 3) { const d = grained.fine[i] - flat.fine[i]; sum += d; sq += d * d; m++; }
  const mean = sum / m, sd = Math.sqrt(sq / m - mean * mean), want = paperRGB[0] * g / Math.sqrt(12);
  t.diagnostic(`grain: mean ${mean.toFixed(2)}, sd ${sd.toFixed(2)} (uniform: ${want.toFixed(2)})`);
  assert.ok(Math.abs(mean + 0.5) < 0.6 && Math.abs(sd - want) < 0.2 * want, `grain mean ${mean}, sd ${sd}`);
  destroyAuxGpuDevice();
});

test('--renderres on a paper with no cold press: the sheet enlarged bilinearly on the GPU matches the CPU renderFine', async t => {
  const ctx = await getAuxGpuDevice('on').catch(e => { if (process.env.GPU_REQUIRED === '1') throw e; return null; });
  if (!ctx) { t.skip('no WebGPU adapter'); return; }
  const S = lookScene(), { W2, H2, N, FW, FH, pigments, sheetLayers, height, paperRGB, shade, mm } = S;
  const FN = FW * FH, Kp = pigments.map(p => p.K), Sp = pigments.map(p => p.S);
  for (const relief of [0, 1]) {
    const fbase = lookBaseRef(lookUpRef(height, W2, H2, N), FW, FH, { relief, mm: mm / N, shade, paperRGB });
    const R = new Float64Array(FN * 3), cpu = new Uint8ClampedArray(FN * 3);
    for (let i = 0; i < FN * 3; i++) R[i] = fbase[i] / 255;
    sheetLayers.forEach((L, q) => renderCells([L.map(a => lookUpRef(a, W2, H2, N))], Kp, Sp, fbase, 0, FN, 1, null, q === sheetLayers.length - 1 ? cpu : null, R, R));
    const gpu = await renderSubgridLayersGpu({ device: ctx.device, sheetLayers, pigments, paper: null, paperRGB, shade, W2, H2, N, wantCoarse: false,
      coarseHeight: height, look: { k: relief > 0 ? (3.5 * relief * 0.5) / (mm / N) : 0, grain: 0 } });
    const d = compare(gpu.fine, cpu);
    t.diagnostic(`no cold press, relief ${relief}: max |dRGB| ${d.max}, ${d.off} of ${cpu.length} over 1`);
    assert.ok(d.max <= 2 && d.off <= cpu.length * 1e-4, `relief ${relief}: ${JSON.stringify(d)}`);
  }
  destroyAuxGpuDevice();
});
