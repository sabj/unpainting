import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { buildCommand, washPlanOf, shellLine, describeRun, runFolder } from './command.mjs';
import { loadStudies } from '../src/painter/study-intake.mjs';
import { planStudyWashes } from '../src/planner/coarse/study-washes.mjs';
import { strokeFootprint } from '../src/planner/washes/wash-coverage.mjs';
import { BOX, boxPigment } from '../src/palette/box.mjs';

const spec = (over = {}) => ({
  id: 'dune', name: 'dune-dog', variant: null,
  source: { abs: '/r/src/dune.png' }, sheet: { widthMm: 390, cells: 1500 }, drawing: { abs: '/r/vec/dune' },
  studies: [{ abs: '/r/a.png', floorMm2: 6, read: {} }, { abs: '/r/b.png', floorMm2: 4, read: { clusters: 20, join: 6 } }],
  labels: { abs: '/r/labels.json' }, masks: { receipt: null, none: 'no receipt' }, otherSets: [],
  options: [['recipe', 'default'], ['gpu', 'on'], ['targetguard', 'gentle'], ['marks', '1'], ['outlinemedium', 'ink'], ['inkrecipe', 'wash']],
  ...over,
});
const known = new Set(['threads', 'marks', 'outlinemedium', 'gpu', 'thingmasks']);
const value = (c, name) => c.argv[c.argv.indexOf(`--${name}`) + 1];

test('archived registry quality cannot force Fast or suppress requested playback', () => {
  const old = spec({ options: [...spec().options, ['mode', 'fast'], ['frames', '1'], ['video', '0']] });
  const defaults = buildCommand(old, { mode: 'paint', out: '/o', known });
  assert.equal(value(defaults, 'mode'), 'full', 'archived Fast cannot become the run integrator');
  assert.deepEqual(defaults.execution, { integrator: 'full', frames: 40, video: true });
  const c = buildCommand({ ...old, otherSets: [['mode', 'full'], ['frames', '80'], ['video', '1']] },
    { mode: 'paint', out: '/o', known: new Set([...known, 'mode', 'frames', 'video']) });
  assert.equal(value(c, 'mode'), 'full'); assert.equal(value(c, 'frames'), '80'); assert.equal(value(c, 'video'), '1');
  for (const name of ['mode', 'frames', 'video']) assert.equal(c.argv.filter(v => v === `--${name}`).length, 1);
  assert.deepEqual(c.execution, { integrator: 'full', frames: 80, video: true });
  const fast = buildCommand({ ...old, otherSets: [['mode', 'fast']] }, { mode: 'paint', out: '/o', known: new Set([...known, 'mode']) });
  assert.equal(value(fast, 'mode'), 'fast', 'an explicit requested integrator wins in either direction');
});

test('the wash plan names each study with its floor and its settings, including four-study stacks', () => {
  assert.equal(washPlanOf(spec().studies), '/r/a.png:6,/r/b.png:4@clusters=20@join=6');
  assert.equal(
    washPlanOf([...spec().studies, { abs: '/r/c.png', floorMm2: 3, read: {} }, { abs: '/r/d.png', floorMm2: 2, read: {} }]),
    '/r/a.png:6,/r/b.png:4@clusters=20@join=6,/r/c.png:3,/r/d.png:2',
  );
  assert.throws(() => washPlanOf([]), /at least one study/);
});

