import test from 'node:test';
import { RELOAD_LAP } from './brushes.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { makePaper } from '../../physics/paper.mjs';
import { createSheet, thickness, layersOf, dry, coherent, DEFAULTS } from '../../physics/sheet.mjs';
import { renderLayers } from '../../physics/km.mjs';
import { labOf } from '../../palette/colour.mjs';
import { createBrush, dip, stroke } from '../../physics/brush.mjs';
import { attachGpu } from '../../physics/gpu/link.mjs';
import { scriptBrushOptions } from '../script/script-brush.mjs';
import { markKey, markLayout, representativeMark, markDelivery } from '../washes/mark-swatch.mjs';
import { chargeFactor } from './scrap-swatch.mjs';

const cfg = JSON.parse(fs.readFileSync(new URL('./brushes.json', import.meta.url)));
const pigment = { K: [.35, .49, .66], S: [.06, .025, .014], rho: .05, omega: 1.4, gamma: .15 };
const glazePigment = { ...pigment, K: [.05, .12, .3] };
const kit = { shape: 'rigger', widthMm: 1.2 };

test('dry-mark charge has a continuous positive law through 0.02, core-film cap for partial coverage, and rejection of failed delivery', () => {
  for (const delivered of [0.000001, .01999, .02, .02001, .025, .04, .1, 1, 2]) {
    assert.equal(chargeFactor(delivered, { dryMark: true }), Math.min(48, 1 / delivered));
    assert.equal(chargeFactor(delivered), Math.min(16, 1 / delivered));
  }
  assert.equal(chargeFactor(0.03, { dryMark: true, core: 0.068 }), Math.min(48, 1 / 0.03, .8 / 0.068));
  assert.equal(chargeFactor(0.022, { dryMark: true, core: 0.033 }), Math.min(48, 1 / 0.022, .8 / 0.033));
  assert.equal(chargeFactor(0.004, { dryMark: true, core: 0.01 }), 48, 'very lean dry brush still reaches 48x when core is lean');
  assert.equal(chargeFactor(0.24, { dryMark: false, core: 0.35 }), Math.min(16, 1 / 0.24), 'damp marks and washes ignore dry-mark core cap');
  assert.throws(() => chargeFactor(0, { dryMark: true, core: 0.05 }), /zero pigment delivery/);
  assert.throws(() => chargeFactor(0), /zero pigment delivery/);
  for (const v of [-1, NaN, Infinity]) {
    assert.throws(() => chargeFactor(v), /finite and nonnegative/);
    assert.throws(() => chargeFactor(0.1, { dryMark: true, core: v }), /core delivery/);
  }
});

test('native fine swatches preserve physical pressure/contact and lead-in through segment and reload boundaries', () => {
  const mark = representativeMark([{ kit, radiusMm: .6, points: [[1, 1, .05], [100, 1, .055]] }]);
  const L = markLayout(mark, .26);
  assert.equal(L.mm, .26); assert.ok(L.width > 350, 'long lines grow native strips');
  const jitter = representativeMark([{ kit, radiusMm: .6, points: [[12, 8, .05], [110, 9, .055]] }]);
  assert.equal(markKey(mark), markKey(jitter), 'minor coordinate/length jitter shares a native reading');
  for (const patch of [{ radiusMm: .65 }, { pressure: .1, points: [[0, 0, .1], [99, 0, .1]] }, { kit: { ...kit, shape: 'round' } }, { held: 'fixed' }, { points: [[0, 0, .05, 140], [99, 0, .055, 140]] }, { points: [[0, 0, .05], [40, 40, .05], [0, 80, .05]] }]) assert.notEqual(markKey(mark), markKey({ ...mark, ...patch }));
  const calls = [], dips = [];
  // Observe the actual mark executor: segmentation must not restart the brush or its reload clock.
  markDelivery({ name: 'wet on dry', passes: 1 }, { ...L, pigment, paperOptions: { mmPerCell: L.mm }, charge: 1, physics: DEFAULTS,
    water: () => .62, loadCells: () => 120, paintBrush: () => ({}), dip: b => dips.push(b),
    stroke: (b, _s, p, o) => calls.push({ b, p, lift: o.lift, dipsBefore: dips.length }), step() {}, dry() {} });
  assert.equal(calls[0].dipsBefore, 2, 'the scrap reproduces BASE initial loading and first physical reload');
  assert.ok(calls.length > dips.length, 'several continuous segments per load');
  assert.ok(dips.length >= L.copies * 3, 'a long line really reloads');
  for (let i = 1; i < calls.length; i++) if (calls[i].b === calls[i - 1].b) {
    const now = calls[i].p[0], was = calls[i - 1].p.at(-1);
    if (calls[i].dipsBefore === calls[i - 1].dipsBefore) assert.deepEqual(now, was, 'no restart within a load');
    else assert.ok(Math.abs(Math.hypot(now.x - was.x, now.y - was.y) - RELOAD_LAP * now.r) < 1e-6, 'a recharged brush lands back in the line, open by the join');
  }
});

