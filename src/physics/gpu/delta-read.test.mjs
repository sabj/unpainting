import test from 'node:test';
import assert from 'node:assert/strict';
import { openGpu } from './stepfull.mjs';
import { DeltaRead } from './delta-read.mjs';

test('changed-tile reads leave the host copy equal to the GPU planes, bit for bit, reading only changed tiles', async t => {
  const { create, globals } = await import('webgpu'); Object.assign(globalThis, globals);
  let device;
  try { ({ device } = await openGpu(create([]))); } catch (error) { if (process.env.GPU_REQUIRED === '1') throw error; t.skip(error.message); return; }
  const w = 53, h = 37, K = 4, n = w * h, live = new Float32Array(K * n), host = new Float32Array(K * n);
  const src = device.createBuffer({ size: live.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  const delta = new DeltaRead(device, w, h, K);
  let seed = 7; const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
  try {
    for (let round = 0; round < 6; round++) {
      const edits = round === 0 ? 0 : round === 1 ? K * n : 20;
      for (let e = 0; e < edits; e++) live[Math.floor(rnd() * K * n)] = round === 3 && e % 2 ? -0 : Math.fround(rnd() - 0.2);
      if (round === 4) live[5] = NaN;
      device.queue.writeBuffer(src, 0, live);
      const ks = round === 5 ? [1, 3] : [0, 1, 2, 3], enc = device.createCommandEncoder();
      delta.encode(enc, src, 0, 'p', ks); device.queue.submit([enc.finish()]);
      const bytes = await delta.read(host, ks);
      for (const k of ks) assert.deepEqual(new Uint32Array(host.buffer, k * n * 4, n), new Uint32Array(live.buffer, k * n * 4, n), `round ${round} plane ${k}`);
      if (round === 0) assert.equal(bytes, 4, 'nothing changed, nothing but the count came down');
      if (round === 2) assert.ok(bytes < 21 * 1024 + 256, `20 edits read ${bytes} bytes`);
    }
  } finally { delta.destroy(); src.destroy(); device.destroy(); }
});
