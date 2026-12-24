// A look at a box of the sheet (--lookbox x0,y0,x1,y1 in mm) shows the box alone, so only what can reach it is laid:
// strokes that pass within REACH_MM of it. Everything a stroke is charged by is reckoned from its whole passage, as on
// the whole sheet; the paper is read where paint was laid.

/** How far past the box strokes are still laid, mm: water and paint creep in from there. */
export const REACH_MM = 15;

/** {near(points), cells(list)} for a box on a sheet of `cellMm` a cell, or null for the whole sheet. */
export function lookBox(value, { cellMm, w, reachMm = REACH_MM }) {
  if (value === 'sheet') return null;
  const box = String(value).split(',').map(Number);
  if (box.length !== 4 || !box.every(Number.isFinite) || !(box[2] > box[0] && box[3] > box[1])) throw new Error(`--lookbox: sheet, or a box in millimetres, x0,y0,x1,y1 (got "${value}")`);
  const x0 = (box[0] - reachMm) / cellMm, y0 = (box[1] - reachMm) / cellMm, x1 = (box[2] + reachMm) / cellMm, y1 = (box[3] + reachMm) / cellMm;
  const kept = new WeakMap();
  return {
    /** Whether a stroke along these points comes within reach. A point is its centre and its radius r, in cells. */
    near(points) {
      for (let k = 0; k < points.length; k++) {
        const a = points[k], b = points[k + 1] ?? a, r = Math.max(a.r ?? 1, b.r ?? 1);
        if (Math.max(a.x, b.x) + r >= x0 && Math.min(a.x, b.x) - r <= x1 && Math.max(a.y, b.y) + r >= y0 && Math.min(a.y, b.y) - r <= y1) return true;
      }
      return false;
    },
    /** The cells of a list within reach; the list itself when none is. */
    cells(list) {
      let near = kept.get(list);
      if (!near) {
        near = Array.prototype.filter.call(list, i => { const x = i % w, y = (i - x) / w; return x >= x0 && x <= x1 && y >= y0 && y <= y1; });
        if (!near.length || near.length === list.length) near = list;
        kept.set(list, near);
      }
      return near;
    },
  };
}
