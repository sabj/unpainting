// The pencil (pencil.mjs pencilStroke) on the GPU: graphite shaved onto the fibres a worn point rests on, dust settling
// into the hollows under it, the point wearing as it goes. One workgroup walks the stroke's samples in order (each one's
// cone of cells is shared out among its threads, with the highest fibre, the graphite shaved and the hollow found by
// reduction), so a sample sees what the samples before it laid, as on the CPU. The samples' positions are planned on the
// CPU (planPencil); the graphite (G), its loose share and the crushed tooth stay on the GPU, and so does the point's
// wear (facet) and dust, in a small buffer a pencil keeps.
const WGSL = /* wgsl */ `
struct U { w: u32, h: u32, count: u32, pad: u32, point: f32, soft: f32, wear: f32, dustiness: f32 }
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read_write> G: array<f32>;
@group(0) @binding(2) var<storage, read_write> LOOSE: array<f32>;
@group(0) @binding(3) var<storage, read_write> CRUSH: array<f32>;
@group(0) @binding(4) var<storage, read> HEIGHT: array<f32>;
@group(0) @binding(5) var<storage, read> TOOTH: array<f32>;
@group(0) @binding(6) var<storage, read> S: array<f32>;          // x, y, p, step, tx, ty a sample
@group(0) @binding(7) var<storage, read_write> STATE: array<f32>; // facet, dust
var<workgroup> top: array<f32, 256>;
var<workgroup> sumA: array<f32, 256>;
var<workgroup> sumB: array<f32, 256>;
@compute @workgroup_size(256)
fn pencil(@builtin(local_invocation_index) li: u32) {
  let w = i32(u.w); let h = i32(u.h);
  for (var q = 0u; q < u.count; q++) {
    let x = S[6u * q]; let y = S[6u * q + 1u]; let p = S[6u * q + 2u]; let step = S[6u * q + 3u]; let tx = S[6u * q + 4u]; let ty = S[6u * q + 5u];
    let facet = STATE[0];
    let r = u.point * (0.55 + 0.5 * p) + sqrt(facet); let R = i32(ceil(r + 1.0));
    let ya = i32(floor(y - f32(R))); let xa = i32(floor(x - f32(R)));
    let side = i32(ceil(x + f32(R))) - xa + 1; let rows = i32(ceil(y + f32(R))) - ya + 1; let cells = u32(side * rows);
    // the highest fibre under the cone
    var hi = -3.0e38;
    for (var c = li; c < cells; c += 256u) {
      let xx = xa + i32(c) % side; let yy = ya + i32(c) / side;
      if (xx < 0 || yy < 0 || xx >= w || yy >= h) { continue; }
      let cover = min(1.0, r + 0.5 - length(vec2<f32>(f32(xx) + 0.5 - x, f32(yy) + 0.5 - y))); if (cover <= 0.0) { continue; }
      let i = u32(yy * w + xx); hi = max(hi, 0.8 * HEIGHT[i] + 0.2 * TOOTH[i] - CRUSH[i]);
    }
    top[li] = hi; workgroupBarrier();
    for (var s = 128u; s > 0u; s /= 2u) { if (li < s) { top[li] = max(top[li], top[li + s]); } workgroupBarrier(); }
    let peak = workgroupUniformLoad(&top[0]);
    if (peak < -1.0e38) { continue; }   // no cell under the cone: nothing happens, the point does not wear
    // the face rests on the highest fibre and sinks with pressure; a sharp point is narrow enough to follow the ground
    let sink = p * (0.12 + 0.3 * u.soft) + 0.2 / (1.0 + 3.0 * sqrt(facet)); let face = peak - sink;
    var shaved = 0.0; var hollow = 0.0; var low = 0u; var nth = 0u;   // low: which of this thread's cells lay below the face
    for (var c = li; c < cells; c += 256u) {
      nth++;
      let xx = xa + i32(c) % side; let yy = ya + i32(c) / side;
      if (xx < 0 || yy < 0 || xx >= w || yy >= h) { continue; }
      let cover = min(1.0, r + 0.5 - length(vec2<f32>(f32(xx) + 0.5 - x, f32(yy) + 0.5 - y))); if (cover <= 0.0) { continue; }
      let i = u32(yy * w + xx); let ground = 0.8 * HEIGHT[i] + 0.2 * TOOTH[i] - CRUSH[i]; let proud = ground - face;
      if (proud <= 0.0) { hollow += cover; low |= 1u << (nth - 1u); continue; }
      let room = max(0.0, 1.0 - G[i] / (0.45 + 0.55 * u.soft));
      let ux = min(w - 1, max(0, i32(floor(f32(xx) - tx + 0.5)))); let uy = min(h - 1, max(0, i32(floor(f32(yy) - ty + 0.5))));
      let rise = HEIGHT[i] - HEIGHT[u32(uy * w + ux)];
      let bite = (1.0 + 4.0 * max(0.0, rise)) * max(0.2, 1.0 - 3.0 * max(0.0, -rise));
      let add = 0.25 * min(1.0, proud * 4.0) * (0.25 + p) * (0.3 + u.soft) * step * cover * room * bite;
      G[i] += add; LOOSE[i] += add * (0.35 - 0.25 * p); shaved += add;
      CRUSH[i] = min(0.3, CRUSH[i] + 0.012 * p * p * p * step * cover);
    }
    sumA[li] = shaved; sumB[li] = hollow; workgroupBarrier();
    for (var s = 128u; s > 0u; s /= 2u) { if (li < s) { sumA[li] += sumA[li + s]; sumB[li] += sumB[li + s]; } workgroupBarrier(); }
    let shavedAll = sumA[0]; let hollowAll = sumB[0];
    // dust dragged on the face settles into the hollows under it; a full hollow takes no more
    let dust = STATE[1] + shavedAll * u.dustiness;
    var dropped = 0.0;
    if (hollowAll > 0.0 && dust > 0.0) {
      let drop = dust * 0.12 * min(1.0, hollowAll / 3.0); var mth = 0u;
      for (var c = li; c < cells; c += 256u) {
        mth++;
        if ((low & (1u << (mth - 1u))) == 0u) { continue; }
        let xx = xa + i32(c) % side; let yy = ya + i32(c) / side;
        let cover = min(1.0, r + 0.5 - length(vec2<f32>(f32(xx) + 0.5 - x, f32(yy) + 0.5 - y)));
        let i = u32(yy * w + xx);
        let qd = min(drop * cover / hollowAll, max(0.0, 1.5 - G[i])); G[i] += qd; LOOSE[i] += qd; dropped += qd;
      }
    }
    workgroupBarrier();
    sumA[li] = dropped; workgroupBarrier();
    for (var s = 128u; s > 0u; s /= 2u) { if (li < s) { sumA[li] += sumA[li + s]; } workgroupBarrier(); }
    if (li == 0u) { STATE[1] = dust - sumA[0]; STATE[0] = facet + shavedAll * u.wear * (0.4 + u.soft); }
    storageBarrier(); workgroupBarrier();
  }
}`;

