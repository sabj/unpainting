// The scrap swatch for a passage of separate marks (touches, strokes, lines with the point). The wash swatch
// (scrap-swatch.mjs) is overlapping lanes of the plan's main brush across a square, and says what a wash delivers; a
// short mark of another brush lands on its tip, bears down and lifts within a few millimetres, and what it leaves is not
// what a lane leaves (touches read 0.5 of their planned pigment charged from the lane swatch). So a mark passage is tried
// on scrap as itself: its own brush, a stroke of its own length and pressures, laid apart with no neighbour, dried, and
// read where the mark laid its paint (its core: the darker half of its planned footprint), so the body of a mark
// lands at the mix's planned film. Nothing here reads the sheet or the subject.
import { makePaper } from '../../physics/paper.mjs';
import { coherent, createSheet, thickness } from '../../physics/sheet.mjs';
import { SWATCH } from '../config/scrap-swatch.mjs';
import { roundHalfWidth } from '../../physics/round-width.mjs';
import { scriptStrokePaths } from '../script/script-stroke-paths.mjs';
import { splitLoads, lapLoads, RELOAD_LAP } from '../config/brushes.mjs';
import {sweepCover} from '../../physics/wash.mjs';
import {contactSweeps} from './cover-width.mjs';
import {TUFT} from '../../physics/tuft-section.mjs';

/** The passage kinds laid as separate marks (a painting script's strokes, touches and lines with the point). */
const MARK_KINDS = new Set(['strokes', 'touches', 'lines']);
/** Whether a planned shape is a passage of separate marks, charged from a swatch of its own mark. */
export const isMarkPassage = sh => MARK_KINDS.has(sh?._valuePlan?.kind) && Array.isArray(sh._valuePlan.strokes);
/** The half-width a round's section tuft lays at pressure p. */
export const pressedRadius = roundHalfWidth;

const lengthOf = P => { let s = 0; for (let k = 1; k < P.length; k++) s += Math.hypot(P[k][0] - P[k - 1][0], P[k][1] - P[k - 1][1]); return s; };

/** The paper a stroke is planned to cover, mm2: its pressed width along its length, and its round ends. */
function plannedArea(st) {
  let area = 0; const P = st.points, pr = q => pressedRadius(st.radiusMm, q[2] ?? 1);
  for (let k = 1; k < P.length; k++) area += Math.hypot(P[k][0] - P[k - 1][0], P[k][1] - P[k - 1][1]) * (pr(P[k]) + pr(P[k - 1]));
  return area + Math.PI * pr(P[0]) * pr(P.at(-1));
}

/**
 * The marks that stand for a passage's strokes ({radiusMm, points: [[x, y, pressure], ...]} in mm), each moved to start
 * at the origin. A script's marks differ widely within one passage (Codex Astra's cloud: pressure 0.10 to 0.42, 5 to
 * 28 mm long) and what a mark lays is far from proportional to either, so one mark cannot stand for them: the stroke
 * of median length was a light short touch that laid 0.04 of its charge where the passage as a whole laid four times
 * that. So `count` strokes are taken where the passage's planned paint lies: sorted by the paper each is planned to
 * cover, the strokes at the middles of `count` equal shares of the passage's whole planned cover. The mean of their
 * readings is the passage's. With count 1: the stroke at the middle of the planned cover. [] when the passage has no
 * stroke of two points.
 */
export function representativeMarks(strokes, count = 1) {
  if (!Number.isInteger(count) || count < 1) throw new RangeError(`mark swatch: the number of marks tried must be a whole number, 1 or more, got ${count}`);
  const list = (strokes ?? []).filter(st => st?.points?.length >= 2 && st.radiusMm > 0).map(st => ({ st, area: plannedArea(st) })).sort((a, b) => a.area - b.area);
  if (!list.length) return [];
  const total = list.reduce((a, e) => a + e.area, 0), picked = [];
  let run = 0, k = 0;
  for (const e of list) {
    run += e.area;
    while (k < count && run >= total * (k + 0.5) / count) { if (picked.at(-1) !== e.st) picked.push(e.st); k++; }
  }
  return picked.map(st => {
    const [x0, y0] = st.points[0], points = st.points.map(q => [q[0] - x0, q[1] - y0, Math.max(0, Math.min(1.2, q[2] ?? 1)), ...q.slice(3)]);
    return { ...Object.fromEntries(['kit', 'flat', 'angle', 'held', 'water', 'waterLoad', 'seed', 'variety'].filter(k => st[k] != null).map(k => [k, st[k]])), origin: [x0,y0], radiusMm: st.radiusMm, lengthMm: lengthOf(st.points), pressure: points.reduce((a, q) => a + q[2], 0) / points.length, points };
  });
}
/** The one mark at the middle of a passage's planned cover, or null (representativeMarks). */
export const representativeMark = strokes => representativeMarks(strokes, 1)[0] ?? null;

