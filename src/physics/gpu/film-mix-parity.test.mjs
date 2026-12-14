// The film's wet-in-wet spreading (film-mix.mjs, film-mix-wgsl.mjs): a loaded stroke into a wet bed spreads, pigment
// mass is kept, and the serial CPU step, the banded CPU step and the GPU step agree.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makePaper } from '../paper.mjs';
import { createSheet, deposit, step, dry, DEFAULTS, totals, setThreads } from '../sheet.mjs';
import { connected4x4 } from '../film-mix.mjs';
import { attachGpu } from './link.mjs';

const pig = { K: [0.4625, 0.2934, 0.0496], S: [0.02, 0.02, 0.02], rho: 0.047, omega: 0.5, gamma: 0.85, floc: 0.3 };
const ink = { K: [0.49, 0.23, 0.11], S: [0.02, 0.02, 0.02], rho: 0.032, omega: 20, gamma: 0, floc: 0 };

// a bed of clean water (0.19 mm over pores a fifth full: wet with a shine; 0.045 mm over full pores: just past it), a
// 3 mm band of two pigments down its middle, a dry margin
function bed(depth = 0.19, sat = 0.2, w = 96, h = 64, mm = 0.2) {
  const paper = makePaper(w, h, { seed: 7, mmPerCell: mm }), sheet = createSheet(paper, [pig, ink]);
  for (let y = 5; y < h - 5; y++) for (let x = 5; x < w - 5; x++) {
    const i = y * w + x, band = Math.abs(x - w / 2) < 8;
    sheet.s[i] = sat * paper.capacity[i];
    deposit(sheet, i, depth, band ? [0.3 * depth, 0.15 * depth] : [0, 0]);
  }
  return sheet;
}
const run = (sheet, o, steps) => { for (let k = 0; k < steps; k++) step(sheet, { ...o, dt: k < 20 ? 0.1 : 1 }); };
const mass = s => totals(s).pig.reduce((a, b) => a + b, 0);
// suspended and settled pigment outside the band and its first 3 mm
const outside = s => { let m = 0; for (let i = 0; i < s.n; i++) { const x = i % s.w; if (Math.abs(x - s.w / 2) >= 23) for (let k = 0; k < s.K; k++) m += s.G[k][i] + s.D[k][i] + s.P[k][i]; } return m; };

for (const [name, depth, sat] of [['wet', 0.19, 0.2], ['just past its shine', 0.045, 1]]) test(`a stroke laid into a bed ${name} spreads through the film and keeps its pigment; serial, banded and GPU steps agree`, async t => {
  const bed_ = () => bed(depth, sat);
  const O = { ...DEFAULTS }, off = { ...O, filmMix: 0 };
  const cpu = bed_(), none = bed_(), m0 = mass(cpu);
  run(cpu, O, 40); run(none, off, 40);
  assert.ok(Math.abs(mass(cpu) - m0) / m0 < 1e-5, `CPU mass ${m0} -> ${mass(cpu)}`);
  assert.ok(outside(cpu) > 20 * outside(none) && outside(cpu) > 0.01 * m0, `spread past 3 mm: ${outside(cpu)} with the film mixing, ${outside(none)} without`);

  await setThreads(2);
  t.after(() => setThreads(1));
  const par = bed_(); run(par, O, 40);
  let dPar = 0; for (let k = 0; k < 2; k++) for (let i = 0; i < cpu.n; i++) dPar = Math.max(dPar, Math.abs(cpu.G[k][i] - par.G[k][i]), Math.abs(cpu.D[k][i] - par.D[k][i]));
  assert.ok(dPar < 1e-6, `serial vs banded: ${dPar}`);

  const gpu = bed_();
  const info = attachGpu(gpu, O, { mode: process.env.GPU_REQUIRED === '1' ? 'on' : 'auto', log: () => {} });
  if (info?.backend !== 'gpu' || !gpu._gpu) return;
  t.after(() => gpu._gpu?.close());
  run(gpu, O, 40); gpu._gpu.syncAll(gpu);
  assert.ok(Math.abs(mass(gpu) - m0) / m0 < 1e-5, `GPU mass ${m0} -> ${mass(gpu)}`);
  let d = 0, peak = 0;
  for (let k = 0; k < 2; k++) for (let i = 0; i < cpu.n; i++) { const a = cpu.G[k][i] + cpu.D[k][i] + cpu.P[k][i], b = gpu.G[k][i] + gpu.D[k][i] + gpu.P[k][i]; d = Math.max(d, Math.abs(a - b)); peak = Math.max(peak, a); }
  assert.ok(d < 2e-3 * peak, `CPU vs GPU: ${d} (peak ${peak})`);
});

