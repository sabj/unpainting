// A subject by name: its record in SUBJECTS.json becomes everything one painting needs (source, sheet, opening
// drawing, the registered studies with their roles and floors, labels, named SAM forms, the record's painter
// options), with this run's --set values laid over it. Every value that differs from the record is listed in
// `deviations`, and every pinned input is checked against its sha256 before anything runs.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SHEET_RULE, standardSheet } from './sheet-rule.mjs';
import { realSizeOf } from './real-size.mjs';
import { DRAWING_STYLES, DEFAULT_DRAWING_STYLE, AS_DRAWN, defaultDrawingStyle } from './drawing-style.mjs';
import { registeredStudies } from '../prepare/registered-studies.mjs';
import { sourceLine, decideLine } from './line-decision.mjs';

/** Roles of the studies of a wash plan, coarse to fine, in plain words. */
const ROLES = ['block-in (the broad shapes)', 'middle study (later washes)', 'fine study (details and accents)'];
/** --set keys this module reads; every other key is a paint-plate option (command.mjs). */
const SUBJECT_KEYS = new Set(['drawing', 'drawingstyle', 'drawingorder', 'width', 'sheetmm', 'masks', 'floors']);
const STUDY_KEY = /^study([1-9])\.([a-z]+)$/;
/** A study setting for one named form, by the form's number in its receipt: form3.study1.clusters. */
const FORM_KEY = /^form([1-9][0-9]{0,2})\.study([1-9])\.([a-z]+)$/;
/** When the drawing is laid (the painter's --drawing): before the washes, before and after, after, or not at all. */
const DRAWING_ORDERS = ['first', 'both', 'last', 'none'];
const isSubjectKey = k => SUBJECT_KEYS.has(k) || STUDY_KEY.test(k) || FORM_KEY.test(k);

/** Where SUBJECTS.json is: $UNPAINT_SUBJECTS, else repo data/SUBJECTS.json, else Scratch/unpainting-033 in the home folder. */
const REPO_SUBJECTS = path.resolve(fileURLToPath(new URL('../data/SUBJECTS.json', import.meta.url)));
export function registryPath(env = process.env) {
  if (env.UNPAINT_SUBJECTS) return path.resolve(env.UNPAINT_SUBJECTS);
  if (fs.existsSync(REPO_SUBJECTS)) return REPO_SUBJECTS;
  return path.resolve(path.join(os.homedir(), 'Scratch', 'unpainting-033', 'SUBJECTS.json'));
}

/** Where the reviewed named-form receipts are: $UNPAINT_FORMS, else the folder named-forms beside SUBJECTS.json. */
export function formsPath(registry, env = process.env) {
  return path.resolve(env.UNPAINT_FORMS || path.join(registry.base, 'named-forms'));
}

/** The opening drawings this version paints with in place of the registry's (tracked here; the registry is shared with other versions). */
const DRAWING_OVERLAY = path.resolve(fileURLToPath(new URL('./drawing-overlay.json', import.meta.url)));

/**
 * Lay the overlay's drawings over the registry's records, in place: each entry names the subject, the stem the registry
 * must still hold (`from`), and the stem and pinned files to use instead. A subject the registry lacks is left alone;
 * a record whose stem is not `from` is an error, as is an entry that does not pin both files.
 */
