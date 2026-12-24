// Optional remote GPU VM dispatcher for runPainter() when UNPAINT_VM_ID is set. UNPAINT_VM_CLI says what reaches the
// VM (`ssh`, or a command line of its own: vm-call.mjs) and UNPAINT_VM_REPO where the checkout is on it.
// Verifies identical src/ tree hash on the VM, ships per-job files (scripts, drawings) not already under
// the VM checkout's data/, bridges --pausedir bidirectionally for L3/L4 stage looks, forwards X_* switches
// with matching cache partitioning, and returns exact remote provenance (vmId, commit, srcTree, adapter).
// A job's folder on the VM is named for what it paints (jobKey), so a run that asks again for a painting it lost sight
// of (a network drop past the wait, this machine restarted) finds the finished one and copies it, or goes on watching
// the one still being painted. In 0.6 a finished 26-minute painting stayed on the VM and was painted again. A painter
// that is gone without an answer (the VM restarted) is started again.
//   UNPAINT_VM_JOBS        the folder of the jobs on the VM (default /tmp, which a restart empties)
//   UNPAINT_VM_TAKE_TURNS  1: one painting at a time there, other work's paintings waited for up to half an hour
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { vmCall, vmRepo } from './vm-call.mjs';

const execFileAsync = promisify(execFile);
// an idempotent call (a status poll, a copy) is asked again when the VM or its service blips: a 30 s exec timeout
// or a dropped connection must not end the painting (or the whole harness) while the VM keeps painting. A lapsed
// session credential is waited out until fresh credentials arrive (vm-call.mjs, UNPAINT_VM_ENV_FILE).
const vmRetry = (args, opts = {}, tries = 6) => vmCall(args, { opts, tries });

/** Files of the painter's output not copied back from the VM: written for diagnosis on the machine that painted,
 * read by no harness, scorer or Studio step, and the bulk of a long session's output (passage-delivery.jsonl 1.4 GB
 * of a 2.0 GB out/ in 0.6.1). */