// Read transverse sections along the actual dried line, including diagonal orientations, at sheet density.
function sections(th, w, mm, angle) {
  const ux = Math.cos(angle), uy = Math.sin(angle), nx = -uy, ny = ux, peaks = [], widths = [];
  for (let t = -24; t <= 24; t++) {
    const samples = [];
    for (let n = -8; n <= 8; n += .25) {
      const x = Math.floor(64 + ux * t + nx * n), y = Math.floor(64 + uy * t + ny * n);
      samples.push(th[y * w + x]);
    }
    peaks.push(Math.max(...samples)); widths.push(samples);
  }
  const sorted = [...peaks].sort((a,b) => a-b), tau = sorted[sorted.length >> 1] * .25;
  return { continuity: peaks.filter(p => p > tau && p > 1e-8).length / peaks.length,
    width: widths.map(row => row.filter(p => p >= tau).length * .25 * mm).sort((a,b) => a-b)[widths.length >> 1], peak: sorted[sorted.length >> 1] };
}

function visibleContrast(sheet, angle) {
  const w = sheet.w, rgb = renderLayers(layersOf(sheet), [pigment, glazePigment], new Uint8ClampedArray(w*w*3).fill(255), w*w, 1);
  const values = [];
  for (let t = -24; t <= 24; t++) {
    const samples = [];
    for (let n = -8; n <= 8; n += .25) {
      const x = Math.floor(64 + Math.cos(angle)*t - Math.sin(angle)*n), y = Math.floor(64 + Math.sin(angle)*t + Math.cos(angle)*n);
      samples.push(labOf(rgb, y*w+x, [255,255,255])[0]);
    }
    const background = [...samples.slice(0,8), ...samples.slice(-8)].reduce((a,v) => a+v,0)/16;
    values.push(background - Math.min(...samples));
  }
  return values.sort((a,b) => a-b)[values.length >> 1];
}

test('0.4–0.5 mm rigger point is at least 95% continuous across native orientations and retains contrast under a glaze', { timeout: 280000 }, () => {
  for (const mm of [.13, .26]) for (const deg of [0, 30, 60, 90, 135]) {
    const w = 128, sheet = createSheet(makePaper(w, w, { mmPerCell: mm, seed: 9, coldPress: { mmPerCell: mm, bumpMm: [.5, 2], cover: 2.2, swell: .3 } }), [pigment, glazePigment]);
    const gpu = attachGpu(sheet, DEFAULTS, { mode: 'on', log() {} });
    assert.equal(gpu.backend, 'gpu');
    try {
      const radius = .6 / mm, b = createBrush({ model: 'section', radius, capacity: 100, belly: 12, feed: .4, give: .9, free: .4, film: .25, wetMix: .55, bridge: .78, bridgeSoft: 2.2, seed: 31, ...scriptBrushOptions(kit, radius, cfg) });
      dip(b, { water: .62, conc: [12, 0] });
      const a = deg * Math.PI / 180, path = [-38, 38].map(t => ({ x: 64 + Math.cos(a) * t, y: 64 + Math.sin(a) * t, r: radius, p: .35 }));
      stroke(b, sheet, path, { upright: false });
      dry(sheet, 30000, DEFAULTS, { levelMax: 140, dt: 2 }); coherent(sheet);
      assert.ok(sheet.W.every(v => v === 0), `${mm} mm/cell, ${deg}°: line must dry to W=0 before measurement`);
      const before = sections(thickness(sheet)[0], w, mm, a);
      const contrastBefore = visibleContrast(sheet, a);
      console.log(JSON.stringify({ mm, deg, before }));
      assert.ok(before.continuity >= .95, `${mm} mm/cell, ${deg}°: ${JSON.stringify(before)}`);
      assert.ok(before.width >= .35 && before.width <= .5 + mm / 2, `dried point width: ${JSON.stringify(before)}`);
      const glaze = createBrush({ model: 'section', flat: true, radius: 18, bristles: 36, capacity: 100, belly: 12, feed: .4, give: .9, free: .4, film: .25, wetMix: .3, bridge: .82, bridgeSoft: 2.4, seed: 43 });
      dip(glaze, { water: .58, conc: [0, .03] });
      stroke(glaze, sheet, [{ x: 28, y: 64, p: .8 }, { x: 100, y: 64, p: .8 }], { upright: 'sweep' });
      dry(sheet, 30000, DEFAULTS, { levelMax: 140, dt: 2 }); coherent(sheet);
      const after = sections(thickness(sheet)[0], w, mm, a);
      const contrastAfter = visibleContrast(sheet, a);
      console.log(JSON.stringify({ mm, deg, after, pigmentRetained: after.peak / before.peak, contrastBefore, contrastAfter, contrastRetained: contrastAfter / contrastBefore }));
      assert.ok(after.peak / before.peak >= .7, `${deg}° contrast retained ${after.peak / before.peak}`);
      assert.ok(contrastBefore >= 3 && contrastAfter / contrastBefore >= .7, `${deg}° visible contrast: ${contrastBefore} -> ${contrastAfter} L*`);
    } finally { sheet._gpu?.close(); }
  }
});
