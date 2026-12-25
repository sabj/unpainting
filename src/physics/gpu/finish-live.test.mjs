// The live sheet's finish from its GPU buffers (finish-live.mjs) against the finish of the same sheet read back and passed
// to finish-gpu.mjs as arrays (as Paint Lab's export did): a dried layer, wet paint over it, graphite and an older base.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openGpu } from './stepfull.mjs';
import { LiveSheet } from './live-sheet.mjs';
import { renderSubgridLayersGpu } from './finish-gpu.mjs';
import { finishReliefAndGrainGpu } from './paper-gpu.mjs';
import { createBrush, dip } from '../brush.mjs';
import { makePaper } from '../paper.mjs';
import { createSheet, DEFAULTS } from '../sheet.mjs';
import { SUBCELL_GAIN } from '../subcell-grain.mjs';

const W = 160, H = 120, MM = 0.25, N = 2;
const PIGS = [{ K: [0.6, 0.62, 0.66], S: [0.05, 0.05, 0.05], rho: 0.05, omega: 3, gamma: 0.1 }, { K: [0.3, 0.45, 0.7], S: [0.04, 0.04, 0.04], rho: 0.05, omega: 1, gamma: 0.2 }, { K: [0.1, 0.5, 0.9], S: [0.03, 0.03, 0.03], rho: 0.05, omega: 1, gamma: 0.4 }];

// export.js's reference: the arrays, the base upsampled on the CPU
const clampByte = v => (v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v));
const up = (f, w, h, c) => { const FW = w * N, FH = h * N, out = new Float64Array(FW * FH * c);
  for (let y = 0; y < FH; y++) for (let x = 0; x < FW; x++) {
    const u = Math.min(w - 1, Math.max(0, (x + 0.5) / N - 0.5)), v = Math.min(h - 1, Math.max(0, (y + 0.5) / N - 0.5)), x0 = Math.floor(u), y0 = Math.floor(v), x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1), fx = u - x0, fy = v - y0;
    for (let k = 0; k < c; k++) out[(y * FW + x) * c + k] = (f[(y0 * w + x0) * c + k] * (1 - fx) + f[(y0 * w + x1) * c + k] * fx) * (1 - fy) + (f[(y1 * w + x0) * c + k] * (1 - fx) + f[(y1 * w + x1) * c + k] * fx) * fy;
  }
  return out; };

