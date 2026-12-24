// One gate for the GPU places of the whole machine. Each command counts the running GPU paintings in `ps` and starts
// one when there is room; two commands that count in the same moment would both take the last place. So the count and
// the start happen under one lock that every command shares, and tickets are ordered by gpu-policy.mjs (finals never
// blocked behind previews, short previews first with aging, and a hard wait ceiling so nothing starves).
// The lock is an SQLite write lock: the system frees it when its process dies, so no stale lock is ever left behind.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { AGING_WEIGHT, DEFAULT_PRIOR_WHOLE_SECONDS, STARVATION_LIMIT_MS, pickNextTicket } from './gpu-policy.mjs';

// a look of half a minute is not worth a wait of up to 15 s for a place already free; the count is one `ps`
export const EVERY_MS = 2000;
/** A ticket not renewed for this long belongs to a command that died or was stopped: it holds nobody back. */
export const TICKET_STALE_MS = 60000;
const SQLITE_BUSY = 5;

/** Where the commands of this user meet: not the temp folder, which differs between shells. */
export const gateFolder = (env = process.env) => env.UNPAINT_GPU_GATE_DIR ?? path.join(env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'unpainting', 'gpu-gate');

/** Whether OS process `pid` still exists (false only on ESRCH; EPERM means alive under another user). */
export function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return true;
  try { process.kill(pid, 0); return true; } catch (e) { return e?.code !== 'ESRCH'; }
}

/** Takes the lock of `dir`: a function that gives it back, or null while another holds it. Any other error is thrown. */
export function tryLock(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, 'gate.db'));
  try { db.exec('PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE'); } catch (e) { db.close(); if (e?.errcode === SQLITE_BUSY) return null; throw e; }
  let held = true;
  return () => { if (held) { held = false; db.close(); } };
}

const TICKET = /^(\d{15})-[0-9a-f]+\.json$/;
/** The live tickets of `dir`, oldest filename first: [{name, most, pid, kind, askedMs, estSeconds}]. */
export function tickets(dir, now = Date.now(), alive = isPidAlive) {
  const out = [];
  for (const name of fs.readdirSync(dir).filter(f => TICKET.test(f)).sort()) {
    const file = path.join(dir, name);
    try {
      if (now - fs.statSync(file).mtimeMs > TICKET_STALE_MS) { fs.rmSync(file, { force: true }); continue; }
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Number.isInteger(data.pid) && !alive(data.pid)) { fs.rmSync(file, { force: true }); continue; }
      const askedMs = Number.isFinite(data.asked) ? data.asked : Number(TICKET.exec(name)[1]);
      out.push({
        name,
        most: data.most,
        pid: data.pid ?? null,
        kind: data.kind === 'preview' ? 'preview' : 'final',
        askedMs,
        estSeconds: Number.isFinite(data.est) && data.est > 0 ? data.est : DEFAULT_PRIOR_WHOLE_SECONDS,
      });
    } catch (e) { if (e.code !== 'ENOENT' && !(e instanceof SyntaxError)) throw e; }   // given back, or being written, as it was read
  }
  return out;
}

/**
 * Waits until fewer than `most` GPU paintings run on this machine and this ticket wins gpu-policy.mjs selection, then
 * resolves {running, release} with the gate held: start the painting, then release(). `most` may be a function, asked
 * each time. A command held back by its own lower cap does not hold back one with a higher cap. onWait is told once,
 * when a wait for a place begins; tick(why) at every look while it waits.
 */
export async function machinePlace({
  most,
  running,
  dir = gateFolder(),
  sleep = ms => new Promise(r => setTimeout(r, ms)),
  everyMs = EVERY_MS,
  onWait = () => {},
  tick = () => {},
  now = Date.now,
  kind = 'final',
  est = null,
  starvationLimitMs = STARVATION_LIMIT_MS,
  agingWeight = AGING_WEIGHT,
  alive = isPidAlive,
}) {
  fs.mkdirSync(dir, { recursive: true });
  const asked = now();
  const name = `${String(asked).padStart(15, '0')}-${crypto.randomBytes(6).toString('hex')}.json`, file = path.join(dir, name);
  const cap = () => (typeof most === 'function' ? most() : most);
  let told = false;
  try {
    for (;;) {
      const payload = { pid: process.pid, most: cap(), kind, asked, ...(Number.isFinite(est) && est > 0 ? { est } : {}) };
      fs.writeFileSync(file, JSON.stringify(payload));
      const unlock = tryLock(dir);
      let n = null, chosen = null;
      if (unlock) {
        let going = false;
        try {
          n = running();
          const tNow = now();
          const eligible = tickets(dir, tNow, alive).filter(t => n < t.most);
          chosen = pickNextTicket(eligible, tNow, { starvationLimitMs, agingWeight });
          going = n < cap() && (!chosen || chosen.name === name);
          if (going) return { running: n, release: unlock };
        } finally { if (!going) unlock(); }
        if (n >= cap()) { if (!told) { onWait(n); told = true; } tick(`${n} GPU paintings are running`); }
        else if (chosen && chosen.kind !== 'preview' && kind === 'preview') tick('a final painting goes first');
        else if (chosen && chosen.askedMs > asked) tick('a shorter preview goes first');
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
