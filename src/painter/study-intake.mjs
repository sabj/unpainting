import crypto, {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import {FORM_READ} from '../planner/coarse/form-read.mjs';
import {WHITE_PAPER_RGB} from '../planner/washes/sheet-tone.mjs';
import {valueTechnique} from '../planner/config/value-shared.mjs';
import {splitPlanEdit} from './script-exec.mjs';
import {access, readFile} from 'node:fs/promises';

// A block-in study registered to the sheet for the study wash plan (src/planner/coarse/study-washes.mjs). The study is
// an image of the whole subject, made from it by an image model; it is registered by its frame: scaled to the sheet's
// cells. A study whose shape differs from the sheet's by more than MOST_ASPECT is not the same picture and fails loudly.

const LEGACY_STUDY = /(?:^|[-_])study-s[1-4](?:[a-z]*L8)?(?:[-_.]|$)/i;
const isStudyRole = role => /^study(?:_[123]$|\b)/i.test(String(role ?? ''));
const MOST_ASPECT = 0.02;
const sha256Of = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const readJson = p => { try { return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : null; } catch { return null; } };
const realPath = f => { try { return fs.realpathSync(f); } catch { return path.resolve(f); } };

/** Check preparation provenance (sidecar, run/plate provenance, manifest.json, SUBJECTS.json) for known source derivatives. */
function sourceDerivativeReason(file, source, fileSha, sourceSha) {
  const realFile = realPath(file), realSource = realPath(source), base = path.basename(file), dir = path.dirname(realFile);
  const sameAsSource = (p, sha, baseDir) => (sha && sha === sourceSha) || (p && realPath(path.resolve(baseDir, p)) === realSource);
  const isStudyMeta = doc => isStudyRole(doc?.role) || isStudyRole(doc?.kind) || Boolean(doc?.made?.prompt);

  const sidecar = readJson(`${realFile}.json`);
  if (sidecar && !isStudyMeta(sidecar)) {
    const srcRef = sidecar.targetSHA256 ?? sidecar.sourceSha256 ?? sidecar.sourceSHA256 ?? null;
    if (/^source\b/i.test(String(sidecar.role ?? '')) || sidecar.kind === 'source'
      || sameAsSource(sidecar.derivedFrom ?? sidecar.source, srcRef, dir)) {
      return `recorded as a source derivative in ${path.basename(file)}.json`;
    }
  }

  if (/^source(?:[-.].+)?\.(?:png|jpe?g|webp)$/i.test(base)) {
    const checkDirs = [dir, ...(path.basename(dir) === 'inputs' ? [path.dirname(dir)] : [])];
    for (const d of checkDirs) {
      const prov = readJson(path.join(d, 'provenance.json'));
      if (prov && prov.targetSHA256 === sourceSha) return `recorded as a source derivative beside provenance.json`;
      const label = readJson(path.join(d, 'LABEL.json'));
      if (label && (label.targetSHA256 === sourceSha || label.source === sourceSha)) return `recorded as a source derivative beside LABEL.json`;
      const run = readJson(path.join(d, 'run.json'));
      if (run?.subject && sameAsSource(run.subject.sourceAbs ?? run.subject.source, run.subject.sourceSha256, d)) {
        return `recorded as a source derivative beside run.json`;
      }
    }
  }

  const candDirs = [];
  for (let cur = dir, depth = 0; depth <= 3; depth++) {
    candDirs.push(cur);
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }

  const checkRegistry = rf => {
    const reg = readJson(rf);
    if (!Array.isArray(reg?.subjects)) return undefined;
    const baseDir = path.dirname(rf);
    for (const s of reg.subjects) {
      const studies = Object.values(s.inputs?.studies ?? {});
      if (studies.some(st => st?.path && realPath(path.resolve(baseDir, st.path)) === realFile)) return null;
      const fileIsSubjSource = s.source && ((s.source.path && realPath(path.resolve(baseDir, s.source.path)) === realFile) || (s.source.sha256 && s.source.sha256 === fileSha));
      if (!fileIsSubjSource) continue;
      const cutSrc = s.cutFrom?.source ?? null;
      if (sameAsSource(s.source.path, s.source.sha256, baseDir) || sameAsSource(cutSrc, s.cutFrom?.sha256, baseDir)) {
        return `recorded as a subject source in SUBJECTS.json`;
      }
    }
    return undefined;
  };

  for (const d of candDirs) {
    const manifest = readJson(path.join(d, 'manifest.json'));
    if (manifest?.schema === 'unpaint-inputs@1' && Array.isArray(manifest.pictures)) {
      for (const pic of manifest.pictures) {
        const files = Array.isArray(pic.files) ? pic.files : [];
        if (!files.some(f => /^source\b/i.test(String(f.role ?? '')) && sameAsSource(f.path, f.sha256, d))) continue;
        if (files.some(f => isStudyRole(f.role) && f.path && realPath(path.resolve(d, f.path)) === realFile)) return null;
        if (files.some(f => /^source\b/i.test(String(f.role ?? '')) && ((f.path && realPath(path.resolve(d, f.path)) === realFile) || (f.sha256 && f.sha256 === fileSha)))) {
          return `recorded with role "source" in manifest.json`;
        }
      }
    }
    const regHit = checkRegistry(path.join(d, 'SUBJECTS.json'));
    if (regHit !== undefined) return regHit;
  }

  if (process.env.UNPAINT_SUBJECTS) {
    const regHit = checkRegistry(path.resolve(process.env.UNPAINT_SUBJECTS));
    if (regHit !== undefined) return regHit;
  }
  return null;
}
/** The settings a study of the wash plan takes after its file, as @name=value. */
export const STUDY_SETTINGS = Object.freeze(['clusters', 'join', 'shapes', 'formbrush', 'formbase', 'whites', 'round', 'keep', 'hue', 'lay', 'largest', 'lightest']);
/** ... and for one named form of the run, as @name#FORM=value (src/planner/coarse/form-read.mjs). */
const FORM_SETTINGS = Object.freeze([...new Set([...FORM_READ.first, ...FORM_READ.later])]);

/** The study at w x h, sRGB: {rgb, file, registered, fineRgb?, fineW?, fineH?}. */
// Intake only: rejects passing the target file itself (same path, identical file bytes, identical decoded pixels
// from a lossless re-encoding, or a known source derivative recorded by preparation provenance) as a prepared study,
// while accepting genuinely close prepared studies.
export async function assertIndependentStudy(file, source) {
  if (!source) return;
  if (realPath(file) === realPath(source))
    throw Error(`prepared input ${path.basename(file)} is the target file itself (identical to --image); supply a prepared study`);
  if (fs.existsSync(file) && fs.existsSync(source)) {
    const fileBytes = fs.readFileSync(file), sourceBytes = fs.readFileSync(source);
    if (fileBytes.equals(sourceBytes))
      throw Error(`prepared input ${path.basename(file)} is the target file itself (identical bytes to --image); supply a prepared study`);
    const provReason = sourceDerivativeReason(file, source, sha256Of(fileBytes), sha256Of(sourceBytes));
    if (provReason)
      throw Error(`prepared input ${path.basename(file)} is a source derivative (${provReason}); supply a prepared study`);
    const decode = f => sharp(f).flatten({ background: '#fff' }).toColourspace('srgb').removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const [a, b] = await Promise.all([decode(file), decode(source)]);
    if (a.info.width === b.info.width && a.info.height === b.info.height && a.data.equals(b.data))
      throw Error(`prepared input ${path.basename(file)} has identical pixels to the target (--image); supply a prepared study`);
  }
}

export async function loadStudy(file, w, h, { source = null } = {}) {
  if (LEGACY_STUDY.test(path.basename(file))) throw Error(`archived study filename ${path.basename(file)}: use the registered study levels`);
  if (!fs.existsSync(file)) throw Error(`--washplan: no study at ${file}`);
  await assertIndependentStudy(file, source);
  const meta = await sharp(file).metadata(), aspect = (meta.width / meta.height) / (w / h);
  if (Math.abs(aspect - 1) > MOST_ASPECT) throw Error(`--washplan: the study ${path.basename(file)} is ${meta.width} x ${meta.height}, not the sheet's shape (${w} x ${h}); it is not a study of this picture`);
  const { data } = await sharp(file).removeAlpha().toColourspace('srgb').resize(w, h, { fit: 'fill', kernel: 'lanczos3' }).raw().toBuffer({ resolveWithObject: true });
  let fine = null;
  if (meta.width > w) {
    const fineW = meta.width, fineH = Math.round(h * fineW / w);
    const { data: fdata } = await sharp(file).removeAlpha().toColourspace('srgb').resize(fineW, fineH, { fit: 'fill', kernel: 'lanczos3' }).raw().toBuffer({ resolveWithObject: true });
    fine = { fineRgb: new Uint8ClampedArray(fdata.buffer, fdata.byteOffset, fdata.length), fineW, fineH };
  }
  const level = /(?:^|-)(study_[123])\.png$/i.exec(path.basename(file))?.[1];
  return { ...(level ? { level } : {}), rgb: new Uint8ClampedArray(data.buffer, data.byteOffset, data.length), referenceRGB: WHITE_PAPER_RGB, file: path.basename(file), filePath: path.resolve(file), registered: `${meta.width} x ${meta.height} scaled to ${w} x ${h}`, ...(fine ?? {}) };
}

/**
 * The --washplan stack: "FILE[:MIN[:glaze]],..." coarse to fine (MIN: the least shape in mm2 a layer lays; glaze: the layer
 * is a few connected dark-and-cool glazes, not every shape the study adds), or with
 * "flat:" before it the same laid as plain flat fills (for comparison). Each study is registered to the sheet here and
 * to the first study in the plan. {studies: [{rgb, file, registered, minMm2}], flat}
 */
export async function loadStudies(spec, root, w, h, intake = {}) {
  if (spec.startsWith('flat:')) throw Error('--washplan: flat: reader was removed in 0.6');
  const flat = false, list = spec.split(',').filter(Boolean);
  if (!list.length) throw Error('--washplan: no study named');
  const studies = [];
  for (const item of list) {
    // "@name=value" after a study sets how it is read: clusters, join, shapes, formbrush, formbase, whites (study-washes.mjs READ), round, keep, hue
    // and "@name#FORM=value" sets it inside one named form of the run (FORM: its number): {forms: {FORM: {name: value}}}
    const [head, ...tune] = item.split('@'), read = {}, forms = {};
    for (const t of tune) {
      const [k, v] = t.split('='), [name, form] = k.split('#');
      if (form != null) { if (!/^[1-9][0-9]{0,2}$/.test(form) || !FORM_SETTINGS.includes(name) || !(Number(v) >= 0)) throw Error(`--washplan: unknown study setting for a form @${t}`); (forms[form] ??= {})[name] = Number(v); continue; }
      if (!STUDY_SETTINGS.includes(k) || !(Number(v) >= 0)) throw Error(`--washplan: unknown study setting @${t}`); read[k] = Number(v);
    }
    const m = /^(.*?)(?::(\d+(?:\.\d+)?))?(?::(glaze))?$/.exec(head), st = await loadStudy(path.resolve(root, m[1]), w, h, intake);
    studies.push({ ...st, minMm2: m[2] != null ? Number(m[2]) : null, mode: m[3] ?? 'add', read, ...(Object.keys(forms).length ? { forms } : {}) });
  }
  return { studies, flat };
}

// A delivery swatch measures missing film; it does not enlarge a brush's load.
// Spread that film over separate glaze sittings at no more than the prepared
// mixture's concentration. Parent washes and their soft charges recur together.

/** A sitting groups work; only an explicit wet move/session permits a wet base. */
export function passageNeedsDry({ technique, move, inSession = false, keepWet = false, scriptSitting = false }) {
  return scriptSitting || (!technique.intoWet && move !== 'beside damp' && !inSession && !keepWet);
}

/** Checkpoint labels are observations, never inferred from value or sitting changes. */
export function studyCheckpoint(layer, next, paper, { pass, expectedDry = false } = {}) {
  if (expectedDry && paper?.dry !== true) throw Error(`checkpoint after pass ${pass}: sheet is still wet after drying`);
  const boundary = layer._sitting ? layer._sitting !== next?._sitting : !next || layer.value !== next.value;
  const valueBoundary = !next || layer.value !== next.value;
  const state = paper?.dry === true ? 'dried' : 'wet';
  return {
    boundary, dry: paper?.dry === true,
    event: `sitting-${state === 'dried' ? 'dried' : 'complete-wet'}`,
    image: valueBoundary ? `value-band-${layer.value}-${state}.png` : boundary ? `sitting-${pass}-${state}.png` : null,
    imageMeaning: `native ${state}-sheet PNG at simulation cell resolution`,
    preview: valueBoundary || boundary ? `value-band-${layer.value}-pass-${pass}-reconstructed-preview.jpg` : null,
  };
}

export function glazeLoads(calibration) {
  if (!(calibration > 0) || !Number.isFinite(calibration)) throw Error('glaze delivery must be positive and finite');
  const sittings = Math.ceil(calibration);
  return { sittings, share: 1 / sittings, concentration: calibration / sittings };
}

export function prepareStudyLoads(layers, instrumentOf) {
  const readings = new Map(), counts = new Map(), shapes = new Map();
  for (const l of layers) for (const sh of l.shapes) {
    if (!l._sitting) continue;
    const T = valueTechnique(sh._valuePlan), r = instrumentOf(T, sh);
    // By-group readings are needed when a passage contains several brush sizes.
    const calibration = Math.max(r.cal, ...[...(r.byGroup?.values() ?? [])].map(g => g.cal), r.graded?.all > 0 ? 1 / r.graded.all : 0);
    readings.set(sh, { calibration, swatch: r });
    counts.set(sh, glazeLoads(calibration).sittings);
    shapes.set(sh._valuePlan.id, sh);
  }
  const leader = new Map([...counts.keys()].map(sh => [sh, sh]));
  const find = sh => { let root = sh; while (leader.get(root) !== root) root = leader.get(root); while (leader.get(sh) !== sh) { const next = leader.get(sh); leader.set(sh, root); sh = next; } return root; };
  const join = (a, b) => leader.set(find(a), find(b));
  for (const sh of counts.keys()) if (sh._valuePlan.dampParent) {
    const parent = shapes.get(sh._valuePlan.dampParent);
    if (!parent) throw Error('glaze schedule lost a soft accent parent');
    join(sh, parent);
  }
  for (const l of layers) if (l._sitting) {
    const units = new Map(); let base = null;
    for (const sh of l.shapes) {
      const vp = sh._valuePlan;
      if (vp.unit != null) { units.set(vp.unit, sh); base = sh; }
      else if (base && vp.kind === 'charge' && vp.move === 'wet on wet') join(sh, base);
    }
    for (const sh of units.values()) for (const id of sh._valuePlan.softNeighbors ?? []) if (units.has(id)) join(sh, units.get(id));
  }
  // Only real damp dependencies share a glaze count. A bin may also contain
  // disjoint washes, which need no extra water because another wash has detail.
  const most = new Map();
  for (const [sh, count] of counts) most.set(find(sh), Math.max(most.get(find(sh)) ?? 0, count));
  for (const sh of counts.keys()) counts.set(sh, most.get(find(sh)));
  const out = [], record = [];
  for (let start = 0; start < layers.length;) {
    const sitting = layers[start]._sitting;
    if (!sitting) { out.push(layers[start++]); continue; }
    let end = start + 1;
    while (end < layers.length && layers[end]._sitting === sitting) end++;
    let rounds = 1;
    for (let i = start; i < end; i++) for (const sh of layers[i].shapes) rounds = Math.max(rounds, counts.get(sh));
    for (let round = 0; round < rounds; round++) for (let i = start; i < end; i++) {
      const l = layers[i], list = [];
      for (const sh of l.shapes) {
        const count = counts.get(sh);
        if (round >= count) continue;
        // Keep the lazy passage-mask accessors; each glaze can free its own mask.
        const copy = Object.defineProperties({}, Object.getOwnPropertyDescriptors(sh));
        copy._loadShare = 1 / count;
        copy._valuePlan = { ...sh._valuePlan, sitting: `${sitting}/glaze-${round + 1}`, glazeRound: round + 1, glazeCount: count };
        list.push(copy);
        if (round === 0) record.push({ intent: sh._valuePlan.id, parent: sh._valuePlan.dampParent ?? null, ...readings.get(sh), sittings: count, loadShare: 1 / count });
      }
      if (list.length) out.push({ ...l, shapes: list, _sitting: `${sitting}/glaze-${round + 1}` });
    }
    start = end;
  }
  return { layers: out, record };
}

// The automatic wash palette answers the colours the painter will actually lay, not a separate source image.
// Explicit --palettefrom still takes precedence in plan.mjs; scripts have their own authored colour route.

export async function paletteStudy(spec, root, w, h) {
  const [, washPlan] = splitPlanEdit(spec);
  if (!washPlan || washPlan === 'required' || washPlan.startsWith('script:')) return null;
  const { studies } = await loadStudies(washPlan, root, w, h);
  const last = studies.at(-1);
  return { rgb: last.rgb, file: last.file, referenceRGB: last.referenceRGB };
}

// Load once at intake, even with --palettefrom: an explicit palette cannot bypass
// study validation. Script/drawing-only inputs have declared pans and a blank ground.
export async function preparedPaintingInputs({ spec, root, w, h, source, paletteFrom = '', drawingOnly = false }) {
  const [, washPlan] = splitPlanEdit(spec === 'required' ? '' : spec);
  const script = washPlan?.startsWith('script:');
  if (!washPlan && !drawingOnly) throw Error('no wash plan: supply an independent --washplan study');
  const stack = washPlan && !script ? await loadStudies(washPlan, root, w, h, { source }) : null;
  const rgb = stack?.studies.at(-1).rgb ?? new Uint8ClampedArray(w * h * 3).fill(255);
  const palette = paletteFrom ? await preparedColourReference(path.resolve(root, paletteFrom), w, h, source) : stack?.studies.at(-1) ?? null;
  return { stack, rgb, palette, script: Boolean(script) };
}

// The substrate is a declared material in this pipeline (an implementation choice;
// docs/honesty.md allows target reads while planning).
export function declaredPaper(value = '', base = '', tone = '0', rule = 0) {
  if (['auto', 'source'].includes(value) || (!value && ['auto', 'source'].includes(base)) || !['0','1','auto'].includes(tone) || (tone !== '0' && !value) || rule > 0)
    throw Error('declare the substrate with --paperrgb R,G,B (tonestage also needs a declared colour)');
  const rgb = value ? value.split(',').map(Number) : [252, 251, 248];
  if (rgb.length !== 3 || rgb.some(v => !Number.isFinite(v) || !(v > 0 && v <= 255))) throw Error('--paperrgb needs three values in 1..255');
  return rgb;
}

// Use the planner's prepared geometry for the physical film and all later clips.
// The planner exports the very same light predicate with each labelled study shape.
export function studyReserve(plan, w, h) {
  if (plan.protectedCells) return plan.protectedCells;
  const g = plan.studyShapes;
  if (!g) return null; // authored scripts already carry explicit reserve loops in their strokes
  const mask = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const q = Math.min(g.ph - 1, Math.floor((y + 0.5) * g.ph / h)) * g.pw + Math.min(g.pw - 1, Math.floor((x + 0.5) * g.pw / w));
    mask[y * w + x] = g.shapes[g.label[q]].light ? 1 : 0;
  }
  return mask;
}

