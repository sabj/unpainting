import test from 'node:test';
import assert from 'node:assert/strict';
import { makePaper } from './paper.mjs';
import { createSheet, deposit, step, totals, dry, DEFAULTS, thickness } from './sheet.mjs';
import { createBrush, dip, stroke, thirsty, setStrokeVariety, edgeHalfWidth, varyPath } from './brush.mjs';
import { brushFor, TECHNIQUES } from '../planner/washes/lay.mjs';
// exact-geometry contracts of the planned stroke: run with no stroke variety and no damp-paint merge
const classic = t => { setStrokeVariety(0); t.after(() => setStrokeVariety(1)); };

const pigments = [{ K: [0.35, 0.49, 0.66], S: [0.06, 0.025, 0.014], rho: 0.05, omega: 1.4, gamma: 0.15 }];

test('explicitly lifted prepared pressure governs contact without a second automatic landing or lift', () => {
  const brush = createBrush({ model: 'section', radius: 3, seed: 11 });
  const path = [{ x: 20, y: 20, p: .06 }, { x: 20, y: 20.4, p: .06 }, { x: 20, y: 24, p: 0 }];
  const varied = varyPath(brush, path, { mmPerCell: .26 });
  assert.equal(varied[0].p, .06, 'the live landing stays on the paper');
  assert.equal(varied.at(-1).p, 0, 'lifted travel stays lifted');
  const ordinary = varyPath(brush, path.map(q => ({ ...q, p: .6 })), { mmPerCell: .26 });
  assert.ok(ordinary[0].p < .6, 'an ordinary pressure path still lands');
  assert.equal(ordinary.at(-1).p, 0, 'an ordinary pressure path still lifts');
  assert.ok(varyPath(brush, path.map(({ p, ...q }) => q), { mmPerCell: .26 })[0].p < .2,
    'the brush still supplies a landing when the path does not supply pressure');
});
const inventory = (sheet, brush) => {
  const t = totals(sheet);
  return [t.water + brush.resW + brush.hairs.reduce((sum, hr) => sum + hr.water, 0),
    t.pig[0] + brush.resP[0] + brush.hairs.reduce((sum, hr) => sum + hr.pig[0], 0)];
};

test('a loaded brush mixes pigment into standing water without creating water or pigment', () => {
  const sheet = createSheet(makePaper(64, 64), pigments);
  for (let y = 8; y < 56; y++) for (let x = 8; x < 56; x++) deposit(sheet, y * 64 + x, 0.8, [0.02]);
  const brush = createBrush({ flat: true, radius: 12, wetMix: 0.7, capacity: 60 });
  dip(brush, { water: 1, conc: [0.9] });
  const before = inventory(sheet, brush);
  stroke(brush, sheet, [{ x: 32, y: 12, p: 1, r: 8 }, { x: 34, y: 50, p: 1, r: 14 }], { upright: true });
  const after = inventory(sheet, brush);
  for (let k = 0; k < 2; k++) assert.ok(Math.abs(after[k] - before[k]) < 1e-4);
  assert.ok(sheet.G[0][32 * 64 + 32] > 0.02);
  for (const field of [sheet.W, sheet.G[0], sheet.D[0]]) assert.ok(field.every(v => Number.isFinite(v) && v >= 0));
});

test('a clean wet brush takes pigment from the film and conserves the combined inventory', () => {
  const sheet = createSheet(makePaper(64, 64), pigments);
  for (let y = 8; y < 56; y++) for (let x = 8; x < 56; x++) deposit(sheet, y * 64 + x, 0.8, [0.5]);
  const brush = createBrush({ flat: true, radius: 12, wetMix: 0.7, capacity: 60 });
  dip(brush, { water: 1, conc: [0] });
  const before = inventory(sheet, brush);
  stroke(brush, sheet, [{ x: 32, y: 12, p: 1 }, { x: 32, y: 50, p: 1 }]);
  const after = inventory(sheet, brush);
  for (let k = 0; k < 2; k++) assert.ok(Math.abs(after[k] - before[k]) < 1e-4);
  assert.ok(brush.hairs.some(hr => hr.pig[0] > 0));
  assert.ok(sheet.G[0][32 * 64 + 32] < 0.5);
});

