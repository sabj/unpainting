import { labOf } from '../../palette/colour.mjs';
import { components } from '../config/raster.js';
import { kmeans } from './study-shapes.mjs';
import { GLAZE_STEP_L, RIGGER_FOOTPRINT_MM2 } from '../washes/touch-layer.mjs';
import { PAPER_L, PAPER_CHROMA } from './study-whites.mjs';

export const READ = Object.freeze({ clusters: 0, join: GLAZE_STEP_L, shapes: 0, leastMm2: null, formbrush: null, formbase: 1, whites: 0.7 });

const FIRST_L = 55, BASE_DARKEST_L = 60;
const CLUSTERS = 0, CLUSTER_JOIN = GLAZE_STEP_L;
/** A small shape this much darker (L*) than the neighbour it would be merged into is kept. */
const KEEP_DARK = 25;
/** ... or this far from it in hue and chroma (a*b*, at least this chromatic itself): a warm accent in a pale wall. */
const KEEP_HUE = 15;
/** Bare paper: a shape at least this light (L*, against the SHEET's colour: on a toned sheet, buff is paper, and a study's
 * white, lighter than the sheet, is paper too) and no more chromatic than this. */

/** ... and no more than this much darker (L*) than the study's own white (the lightness the lightest WHITE_SHARE of its
 * cells reach): a pale sky a few L* under the study's white is a tint the study laid, not its paper. */
const PAPER_STEP = 3, WHITE_SHARE = 0.005;
/** Each cell's label replaced by the commonest label of its 3 x 3 neighbourhood (the anti-aliased rims of the study's shapes go). */
function majority(lab, w, h) {
  const out = Int32Array.from(lab), keys = new Int32Array(9), cnts = new Int32Array(9);
  for (let y = 0; y < h; y++) {
    const y0 = y > 0 ? y - 1 : 0, y1 = y + 1 < h ? y + 1 : h - 1, row = y * w;
    for (let x = 0; x < w; x++) {
      const center = lab[row + x];
      // Fast interior check: if all 4 cardinal neighbours match center, center has >= 5 votes and wins.
      if (y > 0 && y + 1 < h && x > 0 && x + 1 < w &&
          lab[row + x - 1] === center && lab[row + x + 1] === center &&
          lab[row - w + x] === center && lab[row + w + x] === center) continue;
      const x0 = x > 0 ? x - 1 : 0, x1 = x + 1 < w ? x + 1 : w - 1;
      let nk = 0, best = center, bv = 0;
      for (let yy = y0; yy <= y1; yy++) {
        const rr = yy * w;
        for (let xx = x0; xx <= x1; xx++) {
          const v = lab[rr + xx];
          let idx = -1;
          for (let k = 0; k < nk; k++) if (keys[k] === v) { idx = k; break; }
          if (idx < 0) { keys[nk] = v; cnts[nk] = 1; idx = nk++; } else cnts[idx]++;
          const c = cnts[idx];
          if (c > bv) { bv = c; best = v; }
        }
      }
      if (bv >= 5) out[row + x] = best;
    }
  }
  return out;
}