// A declared palette reference need not have the study's aspect. Passing the target file
// itself is still caught at intake; distinct close studies are allowed.
export async function preparedColourReference(file, w, h, source) {
  if (!fs.existsSync(file)) throw Error(`no study or palette reference at ${file}`);
  await assertIndependentStudy(file, source);
  const rgb = await sharp(file).flatten({background:'#fff'}).toColourspace('srgb').removeAlpha()
    .resize(w,h,{fit:'fill'}).raw().toBuffer();
  return {rgb, file:path.basename(file),referenceRGB:WHITE_PAPER_RGB};
}

// Named forms of the source for the wash planner: a reviewed SAM id map bound to its source by a receipt
// (receipt.json: schema named-sam-v1, with the sha256 of the source image, the label file and the id map named-sam.png).
// Every file is checked against the receipt; a receipt made for another source, or a changed mask, fails the run loudly.
// Ported from codex/04-recovery (src/painter/study-intake.mjs). The ids reach the planner through
// src/planner/coarse/named-forms.mjs.

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

export async function loadThingMasks(receiptPath, sourcePath, labelsPath) {
  const receipt = JSON.parse(await readFile(receiptPath, 'utf8'));
  if (receipt.schema !== 'named-sam-v1' || receipt.backend !== 'sam' || receipt.model !== 'vit_b') {
    throw Error('--thingmasks: expected a named-sam-v1 receipt for SAM ViT-B');
  }
  async function verifiedFile(role, actualPath) {
    const ref = receipt[role];
    if (typeof ref?.path !== 'string' || !/^[a-f0-9]{64}$/.test(ref.sha256)) {
      throw Error(`--thingmasks: invalid ${role} reference`);
    }
    const receiptFile = path.resolve(path.dirname(receiptPath), ref.path);
    const bytes = await readFile(receiptFile);
    if (sha256(bytes) !== ref.sha256) throw Error(`--thingmasks: ${role} hash mismatch`);
    if (actualPath && path.resolve(actualPath) !== receiptFile && sha256(await readFile(actualPath)) !== ref.sha256) {
      throw Error(`--thingmasks: supplied ${role} differs from the receipt`);
    }
    return bytes;
  }
  const [source, labels, mask] = await Promise.all([
    verifiedFile('source', sourcePath), verifiedFile('labels', labelsPath), verifiedFile('mask')
  ]);
  const [image, map] = await Promise.all([sharp(source).metadata(), sharp(mask).metadata()]);
  const {width, height} = receipt;
  if (width !== image.width || height !== image.height || width !== map.width || height !== map.height) {
    throw Error('--thingmasks: source, receipt and mask dimensions must match');
  }
  if (map.format !== 'png' || map.channels !== 1 || map.depth !== 'uchar' || map.isPalette || map.space !== 'b-w') {
    throw Error('--thingmasks: expected an 8-bit grayscale label PNG');
  }
  const things = JSON.parse(labels).things;
  if (!Array.isArray(things) || things.length > 255) throw Error('--thingmasks: expected up to 255 ordered things');
  const names = things.map(t => t?.name || t?.thing);
  const parents = things.map(t => t?.parentId ?? null);
  for (let index = 0; index < parents.length; index++) {
    const seen = new Set([index + 1]);
    for (let id = parents[index]; id !== null; id = parents[id - 1]) {
      if (!Number.isInteger(id) || id < 1 || id > parents.length || seen.has(id)) throw Error('--thingmasks: invalid or cyclic parentId');
      seen.add(id);
    }
  }
  const ids = await sharp(mask).toColourspace('b-w').raw().toBuffer();
  for (const id of new Set(ids)) {
    if (id && (typeof names[id - 1] !== 'string' || !names[id - 1].trim())) {
      throw Error(`--thingmasks: pixel ID ${id} has no named thing in the supplied labels`);
    }
  }
  return {width, height, ids: new Uint8Array(ids), names, parents, kinds: things.map(t => t?.kind ?? null), provenance: {
    schema: receipt.schema, source: receipt.source.sha256, labels: receipt.labels.sha256, mask: receipt.mask.sha256
  }};
}

