import { dilate } from './study-shapes.mjs';
import { components } from '../config/raster.js';
import { studyInventory } from './study-inventory.mjs';
import { labOf } from '../../palette/colour.mjs';
import { paperLightTest, paperChromaDistance, lightTolerance } from '../config/paper-colour.mjs';

export const PAPER_L = 91, PAPER_CHROMA = 7;

// Study colours remain in their authored observation coordinates. The
// physical-paper tolerance cannot turn an authored midtone into ground on a
// dark substrate; the existing study-light floor still applies.
function studyPaperTest(paperRGB, valueRef) {
  const onPaper = paperLightTest(paperRGB);
  const [pL, pa, pb] = labOf(paperRGB, 0, [255, 255, 255]);
  return (rgb, q) => {
    if (!onPaper(rgb, q)) return false;
    const [L] = labOf(rgb, q, valueRef);
    if (L < PAPER_L) return false;
    // Reject visibly chromatic pale washes (e.g. pale cerulean/grey-blue sky tint)
    // that sit off the neutral-white -> sheet chroma segment below paper lightness.
    const [dL, a, b] = labOf(rgb, q, [255, 255, 255]);
    const { dChrom, t, dot } = paperChromaDistance(a, b, pa, pb);
    if (dL < pL - 1.5 && (dChrom > 3.2 || (t === 0 && dot < -1 && dChrom > 2.2))) return false;
    return true;
  };
}
// The whites of the block-in that are not lights. A block-in study leaves its lightest masses white, and the planner
// keeps a white shape as bare paper. But a block-in often whitens a pale mass the picture tints (a pale sky, a cream
// sail, a hull in shadow: white in the block-in, pale blue and cream in every richer study). Such a white is read from
// the middle study instead, so its pale colours are shapes like any other and are washed. A white the richer studies
// keep white (the margin, a cloud, a catchlight) stays paper. Studies only; no subject pixels.

/**
 * The white shapes of the block-in to wash over: those of `lights` in which EVERY richer study tints at least `share` of
 * the cells (a cell is tinted when it is darker than `paperL` or more chromatic than `paperC`).
 * @param shapes [{cells}]
 * @param lights the block-in's white shapes kept as paper (indices into shapes)
 * @param richer one reader for each richer study: plan cell -> [L, a, b]
 * @param share the share of a white's cells every richer study must tint (a setting of the reading; above 1: none is washed)
 */
export function tintedWhites({ shapes, lights, richer, share, paperL, paperC, paperAt = null }) {
  if (!richer.length || !(share <= 1)) return [];
  return lights.filter(i => {
    const cells = shapes[i].cells; if (!cells.length) return false;
    for (const [index, labAt] of richer.entries()) {
      let tinted = 0; for (const q of cells) { const [l, a, b] = labAt(q); if (paperAt ? !paperAt[index](q) : l < paperL || Math.hypot(a, b) > paperC) tinted++; }
      if (tinted < share * cells.length) return false;
    }
    return true;
  });
}

/** A copy of the block-in grid (sRGB, 3 a cell) with the cells of the shapes `take` read from the grid `from`. */
export function readFrom(grid, from, shapes, take) {
  const out = Uint8ClampedArray.from(grid);
  for (const i of take) for (const q of shapes[i].cells) for (let c = 0; c < 3; c++) out[q * 3 + c] = from[q * 3 + c];
  return out;
}

/** Read paper as connected regions on the physical sheet, in every registered
 * study. Enclosed fine lights need no opening counterpart: the opening can
 * omit detail. A light connected to the sheet edge needs region agreement,
 * never individual white samples punched through a continuous wash. */
