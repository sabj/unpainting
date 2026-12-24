#!/usr/bin/env node
// The rebenchmark driver: the whole grid (every model of the roster, bench/run-sets.json, at medium effort, at L1 to
// L4 on the core five, and Auto) painted on cloud render VMs, many cells at once, resumable. One cell is one painting
// (author × level × picture), run as its own `node harness/cli.mjs <picture> paint ...` with UNPAINT_VM_ID set to its
// lane's VM and UNPAINT_RENDER_BACKEND=vm, so nothing is painted on this Mac and a run that would be is refused.
//
// Cells are claimed by a lock folder each (OUT/_locks/<cell>, holding who has it): two drivers never paint one cell,
// and a lock whose process is gone (this machine) is taken over. A cell is done when OUT/<cell>/run.json has a run
// status (run-status.mjs) other than machine failure; a machine failure is moved to OUT/_failed/ and painted again,
// up to --tries times. Run it again after a stop and it goes on from what is on disk.
//
// Disk: a finished run is ~5.7 GB, 3.6 GB of it author/look-paints (every look's full painter output). With --prune
// (the default) a run whose status is clean or budget stop keeps each look's painting.png (Studio reads it), its
// backend.json and run-card.json, and loses the rest of author/look-paints/*/ (frames, .bin, pause state, delivery
// logs). author/looks/N/ (beside.png, look.json, numbers) and the final's plate/ are kept whole. --no-prune keeps all.
//
//   node harness/rebench.mjs --out DIR --vms ID[,ID...] [--per-vm 2] [--levels Auto,L1,L2,L3,L4] [--models k,...]
//        [--pictures id,...] [--tries 2] [--cli-most agy=2,claude=6,codex=6,muse=2] [--no-prune] [--dry]
//        [--skip-vm-check]
//   --dry lists every cell and what is on disk for it, and starts nothing.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadRunSets, picturesAt } from './run-sets.mjs';
import { runStatus, writeRunStatus, SCORED } from './run-status.mjs';
import { vmCallSync, vmRepo } from './vm-call.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.dirname(HERE);
const LEVELS = ['Auto', 'L1', 'L2', 'L3', 'L4'];
/** How each level is run (harness/args.mjs): L1 to L3 fixed rounds, L4 a working session; Auto calls no model. */
export const WORK = Object.freeze({ L1: 'rounds', L2: 'rounds', L3: 'rounds', L4: 'session' });
/** The statuses after which a run's look paintings are pruned. */
export const PRUNE_AFTER = Object.freeze(['clean', 'budget stop']);
/** What is kept of each look's painter output (author/look-paints/<look>/). */
export const KEEP_IN_LOOK = Object.freeze(['painting.png', 'backend.json', 'run-card.json', 'code-state.json']);

const short = id => (id === 'white-ships-1488-qs' ? 'ships' : id.split('-')[0]);
/** A cell's folder name: <picture>--<author>--<level> (the 0.6 lanes' names), and --t2 on for a second try of it. */
export const cellName = c => `${short(c.picture)}--${c.author}--${c.level}${c.try > 1 ? `--t${c.try}` : ''}`;

/** Every cell of the grid, Auto first, then level by level, model by model. */
export function gridCells({ models, levels = LEVELS, pictures, authorsFile = path.join(HERE, 'authors.json') }) {
  const known = new Map(JSON.parse(fs.readFileSync(authorsFile, 'utf8')).authors.map(a => [a.key, a]));
  const bad = models.filter(m => !known.has(m));
  if (bad.length) throw new Error(`not in harness/authors.json: ${bad.join(', ')}`);
  const out = [];
  for (const level of levels) {
    if (!LEVELS.includes(level)) throw new Error(`level ${level}: one of ${LEVELS.join(', ')}`);
    for (const author of level === 'Auto' ? ['auto'] : models) for (const picture of pictures) out.push({ picture, author, level, cli: author === 'auto' ? null : known.get(author).cli });
  }
  return out;
}

