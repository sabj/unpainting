// The base wash of a soft named form (named-forms.mjs): a face, fur, an animal, hair, a figure, clothing, a sky or water
// is begun with ONE pale wet wash over the whole form, at the form's light value, its lights left as paper; the darker
// shapes of the study go over it. Geometry and the study's own shape colours only.

import { RIGGER_FOOTPRINT_MM2 } from '../washes/touch-layer.mjs';

/** The kinds of form begun with one base wash. */
const SOFT_KINDS = Object.freeze(['face', 'fur', 'animal', 'hair', 'figure', 'clothing', 'sky', 'water']);

/**
 * The base washes: {bases: [{id, name, kind, cells, light}], baseOf: Int32Array (shape -> index in bases, or -1)}.
 * `cells`: the form's plan cells that are painted (not a light left as paper); `light`: the study shape whose colour the
 * wash takes. A shape belongs to a base when more than half of its cells lie in that form's cells.
 * @param named namedForms() of the plan grid, or null (no bases)
 * @param label plan cell -> shape; shapes: [{cells, lab, paper}]; paperMask: 1 where paper is kept
 * @param on the soft kinds get a base wash; per(formId): that form's own say (1 a base wash whatever its kind, 0 none), or null
 */
export function formBases(named, label, shapes, paperMask, cellMm2, { on = true, per = null, minBrushMm = 5 } = {}) {
  const baseOf = new Int32Array(shapes.length).fill(-1), bases = [];
  if (!named) return { bases, baseOf };
  const baseLeastMm2 = 4 * minBrushMm * minBrushMm;
  const byForm = new Map(), wants = named.forms.map(f => { const own = per?.(f.id); return own != null ? own > 0 : on && SOFT_KINDS.includes(f.kind); });
  for (let q = 0; q < label.length; q++) { const id = named.ids[q]; if (!id || paperMask[q] || shapes[label[q]].paper || !wants[id - 1]) continue; if (!byForm.has(id)) byForm.set(id, []); byForm.get(id).push(q); }
  const inBase = shapes.map(() => new Map());
  for (const [id, cells] of [...byForm].sort((a, b) => a[0] - b[0])) {
    if (cells.length * cellMm2 < baseLeastMm2) continue;
    const count = new Map(); for (const q of cells) count.set(label[q], (count.get(label[q]) ?? 0) + 1);
    // Group painted cells by colour cluster (when present) so a form's light value is not lost when a highlight or
    // feature splits one colour across multiple connected pieces (dropping each piece just below LIGHT_SHARE).
    const byCluster = new Map();
    for (const [s, c] of count) {
      const key = shapes[s].cluster != null ? shapes[s].cluster : `s${s}`;
      const g = byCluster.get(key) ?? { cells: 0, bestS: s, bestC: -1 };
      g.cells += c;
      if (c > g.bestC) { g.bestC = c; g.bestS = s; }
      byCluster.set(key, g);
    }
    const held = [...byCluster.values()].filter(g => g.cells * cellMm2 >= RIGGER_FOOTPRINT_MM2).sort((a, b) => shapes[b.bestS].lab[0] - shapes[a.bestS].lab[0]);
    let light = [...count].sort((a, b) => b[1] - a[1])[0][0];
    if (held.length) {
      const heldTotal = held.reduce((s, g) => s + g.cells, 0), target = 0.20 * heldTotal;
      let acc = 0;
      light = held[held.length - 1].bestS;
      for (const g of held) { acc += g.cells; if (acc >= target) { light = g.bestS; break; } }
    }
    for (const [s, c] of count) inBase[s].set(bases.length, c);
    bases.push({ id, name: named.forms[id - 1].name, kind: named.forms[id - 1].kind, cells, light });
  }
  shapes.forEach((s, i) => { let best = -1, bv = 0; for (const [b, c] of inBase[i]) if (c > bv) { bv = c; best = b; } if (best >= 0 && bv > 0.5 * s.cells.length) baseOf[i] = best; });
  return { bases, baseOf };
}
