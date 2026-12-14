// Named forms for the wash planner: a reviewed SAM id map of the source (src/painter/study-intake.mjs: receipt.json and
// named-sam.png) registered to the plan's grid, so the planner knows for each plan cell which named form it lies in and
// that form's kind. The map is geometry and names only; no colour of the subject is read here.

/** The kinds a form may have (the label file's `kind`); anything else, or none, is 'other'. */
export const FORM_KINDS = Object.freeze(['face', 'eye', 'fur', 'sky', 'cloud', 'animal', 'figure', 'clothing', 'foliage', 'ground', 'water', 'hair', 'shadow', 'building', 'wall', 'roof', 'bridge', 'arch', 'tower', 'window', 'path', 'boat', 'other']);

/** Resample categorical geometry by area overlap, keeping every observed ID.
 * A subcell form can own a cell it overlaps even when it misses the centre.
 * Refuse a grid that cannot represent all IDs instead of silently losing one. */
export function formGrid(mask, width, height) {
  const out = new Uint8Array(width * height), candidates = new Map();
  const dx = mask.width / width, dy = mask.height / height;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const areas = new Map(), q = y * width + x;
    for (let sy = Math.floor(y * dy); sy < Math.ceil((y + 1) * dy); sy++) {
      for (let sx = Math.floor(x * dx); sx < Math.ceil((x + 1) * dx); sx++) {
        const id = mask.ids[Math.min(mask.height - 1, sy) * mask.width + Math.min(mask.width - 1, sx)];
        const area = Math.max(0, Math.min(sx + 1, (x + 1) * dx) - Math.max(sx, x * dx))
          * Math.max(0, Math.min(sy + 1, (y + 1) * dy) - Math.max(sy, y * dy));
        if (area > 0) areas.set(id, (areas.get(id) ?? 0) + area);
      }
    }
    const ranked = [...areas].sort((a,b) => b[1] - a[1] || a[0] - b[0]);
    out[q] = ranked[0]?.[0] ?? 0;
    for (const [id, area] of ranked) if (id) {
      if (!candidates.has(id)) candidates.set(id, []);
      candidates.get(id).push({ q, area });
    }
  }
  const anchors = new Map();
  for (const list of candidates.values()) list.sort((a,b) => b.area - a.area || a.q - b.q);
  const place = (id, seen) => {
    for (const { q } of candidates.get(id)) {
      if (seen.has(q)) continue;
      seen.add(q);
      if (!anchors.has(q) || place(anchors.get(q), seen)) { anchors.set(q, id); return true; }
    }
    return false;
  };
  for (const [id] of [...candidates].sort((a,b) => a[1].length - b[1].length || a[0] - b[0])) {
    if (!place(id, new Set())) throw Error(`named form ${id} cannot be represented by area overlap on ${width} x ${height}; increase planning resolution`);
  }
  for (const [q, id] of anchors) out[q] = id;
  return out;
}

/**
 * The named forms on the plan's grid: {ids (Uint8Array, 0 = no named form), forms: [{id, name, kind, cells}], kindAt(q)}.
 * `mask`: {width, height, ids, names, kinds} as loadThingMasks returns it. Null without a mask.
 */
export function namedForms(mask, pw, ph) {
  if (!mask) return null;
  if (!(mask.width > 0 && mask.height > 0) || mask.ids?.length !== mask.width * mask.height) throw Error('named forms: the mask needs width x height ids');
  const ids = formGrid(mask, pw, ph), count = new Int32Array(256);
  for (const id of ids) count[id]++;
  const kindOf = id => { const k = mask.kinds?.[id - 1]; return FORM_KINDS.includes(k) ? k : 'other'; };
  const forms = mask.names.map((name, i) => ({ id: i + 1, name, kind: kindOf(i + 1), cells: count[i + 1] }));
  const kinds = [null, ...forms.map(f => f.kind)];
  return { ids, forms, kindAt: q => kinds[ids[q]] ?? null };
}

/** The named forms a list of plan cells lies in, largest share first: [{id, name, kind, share}] (cells in no form are not listed). */
export function formCoverage(cells, named) {
  const counts = new Map();
  for (const q of cells) { const id = named.ids[q]; if (id) counts.set(id, (counts.get(id) ?? 0) + 1); }
  return [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(([id, c]) => ({ id, name: named.forms[id - 1].name, kind: named.forms[id - 1].kind, share: +(c / cells.length).toFixed(4) }));
}