export function stackWhites({ opening, richer, pw, ph, valueRef, paperRGB = valueRef, openingLabels = null, share, smallLightCells }) {
  const pn = pw * ph, isPaper = studyPaperTest(paperRGB, valueRef);
  const maskOf = grid => Uint8Array.from({ length: pn }, (_, q) => Number(isPaper(grid, q)));
  const openingPaper = maskOf(opening);
  const masks = richer.map(maskOf);
  if (openingLabels) {
    const totals = new Map(), lights = new Map();
    for (let q = 0; q < pn; q++) {
      const id = openingLabels[q];
      totals.set(id, (totals.get(id) ?? 0) + 1);
      if (openingPaper[q]) lights.set(id, (lights.get(id) ?? 0) + 1);
    }
    // Preserve a connected exact-white opening plateau inside a mixed coarse
    // label when every richer study tints 100% of it, so coarse grid resolution
    // cannot erase an explicit white plateau before tintedWhites reads it.
    const exactTinted = new Uint8Array(pn);
    if (richer.length) {
      const exactWhite = Uint8Array.from({ length: pn }, (_, q) =>
        Number(openingPaper[q] && opening[3*q] === 255 && opening[3*q+1] === 255 && opening[3*q+2] === 255));
      if (exactWhite.some(Boolean)) {
        const ew = components(exactWhite, pw, ph, 4);
        const allTinted = new Uint8Array(ew.count + 1).fill(1);
        for (let q = 0; q < pn; q++) {
          const cid = ew.labels[q];
          if (cid && allTinted[cid] && masks.some(m => m[q])) allTinted[cid] = 0;
        }
        for (let q = 0; q < pn; q++) if (ew.labels[q] && allTinted[ew.labels[q]]) exactTinted[q] = 1;
      }
    }
    // A pale tail of a graded plane remains part of that wash. Judge the
    // measured region before making a binary paper boundary inside it.
    for (let q = 0; q < pn; q++) if (!exactTinted[q] && (lights.get(openingLabels[q]) ?? 0) < Math.min(1, share) * totals.get(openingLabels[q])) openingPaper[q] = 0;
  }
  const paperMask = openingPaper.slice();
  const { labels, count } = components(openingPaper, pw, ph, 4);
  const shapes = Array.from({ length: count }, () => ({ cells: [] }));
  for (let q = 0; q < pn; q++) if (labels[q]) shapes[labels[q] - 1].cells.push(q);
  const take = tintedWhites({
    shapes, lights: shapes.map((_, i) => i), richer: richer.map(g => q => labOf(g, q, valueRef)),
    share, paperAt: masks.map(m => q => m[q]),
  });
  const middle = richer[Math.floor((richer.length - 1) / 2)];
  const grid = take.length ? readFrom(opening, middle, shapes, take) : opening.slice();
  const reread = new Uint8Array(pn);
  for (const i of take) for (const q of shapes[i].cells) {
    reread[q] = 1;
    paperMask[q] = masks.at(-1)?.[q] ?? 0;
  }
  if (richer.length) {
    const fine = masks.at(-1), c = components(fine, pw, ph, 4);
    const size = new Uint32Array(c.count + 1), border = new Uint8Array(c.count + 1);
    const agreement = [openingPaper, ...masks.slice(0, -1)].map(() => new Uint32Array(c.count + 1));
    const earlier = [openingPaper, ...masks.slice(0, -1)];
    for (let q = 0; q < pn; q++) if (c.labels[q]) {
      const id = c.labels[q]; size[id]++;
      if (q < pw || q >= pn-pw || q%pw === 0 || q%pw === pw-1) border[id] = 1;
      for (let i = 0; i < earlier.length; i++) if (earlier[i][q]) agreement[i][id]++;
    }
    for (let q = 0; q < pn; q++) {
      const id = c.labels[q];
      // A border-touching large fine paper plane must agree with the opening study
      // (agreement[0]), not let a single bleached intermediate study veto a sky tint.
      if (id && (size[id] <= smallLightCells || !border[id] || agreement[0][id] > (1-share) * size[id] + 1e-9)) {
        paperMask[q] = 1;
        reread[q] = 0;
      }
    }
  }
  return { grid, paperMask, reread, washedCells: take.reduce((n, i) => n + shapes[i].cells.length, 0) };
}

/** Read the enclosed colour islands in the finest registered study. A uniform
 * surround gives a direct comparison even for a one-cell tint. The other
 * submitted studies establish whether a lighter colour replaced darker ground. */
