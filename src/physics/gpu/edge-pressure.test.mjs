import test from 'node:test';
import assert from 'node:assert/strict';
import { openGpu } from './stepfull.mjs';
import { GpuEdgeGeometry } from './edge-geometry-gpu.mjs';
import { edgePressureWgsl } from './edge-pressure-wgsl.mjs';
import { edgeGeometry } from './edge-geometry.mjs';

const W = 300, H = 220, O = { edgeMm: 1, edgeEvap: 0.004, holeSpan: 2, reachMm: 1.5 }, MM = 0.5;
let seed = 5; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const disc = (M, cx, cy, r) => { for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) M[y * W + x] = 1; };
const WASHES = {
  // a ragged wash with puddles round it, numbered in whatever order the GPU meets them
  'a ragged wash and its puddles': M => { for (let k = 0; k < 70; k++) disc(M, 90 + 100 * rnd(), 70 + 70 * rnd(), 4 + 9 * rnd()); for (let k = 0; k < 40; k++) disc(M, 12 + 276 * rnd(), 12 + 190 * rnd(), 1 + 2 * rnd()); },
  // paint has one long way round: the pressure needs more rounds than are encoded
  'a spiral two cells wide': M => { let x = 20, y = 20, a = 260, b = 180, d = 0; const at = (u, v) => { M[v * W + u] = M[v * W + u + 1] = M[(v + 1) * W + u] = M[(v + 1) * W + u + 1] = 1; };
    while (a > 8 && b > 8) { const n = d % 2 ? b : a, [dx, dy] = [[1, 0], [0, 1], [-1, 0], [0, -1]][d % 4]; for (let k = 0; k < n; k++) { at(x, y); x += dx; y += dy; } if (d % 2) b -= 6; else a -= 6; d++; } },
  // a dry brush over rough paper: islands and long crooked ways between them, both of the above at once
  'paint broken into islands': M => { for (let y = 15; y < 205; y++) for (let x = 15; x < 285; x++) if (rnd() < 0.6) M[y * W + x] = 1; },
  // more puddles than the usual solve allows for
  'five hundred puddles': M => { for (let y = 10; y < 210; y += 10) for (let x = 10; x < 285; x += 11) for (let k = 0; k < 9; k++) M[(y + (k / 3 | 0)) * W + x + k % 3] = 1; },
  'three wet cells': M => { M[100 * W + 100] = M[100 * W + 101] = M[101 * W + 101] = 1; },
};

test('the pressure kernels use at most ten storage buffers each', () => {
  const names = [...edgePressureWgsl.matchAll(/@binding\((\d+)\) var<storage[^>]*> (\w+)/g)].map(m => m[2]);
  const starts = [...edgePressureWgsl.matchAll(/^fn (\w+)\(/gm)], bodies = new Map(starts.map((m, i) => [m[1], edgePressureWgsl.slice(m.index, starts[i + 1]?.index)]));
  const uses = (name, seen = new Set()) => { if (seen.has(name)) return new Set(); seen.add(name); const body = bodies.get(name), out = new Set(names.filter(n => new RegExp(`\\b${n}\\b\\s*\\[`).test(body))); for (const other of bodies.keys()) if (new RegExp(`\\b${other}\\(`).test(body.slice(4 + name.length))) for (const n of uses(other, seen)) out.add(n); return out; };
  const entries = [...edgePressureWgsl.matchAll(/@compute[^\n]*\nfn (\w+)/g)].map(m => m[1]);
  assert.equal(entries.length, 16);
  for (const name of entries) assert.ok(uses(name).size <= 10, `${name}: ${[...uses(name)]}`);
});

test('drying drift on the GPU matches the CPU, in one read for an ordinary wash', { timeout: 120000 }, async t => {
  let device;
  try { const w = await import('webgpu'); Object.assign(globalThis, w.globals); ({ device } = await openGpu(w.create([]), { hardware: true })); }
  catch (e) { if (process.env.GPU_REQUIRED === '1') throw e; t.skip(`GPU unavailable: ${e.message}`); return; }
  const make = device.createBuffer.bind(device); let reads = 0;
  device.createBuffer = d => {
    const b = make(d.usage & GPUBufferUsage.STORAGE ? { ...d, usage: d.usage | GPUBufferUsage.COPY_SRC } : d);
    if (d.usage & GPUBufferUsage.MAP_READ) { const map = b.mapAsync.bind(b); b.mapAsync = (...a) => { reads++; return map(...a); }; }
    return b;
  };
  const read = async (buf, bytes) => { const rb = make({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }), e = device.createCommandEncoder(); e.copyBufferToBuffer(buf, 0, rb, 0, bytes); device.queue.submit([e.finish()]); await rb.mapAsync(GPUMapMode.READ); return rb.getMappedRange().slice(0); };
  const solver = new GpuEdgeGeometry(device), n = W * H;
  try {
    device.pushErrorScope('validation');
    for (const [name, lay] of Object.entries(WASHES)) {
      const M = new Uint8Array(n); lay(M);
      const words = new Uint32Array(Math.ceil(n / 8)); let x0 = W, y0 = H, x1 = 0, y1 = 0;
      for (let i = 0; i < n; i++) if (M[i]) { words[i >> 3] |= 9 << (4 * (i & 7)); x0 = Math.min(x0, i % W); x1 = Math.max(x1, i % W); y0 = Math.min(y0, i / W | 0); y1 = Math.max(y1, i / W | 0); }
      const box = [x0 - 2, y0 - 2, x1 + 2, y1 + 2], buffer = bytes => make({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      const b = { EFP: buffer(words.byteLength), RESIST: buffer(4 * n) }; device.queue.writeBuffer(b.EFP, 0, words);
      for (const edgeResidual of [undefined, 5e-7]) { // what a painting asks for, and far past it
      const exact = edgeResidual !== undefined, solve = () => { reads = 0; return solver.solveBox({ w: W, h: H, n, b, o: { ...O, edgeResidual }, resistMask: null }, box, MM); };
      // the second time it is given the rounds the first took
      solver.took.length = 0; const first = await solve(); first.cells.destroy(); first.geo.destroy(); const got = await solve(), used = reads;
      const want = edgeGeometry({ w: W, h: H, M, ever: M, resist: null }, O, box, MM, {});
      assert.equal(got.count, want.n, name);
      const cells = new Uint32Array(await read(got.cells, got.count * 4)), geo = new Float32Array(await read(got.geo, got.count * 16));
      let top = 0, off = 0;
      for (let q = 0; q < got.count; q++) { const i = cells[q]; for (const [a, k] of [[want.fx, 1], [want.fy, 2]]) { top = Math.max(top, Math.abs(a[i])); off = Math.max(off, Math.abs(a[i] - geo[4 * q + k])); } }
      t.diagnostic(`${name}: ${got.count} cells, ${got.solve.components} puddles, ${got.solve.iterations} iterations in ${got.solve.passes} rounds, ${used} reads, residual ${got.solve.relativeResidual.toExponential(1)}, drift off by ${(off / top).toExponential(1)} of the largest`);
      assert.ok(got.solve.relativeResidual <= (exact ? 5e-7 : 1e-3), name);
      assert.ok(off <= (exact ? 1e-4 : 2e-3) * top, `${name}: ${off} of ${top}`); // (2e-3: twice the residual asked for)
      if (name === 'a ragged wash and its puddles') assert.equal(used, 1);
      got.cells.destroy(); got.geo.destroy();
      }
      b.EFP.destroy(); b.RESIST.destroy();
    }
    const error = await device.popErrorScope(); assert.equal(error, null, error?.message);
  } finally { solver.destroy(); device.destroy(); }
});
