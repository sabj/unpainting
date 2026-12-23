import { deeper, floorL, CORRECT_SETTINGS } from './l4b-auto-correct.mjs';
// L4B Auto's mark layer: the catalogue's dark ridges, edges and spots written as kit-brush strokes, as passages of a
// plan edit laid after Auto's washes have dried. One fixed setting for every subject. Each stroke follows a mark of the
// original once; the measured width picks the brush and the pressure. A passage names the colour its place should
// read as, and the painter's own pigment model makes the mix over what is under it. After a proof the same function
// writes the corrected edit: wash aims moved, marks deepened, and the forms the proof lacked added as strokes.

/** One parameter set for every subject. */
export const MARK_SETTINGS = Object.freeze({
  kitMm: [1.2, 3, 5, 7, 10],          // rigger, then rounds: the brushes a mark may be laid with
  leastWidthMm: 0.57,                  // about the rigger's tip: a thinner mark is laid at this width or left out
  thinnestKeptMm: 0.12,               // marks measured thinner than this are grain, not drawing
  mostWidthMm: 8,                     // wider than this belongs to the washes
  leastContrast: 5,                   // a mark this close to its surround (delta E) is left to the washes
  firmPressure: 0.6,                  // the least pressure a brush is written with when the mark is as wide as that lays
  mostPasses: 3,                      // strokes side by side for one mark, at most
  taper: 0.7,                        // pressure at a stroke's ends, as a share of its middle
  mostStrokeMm: 70,                   // a longer ridge is laid as several strokes, each one load
  leastStrokeMm: 0.5,
  aimLeastFactor: 0.4, aimLeastL: 8,  // a mark is mixed deeper than the original shows it by this factor on its light at most
  believedLeast: 0.5,                 // a mark keeps the original's contrast with the ground the plan believes is under it, its aim deepened by this factor at most
  crispMm: 1.0,                       // a mark is written only where the original passes from the mark to its lighter side within this width
  leastWrittenDL: 4,                  // and where, written no heavier than the original shows it, it still stands this far (L*) from that side
  leastLengthMm: 4, dabLeastContrast: 18,   // a mark shorter than this is kept only at this contrast (dE) and above the texture salience
  gapErrL: 20,                        // a place the proof left this much too light (L*) is a bare gap
  washShareMost: 0.72,                // the washes take at most this share of the stroke budget
  mixesPerSitting: 36,                // colours mixed in one sitting of marks
  spareShare: 0.04,                   // of the stroke budget, left unspent: the painter may split a stroke at a reload
  edgeWidthMm: [0.45, 1.2],           // an edge is restated by a thin stroke just inside its dark side
  contours: true,                     // the catalogue's drawing (contours, lines, forms) written as long thin strokes, by the rule below
  drawLeastContrast: 10, drawMostSoftMm: 1.0, drawLeastMm: 8,   // a drawn line is this distinct, this crisp and this long in the original
  drawShare: 0.12,                    // and the drawing takes at most this share of the stroke budget
  drawLineL: 3, drawWidthMm: 0.6,     // a line this much darker (L*) than its dark side is a line of its own, laid this wide
  joinGapMm: 3, joinDeg: 25, joinWidth: 1.6, joinDE: 15, joinMostMm: 140,   // marks end to end in one direction are one stroke
  longMm: 25, longWeight: 0.4,        // a long mark is ranked ahead of a short one of the same salience
  groundWeight: 1.2,                  // marks share a mix when their ground is alike as well as their colour
  drawInsideMm: 0.8,                  // a contour takes its colour this far inside its dark side
  edgeDarken: 1,                   // in the dark side's colour, a little deeper (a share of its RGB)
  textureSalience: 0.12,              // marks under this salience are the original's broken texture
  textureShare: 0.1,                 // and take at most this share of the painted strokes
  sessions: [[4.0, 'broad'], [1.6, 'medium'], [0, 'fine']], // largest first; each a sitting, dried before the next
});

/** Paper lights smaller than this (mm2) are left to the washes: the wash planner works on 0.75 mm cells. */
export const RESERVE_SETTINGS = Object.freeze({ studyWhiteLeast: 225, leastMm2: 3, paperWithinL: 1.5 });

