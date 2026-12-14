import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { registryPath, formsPath, resolveSubject, checkInputs, optionPairs, applyDrawingOverlay } from './subjects.mjs';

const BASE = path.resolve('/reg');
const record = () => ({
  id: 'dune', name: 'dune-dog', use: 'development',
  source: { path: 'src/dune.png', px: [1500, 1000], sha256: 'aa' },
  sheet: { widthMm: 390, cellsAcross: { full: 1500 } },
  inputs: {
    drawingVectors: { stem: 'vec/dune', fittedSheetMm: 390, files: [{ path: 'vec/dune-lines.json', sha256: 'l1' }, { path: 'vec/dune-vectors.json', sha256: 'v1' }] },
    studies: {
      study_1: { path: 'st/dune-study_1.png', detail: 0.2, sha256: 's1', minArea: 6 },
      study_2: { path: 'st/dune-study_2.png', detail: 0.4, sha256: 's2', minArea: 4 },
      study_3: { path: 'st/dune-study_3.png', detail: 0.6, sha256: 's3', minArea: 2 },
    },
  },
  labels: { path: 'labels/dune.json', sha256: 'lab', count: 5 },
  options: { common: ['--recipe', 'default', '--gpu', 'on'], line: ['--outlinemedium', 'graphite'], paper: [] },
});
const registry = () => ({ file: path.join(BASE, 'SUBJECTS.json'), base: BASE, subjects: [record()] });
const disk = hashes => ({ exists: f => f in hashes, hash: f => hashes[f], readJson: f => hashes[f + ':json'] });
const good = () => Object.fromEntries([['src/dune.png', 'aa'], ['vec/dune-lines.json', 'l1'], ['vec/dune-vectors.json', 'v1'], ['st/dune-study_1.png', 's1'], ['st/dune-study_2.png', 's2'], ['st/dune-study_3.png', 's3'], ['labels/dune.json', 'lab']].map(([f, h]) => [path.join(BASE, f), h]));

test('the subject list is found from the environment, else repo data/ or under the home folder', () => {
  assert.equal(registryPath({ UNPAINT_SUBJECTS: '/x/S.json' }), path.resolve('/x/S.json'));
  assert.match(registryPath({}), /(data|Scratch[\\/]unpainting-033)[\\/]SUBJECTS\.json$/);
});

test('a record becomes the run inputs, with roles and floors, and nothing differs', () => {
  const s = resolveSubject(registry(), 'dune');
  assert.deepEqual(s.sheet, { widthMm: 390, cells: 1500, rows: 1000, heightMm: 260, cellMm: 0.26, rule: 'as registered, before the one-area rule' });
  assert.equal(s.drawing.abs, path.join(BASE, 'vec/dune'));
  assert.deepEqual(s.studies.map(x => x.floorMm2), [6, 4, 2]);
  assert.match(s.studies[0].role, /block-in/); assert.match(s.studies[2].role, /fine/);
  assert.deepEqual(s.options, [['recipe', 'default'], ['gpu', 'on'], ['outlinemedium', 'graphite']]);
  assert.deepEqual(s.deviations, []);
  assert.equal(resolveSubject(registry(), 'dune-dog').id, 'dune', 'the plain name finds it too');
  assert.throws(() => resolveSubject(registry(), 'nope'), /no subject "nope".*Subjects: dune/);
});

test('--set values are laid over the record and each difference is listed', () => {
  const s = resolveSubject(registry(), 'dune', { sets: [['drawing', 'vec/old'], ['width', '1200'], ['sheetmm', '280'], ['floors', '8,4,1'], ['study2.clusters', '20'], ['threads', '2']] });
  assert.equal(s.sheet.cells, 1200); assert.equal(s.sheet.widthMm, 280); assert.equal(s.sheet.cellMm, 0.2333);
  assert.deepEqual(s.drawing.files.map(f => f.sha256), [null, null], 'another drawing is not pinned by the record');
  assert.deepEqual(s.studies[1].read, { clusters: 20 });
  assert.deepEqual(s.deviations.map(d => d.what), ['cells across', 'sheet width (mm)', 'opening drawing', 'study 1 floor (mm2)', 'study 3 floor (mm2)', 'study 2 clusters']);
  assert.deepEqual(s.otherSets, [['threads', '2']]);
  assert.throws(() => resolveSubject(registry(), 'dune', { sets: [['floors', '1,2']] }), /3 numbers/);
  assert.throws(() => resolveSubject(registry(), 'dune', { sets: [['study4.join', '3']] }), /has 3 studies/);
});

