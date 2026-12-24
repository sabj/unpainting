import {preparePassageBed} from '../planner/washes/passage-plan.mjs';
import {check} from '../physics/checks.mjs';
import path from 'node:path';
import {layBlot} from '../planner/washes/blot-passage.mjs';
import {measurePaperDry} from '../planner/washes/wetdry.mjs';
import {step} from '../physics/sheet.mjs';
import {layLift} from '../planner/config/lift-passage.mjs';
import {softenPaths} from '../planner/washes/soften-lift.mjs';
import {layErase} from '../planner/config/erase-passage.mjs';
import {followErase} from '../planner/drawing/fine-erase.mjs';

// How a wet-into-wet bed is wetted before its paint goes in, shared by the sheet's stroke wrapper (src/painter/stages/sheet.mjs)
// and the scrap swatch that charges the passage, so the swatch is laid on the bed the sheet lays: a clean brush made like
// the painting brush (its own load, metered or not) wets the planned contact at 0.55, a thirsty clean brush picks up
// standing water, and the paper is let absorb, until the bed is moist and its typical cell has lost its shine
// (src/planner/washes/passage-plan.mjs preparePassageBed).

// Wet the bed with the belly before adding a tapered point charge. Repeating
// the paint's almost-lifted tip cannot wet the whole contact on cold-press
// tooth. Lifted connectors stay lifted and the existing reserve clip applies.
export const chargeBedPoints = points => points.map(p => ({ ...p, p: (p.p ?? 1) > 0 ? 1 : 0 }));

// A separate wet bed needs an interior, with water beside the point of paint.
// A filament only one simulation cell across is a brush touch, at any density.
// This is a contact geometry decision, not a larger tuned area allowance.
export function hasWetBedInterior(cells, width) {
  const contact = new Set(cells);
  return cells.some(i => i % width > 0 && i % width < width - 1 &&
    contact.has(i - 1) && contact.has(i + 1) && contact.has(i - width) && contact.has(i + width));
}

/**
 * @param {object} o settings: the painting brush's settings (a clean brush is made from them); bristles, seed;
 *   pigments: how many pigments a clean dip carries (all zero); target, points, prepOpts: where and how the clean
 *   brushes go; observe(): the bed as measured now (full statistics); gate(): the planned contact's gate statistics;
 *   advance(): one step of the paper; createBrush, dip, thirsty, stroke: the caller's instruments.
 * @returns what preparePassageBed returns: { paper, actions }
 */
export function prepareWetBed({ settings, bristles, seed, pigments, target, points, prepOpts, observe, gate, advance, createBrush, dip, thirsty, stroke, glossy = false }) {
  // The clean brush follows the submitted contact pressure and path. Opening
  // every tapered mark to its full belly (and extending short strokes by two
  // radii) floods adjacent shapes before any pigment arrives. A deliberately
  // soft charge may pass chargeBedPoints explicitly; an ordinary wash may not.
  const bedPoints = points;
  const zeros = () => new Array(pigments).fill(0);
  const clean = depositDepth => createBrush({ ...settings, bristles, bridge: 0, breakup: .05, streak: 0, depositDepth, seed });
  // Start with a moderate 0.55 load; if cold-press pits remain dry after a pass (toothReach scales as sat^3),
  // load more clean water on retries so the liquid bridges the hollows instead of repeating the same dry skip.
  // Glossy wet sky beds (paper: "glossy") saturate the pores and stand a free glossy sheen (0.21-0.34 mm)
  // so charges dropped into them diffuse softly wet-in-wet; ordinary wet-on-wet beds stay <= 0.15 mm unchanged.
  let wets = 0;
  const wet = () => {
    const p = gate();
    const b = clean(glossy ? .34 : p.saturationMax >= .5 ? .1 : 0);
    const water = glossy ? .98 : Math.min(.95, .55 + .15 * wets++);
    dip(b, { water, conc: zeros() });
    stroke(b, target, bedPoints, prepOpts);
  };
  const pickup = () => { const b = clean(0); dip(b, { water: .08, conc: zeros() }); thirsty(b, { water: .08 }); stroke(b, target, bedPoints, prepOpts); };
  return preparePassageBed({
    observe,
    maxActions: 16,
    wet,
    pickup,
    advance,
    ...(glossy ? { minWater: .21, maxWater: .36, moistShare: .85, minSaturation: .85 } : {}),
  });
}

