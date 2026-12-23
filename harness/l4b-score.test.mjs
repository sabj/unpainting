import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { proofScore, bestCandidate, formsLacking, SCORE } from './l4b-score.mjs';
import { missingForms } from './l4b-catalogue.mjs';

const flat = (rgb, w = 120, h = 90) => sharp({ create: { width: w, height: h, channels: 3, background: { r: rgb[0], g: rgb[1], b: rgb[2] } } }).png().toBuffer();

const sheetWithSpot = (bg, spot, { w = 120, h = 90, x0 = 50, y0 = 35, x1 = 64, y1 = 49 } = {}) => {
  const buf = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const c = x >= x0 && x < x1 && y >= y0 && y < y1 ? spot : bg;
    const i = (y * w + x) * 3;
    buf[i] = c[0]; buf[i + 1] = c[1]; buf[i + 2] = c[2];
  }
  return sharp(buf, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer();
};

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

test('losing a small dark feature on a pale sheet costs in darkColour and beats a slightly noisier copy that keeps it', async () => {
  const original = await sheetWithSpot([225, 220, 210], [18, 18, 22]);
  // copy A keeps the dark feature but is slightly warmer/off in the pale background
  const keptDark = await sheetWithSpot([220, 213, 200], [24, 24, 28]);
  // copy B nails the pale background exactly but washes out the dark spot (like the eyeless cat)
  const lostDark = await sheetWithSpot([225, 220, 210], [160, 150, 140]);
  const a = await proofScore({ proof: keptDark, original, sheetWidthMm: 120 });
  const b = await proofScore({ proof: lostDark, original, sheetWidthMm: 120 });
  assert.ok(b.darkColour > 30, `washed-out dark feature should show large darkColour: ${b.darkColour}`);
  assert.ok(a.darkColour < 8, `kept dark feature should have low darkColour: ${a.darkColour}`);
  assert.ok(a.score < b.score, `keeping the dark feature (${a.score}) must beat losing it (${b.score}) even though mean colour was ${a.colour} vs ${b.colour}`);
});

test('formsLacking and missingForms weigh marks by contrast and size so losing a bold dark mark costs more than a faint small one', async () => {
  const w = 120, h = 90;
  // two marks on pale paper: m1 is bold, dark, and larger; m2 is faint and tiny
  const buf = Buffer.alloc(w * h * 3);
  const draw = (target, rect, rgb) => {
    for (let y = rect[1]; y < rect[3]; y++) for (let x = rect[0]; x < rect[2]; x++) {
      const i = (y * w + x) * 3; target[i] = rgb[0]; target[i + 1] = rgb[1]; target[i + 2] = rgb[2];
    }
  };
  draw(buf, [0, 0, w, h], [235, 230, 225]);
  draw(buf, [20, 35, 44, 47], [15, 15, 18]);   // bold dark mark (24x12 mm at 1 px/mm)
  draw(buf, [80, 40, 86, 42], [175, 170, 165]); // faint tiny mark (6x2 mm)
  const original = await sharp(buf, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer();

  const cat = {
    sheet: { width_mm: 120, height_mm: 90 },
    regions: [],
    reserves: [],
    marks: [
      { id: 'bold', kind: 'ridge', polarity: 'dark', length_mm: 24, width_mm: 12, salience: 0.9, path: [[22, 41], [42, 41]] },
      { id: 'faint', kind: 'ridge', polarity: 'dark', length_mm: 6, width_mm: 2, salience: 0.5, path: [[81, 41], [85, 41]] },
    ],
  };

  const lostBoldBuf = Buffer.from(buf); draw(lostBoldBuf, [20, 35, 44, 47], [235, 230, 225]);
  const lostFaintBuf = Buffer.from(buf); draw(lostFaintBuf, [80, 40, 86, 42], [235, 230, 225]);
  const lostBold = await missingForms({ catalogue: cat, proof: await sharp(lostBoldBuf, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer(), original });
  const lostFaint = await missingForms({ catalogue: cat, proof: await sharp(lostFaintBuf, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer(), original });

  assert.equal(lostBold.data.marks.judged, 2);
  assert.equal(lostBold.data.marks.missing, 1);
  assert.equal(lostFaint.data.marks.missing, 1);
  assert.ok(lostBold.data.marks.weightedJudged > 0);
  const fBold = formsLacking(lostBold.data.marks);
  const fFaint = formsLacking(lostFaint.data.marks);
  assert.ok(fBold > 0.8 && fFaint < 0.2, `losing bold mark (${fBold}) must cost far more than losing faint tiny mark (${fFaint})`);
});