export const COPY_BACK_SKIP = Object.freeze(['passage-delivery.jsonl', 'passage-delivery.jsonl.zst', 'wash-delivery.jsonl', 'wash-dry-delivery.jsonl']);
const findSkip = () => COPY_BACK_SKIP.map(f => `-name '${f}'`).join(' -o ');
/** The shell line that prints the bytes to copy back and each skipped file's bytes (KEPT=n, then LEFT=<bytes> <path>). */
export const copyBackSizeCommand = out => `cd ${out} && echo "KEPT=$(find . -type f ! \\( ${findSkip()} \\) -exec wc -c {} + | awk '$2 != "total" {s += $1} END {print s + 0}')" && find . -type f \\( ${findSkip()} \\) -exec wc -c {} + | awk '$2 != "total" {print "LEFT=" $1 " " $2}'; true`;
/** {kept: bytes, left: [{file, bytes}]} from copyBackSizeCommand's output. */
export function parseCopyBackSizes(text) {
  const kept = Number(/^KEPT=(\d+)/m.exec(text)?.[1] ?? 0);
  const left = [...String(text).matchAll(/^LEFT=(\d+) (.+)$/gm)].map(m => ({ file: m[2].replace(/^\.\//, ''), bytes: Number(m[1]) }));
  return { kept, left };
}
/** The pack's time limit: 120 s, plus 60 s a GB (gzip -1 packs well over 50 MB/s), at most 1 h. */
export const copyBackSeconds = bytes => Math.min(3600, 120 + Math.ceil((bytes / 2 ** 30) * 60));
/** The shell line that packs the output, the skipped files left out, fast (pigz -1 when the VM has it, else gzip -1). */
export const copyBackCommand = (out, tar) => `cd ${out} && tar ${COPY_BACK_SKIP.map(f => `--exclude='${f}'`).join(' ')} -cf - . | (command -v pigz >/dev/null && pigz -1 || gzip -1) > ${tar}`;

function localSrcTree(cwd) {
  try { return execFileSync('git', ['rev-parse', 'HEAD:src'], { cwd, encoding: 'utf8' }).trim(); } catch { return null; }
}

/** `onVm(rel)`: whether a file of data/ is on the VM too; one that is not (a corrected study, say) is sent with the job. */
export function rewriteAndCollect(args, localDataDir, remoteJobIn, remotePauseDir, uploads, onVm = () => true) {
  const out = [...args];
  const mapFile = f => {
    if (!f || !path.isAbsolute(f)) return f;
    const normData = path.resolve(localDataDir) + path.sep;
    const normF = path.resolve(f);
    // a plan made here since the VM was synced (data/prepared) is sent with the job, as any other file
    if (normF.startsWith(normData) && !normF.startsWith(path.join(normData, 'prepared') + path.sep) && onVm(normF.slice(normData.length))) return `${vmRepo()}/data/` + normF.slice(normData.length);
    if (fs.existsSync(normF) && fs.statSync(normF).isFile()) {
      const base = `${uploads.length}-${path.basename(normF)}`;
      uploads.push([normF, `${remoteJobIn}/${base}`]);
      return `${remoteJobIn}/${base}`;
    }
    return f;
  };
  let localOut = null, localPauseDir = null;
  for (let i = 0; i < out.length; i++) {
    const flag = out[i], val = out[i + 1];
    if (val == null) continue;
    if (flag === '--out') {
      localOut = path.resolve(val);
      out[i + 1] = `${remoteJobIn}/../out`;
      i++;
    } else if (flag === '--pausedir') {
      localPauseDir = path.resolve(val);
      out[i + 1] = remotePauseDir;
      i++;
    } else if (flag === '--drawingfile' || flag === '--drawinglast') {
      // a drawing stem (its -lines.json and -vectors.json): the opening drawing, or the closing one an L4 author's tools
      // write for --drawing both|last (0.6.1 rc: closing-vectors.json was not sent, and the look failed on the VM)
      const normData = path.resolve(localDataDir) + path.sep;
      const normPrep = path.resolve(localDataDir, '..', 'work', 'drawing-prepared') + path.sep;
      const normV = path.resolve(val);
      if (normV.startsWith(normData)) {
        out[i + 1] = `${vmRepo()}/data/` + normV.slice(normData.length);
      } else if (normV.startsWith(normPrep)) {
        out[i + 1] = `${vmRepo()}/work/drawing-prepared/` + normV.slice(normPrep.length);
      } else {
        const stem = `${remoteJobIn}/drawing-${uploads.length}`;
        for (const suf of ['-lines.json', '-vectors.json']) {
          if (fs.existsSync(normV + suf)) uploads.push([normV + suf, stem + suf]);
        }
        out[i + 1] = stem;
      }
      i++;
    } else if (flag === '--washplan') {
      out[i + 1] = val.split(',').map(part => {
        const pm = /^(script:|edit:)(.+)$/.exec(part);
        if (pm) return pm[1] + mapFile(pm[2]);
        const sm = /^([^:@]+)(.*)$/.exec(part);
        return sm ? mapFile(sm[1]) + sm[2] : mapFile(part);
      }).join(',');
      i++;
    } else if (flag === '--image' || flag === '--thingmasks' || flag === '--things' || flag === '--plan' || flag === '--planfile' || flag === '--palettefile') {
      out[i + 1] = mapFile(val);
      i++;
    }
  }
  return { remoteArgs: out, localOut, localPauseDir };
}

/** The prepared drawings (folders of work/drawing-prepared, named by content) a painter's command draws from. */
export function preparedDrawings(args, root) {
  const inside = args.filter((_, i) => /^--drawing(file|last)$/.test(args[i - 1])).map(v => path.relative(root, path.resolve(v))).filter(r => !r.startsWith('..') && !path.isAbsolute(r));
  return [...new Set(inside.map(r => r.split(path.sep)[0]).filter(Boolean))];
}
/** The shell line that puts a drawing sent as `tgz` among the others in `dir`, whole or not at all. */
export const placeDrawing = (dir, name, tgz) => `cd ${dir} && mkdir ${tgz}.d && tar -xzf ${tgz} -C ${tgz}.d && { [ -e ${name} ] || mv ${tgz}.d/${name} ${name}; }; rm -rf ${tgz} ${tgz}.d; [ -e ${name} ]`;

const q = s => `'${String(s).replace(/'/g, `'\\''`)}'`;
/** The painting a job holds, by content: the code, the arguments, the files sent with it and the switches. */
export function jobKey({ srcTree, args, uploads, settings }) {
  const files = uploads.map(([src, dst]) => [dst, crypto.createHash('sha256').update(fs.readFileSync(src)).digest('hex')]);
  return crypto.createHash('sha256').update(JSON.stringify([srcTree, args, files, settings])).digest('hex').slice(0, 12);
}
// true while the job's own shell is there (a number used again by another process after a restart is not it)
const alive = dir => `ps -ww -p "$(cat ${dir}/pid 2>/dev/null || echo 0)" -o command= 2>/dev/null | grep -q ${path.posix.basename(dir)}`;
/**
 * The shell lines that find or make a job's folder. STATE=done: a painting finished there and was never copied back;
 * running: it is being painted now; new: an empty folder. OWNER is the run that asked for it before.
 */
export const claimCommand = (dir, owner, pause) => `if [ "$(cat ${dir}/rc 2>/dev/null)" = 0 ] || [ "$(cat ${dir}/rc 2>/dev/null)" = 3 ]; then S=done; elif ${alive(dir)}; then S=running; else rm -rf ${dir}; S=new; fi; ` +
  `echo "OWNER=$(cat ${dir}/owner 2>/dev/null)"; echo "STATE=$S"; mkdir -p ${dir}/in${pause ? ` ${dir}/pause` : ''}; [ $S != new ] || echo ${owner} > ${dir}/owner`;
/** The shell line that starts a job once, however often it is asked. */
export const startCommand = (dir, line) => `[ -f ${dir}/pid ] || { nohup sh -c ${q(`(${line}) > ${dir}/run.log 2>&1; echo $? > ${dir}/rc.new; mv ${dir}/rc.new ${dir}/rc`)} > /dev/null 2>&1 < /dev/null & echo $! > ${dir}/pid; }`;
/** How a painter ended, by its shell's exit code: 128 and a signal's number is a painter that was killed (the VM out of memory, or going down), the machine's fault as it is on this Mac. */
export const endOf = rc => { const signal = Object.entries(os.constants.signals).find(([, n]) => rc === 128 + n)?.[0] ?? null; return { exit: signal ? null : rc, signal }; };
/** The shell words that print a job's exit code, RUNNING, or GONE when its painter ended without one. */
export const stateWords = dir => `$(cat ${dir}/rc 2>/dev/null || { ${alive(dir)} && echo RUNNING; } || cat ${dir}/rc 2>/dev/null || echo GONE)`;
// the painters running on the VM, whoever started them; ours take turns under one lock
const TURN = `T=0; while [ $(ps -axo command= | grep -c '^[^ ]*node .*paint-plate[.]mjs') -gt 0 ] && [ $T -lt 360 ]; do sleep 5; T=$((T + 1)); done`;
export const inTurn = (line, lock = '/tmp/unpaint-turn.lock') => `L=$(command -v lockf || command -v flock); case $L in *lockf) L="$L -k";; esac; $L ${lock} sh -c ${q(`${TURN}; ${line}`)}`;

// jobs this process is waiting for now; the owner of a job is the harness's process number on this computer
const mine = new Set(), harnessRuns = pid => { try { return /\bnode\b/.test(execFileSync('ps', ['-p', pid, '-o', 'command='], { encoding: 'utf8' })); } catch { return false; } };
/** Whether the run that owns a job is another one that still goes on. */
export const othersJob = (owner, me = String(process.pid), runs = harnessRuns) => /^\d+$/.test(owner ?? '') && owner !== me && runs(owner);

/** The painter on the VM. A painter that is gone (the VM restarted) is started again, twice at most; an error is the machine's (`machine`). */
export async function runPainterOnVm(command, opts, vmId) {
  for (let tries = 1; ; tries++) {
    try { return await paintOnVm(command, opts, vmId); } catch (e) {
      e.machine = true;
      if (!e.gone || tries > 2) throw e;
      (opts.onLine ?? (() => {}))(`!!! ${e.message}: started again`);
    }
  }
}

async function paintOnVm(command, { cwd, logFile, onLine = () => {}, pollMs = 5000 }, vmId) {
  const t0 = Date.now(), JOB = '@JOB@', localDataDir = path.join(cwd, 'data'), exec = (line, seconds = 30) => vmRetry(['vm', 'exec', '--vm-id', vmId, '--timeout-seconds', String(seconds), '--command', line]);
  // the files of data/ the command names, then which of them the VM has
  const asked = new Set(); rewriteAndCollect(command.args, localDataDir, `${JOB}/in`, `${JOB}/pause`, [], rel => { asked.add(rel); return true; });
  const there = new Set(asked.size ? (await exec(`cd ${vmRepo()}/data && for f in ${[...asked].map(q).join(' ')}; do [ -e "$f" ] && echo "HAS=$f"; done; true`)).split('\n').filter(l => l.startsWith('HAS=')).map(l => l.slice(4).trim()) : []);
  const uploads = [], { remoteArgs, localOut, localPauseDir } = rewriteAndCollect(command.args, localDataDir, `${JOB}/in`, `${JOB}/pause`, uploads, rel => there.has(rel));
  if (!localOut) throw new Error('vm-dispatch: command missing --out');

  // Verify remote VM runs an identical clean src/ tree before dispatching any paint job
  const wantSrcTree = localSrcTree(cwd);
  const provRaw = await exec(`cd ${vmRepo()} && ` + 'echo "COMMIT=$(git rev-parse HEAD 2>/dev/null || echo none)" && echo "SRCTREE=$(git rev-parse HEAD:src 2>/dev/null || echo none)" && echo "DIRTY=$(git status --porcelain -- src/ 2>/dev/null | wc -l | tr -d " ")"');
  const remoteCommit = /^COMMIT=(.+)$/m.exec(provRaw)?.[1]?.trim() ?? 'unknown';
  const remoteSrcTree = /^SRCTREE=(.+)$/m.exec(provRaw)?.[1]?.trim() ?? 'unknown';
  const remoteDirty = Number(/^DIRTY=(\d+)$/m.exec(provRaw)?.[1] ?? '0');
  if (remoteDirty > 0) throw new Error(`vm-dispatch: remote VM ${vmId} has ${remoteDirty} uncommitted src/ changes; refusing dispatch`);
  if (wantSrcTree && remoteSrcTree !== wantSrcTree) {
    throw new Error(`vm-dispatch: remote VM ${vmId} src/ tree (${remoteSrcTree}) != local HEAD:src (${wantSrcTree}); sync VM code before dispatching`);
  }

  // a drawing prepared here after vm-sync.mjs ran is not on the VM yet
  const prepared = path.join(cwd, 'work', 'drawing-prepared'), dir = `${vmRepo()}/work/drawing-prepared`;
  for (const name of preparedDrawings(command.args, prepared)) {
    if (!fs.existsSync(path.join(prepared, name)) || /^HAS$/m.test(await exec(`[ -e ${dir}/${name} ] && echo HAS; true`))) continue;
    const tgz = `${name}.${crypto.randomBytes(4).toString('hex')}.tgz`, local = path.join(os.tmpdir(), tgz);
    try {
      await execFileAsync('tar', ['-czf', local, '-C', prepared, name]);
      await exec(`mkdir -p ${dir}`);
      await vmRetry(['vm', 'cp', local, `${vmId}:${dir}/${tgz}`]);
      await exec(placeDrawing(dir, name, tgz), 300);
    } finally { fs.rmSync(local, { force: true }); }
  }

  const mergedEnv = { ...process.env, ...(command.env ?? {}) };
  const cacheLeaf = path.basename(mergedEnv.W2_CACHE_DIR || 'paint-plain');
  const forwarded = Object.entries(mergedEnv)
    .filter(([k, v]) => v != null && (/^(X_|PAINT_|GPU_|W2_)/.test(k) || Object.prototype.hasOwnProperty.call(command.env ?? {}, k)))
    .filter(([k]) => !['W2_CACHE_DIR', 'PAINTER_SAM_CHECKPOINT', 'PAINTER_SEG_PYTHON'].includes(k)).sort()
    .map(([k, v]) => `${k}=${q(v)}`).join(' ');

  // the job's folder: named for its painting. A look stopped at a stage talks with its harness as it goes, and a painting
  // another live run is waiting for is that run's: those get a name of their own
  const jobs = (process.env.UNPAINT_VM_JOBS || '/tmp').replace(/\/+$/, ''), key = jobKey({ srcTree: remoteSrcTree, args: remoteArgs, uploads, settings: [cacheLeaf, forwarded] });
  let jobId = localPauseDir || mine.has(key) ? crypto.randomBytes(6).toString('hex') : key, state = null;
  for (;;) {
    const said = await exec(claimCommand(`${jobs}/vmjob-${jobId}`, process.pid, Boolean(localPauseDir)));
    state = /^STATE=(\w+)$/m.exec(said)?.[1];
    if (!state) throw new Error(`vm-dispatch: the VM ${vmId} made no job folder in ${jobs}`);
    if (state !== 'new' && othersJob(/^OWNER=(.*)$/m.exec(said)?.[1].trim())) { jobId = crypto.randomBytes(6).toString('hex'); continue; }
    break;
  }
  const remoteDir = `${jobs}/vmjob-${jobId}`, remoteOut = `${remoteDir}/out`, remotePause = `${remoteDir}/pause`, real = t => t.replaceAll(JOB, remoteDir);
  mine.add(jobId);

  const log = fs.createWriteStream(logFile);
  const emit = text => {
    if (!text) return;
    log.write(text);
    for (const line of text.split('\n')) if (line) onLine(line);
  };

  try {
    if (state === 'new') {
      for (const [src, dst] of uploads) await vmRetry(['vm', 'cp', src, `${vmId}:${real(dst)}`]);
      const cmdLine = [
        `cd ${q(vmRepo())} &&`,
        `W2_CACHE_DIR=${q(`${vmRepo()}/work/cache/${cacheLeaf}`)}`,
        // the segmentation checkpoint sits beside the checkout (harness/vm-setup.sh puts it there)
        `PAINTER_SAM_CHECKPOINT=${q(`${path.posix.dirname(vmRepo())}/sam_vit_b_01ec64.pth`)}`,
        forwarded,
        'node', ...remoteArgs.map(a => q(real(a))),
      ].filter(Boolean).join(' ');
      await exec(startCommand(remoteDir, process.env.UNPAINT_VM_TAKE_TURNS === '1' ? inTurn(cmdLine) : cmdLine));
    } else {
      await exec(`echo ${process.pid} > ${remoteDir}/owner`);
      emit(state === 'done' ? `!!! this painting was finished on ${vmId} earlier and never copied back: it is taken, not painted again\n` : `!!! this painting is already being painted on ${vmId}: its run goes on\n`);
    }

    let offset = 0, exit = null;
    const pulledPause = new Set(), pushedPause = new Set();
    while (exit === null) {
      await new Promise(r => setTimeout(r, localPauseDir ? 2000 : pollMs));
      // files only: the painter also leaves its own saved state there as a folder (state-N, on save-exit), which the
      // harness never reads (it never resumes with --resumestate) and `vm cp` cannot copy
      const pauseListCmd = localPauseDir ? `echo "___PAUSE___:$(ls -1p ${remotePause} 2>/dev/null | grep -v / | tr '\\n' ',')"; ` : '';
      const poll = await exec(`SIZE=$(wc -c < ${remoteDir}/run.log 2>/dev/null || echo 0); ` +
        `if [ "$SIZE" -gt ${offset} ]; then tail -c +$(( ${offset} + 1 )) ${remoteDir}/run.log; fi; ` +
        `echo ""; ${pauseListCmd}echo "___META___:$SIZE:${stateWords(remoteDir)}"`);
      const pIdx = localPauseDir ? poll.lastIndexOf('\n___PAUSE___:') : -1;
      const mIdx = poll.lastIndexOf('\n___META___:');
      const chunkEnd = pIdx >= 0 ? pIdx : mIdx;
      if (chunkEnd >= 0) emit(poll.slice(0, chunkEnd));
      if (localPauseDir && pIdx >= 0 && mIdx > pIdx) {
        fs.mkdirSync(localPauseDir, { recursive: true });
        const remoteFiles = poll.slice(pIdx + '\n___PAUSE___:'.length, mIdx).trim().split(',').filter(Boolean);
        // Pull stop/stage artifacts written by remote painter (stop-*.json LAST so stage images land first)
        const toPull = remoteFiles.filter(f => !pulledPause.has(f) && !/^(go-\d+\.json|stop\.json)$/.test(f))
          .sort((a, b) => (/^stop-\d+\.json$/.test(a) ? 1 : 0) - (/^stop-\d+\.json$/.test(b) ? 1 : 0));
        for (const f of toPull) {
          await vmRetry(['vm', 'cp', `${vmId}:${remotePause}/${f}`, path.join(localPauseDir, f)]);
          pulledPause.add(f);
        }
        // Push local stage-look control files (go-*.json, stop.json) to remote painter
        for (const f of fs.readdirSync(localPauseDir)) {
          if (!pushedPause.has(f) && /^(go-\d+\.json|stop\.json)$/.test(f)) {
            await vmRetry(['vm', 'cp', path.join(localPauseDir, f), `${vmId}:${remotePause}/${f}`]);
            pushedPause.add(f);
          }
        }
      }
      if (mIdx >= 0) {
        const [, szStr, rcStr] = poll.slice(mIdx + 1).trim().split(':');
        offset = Math.max(offset, Number(szStr) || offset);
        if (rcStr === 'GONE') throw Object.assign(new Error(`vm-dispatch: the painter on the VM ${vmId} is gone without an answer (did the VM restart?)`), { gone: true });
        if (rcStr !== 'RUNNING') exit = Number(rcStr);
      }
    }

    fs.mkdirSync(localOut, { recursive: true });
    const localTar = `${localOut}.vm-${jobId}.tar.gz`;
    // the painter's output can be gigabytes (passage-delivery.jsonl alone 1.4 GB in a long 0.6.1 session): its size
    // first, then the pack with the bulky intermediates left on the VM (named in vm-copy-back.json) and a time limit
    // that grows with the size, so a big final is not lost to a fixed 120 s limit
    const sized = await exec(`mkdir -p ${remoteOut} && ${copyBackSizeCommand(remoteOut)}`, 60);
    const sizes = parseCopyBackSizes(sized);
    await exec(copyBackCommand(remoteOut, `${remoteDir}/out.tar.gz`), copyBackSeconds(sizes.kept));
    await vmRetry(['vm', 'cp', `${vmId}:${remoteDir}/out.tar.gz`, localTar]);
    await execFileAsync('tar', ['-xzf', localTar, '-C', localOut]);
    fs.rmSync(localTar, { force: true });
    fs.writeFileSync(path.join(localOut, 'vm-copy-back.json'), JSON.stringify({ vmId, keptBytes: sizes.kept, leftOnVm: sizes.left, why: 'bulky intermediates no harness or scorer step reads; deleted with the VM job folder' }, null, 1) + '\n');
    await exec(`rm -rf ${remoteDir}`).catch(() => {});

    let adapter = null;
    try {
      const bj = JSON.parse(fs.readFileSync(path.join(localOut, 'backend.json'), 'utf8'));
      adapter = bj.adapter ?? bj.backend ?? null;
    } catch { /* no backend.json */ }

    return await new Promise(res => log.end(() => res({
      ...endOf(exit), seconds: Math.round((Date.now() - t0) / 1000),
      vm: { vmId, remoteCommit, remoteSrcTree, adapter, ...(state === 'new' ? {} : { found: state }) },
    })));
  } catch (e) {
    log.end();
    throw e;
  } finally { mine.delete(jobId); }
}