test('Auto command builder accepts a 4-study stack and delivers the planted fourth-study accent through loadStudies and planStudyWashes', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'command-4study-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const w = 80, h = 60, sheetWidthMm = 80, paperRGB = [252, 251, 248];
  const writePng = async (name, rgb) => {
    const file = path.join(dir, name);
    await sharp(Buffer.from(rgb), { raw: { width: w, height: h, channels: 3 } }).png().toFile(file);
    return file;
  };
  const baseRgb = new Uint8ClampedArray(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    baseRgb.set(x < 40 ? [180, 198, 222] : [208, 190, 165], (y * w + x) * 3);
  }
  const plantedRgb = new Uint8ClampedArray(baseRgb);
  const plantedCells = [];
  for (let y = 18; y < 42; y++) for (let x = 48; x < 72; x++) {
    const q = y * w + x;
    plantedRgb.set([55, 48, 42], q * 3);
    plantedCells.push(q);
  }
  const s1 = await writePng('s1.png', baseRgb);
  const s2Planted = await writePng('s2-planted.png', plantedRgb);
  const s2Clean = await writePng('s2-clean.png', baseRgb);
  const s3 = await writePng('s3.png', baseRgb);
  const s4 = await writePng('s4.png', baseRgb);
  const pigments = ['hansa', 'ultramarine', 'cadred', 'umber'].map(k => boxPigment(BOX.find(p => p.key === k) ?? BOX[0]));
  const ids = Uint8Array.from({ length: w * h }, (_, q) => ((q % w) < 40 ? 1 : 2));
  const thingMasks = { width: w, height: h, ids, names: ['sky', 'tower'], kinds: ['sky', 'building'], provenance: { schema: 'named-sam-v1' } };

  const runFour = async helperFile => {
    const cmd = buildCommand(spec({
      studies: [
        { abs: s1, floorMm2: 6, read: {} },
        { abs: helperFile, floorMm2: 4, read: {} },
        { abs: s3, floorMm2: 2, read: {} },
        { abs: s4, floorMm2: 2, read: {} },
      ],
    }), { mode: 'plan', out: path.join(dir, 'out'), known });
    const washSpec = value(cmd, 'washplan');
    const { studies } = await loadStudies(washSpec, dir, w, h);
    assert.equal(studies.length, 4, 'all four studies flow from buildCommand into loadStudies');
    const log = console.log; console.log = () => {};
    try {
      return planStudyWashes({ k: pigments.length, w, h, studies, paperRGB, pigments, sheetWidthMm, washBrushMm: 5, washKitMm: [13, 10, 7, 5], thingMasks });
    } finally { console.log = log; }
  };

  const withPlanted = await runFour(s2Planted);
  const withoutPlanted = await runFour(s2Clean);
  const darkHitsAtPlanted = plan => plan.instructions.filter(p =>
    p.studyLayer === 2 && p.colour[0] < 100 && p.strokes.some(st => {
      const contact = strokeFootprint([st], w, h, sheetWidthMm / w);
      return plantedCells.some(q => contact[q]);
    }),
  );
  assert.ok(darkHitsAtPlanted(withPlanted).length >= 1, '4-study command must emit a dark stroke at the planted accent location');
  assert.equal(darkHitsAtPlanted(withoutPlanted).length, 0, 'removing the planted accent must remove the dark 4th-study stroke');
});

test('study planning measures brush contact on the GPU; paint is the painting; the rest is the record', () => {
  const plan = buildCommand(spec(), { mode: 'plan', out: '/o', known }), paint = buildCommand(spec(), { mode: 'paint', out: '/o', known });
  const authored = buildCommand(spec(), { mode: 'plan', out: '/o', known, script: {file:'/o/script.json', paints:['ochre']} });
  assert.equal(value(authored, 'gpu'), 'off');
  assert.equal(value(plan, 'gpu'), 'on'); assert.equal(value(plan, 'valuepreviewonly'), '1');
  assert.equal(value(paint, 'gpu'), 'on'); assert.ok(!paint.argv.includes('--valuepreviewonly'));
  for (const c of [plan, paint]) {
    assert.equal(value(c, 'targetguard'), 'gentle'); assert.equal(value(c, 'image'), '/r/src/dune.png');
    assert.equal(value(c, 'width'), '1500'); assert.equal(value(c, 'sheetmm'), '390'); assert.equal(value(c, 'drawingfile'), '/r/vec/dune');
    assert.deepEqual(c.settings, []); assert.ok(!c.argv.includes('--allowdirty'));
  }
  assert.match(plan.medium, /^ink, ink recipe wash/);
  assert.equal(paint.args[1], 'src/painter/paint-plate.mjs');
  assert.ok(buildCommand(spec(), { mode: 'plan', out: '/o', known, dirty: true }).argv.join(' ').endsWith('--allowdirty 1'));
});

test('a setting changes one option and is reported with the default it replaces', () => {
  const c = buildCommand(spec({ otherSets: [['threads', '2'], ['marks', '0'], ['outlinemedium', 'default'], ['heapmb', '8192']] }), { mode: 'paint', out: '/o', known });
  assert.equal(value(c, 'threads'), '2'); assert.equal(value(c, 'marks'), '0'); assert.ok(!c.argv.includes('--outlinemedium'));
  assert.equal(c.args[0], '--max-old-space-size=8192');
  assert.deepEqual(c.settings.map(s => [s.name, s.value, s.default]), [['threads', '2', '(painter default)'], ['marks', '0', '1'], ['outlinemedium', null, 'ink'], ['heapmb', '8192', '18432']]);
});

