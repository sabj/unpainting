// L4B Auto's own washes: the catalogue's regions written as wash passages of a plan edit, with no wash of the code
// planner kept. Level 1 regions are the pale first washes, level 2 the glazes over them, level 3 the small darker
// shapes. A region whose border is soft in the original is laid into water, a hard one on the dry sheet. Each
// passage names the colour its place should read as; the painter's pigment model makes the mix over what is under
// it. After a proof the aims move toward the original and regions still too light get a glaze. One setting for
// every subject.
import path from 'node:path';
import sharp from 'sharp';
import { rgb2lab, lab2rgb, floorL } from './l4b-auto-correct.mjs';

export const WASH_SETTINGS = Object.freeze({
  softMm: 0.6,            // a border whose transition is at least this wide in the original is soft
  softContrastDE: 5,      // so is one this faint
  softSheet: 2,           // (never: in the v3 proofs a first layer written from the catalogue lost the forms the code planner's washes keep; --base none still writes it)
  softShare: 0.5,         // a region with this share of its border soft is laid into water
  lightShare: 0.9,        // an under-wash is as light as the lightest tenth of what will lie on it
  leastDE: [0, 2.5, 3],   // a level 2 or 3 region this close to what is under it adds nothing and is left out
  leastMm2: [0, 10, 5],   // nor is one smaller than this
  paperWithinL: 1.5,      // a region this close to the paper's lightness is left bare
  overlapMm: 1.5,         // a first wash reaches this far over its neighbours
  holeLeastMm2: 6,        // a hole smaller than this is painted through
  gain: 0.5,              // share of a proof's error taken off in one round
  deadbandDE: 1.5,        // an error under this is left alone
  glazeLeastL: 4,         // a region left out and this much too light in a proof gets its glaze
  leastCells: 30,         // a region is judged on at least this many cells of a proof
  lightL: 68, lightStepL: 2, lightStepAB: 3, mostUnderL: 8,   // how far under the original an aim may go (L*), on its light places and elsewhere
  scoreMm: [6, 1.5],      // a proof is scored on its difference from the original at these two scales
  mostStepL: 22, mostStepAB: 16, aimLeastL: 8,
  strokesPerWash: 8, washShare: 0.6,   // washes take at most this share of the stroke budget
  softLay: 2,             // (never: a wash of the code planner laid into water where the original has no crisp border along its outline kept its hard edge in the v4 proofs and doubled the water strokes; 0.6 turns it on)
  nearPaperShare: 0.5,    // a region the original shows as near paper over this share of it takes no glaze and no dark shape
  worseDE: 0.5,           // a glaze that left its region this much further (dE) from the original than it was without it is taken off
  wetMm: 1.5,             // over a dried first wash a region is laid into water only where its border is this wide in the original
  paleL: 68, paleUnderPaperL: 2, paleLighterL: 1.5, paleSameDE: 2, paleMostStep: 2, paleMostUnderL: 14, paleDeadband: 0.15,   // a pale wash dries far lighter than it is mixed: after a proof its paint is multiplied by what the proof missed, this much a round at most, its aim never further under the original than this
    // the pale first-level regions are one wash, the lighter forms in front left out of it
  aimLeastL: 8, darkShapeL: 8, darkShapeMostMm2: 400,   // a small region this much darker than the one it lies in is a dark shape, laid on dry on every sheet
     // a first guess for the budget; the proof's own count replaces it
});

const dE = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
const areaOf = P => Math.abs(P.reduce((a, p, i) => { const q = P[(i + 1) % P.length]; return a + p[0] * q[1] - q[0] * p[1]; }, 0)) / 2;

