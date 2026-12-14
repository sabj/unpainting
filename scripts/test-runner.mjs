#!/usr/bin/env node
// Node stops parsing test options at the first file pattern. Put npm's extra
// arguments before the patterns so worker limits, reporters and filters work.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const syncScript = fileURLToPath(new URL('./lab/sync-site-media.mjs', import.meta.url));
const OUTSIDE_SRC = ['harness/**/*.test.mjs', 'prepare/**/*.test.mjs', 'bench/guard/**/*.test.mjs'];
// CI runs the source suite as three: physics (slow on a runner's software GPU) and lab (Paint Lab), each only when its code changed, and the rest
const foldersBut = (dir, skip) => fs.readdirSync(new URL(`../${dir}/`, import.meta.url), { withFileTypes: true }).filter(d => d.isDirectory() && d.name !== skip).map(d => `${dir}/${d.name}/**/*.test.mjs`);
const suites = {
  source: { options: ['--test-timeout=300000'], files: ['src/**/*.test.mjs', ...OUTSIDE_SRC, 'scripts/**/*.test.mjs'] },
  physics: { options: ['--test-timeout=300000'], files: ['src/physics/**/*.test.mjs'] },
  lab: { options: ['--test-timeout=300000'], files: ['scripts/lab/**/*.test.mjs'] },
  rest: { options: ['--test-timeout=300000'], files: ['src/*.test.mjs', ...foldersBut('src', 'physics'), ...OUTSIDE_SRC, 'scripts/*.test.mjs', ...foldersBut('scripts', 'lab')] },
  bench: { options: [], files: ['bench/scripts/*.test.mjs'] },
};
const [name, ...options] = process.argv.slice(2), suite = Object.hasOwn(suites, name) ? suites[name] : null;
if (!suite) {
  console.error('test-runner: choose source, physics, lab, rest or bench');
  process.exitCode = 1;
} else {
  if (name !== 'bench' && !options.includes('--help') && !options.includes('-h')) {
    const sync = spawnSync(process.execPath, [syncScript], { stdio: 'inherit' });
    if (sync.status) { process.exitCode = sync.status; process.exit(); }
  }
  const result = spawnSync(process.execPath, ['--test', ...suite.options, ...options, ...suite.files], { stdio: 'inherit' });
  if (result.error) console.error(result.error.message);
  if (result.signal) process.kill(process.pid, result.signal);
  process.exitCode = result.status ?? 1;
}
