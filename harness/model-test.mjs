#!/usr/bin/env node
// The model test: one or more models in, one report out. It prepares the pictures that are missing, checks each model
// with the two-minute preflight, runs the sessions on this Mac and on render machines side by side, and writes the
// report (bench/elo06/model_report.py). What it runs is harness/cli.mjs, a cell at a time, as rebench.mjs does.
//
//   node harness/model-test.mjs quick|full MODEL[,MODEL...] --out DIR [options]   start, or carry on
//   node harness/model-test.mjs go DIR          carry on after a stop, with what DIR/test.json says
//   node harness/model-test.mjs status DIR      what is done, running and left
//   node harness/model-test.mjs stop DIR        start nothing new; what runs finishes
//   node harness/model-test.mjs report DIR [DIR...] [--pictures P] [--same A,B] [--readings DIR,...] [--judge [--panel NAME]] [--to DIR]
//                                               the report from any folders of runs, whoever painted them, finished or not:
//                                               what was painted, what failed and whose failure it was, then the scores.
//   quick   the core five once at L4            full   all fifteen twice at L4, and the core five once at L2
//   --machines here=3,mini=1   sessions at once on each machine; `here` is this Mac, another name is a render machine
//                              (UNPAINT_VM_CLI, UNPAINT_VM_REPO: harness/README.md). While it runs, the file DIR/machines
//                              ("here=0 mini=1") changes it: 0 rests a machine that others need
//   --jobs 3                   paintings at once on this Mac, everyone's counted
//   --have DIR[,DIR...]        finished sessions kept elsewhere count, when painter, brief and studies are the same
//   --same A,B                 painters (the numbers the report prints) that a review found to paint alike: read as one
//   --studies NAME             data/SUBJECTS-NAME.json and data/prepared-NAME (for UNPAINT_SUBJECTS and UNPAINT_PREPARED)
//   --pictures P               other pictures: core, extended or ID,...        --tries 3   how often a cell is tried when a machine fails
//   --judge                    have the finished paintings read at the end (it costs money); without it the report has no scores
//   --dry                      list what is missing and stop       --stay   do not go on in the background
//
// It goes on in the background, apart from the terminal or app that started it. What is done is on disk, so after a
// stop of any kind `go DIR` carries on: a session still running is waited for, one that had handed in gets its final
// painted (--from, no model called), one that was cut off starts again. The painter, the brief and the studies are
// pinned in DIR/test.json when the test starts; another checkout is refused.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cellArgs, cellName, gridCells, takeLock, dropLock, pruneLookPaints } from './rebench.mjs';
import { gpuFault, runStatus, writeRunStatus, refusedPictures, SCORED, PROVIDER } from './run-status.mjs';
import { loadRunSets, picturesAt } from './run-sets.mjs';
import { preparedRoot, preparedKey, preparedStudyPins } from './prepared.mjs';
import { loadRegistry, registryPath, resolveSubject } from './subjects.mjs';
import { segPythonFor } from './run.mjs';
import { vmCall, vmRepo } from './vm-call.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.dirname(HERE), SELF = fileURLToPath(import.meta.url);
const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); const mine = `${f}.new-${process.pid}`; fs.writeFileSync(mine, JSON.stringify(v, null, 1) + '\n'); fs.renameSync(mine, f); };
const readText = f => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const list = v => v.split(',').filter(Boolean), sha8 = v => crypto.createHash('sha256').update(typeof v === 'string' ? v : JSON.stringify(v)).digest('hex').slice(0, 8);
/** Whether process `pid` runs a command that names `what` (after a restart the number may be another process's). */
const runs = (pid, what) => { try { return execFileSync('ps', ['-ww', '-p', String(pid), '-o', 'command='], { encoding: 'utf8' }).includes(what); } catch { return false; } };
const processes = () => { try { return execFileSync('ps', ['-ww', '-axo', 'command='], { encoding: 'utf8', maxBuffer: 1 << 26 }); } catch { return ''; } };
const CLI = () => process.env.UNPAINT_REBENCH_CLI ?? path.join(HERE, 'cli.mjs');

/** What each test paints, first things first. */
export const TESTS = Object.freeze({ quick: [{ set: 'core', level: 'L4', tries: 1 }], full: [{ set: 'core', level: 'L4', tries: 1 }, { set: 'extended', level: 'L4', tries: 2 }, { set: 'core', level: 'L2', tries: 1 }] });
/** Free disk a machine needs before a session starts there, in GB: a session writes about 6. */
export const LEAST_FREE_GB = 20;
/** Sessions of one model command at once: what has been run without trouble (agy: six on 23 Dec). */
export const CLI_MOST = Object.freeze({ agy: 6, claude: 6, codex: 6, muse: 2, mlx: 1 });
/** Settings kept in test.json, so a test goes on the same from a fresh shell. */
const KEPT_ENV = ['UNPAINT_SUBJECTS', 'UNPAINT_PREPARED', 'UNPAINT_VM_CLI', 'UNPAINT_VM_REPO', 'UNPAINT_VM_SSH_CONFIG', 'UNPAINT_VM_ENV_FILE', 'UNPAINT_VM_JOBS', 'PAINTER_SEG_PYTHON', 'PAINTER_SAM_CHECKPOINT'];
const TEXTS = ['AUTHOR-BRIEF.md', 'BRIEF.md', 'ROUNDS-BRIEF.md', 'SESSION-BRIEF.md', 'SESSION-README.md', 'levels.mjs'].map(f => `harness/${f}`);