/** Radius bucket for mixed-brush mark passages so fine fur/detail hairs are not starved by wide strokes. */
export const markRadiusGroup = rMm => (rMm <= 0.55 ? 'xs' : rMm <= 0.95 ? 'sm' : rMm <= 1.6 ? 'md' : 'lg');

/** Representative marks split by radius bucket (1 per bucket when multiple buckets exist; countSingle when uniform). */
export function representativeMarksByGroup(strokes, countSingle = 3) {
  const groups = new Map();
  for (const st of strokes ?? []) {
    if (!(st?.points?.length >= 2 && st.radiusMm > 0)) continue;
    const g = markRadiusGroup(st.radiusMm);
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(st);
  }
  if (groups.size <= 1) {
    const only = [...groups.keys()][0] ?? 'md';
    return [{ group: only, marks: representativeMarks(strokes, countSingle) }];
  }
  return [...groups.entries()].map(([group, list]) => ({ group, marks: representativeMarks(list, 1) })).filter(e => e.marks.length > 0);
}

const step = (v, by) => Math.round(v / by) * by;
const quantizePressure = p => {
  const v = Math.max(0, Math.min(1.2, p ?? 1));
  if (v <= 0.01) return 0;
  return v < 0.2 ? +step(v, 0.05).toFixed(2) : +step(v, 0.2).toFixed(2);
};
const pressureProfile = mark => {
  const pts = mark.points ?? [];
  const ps = pts.length ? pts.map(q => Math.max(0, Math.min(1.2, q[2] ?? mark.pressure ?? 1))) : [mark.pressure ?? 1];
  const mean = quantizePressure(mark.pressure ?? ps.reduce((a, b) => a + b, 0) / ps.length);
  const lo = Math.min(...ps), hi = Math.max(...ps), p0 = ps[0], p1 = ps.at(-1);
  let shape = 'even';
  if (hi - lo >= 0.15 * Math.max(0.1, hi)) {
    if (p0 >= 0.8 * hi && p1 < 0.6 * hi) shape = 'taper';
    else if (p1 >= 0.8 * hi && p0 < 0.6 * hi) shape = 'press';
    else if (p0 < 0.7 * hi && p1 < 0.7 * hi) shape = 'swell';
    else shape = 'varied';
  }
  return `${mean.toFixed(2)}:${shape}${lo <= 0.01 && hi > 0.01 ? '0' : ''}`;
};
const speedProfile = pts => {
  const vs = (pts ?? []).map(q => q[3]).filter(v => Number.isFinite(v) && v > 0);
  if (!vs.length) return 'std';
  const mean = vs.reduce((a, b) => a + b, 0) / vs.length;
  const vary = Math.max(...vs) / Math.min(...vs) > 1.5 ? 'v' : '';
  return `${Math.round(Math.log(Math.max(5, mean)) / Math.log(1.35))}${vary}`;
};
const shapeClass = (pts, lengthMm) => {
  if (!pts || pts.length < 3 || !(lengthMm > 1e-6)) return 'straight';
  const chord = Math.hypot(pts.at(-1)[0] - pts[0][0], pts.at(-1)[1] - pts[0][1]), str = chord / lengthMm;
  let turn = 0, px = 0, py = 0, hasPrev = false;
  for (let i = 1; i < pts.length; i++) {
    const dx = pts[i][0] - pts[i - 1][0], dy = pts[i][1] - pts[i - 1][1], d = Math.hypot(dx, dy);
    if (d < 0.05) continue;
    if (hasPrev) turn += Math.acos(Math.max(-1, Math.min(1, (px * dx + py * dy) / d)));
    px = dx / d; py = dy / d; hasPrev = true;
  }
  if (str < 0.5) return 'loop';
  if (str < 0.82 || turn >= 1.2) return 'bend';
  if (str < 0.96 || turn >= 0.35) return 'curve';
  return 'straight';
};
/** A mark's key for a kept reading: resolved brush, contact, pressure profile, speed, rounded length and shape class. */
export function markKey(mark) {
  const pts = mark.points ?? [];
  const shape = mark.kit?.shape ?? (mark.flat ? 'flat' : 'round');
  const r = mark.radiusMm <= 1.5 ? step(mark.radiusMm, 0.05).toFixed(2) : step(mark.radiusMm, 0.25).toFixed(2);
  const kw = mark.kit?.widthMm != null ? (mark.kit.widthMm <= 3 ? step(mark.kit.widthMm, 0.1).toFixed(1) : step(mark.kit.widthMm, 0.5).toFixed(1)) : '';
  const len = (1.33 ** Math.round(Math.log(Math.max(0.2, mark.lengthMm || 0.2)) / Math.log(1.33))).toFixed(1);
  const ws = pts.map(q => q[4]).filter(v => Number.isFinite(v));
  const widthProfile = ws.some(v => Math.abs(v - 1) > 0.05) ? `|w${step(Math.min(...ws), 0.15).toFixed(2)}-${step(Math.max(...ws), 0.15).toFixed(2)}` : '';
  let blade = '';
  if (mark.flat || shape === 'flat') {
    let ang = mark.angle ?? 90;
    if (mark.held === 'fixed' && pts.length >= 2) ang -= Math.atan2(pts.at(-1)[1] - pts[0][1], pts.at(-1)[0] - pts[0][0]) * 180 / Math.PI;
    blade = `|f${mark.held === 'fixed' ? 'F' : 'T'}${step(((ang % 180) + 180) % 180, 15)}`;
  } else if (mark.held === 'fixed') blade = '|F';
  const water = mark.waterLoad != null ? `|wl${step(mark.waterLoad, 0.05).toFixed(2)}` : mark.water != null ? `|wr${step(mark.water, 0.1).toFixed(1)}` : '';
  return `mark|${shape}${kw}|r${r}|l${len}|${shapeClass(pts, mark.lengthMm)}|p${pressureProfile(mark)}|v${speedProfile(pts)}${widthProfile}${blade}${water}|d${swatchDepth(mark.depth).toFixed(1)}${mark.damp ? '|damp' : ''}`;
}
/** How deep a passage's marks overlap, as its swatch is laid: apart (1) under 1.25, else to the nearest half, at most 4. */
export const swatchDepth = depth => (!(depth >= 1.25) ? 1 : Math.min(4, Math.round(depth * 2) / 2));

