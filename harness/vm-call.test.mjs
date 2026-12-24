import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { authExpired, vmNotRunning, readVmEnvFile, vmEnv, vmCall, vmCallSync, vmCommand, vmRepo } from './vm-call.mjs';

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

test('UNPAINT_VM_CLI: a command line takes the call as it is; none set is refused', () => {
  const args = ['vm', 'exec', '--vm-id', 'v1', '--timeout-seconds', '30', '--command', 'ls'];
  assert.deepEqual(vmCommand(args, { UNPAINT_VM_CLI: 'mycloud' }), { cmd: 'mycloud', args });
  assert.throws(() => vmCommand(args, {}), /UNPAINT_VM_ID needs UNPAINT_VM_CLI/);
});

test('UNPAINT_VM_CLI=ssh: exec is ssh with bash running the quoted line under the call\'s time limit, cp is scp', () => {
  const env = { UNPAINT_VM_CLI: 'ssh' };
  const exec = vmCommand(['vm', 'exec', '--vm-id', 'root@pod', '--timeout-seconds', '30', '--command', `echo "it's $(date)"`], env);
  assert.equal(exec.cmd, 'ssh'); assert.equal(exec.timeout, 60000);
  assert.deepEqual(exec.args.slice(-2), ['root@pod', `bash -c 'PATH=$PATH:/opt/homebrew/bin; echo "it'\\''s $(date)"'`]);
  assert.ok(exec.args.includes('BatchMode=yes'), 'no password prompt can hang a run');
  const cp = vmCommand(['vm', 'cp', '/tmp/a.json', 'root@pod:/tmp/job/a.json'], env);
  assert.equal(cp.cmd, 'scp'); assert.deepEqual(cp.args.slice(-2), ['/tmp/a.json', 'root@pod:/tmp/job/a.json']); assert.equal(cp.timeout, undefined);
  const own = { UNPAINT_VM_CLI: 'ssh', UNPAINT_VM_SSH_CONFIG: '/tmp/pods.conf' };
  assert.deepEqual(vmCommand(['vm', 'cp', 'a', 'pod:b'], own).args.slice(0, 3), ['-q', '-F', '/tmp/pods.conf'], 'a configuration file of its own, for scp');
  assert.deepEqual(vmCommand(['vm', 'exec', '--vm-id', 'pod', '--timeout-seconds', '5', '--command', 'ls'], own).args.slice(0, 2), ['-F', '/tmp/pods.conf'], 'and for ssh');
  assert.throws(() => vmCommand(['vm', 'delete', '--vm-id', 'x'], env), /SSH backend takes/);
  assert.throws(() => vmCommand(['vm', 'exec', '--vm-id', 'x', '--command', 'ls'], env), /SSH backend takes/, 'a call with no time limit is refused');
});

test('UNPAINT_VM_CLI=ssh, end to end with stand-in ssh and scp: the line runs in bash, files copy both ways', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-ssh-')), bin = path.join(dir, 'bin'), vm = path.join(dir, 'vm');
  fs.mkdirSync(bin); fs.mkdirSync(vm);
  // ssh: drop the options and the destination, run what is left as a remote shell would; scp: strip "ID:" and copy
  fs.writeFileSync(path.join(bin, 'ssh'), '#!/bin/sh\nwhile [ "$1" = -o ] || [ "$1" = -F ]; do shift 2; done\nshift\nexec /bin/sh -c "$*"\n', { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'scp'), '#!/bin/sh\n[ "$1" = -q ] && shift\nwhile [ "$1" = -o ] || [ "$1" = -F ]; do shift 2; done\nexec /bin/cp "${1#pod:}" "${2#pod:}"\n', { mode: 0o755 });
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, UNPAINT_VM_CLI: 'ssh' };
  const out = await vmCall(['vm', 'exec', '--vm-id', 'pod', '--timeout-seconds', '20', '--command', `cd ${vm} && echo "N=$(( 6 * 7 ))" && echo 'a b' > f.txt`], { env });
  assert.equal(out, 'N=42\n');
  await vmCall(['vm', 'cp', `pod:${vm}/f.txt`, path.join(dir, 'back.txt')], { env });
  assert.equal(fs.readFileSync(path.join(dir, 'back.txt'), 'utf8'), 'a b\n');
  fs.writeFileSync(path.join(dir, 'up.txt'), 'up');
  await vmCall(['vm', 'cp', path.join(dir, 'up.txt'), `pod:${vm}/up.txt`], { env });
  assert.equal(vmCallSync(['vm', 'exec', '--vm-id', 'pod', '--timeout-seconds', '20', '--command', `cat ${vm}/up.txt`], { env }), 'up');
  await assert.rejects(vmCall(['vm', 'exec', '--vm-id', 'pod', '--timeout-seconds', '20', '--command', 'exit 3'], { env, tries: 1 }), 'a failing line fails the call');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a link that drops during a call is waited out when the call is safe to repeat, and never repeats one that is not', async () => {
  const drop = () => Object.assign(new Error('Command failed: ssh'), { stderr: 'client_loop: send disconnect: Broken pipe' });
  let calls = 0; const run = async () => { if (++calls <= 9) throw drop(); return 'ok'; }, quiet = { say: () => {}, sleep: async () => {} };
  assert.equal(await vmCall(['vm', 'exec'], { tries: 2, run, ...quiet }), 'ok'); assert.equal(calls, 10);
  calls = 0; await assert.rejects(vmCall(['vm', 'exec'], { idempotent: false, run, ...quiet })); assert.equal(calls, 1);
});

test('SSH that cannot connect is a VM to wait out; a refused key is an ordinary failure', () => {
  const err = stderr => Object.assign(new Error('Command failed: ssh'), { stderr });
  assert.ok(vmNotRunning(err('ssh: connect to host 203.0.113.7 port 22022: Connection refused')));
  assert.ok(vmNotRunning(err('ssh: connect to host pod.example port 22: Operation timed out')));
  assert.ok(vmNotRunning(err('ssh: connect to host 203.0.113.7 port 22: Host is down')));
  assert.ok(vmNotRunning(err('Connection timed out during banner exchange')));
  assert.ok(!vmNotRunning(err('root@pod: Permission denied (publickey).')));
  assert.ok(!authExpired(err('root@pod: Permission denied (publickey).')));
});

test('the checkout on the VM: UNPAINT_VM_REPO, /root/unpainting when unset', () => {
  assert.equal(vmRepo({}), '/root/unpainting');
  assert.equal(vmRepo({ UNPAINT_VM_REPO: '/workspace/unpainting/' }), '/workspace/unpainting');
});