test('a brush held upright to its sweep lays its width along a row, as it does down the sheet', () => {
  const lay = path => {
    const sheet = createSheet(makePaper(64, 64), pigments), brush = createBrush({ flat: true, radius: 8, splay: 0 });
    dip(brush, { water: 1, conc: [0.9] });
    stroke(brush, sheet, path, { upright: 'sweep', lift: false });
    return i => sheet.G[0][i] + sheet.D[0][i] > 0;
  };
  const level = lay([{ x: 8, y: 32, p: 1, r: 6 }, { x: 56, y: 32, p: 1, r: 6 }]);
  const down = lay([{ x: 32, y: 8, p: 1, r: 6 }, { x: 32, y: 56, p: 1, r: 6 }]);
  let rows = 0, cols = 0;
  for (let k = 0; k < 64; k++) { if (level(k * 64 + 32)) rows++; if (down(32 * 64 + k)) cols++; }
  assert.ok(cols >= 11, `down the sheet it lays ${cols} cells across`);
  assert.ok(rows >= cols - 1, `along a row it lays ${rows} cells across`);
});

test('a narrowed flat brush leaves the planned dry margin untouched', t => {
  classic(t);
  const sheet = createSheet(makePaper(64, 64), pigments);
  const brush = createBrush({ flat: true, radius: 24, splay: 0 });
  dip(brush, { water: 1, conc: [0.9] });
  stroke(brush, sheet, [{ x: 32, y: 10, p: 1, r: 6 }, { x: 32, y: 50, p: 1, r: 6 }], { upright: true, lift: false });
  for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) if (x < 25 || x > 38) {
    assert.equal(sheet.G[0][y * 64 + x] + sheet.D[0][y * 64 + x], 0);
  }
  assert.ok(totals(sheet).pig[0] > 0);
});


for (const dryBetween of [false, true]) for (const sameBrush of [false, true]) {
  test(`lifted contact does not depend on idle sampler ticks: dry=${dryBetween}, sameBrush=${sameBrush}`, () => {
    const paint = idleTicks => {
      const sheet = createSheet(makePaper(64, 64, { seed: 9 }), pigments);
      let brush;
      for (let pass = 0; pass < 2; pass++) {
        if (!brush || !sameBrush) brush = createBrush({ flat: true, radius: 3, capacity: 100,
          belly: 12, feed: 0.4, bridge: 1, splay: 0, seed: 31 });
        dip(brush, { water: 0.7, conc: [0.4] });
        if (pass) {
          if (dryBetween) dry(sheet, 1000, DEFAULTS);
          sheet.clock += idleTicks;
        }
        const before = inventory(sheet, brush)[1];
        stroke(brush, sheet, [{ x: 24, y: 30, p: 1 }, { x: 26, y: 30, p: 1 }], { upright: 'sweep' });
        assert.ok(Math.abs(inventory(sheet, brush)[1] - before) < 1e-5);
      }
      return sheet;
    };
    const immediate = paint(0), delayed = paint(20);
    for (const field of ['W', 'G', 'D', 's', 'P']) assert.deepEqual(immediate[field], delayed[field]);
  });
}

test('splitting an uninterrupted brush path does not change its contact or pigment', t => {
  classic(t);
  const paint = chunks => {
    const sheet = createSheet(makePaper(64, 64, { seed: 9 }), pigments);
    const brush = createBrush({ flat: true, radius: 3, capacity: 100, belly: 12,
      feed: 0.4, bridge: 1, splay: 0, seed: 31 });
    dip(brush, { water: 0.7, conc: [0.4] });
    for (const [from, to] of chunks) stroke(brush, sheet,
      [{ x: from, y: 30, p: 1 }, { x: to, y: 30, p: 1 }], { upright: 'sweep', lift: false });
    return sheet;
  };
  const whole = paint([[14, 40]]), chunked = paint([[14, 18], [18, 22], [22, 40]]);
  for (const field of ['W', 'G', 'D', 's', 'P']) assert.deepEqual(chunked[field], whole[field]);
});


