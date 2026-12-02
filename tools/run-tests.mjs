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
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => child.kill(sig));
child.on('error', e => { clean(); console.error(`run-tests: ${e.message}`); process.exit(1); });
child.on('exit', (code, sig) => { clean(); process.exit(code ?? 128 + (os.constants.signals[sig] ?? 0)); });
