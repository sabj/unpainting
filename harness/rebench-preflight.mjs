#!/usr/bin/env node
// Preflight for a rebench (or any run of many cells) from this checkout, before anything is painted. It paints
// nothing and calls no model. Per subject:
//   - its registered inputs check (checkInputs: files present and matching their pinned sha256);
//   - its prepared folder for HEAD exists (a folder or the link to the folder of an earlier commit with the same src/
//     tree), holds the plan, the full-size Auto painting and its sheets (readPrepared, as an L3/L4 session reads it),
//     and its studyPins equal the registry's study shas (0.6: Homer's plan pinned a study_2 the registry had replaced)
//     and its srcTree equals HEAD:src;
//   - its three studies pass prepare/study_check.py at their level, and the set steps (set_fails).
// Then the cells: harness/rebench.mjs --dry for the given models, levels and pictures (count and state).
// Optionally (--tests) npm test and npm run bench:test, reported with their failing tests.
//
//   node harness/rebench-preflight.mjs [--pictures id,...|core|extended] [--models k,...] [--levels Auto,L4]
//        [--out DIR] [--tests] [--json FILE]
// Exit 0 when every check passes, 1 otherwise. UNPAINT_SUBJECTS / UNPAINT_PREP / the `data` link choose the registry.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadRegistry, resolveSubject, checkInputs } from './subjects.mjs';
import { loadRunSets, picturesAt } from './run-sets.mjs';
import { preparedRoot, preparedKey, preparedStudyPins, sameStudyPins, readPrepared, srcTreeOf } from './prepared.mjs';
import { segPythonFor } from './run.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.dirname(HERE);
const a = { pictures: 'extended', models: null, levels: null, out: null, tests: false, json: null };
for (let i = 2; i < process.argv.length; i++) {
  const k = process.argv[i], v = () => process.argv[++i];
  if (k === '--pictures') a.pictures = v(); else if (k === '--models') a.models = v(); else if (k === '--levels') a.levels = v();
  else if (k === '--out') a.out = v(); else if (k === '--tests') a.tests = true; else if (k === '--json') a.json = v();
  else { console.error(`unknown option ${k}`); process.exit(2); }
}
const sets = loadRunSets();
const pictures = ['core', 'extended'].includes(a.pictures) ? picturesAt(a.pictures === 'core' ? 'core' : 'extended', null, sets).map(p => p.id) : a.pictures.split(',');
const registry = loadRegistry();
const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
const dirty = execFileSync('git', ['status', '--porcelain', '--untracked-files=no'], { cwd: ROOT, encoding: 'utf8' }).trim();
const srcTree = srcTreeOf(ROOT);
const PY = process.env.UNPAINT_PREP_PYTHON || segPythonFor(ROOT);
const report = { commit, srcTree, dirty: Boolean(dirty), registry: registry.file, prepared: preparedRoot(registry.base), python: PY, subjects: [], cells: null, tests: null };
const bad = [];
console.log(`preflight at ${commit.slice(0, 8)} (src ${srcTree?.slice(0, 8)})${dirty ? ' WITH UNCOMMITTED CHANGES' : ''}; registry ${registry.file}`);
if (dirty) bad.push('the checkout has uncommitted changes: prepared folders are kept per commit');

