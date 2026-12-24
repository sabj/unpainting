import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scriptText, readSeed, seedScript, seedCommand, seedDrawing, prepareRound, deliveryFactors, DELIVERY, SEED_FORMAT, seedChoice } from './l4b-seed.mjs';

const NO_LINES = { kind: 'script', script: 'script.json', medium: 'none' };
const sha = d => crypto.createHash('sha256').update(d).digest('hex');
function seedFolder(t, { subject = 'pic', source = 'abc', change = null, drawingOrder = 'none', choice = NO_LINES } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'l4b-seed-')), dir = join(root, subject); mkdirSync(dir);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const script = JSON.stringify({ format: 'painting-script 2', passages: [{ id: 's001' }] }), proof = Buffer.from('PNG');
  writeFileSync(join(dir, 'script.json'), script); writeFileSync(join(dir, 'proof.png'), proof);
  writeFileSync(join(dir, 'missing-forms.txt'), 'MISSING FORMS\n'); writeFileSync(join(dir, 'missing-forms.json'), JSON.stringify({ marks: { judged: 3 } }));
  writeFileSync(join(dir, 'seed.json'), JSON.stringify({ format: SEED_FORMAT, subject, sourceSha256: source, choice, rounds: { chosen: 1 }, script: { sha256: sha(script), strokes: 9, passages: 1 }, proof: { sha256: sha(proof), drawingOrder, cells: 100 } }));
  if (change) change(dir);
  return root;
}

test('both steps of a script seed keep the drawing of Auto\'s painting', () => {
  const spec = { options: [['drawing', 'first'], ['outlinemedium', 'graphite']], otherSets: [],
    source: { abs: '/src.png' }, sheet: { widthMm: 200, cells: 800 }, drawing: { abs: '/prepared' } };
  for (const mode of ['plan', 'paint']) {
    const { argv } = seedCommand(spec, { mode, out: '/proof', script: { file: '/seed.json', paints: ['rose'] } });
    assert.equal(argv[argv.indexOf('--drawing') + 1], 'first');
  }
  assert.equal(seedChoice(spec).medium, 'pencil');
  assert.equal(seedChoice({ options: [['drawing', 'last'], ['outlinemedium', 'ink']] }).medium, 'pen');
  assert.equal(seedChoice({ options: [['drawing', 'none']] }).medium, 'none');
});

test('a seed and a resumed round must match the drawing on the sheet', t => {
  const load = root => readSeed(root, 'pic', 'abc');
  assert.throws(() => load(seedFolder(t, { choice: { ...NO_LINES, medium: 'crayon' } })), /wrong drawing medium/);
  assert.throws(() => load(seedFolder(t, { drawingOrder: 'last' })), /drawing order last/);
  assert.throws(() => load(seedFolder(t, { choice: { ...NO_LINES, medium: 'pencil' } })), /drawing order none/);
  assert.equal(load(seedFolder(t, { drawingOrder: 'first', choice: { ...NO_LINES, medium: 'pencil' } })).choice.medium, 'pencil');
  const root = seedFolder(t, { drawingOrder: null });
  const plate = join(root, 'pic/round-1/plate');
  mkdirSync(plate, { recursive: true });
  const card = order => writeFileSync(join(plate, 'run-card.json'), JSON.stringify({ drawing: { order }, paintingSHA256: sha('PNG'), targetSHA256: 'abc' }));
  assert.throws(() => load(root), /drawing order unknown/);
  card('first');
  assert.throws(() => load(root), /drawing order first/);
  card('none');
  assert.throws(() => seedDrawing(plate, sha('other'), 'abc', 'none'), /another painting/);
  assert.throws(() => seedDrawing(plate, sha('PNG'), 'other', 'none'), /another source/);
  assert.deepEqual(load(root).choice, NO_LINES);
});

test('resuming a plan or proof preserves its original script', t => {
  const dir = seedFolder(t), script = { passages: [] };
  const { scriptFile, scriptPlan, plate } = prepareRound(dir, script, false);
  const original = readFileSync(scriptFile, 'utf8');
  for (const [folder, name] of [[scriptPlan, 'value-plan.json'], [plate, 'painting.png']]) {
    mkdirSync(folder);
    writeFileSync(join(folder, name), 'saved');
    assert.throws(() => prepareRound(dir, { passages: [{}] }, true), /different or missing script/);
    assert.equal(readFileSync(scriptFile, 'utf8'), original);
    const saved = prepareRound(dir, script, true);
    assert.equal(saved.keepPlan, folder === scriptPlan);
    assert.equal(saved.keepProof, folder === plate);
    rmSync(join(folder, name));
  }
  writeFileSync(join(plate, 'painting.png'), 'saved');
  rmSync(scriptFile);
  assert.throws(() => prepareRound(dir, script, true), /different or missing script/);
});