/** The arguments of the cell's painting (harness/cli.mjs). */
export function cellArgs(c, wave, jobs = 1) {
  return [process.env.UNPAINT_REBENCH_CLI ?? path.join(HERE, 'cli.mjs'), c.picture, 'paint', '--author', c.author, ...(c.level === 'Auto' ? [] : ['--level', c.level, '--work', WORK[c.level]]), '--jobs', String(jobs), '--out', wave];
}

/** What is on disk for a cell: {state: 'done' | 'failed' | 'todo', status, tries}. */
export function cellState(out, c) {
  const dir = path.join(out, cellName(c)), tries = (() => { try { return fs.readdirSync(path.join(out, '_failed')).filter(f => f.startsWith(`${cellName(c)}--`)).length; } catch { return 0; } })();
  if (!fs.existsSync(path.join(dir, 'run.json'))) return { state: 'todo', status: null, tries };
  let st = null; try { st = JSON.parse(fs.readFileSync(path.join(dir, 'run.json'), 'utf8')).runStatus ?? null; } catch { /* unreadable */ }
  st ??= runStatus(dir);
  return { state: SCORED.includes(st.status) ? 'done' : 'failed', status: st, tries };
}

/** The cell's lock: true when taken here; a lock whose process (on this machine) is gone is taken over. */
export function takeLock(out, c, me = { pid: process.pid, host: os.hostname() }) {
  const lock = path.join(out, '_locks', cellName(c)); fs.mkdirSync(path.dirname(lock), { recursive: true });
  const claim = () => { fs.mkdirSync(lock); fs.writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({ ...me, at: new Date().toISOString() })); return true; };
  try { return claim(); } catch (e) { if (e.code !== 'EEXIST') throw e; }
  let owner = null; try { owner = JSON.parse(fs.readFileSync(path.join(lock, 'owner.json'), 'utf8')); } catch { /* being written, or broken */ }
  const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
  if (owner && owner.host === me.host && !alive(owner.pid)) { fs.rmSync(lock, { recursive: true, force: true }); try { return claim(); } catch { return false; } }
  return false;
}
export const dropLock = (out, c) => fs.rmSync(path.join(out, '_locks', cellName(c)), { recursive: true, force: true });

/** author/look-paints of a run pruned to what is read later (KEEP_IN_LOOK, and the files beside the look folders). Returns bytes freed. */
export function pruneLookPaints(runDir) {
  const lp = path.join(runDir, 'author', 'look-paints'); let freed = 0;
  const size = p => { const st = fs.lstatSync(p); if (!st.isDirectory()) return st.size; return fs.readdirSync(p).reduce((a, f) => a + size(path.join(p, f)), 0); };
  let looks; try { looks = fs.readdirSync(lp, { withFileTypes: true }).filter(e => e.isDirectory()); } catch { return 0; }
  for (const d of looks) for (const f of fs.readdirSync(path.join(lp, d.name))) {
    if (KEEP_IN_LOOK.includes(f)) continue;
    const p = path.join(lp, d.name, f); freed += size(p); fs.rmSync(p, { recursive: true, force: true });
  }
  return freed;
}

/** The wave folder's run: the wave itself, or its one subfolder that holds a run.json. */
function runOfWave(wave) {
  if (fs.existsSync(path.join(wave, 'run.json')) && fs.existsSync(path.join(wave, 'plate'))) return wave;
  try { return fs.readdirSync(wave, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => path.join(wave, e.name)).find(d => fs.existsSync(path.join(d, 'run.json'))) ?? null; } catch { return null; }
}