test('what the command owns cannot be set, and gentle mode stays', () => {
  const run = sets => () => buildCommand(spec({ otherSets: sets }), { mode: 'plan', out: '/o', known });
  assert.throws(run([['gpu', 'on']]), /sets this itself/);
  assert.throws(run([['targetguard', 'off']]), /gentle mode stays on/);
  assert.throws(run([['nosuchoption', '1']]), /neither a setting/);
  assert.throws(() => buildCommand(spec({ options: [['targetguard', 'off']] }), { mode: 'plan', out: '/o', known }), /gentle mode only/);
});

test('named forms go to the planner when the painter reads them; an authored script replaces the studies', () => {
  const masks = { receipt: '/m/receipt.json', labels: '/m/labels.json', forms: [] };
  const c = buildCommand(spec({ masks }), { mode: 'plan', out: '/o', known });
  assert.equal(value(c, 'thingmasks'), '/m/receipt.json'); assert.equal(value(c, 'things'), '/m/labels.json'); assert.equal(c.masksRead, true);
  assert.equal(buildCommand(spec({ masks }), { mode: 'plan', out: '/o', known: new Set() }).masksRead, false);
  const s = buildCommand(spec({ masks }), { mode: 'paint', out: '/o', known, script: { file: '/o/author/script.json', paints: ['ochre', 'ultramarine'] } });
  assert.equal(value(s, 'washplan'), 'script:/o/author/script.json'); assert.equal(value(s, 'paints'), 'ochre,ultramarine'); assert.equal(value(s, 'paintsextend'), '0');
  assert.equal(s.masksRead, false, 'the script\'s plan reads no forms'); assert.equal(value(s, 'thingmasks'), '/m/receipt.json', 'its drawing does');
  // an edited plan: the studies are read as always (the forms too), and the edit file goes first in the wash plan
  const e = buildCommand(spec({ masks }), { mode: 'paint', out: '/o', known, edit: { file: '/o/author/plan-edit.json' } });
  assert.equal(value(e, 'washplan'), `edit:/o/author/plan-edit.json,${value(c, 'washplan')}`); assert.equal(e.masksRead, true); assert.equal(value(e, 'paints'), value(c, 'paints'));
});

test('the shell line quotes what needs it and puts the environment first', () => {
  assert.equal(shellLine({ cmd: 'node', args: ['a b', "it's", 'x=1'], env: { K: '/p q' } }), "K='/p q' node 'a b' 'it'\\''s' x=1");
});

