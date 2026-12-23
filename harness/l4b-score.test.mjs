import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { proofScore, bestCandidate, formsLacking, SCORE } from './l4b-score.mjs';

const flat = (rgb, w = 120, h = 90) => sharp({ create: { width: w, height: h, channels: 3, background: { r: rgb[0], g: rgb[1], b: rgb[2] } } }).png().toBuffer();

test('a proof like the original scores 0 in colour; a darker one scores its distance, at both scales', async () => {
  const original = await flat([200, 180, 160]), same = await flat([200, 180, 160], 60, 45), darker = await flat([150, 135, 120]);
  const a = await proofScore({ proof: same, original, sheetWidthMm: 300 });
  assert.deepEqual([a.score, a.colour, a.formsShare, a.widthPx], [0, 0, null, 60]);
  const b = await proofScore({ proof: darker, original, sheetWidthMm: 300 });
  assert.ok(b.colour > 15 && b.colour < 25, String(b.colour));
  assert.deepEqual(Object.keys(b.byScaleMm), SCORE.scalesMm.map(String));
  assert.ok(Math.abs(b.byScaleMm[6] - b.byScaleMm[1.5]) < 0.5);
});

test('missing forms add to the score: every tenth of the judged marks one delta E, a weak mark half', async () => {
  const original = await flat([200, 180, 160]);
  assert.equal(formsLacking({ judged: 100, weak: 20, missing: 30 }), 0.4);
  assert.equal(formsLacking({ judged: 0, weak: 0, missing: 0 }), null);
  const s = await proofScore({ proof: original, original, sheetWidthMm: 300, marks: { judged: 100, present: 50, weak: 20, missing: 30 } });
  assert.deepEqual([s.colour, s.formsShare, s.score], [0, 0.4, 4]);
});

test('the best candidate has the lowest whole score; a tie goes to the later; a proof without counted forms cannot win', () => {
  const c = (index, score, formsShare = 0.5) => ({ index, score: { score, formsShare } });
  assert.equal(bestCandidate([c(0, 12), c(1, 14), c(2, 11.5)]).index, 2);
  assert.equal(bestCandidate([c(0, 12), c(1, 14)]).index, 0);
  assert.equal(bestCandidate([c(0, 12), c(3, 12)]).index, 3);
  assert.equal(bestCandidate([c(0, 12), c(1, 2, null)]).index, 0);
  assert.equal(bestCandidate([c(1, 2, null)]), null);
  assert.equal(bestCandidate([]), null);
});
