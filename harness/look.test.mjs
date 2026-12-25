import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { lookSets, lookCells, lookFromPlan, lookSizeNote } from './look.mjs';

test('native region settings keep final cells and remove stale width and finalwidth overrides', () => {
  const settings = lookSets([['width', '500'], ['finalwidth', '900'], ['video', '1'], ['paper', 'cold']], 1200, { full: true });
  assert.deepEqual(settings, [['paper', 'cold'], ['width', '1200'], ['video', '0'], ['recording', 'light']]);
});

test('every look is half the cells across and tells the painter the final painting\'s cells', () => {
  assert.equal(lookCells(1086), 543); assert.equal(lookCells(20), 16);
  assert.deepEqual(lookSets([['seed', '3'], ['width', '900'], ['finalwidth', '7']], 1086), [['seed', '3'], ['width', '543'], ['finalwidth', '1086'], ['video', '0'], ['recording', 'light']]);
  // a sheet already at the least size is its own final
  assert.deepEqual(lookSets([], 16), [['width', '16'], ['video', '0'], ['recording', 'light']]);
});

test('a look encodes no film and records lightly, whatever the run records of its final', () => {
  const sets = lookSets([['video', '1'], ['frames', '48'], ['recording', 'full'], ['marks', '1']], 1086);
  assert.deepEqual(sets.filter(([k]) => ['video', 'recording'].includes(k)), [['video', '0'], ['recording', 'light']]);
  // the film's frames asked are kept (light caps them at 40), and the marks are still recorded
  assert.deepEqual(sets.filter(([k]) => ['frames', 'marks'].includes(k)), [['frames', '48'], ['marks', '1']]);
});

test('a look is painted in the mode of its final, and the artist is told so', () => {
  for (const mode of ['full', 'fast']) assert.deepEqual(lookSets([['mode', mode]], 1086).filter(([k]) => k === 'mode'), [['mode', mode]]);
  assert.match(fs.readFileSync(new URL('./SESSION-README.md', import.meta.url), 'utf8'), /the same\s+washes, strokes, water and drying, with a coarser grain than the final sheet/);
});

test('the code planner\'s plan (as it stands, tuned or edited) is painted from its kept plan; a script from the script', () => {
  assert.equal(lookFromPlan('plan'), true); assert.equal(lookFromPlan('settings'), true); assert.equal(lookFromPlan('script'), false);
  assert.match(lookSizeNote({ cells: 543, fullCells: 1086, cellMm: 0.52, kind: 'plan' }), /543 cells across .* final painting has 1086.*the final plan's own, wash for wash/);
  assert.doesNotMatch(lookSizeNote({ cells: 543, fullCells: 1086, cellMm: 0.52, kind: 'script' }), /wash for wash/);
});
