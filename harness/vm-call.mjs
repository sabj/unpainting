// Calls to a render VM for remote painting and the rebench's VM check: run a command on it, copy a file to or from it.
// Every caller asks in one form, ['vm', 'exec', '--vm-id', ID, '--timeout-seconds', N, '--command', LINE] or
// ['vm', 'cp', SRC, DST] (a VM path is ID:/path), and UNPAINT_VM_CLI says what carries it:
//   - `ssh`: OpenSSH, for any machine it reaches (a RunPod pod, a cloud instance, a workstation). ID is the SSH
//     destination (user@host or a Host of the SSH configuration, where the port and key go: ~/.ssh/config, or the
//     file UNPAINT_VM_SSH_CONFIG names); exec is `ssh ID bash -c LINE` and cp is `scp SRC DST`;
//   - any other value: a command line that takes these arguments as they are (the Lor CLI does).
// The calls are made to outlive what goes wrong in a long run:
//   - a failure of an idempotent call (a status poll, a copy) is asked again with backoff;
//   - a VM that cannot be reached for the moment (SSH cannot connect; the command line says it is not running) is
//     waited out every 30 s for up to UNPAINT_VM_WAIT_MINUTES (default 30): the call was refused before it ran, so
//     asking again never repeats its effect. Six quick tries ended a painting that was still running. A link that
//     drops during a call is waited out the same way when the call is safe to repeat;
//   - a lapsed session credential is waited out too: the call is asked again every minute for up to
//     UNPAINT_VM_AUTH_WAIT_MINUTES (default 240), so a run survives until fresh credentials arrive. In 0.6 that error
//     ended the painting and crashed cli.mjs while the VM went on painting;
//   - fresh credentials arrive through UNPAINT_VM_ENV_FILE (optional): a file of `export NAME=value` lines, re-read
//     before every call, whose values replace the inherited ones for the call's child only. No value is ever logged.
//     harness/README.md says how a long run keeps that file fresh.
// The messages that mean a lapsed credential and an unreachable VM are AUTH_EXPIRED and VM_NOT_RUNNING below (the
// Lor CLI's and OpenSSH's); another command line's are ordinary failures until added there.
import fs from 'node:fs';
import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const AUTH_EXPIRED = /session renewal refused|start a new tool call/i, VM_NOT_RUNNING = /this vm is not running yet|connect to host \S+ port \d+: (?:connection refused|operation timed out|connection timed out|no route to host|host is down|network is (?:unreachable|down))|could not resolve hostname|during banner exchange|kex_exchange_identification/i;
// the link went while a call was under way: it may have run, so only a call that is safe to repeat is asked again
const LINK_DROPPED = /connection (?:to \S+ )?(?:closed|reset)|broken pipe|lost connection|not responding|send disconnect/i;

/** True when a failure is the lapsed session credential (asking again with the same credential cannot help). */
export function authExpired(err) {
  const text = [err?.message, err?.stderr, err?.stdout].filter(Boolean).map(String).join('\n');
  return AUTH_EXPIRED.test(text);
}

/** True when a call was refused because the VM is not running, or cannot be reached, for the moment. */
export function vmNotRunning(err) {
  const text = [err?.message, err?.stderr, err?.stdout].filter(Boolean).map(String).join('\n');
  return VM_NOT_RUNNING.test(text);
}

/** True when the link to the VM dropped during a call. */
export const linkDropped = err => LINK_DROPPED.test([err?.message, err?.stderr].filter(Boolean).map(String).join('\n'));

/** Settings from a credentials file (`export NAME=value` or `NAME=value`, optionally quoted); {} when unreadable. */
export function readVmEnvFile(file) {
  if (!file) return {};
  let text; try { text = fs.readFileSync(file, 'utf8'); } catch { return {}; }
  const out = {};
  for (const raw of text.split('\n')) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(raw);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith("'") && v.endsWith("'")) || (v.startsWith('"') && v.endsWith('"'))) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}

/** The environment of one call: this process's, with the credentials file's values on top. */
export const vmEnv = (env = process.env) => ({ ...env, ...readVmEnvFile(env.UNPAINT_VM_ENV_FILE) });
const cliOf = env => {
  if (!env.UNPAINT_VM_CLI) throw new Error('UNPAINT_VM_ID needs UNPAINT_VM_CLI (`ssh`, or a command line that runs `vm exec` and `vm cp`)');
  return env.UNPAINT_VM_CLI;
};
/** Where the checkout is on the VM: UNPAINT_VM_REPO, /root/unpainting when unset. */
export const vmRepo = (env = process.env) => (env.UNPAINT_VM_REPO || '/root/unpainting').replace(/\/+$/, '');

