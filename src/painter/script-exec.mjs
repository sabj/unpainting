import {pathGrade} from '../planner/script/script-material.mjs';
import {lanesOfPath} from '../planner/config/zigzag-lanes.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {labOf} from '../palette/colour.mjs';
import {areaOf} from '../planner/script/script-marks.mjs';
import {planListing, applyPlanEdit, editLine} from '../planner/script/plan-edit.mjs';


/**
 * The strength of one brush load of a graded wash, relative to the stroke's mean strength (which the stroke's own charge
 * already carries): the mean of the author's ramp under the load's path. Points are in cells; the ramp is in mm.
 */
export function loadFactor(grade, hand, path, cellsPerMm) {
  if (!grade) return 1;
  const mean = hand?.gradeMean;
  return mean > 0 ? pathGrade(grade, path.map(q => [q.x / cellsPerMm, q.y / cellsPerMm])) / mean : 0;
}

/**
 * A graded stroke's loads: each lane of its zigzag, cut again where the brush's water runs out (`split`). The last load of
 * every lane is marked `laneEnd`: the brush lifts there, since the next lane starts elsewhere and must not inherit the
 * wake of this one.
 */
export function gradedLoads(points, split) {
  return lanesOfPath(points).flatMap(lane => { const loads = split(lane).map(l => (l === lane ? [...l] : l)); loads.at(-1).laneEnd = true; return loads; });
}

/** Whether load k of a physical stroke lifts the brush when it ends: the last load, or the end of a graded lane. */
export const liftsAfter = (loads, k) => k === loads.length - 1 || Boolean(loads[k].laneEnd);


// Recharge complete gestures. A graded zigzag changes dilution between its
// lanes; restarting the tuft every few samples interrupts contact and adds water.
export function runScriptStroke({ brush, points, hand, grade, cellsPerMm, load, passes, dip, stroke, options }) {
  const loads = grade ? lanesOfPath(points) : [points];
  const factorOf = path => (grade && hand?.gradeMean == null ? 1 : loadFactor(grade, hand, path, cellsPerMm));
  if (loads.length === 1) {
    const f = factorOf(loads[0]);
    dip(brush, { water: load.water, conc: load.conc.map(v => v * f) });
    for (let pass = 0; pass < passes; pass++) stroke(brush, loads[0], options);
    return passes;
  }
  for (let pass = 0; pass < passes; pass++) for (const path of loads) {
    const f = factorOf(path);
    dip(brush, { water: load.water, conc: load.conc.map(v => v * f) });
    stroke(brush, path, options);
  }
  return loads.length * passes;
}

// Planned against laid, passage by passage, for a painting script: each passage's planned colour (the plan's own film
// over its cells as laid so far: the script's paint at its strength, on this paper; what the preview draws) beside the
// colour the plate shows over the same cells once the sheet is next dry. The preview is the script's intent, judged by
// the author and the critic; if the painter lays something else the loop is blind, so the difference is written for
// every passage (script-colour.json, script-colour.jsonl) and summarised in the log.
// Never fed back: it reads the plate only, never the subject.

/** Hue angle difference in degrees between two Lab colours (0 when either is nearly grey). */
export function hueDiff(a, b, least = 6) {
  if (Math.hypot(a[1], a[2]) < least || Math.hypot(b[1], b[2]) < least) return 0;
  const d = Math.abs(Math.atan2(a[2], a[1]) - Math.atan2(b[2], b[1])) * 180 / Math.PI;
  return Math.min(d, 360 - d);
}

/** The mean sRGB of `rgb` (W2 x H2 x 3) over the plan-grid cells `cells` (w wide), each scaled up `SC` times; as Lab against white. */
export function meanLab(rgb, cells, { w, SC, W2, skip = null }) {
  let r = 0, g = 0, b = 0, n = 0;
  for (const i of cells) { const x = i % w, y = (i / w) | 0; for (let dy = 0; dy < SC; dy++) for (let dx = 0; dx < SC; dx++) { if (skip?.[(y * SC + dy) * W2 + x * SC + dx]) continue; const q = ((y * SC + dy) * W2 + x * SC + dx) * 3; r += (rgb[q] / 255) ** 2.2; g += (rgb[q + 1] / 255) ** 2.2; b += (rgb[q + 2] / 255) ** 2.2; n++; } }
  if (!n) return null;
  const c = [r, g, b].map(v => Math.round(255 * (v / n) ** (1 / 2.2)));
  return labOf(c, 0, [255, 255, 255]);
}