/** The planned footprint of a path on a grid: each point's pressed section width, joined along the stroke (script-washes.mjs footprint). */
function footprintCells(path, w, h) {
  const m = new Uint8Array(w * h);
  for (let k = 0; k < path.length; k++) {
    const a = path[k], b = path[Math.min(path.length - 1, k + 1)], steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 0.75));
    for (let s = 0; s < steps; s++) {
      const t = s / steps, pressure=(a.p??1)+((b.p??1)-(a.p??1))*t;
      if(pressure<TUFT.liftPressure)continue;
      const x = a.x + (b.x - a.x) * t, y = a.y + (b.y - a.y) * t, R = Math.max(0.5, pressedRadius(a.r+(b.r-a.r)*t, pressure));
      for (let yy = Math.max(0, Math.floor(y - R)); yy <= Math.min(h - 1, Math.ceil(y + R)); yy++) for (let xx = Math.max(0, Math.floor(x - R)); xx <= Math.min(w - 1, Math.ceil(x + R)); xx++) if ((xx + 0.5 - x) ** 2 + (yy + 0.5 - y) ** 2 <= R * R) m[yy * w + xx] = 1;
    }
  }
  return m;
}

/**
 * A long mark is tried on a stretch of itself: 120 mm or 40 brush radii, whichever is longer, past two loads of the
 * brush, where its pressure is nearest the whole mark's. The brush is dipped afresh every load, so the rest repeats it.
 * One scribbled 1.4 m stroke, tried whole, was three million scrap cells and two thirds of a painting's brush tests.
 */
