import { independentReference } from '../../../scripts/test-fixtures/painting-inputs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import sharp from 'sharp';
import { gpuSlot } from '../../../scripts/gpu-test-slot.mjs';

// Segmentation is not under test here: --segments off keeps the run free of the SAM python and checkpoint.
// (time limit: a hang is still caught; on a busy machine the same run takes five times its idle time)
test('a fair full painting uses frozen charges with no target look or element read', {timeout: 960000}, async t => {
  if (!await gpuSlot(t)) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'planner-no-looks-'));
  try {
    const reference = path.join(dir, 'reference.png');
    await independentReference(reference, 48, 36);
    const target = path.join(dir, 'target.png'), out = path.join(dir, 'paint');
    await sharp(Buffer.from('<svg width="48" height="36"><rect width="48" height="36" fill="#faf7ef"/><rect x="4" y="4" width="30" height="25" fill="#7796b0"/><rect x="24" y="15" width="18" height="17" fill="#473c32"/></svg>')).png().toFile(target);
    try { execFileSync(process.execPath, ['src/painter/paint-plate.mjs', '--allowdirty', '1', '--image', reference, '--washplan', target, '--width', '48', '--scale', '1', '--sheetmm', '152.4', '--mode', 'fast', '--gpu', 'on', '--threads', '1', '--drawing', 'none', '--feedback', '0', '--notargetlooks', '1', '--targetguard', 'strict', '--frames', '0', '--video', '0', '--segments', 'off', '--thingmasks', 'none', '--out', out], {cwd: new URL('../../../', import.meta.url), env: {...process.env, W2_CACHE_DIR: path.join(dir, 'cache')}, stdio: 'pipe', timeout: 960000}); } catch (e) { throw Error((e.code === 'ETIMEDOUT' ? 'the painter ran past its 600 s limit\n' : '') + String(e.stdout).split('\n').slice(-20).join('\n') + String(e.stderr)); }
    const guard = JSON.parse(fs.readFileSync(path.join(out, 'target-guard.json'), 'utf8'));
    assert.equal(guard.looks.count, 0);
    assert.equal(guard.violations, 0);
    assert.deepEqual(guard.elementReads, {});
    const {data} = await sharp(path.join(out, 'painting.png')).removeAlpha().raw().toBuffer({resolveWithObject: true});
    assert.ok(Math.max(...data) - Math.min(...data) > 30, 'the no-look route still lays a visible painting');
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test("painting looks pass through by default and return null in frozen replay", async () => {
  const { paintingLooks } = await import("./step-backs.mjs");
  const calls = [], guard = { look: (...a) => { calls.push(a); return { ref: {} }; } };
  assert.deepEqual(paintingLooks(guard, 0)("passage", "L1/s0", null), { ref: {} });
  assert.equal(paintingLooks(guard, 1)("passage", "L1/s1", null), null);
  assert.deepEqual(calls, [["passage", "L1/s0", null]]);
});
