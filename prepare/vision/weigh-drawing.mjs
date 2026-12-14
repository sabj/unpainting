// The "as drawn" drawing: a subject's prepared drawing weighed to what its SOURCE draws (harness/line-decision.mjs).
// Each registry subject's source picture is measured once by prepare/vision/classify-medium.py (its line class, density and
// contrast); the decision rule turns that into a drawing: none (nothing is laid), or every submitted stroke at the measured contrast. New stems are written next to the old ones,
// <stem>-asdrawn-052-v1-vectors.json and -lines.json (a -v3 stem's version follows the style); no existing file is changed.
//
//   node prepare/vision/weigh-drawing.mjs <SUBJECTS.json> <measure folder> --measure      measure each subject's source (CPU, once)
//   node prepare/vision/weigh-drawing.mjs <SUBJECTS.json> <measure folder> [--write]      list / write the weighed stems
//   node prepare/vision/weigh-drawing.mjs <SUBJECTS.json> <measure folder> --overlay <base overlay.json>
//        print drawing-overlay.json: the base entries (restate-pencil-dark.mjs --overlay) with each subject's measured line and weighed stem
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { sheetColour, WHITE_SHEET } from '../../src/planner/config/paper-colour.mjs';
import { sourceLine, decideLine, WEIGHT } from '../../harness/line-decision.mjs';
import { strengthFor } from '../../harness/drawing-strength.mjs';
import { segPythonFor } from '../../harness/run.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const LONG = 1200;                                              // the classifier's picture size (long side, px)

/**
 * True when a stroke traces a photo/scan mat border or spans out-of-bounds across opposite sheet edges:
 * - >= 80% of points sit within the outer 4% margin along one side and run mostly parallel to that edge, OR
 * - a 2-point stroke jumps across opposite out-of-bounds sides of the sheet.
 */
export function isFrameBorderStroke(stroke, sheetMm, heightMm) {
  const pts = stroke?.path;
  if (!Array.isArray(pts) || pts.length < 2 || !(sheetMm > 0) || !(heightMm > 0)) return false;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  let nL = 0, nR = 0, nT = 0, nB = 0;
  const mX = sheetMm * 0.04, mY = heightMm * 0.04;
  for (let i = 0; i < pts.length; i++) {
    const x = pts[i][0], y = pts[i][1];
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
    if (x <= mX) nL++;
    if (x >= sheetMm - mX) nR++;
    if (y <= mY) nT++;
    if (y >= heightMm - mY) nB++;
  }
  if (pts.length === 2 && ((x0 < 0 && x1 > sheetMm) || (y0 < 0 && y1 > heightMm))) return true;
  const n = pts.length, dx = x1 - x0, dy = y1 - y0;
  const horizEdge = Math.max(nT, nB) / n >= 0.80 && dx >= sheetMm * 0.04 && dy <= heightMm * 0.04;
  const vertEdge = Math.max(nL, nR) / n >= 0.80 && dy >= heightMm * 0.04 && dx <= sheetMm * 0.04;
  return horizEdge || vertEdge;
}


export const weighedStem = stem => `${stem.endsWith('-v3') ? stem.slice(0, -3) : stem}-asdrawn-052-v1`;
export const weighedKeep = d => `as drawn: ${d.kind}, ${d.density} marks per 1000 px at ${d.share} of the fitted darkness (all submitted geometry retained)`;

/** The closed outline of a stroke: its path offset to either side by half its width (mm), as the painter rasterises a laid stroke. */
export function ringOf(path, widths) {
  const n = path.length, left = [], right = [];
  for (let i = 0; i < n; i++) {
    const a = path[Math.max(0, i - 1)], b = path[Math.min(n - 1, i + 1)], dx = b[0] - a[0], dy = b[1] - a[1], d = Math.hypot(dx, dy) || 1, h = (widths[i] ?? 0) / 2;
    left.push([+(path[i][0] - dy / d * h).toFixed(3), +(path[i][1] + dx / d * h).toFixed(3)]); right.push([+(path[i][0] + dy / d * h).toFixed(3), +(path[i][1] - dx / d * h).toFixed(3)]);
  }
  return [...left, ...right.reverse()];
}

