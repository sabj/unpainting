import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { COPY_BACK_SKIP, copyBackSizeCommand, parseCopyBackSizes, copyBackSeconds, copyBackCommand } from './vm-dispatch.mjs';

test('the copy-back leaves the bulky delivery logs on the VM, keeps everything else, and says what it left', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'copyback-')), out = path.join(dir, 'out'), tar = path.join(dir, 'out.tar.gz');
  fs.mkdirSync(path.join(out, 'stages'), { recursive: true }); fs.mkdirSync(path.join(out, 'native-operations'));
  fs.writeFileSync(path.join(out, 'painting.png'), 'p'.repeat(1000));
  fs.writeFileSync(path.join(out, 'run-card.json'), '{}');
  fs.writeFileSync(path.join(out, 'stages', 'stage-100.jpg'), 's'.repeat(10));
  fs.writeFileSync(path.join(out, 'passage-delivery.jsonl'), 'x'.repeat(5000));
  fs.writeFileSync(path.join(out, 'passage-delivery.jsonl.zst'), 'z'.repeat(4000));
  fs.writeFileSync(path.join(out, 'wash-delivery.jsonl'), 'y'.repeat(300));
  const sizes = parseCopyBackSizes(execFileSync('sh', ['-c', copyBackSizeCommand(out)], { encoding: 'utf8' }));
  assert.equal(sizes.kept, 1012);
  assert.deepEqual(sizes.left.sort((a, b) => b.bytes - a.bytes), [{ file: 'passage-delivery.jsonl', bytes: 5000 }, { file: 'passage-delivery.jsonl.zst', bytes: 4000 }, { file: 'wash-delivery.jsonl', bytes: 300 }]);
  execFileSync('sh', ['-c', copyBackCommand(out, tar)]);
  const listed = execFileSync('tar', ['-tzf', tar], { encoding: 'utf8' }).split('\n').map(f => f.replace(/^\.\//, '').replace(/\/$/, '')).filter(f => f && f !== '.');
  for (const f of ['painting.png', 'run-card.json', 'stages/stage-100.jpg', 'native-operations']) assert.ok(listed.includes(f), `${f} copied back`);
  for (const f of COPY_BACK_SKIP) assert.ok(!listed.some(l => path.basename(l) === f), `${f} left on the VM`);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the pack time limit grows with the size: 120 s for a small output, more for gigabytes, at most an hour', () => {
  assert.equal(copyBackSeconds(0), 120);
  assert.equal(copyBackSeconds(2 * 2 ** 30), 240);
  assert.ok(copyBackSeconds(0.6 * 2 ** 30) > 120);
  assert.equal(copyBackSeconds(500 * 2 ** 30), 3600);
});

test('both drawing stems are sent to the VM: the opening (--drawingfile) and the closing one an author wrote (--drawinglast)', async () => {
  const { rewriteAndCollect } = await import('./vm-dispatch.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stems-'));
  for (const f of ['opening-lines.json', 'opening-vectors.json', 'closing-lines.json', 'closing-vectors.json']) fs.writeFileSync(path.join(dir, f), '{}');
  const uploads = [];
  const { remoteArgs } = rewriteAndCollect(['--drawingfile', path.join(dir, 'opening'), '--drawinglast', path.join(dir, 'closing'), '--out', path.join(dir, 'out')], '/nowhere/data', '/tmp/job/in', '/tmp/job/pause', uploads);
  const sent = uploads.map(([from]) => path.basename(from)).sort();
  assert.deepEqual(sent, ['closing-lines.json', 'closing-vectors.json', 'opening-lines.json', 'opening-vectors.json']);
  const last = remoteArgs[remoteArgs.indexOf('--drawinglast') + 1];
  assert.ok(last.startsWith('/tmp/job/in/drawing-'), `the closing stem points at the uploaded copy: ${last}`);
  assert.ok(uploads.some(([, to]) => to === `${last}-vectors.json`));
  fs.rmSync(dir, { recursive: true, force: true });
});