/** A polygon with its holes as one outline: each hole is joined to the outline by a slit of no width. */
function withHoles(outer, holes, S) {
  let P = outer.map(p => [p[0], p[1]]);
  for (const H of holes ?? []) {
    if (H.length < 3 || areaOf(H) < S.holeLeastMm2) continue;
    let best = [Infinity, 0, 0];
    for (let i = 0; i < P.length; i += Math.max(1, P.length >> 7)) for (let j = 0; j < H.length; j++) { const d = (P[i][0] - H[j][0]) ** 2 + (P[i][1] - H[j][1]) ** 2; if (d < best[0]) best = [d, i, j]; }
    const [, i, j] = best;
    P = [...P.slice(0, i + 1), ...H.slice(j), ...H.slice(0, j + 1), P[i], ...P.slice(i + 1)];
  }
  return P.map(([x, y]) => [+x.toFixed(2), +y.toFixed(2)]);
}

/** A polygon moved outward by `d` mm along its vertex normals (first washes overlap their neighbours a little, so no paper shows between them). */
function grown(P, d) {
  if (!d) return P;
  let a = 0; for (let i = 0; i < P.length; i++) { const q = P[(i + 1) % P.length]; a += P[i][0] * q[1] - q[0] * P[i][1]; }
  const sign = a > 0 ? 1 : -1, n = P.length;
  return P.map((p, i) => { const u = P[(i + n - 3) % n], v = P[(i + 3) % n], dx = v[0] - u[0], dy = v[1] - u[1], l = Math.hypot(dx, dy) || 1; return [p[0] + sign * dy / l * d, p[1] - sign * dx / l * d]; });
}

/** The regions as a tree with what each needs: {id, level, parent, lab, light (L* of its lightest tenth), soft, area}. */
export function regionTree(catalogue, S = WASH_SETTINGS) {
  const R = new Map(catalogue.regions.map(r => [r.id, { ...r, kids: [] }]));
  for (const r of R.values()) if (r.parent && R.has(r.parent)) R.get(r.parent).kids.push(r.id);
  const leaves = r => (r.kids.length ? r.kids.flatMap(k => leaves(R.get(k))) : [r]);
  for (const r of R.values()) {
    const L = leaves(r).map(x => [x.mean_lab[0], x.area_mm2]).sort((a, b) => b[0] - a[0]); let left = (1 - S.lightShare) * L.reduce((a, x) => a + x[1], 0), light = L[0][0];
    for (const [l, a] of L) { light = l; left -= a; if (left <= 0) break; }
    r.light = Math.max(light, r.mean_lab[0]);
    const B = (r.boundary ?? []).filter(b => b.to !== 'sheet' && b.length_mm > 0), len = B.reduce((a, b) => a + b.length_mm, 0);
    r.soft = len > 0 && B.filter(b => b.softness_mm >= S.softMm || b.contrast_de < S.softContrastDE).reduce((a, b) => a + b.length_mm, 0) / len >= S.softShare;
    r.wet = len > 0 && B.filter(b => b.softness_mm >= S.wetMm).reduce((a, b) => a + b.length_mm, 0) / len >= S.softShare;
    r.beside = B.map(b => b.to);
    const up = R.get(r.parent);
    r.dark = r.level > 1 && !!up && up.mean_lab[0] - r.mean_lab[0] >= S.darkShapeL && r.area_mm2 <= S.darkShapeMostMm2 && r.area_mm2 >= S.leastMm2[r.level - 1];
  }
  return R;
}

/**
 * The wash passages. `aims` (region id -> [r, g, b]) are the colours after correction; without it the catalogue's own
 * are taken and the regions that add nothing are left out. Returns {entries: [{own, session}], laid: Map(id -> rgb)}.
 */