/**
 * Joins strokes that the fitter cut one from the next into the continuous line they were: where one stroke's end lies within `gap` mm of
 * another's end and the direction of the line agrees (within `angle` degrees) the two become one stroke. A pen line is continuous; the fitted
 * fragments are not, and laid one by one they read as dashes. Only strokes of one medium are joined; the nearest pairs join first, each end once.
 */
export function chain(strokes, gap = 1.5, angle = 40) {
  const cos = Math.cos(angle * Math.PI / 180), ok = s => !s.fill && s.part !== 'fill' && s.path?.length >= 2;
  const out = (s, tail) => { const p = s.path, n = p.length, k = Math.min(4, n - 1), a = tail ? p[n - 1 - k] : p[k], b = tail ? p[n - 1] : p[0], dx = b[0] - a[0], dy = b[1] - a[1], d = Math.hypot(dx, dy) || 1; return [dx / d, dy / d]; };
  const pt = (s, tail) => tail ? s.path[s.path.length - 1] : s.path[0];
  const idx = strokes.map((s, i) => i).filter(i => ok(strokes[i])), grid = new Map(), key = (x, y) => `${Math.floor(x / gap)},${Math.floor(y / gap)}`;
  for (const i of idx) for (const tail of [false, true]) { const q = pt(strokes[i], tail), k = key(q[0], q[1]); (grid.get(k) ?? grid.set(k, []).get(k)).push([i, tail]); }
  const links = [];
  for (const i of idx) for (const tail of [false, true]) {
    const q = pt(strokes[i], tail), o1 = out(strokes[i], tail), cx = Math.floor(q[0] / gap), cy = Math.floor(q[1] / gap);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (const [j, jt] of grid.get(`${cx + dx},${cy + dy}`) ?? []) {
      if (j <= i || strokes[j].medium !== strokes[i].medium) continue;
      const r = pt(strokes[j], jt), d = Math.hypot(r[0] - q[0], r[1] - q[1]); if (d > gap) continue;
      const o2 = out(strokes[j], jt);                                   // the line leaves i along o1 and enters j against o2
      if (-(o1[0] * o2[0] + o1[1] * o2[1]) < cos) continue;
      links.push({ d, i, it: tail, j, jt });
    }
  }
  links.sort((x, y) => x.d - y.d);
  const end = new Map(), root = new Map(idx.map(i => [i, i])), find = i => { while (root.get(i) !== i) { root.set(i, root.get(root.get(i))); i = root.get(i); } return i; };
  for (const l of links) {
    const a = `${l.i}:${l.it}`, b = `${l.j}:${l.jt}`; if (end.has(a) || end.has(b) || find(l.i) === find(l.j)) continue;
    end.set(a, [l.j, l.jt]); end.set(b, [l.i, l.it]); root.set(find(l.i), find(l.j));
  }
  const seen = new Set(), result = [];
  for (const i of idx) {
    if (seen.has(i)) continue;
    const free = [false, true].find(t => !end.has(`${i}:${t}`)); if (free === undefined) continue;
    // walk from this free end through the links
    let cur = i, entry = free, path = [], widths = [], dark = 0, fit = 0, len = 0, n = 0;
    for (;;) {
      seen.add(cur); const s = strokes[cur], p = entry ? [...s.path].reverse() : s.path, w = entry ? [...(s.widths ?? [])].reverse() : (s.widths ?? []);
      path.push(...p); widths.push(...w); dark += (s.dark ?? 0) * p.length; fit += (s.fitDark ?? s.dark ?? 0) * p.length; len += p.length; n++;
      const nx = end.get(`${cur}:${!entry}`); if (!nx) break;
      cur = nx[0]; entry = nx[1] === true;                                 // enter the next stroke at the linked end
    }
    const first = strokes[i];
    result.push(n === 1 ? first : { ...first, path, widths, outline: [ringOf(path, widths)], dark: dark / len, ...(first.fitDark != null ? { fitDark: fit / len } : {}), joinedFrom: n });
  }
  const left = strokes.filter((s, i) => !ok(s));
  return [...result, ...left];
}

