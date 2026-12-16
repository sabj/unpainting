import test from 'node:test';
import assert from 'node:assert/strict';
import { GpuOpticalComposite } from './optical-gpu.mjs';
import { makePaperGpu } from './paper-gpu.mjs';

function device(limit, other = 'maxStorageBufferBindingSize') {
  return { limits: { maxStorageBufferBindingSize: 1e9, maxBufferSize: 1e9, [other]: limit },
    createBuffer() { assert.fail('must reject before any GPU buffer allocation'); },
    pushErrorScope() { assert.fail('must reject before pipeline creation'); } };
}
for (const limit of ['maxStorageBufferBindingSize', 'maxBufferSize']) {
  test(`optical checks matrices and pigment bindings against ${limit} upfront`, async () => {
    await assert.rejects(GpuOpticalComposite.create(device(100, limit), 2, []), /exceeds device limits/);
    await assert.rejects(GpuOpticalComposite.create(device(200, limit), 1, Array(4).fill({})), /exceeds device limits/);
  });
  test(`oversized paper is refused before GPU allocation, never made on the CPU (${limit})`, async () => {
    await assert.rejects(makePaperGpu(device(128, limit), 16, 12, { seed: 7 }), /exceeds device limits/);
  });
}
test('paper also checks knot-grid bindings larger than full-size planes', async () => {
  const options = { seed: 2, toothScale: .05 };
  await assert.rejects(makePaperGpu(device(4096), 8, 8, options), /exceed device limits/);
});
test('paper with no device is refused, never made on the CPU', async () => {
  await assert.rejects(makePaperGpu(null, 8, 8, { seed: 2 }), /no WebGPU device/);
});
