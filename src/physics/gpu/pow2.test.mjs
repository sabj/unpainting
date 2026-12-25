// A GPU may round exp2. An M1's (GitHub's Mac) is off in the last place at half the whole numbers: a puddle's mean scaled by it
// never balanced, and the painting stopped with "drying pressure did not converge". The kernels build 2^k from its bits.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { openGpu } from './stepfull.mjs';

const dir = new URL('./', import.meta.url), sources = fs.readdirSync(dir).filter(f => /wgsl/.test(f) && !f.includes('.test.')).map(f => [f, fs.readFileSync(new URL(f, dir), 'utf8').replace(/\/\/[^\n]*/g, '')]);

test('no kernel takes a power of two from exp2', () => {
  for (const [file, text] of sources) assert.doesNotMatch(text, /\bexp2\s*\(/, file);
});

test('2 to a whole power is exact on this GPU, in every kernel that has it', async t => {
  let device;
  try { const w = await import('webgpu'); Object.assign(globalThis, w.globals); ({ device } = await openGpu(w.create([]), { hardware: true })); }
  catch (e) { if (process.env.GPU_REQUIRED === '1') throw e; t.skip(`GPU unavailable: ${e.message}`); return; }
  try {
    const kernels = sources.map(([file, text]) => [file, /fn pow2\([^\n]*/.exec(text)?.[0]]).filter(([, fn]) => fn);
    assert.equal(kernels.length, 3);
    for (const [file, fn] of kernels) {
      const module = device.createShaderModule({ code: `@group(0) @binding(0) var<storage, read_write> v: array<f32>;\n${fn}\n@compute @workgroup_size(1) fn f(@builtin(global_invocation_id) id: vec3<u32>) { v[id.x] = pow2(i32(v[id.x])); }` });
      const pipe = device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'f' } }), powers = Float32Array.from({ length: 254 }, (_, i) => i - 126);
      const buf = device.createBuffer({ size: powers.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC }), out = device.createBuffer({ size: powers.byteLength, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(buf, 0, powers);
      const enc = device.createCommandEncoder(), pass = enc.beginComputePass();
      pass.setPipeline(pipe); pass.setBindGroup(0, device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: buf } }] })); pass.dispatchWorkgroups(powers.length); pass.end();
      enc.copyBufferToBuffer(buf, 0, out, 0, powers.byteLength); device.queue.submit([enc.finish()]); await out.mapAsync(GPUMapMode.READ);
      assert.deepEqual([...new Float32Array(out.getMappedRange())], [...powers].map(k => 2 ** k), file);
    }
  } finally { device.destroy(); }
});
