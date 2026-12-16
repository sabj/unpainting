// The tissue's contact made on the GPU (blot-mask.mjs) against the plan's own CPU mask (sky.mjs op.mask). Without a GPU: a
// float32 mirror of the WGSL, line for line, and the uniforms. With one: the press buffer the kernel writes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeSpec, planSky, W_MM, H_MM } from './sky.mjs';
import { tissueContact, tissueUniforms } from './blot-mask.mjs';

const F = Math.fround, KEEP = [];
const ease = (e0, e1, x) => { const u = Math.min(1, Math.max(0, F(F(x - e0) / F(e1 - e0)))); return F(F(u * u) * F(3 - F(2 * u))); };
function mirror(tissue, { w, h, cell }) {
  const { grid, C, L, S, seed } = tissue, gw = grid.w, gh = grid.h, gc = F(grid.cell), planes = [grid.C, grid.L, grid.S];
  const sample = (P, xm, ym) => {
    const x = F(F(xm / gc) - 0.5), y = F(F(ym / gc) - 0.5);
    if (x < 0 || y < 0 || x > gw - 1 || y > gh - 1) { const xi = Math.min(gw - 1, Math.max(0, Math.floor(F(x + 0.5)))), yi = Math.min(gh - 1, Math.max(0, Math.floor(F(y + 0.5)))); return P[yi * gw + xi]; }
    const ix = Math.floor(x), iy = Math.floor(y), fx = F(x - ix), fy = F(y - iy), i1 = Math.min(gw - 1, ix + 1), j1 = Math.min(gh - 1, iy + 1);
    const a = P[iy * gw + ix], b = P[iy * gw + i1], c = P[j1 * gw + ix], d = P[j1 * gw + i1], ab = F(a + F(F(b - a) * fx));
    return F(ab + F(F(F(c + F(F(d - c) * fx)) - ab) * fy));
  };
  const hash2 = (ix, iy, s) => { let q = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(s, 1442695041)) >>> 0; q = Math.imul(q ^ (q >>> 13), 1274126177) >>> 0; q = (q ^ (q >>> 16)) >>> 0; return F(F(q) / 4294967296); };
  const vnoise = (x, y, s) => {
    const ix = Math.floor(x), iy = Math.floor(y), fx = F(x - ix), fy = F(y - iy), u = F(F(fx * fx) * F(3 - F(2 * fx))), v = F(F(fy * fy) * F(3 - F(2 * fy)));
    const a = hash2(ix, iy, s), b = hash2(ix + 1, iy, s), c = hash2(ix, iy + 1, s), d = hash2(ix + 1, iy + 1, s), ab = F(a + F(F(b - a) * u)), cd = F(c + F(F(d - c) * u));
    return F(ab + F(F(cd - ab) * v));
  };
  const fbm = (x, y, s, oct) => { let sum = 0, amp = 0.5, freq = 1, norm = 0; for (let o = 0; o < oct; o++) { sum = F(sum + F(amp * F(F(vnoise(F(x * freq), F(y * freq), s + o * 31) * 2) - 1))); norm = F(norm + amp); amp = F(amp * 0.5); freq = F(freq * F(2.07)); } return F(sum / norm); };
  const out = new Float32Array(w * h), c = F(cell);
  for (let i = 0; i < w * h; i++) {
    const xm = F(F((i % w) + 0.5) * c), ym = F(F(Math.floor(i / w) + 0.5) * c);
    const v = F(F(ease(F(C[0]), F(C[1]), sample(planes[0], xm, ym)) * ease(F(L[0]), F(L[1]), sample(planes[1], xm, ym))) * F(1 - ease(F(S[0]), F(S[1]), sample(planes[2], xm, ym))));
    if (v <= 0) continue;
    const cr = F(0.5 + F(0.5 * fbm(F(xm / F(2.2)), F(ym / F(2.2)), seed, 3))), ridge = F(1 - Math.abs(fbm(F(xm / F(5.5)), F(ym / F(5.5)), seed + 9, 2)));
    out[i] = Math.min(1, Math.max(0, F(v * F(0.45 + F(0.55 * ease(0.25, 0.75, F(F(cr * 0.6) + F(ridge * 0.5))))))));
  }
  return out;
}
const cpuMask = (o, { w, h, cell }) => { const m = new Float32Array(w * h); for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) m[j * w + i] = o.mask((i + 0.5) * cell, (j + 0.5) * cell); return m; };
const blotsOf = seed => planSky(makeSpec(seed, { regime: 'auto', land: 'auto' })).filter(o => o.op === 'blot');
const compare = (a, b) => { let worst = 0, sum = 0; for (let i = 0; i < a.length; i++) { const d = Math.abs(a[i] - b[i]); worst = Math.max(worst, d); sum += d; } return { worst, mean: sum / a.length }; };

