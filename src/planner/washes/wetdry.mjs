import { certifyZeroPaper, hasZeroPaperCertificate, queryWetReach } from '../../physics/paper-certificate.mjs';
import { census } from '../../physics/census.mjs';
import { MOIST_CENTER } from '../../physics/gpu/paper-cells.mjs';
// Paper-state gates that hold a stroke until its paper is dry or moist enough. No physics overrides.
import { DEFAULTS } from '../../physics/sheet.mjs';
import { check } from '../../physics/checks.mjs';

const PAPER_STATE = Object.freeze({ dryWater: 0.004, drySaturation: 0.02,
  moistWater: 0.015, moistSaturation: 0.6, glossyWater: 0.15, moistShare: 0.7 });
const quantile = (a, q) => a.length ? a[Math.min(a.length - 1, Math.floor(q * a.length))] : null;

const STROKE_STAMP = Symbol('strokeCellsStamp');

// Conservative envelope of the brush path, including the lifted tip. Sample all its
// cells, not just its centre; exclude intentional resist and cells the brush cannot touch.
export function strokeCells(sheet, points, radius) {
  let stamp = sheet[STROKE_STAMP];
  if (!stamp || stamp.n !== sheet.n) {
    stamp = { n: sheet.n, epoch: 1, seen: new Uint32Array(sheet.n) };
    Object.defineProperty(sheet, STROKE_STAMP, { configurable: true, writable: true, value: stamp });
  } else {
    stamp.epoch = (stamp.epoch + 1) >>> 0;
    if (!stamp.epoch) { stamp.seen.fill(0); stamp.epoch = 1; }
  }
  const seen = stamp.seen, epoch = stamp.epoch, sw = sheet.w, sh = sheet.h, clip = sheet.clip, resist = sheet.resist;
  const cells = [];
  for (let j = 0; j < points.length; j++) {
    const a = points[j], b = points[Math.min(j + 1, points.length - 1)];
    const ax = a.x, ay = a.y, ap = a.p ?? 1, ar = a.r ?? radius;
    const dx = b.x - ax, dy = b.y - ay, dp = (b.p ?? 1) - ap, dr = (b.r ?? radius) - ar;
    const n = Math.max(1, Math.ceil(Math.hypot(dx, dy) * 2));
    for (let k = 0; k < n; k++) {
      const t = k / n, pp = ap + dp * t;
      if (pp <= 0) continue; // lifted connector between touches in one compound stroke
      const px = ax + dx * t, py = ay + dy * t, pr = ar + dr * t;
      const r = Math.max(1.5, pr * (0.25 + 0.75 * pp) * 1.07 + 0.75), r2 = r * r;
      const y0 = Math.max(0, Math.floor(py - r)), y1 = Math.min(sh - 1, Math.ceil(py + r));
      const x0 = Math.max(0, Math.floor(px - r)), x1 = Math.min(sw - 1, Math.ceil(px + r));
      for (let y = y0; y <= y1; y++) {
        const y2 = (y + 0.5 - py) ** 2, row = y * sw;
        for (let x = x0; x <= x1; x++) {
          if ((x + 0.5 - px) ** 2 + y2 <= r2) {
            const i = row + x;
            if (seen[i] !== epoch && (!clip || clip[i]) && !resist?.[i]) {
              seen[i] = epoch;
              cells.push(i);
            }
          }
        }
      }
    }
  }
  return cells;
}

// Full-sheet dry gates need only fresh water and pore saturation, never pigment.
// Scan directly: no boxed cell indices or percentile sort. This is a measured
// certificate, not an assumption that dry() exhausted all pore moisture.
export function measurePaperDry(sheet) {
  if (hasZeroPaperCertificate(sheet)) return {cells:sheet.n, bounds:sheet.n > 0 ? [0,0,sheet.w-1,sheet.h-1] : null, waterMax:0, saturationMax:0, moistShare:0, dry:true};
  const cells = { length: sheet.n, fullSheet: true, *[Symbol.iterator]() { for (let i = 0; i < sheet.n; i++) yield i; } };
  const state = measurePaper(sheet, cells, { stats: 'gate', bounds: [0, 0, sheet.w - 1, sheet.h - 1] });
  if (state.waterMax === 0 && state.saturationMax === 0) certifyZeroPaper(sheet);
  return state;
}