export function applyDrawingOverlay(subjects, overlay) {
  const pinned = (o, what) => {
    if (!o?.stem || !(o.files?.length === 2) || o.files.some(f => !f.path || !/^[0-9a-f]{64}$/.test(f.sha256))) throw new Error(`drawing overlay: ${what} needs a stem and its two files, each with a sha256`);
    return { stem: o.stem, files: o.files.map(f => ({ path: f.path, sha256: f.sha256 })) };
  };
  for (const o of overlay.drawings ?? []) {
    const rec = subjects.find(s => s.id === o.id);
    if (!rec) continue;
    if (o.sourceSha256 && rec.source?.sha256 !== o.sourceSha256) throw new Error(`drawing overlay: subject ${o.id}'s measured source changed`);
    const vec = rec.inputs?.drawingVectors;
    if (vec?.stem !== o.from) throw new Error(`drawing overlay: subject ${o.id} draws from ${vec?.stem}, the overlay replaces ${o.from}`);
    // a record kept at the registry's own stem (an older drawing, not restated) has no stem of its own in the overlay: its pinned files stand
    const main = o.stem ? pinned(o, `subject ${o.id}`) : { stem: vec.stem, files: vec.files };
    // the source's measured line, and what Auto decides from it (line-decision.mjs): recomputed here from the record, never taken on trust
    const line = o.line ? { ...o.line } : null, decision = line ? decideLine(sourceLine(rec.class ?? { value: line.value, strength: line.strength, lineColour: line.colour }, line)) : null;
    if (line && rec.class && (rec.class.value !== line.value || (rec.class.strength ?? null) !== (line.strength ?? null) || (rec.class.lineColour ?? null) !== (line.colour ?? null))) throw new Error(`drawing overlay: subject ${o.id}'s recorded source line (${line.value}) is not the registry's class (${rec.class.value})`);
    if (decision && decision.kind !== 'none' && !o.drawn && !o.prepare) throw new Error(`drawing overlay: subject ${o.id}'s source shows a ${decision.kind} line and no as-drawn stem is pinned for it`);
    if (o.drawn && (!decision || decision.kind === 'none' || o.drawn.share !== decision.share || o.drawn.density !== decision.density)) throw new Error(`drawing overlay: subject ${o.id}'s as-drawn stem was weighed at ${o.drawn.density} marks at ${o.drawn.share}; the source's line decides ${decision ? `${decision.density} at ${decision.share}` : 'nothing'}`);
    // the styles pinned beside it: an ink drawing's etched one, and the one weighed to the source (for a source with no line the registry's own, never laid)
    const named = { ...(o.etched ? { etched: pinned(o.etched, `subject ${o.id}'s etched style`) } : {}), ...(o.drawn ? { [AS_DRAWN]: pinned(o.drawn, `subject ${o.id}'s as-drawn style`) } : decision ? { [AS_DRAWN]: main } : {}) };
    const styles = Object.keys(named).length ? { [DEFAULT_DRAWING_STYLE]: main, ...named } : null;
    rec.inputs = { ...rec.inputs, drawingVectors: { ...vec, ...main, ...(styles ? { styles, defaultStyle: defaultDrawingStyle(styles), decision } : {}) } };
  }
  return subjects;
}

export function loadRegistry(file = registryPath(), overlayFile = DRAWING_OVERLAY) {
  if (!fs.existsSync(file)) throw new Error(`no subject list at ${file} (set UNPAINT_SUBJECTS to its SUBJECTS.json)`);
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(doc.subjects)) throw new Error(`${file}: no "subjects" list`);
  if (overlayFile) applyDrawingOverlay(doc.subjects, JSON.parse(fs.readFileSync(overlayFile, 'utf8')));
  return { file, base: path.dirname(file), subjects: doc.subjects };
}

/** A record's options ("--name", "value", ...) as ordered [name, value] pairs. */
export function optionPairs(flat) {
  const pairs = [];
  for (let i = 0; i < flat.length; i += 2) {
    if (!String(flat[i]).startsWith('--') || flat[i + 1] === undefined) throw new Error(`record options: expected --name value pairs, got ${flat.slice(i, i + 2).join(' ')}`);
    pairs.push([flat[i].slice(2), String(flat[i + 1])]);
  }
  return pairs;
}

/**
 * The run's inputs for one subject. `sets` are [key, value] pairs; `variant` is an entry of variants.json
 * ({why, set}) or null. Reads no file but the registry already loaded: checkInputs does the reading.
 */