// A wet stroke into a fresh wash waits for the shine to go off while the footprint stays damp, then is laid. The shine
// is read on the typical bed cell (the median over the footprint), as a painter judges a bed by its sheen, never on its
// single wettest spot: waiting until the last puddle has gone lets the rest of the bed dry past a film (Trumbull, 480
// px: a lane wetted to W 0.62 was charged 1375 time units later on W 0.03). The stroke is laid once the damp share
// would drop below the limit, and paper that never met both is counted (src/physics/checks.mjs), never a stop unless
// --strict 1. `paper` and `observe` must give full statistics (waterP50).

export const WET_BED = { moistShare: .7, glossy: .15, maxWaits: 20000, batch: 10, slowSteps: 140 };
// the typical bed cell's standing water; a measurement without it is a caller's error, not a fallback to the wettest cell
const typical = paper => { if (!Number.isFinite(paper.waterP50)) throw new Error('wet bed: the paper was measured without its typical cell (waterP50)'); return paper.waterP50; };

/**
 * paper: the footprint as measured now; observe(): measure it again; step(o): one physics step with options o.
 * Returns { paper, wetWaits }: the paper the stroke will meet and the steps waited.
 */
export function layIntoWetBed({ paper, observe, step, O, info = {}, glossy = false, rewet = null }) {
  const fast = { ...O, dt: 2 };
  const cap = glossy ? .34 : WET_BED.glossy;
  let wetWaits = 0, rewetted = false;
  const startedDamp = paper.moistShare >= WET_BED.moistShare;
  if (paper.moistShare >= WET_BED.moistShare && typical(paper) > cap) {
    while (typical(paper) > cap && wetWaits < WET_BED.maxWaits) {
      const before = wetWaits;
      for (let j = 0; j < WET_BED.batch; j++) step(before >= WET_BED.slowSteps ? fast : O);
      wetWaits += WET_BED.batch;
      paper = observe();
      if (paper.moistShare < WET_BED.moistShare) break;
    }
  }
  // A bed that was damp when the stroke came but is no longer (a small, just-laid bed whose water ran out of the footprint
  // as it settled: Cezanne 0.6.1, 94% damp before the first step, 56% after it) is wetted again with clean water, as a
  // painter re-wets a patch gone patchy, and the stroke is laid into that (rewet: the caller's bed preparation, which
  // returns the paper as it then is). The check below stays strict on whatever the stroke meets.
  if (rewet && startedDamp && paper.moistShare < WET_BED.moistShare) { paper = rewet(paper); rewetted = true; }
  check('wet wash laid on uneven paper', paper.moistShare >= WET_BED.moistShare && typical(paper) <= cap,
    { ...info, moistShare: +paper.moistShare.toFixed(3), waterTypical: +typical(paper).toFixed(3), waterMax: +paper.waterMax.toFixed(3), wetWaits, rewetted });
  return { paper, wetWaits, rewetted };
}

// A wash laid beside a neighbour that is still damp ("beside damp"), so the two meet while damp and the edge between
// them softens. The new wash's own cells are dry paper: it is not laid into a wet bed (wet-bed-wait.mjs) and it skips the
// wet-on-dry gate that would dry the neighbour first (passage-dry-gate.mjs). It waits only until the neighbour has lost
// its shine (its typical cell's standing water at or under the wet bed's glossy limit), as a painter waits before laying
// a wash against one just laid, so the two do not flood into each other.

export const BESIDE_DAMP = Object.freeze({ glossy: WET_BED.glossy, maxWaits: 20000, batch: 10, maxDt: 2 });

/**
 * observe(): the neighbouring paper the stroke will meet, with full statistics (waterP50); step(o): one physics step.
 * Returns { paper, waits }: the neighbour as it is when the stroke is laid and the steps waited (0 when it is not glossy).
 */
