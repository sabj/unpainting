import test from 'node:test';
import assert from 'node:assert/strict';
import { openGpu } from '../../src/physics/gpu/stepfull.mjs';
import { StandingCounter } from '../../demos/lab/strokes/standing-gpu.js';

// The GPU count of standing water against the CPU check (W > 1e-3 on the float32 plane), on values at the threshold.
test('standing water counted on the GPU equals the CPU count, at the 1e-3 boundary too', async t => {
  const { create, globals } = await import('webgpu'); Object.assign(globalThis, globals);
  let device;
  try { ({ device } = await openGpu(create([]))); } catch (error) { if (process.env.GPU_REQUIRED === '1') throw error; t.skip(error.message); return; }
  try {
    const below = new Float32Array([0.001]); below[0] = Math.fround(0.001) - 1e-10;   // the float32 under 0.001
    const edge = [0, -1, 0.001, Math.fround(0.001), below[0], 0.0011, 0.2, 9, NaN, 1e-3 + 1e-12, 5e-4];
    for (const n of [1, 11, 255, 256, 257, 70001, 600000]) {
      const W = new Float32Array(n + 7);   // the plane's buffer may be larger than the cells counted
      for (let i = 0; i < W.length; i++) W[i] = i < edge.length ? edge[i] : ((i * 2654435761) % 1000) / 500000;
      W.fill(1, n);
      let cpu = 0; for (let i = 0; i < n; i++) if (W[i] > 1e-3) cpu++;
      const buffer = device.createBuffer({ size: W.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(buffer, 0, W);
      const counter = new StandingCounter(device);
      assert.equal(await counter.standing(buffer, n), cpu, `n ${n}`);
      assert.equal(await counter.standing(buffer, n), cpu, `n ${n}, counted again`);
      counter.destroy(); buffer.destroy();
    }
  } finally { device.destroy(); }
});