export function washPassages(catalogue, { aims = null, most = Infinity, base = 'none', pale = [], nearPaper = null, settings = WASH_SETTINGS } = {}) {
  const S = settings, R = regionTree(catalogue, S), paperL = catalogue.paper?.lab?.[0] ?? 95, bare = catalogue.paper?.has_paper_white !== false;
  const laid = new Map();
  const paleOf = new Map(pale.flatMap(w => w.members.map(id => [id, w.lab])));
  if (aims) for (const [id, c] of aims) laid.set(id, c);
  else if (base !== 'none') { for (const r of R.values()) if (r.dark) laid.set(r.id, lab2rgb(r.mean_lab).map(Math.round)); }   // over the planner's washes: the dark shapes, from the first round
  else {
    const walk = (r, under) => {
      const lab = r.level === 3 || !r.kids.length ? [...r.mean_lab] : [r.light, r.mean_lab[1], r.mean_lab[2]];
      lab[0] = Math.min(lab[0], paperL - 1);
      let mine = under;
      const skip = (bare && r.mean_lab[0] >= paperL - S.paperWithinL && r.level === 3) || r.area_mm2 < S.leastMm2[r.level - 1]
        || (under && (dE(lab, under) < S.leastDE[r.level - 1] || lab[0] > under[0] + 1 && dE([under[0], lab[1], lab[2]], under) < S.leastDE[r.level - 1]))
        || (!under && bare && lab[0] >= paperL - S.paperWithinL)
        || (r.level === 1 && under && dE(lab[0] > under[0] ? [under[0], lab[1], lab[2]] : lab, under) < S.paleSameDE);   // the pale wash already is this region
      if (!skip) { if (under && lab[0] > under[0]) lab[0] = under[0]; laid.set(r.id, lab2rgb(lab).map(Math.round)); mine = lab; }
      for (const k of r.kids) walk(R.get(k), mine);
    };
    for (const r of R.values()) if (r.level === 1) walk(r, paleOf.get(r.id) ?? null);
  }
  if (nearPaper) for (const id of [...laid.keys()]) if ((nearPaper[id] ?? 0) >= S.nearPaperShare) laid.delete(id);   // near paper in the original: nothing is laid there
  // the stroke budget: every first wash stays; of the rest, those that change their place most, by size
  for (const [id, c] of laid) laid.set(id, floorL(c, settings.aimLeastL).map(Math.round));   // the same darkest aim the marks and the corrections keep: paint cannot reach a near-black of the original
  if (laid.size > most) {
    const paper = catalogue.paper?.lab ?? [95, 0, 0], under = r => { for (let q = R.get(r.parent); q; q = R.get(q.parent)) if (laid.has(q.id)) return rgb2lab(...laid.get(q.id)); return paper; };
    const rest = [...laid.keys()].map(id => R.get(id)).filter(r => r.level > 1).map(r => [r.id, dE(rgb2lab(...laid.get(r.id)), under(r)) * Math.sqrt(r.area_mm2) + (r.dark ? 1e6 : 0)]).sort((a, b) => b[1] - a[1]);
    const all = base === 'none' ? rest : [...laid.keys()].map(id => R.get(id)).map(r => [r.id, dE(rgb2lab(...laid.get(r.id)), r.mean_lab) * Math.sqrt(r.area_mm2) + (r.level === 1 || r.dark ? 1e6 : 0)]).sort((a, b) => b[1] - a[1]);
    for (const [id] of all.slice(Math.max(0, most - (laid.size - all.length)))) laid.delete(id);
  }
  const entries = [];
  // a region goes into water where the original's border is soft: a first wash by the v2 rule, a later one over the
  // dried first wash only where the border is wide; a dark shape always on dry; over the planner's washes every other glaze is soft
  const wetLay = r => !r.dark && (base === 'auto' || (r.level === 1 ? r.soft : r.wet));
  if (base === 'none') for (const w of pale) entries.push({ session: 'w0-pale', own: { id: `w${w.id}`, kind: 'wash', stage: 1, what: `the pale first-level regions ${w.members.join(' ')} of the original as one wash`, colour: lab2rgb(w.lab).map(Math.round), lay: 'wet on dry', region: withHoles(w.polygon, w.holes, S) } });
  for (const level of [1, 2, 3]) {
    const here = [...R.values()].filter(r => r.level === level && laid.has(r.id)).sort((a, b) => rgb2lab(...laid.get(b.id))[0] - rgb2lab(...laid.get(a.id))[0]);
    // soft regions share one sitting and run together; hard ones are split so that no two wet neighbours touch
    const sitting = new Map();
    for (const r of here) {
      if (wetLay(r)) { sitting.set(r.id, 'soft'); continue; }
      const taken = new Set(r.beside.map(b => sitting.get(b)).filter(v => typeof v === 'number')); let c = 0; while (taken.has(c)) c++;
      sitting.set(r.id, c);
    }
    const names = ['soft', ...[...new Set([...sitting.values()].filter(v => typeof v === 'number'))].sort((a, b) => a - b)];
    for (const name of names) for (const r of here) {
      if (sitting.get(r.id) !== name) continue;
      entries.push({ session: `w${level}-${name}`, own: { id: `w${r.id}`, kind: 'wash', stage: level, what: `level ${level} region ${r.id} of the original, ${wetLay(r) ? 'soft' : 'hard'} edged${r.dark ? ', a dark shape' : ''}`, colour: laid.get(r.id),
        lay: wetLay(r) ? 'wet on wet' : 'wet on dry', region: withHoles(grown(r.polygon, level === 1 && base === 'none' ? S.overlapMm : 0), r.holes, S) } });
    }
  }
  return { entries, laid };
}