test('a variant is a named list of settings; this run\'s own settings win', () => {
  const s = resolveSubject(registry(), 'dune', { variant: { why: 'the old sheet', set: { width: '1200', sheetmm: '280' } }, variantName: 'old', sets: [['width', '1000']] });
  assert.equal(s.sheet.cells, 1000); assert.equal(s.sheet.widthMm, 280); assert.equal(s.variant, 'old');
});

test('every pinned input is checked; a missing file and a changed file both stop the run', () => {
  assert.throws(() => checkInputs(resolveSubject(registry(), 'dune'), disk(good())), /missing named-forms receipt/);
  const ok = checkInputs(resolveSubject(registry(), 'dune', { sets: [['masks', 'none']] }), disk(good()));
  assert.equal(ok.masks.receipt, null, 'deliberately absent forms are recorded');
  const bad = good(); bad[path.join(BASE, 'st/dune-study_2.png')] = 'zz'; delete bad[path.join(BASE, 'vec/dune-lines.json')];
  assert.throws(() => checkInputs(resolveSubject(registry(), 'dune'), disk(bad)), e => /missing drawing file/.test(e.message) && /study 2 changed/.test(e.message));
  const other = { ...good(), [path.join(BASE, 'vec/old-lines.json')]: 'o1', [path.join(BASE, 'vec/old-vectors.json')]: 'o2' };
  const s = checkInputs(resolveSubject(registry(), 'dune', { sets: [['drawing', 'vec/old'], ['masks', 'none']] }), disk(other));
  assert.deepEqual(s.drawing.files.map(f => f.unpinnedSha256), ['o1', 'o2']);
});

test('named forms: --set masks first, then the named-forms folder, then none; bound to the source', () => {
  const forms = path.resolve('/forms'), receipt = path.join(forms, 'dune', 'receipt.json'), mask = path.join(forms, 'dune', 'named-sam.png');
  const doc = { schema: 'named-sam-v1', source: { sha256: 'aa' }, labels: { path: 'labels.json', sha256: 'lab' }, mask: { path: 'named-sam.png', sha256: 'mm' }, forms: [{ id: 1, name: 'sky', kind: 'sky' }, { id: 2, name: 'dog face', kind: 'face' }] };
  const files = { ...good(), [receipt]: 'r', [receipt + ':json']: doc, [mask]: 'mm', [path.join(forms, 'dune', 'review.jpg')]: 'rv' };
  const get = (sets, disk0) => checkInputs(resolveSubject(registry(), 'dune', { sets, formsDir: forms }), disk(disk0));
  const s = get([], files);
  assert.equal(s.masks.from, 'folder'); assert.deepEqual(s.masks.forms.map(f => f.name), ['sky', 'dog face']);
  assert.equal(s.masks.review, path.join(forms, 'dune', 'review.jpg')); assert.equal(s.masks.labels, path.join(forms, 'dune', 'labels.json'));
  assert.deepEqual(s.deviations, [], 'the folder receipt is the default, not a difference');
  assert.throws(() => get([], good()), /missing named-forms receipt/);
  const off = get([['masks', 'none']], files); assert.equal(off.masks.receipt, null); assert.match(off.masks.none, /turned off/); assert.equal(off.deviations[0].what, 'named forms');
  const other = path.resolve('/else/receipt.json'), viaSet = get([['masks', other]], { ...files, [other]: 'r2', [other + ':json']: doc, [path.resolve('/else/named-sam.png')]: 'mm' });
  assert.equal(viaSet.masks.from, 'set'); assert.equal(viaSet.masks.receipt, other);
  assert.throws(() => get([], { ...files, [mask]: 'changed' }), /mask changed/);
  assert.throws(() => get([], { ...files, [receipt + ':json']: { ...doc, source: { sha256: 'bb' } } }), /another source/);
  assert.throws(() => get([['masks', '/nowhere/receipt.json']], good()), /missing named-forms receipt/);
  assert.equal(formsPath({ base: '/reg' }, { UNPAINT_FORMS: '/f' }), path.resolve('/f')); assert.equal(formsPath({ base: '/reg' }, {}), path.resolve('/reg/named-forms'));
});

