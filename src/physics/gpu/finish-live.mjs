// The finish (finish-gpu.mjs: the sheet drawn at twice its resolution, the paper's grain under the paint) of a live sheet,
// from its GPU buffers. The top dried layer and the wet paint go in as layers, over the composer's base (the paper and the
// older layers, at the sheet's resolution) and under the pencil's graphite. Paint Lab shows it, brought back to the
// sheet's size, as the smooth view of a dry sheet: nothing comes back from the GPU for that. Saving a picture reads the
// fine one back once.
import { renderSubgridLayersGpu } from './finish-gpu.mjs';
import { finishReliefAndGrainGpu, fineDeltaZFromHeightGpu } from './paper-gpu.mjs';
import { SUBCELL_GAIN } from '../subcell-grain.mjs';

const N = 2;
const WGSL = /* wgsl */ `
struct U { w: u32, h: u32, n: u32, k: u32, slot: u32, pitch: u32, p0: u32, p1: u32 }
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read> SRC: array<f32>;
@group(0) @binding(2) var<storage, read> SRC2: array<f32>;
@group(0) @binding(3) var<storage, read> SRC3: array<f32>;
@group(0) @binding(4) var<storage, read_write> DST: array<u32>;
fn clampByte(v: f32) -> u32 { if (v <= 0.0) { return 0u; } if (v >= 255.0) { return 255u; } return u32(floor(v + 0.5)); }
// the fine grid's bilinear sample position along one axis (export.js upsampleBaseRgb)
fn axis(x: u32, size: u32) -> vec3<f32> {
  let v = min(f32(size - 1u), max(0.0, (f32(x) + 0.5) / ${N}.0 - 0.5)); let i0 = floor(v);
  return vec3<f32>(i0, min(f32(size - 1u), i0 + 1.0), v - i0);
}
// the base's reflectance (n x 3, SRC) at the fine grid, as bytes packed four to a word
@compute @workgroup_size(256)
fn base_up(@builtin(global_invocation_id) id: vec3<u32>) {
  let fw = u.w * ${N}u; let total = fw * u.h * ${N}u * 3u; let word = id.x + id.y * 65535u * 256u;
  if (word * 4u >= total) { return; }
  var packed = 0u;
  for (var j = 0u; j < 4u; j++) {
    let b = word * 4u + j; if (b >= total) { break; }
    let px = b / 3u; let c = b % 3u; let ax = axis(px % fw, u.w); let ay = axis(px / fw, u.h);
    let r0 = u32(ay.x) * u.w; let r1 = u32(ay.y) * u.w;
    let a = SRC[(r0 + u32(ax.x)) * 3u + c] * (1.0 - ax.z) + SRC[(r0 + u32(ax.y)) * 3u + c] * ax.z;
    let bb = SRC[(r1 + u32(ax.x)) * 3u + c] * (1.0 - ax.z) + SRC[(r1 + u32(ax.y)) * 3u + c] * ax.z;
    packed |= clampByte((a * (1.0 - ay.z) + bb * ay.z) * 255.0) << (8u * j);
  }
  DST[word] = packed;
}
// the graphite (SRC, n) as the transmittance exp(-0.9 g) at the fine grid, three floats a fine pixel
@compute @workgroup_size(256)
fn ink_ratio(@builtin(global_invocation_id) id: vec3<u32>) {
  let fw = u.w * ${N}u; let px = id.x + id.y * 65535u * 256u; if (px >= fw * u.h * ${N}u) { return; }
  let ax = axis(px % fw, u.w); let ay = axis(px / fw, u.h); let r0 = u32(ay.x) * u.w; let r1 = u32(ay.y) * u.w;
  let g = (SRC[r0 + u32(ax.x)] * (1.0 - ax.z) + SRC[r0 + u32(ax.y)] * ax.z) * (1.0 - ay.z) + (SRC[r1 + u32(ax.x)] * (1.0 - ax.z) + SRC[r1 + u32(ax.y)] * ax.z) * ay.z;
  let r = bitcast<u32>(exp(-g * 0.9));
  DST[3u * px] = r; DST[3u * px + 1u] = r; DST[3u * px + 2u] = r;
}
// the wet paint of pigment k (G + D + P, where positive) into layer slot u.slot
@compute @workgroup_size(256)
fn wet_plane(@builtin(global_invocation_id) id: vec3<u32>) {
  let i = id.x + id.y * 65535u * 256u; if (i >= u.n) { return; }
  let v = SRC[u.k * u.n + i] + SRC2[u.k * u.n + i] + SRC3[u.k * u.n + i];
  DST[u.slot * u.n + i] = bitcast<u32>(select(0.0, v, v > 0.0));
}
// packed RGB bytes (SRC as words) into the composer's frame (RGBA rows at u.pitch words)
@compute @workgroup_size(8, 8)
fn present(@builtin(global_invocation_id) g: vec3<u32>) {
  if (g.x >= u.w || g.y >= u.h) { return; }
  let i = g.y * u.w + g.x; var rgb = vec3<u32>();
  for (var c = 0u; c < 3u; c++) { let b = 3u * i + c; rgb[c] = (bitcast<u32>(SRC[b / 4u]) >> (8u * (b % 4u))) & 255u; }
  DST[g.y * u.pitch + g.x] = rgb.x | (rgb.y << 8u) | (rgb.z << 16u) | (255u << 24u);
}`;

