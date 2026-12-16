// Standing water on a GPU sheet, counted there: the cells whose water (the engine's W plane, n floats) is above 1e-3. Only
// the count comes back (4 bytes), not the plane. `W >= 0.001` on the float32 value is the CPU check `W > 1e-3` exactly:
// 0.001 rounds up to the float32 0.0010000000475 and the float32 below it is under 1e-3.
const WGSL = /* wgsl */ `
@group(0) @binding(0) var<storage, read> W: array<f32>;
@group(0) @binding(1) var<storage, read_write> count: atomic<u32>;
@group(0) @binding(2) var<uniform> n: vec4<u32>;
var<workgroup> local: atomic<u32>;
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) g: vec3<u32>, @builtin(local_invocation_index) l: u32, @builtin(num_workgroups) groups: vec3<u32>) {
  var c = 0u;
  for (var i = g.x; i < n.x; i += groups.x * 256u) { if (W[i] >= 0.001) { c += 1u; } }
  if (c > 0u) { atomicAdd(&local, c); }
  workgroupBarrier();
  if (l == 0u) { let t = atomicLoad(&local); if (t > 0u) { atomicAdd(&count, t); } }
}`;

export class StandingCounter {
  constructor(device) {
    const d = this.device = device;
    this.pipeline = d.createComputePipeline({ label: 'standing water', layout: 'auto', compute: { module: d.createShaderModule({ code: WGSL }), entryPoint: 'main' } });
    this.count = d.createBuffer({ size: 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
    this.rb = d.createBuffer({ size: 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    this.ubo = d.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.groups = new WeakMap();
  }
  /** The count over the first `n` floats of `W` (a storage buffer), once the work already submitted has run. */
  async standing(W, n) {
    const d = this.device;
    let group = this.groups.get(W);
    if (!group) { group = d.createBindGroup({ layout: this.pipeline.getBindGroupLayout(0), entries: [W, this.count, this.ubo].map((buffer, binding) => ({ binding, resource: { buffer } })) }); this.groups.set(W, group); }
    d.queue.writeBuffer(this.ubo, 0, new Uint32Array([n, 0, 0, 0]));
    const enc = d.createCommandEncoder();
    enc.clearBuffer(this.count);
    const pass = enc.beginComputePass(); pass.setPipeline(this.pipeline); pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(Math.max(1, Math.min(1024, Math.ceil(n / 256)))); pass.end();
    enc.copyBufferToBuffer(this.count, 0, this.rb, 0, 4); d.queue.submit([enc.finish()]);
    await this.rb.mapAsync(GPUMapMode.READ);
    const c = new Uint32Array(this.rb.getMappedRange())[0]; this.rb.unmap();
    return c;
  }
  destroy() { this.count.destroy(); this.rb.destroy(); this.ubo.destroy(); }
}
