import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { machinePlace, machineGate, tryLock, tickets, gateFolder, TICKET_STALE_MS } from './machine-gate.mjs';
import { pool } from './queue.mjs';

const folder = t => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'unpaint-gate-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const nap = ms => new Promise(r => setTimeout(r, ms));

test('a GPU place is waited for while others hold them all, and the cap may change meanwhile', async t => {
  const dir = folder(t), counts = [4, 4, 3], slept = [], waits = [], ticks = [];
  const got = await machinePlace({ dir, most: 4, running: () => counts.shift(), sleep: async ms => { slept.push(ms); }, everyMs: 5, onWait: c => waits.push(c), tick: w => ticks.push(w) });
  assert.equal(got.running, 3); assert.deepEqual(slept, [5, 5]); assert.deepEqual(waits, [4]);
  assert.deepEqual(ticks, Array(2).fill('4 GPU paintings are running')); got.release();
  let cap = 1; const later = await machinePlace({ dir, most: () => cap, running: () => 1, sleep: async () => { cap = 2; } });
  assert.equal(later.running, 1); later.release();
});

test('the gate is held from the count until release, and release may be called twice', async t => {
  const dir = folder(t), got = await machinePlace({ dir, most: 1, running: () => 0 });
  assert.equal(tryLock(dir), null);
  got.release(); got.release();
  const unlock = await machineGate({ dir }); assert.equal(tryLock(dir), null); unlock();
  assert.deepEqual(tickets(dir), []);
});

test('a throw in the count or the wait gives back the gate and the ticket', async t => {
  const dir = folder(t);
  await assert.rejects(machinePlace({ dir, most: 1, running: () => { throw new Error('ps failed'); } }), /ps failed/);
  await assert.rejects(machinePlace({ dir, most: 1, running: () => 1, tick: () => { throw new Error('waited too long'); } }), /waited too long/);
  assert.deepEqual(tickets(dir), []); tryLock(dir)();
});

test('the longest-waiting command with room goes first; a lower cap or a dead ticket holds nobody back', async t => {
  const dir = folder(t), put = (at, most, age = 0) => { const f = path.join(dir, `${String(at).padStart(15, '0')}-aa.json`); fs.writeFileSync(f, JSON.stringify({ most })); if (age) { const d = new Date(Date.now() - age); fs.utimesSync(f, d, d); } return f; };
  const older = put(1, 4), why = [];
  const got = await machinePlace({ dir, most: 4, running: () => 2, tick: w => why.push(w), sleep: async () => { fs.rmSync(older); } });
  assert.deepEqual(why, ['a command that has waited longer goes first']); got.release();
  put(1, 2);   // waits for fewer than 2: no room for it at 2
  (await machinePlace({ dir, most: 4, running: () => 2, sleep: () => { throw new Error('no wait'); } })).release();
  put(1, 4, TICKET_STALE_MS + 1000);
  (await machinePlace({ dir, most: 4, running: () => 2, sleep: () => { throw new Error('no wait'); } })).release();
  assert.deepEqual(tickets(dir), []);
});

test('the folder is the same from every shell of a user, unless named', () => {
  assert.equal(gateFolder({ UNPAINT_GPU_GATE_DIR: '/x' }), '/x'); assert.equal(gateFolder({ XDG_CACHE_HOME: '/c' }), '/c/unpainting/gpu-gate');
  assert.equal(gateFolder({ TMPDIR: '/a' }), gateFolder({ TMPDIR: '/b' }));
});

// Each command of the real case: wait for a place, start a "painting" (a file that exists while it runs), end it.
const WORKER = `
import fs from 'node:fs'; import path from 'node:path';
const { machinePlace } = await import(process.argv[1]); const [, , dir, live, log, id] = process.argv;
const nap = ms => new Promise(r => setTimeout(r, ms)), running = () => fs.readdirSync(live).length;
const { release } = await machinePlace({ dir, most: 3, running, everyMs: 20 });
fs.writeFileSync(path.join(live, id), ''); fs.appendFileSync(log, running() + '\\n'); release();
await nap(40); fs.rmSync(path.join(live, id));`;

