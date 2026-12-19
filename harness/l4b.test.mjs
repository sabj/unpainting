import test from 'node:test';
import assert from 'node:assert/strict';
import { applyPreparedDrawingPolicy, levelOf, handedAt, BENCHMARK_LEVELS } from './levels.mjs';
import { levelBlock } from './brief.mjs';

test('L4b open-book level is registered with openBook=true and stays off default honest BENCHMARK_LEVELS', () => {
  assert.ok(!BENCHMARK_LEVELS.includes('L4b'), 'L4b is a separate open-book track, not mixed into honest L1-L4');
  const lv = levelOf('L4b');
  assert.equal(lv.work, 'session');
  assert.equal(lv.openBook, true);
  const h = handedAt(lv, { work: 'session' });
  assert.equal(h.openBook, true);
  assert.equal(h.auto, true);
  assert.equal(h.shapes, true);
  assert.throws(() => handedAt(lv, { work: 'rounds' }), /open session/);
});

test('L4b brief enables full pixel access, drops eyes-only disqualification, and states Auto complexity budget', () => {
  const txt = levelBlock({
    level: 'L4b',
    pictures: [{ name: 'inputs/source.png', label: 'SUBJECT', what: 'the picture to paint.' }],
    session: {
      steps: 1000,
      reverts: 20,
      showCost: 0.05,
      openBook: true,
      autoBudget: { autoStrokes: 8080, autoWashes: 770, autoUnit: { look: 4992, plan: 17194 }, maxStrokes: 16160, maxGzipBytes: 24576 },
    },
  });
  assert.match(txt, /OPEN-BOOK OPTIMIZATION MODE \(Level L4b\)/);
  assert.match(txt, /full unrestricted read access/);
  assert.doesNotMatch(txt, /no human-ness progression judge applies/);
  assert.match(txt, /How it is judged/);
  assert.match(txt, /Elo/);
  assert.match(txt, /do not tile the sheet/);
  assert.match(txt, /Auto supplies a comparison and a budget/);
  assert.match(txt, /at most 16160 strokes/);
  assert.match(txt, /rendering unit 4992/);
  assert.doesNotMatch(txt, /gzipped bytes/);
  assert.doesNotMatch(txt, /\[object Object\]/);
  assert.doesNotMatch(txt, /Auto 0\.5/);
  assert.doesNotMatch(txt, /disqualifies the/);
});

test('only open book starts with prepared structure and still accepts selective edits', () => {
  const policy = level => handedAt(levelOf(level), { work: 'session' }).preparedDrawing;
  assert.equal(policy('L4'), 'opt-in');
  assert.equal(policy('L4b'), true);
  const base = { kind: 'script', script: 'script.json' };
  assert.equal(applyPreparedDrawingPolicy(base, policy('L4b')), base);
  const selective = { ...base, tools: { linesEdit: { rules: [{ where: { part: 'tone' }, do: 'drop' }] } } };
  assert.equal(applyPreparedDrawingPolicy(selective, policy('L4b')), selective);
  const brief = level => levelBlock({ level, pictures: [], session: { openBook: level === 'L4b' } });
  assert.match(brief('L4b'), /Start with the prepared drawing/);
  assert.doesNotMatch(brief('L4'), /Start with the prepared drawing/);
});