export function waitBesideDamp({ observe, step, O }) {
  let paper = observe(), waits = 0, elapsed = 0;
  if (!Number.isFinite(paper.waterP50)) throw new Error('beside damp: the neighbour was measured without its typical cell (waterP50)');
  const baseDt = O.dt ?? .1;
  if (!(baseDt > 0) || !Number.isFinite(baseDt)) throw new RangeError('beside damp: dt must be finite and positive');
  let dt = Math.min(baseDt, BESIDE_DAMP.maxDt);
  while (paper.waterP50 > BESIDE_DAMP.glossy && waits < BESIDE_DAMP.maxWaits) {
    const before = paper.waterP50, batch = Math.min(BESIDE_DAMP.batch, BESIDE_DAMP.maxWaits - waits);
    const options = dt === O.dt ? O : { ...O, dt };
    for (let j = 0; j < batch; j++) step(options);
    waits += batch; elapsed += batch * dt;
    paper = observe();
    if (!Number.isFinite(paper.waterP50)) throw new Error('beside damp: the neighbour was measured without its typical cell (waterP50)');
    // Grow only between observations. Near the shine boundary, spend at most half the estimated remaining time
    // in the next batch. The minimum batch is the original clock, retaining its admission-time resolution.
    const rate = (before - paper.waterP50) / (batch * dt), remaining = paper.waterP50 - BESIDE_DAMP.glossy;
    const approach = rate > 0 ? .5 * remaining / (rate * BESIDE_DAMP.batch) : BESIDE_DAMP.maxDt;
    dt = Math.max(Math.min(baseDt, BESIDE_DAMP.maxDt), Math.min(BESIDE_DAMP.maxDt, 2 * dt, approach));
  }
  return { paper, waits, elapsed };
}

// The dry-paper gate before a wet-on-dry stroke of a value-plan passage (src/painter/stages/sheet.mjs stroke wrapper).
// A wet-on-dry passage keeps its edges by landing on dry paper; its own same-passage wet overlap is allowed.
//
// Fast looks over everywhere the passage can reach before the first lane (its clip and the gate ring
// round it); if another wash there is still wet or damp, wait for the sheet to dry, once. Then lay the lanes one into
// the next while they are wet, and never stop in the middle of the passage to dry the sheet, which would dry its own
// lanes before the next one joins them. A passage without a clip (its reach unknown) and a texture passage (dry-brush
// marks want dry paper under every mark) keep the check before every stroke. Full also checks each new contact
// and its neighbors against the live sheet. Only cells actually owned by this passage may keep a wet join.
//
// Inputs are the stroke's predicted contact cells and the ring of cells round them, the cells this wash has touched
// (`own`), and `measure(cells)` / `dry()` for the sheet. It returns the paper the stroke will meet (null when not
// observed) and whether the sheet was dried for it.

/** The ring the gate looks round a stroke's contact, in cells (the stroke wrapper's candidateContact neighborRadius). */
export const GATE_RING = 3;

/** Every cell a passage can reach: its clip and the gate ring round it. Null without a clip. */
export function passageReach(clip, w, h, ring = GATE_RING) {
  if (!clip) return null;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let i = 0; i < clip.length; i++) if (clip[i]) { const y = (i / w) | 0, x = i - y * w; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (x1 < 0) return [];
  const bx0 = Math.max(0, x0 - ring), by0 = Math.max(0, y0 - ring), bx1 = Math.min(w - 1, x1 + ring), by1 = Math.min(h - 1, y1 + ring), cells = [];
  for (let y = by0; y <= by1; y++) for (let x = bx0; x <= bx1; x++) {
    let near = false;
    for (let dy = -ring; dy <= ring && !near; dy++) { const yy = y + dy; if (yy < 0 || yy >= h) continue; for (let dx = -ring; dx <= ring; dx++) { const xx = x + dx; if (xx >= 0 && xx < w && clip[yy * w + xx]) { near = true; break; } } }
    if (near) cells.push(y * w + x);
  }
  return cells;
}

