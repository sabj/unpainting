#!/usr/bin/env node
// vm-sync.mjs VM[,VM...] [--set core|extended] [--ids ID,ID...]: puts this checkout on each render VM and checks it.
// Sent: HEAD's files (CODE_SENT), the preparation files the painter reads for the pictures (the subject list, each picture's
// source, studies, drawing vectors, labels and named forms, and the plan part of its prepared folder for HEAD) and the
// prepared drawings. vm-setup.sh then builds the VM's checkout (UNPAINT_VM_REPO). The VM passes when its src/ tree is
// this checkout's and WebGPU reports an NVIDIA adapter; vm-dispatch.mjs refuses a VM whose tree differs.
// The VMs are reached as UNPAINT_VM_CLI says (vm-call.mjs).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadRegistry, resolveSubject, checkInputs } from './subjects.mjs';
import { loadRunSets, picturesAt, standardSheetOnly } from './run-sets.mjs';
import { prepareDrawing } from './prepare-drawing.mjs';
import { preparedRoot, preparedKey } from './prepared.mjs';
import { vmCall, vmRepo } from './vm-call.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

// HEAD's files a VM paints with: the films, documents and bench pictures are 171 of the packed archive's 175 MB, sent to each VM
export const CODE_SENT = Object.freeze(['.', ':(exclude)demos', ':(exclude)docs', ':(exclude)examples', ...['png', 'jpg', 'webp'].map(x => `:(exclude,glob)bench/**/*.${x}`)]);

/** {vms, set, ids} from the arguments. */
export function parseArgs(argv) {
  const a = { vms: [], set: 'extended', ids: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--set') a.set = argv[++i];
    else if (argv[i] === '--ids') a.ids = argv[++i].split(',').filter(Boolean);
    else if (argv[i].startsWith('--')) throw new Error(`unknown option ${argv[i]}`);
    else a.vms.push(...argv[i].split(',').filter(Boolean));
  }
  if (!a.vms.length) throw new Error('vm-sync.mjs VM[,VM...] [--set core|extended] [--ids ID,ID...]');
  return a;
}

/** The preparation files, relative to the registry's folder, that a VM needs to paint these pictures at this commit. */
export function dataFiles(registry, ids, commit, { exists = fs.existsSync } = {}) {
  const base = registry.base, files = new Set(['SUBJECTS.json']);
  const add = p => { const r = path.relative(base, p); if (!r.startsWith('..') && exists(p)) files.add(r); };
  const walk = v => { if (typeof v === 'string') { if (path.isAbsolute(v)) add(v); } else if (v && typeof v === 'object') Object.values(v).forEach(walk); };
  for (const id of ids) {
    const spec = checkInputs(resolveSubject(registry, id));
    walk(spec);
    add(path.join(base, 'named-forms', spec.id));
    const prepared = path.join(preparedRoot(base), preparedKey({ id: spec.id, commit }));
    for (const f of ['prepared.json', 'plan', 'shapes.json', 'washes.json']) add(path.join(prepared, f));
  }
  if (exists(path.join(base, 'segaudit'))) files.add('segaudit');
  return [...files].sort();
}

/** What vm-setup.sh printed: {srcTree, dirty, adapter}. */
export function readSetup(text) {
  const m = /^SRCTREE=(\S+) DIRTY=(\d+)$/m.exec(text);
  return { srcTree: m?.[1] ?? null, dirty: m ? Number(m[2]) : null, adapter: /^ADAPTER: (.+)$/m.exec(text)?.[1] ?? null };
}

/** Why a VM is not ready after vm-setup.sh, or null. */
export function setupFault(setup, wantSrcTree) {
  if (setup.srcTree !== wantSrcTree || setup.dirty !== 0) return `its src/ tree is ${setup.srcTree ?? 'unknown'}${setup.dirty ? ' with changes' : ''}, not ${wantSrcTree}`;
  if (!/nvidia/i.test(setup.adapter ?? '')) return `WebGPU reports ${setup.adapter ?? 'no adapter'}, not an NVIDIA GPU (was the VM started with NVIDIA_DRIVER_CAPABILITIES=all?)`;
  return null;
}

async function main() {
  const a = parseArgs(process.argv.slice(2));
  const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
  if (git('status', '--porcelain', '--untracked-files=no')) throw new Error('this checkout has uncommitted changes: the VM would paint with other code than HEAD');
  const commit = git('rev-parse', 'HEAD'), want = git('rev-parse', 'HEAD:src');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-sync-'));
  try {
    const registry = loadRegistry(), ids = a.ids ?? picturesAt(a.set, null, loadRunSets()).map(p => p.id);
    git('archive', '-o', path.join(tmp, 'code.tgz'), 'HEAD', '--', ...CODE_SENT);
    const files = dataFiles(registry, ids, commit), list = path.join(tmp, 'data.list');
    fs.writeFileSync(list, files.join('\n') + '\n');
    execFileSync('tar', ['-czhf', path.join(tmp, 'data.tgz'), '-C', registry.base, '-T', list], { stdio: 'inherit' });
    // each picture's opening drawing as cli.mjs prepares it before the painter starts: the painter on the VM is given its path
    for (const id of ids) prepareDrawing(checkInputs(standardSheetOnly(resolveSubject(registry, id))));
    if (fs.existsSync(path.join(ROOT, 'work', 'drawing-prepared'))) execFileSync('tar', ['-czhf', path.join(tmp, 'drawprep.tgz'), '-C', ROOT, 'work/drawing-prepared'], { stdio: 'inherit' });
    else fs.writeFileSync(path.join(tmp, 'drawprep.tgz'), '');
    console.log(`${ids.length} pictures, ${files.length} preparation entries, src ${want.slice(0, 12)}`);
    const repo = vmRepo(), up = path.posix.dirname(repo);
    let bad = 0;
    for (const vm of a.vms) {
      await vmCall(['vm', 'exec', '--vm-id', vm, '--timeout-seconds', '30', '--command', `mkdir -p ${up}`]);
      for (const f of ['code.tgz', 'data.tgz', 'drawprep.tgz']) await vmCall(['vm', 'cp', path.join(tmp, f), `${vm}:${up}/${f}`]);
      await vmCall(['vm', 'cp', path.join(ROOT, 'harness', 'vm-setup.sh'), `${vm}:${up}/vm-setup.sh`]);
      // not asked again when it fails: it rebuilds the checkout, and its output says what went wrong
      const out = await vmCall(['vm', 'exec', '--vm-id', vm, '--timeout-seconds', '1500', '--command', `bash ${up}/vm-setup.sh ${repo} 2>&1 | tail -40`], { idempotent: false });
      const setup = readSetup(out), fault = setupFault(setup, want);
      if (fault) { bad++; console.error(`${vm}: NOT READY: ${fault}\n${out}`); } else console.log(`${vm}: ready (${setup.adapter})`);
    }
    if (bad) process.exitCode = 1;
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(e => { console.error(String(e.message ?? e)); process.exit(1); });