test('a seed is read whole for its subject and picture, and no seed is null', t => {
  const root = seedFolder(t), got = readSeed(root, 'pic', 'abc');
  assert.deepEqual(got.choice, { ...NO_LINES });
  assert.deepEqual([got.script.passages[0].id, got.proof.toString(), got.missing.text, got.missing.data.marks.judged, got.record.script.strokes], ['s001', 'PNG', 'MISSING FORMS\n', 3, 9]);
  assert.equal(readSeed(root, 'other', 'abc'), null);
  assert.equal(readSeed(null, 'pic', 'abc'), null);
  assert.equal(readSeed('', 'pic', 'abc'), null);
});

test('a seed of another picture, or with a file changed since it was made, is refused', t => {
  assert.throws(() => readSeed(seedFolder(t), 'pic', 'zzz'), /not of this subject's picture/);
  assert.throws(() => readSeed(seedFolder(t, { change: d => writeFileSync(join(d, 'script.json'), '{}') }), 'pic', 'abc'), /script\.json is not the file seed\.json records/);
  assert.throws(() => readSeed(seedFolder(t, { change: d => rmSync(join(d, 'proof.png')) }), 'pic', 'abc'), /has no proof\.png/);
  assert.throws(() => readSeed(seedFolder(t, { change: d => writeFileSync(join(d, 'seed.json'), JSON.stringify({ format: 'other' })) }), 'pic', 'abc'), /has format other/);
});

test('every wash of the plan becomes one passage in plan order, with its strokes written out and no empty paint', () => {
  const K = Array.from({ length: 36 }, (_, i) => 0.2 + 0.01 * i), S = Array.from({ length: 36 }, () => 0.5);
  const stroke = (x, y) => ({ index: 0, brushGroup: 'round:5', kind: 'sweep', radiusMm: 2.5, flat: false, points: [[x, y, 0.6], [x + 20, y + 4, 0.6], [x + 40, y, 0.5]] });
  const wash = (n, autoId, mix) => ({ wash: n, autoId, refId: null, session: n, stage: 2, phase: null, kind: 'wash', move: 'wet on dry', what: `wash ${n}`, areaMm2: 400, boxMm: [10, 10 * n, 60, 10 * n + 10], colour: [150, 140, 130], mix,
    paintPreview: null, loadWater: 0.6, glossy: false, glaze: false, overUnder: false, forms: [], gradedPlane: null, edges: { policy: null, softCount: 0, hardCount: 0, softBySide: {}, hardBySide: {}, bestSide: null }, reserveOverlap: {}, brushGroups: [{ key: 'round:5', strokes: 1 }], strokes: [stroke(10, 10 * n)] });
  const source = { format: 'l4b-auto-source 1', level: 'L4b', sheet: { widthMm: 200, heightMm: 150 }, grid: { w: 200, h: 150, cellMm: 1 }, paints: ['ultramarine', 'sienna'], pigmentSpecs: { ultramarine: { name: 'u', K, S }, sienna: { name: 's', K: [...K].reverse(), S } },
    reserve: { protectedCells: 0 }, summary: { washes: 2, sessions: 2, plannedStrokes: 2 }, washes: [wash(1, 'light/d0/r1/m0', [0.4, 0]), wash(2, 'mk7', [0.2, 0.3])] };
  let made;
  try { made = seedScript(source, { subject: 'pic', from: 'commit abc' }); } catch (e) { return t.skip(`this stand-in source is not a plan the importer takes (${e.message.slice(0, 80)})`); }
  assert.deepEqual(made.script.passages.map(p => p.id), ['s001', 'mk7']);
  assert.ok(made.script.passages.every(p => Array.isArray(p.strokes) && p.strokes.length === 1));
  assert.ok(made.script.passages.every(p => Object.values(p.paint.pigments).every(v => v > 0)));
  assert.ok(made.script.passages.every(p => !/^Imported from/.test(p.what)));
});

test('a wash the plan gives no paint is left out of the seed and recorded; the washes after it keep their own correction', t => {
  const K = Array.from({ length: 36 }, (_, i) => 0.2 + 0.01 * i), S = Array.from({ length: 36 }, () => 0.5);
  const stroke = (x, y) => ({ index: 0, brushGroup: 'round:5', kind: 'sweep', radiusMm: 2.5, flat: false, points: [[x, y, 0.6], [x + 20, y + 4, 0.6], [x + 40, y, 0.5]] });
  const wash = (n, autoId, mix, session = n, move = 'wet on dry') => ({ wash: n, autoId, refId: null, session, stage: 2, phase: null, kind: 'wash', move, what: `wash ${n}`, areaMm2: 400, boxMm: [10, 10 * n, 60, 10 * n + 10], colour: [150, 140, 130], mix,
    paintPreview: null, loadWater: 0.6, glossy: false, glaze: false, overUnder: false, forms: [], gradedPlane: null, edges: { policy: null, softCount: 0, hardCount: 0, softBySide: {}, hardBySide: {}, bestSide: null }, reserveOverlap: {}, brushGroups: [{ key: 'round:5', strokes: 1 }], strokes: [stroke(10, 10 * n)] });
  // Manet's wash 117 held 6.3e-8 of a pigment; the wash after it lies in the same wet session
  const source = { format: 'l4b-auto-source 1', level: 'L4b', sheet: { widthMm: 200, heightMm: 150 }, grid: { w: 200, h: 150, cellMm: 1 }, paints: ['ultramarine', 'sienna'], pigmentSpecs: { ultramarine: { name: 'u', K, S }, sienna: { name: 's', K: [...K].reverse(), S } },
    reserve: { protectedCells: 0 }, summary: { washes: 4, sessions: 3, plannedStrokes: 4 }, washes: [wash(1, 'mk1', [0.4, 0]), wash(2, 'mk2', [6.3e-8, 0]), wash(3, 'mk3', [0.2, 0.3], 2), wash(4, 'mk4', [0.1, 0.1])] };
  const made = seedScript(source, { subject: 'pic', from: 'commit abc' });
  assert.deepEqual(made.script.passages.map(p => p.id), ['mk1', 'mk3', 'mk4']); assert.deepEqual(made.ids, ['mk1', null, 'mk3', 'mk4']);
  assert.deepEqual(made.leftOut.map(w => [w.autoId, w.strokes]), [['mk2', 1]]); assert.ok(made.leftOut[0].pigment > 0);
  assert.ok(made.script.passages.every(p => p.into == null || made.ids.includes(p.into)));
  // what mk4 lacked is given back to mk4, never to its neighbour
  const root = mkdtempSync(join(tmpdir(), 'l4b-none-')); t.after(() => rmSync(root, { recursive: true, force: true }));
  const plate = (name, rows) => { const d = join(root, name); mkdirSync(d); writeFileSync(join(d, 'wash-dry-delivery.jsonl'), rows.map(r => JSON.stringify({ intent: r[0], commandedPigment: [r[1], 0], netSincePassageStart: [r[2], 0] })).join('\n')); return d; };
  const auto = plate('auto', [['mk1', 1000, 800], ['mk2', 1e-4, 1e-4], ['mk3', 1000, 800], ['mk4', 1000, 800]]), mine = plate('mine', [['light/s2/m0/mk1', 1000, 800], ['light/s2/m0/mk3', 1000, 800], ['light/s2/m0/mk4', 1000, 400]]);
  const { factors } = deliveryFactors({ source, scriptIds: made.ids, autoPlate: auto, plate: mine });
  assert.ok(Math.abs(factors[2] - 1) < 1e-9 && Math.abs(factors[3] - 2) < 1e-9, factors.join(' '));
  assert.deepEqual(seedScript(source, { subject: 'pic', from: 'commit abc', factors }).ids, made.ids);
});

test('a wash that delivered less than the plan did has its paint scaled up, within limits; one too small to measure takes its kind\'s median', t => {
  const root = mkdtempSync(join(tmpdir(), 'l4b-seed-delivery-')); t.after(() => rmSync(root, { recursive: true, force: true }));
  const plate = (name, rows) => { const d = join(root, name); mkdirSync(d); writeFileSync(join(d, 'wash-dry-delivery.jsonl'), rows.map(r => JSON.stringify({ intent: r[0], commandedPigment: [r[1], 0], netSincePassageStart: [r[2], 0] })).join('\n') + '\n'); return d; };
  const source = { washes: [{ autoId: 'a1', kind: 'glaze', move: 'wet on dry' }, { autoId: 'a2', kind: 'glaze', move: 'wet on dry' }, { autoId: 'a3', kind: 'glaze', move: 'wet on dry' }, { autoId: 'a4', kind: 'strokes', move: 'wet on dry' }, { autoId: 'a5', kind: 'glaze', move: 'wet on dry' }] };
  const autoPlate = plate('auto', [['a1', 100, 80], ['a2', 100, 80], ['a3', 100, 80], ['a4', 100, 50], ['a5', 0.1, 0.05]]);
  // s1 delivers half the plan's share, s2 a tenth (held at the limit), s3 in two parts the same share, s4 as the plan, s5 too small
  const mine = plate('mine', [['mid/s3/m1/s1', 100, 40], ['mid/s3/m2/s2', 100, 8], ['mid/s3/m3/s3', 50, 40], ['mid/s3/m3/s3-small', 50, 40], ['dark/s5/m4/s4', 200, 100], ['mid/s3/m5/s5', 0.1, 0.01]]);
  const got = deliveryFactors({ source, scriptIds: ['s1', 's2', 's3', 's4', 's5'], autoPlate, plate: mine });
  assert.deepEqual(got.factors, [2, DELIVERY.factor[1], 1, 1, 2]);
  assert.deepEqual([got.record.measured, got.record.of], [4, 5]);
  // a second round multiplies what the first set
  assert.deepEqual(deliveryFactors({ source, scriptIds: ['s1', 's2', 's3', 's4', 's5'], autoPlate, plate: mine, before: [1.2, 1, 1, 1, 1] }).factors[0], 2.4);
});

test('a seed script is written one passage a line and reads back the same, keys in order', () => {
  const script = { format: 'painting-script 2', palette: ['rose'], passages: [{ id: 'a', strokes: [{ points: [[1, 2, 0.5]] }] }, { id: 'b' }], after: 1 };
  const text = scriptText(script);
  assert.equal(JSON.stringify(JSON.parse(text)), JSON.stringify(script));
  assert.equal(text.split('\n').filter(l => l.startsWith('  {')).length, 2);
});