/** Every cell an unclipped vectorPaths passage can reach: union of its stroke discs padded by the gate ring. */
export function pathsReach(paths, w, h, ring = GATE_RING) {
  if (!Array.isArray(paths) || !paths.length) return null;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let pi = 0; pi < paths.length; pi++) {
    const pts = paths[pi];
    for (let k = 0; k < pts.length; k++) {
      const p = pts[k];
      if ((p.p ?? 1) <= 0 && (pts[k - 1]?.p ?? 0) <= 0 && (pts[k + 1]?.p ?? 0) <= 0) continue;
      const pad = Math.ceil(p.r ?? 1) + ring + 2;
      if (p.x - pad < x0) x0 = Math.floor(p.x - pad);
      if (p.x + pad > x1) x1 = Math.ceil(p.x + pad);
      if (p.y - pad < y0) y0 = Math.floor(p.y - pad);
      if (p.y + pad > y1) y1 = Math.ceil(p.y + pad);
    }
  }
  const bx0 = Math.max(0, x0), by0 = Math.max(0, y0), bx1 = Math.min(w - 1, x1), by1 = Math.min(h - 1, y1);
  if (bx1 < bx0 || by1 < by0) return [];
  const bw = bx1 - bx0 + 1, bh = by1 - by0 + 1, mask = new Uint8Array(bw * bh);
  const stamp = (cx, cy, rad) => {
    const r2 = rad * rad;
    const sx0 = Math.max(bx0, Math.floor(cx - rad)), sx1 = Math.min(bx1, Math.ceil(cx + rad));
    const sy0 = Math.max(by0, Math.floor(cy - rad)), sy1 = Math.min(by1, Math.ceil(cy + rad));
    for (let y = sy0; y <= sy1; y++) {
      const dy2 = (y + 0.5 - cy) ** 2, row = (y - by0) * bw;
      for (let x = sx0; x <= sx1; x++) if ((x + 0.5 - cx) ** 2 + dy2 <= r2) mask[row + (x - bx0)] = 1;
    }
  };
  for (let pi = 0; pi < paths.length; pi++) {
    const pts = paths[pi];
    if (!pts.length) continue;
    if (pts.length === 1) { if ((pts[0].p ?? 1) > 0) stamp(pts[0].x, pts[0].y, Math.ceil(pts[0].r ?? 1) + ring + 2); continue; }
    for (let k = 0; k + 1 < pts.length; k++) {
      const a = pts[k], b = pts[k + 1], r = Math.max(a.r ?? 1, b.r ?? 1), rad = Math.ceil(r) + ring + 2;
      const len = Math.hypot(b.x - a.x, b.y - a.y), steps = Math.max(1, Math.ceil(len / Math.max(1, 0.5 * r)));
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        if ((a.p ?? 1) + ((b.p ?? 1) - (a.p ?? 1)) * t <= 0) continue;
        stamp(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, rad);
      }
    }
  }
  const cells = [];
  for (let ly = 0; ly < bh; ly++) {
    const row = ly * bw, gy = (by0 + ly) * w;
    for (let lx = 0; lx < bw; lx++) if (mask[row + lx]) cells.push(gy + bx0 + lx);
  }
  return cells;
}

/** The dry-paper gate for one wet-on-dry paint stroke. */
export function wetOnDryGate({ cells, neighbors, own, texture, observeCells, passage = null, mode = 'full', measure, dry }) {
  if (!['full', 'fast'].includes(mode)) throw Error('dry gate: mode must be full or fast');
  const joins = () => !texture && (cells.some(i => own.has(i)) || neighbors.some(i => own.has(i)));
  if (mode === 'fast' && passage?.reach && !texture) {
    if (!passage.start) return { paper: null, dried: false, own: joins() };
    let paper = measure(passage.reach, 'gate');
    if (paper.dry) return { paper, dried: false, own: false };
    dry();
    paper = measure(passage.reach, 'gate');
    if (!paper.dry) throw Error('dry gate: passage reach is still wet after drying');
    return { paper, dried: true, own: false };
  }
  const gate = texture ? observeCells : [...new Set([...cells, ...neighbors])].filter(i => !own.has(i));
  const joining = joins();
  if (!gate.length) return { paper: null, dried: false, own: joining };
  let paper = measure(gate, 'gate');
  if (paper.dry) return { paper, dried: false, own: joining };
  dry();
  paper = measure(gate, 'gate');
  if (!paper.dry) throw Error('dry gate: new hard-edge contact is still wet after drying');
  return { paper, dried: true, own: false };
}

