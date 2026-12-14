import test from 'node:test';
import assert from 'node:assert/strict';
import { planScriptWashes } from '../script/script-washes.mjs';
import { checkBlot, blotLayer, layBlot } from './blot-passage.mjs';
import { blotContacts, blotPickup } from './blot-mask.mjs';
import { makePaper } from '../../physics/paper.mjs';
import { createSheet, deposit, dry, fix, DEFAULTS } from '../../physics/sheet.mjs';
import { renderLayers } from '../../physics/km.mjs';
import { labOf } from '../../palette/colour.mjs';
import { physicalOf, physicsFields } from '../../physics/pigment-physical.mjs';
import { looseLiftShare } from '../../physics/lift.mjs';

const pigments = [
  { key: 'ultramarine', name: 'Ultramarine', K: [0.4625, 0.2934, 0.0496], S: [0.02, 0.02, 0.02], ...physicsFields(physicalOf('ultramarine')) },
  { key: 'phthaloblue', name: 'Phthalo blue', K: [0.62, 0.21, 0.07], S: [0.02, 0.02, 0.02], ...physicsFields(physicalOf('phthaloblue')) },
];
const sky = { id: 'sky', stage: 1, kind: 'wash', paper: 'wet', brush: 'mop', paint: { pigments: { ultramarine: 1 }, dilution: 'medium' }, region: [[4, 4], [76, 4], [76, 56], [4, 56]], handling: { direction: 0, load: 'flooded' } };
const cloud = { id: 'cloud', stage: 1, kind: 'blot', into: 'sky', region: [[22, 18], [40, 12], [58, 18], [60, 30], [40, 36], [20, 30]], widthMm: 12 };
const script = (...passages) => ({ format: 'painting-script 2', sheet: { widthMm: 80, heightMm: 60 }, brushes: { mop: { widthMm: 20, shape: 'round' } }, passages });
const plan = (...passages) => { const log = console.log; console.log = () => {}; try { return planScriptWashes({ script: script(...passages), k: 2, w: 160, h: 120, pigments, sheetWidthMm: 80 }); } finally { console.log = log; } };

test('a blot compiles to its own layer after the wash it lifts from, and the wash laid next into that one stays wet', () => {
  const belly = { ...sky, id: 'belly', stage: 2, into: 'sky', wait: 'none', paper: undefined, region: [[26, 30], [54, 30], [52, 36], [28, 36]] };
  const out = plan(sky, cloud, { id: 'wisp', kind: 'blot', strokes: [{ at: [66, 46] }, { points: [[10, 46], [24, 48]] }], widthMm: 8, strength: 0.4 }, belly);
  assert.deepEqual(out.layers.map(l => [l.shapes.length, Boolean(l._blot), Boolean(l._keepWet)]), [[1, false, false], [0, true, false], [0, true, false], [1, false, true]]);
  const b = out.layers[1]._blot, firm = blotPickup('medium');
  assert.deepEqual([b.id, b.wait, b.widthMm, b.strength, b.pigmentShare, b.underShare], ['cloud', 'none', 12, firm.strength, firm.pigmentShare, 1]);
  assert.deepEqual(b.contacts, blotContacts(cloud, { seed: 0 }));
  assert.deepEqual([out.layers[2]._blot.strength, out.layers[2]._blot.pigmentShare], [blotPickup(0.4).strength, blotPickup(0.4).pigmentShare]);
  const said = out.instructions[1];
  assert.deepEqual([said.id, said.kind, said.move, said.script.passage, said.script.into, said.blot.presses], ['blot/s1/cloud', 'blot', 'blot on wet', 'cloud', 'sky', b.contacts.length]);
  assert.ok(said.areaMm2 > 400 && said.areaMm2 < 2400, `${said.areaMm2} mm2 of contact`);
  assert.deepEqual([out.summary.blots, out.summary.washes, out.summary.kinds.blot], [2, 2, 2]);
});

