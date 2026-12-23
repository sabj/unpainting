import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { candidateKeeper, candidateKey, CANDIDATES_FORMAT } from './l4b-candidates.mjs';

const script = n => ({ palette: ['ultramarine'], passages: Array.from({ length: n }, (_, i) => ({ id: `p${i + 1}`, kind: 'wash', regions: [[[0, 0], [9, 0], [9, 9]]] })) });
const compiled = (strokes, split = null) => ({ ok: true, summary: { washes: 2, strokes }, ...(split ? { strokeSplit: split } : {}) });
const choice = (tools = null) => ({ kind: 'script', script: 'script.json', sets: [], ...(tools ? { tools } : {}) });
function keeper(t) {
  const dir = join(mkdtempSync(join(tmpdir(), 'l4b-candidates-')), 'candidates');
  t.after(() => rmSync(join(dir, '..'), { recursive: true, force: true }));
  const index = () => JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8'));
  return { dir, index, keep: candidateKeeper(dir, { budget: { maxStrokes: 100 } }) };
}

test('every compiled script is kept once, in order, with its stroke counts, and the index is whole after each', t => {
  const { dir, index, keep } = keeper(t);
  const raw = { palette: ['ultramarine'], passages: [{ id: 'p1', kind: 'wash', shapes: [4] }] };
  const split = { written: 0, referenced: 12, scattered: 0, filled: 0, lines: 0, other: 0, total: 12, paint: 12, scatterShare: 0 };
  keep.add({ choice: choice(), script: script(1), raw, result: compiled(12, split), plan: 1 });
  assert.equal(index().candidates.length, 1);
  keep.add({ choice: choice(), script: script(2), result: compiled(30), plan: 2 });
  // the same choice planned again is the same candidate; a refused plan and a plan with no script are none
  keep.add({ choice: choice(), script: script(1), raw, result: compiled(12, split), plan: 5 });
  assert.equal(keep.add({ choice: choice(), script: script(3), result: { ok: false, error: 'over' }, plan: 6 }), null);
  assert.equal(keep.add({ choice: choice(), script: null, result: compiled(1), plan: 7 }), null);
  const got = index();
  assert.equal(got.format, CANDIDATES_FORMAT);
  assert.deepEqual(got.budget, { maxStrokes: 100 });
  assert.deepEqual(got.candidates.map(c => [c.index, c.folder, c.plans, c.passages, c.strokes, c.final]), [[1, '001', [1, 5], 1, 12, false], [2, '002', [2], 2, 30, false]]);
  assert.deepEqual(got.candidates[0].split, split);
  assert.ok(got.candidates[0].gzipBytes > 0 && got.candidates[0].scriptSha256.length === 64);
  assert.deepEqual(readdirSync(join(dir, '001')).sort(), ['choice.json', 'raw-script.json', 'script.json']);
  assert.deepEqual(readdirSync(join(dir, '002')).sort(), ['choice.json', 'script.json']);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, '001', 'script.json'), 'utf8')), script(1));
  assert.deepEqual(JSON.parse(readFileSync(join(dir, '001', 'raw-script.json'), 'utf8')), raw);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, '002', 'choice.json'), 'utf8')), { kind: 'script', script: 'script.json' });
});

