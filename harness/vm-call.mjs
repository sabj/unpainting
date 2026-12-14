// Calls to the VM command line (UNPAINT_VM_CLI: `<cli> vm exec --vm-id ID --command ...`, `<cli> vm cp SRC DST`) for
// remote painting and the rebench's VM check, made to outlive a credential that lapses during a long run.
//   - a failure of an idempotent call (a status poll, a copy) is asked again with backoff;
//   - a lapsed session credential is waited out, not thrown: the call is asked again every minute for up to
//     UNPAINT_VM_AUTH_WAIT_MINUTES (default 240), so a run survives until fresh credentials arrive. In 0.6 that error
//     ended the painting and crashed cli.mjs while the VM went on painting;
//   - fresh credentials arrive through UNPAINT_VM_ENV_FILE (optional): a file of `export NAME=value` lines, re-read
//     before every call, whose values replace the inherited ones for the command-line child only. No value is ever
//     logged. harness/README.md says how a long run keeps that file fresh;
//   - a VM that has briefly left its running state is waited out too, every 30 s for up to UNPAINT_VM_WAIT_MINUTES
//     (default 30): the call was refused before it ran, so asking again never repeats its effect. Six quick tries
//     ended a painting that was still running.
// A lapsed credential and a VM that is not running are known by the command line's message. The messages recognised
// are the Lor CLI's (AUTH_EXPIRED, VM_NOT_RUNNING below); another command line's are ordinary failures until added.
import fs from 'node:fs';
import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const AUTH_EXPIRED = /session renewal refused|start a new tool call/i, VM_NOT_RUNNING = /this vm is not running yet/i;

/** True when a failure is the lapsed session credential (asking again with the same credential cannot help). */
export function authExpired(err) {
  const text = [err?.message, err?.stderr, err?.stdout].filter(Boolean).map(String).join('\n');
  return AUTH_EXPIRED.test(text);
}

/** True when a call was refused because the VM is not running for the moment. */
export function vmNotRunning(err) {
  const text = [err?.message, err?.stderr, err?.stdout].filter(Boolean).map(String).join('\n');
  return VM_NOT_RUNNING.test(text);
}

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
  if (!env.UNPAINT_VM_CLI) throw new Error('UNPAINT_VM_ID needs UNPAINT_VM_CLI (the command that runs `vm exec` and `vm cp`)');
  return env.UNPAINT_VM_CLI;
};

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
  run = (a, e) => execFileAsync(cliOf(e), a, { maxBuffer: 64 * 1024 * 1024, ...opts, env: e }).then(r => r.stdout),
  sleep = ms => new Promise(r => setTimeout(r, ms)), now = Date.now } = {}) {
  let failures = 0, authSince = null, vmSince = null;
  for (;;) {
    try { return await run(args, vmEnv(env)); } catch (e) {
      if (authExpired(e)) {
        if (authSince === null) { authSince = now(); note(env, say); }
        if (now() - authSince >= authWaitMs(env)) throw e;
        await sleep(AUTH_EVERY_MS); continue;
      }
      if (vmNotRunning(e)) {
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
  run = (a, e) => { const cli = cliOf(e), r = spawnSync(cli, a, { encoding: 'utf8', env: e, maxBuffer: 64 * 1024 * 1024 }); if (r.status === 0) return r.stdout; const err = new Error(`${cli} ${a.slice(0, 2).join(' ')} failed (exit ${r.status}): ${(r.stderr || '').trim().split('\n')[0]}`); err.stderr = r.stderr; throw err; },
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