const sq = s => `'${String(s).replace(/'/g, `'\\''`)}'`;
// no password prompt can hang a run; a dead connection is noticed within the minute
const SSH_OPTIONS = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3'];
/**
 * The program of one VM call: {cmd, args, timeout?}. With UNPAINT_VM_CLI=ssh, `vm exec` is ssh (bash runs the line,
 * whatever the login shell; the call's own time limit is kept here, since ssh has none) and `vm cp` is scp.
 */
export function vmCommand(args, env = process.env) {
  const cli = cliOf(env);
  if (cli !== 'ssh') return { cmd: cli, args };
  const options = [...(env.UNPAINT_VM_SSH_CONFIG ? ['-F', env.UNPAINT_VM_SSH_CONFIG] : []), ...SSH_OPTIONS];
  const [, verb] = args, value = name => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1]; };
  if (args[0] === 'vm' && verb === 'cp' && args.length === 4) return { cmd: 'scp', args: ['-q', ...options, args[2], args[3]] };
  const id = value('--vm-id'), line = value('--command'), seconds = Number(value('--timeout-seconds'));
  if (args[0] !== 'vm' || verb !== 'exec' || !id || line === undefined || !(seconds > 0)) throw new Error(`vm-call: the SSH backend takes 'vm exec --vm-id ID --timeout-seconds N --command LINE' and 'vm cp SRC DST', not '${args.slice(0, 2).join(' ')} ...'`);
  // a Mac's shell without a login does not find Homebrew's node
  return { cmd: 'ssh', args: [...options, id, `bash -c ${sq(`PATH=$PATH:/opt/homebrew/bin; ${line}`)}`], timeout: (seconds + 30) * 1000 };
}
const authWaitMs = env => Math.max(0, Number(env.UNPAINT_VM_AUTH_WAIT_MINUTES ?? 240)) * 60000;
const AUTH_EVERY_MS = 60000;
const vmWaitMs = env => Math.max(0, Number(env.UNPAINT_VM_WAIT_MINUTES ?? 30)) * 60000;
const VM_EVERY_MS = 30000;
const vmNote = say => say('vm: the VM is not running for the moment; asking again every 30 s');
const backoff = i => Math.min(60000, 5000 * 2 ** (i - 1));
const note = (env, say) => say(`vm: the session credential has lapsed; waiting for fresh credentials${env.UNPAINT_VM_ENV_FILE ? ` in UNPAINT_VM_ENV_FILE` : ' (set UNPAINT_VM_ENV_FILE to hand them over: harness/README.md)'}, asking again every minute`);

/**
 * One call of the VM command line, its stdout. `idempotent`: other failures are asked again (`tries` in all). An expired credential is
 * always waited out (the call was refused before it ran, so asking again never repeats its effect).
 * `run(args, env)` and `sleep(ms)` are for tests.
 */
export async function vmCall(args, { opts = {}, tries = 6, idempotent = true, env = process.env, say = m => console.error(m),
  run = (a, e) => { const c = vmCommand(a, e); return execFileAsync(c.cmd, c.args, { maxBuffer: 64 * 1024 * 1024, ...opts, ...(c.timeout ? { timeout: c.timeout } : {}), env: e }).then(r => r.stdout); },
  sleep = ms => new Promise(r => setTimeout(r, ms)), now = Date.now } = {}) {
  let failures = 0, authSince = null, vmSince = null;
  for (;;) {
    try { return await run(args, vmEnv(env)); } catch (e) {
      if (authExpired(e)) {
        if (authSince === null) { authSince = now(); note(env, say); }
        if (now() - authSince >= authWaitMs(env)) throw e;
        await sleep(AUTH_EVERY_MS); continue;
      }
      if (vmNotRunning(e) || (idempotent && linkDropped(e))) {
        if (vmSince === null) { vmSince = now(); vmNote(say); }
        if (now() - vmSince >= vmWaitMs(env)) throw e;
        await sleep(VM_EVERY_MS); continue;
      }
      failures++;
      if (!idempotent || failures >= tries) throw e;
      await sleep(backoff(failures));
    }
  }
}

/** The same, synchronous (the rebench's VM check before any cell starts). Returns stdout; throws as vmCall does. */
export function vmCallSync(args, { tries = 3, env = process.env, say = m => console.error(m),
  run = (a, e) => { const c = vmCommand(a, e), cli = c.cmd, r = spawnSync(c.cmd, c.args, { encoding: 'utf8', env: e, maxBuffer: 64 * 1024 * 1024, ...(c.timeout ? { timeout: c.timeout } : {}) }); if (r.status === 0) return r.stdout; const err = new Error(`${cli} ${a.slice(0, 2).join(' ')} failed (exit ${r.status}): ${(r.stderr || '').trim().split('\n')[0]}`); err.stderr = r.stderr; throw err; },
  sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms), now = Date.now } = {}) {
  let failures = 0, authSince = null, vmSince = null;
  for (;;) {
    try { return run(args, vmEnv(env)); } catch (e) {
      if (authExpired(e)) {
        if (authSince === null) { authSince = now(); note(env, say); }
        if (now() - authSince >= authWaitMs(env)) throw e;
        sleep(AUTH_EVERY_MS); continue;
      }
      if (vmNotRunning(e)) {
        if (vmSince === null) { vmSince = now(); vmNote(say); }
        if (now() - vmSince >= vmWaitMs(env)) throw e;
        sleep(VM_EVERY_MS); continue;
      }
      if (++failures >= tries) throw e;
      sleep(backoff(failures));
    }
  }
}