test('script fields: a blot takes a region or presses, a width, one firmness, into and wait; everything of a brush or of paint is refused by name', () => {
  const ok = patch => plan(sky, { ...cloud, ...patch });
  const refused = (field, patch, base = cloud) => assert.throws(() => plan(sky, { ...base, ...patch }), e => /passage cloud/.test(e.message) && e.message.includes(field), `${field} is refused`);
  for (const patch of [{}, { wait: 'none' }, { wait: 'damp' }, { into: undefined }, { strength: 1 }, { handling: { pressure: 'light' } }, { handling: { pressure: 'firm', look: 'a soft cloud' } }, { widthMm: 3 }, { widthMm: 80 },
    { region: undefined, regions: [cloud.region] }, { region: undefined, strokes: [{ at: [30, 30] }] }, { region: undefined, strokes: [{ points: [[20, 20], [40, 24], [60, 20]], look: 'along the crest' }] }]) assert.doesNotThrow(() => ok(patch));
  for (const [field, patch] of [['paint', { paint: { pigments: { ultramarine: 1 } } }], ['charges', { charges: [{ pigments: { ultramarine: 1 }, at: [[30, 30]] }] }], ['brush', { brush: 'mop' }], ['paper', { paper: 'wet' }],
    ['edges', { edges: 'lost' }], ['soften', { soften: 'top' }], ['glaze', { glaze: [1, 2] }], ['reserve', { reserveRegions: [[[30, 20], [36, 20], [36, 26]]] }], ['count', { count: 3 }], ['character', { character: { size: 'even' } }],
    ['feather', { feather: 0.4 }], ['flat', { flat: true }], ['tilt', { tilt: { deg: 3 } }], ['paths', { paths: [[[20, 20], [40, 24]]] }], ['graded', { graded: { direction: 90, start: 1, end: 2 } }],
    ['wait', { wait: 'dry' }], ['strength', { strength: 0 }], ['strength', { strength: 1.2 }], ['strength', { strength: 0.5, handling: { pressure: 'firm' } }],
    ['handling.pressure', { handling: { pressure: 'swell' } }], ['handling.pressure', { handling: { pressure: [0.2, 0.9] } }], ['handling.pressure', { handling: { pressure: 0.5 } }],
    ['handling.direction', { handling: { direction: 30 } }], ['handling.load', { handling: { load: 'damp' } }], ['handling.mark', { handling: { mark: 'leaf' } }],
    ['widthMm', { widthMm: 2 }], ['widthMm', { widthMm: 120 }]]) refused(field, patch);
  const dab = { ...cloud, region: undefined };
  for (const [field, strokes] of [['stroke.from', [{ from: [30, 30], direction: 0, lengthMm: 20 }]], ['stroke.pressure', [{ at: [30, 30], pressure: 'firm' }]], ['stroke.brush', [{ at: [30, 30], brush: 'mop' }]],
    ['stroke.lengthMm', [{ at: [30, 30], lengthMm: 12 }]], ['stroke.points', [{ points: [[20, 20, 0.5], [40, 24, 0.9]] }]], ['stroke.points', [{ points: [[20, 20]] }]]]) refused(field, { strokes }, dab);
  assert.throws(() => plan(sky, { ...dab }), /passage cloud: a blot passage needs a region to press over, or strokes/);
  assert.throws(() => plan(sky, { id: 'cloud', kind: 'blott', region: cloud.region }), /passage cloud: kind blott is not one of .*lift, blot/);
});

test('a blot is pressed on wet paint: not first, not after an eraser, not after the sheet has dried, not beside the wash', () => {
  assert.throws(() => plan({ ...cloud, into: undefined }), /passage cloud: kind is unsupported here \(a blot follows the wet passage it lifts from\)/);
  assert.throws(() => plan(sky, { id: 'rub', kind: 'erase', region: [[4, 4], [20, 4], [20, 20]], handling: { pressure: 1 } }, { ...cloud, into: undefined }), /passage cloud: kind is unsupported here/);
  assert.throws(() => plan(sky, { id: 'dried', kind: 'lift', brush: 'mop', wait: 'dry', region: [[4, 4], [20, 4], [20, 20]] }, { ...cloud, into: undefined }), /passage cloud: the tissue touches no wet paint/);
  const small = { ...sky, region: [[4, 40], [30, 40], [30, 56], [4, 56]] };
  assert.throws(() => plan(small, { ...cloud, region: undefined, strokes: [{ at: [64, 12] }], widthMm: 6 }), /passage cloud: the tissue touches no wet paint \(\d+ cells of contact on the sheet\)/);
  // a second blot, and one after a wet lift, are still on the wet wash
  assert.doesNotThrow(() => plan(sky, cloud, { ...cloud, id: 'again' }));
  assert.doesNotThrow(() => plan(sky, { id: 'swept', kind: 'lift', brush: 'mop', wait: 'damp', into: 'sky', strokes: [{ points: [[10, 46, 0.5], [30, 46, 0.9]] }] }, cloud));
});