export class FinishLive {
  constructor(device) {
    const d = this.device = device, module = d.createShaderModule({ code: WGSL });
    this.p = Object.fromEntries(['base_up', 'ink_ratio', 'wet_plane', 'present'].map(e => [e, d.createComputePipeline({ label: 'finish-live ' + e, layout: 'auto', compute: { module, entryPoint: e } })]));
    this.blank = d.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE });
  }
  /** The fine grain (zref - z per unit) of `paper`, made once on the GPU and kept there. */
  async grain(paper, w, h) {
    if (this.dz && this.dzPaper === paper) return this.dz;
    this.dz?.destroy(); this.dz = null;
    const d = this.device;
    if (paper.reliefOf && paper.mmPerCell > 0) {
      const { heightBuffer, deltaZBuffer } = await finishReliefAndGrainGpu(d, w * N, h * N, paper.mmPerCell / N, N, { ...paper.reliefOf, resident: true });
      const releaseHeight = () => heightBuffer.destroy();
      d.queue.onSubmittedWorkDone().then(releaseHeight, releaseHeight);
      this.dz = deltaZBuffer;
    } else {
      this.dz = await fineDeltaZFromHeightGpu(d, paper.height, w, h, N, paper.hollowUnit || 1, { resident: true });
    }
    this.dzPaper = paper;
    return this.dz;
  }
  pass(enc, name, U, src, dst, count, src2 = this.blank, src3 = this.blank) {
    const d = this.device, ub = d.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    d.queue.writeBuffer(ub, 0, new Uint32Array([...U, 0, 0, 0, 0, 0, 0, 0, 0].slice(0, 8)));
    const pass = enc.beginComputePass(); pass.setPipeline(this.p[name]);
    pass.setBindGroup(0, d.createBindGroup({ layout: this.p[name].getBindGroupLayout(0), entries: [ub, src, src2, src3, dst].map((buffer, binding) => ({ binding, resource: { buffer } })).filter(e => name === 'wet_plane' || (e.binding !== 2 && e.binding !== 3)) }));
    if (name === 'present') pass.dispatchWorkgroups(Math.ceil(U[0] / 8), Math.ceil(U[1] / 8));
    else { const g = Math.ceil(count / 256); pass.dispatchWorkgroups(Math.min(g, 65535), Math.ceil(g / 65535)); }
    pass.end(); d.queue.onSubmittedWorkDone().then(() => ub.destroy());
  }
  /** Render `live` (live-sheet.mjs). `coarse`: brought back to the sheet's size (for display); else the fine picture. `onOutput(enc, packed)` takes the packed RGB. */
  async render(live, coarse, onOutput) {
    const g = live.gpu, { w, h } = live.sheet, n = w * h, b = g.b, K = g.K, comp = live.composer;
    const bits = m => Array.from({ length: K }, (_, k) => k).filter(k => (m >>> k) & 1);
    const layers = [];
    if (g.hasTop) { const ks = bits(live.topBits); layers.push({ ks, fill: (enc, dst) => ks.forEach((k, s) => enc.copyBufferToBuffer(b.TOP, k * n * 4, dst, s * n * 4, n * 4)) }); }
    const wet = bits(live.wetBits);
    layers.push({ ks: wet, fill: (enc, dst) => wet.forEach((k, s) => this.pass(enc, 'wet_plane', [w, h, n, k, s], b.G, dst, n, b.D, b.P)) });
    await renderSubgridLayersGpu({
      device: this.device, sheetLayers: [], gpuLayers: layers, pigments: live.sheet.pigments, paper: live.sheet.paper,
      deltaZBuffer: await this.grain(live.sheet.paper, w, h), W2: w, H2: h, N, gain: SUBCELL_GAIN, edges: true, wantCoarse: coarse,
      fbaseGpu: (enc, dst) => this.pass(enc, 'base_up', [w, h, n], comp.base, dst, Math.ceil(n * N * N * 3 / 4)),
      inkRatioGpu: (enc, dst) => this.pass(enc, 'ink_ratio', [w, h, n], comp.gr, dst, n * N * N),
      onOutput,
    });
  }
  /** The smooth view of a dry sheet into the composer's frame, and into `ctx` when given. */
  async show(live, ctx = null) {
    const comp = live.composer, { w, h } = live.sheet;
    await this.render(live, true, (enc, packed) => {
      this.pass(enc, 'present', [w, h, w * h, 0, 0, comp.pitch], packed, comp.out, 0);
      if (ctx) enc.copyBufferToTexture({ buffer: comp.out, bytesPerRow: comp.pitchBytes, rowsPerImage: h }, { texture: ctx.getCurrentTexture() }, { width: w, height: h });
    });
  }
  /** The fine picture, read back once: { rgba, width, height }. */
  async picture(live) {
    const d = this.device, { w, h } = live.sheet, FW = w * N, FH = h * N, bytes = Math.ceil(FW * FH * 3 / 4) * 4;
    const rb = d.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    await this.render(live, false, (enc, packed) => enc.copyBufferToBuffer(packed, 0, rb, 0, bytes));
    await rb.mapAsync(GPUMapMode.READ); const rgb = new Uint8Array(rb.getMappedRange().slice(0)); rb.destroy();
    const rgba = new Uint8ClampedArray(FW * FH * 4);
    for (let i = 0; i < FW * FH; i++) { rgba[4 * i] = rgb[3 * i]; rgba[4 * i + 1] = rgb[3 * i + 1]; rgba[4 * i + 2] = rgb[3 * i + 2]; rgba[4 * i + 3] = 255; }
    return { rgba, width: FW, height: FH };
  }
  destroy() { this.dz?.destroy(); this.blank.destroy(); }
}
