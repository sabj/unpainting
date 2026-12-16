import test from 'node:test';
import assert from 'node:assert/strict';
import { openGpu } from '../../src/physics/gpu/stepfull.mjs';
import { ScratchPaint } from '../../demos/lab/ui/scratch-paint.js';

// The scratch paper's GPU colour against the 2D canvas it replaced: alpha 255 x (1 - exp(-3 x pigment mass)) x fade, or
// min(0.18, 0.15 x water) for the water brush, kept as a byte; the colour premultiplied by it; nothing under a UI rect.
test('scratch paint on the GPU matches the old canvas alpha within one level and cuts out UI rects', async t => {
  const { create, globals } = await import('webgpu'); Object.assign(globalThis, globals);
  let device;
  try { ({ device } = await openGpu(create([]))); } catch (error) { if (process.env.GPU_REQUIRED === '1') throw error; t.skip(error.message); return; }
  try {
    const w = 37, h = 21, n = w * h, K = 3, rnd = i => ((i * 2654435761) >>> 0) / 2 ** 32;
    const plane = (len, f) => Float32Array.from({ length: len }, (_, i) => f(i));
    const G = plane(K * n, i => rnd(i) * 0.2), P = plane(K * n, i => rnd(i + 7) * 0.1), D = plane(K * n, i => (i % 5 ? 0 : rnd(i + 3))), W = plane(n, i => rnd(i + 11) * 1.5), S = plane(3 * n, i => (i < n ? rnd(i + 13) * 0.3 : 9));
    const buf = a => { const b = device.createBuffer({ size: a.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST }); device.queue.writeBuffer(b, 0, a); return b; };
    const gs = { w, h, K, b: { G: buf(G), P: buf(P), D: buf(D), W: buf(W), S: buf(S) } };
    const paint = new ScratchPaint(device), rects = [[2, 3, 9, 6], [30, 0, 37, 21]];
    paint.bind(gs); paint.setRects(rects);
    const inRect = (x, y) => rects.some(([x0, y0, x1, y1]) => x >= x0 && x < x1 && y >= y0 && y < y1);
    for (const [colour, fade, water] of [[[200, 40, 60], 1, false], [[72, 45, 31], 0.37, false], [[120, 160, 190], 0.8, true], [[10, 10, 10], 0, false]]) {
      paint.draw(colour, fade, water);
      const rb = device.createBuffer({ size: paint.out.size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }), enc = device.createCommandEncoder();
      enc.copyBufferToBuffer(paint.out, 0, rb, 0, paint.out.size); device.queue.submit([enc.finish()]);
      await rb.mapAsync(GPUMapMode.READ); const out = new Uint32Array(rb.getMappedRange().slice(0)); rb.destroy();
      const ref = new Uint8ClampedArray(4);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const i = y * w + x;
        let mass = 0; for (let k = 0; k < K; k++) mass += G[k * n + i] + D[k * n + i] + P[k * n + i];
        ref[3] = inRect(x, y) ? 0 : 255 * (water ? Math.min(0.18, (W[i] + S[i]) * 0.15) : (1 - Math.exp(-mass * 3))) * fade;
        const v = out[y * paint.pitchBytes / 4 + x], a = v >>> 24;
        assert.ok(Math.abs(a - ref[3]) <= 1, `alpha at ${x},${y}: ${a} vs ${ref[3]}`);
        for (let c = 0; c < 3; c++) assert.ok(Math.abs(((v >>> (8 * c)) & 255) - colour[c] * a / 255) <= 0.5 + 1e-9, `colour at ${x},${y}`);
      }
    }
    paint.destroy();
  } finally { device.destroy(); }
});
