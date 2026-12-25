// A software WebGPU adapter (SwiftShader, llvmpipe) is no GPU: the GPU thread (stepfull.mjs openGpu with hardware, as
// node-host.mjs asks) and the painter's auxiliary device (aux-device.mjs) refuse one. Mock adapters, no GPU needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { softwareAdapter } from './device-health.mjs';
import { openGpu } from './stepfull.mjs';
import { openAuxGpu } from './aux-device.mjs';

delete process.env.UNPAINT_SOFTWARE_GPU; // set on GitHub, whose machines have no GPU
const LIMITS = { maxStorageBuffersPerShaderStage: 16, maxStorageBufferBindingSize: 1 << 30, maxBufferSize: 1 << 30, maxComputeWorkgroupStorageSize: 32768 };
const fakeGpu = (info, extra = {}) => {
  const asked = { devices: 0 };
  return { asked, async requestAdapter() { return { info, limits: LIMITS, features: new Set(), ...extra, async requestDevice() { asked.devices++; return { limits: LIMITS }; } }; } };
};
const SOFTWARE = [
  ['SwiftShader', { vendor: 'google', architecture: 'swiftshader', description: 'SwiftShader Device (Subzero)' }],
  ['llvmpipe', { vendor: 'mesa', architecture: '', description: 'llvmpipe (LLVM 17.0.6, 256 bits)' }],
  ['lavapipe', { vendor: 'mesa', device: 'lavapipe', description: '' }],
  ['info.isFallbackAdapter', { vendor: 'x', description: 'y', isFallbackAdapter: true }],
  ['Dawn null backend', { vendor: '', architecture: '', device: 'null-backend', description: '' }],
];
const APPLE = { vendor: 'apple', architecture: 'metal-3', device: 'apple-m5-max', description: 'Metal driver on macOS Version 27.2' };

test('software adapters are recognised; a hardware adapter is not', () => {
  for (const [what, info] of SOFTWARE) assert.equal(softwareAdapter({ info }), true, what);
  assert.equal(softwareAdapter({ info: {}, isFallbackAdapter: true }), true, 'adapter.isFallbackAdapter');
  assert.equal(softwareAdapter({ info: APPLE }), false);
  assert.equal(softwareAdapter({ info: { vendor: 'nvidia', architecture: 'ada', description: 'NVIDIA GeForce RTX 4090' } }), false);
});

test('the GPU thread (openGpu with hardware) refuses a software adapter before it asks for a device', async () => {
  for (const [what, info] of SOFTWARE) {
    const gpu = fakeGpu(info);
    await assert.rejects(openGpu(gpu, { hardware: true }), /software WebGPU adapter/, what);
    assert.equal(gpu.asked.devices, 0, `${what}: no device requested`);
  }
  const gpu = fakeGpu(APPLE), opened = await openGpu(gpu, { hardware: true });
  assert.equal(gpu.asked.devices, 1); assert.ok(opened.device);
});

test('the auxiliary device refuses a software adapter and opens on a hardware one', async () => {
  for (const [what, info] of SOFTWARE) {
    const gpu = fakeGpu(info);
    await assert.rejects(openAuxGpu(gpu), /software WebGPU adapter/, what);
    assert.equal(gpu.asked.devices, 0, `${what}: no device requested`);
  }
  await assert.rejects(openAuxGpu(fakeGpu({}, { isFallbackAdapter: true })), /software WebGPU adapter/);
  const gpu = fakeGpu(APPLE), opened = await openAuxGpu(gpu);
  assert.equal(gpu.asked.devices, 1); assert.ok(opened.device);
});

// Dawn's null backend (DAWN_FLAGS=backend=null) is a real adapter that paints nothing: refused before any device or paper
test('Dawn\'s null backend is refused by the GPU thread and by the auxiliary device, before any paper is made', async t => {
  let webgpu; try { webgpu = await import('webgpu'); } catch (e) { return t.skip(e.message); }
  Object.assign(globalThis, webgpu.globals);
  const probe = await webgpu.create(['backend=null']).requestAdapter();
  if (!probe) return t.skip('this webgpu build has no null backend');
  assert.equal(softwareAdapter(probe), true, JSON.stringify(probe.info));
  await assert.rejects(openGpu(webgpu.create(['backend=null']), { hardware: true }), /software WebGPU adapter/);
  await assert.rejects(openAuxGpu(webgpu.create(['backend=null'])), /software WebGPU adapter/);
  const { getAuxGpuDevice } = await import('./aux-device.mjs'), prior = process.env.DAWN_FLAGS;
  process.env.DAWN_FLAGS = 'backend=null';
  try { await assert.rejects(getAuxGpuDevice('on'), /software WebGPU adapter/); }
  finally { if (prior === undefined) delete process.env.DAWN_FLAGS; else process.env.DAWN_FLAGS = prior; }
});

test('UNPAINT_SOFTWARE_GPU=1 lets a software adapter through, for test machines without a GPU', async () => {
  process.env.UNPAINT_SOFTWARE_GPU = '1';
  try { for (const open of [gpu => openGpu(gpu, { hardware: true }), openAuxGpu]) { const gpu = fakeGpu(SOFTWARE[1][1]); assert.ok((await open(gpu)).device); assert.equal(gpu.asked.devices, 1); } }
  finally { delete process.env.UNPAINT_SOFTWARE_GPU; }
});