test('paint laid later stirs where it lands while the earlier band has settled down; serial, banded and GPU steps agree', async t => {
  // the band laid with the bed stirs for its first seconds; twelve seconds on, a second band is laid at the bed's left
  const late = s => { for (let y = 5; y < s.h - 5; y++) for (let x = 10; x < 16; x++) deposit(s, y * s.w + x, 1e-6, [0, 0.03]); };
  const O = { ...DEFAULTS }, go = (s, steps, after = () => {}) => { run(s, O, 30); after(s); for (let k = 0; k < steps; k++) step(s, { ...O, dt: 0.5 }); };
  // the earlier band's own spread over the same seconds with and without the late band: the late one leaves it be
  const spreadOf = s => { let m = 0; for (let i = 0; i < s.n; i++) { const x = i % s.w; if (x >= 66) m += s.G[0][i] + s.D[0][i] + s.P[0][i]; } return m; };
  const cpu = bed(), alone = bed(), m0 = mass(cpu);
  go(cpu, 16, late); go(alone, 16);
  // (within 1%: the bands' pigments still settle together)
  assert.ok(Math.abs(spreadOf(cpu) - spreadOf(alone)) <= 1e-2 * spreadOf(alone), `the earlier band, right side: ${spreadOf(cpu)} with the late band, ${spreadOf(alone)} without`);
  let leftOf = 0; for (let i = 0; i < cpu.n; i++) if (i % cpu.w < 8) leftOf += cpu.G[1][i] + cpu.D[1][i] + cpu.P[1][i];
  assert.ok(leftOf > 0, 'the late band spread through the film');
  await setThreads(2);
  t.after(() => setThreads(1));
  const par = bed(); go(par, 16, late);
  let dPar = 0; for (let k = 0; k < 2; k++) for (let i = 0; i < cpu.n; i++) dPar = Math.max(dPar, Math.abs(cpu.G[k][i] - par.G[k][i]), Math.abs(cpu.D[k][i] - par.D[k][i]));
  assert.ok(dPar < 1e-6, `serial vs banded: ${dPar}`);
  const gpu = bed();
  const info = attachGpu(gpu, O, { mode: process.env.GPU_REQUIRED === '1' ? 'on' : 'auto', log: () => {} });
  if (info?.backend !== 'gpu' || !gpu._gpu) return;
  t.after(() => gpu._gpu?.close());
  go(gpu, 16, s => { s._gpu.syncAll(s); late(s); s._gpu.cpuWroteAll(); });
  gpu._gpu.syncAll(gpu);
  const m1 = mass(cpu); assert.ok(Math.abs(mass(gpu) - m1) / m1 < 1e-5 && m1 > m0, `GPU mass ${mass(gpu)}, CPU ${m1}`);
  let d = 0, peak = 0;
  for (let k = 0; k < 2; k++) for (let i = 0; i < cpu.n; i++) { const a = cpu.G[k][i] + cpu.D[k][i] + cpu.P[k][i], b = gpu.G[k][i] + gpu.D[k][i] + gpu.P[k][i]; d = Math.max(d, Math.abs(a - b)); peak = Math.max(peak, a); }
  assert.ok(d < 2e-3 * peak, `CPU vs GPU: ${d} (peak ${peak})`);
});