const lengthMm = p => { let n = 0; for (let i = 1; i < p.length; i++) n += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]); return n; };

/** The measurements the classifier wrote for a source (classify-medium.py <id>.json): the numbers the decision rule reads. */
export const measuredOf = rec => ({ density: rec.measurements?.line_density, contrast: rec.measurements?.line_contrast, penDensity: rec.measurements?.pen_density, ...(rec.paperRGB ? { paperRGB: rec.paperRGB } : {}) });

/**
 * The weighed drawing: only the strokes the decision keeps are in it, each graphite or ink as it was at `share` of its fitted
 * darkness (an ink stroke without one, of the darkness it was drawn at), and the document says it is `chosen`, so the painter
 * lays exactly these (drawing-default.mjs: a drawing that was chosen is laid as chosen; its own `drop` tags and importance rule
 * do not add strokes back).
 * @param geometry { sheetMm, heightMm }  the sheet the strokes are in
 */
export function weigh(doc, decision, geometry, w = {}) {
  if (decision.kind === 'none') throw new Error('weigh: a source with no line has no drawing to weigh (none is laid)');
  const o = { ...WEIGHT, ...w }, scale = LONG / Math.max(geometry.sheetMm, geometry.heightMm);
  const ink = decision.kind === 'ink';
  // Optical strength and medium may change; submitted geometry is never filtered here.
  const selected = [];
  let laid = 0;
  for (const s of doc.strokes) {
    const isFillStroke = Boolean(s.fill || s.part === 'fill');
    const strokeMedium = ink ? (s.medium === 'graphite' ? 'graphite' : 'ink') : 'graphite';
    const len = isFillStroke ? 0 : lengthMm(s.path ?? []);
    // Graphite strokes already tagged with restrained pencil darkness in `s.dark`
    // (tag-medium.py LAYIN_DARK) keep that calibrated load in both ink+graphite
    // and graphite-only drawings, instead of restoring the raw black `s.fitDark` trace.
    // Record `submittedDark` so reweighing a weighed drawing stays idempotent.
    const isLayinGraphite = ink && strokeMedium === 'graphite';
    const restrained = s.submittedDark > 0
      ? s.submittedDark
      : (strokeMedium === 'graphite' && s.dark > 0 && (!(s.fitDark > 0) || s.dark < s.fitDark) ? s.dark : null);
    const base = isLayinGraphite
      ? (restrained ?? (s.fitDark > 0 ? Math.min(o.pencilVisibleCap, s.fitDark * 0.35) : null))
      : restrained != null
        ? restrained
        : (s.fitDark > 0 ? s.fitDark : (s.dark ?? 0));
    if (!(base >= 0)) throw Error('weigh: invalid fitted darkness');
    const { inkBy, drop, ...rest } = s;
    selected.push({ ...rest, medium: strokeMedium, fitDark: base, ...(restrained != null ? { submittedDark: restrained } : {}) });
    laid += len * scale;
  }
  if (!selected.length) throw new Error('weigh: the submitted drawing has no strokes');
  const cap = decision.darkCap ?? o.darkCap;
  const maxShare = decision.maxShare ?? null;
  const calStrokes = ink ? selected.filter(s => s.medium !== 'graphite') : selected;
  const prepDoc = { ...doc, ...geometry, strokes: calStrokes.length ? calStrokes : selected };
  let strength;
  if (decision.contrast == null) {
    strength = { share: decision.share };
  } else if (ink && !calStrokes.length) {
    strength = { share: decision.contrast === 0 ? 0 : 1, predictedContrast: 0 };
  } else if (geometry.nativeWidth) {
    strength = strengthFor(prepDoc, decision, { paperRGB: geometry.paperRGB, cap, maxShare, nativeWidth: geometry.nativeWidth, nativeHeight: geometry.nativeHeight, allowDeferred: true });
  } else {
    try {
      strength = strengthFor(prepDoc, decision, { paperRGB: geometry.paperRGB, cap, maxShare });
    } catch (e) {
      if (!/cannot be resolved|no resolved line footprint/.test(e.message)) throw e;
      const prepW = Math.round(LONG * geometry.sheetMm / Math.max(geometry.sheetMm, geometry.heightMm));
      const prepH = Math.round(LONG * geometry.heightMm / Math.max(geometry.sheetMm, geometry.heightMm));
      strength = strengthFor(prepDoc, decision, { paperRGB: geometry.paperRGB, cap, maxShare, nativeWidth: prepW, nativeHeight: prepH, allowDeferred: true });
    }
  }
  const graphiteCap = o.pencilVisibleCap ?? WEIGHT.pencilVisibleCap;
  const strokes = selected.map(s => {
      const isLayinGraphite = ink && s.medium === 'graphite';
      const dark = isLayinGraphite
        ? Math.min(graphiteCap, s.fitDark * (decision.contrast == null ? strength.share : 1))
        : Math.min(cap, s.fitDark * strength.share);
      return { ...s, dark };
    });
  return { ...doc, medium: ink ? 'ink' : 'pencil', chosen: 'as drawn: weighed to what the source draws', weighed: { kind: decision.kind, ...(decision.strength ? { lineStrength: decision.strength } : {}), darkCap: cap, ...(maxShare != null ? { maxShare } : {}), share: strength.share, strength, contrast: decision.contrast, density: decision.density, kept: strokes.length, laidPxAt1200: Math.round(laid), why: decision.why }, mediumMap: { ...(doc.mediumMap ?? {}), keep: weighedKeep(decision) }, strokes };
}