test('the block before a run says everything in plain rows', () => {
  const lines = describeRun({
    mode: 'plan', studiesMode: 'locked', out: '/o', command: 'node x',
    subject: { id: 'dune', name: 'dune-dog', variant: 'old', variantWhy: 'the old sheet', source: 'src/dune.png', sourcePx: [1500, 1000], labels: 'labels/dune.json', labelCount: 5, deviations: [{ what: 'cells across', now: '1200', record: '1500' }] },
    sheet: { widthMm: 280, heightMm: 186.7, cells: 1200, rows: 800, cellMm: 0.2333 },
    drawing: { stem: 'vec/old', medium: 'ink', pinned: false },
    studies: [{ path: 'st/a.png', role: 'block-in', floorMm2: 6, read: { clusters: 20 } }],
    masks: { receipt: null, none: 'no receipt at /f/dune/receipt.json' }, author: { key: 'auto' }, settings: [{ name: 'threads', value: '2', default: '(painter default)' }], switches: { X_NO_CHARGES: '1' },
    code: { commit: 'db0bb9df1992', dirty: true, tracked: ['a'], untracked: [] },
  }).join('\n');
  for (const want of [/subject: +dune \(dune-dog\), variant "old"/, /sheet: +280 x 186.7 mm, 1200 x 800 cells, 0.2333 mm a cell/, /drawing: +vec\/old, ink \(not the record's drawing; unpinned\)/,
    /study 1: +st\/a.png, block-in, shapes from 6 mm2, clusters 20/, /masks: +none/, /author: +the code planner alone \(the control\)/, /mode: +plan preview, not painted; locked inputs; target guard gentle/,
    /DIFFERS: +cells across: 1200 \(the record: 1500\)/, /setting: +threads = 2/, /SWITCH: +X_NO_CHARGES=1/, /commit: +db0bb9df plus uncommitted changes/, /command: +node x/]) assert.match(lines, want);
});

test('run folders are safe names', () => {
  assert.equal(runFolder({ id: 'h36', variant: 'approved' }, 'Opus 5.5'), 'h36-approved--Opus_5.5');
});

test('a study setting for one named form goes into the wash plan after the study\'s own: @name#FORM=value', () => {
  const s = spec({ studies: [{ abs: '/r/a.png', floorMm2: 6, read: { clusters: 20 }, forms: { 3: { clusters: 24, floor: 3 }, 11: { formbase: 0 } } }, { abs: '/r/b.png', floorMm2: 4, read: {}, forms: { 3: { lay: 1 } } }, { abs: '/r/c.png', floorMm2: 2, read: {} }] });
  assert.equal(washPlanOf(s.studies), '/r/a.png:6@clusters=20@clusters#3=24@floor#3=3@formbase#11=0,/r/b.png:4@lay#3=1,/r/c.png:2');
});

test('the pen\'s ink is chosen by name: waterproof sets it before the washes, soluble lets it rewet, anything else is refused', () => {
  const ink = v => buildCommand(spec({ otherSets: [['ink', v]] }), { mode: 'paint', out: '/o', known });
  assert.equal(value(ink('waterproof'), 'inkfast'), '1');
  assert.equal(value(ink('soluble'), 'inkfast'), '0');
  assert.ok(!ink('default').argv.includes('--inkfast'));
  assert.ok(!ink('waterproof').argv.includes('--ink'));
  assert.throws(() => ink('indian'), /--set ink: waterproof, soluble, default/);
});

test('under the one-area rule a file smaller than the sheet is painted enlarged, and the run says by how much', () => {
  const small = spec({ source: { abs: '/r/src/ships.jpg', px: [768, 548] }, sheet: { widthMm: 386.1, cells: 1485, rule: 'quarter-sheet-area' } });
  const c = buildCommand(small, { mode: 'paint', out: '/o', known });
  assert.equal(value(c, 'sourcescale'), '1.94'); assert.equal(value(c, 'width'), '1485');
  assert.match(c.settings.find(s => s.name === 'sourcescale').why, /1485 cells across and the file 768 px/);
  const large = buildCommand(spec({ source: { abs: '/r/s.jpg', px: [3451, 2363] }, sheet: { widthMm: 393.9, cells: 1515, rule: 'quarter-sheet-area' } }), { mode: 'paint', out: '/o', known });
  assert.ok(!large.argv.includes('--sourcescale'), 'a larger file is reduced: nothing to state');
  const earlier = () => buildCommand(spec({ source: { abs: '/r/s.jpg', px: [768, 548] }, sheet: { widthMm: 390, cells: 1500, rule: 'as registered, before the one-area rule' } }), { mode: 'paint', out: '/o', known });
  assert.ok(!earlier().argv.includes('--sourcescale'), 'an earlier registration is never enlarged in silence: the painter stops it as before');
});

test('script plans and paintings use declared pans without the inherited study palette search', () => {
  const registered = spec({ options: [...spec().options, ['palettewide', '1'], ['inkfill', '1'], ['drawing', 'first']] });
  const script = { file: '/o/script.json', paints: ['ochre', 'umber'] };
  for (const mode of ['plan', 'paint']) {
    const cmd = buildCommand(registered, { mode, out: '/o', script });
    assert.ok(!cmd.argv.includes('--palettewide'));
    assert.equal(value(cmd, 'paints'), 'ochre,umber');
    assert.equal(value(cmd, 'inkfill'), '1');
    assert.equal(value(cmd, 'targetguard'), 'gentle');
    assert.ok(!cmd.argv.includes('--allowunused'));
  }
  for (const args of [{}, { edit: { file: '/e.json' } }, { planOf: { paints: ['ochre'], file: '/saved.json' } }]) {
    const cmd = buildCommand(registered, { mode: 'paint', out: '/o', ...args });
    assert.equal(value(cmd, 'palettewide'), '1');
    assert.equal(value(cmd, 'inkfill'), '1');
  }
});

test('prepared and replayed drawing omissions drop only inherited fill', () => {
  const options = [...spec().options, ['palettewide', '1'], ['inkfill', '1'], ['drawing', 'none']];
  const script = { file: '/o/script.json', paints: ['ochre'] };
  for (const args of [{}, { script }, { planOf: { paints: ['ochre'], file: '/saved.json' } }]) {
    const cmd = buildCommand(spec({ options }), { mode: 'paint', out: '/o', ...args });
    assert.ok(!cmd.argv.includes('--inkfill'));
    assert.equal(value(cmd, 'drawing'), 'none');
  }
  const explicit = buildCommand(spec({ options, otherSets: [['palettewide', '1'], ['inkfill', '0.2']] }), { mode: 'paint', out: '/o', script });
  assert.equal(value(explicit, 'palettewide'), '1');
  assert.equal(value(explicit, 'inkfill'), '0.2');
});