// A stand-in VM: a command line of its own whose "machine" is a folder here, with a checkout of the same src/ and a
// painter that writes a painting. While the file `down` is there the VM cannot be reached.
function standInVm(seconds = 0.5) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'standin-vm-')), repo = path.join(dir, 'vm', 'repo'), here = path.join(dir, 'here'), jobs = path.join(dir, 'vm', 'jobs');
  fs.mkdirSync(path.join(repo, 'src', 'painter'), { recursive: true }); fs.mkdirSync(path.join(repo, 'data')); fs.mkdirSync(jobs);
  fs.writeFileSync(path.join(repo, 'src', 'painter', 'paint-plate.mjs'), `import fs from 'node:fs'; import path from 'node:path';
const a = process.argv.slice(2), v = k => a[a.indexOf(k) + 1], out = v('--out'); fs.appendFileSync(${JSON.stringify(path.join(dir, 'started'))}, process.pid + '\\n'); console.log('painting');
setTimeout(() => { fs.mkdirSync(out, { recursive: true }); fs.writeFileSync(path.join(out, 'painting.png'), fs.readFileSync(v('--image'), 'utf8') + ' painted'); fs.writeFileSync(path.join(out, 'backend.json'), '{"adapter":"stand-in"}'); console.log('done'); }, ${seconds * 1000});`);
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: repo });
  git('init', '-q'); git('add', 'src'); git('commit', '-q', '-m', 'x'); execFileSync('git', ['clone', '-q', repo, here]);
  fs.mkdirSync(path.join(here, 'data')); fs.writeFileSync(path.join(here, 'data', 'cat.txt'), 'cat');
  const cli = path.join(dir, 'vm-cli');
  fs.writeFileSync(cli, `#!/bin/sh
if [ -f ${dir}/down ]; then echo "ssh: connect to host vm port 22: Operation timed out" >&2; exit 255; fi
if [ "$2" = cp ]; then exec cp "\${3#vm:}" "\${4#vm:}"; fi
exec /bin/sh -c "$8"
`, { mode: 0o755 });
  const env = { UNPAINT_VM_CLI: cli, UNPAINT_VM_REPO: repo, UNPAINT_VM_JOBS: jobs, UNPAINT_VM_WAIT_MINUTES: '0' }, was = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]));
  Object.assign(process.env, env);
  const said = [], paint = async name => { const { runPainterOnVm } = await import('./vm-dispatch.mjs'); return runPainterOnVm({ args: ['src/painter/paint-plate.mjs', '--image', path.join(here, 'data', 'cat.txt'), '--out', path.join(here, name)], env: {} }, { cwd: here, logFile: path.join(here, `${name}.log`), onLine: l => said.push(l), pollMs: 100 }, 'vm'); };
  return { dir, here, jobs, said, paint, down: on => (on ? fs.writeFileSync(path.join(dir, 'down'), '') : fs.rmSync(path.join(dir, 'down'))), starts: () => { try { return fs.readFileSync(path.join(dir, 'started'), 'utf8').trim().split('\n'); } catch { return []; } },
    until: async f => { for (let i = 0; i < 200 && !f(); i++) await new Promise(r => setTimeout(r, 50)); assert.ok(f(), 'waited too long'); },
    end: () => { for (const [k, v] of Object.entries(was)) if (v === undefined) delete process.env[k]; else process.env[k] = v; fs.rmSync(dir, { recursive: true, force: true }); } };
}

test('a painting that finished on the VM while it could not be reached is copied back by the next try, not painted again', async () => {
  const vm = standInVm();
  try {
    const first = vm.paint('a'); await vm.until(() => vm.starts().length === 1); vm.down(true);
    await assert.rejects(first, e => e.machine === true, 'the machine\'s failure, which the harness tries again');
    await vm.until(() => fs.readdirSync(vm.jobs).some(j => fs.existsSync(path.join(vm.jobs, j, 'rc')))); vm.down(false);
    const got = await vm.paint('b');
    assert.equal(got.exit, 0); assert.equal(got.vm.found, 'done'); assert.equal(vm.starts().length, 1, 'painted once');
    assert.equal(fs.readFileSync(path.join(vm.here, 'b', 'painting.png'), 'utf8'), 'cat painted', 'a file of data/ the VM lacked was sent with the job');
    assert.deepEqual(fs.readdirSync(vm.jobs), [], 'the job folder is gone once it is copied');
    assert.equal((await vm.paint('c')).vm.found, undefined); assert.equal(vm.starts().length, 2, 'the same painting asked for later is painted anew');
  } finally { vm.end(); }
});

test('a painting still going on the VM is watched to its end; one whose painter is gone is started again', async () => {
  const vm = standInVm(3);
  try {
    const first = vm.paint('a'); await vm.until(() => vm.starts().length === 1); vm.down(true); await assert.rejects(first); vm.down(false);
    const second = vm.paint('b'); await vm.until(() => vm.said.some(l => /already being painted/.test(l)));
    const got = await second; assert.equal(got.vm.found, 'running'); assert.equal(vm.starts().length, 1);
    const third = vm.paint('c'); await vm.until(() => vm.starts().length === 2);
    const job = path.join(vm.jobs, fs.readdirSync(vm.jobs)[0]); process.kill(Number(fs.readFileSync(path.join(job, 'pid'), 'utf8')), 'SIGKILL');
    await vm.until(() => vm.starts().length === 3); assert.equal((await third).exit, 0); assert.ok(vm.said.some(l => /gone without an answer.*started again/.test(l)));
  } finally { vm.end(); }
});

