// L4b's catalogue of the original (open-book/catalogue/build.py, schema "l4b-catalogue 1"): regions at three nested
// levels, reserves, marks (ridges, spots, edges) and drawing lines, each with an id and in sheet millimetres. This
// module finds or builds a subject's catalogue, lays it in the session's folder, turns ids a script names into
// millimetres before the script is checked, and after a whole-sheet look lists the catalogued forms the proof lacks.
// The stroke geometry (brushFor, strokesOf, edgeAsRidge) is the one L4B Auto writes its marks with
// (open-book/l4b-auto-marks.mjs in the l4b-auto branch): one fixed setting for every subject.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import sharp from 'sharp';

export const CATALOGUE_SCHEMA = 'l4b-catalogue 1';
export const CATALOGUE_FOLDER = 'open-book/catalogue';

/** One setting for every subject: how a catalogued mark is written with the kit's brushes. */
export const MARK_STROKES = Object.freeze({
  kitMm: [1.2, 3, 5, 7, 10],     // rigger, then rounds
  leastWidthMm: 0.57,            // about the rigger's tip
  firmPressure: 0.6,
  mostPasses: 3,                 // strokes side by side for one mark, at most
  taper: 0.7,                    // pressure at a long stroke's ends, as a share of its middle
  mostStrokeMm: 70,              // a longer mark is laid as several strokes
  leastStrokeMm: 0.5,
  edgeWidthMm: [0.45, 1.2],      // an edge or drawing line is restated by a thin stroke just inside its dark side
});

/** One setting for every subject: which catalogued forms a proof is checked for, and when one counts as missing. */
export const MISSING = Object.freeze({
  leastSalience: 0.12,           // marks under this are the original's broken texture and are not listed one by one
  leastContrastL: 4,             // a mark this close to its surround in the original (L*, at the proof's size) is not judged
  missingShare: 0.35,            // the proof holds less than this share of the mark's contrast: missing
  weakShare: 0.65,               // less than this: weak
  regionLevels: [1, 2],
  regionLeastMm2: 40,
  regionDE: 8,                   // a region whose mean colour is this far from the original's (delta E) is listed
  reserveDL: 6,                  // a reserve this much darker than the original (L*) is listed as covered
  listMost: { marks: 120, regions: 40, reserves: 30 },
});

const r2 = v => +v.toFixed(2);
const lengthOf = P => { let s = 0; for (let i = 1; i < P.length; i++) s += Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]); return s; };
const isId = v => typeof v === 'string' && /^[a-z]\d+$/.test(v);

/**
 * The script's brush names for the mark brushes, by width in mm ({1.2: 'rigger', 3: 'r3', ...}): a round of the
 * script's own `brushes` with that width, else a brush added under the name `mark<mm>` (`added` holds those).
 */
export function kitNames(brushes = {}, kitMm = MARK_STROKES.kitMm) {
  const names = {}, added = {};
  for (const mm of kitMm) {
    const hit = Object.entries(brushes ?? {}).find(([, b]) => b?.widthMm === mm && (b.shape ?? 'round') === 'round');
    if (hit) names[mm] = hit[0];
    else { const name = `mark${String(mm).replace('.', 'p')}`; names[mm] = name; added[name] = { shape: 'round', widthMm: mm }; }
  }
  return { names, added };
}

/** The kit brush for a mark of this width, how many strokes side by side lay it, and their pressure (a round lays width W (0.25 + 0.75 p)). */
export function brushFor(widthMm, kit = MARK_STROKES.kitMm, S = MARK_STROKES) {
  const w = Math.max(S.leastWidthMm, widthMm), firm = 0.25 + 0.75 * S.firmPressure;
  const W = [...kit].sort((a, b) => b - a).find(k => k * firm <= w) ?? Math.min(...kit);
  const passes = Math.max(1, Math.min(S.mostPasses, Math.ceil((w - 1e-6) / W))), each = w / passes;
  return { brushMm: W, passes, pressure: Math.max(passes > 1 || W * firm <= w ? S.firmPressure : 0.05, Math.min(1, (each / W - 0.25) / 0.75)), eachMm: Math.max(each, W * firm) };
}

const aside = (P, off) => (off ? P.map((q, i) => { const a = P[Math.max(0, i - 1)], b = P[Math.min(P.length - 1, i + 1)], dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1; return [q[0] + dy / l * off, q[1] - dx / l * off]; }) : P);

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

