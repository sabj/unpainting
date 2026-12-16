// The paper relief's tiles and strength field made on the device (paper-relief.mjs is the CPU reference): the same
// xorshift32 words (each thread jumps to its 64 draws with the GF(2) jump matrices, then steps), an inverse FFT per line
// in workgroup memory (rows, then columns), the pit skew and the normalisations from two-level f32 sums that stay in a
// stats buffer. Only hollowRms, one number a preset, is read back.
import { dispatch1D } from './dispatch-1d.mjs';
import { RELIEF_TILES, STRENGTH, STRENGTH_SPECTRUM, STRENGTH_SWING, HOLLOW_MM, presetOf, rngStart, tileOffsets, XORSHIFT_JUMPS } from '../paper-relief.mjs';

const WGSL = /* wgsl */ `
struct U { n: u32, log2n: u32, w: u32, h: u32, seed: u32, mode: u32, slot: u32, radius: u32,
  elem: u32, line: u32, margin: u32, axis: u32, L: f32, lmin: f32, lmax: f32, aniso: f32, swell: f32, swellMm: f32, a: f32, ratio: f32 }
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read_write> cx: array<vec2<f32>>;
@group(0) @binding(2) var<storage, read_write> fa: array<f32>;
@group(0) @binding(3) var<storage, read_write> fb: array<f32>;
@group(0) @binding(4) var<storage, read_write> fc: array<f32>;
@group(0) @binding(5) var<storage, read_write> st: array<f32>;   // 4 slots of (mean, sd, rms, -), then 256 partial (sum, sum sq)
@group(0) @binding(6) var<storage, read_write> jw: array<u32>;   // XORSHIFT_JUMPS (1024 words), then words for the test

fn idx(g: vec3<u32>, ng: vec3<u32>) -> u32 { return g.x + g.y * ng.x * 256u; }
// u.seed is the stream's start (rngStart); thread t draws words 64 t + 1 .. 64 t + 64 of it
const DRAWS = 64u;
fn xs(s: u32) -> u32 { var x = s ^ (s << 13u); x ^= x >> 17u; return x ^ (x << 5u); }
fn start(t: u32) -> u32 {
  var s = u.seed; var q = t; var b = 6u;   // 2^6 = DRAWS
  while (q != 0u) {
    if ((q & 1u) != 0u) { var r = 0u; for (var k = 0u; k < 32u; k++) { if (((s >> k) & 1u) != 0u) { r ^= jw[32u * b + k]; } } s = r; }
    q >>= 1u; b++;
  }
  return s;
}
// (u1 + u2 + u3 + u4 - 2) sqrt 3 with u = (s + 0.5) / 2^32: the top 24 bits summed as integers, the rest after
fn gauss(s: ptr<function, u32>) -> f32 {
  var hi = 0u; var lo = 0u;
  for (var k = 0; k < 4; k++) { *s = xs(*s); hi += *s >> 8u; lo += *s & 255u; }
  return (f32(i32(hi) - 33554432) + (f32(lo) + 2.0) / 256.0) / 16777216.0 * 1.7320508;
}
fn band(f: f32, lo: f32, hi: f32) -> f32 { return exp(-(f * lo) * (f * lo)) * (1.0 - exp(-(f * hi) * (f * hi))) / (f * f); }

// thread t: coefficients 8 t .. 8 t + 7 in row order, re then im, from its 64 words
@compute @workgroup_size(256) fn spectrum(@builtin(global_invocation_id) g: vec3<u32>, @builtin(num_workgroups) ng: vec3<u32>) {
  let t = idx(g, ng); let n = u.n; if (t >= n * n / 8u) { return; }
  var s = start(t);
  for (var i = 8u * t; i < 8u * t + 8u; i++) {
    let x = i % n; let y = i / n;
    let fx = (f32(x) - select(0.0, f32(n), x > n / 2u)) / u.L * u.aniso;
    let fy = (f32(y) - select(0.0, f32(n), y > n / 2u)) / u.L / u.aniso;
    let f = sqrt(fx * fx + fy * fy);
    var p = 0.0;
    if (f > 0.0) { p = band(f, u.lmin, u.lmax); if (u.swell > 0.0) { p += u.swell * band(f, u.lmax, u.swellMm); } }
    let re = gauss(&s); let im = gauss(&s);
    cx[i] = sqrt(p) * vec2<f32>(re, im);
  }
}
// the test's view of the stream: u.w chunks of 64 words after the jump table
@compute @workgroup_size(256) fn draws(@builtin(global_invocation_id) g: vec3<u32>, @builtin(num_workgroups) ng: vec3<u32>) {
  let t = idx(g, ng); if (t >= u.w) { return; }
  var s = start(t);
  for (var k = 0u; k < DRAWS; k++) { s = xs(s); jw[1024u + DRAWS * t + k] = s; }
}

// one inverse FFT (radix 2, unnormalised) per workgroup along a line of n <= 1024 points
var<workgroup> sh: array<vec2<f32>, 1024>;
@compute @workgroup_size(256) fn fft(@builtin(local_invocation_id) lid: vec3<u32>, @builtin(workgroup_id) wid: vec3<u32>) {
  let n = u.n; let base = wid.x * u.line;
  for (var j = lid.x; j < n; j += 256u) { sh[reverseBits(j) >> (32u - u.log2n)] = cx[base + j * u.elem]; }
  workgroupBarrier();
  for (var s = 1u; s <= u.log2n; s++) {
    let hw = 1u << (s - 1u);
    for (var b = lid.x; b < n / 2u; b += 256u) {
      let k = b & (hw - 1u); let p = ((b >> (s - 1u)) << s) + k; let q = p + hw;
      let ang = 3.14159265358979 * f32(k) / f32(hw);
      let t = vec2<f32>(cos(ang), sin(ang)); let v = sh[q];
      let tv = vec2<f32>(v.x * t.x - v.y * t.y, v.x * t.y + v.y * t.x);
      sh[q] = sh[p] - tv; sh[p] = sh[p] + tv;
    }
    workgroupBarrier();
  }
  for (var j = lid.x; j < n; j += 256u) { cx[base + j * u.elem] = sh[j]; }
}

@compute @workgroup_size(256) fn take_re(@builtin(global_invocation_id) g: vec3<u32>, @builtin(num_workgroups) ng: vec3<u32>) {
  let i = idx(g, ng); if (i < u.w * u.h) { fa[i] = cx[i].x; }
}

// sum and sum of squares of fa (minus fb when mode 1) inside a margin: 256 workgroups, then moments_end into slot
var<workgroup> s1: array<f32, 256>;
var<workgroup> s2: array<f32, 256>;
fn tree(l: u32) {
  for (var k = 128u; k > 0u; k >>= 1u) { if (l < k) { s1[l] += s1[l + k]; s2[l] += s2[l + k]; } workgroupBarrier(); }
}
@compute @workgroup_size(256) fn moments(@builtin(local_invocation_id) lid: vec3<u32>, @builtin(workgroup_id) wid: vec3<u32>) {
  var a = 0.0; var b = 0.0;
  for (var i = wid.x * 256u + lid.x; i < u.w * u.h; i += 65536u) {
    let x = i % u.w; let y = i / u.w;
    if (x >= u.margin && x + u.margin < u.w && y >= u.margin && y + u.margin < u.h) {
      var v = fa[i]; if (u.mode == 1u) { v -= fb[i]; }
      a += v; b += v * v;
    }
  }
  s1[lid.x] = a; s2[lid.x] = b; workgroupBarrier(); tree(lid.x);
  if (lid.x == 0u) { st[16u + 2u * wid.x] = s1[0]; st[17u + 2u * wid.x] = s2[0]; }
}
@compute @workgroup_size(256) fn moments_end(@builtin(local_invocation_id) lid: vec3<u32>) {
  s1[lid.x] = st[16u + 2u * lid.x]; s2[lid.x] = st[17u + 2u * lid.x]; workgroupBarrier(); tree(lid.x);
  if (lid.x == 0u) {
    let c = f32((u.w - 2u * u.margin) * (u.h - 2u * u.margin)); let m = s1[0] / c; let ms = s2[0] / c;
    st[4u * u.slot] = m; st[4u * u.slot + 1u] = sqrt(max(ms - m * m, 0.0)); st[4u * u.slot + 2u] = sqrt(ms);
  }
}

// fa in place from slot's stats: 0 skew to pits, 1 standardise times a, 2 1 + a tanh(standardised), 3 over the RMS
@compute @workgroup_size(256) fn normalise(@builtin(global_invocation_id) g: vec3<u32>, @builtin(num_workgroups) ng: vec3<u32>) {
  let i = idx(g, ng); if (i >= u.w * u.h) { return; }
  let m = st[4u * u.slot]; let q = (fa[i] - m) / st[4u * u.slot + 1u];
  switch u.mode {
    case 0u: { fa[i] = q - u.a * (q * q - 1.0); }
    case 1u: { fa[i] = q * u.a; }
    case 2u: { fa[i] = 1.0 + u.a * tanh(q); }
    default: { fa[i] = fa[i] / st[4u * u.slot + 2u]; }
  }
}

// the two tiles summed on tile 0's grid: fa tile 0, fc tile 1 (ratio = tile 0's dx over tile 1's), into fb
@compute @workgroup_size(256) fn hollow_z(@builtin(global_invocation_id) g: vec3<u32>, @builtin(num_workgroups) ng: vec3<u32>) {
  let i = idx(g, ng); let n = u.n; if (i >= n * n) { return; }
  let px = f32(i % n) * u.ratio; let py = f32(i / n) * u.ratio; let m = n - 1u;
  let x0 = u32(floor(px)); let y0 = u32(floor(py)); let tx = px - floor(px); let ty = py - floor(py);
  let xa = x0 & m; let ya = y0 & m; let xb = (xa + 1u) & m; let yb = (ya + 1u) & m;
  fb[i] = fa[i] + mix(mix(fc[ya * n + xa], fc[ya * n + xb], tx), mix(fc[yb * n + xa], fc[yb * n + xb], tx), ty);
}

// fa filtered along axis into fb: mode 0 a box (mean of the cells inside), 1 a periodic box, 2 a Gaussian of sigma a
// with clamped edges (gaussian-field.mjs)
@compute @workgroup_size(256) fn conv(@builtin(global_invocation_id) g: vec3<u32>, @builtin(num_workgroups) ng: vec3<u32>) {
  let i = idx(g, ng); if (i >= u.w * u.h) { return; }
  let x = i32(i % u.w); let y = i32(i / u.w); let r = i32(u.radius);
  let span = i32(select(u.w, u.h, u.axis == 1u)); let c = select(x, y, u.axis == 1u);
  var s = 0.0; var t = 0.0;
  for (var d = -r; d <= r; d++) {
    var e = c + d; var k = 1.0;
    if (u.mode == 1u) { e = (e + span) % span; }
    else if (u.mode == 2u) { e = clamp(e, 0, span - 1); k = exp(-f32(d * d) / (2.0 * u.a * u.a)); }
    else if (e < 0 || e >= span) { continue; }
    let j = select(y * i32(u.w) + e, e * i32(u.w) + x, u.axis == 1u);
    s += k * fa[j]; t += k;
  }
  fb[i] = s / t;
}
`;

