import fs from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

const read = (dir, file) => JSON.parse(fs.readFileSync(path.join(dir, file)));

/** Scattered strokes may be at most this share of the paint strokes of a compiled L4b plan. */
export const MAX_SCATTER_SHARE = 0.25;
/** Passage kinds whose strokes the painter places itself inside a region when none are written. */
const SCATTER_KINDS = new Set(['strokes', 'touches', 'lift']);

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
    maxScatterShare: MAX_SCATTER_SHARE,
  };
}

/**
 * Where each passage's strokes come from, read on the script as the author wrote it, before shape numbers are turned
 * into millimetres: Map id -> {source, given, along}. `source` is 'given' (strokes written one by one, `along` of
 * them laid along a numbered shape), 'scattered' (a strokes or touches passage with a region, or a lift with a count: the
 * painter places the marks), 'referenced' (a wash over numbered `shapes`), 'filled' (a wash over a region the author
 * drew) or 'lines'.
 */
export function passageSources(raw) {
  const by = new Map();
  for (const p of raw?.passages ?? []) {
    if (p?.id == null) continue;
    const given = Array.isArray(p.strokes) ? p.strokes : [];
    const source = p.kind === 'lines' ? 'lines'
      : given.length ? 'given'
      : typeof p.strokes === 'number' || (SCATTER_KINDS.has(p.kind) && (p.kind !== 'lift' || p.count != null)) ? 'scattered'
      : p.shapes ? 'referenced' : 'filled';
    by.set(String(p.id), { source, given: given.length, along: given.filter(s => s?.along != null).length });
  }
  return by;
}

/**
 * A compiled plan's strokes by where they come from. `rows` [{id (the passage), strokes}], one a pass; `raw` the
 * script as written. {written, referenced, scattered, filled, lines, other, total, paint, scatterShare}: `referenced`
 * counts strokes after their shapes resolve; `other` is passes no passage names; `paint` is total less lines, and
 * scatterShare is scattered / paint.
 */
export function strokeSplit(rows, raw) {
  const sources = passageSources(raw), per = new Map();
  for (const r of rows ?? []) { const id = r.id == null ? null : String(r.id); per.set(id, (per.get(id) ?? 0) + (r.strokes ?? 0)); }
  const out = { written: 0, referenced: 0, scattered: 0, filled: 0, lines: 0, other: 0 };
  for (const [id, n] of per) {
    const s = id == null ? null : sources.get(id);
    if (!s) out.other += n;
    else if (s.source === 'given') { const ref = Math.round(n * s.along / s.given); out.referenced += ref; out.written += n - ref; }
    else out[s.source] += n;
  }
  const total = Object.values(out).reduce((a, b) => a + b, 0), paint = total - out.lines;
  return { ...out, total, paint, scatterShare: paint ? +(out.scattered / paint).toFixed(4) : 0 };
}

const withinScatter = (split, budget) => budget.maxScatterShare == null || split.scattered <= budget.maxScatterShare * split.paint;
const splitSaid = s => `written ${s.written}, referenced ${s.referenced}, scattered ${s.scattered}, wash lanes over drawn regions ${s.filled}${s.lines ? `, lines ${s.lines}` : ''}${s.other ? `, other ${s.other}` : ''}`;

/** `raw`: the script as the author wrote it. With it the strokes are split by source and the scatter share is capped. */
export function capPlan(result, budget, raw = null) {
  if (!budget || !result?.ok) return result;
  const strokes = result.summary?.strokes;
  if (!Number.isSafeInteger(strokes) || strokes < 0) return { ok: false, error: 'L4b missing compiled stroke count' };
  if (strokes > budget.maxStrokes) return { ok: false, error: `L4b compiled plan has ${strokes} strokes (limit ${budget.maxStrokes})` };
  if (!raw) return result;
  const split = strokeSplit(result.rows, raw);
  if (!withinScatter(split, budget)) return { ok: false, error: `L4b scatter cap: ${split.scattered} of ${split.paint} paint strokes are scattered (${(100 * split.scatterShare).toFixed(1)}%; limit ${Math.round(100 * budget.maxScatterShare)}%, which is ${Math.floor(budget.maxScatterShare * split.paint)} of this plan). The plan has ${splitSaid(split)}. A scattered stroke comes from a strokes, touches or lift passage with a region and a count. Write those marks as strokes with points, or lower the counts.` };
  return { ...result, strokeSplit: split };
}

// A final is planned anew. Count its passes and the paint paths actually laid.
export function finalUsage(plate, budget, raw = null) {
  const plan = read(plate, 'value-plan.json'), compiled = count(plan);
  const { paint, water, pen } = read(plate, 'stroke-stats.json').counts;
  const lines = ['drawing-laid.json', 'drawing-laid-closing.json']
    .filter(file => fs.existsSync(path.join(plate, file)))
    .reduce((sum, file) => sum + read(plate, file).laid, 0);
  if (![compiled, paint, water, pen, lines].every(n => Number.isSafeInteger(n) && n >= 0))
    throw new Error('L4b final stroke accounting is incomplete');
  const strokesOk = Math.max(compiled, paint) <= budget.maxStrokes;
  if (!raw) return { compiled, paint, water, pen, lines, ok: strokesOk };
  // the final plan's strokes by source, as capPlan counted the session's plans
  const split = strokeSplit(plan.passes.map(p => ({ id: p.script?.passage ?? p.id ?? null, strokes: p.strokes?.length ?? 0 })), raw), scatterOk = withinScatter(split, budget);
  return { compiled, paint, water, pen, lines, split, maxScatterShare: budget.maxScatterShare ?? null, scatterOk, ok: strokesOk && scatterOk };
}