test('switching brushes starts a new contact even when the previous stroke stays down', () => {
  const paint = idleTicks => {
    const sheet = createSheet(makePaper(64, 64, { seed: 9 }), pigments);
    for (let pass = 0; pass < 2; pass++) {
      const brush = createBrush({ flat: true, radius: 3, capacity: 100, belly: 12,
        feed: 0.4, bridge: 1, splay: 0, seed: 31 });
      dip(brush, { water: 0.7, conc: [0.4] });
      if (pass) sheet.clock += idleTicks;
      stroke(brush, sheet, [{ x: 24, y: 30, p: 1 }, { x: 26, y: 30, p: 1 }],
        { upright: 'sweep', lift: false });
    }
    return sheet;
  };
  const immediate = paint(0), delayed = paint(20);
  for (const field of ['W', 'G', 'D', 's', 'P']) assert.deepEqual(immediate[field], delayed[field]);
});

test('a thirsty brush lifts pigment off a wet wash instead of laying more on it', () => {
  const sheet = createSheet(makePaper(64, 64, { seed: 4 }), pigments);
  for (let y = 8; y < 56; y++) for (let x = 8; x < 56; x++) deposit(sheet, y * 64 + x, 0.8, [0.05]);
  step(sheet);
  const brush = createBrush({ flat: true, radius: 8, capacity: 60, splay: 0 });
  dip(brush, { water: 1, conc: [0.9] });   // loaded with strong paint, then squeezed out on the rag
  thirsty(brush);
  assert.ok(brush.hairs.every(hr => hr.pig[0] === 0));
  const underThePath = () => {
    let t = 0;
    for (let y = 12; y <= 50; y++) for (let x = 26; x <= 38; x++) { const i = y * 64 + x; t += sheet.G[0][i] + sheet.P[0][i] + sheet.D[0][i]; }
    return t;
  };
  const before = underThePath(), had = inventory(sheet, brush);
  stroke(brush, sheet, [{ x: 32, y: 12, p: 1 }, { x: 32, y: 50, p: 1 }], { upright: true });
  const after = underThePath();
  assert.ok(after < before, `the path holds ${after} pigment, up from ${before}`);
  assert.ok(brush.hairs.some(hr => hr.pig[0] > 0), 'the brush picked nothing up');
  const now = inventory(sheet, brush);
  for (let k = 0; k < 2; k++) assert.ok(Math.abs(now[k] - had[k]) < 1e-4);
});

const meteredStroke = (loadWater, { wet = false, water = 0.62 } = {}) => {
  const sheet = createSheet(makePaper(360, 48, { seed: 9 }), pigments);
  if (wet) for (let i = 0; i < sheet.n; i++) deposit(sheet, i, 0.3, [0]);
  const brush = createBrush({ flat: true, radius: 3, bristles: 12, loadWater,
    depositDepth: 0.2, bridge: 0.78, bridgeSoft: 2.2, splay: 0, wetMix: 0.55 });
  dip(brush, { water, conc: [0.4] });
  const before = inventory(sheet, brush);
  const carried = brush.resW + brush.hairs.reduce((a, hr) => a + hr.water, 0);
  assert.ok(Math.abs(carried - loadWater * water) < 1e-8, 'dip must honour the physical volume');
  stroke(brush, sheet, [{ x: 8, y: 24, p: 1 }, { x: 350, y: 24, p: 1 }]);
  const after = inventory(sheet, brush);
  for (let k = 0; k < 2; k++) assert.ok(Math.abs(after[k] - before[k]) < 1e-4, `inventory ${k}`);
  return { sheet, brush };
};

test('a larger metered load extends the stroke without deepening its film', t => {
  classic(t);
  const a = meteredStroke(200), b = meteredStroke(400);
  const depth = (s, x) => s.W[24 * s.w + x] + s.s[24 * s.w + x];
  for (let x = 12; x < 60; x++) {
    assert.ok(Math.abs(depth(a.sheet, x) - 0.2) < 1e-6, `continuous film at ${x}`);
    assert.ok(Math.abs(depth(a.sheet, x) - depth(b.sheet, x)) < 1e-6);
  }
  // where the solid film ends: past it a running-dry brush breaks on the tooth's hollows, so the last full cell says
  // how far the broken tail reaches, not how far the load laid its film
  const solidTo = s => { for (let x = 12; x < 350; x++) if (depth(s, x) <= 0.19) return x; return 350; };
  assert.ok(solidTo(b.sheet) > solidTo(a.sheet) * 1.7, `solid film to ${solidTo(b.sheet)} against ${solidTo(a.sheet)}`);
  assert.ok(depth(b.sheet, 348) < 0.01, 'finite reservoir must run dry');
  assert.ok(a.brush.resW < 0.01, `only a retained lift-off bead remains: ${a.brush.resW}`);
});