test('the finish from the GPU buffers is the finish of the sheet read back', async t => {
  const { create, globals } = await import('webgpu'); Object.assign(globalThis, globals);
  let device; try { ({ device } = await openGpu(create([]))); } catch (e) { if (process.env.GPU_REQUIRED === '1') throw e; return t.skip(e.message); }
  const paper = makePaper(W, H, { seed: 4, mmPerCell: MM, coldPress: { mmPerCell: MM } });
  const baseR = new Float32Array(W * H * 3).map((_, i) => 0.8 + 0.15 * Math.sin(i * 0.01)), graphite = new Float32Array(W * H);
  for (let x = 20; x < 140; x++) graphite[60 * W + x] = 0.6;
  const live = await LiveSheet.create(device, { sheet: createSheet(paper, PIGS), O: DEFAULTS, baseR, graphite });
  t.after(() => live.destroy());
  const b = createBrush({ radius: 9, model: 'row', seed: 2 });
  dip(b, { water: 1, conc: [0.5, 0, 0.3] }); await live.stroke(b, [{ x: 20, y: 30 }, { x: 140, y: 40 }]);
  await live.dry(4000);
  dip(b, { water: 1, conc: [0, 0.6, 0] }); await live.stroke(b, [{ x: 30, y: 90 }, { x: 80, y: 20 }, { x: 140, y: 100 }]);
  await live.step(20);
  const got = await live.picture();
  const { fields, top, baseR: base, graphite: gr } = await live.read();
  const n = W * H, cur = fields.G.map((G, k) => Float32Array.from(G, (v, i) => { const s = v + fields.D[k][i] + fields.P[k][i]; return s > 0 ? s : 0; }));
  const deltaZ = (await finishReliefAndGrainGpu(device, W * N, H * N, MM / N, N, paper.reliefOf)).deltaZ;
  const fbase = Uint8Array.from(up(base, W, H, 3), v => clampByte(v * 255)), ink = Float32Array.from(Array.from(up(gr, W, H, 1)).flatMap(g => { const r = Math.exp(-g * 0.9); return [r, r, r]; }));
  const { fine } = await renderSubgridLayersGpu({ device, sheetLayers: [top, cur], pigments: PIGS, paper, fbase, deltaZFine: deltaZ, W2: W, H2: H, N, gain: SUBCELL_GAIN, edges: true, wantCoarse: false, inkRatio: ink });
  let worst = 0, off = 0;
  for (let i = 0; i < 4 * n * N * N; i++) { if (i % 4 === 3) continue; const d = Math.abs(got.rgba[i] - fine[(i >> 2) * 3 + (i % 4)]); worst = Math.max(worst, d); if (d > 1) off++; }
  console.log('finish-live: worst', worst, 'channels off by more than 1:', off, 'of', 3 * n * N * N, 'top', !!top);
  assert.ok(top, 'a dried layer');
  // The reference spreads each pigment only over its own box (scanLayer); the live finish has no CPU to find the boxes and
  // spreads over the whole sheet. Measured: the same picture but 96 of 230400 channels, near one box's edge, up to 11 levels
  // (97 and 18 with 0.6.2's drying steps, whose paint is a little stronger there).
  assert.ok(worst <= 24 && off < 3 * n * N * N * 1e-3);
});

test('live finish keeps both procedural and height-based fine grain on the GPU', async t => {
  const { create, globals } = await import('webgpu'); Object.assign(globalThis, globals);
  const { FinishLive } = await import('./finish-live.mjs');
  const { fineDeltaZFromHeightGpu } = await import('./paper-gpu.mjs');
  const { instrumentDispatches } = await import('./dispatch-profile.mjs');
  let device;
  try { ({ device } = await openGpu(create([]))); } catch (e) { if (process.env.GPU_REQUIRED === '1') throw e; return t.skip(e.message); }
  const p = instrumentDispatches(device), live = new FinishLive(device), w = 56, h = 40, bytes = w*h*N*N*4;
  const physical = makePaper(w, h, { seed: 8, mmPerCell: MM, coldPress: { mmPerCell: MM } });
  for (const [name, paper] of [['physical', physical], ['plain', { height: physical.height, hollowUnit: 1.5 }]]) {
    p.op = `${name}-live-grain`;
    const gpu = await live.grain(paper, w, h);
    assert.equal(await live.grain(paper, w, h), gpu, 'no second setup on the same paper');
    const maps = p.readbacks[p.op]?.bytes ?? 0;
    assert.ok(maps < bytes, `${name} grain mapped a full fine field`);
    t.diagnostic(`${name} live grain: mapped ${maps} bytes (one fine field is ${bytes} bytes)`);
    p.op = 'test-reference';
    const rb = device.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const enc = device.createCommandEncoder(); enc.copyBufferToBuffer(gpu, 0, rb, 0, bytes); device.queue.submit([enc.finish()]);
    await rb.mapAsync(GPUMapMode.READ); const actual = new Float32Array(rb.getMappedRange().slice(0)); rb.unmap(); rb.destroy();
    const ref = name === 'physical'
      ? (await finishReliefAndGrainGpu(device, w*N, h*N, MM/N, N, physical.reliefOf)).deltaZ
      : await fineDeltaZFromHeightGpu(device, physical.height, w, h, N, 1.5);
    assert.deepEqual(actual, ref, 'every grain cell matches the same old host materialization');
  }
  await device.queue.onSubmittedWorkDone(); live.destroy();
});
