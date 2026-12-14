import test from 'node:test';
import assert from 'node:assert/strict';
import { sourceLine, sourceLineWords, decideLine, gateLine, WEIGHT } from './line-decision.mjs';

const pencil = { value: 'pencil', strength: 'faint', lineColour: 'grey' }, ink = c => ({ value: 'ink', strength: 'visible', lineColour: c });

test('a source with no line gets no drawing', () => {
  const d = decideLine(sourceLine({ value: 'none' }, { density: 0.4, contrast: 17 }));
  assert.deepEqual([d.kind, d.share, d.density, d.inkProfile], ['none', 0, 0, null]);
  assert.match(sourceLineWords(sourceLine({ value: 'none' }, {})), /no drawing/);
});

test('the decision carries measured contrast to the geometric optical inverse without minimum strength', () => {
  for (const c of [0, 0.001, 2, 10.7, 22, 40]) {
    const d = decideLine(sourceLine(pencil, { density: 5, contrast: c }));
    assert.equal(d.contrast, c); assert.equal(d.share, 1); assert.equal(d.density, 20);
  }
  assert.equal(decideLine(sourceLine(ink('brown'), { density: 1, contrast: 13 })).contrast, 13);
  assert.match(sourceLineWords(sourceLine(pencil, { density: 5.33, contrast: 22 })), /faint dry line.*grey.*5 marks per 1000 px at 22 L\*/);
});

test('an ink line is drawn in the ink its colour names; a colour with no ink is refused, not guessed', () => {
  assert.equal(decideLine(sourceLine(ink('black'), { density: 36, contrast: 29 })).inkProfile, 'black-ink');
  assert.equal(decideLine(sourceLine(ink('brown'), { density: 22, contrast: 18 })).inkProfile, 'sepia-ink');
  assert.throws(() => decideLine(sourceLine(ink('red'), { density: 22, contrast: 18 })), /no ink to draw it in/);
  assert.throws(() => decideLine(sourceLine(pencil, {})), /measured density and contrast/);
  assert.equal(WEIGHT.darkCap, 0.9);
});

test('the gate lets a proposal ask for less than the source shows, never more, and records why', () => {
  const rule = decideLine(sourceLine(ink('brown'), { density: 20, contrast: 40 }));
  const none = gateLine({ kind: 'none' }, rule); assert.equal(none.final.kind, 'none'); assert.equal(none.final.density, 0);
  const less = gateLine({ kind: 'pencil', share: 0.5, density: 120, inkProfile: 'black-ink' }, rule);
  assert.deepEqual([less.final.kind, less.final.share, less.final.density], ['pencil', 0.5, 80]); assert.equal(less.final.inkProfile, null); assert.match(less.verdicts.density.why, /capped/);
  const ink2 = gateLine({ kind: 'ink', inkProfile: 'black-ink' }, rule); assert.equal(ink2.final.inkProfile, 'sepia-ink'); assert.match(ink2.verdicts.inkProfile.why, /colour names sepia-ink/);
  const more = gateLine({ kind: 'ink' }, decideLine(sourceLine(pencil, { density: 5, contrast: 10 }))); assert.equal(more.final.kind, 'pencil'); assert.match(more.verdicts.kind.why, /refused/);
  assert.equal(gateLine({ kind: 'ink' }, decideLine(sourceLine({ value: 'none' }, {}))).final.kind, 'none');
  assert.equal(gateLine(null, rule).final.inkProfile, 'sepia-ink');
  assert.throws(() => gateLine({ kind: 'charcoal' }, rule), /kind is one of/);
});

test('zero contrast is accepted for pen and pencil while invalid measurements are refused', () => {
  for (const cls of [pencil, ink('black')]) {
    assert.equal(decideLine(sourceLine(cls, { density: 5, contrast: 0 })).contrast, 0);
    for (const contrast of [-1, NaN, Infinity, null]) assert.throws(() => decideLine(sourceLine(cls, { density: 5, contrast })), /measured density and contrast/);
  }
});
