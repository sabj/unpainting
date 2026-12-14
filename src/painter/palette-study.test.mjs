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