test('twelve commands waiting together never run more than the cap', { timeout: 60000 }, async t => {
  const root = folder(t), dir = path.join(root, 'gate'), live = path.join(root, 'live'), log = path.join(root, 'log'); fs.mkdirSync(live);
  const module = fileURLToPath(new URL('./machine-gate.mjs', import.meta.url));
  const exits = await Promise.all(Array.from({ length: 12 }, (_, i) => new Promise(res => {
    spawn(process.execPath, ['--input-type=module', '-e', WORKER, module, dir, live, log, String(i)], { stdio: ['ignore', 'ignore', 'inherit'] }).on('close', res);
  })));
  assert.deepEqual(exits, Array(12).fill(0));
  const counts = fs.readFileSync(log, 'utf8').trim().split('\n').map(Number);
  assert.equal(counts.length, 12); assert.ok(Math.max(...counts) <= 3, `at once: ${counts}`);
});

test('a command killed while it holds the gate frees it', { timeout: 30000 }, async t => {
  const dir = folder(t), module = fileURLToPath(new URL('./machine-gate.mjs', import.meta.url));
  const child = spawn(process.execPath, ['--input-type=module', '-e', `const { tryLock } = await import(process.argv[1]); globalThis.held = tryLock(process.argv[2]); console.log('held'); setInterval(() => {}, 1000);`, module, dir], { stdio: ['ignore', 'pipe', 'inherit'] });
  const ended = new Promise(r => child.on('close', r));
  await new Promise(r => child.stdout.once('data', r)); assert.equal(tryLock(dir), null);
  child.kill('SIGKILL'); await ended; await nap(20);
  const unlock = tryLock(dir); assert.ok(unlock); unlock();
});

test('finals are not blocked by previews, shorter previews go first, and starvation bound overrides both', async t => {
  const dir = folder(t);
  let seq = 0;
  const writeTicket = (at, data) => {
    const f = path.join(dir, `${String(at).padStart(15, '0')}-${String(++seq).padStart(2, '0')}aa.json`);
    fs.writeFileSync(f, JSON.stringify({ asked: at, ...data }));
    return f;
  };

  // 1. A newer final starts ahead of an older waiting preview
  const base = Date.now();
  const oldPreview = writeTicket(base - 100_000, { most: 4, kind: 'preview', est: 60 });
  const gotFinal = await machinePlace({ dir, most: 4, running: () => 2, kind: 'final', now: () => base, sleep: () => { throw new Error('final should not wait'); } });
  gotFinal.release();
  fs.rmSync(oldPreview);

  // 2. A shorter preview goes ahead of a longer preview
  const longPreview = writeTicket(base - 50_000, { most: 4, kind: 'preview', est: 400 });
  const gotShort = await machinePlace({ dir, most: 4, running: () => 2, kind: 'preview', est: 80, now: () => base, sleep: () => { throw new Error('short preview should not wait'); } });
  gotShort.release();
  fs.rmSync(longPreview);

  // 3. A preview yields to a waiting final until the final starts
  const waitingFinal = writeTicket(base - 10_000, { most: 4, kind: 'final' });
  const reasons = [];
  const afterFinal = await machinePlace({
    dir, most: 4, running: () => 2, kind: 'preview', est: 50, now: () => base,
    tick: w => reasons.push(w),
    sleep: async () => { fs.rmSync(waitingFinal); },
  });
  assert.deepEqual(reasons, ['a final painting goes first']);
  afterFinal.release();

  // 4. Hard starvation bound: a preview waiting >= starvationLimitMs beats both a live fresh final and tiny preview
  const freshFinal = writeTicket(base - 5_000, { most: 4, kind: 'final' });
  const tinyPreview = writeTicket(base - 5_000, { most: 4, kind: 'preview', est: 10 });
  let step = 0;
  // asked at `base - 100_000`, evaluated at `base` (waited 100s >= 60s limit; other tickets have fresh mtime `base`)
  const starvedNow = () => (step++ === 0 ? base - 100_000 : base);
  const gotStarved = await machinePlace({
    dir, most: 4, running: () => 2, kind: 'preview', est: 900,
    now: starvedNow, starvationLimitMs: 60_000,
    sleep: () => { throw new Error('starved preview should beat fresh final and tiny preview'); },
  });
  gotStarved.release();
  assert.equal(tickets(dir, base).length, 2);
  fs.rmSync(freshFinal); fs.rmSync(tinyPreview);
});

