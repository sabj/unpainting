import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openBookBudget, controlAuto, capPlan, finalUsage, passageSources, strokeSplit, MAX_SCATTER_SHARE } from './l4b-budget.mjs';

function fixture(t) {
  const plan = mkdtempSync(join(tmpdir(), 'l4b-budget-'));
  t.after(() => rmSync(plan, { recursive: true, force: true }));
  const put = (file, data) => writeFileSync(join(plan, file), JSON.stringify(data));
  put('plan-to-edit.json', { washes: [1] });
  return { plan, put };
}

test('L4b doubles only Auto strokes, keeps the unit and has no size guard', t => {
  const { plan, put } = fixture(t);
  const record = { unit: { look: 213 }, plan: { strokes: 243 } };
  assert.deepEqual(openBookBudget({ plan, record }), { autoStrokes: 243, autoWashes: 1, autoUnit: 213, maxStrokes: 486, maxScatterShare: 0.25 });
  put('plan-to-edit.json', { washes: Array.from({ length: 10000 }, (_, i) => i) });
  assert.equal(openBookBudget({ plan, record }).maxGzipBytes, undefined);
});

test('a named control Auto sets the stroke ceiling and its plan must count the receipt\'s strokes', t => {
  const { plan } = fixture(t), root = fs.mkdtempSync(path.join(os.tmpdir(), 'l4b-control-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (f, data) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), typeof data === 'string' ? data : JSON.stringify(data)); };
  assert.equal(controlAuto(null, 'cat'), null);
  write('ref/cat/receipt.json', { subject: 'cat', commit: 'abc', planned: { strokes: 100, washes: 9 }, paintingSha256: 'ff' });
  for (const f of ['value-plan.json', 'plan-to-edit.json', 'painting.png']) write(`ref/cat/plate/${f}`, '{}');
  const control = controlAuto(path.join(root, 'ref'), 'cat');
  assert.equal(control.strokes, 100); assert.equal(control.plan, null);
  const budget = openBookBudget({ plan, record: { unit: { look: 213 }, plan: { strokes: 243 } } }, control);
  assert.equal(budget.maxStrokes, 200); assert.equal(budget.autoStrokes, 100); assert.equal(budget.autoWashes, 9); assert.equal(budget.control.plannedStrokes, 100);
  write('plans/cat/final-plan.bin', 'x'); write('plans/cat/plan-to-edit.json', '{}'); write('plans/cat/value-plan.json', { passes: [{ strokes: Array(99).fill(0) }] });
  assert.throws(() => controlAuto(path.join(root, 'ref'), 'cat', path.join(root, 'plans')), /has 99 strokes, the control's receipt 100/);
  write('plans/cat/value-plan.json', { passes: [{ strokes: Array(100).fill(0) }] });
  assert.equal(controlAuto(path.join(root, 'ref'), 'cat', path.join(root, 'plans')).plan, path.join(root, 'plans', 'cat'));
  write('ref/dog/receipt.json', { subject: 'cat', planned: { strokes: 5 } });
  assert.throws(() => controlAuto(path.join(root, 'ref'), 'dog'), /is a run of cat/);
});

test('a passage\'s catalogue marks count as referenced strokes, never as scatter', () => {
  const raw = { passages: [{ id: 'a', kind: 'strokes', marks: ['m1', 'm2'] }, { id: 'b', kind: 'strokes', count: 10, region: [] }, { id: 'c', kind: 'strokes', marks: ['m3'], strokes: [{ points: [] }] }] };
  const split = strokeSplit([{ id: 'a', strokes: 6 }, { id: 'b', strokes: 10 }, { id: 'c', strokes: 4 }], raw);
  assert.equal(split.referenced, 8); assert.equal(split.written, 2); assert.equal(split.scattered, 10);
});

test('L4b can read prepared passes but rejects an absent or invalid reference', t => {
  const { plan, put } = fixture(t);
  put('value-plan.json', { passes: [{ strokes: [1, 2] }, { strokes: [3] }] });
  assert.equal(openBookBudget({ plan, record: {} }).maxStrokes, 6);
  for (const strokes of [0, -1, 1.5, '3', NaN]) assert.throws(() => openBookBudget({ plan, record: { plan: { strokes } } }));
  put('value-plan.json', { passes: [] });
  assert.throws(() => openBookBudget({ plan, record: {} }));
});

test('only L4b refuses missing counts and accepts exactly the stroke limit', () => {
  const budget = { maxStrokes: 6 };
  for (const strokes of [undefined, NaN, -1, 7]) {
    const result = { ok: true, summary: { strokes } };
    assert.equal(capPlan(result, budget).ok, false);
    assert.equal(capPlan(result, null), result);
  }
  assert.ok(capPlan({ ok: true, summary: { strokes: 6 } }, budget).ok);
  const failure = { ok: false, error: 'compile failed' };
  assert.equal(capPlan(failure, budget), failure);
});

test('a rebuilt final must fit in compiled and executed paint strokes, with separate drawing and water counts', t => {
  const { plan, put } = fixture(t);
  const budget = { maxStrokes: 6 };
  const write = (compiled, paint) => {
    put('value-plan.json', { passes: [{ strokes: Array(compiled).fill(1) }] });
    put('stroke-stats.json', { counts: { paint, water: 31, pen: 2 } });
  };
  put('drawing-laid.json', { laid: 12 });
  put('drawing-laid-closing.json', { laid: 9 });
  write(6, 6);
  assert.deepEqual(finalUsage(plan, budget), { compiled: 6, paint: 6, water: 31, pen: 2, lines: 21, ok: true });
  for (const counts of [[6, 7], [7, 6]]) {
    write(...counts);
    assert.equal(finalUsage(plan, budget).ok, false);
  }
  write(6, undefined);
  assert.throws(() => finalUsage(plan, budget));
});

// a script as an author writes it: shape numbers not yet turned into millimetres
const RAW = { passages: [
  { id: 'w1', kind: 'wash', region: [[0, 0], [9, 0], [9, 9]] },
  { id: 'w2', kind: 'wash', shapes: [12, 13] },
  { id: 's1', kind: 'strokes', strokes: [{ points: [[0, 0], [5, 5]] }, { along: 7 }, { from: [1, 1], direction: 30 }, { along: 8 }] },
  { id: 't1', kind: 'touches', region: [[0, 0], [9, 0], [9, 9]], count: 40 },
  { id: 't2', kind: 'strokes', shapes: [3] },
  { id: 'l1', kind: 'lift', region: [[0, 0], [9, 0], [9, 9]] },
  { id: 'l2', kind: 'lift', region: [[0, 0], [9, 0], [9, 9]], count: 5 },
  { id: 'd1', kind: 'lines', paths: [[[0, 0], [1, 1]]] },
] };

test('each passage is read as written, referenced, scattered, filled or lines before its shapes resolve', () => {
  const s = passageSources(RAW);
  assert.deepEqual(['w1', 'w2', 's1', 't1', 't2', 'l1', 'l2', 'd1'].map(id => s.get(id).source), ['filled', 'referenced', 'given', 'scattered', 'scattered', 'filled', 'scattered', 'lines']);
  assert.deepEqual(s.get('s1'), { source: 'given', given: 4, along: 2 });
  assert.equal(passageSources(null).size, 0);
  // the first format wrote a count of strokes for the painter to place
  assert.equal(passageSources({ passages: [{ id: 'a', mark: 'dab', strokes: 30 }] }).get('a').source, 'scattered');
});

test('compiled strokes are counted by source, a passage over several passes summed, referenced strokes after they resolve', () => {
  const rows = [{ id: 'w1', strokes: 10 }, { id: 'w2', strokes: 6 }, { id: 's1', strokes: 3 }, { id: 's1', strokes: 1 }, { id: 't1', strokes: 40 }, { id: 't2', strokes: 1 }, { id: 'l1', strokes: 2 }, { id: 'l2', strokes: 5 }, { id: 'd1', strokes: 7 }, { id: null, strokes: 4 }, { id: 'gone', strokes: 1 }];
  assert.deepEqual(strokeSplit(rows, RAW), { written: 2, referenced: 8, scattered: 46, filled: 12, lines: 7, other: 5, total: 80, paint: 73, scatterShare: 0.6301 });
  assert.deepEqual(strokeSplit([], RAW), { written: 0, referenced: 0, scattered: 0, filled: 0, lines: 0, other: 0, total: 0, paint: 0, scatterShare: 0 });
});

test('scattered strokes over a quarter of the paint strokes are refused with the numbers; a quarter exactly is taken', () => {
  const budget = { maxStrokes: 1000, maxScatterShare: MAX_SCATTER_SHARE };
  const raw = { passages: [{ id: 'a', kind: 'strokes', strokes: [{ points: [[0, 0], [1, 1]] }] }, { id: 'b', kind: 'touches', region: [[0, 0], [9, 0], [9, 9]], count: 9 }, { id: 'd', kind: 'lines', paths: [[[0, 0], [1, 1]]] }] };
  const plan = (written, scattered, lines = 0) => ({ ok: true, summary: { strokes: written + scattered + lines }, rows: [{ id: 'a', strokes: written }, { id: 'b', strokes: scattered }, { id: 'd', strokes: lines }] });
  const at = capPlan(plan(75, 25), budget, raw);
  assert.ok(at.ok);
  assert.deepEqual(at.strokeSplit, { written: 75, referenced: 0, scattered: 25, filled: 0, lines: 0, other: 0, total: 100, paint: 100, scatterShare: 0.25 });
  const over = capPlan(plan(74, 26), budget, raw);
  assert.equal(over.ok, false);
  assert.match(over.error, /^L4b scatter cap: 26 of 100 paint strokes are scattered \(26\.0%; limit 25%, which is 25 of this plan\)\. The plan has written 74, referenced 0, scattered 26, wash lanes over drawn regions 0\./);
  // drawing lines are no paint strokes: they do not dilute the share
  assert.equal(capPlan(plan(74, 26, 500), budget, raw).ok, false);
  // the stroke ceiling is told first, and is unchanged
  assert.match(capPlan(plan(990, 20), budget, raw).error, /^L4b compiled plan has 1010 strokes \(limit 1000\)$/);
  // without the script as written nothing is split and the result is handed back as it came
  const same = plan(1, 99);
  assert.equal(capPlan(same, budget), same);
  assert.equal(capPlan(same, null, raw), same);
});

test('a final records its stroke split and fails over the scatter share', t => {
  const { plan, put } = fixture(t);
  const budget = { maxStrokes: 100, maxScatterShare: MAX_SCATTER_SHARE };
  const raw = { passages: [{ id: 'a', kind: 'wash', shapes: [1] }, { id: 'b', kind: 'touches', region: [[0, 0], [9, 0], [9, 9]], count: 9 }] };
  const write = (a, b) => {
    put('value-plan.json', { passes: [{ script: { passage: 'a' }, strokes: Array(a).fill(1) }, { script: { passage: 'b' }, strokes: Array(b).fill(1) }] });
    put('stroke-stats.json', { counts: { paint: a + b, water: 3, pen: 0 } });
  };
  write(30, 10);
  assert.deepEqual(finalUsage(plan, budget, raw), { compiled: 40, paint: 40, water: 3, pen: 0, lines: 0,
    split: { written: 0, referenced: 30, scattered: 10, filled: 0, lines: 0, other: 0, total: 40, paint: 40, scatterShare: 0.25 }, maxScatterShare: 0.25, scatterOk: true, ok: true });
  write(29, 11);
  const over = finalUsage(plan, budget, raw);
  assert.deepEqual([over.scatterOk, over.ok, over.split.scattered], [false, false, 11]);
  assert.deepEqual(finalUsage(plan, budget), { compiled: 40, paint: 40, water: 3, pen: 0, lines: 0, ok: true });
});
