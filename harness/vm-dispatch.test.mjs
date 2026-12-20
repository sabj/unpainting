import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { COPY_BACK_SKIP, copyBackSizeCommand, parseCopyBackSizes, copyBackSeconds, copyBackCommand } from './vm-dispatch.mjs';

test('the copy-back leaves the bulky delivery logs on the VM, keeps everything else, and says what it left', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'copyback-')), out = path.join(dir, 'out'), tar = path.join(dir, 'out.tar.gz');
  fs.mkdirSync(path.join(out, 'stages'), { recursive: true }); fs.mkdirSync(path.join(out, 'native-operations'));
  fs.writeFileSync(path.join(out, 'painting.png'), 'p'.repeat(1000));
  fs.writeFileSync(path.join(out, 'run-card.json'), '{}');
  fs.writeFileSync(path.join(out, 'stages', 'stage-100.jpg'), 's'.repeat(10));
  fs.writeFileSync(path.join(out, 'passage-delivery.jsonl'), 'x'.repeat(5000));
  fs.writeFileSync(path.join(out, 'passage-delivery.jsonl.zst'), 'z'.repeat(4000));
  fs.writeFileSync(path.join(out, 'wash-delivery.jsonl'), 'y'.repeat(300));
  const sizes = parseCopyBackSizes(execFileSync('sh', ['-c', copyBackSizeCommand(out)], { encoding: 'utf8' }));
  assert.equal(sizes.kept, 1012);
  assert.deepEqual(sizes.left.sort((a, b) => b.bytes - a.bytes), [{ file: 'passage-delivery.jsonl', bytes: 5000 }, { file: 'passage-delivery.jsonl.zst', bytes: 4000 }, { file: 'wash-delivery.jsonl', bytes: 300 }]);
  execFileSync('sh', ['-c', copyBackCommand(out, tar)]);
  const listed = execFileSync('tar', ['-tzf', tar], { encoding: 'utf8' }).split('\n').map(f => f.replace(/^\.\//, '').replace(/\/$/, '')).filter(f => f && f !== '.');
  for (const f of ['painting.png', 'run-card.json', 'stages/stage-100.jpg', 'native-operations']) assert.ok(listed.includes(f), `${f} copied back`);
  for (const f of COPY_BACK_SKIP) assert.ok(!listed.some(l => path.basename(l) === f), `${f} left on the VM`);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the pack time limit grows with the size: 120 s for a small output, more for gigabytes, at most an hour', () => {
  assert.equal(copyBackSeconds(0), 120);
  assert.equal(copyBackSeconds(2 * 2 ** 30), 240);
  assert.ok(copyBackSeconds(0.6 * 2 ** 30) > 120);
  assert.equal(copyBackSeconds(500 * 2 ** 30), 3600);
});

test('both drawing stems are sent to the VM: the opening (--drawingfile) and the closing one an author wrote (--drawinglast)', async () => {
  const { rewriteAndCollect } = await import('./vm-dispatch.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stems-'));
  for (const f of ['opening-lines.json', 'opening-vectors.json', 'closing-lines.json', 'closing-vectors.json']) fs.writeFileSync(path.join(dir, f), '{}');
  const uploads = [];
  const { remoteArgs } = rewriteAndCollect(['--drawingfile', path.join(dir, 'opening'), '--drawinglast', path.join(dir, 'closing'), '--out', path.join(dir, 'out')], '/nowhere/data', '/tmp/job/in', '/tmp/job/pause', uploads);
  const sent = uploads.map(([from]) => path.basename(from)).sort();
  assert.deepEqual(sent, ['closing-lines.json', 'closing-vectors.json', 'opening-lines.json', 'opening-vectors.json']);
  const last = remoteArgs[remoteArgs.indexOf('--drawinglast') + 1];
  assert.ok(last.startsWith('/tmp/job/in/drawing-'), `the closing stem points at the uploaded copy: ${last}`);
  assert.ok(uploads.some(([, to]) => to === `${last}-vectors.json`));
  fs.rmSync(dir, { recursive: true, force: true });
});