export function enclosedStudyFeatures(studies, openingIndex, w, h, pw, ph, valueRef, paperRGB = valueRef) {
  const fine = studies.at(-1).rgb, isPaper = studyPaperTest(paperRGB, valueRef);
  const inventory = studyInventory(fine, w, h);
  const paper = new Uint8Array(pw * ph), tints = [], accents = [];
  const project = q => Math.floor((Math.floor(q/w)+0.5)*ph/h)*pw + Math.floor((q%w+0.5)*pw/w);
  for (const f of inventory.features(studies.length-1)) {
    const start = f.cells[0];
    const rim = new Map();
    let closed = true;
    for (const q of f.cells) {
      if (q < w || q >= w*(h-1) || q%w === 0 || q%w === w-1) { closed = false; break; }
      for (const j of [q-1,q+1,q-w,q+w]) {
        const id = inventory.labels[j];
        if (id === inventory.labels[start]) continue;
        const side = rim.get(id);
        if (side) side.edges++;
        else rim.set(id,{edges:1,cell:j});
      }
    }
    if (!closed || !rim.size) continue;
    const [neighbour,side] = [...rim].sort((a,b) => b[1].edges-a[1].edges)[0];
    const surroundCells = isPaper(fine,start)
      ? [...rim.keys()].reduce((n, id) => n + inventory.offsets[id] - inventory.offsets[id-1], 0)
      : inventory.offsets[neighbour] - inventory.offsets[neighbour-1];
    if (surroundCells <= f.cells.length) continue;
    const ground = side.cell;
    if (rim.size > 1) {
      // A light may meet several neighbouring colours. Keep the existing
      // continuous-ground witness, and admit a clearly separated light even
      // when the later study also changes the ground's colour. Small changes
      // along a gradient are not independent islands.
      const contrast = labOf(fine,start,valueRef)[0] - labOf(fine,ground,valueRef)[0];
      if (studies.length < 2 || !studies.slice(0,-1).some(st => [0,1,2].every(c =>
        st.rgb[3*start+c] === st.rgb[3*ground+c]) &&
        ([0,1,2].every(c => st.rgb[3*ground+c] === fine[3*ground+c]) ||
          contrast > lightTolerance(paperRGB).L && [...rim.values()].every(r =>
            labOf(fine,start,valueRef)[0] - labOf(fine,r.cell,valueRef)[0] > lightTolerance(paperRGB).L)))) continue;
    }
    const light = labOf(fine,start,valueRef)[0] > labOf(fine,ground,valueRef)[0];
    // An intermediate study may omit a light (equal to its ground). An
    // explicitly reversed light/ground ordering vetoes its reservation.
    if (light && studies.some((st,i) => {
      if (i === openingIndex || i === 0 || i === studies.length-1) return false;
      const earlierContrast = labOf(st.rgb,start,valueRef)[0] - labOf(st.rgb,ground,valueRef)[0];
      if (earlierContrast < 0) return true;
      // Smooth earlier ground (<= 2 L* contrast, not only exact 0.0) may omit a
      // real light, but cannot turn fine raster gradient/noise samples into
      // hundreds of independently protected islands.
      return earlierContrast <= 2.0 &&
        labOf(fine,start,valueRef)[0] - labOf(fine,ground,valueRef)[0] <= lightTolerance(paperRGB).L;
    })) continue;
    // Only an enclosed native island can add paper below the planning grid.
    // Broad whites have already been read across the registered study stack.
    // A repeatedly observed off-paper tint (darker than the physical sheet in
    // every channel, absent in the opening study, and confirmed with its
    // surround in an intermediate study) remains a painted tint rather than a
    // bare paper hole.
    const openingRgb = studies[openingIndex]?.rgb;
    const confirmedTint = light && studies.length >= 2 && openingRgb &&
      [0, 1, 2].every(c => fine[3*start+c] < paperRGB[c]) &&
      [0, 1, 2].every(c => openingRgb[3*start+c] === openingRgb[3*ground+c]) &&
      studies.some((st, i) => i !== openingIndex && i !== studies.length - 1 &&
        [0, 1, 2].every(c => st.rgb[3*start+c] === fine[3*start+c]) &&
        [0, 1, 2].every(c => st.rgb[3*ground+c] === fine[3*ground+c]));
    if (isPaper(fine, start) && !confirmedTint) {
      for (const q of f.cells) paper[project(q)] = 1;
      continue;
    }
    const item = { ...f, ground, coarse: [...new Set(Array.from(f.cells,project))] };
    if (light) tints.push(item);
    else if (studies.length === 1) accents.push(item);
    else if (openingIndex > 0) {
      // A mark already present in the wash study can still belong to the
      // detail pass. Require the block-in to show continuous ground beneath
      // it and the final study to confirm both its colour and its surround.
      const block = studies[0].rgb, opening = studies[openingIndex].rgb;
      const channels = [0, 1, 2];
      if (channels.every(c => opening[3*ground+c] === fine[3*ground+c]) &&
          f.cells.every(q => channels.every(c => block[3*q+c] === block[3*ground+c] &&
            opening[3*q+c] === fine[3*q+c]))) accents.push(item);
    }
  }
  return { paper, tints, accents };
}

// Measure the short axis of each interior paper light. The adjacent brush
// steps down to a kit size whose radius can turn beside that light.
export function interiorLightReach(mask,w,h,mm,kit) {
  const {labels,count} = components(mask,w,h,4);
  const bounds = Array.from({length:count+1},()=>({x0:w,x1:-1,y0:h,y1:-1,cells:0}));
  for (let q=0;q<mask.length;q++) if (labels[q]) {
    const b=bounds[labels[q]],x=q%w,y=Math.floor(q/w);
    b.x0=Math.min(b.x0,x); b.x1=Math.max(b.x1,x); b.y0=Math.min(b.y0,y); b.y1=Math.max(b.y1,y);
    b.cells++;
  }
  const limits = new Float32Array(w*h);
  const byReach = new Map();
  const cellMm2 = mm * mm;
  for (let id = 1; id <= count; id++) {
    const b = bounds[id];
    if (!b.x0 || !b.y0 || b.x1 === w-1 || b.y1 === h-1) continue;
    // Pinpoint dust specks (< 4 mm^2) do not force an entire broad wet-on-wet wash dry.
    if (b.cells * cellMm2 < 4 - 1e-6) continue;
    const width = Math.min(b.x1-b.x0+1, b.y1-b.y0+1)*mm;
    if (width >= Math.max(...kit)/2) continue;
    const ceiling = Math.max(Math.min(...kit), 2*width);
    if (!byReach.has(ceiling)) byReach.set(ceiling, new Set());
    byReach.get(ceiling).add(id);
  }
  for (const [ceiling,ids] of byReach) {
    const region = Uint8Array.from(labels, id => Number(ids.has(id)));
    const zone = dilate(region, w, h, Math.ceil(ceiling/mm));
    for (let q = 0; q < zone.length; q++) {
      if (zone[q]) limits[q] = Math.min(limits[q] || Infinity, ceiling);
    }
  }
  return limits;
}