test('metered wet-on-dry strokes stay local through active sheet physics', () => {
  const { sheet } = meteredStroke(400);
  const initial = totals(sheet).pig[0];
  for (let i = 0; i < 100; i++) step(sheet);
  let outside = 0;
  for (let y = 0; y < sheet.h; y++) for (let x = 0; x < sheet.w; x++) if (y < 19 || y > 28) {
    const i = y * sheet.w + x;
    outside += sheet.G[0][i] + sheet.D[0][i] + sheet.P[0][i];
  }
  assert.ok(outside / initial < 0.01, `escaped pigment fraction ${outside / initial}`);
  assert.ok(Math.abs(totals(sheet).pig[0] - initial) < 1e-4);
  assert.ok(totals(sheet).water < 248, 'evaporation and pore drying remain active');
});

test('metered brush still mixes with wet paper and a blotted tip still breaks up', () => {
  const wet = meteredStroke(400, { wet: true });
  assert.ok(wet.sheet.G[0].some(v => v > 0), 'wet mixing remains active');
  const dry = meteredStroke(400, { water: 0.15 });
  let gaps = 0;
  for (let x = 12; x < 60; x++) if (dry.sheet.D[0][24 * dry.sheet.w + x] < 1e-8) gaps++;
  assert.ok(gaps > 0, 'a deliberately blotted brush retains tooth skipping');
});


test('zero metering options preserve legacy stroke fields exactly', () => {
  const paint = opts => {
    const sheet = createSheet(makePaper(64, 64, { seed: 9 }), pigments);
    const brush = createBrush({ flat: true, radius: 4, bridge: 0.78, ...opts });
    dip(brush, { water: 0.62, conc: [0.4] });
    stroke(brush, sheet, [{ x: 12, y: 30, p: 1 }, { x: 52, y: 30, p: 1 }]);
    return sheet;
  };
  const a = paint({}), b = paint({ loadWater: 0, depositDepth: 0 });
  for (const field of ['W', 'G', 'D', 's', 'P']) assert.deepEqual(a[field], b[field]);
});