test('checkBlot says what is wrong with the passage alone', () => {
  const at = 'painting script, passage cloud';
  assert.doesNotThrow(() => checkBlot(cloud, at));
  assert.throws(() => checkBlot({ ...cloud, widthMm: 1 }, at), /"widthMm" is the tissue's width, 3 to 80 mm, not 1/);
  assert.throws(() => checkBlot({ ...cloud, wait: 'dry' }, at), /wait "none" \(straight on, the default\) or "damp", not dry/);
  assert.throws(() => checkBlot({ ...cloud, strength: 0.5, handling: { pressure: 'firm' } }, at), /firmness is said once/);
  assert.throws(() => checkBlot({ ...cloud, handling: { pressure: 'press' } }, at), /firmness is handling.pressure light, medium, firm or "strength"/);
  assert.throws(() => checkBlot({ ...cloud, region: [[1, 1], [2, 2]] }, at), /needs a region to press over/);
  assert.throws(() => checkBlot({ ...cloud, region: undefined, strokes: [{ at: [1, 2], points: [[1, 2], [3, 4]] }] }, at), /every blot stroke is one press "at"/);
});

// a wet wash of both pigments over the middle of a small sheet, part of each already settled as loose deposit and part
// of each drawn into the pores
function wetSheet() {
  const w = 96, h = 72, sheet = createSheet(makePaper(w, h, { seed: 3, mmPerCell: 0.5 }), pigments);
  for (let y = 8; y < 64; y++) for (let x = 8; x < 88; x++) { const i = y * w + x; deposit(sheet, i, 0.25, [0.06, 0.06]); sheet.D[0][i] = sheet.D[1][i] = 0.04; sheet.P[0][i] = sheet.P[1][i] = 0.01; }
  return sheet;
}
const press = (firmness = 'firm') => blotLayer({ id: 'c', kind: 'blot', widthMm: 16, strokes: [{ at: [24, 18] }], ...(typeof firmness === 'number' ? { strength: firmness } : { handling: { pressure: firmness } }) }, blotContacts({ id: 'c', widthMm: 16, strokes: [{ at: [24, 18] }] }, { seed: 1 }), { stage: 1 }).layer._blot;

test('T10: narrow firm tissue picks up the wet ultramarine at its centre', () => {
  const sheet = wetSheet(), c = 36 * sheet.w + 48;
  const p = { id: 'c', kind: 'blot', widthMm: 3, handling: { pressure: 'firm' }, strokes: [{ at: [24.25, 18.25] }] };
  const b = blotLayer(p, blotContacts(p, { seed: 11 }), { stage: 1 }).layer._blot;
  const before = sheet.G[0][c] + sheet.D[0][c] + sheet.P[0][c];
  layBlot(sheet, b, { cellMm: 0.5 });
  const remaining = (sheet.G[0][c] + sheet.D[0][c] + sheet.P[0][c]) / before;
  console.log(`T10 centre ultramarine remaining: ${(100 * remaining).toFixed(6)}%`);
  assert.ok(remaining < 0.2, `3 mm firm press keeps ${remaining} of its ultramarine (original 95.56%)`);
});

test('a firm press on a wet wash leaves matte paper and takes a lifting pigment nearly whole, a staining one clearly less, and nothing beside the tissue', () => {
  const sheet = wetSheet(), w = sheet.w, before = { W: Float32Array.from(sheet.W), G: sheet.G.map(a => Float32Array.from(a)), D: sheet.D.map(a => Float32Array.from(a)), P: sheet.P.map(a => Float32Array.from(a)) };
  const b = press('firm'), done = layBlot(sheet, b, { cellMm: 0.5 }), c = 36 * w + 48, held = k => (sheet.G[k][c] + sheet.D[k][c] + sheet.P[k][c]) / (before.G[k][c] + before.D[k][c] + before.P[k][c]);
  assert.ok(sheet.W[c] < DEFAULTS.film, 'a firm press dries the surface film below DEFAULTS.film');
  assert.ok(held(0) < 0.2, `ultramarine keeps ${held(0)} of its paint under a firm press`);
  assert.ok(held(1) > held(0) + 0.2 && held(1) < 0.6, `phthalo keeps ${held(1)}, ultramarine ${held(0)}`);
  // the suspended pigment lifts alike; it is the settled pigment that the staining holds, and the pores keep theirs
  assert.ok(Math.abs(sheet.G[0][c] / before.G[0][c] - sheet.G[1][c] / before.G[1][c]) < 1e-6);
  assert.ok(Math.abs(sheet.D[0][c] / before.D[0][c] - (1 - b.pigmentShare * looseLiftShare(pigments[0].omega))) < 1e-3);
  assert.ok(Math.abs(sheet.D[1][c] / before.D[1][c] - (1 - b.pigmentShare * looseLiftShare(pigments[1].omega))) < 1e-3);
  assert.deepEqual([sheet.P[0][c], sheet.P[1][c]], [before.P[0][c], before.P[1][c]]);
  let outside = 0;
  for (let y = 0; y < sheet.h; y++) for (let x = 0; x < w; x++) {
    if (Math.hypot(x - 48, y - 36) < 34) continue;   // 17 mm from the press: beyond its torn edge and halo
    const i = y * w + x; outside++;
    assert.equal(sheet.W[i], before.W[i]); for (const k of [0, 1]) { assert.equal(sheet.G[k][i], before.G[k][i]); assert.equal(sheet.D[k][i], before.D[k][i]); }
  }
  assert.ok(outside > 2000);
  assert.ok(done.presses === 1 && done.wetCells > 500 && done.wetCells <= done.cells && done.waterRemoved > 0 && done.liftShare > 0.4 && done.liftShare < 0.9, JSON.stringify(done));
  assert.ok(Math.abs(done.suspendedShare - 0.12 / 0.22) < 0.01);
});

test('a light press takes less water and less paint than a firm one, and a tissue on dry paper takes nothing', () => {
  const take = f => { const sheet = wetSheet(); return layBlot(sheet, press(f), { cellMm: 0.5 }); };
  const light = take('light'), firm = take('firm'), soft = take(0.2), hard = take(1);
  assert.ok(light.waterRemoved < firm.waterRemoved && light.liftShare < firm.liftShare - 0.1, `${light.liftShare} against ${firm.liftShare}`);
  assert.ok(soft.liftShare < hard.liftShare && Math.abs(hard.liftShare - firm.liftShare) < 0.02);
  const dry = createSheet(makePaper(96, 72, { seed: 3, mmPerCell: 0.5 }), pigments), none = layBlot(dry, press('firm'), { cellMm: 0.5 });
  assert.deepEqual([none.wetCells, none.waterRemoved, none.pigmentRemoved, none.liftShare], [0, 0, 0, 0]);
  assert.ok(none.cells > 500);
});

test('repeated overlapping firm presses keep full pickup at press centers while preserving interior pigment and dried tonal variation', () => {
  const sheet = wetSheet(), w = sheet.w;
  const before = Float32Array.from(sheet.G[0]);
  const quad = { id: 'q', kind: 'blot', widthMm: 14, handling: { pressure: 'firm' }, strokes: [{ at: [21, 15] }, { at: [27, 15] }, { at: [21, 21] }, { at: [27, 21] }] };
  const b = blotLayer(quad, blotContacts(quad, { seed: 3 }), { stage: 1 }).layer._blot;
  layBlot(sheet, b, { cellMm: 0.5 });
  // Sample interior cells inside [20..28 mm, 14..22 mm]
  let minRes = Infinity, maxRes = -Infinity;
  for (let y = 28; y <= 44; y++) for (let x = 40; x <= 56; x++) {
    const i = y * w + x;
    const res = sheet.G[0][i] / before[i];
    if (res < minRes) minRes = res;
    if (res > maxRes) maxRes = res;
  }
  assert.ok(minRes < 0.12, `press centers lift strongly: min residual G share ${minRes}`);
  assert.ok(maxRes - minRes > 0.06, `overlapping interior retains fold variation instead of clamping flat: ${minRes}..${maxRes}`);
  dry(sheet);
  fix(sheet);
  const paperBuf = new Uint8ClampedArray(sheet.n * 3);
  for (let i = 0; i < sheet.n; i++) paperBuf.set([252, 251, 248], i * 3);
  const rgb = renderLayers(sheet.layers, pigments, paperBuf, sheet.n, 6);
  let minL = Infinity, maxL = -Infinity;
  for (let y = 28; y <= 44; y++) for (let x = 40; x <= 56; x++) {
    const L = labOf(rgb, y * w + x, [255, 255, 255])[0];
    if (L < minL) minL = L;
    if (L > maxL) maxL = L;
  }
  assert.ok(maxL - minL > 1.5, `dried blotted interior shows tonal variation: L* ${minL.toFixed(2)}..${maxL.toFixed(2)}`);
});