test('a job is named for its painting: another script, setting or painter is another job; a live run keeps its own', async () => {
  const { jobKey, othersJob } = await import('./vm-dispatch.mjs'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jobkey-')), f = path.join(dir, 's.json');
  const key = (over = {}) => jobKey({ srcTree: 'a', args: ['--seed', '0'], uploads: [[f, 'in/0-s.json']], settings: ['plain', 'X_A=1'], ...over });
  fs.writeFileSync(f, '1'); const one = key(); assert.equal(key(), one); assert.match(one, /^[0-9a-f]{12}$/);
  for (const o of [{ srcTree: 'b' }, { args: ['--seed', '1'] }, { settings: ['plain', 'X_A=2'] }]) assert.notEqual(key(o), one);
  fs.writeFileSync(f, '2'); assert.notEqual(key(), one, 'the file itself counts');
  assert.equal(othersJob('77', '12', () => true), true); assert.equal(othersJob('77', '12', () => false), false); assert.equal(othersJob('12', '12', () => true), false); assert.equal(othersJob('', '12'), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('on a VM shared with other work a painting takes its turn: it waits for the one that runs there', async () => {
  const { inTurn } = await import('./vm-dispatch.mjs'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'turn-')), bin = path.join(dir, 'bin'), t0 = Date.now(); fs.mkdirSync(bin);
  // a stand-in ps: another painting is there the first time it is asked
  fs.writeFileSync(path.join(bin, 'ps'), `#!/bin/sh\n[ -f ${dir}/asked ] || { touch ${dir}/asked; echo "/usr/bin/node src/painter/paint-plate.mjs --out x"; }\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'sleep'), `#!/bin/sh\necho waited >> ${dir}/said\n`, { mode: 0o755 });
  execFileSync('sh', ['-c', inTurn(`echo painted >> ${dir}/said`, path.join(dir, 'lock'))], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
  assert.equal(fs.readFileSync(path.join(dir, 'said'), 'utf8'), 'waited\npainted\n'); assert.ok(Date.now() - t0 < 5000);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a painter killed on the VM ended by a signal, as on this Mac; a disk filled there and a VM that never comes back are the machine\'s too', async () => {
  const { endOf } = await import('./vm-dispatch.mjs'), { gpuFault } = await import('./run-status.mjs'), { lookFault } = await import('./look.mjs');
  assert.deepEqual([0, 1, 3].map(endOf), [0, 1, 3].map(exit => ({ exit, signal: null }))); assert.deepEqual([137, 134, 139].map(rc => endOf(rc).signal), ['SIGKILL', 'SIGABRT', 'SIGSEGV']);
  assert.ok(gpuFault(lookFault(endOf(137), {})), 'its look is painted again');
  const vm = standInVm(3);
  try {
    const one = vm.paint('a'); await vm.until(() => vm.starts().length === 1); process.kill(Number(vm.starts()[0]), 'SIGKILL');
    const got = await one; assert.equal(got.signal, 'SIGKILL'); assert.equal(got.exit, null);
    const two = vm.paint('b'); await vm.until(() => vm.starts().length === 2); vm.down(true);
    await assert.rejects(two, e => e.machine === true, 'a VM that is gone past the wait');
  } finally { vm.end(); }
});

test('a drawing prepared after the VM was synced is found in the command, and lands there whole or not at all', async () => {
  const { preparedDrawings, placeDrawing } = await import('./vm-dispatch.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drawings-')), here = path.join(dir, 'here'), there = path.join(dir, 'there');
  fs.mkdirSync(path.join(here, 'abc'), { recursive: true }); fs.mkdirSync(there); fs.writeFileSync(path.join(here, 'abc', 'drawing-lines.json'), '[1]');
  const args = ['--drawingfile', path.join(here, 'abc', 'drawing'), '--drawinglast', path.join(dir, 'author', 'closing'), '--image', path.join(here, 'abc', 'x.png')];
  assert.deepEqual(preparedDrawings(args, here), ['abc']);
  const place = tgz => execFileSync('sh', ['-c', placeDrawing(there, 'abc', tgz)], { stdio: 'pipe' });
  execFileSync('tar', ['-czf', path.join(there, 'a.tgz'), '-C', here, 'abc']); place('a.tgz');
  assert.equal(fs.readFileSync(path.join(there, 'abc', 'drawing-lines.json'), 'utf8'), '[1]');
  execFileSync('tar', ['-czf', path.join(there, 'b.tgz'), '-C', here, 'abc']); place('b.tgz'); // two paintings sent it at once
  assert.deepEqual(fs.readdirSync(there), ['abc']);
  fs.rmSync(path.join(there, 'abc'), { recursive: true }); fs.writeFileSync(path.join(there, 'c.tgz'), 'cut short');
  assert.throws(() => place('c.tgz'));
  assert.deepEqual(fs.readdirSync(there), []);
  fs.rmSync(dir, { recursive: true, force: true });
});