async function labPlanes(file, w, h) {
  const data = await sharp(file).removeAlpha().resize(w, h, { fit: 'fill' }).raw().toBuffer();
  const L = new Float32Array(w * h), A = new Float32Array(w * h), B = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) { const c = rgb2lab(data[3 * i], data[3 * i + 1], data[3 * i + 2]); L[i] = c[0]; A[i] = c[1]; B[i] = c[2]; }
  return { L, A, B };
}

/** Even-odd spans of polygons in cell coordinates. */
function fill(polys, w, h, each) {
  let y0 = Infinity, y1 = -Infinity; for (const P of polys) for (const q of P) { y0 = Math.min(y0, q[1]); y1 = Math.max(y1, q[1]); }
  for (let y = Math.max(0, Math.ceil(y0)); y <= Math.min(h - 1, Math.floor(y1)); y++) {
    const xs = [];
    for (const P of polys) for (let i = 0, j = P.length - 1; i < P.length; j = i++) { const [xi, yi] = P[i], [xj, yj] = P[j]; if ((yi > y) !== (yj > y)) xs.push((xj - xi) * (y - yi) / (yj - yi) + xi); }
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) for (let x = Math.max(0, Math.ceil(xs[k])); x <= Math.min(w - 1, Math.floor(xs[k + 1])); x++) each(y * w + x);
  }
}

/**
 * One correction round. Each cell of the proof is judged for the deepest laid region over it; that region's aim moves
 * by a share of (original - proof). A region left out whose place is still too light gets a glaze of its own.
 * Returns {aims: Map(id -> rgb), record}.
 */