/** The 4-connected parts of a label map: {labels (1-based), count}. */
function parts(lab, w, h) {
  const out = new Int32Array(lab.length), stack = new Int32Array(lab.length); let count = 0;
  for (let s0 = 0; s0 < lab.length; s0++) {
    if (out[s0]) continue;
    count++; let sp = 0; stack[sp++] = s0; out[s0] = count;
    while (sp) { const i = stack[--sp], x = i % w; for (const j of [x ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) if (j >= 0 && j < lab.length && !out[j] && lab[j] === lab[s0]) { out[j] = count; stack[sp++] = j; } }
  }
  return { labels: out, count };
}

/**
 * The study's flat shapes on a pw x ph grid: {label (0-based shape per cell), shapes: [{cells, colour (sRGB), lab, paper, border: Map(shape -> shared edges), rim}]}.
 * `rgb` is the study on that grid.
 * `forms`: settings for single named forms, or null: {ids (plan cell -> form number), per(id, key, fallback)} with
 * clusters and join (the form's cells are read into colours of their own, so its shapes end at its outline), floorCells
 * (its least shape) and shapes (the most shapes in it).
 * `again`: {centres, cells} for a second reading in which some cells were read from another study (the block-in's tinted
 * whites): the first reading's colours stand (`centres`), every other cell keeps the colour it had, and only the re-read
 * `cells` (a mask) may open colours of their own. Without this a pale sky read into the block-in moved every cluster a
 * little and the whole sheet's shapes with them.
 * With `forms` too: a form given
 * colours of its own is read again whole from the grid as it then is, so a re-read cell inside it takes one of the
 * form's own colours and the form's other cells may change colour with it; outside such forms a cell that was not
 * re-read starts from the colour it had, though the joins after may still move a shape. The `centres` returned are the
 * study's own colours to start a second reading from, not the table the shapes' `cluster` numbers index.
 */
export function studyShapes(rgb, pw, ph, paperRGB, { sliverCells, most = 0, clusters: K = CLUSTERS, join: J = CLUSTER_JOIN, keep: KD = KEEP_DARK, hue: HK = KEEP_HUE, forms = null, again = null, ownWhite = false, skyAt = null, formLights = null }) {
  const pn = pw * ph, L = new Float32Array(pn), A = new Float32Array(pn), B = new Float32Array(pn);
  for (let q = 0; q < pn; q++) { const [l, a, b] = labOf(rgb, q, paperRGB); L[q] = l; A[q] = a; B[q] = b; }
  // the colours, read off a fixed grid of about 8000 cells
  const step = Math.max(1, Math.round(Math.sqrt(pn / 8000))), rows = [];
  const rowQ = [];
  for (let y = 0; y < ph; y += step) for (let x = 0; x < pw; x += step) { const q = y * pw + x; rows.push(L[q], A[q], B[q]); rowQ.push(q); }
  // the study's white, and what reads as paper in its sky: within PAPER_STEP of that white (and never darker than PAPER_L).
  // A pale sky a few L* under the white is the sky's tint; elsewhere a pale shape that light is the paper in the light
  // so PAPER_L alone. On a toned sheet the study's paper is the buff it shows, not its white.
  const white = (() => { const ls = []; for (let i = 0; i < rows.length; i += 3) ls.push(rows[i]); ls.sort((a, b) => a - b); return ls[Math.min(ls.length - 1, Math.floor(ls.length * (1 - WHITE_SHARE)))]; })();
  const paperL = ownWhite ? Math.max(PAPER_L, white - PAPER_STEP) : PAPER_L;
  // (a pale tint is never joined to the paper: a cream sail is painted, the white round it is not)
  // (a colour is the sky's when most of the cells nearest it lie in a named sky: only there is paper read against the white)
  const paperish = c => c[0] >= (c.sky ? paperL : PAPER_L) && Math.hypot(c[1], c[2]) <= PAPER_CHROMA, apart = (a, b) => Math.hypot(...a.map((v, j) => v - b[j]));
  const joined = (centres, J) => { for (let merged = true; merged;) { merged = false; for (let a = 0; a < centres.length && !merged; a++) for (let b = a + 1; b < centres.length && !merged; b++) if (paperish(centres[a]) === paperish(centres[b]) && Math.hypot(...centres[a].map((v, j) => v - centres[b][j])) < J) { const m = centres[a].map((v, j) => (v + centres[b][j]) / 2); m.sky = centres[a].sky && centres[b].sky; centres[a] = m; centres.splice(b, 1); merged = true; } } return centres; };
  const nearest = (q, list, upTo = list.length) => { let best = 0, bd = Infinity; for (let f = 0; f < upTo; f++) { const c = list[f], d = (L[q] - c[0]) ** 2 + (A[q] - c[1]) ** 2 + (B[q] - c[2]) ** 2; if (d < bd) { bd = d; best = f; } } return best; };
  const skyTagged = (cs, qs) => { if (!skyAt || paperL === PAPER_L) return cs; const n = cs.map(() => 0), sk = cs.map(() => 0); for (const q of qs) { const f = nearest(q, cs); n[f]++; if (skyAt(q)) sk[f]++; } cs.forEach((c, f) => { c.sky = sk[f] > n[f] / 2; }); return cs; };
  // the study's colours, as always (in a second reading the first reading's stand)
  let centres = again ? again.centres.map(c => Object.assign([...c], { sky: c.sky })) : joined(skyTagged(kmeans(Float32Array.from(rows), 3, K, 20, J), rowQ), J), lab = new Int32Array(pn);
  // (the colours every cell may take; the re-read cells of a second reading may also take those they open themselves)
  const shared = centres.length;
  if (again) {
    const reread = [], rereadQ = []; for (let y = 0; y < ph; y += step) for (let x = 0; x < pw; x += step) { const q = y * pw + x; if (again.cells[q]) { reread.push(L[q], A[q], B[q]); rereadQ.push(q); } }
    for (const c of joined(skyTagged(kmeans(Float32Array.from(reread), 3, K, 20, J), rereadQ), J)) if (!centres.some(o => paperish(o) === paperish(c) && apart(o, c) < J)) centres.push(c);
  }
  // (the study's own colours, before any form's: what a second reading starts from)
  const base = centres.map(c => Object.assign([...c], { sky: c.sky }));
  // a form given colours or a join of its own is then read by itself, its cells into colours of its own (the rest of
  // the sheet keeps the study's, exactly). Its shapes end at its outline. In a second reading it is read again, from
  // the grid as it then is.
  const own = forms ? new Set(forms.having('clusters').concat(forms.having('join'))) : null;
  for (let q = 0; q < pn; q++) if (!own?.has(forms.ids[q])) lab[q] = nearest(q, centres, again?.cells[q] ? centres.length : shared);
  for (const zone of [...(own ?? [])].sort((a, b) => a - b)) {
    const cells = []; for (let q = 0; q < pn; q++) if (forms.ids[q] === zone) cells.push(q);
    if (!cells.length) continue;
    const zs = Math.max(1, Math.round(cells.length / 8000)), zr = []; for (let k = 0; k < cells.length; k += zs) { const q = cells[k]; zr.push(L[q], A[q], B[q]); }
    const fk = forms.per(zone, 'clusters', K), fj = forms.per(zone, 'join', J);
    const zc = joined(kmeans(Float32Array.from(zr), 3, fk > 0 ? Math.max(1, Math.min(fk, zr.length / 3)) : 0, 20, fj), fj), at = centres.length;
    for (const q of cells) lab[q] = at + nearest(q, zc);
    centres.push(...zc);
  }
  // a small region whose HUE differs strongly from its cluster's (a warm niche in a pale wall) gets a cluster of its own,
  // though its value is close: the coarse clusters would swallow it. Hue, not lightness: a faint neutral pattern changes
  // lightness only and cannot open one.
  if (HK > 0) {
    const off = Uint8Array.from({ length: pn }, (_, q) => { const c = centres[lab[q]]; return Math.hypot(A[q] - c[1], B[q] - c[2]) >= HK && Math.hypot(A[q], B[q]) >= HK ? 1 : 0; });
    const oc = components(off, pw, ph, 4), cnt = new Int32Array(oc.count + 1); for (const id of oc.labels) if (id) cnt[id]++;
    const newId = new Int32Array(oc.count + 1).fill(-1);
    for (let id = 1; id <= oc.count; id++) if (cnt[id] >= sliverCells / 6) { let l = 0, a = 0, b = 0; for (let q = 0; q < pn; q++) if (oc.labels[q] === id) { l += L[q]; a += A[q]; b += B[q]; } newId[id] = centres.length; centres.push([l / cnt[id], a / cnt[id], b / cnt[id]]); }
    for (let q = 0; q < pn; q++) { const id = oc.labels[q]; if (id && newId[id] >= 0) lab[q] = newId[id]; }
  }
  lab = majority(majority(lab, pw, ph), pw, ph);
  // Pre-Stage-1 relative paper & light survival (s4 -> B): SAM-kind-free across the whole sheet.
  // True bare paper comes strictly from `formLights.truePaperMask` (where s4 matches the sheet's own white AND is at
  // least GLAZE_STEP_L lighter than its surroundings). Soft-base forms keep one continuous base wash unless an interior
  // highlight stands >= 11 L* above BASE_DARKEST_L and <= 20% of the form; non-ground forms keep interior s4 highlights
  // (>= 82 L* and >= GLAZE_STEP_L lighter across richer studies) as tinted pale washes protected from darker washes.
  const protectedLightClusters = new Map();
  if (formLights?.grids?.length && formLights.truePaperMask) {
    const flNamed = formLights.named, flGrids = formLights.grids, flFine = flGrids[flGrids.length - 1], flCellMm2 = formLights.cellMm2;
    const flTruePaper = formLights.truePaperMask;
    const softKinds = new Set(['face', 'fur', 'animal', 'hair', 'figure', 'clothing', 'sky', 'water']);
    const groundKinds = new Set(['ground', 'background']);
    const kindOf = fid => (fid && flNamed ? flNamed.forms[fid - 1]?.kind ?? '' : '');
    const formMedBL = new Float32Array((flNamed?.forms.length ?? 0) + 1).fill(100);
    if (flNamed) {
      const buckets = Array.from({ length: flNamed.forms.length + 1 }, () => []);
      for (let q = 0; q < pn; q++) { const fid = flNamed.ids[q]; if (fid) buckets[fid].push(L[q]); }
      for (let fid = 1; fid < buckets.length; fid++) {
        if (!buckets[fid].length) continue;
        buckets[fid].sort((a, b) => a - b);
        formMedBL[fid] = buckets[fid][buckets[fid].length >> 1];
      }
    }
    const bPaperMask = new Uint8Array(pn);
    for (let q = 0; q < pn; q++) if (paperish(centres[lab[q]])) bPaperMask[q] = 1;
    const bPaperComp = components(bPaperMask, pw, ph, 4), bPaperCnt = new Int32Array(bPaperComp.count + 1);
    for (let q = 0; q < pn; q++) if (bPaperComp.labels[q]) bPaperCnt[bPaperComp.labels[q]]++;
    const smallBPaperCells = 40 / flCellMm2;
    const candMask = new Uint8Array(pn);
    for (let q = 0; q < pn; q++) {
      const fid = flNamed ? flNamed.ids[q] : 0, kd = kindOf(fid);
      if (groundKinds.has(kd)) continue;
      const cB = centres[lab[q]], bIsPaper = paperish(cB);
      if (flTruePaper[q]) {
        if (bIsPaper && !(bPaperComp.labels[q] && bPaperCnt[bPaperComp.labels[q]] < smallBPaperCells)) continue;
        let okPaper = true;
        for (let gi = 0; gi < flGrids.length; gi++) {
          const [lr, ar, br] = labOf(flGrids[gi], q, paperRGB);
          if (lr < PAPER_L - 2 || Math.hypot(ar, br) > PAPER_CHROMA) { okPaper = false; break; }
        }
        if (okPaper) candMask[q] = 1;
        continue;
      }
      const refBL = Math.max(cB[0], L[q]);
      if (refBL >= 72) continue;
      const isSoft = softKinds.has(kd);
      if (isSoft && formMedBL[fid] >= FIRST_L) continue;
      const minL = isSoft ? Math.max(refBL, BASE_DARKEST_L) + 11 : Math.max(82, refBL + GLAZE_STEP_L);
      let ok = true;
      for (let gi = 0; gi < flGrids.length; gi++) {
        if (labOf(flGrids[gi], q, paperRGB)[0] < minL) { ok = false; break; }
      }
      if (ok) candMask[q] = 1;
    }
    const seen = new Uint8Array(pn), stack = new Int32Array(pn);
    const histR = new Int32Array(256), histG = new Int32Array(256), histB = new Int32Array(256);
    const medHist = (h, total) => { const t = total >> 1; let a = 0; for (let v = 0; v < 256; v++) { a += h[v]; if (a > t) return v; } return 255; };
    const byFormComps = new Map();
    for (let s0 = 0; s0 < pn; s0++) {
      if (!candMask[s0] || seen[s0]) continue;
      const fid = flNamed ? flNamed.ids[s0] : 0, wantPaper = flTruePaper[s0] ? 1 : 0;
      let sp = 0; stack[sp++] = s0; seen[s0] = 1;
      const comp = [];
      while (sp) {
        const i = stack[--sp]; comp.push(i);
        const x = i % pw;
        if (x > 0 && candMask[i - 1] && !seen[i - 1] && (flTruePaper[i - 1] ? 1 : 0) === wantPaper && (!flNamed || flNamed.ids[i - 1] === fid)) { seen[i - 1] = 1; stack[sp++] = i - 1; }
        if (x + 1 < pw && candMask[i + 1] && !seen[i + 1] && (flTruePaper[i + 1] ? 1 : 0) === wantPaper && (!flNamed || flNamed.ids[i + 1] === fid)) { seen[i + 1] = 1; stack[sp++] = i + 1; }
        if (i >= pw && candMask[i - pw] && !seen[i - pw] && (flTruePaper[i - pw] ? 1 : 0) === wantPaper && (!flNamed || flNamed.ids[i - pw] === fid)) { seen[i - pw] = 1; stack[sp++] = i - pw; }
        if (i + pw < pn && candMask[i + pw] && !seen[i + pw] && (flTruePaper[i + pw] ? 1 : 0) === wantPaper && (!flNamed || flNamed.ids[i + pw] === fid)) { seen[i + pw] = 1; stack[sp++] = i + pw; }
      }
      const areaMm2 = comp.length * flCellMm2;
      if (areaMm2 < (formLights.reserveFloorMm2 ?? RIGGER_FOOTPRINT_MM2)) continue;
      const isNearWhite = wantPaper === 1, kd = kindOf(fid);
      if (!isNearWhite) {
        const formCells = (fid && flNamed?.forms[fid - 1]?.cells) || pn;
        const maxShare = softKinds.has(kd) ? 0.20 : 0.45;
        if (comp.length > maxShare * formCells) continue;
      }
      histR.fill(0); histG.fill(0); histB.fill(0);
      for (let ci = 0; ci < comp.length; ci++) {
        const q3 = comp[ci] * 3;
        histR[flFine[q3]]++; histG[flFine[q3 + 1]]++; histB[flFine[q3 + 2]]++;
      }
      const compRgb = [medHist(histR, comp.length), medHist(histG, comp.length), medHist(histB, comp.length)];
      const compLab = labOf(compRgb, 0, paperRGB);
      if (!isNearWhite && compLab[0] < 80) continue;
      if (!byFormComps.has(fid)) byFormComps.set(fid, []);
      byFormComps.get(fid).push({ comp, compRgb, compLab, isNearWhite, kind: kd, score: areaMm2 * (isNearWhite ? 2 : 1) * Math.max(1, compLab[0] - 70) });
    }
    for (const list of byFormComps.values()) {
      list.sort((a, b) => b.score - a.score);
      for (const item of list) {
        let cid = -1;
        for (const [existingId, info] of protectedLightClusters) {
          if (info.nearWhite === item.isNearWhite && apart(info.lab, item.compLab) < J) { cid = existingId; break; }
        }
        if (cid < 0) {
          cid = centres.length;
          centres.push(Object.assign([...item.compLab], { sky: false }));
          protectedLightClusters.set(cid, { rgb: item.compRgb, lab: item.compLab, nearWhite: item.isNearWhite, kind: item.kind });
        }
        for (let ci = 0; ci < item.comp.length; ci++) lab[item.comp[ci]] = cid;
      }
    }
  }
  const isProtectedLight = i => protectedLightClusters.has(cluster[i]);
  // connected parts, each with its cluster, size and borders
  const pc = parts(lab, pw, ph), n = pc.count, root = Int32Array.from({ length: n + 1 }, (_, i) => i), size = new Float64Array(n + 1), cluster = new Int32Array(n + 1);
  const border = Array.from({ length: n + 1 }, () => new Map());
  for (let q = 0; q < pn; q++) { const id = pc.labels[q]; size[id]++; cluster[id] = lab[q]; const x = q % pw;
    for (const j of [x < pw - 1 ? q + 1 : -1, q + pw < pn ? q + pw : -1]) { if (j < 0) continue; const o = pc.labels[j]; if (o !== id) { border[id].set(o, (border[id].get(o) ?? 0) + 1); border[o].set(id, (border[o].get(id) ?? 0) + 1); } } }
  // a small shape much darker than the one it would join, or of a strongly different hue, is kept (darks carry the drawing: windows, a doorway), if it is
  // at least a sixth of the least size
  const keepDark = (i, into) => size[i] >= sliver(i) / 6 && (centres[cluster[into]][0] - centres[cluster[i]][0] >= KD || (HK > 0 && Math.hypot(centres[cluster[into]][1] - centres[cluster[i]][1], centres[cluster[into]][2] - centres[cluster[i]][2]) >= HK));
  const find = i => { while (root[i] !== i) { root[i] = root[root[i]]; i = root[i]; } return i; };
  // each part's form (most of its cells), for the forms given a least shape or a count of shapes of their own
  let partForm = null, sliver = () => sliverCells;
  if (forms && (forms.having('floor').length || forms.having('shapes').length)) {
    const count = Array.from({ length: n + 1 }, () => new Map()); for (let q = 0; q < pn; q++) { const m = count[pc.labels[q]], f = forms.ids[q]; m.set(f, (m.get(f) ?? 0) + 1); }
    partForm = Int32Array.from(count, m => { let best = 0, bv = 0; for (const [f, c] of m) if (c > bv) { bv = c; best = f; } return best; });
    sliver = i => forms.per(partForm[i], 'floorCells', sliverCells);
  }
  const join = (small, big) => {
    root[small] = big; size[big] += size[small];
    for (const [o, c] of border[small]) { if (o === big) { border[big].delete(small); continue; } border[big].set(o, (border[big].get(o) ?? 0) + c); border[o].delete(small); border[o].set(big, (border[o].get(big) ?? 0) + c); }
    border[small] = new Map();
  };
  // slivers join the neighbour they border most, smallest first, until none is left; then touching parts of one colour are one
  for (let changed = true; changed;) {
    changed = false;
    const live = []; for (let i = 1; i <= n; i++) if (find(i) === i && !isProtectedLight(i) && size[i] < sliver(i) && border[i].size) live.push(i);
    live.sort((a, b) => size[a] - size[b]);
    for (const i of live) {
      if (find(i) !== i || size[i] >= sliver(i)) continue;
      let best = -1, bv = -1, bestP = -1, bvP = -1;
      for (const [o, c] of border[i]) {
        const oc = find(o); if (oc === i) continue;
        if (isProtectedLight(oc)) { if (c > bvP) { bvP = c; bestP = oc; } }
        else if (c > bv) { bv = c; best = oc; }
      }
      if (best < 0) best = bestP;
      if (best > 0 && keepDark(i, best)) continue;
      if (best > 0) { join(i, best); changed = true; }
    }
    for (let i = 1; i <= n; i++) { if (find(i) !== i) continue; for (const [o] of [...border[i]]) { const oc = find(o); if (oc !== i && cluster[oc] === cluster[i] && find(i) === i) { join(oc, i); changed = true; } } }
  }
  // at most `most` shapes (only when explicit @shapes > 0 is passed): the smallest joins the neighbour nearest in colour
  const kept = new Set();
  if (most) for (;;) {
    const live = []; for (let i = 1; i <= n; i++) if (find(i) === i) live.push(i);
    if (live.filter(i => !kept.has(i) && !isProtectedLight(i)).length <= most) break;
    live.sort((a, b) => size[a] - size[b]);
    let done = false;
    for (const i of live) {
      let best = -1, bd = Infinity; const ci = centres[cluster[i]];
      // (the paper and confirmed form-lights are never merged, nor merged into)
      if (paperish(ci) || isProtectedLight(i)) continue;
      for (const [o] of border[i]) { const oc = find(o); if (oc === i || paperish(centres[cluster[oc]]) || isProtectedLight(oc)) continue; const d = Math.hypot(...ci.map((v, j) => v - centres[cluster[oc]][j])); if (d < bd) { bd = d; best = oc; } }
      if (best > 0 && keepDark(i, best)) { kept.add(i); continue; }
      if (best > 0) { join(i, best); done = true; break; }
    }
    if (!done) break;
  }
  // a form given a count of its own: its smallest shape joins the neighbour nearest it in colour (one of the form's own
  // when it has one), until that many are left in it
  if (partForm) for (const f of forms.having('shapes')) {
    const cap = forms.per(f, 'shapes', 0); if (!(cap > 0)) continue;
    for (;;) {
      const live = []; for (let i = 1; i <= n; i++) if (find(i) === i && partForm[i] === f && !paperish(centres[cluster[i]]) && !isProtectedLight(i)) live.push(i);
      if (live.length <= cap) break;
      live.sort((a, b) => size[a] - size[b]);
      let done = false;
      for (const i of live) {
        const ci = centres[cluster[i]]; let best = -1, bd = Infinity, inForm = false;
        for (const [o] of border[i]) { const oc = find(o); if (oc === i || paperish(centres[cluster[oc]]) || isProtectedLight(oc)) continue; const same = partForm[oc] === f, d = Math.hypot(...ci.map((v, j) => v - centres[cluster[oc]][j])); if ((same && !inForm) || (same === inForm && d < bd)) { bd = d; best = oc; inForm = same; } }
        if (best > 0) { join(i, best); done = true; break; }
      }
      if (!done) break;
    }
  }
  const ids = new Map(), label = new Int32Array(pn), shapes = [];
  for (let q = 0; q < pn; q++) { const r = find(pc.labels[q]); if (!ids.has(r)) { ids.set(r, shapes.length); const c = centres[cluster[r]]; shapes.push({ root: r, cluster: cluster[r], cells: [], lab: c, chroma: Math.hypot(c[1], c[2]), border: new Map(), rim: 0 }); } label[q] = ids.get(r); shapes[label[q]].cells.push(q); }
  for (let q = 0; q < pn; q++) { const s = label[q], x = q % pw, y = (q / pw) | 0;
    for (const [xx, yy] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) { if (xx < 0 || yy < 0 || xx >= pw || yy >= ph) { shapes[s].rim++; continue; } const o = label[yy * pw + xx]; if (o !== s) { shapes[s].rim++; shapes[s].border.set(o, (shapes[s].border.get(o) ?? 0) + 1); } } }
  const hist = new Int32Array(256);
  const medianChannel = (cells, c) => {
    hist.fill(0);
    for (let idx = 0; idx < cells.length; idx++) hist[rgb[cells[idx] * 3 + c]]++;
    const target = cells.length >> 1;
    let acc = 0;
    for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc > target) return v; }
    return 255;
  };
  for (const s of shapes) {
    const flInfo = protectedLightClusters.get(s.cluster);
    if (flInfo) {
      s.colour = [...flInfo.rgb];
      s.lab = [...flInfo.lab];
      s.chroma = Math.hypot(s.lab[1], s.lab[2]);
      s.formLight = true;
      s.formLightNearWhite = flInfo.nearWhite;
      s.tintedFormLight = !flInfo.nearWhite;
      s.paper = flInfo.nearWhite;
      s.paleSky = false;
      continue;
    }
    // the shape's own colour: the median sRGB of its cluster's cells in it (one flat colour, as the study laid it)
    const own = s.cells.filter(q => lab[q] === cluster[s.root]), use = own.length ? own : s.cells;
    s.colour = [medianChannel(use, 0), medianChannel(use, 1), medianChannel(use, 2)];
    s.lab = labOf(s.colour, 0, paperRGB); s.chroma = Math.hypot(s.lab[1], s.lab[2]);
    s.paper = s.lab[0] >= (skyAt && s.cells.filter(skyAt).length > s.cells.length / 2 ? paperL : PAPER_L) && s.chroma <= PAPER_CHROMA;
    // (a pale sky so read is still no ground for anything to nest on, as when it was paper: Ender's grey mountain, darker
    // than the sky beside it, became a cool shadow glazed over the sky)
    s.paleSky = !s.paper && s.lab[0] >= PAPER_L && s.chroma <= PAPER_CHROMA;
  }
  return { label, shapes, clusters: centres.length, centres: base };
}