test('a sheet left to dry is still, and paint laid into a new bed after the dry stirs where it lands; CPU and GPU agree', async t => {
  // the band laid with the bed stirs for a second, then the sheet is left to dry; a new bed of clean water with a band
  // of the second pigment at its left is laid on the dried sheet and stands for ten seconds
  const after = (s, filmMix, laid = () => {}) => {
    for (let y = 5; y < s.h - 5; y++) for (let x = 5; x < s.w - 5; x++) {
      const i = y * s.w + x; s.s[i] = 0.2 * s.paper.capacity[i]; deposit(s, i, 0.19, x >= 20 && x < 26 ? [0, 0.03] : [0, 0]);
    }
    laid(s);
    for (let k = 0; k < 20; k++) step(s, { ...DEFAULTS, filmMix, dt: 0.5 });
  };
  const O = { ...DEFAULTS }, left = (s, filmMix) => { run(s, O, 10); dry(s, 40000, { ...O, filmMix }); };
  const cpu = bed(), still = bed();
  left(cpu, O.filmMix); left(still, 0);
  for (const key of ['W', 's', 'M']) assert.deepEqual(cpu[key], still[key], `${key}: the dry is the same without the film mixing`);
  for (let k = 0; k < 2; k++) assert.deepEqual([cpu.G[k], cpu.D[k], cpu.P[k]], [still.G[k], still.D[k], still.P[k]], `pigment ${k}: the dry is the same without the film mixing`);
  const none = bed(); left(none, O.filmMix);
  after(cpu, O.filmMix); after(none, 0);
  // the second pigment more than 3 mm right of its band
  const spread = s => { let m = 0; for (let i = 0; i < s.n; i++) if (i % s.w >= 41) m += s.G[1][i] + s.D[1][i] + s.P[1][i]; return m; };
  assert.ok(spread(cpu) > 20 * spread(none) && spread(cpu) > 0, `the band laid after the dry: ${spread(cpu)} past 3 mm with the film mixing, ${spread(none)} without`);
  const gpu = bed();
  const info = attachGpu(gpu, O, { mode: process.env.GPU_REQUIRED === '1' ? 'on' : 'auto', log: () => {} });
  if (info?.backend !== 'gpu' || !gpu._gpu) return;
  t.after(() => gpu._gpu?.close());
  left(gpu, O.filmMix); gpu._gpu.syncAll(gpu);
  after(gpu, O.filmMix, s => s._gpu.cpuWroteAll());
  gpu._gpu.syncAll(gpu);
  const m1 = mass(cpu); assert.ok(Math.abs(mass(gpu) - m1) / m1 < 1e-5, `GPU mass ${mass(gpu)}, CPU ${m1}`);
  let d = 0, peak = 0;
  for (let k = 0; k < 2; k++) for (let i = 0; i < cpu.n; i++) { const a = cpu.G[k][i] + cpu.D[k][i] + cpu.P[k][i], b = gpu.G[k][i] + gpu.D[k][i] + gpu.P[k][i]; d = Math.max(d, Math.abs(a - b)); peak = Math.max(peak, a); }
  assert.ok(d < 2e-3 * peak, `CPU vs GPU: ${d} (peak ${peak})`);
});

test('the film mixing never moves pigment onto dry paper or across a dry gap', () => {
  const run1 = filmMix => {
    const w = 64, h = 32, paper = makePaper(w, h, { seed: 3, mmPerCell: 0.2 }), sheet = createSheet(paper, [pig]);
    // a wet bed on the left, a dry stripe 6 cells wide, dry paper beyond
    for (let y = 4; y < h - 4; y++) for (let x = 4; x < 30; x++) deposit(sheet, y * w + x, 0.19, [x > 22 ? 0.08 : 0]);
    for (let k = 0; k < 30; k++) step(sheet, { ...DEFAULTS, filmMix, dt: 0.1 });
    let beyond = 0; for (let y = 0; y < h; y++) for (let x = 33; x < w; x++) { const i = y * w + x; beyond += sheet.G[0][i] + sheet.D[0][i] + sheet.P[0][i]; }
    return beyond;
  };
  assert.equal(run1(DEFAULTS.filmMix), run1(0));
});