export async function washCorrections({ plate, catalogue, laid, sheet, base = 'none', pale = [], nearPaper = null, without = new Map(), off = new Set(), settings = WASH_SETTINGS }) {
  const S = settings, meta = await sharp(path.join(plate, 'painting.png')).metadata(), w = meta.width, h = meta.height, k = w / sheet.widthMm;
  const P = await labPlanes(path.join(plate, 'painting.png'), w, h), T = await labPlanes(path.join(plate, 'source.jpg'), w, h);
  const R = regionTree(catalogue, S), list = [...R.values()].sort((a, b) => a.level - b.level), index = new Map(list.map((r, i) => [r.id, i]));
  const owner = new Int32Array(w * h).fill(-1), cellsOf = r => [r.polygon, ...(r.holes ?? [])].map(Q => Q.map(([x, y]) => [x * k, y * k]));
  for (const r of list) if (laid.has(r.id)) { const i = index.get(r.id); fill(cellsOf(r), w, h, c => { owner[c] = i; }); }
  const n = new Float64Array(list.length), sum = Array.from({ length: 6 }, () => new Float64Array(list.length));
  for (let c = 0; c < w * h; c++) { const o = owner[c]; if (o < 0) continue; n[o]++; sum[0][o] += P.L[c]; sum[1][o] += P.A[c]; sum[2][o] += P.B[c]; sum[3][o] += T.L[c]; sum[4][o] += T.A[c]; sum[5][o] += T.B[c]; }
  // an aim is never far under the original: a light place of the original (skin, paper, a pale passage) may be
  // asked a small step darker than it is and keeps its hue; any other place a larger one
  const held = (lab, t) => { const light = t[0] >= S.lightL, step = light ? S.lightStepL : S.mostUnderL, ab = light ? S.lightStepAB : 1e9; return [Math.max(lab[0], t[0] - step), Math.max(t[1] - ab, Math.min(t[1] + ab, lab[1])), Math.max(t[2] - ab, Math.min(t[2] + ab, lab[2]))]; };
  // over the planner's washes one place takes one correction glaze: a region is glazed only when none above or under it is
  const kin = r => { const out = []; for (let q = R.get(r.parent); q; q = R.get(q.parent)) out.push(q.id); const down = x => { for (const k of x.kids) { out.push(k); down(R.get(k)); } }; down(r); return out; };
  const aims = new Map(), clamp = (v, m) => Math.max(-m, Math.min(m, v)); let moved = 0, added = 0, errL = 0, absL = 0, seen = 0, takenOff = 0;
  for (const r of list) {
    if (!laid.has(r.id)) continue;
    const i = index.get(r.id), aim = rgb2lab(...laid.get(r.id));
    if (n[i] < S.leastCells) { aims.set(r.id, laid.get(r.id)); continue; }
    const d = [sum[3][i] - sum[0][i], sum[4][i] - sum[1][i], sum[5][i] - sum[2][i]].map(v => v / n[i]);
    seen++; errL += d[0]; absL += Math.abs(d[0]);
    // a glaze that moved its place away from the original (darker than it, or off its hue) is taken off for good
    if (without.has(r.id) && Math.hypot(...d) > without.get(r.id) + S.worseDE) { off.add(r.id); takenOff++; continue; }
    if (Math.hypot(...d) < S.deadbandDE) { aims.set(r.id, laid.get(r.id)); continue; }
    const t = [sum[3][i] / n[i], sum[4][i] / n[i], sum[5][i] / n[i]];
    const next = held([Math.max(S.aimLeastL, aim[0] + clamp(S.gain * d[0], S.mostStepL)), aim[1] + clamp(S.gain * d[1], S.mostStepAB), aim[2] + clamp(S.gain * d[2], S.mostStepAB)], t);
    aims.set(r.id, lab2rgb(next).map(v => Math.max(0, Math.min(255, Math.round(v))))); moved++;
  }
  // regions left out: a glaze where the proof is still too light over the whole of one
  for (const r of [...list].sort((a, b) => (a.level === 2 ? 0 : a.level) - (b.level === 2 ? 0 : b.level))) {   // the middle level first
    if (laid.has(r.id) || aims.has(r.id) || off.has(r.id) || r.area_mm2 < S.leastMm2[r.level - 1] || (nearPaper?.[r.id] ?? 0) >= S.nearPaperShare) continue;
    if (base === 'auto' && kin(r).some(id => aims.has(id))) continue;
    let c = 0; const s = [0, 0, 0, 0, 0, 0];
    fill(cellsOf(r), w, h, q => { c++; s[0] += P.L[q]; s[1] += P.A[q]; s[2] += P.B[q]; s[3] += T.L[q]; s[4] += T.A[q]; s[5] += T.B[q]; });
    if (c < S.leastCells) continue;
    const p = [s[0] / c, s[1] / c, s[2] / c], t = [s[3] / c, s[4] / c, s[5] / c];
    if (p[0] - t[0] < S.glazeLeastL) continue;
    aims.set(r.id, lab2rgb(held([Math.max(S.aimLeastL, t[0] + S.gain * (t[0] - p[0]) * 0.5), t[1], t[2]], t)).map(v => Math.max(0, Math.min(255, Math.round(v))))); added++;
    without.set(r.id, Math.hypot(p[0] - t[0], p[1] - t[1], p[2] - t[2]));
  }
  // the pale wash: judged over its whole outline by the paint it shows (depth under the sheet's white), since so pale
  // a wash dries to a fraction of its mix
  const yOf = L => (L > 8 ? ((L + 16) / 116) ** 3 : L / 903.3), top = (() => { const hist = new Uint32Array(101); for (let c = 0; c < w * h; c++) hist[Math.max(0, Math.min(100, Math.round(P.L[c])))]++; let left = w * h / 200; for (let v = 100; v >= 0; v--) { left -= hist[v]; if (left <= 0) return v; } return 100; })();
  const depth = L => Math.max(0, -Math.log(Math.max(1e-3, yOf(L)) / yOf(top))), paleNext = pale.map(wash => {
    let c = 0, p = 0, t = 0; fill([wash.polygon, ...(wash.holes ?? [])].map(Q => Q.map(([x, y]) => [x * k, y * k])), w, h, q => { c++; p += P.L[q]; t += T.L[q]; });
    if (c < S.leastCells) return wash;
    const ratio = depth(Math.min(t / c, wash.first?.[0] ?? wash.lab[0])) / Math.max(0.02, depth(p / c));
    if (Math.abs(ratio - 1) < S.paleDeadband) return wash;
    const first = wash.first ?? wash.lab, d = depth(wash.lab[0]) * Math.max(1 / S.paleMostStep, Math.min(S.paleMostStep, ratio)), L = 116 * Math.cbrt(yOf(top) * Math.exp(-d)) - 16;
    return { ...wash, first, lab: [+Math.max(first[0] - S.paleMostUnderL, Math.min(first[0], L)).toFixed(2), wash.lab[1], wash.lab[2]], proofL: +(p / c).toFixed(1), originalL: +(t / c).toFixed(1) };
  });
  let sheetErr = 0; for (let c = 0; c < w * h; c++) sheetErr += Math.abs(T.L[c] - P.L[c]);
  return { aims, pale: paleNext, without, off, record: { glazesTakenOff: takenOff, paleWashes: paleNext.map(x => ({ id: x.id, aimL: x.lab[0], proofL: x.proofL ?? null, originalL: x.originalL ?? null })), regionsJudged: seen, meanErrL: +(errL / Math.max(1, seen)).toFixed(2), meanAbsErrL: +(absL / Math.max(1, seen)).toFixed(2), sheetAbsErrL: +(sheetErr / (w * h)).toFixed(2), aimsMoved: moved, glazesAdded: added, washes: aims.size } };
}