export function resolveSubject(registry, id, { sets = [], variant = null, variantName = null, formsDir = null } = {}) {
  const rec = registry.subjects.find(s => s.id === id || s.name === id);
  if (!rec) throw new Error(`no subject "${id}" in ${registry.file}. Subjects: ${registry.subjects.map(s => s.id).join(', ')}`);
  const abs = p => path.resolve(registry.base, p);
  const all = new Map([...Object.entries(variant?.set ?? {}), ...sets]);
  const deviations = [], say = (what, now, record) => deviations.push({ what, now: String(now), record: String(record) });
  const cells = rec.sheet?.cellsAcross?.full, mm = rec.sheet?.widthMm, vec = rec.inputs?.drawingVectors;
  if (!(cells > 0) || !(mm > 0) || !rec.source?.path || !vec?.stem) throw new Error(`subject ${rec.id}: the record lacks a source, sheet, drawing vectors or studies`);

  // the sheet: a record registered under the one-area rule (sheet-rule.mjs) must carry that rule's numbers for its
  // picture; a record registered before it keeps the sheet it was registered with, and the run's block says so
  const underRule = rec.sheet.rule === SHEET_RULE;
  if (underRule) {
    const std = standardSheet(rec.source.px ?? []);
    if (std.cells !== cells || Math.abs(std.widthMm - mm) > 0.005) throw new Error(`subject ${rec.id}: the record says its sheet follows the one-area rule (${SHEET_RULE}) but holds ${cells} cells, ${mm} mm across; the rule gives ${std.cells} cells, ${std.widthMm} mm for a ${rec.source.px.join(' x ')} px picture. Register it again`);
  }
  const sheet = { widthMm: mm, cells };
  if (all.has('width')) { const v = Number(all.get('width')); if (!Number.isInteger(v) || v < 16) throw new Error('--set width: whole cells across'); if (v !== cells) say('cells across', v, cells); sheet.cells = v; }
  if (all.has('sheetmm')) { const v = Number(all.get('sheetmm')); if (!(v > 0)) throw new Error('--set sheetmm: millimetres across'); if (v !== mm) say('sheet width (mm)', v, mm); sheet.widthMm = v; }
  const [pw, ph] = rec.source.px ?? [];
  sheet.rows = pw > 0 && ph > 0 ? Math.round(sheet.cells * ph / pw) : null;
  sheet.heightMm = sheet.rows ? +(sheet.widthMm * ph / pw).toFixed(2) : null;
  sheet.cellMm = +(sheet.widthMm / sheet.cells).toFixed(4);
  sheet.rule = underRule ? SHEET_RULE : 'as registered, before the one-area rule';

  // the drawing's style (drawing-style.mjs): "as drawn" (weighed to what the source draws) where the source's line was measured, else
  // "pen and wash" (the registry's own drawing), or the one named. A named style the subject has no drawing for is an error, never the default drawing in its place.
  const styleName = all.get('drawingstyle') ?? null;
  if (styleName && !DRAWING_STYLES.includes(styleName)) throw new Error(`--set drawingstyle: one of ${DRAWING_STYLES.join(', ')} (got "${styleName}")`);
  const theDefault = vec.defaultStyle ?? DEFAULT_DRAWING_STYLE, chosen = styleName ?? theDefault;
  const styled = vec.styles?.[chosen] ?? null;
  if (chosen !== DEFAULT_DRAWING_STYLE && !styled) throw new Error(`subject ${rec.id}: no "${chosen}" drawing is pinned for it (styles pinned: ${Object.keys(vec.styles ?? {}).join(', ') || 'none'})`);
  if (styled && chosen !== theDefault) say('drawing style', chosen, theDefault);
  const explicitDrawing = all.has('drawing');
  const of = styled ?? vec, stem = all.get('drawing') ?? of.stem, own = !explicitDrawing && stem === of.stem, pinnedMatch = stem === of.stem;
  if (!own && (stem !== of.stem || (chosen === AS_DRAWN && vec.decision))) say('opening drawing', stem, of.stem);
  const drawing = {
    stem, abs: abs(stem), fittedSheetMm: pinnedMatch ? vec.fittedSheetMm ?? vec.sheetMm ?? null : null,
    ...(own && vec.styles ? { style: chosen, styles: Object.keys(vec.styles) } : {}),
    ...(own && chosen === AS_DRAWN && vec.decision ? { decision: vec.decision } : {}),
    files: pinnedMatch ? of.files.map(f => ({ path: f.path, abs: abs(f.path), sha256: f.sha256 }))
      : ['lines', 'vectors'].map(k => ({ path: `${stem}-${k}.json`, abs: abs(`${stem}-${k}.json`), sha256: null })),
  };

  const ranked = registeredStudies(rec);
  const floors = all.has('floors') ? all.get('floors').split(',').map(Number) : null;
  if (floors && (floors.length !== ranked.length || floors.some(v => !(v >= 0)))) throw new Error(`--set floors: ${ranked.length} numbers (mm2), one for each study`);
  const studies = ranked.map((s, i) => {
    const floorMm2 = floors ? floors[i] : s.minArea ?? null;
    if (floors && floors[i] !== s.minArea) say(`study ${i + 1} floor (mm2)`, floors[i], s.minArea);
    return { path: s.path, abs: abs(s.path), sha256: s.sha256, kind: s.kind ?? null, role: ROLES[i] ?? `study ${i + 1}`, floorMm2, read: {} };
  });
  for (const [k, v] of all) {
    const m = STUDY_KEY.exec(k); if (!m) continue;
    const st = studies[Number(m[1]) - 1];
    if (!st) throw new Error(`--set ${k}: the subject has ${studies.length} studies`);
    if (!(Number(v) >= 0)) throw new Error(`--set ${k}: a number`);
    st.read[m[2]] = Number(v); say(`study ${m[1]} ${m[2]}`, v, 'the planner default');
  }
  // a study setting for one named form (the form's number in the receipt the run reads): its own value inside that form
  for (const [k, v] of all) {
    const m = FORM_KEY.exec(k); if (!m) continue;
    const st = studies[Number(m[2]) - 1];
    if (!st) throw new Error(`--set ${k}: the subject has ${studies.length} studies`);
    if (!(Number(v) >= 0)) throw new Error(`--set ${k}: a number`);
    st.forms ??= {}; (st.forms[m[1]] ??= {})[m[3]] = Number(v); say(`study ${m[2]} ${m[3]} in named form ${m[1]}`, v, 'the study\'s own setting');
  }

  const labels = rec.labels?.path ? { path: rec.labels.path, abs: abs(rec.labels.path), sha256: rec.labels.sha256, count: rec.labels.count ?? null } : null;
  // named SAM forms, in this order: --set masks=<receipt.json> (none: no forms), then <forms folder>/<id>/receipt.json
  // when it is there (checkInputs looks), then none
  const asked = all.get('masks') ?? null;
  const masks = asked === 'none' ? { receipt: null, from: 'off' }
    : asked ? { receipt: path.resolve(asked), from: 'set' }
      : { receipt: path.join(formsDir ?? formsPath(registry), rec.id, 'receipt.json'), from: 'folder' };
  if (asked) say('named forms', asked === 'none' ? 'none (turned off)' : asked, 'the reviewed receipt in the named-forms folder');

  const options = optionPairs([...(rec.options?.common ?? []), ...(rec.options?.line ?? []), ...(rec.options?.paper ?? [])]);
  if (all.has('drawingorder')) {
    const v = all.get('drawingorder'), at = options.findIndex(([k]) => k === 'drawing'), was = at >= 0 ? options[at][1] : 'first';
    if (!DRAWING_ORDERS.includes(v)) throw new Error(`--set drawingorder: one of ${DRAWING_ORDERS.join(', ')}`);
    if (v !== was) say('when the drawing is laid', v, was);
    if (at >= 0) options[at] = ['drawing', v]; else options.push(['drawing', v]);
  }
  // what Auto decided from the source's line (line-decision.mjs), unless the run names its own drawing or its own order or ink
  const decided = drawing.decision ?? null;
  if (decided && !all.has('drawingorder')) {
    if (decided.kind === 'none') {
      const at = options.findIndex(([k]) => k === 'drawing'); if (at >= 0) options[at] = ['drawing', 'none']; else options.push(['drawing', 'none']);
      // The inherited vector-fill switch has no consumer without a drawing; strict CLI runs must still exit cleanly.
      const fill = options.findIndex(([k]) => k === 'inkfill'); if (fill >= 0) options.splice(fill, 1);
    }
  }
  if (decided && decided.kind !== 'none') {
    if (!all.has('outlinemedium')) options.push(['outlinemedium', decided.kind === 'ink' ? 'ink' : 'graphite']);
    if (!all.has('inkhue')) options.push(['inkhue', 'profile']);
  }
  if (decided?.inkProfile && !all.has('inkprofile')) options.push(['inkprofile', decided.inkProfile]);
  return {
    id: rec.id, name: rec.name ?? rec.id, variant: variantName, variantWhy: variant?.why ?? null, registry: registry.file, use: rec.use ?? null,
    source: { path: rec.source.path, abs: abs(rec.source.path), sha256: rec.source.sha256, px: rec.source.px ?? null },
    sheet, realSize: realSizeOf(rec), drawing, studies, labels, masks, deviations, studySeed: rec.studySeed?.chosen ?? null,
    options,
    otherSets: [...all].filter(([k]) => !isSubjectKey(k)),
  };
}