/** An edge mark or a drawing line as the thin stroke that restates it, moved onto its dark side. */
export function edgeAsRidge(mark, S = MARK_STROKES) {
  const w = Math.max(S.edgeWidthMm[0], Math.min(S.edgeWidthMm[1], mark.width_mm ?? mark.softness_mm ?? S.edgeWidthMm[0])), sgn = mark.dark_side === 'right' ? -1 : 1, P = mark.path, k = 3;
  const path = P.map((q, i) => {
    const a = P[Math.max(0, i - k)], b = P[Math.min(P.length - 1, i + k)], dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1;
    return [q[0] + sgn * dy / l * w * 0.6, q[1] - sgn * dx / l * w * 0.6];
  });
  return { ...mark, kind: 'ridge', width_mm: w, path };
}

/** One mark as written strokes: [{brush: <name>, points: [[x, y, pressure], ...]}]. `sheet` {widthMm, heightMm}; `names` kitNames().names. */
export function strokesOf(mark0, sheet, names, S = MARK_STROKES) {
  const mark = (mark0.kind === 'edge' || mark0.kind == null) && mark0.path?.length >= 2 && mark0.dark_side ? edgeAsRidge(mark0, S) : mark0;
  const kit = Object.keys(names).map(Number), width = mark.width_mm ?? mark.softness_mm ?? S.leastWidthMm;
  const { brushMm, pressure, passes, eachMm } = brushFor(width, kit, S), brush = names[brushMm];
  const inSheet = ([x, y]) => [Math.max(0.2, Math.min(sheet.widthMm - 0.2, x)), Math.max(0.2, Math.min(sheet.heightMm - 0.2, y))];
  const offsets = Array.from({ length: passes }, (_, i) => (i - (passes - 1) / 2) * eachMm * 0.85);
  if (mark.kind === 'spot' || !mark.path || mark.path.length < 2 || lengthOf(mark.path) < S.leastStrokeMm) {
    const c = mark.center ?? mark.path[Math.floor(mark.path.length / 2)], len = Math.max(S.leastStrokeMm, Math.min(mark.length_mm ?? 0, 2 * width)) / 2;
    const a = mark.path?.length >= 2 ? Math.atan2(mark.path.at(-1)[1] - mark.path[0][1], mark.path.at(-1)[0] - mark.path[0][0]) : ((c[0] * 7.31 + c[1] * 3.17) * 2.399963) % Math.PI;
    return offsets.map(off => {
      const cx = c[0] - Math.sin(a) * off, cy = c[1] + Math.cos(a) * off, p0 = inSheet([cx - Math.cos(a) * len, cy - Math.sin(a) * len]), p1 = inSheet([cx + Math.cos(a) * len, cy + Math.sin(a) * len]);
      return { brush, points: [[r2(p0[0]), r2(p0[1]), r2(pressure)], [r2(p1[0]), r2(p1[1]), r2(pressure * 0.9)]] };
    });
  }
  return offsets.flatMap(off => pieces(aside(mark.path, off).map(inSheet), S.mostStrokeMm).map(P => {
    const long = P.length >= 4 && lengthOf(P) >= 4 * width;
    return { brush, points: P.map((q, i) => [r2(q[0]), r2(q[1]), r2(Math.max(0.05, pressure * (long && (i === 0 || i === P.length - 1) ? S.taper : 1)))]) };
  }));
}

/** Every catalogued item by id: Map id -> {type: 'region' | 'reserve' | 'mark' | 'drawing', item}. */
export function catalogueIndex(cat) {
  const by = new Map();
  for (const [key, type] of [['regions', 'region'], ['reserves', 'reserve'], ['marks', 'mark'], ['drawing', 'drawing']]) for (const item of cat[key] ?? []) by.set(item.id, { type, item });
  return by;
}

/** Whether a script names catalogue ids anywhere. */
export function namesCatalogue(script) {
  const any = v => (Array.isArray(v) ? v : v == null ? [] : [v]).some(isId);
  return (script?.passages ?? []).some(p => any(p.shapes) || any(p.reserve) || p.marks != null || (Array.isArray(p.strokes) && p.strokes.some(s => isId(s?.along)))) || (script?.lights ?? []).some(l => any(l?.shapes));
}

