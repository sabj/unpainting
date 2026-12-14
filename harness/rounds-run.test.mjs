// The levels of fixed rounds with the stand-in model and a stand-in painter: L1, L2 and L3, each a fresh session
// handed no other level's result, and the replay-only L4-retry from an earlier result. What is sent, what is kept and what
// the records hold are the real code's (rounds-run.mjs); only the painter and the model are stand-ins.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { roundsRun } from './rounds-run.mjs';
import { standInScript } from './rounds-standin.mjs';
import { previousHanded, shapesHandedRounds, shapesCsv } from './rounds-levels.mjs';
import { withoutLevel, BRIEF_VERSION } from './brief.mjs';
import { LEVELS, levelOf, handedAt } from './levels.mjs';
import { parseArgs } from './args.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.resolve(HERE, '..');
const png = (w, h, background) => sharp({ create: { width: w, height: h, channels: 3, background } }).png().toBuffer();

/** A subject's files in `dir` and one run of `level` on them, with the stand-in for cli.mjs's side. */
async function world(dir) {
  const f = n => path.join(dir, n);
  fs.writeFileSync(f('source.png'), await png(60, 80, '#a08060')); fs.writeFileSync(f('auto.png'), await png(60, 80, '#9080a0')); fs.writeFileSync(f('study.png'), await png(60, 80, '#c0b090'));
  // a form map: grey value 1 in the middle of the sheet
  fs.writeFileSync(f('mask.png'), await sharp({ create: { width: 60, height: 80, channels: 3, background: '#000000' } }).composite([{ input: await png(20, 20, { r: 1, g: 1, b: 1 }), left: 20, top: 30 }]).png().toBuffer());
  fs.writeFileSync(f('shapes.json'), JSON.stringify({ format: 'study-shapes 1', sheet: { widthMm: 120, heightMm: 160 }, shapes: [{ n: 1, colour: [200, 150, 100], areaMm2: 900, paper: false, inside: null, boxMm: [30, 40, 60, 70], forms: [{ name: 'cat face', share: 0.8 }], polygons: [[[30, 40], [60, 40], [60, 70], [30, 70]]] }, { n: 2, colour: [240, 240, 235], areaMm2: 30, paper: true, inside: 1, boxMm: [40, 50, 45, 56], forms: [], polygons: [[[40, 50], [45, 50], [45, 56]]] }] }));
  const run = (level, out) => ({ spec: { id: 'tabby', sheet: { widthMm: 120, heightMm: 160, cells: 400 } }, authorFull: { key: 'dry-rounds', name: 'Scripted stand-in', id: null, cli: 'dry', work: 'rounds' },
    record: { out, plate: path.join(out, 'plate'), sheet: { widthMm: 120, heightMm: 160 }, subject: { id: 'tabby', sourceAbs: f('source.png') }, drawing: { medium: 'pencil (graphite)', files: [] }, studies: [{ role: 'block-in', abs: f('study.png') }, { role: 'middle study', abs: f('study.png') }],
      masks: { receipt: 'r', mask: f('mask.png'), forms: [{ id: 1, name: 'cat face', kind: 'face' }] }, author: { key: 'dry-rounds', name: 'Scripted stand-in', level, tryNumber: 1, budget: { looks: 3 } } } });
  const lent = (level, previous = null) => {
    const seen = { looks: [], compiled: [], final: null, toolsChecked: 0 };
    return { seen, root: ROOT, looksMost: 3, wallMinutes: 60, level, terms: handedAt(levelOf(level), { previous }), previous, say: () => {}, guard: () => {}, slot: () => fn => fn(),
      shapesFile: () => f('shapes.json'), autoOf: async () => { seen.autoAsked = (seen.autoAsked ?? 0) + 1; return { painting: f('auto.png'), washes: 'THE CODE PLANNER\'S PLAN IN NUMBERS\n121 washes\n\nEACH WASH:\n1 | stage 1 | a big wash', from: 'prepared/x', paintingSha256: 'a1', planSha256: 'b2' }; }, toolsCheck: async () => { seen.toolsChecked++; },
      compile: async (r, choice, script, plate) => { seen.compiled.push({ choice, script }); return { ok: true, rows: script.passages.map(p => ({ stage: p.stage })), table: script.passages.map(p => `${p.id} | stage ${p.stage}`), summary: { passages: script.passages.length, washes: script.passages.length, strokes: 10, widestBrushMm: 17 }, plate }; },
      look: async (r, choice, script, plate, at, compiled, ask) => { seen.looks.push({ ask, choice }); fs.mkdirSync(plate, { recursive: true }); const painting = path.join(plate, 'painting.png'); fs.writeFileSync(painting, await png(ask.region ? 400 : 200, ask.region ? 533 : 267, '#e8d8c8')); return { ok: true, painted: { painting, seconds: 60, cells: ask.region ? 400 : 200, fullCells: 400, until: ask.until } }; },
      paintChoice: async (r, fin) => { seen.final = fin; fs.mkdirSync(r.record.plate, { recursive: true }); fs.writeFileSync(path.join(r.record.plate, 'painting.png'), await png(60, 80, '#d8c8b8')); fs.writeFileSync(path.join(r.record.out, 'run.json'), JSON.stringify(r.record)); } };
  };
  return { run, lent };
}
const read = (out, f) => fs.readFileSync(path.join(out, 'author', f), 'utf8');

