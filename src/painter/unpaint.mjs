#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { loadRunSets } from '../../harness/run-sets.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..');

export const USAGE = `unpaint — one CLI for painting jobs, Auto prep, benchmarks, and scoring

Usage:
  npm run unpaint -- <command> [options]

Commands:
  paint <subjects> <mode> [args...]   Run a painting, plan, look, or preflight (passes through to harness/cli.mjs)
  prepare [set|subjects] [options]      Prepare Auto plans, traced shapes, and Auto paintings once per commit
                                       Options: --level L3 (default), --pool local (default),
                                                --jobs N (default 3 when local), --dry-run
  benchmark [options]                 Plan or launch a full benchmark run (dry-run by default; add --start to launch)
                                       Options: --out DIR (required), --set core|extended (default core),
                                                --models a,b (default roster), --levels L1,L2,L3,L4,
                                                --pictures a,b, --pool local (default), --start
  score <run-dir> [options]           Refresh manifest.json and score finished paintings
                                       Options: --manifest-only, --no-summary, plus any bench/scripts/score04.mjs flags
  status [run-dir]                    Show benchmark run progress

Examples:
  npm run unpaint -- prepare core --pool local --jobs 3 --dry-run
  npm run unpaint -- benchmark --out work/bench-05 --set core
  npm run unpaint -- status work/bench-05
  JUDGE_ROUTE=openrouter npm run unpaint -- score work/bench-05 --profile 0.5.1 --out work/bench-05/scores
`;

const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

/** Expand a run-set name (core, extended) or comma-separated subject list into subject ids. */
export function resolveSubjects(spec = 'core') {
  const sets = loadRunSets();
  if (spec === 'core' || spec === 'extended') {
    const ids = sets.sets?.[spec]?.pictures?.map(p => (typeof p === 'string' ? p : p.id)) ?? [];
    if (!ids.length) throw new Error(`run set "${spec}" has no pictures in bench/run-sets.json`);
    return ids;
  }
  return spec.split(',').map(s => s.trim()).filter(Boolean);
}

/** Build the command and environment for `unpaint prepare`. Pure and testable. */
export function planPrepare(argv) {
  const opts = { target: 'core', level: 'L3', pool: 'local', jobs: '3', dryRun: false, extra: [] };
  const rest = [...argv];
  if (rest[0] && !rest[0].startsWith('--')) opts.target = rest.shift();
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i], v = () => { const x = rest[++i]; if (x == null) throw new Error(`${a} needs a value`); return x; };
    if (a === '--level') opts.level = v();
    else if (a === '--pool') opts.pool = v();
    else if (a === '--jobs') opts.jobs = v();
    else if (a === '--dry-run') opts.dryRun = true;
    else opts.extra.push(a);
  }
  const subjects = resolveSubjects(opts.target);
  const args = [path.join(ROOT, 'harness', 'cli.mjs'), subjects.join(','), 'prepare', '--level', opts.level];
  const env = {};
  if (opts.pool === 'local') {
    args.push('--jobs', String(opts.jobs));
  } else {
    if (opts.pool && opts.pool !== 'local') throw new Error(`--pool ${opts.pool}: local rendering only (the render pool was removed)`);
    env.UNPAINT_RENDER = 'local';
    env.UNPAINT_POOL_ONLY = opts.pool;
  }
  if (opts.dryRun) args.push('--dry-run');
  args.push(...opts.extra);
  return { subjects, pool: opts.pool, level: opts.level, cmd: process.execPath, args, env };
}

/** Summarize a benchmark run folder created by run-benchmark.mjs. */
export function runSummary(runDir) {
  const dir = path.resolve(runDir);
  const launch = readJson(path.join(dir, 'launch.json'));
  if (!launch) throw new Error(`no launch.json in ${dir}`);
  let finished = 0, failed = 0, pending = 0;
  for (const r of launch.runs ?? []) {
    const rec = readJson(path.join(dir, r.folder, 'run.json'));
    if (!rec) { pending++; continue; }
    if (rec.failure) failed++; else finished++;
  }
  return { dir, commit: launch.commit?.slice(0, 8) ?? 'unknown', total: launch.runs?.length ?? 0, finished, failed, pending };
}

function runSync(cmd, args, extraEnv = {}) {
  try {
    execFileSync(cmd, args, { cwd: ROOT, env: { ...process.env, ...extraEnv }, stdio: 'inherit' });
  } catch (e) {
    process.exit(e.status ?? 1);
  }
}

function cmdBenchmark(argv) {
  const pass = argv.filter(a => a !== '--with-pods');
  runSync(process.execPath, [path.join(ROOT, 'harness', 'run-benchmark.mjs'), ...pass]);
}

function cmdScore(argv) {
  const runDir = argv[0];
  if (!runDir || runDir.startsWith('--')) throw new Error('score: give the benchmark run folder (e.g. npm run unpaint -- score work/bench-05)');
  const rest = argv.slice(1);
  const manifestOnly = rest.includes('--manifest-only');
  const noSummary = rest.includes('--no-summary');
  const pass = rest.filter(a => a !== '--manifest-only' && a !== '--no-summary');
  const resolved = path.resolve(runDir);
  runSync(process.execPath, [path.join(ROOT, 'harness', 'run-benchmark.mjs'), 'manifest', resolved]);
  if (manifestOnly) return;
  runSync(process.execPath, [path.join(ROOT, 'bench', 'scripts', 'score04.mjs'), path.join(resolved, 'manifest.json'), ...pass]);
  if (!noSummary) {
    const scoresFile = path.join(resolved, 'scores.json');
    if (fs.existsSync(scoresFile)) runSync(process.execPath, [path.join(ROOT, 'bench', 'scripts', 'summary04.mjs'), scoresFile]);
  }
}

export function main(argv) {
  const cmd = argv[0];
  if (!cmd || cmd === '-h' || cmd === '--help' || cmd === 'help') {
    console.log(USAGE);
    return;
  }
  const rest = argv.slice(1);
  if (cmd === 'paint') {
    runSync(process.execPath, [path.join(ROOT, 'harness', 'cli.mjs'), ...rest]);
    return;
  }
  if (cmd === 'prepare') {
    const plan = planPrepare(rest);
    runSync(plan.cmd, plan.args, plan.env);
    return;
  }
  if (cmd === 'benchmark') {
    cmdBenchmark(rest);
    return;
  }
  if (cmd === 'score') {
    cmdScore(rest);
    return;
  }
  if (cmd === 'status') {
    if (rest[0]) {
      const r = runSummary(rest[0]);
      console.log(`Benchmark run: ${r.dir} (${r.commit})`);
      console.log(`  Sessions: ${r.total} total — ${r.finished} finished, ${r.failed} failed, ${r.pending} running/pending`);
    }
    return;
  }
  throw new Error(`unknown command "${cmd}". Run with --help to see available commands.`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try { main(process.argv.slice(2)); } catch (e) { console.error(`unpaint: ${e.message}`); process.exit(1); }
}
