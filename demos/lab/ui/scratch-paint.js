// The scratch paper's colour, drawn on the GPU from its live sheet's own buffers: one colour, its opacity from the paint on
// each cell (or from the water, for the water brush), fading once the hand has gone. The page's UI regions are cut out, as
// the 2D canvas cleared them. Nothing comes back from the GPU.
const WGSL = /* wgsl */ `
struct U { w: u32, h: u32, n: u32, K: u32, rects: u32, water: u32, pitch: u32, spare: u32, colour: vec4<f32> }
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read> G: array<f32>;
@group(0) @binding(2) var<storage, read> P: array<f32>;
@group(0) @binding(3) var<storage, read> D: array<f32>;
@group(0) @binding(4) var<storage, read> W: array<f32>;
@group(0) @binding(5) var<storage, read> S: array<f32>;
@group(0) @binding(6) var<storage, read> R: array<vec4<i32>>;
@group(0) @binding(7) var<storage, read_write> OUT: array<u32>;
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) g: vec3<u32>) {
  if (g.x >= u.w || g.y >= u.h) { return; }
  let i = g.y * u.w + g.x;
  var a = 0.0;
  if (u.water == 1u) { a = min(0.18, (W[i] + S[i]) * 0.15); }
  else { var m = 0.0; for (var k = 0u; k < u.K; k++) { let j = k * u.n + i; m += G[j] + D[j] + P[j]; } a = 1.0 - exp(-m * 3.0); }
  let x = i32(g.x); let y = i32(g.y);
  for (var r = 0u; r < u.rects; r++) { let q = R[r]; if (x >= q.x && x < q.z && y >= q.y && y < q.w) { a = 0.0; break; } }
  // as the 2D canvas kept it: an 8-bit alpha, the colour premultiplied by it
  let a8 = round(clamp(a * u.colour.a, 0.0, 1.0) * 255.0);
  let rgb = vec3<u32>(round(clamp(u.colour.rgb, vec3<f32>(0.0), vec3<f32>(255.0)) * a8 / 255.0));
  OUT[g.y * u.pitch + g.x] = rgb.x | (rgb.y << 8u) | (rgb.z << 16u) | (u32(a8) << 24u);
}`;

export class ScratchPaint {
  /** `ctx` a WebGPU canvas context configured rgba8unorm, premultiplied, COPY_DST; null to fill the output buffer only. */
  constructor(device, ctx = null) {
    this.device = device; this.ctx = ctx;
    this.pipeline = device.createComputePipeline({ label: 'scratch paint', layout: 'auto', compute: { module: device.createShaderModule({ code: WGSL }), entryPoint: 'main' } });
    this.ubo = device.createBuffer({ size: 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.rects = null; this.rectCount = 0; this.out = null; this.group = null; this.gs = null;
    this.setRects([]);
  }
  /** Draw from this GpuSheet (a live sheet's engine). */
  bind(gs) {
    const { w, h } = gs, pitchBytes = Math.ceil(w * 4 / 256) * 256;
    if (!this.out || this.out.size < pitchBytes * h) { this.out?.destroy(); this.out = this.device.createBuffer({ size: pitchBytes * h, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC }); }
    Object.assign(this, { gs, w, h, pitchBytes }); this.group = null;
  }
  /** The UI regions to keep clear: [x0, y0, x1, y1) in cells. */
  setRects(list) {
    const need = Math.max(1, list.length) * 16;
    if (!this.rects || this.rects.size < need) { this.rects?.destroy(); this.rects = this.device.createBuffer({ size: Math.max(256, need * 2), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST }); this.group = null; }
    if (list.length) { const data = new Int32Array(list.length * 4); list.forEach((r, j) => data.set(r, j * 4)); this.device.queue.writeBuffer(this.rects, 0, data); }
    this.rectCount = list.length;
  }
  /** One frame: `rgb` 0..255, `alpha` the fade, `water` the water brush's look. Copied into the canvas when there is one. */
  draw(rgb, alpha, water, enc = null) {
    const d = this.device, b = this.gs.b, own = !enc;
    this.group ??= d.createBindGroup({ layout: this.pipeline.getBindGroupLayout(0), entries: [this.ubo, b.G, b.P, b.D, b.W, b.S, this.rects, this.out].map((buffer, binding) => ({ binding, resource: { buffer } })) });
    const head = new ArrayBuffer(48);
    new Uint32Array(head, 0, 8).set([this.w, this.h, this.w * this.h, this.gs.K, this.rectCount, water ? 1 : 0, this.pitchBytes / 4, 0]);
    new Float32Array(head, 32, 4).set([rgb[0], rgb[1], rgb[2], alpha]);
    d.queue.writeBuffer(this.ubo, 0, head);
    enc ??= d.createCommandEncoder();
    const pass = enc.beginComputePass(); pass.setPipeline(this.pipeline); pass.setBindGroup(0, this.group); pass.dispatchWorkgroups(Math.ceil(this.w / 8), Math.ceil(this.h / 8)); pass.end();
    if (this.ctx) {
      const texture = this.ctx.getCurrentTexture(), width = Math.min(this.w, texture.width), height = Math.min(this.h, texture.height);
      if (width && height) enc.copyBufferToTexture({ buffer: this.out, bytesPerRow: this.pitchBytes, rowsPerImage: this.h }, { texture }, { width, height });
    }
    if (own) d.queue.submit([enc.finish()]);
  }
  /** The canvas cleared. */
  clear() {
    if (!this.ctx) return;
    const enc = this.device.createCommandEncoder();
    enc.beginRenderPass({ colorAttachments: [{ view: this.ctx.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] }] }).end();
    this.device.queue.submit([enc.finish()]);
  }
  destroy() { this.out?.destroy(); this.rects?.destroy(); this.ubo.destroy(); }
}
