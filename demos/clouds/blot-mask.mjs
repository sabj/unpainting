// The tissue's contact for a blot (sky.mjs tissueBlot) made on the GPU, straight into the sheet's press buffer
// (sheet-edits.mjs): smooth(C) * smooth(L) * (1 - smooth(S)) sampled from the sky's field grids, crumpled by the same
// value-noise fbm, in float32. The CPU's own mask (op.mask) stays the reference. The grids go up once a sky.
// DOM free: runs in the painting worker and in Node.

const WGSL = /* wgsl */`
struct Tissue {
  sw: u32, sh: u32, gw: u32, gh: u32,
  cell: f32, gcell: f32, seed: i32, n: u32,
  c0: f32, c1: f32, l0: f32, l1: f32,
  s0: f32, s1: f32, pad0: f32, pad1: f32,
}
@group(0) @binding(0) var<uniform> t: Tissue;
@group(0) @binding(1) var<storage, read> grid: array<f32>;   // C, then L, then S (gw x gh each)
@group(0) @binding(2) var<storage, read_write> press: array<f32>;

fn ease(e0: f32, e1: f32, x: f32) -> f32 { let u = clamp((x - e0) / (e1 - e0), 0.0, 1.0); return u * u * (3.0 - 2.0 * u); }
// sky.mjs sampleMm: bilinear inside, the nearest cell outside
fn sampleGrid(at: u32, xm: f32, ym: f32) -> f32 {
  let x = xm / t.gcell - 0.5; let y = ym / t.gcell - 0.5;
  let w = i32(t.gw); let h = i32(t.gh);
  if (x < 0.0 || y < 0.0 || x > f32(w - 1) || y > f32(h - 1)) {
    let xi = clamp(i32(floor(x + 0.5)), 0, w - 1); let yi = clamp(i32(floor(y + 0.5)), 0, h - 1);
    return grid[at + u32(yi * w + xi)];
  }
  let ix = i32(floor(x)); let iy = i32(floor(y)); let fx = x - f32(ix); let fy = y - f32(iy);
  let i1 = min(w - 1, ix + 1); let j1 = min(h - 1, iy + 1);
  let a = grid[at + u32(iy * w + ix)]; let b = grid[at + u32(iy * w + i1)];
  let c = grid[at + u32(j1 * w + ix)]; let d = grid[at + u32(j1 * w + i1)];
  return (a + (b - a) * fx) + ((c + (d - c) * fx) - (a + (b - a) * fx)) * fy;
}
// sky.mjs hash2, vnoise and fbm: the same 32-bit integer hash
fn hash2(ix: i32, iy: i32, s: i32) -> f32 {
  var h = bitcast<u32>(ix) * 374761393u + bitcast<u32>(iy) * 668265263u + bitcast<u32>(s) * 1442695041u;
  h = (h ^ (h >> 13u)) * 1274126177u;
  h = h ^ (h >> 16u);
  return f32(h) / 4294967296.0;
}
fn vnoise(x: f32, y: f32, s: i32) -> f32 {
  let fx0 = floor(x); let fy0 = floor(y); let ix = i32(fx0); let iy = i32(fy0); let fx = x - fx0; let fy = y - fy0;
  let u = fx * fx * (3.0 - 2.0 * fx); let v = fy * fy * (3.0 - 2.0 * fy);
  let a = hash2(ix, iy, s); let b = hash2(ix + 1, iy, s); let c = hash2(ix, iy + 1, s); let d = hash2(ix + 1, iy + 1, s);
  let ab = a + (b - a) * u; let cd = c + (d - c) * u;
  return ab + (cd - ab) * v;
}
fn fbm(x: f32, y: f32, s: i32, oct: i32) -> f32 {
  var sum = 0.0; var amp = 0.5; var freq = 1.0; var norm = 0.0;
  for (var o = 0; o < oct; o++) { sum += amp * (vnoise(x * freq, y * freq, s + o * 31) * 2.0 - 1.0); norm += amp; amp *= 0.5; freq *= 2.07; }
  return sum / norm;
}
@compute @workgroup_size(256)
fn tissue(@builtin(global_invocation_id) gid: vec3<u32>, @builtin(num_workgroups) ng: vec3<u32>) {
  let i = gid.x + gid.y * ng.x * 256u;
  if (i >= t.n) { return; }
  let xm = (f32(i % t.sw) + 0.5) * t.cell; let ym = (f32(i / t.sw) + 0.5) * t.cell;
  let cells = t.gw * t.gh;
  let v = ease(t.c0, t.c1, sampleGrid(0u, xm, ym)) * ease(t.l0, t.l1, sampleGrid(cells, xm, ym)) * (1.0 - ease(t.s0, t.s1, sampleGrid(2u * cells, xm, ym)));
  if (v <= 0.0) { press[i] = 0.0; return; }
  // crumpled tissue: creased ridges touch, folds do not
  let cr = 0.5 + 0.5 * fbm(xm / 2.2, ym / 2.2, t.seed, 3);
  let ridge = 1.0 - abs(fbm(xm / 5.5, ym / 5.5, t.seed + 9, 2));
  press[i] = clamp(v * (0.45 + 0.55 * ease(0.25, 0.75, cr * 0.6 + ridge * 0.5)), 0.0, 1.0);
}
`;