const lab = ([r, g, b]) => {
  const f = v => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  const R = f(r), G = f(g), B = f(b), X = (0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047, Y = 0.2126 * R + 0.7152 * G + 0.0722 * B, Z = (0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883;
  const g3 = t => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116), fx = g3(X), fy = g3(Y), fz = g3(Z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
};
const lumOf = ([r, g, b]) => { const f = v => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
const lengthOf = P => { let s = 0; for (let i = 1; i < P.length; i++) s += Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]); return s; };
const r2 = v => +v.toFixed(2);

/**
 * The kit brush for a mark of this width, how many strokes side by side lay it, and their pressure (a round lays
 * width W (0.25 + 0.75 p)). The brush is pressed firmly: a light touch of a larger brush drags nearly dry and leaves
 * hardly any paint, so a width between two brushes is laid by the smaller one in strokes side by side. Only a line
 * thinner than the smallest brush pressed firmly is laid with a light touch.
 */
export function brushFor(widthMm, S = MARK_SETTINGS) {
  const w = Math.max(S.leastWidthMm, widthMm), firm = 0.25 + 0.75 * S.firmPressure;
  const W = [...S.kitMm].reverse().find(k => k * firm <= w) ?? S.kitMm[0];
  const passes = Math.max(1, Math.min(S.mostPasses, Math.ceil((w - 1e-6) / W))), each = w / passes;
  return { brushMm: W, passes, pressure: Math.max(S.firmPressure, Math.min(1, (each / W - 0.25) / 0.75)), eachMm: Math.max(each, W * firm) };
}

/** A path moved sideways by `off` mm (left of travel positive). */
const aside = (P, off) => (off ? P.map((q, i) => { const a = P[Math.max(0, i - 1)], b = P[Math.min(P.length - 1, i + 1)], dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1; return [q[0] + dy / l * off, q[1] - dx / l * off]; }) : P);

/** A polyline cut into pieces no longer than `most` mm. */
function pieces(P, most) {
  const total = lengthOf(P), n = Math.max(1, Math.ceil(total / most));
  if (n === 1) return [P];
  const each = total / n, out = [[P[0]]]; let run = 0;
  for (let i = 1; i < P.length; i++) {
    let a = P[i - 1]; const b = P[i]; let seg = Math.hypot(b[0] - a[0], b[1] - a[1]);
    while (run + seg > each && out.length < n) {
      const t = (each - run) / seg, c = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      out.at(-1).push(c); out.push([c]); a = c; seg = Math.hypot(b[0] - a[0], b[1] - a[1]); run = 0;
    }
    out.at(-1).push(b); run += seg;
  }
  return out.filter(q => q.length >= 2);
}

const isStepEdge = (m, S = MARK_SETTINGS, dlLine = m?.dl_line) => Boolean(m?.dark_side) && (dlLine ?? 0) < S.drawLineL;

const edgeEntry = (id, corrections) => {
  const ed = corrections?.edgeDeficit;
  if (!ed) return null;
  return ed instanceof Map ? ed.get(id) : ed instanceof Set ? (ed.has(id) ? true : null) : ed[id] ?? null;
};

const hasEdgeDeficit = (id, corrections, S) => {
  const d = edgeEntry(id, corrections);
  if (!d) return false;
  if (d === true) return true;
  const want = d.want ?? (d.tLightL != null && d.tDarkL != null ? d.tLightL - d.tDarkL : NaN);
  const got = d.got ?? (d.pLightL != null && d.pDarkL != null ? d.pLightL - d.pDarkL : NaN);
  const share = Number.isFinite(want) && Number.isFinite(got) ? (want > 0 ? got / want : 1) : (d.share ?? 1);
  const darkErr = d.darkErrL ?? (d.pDarkL != null && d.tDarkL != null ? d.pDarkL - d.tDarkL : NaN);
  const deadband = S.markDeadbandL ?? CORRECT_SETTINGS.markDeadbandL;
  return (!Number.isFinite(want) || want > 0) && share < 0.65 && (!Number.isFinite(darkErr) || darkErr >= deadband);
};

/**
 * A mark as the original itself shows it there (`g`, from l4b_auto_measure.py), or null where the original has no
 * such mark to write: its passage to its lighter side is a soft gradation, or the mark is so faint or so thin that a
 * stroke of the brush that would lay it, carrying no more dark than the original's own, would not be seen. A true
 * ridge takes the mark's colour thinned by width; a wash step-edge carries its dark side's colour (`dark_rgb`).
 */
export function asMeasured(m, g, S = MARK_SETTINGS) {
  if (!g || !(g.edge_mm <= S.crispMm)) return null;
  const dlLine = g.dl_line ?? m.dl_line ?? 0;
  if (isStepEdge(m, S, dlLine)) {
    if (g.dl < S.leastWrittenDL) return null;
    const darkRgb = Array.isArray(g.dark_rgb) ? g.dark_rgb : Array.isArray(m.dark_rgb) ? m.dark_rgb : floorL(g.on_rgb, lab(g.on_rgb)[0] + Math.max(0, dlLine));
    const rgb = floorL(darkRgb, lab(darkRgb)[0]);
    return { ...m, rgb, dark_rgb: darkRgb, surround_rgb: g.light_rgb, dl_line: dlLine, shown_dl: +g.dl.toFixed(1) };
  }
  const written = Math.max(S.leastWidthMm, m.width_mm ?? S.drawWidthMm);
  const share = g.fwhm_mm < 90 ? Math.min(1, g.fwhm_mm / written) : 1;
  if (g.dl * share < S.leastWrittenDL) return null;
  const rgb = g.on_rgb.map((v, c) => Math.round(g.light_rgb[c] + (v - g.light_rgb[c]) * share));
  const { dark_side, ...rest } = m;
  return { ...rest, kind: m.kind === 'edge' ? 'ridge' : m.kind, rgb, surround_rgb: g.light_rgb, dl_line: dlLine, shown_dl: +(g.dl * share).toFixed(1) };
}

/** One mark as brush strokes: [{brush, points: [[x, y, pressure], ...]}]. */
/** An edge mark as the stroke that restates it: moved half its width onto the dark side (left of travel is (dy, -dx)), in the dark side's colour. */
export function edgeAsRidge(mark, S = MARK_SETTINGS) {
  const w = Math.max(S.edgeWidthMm[0], Math.min(S.edgeWidthMm[1], mark.width_mm ?? S.edgeWidthMm[0])), sgn = mark.dark_side === 'right' ? -1 : 1, P = mark.path, k = 3;
  const path = P.map((q, i) => {
    const a = P[Math.max(0, i - k)], b = P[Math.min(P.length - 1, i + k)], dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1;
    return [q[0] + sgn * dy / l * w * 0.6, q[1] - sgn * dx / l * w * 0.6];
  });
  const darkRgb = Array.isArray(mark.dark_rgb) ? mark.dark_rgb : mark.rgb;
  const rgb = Array.isArray(darkRgb) ? floorL(darkRgb.map(v => Math.round(v * S.edgeDarken)), lab(darkRgb)[0]) : mark.rgb;
  return { ...mark, kind: 'ridge', width_mm: w, path, ...(Array.isArray(darkRgb) ? { dark_rgb: darkRgb } : {}), rgb };
}

export function strokesOf(mark, sheet, S = MARK_SETTINGS) {
  const { brushMm, pressure, passes, eachMm } = brushFor(mark.width_mm, S), brush = `b${brushMm}`, inSheet = ([x, y]) => [Math.max(0.2, Math.min(sheet.widthMm - 0.2, x)), Math.max(0.2, Math.min(sheet.heightMm - 0.2, y))];
  const offsets = Array.from({ length: passes }, (_, i) => (i - (passes - 1) / 2) * eachMm * 0.85);
  if (mark.kind === 'spot' || !mark.path || mark.path.length < 2 || lengthOf(mark.path) < S.leastStrokeMm) {
    // a touch: the brush set down and drawn its own width at most, along the mark's lean when it has one
    const c = mark.center ?? mark.path[Math.floor(mark.path.length / 2)], len = Math.max(S.leastStrokeMm, Math.min(mark.length_mm ?? 0, 2 * mark.width_mm)) / 2;
    const a = mark.path?.length >= 2 ? Math.atan2(mark.path.at(-1)[1] - mark.path[0][1], mark.path.at(-1)[0] - mark.path[0][0]) : ((c[0] * 7.31 + c[1] * 3.17) * 2.399963) % Math.PI;
    return offsets.map(off => {
      const cx = c[0] - Math.sin(a) * off, cy = c[1] + Math.cos(a) * off, p0 = inSheet([cx - Math.cos(a) * len, cy - Math.sin(a) * len]), p1 = inSheet([cx + Math.cos(a) * len, cy + Math.sin(a) * len]);
      return { brush, points: [[r2(p0[0]), r2(p0[1]), r2(pressure)], [r2(p1[0]), r2(p1[1]), r2(pressure * 0.9)]] };
    });
  }
  // a written stroke: pressed along its length, eased at its ends when it is long enough to have ends
  return offsets.flatMap(off => pieces(aside(mark.path, off).map(inSheet), S.mostStrokeMm).map(P => {
    const long = P.length >= 4 && lengthOf(P) >= 4 * mark.width_mm;
    return { brush, points: P.map((q, i) => [r2(q[0]), r2(q[1]), r2(Math.max(0.05, pressure * (long && (i === 0 || i === P.length - 1) ? S.taper : 1)))]) };
  }));
}

/**
 * The plan edit that adds the mark layer. `listing` is the wash plan's plan-to-edit.json; `budget.maxPaintStrokes` caps
 * wash strokes plus mark strokes. Returns {edit, counts}.
 */
/**
 * The catalogue's drawing (contours of its regions, lines) as edge marks: each takes the original's colour just inside
 * its dark side. `colourAt(x, y)` reads the original in sheet mm. Items that restate a catalogued mark are left to it.
 */
export function drawingMarks(catalogue, colourAt, S = MARK_SETTINGS) {
  const out = [];
  for (const d of catalogue.drawing ?? []) {
    if (d.mark || !d.dark_side || !(d.path?.length >= 2) || (d.contrast_de ?? 0) < S.drawLeastContrast || (d.softness_mm ?? 0) > S.drawMostSoftMm || (d.length_mm ?? 0) < S.drawLeastMm) continue;
    const sgn = d.dark_side === 'right' ? -1 : 1, P = d.path, cols = [], lights = [], ons = [];
    for (let i = 0; i < P.length; i++) {
      const a = P[Math.max(0, i - 1)], b = P[Math.min(P.length - 1, i + 1)], dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1;
      cols.push(colourAt(P[i][0] + sgn * dy / l * S.drawInsideMm, P[i][1] - sgn * dx / l * S.drawInsideMm));
      lights.push(colourAt(P[i][0] - sgn * dy / l * S.drawInsideMm, P[i][1] + sgn * dx / l * S.drawInsideMm));
      // the darkest the original is across the path itself: a line drawn there shows as darker than both its sides
      ons.push([-0.3, 0, 0.3].map(o => colourAt(P[i][0] + o * dy / l, P[i][1] - o * dx / l)).sort((p, q) => lumOf(p) - lumOf(q))[0]);
    }
    const med = list => [0, 1, 2].map(c => list.map(v => v[c]).sort((x, y) => x - y)[list.length >> 1]);
    const side = med(cols), light = med(lights), on = med(ons), rawDl = lab(side)[0] - lab(on)[0], line = rawDl >= S.drawLineL;
    out.push(line ? { id: d.id, kind: 'ridge', polarity: 'dark', path: P, width_mm: S.drawWidthMm, length_mm: d.length_mm, rgb: on, surround_rgb: light, dl_line: +rawDl.toFixed(2), contrast_de: d.contrast_de, salience: d.salience ?? 0, drawing: d.source ?? true }
      : { id: d.id, kind: 'edge', polarity: 'dark', path: P, width_mm: d.softness_mm ?? 0.5, length_mm: d.length_mm, rgb: side, dark_rgb: side, surround_rgb: light, dl_line: Math.min(S.drawLineL - 0.01, +Math.max(0, rawDl).toFixed(2)), contrast_de: d.contrast_de, dark_side: d.dark_side, salience: d.salience ?? 0, drawing: d.source ?? true });
  }
  return out;
}

/** Catalogued marks and enabled drawing contours read in the original before end-to-end joining. */
export function measuredMarks({ catalogue, colourAt = null, measured = null, settings = MARK_SETTINGS } = {}) {
  const S = settings;
  const all = [...(catalogue?.marks ?? []), ...(colourAt && S.contours ? drawingMarks(catalogue, colourAt, S) : [])];
  const at = id => (typeof measured.get === 'function' ? measured.get(id) : measured[id]);
  const crisp = measured ? all.map(m => (m.polarity === 'dark' && Array.isArray(m.rgb) ? asMeasured(m, at(m.id), S) : m)).filter(Boolean) : all;
  return { all, crisp };
}

/** Dark written marks that lie end to end in one direction, alike in width and colour, joined into one long stroke. */
export function joined(marks, S = MARK_SETTINGS) {
  const ok = m => m.polarity === 'dark' && m.kind === 'ridge' && !m.dark_side && m.path?.length >= 2 && Array.isArray(m.rgb);
  const list = marks.filter(ok).map(m => ({ ...m, path: m.path.map(q => [q[0], q[1]]), _lab: lab(m.rgb), _len: m.length_mm ?? lengthOf(m.path) })), rest = marks.filter(m => !ok(m));
  const dirAt = (P, end) => { const n = P.length, a = end ? P[Math.max(0, n - 4)] : P[Math.min(n - 1, 3)], b = end ? P[n - 1] : P[0], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return [(b[0] - a[0]) / l, (b[1] - a[1]) / l]; };   // pointing out of the mark
  const cos = Math.cos(S.joinDeg * Math.PI / 180); let alive = list.sort((a, b) => b._len - a._len), merged = 0;
  for (let i = 0; i < alive.length; i++) {
    const A = alive[i]; if (!A) continue; let again = true;
    while (again && A._len < S.joinMostMm) {
      again = false;
      for (const endA of [true, false]) {
        const pa = endA ? A.path.at(-1) : A.path[0], da = dirAt(A.path, endA); let best = null;
        for (let j = i + 1; j < alive.length; j++) {
          const B = alive[j]; if (!B) continue;
          if (Math.max(A.width_mm, B.width_mm) > S.joinWidth * Math.min(A.width_mm, B.width_mm) || Math.hypot(A._lab[0] - B._lab[0], A._lab[1] - B._lab[1], A._lab[2] - B._lab[2]) > S.joinDE) continue;
          for (const endB of [false, true]) {
            const pb = endB ? B.path.at(-1) : B.path[0], gap = Math.hypot(pb[0] - pa[0], pb[1] - pa[1]); if (gap > S.joinGapMm) continue;
            const db = dirAt(B.path, endB), g = gap > 0.3 ? [(pb[0] - pa[0]) / gap, (pb[1] - pa[1]) / gap] : da;
            if (-(da[0] * db[0] + da[1] * db[1]) < cos || da[0] * g[0] + da[1] * g[1] < cos) continue;   // B goes on the way A was going, and lies ahead of it
            if (!best || gap < best.gap) best = { j, endB, gap };
          }
        }
        if (!best) continue;
        const B = alive[best.j], pb = best.endB ? [...B.path].reverse() : B.path, t = A._len + B._len;
        A.rgb = A.rgb.map((v, c) => Math.round((v * A._len + B.rgb[c] * B._len) / t)); A.surround_rgb = (A.surround_rgb ?? A.rgb).map((v, c) => Math.round((v * A._len + (B.surround_rgb ?? B.rgb)[c] * B._len) / t));
        A.width_mm = (A.width_mm * A._len + B.width_mm * B._len) / t; A._lab = lab(A.rgb); A.salience = Math.max(A.salience ?? 0, B.salience ?? 0); A.contrast_de = Math.max(A.contrast_de ?? 0, B.contrast_de ?? 0);
        A.path = endA ? [...A.path, ...pb] : [...[...pb].reverse(), ...A.path]; A._len = t + best.gap; A.length_mm = A._len; A.joined = (A.joined ?? 1) + (B.joined ?? 1);
        alive[best.j] = null; merged++; again = true; break;
      }
    }
  }
  return { marks: [...alive.filter(Boolean).map(({ _lab, _len, ...m }) => m), ...rest], merged };
}

/** Points every `step` mm along a mark (its path, or its centre). */
const along = (m, step = 0.5) => {
  if (!(m.path?.length >= 2)) return [m.center ?? m.path?.[0] ?? [0, 0]];
  const out = [];
  for (let i = 1; i < m.path.length; i++) { const [ax, ay] = m.path[i - 1], [bx, by] = m.path[i], n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / step)); for (let k = 0; k < n; k++) out.push([ax + (bx - ax) * k / n, ay + (by - ay) * k / n]); }
  out.push(m.path.at(-1)); return out;
};

