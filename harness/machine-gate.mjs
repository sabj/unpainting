// One gate for the GPU places of the whole machine. Each command counts the running GPU paintings in `ps` and starts
// one when there is room; two commands that count in the same moment would both take the last place. So the count and
// the start happen under one lock that every command shares, and the longest-waiting command that has room goes first.
// The lock is an SQLite write lock: the system frees it when its process dies, so no stale lock is ever left behind.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const EVERY_MS = 15000;
/** A ticket not renewed for this long belongs to a command that died or was stopped: it holds nobody back. */
export const TICKET_STALE_MS = 4 * EVERY_MS;
const SQLITE_BUSY = 5;

/** Where the commands of this user meet: not the temp folder, which differs between shells. */
export const gateFolder = (env = process.env) => env.UNPAINT_GPU_GATE_DIR ?? path.join(env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'unpainting', 'gpu-gate');

/** Takes the lock of `dir`: a function that gives it back, or null while another holds it. Any other error is thrown. */
export function tryLock(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, 'gate.db'));
  try { db.exec('PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE'); } catch (e) { db.close(); if (e?.errcode === SQLITE_BUSY) return null; throw e; }
  let held = true;
  return () => { if (held) { held = false; db.close(); } };
}

const TICKET = /^(\d{15})-[0-9a-f]+\.json$/;
/** The live tickets of `dir`, longest-waiting first: [{name, most}]. */
export function tickets(dir, now = Date.now()) {
  const out = [];
  for (const name of fs.readdirSync(dir).filter(f => TICKET.test(f)).sort()) {
    const file = path.join(dir, name);
    try {
      if (now - fs.statSync(file).mtimeMs > TICKET_STALE_MS) { fs.rmSync(file, { force: true }); continue; }
      out.push({ name, most: JSON.parse(fs.readFileSync(file, 'utf8')).most });
    } catch (e) { if (e.code !== 'ENOENT' && !(e instanceof SyntaxError)) throw e; }   // given back, or being written, as it was read
  }
  return out;
}

/**
 * Waits until fewer than `most` GPU paintings run on this machine and no command with room has waited longer, then
 * resolves {running, release} with the gate held: start the painting, then release(). `most` may be a function, asked
 * each time. A command held back by its own lower cap does not hold back one with a higher cap. onWait is told once,
 * when a wait for a place begins; tick(why) at every look while it waits.
 */
export async function machinePlace({ most, running, dir = gateFolder(), sleep = ms => new Promise(r => setTimeout(r, ms)), everyMs = EVERY_MS, onWait = () => {}, tick = () => {}, now = Date.now }) {
  fs.mkdirSync(dir, { recursive: true });
  const name = `${String(now()).padStart(15, '0')}-${crypto.randomBytes(6).toString('hex')}.json`, file = path.join(dir, name);
  const cap = () => (typeof most === 'function' ? most() : most);
  let told = false;
  try {
    for (;;) {
      fs.writeFileSync(file, JSON.stringify({ pid: process.pid, most: cap() }));
      const unlock = tryLock(dir);
      let n = null;
      if (unlock) {
        let going = false;
        try {
          n = running();
          const first = tickets(dir, now()).find(t => n < t.most);
          going = n < cap() && (!first || first.name === name);
          if (going) return { running: n, release: unlock };
        } finally { if (!going) unlock(); }
        if (n >= cap()) { if (!told) { onWait(n); told = true; } tick(`${n} GPU paintings are running`); }
        else tick('a command that has waited longer goes first');
      } else tick('another command is starting a GPU painting');
      // a held lock lasts only as long as a start: ask again soon; a place takes minutes to come free
      await sleep(unlock ? everyMs : Math.min(everyMs, 250));
    }
  } finally { fs.rmSync(file, { force: true }); }
}

/** The gate alone, for a command that is refused rather than queued when the places are taken: resolves release(). */
export async function machineGate({ dir = gateFolder(), sleep = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  for (;;) { const unlock = tryLock(dir); if (unlock) return unlock; await sleep(250); }
}