function stretchOf(mark) {
  const longest = Math.max(120, 40 * mark.radiusMm), P = mark.points;
  if (!(mark.lengthMm > 1.25 * longest)) return mark;
  const at = [0], press = [0];
  for (let k = 1; k < P.length; k++) { const d = Math.hypot(P[k][0] - P[k - 1][0], P[k][1] - P[k - 1][1]); at.push(at[k - 1] + d); press.push(press[k - 1] + d * ((P[k][2] ?? 1) + (P[k - 1][2] ?? 1)) / 2); }
  const mean = press.at(-1) / at.at(-1); let best = null;
  for (let a = 0, b = 0; a < P.length; a++) {
    while (b < P.length - 1 && at[b] - at[a] < longest) b++;
    const long = at[b] - at[a]; if (long < 0.8 * longest) break;
    const off = Math.abs((press[b] - press[a]) / long - mean); if (!best || off < best.off - 1e-9) best = { off, a, b, long };
  }
  // a few far points: the stretch between two of them would be the whole mark again
  if (!best || best.long > 2 * longest) return mark;
  return { ...mark, stretch: true, points: P.slice(best.a, best.b + 1), lengthMm: best.long, pressure: (press[best.b] - press[best.a]) / best.long };
}

/**
 * The mark set out on the scrap, each copy with the mark's own points and pressures. A passage whose marks lie apart
 * (mark.depth about 1) is laid as copies apart, dry paper between them. A passage whose marks overlap into a mass (depth
 * above 1.25: that many marks deep over its footprint) is laid as copies stepped across one another so they overlap as
 * deep, each into the last while it is wet, since paint laid into a wet mark does not add as dry layers do. The scrap's
 * cells are the sheet's, or for a wider brush a sixth of its radius: a 5 mm round 52 mm long once tried on cells of
 * 1.2 mm, two to its radius, read a fifth less paint than it lays, and its strokes were charged for the difference.
 * Returns {paths, mask, width, height, mm, copies, cover}; paths are in scrap cells; cover is the copies' own depth over
 * their joint footprint (what the charge is divided by).
 */
const MARK_CELLS = 6;   // cells to a brush radius, at least, where the sheet has as many
export function markLayout(mark, sheetMm, {scale=.5}={}) {
  if (!(sheetMm > 0)) throw new RangeError('mark swatch: the sheet has no millimetres a cell');
  return mark.patch ? patchLayout(mark, sheetMm, scale) : nativeMarkLayout(mark.washSample ? mark : stretchOf(mark), mark.native ? sheetMm : Math.max(sheetMm, mark.radiusMm / MARK_CELLS), scale);
}

/** Align a non-flat, non-fixed mark's chord (or principal axis) along +x so diagonal lines run on a narrow strip, not a square. */
function alignMarkHorizontal(mark) {
  if (mark.flat || mark.held === 'fixed' || !mark.points || mark.points.length < 2) return mark;
  const pts = mark.points, last = pts.at(-1), first = pts[0];
  let vx = last[0] - first[0], vy = last[1] - first[1];
  if (Math.hypot(vx, vy) < 0.1 * (mark.lengthMm || 0)) {
    let mx = 0, my = 0; for (const p of pts) { mx += p[0]; my += p[1]; } mx /= pts.length; my /= pts.length;
    let a = 0, b = 0, d = 0; for (const p of pts) { a += (p[0] - mx) ** 2; b += (p[0] - mx) * (p[1] - my); d += (p[1] - my) ** 2; }
    const th = 0.5 * Math.atan2(2 * b, a - d); vx = Math.cos(th); vy = Math.sin(th);
  }
  const mag = Math.hypot(vx, vy);
  if (!(mag > 1e-6)) return mark;
  const c = vx / mag, s = vy / mag;
  if (Math.abs(s) < 1e-6 && c > 0) return mark;
  return { ...mark, points: pts.map(p => [p[0] * c + p[1] * s, -p[0] * s + p[1] * c, ...p.slice(2)]) };
}

/** Point-scale marks are never reduced. Their successive native segments share the brush, including
 * the landing/lead-in and the exact physical reload clock. A long line grows a strip of scrap, not its cells. */