/**
 * A script whose passages name catalogue ids, with the ids turned into millimetres: a region or reserve id in `shapes`
 * joins the passage's `regions` (its holes join `reserveRegions`), one in `reserve` joins `reserveRegions`, a
 * passage's `marks` (mark and drawing ids) become written strokes after any it already has, a stroke's `along` with
 * a mark id follows that mark's path, and a light's `shapes` ids become its regions. Traced-shape numbers are left
 * for resolveNumbered (study-shapes.mjs). Throws, naming the passage, for an id the catalogue does not hold. The
 * script given is not altered. A mark's strokes name the script's own round of the width they need; a width the script
 * has no brush for is added to its `brushes` as `mark<mm>`, when a mark uses it. `opts` {sheet: {widthMm, heightMm}}.
 */
export function resolveCatalogue(script, cat, { sheet }) {
  if (!namesCatalogue(script)) return script;
  const { names, added } = kitNames(script.brushes), used = new Set();
  const laid = (m, who) => { const list = strokesOf(m, sheet, names); for (const st of list) used.add(st.brush); return list; };
  const by = catalogueIndex(cat), listOf = v => (Array.isArray(v) ? v : [v]);
  const get = (id, who, types) => { const hit = by.get(id); if (!hit) throw new Error(`painting script, ${who}: there is no "${id}" in ${CATALOGUE_FOLDER}/catalogue.json`); if (!types.includes(hit.type)) throw new Error(`painting script, ${who}: "${id}" is a ${hit.type}; this field takes ${types.join(' or ')} ids`); return hit.item; };
  const areas = (ids, who) => ids.map(id => { const a = get(id, who, ['region', 'reserve']); if (!(a.polygon?.length >= 3)) throw new Error(`painting script, ${who}: "${id}" has no outline to use`); return a; });
  const split = v => { const all = listOf(v); return [all.filter(isId), all.filter(x => !isId(x))]; };
  const passages = (script.passages ?? []).map(p => {
    const who = `passage ${p.id ?? '?'}`, out = { ...p };
    if (p.shapes != null) {
      const [ids, rest] = split(p.shapes);
      if (ids.length) {
        const found = areas(ids, who), holes = found.flatMap(a => (a.holes ?? []).filter(h => h.length >= 3));
        out.regions = [...(p.regions ?? (p.region?.length ? [p.region] : [])), ...found.map(a => a.polygon)]; delete out.region;
        if (holes.length) out.reserveRegions = [...(out.reserveRegions ?? []), ...holes];
        if (rest.length) out.shapes = rest; else delete out.shapes;
      }
    }
    if (p.reserve != null) {
      const [ids, rest] = split(p.reserve);
      if (ids.length) { out.reserveRegions = [...(out.reserveRegions ?? []), ...areas(ids, who).map(a => a.polygon)]; if (rest.length) out.reserve = rest; else delete out.reserve; }
    }
    let strokes = Array.isArray(p.strokes) ? p.strokes.map(s => {
      if (!isId(s?.along)) return s;
      const { along, ...st } = s, m = get(along, who, ['mark', 'drawing']), one = strokesOf({ ...m, width_mm: Math.min(m.width_mm ?? m.softness_mm ?? 1, MARK_STROKES.leastWidthMm) }, sheet, names)[0], own = st.brush ? null : laid(m, who)[0].brush;
      return { ...st, points: one.points.map(q => (st.pressure != null ? [q[0], q[1]] : q)), ...(own ? { brush: own } : {}) };
    }) : p.strokes;
    if (p.marks != null) {
      if (!Array.isArray(p.marks) || !p.marks.every(isId)) throw new Error(`painting script, ${who}: "marks" is a list of mark or drawing ids from ${CATALOGUE_FOLDER}/catalogue.json`);
      if (p.strokes != null && !Array.isArray(p.strokes)) throw new Error(`painting script, ${who}: "marks" goes with written strokes or none, never with a stroke count`);
      if (p.kind === 'wash' || p.kind === 'lines' || p.kind === 'erase') throw new Error(`painting script, ${who}: "marks" are written strokes; the passage's kind is "strokes", "touches" or "lift"`);
      strokes = [...(strokes ?? []), ...p.marks.flatMap(id => laid(get(id, who, ['mark', 'drawing']), who))];
      delete out.marks;
    }
    if (strokes !== undefined) out.strokes = strokes;
    return out;
  });
  const lights = (script.lights ?? []).flatMap(l => {
    if (l?.shapes == null) return [l];
    const [ids, rest] = split(l.shapes), { shapes, ...own } = l;
    return [...areas(ids, 'a light').map(a => ({ ...own, region: a.polygon })), ...(rest.length ? [{ ...own, shapes: rest }] : [])];
  });
  const extra = Object.fromEntries(Object.entries(added).filter(([name]) => used.has(name)));
  return { ...script, ...(Object.keys(extra).length ? { brushes: { ...(script.brushes ?? {}), ...extra } } : {}), passages, ...(script.lights ? { lights } : {}) };
}