const PIPES = new WeakMap(), GRIDS = new WeakMap();
function pipeline(device) {
  let p = PIPES.get(device);
  if (!p) PIPES.set(device, p = device.createComputePipeline({ label: 'clouds-tissue', layout: 'auto', compute: { module: device.createShaderModule({ code: WGSL }), entryPoint: 'tissue' } }));
  return p;
}
// the sky's C, L and S grids on `device`, once a sky
function gridBuffer(device, grid) {
  let byDevice = GRIDS.get(grid);
  if (!byDevice) GRIDS.set(grid, byDevice = new WeakMap());
  let b = byDevice.get(device);
  if (!b) {
    const cells = grid.w * grid.h, all = new Float32Array(3 * cells);
    all.set(grid.C, 0); all.set(grid.L, cells); all.set(grid.S, 2 * cells);
    b = device.createBuffer({ size: all.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(b, 0, all);
    byDevice.set(device, b);
  }
  return b;
}

/** The uniforms of `tissue` (sky.mjs op.tissue) on a w x h sheet of `cell` mm cells. */
export function tissueUniforms(tissue, { w, h, cell }) {
  const { grid, C, L, S, seed } = tissue, raw = new ArrayBuffer(64), U = new Uint32Array(raw), I = new Int32Array(raw), F = new Float32Array(raw);
  if (!Number.isInteger(seed)) throw new Error('tissue mask: the seed must be an integer');
  U[0] = w; U[1] = h; U[2] = grid.w; U[3] = grid.h; F[4] = cell; F[5] = grid.cell; I[6] = seed; U[7] = w * h;
  F.set([C[0], C[1], L[0], L[1], S[0], S[1]], 8);
  return raw;
}

/**
 * The blot's contact as sheet.mjs blot takes it on a GPU sheet: a function that encodes, into `encoder`, the pass writing
 * the tissue's contact into the first w x h floats of `press`.
 */
export function tissueContact(device, tissue, { w, h, cell }) {
  return (encoder, press) => {
    const uniform = device.createBuffer({ size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(uniform, 0, tissueUniforms(tissue, { w, h, cell }));
    const p = pipeline(device), pass = encoder.beginComputePass();
    pass.setPipeline(p);
    pass.setBindGroup(0, device.createBindGroup({ layout: p.getBindGroupLayout(0), entries: [uniform, gridBuffer(device, tissue.grid), press].map((buffer, binding) => ({ binding, resource: { buffer } })) }));
    const groups = Math.ceil((w * h) / 256), x = Math.min(groups, device.limits.maxComputeWorkgroupsPerDimension);
    pass.dispatchWorkgroups(x, Math.ceil(groups / x));
    pass.end();
    return [uniform];
  };
}
