// The temporary folders a run makes for its sessions (unpaint-iso-*, unpaint-session-*, unpaint-rounds-*): each is
// removed when the run is done with it, and every one still here is removed when the process ends, by a normal exit or
// by SIGINT, SIGTERM or SIGHUP (0.6 left unpaint-iso-* folders behind each time a run was stopped: a `finally` does
// not run on a signal). After cleaning, the signal is raised again, so the process still ends as it would have.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const held = new Set();
let hooked = false;

/** Remove every folder still held (synchronously: it runs in an exit handler). */
export function cleanAll() {
  for (const d of held) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* gone or not ours */ } }
  held.clear();
}

function hook() {
  if (hooked) return; hooked = true;
  process.on('exit', cleanAll);
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.once(sig, () => { cleanAll(); process.kill(process.pid, sig); });
  }
}

/** A new temporary folder named `prefix`XXXXXX under `tmp`, held until release() or the process's end. */
export function ownTemp(prefix, tmp = os.tmpdir()) {
  hook();
  const d = fs.mkdtempSync(path.join(tmp, prefix));
  held.add(d);
  return d;
}

/** The folder removed now and no longer held. */
export function release(dir) {
  if (!dir) return;
  held.delete(dir);
  fs.rmSync(dir, { recursive: true, force: true });
}

/** The folders held now (for tests). */
export const heldNow = () => [...held];
