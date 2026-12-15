import { test } from 'node:test';
import assert from 'node:assert/strict';
import { carriesMachine } from './machine-words.mjs';

test('the home folder anywhere, the user name only as a word', () => {
  assert.equal(carriesMachine('read /home/ann/x.png', '/home/ann', 'ann'), true);
  assert.equal(carriesMachine('hello ann.', '/home/ann', 'ann'), true);
  assert.equal(carriesMachine('the annual announcement', '/home/ann', 'ann'), false);
  assert.equal(carriesMachine('ANN layers', '/home/ann', 'ann'), false);
  assert.equal(carriesMachine('nothing here', '', ''), false);
});