function parse(argv) {
  const a = { perVm: 2, tries: 2, prune: true, dry: false, vmCheck: true, levels: LEVELS, cliMost: { agy: 2, claude: 6, codex: 6, muse: 2, mlx: 1 } };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i], v = () => argv[++i];
    if (k === '--out') a.out = path.resolve(v());
    else if (k === '--vms') a.vms = v().split(',').filter(Boolean);
    else if (k === '--per-vm') a.perVm = Number(v());
    else if (k === '--levels') a.levels = v().split(',');
    else if (k === '--models') a.models = v().split(',');
    else if (k === '--pictures') a.pictures = v().split(',');
    else if (k === '--tries') a.tries = Number(v());
    else if (k === '--cli-most') for (const kv of v().split(',')) { const [c, n] = kv.split('='); a.cliMost[c] = Number(n); }
    else if (k === '--no-prune') a.prune = false;
    else if (k === '--prune') a.prune = true;
    else if (k === '--dry') a.dry = true;
    else if (k === '--skip-vm-check') a.vmCheck = false;
    else throw new Error(`unknown option ${k}`);
  }
  if (!a.out) throw new Error('--out DIR is needed');
  if (!a.dry && !a.vms?.length) throw new Error('--vms ID[,ID...]: the cloud render VMs (nothing is painted on this Mac)');
  return a;
}

/** Each VM's src/ tree against this checkout's (vm-dispatch.mjs refuses a job on a VM whose tree differs): the VMs that match. */
function vmsReady(vms) {
  const want = execFileSync('git', ['rev-parse', 'HEAD:src'], { cwd: ROOT, encoding: 'utf8' }).trim(), ok = [];
  for (const vm of vms) {
    try {
      const got = vmCallSync(['vm', 'exec', '--vm-id', vm, '--timeout-seconds', '60', '--command', `cd ${vmRepo()} && git rev-parse HEAD:src`]);
      if (got.includes(want)) ok.push(vm); else console.error(`VM ${vm}: its src/ tree is not this checkout's (${want.slice(0, 12)}); left out`);
    } catch (e) { console.error(`VM ${vm}: not reached (${e.message.split('\n')[0]}); left out`); }
  }
  return ok;
}