test('record options must be pairs', () => {
  assert.throws(() => optionPairs(['--a', '1', 'b']), /pairs/);
});

test('a study setting for one named form, and when the drawing is laid, are settings of the run and are said to differ', () => {
  const s = resolveSubject(registry(), 'dune', { sets: [['form3.study1.clusters', '24'], ['form3.study3.lay', '1'], ['form11.study1.floor', '3'], ['drawingorder', 'both'], ['drawinglast', '/run/lines/closing'], ['threads', '2']] });
  assert.deepEqual(s.studies[0].forms, { 3: { clusters: 24 }, 11: { floor: 3 } }); assert.deepEqual(s.studies[2].forms, { 3: { lay: 1 } }); assert.equal(s.studies[1].forms, undefined);
  assert.deepEqual(s.options.find(([k]) => k === 'drawing'), ['drawing', 'both']);
  assert.deepEqual(s.otherSets, [['drawinglast', '/run/lines/closing'], ['threads', '2']], 'the closing drawing is a painter option; the rest is read here');
  assert.ok(s.deviations.some(d => d.what === 'study 1 clusters in named form 3' && d.now === '24')); assert.ok(s.deviations.some(d => d.what === 'when the drawing is laid' && d.now === 'both' && d.record === 'first'));
  assert.equal(resolveSubject(registry(), 'dune').options.some(([k]) => k === 'drawing'), false, 'nothing asked: the record\'s options as they are');
  assert.throws(() => resolveSubject(registry(), 'dune', { sets: [['drawingorder', 'sometimes']] }), /one of first, both, last, none/);
  assert.throws(() => resolveSubject(registry(), 'dune', { sets: [['form3.study9.clusters', '4']] }), /the subject has 3 studies/);
});

test('a record registered under the one-area rule is held to it; an earlier record keeps its own sheet', () => {
  const reg = registry(), r = reg.subjects[0];
  r.sheet = { rule: 'quarter-sheet-area', widthMm: 399.36, cellsAcross: { full: 1536 } }; r.source.px = [3000, 2000];
  const s = resolveSubject(reg, 'dune');
  assert.deepEqual(s.sheet, { widthMm: 399.36, cells: 1536, rows: 1024, heightMm: 266.24, cellMm: 0.26, rule: 'quarter-sheet-area' });
  assert.deepEqual(s.deviations, []);
  r.sheet.cellsAcross.full = 1462; r.sheet.widthMm = 380.12;
  assert.throws(() => resolveSubject(reg, 'dune'), /one-area rule.*holds 1462 cells.*gives 1536 cells.*Register it again/s);
  assert.equal(resolveSubject(registry(), 'dune').sheet.cells, 1500, 'registered before the rule: its own sheet');
});

const H = c => c.repeat(64);
const overlay = () => ({ drawings: [{ id: 'dune', from: 'vec/dune', stem: 'vec/dune-v3', files: [{ path: 'vec/dune-v3-lines.json', sha256: H('a') }, { path: 'vec/dune-v3-vectors.json', sha256: H('b') }] }, { id: 'absent', from: 'x', stem: 'x-v3', files: [] }] });

test('the drawing overlay swaps a subject\'s opening drawing and its pinned files; a subject the registry lacks is left alone', () => {
  const r = registry(); applyDrawingOverlay(r.subjects, overlay());
  const s = resolveSubject(r, 'dune');
  assert.equal(s.drawing.abs, path.join(BASE, 'vec/dune-v3'));
  assert.deepEqual(s.drawing.files.map(f => f.sha256), [H('a'), H('b')]);
  assert.equal(s.deviations.length, 0, 'the overlay is the record, not a deviation from it');
});

