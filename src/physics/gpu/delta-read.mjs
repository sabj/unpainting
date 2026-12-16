// Changed-tile readback. The GPU keeps a mirror of planes the host already holds; one pass compares each 16x16 tile of
// the live planes with the mirror (bit for bit, so -0 and NaN count), and only the tiles that differ come down, packed,
// with their ids. The host patches its copy with them, so it ends equal to a full read: no value is rounded or summed.
const SOURCE = `
struct Params { w: u32, h: u32, tilesX: u32, ntiles: u32, srcBase: u32, mirrorBase: u32, n: u32, pad: u32 }
@group(0) @binding(0) var<storage, read> src: array<u32>;
@group(0) @binding(1) var<storage, read_write> mirror: array<u32>;
@group(0) @binding(2) var<storage, read_write> list: array<atomic<u32>>;
@group(0) @binding(3) var<storage, read_write> packed: array<u32>;
@group(0) @binding(4) var<storage, read> planes: array<u32>;
@group(0) @binding(5) var<uniform> P: Params;
var<workgroup> differs: atomic<u32>;
var<workgroup> slot: u32;
@compute @workgroup_size(16, 16)
fn delta(@builtin(workgroup_id) wg: vec3<u32>, @builtin(local_invocation_id) lid: vec3<u32>, @builtin(local_invocation_index) li: u32) {
  let x = wg.x * 16u + lid.x; let y = wg.y * 16u + lid.y; let k = planes[wg.z];
  let inside = x < P.w && y < P.h;
  var v = 0u; var at = 0u;
  if (li == 0u) { atomicStore(&differs, 0u); }
  workgroupBarrier();
  if (inside) {
    at = k * P.n + y * P.w + x; v = src[P.srcBase + at];
    if (v != mirror[at]) { atomicStore(&differs, 1u); }
  }
  workgroupBarrier();
  if (li == 0u) {
    var s = 0xffffffffu;
    if (atomicLoad(&differs) != 0u) { s = atomicAdd(&list[0], 1u); atomicStore(&list[1u + s], wg.z * P.ntiles + wg.y * P.tilesX + wg.x); }
    slot = s;
  }
  let s = workgroupUniformLoad(&slot);
  if (s == 0xffffffffu) { return; }
  packed[s * 256u + li] = v;
  if (inside) { mirror[at] = v; }
}`;

export class DeltaRead {
  /** A reader for K planes of n cells (a w x h sheet) held at `srcBase` floats into source buffers. */
  constructor(device, w, h, K) {
    Object.assign(this, { device, w, h, K, n: w * h, tilesX: Math.ceil(w / 16), tilesY: Math.ceil(h / 16) });
    this.ntiles = this.tilesX * this.tilesY;
    const module = device.createShaderModule({ code: SOURCE });
    this.pipeline = device.createComputePipeline({ label: 'delta-read', layout: 'auto', compute: { module, entryPoint: 'delta' } });
    const S = GPUBufferUsage;
    this.list = device.createBuffer({ size: Math.ceil((1 + K * this.ntiles) * 4 / 16) * 16, usage: S.STORAGE | S.COPY_SRC | S.COPY_DST });
    this.packed = device.createBuffer({ size: K * this.ntiles * 1024, usage: S.STORAGE | S.COPY_SRC });
    this.planes = device.createBuffer({ size: 64, usage: S.STORAGE | S.COPY_DST });
    this.params = device.createBuffer({ size: 32, usage: S.UNIFORM | S.COPY_DST });
    this.countRb = device.createBuffer({ size: 4, usage: S.MAP_READ | S.COPY_DST });
    this.rb = null; this.mirrors = new Map(); this.groups = new Map();
  }
  mirror(name) {
    let m = this.mirrors.get(name);
    if (!m) { m = this.device.createBuffer({ size: this.K * this.n * 4, usage: GPUBufferUsage.STORAGE }); this.mirrors.set(name, m); }
    return m;
  }
  /** Encode the compare of planes `ks` of `src` (from float `srcBase`) against mirror `name`. Run it with read(). */
  encode(enc, src, srcBase, name, ks) {
    if (!ks.length) return false;
    const d = this.device;
    enc.clearBuffer(this.list, 0, 4);
    d.queue.writeBuffer(this.planes, 0, Uint32Array.from(ks));
    d.queue.writeBuffer(this.params, 0, Uint32Array.of(this.w, this.h, this.tilesX, this.ntiles, srcBase, 0, this.n, 0));
    const key = `${name}`;
    let group = this.groups.get(key);
    if (!group || group.src !== src) {
      group = { src, bg: d.createBindGroup({ layout: this.pipeline.getBindGroupLayout(0), entries: [src, this.mirror(name), this.list, this.packed, this.planes, this.params].map((buffer, binding) => ({ binding, resource: { buffer } })) }) };
      this.groups.set(key, group);
    }
    const pass = enc.beginComputePass();
    pass.setPipeline(this.pipeline); pass.setBindGroup(0, group.bg); pass.dispatchWorkgroups(this.tilesX, this.tilesY, ks.length); pass.end();
    enc.copyBufferToBuffer(this.list, 0, this.countRb, 0, 4);
    return true;
  }
  /** After the encoder holding encode() is submitted: patch `out` (K planes of n floats, host copy of the mirror). Returns bytes read. */
  async read(out, ks) {
    const d = this.device;
    await this.countRb.mapAsync(GPUMapMode.READ);
    const count = new Uint32Array(this.countRb.getMappedRange())[0]; this.countRb.unmap();
    if (!count) return 4;
    const listBytes = Math.ceil((1 + count) * 4 / 16) * 16, bytes = listBytes + count * 1024;
    if (!this.rb || this.rb.size < bytes) { this.rb?.destroy(); this.rb = d.createBuffer({ size: Math.max(bytes, 1 << 20), usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }); }
    const enc = d.createCommandEncoder();
    enc.copyBufferToBuffer(this.list, 0, this.rb, 0, listBytes);
    enc.copyBufferToBuffer(this.packed, 0, this.rb, listBytes, count * 1024);
    d.queue.submit([enc.finish()]);
    await this.rb.mapAsync(GPUMapMode.READ, 0, bytes);
    try {
      const raw = this.rb.getMappedRange(0, bytes), ids = new Uint32Array(raw, 4, count), vals = new Float32Array(raw, listBytes, count * 256);
      const { w, h, n, tilesX, ntiles } = this;
      for (let s = 0; s < count; s++) {
        const id = ids[s], z = Math.floor(id / ntiles), t = id - z * ntiles, tx = t % tilesX, ty = (t - tx) / tilesX, k = ks[z];
        const x0 = tx * 16, y0 = ty * 16, rw = Math.min(16, w - x0), rh = Math.min(16, h - y0), base = k * n;
        for (let r = 0; r < rh; r++) out.set(vals.subarray(s * 256 + r * 16, s * 256 + r * 16 + rw), base + (y0 + r) * w + x0);
      }
    } finally { this.rb.unmap(); }
    return 4 + bytes;
  }
  destroy() { for (const b of [this.list, this.packed, this.planes, this.params, this.countRb, this.rb, ...this.mirrors.values()]) b?.destroy(); }
}