/** The samples pencil.mjs pencilStroke visits along `path`: x, y, pressure, step, and the direction, six floats each. */
function planPencil(path, spacing = 0.5) {
  const out = [];
  for (let k = 1; k < path.length; k++) {
    const a = path[k - 1], b = path[k], L = Math.hypot(b.x - a.x, b.y - a.y), m = Math.max(1, Math.ceil(L / spacing));
    for (let q = 0; q < m; q++) {
      const u = q / m;
      out.push(a.x + (b.x - a.x) * u, a.y + (b.y - a.y) * u, (a.p ?? 0.5) + ((b.p ?? 0.5) - (a.p ?? 0.5)) * u, L / m, (b.x - a.x) / (L || 1), (b.y - a.y) / (L || 1));
    }
  }
  return new Float32Array(out);
}

export class PencilGpu {
  constructor(device, { w, h, height, tooth }) {
    const d = this.device = device, n = w * h, field = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC;
    Object.assign(this, { w, h, n });
    this.pipeline = d.createComputePipeline({ label: 'pencil', layout: 'auto', compute: { module: d.createShaderModule({ code: WGSL }), entryPoint: 'pencil' } });
    this.uniform = d.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const put = a => { const b = d.createBuffer({ size: n * 4, usage: field }); d.queue.writeBuffer(b, 0, Float32Array.from(a)); return b; };
    this.height = put(height); this.tooth = put(tooth);
    this.loose = d.createBuffer({ size: n * 4, usage: field }); this.crush = d.createBuffer({ size: n * 4, usage: field });
  }
  /** A pencil's wear and dust, kept on the GPU from its first stroke. */
  state(pencil) {
    if (!pencil._gpuState || pencil._gpuState.device !== this.device) {
      const buffer = this.device.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
      this.device.queue.writeBuffer(buffer, 0, new Float32Array([pencil.facet, pencil.dust, 0, 0]));
      pencil._gpuState = { device: this.device, buffer };
    }
    return pencil._gpuState.buffer;
  }
  /** Draw `pencil` along `path` into the graphite buffer `G` (n floats). */
  stroke(G, pencil, path, { spacing = 0.5 } = {}) {
    const samples = planPencil(path, spacing), count = samples.length / 6;
    if (!count) return;
    const d = this.device, raw = new ArrayBuffer(32), U = new Uint32Array(raw), F = new Float32Array(raw);
    U.set([this.w, this.h, count, 0]); F.set([pencil.point, 1 - pencil.hardness, pencil.wear, pencil.dustiness], 4);
    d.queue.writeBuffer(this.uniform, 0, raw);
    const S = d.createBuffer({ size: samples.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST }); d.queue.writeBuffer(S, 0, samples);
    const enc = d.createCommandEncoder(), pass = enc.beginComputePass();
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, d.createBindGroup({ layout: this.pipeline.getBindGroupLayout(0), entries: [this.uniform, G, this.loose, this.crush, this.height, this.tooth, S, this.state(pencil)].map((buffer, binding) => ({ binding, resource: { buffer } })) }));
    pass.dispatchWorkgroups(1); pass.end(); d.queue.submit([enc.finish()]);
    d.queue.onSubmittedWorkDone().then(() => S.destroy());
  }
  destroy() { for (const b of [this.uniform, this.height, this.tooth, this.loose, this.crush]) b.destroy(); }
}
