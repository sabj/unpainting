import fs from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

const read = (dir, file) => JSON.parse(fs.readFileSync(path.join(dir, file)));

function count(plan) {
  const strokes = plan.passes.reduce((n, p) => n + (p.strokes?.length ?? 0), 0);
  if (plan.summary?.plannedStrokes != null && strokes !== plan.summary.plannedStrokes)
    throw new Error('L4b compiled passes disagree with the plan summary');
  return strokes;
}

export function openBookBudget({ record, plan }) {
  const reference = fs.readFileSync(path.join(plan, 'plan-to-edit.json'));
  const autoWashes = record.plan?.washes ?? JSON.parse(reference).washes?.length;
  const autoStrokes = record.plan?.strokes ?? count(read(plan, 'value-plan.json'));
  if (!Number.isSafeInteger(2 * autoStrokes) || !Number.isSafeInteger(autoStrokes) || autoStrokes <= 0)
    throw new Error('L4b requires the prepared Auto stroke count');
  return {
    autoStrokes, autoWashes, autoUnit: record.unit?.look ?? (typeof record.unit === 'number' ? record.unit : null),
    maxStrokes: 2 * autoStrokes, maxGzipBytes: Math.max(8192, Math.round(1.5 * gzipSync(reference).length)),
  };
}

export function capPlan(result, budget) {
  if (!budget || !result?.ok) return result;
  const strokes = result.summary?.strokes;
  if (!Number.isSafeInteger(strokes) || strokes < 0) return { ok: false, error: 'L4b missing compiled stroke count' };
  if (strokes > budget.maxStrokes) return { ok: false, error: `L4b compiled plan has ${strokes} strokes (limit ${budget.maxStrokes})` };
  return result;
}

// A final is planned anew. Count its passes and the paint paths actually laid.
export function finalUsage(plate, budget) {
  const compiled = count(read(plate, 'value-plan.json'));
  const { paint, water, pen } = read(plate, 'stroke-stats.json').counts;
  const lines = ['drawing-laid.json', 'drawing-laid-closing.json']
    .filter(file => fs.existsSync(path.join(plate, file)))
    .reduce((sum, file) => sum + read(plate, file).laid, 0);
  if (![compiled, paint, water, pen, lines].every(n => Number.isSafeInteger(n) && n >= 0))
    throw new Error('L4b final stroke accounting is incomplete');
  const ok = Math.max(compiled, paint) <= budget.maxStrokes;
  return { compiled, paint, water, pen, lines, ok };
}