/** The painter and the brief of a commit: {painter: its src/ tree, brief: the texts an artist reads, release}. Null for an unknown commit. */
const versions = new Map();
export function versionAt(commit, root = ROOT) {
  const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  if (commit === 'HEAD') commit = git('rev-parse', 'HEAD');
  if (!versions.has(commit)) { let v = null; try { v = { painter: git('rev-parse', `${commit}:src`).slice(0, 8), brief: sha8(git('ls-tree', commit, '--', ...TEXTS)), release: JSON.parse(git('show', `${commit}:package.json`)).version }; } catch { /* a commit this repository has not */ } versions.set(commit, v); }
  return versions.get(commit);
}
const studiesOf = pins => sha8(pins.map(String));

/** A run's status by today's rules: what its record says was written by the harness that ran it, which may have known fewer faults. */
function statusOf(dir, r) {
  const st = runStatus(dir), was = r.runStatus;   // logs may have been cleared since: a failure the record knows stays one, unless it is set by hand
  return was?.status === 'machine failure' && st.status !== 'machine failure' && !fs.existsSync(path.join(dir, 'run-status-override.json')) ? was : st;
}
const isAuthor = (() => { let known; return k => (known ??= new Map(readJson(path.join(HERE, 'authors.json')).authors.map(a => [a.key, a]))).get(k) ?? null; })();
const paintingIn = dir => ['painting.png', 'painting.jpg'].map(x => path.join(dir, 'plate', x)).find(x => fs.existsSync(x)) ?? null;
/** What the GPU did to a session: looks lost for good, looks and finals that were painted again (by its record, or the log beside its folder). */
function gpuMet(dir, r) {
  const at = path.join(dir, 'author', 'look-paints'), logs = (() => { try { return fs.readdirSync(at).filter(f => f.endsWith('.log')); } catch { return []; } })();
  const lost = logs.filter(f => gpuFault(readText(path.join(at, f)))).map(f => `look ${/-(\d+)\.log$/.exec(f)?.[1] ?? '?'} lost`);
  const again = r?.author?.gpuFaults?.map(f => f.look) ?? [...readText(`${dir}.log`).matchAll(/ look (\d+): the machine's GPU [^\n]*painted again/g)].map(m => m[1]), finals = (r?.finalTries ?? []).filter(t => t.workerFailure && gpuFault(`${t.failure}`)).length;
  return [...lost, ...[...new Set(again)].map(n => `look ${n} painted again`), ...(finals ? ['the final painted again'] : [])];
}
/** The live command that paints into `dir` has it as its --out, in the process list `ps`. */
const paintsInto = (dir, ps) => new RegExp(`--out ${dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=\\s|$)`, 'm').test(ps);

/**
 * Every run under the folders: one row each, with what it was painted by. Auto's painting is the one its sessions were
 * handed. A session without a record is a row too, `running` or `stopped`, when its path names its model and its picture.
 */
export function runsIn(dirs, root = ROOT, ps = processes()) {
  const rows = [], autos = new Map(), pictures = picturesAt('extended').map(p => p.id), folders = d => { try { return fs.readdirSync(d).filter(e => !e.startsWith('_')).sort().map(e => path.join(d, e)).filter(p => fs.statSync(p, { throwIfNoEntry: false })?.isDirectory()); } catch { return []; } };
  const walk = (d, deep) => {
    const r = readJson(path.join(d, 'run.json'));
    if (r?.author && r.subject && r.mode === 'paint') rows.push(rowOf(fs.realpathSync(d), r));
    else if (!r && (fs.existsSync(path.join(d, 'author')) || paintingIn(d))) { const o = openOf(fs.realpathSync(d)); if (o) rows.push(o); }
    else if (deep > 0) for (const p of folders(d)) walk(p, deep - 1);
  };
  const live = dir => paintsInto(dir, ps), asideOf = (dir, picture) => new RegExp(`^${picture}-(?!-)`).test(path.basename(dir));     // <picture>-<why>: a folder somebody moved out of the way of a new session
  const openOf = dir => {
    const names = dir.split(path.sep).slice(-3), base = path.basename(dir), author = names.flatMap(n => [n, ...n.split('--')]).map(isAuthor).find(Boolean), picture = pictures.find(p => names.some(n => n === p || n.startsWith(`${p}-`) || n.startsWith(`${p}--`)));
    if (!author || !picture) return null;
    const text = readText(path.join(dir, 'author', 'S.out.txt')), ledger = readText(path.join(dir, 'author', 'looks.jsonl')), unseen = refusedPictures(author.cli, text), on = live(dir), again = on ? ': stop it and run it again' : '';
    const level = /--(L\d\w?)(--|$)/.exec(base)?.[1] ?? /--level (L\d\w?)/.exec(ps.split('\n').find(l => paintsInto(dir, l)) ?? '')?.[1] ?? null, lost = (ledger.match(/^\{"notPainted":/gm) ?? []).length;
    const why = [...(on ? [] : [paintingIn(dir) ? 'a painting is there and its record (run.json) is not: nothing says how it was made' : 'stopped before the session handed anything in']),
      ...(unseen.length ? [`its own image viewer ${on ? 'is' : 'was'} refused its pictures (${unseen.map(x => x.file).slice(0, 4).join(', ')})${again}`] : []), ...(lost ? [`${lost} look${lost > 1 ? 's' : ''} lost on the machine${again}`] : [])];
    return { folder: dir, author: author.key, name: author.name, picture, setAside: asideOf(dir, picture), level, started: null, status: on ? 'running' : 'stopped', reasons: why, gpu: gpuMet(dir, null),
      failure: null, painting: null, painter: null, brief: null, release: null, studies: null, original: null, registry: null, machine: null, looks: (ledger.match(/^\{"look":/gm) ?? []).length };
  };
  const rowOf = (dir, r) => {
    const a = r.author, painting = paintingIn(dir), looks = a.session?.looks ?? []; let st = r.failure && live(dir) ? { status: 'running', reasons: ['its final is being painted'] } : statusOf(dir, r);
    if (['clean', 'budget stop'].includes(st.status) && !painting) st = { status: 'machine failure', reasons: ['its record says it was painted, and the painting is not there'] };
    const v = r.code?.dirty ? null : versionAt(r.code?.commit, root);
    const row = { folder: dir, author: a.key, name: a.name, picture: r.subject.id, setAside: a.key !== 'auto' && asideOf(dir, r.subject.id), gpu: gpuMet(dir, r), level: a.key === 'auto' ? 'Auto' : a.level ?? a.session?.level ?? null, started: r.started ?? null, status: st.status, reasons: st.reasons ?? [], failure: st.status === 'running' ? null : r.failure ?? null, painting,
      painter: v?.painter ?? `unknown (${(r.code?.commit ?? 'no commit').slice(0, 8)}${r.code?.dirty ? ', with changes' : ''})`, brief: v?.brief ?? null, release: v?.release ?? null, studies: studiesOf((r.studies ?? []).map(s => s.sha256)), original: r.subject.sourceAbs, registry: r.subject.registry,
      machine: r.render?.workerKind === 'vm' ? r.render.worker : r.render ? 'here' : null, looks: looks.length };
    const auto = a.prepared?.from && path.join(a.prepared.from, 'painting');
    if (a.key !== 'auto' && auto && fs.existsSync(path.join(auto, 'run.json'))) autos.set(fs.realpathSync(auto), { painter: row.painter, release: row.release, studies: row.studies });
    return row;
  };
  for (const d of dirs) walk(path.resolve(d), 3);
  // an older prepared folder may name a commit that is gone: the session that was handed it says whose painting it is
  for (const [dir, as] of autos) { const r = rows.find(r => r.folder === dir) ?? rows[rows.push(rowOf(dir, readJson(path.join(dir, 'run.json')))) - 1]; if (r.painter.startsWith('unknown')) Object.assign(r, as); }
  return [...new Map(rows.map(r => [r.folder, r])).values()];
}

/** The cells of a test, in the order they are started: {picture, author, level, cli, try}. */
export function cellsOf(test, runSets = loadRunSets()) {
  const out = new Map();
  for (const part of TESTS[test.kind]) for (let t = 1; t <= part.tries; t++) {
    const pictures = test.pictures ?? picturesAt(part.set, null, runSets).map(p => p.id);
    for (const picture of pictures) for (const c of gridCells({ models: test.models, levels: [part.level], pictures: [picture] })) { const cell = { ...c, try: t }; if (!out.has(cellName(cell))) out.set(cellName(cell), cell); }
  }
  return [...out.values()].sort((a, b) => (b.level === 'L4') - (a.level === 'L4') || a.try - b.try);
}

/** Finished sessions kept in other folders that stand for cells not done here, one try each: Map(cell name -> its run). */
export function keptElsewhere(test, cells, isTodo) {
  const alike = p => p === test.pins.painter || [p, test.pins.painter].every(x => test.same?.includes(x));
  const spare = test.have.length ? runsIn(test.have).filter(r => SCORED.includes(r.status) && alike(r.painter) && r.brief === test.pins.brief && r.studies === test.pins.studies[r.picture]).sort((a, b) => String(a.started).localeCompare(String(b.started))) : [], out = new Map();     // the first try first: a later one does not replace a model's failure
  for (const c of cells) if (spare.length && isTodo(c)) { const i = spare.findIndex(r => r.author === c.author && r.picture === c.picture && r.level === c.level); if (i >= 0) out.set(cellName(c), spare.splice(i, 1)[0]); }
  return out;
}

/** "here=3,mini=1" read: a Map of sessions at once. */
export function readMachines(text) {
  const out = new Map();
  for (const w of String(text).split(/[\s,]+/).filter(Boolean)) { const m = /^([^=]+)=(\d+)$/.exec(w); if (!m || Number(m[2]) > 16) throw new Error(`machines: write here=3,mini=1 (0 to 16 sessions at once), not "${w}"`); out.set(m[1], Number(m[2])); }
  return out;
}

/**
 * What the disk says of a cell: {state: done | running | kept | todo, kept: its folder, machine, fails, last: why it
 * failed last, refused}. `settle`: runs whose process has ended are first put where they belong: a finished one at
 * OUT/<cell>, a session handed in whose final a machine failed to paint in OUT/_kept, any other machine failure in
 * OUT/_failed. Only the process that drives the test settles.
 */
export function cellNow(out, c, { since = 0, settle = false } = {}) {
  const name = cellName(c), at = d => { try { return fs.readdirSync(path.join(out, d)).filter(f => f.startsWith(`${name}--`) && /^\d{13}$/.test(f.slice(name.length + 2))).sort().map(f => path.join(out, d, f)); } catch { return []; } };
  const owner = readJson(path.join(out, '_locks', name, 'owner.json'));
  if (owner && runs(owner.pid, `${name}--`)) return { state: 'running', machine: owner.machine ?? null, fails: 0 };
  if (settle) {
    dropLock(out, c);
    const put = (from, to, why) => { fs.mkdirSync(path.dirname(to), { recursive: true }); if (fs.existsSync(to)) fs.mkdirSync(path.join(out, '_failed'), { recursive: true }), fs.renameSync(to, path.join(out, '_failed', `${path.basename(to)}--no-record-${Date.now()}`)); fs.renameSync(from, to); if (why) try { fs.writeFileSync(path.join(to, 'why.txt'), `${why}\n`); } catch { /* a full disk: the reason is lost, the run is not */ } return to; };
    for (const w of at('_waves')) {
      const r = readJson(path.join(w, 'run.json')), stamp = w.slice(-13);
      if (!r) { put(w, path.join(out, '_failed', `${name}--${stamp}`), 'stopped before the session handed anything in'); continue; }
      const st = (() => { try { return writeRunStatus(w); } catch { return runStatus(w); } })();     // a full disk: the status is worked out again when it is read
      if (SCORED.includes(st.status)) { pruneLookPaints(put(w, path.join(out, name))); for (const k of at('_kept')) pruneLookPaints(k); }
      else put(w, path.join(out, r.finalNotPainted && !r.author?.from ? '_kept' : '_failed', `${name}--${stamp}`), st.reasons.join('; '));
    }
  }
  const whys = at('_failed').filter(f => Number(f.slice(-13)) >= since).map(f => { try { return fs.readFileSync(path.join(f, 'why.txt'), 'utf8').trim(); } catch { return 'no reason kept'; } });
  // a provider out of usage says little of the cell: three of those count as one failure
  const refused = w => /its provider refused|never answered/.test(w) || PROVIDER.test(w), more = { fails: whys.reduce((n, w) => n + (refused(w) ? 1 / 3 : 1), 0), last: whys.at(-1) ?? null, refused: whys.length > 0 && refused(whys.at(-1)) };
  const where = d => readJson(path.join(d, 'where.json'))?.machine ?? null, run = readJson(path.join(out, name, 'run.json')), kept = at('_kept').at(-1);
  if (run) return { state: 'done', status: run.runStatus?.status ?? runStatus(path.join(out, name)).status, machine: where(path.join(out, name)), ...more };
  return kept ? { state: 'kept', kept, machine: where(kept) ?? 'here', ...more } : { state: 'todo', ...more };
}

/** The settings a cell's command runs with on a machine: none of the app's own that started this. */
export function envOn(machine, out, kept = {}) {
  const env = Object.fromEntries(Object.entries({ ...process.env, ...kept }).filter(([k]) => !/^CLAUDE(?!_CONFIG_DIR)|^UNPAINT_VM_ID$|^AI_AGENT$/.test(k)));
  if (process.platform === 'darwin') try { env.TMPDIR = execFileSync('/usr/bin/getconf', ['DARWIN_USER_TEMP_DIR'], { encoding: 'utf8' }).trim(); } catch { /* as it is */ }
  Object.assign(env, { UNPAINT_WALL_FLOOR_MINUTES: env.UNPAINT_WALL_FLOOR_MINUTES ?? '600' });
  if (machine === 'here') return { ...env, UNPAINT_RENDER_BACKEND: 'local' };
  // a gate of its own: a painting on another machine must not wait behind this Mac's
  return { ...env, UNPAINT_VM_ID: machine, UNPAINT_RENDER_BACKEND: `vm:${machine}`, UNPAINT_GPU_GATE_DIR: path.join(out, '_gate', machine), UNPAINT_VM_WAIT_MINUTES: env.UNPAINT_VM_WAIT_MINUTES ?? '240', UNPAINT_VM_TAKE_TURNS: env.UNPAINT_VM_TAKE_TURNS ?? '1', UNPAINT_VM_JOBS: env.UNPAINT_VM_JOBS ?? `${vmRepo(env)}/work/vm-jobs` };
}

const freeGb = dir => { const s = fs.statfsSync(dir); return s.bavail * s.bsize / 2 ** 30; };
/** Why nothing should be started on a machine now, or null: out of reach, another painter, a full disk. */
async function notReady(machine, env, painter, out) {
  if (machine === 'here') { const gb = Math.min(freeGb(ROOT), freeGb(out)); return gb < LEAST_FREE_GB ? `this Mac has ${gb.toFixed(0)} GB free, a session needs ${LEAST_FREE_GB}` : null; }
  let said; try { said = await vmCall(['vm', 'exec', '--vm-id', machine, '--timeout-seconds', '20', '--command', `cd ${vmRepo(env)} && echo "TREE=$(git rev-parse HEAD:src)" && df -k . | tail -1`], { env: { ...env, UNPAINT_VM_WAIT_MINUTES: '0' }, tries: 1, say: () => {} }); } catch { return `${machine} cannot be reached`; }
  const tree = /^TREE=(\w{8})/m.exec(said)?.[1], gb = Number(/\s(\d+)\s+\d+%/.exec(said)?.[1]) / 2 ** 20;
  if (tree !== painter) return `${machine} has another painter (${tree ?? 'none'}, this test is ${painter}) in ${vmRepo(env)}`;
  return gb < LEAST_FREE_GB ? `${machine} has ${gb.toFixed(0)} GB free, a session needs ${LEAST_FREE_GB}` : null;
}

/** Runs a test to its end. Resolves the cells that are not done: [{name, why}]. */
export async function drive(out, { say, tickMs = Number(process.env.UNPAINT_MODEL_TEST_TICK_MS) || 15000 }) {
  const test = readJson(path.join(out, 'test.json')), since = Date.now(); Object.assign(process.env, test.env);
  const cells = cellsOf(test), pictures = [...new Set(cells.map(c => c.picture))], commitNow = () => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(), commit = commitNow();
  const said = new Map(), once = (key, text) => { if (said.get(key) !== text) { said.set(key, text); if (text) say(text); } };
  const machines = () => { try { return readMachines(fs.readFileSync(path.join(out, 'machines'), 'utf8').trim() || test.machines); } catch (e) { if (e.code !== 'ENOENT') once('machines', e.message); return readMachines(test.machines); } };
  // what goes on now: a cell, picture or model by name, with its machine; and what a restart would forget
  const going = new Map(), count = f => [...going.values()].filter(f).length, done = new Map(), prepares = new Map(), cliOf = new Map(cells.map(c => [c.author, c.cli]));
  // the stand-in of a rehearsal (dry-rounds) has nothing to check
  const models = new Map(test.models.map(k => [k, { ok: cliOf.get(k) === 'dry', passed: false, fails: 0, again: 0, why: null }]));
  let stopping = false, wake = () => {};
  for (const s of ['SIGINT', 'SIGTERM']) process.once(s, () => { stopping = true; say('asked to stop: nothing new is started, what runs finishes'); wake(); });

  const now = c => {
    const n = cellName(c); if (done.has(n)) return done.get(n);
    if (going.has(n)) return { state: 'running', machine: going.get(n).machine, fails: 0 };
    const s = cellNow(out, c, { since, settle: true }); if (s.state === 'done') { done.set(n, s); say(`${n}: ${s.status}`); } return s;
  };
  for (const [n, r] of keptElsewhere(test, cells, c => now(c).state === 'todo')) done.set(n, { state: 'done', status: r.status, machine: r.machine });

  const base = preparedRoot(loadRegistry().base), folderOf = id => path.join(base, preparedKey({ id, commit })), ready = id => ['prepared.json', 'painting/plate/painting.png'].every(f => fs.existsSync(path.join(folderOf(id), f)));
  let ps = ''; const othersPrepare = id => !going.has(id) && ps.includes(`${CLI()} ${id} prepare`);   // left running by a driver that was killed, or another test of this checkout
  const run = (args, machine, log, lock) => new Promise(resolve => {
    fs.mkdirSync(path.dirname(log), { recursive: true });
    const fd = fs.openSync(log, 'a'), child = spawn(process.execPath, [CLI(), ...args], { cwd: ROOT, env: envOn(machine, out, test.env), stdio: ['ignore', fd, fd] });
    if (lock) writeJson(path.join(lock, 'owner.json'), { pid: child.pid, machine });
    child.on('error', () => resolve(-1)); child.on('close', code => { fs.closeSync(fd); resolve(code); });
  });
  const session = async (c, s, machine) => {
    const name = cellName(c), wave = path.join(out, '_waves', `${name}--${Date.now()}`), [, ...args] = cellArgs(c, wave, test.jobs);
    say(`${name}: ${s.kept ? 'its session is kept, its final is painted' : 'session starts'} on ${machine}`);
    writeJson(path.join(wave, 'where.json'), { machine });
    await run([...args, ...(s.kept ? ['--from', s.kept] : [])], machine, path.join(out, '_logs', `${name}.log`), path.join(out, '_locks', name));
    const after = cellNow(out, c, { since, settle: true });
    if (after.state !== 'done') say(`${name}: ${after.state === 'kept' ? 'handed in, but its final was not painted' : `not finished (${after.last ?? 'see its log'})`}`);
    if (after.refused) Object.assign(models.get(c.author), { ok: false, again: Date.now() + 120 * tickMs, why: after.last });   // out of usage: its model rests until a preflight passes again
  };
  const preflight = async k => {
    const x = models.get(k), dir = path.join(out, '_preflight', `${k}--${Date.now()}`);
    await run([pictures.find(ready), 'preflight', '--author', k, '--level', 'L4', '--out', dir], 'here', `${dir}.log`);
    const row = readJson(path.join(dir, 'preflight.json'))?.rows?.[0];
    if (row?.ok) { Object.assign(x, { ok: true, passed: true, fails: 0, why: null }); say(`${k}: preflight passed (${row.seconds ?? '?'} s)`); return; }
    const text = ['S.err.txt', 'S.out.txt'].map(f => { try { return fs.readFileSync(path.join(dir, 'preflight', f), 'utf8'); } catch { return ''; } }).join('\n');
    const why = /[^"\n{}]*(?:usage limit|out of usage|hit your)[^"\n{}]*/i.exec(text)?.[0] ?? PROVIDER.exec(text)?.[0] ?? row?.error ?? `a step of it is missing (${dir}.log)`;
    Object.assign(x, { fails: x.fails + 1, why: `preflight not passed: ${why.trim().slice(0, 200)}`, again: Date.now() + (x.passed ? 120 : 8) * tickMs }); say(`${k}: ${x.why}`);
  };
  const prepare = async (id, machine) => {
    const half = path.join(folderOf(id), 'painting'); if (fs.existsSync(half)) fs.renameSync(half, `${half}-failed-${Date.now()}`);
    prepares.set(id, (prepares.get(id) ?? 0) + 1); say(`${id}: Auto's plan and painting are prepared on ${machine}`);
    const code = await run([id, 'prepare', '--level', 'L4', '--jobs', String(test.jobs)], machine, path.join(out, '_logs', `prepare-${id}.log`));
    say(`${id}: ${ready(id) ? 'prepared' : `NOT prepared (exit ${code}, _logs/prepare-${id}.log)`}`);
  };
  /** A model is left out when its preflight never passed in two tries, or not again in twelve (six hours). */
  const leftOut = k => { const x = models.get(k); return !x.ok && x.fails >= (x.passed ? 12 : 2); };
  const preparable = id => !ready(id) && !othersPrepare(id) && (prepares.get(id) ?? 0) < test.tries;
  /** Why a cell will not be done by going on, or null. */
  const lost = c => { const s = now(c); return s.state === 'running' ? null : stopping ? 'stopped' : s.fails >= test.tries ? s.last : s.state === 'kept' ? null : leftOut(c.author) ? models.get(c.author).why : ready(c.picture) || othersPrepare(c.picture) || going.has(c.picture) || preparable(c.picture) ? null : 'its picture could not be prepared'; };
  /**
   * The next thing for a machine: a kept final that is its own, a picture to prepare, a session. Of the sessions one
   * whose picture this machine has begun goes first, so that the paintings of a picture share their machine.
   */
  const next = machine => {
    const open = cells.map(c => ({ c, s: now(c) })).filter(({ c, s }) => ['kept', 'todo'].includes(s.state) && !lost(c)), todo = open.filter(x => x.s.state === 'todo');
    const kept = open.find(x => x.s.state === 'kept' && x.s.machine === machine); if (kept) return { name: cellName(kept.c), c: kept.c, go: () => session(kept.c, kept.s, machine) };
    const bare = todo.map(x => x.c.picture).find(p => !going.has(p) && preparable(p)); if (bare) return { name: bare, go: () => prepare(bare, machine) };
    const begun = new Map(); for (const c of cells) { const s = now(c), k = `${c.picture} ${c.level}`; if (s.machine && !begun.has(k)) begun.set(k, s.machine); }
    const can = todo.filter(({ c }) => models.get(c.author).ok && ready(c.picture) && count(g => g.cli === c.cli) < (CLI_MOST[c.cli] ?? Infinity)), at = x => begun.get(`${x.c.picture} ${x.c.level}`);
    const best = can.find(x => at(x) === machine) ?? can.find(x => !at(x)) ?? can[0];
    return best ? { name: cellName(best.c), c: best.c, cli: best.c.cli, go: () => session(best.c, best.s, machine) } : null;
  };
  const start = (name, about, go) => { going.set(name, about); go().catch(e => say(`${name}: ${e.message}`)).finally(() => { going.delete(name); wake(); }); };

  say(`${cells.length} sessions, painter ${test.pins.painter}, ${cells.filter(c => now(c).state !== 'done').length} to do, on ${test.machines}`);
  for (;;) try {
    ps = processes();
    if (!stopping && commitNow() !== commit) { stopping = true; say('the checkout changed under the test: nothing new is started'); }
    if (!stopping) {
      if (pictures.some(ready)) for (const [k, x] of models) if (!x.ok && !going.has(k) && !leftOut(k) && Date.now() >= x.again && cells.some(c => c.author === k && now(c).state === 'todo')) start(k, { cli: null }, () => preflight(k));
      for (const [machine, most] of machines()) while (count(g => g.machine === machine) < most) {
        if (!next(machine)) break;
        const no = await notReady(machine, envOn(machine, out, test.env), test.pins.painter, out); once(machine, no); if (no) break;
        const job = next(machine); if (!job || (job.c && !takeLock(out, job.c))) break;
        start(job.name, { machine, cli: job.cli ?? null }, job.go);
      }
      for (const c of cells) { const s = now(c); if (s.state === 'kept' && !machines().has(s.machine)) once(cellName(c), `${cellName(c)}: its final waits for ${s.machine}, which is not among the machines`); }
    }
    const rest = cells.filter(c => now(c).state !== 'done');
    if (!going.size && rest.every(lost)) return rest.map(c => ({ name: cellName(c), why: lost(c) }));
    await new Promise(r => { const t = setTimeout(r, tickMs); wake = () => { clearTimeout(t); r(); }; });
  } catch (e) {     // nothing is lost by waiting: what is done is on disk, and what runs goes on
    if (e.code !== 'ENOSPC') throw e;
    once('disk', 'the disk is full: nothing new is started until there is room'); await new Promise(r => setTimeout(r, tickMs));
  }
}

/** Picture ids from "core", "extended" or ID,...: every one must be in the set of fifteen or a subject of the list. */
const picturesOf = v => (['core', 'extended'].includes(v) ? picturesAt(v).map(p => p.id) : list(v));

/** What the folders' tests were to paint, [{author, picture, level, n}]: the cells of a test.json, else every model seen on `pictures`. */
function planOf(dirs, rows, pictures) {
  const n = new Map(), add = (author, picture, level) => { const k = [author, picture, level].join(' '); n.set(k, { author, picture, level, n: (n.get(k)?.n ?? 0) + 1 }); };
  const tests = dirs.map(d => readJson(path.join(d, 'test.json'))).filter(Boolean);
  for (const t of tests) for (const c of cellsOf(t)) add(c.author, c.picture, c.level);
  if (!tests.length) {
    const mine = rows.filter(r => r.author !== 'auto'), level = mine.find(r => r.level)?.level ?? 'L4', core = picturesAt('core').map(p => p.id), all = pictures ?? (mine.every(r => core.includes(r.picture)) ? core : picturesAt('extended').map(p => p.id));
    for (const a of new Set(mine.map(r => r.author))) for (const p of all) add(a, p, level);
  }
  return [...n.values()];
}

/** The report of the runs in some folders (model_report.py), and of the finished ones their tests count from elsewhere (--have). */
export function report(dirs, to, { readings = [], judge = false, panel = null, pictures = null, same = [] } = {}) {
  const tests = dirs.map(d => readJson(path.join(d, 'test.json'))).filter(Boolean), have = tests.flatMap(t => t.have ?? []).filter(d => !dirs.includes(d)), mine = d => dirs.some(x => d.startsWith(`${fs.realpathSync(x)}${path.sep}`));
  if (!same.length) same = [...new Set(tests.flatMap(t => t.same ?? []))];
  const rows = runsIn([...dirs, ...have]).filter(r => !have.length || mine(r.folder) || SCORED.includes(r.status)), names = Object.fromEntries(readJson(path.join(HERE, 'authors.json')).authors.map(a => [a.key, a.name])); fs.mkdirSync(to, { recursive: true });
  writeJson(path.join(to, 'runs.json'), { made: new Date().toISOString(), left: readJson(path.join(to, 'left.json')) ?? [], titles: Object.fromEntries(picturesAt('extended').map(p => [p.id, p.title])), core: picturesAt('core').map(p => p.id), names, plan: planOf(dirs, rows, pictures), same, runs: rows });
  const args = [path.join(ROOT, 'bench', 'elo06', 'model_report.py'), path.join(to, 'runs.json'), '--out', to, '--readings', [path.join(to, 'readings'), ...[...dirs, ...have].map(d => path.join(d, 'readings')), ...readings].join(',')];
  execFileSync(segPythonFor(ROOT), [...args, ...(judge ? ['--judge'] : []), ...(panel ? ['--panel', panel] : [])], { stdio: 'inherit', cwd: ROOT });
}

function parse(argv) {
  const o = { words: [], machines: 'here=3', jobs: 3, tries: 3, have: [], readings: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], v = () => { const x = argv[++i]; if (x === undefined) throw new Error(`${a} needs a value`); return x; };
    if (['--judge', '--dry', '--stay'].includes(a)) o[a.slice(2)] = true;
    else if (a === '--out' || a === '--to') o[a.slice(2)] = path.resolve(v());
    else if (a === '--same') o.same = list(v()); else if (a === '--have' || a === '--readings') o[a.slice(2)] = list(v()).map(d => path.resolve(d));
    else if (a === '--pictures') o.pictures = picturesOf(v()); else if (a === '--studies') o.studies = v(); else if (a === '--machines' || a === '--panel') o[a.slice(2)] = v();
    else if (a === '--jobs' || a === '--tries') { const n = Number(v()); if (!(Number.isInteger(n) && n >= 1 && n <= 16)) throw new Error(`${a}: a whole number, 1 to 16`); o[a.slice(2)] = n; }
    else if (a.startsWith('--')) throw new Error(`unknown option ${a}`); else o.words.push(a);
  }
  readMachines(o.machines);
  if (o.studies) for (const [k, f] of [['UNPAINT_SUBJECTS', `SUBJECTS-${o.studies}.json`], ['UNPAINT_PREPARED', `prepared-${o.studies}`]]) process.env[k] = path.join(ROOT, 'data', f);
  if (o.studies && !fs.existsSync(process.env.UNPAINT_SUBJECTS)) throw new Error(`--studies ${o.studies}: there is no ${process.env.UNPAINT_SUBJECTS}`);
  return o;
}

/** Why a test cannot go on with this checkout, or null: a test keeps its painter, brief and studies to its end. */
export function pinFault(was, pins) {
  for (const k of ['painter', 'brief']) if (was[k] !== pins[k]) return `it was started with ${k} ${was[k]} (commit ${was.commit.slice(0, 8)}) and this checkout has ${pins[k]}`;
  const p = Object.keys(was.studies).find(p => pins.studies[p] && pins.studies[p] !== was.studies[p]);
  return p ? `it was started with other studies of ${p}` : null;
}

/** test.json written, or read and added to; with `dry` it is only worked out. */
export function openTest(out, o, models, dry = false) {
  if (!dry && execFileSync('git', ['status', '--porcelain', '--untracked-files=no'], { cwd: ROOT, encoding: 'utf8' }).trim()) throw new Error('this checkout has uncommitted changes: a test is painted by a commit');
  const f = path.join(out, 'test.json'), was = readJson(f);
  if (was) Object.assign(process.env, was.env);
  for (const k of ['UNPAINT_SUBJECTS', 'UNPAINT_PREPARED']) if (process.env[k]) process.env[k] = path.resolve(process.env[k]);
  const v = versionAt('HEAD'), registry = loadRegistry(), kind = was?.kind === 'full' ? 'full' : o.kind ?? was?.kind, pictures = o.pictures ?? was?.pictures ?? null;
  const test = { schema: 'unpaint-model-test@1', started: was?.started ?? new Date().toISOString(), kind, models: [...new Set([...(was?.models ?? []), ...models])], pictures, machines: o.given?.machines ? o.machines : was?.machines ?? o.machines, jobs: o.given?.jobs ? o.jobs : was?.jobs ?? o.jobs, tries: o.tries, judge: Boolean(o.judge ?? was?.judge), panel: o.panel ?? was?.panel ?? null, have: [...new Set([...(was?.have ?? []), ...o.have])], same: o.same ?? was?.same ?? [],
    env: Object.fromEntries(KEPT_ENV.filter(k => process.env[k]).map(k => [k, process.env[k]])), pins: { commit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(), ...v, registry: registryPath(), studies: {} } };
  for (const p of new Set(cellsOf(test).map(c => c.picture))) test.pins.studies[p] = studiesOf(preparedStudyPins(resolveSubject(registry, p)));
  const fault = was && pinFault(was.pins, test.pins); if (fault) throw new Error(`${out}: ${fault}. Carry on from that one, or start another folder`);
  if (!dry) writeJson(f, test);
  return test;
}

/**
 * Makes this process the one that drives the test in `out`, or says which one does. Every driver takes the next number,
 * by a link that only one can make, and only when the one before it is gone: of any that start together one goes on.
 */
export function takeDriver(out, alive = pid => runs(pid, 'model-test.mjs')) {
  const dir = path.join(out, '_drivers'), me = { pid: process.pid, at: new Date().toISOString() }, mine = path.join(dir, `new-${process.pid}`); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(mine, JSON.stringify(me));
  try {
    for (;;) {
      const all = fs.readdirSync(dir).filter(f => /^\d+$/.test(f)).map(Number).sort((a, b) => a - b), last = all.at(-1) ?? 0, there = last ? readJson(path.join(dir, String(last))) : null;
      if (there && there.pid !== process.pid && alive(there.pid)) return there;
      try { fs.linkSync(mine, path.join(dir, String(last + 1))); } catch (e) { if (e.code === 'EEXIST') continue; throw e; }
      writeJson(path.join(out, 'driver.json'), me); return null;
    }
  } finally { fs.rmSync(mine, { force: true }); }
}

async function main() {
  const o = parse(process.argv.slice(2)), [word, arg, ...rest] = o.words;
  o.given = { machines: process.argv.includes('--machines'), jobs: process.argv.includes('--jobs') };
  if (word === 'report') { if (!arg) throw new Error('report DIR [DIR...]'); return report([arg, ...rest].map(d => path.resolve(d)), o.to ?? path.resolve(arg), o); }
  const starts = Object.hasOwn(TESTS, word ?? ''), out = starts ? o.out : arg && path.resolve(arg);
  if (!['go', 'status', 'stop'].includes(word) && !starts) throw new Error('quick|full MODEL[,MODEL...] --out DIR, or go|status|stop|report DIR (the head of harness/model-test.mjs says more)');
  if (!out || (starts && !arg)) throw new Error(starts ? 'name the models and --out DIR' : `${word} DIR`);
  const driver = readJson(path.join(out, 'driver.json')), on = driver && driver.pid !== process.pid && runs(driver.pid, 'model-test.mjs');
  if (word === 'stop') { if (on) process.kill(driver.pid, 'SIGTERM'); console.log(on ? 'nothing new is started; what runs finishes' : 'not running'); return; }
  if (!starts && !fs.existsSync(path.join(out, 'test.json'))) throw new Error(`${out} holds no test (test.json)`);
  if (word === 'status' || (o.dry && !starts)) {
    const test = readJson(path.join(out, 'test.json')), n = {}; Object.assign(process.env, test.env);
    const cells = cellsOf(test), at = new Map(cells.map(c => [cellName(c), cellNow(out, c)]));
    for (const [k, r] of keptElsewhere(test, cells, c => at.get(cellName(c)).state === 'todo')) at.set(k, { state: 'done', status: r.status, last: r.folder });
    for (const [k, s] of at) { n[s.state] = (n[s.state] ?? 0) + 1; console.log(`${s.state.padEnd(8)} ${k.padEnd(36)} ${[s.status, s.machine, s.last].filter(Boolean).join('; ').slice(0, 150)}`); }
    console.log(`${Object.entries(n).map(([k, v]) => `${v} ${k}`).join(', ')}; ${on ? `running since ${driver.at}` : 'not running'}`); return;
  }
  if (on) throw new Error(`this test is already running (process ${driver.pid} since ${driver.at}); its log: ${path.join(out, 'test.log')}`);
  o.kind = starts ? word : null;
  if (o.dry) {
    const test = openTest(out, o, list(arg), true), cells = cellsOf(test), at = new Map(cells.map(c => [cellName(c), cellNow(out, c).state])), base = preparedRoot(loadRegistry().base), bare = [...new Set(cells.map(c => c.picture))].filter(id => !fs.existsSync(path.join(base, preparedKey({ id, commit: test.pins.commit }), 'prepared.json')));
    for (const k of keptElsewhere(test, cells, c => at.get(cellName(c)) === 'todo').keys()) at.set(k, 'done');
    for (const [k, s] of at) console.log(`${s.padEnd(8)} ${k}`);
    console.log(`${cells.length} sessions, ${[...at.values()].filter(s => s !== 'done').length} not done${bare.length ? `; not prepared for this commit (linked from an earlier one of the same painter, or made): ${bare.join(', ')}` : ''}; nothing started`); return;
  }
  if (!process.env.UNPAINT_MODEL_TEST_DRIVER) {
    openTest(out, o, starts ? list(arg) : []);
    // links the pictures already prepared by an earlier commit with the same painter
    try { execFileSync(process.execPath, [path.join(HERE, 'link-prepared.mjs'), '--pictures', [...new Set(cellsOf(readJson(path.join(out, 'test.json'))).map(c => c.picture))].join(',')], { cwd: ROOT, stdio: 'ignore', env: process.env }); } catch { /* some are still to be prepared */ }
    const log = fs.openSync(path.join(out, 'test.log'), 'a'), child = spawn(process.execPath, [SELF, 'go', out], { cwd: ROOT, detached: !o.stay, stdio: ['ignore', o.stay ? 'inherit' : log, o.stay ? 'inherit' : log], env: { ...envOn('here', out), UNPAINT_MODEL_TEST_DRIVER: '1' } });
    if (o.stay) { process.exitCode = await new Promise(r => child.on('close', r)); return; }
    child.unref(); console.log(`started in the background (process ${child.pid}).\n  how far it is: node harness/model-test.mjs status ${out}\n  its log:       ${path.join(out, 'test.log')}\n  after a stop:  node harness/model-test.mjs go ${out}`); return;
  }
  const other = takeDriver(out); if (other) throw new Error(`this test is already running (process ${other.pid} since ${other.at}): this second start ends here`);
  if (process.platform === 'darwin') spawn('/usr/bin/caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore', detached: true }).unref();   // no idle sleep while it runs
  const say = t => console.log(`[${new Date().toISOString().slice(0, 19).replace('T', ' ')}] ${t}`), test = readJson(path.join(out, 'test.json'));
  const left = await drive(out, { say }); writeJson(path.join(out, 'left.json'), left);
  say(`${left.length ? `not done: ${left.map(l => `${l.name} (${l.why})`).join('; ')}` : 'nothing is left to paint'}`);
  try { report([out], out, { judge: test.judge && !left.some(l => l.why === 'stopped'), panel: test.panel }); } catch (e) { say(`no report: ${e.message.split('\n')[0]}`); }
}

if (process.argv[1] && SELF === fs.realpathSync(process.argv[1])) main().catch(e => { console.error(`model-test: ${e.message}`); process.exit(2); });
