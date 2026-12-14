import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { paletteStudy } from './study-intake.mjs';

test('the automatic palette sees the final authored study colours through the standard study parser', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'palette-study-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await sharp({ create: { width: 16, height: 8, channels: 3, background: '#bb9988' } }).png().toFile(path.join(root, 'first.png'));
  await sharp({ create: { width: 16, height: 8, channels: 3, background: '#77bbbb' } }).png().toFile(path.join(root, 'last.png'));
  for (const prefix of ['', 'edit:changes.json,']) {
    const study = await paletteStudy(prefix + 'first.png:6,last.png:2@keep=1', root, 16, 8);
    assert.equal(study.file, 'last.png');
    assert.deepEqual(Array.from(study.rgb.slice(0, 3)), [119, 187, 187]);
  }
  await assert.rejects(paletteStudy('flat:first.png', root, 16, 8), /removed/);
  await assert.rejects(paletteStudy('missing.png', root, 16, 8), /no study/);
});

test('scripts and drawing-only runs retain their existing palette route', async () => {
  for (const spec of ['', 'required', 'script:authored.json']) assert.equal(await paletteStudy(spec, '.', 16, 8), null);
});


import { widePalette } from '../palette/palettewide.mjs';
import { valueMix } from '../planner/washes/value-mix.mjs';
import { filmLab } from '../planner/washes/puddles.mjs';
import { labOf, deltaE2000 } from '../palette/colour.mjs';

test('the study palette and sheet-light fit carry pale cyan and warm stone onto buff', { todo: 'fails on 0.6.0 (open fault)' }, () => {
  const paper = [240, 217, 192], colours = [[175, 198, 177], [205, 185, 155]], w = 40, h = 20;
  const rgb = Uint8ClampedArray.from({ length: w * h * 3 }, (_, i) => colours[Math.floor(i / 3) % w < w / 2 ? 0 : 1][i % 3]);
  const { palette } = widePalette(rgb, w, h, paper, { monochrome: false, pigments: [{}, {}] });
  for (const colour of colours) {
    const mix = valueMix(colour, palette.pigments.map(() => 0), { pigments: palette.pigments, paperCol: paper });
    const got = filmLab(mix, palette.pigments, paper, [255, 255, 255]);
    assert.ok(deltaE2000(got, labOf(colour, 0, [255, 255, 255])) < 3, `${colour} keeps its hue and value in the sheet's light`);
  }
});
