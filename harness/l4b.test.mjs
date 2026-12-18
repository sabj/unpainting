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
  assert.match(txt, /at most 24576 gzipped bytes/);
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