/** The same over only the darker half of those cells (where the strokes laid their paint, not the paper between them). */
export function coreLab(rgb, cells, { w, SC, W2, skip = null }) {
  const px = [];
  for (const i of cells) { const x = i % w, y = (i / w) | 0; for (let dy = 0; dy < SC; dy++) for (let dx = 0; dx < SC; dx++) { if (skip?.[(y * SC + dy) * W2 + x * SC + dx]) continue; const q = ((y * SC + dy) * W2 + x * SC + dx) * 3; px.push([rgb[q], rgb[q + 1], rgb[q + 2]]); } }
  if (!px.length) return null;
  px.sort((a, b) => (a[0] + a[1] + a[2]) - (b[0] + b[1] + b[2]));
  const half = px.slice(0, Math.max(1, px.length >> 1)), m = [0, 1, 2].map(c => Math.round(255 * (half.reduce((a, p) => a + (p[c] / 255) ** 2.2, 0) / half.length) ** (1 / 2.2)));
  return labOf(m, 0, [255, 255, 255]);
}

/** A check for one run: queue a layer's script passages when laid, measure them on the next dry sheet. */
export function createScriptColourCheck({ out, w, SC, W2 }) {
  let pending = [];
  const rows = [], file = path.join(out, 'script-colour.jsonl');
  return {
    queue(layer) {
      for (const sh of layer.shapes) {
        const s = sh._valuePlan?.script; if (!s?.planned || !sh.mask) continue;
        const cells = []; const m = sh.mask; for (let i = 0; i < m.length; i++) if (m[i]) cells.push(i);
        pending.push({ id: s.passage, kind: sh._valuePlan.kind, planned: s.planned, cells });
      }
    },
    // `inked`: the sheet cells the pen's ink lies on (a 0/1 field on the sheet's grid): left out of the measure, since the
    // plan's colour is the paint's alone and a drawing under a wash would read as the wash laid dark
    measure(rgb, when, inked = null) {
      for (const p of pending) {
        const laid = meanLab(rgb, p.cells, { w, SC, W2, skip: inked }); if (!laid) continue;
        const core = coreLab(rgb, p.cells, { w, SC, W2, skip: inked }); if (!core) continue;
        const row = { id: p.id, kind: p.kind, when, planned: p.planned.map(v => +v.toFixed(1)), laid: laid.map(v => +v.toFixed(1)), dL: +(laid[0] - p.planned[0]).toFixed(1), dHue: +hueDiff(laid, p.planned).toFixed(0), dE: +Math.hypot(laid[0] - p.planned[0], laid[1] - p.planned[1], laid[2] - p.planned[2]).toFixed(1), core: core.map(v => +v.toFixed(1)), coreDL: +(core[0] - p.planned[0]).toFixed(1) };
        rows.push(row); fs.appendFileSync(file, JSON.stringify(row) + '\n');
      }
      pending = [];
    },
    get pending() { return pending.length; },
    finish() {
      const off = rows.filter(r => Math.abs(r.dL) > 5 || r.dHue > 10);
      fs.writeFileSync(path.join(out, 'script-colour.json'), JSON.stringify({ rule: 'laid within 5 L* and 10 degrees of hue of planned', passages: rows.length, outside: off.length, rows }, null, 1));
      if (rows.length) console.log(`script colour: ${rows.length} passages measured on the dry sheet; ${off.length} outside 5 L* / 10 deg of plan; median |dL| ${[...rows].map(r => Math.abs(r.dL)).sort((a, b) => a - b)[rows.length >> 1]}; worst ${off.sort((a, b) => Math.abs(b.dL) - Math.abs(a.dL)).slice(0, 5).map(r => `${r.id} dL ${r.dL} dHue ${r.dHue}`).join(', ')}`);
    },
  };
}