// A source carries a mask by explicitly naming its sidecar IMAGE.named-sam.json. Scripts
// have their own geometry, so only the block-in planner discovers this source annotation.
export async function studyThingMasks({root, source, maskOption, labelsOption, blockIn}) {
  const sourcePath = path.resolve(root, source);
  const labelsPath = labelsOption === 'auto' ? undefined : path.resolve(root, labelsOption);
  if (maskOption === 'none') {
    if (labelsPath) throw Error('--things requires --thingmasks');
    return null; // Deliberately absent; the resolved --thingmasks none is recorded with the run options.
  }
  // without a block-in study plan (a painting script) the planner reads no forms, but a pencil lay-in still keeps the lines
  // of a face's named features (drawing-default.mjs): given explicitly, the forms are loaded for the drawing alone
  if (!blockIn) {
    if (maskOption === 'auto') { if (labelsPath) throw Error('--things requires --thingmasks'); return null; }
    return { ...(await loadThingMasks(path.resolve(root, maskOption), sourcePath, labelsPath)), drawingOnly: true };
  }
  const explicit = maskOption !== 'auto';
  const receiptPath = explicit ? path.resolve(root, maskOption) : sourcePath + '.named-sam.json';
  if (!explicit) {
    try {
      await access(receiptPath);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      throw Error(`--thingmasks: missing automatic receipt ${receiptPath}; supply the prepared receipt or explicitly declare --thingmasks none`);
    }
  }
  return loadThingMasks(receiptPath, sourcePath, labelsPath);
}
