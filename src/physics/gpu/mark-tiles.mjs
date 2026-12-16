// Mark the 16x16 tiles of a rectangle wet and touched on a GpuSheet (stepfull.mjs), as the section brush's markWet does for
// the cells it paints: the steps then work there and a fix takes what was laid. For kernels that paint a sheet without
// keeping its tile lists themselves (the row brush, the pen).
const WGSL = /* wgsl */ `
struct U { tw: u32, ntiles: u32, p3: u32, x0: u32, y0: u32, x1: u32, y1: u32, pad: u32 }
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read_write> FLAGS2: array<atomic<u32>>;
@compute @workgroup_size(64)
fn mark(@builtin(global_invocation_id) id: vec3<u32>) {
  let cols = u.x1 - u.x0 + 1u; if (id.x >= cols * (u.y1 - u.y0 + 1u)) { return; }
  let t = (u.y0 + id.x / cols) * u.tw + u.x0 + id.x % cols;
  if (atomicLoad(&FLAGS2[5u * u.ntiles + 3u + t]) != 511u) { atomicStore(&FLAGS2[5u * u.ntiles + 3u + t], 511u); }
  if (u.p3 != 0u && atomicExchange(&FLAGS2[2u * u.ntiles + 1u + t], 1u) == 0u) {
    let q = atomicAdd(&FLAGS2[5u * u.ntiles + 1u], 1u); atomicStore(&FLAGS2[3u * u.ntiles + 1u + q], t);
  }
  if (atomicExchange(&FLAGS2[t], 1u) == 0u && u.p3 != 0u) {
    let q = atomicAdd(&FLAGS2[2u * u.ntiles], 1u); atomicStore(&FLAGS2[u.ntiles + q], t);
  }
}`;
const PIPES = new WeakMap();
/** Mark the tiles under `rect` ([x, y, w, h] in cells) of GpuSheet `g`, in order with what is queued after. */
export function markTiles(g, rect) {
  const d = g.device, [x, y, w, h] = rect;
  const x0 = Math.max(0, Math.floor(x / 16)), y0 = Math.max(0, Math.floor(y / 16)), x1 = Math.min(g.tw - 1, Math.floor((x + w - 1) / 16)), y1 = Math.min(g.th - 1, Math.floor((y + h - 1) / 16));
  if (!(w > 0 && h > 0) || x1 < x0 || y1 < y0) return;
  let p = PIPES.get(d); if (!p) PIPES.set(d, p = d.createComputePipeline({ label: 'mark tiles', layout: 'auto', compute: { module: d.createShaderModule({ code: WGSL }), entryPoint: 'mark' } }));
  const ub = d.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  d.queue.writeBuffer(ub, 0, new Uint32Array([g.tw, g.ntiles, g.resident ? (g.persistent ? 2 : 1) : 0, x0, y0, x1, y1, 0]));
  const enc = d.createCommandEncoder(), pass = enc.beginComputePass(); pass.setPipeline(p);
  pass.setBindGroup(0, d.createBindGroup({ layout: p.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: ub } }, { binding: 1, resource: { buffer: g.b.FLAGS2 } }] }));
  pass.dispatchWorkgroups(Math.ceil((x1 - x0 + 1) * (y1 - y0 + 1) / 64)); pass.end(); d.queue.submit([enc.finish()]);
  d.queue.onSubmittedWorkDone().then(() => ub.destroy());
}