// stroke variety
const varietySheet = () => createSheet(makePaper(120, 60, { seed: 5, mmPerCell: 0.2 }), [{ K: [0.86, 0.86, 0.06], S: [0.005, 0.005, 0.09], rho: 0.01, omega: 3.1, gamma: 0.91 }]);
const flatBrush = () => createBrush({ flat: true, radius: 8, bristles: 16, capacity: 100, belly: 12, feed: 0.4, give: 0.9, free: 0.4, film: 0.25, splay: 0.03, stiffness: 8, seed: 11 });
const across = y => Array.from({ length: 41 }, (_, k) => ({ x: 10 + 2.5 * k, y, p: 0.9 }));
const mass = sheet => { const t = new Float64Array(sheet.w * sheet.h); for (let i = 0; i < t.length; i++) t[i] = sheet.D[0][i] + sheet.G[0][i]; return t; };
test('stroke variety is deterministic for a seed', () => {
  const run = () => { const sheet = varietySheet(), b = flatBrush(); for (const y of [20, 32]) { dip(b, { water: 0.62, conc: [0.35] }); stroke(b, sheet, across(y)); } return mass(sheet); };
  assert.deepEqual(run(), run());
});
test('two strokes from the same brush and load are not the same rectangle', () => {
  const sheet = varietySheet(), b = flatBrush();
  for (const y of [15, 45]) { dip(b, { water: 0.62, conc: [0.35] }); stroke(b, sheet, across(y)); }
  const m = mass(sheet), edge = y0 => { const e = []; for (let x = 30; x < 90; x++) { let y = y0 - 14; while (y < y0 && m[y * sheet.w + x] <= 0.01) y++; e.push(y - y0); } return e; };
  const a = edge(15), b2 = edge(45);
  assert.notDeepEqual(a, b2, 'the two top edges follow different lines');
  const sd = e => { const mu = e.reduce((s, v) => s + v, 0) / e.length; return Math.sqrt(e.reduce((s, v) => s + (v - mu) ** 2, 0) / e.length); };
  assert.ok(sd(a) > 0.3, `the edge is not ruled straight (sd ${sd(a).toFixed(2)} cells)`);
});
test('a same-load overlap does not stack a second coat; the merge does no harm', t => {
  // 6 mm wet-on-dry flat strokes 5 mm apart at 4.655 cells per mm
  t.after(() => setStrokeVariety(1));
  const T = TECHNIQUES['wet on dry'], cpm = 4.655;
  const lay = merge => {
    setStrokeVariety(0, { merge });
    const sheet = createSheet(makePaper(140, 80, { seed: 31, mmPerCell: 1 / cpm }), [{ K: [0.86, 0.86, 0.06], S: [0.005, 0.005, 0.09], rho: 0.01, omega: 3.1, gamma: 0.91 }]);
    for (const y of [25, 25 + 5 * cpm]) {
      const b = brushFor(3 * cpm, T, 11); dip(b, { water: T.water, conc: [0.35] });
      stroke(b, sheet, Array.from({ length: 50 }, (_, k) => ({ x: 10 + 2.4 * k, y, p: 0.9 })), { upright: 'sweep', between: k => { if (k % 2 === 0) step(sheet); } });
      for (let k = 0; k < 6; k++) step(sheet);
    }
    const m = mass(sheet), row = y => { let s = 0; for (let x = 40; x < 100; x++) s += m[y * sheet.w + x]; return s; };
    return (row(36) + row(37)) / (row(25) + row(26));
  };
  const stacked = lay(0), merged = lay(1);
  // The second stroke's free liquid joins the first stroke's bead instead of soaking in under it (sheet.mjs soak), so
  // even without the merge the overlap is far from a full second coat (it was 1.3 or more when the pores drank it).
  assert.ok(stacked < 1.25, `without the merge the overlap is not a second coat (${stacked.toFixed(2)})`);
  // The merge trades paint with damp paint only (W under 0.02); the first stroke now stands as a bead six steps on,
  // so the merge has nothing to trade with here (it made the seam 0.07 weaker when the pores drank the first stroke).
  assert.ok(merged <= stacked + 0.01, `with it the seam is no stronger (${merged.toFixed(2)} vs ${stacked.toFixed(2)})`);
});
test('paint charged into a glossy film mixes out into it (filmDiffuse); on dry paper nothing changes', () => {
  const run = (prewet, filmDiffuse) => {
    // filmDiffuse alone: the touch's own stir in the film (film-mix.mjs, film-reach.test.mjs) carries it further still
    const O = { ...DEFAULTS, filmDiffuse, filmMix: 0 }, sheet = varietySheet(), wet = flatBrush(), b = createBrush({ radius: 3, bristles: 9, capacity: 60, seed: 4 });
    if (prewet) for (const y of [20, 30, 40]) { dip(wet, { water: 0.9, conc: [0] }); stroke(wet, sheet, across(y)); }
    dip(b, { water: 0.85, conc: [0.6] }); stroke(b, sheet, Array.from({ length: 11 }, (_, k) => ({ x: 45 + 3 * k, y: 30, p: 0.8 })), { between: k => { if (k % 2 === 0) step(sheet, O); } });
    for (let k = 0; k < 120; k++) step(sheet, O);
    const m = mass(sheet); let near = 0, far = 0;
    for (let x = 50; x < 70; x++) { for (let y = 28; y <= 32; y++) near += m[y * sheet.w + x]; for (const y of [22, 23, 37, 38]) far += m[y * sheet.w + x]; }
    return { far: far / near, m };
  };
  const on = run(true, 0.2), off = run(true, 0);
  assert.ok(on.far > 1.5 * off.far, `paint reaches 1.5 mm out on a glossy film (${on.far.toFixed(4)} vs ${off.far.toFixed(4)} without)`);
  const d1 = run(false, 0.2).far, d0 = run(false, 0).far;
  assert.ok(Math.abs(d1 - d0) < 1e-3 && d1 < 0.01, `on dry paper the paint stays in its own stroke (${d1.toFixed(4)} vs ${d0.toFixed(4)})`);
});