test('the drawing overlay is exact: the registry must still hold the replaced stem, and a missing new file stops the run', () => {
  const moved = registry(); moved.subjects[0].inputs.drawingVectors.stem = 'vec/other';
  assert.throws(() => applyDrawingOverlay(moved.subjects, overlay()), /dune draws from vec\/other, the overlay replaces vec\/dune/);
  const unpinned = overlay(); unpinned.drawings[0].files[1].sha256 = null;
  assert.throws(() => applyDrawingOverlay(registry().subjects, unpinned), /each with a sha256/);
  const r = registry(); applyDrawingOverlay(r.subjects, overlay());
  assert.throws(() => checkInputs(resolveSubject(r, 'dune'), disk(good())), /missing drawing file: .*dune-v3-lines\.json/, 'no quiet fall back to the earlier stem');
});

test('the tracked measurements keep every original stem fixed and contain no absolute paths', () => {
  const o = JSON.parse(fs.readFileSync(new URL('./drawing-overlay.json', import.meta.url)));
  assert.ok(o.drawings.length >= 10);
  assert.equal(new Set(o.drawings.map(d => d.id)).size, o.drawings.length);
  for (const d of o.drawings) {
    assert.equal(d.stem, undefined); assert.equal(d.drawn, undefined);
    assert.equal(d.prepare, true); assert.ok(d.from); assert.ok(d.line.paperRGB.length === 3);
  }
  assert.ok(!JSON.stringify(o).includes('/Users/'));
});

const etchedOverlay = () => { const o = overlay(); o.drawings[0].etched = { stem: 'vec/dune-etched-v3', files: [{ path: 'vec/dune-etched-v3-lines.json', sha256: H('c') }, { path: 'vec/dune-etched-v3-vectors.json', sha256: H('d') }] }; return o; };

test('an ink drawing pins both styles: "pen and wash" is the default, "etched" is chosen by name, and a style with no drawing is refused', () => {
  const r = registry(); applyDrawingOverlay(r.subjects, etchedOverlay());
  const plain = resolveSubject(r, 'dune');
  assert.equal(plain.drawing.stem, 'vec/dune-v3'); assert.equal(plain.drawing.style, 'pen and wash'); assert.deepEqual(plain.deviations, []);
  assert.equal(resolveSubject(r, 'dune', { sets: [['drawingstyle', 'pen and wash']] }).drawing.stem, 'vec/dune-v3');
  const etched = resolveSubject(r, 'dune', { sets: [['drawingstyle', 'etched']] });
  assert.equal(etched.drawing.abs, path.join(BASE, 'vec/dune-etched-v3')); assert.equal(etched.drawing.style, 'etched');
  assert.deepEqual(etched.drawing.files.map(f => f.sha256), [H('c'), H('d')]);
  assert.deepEqual(etched.deviations.map(d => d.what), ['drawing style']);
  assert.deepEqual(etched.otherSets, [], 'the style is the subject\'s, not a painter option');
  assert.throws(() => resolveSubject(r, 'dune', { sets: [['drawingstyle', 'sepia']] }), /one of as drawn, pen and wash, etched/);
  const pencil = registry(); applyDrawingOverlay(pencil.subjects, overlay());
  assert.throws(() => resolveSubject(pencil, 'dune', { sets: [['drawingstyle', 'etched']] }), /no "etched" drawing is pinned/);
  assert.equal(resolveSubject(pencil, 'dune').drawing.style, undefined, 'a pencil drawing has no styles to name');
});