const STATE = new WeakMap();
const KEYS = ['n', 'log2n', 'w', 'h', 'seed', 'mode', 'slot', 'radius', 'elem', 'line', 'margin', 'axis', 'L', 'lmin', 'lmax', 'aniso', 'swell', 'swellMm', 'a', 'ratio'];
const buffer = (device, bytes) => device.createBuffer({ size: Math.max(16, bytes), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
function stateOf(device) {
  let S = STATE.get(device);
  if (S) return S;
  const module = device.createShaderModule({ code: WGSL });
  const layout = device.createBindGroupLayout({ entries: [0, 1, 2, 3, 4, 5, 6].map(binding => ({ binding, visibility: GPUShaderStage.COMPUTE, buffer: { type: binding ? 'storage' : 'uniform' } })) });
  const pl = device.createPipelineLayout({ bindGroupLayouts: [layout] });
  const pipes = Object.fromEntries(['spectrum', 'draws', 'fft', 'take_re', 'moments', 'moments_end', 'normalise', 'hollow_z', 'conv'].map(e => [e, device.createComputePipeline({ label: 'relief-' + e, layout: pl, compute: { module, entryPoint: e } })]));
  const jumps = buffer(device, XORSHIFT_JUMPS.byteLength);
  device.queue.writeBuffer(jumps, 0, XORSHIFT_JUMPS);
  S = { layout, pipes, dummies: [1, 2, 3, 4, 5].map(() => buffer(device, 16)), jumps, tiles: new Map(), strength: new Map() };
  STATE.set(device, S);
  return S;
}

/**
 * Encode steps [entry, uniforms, { cx, fa, fb, fc }] in one submit with a fresh stats buffer; resolves to the stats'
 * 4 slots (16 floats) when `read`, else to nothing (the work is queued, buffers usable by later submits).
 */
export function runRelief(device, steps, read = false) {
  const S = stateOf(device), st = buffer(device, (16 + 512) * 4), enc = device.createCommandEncoder(), uniforms = [];
  for (const [entry, o, b] of steps) {
    const ab = new ArrayBuffer(KEYS.length * 4), i32 = new Uint32Array(ab), f32 = new Float32Array(ab);
    KEYS.forEach((k, i) => { if (i < 12) i32[i] = o[k] ?? 0; else f32[i] = o[k] ?? 0; });
    const ub = device.createBuffer({ size: ab.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(ub, 0, ab); uniforms.push(ub);
    const res = [ub, b.cx, b.fa, b.fb, b.fc, st, b.jw ?? S.jumps].map((x, i) => x ?? S.dummies[i - 1]);
    const pass = enc.beginComputePass();
    pass.setPipeline(S.pipes[entry]);
    pass.setBindGroup(0, device.createBindGroup({ layout: S.layout, entries: res.map((buf, binding) => ({ binding, resource: { buffer: buf } })) }));
    if (entry === 'fft') pass.dispatchWorkgroups(o.n);
    else if (entry === 'moments') pass.dispatchWorkgroups(256);
    else if (entry === 'moments_end') pass.dispatchWorkgroups(1);
    else if (entry === 'spectrum') dispatch1D(pass, o.n * o.n / 8, 256, device.limits.maxComputeWorkgroupsPerDimension);
    else if (entry === 'draws') dispatch1D(pass, o.w, 256, device.limits.maxComputeWorkgroupsPerDimension);
    else dispatch1D(pass, (o.w ?? o.n) * (o.h ?? o.n), 256, device.limits.maxComputeWorkgroupsPerDimension);
    pass.end();
  }
  const rd = read ? device.createBuffer({ size: 64, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }) : null;
  if (rd) enc.copyBufferToBuffer(st, 0, rd, 0, 64);
  device.queue.submit([enc.finish()]);
  for (const b of [...uniforms, st]) b.destroy();
  return rd && rd.mapAsync(GPUMapMode.READ).then(() => { const v = new Float32Array(rd.getMappedRange()).slice(); rd.destroy(); return v; });
}

// steps that fill `out` (n x n f32) with noise of spectrum p, then normalise it by `maps` ([mode, a] per pass of map)
function noiseSteps(device, n, dx, p, seed, out, maps, scratch) {
  const u = { n, w: n, h: n, log2n: Math.log2(n), seed: rngStart(seed), L: n * dx, lmin: p.lambdaMin, lmax: p.lambdaMax, aniso: p.aniso, swell: p.swell, swellMm: p.swellMm ?? 0 };
  return [
    ['spectrum', u, { cx: scratch }], ['fft', { ...u, elem: 1, line: n }, { cx: scratch }], ['fft', { ...u, elem: n, line: 1 }, { cx: scratch }],
    ['take_re', u, { cx: scratch, fa: out }],
    ...maps.flatMap(([mode, a], slot) => [['moments', u, { fa: out }], ['moments_end', { ...u, slot }, {}], ['normalise', { ...u, slot, mode, a }, { fa: out }]]),
  ];
}

// the preset's two tiles (and the RMS of their sum about its millimetre mean), made once a device and preset
function tilesOf(device, p) {
  const S = stateOf(device), key = JSON.stringify(p);
  if (S.tiles.has(key)) return S.tiles.get(key);
  const n = RELIEF_TILES[0].n, scratch = buffer(device, n * n * 8), z = buffer(device, n * n * 4), tmp = buffer(device, n * n * 4), mean = buffer(device, n * n * 4);
  const tiles = RELIEF_TILES.map(t => ({ ...t, buf: buffer(device, t.n * t.n * 4) }));
  const u = { n, w: n, h: n, radius: Math.round(HOLLOW_MM / 2 / tiles[0].dx), mode: 1 };
  const steps = [
    ...tiles.flatMap((t, j) => noiseSteps(device, t.n, t.dx, p, 101 * j + 1, t.buf, [[0, p.pits], [1, Math.SQRT1_2]], scratch)),
    ['hollow_z', { n, ratio: tiles[0].dx / tiles[1].dx }, { fa: tiles[0].buf, fc: tiles[1].buf, fb: z }],
    ['conv', { ...u, axis: 0 }, { fa: z, fb: tmp }], ['conv', { ...u, axis: 1 }, { fa: tmp, fb: mean }],
    ['moments', u, { fa: z, fb: mean }], ['moments_end', u, {}],
  ];
  const made = runRelief(device, steps, true).then(st => { for (const b of [scratch, z, tmp, mean]) b.destroy(); return { tiles, hollowRms: st[2] }; });
  S.tiles.set(key, made);
  return made;
}
// the seed's strength field, made once a device and seed
function strengthOf(device, seed) {
  const S = stateOf(device);
  if (!S.strength.has(seed)) {
    const { n, dx } = STRENGTH, buf = buffer(device, n * n * 4), scratch = buffer(device, n * n * 8);
    runRelief(device, noiseSteps(device, n, dx, STRENGTH_SPECTRUM, seed * 977 + 13, buf, [[2, STRENGTH_SWING], [3, 0]], scratch));
    scratch.destroy();
    S.strength.set(seed, { n, dx, buf });
  }
  return S.strength.get(seed);
}

/** Words 1 .. 64 chunks of the xorshift stream of `seed` as the device draws them (for the parity test). */
export async function reliefWordsGpu(device, seed, chunks) {
  const n = 1024 + 64 * chunks, jw = device.createBuffer({ size: n * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(jw, 0, XORSHIFT_JUMPS);
  await runRelief(device, [['draws', { w: chunks, seed: rngStart(seed) }, { jw }]], true);
  const rd = device.createBuffer({ size: chunks * 256, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }), enc = device.createCommandEncoder();
  enc.copyBufferToBuffer(jw, 4096, rd, 0, chunks * 256); device.queue.submit([enc.finish()]); await rd.mapAsync(GPUMapMode.READ);
  const out = new Uint32Array(rd.getMappedRange()).slice(); rd.destroy(); jw.destroy(); return out;
}

/** The relief of one preset and seed on the device: { tiles: [{ n, dx, buf }], off, rmsUm, hollowRmsUm, preset, strength }. */
export async function reliefFieldGpu(device, relief = 'cold', seed = 1) {
  const p = presetOf(relief);
  if (p.scanId) throw new Error('relief-gpu: a scanned relief (scanRelief) is a CPU reference only');
  const { tiles, hollowRms } = await tilesOf(device, p);
  return { tiles, off: tileOffsets(tiles, seed), rmsUm: p.rmsUm, hollowRmsUm: hollowRms * p.rmsUm, preset: p, strength: strengthOf(device, seed) };
}
