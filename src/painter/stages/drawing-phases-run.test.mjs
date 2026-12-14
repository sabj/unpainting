import test from 'node:test';
import assert from 'node:assert/strict';
import { planPhases, phaseRunner } from './drawing-phases-run.mjs';

const wash = (id, stage) => ({ _sitting: 'opening', shapes: [{ mask: Uint8Array.of(1, 1, 1, 1),
  _valuePlan: { id, stage, move: 'wet on dry', load: { water: .62 } } }] });

test('later hard washes in one sitting remain dry opportunities for the submitted drawing', () => {
  const line = { seq: 1, when: 'stage 3', path: [[0, 0], [1, 1]] };
  const plan = planPhases({ layers: [wash('base', 1), wash('glaze', 3)], w: 2, h: 2, sheetMm: 2, strokes: [line] });
  assert.equal(plan.phases.length, 1); assert.equal(plan.phases[0].at, 1);
});

test('a phase cannot claim settled lines when drying failed', async () => {
  let readings = 0;
  const plan = { phases: [{ at: 0, stage: 3, strokes: [{ seq: 1 }] }], washes: 1,
    hand: { lay: async () => ({ nothing: 0 }) } };
  const runner = phaseRunner(plan, { sheet: () => ({}), measurePaperDry: () => ({ dry: ++readings === 1 }), dry() {}, log() {} });
  await assert.rejects(runner.before(0), /verified dry/);
  assert.equal(plan.phases[0].laid, undefined);
});
