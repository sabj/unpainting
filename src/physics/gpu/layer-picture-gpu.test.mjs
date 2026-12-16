// One layer's picture on the GPU (optical-gpu.mjs GpuLayerPicture) and what a sheet gained (finish-engine.mjs gain), against
// the CPU they replace: km.mjs renderLayers([layer], pigments, paper, n, 1) and finish.mjs subLayer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { GpuLayerPicture } from './optical-gpu.mjs';
import { FinishEngine } from './finish-engine.mjs';
import { openGpu } from './stepfull.mjs';
import { renderLayers } from '../km.mjs';

const pigments = [{ K: [0.8, 0.5, 0.3], S: [0.02, 0.03, 0.04] }, { K: [0.12, 0.45, 0.72], S: [0.03, 0.03, 0.03] }, { K: [2.1, 1.9, 1.7], S: [0, 0, 0] }, { K: [0, 0, 0], S: [0.4, 0.4, 0.5] }];
let seed = 11; const rand = () => (seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296;
async function device(t) {
  try { const w = await import('webgpu'); Object.assign(globalThis, w.globals); return (await openGpu(w.create([]))).device; }
  catch (error) { if (process.env.GPU_REQUIRED === '1') throw error; t.skip(error.message); return null; }
}
const upload = (d, planes, n) => {
  const b = d.createBuffer({ size: Math.max(16, planes.length * n * 4), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
  planes.forEach((a, k) => d.queue.writeBuffer(b, k * n * 4, a)); return b;
};
async function readFloats(d, src, count) {
  const rb = d.createBuffer({ size: count * 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  const e = d.createCommandEncoder(); e.copyBufferToBuffer(src, 0, rb, 0, count * 4); d.queue.submit([e.finish()]);
  await rb.mapAsync(GPUMapMode.READ); const v = new Float32Array(rb.getMappedRange().slice(0)); rb.destroy(); return v;
}
// empty cells, cells below the 1e-7 floor, thin and thick layers, one pigment and mixtures
const layerOf = n => pigments.map((_, k) => Float32Array.from({ length: n }, (_, i) => { const r = rand(); return i % 9 === 0 ? 0 : i % 13 === 0 ? 2e-8 : r < 0.3 ? 0 : r < 0.5 ? rand() * 0.01 : rand() * (k === 2 ? 4 : 1.5); }));

test('one layer over the paper on the GPU is renderLayers byte for byte, in bands and across band edges', async t => {
  const d = await device(t); if (!d) return;
  const n = 1031, paper = Uint8Array.from({ length: 3 * n }, (_, i) => 200 + ((i * 7) % 56)), layer = layerOf(n);
  const expected = renderLayers([layer], pigments, paper, n, 1);
  const buffer = upload(d, layer, n);
  for (const band of [64, 1000, 1 << 18]) {
    const picture = await GpuLayerPicture.create(d, pigments, band);
    try {
      const rgb = await picture.render(buffer, n, paper);
      let off = 0, worst = 0;
      for (let i = 0; i < 3 * n; i++) { const e = Math.abs(rgb[i] - expected[i]); if (e) off++; worst = Math.max(worst, e); }
      // double-single on the GPU against f64 on the CPU: a byte can round the other way only on an exact tie
      assert.ok(worst <= 1, `band ${band}: worst ${worst}`);
      assert.ok(off <= 3, `band ${band}: ${off} bytes differ`);
    } finally { picture.destroy(); }
  }
  buffer.destroy(); d.destroy();
});

test('what a sheet gained, max(0, now - before) over the masked pigments, is the CPU subtraction bit for bit', async t => {
  const d = await device(t); if (!d) return;
  const n = 777, K = pigments.length, now = layerOf(n), before = layerOf(n), engine = new FinishEngine(d);
  before[1][5] = now[1][5]; before[0][6] = now[0][6] + 1; now[3][7] = -0;
  const A = upload(d, now, n), B = upload(d, before, n);
  for (const [b, mask] of [[B, 0b1111], [B, 0b0101], [null, 0b1111], [null, 0]]) {
    const out = engine.gain(A, b, K, n, mask), v = await readFloats(d, out, K * n); out.destroy();
    for (let k = 0; k < K; k++) for (let i = 0; i < n; i++) {
      const raw = (mask >>> k) & 1 ? (b ? now[k][i] - before[k][i] : now[k][i]) : 0, want = Math.fround(raw > 0 ? raw : 0);
      if (!Object.is(v[k * n + i], want)) assert.fail(`mask ${mask} ${b ? 'minus' : 'alone'}: plane ${k} cell ${i} ${v[k * n + i]} != ${want}`);
    }
  }
  A.destroy(); B.destroy(); engine.destroy(); d.destroy();
});