/** The depth a patch is laid at: to the nearest quarter, 1 to 5. */
export const patchDepth = depth => Math.max(1, Math.min(5, Math.round((Number.isFinite(depth) ? depth : 1) * 4) / 4));
const PATCH_CELLS = 10, PATCH_LONGEST = 24;   // brush radius in scrap cells at most; lanes at most this many radii long

/**
 * A wash's swatch: a few lanes of its own round, side by side and overlapping as deep as the wash's own (depth), as long as
 * its middle stroke up to PATCH_LONGEST radii, at that stroke's pressure, load and speed. Read in the middle for the film
 * left where the lanes reach. One lane alone lands on dry paper only, where a wash lands mostly on its own wet neighbour,
 * and short lanes of a stand-in brush laid less than long ones do: charged from those, a 25 mm round's wash on dry paper
 * dried 25 to 40% deeper than its mix. Lengths and pressures are rounded so like washes share a swatch. `pressed`: the
 * depth was counted at the width the brush is pressed to (Auto's washes), not at its full width.
 */
export function washPatch(mark, depth, { pressed = false } = {}) {
  const R = Math.round(mark.radiusMm * 10) / 10, ps = mark.points.map(q => q[2] ?? 1).filter(p => p >= TUFT.liftPressure).sort((a, b) => a - b);
  if (!(R > 0) || !ps.length) return null;
  const p = Math.max(0.1, Math.round(ps[ps.length >> 1] * 10) / 10), long = Math.min(PATCH_LONGEST * R, 1.33 ** Math.round(Math.log(Math.max(2 * R, mark.lengthMm)) / Math.log(1.33)));
  const vs = mark.points.map(q => q[3]).filter(v => Number.isFinite(v) && v > 0).sort((a, b) => a - b), v = vs.length ? [1.35 ** Math.round(Math.log(vs[vs.length >> 1]) / Math.log(1.35))] : [];
  const land = Math.min(R, long / 4), points = [[0, 0, 0.3 * p, ...v], [land, 0, p, ...v], [long - land, 0, p, ...v], [long, 0, 0.3 * p, ...v]];
  return { ...Object.fromEntries(['kit', 'held', 'waterLoad'].filter(k => mark[k] != null).map(k => [k, mark[k]])), flat: false, seed: 5, radiusMm: R, lengthMm: long, pressure: p, points, native: true, washSample: true, patch: patchDepth(depth), ...(pressed ? { countedPressed: true } : {}) };
}

/** The patch set out on the scrap: enough lanes that the middle ones have all their neighbours; the mask is that middle. */
function patchLayout(mark, sheetMm, scale) {
  const mm = Math.max(sheetMm, mark.radiusMm / PATCH_CELLS), r = mark.radiusMm / mm, pitch = 2 * (mark.countedPressed ? pressedRadius(r, mark.pressure) : r) / mark.patch, copies = Math.ceil(mark.patch) + 3, pad = Math.ceil(1.5 * r + 6);
  const [raw] = scriptStrokePaths([{ ...mark, kind: 'sweep' }], { scale, cellsPerMm: 1 / mm, splay: 0.03 });
  const x0 = Math.min(...raw.map(p => p.x)), y0 = raw[0].y, long = Math.max(...raw.map(p => p.x)) - x0;
  const width = Math.ceil(long + 2 * pad), height = Math.ceil((copies - 1) * pitch + 2 * pad), mask = new Uint8Array(width * height);
  const paths = Array.from({ length: copies }, (_, c) => raw.map(p => ({ ...p, x: p.x - x0 + pad, y: p.y - y0 + pad + c * pitch })));
  const top = pad + r, bottom = Math.max(top + 1, pad + (copies - 1) * pitch - r);
  for (let y = Math.floor(top); y < bottom; y++) for (let x = Math.floor(pad + 0.2 * long); x < pad + 0.8 * long; x++) mask[y * width + x] = 1;
  return { paths, mask, width, height, mm, copies, cover: mark.patch, native: true };
}