export function measurePaper(sheet, cells, options = {}) {
  return observePaper(sheet, cells, options);
}
function observePaper(sheet, cells, options, enqueue) {
  if (!census) return measurePaperImpl(sheet, cells, options, enqueue);
  const t = performance.now(); census.measurePaper.calls++; census.measurePaper.cells += cells.length;
  try { return measurePaperImpl(sheet, cells, options, enqueue); }
  finally { census.measurePaper.ms += performance.now() - t; }
}
function paperResult(cells, bounds, measured) {
  if (!measured) throw Error('GPU paper observation unavailable');
  return Object.defineProperty({ cells: cells.length, bounds, ...measured }, MOIST_CENTER, { value: measured[MOIST_CENTER] });
}
function measurePaperImpl(sheet, cells, { uniform = false, stats = 'full', bounds = null } = {}, enqueue) {
  if (!cells.length) return { cells: 0, waterMax: 0, saturationMax: 0, ...(stats === 'gate' ? {} : {waterP95: 0, waterP50: 0}), moistShare: 0, dry: true };
  const sw = sheet.w;
  let x0 = sw, x1 = 0, y0 = sheet.h, y1 = 0;
  if (bounds) [x0, y0, x1, y1] = bounds;
  else for (const i of cells) {
    const y = (i / sw) | 0, x = i - y * sw;
    if (x < x0) x0 = x; if (x > x1) x1 = x;
    if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  if (hasZeroPaperCertificate(sheet)) return {cells:cells.length, bounds:[x0,y0,x1,y1], waterMax:0, saturationMax:0, ...(stats === 'gate' ? {} : {waterP95:0, waterP50:0}), moistShare:0, dry:true};
  const reach = queryWetReach(sheet, cells, [x0, y0, x1, y1]);
  if (reach?.allZero) return {cells:cells.length, bounds:[x0,y0,x1,y1], waterMax:0, saturationMax:0, ...(stats === 'gate' ? {} : {waterP95:0, waterP50:0}), moistShare:0, dry:true};
  const freshRect = reach?.rect ?? [x0, y0, x1 - x0 + 1, y1 - y0 + 1];
  if (sheet._gpu) {
    const full = stats === 'full', bounds = [x0, y0, x1, y1];
    if (enqueue) { enqueue({ cells, reach, full, bounds }); return null; }
    return paperResult(cells, bounds, sheet._gpu.measurePaper?.(sheet, cells, reach, full));
  }
  const wetCells = reach?.wetCells, exactEpoch = reach?.exactEpoch, rBounds = reach?.bounds;
  const W = sheet.W, S = sheet.s, cap = sheet.paper.capacity;
  let waterMax = 0, saturationMax = 0, moist = 0, firstWater, index = 0, waters = stats === 'gate' || uniform ? null : [];
  if (cells.fullSheet && stats === 'gate' && reach) {
    const [rx0, ry0, rw, rh] = freshRect, rx1 = rx0 + rw - 1, ry1 = ry0 + rh - 1;
    for (let y = ry0; y <= ry1; y++) {
      const row = y * sw;
      for (let x = rx0; x <= rx1; x++) {
        const i = row + x;
        if (wetCells && wetCells[i] !== exactEpoch) continue;
        const water = W[i], saturation = S[i] / Math.max(1e-8, cap[i]);
        if (!Number.isFinite(water) || !Number.isFinite(saturation)) throw new Error('Non-finite paper state');
        if (water > waterMax) waterMax = water;
        if (saturation > saturationMax) saturationMax = saturation;
        if (water >= PAPER_STATE.moistWater || saturation >= PAPER_STATE.moistSaturation) moist++;
      }
    }
    return { cells: cells.length, bounds: [x0, y0, x1, y1], waterMax, saturationMax, moistShare: moist / cells.length,
      dry: waterMax <= PAPER_STATE.dryWater && saturationMax <= PAPER_STATE.drySaturation };
  }
  const bx0 = rBounds ? rBounds[0] : 0, by0 = rBounds ? rBounds[1] : 0, bx1 = rBounds ? rBounds[2] : sw - 1, by1 = rBounds ? rBounds[3] : sheet.h - 1;
  for (const i of cells) {
    let water = 0, saturation = 0;
    let inReach = true;
    if (reach) {
      if (wetCells) inReach = wetCells[i] === exactEpoch;
      else { const y = (i / sw) | 0, x = i - y * sw; inReach = x >= bx0 && x <= bx1 && y >= by0 && y <= by1; }
    }
    if (inReach) {
      water = W[i]; saturation = S[i] / Math.max(1e-8, cap[i]);
      if (!Number.isFinite(water) || !Number.isFinite(saturation)) throw new Error('Non-finite paper state');
    }
    if (waters) waters.push(water);
    else if (stats !== 'gate' && index === 0) firstWater = water;
    else if (stats !== 'gate' && !Object.is(water, firstWater)) { waters = new Array(index).fill(firstWater); waters.push(water); }
    index++;
    if (water > waterMax) waterMax = water;
    if (saturation > saturationMax) saturationMax = saturation;
    if (water >= PAPER_STATE.moistWater || saturation >= PAPER_STATE.moistSaturation) moist++;
  }
  // every value is a float32 of the sheet's water (or 0): a typed-array sort orders them exactly as the comparator did, and
  // is far faster on the hundreds of thousands of cells a damp-wait observation reads (it was 11 s of a Turner painting)
  if (waters) waters = Float32Array.from(waters).sort();
  return { cells: cells.length, bounds: [x0, y0, x1, y1], waterMax, saturationMax, ...(stats === 'gate' ? {} : { waterP95: waters ? quantile(waters, 0.95) : firstWater, waterP50: waters ? quantile(waters, 0.5) : firstWater }), moistShare: moist / cells.length,
    dry: waterMax <= PAPER_STATE.dryWater && saturationMax <= PAPER_STATE.drySaturation };
}

// No material edit occurs between groups. Each keeps its own multiplicity,
// denominator and percentiles, without copying the union of its physical planes.
// Only the command journal supplies receipts. Decision callers need every result immediately.
export function measurePaperBatch(sheet, groups, options = {}, receipts = null) {
  const pending = [];
  const results = groups.map(({ cells, stats = 'full', bounds }, slot) => observePaper(sheet, cells,
    { ...options, stats, ...(bounds ? { bounds } : {}) }, sheet._gpu ? q => pending.push({ slot, ...q }) : null));
  if (pending.length) {
    const started = census ? performance.now() : 0;
    try {
      const answers = sheet._gpu.measurePaperBatch?.(sheet, pending, receipts);
      if (!answers || answers.length !== pending.length) throw Error('GPU paper observation unavailable');
      pending.forEach(({ slot, cells, bounds }, i) => {
        if (answers[i] === null && receipts?.some(r => r.slot === slot)) return;
        results[slot] = paperResult(cells, bounds, answers[i]);
      });
    } finally { if (census) census.measurePaper.ms += performance.now() - started; }
  }
  return results;
}

export function paperReady(state, technique) {
  return state.cells > 0 && (technique === 'dry layer' ? state.dry :
    state.moistShare >= PAPER_STATE.moistShare && state.waterMax <= PAPER_STATE.glossyWater);
}

export function enforcePaper({ sheet, cells, technique, step, dry, O, log, label, record, refit }) {
  let state = measurePaper(sheet, cells), waits = 0;
  if (!state.cells) return false;
  const fastTime = { ...(O ?? DEFAULTS), dt: 2 }; // same physical processes and default dry() time step, never fix()
  let whole = technique === 'dry layer' ? measurePaperDry(sheet) : null;
  if (whole && !whole.dry) {
    dry(sheet, 30000, O, { levelMax: 140, dt: 14 }); waits++;
    // Whole sheet must be dry, including pore water, not merely the planned footprint.
    whole = measurePaperDry(sheet);
    state = measurePaper(sheet, cells);
    if (!whole.dry) {
      const failure = { label, technique, ...state, wholeSheetDry: false, wholeSheet: whole, waits, passed: false };
      record?.(failure); log?.(`technique stroke ${JSON.stringify(failure)}`);
      return check('wetdry full-sheet drying failed', false, { label, technique, waterMax: whole.waterMax, saturationMax: whole.saturationMax });
    }
  }
  // Waiting changes the paper. Re-fit from the original planned path once the
  // gloss has settled, never rely on a placement measured before that wait.
  for (let repair = 0; repair < 3 && technique === 'wet blend'; repair++) {
    while (!paperReady(state, technique) && state.waterMax > PAPER_STATE.glossyWater && waits < 20000) {
      for (let j = 0; j < 10; j++) step(sheet, waits >= 140 && state.waterMax > PAPER_STATE.glossyWater + 0.02 ? fastTime : O ?? DEFAULTS);
      waits += 10; state = measurePaper(sheet, cells);
    }
    if (paperReady(state, technique) || repair === 2 || !refit) break;
    const candidate = refit();
    if (!candidate?.length) break;
    cells = candidate; state = measurePaper(sheet, cells);
  }
  const passed = paperReady(state, technique);
  const entry = { label, technique, ...state, wholeSheetDry: whole?.dry ?? null, waits, passed };
  record?.(entry);
  log?.(`technique stroke ${JSON.stringify(entry)}`);
  // A failed gate skips this stroke (callers treat false as "do not lay it") and the painting goes on; --strict 1 stops.
  return check('wetdry precondition failed', passed, { label, technique, ...state });
}

// A small brush-placement correction at a broken canopy edge. Move toward the
// still-moist part of the same clump and narrow the tip, never add water or change
// the state threshold. If no nearby footprint is moist, the gate still fails closed.
export function fitMoistStroke(sheet, points, radius) {
  const original = strokeCells(sheet, points, radius), state = measurePaper(sheet, original);
  if (state.moistShare >= PAPER_STATE.moistShare || !state.moistShare || !original.length)
    return { points, cells: original, adjustment: null };
  const center = state[MOIST_CENTER];
  if (sheet._gpu && !center) throw Error('GPU moist centroid unavailable');
  let ax = 0, ay = 0, wx = 0, wy = 0, wn = 0;
  for (const i of original) {
    const x = i % sheet.w + 0.5, y = Math.floor(i / sheet.w) + 0.5; ax += x; ay += y;
    if (!center && (sheet.W[i] >= PAPER_STATE.moistWater || sheet.s[i] / Math.max(1e-8, sheet.paper.capacity[i]) >= PAPER_STATE.moistSaturation)) { wx += x; wy += y; wn++; }
  }
  if (!center && !wn) return { points, cells: original, adjustment: null };
  let dx = (center?.[0] ?? wx / wn) - ax / original.length, dy = (center?.[1] ?? wy / wn) - ay / original.length;
  const length = Math.hypot(dx, dy), limit = radius;
  if (length > limit) { dx *= limit / length; dy *= limit / length; }
  const shifts = [[dx * 0.5, dy * 0.5], [dx, dy]];
  // The moist portion of a broken wash need not lie along its centroid direction.
  for (const reach of [0.5, 1]) for (let angle = 0; angle < 8; angle++)
    shifts.push([Math.cos(angle * Math.PI / 4) * radius * reach, Math.sin(angle * Math.PI / 4) * radius * reach]);
  for (const scale of [1, 0.85, 0.7, 0.5]) for (const [sx, sy] of shifts) {
    const candidate = points.map(p => ({ ...p, x: p.x + sx, y: p.y + sy, r: (p.r ?? radius) * scale }));
    const cells = strokeCells(sheet, candidate, radius), measured = measurePaper(sheet, cells);
    if (measured.moistShare >= PAPER_STATE.moistShare) return { points: candidate, cells,
      adjustment: { dx: sx, dy: sy, radiusScale: scale, originalMoistShare: state.moistShare } };
  }
  return { points, cells: original, adjustment: null };
}


// One clump is one deliberate brush stroke. Lift between its short belly touches
// with zero pressure; don't dry or wait between parts of the same shape.
export function compoundClump(touches) {
  const points = [];
  for (const touch of touches) {
    if (!touch.length) continue;
    if (points.length) points.push({ ...points.at(-1), p: 0 }, { ...touch[0], p: 0 });
    points.push(...touch);
  }
  return points;
}

// Read the physical reservoir and every bristle, including GPU changes from the
// preceding touch. Requested dip concentration is not the remaining brush load.
export function measureBrush(brush, { settle = true } = {}) {
  if (settle && brush._pend?.hairs) brush._pend.link.settleBrush(brush);
  let water = brush.resW ?? 0;
  const pigment = Array.from({ length: brush.K ?? 0 }, (_, k) => brush.resP?.[k] ?? 0);
  for (const hair of brush.hairs ?? []) {
    water += hair.water;
    pigment.forEach((_, k) => { pigment[k] += hair.pig?.[k] ?? 0; });
  }
  if (!Number.isFinite(water) || water < 0 || pigment.some(p => !Number.isFinite(p) || p < 0))
    throw new Error('Invalid measured brush load');
  return { waterMass: water, pigmentMass: pigment, pigmentConcentration: pigment.map(p => water > 0 ? p / water : 0) };
}