test('film mixing never bridges pigment across a 2-row dry gap inside the same 4x4 block (CPU and GPU)', async t => {
  const mk = () => {
    const w = 16, h = 12, paper = makePaper(w, h, { seed: 5, mmPerCell: 0.2 }), sheet = createSheet(paper, [pig]);
    for (let x = 0; x < w; x++) {
      deposit(sheet, 0 * w + x, 0.19, [x < 8 ? 0.16 : 0.04]);
      deposit(sheet, 3 * w + x, 0.19, [0]);
    }
    return sheet;
  };
  const sumRow3 = s => { let v = 0; for (let x = 0; x < s.w; x++) { const i = 3 * s.w + x; v += s.G[0][i] + s.D[0][i] + s.P[0][i]; } return v; };
  const cpu = mk(), off = mk();
  step(cpu, { ...DEFAULTS, dt: 0.1 });
  step(off, { ...DEFAULTS, filmMix: 0, dt: 0.1 });
  assert.equal(sumRow3(cpu), 0, 'CPU: zero pigment crosses dry rows 1..2 inside a 4x4 block');
  assert.equal(sumRow3(cpu), sumRow3(off));
  const gpu = mk();
  const info = attachGpu(gpu, DEFAULTS, { mode: process.env.GPU_REQUIRED === '1' ? 'on' : 'auto', log: () => {} });
  if (info?.backend !== 'gpu' || !gpu._gpu) return;
  t.after(() => gpu._gpu?.close());
  step(gpu, { ...DEFAULTS, dt: 0.1 });
  gpu._gpu.syncAll(gpu);
  assert.equal(sumRow3(gpu), 0, 'GPU: zero pigment crosses dry rows 1..2 inside a 4x4 block');
});

test('connected4x4 classifies all 65536 4x4 masks accurately including 0x1f8f and proves <= 8 components per block', () => {
  const refComponents = m => {
    if (!m) return 0;
    const seen = new Uint8Array(16), q = [];
    let comps = 0;
    for (let s = 0; s < 16; s++) {
      if (!(m & (1 << s)) || seen[s]) continue;
      comps++;
      seen[s] = 1; q.length = 0; q.push(s);
      let head = 0;
      while (head < q.length) {
        const u = q[head++], x = u & 3, y = u >> 2;
        for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
          if (nx < 0 || nx > 3 || ny < 0 || ny > 3) continue;
          const v = (ny << 2) | nx;
          if ((m & (1 << v)) && !seen[v]) { seen[v] = 1; q.push(v); }
        }
      }
    }
    return comps;
  };
  assert.equal(connected4x4(0x1f8f), true, '0x1f8f is 4-connected');
  let maxComp = 0;
  for (let m = 0; m < 65536; m++) {
    const c = refComponents(m);
    if (c > maxComp) maxComp = c;
    assert.equal(connected4x4(m), c <= 1, `mask 0x${m.toString(16)}`);
  }
  assert.equal(maxComp, 8, 'a 4x4 bipartite grid has at most 8 4-connected components');
  assert.equal(refComponents(0x5a5a), 8);
  assert.equal(refComponents(0xa5a5), 8);
});

// Hydrostatically still options: with filmMix: 0, zero pigment moves across flat saturated wet cells,
// so every same-bank transfer assertion below strictly fails when filmMix is disabled.
const STILL_FM = { ...DEFAULTS, dt: 0.1, slope: 0, film: 1, diffuse: 0, filmDiffuse: 0, glossyDiffuse: 0, evap: 0, edgeEvap: 0, capRate: 0, absorb: 0, settle: 0, level: 0, invade: 0, marangoni: 0, slide: 0 };
function flatPaper(w, h, seed = 9) {
  const p = makePaper(w, h, { seed, mmPerCell: 0.2, tooth: 0, fibres: 0 });
  p.height.fill(0.5);
  if (p.surface) p.surface.fill(0.5);
  if (p.valley) p.valley.fill(0.5);
  return p;
}