test('a command killed while waiting has its ticket dropped immediately without waiting for TICKET_STALE_MS', { timeout: 30000 }, async t => {
  const dir = folder(t);
  const child = spawn(process.execPath, ['-e', 'console.log(process.pid); setInterval(() => {}, 1000);'], { stdio: ['ignore', 'pipe', 'inherit'] });
  const pid = Number((await new Promise(r => child.stdout.once('data', r))).toString().trim());
  const deadTicket = path.join(dir, `${String(1).padStart(15, '0')}-dead00.json`);
  fs.writeFileSync(deadTicket, JSON.stringify({ pid, most: 4, kind: 'final', asked: 1 }));
  // While child is alive, its older final ticket is kept
  assert.equal(tickets(dir).length, 1);
  // Kill child; immediately its ticket is purged and a waiting preview starts without waiting 60s
  const ended = new Promise(r => child.on('close', r));
  child.kill('SIGKILL'); await ended;
  const got = await machinePlace({ dir, most: 4, running: () => 2, kind: 'preview', est: 300, sleep: () => { throw new Error('dead ticket should be purged immediately'); } });
  got.release();
  assert.deepEqual(tickets(dir), []);
});

test('a running painter crash frees its machine-gate slot for the next waiting job', { timeout: 30000 }, async t => {
  const root = folder(t), dir = path.join(root, 'gate'), live = path.join(root, 'live');
  fs.mkdirSync(live);
  // Start a dummy "painter" process that takes the single slot, then SIGKILL it while a preview waits
  const painter = spawn(process.execPath, ['-e', 'console.log("up"); setInterval(() => {}, 1000);'], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise(r => painter.stdout.once('data', r));
  let painterAlive = true;
  painter.on('close', () => { painterAlive = false; });
  setTimeout(() => painter.kill('SIGKILL'), 80);
  const waits = [];
  const got = await machinePlace({
    dir, most: 1, running: () => (painterAlive ? 1 : 0),
    kind: 'preview', est: 120, everyMs: 25, onWait: n => waits.push(n),
  });
  assert.equal(got.running, 0);
  assert.deepEqual(waits, [1]);
  got.release();
});

test('one command with five sessions uses all four machine-gate places without exceeding the cap or blocking finals', { timeout: 30000 }, async t => {
  const dir = folder(t);
  const lookSlot = pool(16);
  let active = 0, peak = 0;
  const startedOrder = [];
  const runJob = (id, { kind, est, holdMs }) => lookSlot(async () => {
    let release;
    ({ release } = await machinePlace({ dir, most: 4, running: () => active, kind, est, everyMs: 15 }));
    try {
      active++;
      peak = Math.max(peak, active);
      startedOrder.push(id);
    } finally { release(); }
    await nap(holdMs);
    active--;
  });

  // Launch 5 previews from one command simultaneously (the old LOOK_JOBS=2 cap would hold peak at 2)
  const jobs = [
    runJob('p0', { kind: 'preview', est: 300, holdMs: 120 }),
    runJob('p1', { kind: 'preview', est: 300, holdMs: 120 }),
    runJob('p2', { kind: 'preview', est: 300, holdMs: 120 }),
    runJob('p3', { kind: 'preview', est: 300, holdMs: 120 }),
    runJob('p4-long', { kind: 'preview', est: 500, holdMs: 40 }),
  ];
  // While all 4 slots are busy and p4-long is waiting, submit a short preview and a final
  await nap(45);
  jobs.push(runJob('p5-short', { kind: 'preview', est: 60, holdMs: 40 }));
  jobs.push(runJob('final', { kind: 'final', est: null, holdMs: 40 }));
  await Promise.all(jobs);

  assert.equal(peak, 4, `expected single command to use all 4 machine-gate places, saw peak=${peak}`);
  assert.equal(active, 0);
  const afterInitial4 = startedOrder.slice(4);
  assert.equal(afterInitial4[0], 'final', `final must not be blocked by waiting previews: ${afterInitial4}`);
  assert.equal(afterInitial4[1], 'p5-short', `short preview must run ahead of long preview: ${afterInitial4}`);
});
