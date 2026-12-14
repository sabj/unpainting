import test from 'node:test';
import assert from 'node:assert/strict';
import { valueMix, mixOnSheet, valueRefOf } from './value-mix.mjs';
import { studyOnPaper, studyLab } from '../coarse/study-colour.mjs';
import { mixFor, filmLab } from './puddles.mjs';
import { renderLayers } from '../../physics/km.mjs';
import { BOX, boxPigment } from '../../palette/box.mjs';
import { labOf } from '../../palette/colour.mjs';

const CREAM = [245, 239, 215], WHITE_SHEET = [252, 251, 248], WHITE = [255, 255, 255];
const pigments = ['ultramarine', 'cerulean', 'hansa', 'ochre', 'cadred', 'umber', 'rose'].map(key => boxPigment(BOX.find(p => p.key === key)));
const render = (mix, paper) => Array.from(renderLayers([mix.map(v => Float32Array.of(v))], pigments, Uint8ClampedArray.from(paper), 1));

test('all hues are fitted over the actual substrate, including warm colours and neutrals', () => {
  for (const paper of [WHITE_SHEET, CREAM]) for (const c of [[150, 165, 205], [190, 150, 110], [140, 140, 140]]) {
    assert.deepEqual(mixOnSheet(c, null, pigments, paper), mixFor(studyOnPaper(c, paper, valueRefOf(paper)), pigments, paper));
  }
});

test('a toned substrate is counted once: neutral, sepia, cyan and violet keep the study value and hue', () => {
  // Generate violet from these pans: an arbitrary RGB violet may lie outside their gamut on cream.
  const physical = render([0.5, 0, 0, 0, 0, 0, 0.25], CREAM);
  const violet = physical;
  for (const colour of [[140, 140, 140], [185, 155, 125], [145, 175, 178], violet]) {
    const mix = valueMix(colour, pigments.map(() => 0), { pigments, paperCol: CREAM });
    const got = render(mix, CREAM), wantLab = labOf(colour, 0, WHITE), gotLab = studyLab(got, 0, CREAM, WHITE);
    assert.ok(Math.abs(gotLab[0] - wantLab[0]) < 1, `${colour}: L* ${gotLab[0]} for ${wantLab[0]}`);
    assert.ok(Math.hypot(gotLab[1] - wantLab[1], gotLab[2] - wantLab[2]) < 3, `${colour}: ${got} keeps the study hue`);
    assert.deepEqual(filmLab(mix, pigments, CREAM, valueRefOf(CREAM)), gotLab, 'render and study use one reference');
  }
});

test('a glaze on toned paper uses the existing film and the same study reference', () => {
  const under = mixOnSheet([205, 195, 175], null, pigments, CREAM), colour = [135, 145, 155];
  const added = valueMix(colour, under, { pigments, paperCol: CREAM });
  const got = render(under.map((v, j) => v + added[j]), CREAM);
  const aim = labOf(colour, 0, WHITE), seen = studyLab(got, 0, CREAM, WHITE);
  assert.ok(Math.hypot(...seen.map((v, c) => v - aim[c])) < 3, `${seen} for ${aim}`);
});

test('unreachable values fail explicitly instead of returning a limiting endpoint', () => {
  const under = pigments.map(() => 8);
  assert.throws(() => valueMix([245, 245, 245], under, { pigments, paperCol: WHITE_SHEET, given: pigments.map(() => .1) }), /unreachable value/);
  const transparent = [{ K: [0, 0, 0], S: [0, 0, 0], rho: .05, omega: 1.4, gamma: 0 }];
  assert.throws(() => valueMix([10, 10, 10], [0], { pigments: transparent, paperCol: WHITE_SHEET, given: [1] }), /unreachable value/);
  assert.throws(() => valueMix([80, 80, 80], [0], { pigments: transparent, paperCol: WHITE_SHEET, given: [0] }), /delivers no pigment/);
});

test('smoothForm keeps the valid mix when dropping a granulating pigment leaves dark values unreachable', () => {
  const testPigs = ['cadred', 'hansa', 'cerulean', 'rose'].map(key => boxPigment(BOX.find(p => p.key === key)));
  for (const darkCol of [[100, 115, 136], [59, 77, 107], [32, 50, 78]]) {
    const mix = valueMix(darkCol, [0, 0, 0, 0], { pigments: testPigs, paperCol: WHITE_SHEET, cleanMix: true, smoothForm: true });
    assert.ok(mix.reduce((a, b) => a + b, 0) > 0.5, `dark colour ${darkCol} must not throw or vanish under smoothForm`);
    assert.ok(mix[2] > 0.2, `cerulean (only blue/dark pigment) is retained when needed for ${darkCol}`);
  }
});


test('unreachable optional pigment subsets are reported while the valid full-palette mix survives', () => {
  const palette = ['cadred', 'hansa', 'cerulean', 'rose'].map(key => boxPigment(BOX.find(p => p.key === key)));
  const issues = [];
  const mix = valueMix([59, 77, 107], palette.map(() => 0), {
    pigments: palette, paperCol: WHITE_SHEET, cleanMix: true, smoothForm: true,
    onUnreachable: issue => issues.push(issue),
  });
  assert.ok(mix.some(v => v > 0));
  assert.ok(issues.length > 0, 'the rejected subsets must be reported');
  assert.ok(issues.every(issue => /unreachable value/.test(issue.message)));
});


test('a darker existing film reports that transparent paint cannot make it lighter', () => {
  const under = pigments.map(() => 8);
  const issues = [];
  const mix = valueMix([245, 245, 245], under, {
    pigments, paperCol: WHITE_SHEET, onUnreachable: issue => issues.push(issue),
  });
  assert.ok(mix.every(v => v === 0));
  assert.ok(issues.some(issue => /unreachable value/.test(issue.message)));
});

test('a failed combined fit falls back to a reachable pigment over the existing film', () => {
  const palette = ['hansa', 'cerulean', 'ultramarine', 'cadred'].map(key => boxPigment(BOX.find(p => p.key === key)));
  const issues = [];
  const mix = valueMix([180, 180, 180], [0.4, 0.4, 0, 0], {
    pigments: palette, paperCol: WHITE_SHEET, onUnreachable: issue => issues.push(issue),
  });
  assert.ok(issues.some(issue => /unreachable value/.test(issue.message)));
  assert.ok(mix.some(v => v > 0), 'a reachable single-pigment fit is retained');
  const L = filmLab([0.4, 0.4, 0, 0].map((v, j) => v + mix[j]), palette, WHITE_SHEET, valueRefOf(WHITE_SHEET))[0];
  assert.ok(Math.abs(L - labOf([180, 180, 180], 0, valueRefOf(WHITE_SHEET))[0]) < 0.3);
});

test('an already darker film remains unchanged for a monochrome palette too', () => {
  const issues = [];
  const mix = valueMix([245, 245, 245], pigments.map(() => 8), {
    pigments, paperCol: WHITE_SHEET, mono: { k: pigments.length, pigments: [0] },
    onUnreachable: issue => issues.push(issue),
  });
  assert.ok(mix.every(v => v === 0));
  assert.ok(issues.some(issue => /unreachable value/.test(issue.message)));
});
