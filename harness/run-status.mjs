#!/usr/bin/env node
// A run's status before it is scored, from its run.json and logs: clean, budget stop, model failure, disqualified,
// or machine failure. Only a machine failure is left out of the scores (bench/scorer runs.py): a lost look, a VM
// error, a GPU fault, a model command that never answered or was cut off by its provider, the elapsed safety stop
// (the wall clock that GPU waits fill), a painting off the declared render backend, a shell that the machine broke,
// pictures of its looks that the session's own viewer was refused (it painted without seeing its work).
// A model failure (nothing handed in) and a disqualification are scored as failures, as before; a disqualification
// found false by hand is marked so in run-status-override.json ({"status": "machine failure", "why": "..."}).
//
//   node harness/run-status.mjs [--write] [--json] RUN_DIR...
//
// --write puts {status, reasons, notes, at} into each run.json as runStatus.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readTranscript } from './session.mjs';
import { viewerRefusals } from './viewer-check.mjs';

export const STATUSES = Object.freeze(['clean', 'budget stop', 'model failure', 'disqualified', 'machine failure']);
/** The statuses the scorer scores (a model failure and a disqualification are scored as failures). */
export const SCORED = Object.freeze(['clean', 'budget stop', 'model failure', 'disqualified']);
/** agy's own sandbox refusing its shell (it cannot nest in the harness profile; fixed in 0.6.1): this many refused commands or more is a machine failure. */
export const AGY_SANDBOX_MOST = Number(process.env.UNPAINT_AGY_SANDBOX_MOST) || 5;