/** The decision for a registry record and its measured numbers. */
export const decisionFor = (rec, measured) => decideLine(sourceLine(rec.class, measured));

/** The stems to write: one for each distinct source stem of a registry subject whose source shows a line. */
export function planWeighed(subjects, base, measures) {
  const out = new Map(), at = (stem, k) => path.resolve(base, `${stem}-${k}.json`), exists = stem => fs.existsSync(at(stem, 'vectors')) && fs.existsSync(at(stem, 'lines'));
  for (const s of subjects) {
    const was = s.inputs?.drawingVectors?.stem; if (!was || !s.class?.value) continue;
    const m = measures[s.id]; if (!m && s.class.value !== 'none') throw new Error(`${s.id}: its source has not been measured (--measure)`);
    const decision = decisionFor(s, m ?? {}); if (decision.kind === 'none') continue;
    const from = was;
    if (!exists(from)) throw new Error(`${s.id}: missing submitted drawing ${from}`);
    const prior = out.get(from);
    if (prior) { if (prior.decision.share !== decision.share || prior.decision.density !== decision.density) throw new Error(`${s.id} and ${prior.id} share the drawing ${from} but their sources read differently`); prior.ids.push(s.id); continue; }
    const doc = JSON.parse(fs.readFileSync(at(from, 'vectors'), 'utf8'));
    const geometry = { sheetMm: Number(doc.sheetMm), paperRGB: decision.paperRGB, heightMm: Number(doc.heightMm ?? (s.source?.px?.length === 2 ? doc.sheetMm * s.source.px[1] / s.source.px[0] : NaN)) };
    if (!(geometry.sheetMm > 0 && geometry.heightMm > 0)) throw new Error(`${s.id}: the drawing ${from} has no sheet size`);
    const to = weighedStem(from);
    out.set(from, { id: s.id, ids: [s.id], stem: from, to, decision, geometry, from: { vectors: at(from, 'vectors'), lines: at(from, 'lines') }, into: { vectors: at(to, 'vectors'), lines: at(to, 'lines') } });
  }
  return [...out.values()];
}