test('every blot carries its mask as data, and the uniforms pack it', () => {
  for (const seed of [7, 3, 11]) for (const o of blotsOf(seed)) {
    assert.ok(o.tissue && o.tissue.grid.C.length === o.tissue.grid.w * o.tissue.grid.h && Number.isInteger(o.tissue.seed));
    const raw = tissueUniforms(o.tissue, { w: 720, h: 480, cell: 0.25 }), U = new Uint32Array(raw), Fl = new Float32Array(raw);
    assert.deepEqual([U[0], U[1], U[2], U[3], U[7]], [720, 480, o.tissue.grid.w, o.tissue.grid.h, 720 * 480]);
    assert.deepEqual(Array.from(Fl.subarray(8, 14)), [...o.tissue.C, ...o.tissue.L, ...o.tissue.S].map(F));
  }
});

test('the float32 tissue (the WGSL\'s arithmetic) is the plan\'s CPU mask to float rounding', t => {
  const cell = 0.25, w = Math.round(W_MM / cell), h = Math.round(H_MM / cell);
  for (const seed of [7, 3]) for (const o of blotsOf(seed)) {
    const d = compare(mirror(o.tissue, { w, h, cell }), cpuMask(o, { w, h, cell }));
    t.diagnostic(`seed ${seed}: worst ${d.worst}, mean ${d.mean}`);
    assert.ok(d.worst < 2e-4 && d.mean < 1e-6, `seed ${seed}: worst ${d.worst}, mean ${d.mean}`);
  }
});

test('the GPU writes the plan\'s tissue into the press buffer', async t => {
  let webgpu; try { webgpu = await import('webgpu'); } catch (e) { if (process.env.GPU_REQUIRED === '1') throw e; return t.skip(e.message); }
  Object.assign(globalThis, webgpu.globals);
  const gpu = webgpu.create([]), adapter = await gpu.requestAdapter();
  if (!adapter) { if (process.env.GPU_REQUIRED === '1') throw new Error('no WebGPU adapter'); return t.skip('no WebGPU adapter'); }
  // kept alive to the end, never destroyed: Dawn freed out of order at exit can crash the process
  const device = await adapter.requestDevice(); KEEP.push(gpu, adapter, device);
  const cell = 0.25, w = Math.round(W_MM / cell), h = Math.round(H_MM / cell), n = w * h;
  for (const o of blotsOf(7)) {
    const press = device.createBuffer({ size: 2 * n * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
    const rb = device.createBuffer({ size: n * 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }), enc = device.createCommandEncoder();
    device.pushErrorScope('validation');
    const temps = tissueContact(device, o.tissue, { w, h, cell })(enc, press);
    enc.copyBufferToBuffer(press, 0, rb, 0, n * 4); device.queue.submit([enc.finish()]);
    assert.equal(await device.popErrorScope(), null);
    await rb.mapAsync(GPUMapMode.READ);
    const got = new Float32Array(rb.getMappedRange()).slice(), d = compare(got, cpuMask(o, { w, h, cell }));
    t.diagnostic(`tissue on the GPU vs CPU: worst ${d.worst}, mean ${d.mean}`);
    assert.ok(d.worst < 2e-4 && d.mean < 1e-6, `worst ${d.worst}, mean ${d.mean}`);
    for (const b of [press, rb, ...temps]) b.destroy();
  }
});