function nativeMarkLayout(mark, mm,scale) {
  const aligned = mark.washSample ? mark : alignMarkHorizontal(mark);
  const r = aligned.radiusMm / mm, pad = Math.ceil(Math.max(10, 2 * r));
  const xs = aligned.points.map(p => p[0] / mm), ys = aligned.points.map(p => p[1] / mm);
  const x0 = Math.min(...xs), y0 = Math.min(...ys), dx = Math.max(...xs) - x0, dy = Math.max(...ys) - y0;
  const horizontal = dx >= dy, depth = swatchDepth(aligned.depth);
  const pressed = 2 * pressedRadius(r, aligned.pressure);
  const pitch = depth > 1 ? Math.max(0.5, pressed / depth) : (horizontal ? dy : dx) + 3 * r;
  const copies = mark.washSample || (mark.stretch && depth === 1) ? 1 : depth > 1 ? Math.min(10, Math.ceil(depth * 2)) : 3;
  const width = Math.ceil(dx + 2 * pad + (horizontal ? 0 : (copies - 1) * pitch));
  const height = Math.ceil(dy + 2 * pad + (horizontal ? (copies - 1) * pitch : 0));
  const paths = [], mask = new Uint8Array(width * height); let sum = 0;
  const [raw] = scriptStrokePaths([{ ...aligned, kind: 'sweep' }], { scale, cellsPerMm: 1 / mm, splay: 0.03 });
  const source = [raw[0]];
  for (let i = 1; i < raw.length; i++) {
    const a = raw[i-1], b = raw[i], n = Math.max(1, Math.ceil(Math.hypot(b.x-a.x,b.y-a.y)));
    for (let j = 1; j <= n; j++) { const t = j/n; source.push({ ...b, x: a.x+(b.x-a.x)*t, y: a.y+(b.y-a.y)*t, p: a.p+(b.p-a.p)*t, r: a.r+(b.r-a.r)*t,
      ...(a.v != null || b.v != null ? { v: (a.v ?? b.v)+((b.v ?? a.v)-(a.v ?? b.v))*t } : {}) }); }
  }
  // A separate point moves at most one brush width. Starting every copy on
  // the same cell boundary can miss the paper samples for the entire press.
  // Distribute their landings along one cell, keeping the brush and its path.
  const separatePoint = depth === 1 && mark.lengthMm <= 2 * mark.radiusMm;
  for (let c = 0; c < copies; c++) {
    const phase = mark.washSample && mark.origin ? mark.origin.map(v => v/mm-Math.floor(v/mm)) : null;
    const along = separatePoint ? (c + 0.5) / copies : 0;
    const across = c * pitch + (separatePoint ? 0.5 : 0);
    const path = (mark.washSample ? raw : source).map(p => ({ ...p,
      x: p.x - x0 + pad + (phase ? phase[0]+x0%1 : horizontal ? along : across),
      y: p.y - y0 + pad + (phase ? phase[1]+y0%1 : horizontal ? across : along),
    }));
    const cells = footprintCells(path, width, height);
    for (let i = 0; i < mask.length; i++) if (cells[i]) { mask[i] = 1; sum++; }
    paths.push(path);
  }
  const area = mask.reduce((a, v) => a + v, 0);
  const counted=mark.washSample?paths.flatMap(path=>contactSweeps(path)):null;
  return { paths, mask, width, height, mm, copies, cover: counted?Math.max(1,sweepCover(counted,mask,width,height)):area ? sum / area : 1, native: true };
}

/**
 * Lay a mark's swatch and read it. `T`: the passage's technique (its water, passes, whether it goes into wet); `env`:
 * paths and mask (markLayout), pigment, physics, paperOptions, charge (the concentration that should lay SWATCH.want),
 * upright, water(T), paintBrush(r, T), dip, stroke, step, dry, and prepareBed/settle for a mark laid into wet (as
 * scrap-swatch.mjs). Returns {mass, delivered, whole, coverage, covered}: mass is all the paint the mark laid, on its
 * planned footprint and past it, over what the footprint was planned to hold: the caller charges a passage by it, so the
 * sheet holds the passage's planned paint. A light touch of a wide round lays most of its paint outside the narrow
 * footprint the plan draws for it: charged until that footprint alone held the planned film (as this was first written),
 * a script's touches were charged 20 to 77 times over and dried 11 to 26 L* darker than planned. The others describe
 * where the paint lies: the core's thickness over want (the darker half of the planned footprint), the whole
 * footprint's, the share of the footprint the paint covers (cells holding at least a quarter of the core's film), and
 * the mean film over those covered cells, over want.
 */