/**
 * The washes left out when the wash plan alone would take more than its share of the stroke budget, least seen first:
 * wet charges from the subtlest colour shift up, then scattered touches, then glazes from the smallest. Returns
 * {drop: wash numbers, strokes: the wash strokes kept}.
 */
export function washCap(listing, washStrokes, budget, S = MARK_SETTINGS) {
  const most = Math.floor(S.washShareMost * budget.maxPaintStrokes); let strokes = washStrokes; const drop = [];
  if (strokes <= most) return { drop, strokes };
  const what = w => w.about?.what ?? '', dE = w => Number(/charge \d+ \(dE ([\d.]+)/.exec(what(w))?.[1] ?? NaN);
  const order = [
    ...listing.washes.filter(w => Number.isFinite(dE(w))).sort((a, b) => dE(a) - dE(b)),
    ...listing.washes.filter(w => /^touches/.test(what(w))).sort((a, b) => a.about.areaMm2 - b.about.areaMm2),
    ...listing.washes.filter(w => /glaze \d+ of \d+/.test(what(w))).sort((a, b) => a.about.areaMm2 - b.about.areaMm2),
  ];
  for (const w of order) { if (strokes <= most) break; drop.push(w.wash); strokes -= w.about.strokes ?? 0; }
  return { drop, strokes };
}

export function marksEdit({ catalogue, listing, washStrokes: planned, budget, sheet, settings = MARK_SETTINGS, corrections = null, colourAt = null, measured = null, believedAt = null }) {
  const S = settings, cap = washCap(listing, planned, budget, S), washStrokes = cap.strokes, dropped = new Set(cap.drop);
  const room = Math.floor(budget.maxPaintStrokes * (1 - S.spareShare)) - washStrokes;
  const kit = S.kitMm.filter(k => listing.brushesMm.includes(k));
  if (!kit.length) throw Error(`the wash plan's kit (${listing.brushesMm.join(', ')} mm) holds none of the mark brushes`);
  const SS = { ...S, kitMm: kit };
  // every mark is first read in the original at its own place: the soft and the faint are left to the washes, the
  // rest take the original's colour there
  const { all, crisp } = measuredMarks({ catalogue, colourAt, measured, settings: S });
  const made = joined(crisp, S);
  const own = made.marks.filter(m => !isStepEdge(m, S) || (m.path?.length >= 2 && corrections !== null && hasEdgeDeficit(m.id, corrections, S)));
  // forms a proof still lacked join the list, except where a mark already on the list lies (its own aim is deepened instead)
  const cell = ([x, y]) => `${Math.round(x)},${Math.round(y)}`, held = new Set();
  for (const m of own) if (m.polarity === 'dark' && (m.salience ?? 0) >= S.textureSalience) for (const p of along(m)) held.add(cell(p));
  const missing = (corrections?.missing ?? []).filter(m => { if ((m.err_l ?? 0) >= S.gapErrL) return true; const P = along(m); return P.filter(p => held.has(cell(p))).length <= P.length / 2; });   // a bare gap is closed wherever it lies
  const weight = m => (m.salience ?? 0) * (1 - S.longWeight + S.longWeight * Math.min(1, (m.length_mm ?? 0) / S.longMm));
  const rank = m => (m.found_in === 'proof' ? 1 : (m.salience ?? 0) < S.textureSalience ? 2 : 0);
  const usable = [...own, ...missing].filter(m => m.polarity === 'dark' && (m.contrast_de ?? 0) >= S.leastContrast && m.width_mm >= S.thinnestKeptMm && m.width_mm <= S.mostWidthMm && Array.isArray(m.rgb))
    // fewer and longer: a short dab stays only where it is a strong accent (a pupil, a dot of the chain)
    .filter(m => (m.length_mm ?? 0) >= S.leastLengthMm || ((m.contrast_de ?? 0) >= S.dabLeastContrast && (m.salience ?? 0) >= S.textureSalience))
    .sort((a, b) => rank(a) - rank(b) || weight(b) - weight(a));   // the original's marks first, then what a proof lacked, then broken texture
  const sampleMed = (mark, reader) => {
    const P = along(mark, 1.5).map(q => reader(q[0], q[1])).sort((p, q) => lumOf(p) - lumOf(q));
    return P[P.length >> 1];
  };
  const yOf = L => (L > 8 ? ((L + 16) / 116) ** 3 : L / 903.3);
  const taken = []; let spent = 0, texture = 0, drawn = 0;
  for (const m0 of usable) {
    const step = isStepEdge(m0, S) && m0.path?.length >= 2;
    let m = step ? edgeAsRidge(m0, S) : (m0.dark_side ? { ...m0, dark_side: undefined, kind: m0.kind === 'edge' ? 'ridge' : m0.kind } : m0);
    // a written mark dries paler and softer than it is mixed, so one of the original is aimed deeper than it reads, by a
    // share of its own contrast with its ground; a proof then says how much deeper still. An admitted step-edge takes
    // its dark side's colour and samples its ground along the shifted dark-side path, without multiplying by light_rgb contrast.
    if (m0.found_in !== 'proof') {
      const aim = corrections?.markAim?.get(m0.id) ?? 1;
      if (step) {
        const darkRgb = m0.dark_rgb ?? m0.rgb, minPreL = lab(darkRgb)[0];
        const preRgb = floorL(m.rgb, minPreL);
        const b = believedAt ? sampleMed(m, believedAt) : null;
        const ground = b ?? m0.ground_rgb ?? (colourAt ? sampleMed(m, colourAt) : darkRgb);
        const ed = edgeEntry(m0.id, corrections);
        const hasTDark = ed && typeof ed === 'object' && Number.isFinite(ed.tDarkL);
        const effAim = hasTDark ? Math.max(aim, Math.min(1, yOf(ed.tDarkL) / Math.max(1e-3, lumOf(preRgb)))) : aim;
        const minAimL = hasTDark ? Math.max(S.aimLeastL, Math.min(minPreL, ed.tDarkL)) : S.aimLeastL;
        m = { ...m, ground_rgb: ground, rgb: floorL(deeper(preRgb, effAim, S.aimLeastFactor), minAimL) };
      } else {
        let believed = 1; const ys = lumOf(m.surround_rgb ?? m.rgb);
        const b = believedAt ? sampleMed(m0, believedAt) : null;
        if (b && lumOf(b) < ys) believed = Math.max(S.believedLeast, lumOf(b) / Math.max(1e-3, ys));
        m = { ...m, ground_rgb: m.ground_rgb ?? m.surround_rgb ?? b ?? m.rgb, rgb: floorL(deeper(m.rgb, believed * aim, S.aimLeastFactor), S.aimLeastL) };
      }
    }
    const strokes = strokesOf(m, sheet, SS);
    if (spent + strokes.length > room) break;
    if (m0.drawing) { if (drawn + strokes.length > S.drawShare * budget.maxPaintStrokes) continue; drawn += strokes.length; }
    if (rank(m0) === 2) { if (texture + strokes.length > S.textureShare * (washStrokes + spent + strokes.length)) continue; texture += strokes.length; }
    spent += strokes.length; taken.push({ m, strokes, mLab: lab(m.rgb), sLab: lab(m.ground_rgb ?? m.surround_rgb ?? m.rgb) });
  }
  // passages: by sitting (largest marks first), then marks of like colour on like ground share one mix
  // each sitting mixes at most S.mixesPerSitting colours: its marks are gathered round that many colours (k-means in
  // 6D mark + ground Lab), since every passage is a mix of its own and a pause of the hand
  const sittingOf = w => S.sessions.findIndex(([least]) => w >= least), groups = new Map();
  for (let sitting = 0; sitting < S.sessions.length; sitting++) {
    const mine = taken.filter(t => sittingOf(t.m.width_mm) === sitting); if (!mine.length) continue;
    for (const t of mine) t.v = [t.mLab[0], t.mLab[1], t.mLab[2], S.groundWeight * t.sLab[0], 0.5 * S.groundWeight * t.sLab[1], 0.5 * S.groundWeight * t.sLab[2]];
    const byL = [...mine].sort((p, q) => p.mLab[0] - q.mLab[0] || p.v[3] - q.v[3] || p.v[4] - q.v[4] || p.v[5] - q.v[5]);
    const seenV = new Set(), distinct = [];
    for (const t of byL) { const key = t.v.map(x => x.toFixed(4)).join(','); if (!seenV.has(key)) { seenV.add(key); distinct.push(t.v); } }
    const k = Math.min(S.mixesPerSitting, distinct.length);
    let centres = Array.from({ length: k }, (_, i) => [...distinct[Math.floor((i + 0.5) * distinct.length / k)]]);
    const nearest = c => {
      let best = 0, bd = Infinity;
      centres.forEach((q, i) => {
        let d = 0; for (let j = 0; j < 6; j++) d += (c[j] - q[j]) ** 2;
        if (d < bd) { bd = d; best = i; }
      });
      return best;
    };
    for (let round = 0; round < 12; round++) {
      const sums = centres.map(() => [0, 0, 0, 0, 0, 0, 0]);
      for (const t of mine) { const i = nearest(t.v), w = t.strokes.length; for (let c = 0; c < 6; c++) sums[i][c] += t.v[c] * w; sums[i][6] += w; }
      centres = centres.map((c, i) => (sums[i][6] ? sums[i].slice(0, 6).map(v => v / sums[i][6]) : c));
    }
    for (const t of mine) { const key = `${sitting},${nearest(t.v)}`; if (!groups.has(key)) groups.set(key, []); groups.get(key).push(t); }
  }
  const passages = [...groups.entries()].map(([key, list]) => {
    const sitting = Number(key.split(',')[0]), n = list.reduce((a, t) => a + t.strokes.length, 0);
    const colour = [0, 1, 2].map(c => Math.round(list.reduce((a, t) => a + t.m.rgb[c] * t.strokes.length, 0) / n));
    const L = lab(colour)[0], widest = Math.max(...list.flatMap(t => t.strokes.map(s => Number(s.brush.slice(1)))));
    return { sitting, L, n, own: { id: '', kind: 'strokes', stage: L < 38 ? 5 : 4, what: `${S.sessions[sitting][1]} marks on the original's ridges, edges and spots`, colour, brushMm: widest, strokes: list.flatMap(t => t.strokes) } };
  }).sort((a, b) => a.sitting - b.sitting || b.L - a.L);
  passages.forEach((p, i) => { p.own.id = `mk${i + 1}`; });
  const edit = { format: 'plan-edit 1', of: listing.of, patch: [...(cap.drop.length ? [{ drop: cap.drop }] : []), ...(corrections?.washes ?? []).filter(c => !dropped.has(c.wash)).map(({ errL, moved, ...c }) => c), ...passages.map(p => ({ own: p.own, session: `marks-${S.sessions[p.sitting][1]}` }))] };
  const byBrush = {}; for (const t of taken) for (const s of t.strokes) byBrush[s.brush] = (byBrush[s.brush] ?? 0) + 1;
  const counts = { washStrokesPlanned: planned, washesLeftOut: cap.drop.length, washStrokes, markStrokesWritten: spent, scatteredStrokes: 0, textureStrokes: texture, textureShare: +(texture / Math.max(1, washStrokes + spent)).toFixed(3), plannedPaintStrokes: washStrokes + spent, budget: budget.maxPaintStrokes, room,
    marksUsable: usable.length, marksTaken: taken.length, byKind: Object.fromEntries(['ridge', 'spot', 'edge', 'drawing', 'missing'].map(k => [k, taken.filter(t => (t.m.found_in === 'proof' ? 'missing' : t.m.drawing ? 'drawing' : t.m.dark_side ? 'edge' : t.m.kind) === k).length])), drawingStrokes: drawn, marksJoined: made.merged, longestMm: Math.round(Math.max(0, ...taken.map(t => t.m.length_mm ?? 0))), missingFound: corrections?.missing?.length ?? 0, missingKept: missing.length, marksRead: all.length, marksCrisp: crisp.length, passages: passages.length, byBrush,
    leastSalienceTaken: taken.length ? taken.at(-1).m.salience : null, cataloguedMarks: catalogue.marks?.length ?? 0 };
  return { edit, counts, dropped: cap.drop };
}
