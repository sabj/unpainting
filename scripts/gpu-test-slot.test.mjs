import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { waitForSlot } from './gpu-test-slot.mjs';

test('a cancelled GPU test leaves a newly freed slot available to the next test', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'slot-cancellation-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const lock = path.join(tmp, 'gpu');
  fs.mkdirSync(lock);
  fs.writeFileSync(path.join(lock, 'pid'), String(process.pid));
  const controller = new AbortController();
  const task = waitForSlot({
    signal: controller.signal,
    after() { assert.fail('registered cleanup after timeout'); },
  }, lock, 5000);
  controller.abort();
  fs.rmSync(lock, { recursive: true });
  assert.equal(await task, false);
  assert.equal(fs.existsSync(lock), false);
  assert.equal(await waitForSlot(t, lock, 5000), true);
});