const drawnOverlay = (line, drawn = true, restated = true) => ({ drawings: [{ id: 'dune', from: 'vec/dune', ...(restated ? { stem: 'vec/dune-v3', files: [{ path: 'vec/dune-v3-lines.json', sha256: H('a') }, { path: 'vec/dune-v3-vectors.json', sha256: H('b') }] } : {}), line, ...(drawn ? { drawn: { stem: 'vec/dune-drawn-v3', share: 1, density: 20, files: [{ path: 'vec/dune-drawn-v3-lines.json', sha256: H('e') }, { path: 'vec/dune-drawn-v3-vectors.json', sha256: H('f') }] } } : {}) }] });
const withClass = (cls, line, o) => { const r = registry(); r.subjects[0].class = cls; applyDrawingOverlay(r.subjects, o); return r; };
const PENCIL = { value: 'pencil', strength: 'faint', lineColour: 'grey' }, PENCIL_LINE = { value: 'pencil', strength: 'faint', colour: 'grey', density: 5, contrast: 10 };

test('a subject draws as its source draws: the weighed stem, nothing for a source with no line, the source\'s ink for a pen line, and an author can still name another style', () => {
  for (const restated of [true, false]) {
    const r = withClass(PENCIL, PENCIL_LINE, drawnOverlay(PENCIL_LINE, true, restated)), plain = resolveSubject(r, 'dune');
    assert.equal(plain.drawing.style, 'as drawn'); assert.equal(plain.drawing.abs, path.join(BASE, 'vec/dune-drawn-v3')); assert.deepEqual(plain.deviations, [], 'the default is the record');
    assert.deepEqual(plain.drawing.files.map(f => f.sha256), [H('e'), H('f')]); assert.equal(plain.drawing.decision.kind, 'pencil');
    const pen = resolveSubject(r, 'dune', { sets: [['drawingstyle', 'pen and wash']] });
    assert.equal(pen.drawing.stem, restated ? 'vec/dune-v3' : 'vec/dune'); assert.equal(pen.drawing.style, 'pen and wash'); assert.deepEqual(pen.deviations.map(d => d.what), ['drawing style']);
    assert.throws(() => resolveSubject(r, 'dune', { sets: [['drawingstyle', 'etched']] }), /no "etched" drawing is pinned/);
    assert.equal(resolveSubject(r, 'dune', { sets: [['drawing', 'vec/other']] }).drawing.decision, undefined, 'a drawing the run names is its own choice');
  }
  const none = { value: 'none', strength: null, colour: null }, nr = withClass({ value: 'none', lineColour: null }, none, drawnOverlay(none, false)), n = resolveSubject(nr, 'dune');
  assert.equal(n.drawing.decision.kind, 'none'); assert.deepEqual(n.options.find(([k]) => k === 'drawing'), ['drawing', 'none']);
  nr.subjects[0].options.line.push('--inkfill', '1');
  assert.equal(resolveSubject(nr, 'dune').options.some(([k]) => k === 'inkfill'), false, 'no inherited unused fill switch when Auto omits the drawing');
  assert.deepEqual(resolveSubject(nr, 'dune', { sets: [['drawingorder', 'first']] }).options.find(([k]) => k === 'inkfill'), ['inkfill', '1'], 'an explicit drawing keeps its fill setting');
  assert.deepEqual(resolveSubject(nr, 'dune', { sets: [['drawingorder', 'first']] }).options.find(([k]) => k === 'drawing'), ['drawing', 'first'], 'an explicit order wins');
  const inkLine = { value: 'ink', strength: 'visible', colour: 'brown', density: 20, contrast: 20 }, ir = withClass({ value: 'ink', strength: 'visible', lineColour: 'brown' }, inkLine, { drawings: [{ ...drawnOverlay(inkLine).drawings[0], drawn: { ...drawnOverlay(inkLine).drawings[0].drawn, share: 1, density: 80 } }] });
  assert.deepEqual(resolveSubject(ir, 'dune').options.find(([k]) => k === 'inkprofile'), ['inkprofile', 'sepia-ink']);
  assert.equal(resolveSubject(ir, 'dune', { sets: [['inkprofile', 'black-ink']] }).options.filter(([k]) => k === 'inkprofile').length, 0, 'an explicit ink wins (it is passed on as the run\'s own setting)');
  const noRec = registry(); applyDrawingOverlay(noRec.subjects, overlay());
  assert.equal(resolveSubject(noRec, 'dune').drawing.style, undefined, 'a subject with no recorded source line draws as it did');
});