// A painting script cut to a window of its sheet, for trying a piece of a painting fast: the regions clipped to the
// window and moved to its origin, each touch count scaled by the share of its region that falls inside, the lines cut
// to their parts inside, the charges outside dropped. The window's own sheet is its width.
//
//   node src/painter/script-exec.mjs IN.json OUT.json X Y W H     (all in the script's sheet mm)

/** Sutherland-Hodgman: a polygon clipped to the rectangle [x0, x1] x [y0, y1]. */
export function clipPolygon(P, x0, y0, x1, y1) {
  const edges = [[p => p[0] >= x0, (a, b) => [x0, a[1] + (b[1] - a[1]) * (x0 - a[0]) / (b[0] - a[0])]], [p => p[0] <= x1, (a, b) => [x1, a[1] + (b[1] - a[1]) * (x1 - a[0]) / (b[0] - a[0])]],
    [p => p[1] >= y0, (a, b) => [a[0] + (b[0] - a[0]) * (y0 - a[1]) / (b[1] - a[1]), y0]], [p => p[1] <= y1, (a, b) => [a[0] + (b[0] - a[0]) * (y1 - a[1]) / (b[1] - a[1]), y1]]];
  let out = P;
  for (const [inside, cut] of edges) {
    const src = out; out = [];
    for (let i = 0; i < src.length; i++) { const a = src[(i + src.length - 1) % src.length], b = src[i]; if (inside(b)) { if (!inside(a)) out.push(cut(a, b)); out.push(b); } else if (inside(a)) out.push(cut(a, b)); }
    if (!out.length) break;
  }
  return out;
}

/** A polyline cut to the rectangle: its runs inside (each at least two points). */
function clipPath(P, x0, y0, x1, y1) {
  const runs = []; let cur = [];
  const ins = p => p[0] >= x0 && p[0] <= x1 && p[1] >= y0 && p[1] <= y1;
  for (let i = 0; i < P.length; i++) {
    if (ins(P[i])) cur.push(P[i]);
    else { if (cur.length >= 2) runs.push(cur); cur = []; }
    if (i + 1 < P.length) { // a segment that crosses: sample it so a long one keeps its part inside
      const a = P[i], b = P[i + 1], m = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 1);
      for (let j = 1; j < m; j++) { const q = [a[0] + (b[0] - a[0]) * j / m, a[1] + (b[1] - a[1]) * j / m]; if (ins(q)) cur.push(q); else { if (cur.length >= 2) runs.push(cur); cur = []; } }
    }
  }
  if (cur.length >= 2) runs.push(cur);
  return runs;
}

