import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

test('a run\'s temporary folders are removed when it is stopped by a signal (0.6 left unpaint-iso-* behind)', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'own-temp-test-')), mod = fileURLToPath(new URL('./own-temp.mjs', import.meta.url));
  const code = `import { ownTemp } from ${JSON.stringify(mod)}; const d = ownTemp('unpaint-iso-t-', ${JSON.stringify(base)}); console.log(d); setInterval(() => {}, 1000);`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: ['ignore', 'pipe', 'inherit'] });
  const dir = await new Promise(ok => child.stdout.once('data', b => ok(String(b).trim())));
  assert.ok(fs.existsSync(dir));
  const ended = new Promise(ok => child.on('exit', (c, sig) => ok(sig)));
  child.kill('SIGTERM');
  assert.equal(await ended, 'SIGTERM', 'the process still ends by the signal');
  assert.ok(!fs.existsSync(dir), 'the folder is gone');
  fs.rmSync(base, { recursive: true, force: true });
});

test('release removes one folder now; the rest are held', async () => {
  const { ownTemp, release, heldNow } = await import('./own-temp.mjs');
  const a = ownTemp('unpaint-iso-a-'), b = ownTemp('unpaint-iso-b-');
  release(a); assert.ok(!fs.existsSync(a)); assert.ok(heldNow().includes(b)); release(b); assert.ok(!fs.existsSync(b));
});
