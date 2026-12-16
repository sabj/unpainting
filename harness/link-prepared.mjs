#!/usr/bin/env node
// Prepared inputs are kept per commit (prepared.mjs). A commit that leaves src/ as it was (harness, docs, tests outside
// src/) paints exactly as its parent, so its prepared folder may be a link to the folder made at an earlier commit,
// as the 0.6 lanes did by hand. This makes those links for HEAD: for each subject, the newest real folder whose
// prepared.json has HEAD's src/ tree and the registry's current study pins. A subject with none is said and left out
// (prepare it: npm run paint -- <subject> prepare --level L4). Never replaces a real folder.
//
//   node harness/link-prepared.mjs [--pictures id,...|core|extended] [--dry]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadRegistry, resolveSubject } from './subjects.mjs';
import { loadRunSets, picturesAt } from './run-sets.mjs';
import { preparedRoot, preparedKey, preparedStudyPins, sameStudyPins, srcTreeOf } from './prepared.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const argv = process.argv.slice(2), dry = argv.includes('--dry');
const pi = argv.indexOf('--pictures'), which = pi >= 0 ? argv[pi + 1] : 'extended';
const pictures = ['core', 'extended'].includes(which) ? picturesAt(which, null, loadRunSets()).map(p => p.id) : which.split(',');
const registry = loadRegistry(), root = preparedRoot(registry.base);
const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(), tree = srcTreeOf(ROOT);
if (execFileSync('git', ['status', '--porcelain', '--untracked-files=no'], { cwd: ROOT, encoding: 'utf8' }).trim()) { console.error('link-prepared: the checkout has uncommitted changes'); process.exit(2); }
let missing = 0;
for (const id of pictures) {
  const spec = resolveSubject(registry, id), pins = preparedStudyPins(spec);
  const mine = path.join(root, preparedKey({ id: spec.id, variant: spec.variant, commit })), dir = path.dirname(mine);
  if (fs.existsSync(mine)) { console.log(`${id}: ${path.basename(mine)} already there (${fs.lstatSync(mine).isSymbolicLink() ? `-> ${fs.readlinkSync(mine)}` : 'folder'})`); continue; }
  const real = (fs.existsSync(dir) ? fs.readdirSync(dir) : []).map(d => path.join(dir, d)).filter(d => !fs.lstatSync(d).isSymbolicLink() && fs.existsSync(path.join(d, 'prepared.json')))
    .map(d => ({ d, r: JSON.parse(fs.readFileSync(path.join(d, 'prepared.json'), 'utf8')) }))
    .filter(({ r }) => r.srcTree === tree && sameStudyPins(r.studyPins, pins) && r.painting)
    .sort((x, y) => String(y.r.made).localeCompare(String(x.r.made)));
  if (!real.length) { missing++; console.log(`${id}: NO prepared folder with src ${tree.slice(0, 8)} and the current study pins; prepare it`); continue; }
  const to = path.basename(real[0].d);
  if (!dry) fs.symlinkSync(to, mine);
  console.log(`${id}: ${path.basename(mine)} -> ${to}${dry ? ' (dry)' : ''}`);
}
process.exit(missing ? 1 : 0);