export function markDelivery(T, { mask, paths, pigment, physics, paperOptions, charge, upright, water, paintBrush, dip, stroke, step, dry, prepareBed = null, settle = null, scrap: given = null, channel = 0, width = SWATCH.width, height = SWATCH.height, loadCells = null, native = false, settled = true }) {
  if (!Number.isInteger(T.passes) || T.passes < 1) throw new RangeError(`mark swatch: ${T.name} needs a whole number of passes, got ${T.passes}`);
  const SW = width, SH = height, { want } = SWATCH;
  // `scrap`: a scrap already holding a damp wash (damp-swatch.mjs); the mark's paint goes into its pigment `channel` and is read there
  const scrap = given ?? createSheet(makePaper(SW, SH, paperOptions), [pigment]);
  const conc = new Array(scrap.K).fill(0); conc[channel] = charge;
  for (const pts of paths) {
    const r = Math.max(0.5, ...pts.map(p => p.r));
    if (T.intoWet) {
      if (!prepareBed) throw new Error(`mark swatch: ${T.name} is laid into wet and no bed can be prepared on the scrap`);
      // (a scrap the GPU holds keeps its water there: it is brought down to be compared)
      if (settle) coherent(scrap);
      const before = settle ? Float32Array.from(scrap.W) : null;
      prepareBed(scrap, pts, r, T);
      if (settle) { coherent(scrap); const cells = []; for (let i = 0; i < scrap.W.length; i++) if (scrap.W[i] > before[i]) cells.push(i); if (cells.length) settle(scrap, cells); }
    }
    const b = paintBrush(r, T);
    dip(b, { water: water(T), conc });
    for (let q = 0; q < T.passes; q++) {
      const loads = loadCells ? lapLoads(splitLoads(pts, loadCells(r)), RELOAD_LAP * r) : [pts]; let ticks = 0;
      for (const [i, load] of loads.entries()) {
        // BASE dips once at brush creation and again at every physical load, including the first.
        if (loadCells || i) dip(b, { water: water(T), conc });
        // Segment a long load without lifting or re-dipping: the prefix establishes the load state at the next segment.
        const segments = native ? splitLoads(load, 50) : [load];
        for (const [j, segment] of segments.entries()) stroke(b, scrap, segment, { upright, lift: i === loads.length - 1 && j === segments.length - 1,
          between: () => { if (++ticks % 24 === 0) step(scrap, physics); } });
      }
    }
  }
  const observed=mask===null?Uint8Array.from(thickness(scrap)[channel],v=>v>0):null;
  // a reading of the mark's whole paint needs neither the last flow nor the dry: both only move it about the scrap
  if (settled) { for (let q = 0; q < 60; q++) step(scrap, physics); dry(scrap, 20000, physics, { levelMax: 400, dt: 4 }); }
  const deposited=thickness(scrap)[channel];
  // Only unresolved point-scale calibration asks for an observed footprint.
  // The candidate-contact bound includes untouched cells; measure the pigment
  // actually laid rather than multiplying its charge for that empty bound.
  if(observed)return {...readMark(deposited,observed,want),nativeFootprintCells:observed.reduce((a,b)=>a+b,0)};
  return readMark(deposited, mask, want);
}

/** A dried mark swatch read over its planned footprint, and its paint over the whole scrap: see markDelivery. */
export function readMark(th, mask, want) {
  const v = []; let all = 0; for (let i = 0; i < mask.length; i++) { all += th[i]; if (mask[i]) v.push(th[i]); }
  if (!v.length) throw new Error('mark swatch: the mark has no footprint on the scrap');
  v.sort((a, b) => b - a);
  const half = Math.max(1, v.length >> 1), core = v.slice(0, half).reduce((a, x) => a + x, 0) / half, whole = v.reduce((a, x) => a + x, 0) / v.length;
  const lies = core > 0 ? v.filter(x => x >= 0.25 * core) : [];
  return { mass: all / v.length / want, delivered: core / want, whole: whole / want, coverage: lies.length / v.length, covered: lies.length ? lies.reduce((a, x) => a + x, 0) / lies.length / want : 0 };
}
