// What a look's finish keeps of the reports a finished painting gets: the same row of stages, the same counts of marks.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { cheatRisk, stageStrip } from '../../bench/guard/cheat-risk.mjs';
import { normalize, summarize, tapeCounts } from './stroke-stats.mjs';

const TAPE = { w: 60, h: 80, scale: 10, sheetWidthMm: 120, brushes: [0], brushOpts: [{ radius: 4 }], pens: [0], penOpts: [{ nib: 0.5 }], marks: [
  { k: 'm', i: 0 }, { k: 'd', b: 0, c: [1] }, { k: 's', b: 0, d: [[50, 50, 50, 40], [400, 60, 50, 40]] }, { k: 'm', i: 1 }, { k: 's', b: 0, wt: 1, d: [[50, 200, 50, 40], [400, 220, 50, 40]] },
  { k: 'm', i: 2 }, { k: 'P', pen: 0, d: [[10, 10, 50], [90, 90, 50]] }, { k: 'm', i: 3 }, { k: 's', b: 0, d: [[50, 400, 50, 40], [400, 420, 50, 40]] }, { k: 'm', i: 4 }] };

test('a look counts its marks as the full statistics do', () => {
  assert.deepEqual(tapeCounts(TAPE).counts, summarize(normalize(TAPE)).counts);
  assert.deepEqual(tapeCounts(TAPE).counts, { paint: 2, pen: 1, water: 1 });
});

test('a look\'s row of stages is the one the cheat-risk report makes, to the byte', async () => {
  const run = fs.mkdtempSync(path.join(os.tmpdir(), 'look-finish-'));
  try {
    const sheet = i => sharp({ create: { width: 60, height: 80, channels: 3, background: { r: 250 - 40 * i, g: 245 - 30 * i, b: 240 - 10 * i } } }), frames = [];
    for (let i = 0; i < 5; i++) { const src = `f000${i}.jpg`; await sheet(i).jpeg().toFile(path.join(run, src)); frames.push({ src, position: i / 4 }); }
    await sheet(4).png().toFile(path.join(run, 'painting.png')); fs.writeFileSync(path.join(run, 'frames.json'), JSON.stringify({ frames }));
    await stageStrip({ run, marks: TAPE }); const own = fs.readFileSync(path.join(run, 'stages', 'strip.jpg'));
    assert.deepEqual(fs.readdirSync(run).filter(f => f === 'cheat-risk.json'), []);
    await cheatRisk({ run, sheetMm: 120, marks: TAPE, stagesDir: path.join(run, 'full') });
    assert.ok(own.equals(fs.readFileSync(path.join(run, 'full', 'strip.jpg'))));
  } finally { fs.rmSync(run, { recursive: true, force: true }); }
});
