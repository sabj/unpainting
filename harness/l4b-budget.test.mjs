import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { openBookBudget, capPlan, finalUsage } from './l4b-budget.mjs';

function fixture(t) {
  const plan = mkdtempSync(join(tmpdir(), 'l4b-budget-'));
  t.after(() => rmSync(plan, { recursive: true, force: true }));
  const put = (file, data) => writeFileSync(join(plan, file), JSON.stringify(data));
  put('plan-to-edit.json', { washes: [1] });
  return { plan, put };
}

test('L4b doubles only Auto strokes and retains the independent size floor and unit', t => {
  const { plan, put } = fixture(t);
  const record = { unit: { look: 213 }, plan: { strokes: 243 } };
  assert.deepEqual(openBookBudget({ plan, record }), { autoStrokes: 243, autoWashes: 1, autoUnit: 213, maxStrokes: 486, maxGzipBytes: 8192 });
  const data = { washes: Array.from({ length: 10000 }, (_, i) => i) };
  put('plan-to-edit.json', data);
  const bytes = gzipSync(JSON.stringify(data)).length;
  assert.ok(bytes > 8192);
  assert.equal(openBookBudget({ plan, record }).maxGzipBytes, Math.round(1.5 * bytes));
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