// Change timing only at an already-separated ordinary numeric dry boundary.
export function earlyDryBoundary({minValue = 0, value, fullBoundary, leaveWet = false}) {
  if (!Number.isInteger(minValue) || minValue < 0) throw Error('earlydryvalue must be a nonnegative integer');
  return minValue > 0 && value >= minValue && fullBoundary && !leaveWet;
}

// The paint step's tissue blot passage (src/planner/washes/blot-passage.mjs): a clean tissue pressed on the wash laid
// just before it, while that is wet. The sheet is not dried first; a tissue that finds no wet film under it stops the
// run, since it would lift nothing and the painting would go on without the light its author planned.

/** `ctx` the painter's shared state; `L` the pass; `env`: {O, out, JSONL, shoot, cellMm}. */
export async function blotStep(ctx, L, { O, out, JSONL, shoot, cellMm }) {
  const layer = ctx.layers[L], b = layer._blot;
  // "damp": the wash is left to settle toward its sheen first, as before a damp-brush lift (lift-step.mjs)
  if (b.wait === 'damp') { const o = { ...O, dt: 1 }; for (let t = 0; t < 20; t++) step(ctx.sheet, o); }
  const paper = measurePaperDry(ctx.sheet);
  ctx.STAGE = { stage: 'blot', step: `blot ${b.id}`, pass: L + 1, of: ctx.layers.length, value: layer.value };
  const done = layBlot(ctx.sheet, b, { cellMm });
  if (!done.wetCells) throw Error(`painting script, passage ${b.id}: cannot blot dry paper: there is no wet film under the tissue (${done.cells} cells of contact). Blot the wash just before it, straight on (into, wait "none")`);
  JSONL.append(path.join(out, 'value-commands.jsonl'), JSON.stringify({ kind: 'blot', status: 'EXECUTED', intent: b.instruction.id, passage: b.id, widthMm: b.widthMm, wait: b.wait, strength: b.strength, pigmentShare: b.pigmentShare, ...done, paper }) + '\n');
  ctx.NATIVE_CAPTURE?.('blot');
  console.log(`blot ${b.id}: ${done.presses} tissue presses (${b.wait === 'damp' ? 'damp' : 'wet'}) over ${done.wetCells} wet cells took ${done.waterRemoved} of water and ${(100 * done.liftShare).toFixed(1)}% of the paint under them`);
  await shoot();
  return done;
}

// The paint step's damp-brush lift passage (src/planner/config/lift-passage.mjs): lifts water,
// suspended pigment, loose unfixed deposit, and re-wetted top glazes along physical brush strokes
// and records every stroke to value-commands.jsonl, the mark tape, and playback frames.

/** `ctx` the painter's shared state; `L` the pass; `env`: {dry, O, out, JSONL, shoot, cellMm, MARKTAPE}. */
export async function liftStep(ctx, L, { dry, O, out, JSONL, shoot, cellMm, MARKTAPE = null }) {
  const layer = ctx.layers[L], lf = layer._lift;
  if (lf.wait === 'dry') {
    dry(ctx.sheet, 30000, O, { levelMax: 140, dt: 2 });
  } else if (lf.wait === 'damp') {
    // Allow a freshly flooded wash to settle briefly toward workable sheen before damp lifting
    const stepOpts = { ...O, dt: 1 };
    for (let t = 0; t < 20; t++) step(ctx.sheet, stepOpts);
  }
  const paper = measurePaperDry(ctx.sheet);
  ctx.STAGE = { stage: 'lift', step: `lift ${lf.id}`, pass: L + 1, of: ctx.layers.length, value: layer.value };
  const file = path.join(out, 'value-commands.jsonl');
  JSONL.append(file, JSON.stringify({ kind: 'lift-base', intent: lf.instruction.id, wait: lf.wait, paper }) + '\n');
  const done = layLift(ctx.sheet, lf, {
    cellMm,
    onStroke: (r, st) => {
      JSONL.append(file, JSON.stringify({ kind: 'lift', status: 'EXECUTED', intent: lf.instruction.id, passage: lf.id, widthMm: lf.widthMm, points: st.points, ...r }) + '\n');
      MARKTAPE?.push({ k: 'l', i: ctx.frame, passage: lf.id, widthMm: lf.widthMm, points: st.points.map(q => [q[0], q[1], q[2]]) });
      ctx.NATIVE_CAPTURE?.('lift');
    },
  });
  ctx.laid += done.length;
  const share = done.reduce((a, r) => a + r.liftShare, 0) / Math.max(1, done.length);
  console.log(`lift ${lf.id}: ${done.length} damp-brush strokes (${lf.wait}); each lifted on average ${(100 * share).toFixed(1)}% of paint under it`);
  await shoot();
  return done;
}

