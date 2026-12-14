import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { authExpired, vmNotRunning, readVmEnvFile, vmEnv, vmCall, vmCallSync } from './vm-call.mjs';

const refused = () => Object.assign(new Error('Command failed: cli vm exec'), { stderr: 'Error: Session renewal refused; start a new Tool call' });

test('the lapsed session credential is told apart from other failures', () => {
  assert.ok(authExpired(refused()));
  assert.ok(authExpired(new Error('Session renewal refused; start a new Tool call')));
  assert.ok(!authExpired(Object.assign(new Error('Command failed'), { stderr: 'ECONNRESET' })));
});

test('the credentials file: export and quotes allowed, comments left out, re-read for each call; unreadable is empty', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-env-')), f = path.join(dir, 'env');
  fs.writeFileSync(f, "export VM_SESSION_PROOF='a.b.c'\nVM_SESSION_TOKEN=\"t1\"\n# VM_X=no\nnot a setting\n");
  assert.deepEqual(readVmEnvFile(f), { VM_SESSION_PROOF: 'a.b.c', VM_SESSION_TOKEN: 't1' });
  const env = vmEnv({ PATH: '/bin', VM_SESSION_TOKEN: 'old', UNPAINT_VM_ENV_FILE: f });
  assert.equal(env.VM_SESSION_TOKEN, 't1'); assert.equal(env.PATH, '/bin');
  fs.writeFileSync(f, 'export VM_SESSION_TOKEN=t2\n');
  assert.equal(vmEnv({ UNPAINT_VM_ENV_FILE: f }).VM_SESSION_TOKEN, 't2');
  assert.deepEqual(readVmEnvFile(path.join(dir, 'missing')), {});
  assert.deepEqual(readVmEnvFile(undefined), {});
  fs.rmSync(dir, { recursive: true, force: true });
});

test('an expired credential is waited out (even for a call that is not idempotent) and fresh credentials are used', async () => {
  let t = 0, calls = 0; const seen = [], said = [];
  const run = async (args, env) => { calls++; seen.push(env.VM_SESSION_TOKEN); if (calls < 4) throw refused(); return 'ok'; };
  const env = { VM_SESSION_TOKEN: 'tok-stale-1' };
  const out = await vmCall(['vm', 'exec'], { idempotent: false, env, run, say: m => said.push(m), sleep: async ms => { t += ms; if (calls === 3) env.VM_SESSION_TOKEN = 'tok-fresh-2'; }, now: () => t });
  assert.equal(out, 'ok'); assert.equal(calls, 4); assert.equal(seen.at(-1), 'tok-fresh-2');
  assert.equal(said.length, 1, 'said once, not on every try'); assert.doesNotMatch(said[0], /tok-/, 'no credential is logged');
});

test('an expired credential that never comes back ends the call after UNPAINT_VM_AUTH_WAIT_MINUTES', async () => {
  let t = 0, calls = 0;
  await assert.rejects(vmCall(['vm', 'cp'], { env: { UNPAINT_VM_AUTH_WAIT_MINUTES: '5' }, run: async () => { calls++; throw refused(); }, say: () => {}, sleep: async ms => { t += ms; }, now: () => t }), /Command failed/);
  assert.equal(calls, 6);
});

test('other failures: an idempotent call is asked again up to its tries, a non-idempotent one is not', async () => {
  let calls = 0; const sleep = async () => {};
  const flaky = async () => { calls++; if (calls < 3) throw new Error('ETIMEDOUT'); return 'ok'; };
  assert.equal(await vmCall(['vm', 'exec'], { run: flaky, sleep }), 'ok'); assert.equal(calls, 3);
  calls = 0; await assert.rejects(vmCall(['vm', 'exec'], { idempotent: false, run: flaky, sleep }), /ETIMEDOUT/); assert.equal(calls, 1);
  calls = 0; await assert.rejects(vmCall(['vm', 'exec'], { tries: 2, run: async () => { calls++; throw new Error('down'); }, sleep }), /down/); assert.equal(calls, 2);
});

test('the synchronous call (the rebench VM check) waits out an expired credential the same way', () => {
  let t = 0, calls = 0;
  const out = vmCallSync(['vm', 'exec'], { run: () => { calls++; if (calls < 3) throw refused(); return 'tree'; }, say: () => {}, sleep: ms => { t += ms; }, now: () => t });
  assert.equal(out, 'tree'); assert.equal(calls, 3);
});

test('a VM briefly not running is waited out (past the tries, for any call) and gives up after UNPAINT_VM_WAIT_MINUTES', async () => {
  const down = () => Object.assign(new Error('Command failed: cli vm exec'), { stderr: 'failed_precondition: This VM is not running yet; wait until the VM is running.' });
  assert.ok(vmNotRunning(down())); assert.ok(!vmNotRunning(new Error('ETIMEDOUT')));
  let calls = 0, t = 0;
  const run = async () => { if (++calls <= 10) throw down(); return 'ok'; };
  assert.equal(await vmCall(['vm', 'exec'], { tries: 2, idempotent: false, run, say: () => {}, sleep: async ms => { t += ms; }, now: () => t }), 'ok');
  assert.equal(calls, 11);
  calls = 0; t = 0;
  await assert.rejects(vmCall(['vm', 'exec'], { env: { UNPAINT_VM_WAIT_MINUTES: '2' }, run: async () => { calls++; throw down(); }, say: () => {}, sleep: async ms => { t += ms; }, now: () => t }), /Command failed/);
  assert.equal(calls, 5);
  calls = 0; t = 0;
  assert.equal(vmCallSync(['vm', 'exec'], { tries: 1, run: () => { if (++calls <= 3) throw down(); return 'ok'; }, say: () => {}, sleep: ms => { t += ms; }, now: () => t }), 'ok');
});
