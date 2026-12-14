// Native detail looks: rank connected clusters by narrow-mark length or count per mm², using the stronger signal.
// Length is normalized to a 3 mm mark. Only geometry is read; resolve each stroke's brush before counting its marks.
import { regionBox } from './look-cost.mjs';

const FINE_MM = 3, PAD_MM = 6, MAX_DETAIL_SHARE = 0.25;
const point = q => Array.isArray(q) && Number.isFinite(q[0]) && Number.isFinite(q[1]);
const pathsOf = p => [...(p.regions ?? []), ...(p.region ? [p.region] : []), ...(p.paths ?? [])];
const lengthOf = pts => pts.slice(1).reduce((n, q, i) => n + Math.hypot(q[0] - pts[i][0], q[1] - pts[i][1]), 0);
const hit = (a, b) => a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];
const union = (a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
const area = b => Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
const overlapArea = (a, b) => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/** Trim an oversized merged cluster (> 25% of sheet area) to its highest-density local focal window <= 25% sheet area. */
function capCluster(c, sheet) {
  const sheetArea = sheet.widthMm * sheet.heightMm;
  const maxArea = MAX_DETAIL_SHARE * sheetArea;
  const cArea = area(c.box);
  const rounded = sheetArea > 0 ? regionBox(c.box, { sheet }).box : c.box;
  if (!(sheetArea > 0) || (cArea <= maxArea + 1e-6 && area(rounded) <= maxArea + 1e-6)) {
    return { box: rounded, weight: Math.max(c.length / FINE_MM, c.count) };
  }
  const scale = Math.min(1, Math.sqrt(maxArea / cArea));
  const winW = Math.min(sheet.widthMm, (c.box[2] - c.box[0]) * scale);
  const winH = Math.min(sheet.heightMm, (c.box[3] - c.box[1]) * scale);
  const spanX = Math.max(0, (c.box[2] - c.box[0]) - winW), spanY = Math.max(0, (c.box[3] - c.box[1]) - winH);
  const origins = [];
  for (let gx = 0; gx <= 4; gx++) for (let gy = 0; gy <= 4; gy++) origins.push([c.box[0] + (gx / 4) * spanX, c.box[1] + (gy / 4) * spanY]);
  let sumW = 0, sumX = 0, sumY = 0;
  for (const it of c.items) {
    const cx = (it.box[0] + it.box[2]) / 2, cy = (it.box[1] + it.box[3]) / 2;
    sumW += it.weight; sumX += cx * it.weight; sumY += cy * it.weight;
  }
  if (sumW > 0) origins.push([clamp(sumX / sumW - winW / 2, c.box[0], c.box[2] - winW), clamp(sumY / sumW - winH / 2, c.box[1], c.box[3] - winH)]);
  const top = c.items.length <= 32 ? c.items : [...c.items].sort((a, b) => b.weight - a.weight).slice(0, 32);
  for (const it of top) {
    const cx = (it.box[0] + it.box[2]) / 2, cy = (it.box[1] + it.box[3]) / 2;
    origins.push([clamp(cx - winW / 2, c.box[0], c.box[2] - winW), clamp(cy - winH / 2, c.box[1], c.box[3] - winH)]);
  }
  let bestBox = null, bestScore = -1;
  for (const [x0, y0] of origins) {
    const win = [x0, y0, x0 + winW, y0 + winH];
    let score = 0;
    for (const it of c.items) {
      const a = area(it.box);
      if (a > 0) score += it.weight * (overlapArea(win, it.box) / a);
    }
    if (score > bestScore + 1e-9 || (Math.abs(score - bestScore) <= 1e-9 && bestBox && (win[0] < bestBox[0] || (win[0] === bestBox[0] && win[1] < bestBox[1])))) {
      bestScore = score; bestBox = win;
    }
  }
  const raw = bestBox ?? [c.box[0], c.box[1], c.box[0] + winW, c.box[1] + winH];
  // Snap inward to 0.1 mm so regionBox() rounding never nudges area above 25% of sheetArea.
  const inward = [Math.ceil(raw[0] * 10) / 10, Math.ceil(raw[1] * 10) / 10, Math.floor(raw[2] * 10) / 10, Math.floor(raw[3] * 10) / 10];
  const box = inward[2] > inward[0] && inward[3] > inward[1] ? inward : raw;
  return { box, weight: bestScore > 0 ? bestScore : Math.max(c.length / FINE_MM, c.count) };
}

/** Padded, clipped boxes [x0,y0,x1,y1] in mm (each <= 25% sheet area), highest narrow-mark density first. All candidates remain available for pricing. */
export function detailBoxes(script, sheet) {
  const kit = script?.brushes ?? {}, clusters = [];
  const add = (pts, length, count) => {
    pts = pts.filter(point);
    if (!pts.length) return;
    const xs = pts.map(q => q[0]), ys = pts.map(q => q[1]);
    const box = [Math.max(0, Math.min(...xs) - PAD_MM), Math.max(0, Math.min(...ys) - PAD_MM),
      Math.min(sheet.widthMm, Math.max(...xs) + PAD_MM), Math.min(sheet.heightMm, Math.max(...ys) + PAD_MM)];
    if (box[2] <= box[0] || box[3] <= box[1]) return;
    const weight = Math.max(length / FINE_MM, count);
    const c = { box, length, count, items: [{ box, weight }] };
    // Restart after every union: a bridge may join clusters that did not touch the original box.
    for (let i = 0; i < clusters.length;) {
      const other = clusters[i];
      if (!hit(c.box, other.box)) { i++; continue; }
      c.box = union(c.box, other.box); c.length += other.length; c.count += other.count;
      c.items.push(...other.items);
      clusters.splice(i, 1); i = 0;
    }
    clusters.push(c);
  };
  const fine = name => kit[name]?.widthMm > 0 && kit[name].widthMm <= FINE_MM;
  for (const p of script?.passages ?? []) {
    if (p.kind === 'erase') continue;
    if (p.strokes?.length) {
      for (const s of p.strokes) {
        if (!fine(s.brush ?? p.brush)) continue;
        let pts = (s.points ?? []).filter(point);
        const length = Math.max(0, s.lengthMm ?? p.handling?.lengthMm ?? 0);
        if (!pts.length && point(s.from ?? s.at)) {
          const anchor = s.from ?? s.at, direction = s.direction ?? p.handling?.direction;
          const a = (Number.isFinite(direction) ? direction : 0) * Math.PI / 180;
          const dx = Math.cos(a) * length, dy = Math.sin(a) * length, t = s.from ? 0 : 0.5;
          pts = [[anchor[0] - t * dx, anchor[1] - t * dy], [anchor[0] + (1 - t) * dx, anchor[1] + (1 - t) * dy]];
        }
        add(pts.length ? pts : pathsOf(p).flat(), pts.length ? lengthOf(pts) : length, 1);
      }
    } else if (fine(p.brush) && p.paths?.length) {
      // Passage grouping is editorial: cluster each path spatially before adding its length and count.
      for (const pts of p.paths) add(pts, lengthOf(pts), 1);
    } else if (fine(p.brush)) {
      const paths = pathsOf(p), count = Math.max(1, p.count ?? 1);
      const length = count * Math.max(0, p.handling?.lengthMm ?? 0);
      add(paths.flat(), length, count);
    }
  }
  const capped = clusters.map(c => ({ c, ...capCluster(c, sheet) }));
  const density = q => q.weight / area(q.box);
  return capped.sort((a, b) => density(b) - density(a) || b.c.count / area(b.box) - a.c.count / area(a.box) || a.box[0] - b.box[0] || a.box[1] - b.box[1])
    .map(q => regionBox(q.box, { sheet }).box);
}