// the study check, in one python call for every subject (its own measures and limits, so new checks are included)
const studyJobs = [];
for (const id of pictures) {
  const row = { id, ok: true, problems: [] }; report.subjects.push(row);
  let spec;
  try { spec = checkInputs(resolveSubject(registry, id)); } catch (e) { row.problems.push(`inputs: ${e.message.split('\n')[0]}`); row.ok = false; continue; }
  const pins = preparedStudyPins(spec);
  row.studies = spec.studies.map(s => ({ role: s.role, path: s.abs, sha256: s.sha256 ?? null }));
  if (pins.some(p => !p)) row.problems.push('a study has no pinned sha256 in the registry');
  const folder = path.join(preparedRoot(registry.base), preparedKey({ id: spec.id, variant: spec.variant, commit }));
  row.prepared = folder;
  let link = null; try { link = fs.lstatSync(folder).isSymbolicLink() ? fs.readlinkSync(folder) : 'folder'; } catch { row.problems.push(`no prepared folder for ${commit.slice(0, 8)} (${folder})`); }
  row.preparedIs = link;
  if (link) {
    try {
      const got = readPrepared(folder, { painting: true, command: `npm run paint -- ${spec.id} prepare --level L4`, studyPins: pins, srcTree });
      row.studyPins = got.record.studyPins; row.preparedSrcTree = got.record.srcTree ?? null;
      if (!sameStudyPins(got.record.studyPins, pins)) row.problems.push('prepared studyPins differ from the registry');
      if (!got.record.srcTree) row.problems.push('prepared.json records no srcTree');
    } catch (e) { row.problems.push(`prepared: ${e.message.split('\n')[0]}`); }
  }
  if (spec.studies.length === 3) studyJobs.push({ id, source: spec.source.abs, studies: spec.studies.map((s, i) => ({ level: `study_${i + 1}`, path: s.abs })) });
  else row.problems.push(`${spec.studies.length} studies, not 3`);
}
if (studyJobs.length) {
  const code = `
import json, sys
sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'prepare'))})
from study_check import check, set_fails
out = {}
for j in json.load(sys.stdin):
    m, rows = {}, []
    for s in j['studies']:
        r = check(j['source'], s['path'], s['level']); m[s['level']] = r['metrics']
        rows.append(dict(level=s['level'], ok=r['ok'], fails=r['fails'], fineKeep=r['metrics'].get('fineKeep')))
    out[j['id']] = dict(studies=rows, set=set_fails(m))
print(json.dumps(out))`;
  const r = spawnSync(PY, ['-B', '-c', code], { input: JSON.stringify(studyJobs), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) bad.push(`study check could not run (${PY}): ${(r.stderr || '').trim().split('\n').slice(-1)[0]}`);
  else {
    const res = JSON.parse(r.stdout.trim().split('\n').at(-1));
    for (const row of report.subjects) {
      const c = res[row.id]; if (!c) continue;
      row.studyCheck = c;
      // a set registered as an exception (study_registry.py adopt: the owner's decision, named in its selection)
      // is reported, not counted as a failure
      const rec = registry.subjects.find(x => x.id === row.id), exc = lv => rec?.inputs?.studies?.[lv]?.check?.exception;
      for (const s of c.studies) if (!s.ok) (exc(s.level) ? (row.exceptions ??= []) : row.problems).push(`${s.level} fails study_check: ${s.fails.join('; ')}${exc(s.level) ? ` (registered exception: ${exc(s.level)})` : ''}`);
      for (const f of c.set) (Object.keys(rec?.inputs?.studies ?? {}).some(exc) ? (row.exceptions ??= []) : row.problems).push(`study set: ${f}`);
    }
  }
}
for (const row of report.subjects) {
  row.ok = !row.problems.length;
  const fk = row.studyCheck ? row.studyCheck.studies.map(s => s.fineKeep?.toFixed(2) ?? '-').join('/') : '-';
  console.log(`${row.ok ? (row.exceptions ? 'EXC ' : 'OK  ') : 'FAIL'} ${row.id.padEnd(28)} prepared ${row.preparedIs === 'folder' ? 'folder' : row.preparedIs ? `-> ${row.preparedIs}` : 'MISSING'}  pins ${row.studyPins ? 'match' : '-'}  fineKeep ${fk}${[...row.problems, ...(row.exceptions ?? [])].length ? `\n       ${[...row.problems, ...(row.exceptions ?? [])].join('\n       ')}` : ''}`);
  if (!row.ok) bad.push(`${row.id}: ${row.problems.length} problem(s)`);
}

// the cells, as the rebench would see them
const dryArgs = [path.join(HERE, 'rebench.mjs'), '--out', a.out ?? path.join(ROOT, 'work', 'rebench-preflight-dry'), '--dry', '--pictures', pictures.join(','),
  ...(a.models ? ['--models', a.models] : []), ...(a.levels ? ['--levels', a.levels] : [])];
const dry = spawnSync(process.execPath, dryArgs, { cwd: ROOT, encoding: 'utf8' });
const last = (dry.stdout || '').trim().split('\n').at(-1) ?? '';
report.cells = { args: dryArgs.slice(1), exit: dry.status, summary: last };
console.log(`rebench --dry: ${dry.status === 0 ? last : `FAILED: ${(dry.stderr || '').trim().split('\n').at(-1)}`}`);
if (dry.status !== 0) bad.push('rebench --dry failed');

if (a.tests) {
  report.tests = {};
  for (const [name, args] of [['source', ['test']], ['bench', ['run', 'bench:test']]]) {
    const t = spawnSync('npm', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 });
    const text = (t.stdout || '') + (t.stderr || '');
    const num = k => Number(new RegExp(`^ℹ ${k} (\\d+)`, 'm').exec(text)?.[1] ?? NaN);
    const failing = [...new Set(text.split('\n').filter(l => /^✖ /.test(l) && !/failing tests/.test(l)).map(l => l.replace(/ \([\d.]+ms\)$/, '')))];
    report.tests[name] = { exit: t.status, tests: num('tests'), pass: num('pass'), fail: num('fail'), skipped: num('skipped'), failing };
    console.log(`npm ${args.join(' ')}: ${num('pass')} pass, ${num('fail')} fail, ${num('skipped')} skipped of ${num('tests')}${failing.length ? `\n  ${failing.join('\n  ')}` : ''}`);
    if (t.status !== 0) bad.push(`npm ${args.join(' ')}: ${num('fail')} failing`);
  }
}
report.ok = !bad.length; report.problems = bad;
if (a.json) fs.writeFileSync(a.json, JSON.stringify(report, null, 1) + '\n');
console.log(bad.length ? `PREFLIGHT FAILED:\n  ${bad.join('\n  ')}` : 'PREFLIGHT OK');
process.exit(bad.length ? 1 : 0);
