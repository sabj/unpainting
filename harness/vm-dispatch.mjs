// Optional remote GPU VM dispatcher for runPainter() when UNPAINT_VM_ID is set. UNPAINT_VM_CLI names the command
// that runs `<cli> vm exec --vm-id ID --command ...` and `<cli> vm cp SRC DST` on that VM.
// Verifies identical src/ tree hash on the VM, ships per-job files (scripts, drawings) not already under
// /root/unpainting/data, bridges --pausedir bidirectionally for L3/L4 stage looks, forwards X_* switches
// with matching cache partitioning, and returns exact remote provenance (vmId, commit, srcTree, adapter).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const vmCli = async (args, opts = {}) => {
  if (!process.env.UNPAINT_VM_CLI) throw new Error('UNPAINT_VM_ID needs UNPAINT_VM_CLI (the command that runs `vm exec` and `vm cp`)');
  return (await execFileAsync(process.env.UNPAINT_VM_CLI, args, { maxBuffer: 64 * 1024 * 1024, ...opts })).stdout;
};
// an idempotent call (a status poll, a copy) is asked again when the VM or its service blips: a 30 s exec timeout
// or a dropped connection must not end the painting (or the whole harness) while the VM keeps painting
const vmRetry = async (args, opts = {}, tries = 6) => {
  for (let i = 1; ; i++) {
    try { return await vmCli(args, opts); } catch (e) { if (i >= tries) throw e; await new Promise(r => setTimeout(r, Math.min(60000, 5000 * 2 ** (i - 1)))); }
  }
};

function localSrcTree(cwd) {
  try { return execFileSync('git', ['rev-parse', 'HEAD:src'], { cwd, encoding: 'utf8' }).trim(); } catch { return null; }
}

