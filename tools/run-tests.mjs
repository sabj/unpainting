#!/usr/bin/env node
// npm test: `node --test` with a temporary folder of its own (TMPDIR), removed when the run ends, also on Ctrl-C or a
// kill, so whatever a test leaves in os.tmpdir() goes with it. macOS empties the shared temporary folder only at boot,
// and runs repeated in many worktrees left tens of thousands of folders there.
// Usage: node tools/run-tests.mjs [node --test options and files]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'unpainting-tests-'));
const child = spawn(process.execPath, ['--test', ...process.argv.slice(2)], { stdio: 'inherit', env: { ...process.env, TMPDIR: root, TMP: root, TEMP: root } });
const clean = () => { try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* already gone */ } };
// Ctrl-C and a closed terminal reach the tests too (they share the terminal), so those are passed on only if the tests
// are still running a moment later; a kill aimed at this program alone is passed on at once
const after = { SIGINT: 1000, SIGHUP: 1000, SIGTERM: 0 };
const pass = sig => setTimeout(() => child.kill(sig), after[sig]).unref();
for (const sig of Object.keys(after)) process.on(sig, pass);
child.on('error', e => { clean(); console.error(`run-tests: ${e.message}`); process.exit(1); });
child.on('exit', (code, sig) => {
  clean();
  if (code != null) process.exit(code);
  // the tests ended on a signal: so does this program, as the shell that ran it expects
  for (const s of Object.keys(after)) process.removeListener(s, pass);
  process.kill(process.pid, sig);
  setTimeout(() => process.exit(128 + (os.constants.signals[sig] ?? 0)), 200);
});