// The value plan's soft edges: a clean damp brush run along the soft side of a wash right after it, while it is wet
// (src/planner/washes/soften-lift.mjs). Returns the number of strokes.

export function softenEdge({ mask, where = null, W, H, r, damp, stroke, upright = true }) {
  let count = 0;
  for (const path of softenPaths(mask, W, H, { r, where })) {
    const b = damp();
    if (b?.conc) b.conc.fill(0); // clean-water edge softening strictly carries zero pigment
    stroke(b, path, { upright });
    count++;
  }
  return count;
}

// The paint step's erase passage (src/planner/config/erase-passage.mjs): the sheet dried first unless the passage says
// otherwise, each eraser stroke rubbed with the kit's eraser, and the rub recorded as every passage is: a line per
// stroke in value-commands.jsonl, an 'e' entry in the mark tape, a native capture, a counted sweep, and a film frame
// once the passage is done. A sheet wet where the eraser passes stops the painting with a plain message.

/** `ctx` the painter's shared state; `L` the pass; `env`: {dry, O, out, JSONL, shoot, cellMm, MARKTAPE}. */
export async function eraseStep(ctx, L, { dry, O, out, JSONL, shoot, cellMm, MARKTAPE = null }) {
  const layer = ctx.layers[L], e = layer._erase;
  if (e.wait === 'dry') dry(ctx.sheet, 30000, O, { levelMax: 140, dt: 2 });
  const paper = measurePaperDry(ctx.sheet);
  ctx.STAGE = { stage: 'erase', step: `erase ${e.id}`, pass: L + 1, of: ctx.layers.length, value: layer.value };
  const graphite = ctx.GRAPHITE && ctx.GRAPHITE_AT != null ? [ctx.GRAPHITE_AT] : [];
  const file = path.join(out, 'value-commands.jsonl');
  JSONL.append(file, JSON.stringify({ kind: 'erase-base', intent: e.instruction.id, wait: e.wait, paper }) + '\n');
  // the pencil on the fine sheet, when it is drawn there, is lifted as the painting's sheet was (fine-erase.mjs)
  const done = followErase(ctx.INKRES, ctx.sheet, ctx.GRAPHITE_AT, () => layErase(ctx.sheet, e, { cellMm, graphite, onStroke: (r, st) => {
    JSONL.append(file, JSON.stringify({ kind: 'erase', status: 'EXECUTED', intent: e.instruction.id, passage: e.id, widthMm: e.widthMm, points: st.points, ...r }) + '\n');
    MARKTAPE?.push({ k: 'e', i: ctx.frame, passage: e.id, widthMm: e.widthMm, points: st.points.map(q => [q[0], q[1], q[2]]) });
    ctx.NATIVE_CAPTURE?.('eraser');
  } }));
  ctx.laid += done.length;
  const share = done.reduce((a, r) => a + r.graphiteShare, 0) / Math.max(1, done.length);
  console.log(`erase ${e.id}: ${done.length} eraser strokes; each lifted on average ${(100 * share).toFixed(1)}% of the pencil under it`);
  await shoot();
  return done;
}