test('explicit --set drawing naming the exact registered stem is honoured instead of overridden to drawing=none or re-weighed', () => {
  const none = { value: 'none', strength: null, colour: null };
  const nr = withClass({ value: 'none', lineColour: null }, none, drawnOverlay(none, false, false));
  nr.subjects[0].options.line.push('--inkfill', '1');
  const explicitNone = resolveSubject(nr, 'dune', { sets: [['drawing', 'vec/dune']] });
  assert.equal(explicitNone.drawing.stem, 'vec/dune');
  assert.equal(explicitNone.drawing.decision, undefined, 'explicit --set drawing must not inherit Auto none decision');
  assert.equal(explicitNone.options.find(([k]) => k === 'drawing'), undefined, 'explicit --set drawing must not resolve to drawing=none');
  assert.deepEqual(explicitNone.options.find(([k]) => k === 'inkfill'), ['inkfill', '1']);
  const pr = withClass(PENCIL, PENCIL_LINE, drawnOverlay(PENCIL_LINE, true, false));
  const explicitPencil = resolveSubject(pr, 'dune', { sets: [['drawing', 'vec/dune-drawn-v3']] });
  assert.equal(explicitPencil.drawing.decision, undefined, 'explicit --set drawing matching the default stem stays explicit');
});

test('the overlay refuses a drawing weighed to something other than what the source\'s line decides, or a source with a line and no stem', () => {
  assert.throws(() => withClass(PENCIL, PENCIL_LINE, { drawings: [{ ...drawnOverlay(PENCIL_LINE).drawings[0], drawn: { ...drawnOverlay(PENCIL_LINE).drawings[0].drawn, share: 0.9 } }] }), /weighed at 20 marks at 0.9/);
  assert.throws(() => withClass(PENCIL, PENCIL_LINE, drawnOverlay(PENCIL_LINE, false)), /shows a pencil line and no as-drawn stem/);
  assert.throws(() => withClass({ value: 'ink', strength: 'visible', lineColour: 'brown' }, PENCIL_LINE, drawnOverlay(PENCIL_LINE)), /is not the registry's class/);
});

test('a missing or changed etched file stops the run: no quiet fall back to the pen-and-wash stem', () => {
  const r = registry(); applyDrawingOverlay(r.subjects, etchedOverlay());
  const hashes = { ...good(), [path.join(BASE, 'vec/dune-v3-lines.json')]: H('a'), [path.join(BASE, 'vec/dune-v3-vectors.json')]: H('b'), [path.join(BASE, 'vec/dune-etched-v3-lines.json')]: H('c') };
  assert.throws(() => checkInputs(resolveSubject(r, 'dune', { sets: [['drawingstyle', 'etched']] }), disk(hashes)), /missing drawing file: .*dune-etched-v3-vectors\.json/);
  hashes[path.join(BASE, 'vec/dune-etched-v3-vectors.json')] = H('e');
  assert.throws(() => checkInputs(resolveSubject(r, 'dune', { sets: [['drawingstyle', 'etched']] }), disk(hashes)), /drawing file changed/);
  const unpinned = etchedOverlay(); unpinned.drawings[0].etched.files[0].sha256 = null;
  assert.throws(() => applyDrawingOverlay(registry().subjects, unpinned), /etched style needs a stem and its two files/);
});

test('registered studies reject archived filenames, missing checksums and equal detail levels', () => {
  const reg = registry();
  const mid = reg.subjects[0].inputs.studies.study_2;
  mid.detail = reg.subjects[0].inputs.studies.study_1.detail;
  assert.throws(() => resolveSubject(reg, 'dune'), /study_2 needs a measured detail/);
  mid.detail = 0.4;
  mid.sha256 = null;
  assert.throws(() => checkInputs(resolveSubject(reg, 'dune'), disk(good())), /study_2 has no registered checksum/);
  mid.path = 'st/dune-study-s1L8-s11.png';
  assert.throws(() => resolveSubject(reg, 'dune'), /study_2 must name dune-study_2.png/);
});