// ---- the catalogue on disk --------------------------------------------------------------------------------------

/** A catalogue read and checked against the subject's original: null when the file is absent or is of another picture. */
export function readCatalogue(dir, sourceSha256) {
  const file = path.join(dir, 'catalogue.json');
  if (!fs.existsSync(file)) return null;
  const cat = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (cat.schema !== CATALOGUE_SCHEMA) throw new Error(`L4b catalogue: ${file} has schema ${cat.schema}, not ${CATALOGUE_SCHEMA}`);
  return cat.source?.sha256 === sourceSha256 ? cat : null;
}

/**
 * The subject's catalogue: found already built under `found` (a folder of <subject id>/catalogue.json) when it is of
 * this original, else built into `out` with build.py. Returns {dir, catalogue, built, seconds}.
 */
export function catalogueFor({ root, python, spec, sourceAbs, sourceSha256, out, found = null, env = process.env }) {
  const kept = found ? path.join(path.resolve(found), spec.id) : null, t0 = Date.now();
  if (kept) { const cat = readCatalogue(kept, sourceSha256); if (cat) return { dir: kept, catalogue: cat, built: false, seconds: 0 }; }
  const had = readCatalogue(out, sourceSha256);
  if (had) return { dir: out, catalogue: had, built: false, seconds: 0 };
  fs.mkdirSync(out, { recursive: true });
  execFileSync(python, [path.join(root, 'harness/open-book/catalogue/build.py'), '--image', sourceAbs, '--width-mm', String(spec.sheet.widthMm), '--cells', String(spec.sheet.cells), '--out', out], { cwd: root, env, stdio: ['ignore', 'ignore', 'pipe'], maxBuffer: 1 << 26 });
  const cat = readCatalogue(out, sourceSha256);
  if (!cat) throw new Error(`L4b catalogue: build.py wrote no catalogue of this original in ${out}`);
  return { dir: out, catalogue: cat, built: true, seconds: Math.round((Date.now() - t0) / 1000) };
}

const hex = rgb => (Array.isArray(rgb) ? '#' + rgb.map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('') : '');
const centreOf = it => it.center ?? (it.path?.length ? it.path[Math.floor(it.path.length / 2)] : it.polygon?.length ? [it.polygon.reduce((a, q) => a + q[0], 0) / it.polygon.length, it.polygon.reduce((a, q) => a + q[1], 0) / it.polygon.length] : [0, 0]);
const boxOf = P => { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const [x, y] of P) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); } return [x0, y0, x1, y1].map(v => Math.round(v)); };