test('split blocks with 1- and 2-cell dry gaps across alignments isolate filmMix: fails with filmMix:0, zero cross-gap leak, positive same-bank transfer, CPU/GPU parity', async () => {
  const cases = [
    { name: 'v-1cell-x5', w: 16, h: 8, gap: (x) => x === 5, painted: (x) => x < 4, sameClean: (x) => x === 4, farBank: (x) => x >= 6 },
    { name: 'v-1cell-x6', w: 16, h: 8, gap: (x) => x === 6, painted: (x) => x < 4, sameClean: (x) => x >= 4 && x <= 5, farBank: (x) => x >= 7 },
    { name: 'v-2cell-x56', w: 16, h: 8, gap: (x) => x === 5 || x === 6, painted: (x) => x < 4, sameClean: (x) => x === 4, farBank: (x) => x >= 7 },
    { name: 'h-1cell-y5', w: 8, h: 16, gap: (_, y) => y === 5, painted: (_, y) => y < 4, sameClean: (_, y) => y === 4, farBank: (_, y) => y >= 6 },
  ];
  const cellPig = (s, i, k) => s.G[k][i] + s.D[k][i] + s.P[k][i];
  for (const tc of cases) {
    const mk = () => {
      const paper = flatPaper(tc.w, tc.h, 9), sheet = createSheet(paper, [pig, ink]);
      for (let y = 0; y < tc.h; y++) for (let x = 0; x < tc.w; x++) {
        if (tc.gap(x, y)) continue;
        const i = y * tc.w + x;
        sheet.s[i] = paper.capacity[i];
        deposit(sheet, i, 0.19, tc.painted(x, y) ? [0.16, 0.08] : [0, 0]);
      }
      return sheet;
    };
    const off = mk(), cpu = mk(), m0 = totals(cpu).pig;
    for (let k = 0; k < 5; k++) { step(off, { ...STILL_FM, filmMix: 0 }); step(cpu, STILL_FM); }
    let sameOff = 0, sameC = 0, farC = 0;
    for (let y = 0; y < tc.h; y++) for (let x = 0; x < tc.w; x++) {
      const i = y * tc.w + x;
      if (tc.sameClean(x, y)) { sameOff += cellPig(off, i, 0); sameC += cellPig(cpu, i, 0); }
      if (tc.farBank(x, y)) farC += cellPig(cpu, i, 0) + cellPig(cpu, i, 1);
    }
    assert.equal(sameOff, 0, `${tc.name}: filmMix:0 moves zero pigment into adjacent clean wet cells`);
    assert.equal(farC, 0, `${tc.name} CPU: zero cross-gap leak`);
    assert.ok(sameC > 0.01, `${tc.name} CPU: positive filmMix same-bank transfer (${sameC})`);
    const m1 = totals(cpu).pig;
    for (let k = 0; k < 2; k++) assert.ok(Math.abs(m1[k] - m0[k]) / m0[k] < 1e-5, `${tc.name} CPU mass k=${k}`);

    const gpu = mk();
    const info = attachGpu(gpu, STILL_FM, { mode: process.env.GPU_REQUIRED === '1' ? 'on' : 'auto', log: () => {} });
    if (info?.backend !== 'gpu' || !gpu._gpu) continue;
    try {
      for (let k = 0; k < 5; k++) step(gpu, STILL_FM);
      gpu._gpu.syncAll(gpu);
      let sameG = 0, farG = 0, maxDiff = 0, peak = 0;
      for (let y = 0; y < tc.h; y++) for (let x = 0; x < tc.w; x++) {
        const i = y * tc.w + x;
        if (tc.sameClean(x, y)) sameG += cellPig(gpu, i, 0);
        if (tc.farBank(x, y)) farG += cellPig(gpu, i, 0) + cellPig(gpu, i, 1);
        for (let k = 0; k < 2; k++) {
          const a = cellPig(cpu, i, k), b = cellPig(gpu, i, k);
          maxDiff = Math.max(maxDiff, Math.abs(a - b));
          peak = Math.max(peak, a);
        }
      }
      assert.equal(farG, 0, `${tc.name} GPU: zero cross-gap leak`);
      assert.ok(sameG > 0.01, `${tc.name} GPU: positive filmMix same-bank transfer (${sameG})`);
      const mg = totals(gpu).pig;
      for (let k = 0; k < 2; k++) assert.ok(Math.abs(mg[k] - m0[k]) / m0[k] < 1e-5, `${tc.name} GPU mass k=${k}`);
      assert.ok(maxDiff < 2e-3 * peak, `${tc.name} CPU/GPU parity: ${maxDiff} (peak ${peak})`);
    } finally { gpu._gpu.close(); }
  }
});