// A wide plane is laid in lanes. A painter overlaps each stroke onto the last by the brush's ragged edge, so the fading
// edge of one fills the fading edge of the next: no bare strip and no doubled band. edgeHalfWidth is the middle of that
// edge. Two lanes laid at twice it apart dry as evenly across their join as within a lane; at the old 3.5% overlap the
// join dries as a ridge.
test('two flat-brush lanes at twice the edge half-width dry as evenly across the join as within a lane', () => {
  // the brush's contact width is under test, so the paint does not granulate: a granulating one's millimetre mottle
  // (src/physics/grain-field.mjs) moves the row profile by as much as the two pitches differ
  const r = 40, W = 10 * r, H = 5 * r, mm = 280 / 1200;
  const lay = halfPitch => {
    // a sheet without cockle (paper.mjs): what this measures is the lanes, the levelling or the grain, not the pooling
    const sheet = createSheet(makePaper(W, H, { cockle: { rmsMm: 0 }, seed: 9, mmPerCell: mm, toothScale: .2, coldPress: { mmPerCell: mm, bumpMm: [.5, 2], cover: 2.2, swell: .3 } }), [{ K: [.06, .26, .48], S: [.02, .02, .02], rho: .05, omega: 1.4, gamma: 0 }]);
    const lanes = [H / 2 - halfPitch, H / 2 + halfPitch];
    lanes.forEach((y, k) => {
      const b = createBrush({ flat: true, radius: r, bristles: 2 * r, capacity: 100, belly: 12, feed: .4, give: .9, free: .4, film: .25, splay: .03, stiffness: 8, seed: 31 + k });
      dip(b, { water: 1, conc: [.05] });
      stroke(b, sheet, Array.from({ length: 80 }, (_, i) => ({ x: r + i * (W - 2 * r) / 79, y, r, p: .9 })), { lift: true });
    });
    dry(sheet, 40000, DEFAULTS);
    const prof = [];
    for (let y = 0; y < H; y++) { let s = 0, c = 0; for (let x = Math.round(W * .2); x < Math.round(W * .8); x++) { const i = y * W + x; s += sheet.G[0][i] + sheet.D[0][i] + sheet.P[0][i] + sheet.layers.reduce((a, L) => a + (L[0]?.[i] ?? 0), 0); c++; } prof.push(s / c); }
    // the most the rows within 4 cells of y stray from the mean of the rows 6 to 12 cells either side
    const dev = y => { const ring = []; for (let d = 6; d <= 12; d++) ring.push(prof[y - d], prof[y + d]); const m = ring.reduce((a, v) => a + v, 0) / ring.length; let worst = 0; for (let d = -4; d <= 4; d++) worst = Math.max(worst, Math.abs(prof[y + d] - m) / m); return worst; };
    return { join: dev(Math.round(H / 2)), body: Math.max(...lanes.map(y => dev(Math.round(y)))) };
  };
  const edge = edgeHalfWidth(r, { pressure: .9, splay: .03 });
  assert.ok(edge > .85 * r && edge < r, `edge half-width ${edge.toFixed(1)} of radius ${r}`);
  const even = lay(edge), old = lay(r / 1.035);
  assert.ok(even.join <= even.body, `the join strays ${even.join.toFixed(4)}, the lane body ${even.body.toFixed(4)}`);
  // The contact-width calibration must improve on the old geometric overlap.
  assert.ok(even.join < old.join, `calibrated join ${even.join}, old overlap ${old.join}`);
});