/** The script cut to the window (x, y, w, h). */
export function cropScript(script, x, y, w, h) {
  const x1 = x + w, y1 = y + h, mv = P => P.map(([a, b]) => [+(a - x).toFixed(2), +(b - y).toFixed(2)]);
  const passages = [];
  for (const p of script.passages) {
    const q = { ...p };
    if (p.kind === 'lines' || p.mark === 'line') {
      q.paths = (p.paths ?? []).flatMap(P => clipPath(P, x, y, x1, y1)).map(mv); if (!q.paths.length) continue;
    } else {
      const regs = (p.regions?.length ? p.regions : [p.region]).filter(P => P?.length >= 3);
      if (!regs.length && Array.isArray(p.strokes) && p.strokes.length) { /* strokes written out: kept below, moved */ } else {
      const kept = regs.map(P => clipPolygon(P, x, y, x1, y1)).filter(P => P.length >= 3);
      const share = areaOf(kept) / Math.max(1e-6, areaOf(regs)); if (!kept.length || share < 0.02) continue;
      delete q.region; q.regions = kept.map(mv);
      if (p.count) q.count = Math.max(1, Math.round(p.count * share));
      if (p.mark && p.mark !== 'sweep' && p.strokes) q.strokes = Math.max(1, Math.round(p.strokes * share));
      }
    }
    const inWin = ([a, b]) => a >= x - 5 && a <= x1 + 5 && b >= y - 5 && b <= y1 + 5;
    if (Array.isArray(p.strokes) && p.strokes.length) { q.strokes = p.strokes.filter(st => (st.points ?? [st.at ?? st.from ?? [-1e9, -1e9]]).some(inWin)); if (!q.strokes.length) continue; }
    if (p.reserveRegions) q.reserveRegions = p.reserveRegions.map(P => clipPolygon(P, x, y, x1, y1)).filter(P => P.length >= 3).map(mv);
    if (Array.isArray(q.strokes) && q.strokes.length) q.strokes = q.strokes.map(st => st.points ? { ...st, points: st.points.map(([a, b, c]) => [+(a - x).toFixed(2), +(b - y).toFixed(2), c]) } : { ...st, ...(st.at ? { at: [st.at[0] - x, st.at[1] - y] } : {}), ...(st.from ? { from: [st.from[0] - x, st.from[1] - y] } : {}) });
    if (p.paths && p.kind !== 'lines' && p.mark !== 'line') q.paths = p.paths.flatMap(P => clipPath(P, x, y, x1, y1)).map(mv);
    q.charges = (p.charges ?? []).map(c => ({ ...c, at: (c.at ?? []).filter(([a, b]) => a >= x && a <= x1 && b >= y && b <= y1).map(([a, b]) => [+(a - x).toFixed(2), +(b - y).toFixed(2)]) })).filter(c => c.at.length);
    passages.push(q);
  }
  // a passage `into` one that was cut away goes on its own
  const ids = new Set(passages.map(p => p.id));
  for (const p of passages) if (p.into && !ids.has(p.into)) delete p.into;
  const lights = (script.lights ?? []).map(l => ({ ...(Array.isArray(l) ? {} : l), region: clipPolygon(l.region ?? l, x, y, x1, y1) })).filter(l => l.region.length >= 3).map(l => ({ ...l, region: mv(l.region) }));
  return { ...script, sheet: { widthMm: w, heightMm: h }, cropOf: { x, y, w, h, sheet: script.sheet }, lights, passages };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [inp, out, ...nums] = process.argv.slice(2), [x, y, w, h] = nums.map(Number);
  if (!out || ![x, y, w, h].every(Number.isFinite)) { console.error('usage: script-crop.mjs IN.json OUT.json X Y W H'); process.exit(2); }
  const s = cropScript(JSON.parse(fs.readFileSync(inp, 'utf8')), x, y, w, h);
  fs.writeFileSync(out, JSON.stringify(s, null, 1));
  console.log(`${s.passages.length} passages in the window ${w} x ${h} mm at ${x}, ${y}`);
}

// A painting script that names the shapes of a block-in study (tools for the author: a numbered list of the study's
// flat shapes, each with its outline in sheet mm) resolved into plain geometry the painter reads: a passage's `shapes`
// become its regions, its `reserve` shapes the paper it keeps (`reserveRegions`, for that passage only), a light's
// `shapes` its region, and a stroke `along` a shape runs down that shape's long axis. The author decides; the shapes
// only carry the geometry an eye cannot place in millimetres.
//
//   node src/painter/script-exec.mjs SCRIPT.json SHAPES.json OUT.json

