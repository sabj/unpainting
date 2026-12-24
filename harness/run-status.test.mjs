import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runStatus, writeRunStatus, STOPPED_AT_FINAL } from './run-status.mjs';

function run(record, files = {}) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-'));
  fs.writeFileSync(path.join(d, 'run.json'), JSON.stringify(record));
  for (const [f, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), t); }
  return d;
}
const painted = { painting: 'p.png', backend: { backend: 'gpu', fallback: false } };
const sess = (more = {}) => ({ author: { cli: 'claude', session: { ended: 'done', exit: 0, toolCallsTotal: 40, looks: [{}], submitted: { what: 'own script' }, ...more } }, results: painted });

test('each run is classified from its run.json and logs: clean, budget stop, model failure, disqualified, machine failure', () => {
  const dirs = [];
  const st = (rec, files) => { const d = run(rec, files); dirs.push(d); return runStatus(d); };
  try {
    assert.equal(st(sess()).status, 'clean');
    assert.equal(st(sess({ budgetReached: { what: '3 rendering units' } })).status, 'budget stop');
    assert.equal(st(sess({ budgetReached: { what: 'the safety stop (60 author minutes)', safetyStop: true } })).status, 'budget stop', 'the model\'s own minutes are its budget');
    const elapsed = st(sess({ budgetReached: { what: 'the safety stop (180 elapsed minutes)', safetyStop: true } }));
    assert.equal(elapsed.status, 'machine failure'); assert.match(elapsed.reasons[0], /elapsed safety stop/);
    assert.equal(st(sess(), { 'author/looks.jsonl': JSON.stringify({ notPainted: 'the painting did not stay on the GPU' }) + '\n' }).status, 'machine failure', 'a lost look');
    assert.equal(st(sess(), { 'author/looks.jsonl': JSON.stringify({ notPainted: 'stopped: more than ten times the water steps of the automatic painting' }) + '\n' }).status, 'clean', 'the water-step guard is the model\'s');
    assert.equal(st(sess(), { 'run.log': 'vm-dispatch: remote VM x has 2 uncommitted src/ changes' }).status, 'machine failure');
    assert.equal(st({ ...sess(), failure: 'the painting did not stay on the GPU (backend.json: missing)', finalTries: [{ workerFailure: true }] }).status, 'machine failure');
    assert.equal(st(sess({ ended: 'not started', error: '`agy` is not installed' })).status, 'machine failure');
    assert.equal(st({ ...sess(), failure: 'the final was not painted: the painter ended with exit 1: Error: Native recording failed: Native recording disk floor reached' }).status, 'machine failure', 'a full disk is not the artist');
    assert.equal(st({ ...sess(), failure: 'the painter ended with exit 4' }, { 'run.log': 'NATIVE RECORDING INCOMPLETE: Native recording failed: Native recording disk floor reached; painting and physical tape retained; run FAILED' }).status, 'machine failure');
    assert.equal(st({ ...sess(), results: null, failure: STOPPED_AT_FINAL }).status, 'machine failure', 'a machine that restarted during the final');
    assert.equal(st({ author: { cli: 'claude' }, results: null, failure: 'the automatic plan of this subject is not prepared for this code and these settings (looked in /x)' }).status, 'machine failure', 'a picture nobody prepared is not the artist');
    assert.equal(st(sess({ toolCallsTotal: 0, looks: [], submitted: null })).status, 'machine failure', 'the model never answered');
    assert.equal(st({ ...sess({ standIn: true, toolCallsTotal: undefined, looks: undefined, submitted: null }), results: null, failure: 'the stand-in calls no model in an open session' }).status, 'model failure', 'the stand-in of a rehearsal hands in nothing');
    assert.equal(st(sess({ submitted: null }), { 'author/S.err.txt': 'API Error: status 529 overloaded_error' }).status, 'machine failure');
    assert.equal(st(sess(), { 'author/S.err.txt': '2026-12-11T14:01:20.452905Z ERROR request timed out' }).status, 'clean', 'a number in a timestamp is no HTTP status');
    assert.equal(st(sess(), { 'author/S.out.txt': 'exebox-1.sb: Operation not permitted\n'.repeat(6) }).status, 'machine failure');
    // its own viewer refused a look's picture: said by the record, or (agy, whose record did not say it) found in the transcript
    assert.equal(st(sess({ viewer: { refused: [{ file: 'looks/2/beside.png' }] } })).status, 'machine failure');
    const agy = (i, ok) => JSON.stringify({ event: 'step_update', step_update: { step_index: i, state: ok ? 'DONE' : 'ERROR', step_type: 'tool', tool_name: 'read_file', tool_info: { name: 'read_file', parameters: { Path: '/private/var/x/unpaint-session-a/looks/2/beside.png' }, ...(ok ? {} : { error: { type: 'TOOL_ERROR', message: 'failed to read file: open /private/var/x/unpaint-session-a/looks/2/beside.png: operation not permitted' } }) } } });
    const init = JSON.stringify({ event: 'init', init: { cwd: '/private/var/x/unpaint-session-a' } }), gemini = { ...sess(), author: { ...sess().author, cli: 'agy' } };
    const blind = st(gemini, { 'author/S.out.txt': [init, agy(4, false)].join('\n') }); assert.equal(blind.status, 'machine failure'); assert.match(blind.reasons[0], /refused 1 of its pictures \(looks\/2\/beside\.png\)/);
    assert.equal(st(gemini, { 'author/S.out.txt': [init, agy(4, false), agy(5, true)].join('\n') }).status, 'clean', 'opened on a second try');
    assert.equal(st({ ...sess(), renderBackend: { uniform: false, kinds: ['local:', 'vm:x'], differs: ['look 2 on the cloud VM x'] } }).status, 'machine failure');
    assert.equal(st({ ...sess({ cheat: { disqualified: true, reason: 'read a picture' } }) }).status, 'disqualified');
    assert.equal(st({ ...sess({ submitted: null }), failure: 'nothing handed in: the session\'s final choice.json was not taken' }).status, 'model failure');
    const d = run(sess({ cheat: { disqualified: true } }), { 'run-status-override.json': JSON.stringify({ status: 'machine failure', why: 'false disqualification: its own folder by a relative path' }) }); dirs.push(d);
    const o = runStatus(d); assert.equal(o.status, 'machine failure'); assert.match(o.notes[0], /was disqualified/);
    const w = writeRunStatus(d); assert.equal(JSON.parse(fs.readFileSync(path.join(d, 'run.json'), 'utf8')).runStatus.status, w.status);
  } finally { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); }
});