/** The catalogue's tables as text a program or a person reads: {regions, reserves, marks, drawing} as CSV. */
export function catalogueTables(cat) {
  const row = list => list.join(',') + '\n';
  const regions = row(['id', 'level', 'parent', 'x0', 'y0', 'x1', 'y1', 'area_mm2', 'colour', 'L', 'a', 'b', 'texture_strength']) + (cat.regions ?? []).map(r => row([r.id, r.level, r.parent ?? '', ...boxOf(r.polygon), r.area_mm2, hex(r.mean_rgb), ...(r.mean_lab ?? ['', '', '']), r.texture?.strength ?? ''])).join('');
  const reserves = row(['id', 'kind', 'x0', 'y0', 'x1', 'y1', 'area_mm2', 'colour', 'L']) + (cat.reserves ?? []).map(r => row([r.id, r.kind ?? '', ...boxOf(r.polygon), r.area_mm2, hex(r.mean_rgb), r.mean_lab?.[0] ?? ''])).join('');
  const marks = row(['id', 'kind', 'polarity', 'x', 'y', 'length_mm', 'width_mm', 'colour', 'surround', 'contrast_de', 'salience', 'region']) + (cat.marks ?? []).map(m => { const c = centreOf(m); return row([m.id, m.kind, m.polarity, r2(c[0]), r2(c[1]), m.length_mm ?? '', m.width_mm ?? '', hex(m.rgb), hex(m.surround_rgb), m.contrast_de ?? '', m.salience ?? '', m.region ?? '']); }).join('');
  const drawing = row(['id', 'source', 'level', 'x', 'y', 'length_mm', 'softness_mm', 'contrast_de', 'dark_side', 'salience', 'mark']) + (cat.drawing ?? []).map(d => { const c = centreOf(d); return row([d.id, d.source ?? '', d.level ?? '', r2(c[0]), r2(c[1]), d.length_mm ?? '', d.softness_mm ?? '', d.contrast_de ?? '', d.dark_side ?? '', d.salience ?? '', d.mark ?? '']); }).join('');
  return { regions, reserves, marks, drawing };
}

/** The catalogue laid in the session's folder (`book`: <folder>/open-book/catalogue). Returns the names written. */
export function writeCatalogueBook(from, book, cat) {
  fs.mkdirSync(book, { recursive: true });
  const names = [];
  const put = (name, data) => { fs.mkdirSync(path.dirname(path.join(book, name)), { recursive: true }); fs.writeFileSync(path.join(book, name), data); names.push(name); };
  // the path of the original on this machine is not the session's business
  put('catalogue.json', JSON.stringify({ ...cat, source: { ...cat.source, path: 'open-book/original.png' } }));
  for (const [name, text] of Object.entries(catalogueTables(cat))) put(`${name}.csv`, text);
  for (const f of ['flat_1.png', 'flat_2.png', 'flat_3.png']) if (fs.existsSync(path.join(from, f))) put(f, fs.readFileSync(path.join(from, f)));
  const over = path.join(from, 'overlays');
  if (fs.existsSync(over)) for (const f of fs.readdirSync(over).sort()) if (/\.(jpg|png)$/.test(f)) put(`overlays/${f}`, fs.readFileSync(path.join(over, f)));
  return names;
}

// ---- what a proof lacks -----------------------------------------------------------------------------------------

const lin = v => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
const g3 = t => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
const rgb2lab = (r, g, b) => { const R = lin(r), G = lin(g), B = lin(b), fx = g3((0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047), fy = g3(0.2126 * R + 0.7152 * G + 0.0722 * B), fz = g3((0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883); return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)]; };

async function labImage(input, w, h) {
  const { data } = await sharp(input).removeAlpha().resize(w, h, { fit: 'fill' }).raw().toBuffer({ resolveWithObject: true });
  const n = w * h, L = new Float32Array(n), A = new Float32Array(n), B = new Float32Array(n);
  for (let i = 0; i < n; i++) { const c = rgb2lab(data[3 * i], data[3 * i + 1], data[3 * i + 2]); L[i] = c[0]; A[i] = c[1]; B[i] = c[2]; }
  return { w, h, L, A, B };
}

/** Mean of planes over a polygon with holes (even-odd), polygon in cells. [count, ...means]. */
function meanIn(polys, w, h, planes) {
  let y0 = Infinity, y1 = -Infinity; for (const P of polys) for (const q of P) { y0 = Math.min(y0, q[1]); y1 = Math.max(y1, q[1]); }
  const sums = planes.map(() => 0); let n = 0;
  for (let y = Math.max(0, Math.ceil(y0)); y <= Math.min(h - 1, Math.floor(y1)); y++) {
    const xs = [];
    for (const P of polys) for (let i = 0, j = P.length - 1; i < P.length; j = i++) { const [xi, yi] = P[i], [xj, yj] = P[j]; if ((yi > y) !== (yj > y)) xs.push((xj - xi) * (y - yi) / (yj - yi) + xi); }
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) for (let x = Math.max(0, Math.ceil(xs[k])); x <= Math.min(w - 1, Math.floor(xs[k + 1])); x++) { n++; for (let c = 0; c < planes.length; c++) sums[c] += planes[c][y * w + x]; }
  }
  return [n, ...sums.map(s => (n ? s / n : NaN))];
}