// An accent is a lightly loaded point that lays paint (brush-review item 8). A small round dipped below its hairs' free
// threshold, drawn through a wash still wet, drinks from it, but the paint on its hairs is joined to the wash's water by
// the touch and goes into it, so it lays at least half of what it lays over the same wash dried. Before, it only drank
// and laid a tenth of that.
const accentThrough = wet => {
  const pigs = [{ K: [0.35, 0.49, 0.66], S: [0.06, 0.025, 0.014], rho: 0.05, omega: 1.4, gamma: 0.15 }, { K: [0.9, 0.7, 0.4], S: [0.02, 0.02, 0.02], rho: 0.05, omega: 1.2, gamma: 0.1 }];
  const sheet = createSheet(makePaper(120, 48, { seed: 9 }), pigs);
  const flat = createBrush({ flat: true, radius: 14, bristles: 28, capacity: 100, belly: 12, feed: 0.4, give: 0.9, free: 0.4, film: 0.25, wetMix: 0.55, bridge: 0.78, bridgeSoft: 2.2, seed: 5 });
  dip(flat, { water: 0.62, conc: [0.3, 0] }); stroke(flat, sheet, [{ x: 4, y: 24, p: 0.9 }, { x: 116, y: 24, p: 0.9 }], { upright: 'sweep' });
  if (wet) for (let j = 0; j < 10; j++) step(sheet); else dry(sheet, 30000, DEFAULTS, { levelMax: 140, dt: 2 });
  const round = createBrush({ radius: 2.5, bristles: 8, capacity: 26, belly: 2, feed: 0.08, give: 0.7, free: 0.4, film: 0.22, wetMix: 0.15, bridge: 0.55, bridgeSoft: 1.2, seed: 31 });
  dip(round, { water: 0.3, conc: [0, 0.5] });
  const before = totals(sheet).pig[1];
  stroke(round, sheet, Array.from({ length: 61 }, (_, k) => ({ x: 30 + k, y: 24 + 3 * Math.sin(k / 9), p: 0.7 })));
  return totals(sheet).pig[1] - before;
};
test('a damp round carrying paint, drawn through a wet wash, lays its paint into it', () => {
  const wet = accentThrough(true), dried = accentThrough(false);
  assert.ok(dried > 0 && wet >= 0.5 * dried, `laid ${wet.toFixed(3)} through the wet wash against ${dried.toFixed(3)} over it dried`);
});

// A light, lightly loaded brush dragged side-on over cold-press touches the tops of the tooth and skips its hollows. The
// tooth level under a fibre is read in the height's own units (paper.mjs toothRange); against the tooth stretched to 0..1
// the coarse hills read as sunk below their own fibres, and the brush touched them less than the hollows.
test('a dry brush touches the coarse hills of cold-press tooth more than the ground between them', () => {
  const mmc = 280 / 480, W = 160, H = 60, by = { hill: [0, 0], low: [0, 0] };
  for (const seed of [9, 10, 11]) {
    const paper = makePaper(W, H, { mmPerCell: mmc, seed, toothScale: 0.2, fibres: 0.5, tooth: 0.5, coldPress: { mmPerCell: mmc } });
    const sheet = createSheet(paper, [{ K: [0.35, 0.49, 0.66], S: [0.06, 0.025, 0.014], rho: 0.05, omega: 1.4, gamma: 0.15 }]), r = 2 / mmc, y = H / 2;
    const b = createBrush({ flat: true, radius: r, bristles: Math.max(12, Math.ceil(2 * r)), capacity: 100, belly: 12, feed: 0.4, give: 0.9, free: 0.4, film: 0.25, splay: 0.03, stiffness: 8, seed: 31, wetMix: 0, bridge: 0.38, bridgeSoft: 1.0 });
    dip(b, { water: 0.22, conc: [0.5] }); stroke(b, sheet, [{ x: 15, y, p: 0.9 }, { x: W - 15, y, p: 0.9 }], { upright: 'sweep' });
    const th = thickness(sheet)[0];
    for (let yy = Math.ceil(y - 0.3 * r); yy <= Math.floor(y + 0.3 * r); yy++) for (let x = Math.ceil(15 + r); x <= Math.floor(W - 15 - r); x++) {
      const i = yy * W + x, k = paper.tooth[i] > 2 / 3 ? 'hill' : 'low'; by[k][0]++; if (th[i] > 0) by[k][1]++;
    }
  }
  const share = ([n, hit]) => hit / n;
  assert.ok(share(by.hill) > share(by.low), `touched ${share(by.hill).toFixed(2)} of the hills against ${share(by.low).toFixed(2)} of the lower ground`);
});