/** The share of the first-level borders, by length, that are soft in the original. */
export function softBorderShare(catalogue, S = WASH_SETTINGS) {
  let soft = 0, all = 0;
  for (const r of catalogue.regions) if (r.level === 1) for (const b of r.boundary ?? []) { if (b.to === 'sheet' || !(b.length_mm > 0)) continue; all += b.length_mm; if (b.softness_mm >= S.softMm || b.contrast_de < S.softContrastDE) soft += b.length_mm; }
  return all ? soft / all : 0;
}

/** How far a proof is from the original where the eye reads it: mean colour difference (dE) with both smoothed at a coarse and a middle scale. */
export async function proofScore({ plate, sheet, settings = WASH_SETTINGS }) {
  const meta = await sharp(path.join(plate, 'painting.png')).metadata(), w = Math.min(meta.width, 900), h = Math.round(meta.height * w / meta.width), k = w / sheet.widthMm, out = [];
  for (const mm of settings.scoreMm) {
    const read = async f => sharp(await sharp(path.join(plate, f)).removeAlpha().resize(w, h, { fit: 'fill' }).blur(Math.max(0.5, mm * k / 2)).png().toBuffer());
    const a = await (await read('painting.png')).raw().toBuffer(), b = await (await read('source.jpg')).raw().toBuffer(); let sum = 0;
    for (let i = 0; i < w * h; i++) { const p = rgb2lab(a[3 * i], a[3 * i + 1], a[3 * i + 2]), t = rgb2lab(b[3 * i], b[3 * i + 1], b[3 * i + 2]); sum += Math.hypot(p[0] - t[0], p[1] - t[1], p[2] - t[2]); }
    out.push(+(sum / (w * h)).toFixed(2));
  }
  return { byScaleMm: Object.fromEntries(settings.scoreMm.map((mm, i) => [mm, out[i]])), score: +(out.reduce((x, y) => x + y, 0) / out.length).toFixed(2) };
}
