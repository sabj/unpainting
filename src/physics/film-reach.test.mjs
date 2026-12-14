// How far paint touched into a wet bed runs out, against a filmed wet-in-wet sky (Unpainting 0.6 clouds proof). On the
// video a loaded touch's edge (the 10-90% fade of its tone) went from 7 mm when laid to 9-19 mm ten seconds later and
// about 20 mm at twenty, and stopped there; at ten seconds it read 4-9 mm into paper just past its shine and 19-25 mm
// into a flooded wash; a crisp painted edge on dry paper read 2.4 mm, the video's own blur. The painter lays a stroke
// into a bed at the bed's own depth, so what spreads it is the film's mixing (film-mix.mjs), stirred by the touch and
// dying away after it. Tolerance: 1 mm either side of each filmed range. Dry paper and a reserved dry shape keep their
// edge, and a wash laid into a wide bed of clean water stops well short of the bed's edge.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makePaper } from './paper.mjs';
import { createSheet, deposit, step, dry, thickness, totals, DEFAULTS } from './sheet.mjs';
import { physicalOf, physicsFields } from './pigment-physical.mjs';
import { rampedWaitSteps } from './time-chunks.mjs';
import { filmMixBox, filmMixBegin } from './film-mix.mjs';

const MM = 0.2, W = 500, H = 10, C0 = 250, TOL = 1;
const pigOf = key => ({ K: [0.46, 0.29, 0.05], S: [0.02, 0.02, 0.02], ...physicsFields(physicalOf(key)) });
const opts = o => ({ ...DEFAULTS, fixedBed: 1, granFill: 0, slideCap: 1, mmPerCell: MM, ...o });
// the painter's settle: a minute of ramped steps (six seconds); then, to stand longer, one-second steps
const settle = (sheet, O) => { for (const ph of rampedWaitSteps(60, O.dt)) for (let q = 0; q < ph.steps; q++) step(sheet, { ...O, dt: ph.dt }); };
const stand = (sheet, O, seconds) => { for (let t = 0; t < seconds; t++) step(sheet, { ...O, dt: 1 }); };
// and then the painter's dry, with its levelling phase and long tail steps
const dryOut = (sheet, O) => dry(sheet, 20000, O, { levelMax: 140, dt: 14, analyticTail: true });
function settleAndDry(sheet, O) { settle(sheet, O); dryOut(sheet, O); }
// 10-90% fade (mm) of a profile p at the edge on side s of x0, read from outside in (a dark rim does not count)
function fade(p, x0, s, ref, out = 0) {
  const z = x => (p[x] - out) / (ref - out);
  let j = s > 0 ? p.length - 1 : 0; while (j !== x0 && z(j) < 0.1) j -= s;
  let i = j; while (i !== x0 && z(i) < 0.9) i -= s;
  return Math.abs(j - i) * MM;
}
// all the pigment down each column: suspended, settled and soaked in, wet or dried
function profile(sheet) {
  const th = thickness(sheet)[0], p = new Float64Array(W);
  for (let y = 1; y < H - 1; y++) for (let x = 0; x < W; x++) p[x] += th[y * W + x];
  return p;
}
const middle = p => { let m = 0; for (let x = C0 - 10; x <= C0 + 10; x++) m += p[x]; return m / 21; };
/** A 9 mm band of paint laid at the bed's own depth into a bed `bed` mm deep and 96 mm wide over pores `sat` full (none: dry paper). */
function lay(key, { bed = 0, sat = 0 } = {}) {
  const paper = makePaper(W, H, { seed: 7, mmPerCell: MM }), sheet = createSheet(paper, [pigOf(key)]);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x, d = Math.abs(x - C0) * MM;
    if (bed > 0 && d < 48) { sheet.s[i] = paper.capacity[i] * sat; deposit(sheet, i, bed, [0]); }
    if (d < 4.5) { const add = bed > 0 ? 1e-6 : 0.15; deposit(sheet, i, add, [0.3 * (bed + add)]); }
  }
  return sheet;
}
// the band's edge (mm, the mean of its two sides) against the bed's own tone near its edges
function edgeOf(sheet, bed) {
  const p = profile(sheet), out = bed > 0 ? (p[C0 + 230] + p[C0 - 230]) / 2 : 0;
  return (fade(p, C0, 1, middle(p), out) + fade(p, C0, -1, middle(p), out)) / 2;
}
/** The band's edge ten and twenty seconds after it is laid, while the bed is wet, and the pigment then. */
function reach(key, bed, o = {}) {
  const sheet = lay(key, bed), O = opts(o), m0 = totals(sheet).pig[0];
  settle(sheet, O); stand(sheet, O, 4); const at10 = edgeOf(sheet, bed.bed);
  stand(sheet, O, 10); const at20 = edgeOf(sheet, bed.bed);
  return { at10, at20, m0, m1: totals(sheet).pig[0] };
}
const BEDS = { 'just past its shine': [{ bed: 0.045, sat: 1 }, 4, 9], 'wet with a shine': [{ bed: 0.19, sat: 0.2 }, 9, 19], flooded: [{ bed: 0.32, sat: 1 }, 19, 25] };
// a stir that never dies away: the spreading lasts as long as the film does
const LASTING = { filmMixTau: 1e9 };