test('split-block component capacity never overflows: 8x4 beside 0x0505 matches dry-padded 12x4 and 8-component 0x5a5a works identically on CPU and GPU', async () => {
  const mkSplit = (w, mask16) => {
    const h = 4, paper = flatPaper(w, h, 17), sheet = createSheet(paper, [pig]);
    for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
      const i = y * w + x;
      sheet.s[i] = paper.capacity[i];
      deposit(sheet, i, 0.19, [0.16]);
    }
    for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
      if (!(mask16 & (1 << ((y << 2) | x)))) continue;
      const i = y * w + (4 + x);
      sheet.s[i] = paper.capacity[i];
      deposit(sheet, i, 0.19, [0]);
    }
    return sheet;
  };
  const cellP = (s, x, y) => { const i = y * s.w + x; return s.G[0][i] + s.D[0][i] + s.P[0][i]; };

  // 1) 0x0505 (4 components): 8x4 unpadded vs 12x4 dry-padded, plus filmMix: 0 control
  const off = mkSplit(8, 0x0505), unpadC = mkSplit(8, 0x0505), padC = mkSplit(12, 0x0505);
  const m0 = totals(unpadC).pig[0];
  for (let k = 0; k < 5; k++) {
    step(off, { ...STILL_FM, filmMix: 0 });
    step(unpadC, STILL_FM);
    step(padC, STILL_FM);
  }
  assert.equal(cellP(off, 4, 0) + cellP(off, 4, 2), 0, 'filmMix:0 transfers zero into 0x0505');
  assert.ok(cellP(unpadC, 4, 0) > 0.05 && cellP(unpadC, 4, 2) > 0.05, `8x4 CPU transfers into both adjacent wet cells: (${cellP(unpadC, 4, 0)}, ${cellP(unpadC, 4, 2)})`);
  assert.equal(cellP(unpadC, 6, 0) + cellP(unpadC, 6, 2), 0, '8x4 CPU: zero leak into non-adjacent 0x0505 components');
  assert.ok(Math.abs(cellP(unpadC, 4, 0) - cellP(padC, 4, 0)) < 1e-7 && Math.abs(cellP(unpadC, 4, 2) - cellP(padC, 4, 2)) < 1e-7, 'CPU: 8x4 unpadded matches 12x4 dry-padded identically');
  assert.ok(Math.abs(totals(unpadC).pig[0] - m0) / m0 < 1e-5, 'CPU 0x0505 mass conserved');

  // 2) 0x5a5a (maximum 8 components in a 4x4 block) on minimal 8x4 sheet: bits (0,1)=4, (0,3)=12 touch x=3 painted block
  const chkC = mkSplit(8, 0x5a5a);
  for (let k = 0; k < 5; k++) step(chkC, STILL_FM);
  assert.ok(cellP(chkC, 4, 1) > 0.05 && cellP(chkC, 4, 3) > 0.05, '8x4 CPU 8-component 0x5a5a transfers into adjacent wet cells');
  let isoC = 0;
  for (let y = 0; y < 4; y++) for (let x = 5; x < 8; x++) isoC += cellP(chkC, x, y);
  assert.equal(isoC, 0, '8x4 CPU 0x5a5a: zero leak to the 6 isolated checkerboard cells');
  assert.ok(Math.abs(totals(chkC).pig[0] - m0) / m0 < 1e-5, 'CPU 0x5a5a mass conserved');

  // GPU parity for unpadded 8x4 (0x0505), dry-padded 12x4 (0x0505), and 8-component 8x4 (0x5a5a)
  for (const [label, w, mask16, ref, adjY] of [
    ['8x4-0x0505', 8, 0x0505, unpadC, [0, 2]],
    ['12x4-0x0505', 12, 0x0505, padC, [0, 2]],
    ['8x4-0x5a5a', 8, 0x5a5a, chkC, [1, 3]],
  ]) {
    const gpu = mkSplit(w, mask16);
    const info = attachGpu(gpu, STILL_FM, { mode: process.env.GPU_REQUIRED === '1' ? 'on' : 'auto', log: () => {} });
    if (info?.backend !== 'gpu' || !gpu._gpu) continue;
    try {
      for (let k = 0; k < 5; k++) step(gpu, STILL_FM);
      gpu._gpu.syncAll(gpu);
      assert.ok(cellP(gpu, 4, adjY[0]) > 0.05 && cellP(gpu, 4, adjY[1]) > 0.05, `${label} GPU transfers into both adjacent wet cells`);
      let isoG = 0, maxDiff = 0, peak = 0;
      for (let y = 0; y < 4; y++) for (let x = 0; x < 8; x++) {
        const a = cellP(ref, x, y), b = cellP(gpu, x, y);
        if (x >= 5) isoG += b;
        maxDiff = Math.max(maxDiff, Math.abs(a - b));
        peak = Math.max(peak, a);
      }
      assert.equal(isoG, 0, `${label} GPU: zero leak to isolated components`);
      assert.ok(Math.abs(totals(gpu).pig[0] - m0) / m0 < 1e-5, `${label} GPU mass conserved`);
      assert.ok(maxDiff < 2e-3 * peak, `${label} CPU/GPU parity: ${maxDiff} (peak ${peak})`);
    } finally { gpu._gpu.close(); }
  }
});

