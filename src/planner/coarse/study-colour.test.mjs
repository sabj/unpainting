import test from 'node:test';
import assert from 'node:assert/strict';
import { readStudiesOn, studiesShowSheet, studyOnWhite, studyOnPaper } from './study-colour.mjs';
import { pickPalette } from '../../palette/palettepick.mjs';
import { widePalette } from '../../palette/palettewide.mjs';
import { bareCells } from '../config/paper-colour.mjs';

const CREAM = [234, 210, 185], WHITE = [255, 255, 255];
// a sheet with bare paper on its left half and a grey and a brown wash on its right, as a photograph shows it
const wash = [[150, 140, 130], [120, 90, 60]], picture = Uint8ClampedArray.from([CREAM, CREAM, wash[0], wash[1]].flat());
const lighter = Uint8ClampedArray.from([[252, 251, 247], [252, 251, 247], [165, 168, 180], [132, 108, 83]].flat());

test('studies in the picture\'s colours are told from studies on white by what they show on bare paper', () => {
  const bare = bareCells(picture, CREAM);
  assert.deepEqual([...bare], [1, 1, 0, 0]);
  assert.equal(studiesShowSheet([{ rgb: picture }], bare, CREAM), true);
  assert.equal(studiesShowSheet([{ rgb: lighter }], bare, CREAM), false);
  assert.equal(studiesShowSheet([{ rgb: picture }], new Uint8Array(4), CREAM), false, 'no bare paper, no answer');
});

test('the sheet\'s tone is counted once: a study in the picture\'s colours comes back to its own colours through the sheet', () => {
  const study = studyOnWhite(Uint8ClampedArray.from(picture), CREAM);
  assert.deepEqual([...study.subarray(0, 3)], WHITE, 'bare paper takes no paint');
  for (let i = 0; i < 4; i++) {
    const back = studyOnPaper([...study.subarray(3 * i, 3 * i + 3)], CREAM, WHITE);
    back.forEach((v, c) => assert.ok(Math.abs(v - picture[3 * i + c]) <= 1.5, `cell ${i}: ${back} for ${[...picture.subarray(3 * i, 3 * i + 3)]}`));
  }
  // without the step the same wash is laid on top of the sheet's tone
  assert.ok(studyOnPaper(CREAM, CREAM, WHITE)[2] < 140);
});

test('a study is read against the sheet it shows: a toned sheet comes out of it, a light one is what its paints are picked against', () => {
  const read = (rgb, paper, toned) => { const st = { rgb: Uint8ClampedArray.from(rgb), referenceRGB: WHITE }; return [readStudiesOn([st], bareCells(rgb, paper), paper, toned), st]; };
  const [out, on] = read(picture, CREAM, true);
  assert.equal(out, true); assert.deepEqual([...on.rgb.subarray(0, 3)], WHITE); assert.deepEqual(on.referenceRGB, WHITE);
  const pale = [248, 245, 216], light = Uint8ClampedArray.from([pale, pale, wash[0], wash[1]].flat()), [left, st] = read(light, pale, false);
  assert.equal(left, false); assert.deepEqual([...st.rgb], [...light]); assert.deepEqual(st.referenceRGB, pale);
  assert.deepEqual(read(lighter, CREAM, true)[1].rgb, lighter, 'a study on white is left alone');
});

test('a brown wash drawing on a light cream sheet gets earths to paint with; its cream is not a colour to mix', () => {
  // a golden wash, a redder one and a dark greyer one on a sheet left mostly bare, in the sheet's own colours
  const pale = [248, 245, 216], w = 60, h = 60, px = new Uint8ClampedArray(w * h * 3), washes = [[.1, .22, .45], [.3, .55, .95], [.95, 1.25, 1.6]];
  for (let i = 0; i < w * h; i++) {
    const K = i % w < 40 ? [0, 0, 0] : washes[Math.floor(i / w / 20)];
    px.set(pale.map((p, c) => p * Math.exp(-K[c]) + ((i * 7 + c * 3) % 5) - 2), 3 * i);
  }
  const box = paper => widePalette(px, w, h, paper, pickPalette(px, w, h, paper, {}).palette, { extend: false }).palette.pigments.map(q => q.name).join(', ');
  assert.match(box(pale), /sienna|ochre|umber|sepia/);
  assert.doesNotMatch(box(pale), /green|hansa|lemon/);
  assert.match(box([252, 251, 248]), /green|hansa|lemon/, 'against white the cream itself was mixed');
});