test('prepared drawing feedback reaches the next L3 reply and stays private at L1 and L2', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rounds-drawing-feedback-'));
  try {
    const w = await world(dir);
    const words = 'Your drawing: rule 1 (after) matched 5 of 5.\n2 selected prepared graphite strokes will be drawn in ink.';
    for (const level of ['L1', 'L2', 'L3']) {
      const out = path.join(dir, level), r = w.run(level, out), x = w.lent(level);
      const script = standInScript(r.spec.sheet);
      r.authorFull.replies = [JSON.stringify({ ...script, medium: 'pen' }), JSON.stringify({ done: true }), JSON.stringify({ done: true })];
      const compile = x.compile;
      x.compile = async (...args) => ({ ...await compile(...args), drawingFeedback: words });
      await roundsRun(r, x);
      const rounds = JSON.parse(read(out, 'rounds.json')).rounds;
      assert.match(rounds[0].sent.text, /Give your script, or request a free source zoom first/);
      assert.equal(rounds[1].sent.text.includes(words), level === 'L3');
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the levels in fixed rounds with the stand-in (Option A): L2 visual studies only (no drawing/forms/shapes); L3 opt-in drawing + forms + shapes + Auto; L1 bare', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rounds-ladder-'));
  try {
    const w = await world(dir), out = l => path.join(dir, l);
    // level 2 (Option A): the subject and colour studies ONLY; no prepared drawing, no named forms, no traced shapes, nothing of Auto; prepared drawing forced off
    const r2 = w.run('L2', out('L2')), x2 = w.lent('L2'); await roundsRun(r2, x2);
    const k2 = JSON.parse(read(out('L2'), 'rounds.json')), p2 = read(out('L2'), 'rounds-prompt.txt');
    assert.deepEqual(k2.picturesGiven, ['source.jpg', 'study_1.jpg', 'study_2.jpg']);
    assert.doesNotMatch(p2, /drawing\.jpg|forms\.png|forms picture|cat face|traced-shapes|auto-painting|Auto's plan|CODE PLANNER'S PLAN|your-previous-painting|YOUR PREVIOUS SCRIPT/);
    assert.match(p2, /Three colour studies are given for visual value and colour reference/);
    assert.ok(x2.seen.compiled.every(c => c.choice.tools.medium === 'none'), 'L2 never lays the prepared drawing');
    assert.equal(x2.seen.final.choice.tools.medium, 'none');
    assert.equal(x2.seen.autoAsked, undefined, 'L2 asks for nothing of Auto'); assert.equal(r2.record.author.autoHanded, undefined);
    assert.match(p2, /fixed rounds/); assert.doesNotMatch(p2, /LOOKS_MOST|LOOKS_WHOLE/); assert.match(p2, /3 look units for this try, enough for 10 looks of the whole script/);
    assert.deepEqual([r2.record.author.brief.version, r2.record.author.brief.sha256.length], [BRIEF_VERSION, 64]);
    assert.equal(k2.ended, 'done'); assert.deepEqual(k2.rounds.map(q => q.kind), ['script', 'edits', 'edits', 'done']);
    // a look sends back the sheet only, with the sheet's own numbers and no named-form leak
    assert.deepEqual(k2.rounds[1].sent.images, ['looks/1/sheet.jpg']); assert.match(k2.rounds[1].sent.text, /THE SHEET AS IT DRIED/); assert.doesNotMatch(k2.rounds[1].sent.text, /TOO DARK|TOO PALE|study|named forms/i);
    assert.ok(x2.seen.looks.every(l => l.ask.until === 1 || l.ask.until == null)); assert.equal(x2.seen.looks.length, 3);
    const crop = k2.looks[2];
    assert.equal(crop.size, 'full'); assert.equal(crop.painted.cells, crop.painted.fullCells);
    assert.deepEqual(crop.receipt.box, [36, 48, 84, 112]);
    assert.equal(crop.receipt.deliveredRound, 3); assert.equal(k2.detailLook.accepted, true);
    assert.match(read(out('L2'), 'looks/3/numbers.txt'), /ZOOMED SIDE-BY-SIDE REGION CROP \(left: native source, right: your dried sheet\): x 30\.9–89\.1 mm, y 42\.6–117\.4/);
    assert.ok(Array.isArray(crop.painted.sourceCropBox) && crop.painted.sourceCropBox.length === 4, 'side-by-side region look records matching source crop box');
    const wholeMeta = await sharp(path.join(out('L2'), 'author/looks/1/sheet.jpg')).metadata();
    const cropMeta = await sharp(path.join(out('L2'), 'author/looks/3/sheet.jpg')).metadata();
    assert.ok(cropMeta.width < wholeMeta.width, 'region delivery is an actual cropped view');
    // the record: a session-shaped record cli.mjs writes usage.json from, and the transcript; no previous level, no ladder
    const s2 = r2.record.author.session;
    assert.deepEqual([s2.work, s2.level, s2.looks.length, s2.editRounds, s2.rewrites, s2.submitted.kind, s2.ladder, s2.previousLevel], ['rounds', 'L2', 3, 2, 0, 'script', null, null]);
    assert.ok(r2.record.author.tokenSplit.reported && r2.record.author.tokensOut > 0); assert.ok(s2.rounds.every(q => q.tokens && q.seconds != null));
    for (const f of ['rounds.md', 'folder/script.json', 'folder/choice.json', 'looks/2/numbers.txt', 'sent/source.jpg', 'sent/study_1.jpg']) assert.ok(fs.existsSync(path.join(out('L2'), 'author', f)), f);
    // level 3 (Option A): full packet (opt-in prepared drawing, named forms, traced shapes, Auto plan & painting); blank paper unless script opts in
    const r3 = w.run('L3', out('L3')), x3 = w.lent('L3'); await roundsRun(r3, x3);
    const k3 = JSON.parse(read(out('L3'), 'rounds.json')), p3 = read(out('L3'), 'rounds-prompt.txt');
    assert.deepEqual(k3.picturesGiven, ['source.jpg', 'drawing.jpg', 'study_1.jpg', 'study_2.jpg', 'traced-shapes.jpg', 'auto-painting.jpg']); assert.equal(x3.seen.autoAsked, 1);
    assert.match(p3, /1\. cat face \(face\): box x 40 to 80, y 60 to 100 mm/);
    assert.match(p3, /## Data: traced shapes[\s\S]*\n1, #c89664, 900 mm², box 30-60,40-70\n/); assert.doesNotMatch(p3, /\n2, #/, 'a shape too small to be numbered is not listed'); assert.ok(p3.indexOf('## Data: traced shapes') > p3.indexOf('## Appendix C')); assert.match(p3, /may cut across a form/); assert.match(p3, /`traced-shapes\.jpg`, TRACED SHAPES: .* px per mm\./);
    assert.match(p3, /### Auto's plan/); assert.match(p3, /`auto-painting\.jpg`, AUTO'S PAINTING: the finished painting of this subject by Auto/); assert.match(p3, /THE CODE PLANNER'S PLAN IN NUMBERS\n121 washes/); assert.match(p3, /cannot be handed in/);
    assert.match(p3, /prepared drawing is optional and OFF by default/);
    assert.equal(x3.seen.final.choice.tools.medium, 'none', 'L3 defaults to blank paper unless script explicitly opts into prepared drawing');
    assert.deepEqual(x3.seen.final.script.passages.find(p => p.id === 's1').regions, [[[30, 40], [60, 40], [60, 70], [30, 70]]]);
    assert.deepEqual(r3.record.author.session.shapeReuse, { passages: 5, reuse: 1, share: 0.2 });
    assert.deepEqual(JSON.parse(read(out('L3'), 'folder/script.json')).passages.find(p => p.id === 's1').regions, [[[30, 40], [60, 40], [60, 70], [30, 70]]], 'effective hand-in stores resolved script for exact replay');
    assert.deepEqual(JSON.parse(read(out('L3'), 'folder/raw-script.json')).passages.find(p => p.id === 's1').shapes, [1], 'raw authored script with numbered shapes preserved beside resolved script');
    assert.equal(JSON.parse(read(out('L3'), 'folder/choice.json')).medium, 'none', 'effective choice.json records medium: none when L3 opt-in drawing was not selected');
    assert.doesNotMatch(p3, /"medium": "pencil \(graphite\)"|"medium": "ink"/, 'brief never tells models to send refused display medium strings');
    assert.doesNotMatch(p3, /your-previous-painting|YOUR PREVIOUS SCRIPT|level L2\)/); assert.equal(k3.lookUnits.budget, 3); assert.equal(r3.record.author.previousTry, undefined); assert.equal(r3.record.author.session.ladder, null);
    assert.deepEqual(r3.record.author.autoHanded, { plan: true, painting: true, from: 'prepared/x', paintingSha256: 'a1', planSha256: 'b2' });
    // the brief is the same text at every level outside its marked level block (no added coaching)
    assert.equal(withoutLevel(p3), withoutLevel(p2));
    // level 1: the subject alone; no drawing, study, form, shape or anything of Auto is sent or named, and the prepared drawing is never laid
    const r1 = w.run('L1', out('L1')), x1 = w.lent('L1'); await roundsRun(r1, x1);
    const k1 = JSON.parse(read(out('L1'), 'rounds.json')), p1 = read(out('L1'), 'rounds-prompt.txt');
    assert.deepEqual(k1.picturesGiven, ['source.jpg']); assert.doesNotMatch(p1, /study_1|drawing\.jpg|cat face|## FORMS|DRAWING_NOTE|INPUT_LIST|SHEET_W|traced-shapes|auto-painting|Auto's plan/); assert.match(p1, /nothing is on the sheet before you start/); assert.equal(withoutLevel(p1), withoutLevel(p2)); for (const p of [p1, p2, p3]) assert.match(p, /- Time: 60 minutes of author time/);
    assert.deepEqual(k1.clock, { policy: 'author reply time', authorLimitMinutes: 60, wallLimitMinutes: 180 });
    assert.ok(x1.seen.compiled.every(c => c.choice.tools.medium === 'none')); assert.equal(x1.seen.final.choice.tools.medium, 'none'); assert.equal(r1.record.author.session.level, 'L1'); assert.equal(x1.seen.autoAsked, undefined);
    assert.equal(k1.ended, 'done');
    // An older hand-in can omit the effective drawing medium. Replaying it must
    // preserve the level's blank sheet and must not ask the author again.
    const source = path.join(out('L1'), 'author', 'folder', 'choice.json');
    const savedChoice = JSON.parse(fs.readFileSync(source, 'utf8'));
    delete savedChoice.medium;
    fs.writeFileSync(source, JSON.stringify(savedChoice));
    fs.writeFileSync(path.join(out('L1'), 'run.json'), JSON.stringify({ subject: { id: r1.spec.id }, author: { ...r1.record.author, key: r1.authorFull.key } }));
    const replay = w.run('L1', out('L1-replay')), replayLent = w.lent('L1');
    replay.record.author.from = out('L1');
    replayLent.slot = () => { throw new Error('replay tried to call a model'); };
    await roundsRun(replay, replayLent);
    assert.equal(replayLent.seen.final.choice.tools.medium, 'none');
    assert.equal(replay.record.author.session.reusedFrom, out('L1'));
    assert.equal(read(out('L1-replay'), 'rounds.json'), read(out('L1'), 'rounds.json'));
    // no benchmark level takes an earlier result: the old "L4 after L2" is the replay level L4-retry only, and it names its ladder
    for (const l of ['L1', 'L2', 'L3']) assert.throws(() => w.lent(l, out('L2')), /one fresh session, handed no other level's result/);
    const rr = w.run('L4-retry', out('L4-retry')), xr = w.lent('L4-retry', out('L2')); await roundsRun(rr, xr);
    assert.deepEqual([rr.record.author.ladder, rr.record.author.session.previousLevel], ['L4-retry after L2', 'L2']); assert.match(read(out('L4-retry'), 'rounds-prompt.txt'), /Your own previous painting of this subject \(level L2\)/);
    assert.deepEqual(JSON.parse(read(out('L4-retry'), 'rounds.json')).picturesGiven.slice(-2), ['your-previous-painting.jpg', 'traced-shapes.jpg']); assert.equal(xr.seen.autoAsked, undefined);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a retry is refused without a previous run that handed in its own script and was painted', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rounds-prev-'));
  try {
    assert.throws(() => previousHanded(dir, { subject: 's', author: 'a' }), /no finished run/);
    fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify({ subject: { id: 's' }, author: { key: 'b' } }));
    assert.throws(() => previousHanded(dir, { subject: 's', author: 'a' }), /not a run of a on s/);
    fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify({ subject: { id: 's' }, author: { key: 'a', level: 'L2' } }));
    assert.throws(() => previousHanded(dir, { subject: 's', author: 'a' }), /kept no script of its own/);
    fs.mkdirSync(path.join(dir, 'author', 'folder'), { recursive: true }); fs.writeFileSync(path.join(dir, 'author', 'folder', 'script.json'), '{"passages": []}');
    assert.throws(() => previousHanded(dir, { subject: 's', author: 'a' }), /full-size painting is not there/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('level 1 is rounds only; the traced shapes are a picture and a list', async () => {
  assert.equal(LEVELS.L1.noInputs, true); assert.equal(handedAt(levelOf('L1'), {}).noInputs, true); assert.equal(handedAt(levelOf('L2'), {}).noInputs, undefined);
  assert.throws(() => parseArgs(['s', 'paint', '--author', 'neon-m', '--level', 'L1']), /fixed rounds/); assert.equal(parseArgs(['s', 'paint', '--author', 'neon-m', '--level', 'L1', '--work', 'rounds']).level, 'L1');
  const h = await shapesHandedRounds({ shapes: [{ n: 7, colour: [1, 2, 3], areaMm2: 500, boxMm: [0, 0, 10, 10], polygons: [[[0, 0], [10, 0], [10, 10]]] }] }, { widthMm: 100, heightMm: 50 });
  assert.equal(h.list[0], '7, #010203, 500 mm², box 0-10,0-10'); assert.equal(shapesCsv({ shapes: [{ n: 7, colour: [1, 2, 3], areaMm2: 500.4, boxMm: [0, 0, 10.4, 9.6], paper: true, inside: 3 }] }), 'n,hex,area_mm2,x0,x1,y0,y1,paper,inside\n7,#010203,500,0,10,0,10,1,3\n'); assert.equal((await sharp(h.picture).metadata()).width, 1400);
});

test('L2 and L3 receive factual real-size and scale-calibration lines inside the level block while L1 stays bare', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rounds-scale-'));
  try {
    const w = await world(dir), out = l => path.join(dir, l);
    const withScale = r => { r.spec.realSize = { heightCm: 16, widthCm: 12, nominal: false, part: false }; r.spec.source = { px: [720, 960] }; return r; };
    const r1 = withScale(w.run('L1', out('L1'))), r2 = withScale(w.run('L2', out('L2'))), r3 = withScale(w.run('L3', out('L3')));
    await roundsRun(r1, w.lent('L1'));
    await roundsRun(r2, w.lent('L2'));
    await roundsRun(r3, w.lent('L3'));
    const p1 = read(out('L1'), 'rounds-prompt.txt'), p2 = read(out('L2'), 'rounds-prompt.txt'), p3 = read(out('L3'), 'rounds-prompt.txt');
    assert.doesNotMatch(p1, /Your sheet is 1× the original|source px\/mm/);
    for (const p of [p2, p3]) {
      assert.match(p, /The original is 16 x 12 cm; your sheet is 16 x 12 cm \(height x width\)\./);
      assert.match(p, /Your sheet is 1× the original: a 1 mm mark of the artist's is 1 mm here; the picture you are given carries detail down to about 0\.33 mm on your sheet \(6 source px\/mm\)\./);
    }
    assert.equal(withoutLevel(p1), withoutLevel(p2));
    assert.equal(withoutLevel(p2), withoutLevel(p3));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('multi-tile native source tiles are sent at round 0 for L1 and L2, free see zoom writes image-only crops, and L1–L2 still never receive numeric source measurements', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rounds-tiles-'));
  try {
    const f = n => path.join(dir, n);
    // 1664x2104 source -> 2x2 = 4 native tiles; distinct dark source vs pale dried sheet to prove sheetNumbers never measures source.
    fs.writeFileSync(f('source.png'), await png(1664, 2104, '#201810'));
    fs.writeFileSync(f('study.png'), await png(200, 250, '#c0b090'));
    const run = (level, out, replies = null) => ({
      spec: { id: 'tiled', sheet: { widthMm: 290, heightMm: 367, cells: 800 } },
      authorFull: { key: 'dry-rounds', name: 'Scripted stand-in', id: null, cli: 'dry', work: 'rounds', ...(replies ? { replies } : {}) },
      record: {
        out, plate: path.join(out, 'plate'), sheet: { widthMm: 290, heightMm: 367 },
        subject: { id: 'tiled', sourceAbs: f('source.png') }, drawing: { medium: 'pencil (graphite)', files: [] },
        studies: [{ role: 'block-in', abs: f('study.png') }], masks: { receipt: null, mask: null, forms: [] },
        author: { key: 'dry-rounds', name: 'Scripted stand-in', level, tryNumber: 1, budget: { looks: 3 } },
      },
    });
    const lent = level => ({
      root: ROOT, looksMost: 3, wallMinutes: 60, level, terms: handedAt(levelOf(level), {}), previous: null,
      say: () => {}, guard: () => {}, slot: () => fn => fn(), toolsCheck: async () => {},
      compile: async (r, choice, script, plate) => ({ ok: true, rows: script.passages.map(p => ({ stage: p.stage })), table: script.passages.map(p => `${p.id} | stage ${p.stage}`), summary: { passages: script.passages.length, washes: script.passages.length, strokes: 10, widestBrushMm: 17 }, plate }),
      look: async (r, choice, script, plate, at, compiled, ask) => {
        fs.mkdirSync(plate, { recursive: true });
        const painting = path.join(plate, 'painting.png');
        fs.writeFileSync(painting, await png(ask.region ? 800 : 400, ask.region ? 1012 : 506, '#e8e0d8'));
        return { ok: true, painted: { painting, seconds: 20, cells: ask.region ? 800 : 400, fullCells: 800, until: ask.until } };
      },
      paintChoice: async () => {},
    });
    // L1 receives source + 4 native tiles; zero studies, zero numeric source stats.
    const out1 = path.join(dir, 'L1');
    await roundsRun(run('L1', out1), lent('L1'));
    const k1 = JSON.parse(read(out1, 'rounds.json')), p1 = read(out1, 'rounds-prompt.txt');
    assert.deepEqual(k1.picturesGiven, ['source.jpg', 'source-tile-1.jpg', 'source-tile-2.jpg', 'source-tile-3.jpg', 'source-tile-4.jpg']);
    assert.match(p1, /SUBJECT TILE 1\/4: native-resolution source tile covering x 0–152, y 0–190\.5 mm[\s\S]*5\.7 px per mm/);
    assert.doesNotMatch(p1, /mean lightness|L\*|darkest twentieth|study_1/i);
    for (let i = 1; i <= 4; i++) {
      const m = await sharp(path.join(out1, 'author/sent', `source-tile-${i}.jpg`)).metadata();
      assert.ok(m.width <= 1568 && m.height <= 1568, `tile ${i} <= 1568 px`);
      assert.ok(m.width >= 872 && m.height >= 1092, `tile ${i} preserves native pixel dimensions`);
    }
    // L2 receives source + 4 native tiles + study; region look measures ONLY dried sheet (pale L* ~90, never dark source L* ~10!).
    const out2 = path.join(dir, 'L2');
    await roundsRun(run('L2', out2), lent('L2'));
    const k2 = JSON.parse(read(out2, 'rounds.json'));
    assert.deepEqual(k2.picturesGiven, ['source.jpg', 'source-tile-1.jpg', 'source-tile-2.jpg', 'source-tile-3.jpg', 'source-tile-4.jpg', 'study_1.jpg']);
    assert.equal(k2.looks[2].painted.sheetNumbers.meanLightness > 80, true, 'sheetNumbers reads dried sheet only, never dark source');
    assert.ok(k2.looks[2].cost < 0.25, `region look priced by sheet area (${k2.looks[2].cost}), not full passage share`);
    assert.doesNotMatch(k2.rounds[3].sent.text, /TOO DARK|TOO PALE|study/i);
    // L2 with free `see` zoom before first script creates author/sees/1.jpg at native resolution, 0 units, logged in rounds.json.
    const { standInScript } = await import('./rounds-standin.mjs');
    const outSee = path.join(dir, 'L2-see');
    const seeReplies = [
      JSON.stringify({ see: [40, 50, 120, 140] }),
      JSON.stringify({ ...standInScript({ widthMm: 290, heightMm: 367 }), look: { region: [40, 50, 120, 140] } }),
      JSON.stringify({ done: true }),
    ];
    await roundsRun(run('L2', outSee, seeReplies), lent('L2'));
    const kSee = JSON.parse(read(outSee, 'rounds.json'));
    assert.equal(kSee.sees.length, 1);
    assert.equal(kSee.sees[0].cost, 0);
    assert.ok(fs.existsSync(path.join(outSee, 'author/sees/1.jpg')));
    const seeMeta = await sharp(path.join(outSee, 'author/sees/1.jpg')).metadata();
    assert.ok(seeMeta.width <= 1568 && seeMeta.height <= 1568);
    assert.doesNotMatch(kSee.rounds[1].sent.text, /mean lightness|L\*|darkest|TOO DARK/i);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a region zoom returns only permitted study views and a staged region look delivers the local contact', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rounds-region-studies-'));
  try {
    const w = await world(dir), box = [36, 48, 84, 112];
    for (const level of ['L1', 'L2']) {
      const out = path.join(dir, level), r = w.run(level, out), x = w.lent(level);
      const script = standInScript(r.spec.sheet);
      r.authorFull.replies = [JSON.stringify({ see: box }), JSON.stringify({ ...script, look: { until: 1, region: box } }), JSON.stringify({ done: true }), JSON.stringify({ done: true })];
      const fixture = x.look;
      x.look = async (...args) => {
        const q = await fixture(...args), ask = args.at(-1);
        if (ask.until && ask.region) {
          q.painted.contactSheet = path.join(args[3], 'stage-contact.png');
          fs.writeFileSync(q.painted.contactSheet, await png(400, 533, '#7c3935'));
        }
        return q;
      };
      await roundsRun(r, x);
      const k = JSON.parse(read(out, 'rounds.json'));
      const zoom = k.rounds[1].sent;
      assert.equal(k.sees[0].cost, 0);
      assert.deepEqual(zoom.images.map(f => path.basename(f)), level === 'L1' ? ['1.jpg'] : ['1.jpg', '1-studies.jpg']);
      if (level === 'L2') assert.match(zoom.text, /Verified registration was unavailable/);
      const region = k.rounds.find(q => q.sent.images.some(f => f.endsWith('stage-contact.jpg')));
      assert.ok(region); assert.match(region.sent.text, /same region immediately after/);
      assert.equal(region.sent.images.length, 2);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a round\'s command runs under the harness profile (claude too): the home folder is hidden but for its program and sign-in', { skip: process.platform !== 'darwin' }, async () => {
  const { roundsProfile } = await import('./rounds-call.mjs');
  const { execFileSync } = await import('node:child_process');
  const os = (await import('node:os')).default, fs = (await import('node:fs')).default, path = (await import('node:path')).default;
  const tmp = fs.realpathSync(os.tmpdir()), cwd = fs.mkdtempSync(path.join(tmp, 'unpaint-rounds-t-')), iso = fs.mkdtempSync(path.join(tmp, 'unpaint-iso-t-'));
  const home = fs.mkdtempSync(path.join(tmp, 'fakehome-')); fs.mkdirSync(path.join(home, '.ssh')); fs.writeFileSync(path.join(home, '.ssh', 'id'), 'k'); fs.mkdirSync(path.join(home, '.claude')); fs.writeFileSync(path.join(home, '.claude', 's'), 'x');
  try {
    for (const cli of ['claude', 'codex', 'agy']) {
      const { profile } = roundsProfile({ key: 't', cli }, { home, cwd, isoHome: iso, deny: ['/nonexistent-repo'] });
      const can = f => { try { execFileSync('sandbox-exec', ['-p', profile, '/bin/cat', f], { stdio: 'ignore' }); return true; } catch { return false; } };
      assert.equal(can(path.join(home, '.ssh', 'id')), false, `${cli}: the home folder is hidden`);
      assert.equal(can(path.join(home, '.claude', 's')), cli === 'claude', `${cli}: claude alone reads its own settings folder`);
      fs.writeFileSync(path.join(cwd, 'own.txt'), 'o'); assert.ok(can(path.join(cwd, 'own.txt')), `${cli}: its folder is read`);
    }
  } finally { for (const d of [cwd, iso, home]) fs.rmSync(d, { recursive: true, force: true }); }
});