/** Writes the weighed stems as new files; throws before writing anything if a source is missing or a target exists. */
export function writeWeighed(items) {
  const bad = items.flatMap(i => [[i.from.lines, !fs.existsSync(i.from.lines), 'missing'], [i.into.vectors, fs.existsSync(i.into.vectors), 'already exists'], [i.into.lines, fs.existsSync(i.into.lines), 'already exists']].filter(([, b]) => b).map(([f, , w]) => `${w}: ${f}`));
  if (bad.length) throw new Error(`weigh: nothing written\n  ${bad.join('\n  ')}`);
  const docs = items.map(i => { try { return weigh(JSON.parse(fs.readFileSync(i.from.vectors, 'utf8')), i.decision, i.geometry); } catch (e) { throw new Error(`weigh ${i.ids.join(',')} (${i.stem}): ${e.message}`); } });
  for (const [n, i] of items.entries()) {
    const doc = docs[n];
    fs.writeFileSync(i.into.vectors, JSON.stringify(doc), { flag: 'wx' });
    fs.copyFileSync(i.from.lines, i.into.lines, fs.constants.COPYFILE_EXCL);
    i.kept = doc.weighed.kept;
  }
  return items;
}

/**
 * The overlay: the base entries (restated and etched stems) with each subject's measured line and, where the source
 * shows one, its weighed stem pinned. A subject the base has no entry for gets one that leaves the registry's own drawing as the
 * "pen and wash" style. A source with no line gets its measurement only (nothing is laid).
 */
export function overlayWith(base, subjects, dir, measures) {
  const sha = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex'), at = (stem, k) => path.resolve(dir, `${stem}-${k}.json`);
  const pin = stem => ({ stem, files: ['lines', 'vectors'].map(k => ({ path: path.relative(dir, at(stem, k)), sha256: sha(at(stem, k)) })) });
  const byId = new Map(base.drawings.map(d => [d.id, { ...d }])), out = [];
  const items = planWeighed(subjects, dir, measures), byStem = new Map(items.map(i => [i.stem, i]));
  for (const s of subjects) {
    if (!s.class?.value || !s.inputs?.drawingVectors?.stem) continue;
    const m = measures[s.id], decision = decisionFor(s, m ?? {}), e = byId.get(s.id) ?? { id: s.id, from: s.inputs.drawingVectors.stem };
    const { layin, ...rest } = e;
    const line = { value: s.class.value, strength: s.class.strength ?? null, colour: s.class.lineColour ?? null, ...(m ? { density: m.density, contrast: m.contrast, penDensity: m.penDensity } : {}) };
    if (decision.kind !== 'none') {
      const it = byStem.get(rest.stem ?? rest.from) ?? byStem.get(rest.from);
      if (!it && !fs.existsSync(at(rest.stem ?? rest.from, 'vectors'))) continue;   // a subject whose drawing has not been made yet
      if (!it) throw new Error(`${s.id}: no weighed stem for ${rest.stem ?? rest.from}`);
      if (!fs.existsSync(at(it.to, 'vectors'))) throw new Error(`${s.id}: ${it.to} has not been written (--write)`);
      out.push({ ...rest, line, drawn: { ...pin(it.to), share: decision.share, density: decision.density } });
    } else out.push({ ...rest, line });
  }
  return { about: 'Opening drawings this version paints with in place of the registry\'s: the stems tag-medium.py --restate wrote, for an ink drawing its etched style, and for every subject the drawing weighed to what its source draws (prepare/vision/weigh-drawing.mjs; the rule is harness/line-decision.mjs).', drawings: out };
}