async function main() {
  const a = parse(process.argv.slice(2)), sets = loadRunSets();
  const models = a.models ?? sets.roster, pictures = a.pictures ?? picturesAt('core', null, sets).map(p => p.id);
  const cells = gridCells({ models, levels: a.levels, pictures });
  fs.mkdirSync(a.out, { recursive: true });
  const log = line => { const l = `[${new Date().toISOString().replace('T', ' ').slice(0, 19)}] ${line}`; console.log(l); fs.appendFileSync(path.join(a.out, 'rebench.log'), l + '\n'); };
  if (a.dry) {
    for (const c of cells) { const s = cellState(a.out, c); console.log(`${s.state.padEnd(6)} ${cellName(c).padEnd(36)} ${s.status ? `${s.status.status}${s.status.reasons?.length ? `: ${s.status.reasons.join('; ').slice(0, 120)}` : ''}` : ''}${s.tries ? ` (${s.tries} failed tr${s.tries === 1 ? 'y' : 'ies'} kept)` : ''}`); }
    const n = st => cells.filter(c => cellState(a.out, c).state === st).length;
    console.log(`${cells.length} cells: ${n('done')} done, ${n('failed')} failed, ${n('todo')} to do`);
    return;
  }
  const vms = a.vmCheck ? vmsReady(a.vms) : a.vms;
  if (!vms.length) throw new Error('no VM is ready');
  const lanes = vms.flatMap(vm => Array.from({ length: a.perVm }, (_, i) => ({ vm, n: i })));
  log(`start: ${cells.length} cells, ${lanes.length} lanes on ${vms.join(', ')}, commit ${execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim()}, prune ${a.prune}`);
  const busy = {}, queue = [...cells];
  const stop = { now: false }; for (const s of ['SIGINT', 'SIGTERM']) process.once(s, () => { stop.now = true; log(`${s}: no new cell is started; the running ones finish`); });
  const next = () => {
    for (let i = 0; i < queue.length; i++) {
      const c = queue[i];
      if (c.cli && (busy[c.cli] ?? 0) >= (a.cliMost[c.cli] ?? Infinity)) continue;
      const s = cellState(a.out, c);
      if (s.state === 'done' || (s.state === 'failed' && s.tries + 1 >= a.tries) || (s.state === 'todo' && s.tries >= a.tries)) { queue.splice(i--, 1); continue; }
      if (!takeLock(a.out, c)) { queue.splice(i--, 1); continue; }
      queue.splice(i, 1);
      if (s.state === 'failed') { const to = path.join(a.out, '_failed', `${cellName(c)}--${Date.now()}`); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.renameSync(path.join(a.out, cellName(c)), to); log(`RETRY ${cellName(c)} (${s.status.status}: ${s.status.reasons.join('; ').slice(0, 160)}; kept in ${path.relative(a.out, to)})`); }
      return c;
    }
    return null;
  };
  const runCell = (c, lane) => new Promise(resolve => {
    const wave = path.join(a.out, '_waves', `${cellName(c)}--${Date.now()}`); fs.mkdirSync(path.dirname(wave), { recursive: true });
    const env = { ...process.env, UNPAINT_VM_ID: lane.vm, UNPAINT_RENDER_BACKEND: 'vm', UNPAINT_WALL_FLOOR_MINUTES: process.env.UNPAINT_WALL_FLOOR_MINUTES ?? '600' };
    const out = fs.openSync(`${wave}.log`, 'w');
    log(`START ${cellName(c)} on ${lane.vm}`);
    const child = spawn(process.execPath, cellArgs(c, wave), { cwd: ROOT, env, stdio: ['ignore', out, out] });
    child.on('close', code => {
      fs.closeSync(out);
      const run = runOfWave(wave), dst = path.join(a.out, cellName(c));
      if (!run) { log(`LOST ${cellName(c)}: exit ${code}, no run folder (see ${path.relative(a.out, wave)}.log)`); const to = path.join(a.out, '_failed', `${cellName(c)}--${Date.now()}`); fs.mkdirSync(to, { recursive: true }); try { fs.renameSync(`${wave}.log`, path.join(to, 'wave.log')); } catch { /* none */ } fs.writeFileSync(path.join(to, 'why.txt'), `the cell's command ended with exit ${code} and left no run folder\n`); return resolve(); }
      fs.rmSync(dst, { recursive: true, force: true }); fs.renameSync(run, dst);
      const st = writeRunStatus(dst);
      let freed = 0; if (a.prune && PRUNE_AFTER.includes(st.status)) freed = pruneLookPaints(dst);
      log(`SAVED ${cellName(c)}: ${st.status}${st.reasons.length ? ` (${st.reasons.join('; ').slice(0, 200)})` : ''}${freed ? `; pruned ${(freed / 2 ** 30).toFixed(1)} GB of look paintings` : ''}`);
      if (/usage_limit|insufficient_quota|out of credits|quota exceeded/i.test(fs.readFileSync(`${wave}.log`, 'utf8'))) log(`QUOTA words in ${path.relative(a.out, wave)}.log: check the provider`);
      resolve();
    });
  });
  await Promise.all(lanes.map(async lane => {
    while (!stop.now) {
      const c = next();
      // nothing free now: cells held back by a command's cap wait for one of its runs to end
      if (!c) { if (queue.length && Object.values(busy).some(n => n > 0)) { await new Promise(r => setTimeout(r, 20000)); continue; } break; }
      if (c.cli) busy[c.cli] = (busy[c.cli] ?? 0) + 1;
      try { await runCell(c, lane); } finally { if (c.cli) busy[c.cli]--; dropLock(a.out, c); }
      // a cell that failed on the machine goes back in the queue for its next try
      if (cellState(a.out, c).state !== 'done') queue.push(c);
    }
  }));
  const left = cells.filter(c => cellState(a.out, c).state !== 'done');
  log(`end: ${cells.length - left.length} of ${cells.length} cells done${left.length ? `; not done: ${left.map(cellName).join(', ')}` : ''}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) main().catch(e => { console.error(`rebench: ${e.message}`); process.exit(2); });
