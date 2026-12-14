import test from 'node:test';
import assert from 'node:assert/strict';
import { passage } from '../planner/coarse/blockin.mjs';
import { glazeLoads, prepareStudyLoads, studyCheckpoint, passageNeedsDry } from './study-intake.mjs';

test('a sitting does not exempt a hard passage from drying; explicit wet moves do', () => {
  assert.equal(passageNeedsDry({ technique: { intoWet: false }, move: 'wet on dry' }), true);
  for (const move of ['wet on wet', 'dry on wet']) assert.equal(passageNeedsDry({ technique: { intoWet: true }, move }), false);
  assert.equal(passageNeedsDry({ technique: { intoWet: false }, move: 'beside damp' }), false);
  assert.equal(passageNeedsDry({ technique: { intoWet: false }, inSession: true }), false);
});

test('value changes inside a wet sitting cannot produce a dried checkpoint', () => {
  const layer = { value: 1, _sitting: 'opening' }, next = { value: 2, _sitting: 'opening' };
  const c = studyCheckpoint(layer, next, { dry: false }, { pass: 1 });
  assert.equal(c.image, 'value-band-1-wet.png'); assert.equal(c.boundary, false);
  assert.equal(c.imageMeaning, 'native wet-sheet PNG at simulation cell resolution');
  assert.match(c.preview, /reconstructed-preview/); assert.doesNotMatch(c.preview, /dried-fine/);
  assert.throws(() => studyCheckpoint(layer, next, { dry: false }, { pass: 1, expectedDry: true }), /still wet/);
});

test('verified sitting checkpoints follow physical boundaries even when the value is unchanged', () => {
  const a = { value: 2, _sitting: 'opening' }, b = { value: 2, _sitting: 'development' };
  const sitting = studyCheckpoint(a, b, { dry: true }, { pass: 3 });
  assert.equal(sitting.image, 'sitting-3-dried.png');
  assert.equal(sitting.imageMeaning, 'native dried-sheet PNG at simulation cell resolution');
  const c = studyCheckpoint(a, null, { dry: true }, { pass: 3, expectedDry: true });
  assert.equal(c.image, 'value-band-2-dried.png'); assert.equal(c.event, 'sitting-dried');
  assert.equal(c.imageMeaning, 'native dried-sheet PNG at simulation cell resolution');
});

test('missing swatch delivery becomes glazes at or below the prepared concentration', () => {
  for (const cal of [0.7, 1, 4.08, 8.78, 19.44]) {
    const r = glazeLoads(cal);
    assert.ok(r.concentration <= 1);
    assert.ok(Math.abs(r.concentration * r.sittings - cal) < 1e-12);
  }
});
test('a failed delivery reading cannot silently charge a unit load', () => {
  for (const cal of [0, NaN, Infinity, -1]) assert.throws(() => glazeLoads(cal), /positive and finite/);
});
const sh = (id, extra = {}) => {
  const p = passage(Uint8Array.of(1, 1, 0, 0), 1, { x0: 0, y0: 0, x1: 1, y1: 0 }, 0.4, 2, 2);
  p._valuePlan = { id, stage: 1, move: 'wet on dry', phase: 'light', load: { water: .62 }, ...extra };
  return p;
};
test('parent and soft accent recur in the same glaze sitting with independent finite loads', () => {
  const a = sh('base'), b = sh('charge', { dampParent: 'base', move: 'wet on wet' });
  const r = prepareStudyLoads([{ _sitting: 'opening', shapes: [a, b] }], (_, p) => ({ cal: p === a ? 2 : 4.1 }));
  assert.equal(r.layers.length, 5);
  for (let i = 0; i < 5; i++) {
    assert.deepEqual(r.layers[i].shapes.map(p => p._valuePlan.id), ['base', 'charge']);
    assert.equal(r.layers[i]._sitting, `opening/glaze-${i + 1}`);
    assert.equal(r.layers[i].shapes[0]._loadShare, .2);
    assert.equal(r.layers[i].shapes[1]._loadShare, .2);
  }
});
test('freeing a glaze mask does not erase a later glaze or the original passage', () => {
  const a = sh('base'), r = prepareStudyLoads([{ _sitting: 'opening', shapes: [a] }], () => ({ cal: 2 }));
  r.layers[0].shapes[0].mask = null;
  assert.deepEqual([...r.layers[1].shapes[0].mask], [1, 1, 0, 0]);
  assert.deepEqual([...a.mask], [1, 1, 0, 0]);
});
test('damp neighbours and all their charges remain together through the last glaze', () => {
  const a = sh('light', { unit: 1, softNeighbors: [2] }), b = sh('turn', { unit: 2, softNeighbors: [1], move: 'beside damp' }), c = sh('charge', { dampParent: 'turn', move: 'wet on wet' });
  const r = prepareStudyLoads([{ _sitting: 'opening', shapes: [a, b, c] }], (_, p) => ({ cal: p === c ? 8.3 : 2.2 }));
  assert.equal(r.layers.length, 9);
  for (const l of r.layers) {
    assert.deepEqual(l.shapes.map(p => p._valuePlan.id), ['light', 'turn', 'charge']);
    assert.ok(l.shapes.every(p => p._loadShare === 1 / 9));
  }
});
test('disjoint washes in one bin do not acquire another wash\'s glaze count', () => {
  const a = sh('base'), b = sh('charge', { dampParent: 'base', move: 'wet on wet' }), c = sh('elsewhere');
  const r = prepareStudyLoads([{ _sitting: 'opening', shapes: [a, b, c] }], (_, p) => ({ cal: p === b ? 8.3 : 2.2 }));
  assert.equal(r.layers.filter(l => l.shapes.some(p => p._valuePlan.id === 'elsewhere')).length, 3);
  assert.equal(r.layers.filter(l => l.shapes.some(p => p._valuePlan.id === 'charge')).length, 9);
});
test('a mixed brush passage uses its least delivering instrument to count sittings', () => {
  const a = sh('base'), r = prepareStudyLoads([{ _sitting: 'detail', shapes: [a] }], () => ({ cal: 2, byGroup: new Map([['fine', { cal: 6.2 }]]) }));
  assert.equal(r.layers.length, 7);
});
test('authored scripts keep their stated waits and loads', () => {
  const layer = { _script: true, shapes: [sh('authored')] };
  assert.deepEqual(prepareStudyLoads([layer], () => { throw Error('not a study'); }).layers, [layer]);
});