/** Measures each distinct source picture with classify-medium.py (CPU, once) into `dir`; returns { subject id: numbers }. */
export function measureAll(subjects, dataBase, dir, python = segPythonFor(root)) {
  fs.mkdirSync(dir, { recursive: true });
  const out = {};
  for (const s of subjects) {
    const img = s.class?.image ?? s.source?.path; if (!img || !s.class?.value) continue;
    const key = img.replace(/[^a-z0-9]+/gi, '_'), file = path.join(dir, `${key}.json`);
    if (!fs.existsSync(file)) execFileSync(python, [path.join(root, 'prepare/vision/classify-medium.py'), path.resolve(dataBase, img), '--id', key, '--out', dir, '--nocrops', '--labels', '/nonexistent'], { encoding: 'utf8' });
    out[s.id] = measuredOf(JSON.parse(fs.readFileSync(file, 'utf8')));
  }
  return out;
}

/** The numbers already measured into `dir` (no classifier run). */
export function measuredIn(subjects, dir) {
  const out = {};
  for (const s of subjects) {
    const img = s.class?.image ?? s.source?.path; if (!img || !s.class?.value) continue;
    const file = path.join(dir, `${img.replace(/[^a-z0-9]+/gi, '_')}.json`);
    if (fs.existsSync(file)) out[s.id] = measuredOf(JSON.parse(fs.readFileSync(file, 'utf8')));
  }
  return out;
}

/** Build the version-local measurement overlay from the original stems; never restate or replace them. */
export async function preparationOverlay(subjects, base, measures) {
  const drawings = [];
  for (const s of subjects) {
    if (!s.class?.value || !s.inputs?.drawingVectors?.stem) continue;
    const m = measures[s.id];
    if (!m) throw Error(`${s.id}: source line has not been measured`);
    const { data, info } = await sharp(path.resolve(base, s.source.path)).resize({ width: s.sheet.cellsAcross.full }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const opts = new Map([...(s.options?.common ?? []), ...(s.options?.paper ?? [])].reduce((a,v,i,all) => i%2 ? a : [...a,[v,all[i+1]]], []));
    const declared = opts.get('--paperrgb');
    // These are material measurements, made before painting. The default sheet is white unless source paper passes.
    const paperRGB = declared && !['auto','source'].includes(declared) ? declared.split(',').map(Number) : sheetColour(data,info.width,info.height).rgb ?? [...WHITE_SHEET];
    drawings.push({ id:s.id, from:s.inputs.drawingVectors.stem, sourceSha256:s.source.sha256, prepare:true,
      line:{ value:s.class.value, strength:s.class.strength??null, colour:s.class.lineColour??null, ...m, paperRGB } });
  }
  return { about:'Source-line measurements at 1200 px, pinned to original source hashes and 0.5.2 stems; chosen drawings are prepared before painting.', drawings };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), [registry, mdir] = args, flags = new Set(args.filter(a => a.startsWith('--')));
  if (!registry || !mdir) { console.error('usage: weigh-drawing.mjs <SUBJECTS.json> <measure folder> [--measure | --write | --prepare-overlay | --overlay <base.json>]'); process.exit(2); }
  const subjects = JSON.parse(fs.readFileSync(registry, 'utf8')).subjects;
  if (flags.has('--measure')) { const m = measureAll(subjects, path.dirname(registry), mdir); for (const [id, v] of Object.entries(m)) console.log(id, JSON.stringify(v)); process.exit(0); }
  const measures = measuredIn(subjects, mdir);
  if (flags.has('--prepare-overlay')) { console.log(JSON.stringify(await preparationOverlay(subjects, path.dirname(registry), measures), null, 1)); process.exit(0); }
  if (flags.has('--overlay')) { const base = JSON.parse(fs.readFileSync(args[args.indexOf('--overlay') + 1], 'utf8')); console.log(JSON.stringify(overlayWith(base, subjects, path.dirname(registry), measures), null, 1)); process.exit(0); }
  const items = planWeighed(subjects, path.dirname(registry), measures);
  if (flags.has('--write')) writeWeighed(items);
  for (const i of items) console.log(`${i.ids.join(',')}: ${path.basename(i.stem)} -> ${path.basename(i.to)}  ${i.decision.kind} density ${i.decision.density} share ${i.decision.share}${i.kept != null ? `, ${i.kept} strokes kept` : ''}`);
}