const median = list => { const s = [...list].sort((a, b) => a - b); return s.length ? s[s.length >> 1] : NaN; };

/** Points every `step` mm along a mark with the unit normal there: [[x, y, nx, ny], ...]. A spot gives its centre and four directions. */
function samples(m, step = 0.5) {
  if (!(m.path?.length >= 2) || m.kind === 'spot') { const c = centreOf(m); return [[c[0], c[1], 1, 0], [c[0], c[1], 0, 1]]; }
  const out = [];
  for (let i = 1; i < m.path.length; i++) {
    const [ax, ay] = m.path[i - 1], [bx, by] = m.path[i], l = Math.hypot(bx - ax, by - ay); if (!l) continue;
    const n = Math.max(1, Math.ceil(l / step)), nx = (by - ay) / l, ny = -(bx - ax) / l;
    for (let k = 0; k < n; k++) out.push([ax + (bx - ax) * k / n, ay + (by - ay) * k / n, nx, ny]);
  }
  return out.length ? out : [[...centreOf(m), 1, 0]];
}

/**
 * The catalogued forms a proof lacks. `proof`: the dried whole sheet (a PNG buffer or file); `original`: the
 * subject's file. Both are read at the proof's size, so a mark finer than the proof's cells is judged as that size
 * shows it. A mark's contrast is its lightness on the path against its surround on both sides; a mark the proof holds
 * less than MISSING.missingShare of is missing, less than weakShare weak. An edge is judged across its two sides.
 * Regions and reserves are judged by mean colour. Returns {data, text}.
 */