test('zero-water active-mask stripe (M=1, W=0) blocks cross-stripe leak while allowing filmMix same-bank transfer (CPU and GPU)', async t => {
  const w = 16, h = 8;
  const mk = () => {
    const paper = flatPaper(w, h, 11), sheet = createSheet(paper, [pig]);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (x === 5) { sheet.M[i] = 1; sheet.W[i] = 0; continue; } // evaporated stripe with M=1, W=0
      sheet.s[i] = paper.capacity[i];
      deposit(sheet, i, 0.19, [x < 4 ? 0.16 : 0]);
    }
    return sheet;
  };
  const off = mk(), cpu = mk(), m0 = totals(cpu).pig[0];
  step(off, { ...STILL_FM, filmMix: 0 });
  step(cpu, STILL_FM);
  let sameOff = 0, sameC = 0, farC = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (x === 4) { sameOff += off.G[0][i] + off.D[0][i] + off.P[0][i]; sameC += cpu.G[0][i] + cpu.D[0][i] + cpu.P[0][i]; }
    if (x >= 6) farC += cpu.G[0][i] + cpu.D[0][i] + cpu.P[0][i];
  }
  assert.equal(sameOff, 0, 'filmMix:0 moves zero pigment into x=4');
  assert.equal(farC, 0, 'CPU: zero pigment crosses M=1, W=0 stripe');
  assert.ok(sameC > 0.01, `CPU: positive filmMix same-bank transfer (${sameC})`);
  assert.ok(Math.abs(totals(cpu).pig[0] - m0) / m0 < 1e-5);

  const gpu = mk();
  const info = attachGpu(gpu, STILL_FM, { mode: process.env.GPU_REQUIRED === '1' ? 'on' : 'auto', log: () => {} });
  if (info?.backend !== 'gpu' || !gpu._gpu) return;
  t.after(() => gpu._gpu?.close());
  step(gpu, STILL_FM);
  gpu._gpu.syncAll(gpu);
  let sameG = 0, farG = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, p = gpu.G[0][i] + gpu.D[0][i] + gpu.P[0][i];
    if (x === 4) sameG += p;
    if (x >= 6) farG += p;
  }
  assert.equal(farG, 0, 'GPU: zero pigment crosses M=1, W=0 stripe');
  assert.ok(sameG > 0.01, `GPU: positive filmMix same-bank transfer (${sameG})`);
  assert.ok(Math.abs(totals(gpu).pig[0] - m0) / m0 < 1e-5);
});