export function rewriteAndCollect(args, localDataDir, remoteJobIn, remotePauseDir, uploads) {
  const out = [...args];
  const mapFile = f => {
    if (!f || !path.isAbsolute(f)) return f;
    const normData = path.resolve(localDataDir) + path.sep;
    const normF = path.resolve(f);
    if (normF.startsWith(normData)) return '/root/unpainting/data/' + normF.slice(normData.length);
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
    } else if (flag === '--drawingfile') {
      const normData = path.resolve(localDataDir) + path.sep;
      const normPrep = path.resolve(localDataDir, '..', 'work', 'drawing-prepared') + path.sep;
      const normV = path.resolve(val);
      if (normV.startsWith(normData)) {
        out[i + 1] = '/root/unpainting/data/' + normV.slice(normData.length);
      } else if (normV.startsWith(normPrep)) {
        out[i + 1] = '/root/unpainting/work/drawing-prepared/' + normV.slice(normPrep.length);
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

export async function runPainterOnVm(command, { cwd, logFile, onLine = () => {} }, vmId) {
  const t0 = Date.now();
  const jobId = crypto.randomBytes(6).toString('hex');
  const remoteDir = `/tmp/vmjob-${jobId}`;
  const remoteIn = `${remoteDir}/in`;
  const remoteOut = `${remoteDir}/out`;
  const remotePause = `${remoteDir}/pause`;
  const uploads = [];
  const localDataDir = path.join(cwd, 'data');
  const { remoteArgs, localOut, localPauseDir } = rewriteAndCollect(command.args, localDataDir, remoteIn, remotePause, uploads);
  if (!localOut) throw new Error('vm-dispatch: command missing --out');

  // Verify remote VM runs an identical clean src/ tree before dispatching any paint job
  const wantSrcTree = localSrcTree(cwd);
  const provRaw = await vmRetry(['vm', 'exec', '--vm-id', vmId, '--timeout-seconds', '30', '--command',
    'cd /root/unpainting && echo "COMMIT=$(git rev-parse HEAD 2>/dev/null || echo none)" && echo "SRCTREE=$(git rev-parse HEAD:src 2>/dev/null || echo none)" && echo "DIRTY=$(git status --porcelain -- src/ 2>/dev/null | wc -l | tr -d " ")"']);
  const remoteCommit = /^COMMIT=(.+)$/m.exec(provRaw)?.[1]?.trim() ?? 'unknown';
  const remoteSrcTree = /^SRCTREE=(.+)$/m.exec(provRaw)?.[1]?.trim() ?? 'unknown';
  const remoteDirty = Number(/^DIRTY=(\d+)$/m.exec(provRaw)?.[1] ?? '0');
  if (remoteDirty > 0) throw new Error(`vm-dispatch: remote VM ${vmId} has ${remoteDirty} uncommitted src/ changes; refusing dispatch`);
  if (wantSrcTree && remoteSrcTree !== wantSrcTree) {
    throw new Error(`vm-dispatch: remote VM ${vmId} src/ tree (${remoteSrcTree}) != local HEAD:src (${wantSrcTree}); sync VM code before dispatching`);
  }

  const log = fs.createWriteStream(logFile);
  const emit = text => {
    if (!text) return;
    log.write(text);
    for (const line of text.split('\n')) if (line) onLine(line);
  };

  try {
    await vmRetry(['vm', 'exec', '--vm-id', vmId, '--timeout-seconds', '30', '--command', `mkdir -p ${remoteIn} ${localPauseDir ? remotePause : ''}`]);
    for (const [src, dst] of uploads) {
      await vmRetry(['vm', 'cp', src, `${vmId}:${dst}`]);
    }
    const q = s => `'${String(s).replace(/'/g, `'\\''`)}'`;
    const mergedEnv = { ...process.env, ...(command.env ?? {}) };
    const cacheLeaf = path.basename(mergedEnv.W2_CACHE_DIR || 'paint-plain');
    const forwarded = Object.entries(mergedEnv)
      .filter(([k, v]) => v != null && (/^(X_|PAINT_|GPU_|W2_)/.test(k) || Object.prototype.hasOwnProperty.call(command.env ?? {}, k)))
      .filter(([k]) => !['W2_CACHE_DIR', 'PAINTER_SAM_CHECKPOINT', 'PAINTER_SEG_PYTHON'].includes(k))
      .map(([k, v]) => `${k}=${q(v)}`).join(' ');
    const cmdLine = [
      'cd /root/unpainting &&',
      `W2_CACHE_DIR=${q(`/root/unpainting/work/cache/${cacheLeaf}`)}`,
      `PAINTER_SAM_CHECKPOINT=/root/sam_vit_b_01ec64.pth`,
      forwarded,
      'node', ...remoteArgs.map(q),
    ].filter(Boolean).join(' ');

    await vmCli(['vm', 'exec', '--vm-id', vmId, '--timeout-seconds', '30', '--command',
      `nohup sh -c ${q(`(${cmdLine}) > ${remoteDir}/run.log 2>&1; echo $? > ${remoteDir}/rc`)} > /dev/null 2>&1 < /dev/null &`]);

    let offset = 0, exit = null;
    const pulledPause = new Set(), pushedPause = new Set();
    while (exit === null) {
      await new Promise(r => setTimeout(r, localPauseDir ? 2000 : 5000));
      // files only: the painter also leaves its own saved state there as a folder (state-N, on save-exit), which the
      // harness never reads (it never resumes with --resumestate) and `vm cp` cannot copy
      const pauseListCmd = localPauseDir ? `echo "___PAUSE___:$(ls -1p ${remotePause} 2>/dev/null | grep -v / | tr '\\n' ',')"; ` : '';
      const poll = await vmRetry(['vm', 'exec', '--vm-id', vmId, '--timeout-seconds', '30', '--command',
        `SIZE=$(wc -c < ${remoteDir}/run.log 2>/dev/null || echo 0); ` +
        `if [ "$SIZE" -gt ${offset} ]; then tail -c +$(( ${offset} + 1 )) ${remoteDir}/run.log; fi; ` +
        `echo ""; ${pauseListCmd}echo "___META___:$SIZE:$(cat ${remoteDir}/rc 2>/dev/null || echo RUNNING)"`]);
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
        if (rcStr !== 'RUNNING') exit = Number(rcStr);
      }
    }

    fs.mkdirSync(localOut, { recursive: true });
    const localTar = `${localOut}.vm-${jobId}.tar.gz`;
    await vmRetry(['vm', 'exec', '--vm-id', vmId, '--timeout-seconds', '120', '--command',
      `if [ -d ${remoteOut} ]; then tar -czf ${remoteDir}/out.tar.gz -C ${remoteOut} .; else mkdir -p ${remoteOut} && tar -czf ${remoteDir}/out.tar.gz -C ${remoteOut} .; fi`]);
    await vmRetry(['vm', 'cp', `${vmId}:${remoteDir}/out.tar.gz`, localTar]);
    await execFileAsync('tar', ['-xzf', localTar, '-C', localOut]);
    fs.rmSync(localTar, { force: true });
    await vmRetry(['vm', 'exec', '--vm-id', vmId, '--timeout-seconds', '30', '--command', `rm -rf ${remoteDir}`]).catch(() => {});

    let adapter = null;
    try {
      const bj = JSON.parse(fs.readFileSync(path.join(localOut, 'backend.json'), 'utf8'));
      adapter = bj.adapter ?? bj.backend ?? null;
    } catch { /* no backend.json */ }

    return await new Promise(res => log.end(() => res({
      exit, signal: null, seconds: Math.round((Date.now() - t0) / 1000),
      vm: { vmId, remoteCommit, remoteSrcTree, adapter },
    })));
  } catch (e) {
    log.end();
    throw e;
  }
}