export async function missingForms({ catalogue: cat, proof, original, S = MISSING }) {
  const meta = await sharp(proof).metadata(), w = meta.width, h = meta.height, k = w / cat.sheet.width_mm;
  const P = await labImage(proof, w, h), O = await labImage(original, w, h);
  const at = (img, x, y) => { const xi = Math.max(0, Math.min(w - 1, Math.round(x * k - 0.5))), yi = Math.max(0, Math.min(h - 1, Math.round(y * k - 0.5))); return img.L[yi * w + xi]; };
  const marks = [];
  let judged = 0, present = 0, weightedJudged = 0, weightedWeak = 0, weightedMissing = 0;
  for (const m of cat.marks ?? []) {
    if ((m.salience ?? 0) < S.leastSalience) continue;
    const width = Math.max(m.width_mm ?? 0.5, 1 / k), off = width / 2 + Math.max(1, width), edge = m.kind === 'edge';
    const contrast = img => median(samples(m).map(([x, y, nx, ny]) => {
      const a = at(img, x + nx * off, y + ny * off), b = at(img, x - nx * off, y - ny * off);
      // an edge: one side against the other (the dark side is left of travel unless it says right); a ridge or spot: surround less the mark
      return edge ? (m.dark_side === 'right' ? a - b : b - a) : (a + b) / 2 - at(img, x, y);
    }));
    const co = contrast(O), cp = contrast(P), sign = edge ? 1 : m.polarity === 'light' ? -1 : 1, want = sign * co, got = sign * cp;
    if (!(want >= S.leastContrastL)) continue;
    const weight = want * Math.sqrt(Math.max(0.5, (m.length_mm ?? 1) * (m.width_mm ?? 0.5)));
    judged++; weightedJudged += weight;
    const share = got / want;
    if (share >= S.weakShare) { present++; continue; }
    const state = share < S.missingShare ? 'missing' : 'weak';
    if (state === 'missing') weightedMissing += weight; else weightedWeak += weight;
    const c = centreOf(m);
    marks.push({ id: m.id, kind: m.kind, polarity: m.polarity, state, at: [r2(c[0]), r2(c[1])], lengthMm: m.length_mm ?? null, widthMm: m.width_mm ?? null, colour: hex(m.rgb), salience: m.salience, originalContrastL: r2(want), proofContrastL: r2(got), share: r2(Math.max(-9, share)) });
  }
  marks.sort((a, b) => (a.state === b.state ? b.salience - a.salience : a.state === 'missing' ? -1 : 1));
  const cells = poly => poly.map(([x, y]) => [x * k - 0.5, y * k - 0.5]);
  const regions = [];
  for (const r of cat.regions ?? []) {
    if (!S.regionLevels.includes(r.level) || (r.area_mm2 ?? 0) < S.regionLeastMm2 || !(r.polygon?.length >= 3)) continue;
    const polys = [r.polygon, ...(r.holes ?? [])].map(cells), [n, pl, pa, pb] = meanIn(polys, w, h, [P.L, P.A, P.B]), [, ol, oa, ob] = meanIn(polys, w, h, [O.L, O.A, O.B]);
    if (!n) continue;
    const dE = Math.hypot(pl - ol, pa - oa, pb - ob);
    if (dE >= S.regionDE) regions.push({ id: r.id, level: r.level, box: boxOf(r.polygon), areaMm2: Math.round(r.area_mm2), original: hex(r.mean_rgb), dL: r2(pl - ol), dA: r2(pa - oa), dB: r2(pb - ob), dE: r2(dE), weight: dE * Math.sqrt(r.area_mm2) });
  }
  regions.sort((a, b) => b.weight - a.weight);
  const reserves = [];
  for (const r of cat.reserves ?? []) {
    if (!(r.polygon?.length >= 3)) continue;
    const polys = [r.polygon, ...(r.holes ?? [])].map(cells), [n, pl] = meanIn(polys, w, h, [P.L]), [, ol] = meanIn(polys, w, h, [O.L]);
    if (n && ol - pl >= S.reserveDL) reserves.push({ id: r.id, kind: r.kind ?? null, box: boxOf(r.polygon), areaMm2: Math.round(r.area_mm2), darkerByL: r2(ol - pl), weight: (ol - pl) * Math.sqrt(r.area_mm2) });
  }
  reserves.sort((a, b) => b.weight - a.weight);
  const data = { format: 'l4b-missing-forms 1', settings: S, proofCells: [w, h], marks: { judged, present, weak: marks.filter(m => m.state === 'weak').length, missing: marks.filter(m => m.state === 'missing').length, weightedJudged: r2(weightedJudged), weightedWeak: r2(weightedWeak), weightedMissing: r2(weightedMissing), list: marks }, regions: regions.map(({ weight, ...r }) => r), reserves: reserves.map(({ weight, ...r }) => r) };
  const word = v => (v > 0 ? 'too light' : 'too dark');
  const text = [
    `MISSING FORMS: catalogued forms of the original that this proof lacks (ids from ${CATALOGUE_FOLDER}/catalogue.json; places in mm).`,
    `Marks of salience ${S.leastSalience} and up: ${judged} judged at this proof's size, ${present} present, ${data.marks.weak} weak, ${data.marks.missing} missing.`,
    '',
    `Marks (most salient first; the first ${S.listMost.marks} of ${marks.length}; all are in missing-forms.json):`,
    ...marks.slice(0, S.listMost.marks).map(m => `  ${m.id.padEnd(6)} ${m.state.padEnd(7)} ${m.polarity} ${m.kind} at ${m.at[0]}, ${m.at[1]}${m.lengthMm ? `, ${m.lengthMm} mm long` : ''}${m.widthMm ? `, ${m.widthMm} mm wide` : ''}, ${m.colour}; contrast ${m.originalContrastL} L in the original, ${m.proofContrastL} here`),
    '',
    `Regions whose mean colour is ${S.regionDE} or more (delta E) from the original (levels ${S.regionLevels.join(' and ')}; the first ${S.listMost.regions} of ${regions.length}):`,
    ...regions.slice(0, S.listMost.regions).map(r => `  ${r.id.padEnd(6)} level ${r.level}, box ${r.box.join(', ')}, ${r.areaMm2} mm2, original ${r.original}: ${Math.abs(r.dL)} L ${word(r.dL)}, a ${r.dA > 0 ? '+' : ''}${r.dA}, b ${r.dB > 0 ? '+' : ''}${r.dB} (delta E ${r.dE})`),
    '',
    `Reserves (the original's lights) this proof covered by ${S.reserveDL} L or more (the first ${S.listMost.reserves} of ${reserves.length}):`,
    ...reserves.slice(0, S.listMost.reserves).map(r => `  ${r.id.padEnd(6)} box ${r.box.join(', ')}, ${r.areaMm2} mm2: ${r.darkerByL} L darker than the original`),
    '',
  ].join('\n');
  return { data, text };
}
