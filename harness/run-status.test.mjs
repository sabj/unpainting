import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { gpuFault, paintedUnlessGpuFails, runStatus, writeRunStatus, STOPPED_AT_FINAL } from './run-status.mjs';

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
    for (const [exit, status] of [[137, 'machine failure'], [143, 'machine failure'], [1, 'model failure'], [4, 'model failure']]) assert.equal(st({ ...sess(), results: null, failure: `the final was not painted: the painter ended with exit ${exit}` }).status, status, `exit ${exit}`);
    // the model's own answer, in words, is not a provider that never answered; its provider's words are
    const answered = (words, exit = 0) => st({ ...sess({ toolCallsTotal: 0, looks: [], submitted: null, exit }), results: null, failure: 'nothing handed in' }, { 'author/S.out.txt': JSON.stringify({ type: 'result', result: words }) });
    assert.equal(answered('I would rather not paint this.').status, 'model failure'); assert.equal(answered("You've hit your weekly limit").status, 'machine failure'); assert.match(answered("You've hit your weekly limit", 1).reasons.join(), /exited 1: You've hit your weekly limit/); assert.equal(answered('').status, 'machine failure');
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

test('a GPU lost partway is the machine\'s fault in the painter\'s own words, whatever kind of device error it was', () => {
  // the painter's own module says it, in a process of its own, as paint-plate.mjs does: exit 1 and no signal
  const says = why => { const x = spawnSync(process.execPath, ['--input-type=module', '-e', `import { deviceHealth, markBroken, assertHealthy } from ${JSON.stringify(new URL('../src/physics/gpu/device-health.mjs', import.meta.url).href)}; const h = deviceHealth(); markBroken(h, ${JSON.stringify(why)}); assertHealthy(h);`], { encoding: 'utf8' }); assert.equal(x.status, 1); return x.stderr; };
  for (const why of ['device lost (unknown) Metal command buffer failed: Discarded (victim of GPU error/recovery)', 'internal: mapping failed', 'validation: [Invalid CommandBuffer] is invalid']) {
    const log = says(why), d = run({ ...sess(), results: null, failure: 'the final was not painted: the painter ended with exit 1' }, { 'run.log': log });
    try { assert.equal(gpuFault(log), 'was lost while it painted'); assert.equal(runStatus(d).status, 'machine failure', why); } finally { fs.rmSync(d, { recursive: true, force: true }); }
  }
  assert.match(gpuFault('the painter ended with exit SIGABRT before the sheet was dry\n'), /crashed/); assert.match(gpuFault('GPU worker boot timed out'), /did not start/);
  assert.equal(gpuFault('the painter ended with exit 1 before the sheet was dry\nTypeError: x is not a function'), null, 'a script the painter cannot paint is the artist\'s');
});

test('a status that cannot be written leaves the record whole', () => {
  const d = run(sess()), f = path.join(d, 'run.json'), was = fs.readFileSync(f, 'utf8');
  try { fs.mkdirSync(`${f}.new`); assert.throws(() => writeRunStatus(d)); assert.equal(fs.readFileSync(f, 'utf8'), was); } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('a painting the GPU failed is painted again, up to three times; one that failed by itself is not', () => {
  const crash = { exit: 70, log: 'FATAL ERROR: Error::ThrowAsJavaScriptException napi_throw' }, wet = { exit: 1, log: 'Error: Sheet is still wet after dry() limit of 20000 steps' }, fine = { exit: 0, log: '' };
  const run = (...ends) => { const said = []; let n = 0; const done = paintedUnlessGpuFails(() => ends[n++], { again: (fault, t) => said.push([t, fault]) }); return { done, n, said }; };
  assert.deepEqual(run(crash, fine), { done: fine, n: 2, said: [[1, 'did not start, or the painter crashed']] });
  assert.deepEqual([run(crash, crash, crash, fine).n, run(wet, fine).n, run(fine).n], [3, 1, 1]);
});