const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const readText = (f, most = 64 << 20) => { try { const st = fs.statSync(f); if (st.size > most) { const fd = fs.openSync(f, 'r'), b = Buffer.alloc(most); fs.readSync(fd, b, 0, most, st.size - most); fs.closeSync(fd); return b.toString('utf8'); } return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const count = (text, re) => (text.match(new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`)) ?? []).length;

/** The failure in the record a session leaves when it hands in, until its final is painted (cli.mjs): the machine stopped in between. */
export const STOPPED_AT_FINAL = 'the final was not painted: the run stopped while it was being painted';
/** The painter's water-step guard stops a look on the model's own plan: that is not the machine. */
const GUARD = /water steps|water-step guard|ten times the water/i;
/** A full disk: the painter stops recording, or cannot start, however good the script is. */
export const FULL_DISK = /Native recording (?:failed|disk floor)|NATIVE RECORDING INCOMPLETE|ENOSPC|no space left on device/i;
const GPU_LOST = /GPU device error: |device (?:was )?lost/, GPU_START = /GPU sheet is unavailable|GPU worker boot timed out|exit SIG(?:ABRT|SEGV|BUS|KILL)|napi_throw/;
/**
 * What befell the GPU, in words, by a painter's log and how it ended, or null. The machine's fault, whatever the script:
 * the painting is made again. A painter that loses the GPU partway may crash, or say so and end with exit 1
 * (src/physics/gpu/device-health.mjs); on 23 Dec one fault did either to six painters at once.
 */
export const gpuFault = text => (GPU_LOST.test(text) ? 'was lost while it painted' : GPU_START.test(text) ? 'did not start, or the painter crashed' : null);
/**
 * Paint until it works or fails for a reason of its own. `once()` returns {exit, log}: a failure that is the GPU's is painted
 * again, `tries` times in all, after `again(what befell it, the try)`. Returns the last {exit, log}.
 */
export function paintedUnlessGpuFails(once, { tries = 3, again = () => {} } = {}) {
  for (let t = 1; ; t++) {
    const done = once(), fault = done.exit === 0 ? null : gpuFault(done.log);
    if (!fault || t >= tries) return done;
    again(fault, t);
  }
}
/** A painter killed on a render VM, in records from before vm-dispatch.mjs named the signal: 128 and its number (137, out of memory). */
const KILLED = /painter ended with exit 1(?:29|[34]\d|5[0-9])\b/;
/** The picture's plan or painting that the level hands over was missing: no model was asked anything. */
const NOT_PREPARED = /is not prepared for this code/;
const MACHINE_LOG = /Native recording (?:failed|disk floor)|NATIVE RECORDING INCOMPLETE|ENOSPC|no space left on device|vm-dispatch:|session renewal refused|vm (?:exec|cp) .*fail|GPU device error: |device (?:was )?lost|GPUDevice.*lost|uncaptured (?:WebGPU )?error|out of memory|ECONNRESET|killed by signal|SIGKILL|SIGSEGV|SIGBUS/i;
/** A provider that refused or failed: out of usage, too many calls, down. */
export const PROVIDER = /usage[_ ]limit|hit your (?:\w+ )?limit|out of usage|RESOURCE_EXHAUSTED|insufficient_quota|rate.?limit(?:ed)?|quota exceeded|out of credits|overloaded_error|Service Unavailable|internal server error|(?:status|HTTP|code)[ :=]*(?:429|500|502|503|529)\b/i;

/** The pictures a transcript's own viewer was refused and never opened after (viewer-check.mjs). */
export const refusedPictures = (cli, out, pictures = []) => (cli && /operation not permitted|permission denied|EPERM|EACCES/i.test(out) ? viewerRefusals({ steps: readTranscript(cli, out).steps, pictures, own: [/"cwd":"([^"]+)"/.exec(out)?.[1]] }) : []);

/** {status, reasons: [why it is not clean], notes: [what was seen and does not change it]} for the run folder `dir`. */
export function runStatus(dir, { agySandboxMost = AGY_SANDBOX_MOST } = {}) {
  const r = readJson(path.join(dir, 'run.json'));
  if (!r) return { status: 'machine failure', reasons: ['no run.json: the run left no record'], notes: [] };
  const override = readJson(path.join(dir, 'run-status-override.json'));
  const s = r.author?.session ?? null, machine = [], notes = [], author = path.join(dir, 'author');
  const cli = r.author?.cli ?? r.author?.session?.cli ?? null;

  // the final
  const fin = r.finalTries ?? [];
  if (r.failure && (r.failure === STOPPED_AT_FINAL || fin.some(t => t.workerFailure) || KILLED.test(r.failure) || /did not stay on the GPU|GPU|signal|vm-dispatch|backend\.json/i.test(r.failure) || MACHINE_LOG.test(r.failure))) machine.push(`the final was not painted: ${String(r.failure).slice(0, 200)}`);
  else if (NOT_PREPARED.test(r.failure ?? '')) machine.push(`the model was not started: ${String(r.failure).slice(0, 200)}`);
  else if (fin.filter(t => t.workerFailure).length) notes.push(`the final was painted again after ${fin.filter(t => t.workerFailure).length} machine fault(s)`);
  const be = r.results?.backend;
  if (r.results?.painting && be && (be.backend !== 'gpu' || be.fallback !== false)) machine.push(`the final did not stay on the GPU (backend ${be.backend}, fallback ${be.fallback})`);
  for (const d of r.renderBackend?.differs ?? []) machine.push(`painted off the declared render backend: ${d}`);
  if (r.renderBackend && !r.renderBackend.uniform) machine.push(`painted on more than one render backend (${r.renderBackend.kinds.join(', ')})`);

  // its looks: the ledger's looks that the machine failed to paint (a look the water-step guard stopped is the model's)
  const ledger = readText(path.join(author, 'looks.jsonl')).split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  const lost = ledger.filter(e => e.notPainted && !GUARD.test(e.notPainted));
  if (lost.length) machine.push(`${lost.length} look(s) lost on the machine: ${lost.map(e => e.notPainted).slice(0, 2).join(' | ').slice(0, 240)}`);
  if (s?.looksNotPainted) machine.push(`${s.looksNotPainted} look(s) of its rounds not painted`);

  // the logs of the final and of every look
  const logs = [path.join(dir, 'run.log'), path.join(dir, 'run-retry.log')];
  try { for (const f of fs.readdirSync(path.join(author, 'look-paints'))) if (f.endsWith('.log')) logs.push(path.join(author, 'look-paints', f)); } catch { /* no looks */ }
  for (const f of logs) { const m = MACHINE_LOG.exec(readText(f, 4 << 20)); if (m) { machine.push(`${path.relative(dir, f)}: ${m[0]}`); break; } }

  if (s) {
    // the model's command
    const err = readText(path.join(author, 'S.err.txt'), 1 << 20), out = readText(path.join(author, 'S.out.txt'));
    const lastWords = () => (cli ? readTranscript(cli, out).text.trim() : '');
    // it answered in words, ended well and did nothing: that is the model's own answer, unless the words are its provider's
    const declined = () => s.exit === 0 && lastWords() !== '' && !(lastWords().length < 400 && PROVIDER.test(lastWords()));
    if (s.ended === 'not started') machine.push(`the model's command was not started: ${String(s.error ?? '').slice(0, 160)}`);
    else if (!s.standIn && (s.toolCallsTotal ?? 0) === 0 && !(s.looks?.length) && !(s.rounds?.length) && !s.submitted && !declined()) machine.push('the model never answered (no tool call, no look, nothing handed in)');
    if (s.rounds?.length && s.rounds.every(x => x.error)) machine.push(`no round was answered: ${String(s.rounds[0].error).slice(0, 160)}`);
    const said = PROVIDER.exec(err);
    if (said && !s.budgetReached && (!s.submitted || (s.exit != null && s.exit !== 0))) machine.push(`its provider refused or failed (S.err.txt: ${said[0]})`);
    if (s.exit != null && s.exit !== 0 && !s.budgetReached && s.ended === 'done') machine.push(`the model's command exited ${s.exit}${lastWords() ? `: ${lastWords().slice(0, 160)}` : ''}`);
    // the elapsed safety stop: the wall clock (GPU waits on it) ran out, not the model's own time or budget
    const br = s.budgetReached;
    if (br?.safetyStop && !/author minutes/.test(br.what ?? '')) machine.push(`cut off by the elapsed safety stop (${br.what})`);
    // its own viewer refused its pictures: said by the record, or found in the transcript (until 23 Dec agy's refusals were not read)
    const unseen = s.viewer?.refused?.length ? s.viewer.refused : refusedPictures(cli, out, s.eyesOnly?.pictures);
    if (unseen.length) machine.push(`its own image viewer was refused ${unseen.length} of its pictures (${unseen.map(x => x.file).slice(0, 4).join(', ')})`);
    // agy's own sandbox refusing its shell (0.6: it could not nest in the harness profile)
    const refused = count(out, /exebox-\d+\.sb: Operation not permitted/);
    if (refused >= agySandboxMost) machine.push(`agy's own sandbox refused ${refused} of its shell commands`);
    else if (refused) notes.push(`agy's own sandbox refused ${refused} of its shell commands (under ${agySandboxMost}: not counted a failure)`);
  }

  let status, reasons;
  if (machine.length) { status = 'machine failure'; reasons = machine; }
  else if (s?.cheat?.disqualified) { status = 'disqualified'; reasons = [`disqualified: ${String(s.cheat.reason ?? s.cheat.why ?? 'a picture read by code').slice(0, 200)} (check by hand; a false one is marked in run-status-override.json)`]; }
  else if (r.failure) { status = 'model failure'; reasons = [String(r.failure).slice(0, 240)]; }
  else if (s?.budgetReached || s?.ended === 'budget used' || /budget/.test(s?.ended ?? '')) { status = 'budget stop'; reasons = [s?.budgetReached?.what ?? s?.ended]; }
  else { status = 'clean'; reasons = []; }
  if (s?.ended === 'invalid replies') notes.push('a second unusable answer in a row: the last script that compiled is painted');
  if (override?.status) {
    if (!STATUSES.includes(override.status)) throw new Error(`${dir}/run-status-override.json: status ${override.status} is not one of ${STATUSES.join(', ')}`);
    notes.push(`was ${status}${reasons.length ? ` (${reasons.join('; ')})` : ''}; set by hand: ${override.why ?? 'no reason given'}`);
    status = override.status; reasons = [override.why ?? 'set by hand'];
  }
  return { status, reasons, notes, ...(cli ? { cli } : {}) };
}

/** The status written into the run's run.json as runStatus; returns it. */
export function writeRunStatus(dir, opts) {
  const st = { ...runStatus(dir, opts), at: new Date().toISOString() }, f = path.join(dir, 'run.json'), r = readJson(f);
  // written beside and moved in: a full disk must not cost the record
  if (r) { r.runStatus = st; try { fs.writeFileSync(`${f}.new`, JSON.stringify(r, null, 1) + '\n'); fs.renameSync(`${f}.new`, f); } catch (e) { fs.rmSync(`${f}.new`, { force: true }); throw e; } }
  return st;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
  const args = process.argv.slice(2), write = args.includes('--write'), asJson = args.includes('--json'), dirs = args.filter(a => !a.startsWith('--'));
  if (!dirs.length) { console.error('usage: node harness/run-status.mjs [--write] [--json] RUN_DIR...'); process.exit(2); }
  const all = dirs.map(d => ({ dir: d, ...(write ? writeRunStatus(d) : runStatus(d)) }));
  if (asJson) console.log(JSON.stringify(all, null, 1));
  else for (const x of all) console.log(`${x.status.padEnd(15)} ${path.basename(x.dir)}${x.reasons.length ? `  ${x.reasons.join('; ')}` : ''}${x.notes.length ? `  [${x.notes.join('; ')}]` : ''}`);
  const by = all.reduce((a, x) => ({ ...a, [x.status]: (a[x.status] ?? 0) + 1 }), {});
  console.error(Object.entries(by).map(([k, v]) => `${k}: ${v}`).join(', '));
}
