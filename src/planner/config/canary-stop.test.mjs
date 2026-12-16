import { independentStudy } from '../../../scripts/test-fixtures/painting-inputs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { gpuSlot } from '../../../scripts/gpu-test-slot.mjs';

// (time limit: a hang is still caught; on a busy machine the same run takes five times its idle time)
test('a native canary stops after one real paint pass', { timeout: 660_000 }, async t => {
  if (!await gpuSlot(t)) return;
  const root = path.resolve(import.meta.dirname, '../../..');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-canary-'));
  const out = path.join(tmp, 'plate');
  try {
    const study = path.join(tmp,'study.png');
    await independentStudy(study,path.join(root,'examples/targets/white-ships.jpg'),96);
    const run = spawnSync(process.execPath, [
      'src/painter/paint-plate.mjs', '--allowdirty', '1', '--image', 'examples/targets/white-ships.jpg', '--washplan', study,
      '--out', out, '--width', '96', '--scale', '1', '--sheetmm', '152.4',
      '--recipe', 'none', '--mode', 'fast', '--gpu', 'on',
      '--drawing', 'none', '--draw', '0', '--video', '0', '--frames', '1',
      '--targetguard', 'strict', '--canarystop', '1',
      // segmentation is not under test: off keeps the run free of the SAM python and checkpoint (src/planner/coarse/segment-prep.mjs)
      '--segments', 'off', '--thingmasks', 'none',
    ], { cwd: root, encoding: 'utf8', timeout: 600_000 });
    assert.equal(run.status, 0, run.error?.message ?? (run.stderr || run.stdout));
    assert.match(run.stdout, /canary checkpoint after pass 1/);
    const report = JSON.parse(fs.readFileSync(path.join(out, 'canary.json'), 'utf8'));
    assert.equal(report.pass, 1);
    assert.ok(report.plannedPasses >= report.pass, 'a single-pass phase still stops at its checkpoint before normal finalization');
    assert.ok(fs.statSync(path.join(out, report.image)).size > 0);
    assert.equal(fs.existsSync(path.join(out, 'painting.png')), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("canary pass numbers must be 0 or a planned pass", async () => {
  const { canaryStopPass } = await import("../../painter/runtime.mjs");
  assert.equal(canaryStopPass(0, 5), 0);
  assert.equal(canaryStopPass(5, 5), 5);
  for (const bad of [-1, 6, 1.5, NaN]) assert.throws(() => canaryStopPass(bad, 5), /canarystop/);
});