for (const [name, [bed, lo, hi]] of Object.entries(BEDS)) test(`paint touched into paper ${name} runs out ${lo}-${hi} mm in ten seconds, as filmed, and has all but stopped by twenty`, () => {
  // ultramarine piles up at the band's edge in a flood (the flood's own flow; it does with no film mixing too), so its
  // fade there is not a reach; phthalo blue does not granulate
  for (const key of name === 'flooded' ? ['phthaloblue'] : ['ultramarine', 'phthaloblue']) {
    const r = reach(key, bed), none = reach(key, bed, { filmMix: 0 });
    assert.ok(r.at10 >= lo - TOL && r.at10 <= hi + TOL, `${key} at 10 s: ${r.at10.toFixed(1)} mm (${none.at10.toFixed(1)} mm with no film mixing)`);
    assert.ok(r.at20 <= 1.3 * r.at10, `${key}: ${r.at10.toFixed(1)} mm at 10 s, ${r.at20.toFixed(1)} mm at 20 s`);
    assert.ok(Math.abs(r.m1 - r.m0) <= 1e-5 * r.m0, `${key}: pigment ${r.m0} -> ${r.m1}`);
  }
});

test('a wash laid into a wet bed of clean water ten times its width stops short of the bed\'s edge', () => {
  // the band's tone in the bed's outer 3 mm (its edge 43 mm from the band's) after the bed has stood wet for a minute
  // and dried, against the band's middle
  const atEdge = (key, bed, o) => {
    const sheet = lay(key, bed), O = opts(o); settle(sheet, O); stand(sheet, O, 54); dryOut(sheet, O);
    const p = profile(sheet); let e = 0, n = 0;
    for (let x = 0; x < W; x++) { const d = Math.abs(x - C0) * MM; if (d >= 45 && d < 48) { e += p[x]; n++; } }
    return e / n / middle(p);
  };
  for (const key of ['ultramarine', 'phthaloblue']) {
    const bed = BEDS['wet with a shine'][0], e = atEdge(key, bed, {}), lasting = atEdge(key, bed, LASTING);
    assert.ok(e < 0.01, `${key}: ${(100 * e).toFixed(2)}% of the band's tone at the bed's edge (${(100 * lasting).toFixed(2)}% with a stir that never dies away)`);
  }
});

test('a stroke on dry paper keeps a crisp edge (at most 0.4 mm), where it would without the film mixing', () => {
  for (const key of ['ultramarine', 'phthaloblue']) {
    const dried = o => { const sheet = lay(key); settleAndDry(sheet, opts(o)); return edgeOf(sheet, 0); };
    const r = dried({}), none = dried({ filmMix: 0 });
    assert.ok(r <= 0.4, `${key} on dry paper: ${r.toFixed(2)} mm (${none.toFixed(2)} mm with no film mixing)`);
  }
});

