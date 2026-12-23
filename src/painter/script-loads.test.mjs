import test from 'node:test';
import assert from 'node:assert/strict';
import { loadFactor, gradedLoads, runScriptStroke } from './script-exec.mjs';
import { planScriptWashes } from '../planner/script/script-washes.mjs';
import { scriptStrokePaths } from '../planner/script/script-stroke-paths.mjs';
import { splitLoads } from '../planner/config/brushes.mjs';
import { pathGrade } from '../planner/script/script-material.mjs';
import { BOX, boxPigment } from '../palette/box.mjs';

const pigments = [{ ...boxPigment(BOX.find(p => p.key === 'ultramarine')), key: 'ultramarine' }];
const MM = 0.5, CELLS_PER_MM = 1 / MM;
const sky = graded => ({ format: 'painting-script 2', subject: 't', author: 'test', sheet: { widthMm: 60, heightMm: 48 }, palette: ['ultramarine'],
  brushes: { mop: { shape: 'round', widthMm: 8 } }, passages: [{ id: 'sky', stage: 1, kind: 'wash', brush: 'mop', paper: 'wet', region: [[4, 4], [56, 4], [56, 44], [4, 44]],
    graded, paint: { pigments: { ultramarine: 1 }, dilution: 'pale' }, handling: { direction: 0 } }] });
const quiet = f => { const log = console.log; console.log = () => {}; try { return f(); } finally { console.log = log; } };

/** What paint.mjs's physical path does with a graded wash: its loads and each load's strength (stroke charge x load factor). */
function physicalLoads(graded) {
  const planned = quiet(() => planScriptWashes({ script: sky(graded), k: 1, w: 120, h: 96, pigments, sheetWidthMm: 60 }));
  const intent = planned.layers[0].shapes[0]._valuePlan, grade = intent.script.grade;
  const out = [];
  scriptStrokePaths(intent.strokes, { scale: 1, cellsPerMm: CELLS_PER_MM, splay: 0.03 }).forEach((path, i) => {
    const hand = intent.strokes[i];
    for (const load of gradedLoads(path, p => splitLoads(p, 40))) {
      const mm = load.map(q => [q.x / CELLS_PER_MM, q.y / CELLS_PER_MM]);
      out.push({ y: mm.reduce((a, q) => a + q[1], 0) / mm.length, strength: (hand.charge ?? 1) * loadFactor(grade, hand, load, CELLS_PER_MM), want: pathGrade(grade, mm) * (hand.charge ?? 1) / hand.gradeMean });
    }
  });
  return out;
}

test('physical path: a graded wash is charged strongest at its start edge and fades to its end, load by load', () => {
  const loads = physicalLoads({ direction: 90, start: 1.4, end: 0.4 }).sort((a, b) => a.y - b.y);
  assert.ok(loads.length > 4, 'several loads');
  for (const l of loads) assert.ok(Math.abs(l.strength - l.want) < 1e-6 * Math.max(1, l.want), `charge x factor is the ramp under the load, times the stroke's own planned charge (${l.strength} vs ${l.want})`);
  assert.ok(loads[0].strength > 1.1 && loads.at(-1).strength < 0.7, `top ${loads[0].strength}, bottom ${loads.at(-1).strength}`);
  const third = Math.floor(loads.length / 3), mean = a => a.reduce((t, l) => t + l.strength, 0) / a.length;
  const bands = [loads.slice(0, third), loads.slice(third, 2 * third), loads.slice(2 * third)].map(mean);
  assert.ok(bands[0] > bands[1] && bands[1] > bands[2], `a downward fade is stronger at the top: ${bands}`);
  assert.ok(new Set(loads.map(l => l.strength.toFixed(3))).size > 3, 'each lane is diluted to its own place on the ramp');
});

test('physical path: reversing the ramp reverses the loads (dark at the bottom)', () => {
  const loads = physicalLoads({ direction: 90, start: 0.3, end: 1.5 }).sort((a, b) => a.y - b.y);
  assert.ok(loads[0].strength < loads.at(-1).strength);
});

test('a stroke with no mean strength is not charged, and an ungraded wash has factor one', () => {
  assert.equal(loadFactor(null, {}, [{ x: 0, y: 0 }], 1), 1);
  assert.equal(loadFactor({ dx: 1, dy: 0, min: 0, span: 1, start: 0, end: 0 }, { gradeMean: 0 }, [{ x: 0, y: 0 }, { x: 1, y: 0 }], 1), 0);
});

test('physical path: the brush lifts at the end of every graded lane, not only the last load', async () => {
  const { liftsAfter } = await import('./script-exec.mjs');
  const pts = [[0, 0], [10, 0], [20, 0], [10, 3], [0, 3], [10, 6], [20, 6]].map(([x, y]) => ({ x, y, r: 1 }));
  const loads = gradedLoads(pts, p => splitLoads(p, 8));
  const lanes = loads.filter(l => l.laneEnd).length;
  assert.equal(lanes, 3, 'three lanes of the zigzag');
  assert.equal(loads.map((_, k) => liftsAfter(loads, k)).filter(Boolean).length, lanes);
  assert.ok(loads.length > lanes, 'reloads within a lane do not lift');
  assert.equal(liftsAfter(loads, loads.length - 1), true);
});

test('a graded stroke whose strength is zero dips clean water, not the full mix', () => {
  const dipped = [], grade = { dx: 0, dy: 1, min: 0, span: 10, start: 0, end: 2 };
  runScriptStroke({ brush: {}, points: [{ x: 0, y: 0, r: 1 }, { x: 10, y: 0, r: 1 }], hand: { gradeMean: 0 }, grade, cellsPerMm: 1,
    load: { water: 0.8, conc: [0.5] }, passes: 1, dip: (_b, l) => dipped.push(l.conc[0]), stroke: () => {}, options: {} });
  assert.deepEqual(dipped, [0]);
});
