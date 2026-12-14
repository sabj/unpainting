// The drawing file's per-stroke tags are held to the same rule as the script's fields: each changes what is laid, or the
// painter says that it did not. `drop` (the maker's tag for hatching, tone and texture) leaves those strokes for the washes
// on a pencil lay-in, except those that place a form; on a pen drawing, which is inked whole, it changes nothing and the
// rule line says so. A document's `chosen` lays exactly the strokes it holds, tags or not.
import assert from 'node:assert/strict';
import test from 'node:test';
import { strokesToLay } from '../src/planner/drawing/drawing-default.mjs';

const strokes = [{ seq: 1, line: 1, dark: 0.4 }, { seq: 2, line: 2, drop: true, part: 'hatch', dark: 0.5 }, { seq: 3, line: 3, drop: true, part: 'outline', dark: 0.5 }, { seq: 4, line: 4, drop: true, part: 'inner', phase: 'layin', dark: 0.3 }];
const untagged = strokes.map(({ drop, ...s }) => s);
const seqs = r => r.strokes.map(s => s.seq);

test('drop on a pencil lay-in leaves hatching to the washes and keeps what places a form', () => {
  assert.notDeepEqual(seqs(strokesToLay({ medium: 'pencil', strokes })), seqs(strokesToLay({ medium: 'pencil', strokes: untagged })));
  assert.deepEqual(seqs(strokesToLay({ medium: 'pencil', strokes })), [1, 3, 4]);
});
test('part and phase decide which tagged strokes place a form', () => {
  const as = patch => seqs(strokesToLay({ medium: 'pencil', strokes: [{ seq: 1, line: 1, dark: 0.4 }, { seq: 2, line: 2, drop: true, dark: 0.5, ...patch }] }));
  assert.notDeepEqual(as({ part: 'outline' }), as({ part: 'hatch' }));
  assert.notDeepEqual(as({ part: 'inner', phase: 'layin' }), as({ part: 'inner', phase: 'texture' }));
});
test('drop on a pen drawing changes nothing, and the rule line says that those strokes were laid', () => {
  const r = strokesToLay({ medium: 'ink', strokes });
  assert.deepEqual(seqs(r), [1, 2, 3, 4]);
  assert.match(r.rule, /3 of them tagged drop .* are laid too, since a pen drawing is inked whole/);
  assert.doesNotMatch(strokesToLay({ medium: 'ink', strokes: untagged }).rule, /tagged drop/);
});
test('chosen lays exactly the strokes it holds, whatever their tags', () => {
  assert.deepEqual(seqs(strokesToLay({ medium: 'pencil', chosen: 'lines edit', strokes })), [1, 2, 3, 4]);
});