test('a wash laid up to a reserved dry shape keeps its edge there (at most 0.5 mm) and leaves the shape clean', () => {
  for (const key of ['ultramarine', 'phthaloblue']) {
    const paper = makePaper(W, H, { seed: 5, mmPerCell: MM }), sheet = createSheet(paper, [pigOf(key)]), O = opts({});
    // a wet wash with a shine, deeper paint in its left half, laid up to the reserve; the paper right of it is dry
    const edge = C0 + 40;
    for (let y = 0; y < H; y++) for (let x = 20; x < edge; x++) { const i = y * W + x; sheet.s[i] = 0.2 * paper.capacity[i]; deposit(sheet, i, 0.19, [x < C0 ? 0.06 : 0.02]); }
    settleAndDry(sheet, O);
    const p = profile(sheet);
    let ref = 0; for (let x = edge - 30; x < edge - 10; x++) ref += p[x]; ref /= 20;
    let past = 0; for (let x = edge; x < W; x++) past += p[x];
    assert.equal(past, 0, `${key}: no pigment on the reserved paper`);
    const e = fade(p, C0, 1, ref);
    // ultramarine's granulation scatters its tone by more than 10% from cell to cell, so its fade is read on 1 mm means
    const e1 = key === 'ultramarine' ? fade(Float64Array.from(p, (_, x) => (p[x - 2] + p[x - 1] + p[x] + p[x + 1] + p[x + 2]) / 5 || 0).map((v, x) => (x >= edge ? 0 : v)), C0, 1, ref) : e;
    assert.ok(e1 <= 0.5, `${key}: edge at the reserve ${e1.toFixed(2)} mm`);
  }
});

test('the film mixing step alone conserves each pigment to float precision', () => {
  const w = 120, h = 60, paper = makePaper(w, h, { seed: 9, mmPerCell: MM }), sheet = createSheet(paper, [pigOf('ultramarine'), pigOf('phthaloblue')]);
  for (let y = 4; y < h - 4; y++) for (let x = 4; x < w - 4; x++) { const i = y * w + x; deposit(sheet, i, 0.05 + 0.3 * ((x * 7 + y * 13) % 17) / 17, [x < 50 ? 0.04 : 0, y < 30 ? 0.02 : 0]); }
  const wl = [], wf = [];
  for (let i = 0; i < sheet.n; i++) if (sheet.M[i]) {
    const x = i % w; let f = 0;
    if (x + 1 < w && sheet.M[i + 1]) f |= 1; if (i + w < sheet.n && sheet.M[i + w]) f |= 2; if (x > 0 && sheet.M[i - 1]) f |= 4; if (i >= w && sheet.M[i - w]) f |= 8;
    wl.push(i); wf.push(f);
  }
  const sum = k => { let m = 0; for (let i = 0; i < sheet.n; i++) m += sheet.G[k][i]; return m; }, before = [sum(0), sum(1)];
  // the paint just laid stirs the film (filmMixBegin, at the start of a step), then the exchange runs
  filmMixBegin(sheet, opts({ dt: 1 }), [[0, 0, w - 1, h - 1]]);
  const ran = filmMixBox(sheet, opts({ dt: 1 }), Int32Array.from(wl), Uint8Array.from(wf), wl.length, Int32Array.from([0, 1]), 2);
  assert.ok(ran);
  for (const k of [0, 1]) assert.ok(Math.abs(sum(k) - before[k]) <= 1e-6 * before[k], `pigment ${k}: ${before[k]} -> ${sum(k)}`);
  assert.ok(Math.abs(sheet.G[0][30 * w + 60]) > 0, 'the step spread the paint');
});

test('a film left standing after the last touch goes still: a stir under a thousandth is none and the exchange stops', () => {
  const O = opts({ dt: 1 }), lists = sheet => {
    const { w, n, M } = sheet, wl = [], wf = [];
    for (let i = 0; i < n; i++) if (M[i]) {
      const x = i % w; let f = 0;
      if (x + 1 < w && M[i + 1]) f |= 1; if (i + w < n && M[i + w]) f |= 2; if (x > 0 && M[i - 1]) f |= 4; if (i >= w && M[i - w]) f |= 8;
      wl.push(i); wf.push(f);
    }
    return [Int32Array.from(wl), Uint8Array.from(wf), wl.length];
  };
  // the next step's exchange, s seconds after the touch: the stir dies away as exp(-s / filmMixTau), a little slower at
  // the halo's front, where the mixing carries the fresh share on (0.5% there at 45 s)
  const runsAfter = s => {
    const sheet = lay('ultramarine', { bed: 0.19, sat: 0.2 }), O1 = { ...O, evap: 0, edgeEvap: 0, absorb: 0 };
    stand(sheet, O1, s);
    filmMixBegin(sheet, O1, [[0, 0, W - 1, H - 1]]);
    return filmMixBox(sheet, O1, ...lists(sheet), Int32Array.from([0]), 1);
  };
  assert.equal(runsAfter(25), true);
  assert.equal(runsAfter(75), false);
});