test('the L4b brief says once that code may read the original, asks for reserves first, has no size guard and explains the catalogue', async () => {
  const session = { steps: 1000, reverts: 20, showCost: 0.05, openBook: true, autoBudget: { autoStrokes: 4284, autoWashes: 174, autoUnit: { look: 4310 }, maxStrokes: 8568, maxGzipBytes: 14516, maxScatterShare: 0.25 } };
  const block = levelBlock({ level: 'L4b', pictures: [], session });
  assert.match(block, /Code may read the original\./);
  assert.doesNotMatch(block, /eyes-only rule is OFF|eyes only/i);
  assert.doesNotMatch(block, /spending the saved work|unresolved forms and texture|Thin distracting hatching/);
  assert.match(block, /spend the stroke ceiling wherever it brings the dried sheet closer to the original/);
  assert.match(block, /Plan the reserves first\.[^\n]*`lights` array before any wash/);
  assert.ok(block.indexOf('Plan the reserves first') < block.indexOf('Map light, middle and dark masses'));
  assert.doesNotMatch(block, /size guard|gzipped/);
  assert.match(block, /`script\.json` has no size limit/);
  assert.match(block, /`open-book\/catalogue\/` holds the original read as data/);
  assert.match(block, /`"marks": \["m1", "m7", "d4"\]`[^\n]*never as scatter/);
  assert.match(block, /`looks\/N\/missing-forms\.txt`/);
  assert.match(block, /put that look's `looks\/N\/script\.json` back before you stop/);
  assert.match(block, /at most 25% of the plan's paint strokes/);
  assert.match(block, /at most 8568 strokes/);
  assert.match(block, /each named form measured against the original and against your script/);
  assert.match(block, /`numbers\.txt` measures every named form of your dried sheet against the original/);
  // the honest level's block is told nothing of this
  const l4 = levelBlock({ level: 'L4', pictures: [], session: { steps: 1000, reverts: 20, showCost: 0.05 } });
  assert.match(l4, /each named form measured against the study and against your script/);
  assert.doesNotMatch(l4, /scatter|reserves first|size guard|open-book/i);
});

test('the whole L4b brief carries its own version and no eyes-only rule; L4 keeps brief 13 and the rule', async () => {
  const { briefFor, openBookTemplate, openBookReadme, BRIEF_VERSION, L4B_BRIEF_VERSION, BRIEF_FILE } = await import('./brief.mjs');
  const fs = await import('node:fs'), path = await import('node:path');
  const brushes = JSON.parse(fs.readFileSync(new URL('../src/planner/config/brushes.json', import.meta.url), 'utf8')).brushes;
  const common = { sheet: { widthMm: 300, heightMm: 200 }, brushes, paints: [{ key: 'ultramarine', name: 'Ultramarine' }], paintsMost: 14, looksMost: 3, wallMinutes: 60 };
  const l4 = briefFor({ ...common, given: levelBlock({ level: 'L4', pictures: [], session: { steps: 1000, reverts: 20, showCost: 0.05 } }) });
  const l4b = briefFor({ ...common, openBook: true, given: levelBlock({ level: 'L4b', pictures: [], session: { steps: 1000, reverts: 20, showCost: 0.05, openBook: true } }) });
  assert.equal(BRIEF_VERSION, 'brief 13');
  assert.equal(l4.version, 'brief 13');
  assert.equal(l4b.version, L4B_BRIEF_VERSION);
  assert.match(L4B_BRIEF_VERSION, /^brief 13 L4b \d+$/);
  assert.match(l4.text, /^# Watercolour painting script: the brief \(brief 13\)\n/);
  assert.ok(l4b.text.startsWith(`# Watercolour painting script: the brief (${L4B_BRIEF_VERSION})\n`));
  assert.match(l4.text, /Pictures are for your eyes only: no code may read their pixels\./);
  assert.doesNotMatch(l4b.text, /eyes only|no code may read/i);
  assert.match(l4b.text, /This level is open book: code may read the pixels of the original/);
  assert.notEqual(l4.templateSha256, l4b.templateSha256);
  // outside the level block the two differ in the title and that one rule alone
  const strip = t => t.replace(/<!-- LEVEL BLOCK -->[\s\S]*?<!-- END LEVEL BLOCK -->/g, '').split('\n');
  const a = strip(l4.text), b = strip(l4b.text), differ = a.map((line, i) => (line === b[i] ? null : i)).filter(i => i != null);
  assert.equal(a.length, b.length);
  assert.equal(differ.length, 3);
  assert.equal(differ[0], 0);
  assert.throws(() => openBookTemplate('a brief with no such rule'), /eyes-only rule was not found/);
  // the folder's README: every eyes-only passage replaced, the rest left
  const readme = fs.readFileSync(path.join(path.dirname(BRIEF_FILE), 'SESSION-README.md'), 'utf8'), open = openBookReadme(readme);
  assert.doesNotMatch(open, /No program may read a picture|eyes only|put away each time|disqualifies the try/);
  assert.match(open, /This level is open book: your code may read every picture\./);
  assert.match(open, /The data is yours to read with any code/);
  assert.ok(open.length > 0.9 * readme.length);
  assert.throws(() => openBookReadme('another page'), /eyes-only passage of README\.md was not found/);
});