/** The script with every shape reference replaced by its outline (or axis). Unknown shape numbers fail loudly. */
export function resolveScript(script, shapeList) {
  const byId = new Map(shapeList.shapes.map(s => [s.id, s]));
  const get = (id, where) => { const s = byId.get(Number(id)); if (!s) throw Error(`painting script: ${where} names shape ${id}, which the study does not have`); return s; };
  const outlines = (ids, where) => (ids ?? []).map(id => get(id, where).outline);
  const lights = (script.lights ?? []).map((l, i) => (l.shapes ? outlines(l.shapes, `light ${i + 1}`).map(region => ({ what: l.what, region })) : [l])).flat();
  // every paint must be in the script's palette (the painter is given only those): caught here, before any preview
  const palette = new Set(script.palette ?? []);
  for (const p of script.passages) for (const [k] of [...Object.entries(p.paint?.pigments ?? {}), ...(p.charges ?? []).flatMap(c => Object.entries(c.pigments ?? {}))])
    if (!palette.has(k)) throw Error(`painting script: passage ${p.id} uses ${k}, which is not in the script's palette (${[...palette].join(', ')})`);
  const passages = script.passages.map(p => {
    const q = { ...p };
    if (p.shapes?.length) q.regions = [...(p.regions ?? (p.region ? [p.region] : [])), ...outlines(p.shapes, p.id)];
    if (p.shapes?.length) delete q.region;
    if (p.reserve?.length) q.reserveRegions = outlines(p.reserve, `${p.id} reserve`);
    if (Array.isArray(p.strokes)) q.strokes = p.strokes.map(st => {
      if (st.along == null) return st;
      const s = get(st.along, `${p.id} stroke`), a = s.axisDeg * Math.PI / 180, h = s.lengthMm / 2, down = Math.sin(a) >= 0 ? 1 : -1;
      const dir = st.reverse ? -down : down, from = [s.centre[0] - dir * Math.cos(a) * h, s.centre[1] - dir * Math.sin(a) * h];
      return { ...st, from: from.map(v => +v.toFixed(1)), direction: +((s.axisDeg + (dir < 0 ? 180 : 0)) % 360).toFixed(1), lengthMm: st.lengthMm ?? s.lengthMm };
    });
    return q;
  });
  return { ...script, lights, passages, shapeSource: shapeList.study };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [inp, shapes, out] = process.argv.slice(2);
  fs.writeFileSync(out, JSON.stringify(resolveScript(JSON.parse(fs.readFileSync(inp, 'utf8')), JSON.parse(fs.readFileSync(shapes, 'utf8'))), null, 1));
  console.log(out);
}

// The painter's side of an edited wash plan (src/planner/script/plan-edit.mjs; harness/SESSION-README.md, "Editing the plan").
// --washplan edit:EDIT.json,STUDY.png[:MIN],...: the study plan is built as always, then the edit is applied to it.
// Every study plan is also written out as the file an author edits (plan-to-edit.json).

/** A --washplan value split into [the edit file or null, the studies]. */
export function splitPlanEdit(washPlan) {
  if (!washPlan.startsWith('edit:')) return [null, washPlan];
  const at = washPlan.indexOf(',');
  if (at < 6 || at === washPlan.length - 1) throw Error('--washplan edit:EDIT.json,STUDY.png[:MIN],...: the edit file, then the studies the plan is built from');
  return [washPlan.slice(5, at), washPlan.slice(at + 1)];
}

/**
 * Writes <out>/plan-to-edit.json (the plan as built, for an author to edit) and, with an edit file, returns the
 * edited plan and writes <out>/plan-edit-record.json (what the edit changed, counted). A bad edit stops the run.
 */
export function planEditStep({ plan, file, out, ctx }) {
  fs.writeFileSync(path.join(out, 'plan-to-edit.json'), JSON.stringify(planListing(plan, ctx), null, 1) + '\n');
  if (!file) return plan;
  let edit; try { edit = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { throw Error(`--washplan edit:${file}: ${e.message}`); }
  // an edit that cannot be laid as asked stops the run; every fault of it is written out for its author (plan-edit-faults.json)
  let got; try { got = applyPlanEdit(plan, edit, ctx); } catch (e) { if (e.planEditFaults) fs.writeFileSync(path.join(out, 'plan-edit-faults.json'), JSON.stringify({ faults: e.planEditFaults, message: e.message }, null, 1) + '\n'); throw e; }
  const { plan: edited, record } = got;
  fs.writeFileSync(path.join(out, 'plan-edit-record.json'), JSON.stringify(record, null, 1) + '\n');
  console.log(`wash plan: an author's edit of the code planner's plan: ${editLine(record)}${record.notes.length ? `; ${record.notes.join('; ')}` : ''}`);
  return edited;
}