const sha256 = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/**
 * Read every input of the spec and check it against its pinned sha256. Throws one error naming every missing file and
 * every mismatch. Fills in the hash of each unpinned file (a drawing that is not the record's) and the named forms.
 */
export function checkInputs(spec, { hash = sha256, exists = fs.existsSync, readJson = f => JSON.parse(fs.readFileSync(f, 'utf8')) } = {}) {
  const faults = [];
  const check = (what, f) => {
    if (!exists(f.abs)) { faults.push(`missing ${what}: ${f.abs}`); return; }
    const got = hash(f.abs);
    if (f.sha256 && got !== f.sha256) faults.push(`${what} changed: ${f.abs} is sha256 ${got.slice(0, 12)}, the record pins ${f.sha256.slice(0, 12)}`);
    if (!f.sha256) f.unpinnedSha256 = got;
  };
  check('source', spec.source);
  spec.drawing.files.forEach(f => check('drawing file', f));
  spec.studies.forEach((s, i) => {
    if (!s.sha256) faults.push(`study_${i + 1} has no registered checksum: ${s.path}`);
    check(`study ${i + 1}`, s);
  });
  if (spec.labels) check('labels', spec.labels);
  // Absence is an author decision. A missing expected receipt cannot silently change the planner.
  if (spec.masks?.from === 'off') spec.masks = { ...spec.masks, none: 'turned off by --set masks=none', receipt: null };
  const m = spec.masks?.receipt ? spec.masks : null;
  if (m) {
    if (!exists(m.receipt)) faults.push(`missing named-forms receipt: ${m.receipt}`);
    else {
      const r = readJson(m.receipt);
      m.mask = path.resolve(path.dirname(m.receipt), r.mask?.path ?? '');
      m.review = path.join(path.dirname(m.receipt), 'review.jpg'); if (!exists(m.review)) m.review = null;
      m.labels = r.labels?.path ? path.resolve(path.dirname(m.receipt), r.labels.path) : null;
      m.forms = (r.forms ?? []).map(f => ({ id: f.id, name: f.name, kind: f.kind }));
      if (r.schema !== 'named-sam-v1') faults.push(`named forms: ${m.receipt} is not a named-sam-v1 receipt`);
      else if (!exists(m.mask)) faults.push(`missing named-forms mask: ${m.mask}`);
      else if (hash(m.mask) !== r.mask.sha256) faults.push(`named-forms mask changed: ${m.mask} does not match its receipt`);
      if (r.source?.sha256 && r.source.sha256 !== spec.source.sha256) faults.push(`named forms: ${m.receipt} was made from another source (sha256 ${r.source.sha256.slice(0, 12)})`);
      m.labelsMatch = !spec.labels || !r.labels?.sha256 ? null : r.labels.sha256 === spec.labels.sha256;
    }
  }
  if (faults.length) throw new Error(`subject ${spec.id}: inputs do not match the record\n  ${faults.join('\n  ')}`);
  return spec;
}