test('winding connected 4x4 mask (0x1f8f) mixes across connected blocks with CPU/GPU parity', async t => {
  const w = 16, h = 8;
  const mk = () => {
    const paper = flatPaper(w, h, 13), sheet = createSheet(paper, [pig]);
    for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) { const i = y * w + x; sheet.s[i] = paper.capacity[i]; deposit(sheet, i, 0.19, [0.16]); }
    for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
      if (0x1f8f & (1 << ((y << 2) | x))) { const i = y * w + (4 + x); sheet.s[i] = paper.capacity[i]; deposit(sheet, i, 0.19, [0]); }
    }
    for (let y = 0; y < 4; y++) for (let x = 8; x < 12; x++) { const i = y * w + x; sheet.s[i] = paper.capacity[i]; deposit(sheet, i, 0.19, [0]); }
    return sheet;
  };
  const off = mk(), cpu = mk(), m0 = totals(cpu).pig[0];
  for (let k = 0; k < 5; k++) { step(off, { ...STILL_FM, filmMix: 0 }); step(cpu, STILL_FM); }
  let rightOff = 0, rightC = 0;
  for (let y = 0; y < 4; y++) for (let x = 8; x < 12; x++) {
    const i = y * w + x;
    rightOff += off.G[0][i] + off.D[0][i] + off.P[0][i];
    rightC += cpu.G[0][i] + cpu.D[0][i] + cpu.P[0][i];
  }
  assert.equal(rightOff, 0, 'filmMix:0 transfers zero across 0x1f8f winding block');
  assert.ok(rightC > 0.01, `CPU: pigment traverses 0x1f8f winding block (${rightC})`);
  assert.ok(Math.abs(totals(cpu).pig[0] - m0) / m0 < 1e-5);

  const gpu = mk();
  const info = attachGpu(gpu, STILL_FM, { mode: process.env.GPU_REQUIRED === '1' ? 'on' : 'auto', log: () => {} });
  if (info?.backend !== 'gpu' || !gpu._gpu) return;
  t.after(() => gpu._gpu?.close());
  for (let k = 0; k < 5; k++) step(gpu, STILL_FM);
  gpu._gpu.syncAll(gpu);
  let rightG = 0, maxDiff = 0, peak = 0;
  for (let y = 0; y < 4; y++) for (let x = 0; x < 12; x++) {
    const i = y * w + x;
    const a = cpu.G[0][i] + cpu.D[0][i] + cpu.P[0][i], b = gpu.G[0][i] + gpu.D[0][i] + gpu.P[0][i];
    if (x >= 8) rightG += b;
    maxDiff = Math.max(maxDiff, Math.abs(a - b));
    peak = Math.max(peak, a);
  }
  assert.ok(rightG > 0.01, `GPU: pigment traverses 0x1f8f winding block (${rightG})`);
  assert.ok(Math.abs(totals(gpu).pig[0] - m0) / m0 < 1e-5);
  assert.ok(maxDiff < 2e-3 * peak, `0x1f8f CPU/GPU parity: ${maxDiff} (peak ${peak})`);
});
