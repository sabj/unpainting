import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// The frisket is laid after the opening drawing has set: lifting it takes what was laid over it (applyResist), so a
// frisket laid before the pen took the ink with it and left hollow lines wherever the plan reserved paper (0.6).
test('the masking fluid goes on after the opening drawing and its set, not before the pen', () => {
  const src = fs.readFileSync(new URL('./drawing.mjs', import.meta.url), 'utf8');
  const pen = src.indexOf('await drawPass(null, { first: true })'), set = src.indexOf("ink set: the opening drawing dried into the paper");
  const film = src.indexOf('applyResist(ctx.sheet, up(ctx.RESIST)');
  assert.ok(pen > 0 && set > 0 && film > 0, 'the opening drawing, its set and the frisket are all in drawing.mjs');
  assert.equal(src.split('applyResist(ctx.sheet').length - 1, 1, 'one frisket');
  assert.ok(film > pen && film > set, 'the frisket comes after the opening drawing has set');
});
