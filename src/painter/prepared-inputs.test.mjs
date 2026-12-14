import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import * as inputs from './study-intake.mjs';
import { loadStudies } from './study-intake.mjs';

const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'prepared-inputs-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const image = (name, colour) => sharp({ create: { width: 32, height: 24, channels: 3, background: colour } }).png().toFile(path.join(root, name));
  await image('target.png', '#9c7c64');
  await image('study.png', '#568aa0');
  return { root, image, source: path.join(root,'target.png') };
}

test('intake rejects the target and its lossless re-encodings while accepting distinct close studies', async t => {
  const { root, source, image } = await fixture(t);
  await fs.copyFile(source, path.join(root, 'byte-copy.png'));
  await sharp(source).png({ compressionLevel: 0 }).toFile(path.join(root, 'reencoded.png'));
  assert.notDeepEqual(await fs.readFile(source), await fs.readFile(path.join(root, 'reencoded.png')), 'reencoded.png must differ in encoded bytes');
  await image('near.png', '#9d7c64');
  for (const spec of ['target.png', 'byte-copy.png', 'reencoded.png']) {
    await assert.rejects(loadStudies(spec, root, 32, 24, { source }), /identical/);
  }
  for (const spec of ['study.png', 'near.png']) {
    assert.equal((await loadStudies(spec,root,32,24,{source})).studies.length, 1, `${spec} is a distinct prepared study`);
  }
});

test('intake uses preparation provenance to reject lossy source derivatives while retaining genuinely close studies', async t => {
  const { root, source } = await fixture(t);
  const sourceSha = sha256(await fs.readFile(source));
  // Make a lossy JPEG re-encoding of target.png whose decoded blue channel shifts 100 -> 101.
  const runDir = path.join(root, 'plate');
  await fs.mkdir(runDir);
  const sourceJpg = path.join(runDir, 'source.jpg');
  await sharp(source).jpeg({ quality: 98 }).toFile(sourceJpg);
  const decoded = await sharp(sourceJpg).toColourspace('srgb').removeAlpha().raw().toBuffer();
  assert.equal(decoded[2], 101, 'lossy JPEG re-encoding shifts blue from 100 to 101');
  await fs.writeFile(path.join(runDir, 'provenance.json'), JSON.stringify({ targetSHA256: sourceSha }));
  await assert.rejects(loadStudies('plate/source.jpg', root, 32, 24, { source }), /provenance|derivative|source/i);

  // Known derivative recorded in a preparation manifest (unpaint-inputs@1) as role "source" is rejected,
  // while a genuinely close JPEG study recorded as role "study 1" is retained.
  const copyJpg = path.join(root, 'copy.jpg');
  const closeStudyJpg = path.join(root, 'close-study.jpg');
  await fs.copyFile(sourceJpg, copyJpg);
  await fs.copyFile(sourceJpg, closeStudyJpg);
  const copySha = sha256(await fs.readFile(copyJpg));
  await fs.writeFile(path.join(root, 'manifest.json'), JSON.stringify({
    schema: 'unpaint-inputs@1',
    pictures: [{
      id: 'fixture',
      files: [
        { role: 'source', path: 'target.png', sha256: sourceSha },
        { role: 'source', path: 'copy.jpg', sha256: copySha },
        { role: 'study 1', path: 'close-study.jpg', sha256: copySha },
      ],
    }],
  }));
  await assert.rejects(loadStudies('copy.jpg', root, 32, 24, { source }), /provenance|derivative|source/i);
  assert.equal((await loadStudies('close-study.jpg', root, 32, 24, { source })).studies.length, 1, 'close study listed as a prepared study is retained');

  // Sidecar provenance naming a file as a source derivative is also rejected.
  const sidecarJpg = path.join(root, 'reencoded-source.jpg');
  await fs.copyFile(sourceJpg, sidecarJpg);
  await fs.writeFile(`${sidecarJpg}.json`, JSON.stringify({ role: 'source', derivedFrom: 'target.png', targetSHA256: sourceSha }));
  await assert.rejects(loadStudies('reencoded-source.jpg', root, 32, 24, { source }), /provenance|derivative|source/i);

  // SUBJECTS.json provenance rejects a re-encoded/cropped source derivative while accepting registered studies.
  const regDir = path.join(root, 'reg');
  await fs.mkdir(regDir);
  const regCopy = path.join(regDir, 'crop-source.jpg');
  const regStudy = path.join(regDir, 's3.jpg');
  await fs.copyFile(sourceJpg, regCopy);
  await fs.copyFile(sourceJpg, regStudy);
  await fs.writeFile(path.join(regDir, 'SUBJECTS.json'), JSON.stringify({
    subjects: [{
      id: 'fixture-crop',
      source: { path: 'crop-source.jpg', sha256: copySha },
      cutFrom: { source: '../target.png', sha256: sourceSha },
      inputs: { studies: [{ path: 's3.jpg', sha256: copySha }] },
    }],
  }));
  await assert.rejects(loadStudies('reg/crop-source.jpg', root, 32, 24, { source }), /provenance|derivative|source/i);
  assert.equal((await loadStudies('reg/s3.jpg', root, 32, 24, { source })).studies.length, 1, 'registered study in SUBJECTS.json is retained');
});

test('an explicit palette cannot hide a missing file or bypass study validation', async t => {
  const { root, source } = await fixture(t);
  const args = { spec:'study.png',root,w:32,h:24,source };
  await assert.rejects(inputs.preparedPaintingInputs({...args,paletteFrom:'absent.png'}), /no study/);
  await assert.rejects(inputs.preparedPaintingInputs({...args,spec:'target.png',paletteFrom:'study.png'}), /identical/);
  const prepared = await inputs.preparedPaintingInputs(args);
  assert.strictEqual(prepared.rgb,prepared.stack.studies[0].rgb,'the palette and painter share one loaded stack');
  assert.strictEqual(prepared.palette,prepared.stack.studies[0]);
});

test('paper is a declared substrate with no photograph inference', () => {
  assert.deepEqual(inputs.declaredPaper(),[252,251,248]);
  assert.deepEqual(inputs.declaredPaper('233,221,199'),[233,221,199]);
  assert.deepEqual(inputs.declaredPaper('233,221,199','','1'),[233,221,199]);
  assert.deepEqual(inputs.declaredPaper('233,221,199','source','1'),[233,221,199],'a declared colour takes precedence over the old paperbase setting');
  for (const value of ['auto','source','1,2','0,240,250']) assert.throws(() => inputs.declaredPaper(value),/declare|three/);
  assert.throws(() => inputs.declaredPaper('','source'),/declare/);
  assert.throws(() => inputs.declaredPaper('','','auto'),/declare/);
});

test('one study-geometry reserve is shared by planning and physical film', () => {
  const plan = { studyShapes:{pw:2,ph:2,label:new Int32Array([0,1,1,0]),shapes:[{light:true},{light:false}]} };
  const reserve = inputs.studyReserve(plan,4,4);
  assert.deepEqual([...reserve],[1,1,0,0,1,1,0,0,0,0,1,1,0,0,1,1]);
  plan.protectedCells=reserve;
  assert.strictEqual(inputs.studyReserve(plan,4,4),reserve);
});

test('loading a wash stack rejects archived study files before opening the image', async () => {
  const { loadStudies } = await import('./study-intake.mjs');
  for (const filename of ['portrait-study-s3L8-s11.png', 'portrait-study-s1nL8-s7.png', 'portrait-study-s2.png']) {
    await assert.rejects(loadStudies(filename, '.', 40, 40), /archived study filename/);
  }
});
