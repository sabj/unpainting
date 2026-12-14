import test from 'node:test';
import assert from 'node:assert/strict';
import { planScriptWashes } from '../script/script-washes.mjs';
import { checkLift } from './lift-passage.mjs';
import { physicalOf, physicsFields } from '../../physics/pigment-physical.mjs';

const pigments = [
  { key: 'ultramarine', name: 'Ultramarine', K: [0.4625, 0.2934, 0.0496], S: [0.02, 0.02, 0.02], ...physicsFields(physicalOf('ultramarine')) },
  { key: 'ochre', name: 'Yellow Ochre', K: [0.1, 0.25, 0.7], S: [0.07, 0.07, 0.07], ...physicsFields(physicalOf('ochre')) },
];

const baseScript = () => ({
  format: 'painting-script 2',
  sheet: { widthMm: 160, heightMm: 106 },
  brushes: { flat24: { widthMm: 24, shape: 'flat' }, round12: { widthMm: 12, shape: 'round' } },
  passages: [
    {
      id: 'sky',
      stage: 1,
      kind: 'wash',
      paper: 'glossy',
      brush: 'flat24',
      paint: { pigments: { ultramarine: 1 }, dilution: 'medium' },
      region: [[4, 4], [156, 4], [156, 80], [4, 80]],
      handling: { direction: 0, load: 'flooded' },
    },
    {
      id: 'cloud-top',
      stage: 1,
      kind: 'lift',
      brush: 'round12',
      wait: 'damp',
      into: 'sky',
      strokes: [{ points: [[40, 35, 0.3], [75, 28, 0.95], [115, 36, 0.3]] }],
    },
    {
      id: 'cloud-belly',
      stage: 2,
      kind: 'wash',
      paper: 'glossy',
      wait: 'damp',
      into: 'sky',
      brush: 'round12',
      paint: { pigments: { ultramarine: 2, ochre: 1 }, dilution: 'pale' },
      region: [[42, 42], [118, 42], [114, 56], [46, 56]],
    },
  ],
});

test('planScriptWashes compiles glossy wet bed, damp lift, and wet continuation in order', () => {
  const plan = planScriptWashes({ script: baseScript(), k: 2, w: 160, h: 106, pigments, sheetWidthMm: 160 });
  assert.equal(plan.layers.length, 3);
  assert.equal(plan.layers[0].shapes[0]._valuePlan.glossy, true);
  assert.ok(plan.layers[1]._lift, 'second layer must be a lift layer');
  assert.equal(plan.layers[1]._lift.wait, 'damp');
  assert.equal(plan.layers[2]._keepWet, true, 'wash after damp lift keeps the sheet wet');
  assert.equal(plan.summary.lifts, 1);
  assert.equal(plan.summary.washes, 2);
});

test('checkLift rejects invalid paint, missing geometry, or invalid strength', () => {
  const brushes = { r10: { widthMm: 10 } };
  assert.throws(() => checkLift({ id: 'l1', brush: 'r10', paint: { pigments: { ultramarine: 1 } }, region: [[0, 0], [10, 0], [10, 10]] }, 'l1', brushes), /lays no paint/);
  assert.throws(() => checkLift({ id: 'l2', brush: 'r10' }, 'l2', brushes), /needs its strokes or a region/);
  assert.throws(() => checkLift({ id: 'l3', brush: 'r10', strength: 2, region: [[0, 0], [10, 0], [10, 10]] }, 'l3', brushes), /strength/);
});
