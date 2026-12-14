import { components } from '../config/raster.js';
import { dilate } from './study-shapes.mjs';

/** A wash nests on a neighbour at least this much lighter (L*) whose hue is this near (chromaticity over lightness, as a shadow keeps its hue). */
const NEST_LIGHTER = 4, NEST_HUE = 14;
/** ... when their shared border is at least this share of the darker shape's outline. */
const NEST_BORDER = 0.05;
/** Chromaticity over lightness: a shadow on a thing keeps it, darker and greyer in proportion. */
const tint = ([L, a, b]) => { const l = Math.max(20, L); return [60 * a / l, 60 * b / l]; };

/**
 * For each shape, the lighter shape of like hue it is laid over (its wash carried on under this one), or -1.
 *
 */
export function nestParents(shapes) {
  return shapes.map((s, i) => {
    if (s.paper) return -1;
    let best = -1, bv = 0; const ts = tint(s.lab);
    for (const [o, c] of s.border) {
      const t = shapes[o]; if (t.paper || t.paleSky || t.lab[0] < s.lab[0] + NEST_LIGHTER || c < NEST_BORDER * s.rim) continue;
      const tt = tint(t.lab), near = Math.hypot(ts[0] - tt[0], ts[1] - tt[1]) <= NEST_HUE || (s.chroma < 6 && t.chroma < 6);
      if (near && c > bv) { bv = c; best = o; }
    }
    return best === i ? -1 : best;
  });
}

// Build one mask over the family and its descendants. Keep the constituent
// cells for the underwash, the fitted outline and the brush compiler.
export function outlineOf(list, under, cellsOf, pw, ph) {
  const m = new Uint8Array(pw*ph), cells = [];
  let x0 = pw, y0 = ph, x1 = -1, y1 = -1;
  for (const i of list) for (const shape of under(i)) for (const q of cellsOf(shape)) {
    if (m[q]) continue;
    m[q] = 1;
    cells.push(q);
    const x = q % pw, y = Math.floor(q/pw);
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  return {m, cells, x0, y0, x1, y1};
}

export function under(root, children) {
  const out = [root];
  for (let i = 0; i < out.length; i++) out.push(...children(out[i]));
  return out;
}

const GLAZE_STEPS = [1, 0.8, 0.62, 0.45, 0.3, 0.2];
const GLAZE_STEPS_DARK = [1, 1, 0.9, 0.8, 0.7, 0.6];

// Value quantiles for successive dry coats from the 0.5.2 scheduler.
export function glazeCut(sorted,round,dark) {
  if (!round) return Infinity;
  const share = (dark ? GLAZE_STEPS_DARK : GLAZE_STEPS)[round];
  return sorted[Math.min(sorted.length-1,Math.floor(share*sorted.length))];
}

// Joined clusters from the study reader. Dilation establishes which pieces
// share a sitting. The intervening cells do not enter the commanded mask.
export function nearbyGroups(byCluster, shapes, pw, ph, reach) {
  const groupOf = new Map();
  for (const list of byCluster.values()) {
    if (list.length < 2) continue;
    const m = new Uint8Array(pw*ph);
    for (const i of list) for (const q of shapes[i].cells) m[q] = 1;
    const c = components(dilate(m, pw, ph, reach), pw, ph, 4), by = new Map();
    for (const i of list) {
      const id = c.labels[shapes[i].cells[0]];
      if (!by.has(id)) by.set(id, []);
      by.get(id).push(i);
    }
    for (const g of by.values()) if (g.length > 1) for (const i of g) groupOf.set(i, g);
  }
  return groupOf;
}
