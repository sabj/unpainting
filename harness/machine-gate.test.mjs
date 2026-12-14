import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { machinePlace, machineGate, tryLock, tickets, gateFolder, TICKET_STALE_MS } from './machine-gate.mjs';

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
