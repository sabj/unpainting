// For tests that paint on the GPU: the test is skipped on a machine with no usable GPU (failed instead with
// GPU_REQUIRED=1), and paints only while it holds the machine's one GPU test slot, so test files run in parallel still
// paint one at a time.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

const LOCK = path.join(os.tmpdir(), 'unpainting-gpu-test.lock');
const PROBE = "import('webgpu').then(async w=>{Object.assign(globalThis,w.globals);const a=await w.create((process.env.DAWN_FLAGS??'').split(' ').filter(Boolean)).requestAdapter();process.exit(a?0:1)}).catch(()=>process.exit(1))";
let usable = null;

/** Whether this machine has a WebGPU adapter (asked once, in a child process, so this process opens no device). */
export function gpuUsable() {
  usable ??= spawnSync(process.execPath, ['-e', PROBE], { stdio: 'ignore', timeout: 60000 }).status === 0;
  return usable;
}

const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

/** Take the GPU test slot for test `t` (released when it ends). Returns false, having skipped `t`, when there is no GPU. */
export async function gpuSlot(t, { waitMs = 30 * 60000 } = {}) {
  if (!gpuUsable()) {
    if (process.env.GPU_REQUIRED === '1') throw new Error('GPU_REQUIRED=1 but no WebGPU adapter was found');
    t.skip('no WebGPU adapter on this machine');
    return false;
  }
  return waitForSlot(t, LOCK, waitMs);
}

export async function waitForSlot(t, lock, waitMs) {
  const holder = () => { try { return +fs.readFileSync(path.join(lock, 'pid'), 'utf8'); } catch { return 0; } };
  const until = Date.now() + waitMs;
  // A timed-out wait can outlive its test. Its cleanup hook would never run.
  for (;;) {
    if (t.signal?.aborted) return false;
    try { fs.mkdirSync(lock); break; } catch {
      const pid = holder();
      if (pid && !alive(pid)) { fs.rmSync(lock, { recursive: true, force: true }); continue; }
      if (Date.now() > until) throw new Error(`the GPU test slot is held by process ${pid}`);
      await sleep(250);
    }
  }
  fs.writeFileSync(path.join(lock, 'pid'), String(process.pid));
  t.after(() => { if (holder() === process.pid) fs.rmSync(lock, { recursive: true, force: true }); });
  return true;
}