test('a whole-sheet look becomes its candidate\'s proof and the final is the choice named at the end', t => {
  const { dir, index, keep } = keeper(t);
  const lines = { rules: [{ where: { part: 'outline' }, do: 'keep' }] }, withLines = choice({ medium: 'pencil', lines: 'l.json', linesEdit: lines, startDropped: true });
  keep.add({ choice: choice(), script: script(1), result: compiled(10), plan: 1 });
  keep.add({ choice: withLines, script: script(1), result: compiled(10), plan: 2 });
  // the same script under another drawing is another candidate, and carries its lines as a session folder would
  assert.notEqual(candidateKey(choice(), script(1)), candidateKey(withLines, script(1)));
  assert.deepEqual(JSON.parse(readFileSync(join(dir, '002', 'choice.json'), 'utf8')), { kind: 'script', script: 'script.json', lines: 'my-lines.json', medium: 'pencil' });
  assert.deepEqual(JSON.parse(readFileSync(join(dir, '002', 'my-lines.json'), 'utf8')).rules, [{ where: {}, do: 'drop' }, ...lines.rules]);
  const sheet = Buffer.from('PNG');
  keep.proof({ choice: withLines, script: script(1), look: 3, sheet, painted: { cells: 342, fullCells: 684, seconds: 190 } });
  // a look of a choice that never compiled here is no proof of anything
  assert.equal(keep.proof({ choice: choice(), script: script(9), look: 4, sheet }), null);
  assert.deepEqual(readFileSync(join(dir, '002', 'proof.png')), sheet);
  assert.ok(!existsSync(join(dir, '001', 'proof.png')));
  const record = keep.finish({ choice: choice(), script: script(1) });
  assert.deepEqual({ kept: record.kept, proofs: record.proofs, final: record.final, format: record.format }, { kept: 2, proofs: 1, final: 1, format: CANDIDATES_FORMAT });
  const got = index();
  assert.equal(got.final, 1);
  assert.deepEqual(got.candidates.map(c => c.final), [true, false]);
  assert.deepEqual(got.candidates[1].proof, { file: '002/proof.png', look: 3, cells: 342, fullCells: 684, seconds: 190, marks: null });
  assert.equal(got.candidates[0].proof, null);
});

test('a session that compiled nothing leaves an empty index, and a fault is recorded without a throw', t => {
  const { index, keep } = keeper(t);
  assert.deepEqual({ kept: keep.finish().kept, final: keep.finish().final }, { kept: 0, final: null });
  assert.deepEqual(index().candidates, []);
  const bad = candidateKeeper('/dev/null/nowhere');
  assert.equal(bad.add({ choice: choice(), script: script(1), result: compiled(1) }), null);
  assert.ok(bad.finish().faults.length >= 1);
});

test('the seed is candidate 0 with its proof; scores are kept, a kept candidate is held for painting, and the chosen one is the final', t => {
  const { dir, index, keep } = keeper(t);
  const none = choice({ medium: 'none' }), marks = { judged: 10, present: 4, weak: 2, missing: 4 }, seedScript = script(3);
  const kept = keep.seed({ choice: none, script: seedScript, strokes: 40, split: { scattered: 0, paint: 40 }, proof: { sheet: Buffer.from('SEED'), cells: 684, marks } });
  assert.deepEqual([kept.index, kept.folder, kept.seed, kept.strokes], [0, '000', true, 40]);
  assert.deepEqual(readFileSync(join(dir, '000', 'proof.png')), Buffer.from('SEED'));
  assert.deepEqual(JSON.parse(readFileSync(join(dir, '000', 'choice.json'), 'utf8')), { kind: 'script', script: 'script.json', medium: 'none' });
  // the seed planned again by the session is the same candidate; its first revision is candidate 1
  assert.equal(keep.add({ choice: none, script: script(3), result: compiled(40), plan: 1 }).index, 0);
  const revised = script(4);
  assert.equal(keep.add({ choice: none, script: revised, result: compiled(55), plan: 2 }).index, 1);
  keep.proof({ choice: none, script: revised, look: 1, sheet: Buffer.from('P1'), painted: { cells: 342, fullCells: 684 }, marks });
  keep.score(0, { score: 12.5 }); keep.score(1, { score: 11 });
  assert.equal(keep.indexOf(none, script(4)), 1);
  assert.equal(keep.indexOf(none, script(9)), null);
  assert.equal(keep.held(1).script, revised);
  assert.equal(keep.held(0).script, seedScript);
  assert.equal(keep.held(7), null);
  // a seed is the first candidate or none
  assert.equal(keep.seed({ choice: none, script: script(5), proof: { sheet: Buffer.from('X') } }), null);
  const record = keep.finish({ choice: none, script: seedScript });
  assert.deepEqual({ kept: record.kept, proofs: record.proofs, final: record.final }, { kept: 2, proofs: 2, final: 0 });
  const got = index();
  assert.equal(got.final, 0);
  assert.deepEqual(got.candidates.map(c => [c.index, c.plans, c.score.score, c.proof.look, c.proof.marks.missing, c.final]), [[0, [1], 12.5, 0, 4, true], [1, [2], 11, 1, 4, false]]);
  assert.ok(got.faults.some(f => /^seed: /.test(f)));
});
