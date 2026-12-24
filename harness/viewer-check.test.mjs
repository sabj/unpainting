import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { viewerRefusals, refusalWatch, checkViewer } from './viewer-check.mjs';
import { sessionCall, readTranscript, runSession, cleanEnv } from './session.mjs';
import { startGate } from './session-net.mjs';

const line = (id, name, input, result, bad = true) => [{ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } }, { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: bad, content: result }] } }].map(x => JSON.stringify(x)).join('\n');
const pictures = ['inputs/source.png', 'inputs/study_2.png', 'auto-painting/1.png'], own = ['/t/unpaint-session-x'];
const refusals = out => viewerRefusals({ steps: readTranscript('claude', out).steps, pictures, own }).map(r => r.file);

test('a picture refused to the model\'s own viewer is found, by its full or its short path', () => {
  assert.deepEqual(refusals([line('a', 'Read', { file_path: '/t/unpaint-session-x/inputs/source.png' }, "EPERM: operation not permitted, open '/t/unpaint-session-x/inputs/source.png'"), line('b', 'Read', { file_path: 'looks/2/beside.png' }, 'EPERM: operation not permitted')].join('\n')), ['inputs/source.png', 'looks/2/beside.png']);
});
test('a missing picture, a refused file that is no picture of the session, and a refused program are not', () => {
  assert.deepEqual(refusals([line('a', 'Read', { file_path: 'looks/9/beside.png' }, 'File does not exist.'), line('b', 'Read', { file_path: '/Users/x/inputs/source.png' }, 'EPERM: operation not permitted'), line('c', 'Bash', { command: 'cat inputs/source.png' }, 'cat: inputs/source.png: Operation not permitted'), line('d', 'Read', { file_path: 'inputs/source.png' }, [{ type: 'image' }], false)].join('\n')), []);
});
const EP = 'EPERM: operation not permitted', IMG = [{ type: 'image', source: { type: 'base64', data: 'AA==' } }];
test('a refused search is not a refused look, a look that works on a second try is healthy, and a later refusal counts again', () => {
  assert.deepEqual(refusals(line('a', 'Grep', { path: 'inputs/source.png' }, EP)), []);
  const twice = [line('a', 'Read', { file_path: 'inputs/source.png' }, EP), line('b', 'Read', { file_path: 'inputs/source.png' }, IMG, false)];
  assert.deepEqual(refusals(twice.join('\n')), []);
  assert.deepEqual(refusals([line('a', 'Read', { file_path: 'inputs/source.png' }, EP), line('b', 'Read', { file_path: 'inputs/source.png' }, 'the file is here', false)].join('\n')), ['inputs/source.png'], 'words are not a picture');
  assert.deepEqual(refusals([...twice, line('c', 'Read', { file_path: 'inputs/source.png' }, EP)].join('\n')), ['inputs/source.png']);
});
test('a command whose log does not count pictures clears a refusal when its next look works', () => {
  const step = (failed, output) => ({ kind: 'read', tool: 'view_file', text: 'inputs/source.png', failed, output, ...(failed ? { denied: [EP] } : {}) });
  assert.equal(viewerRefusals({ steps: [step(true, EP)], pictures, own }).length, 1); assert.equal(viewerRefusals({ steps: [step(true, EP), step(false, 'viewed')], pictures, own }).length, 0);
});
test('a refusal in an agy log, whose error is an object inside the step, is found', () => {
  const l = JSON.stringify({ event: 'step_update', step_update: { step_index: 3, state: 'ERROR', step_type: 'tool', tool_name: 'read_file', tool_info: { name: 'read_file', parameters: { Path: '/t/unpaint-session-x/looks/2/beside.png' }, error: { type: 'TOOL_ERROR', message: 'failed to read file: open /t/unpaint-session-x/looks/2/beside.png: operation not permitted' } } } });
  assert.deepEqual(viewerRefusals({ steps: readTranscript('agy', l).steps, pictures, own }).map(r => r.file), ['looks/2/beside.png']);
});
test('both spellings of a temporary folder are the session\'s own', () => {
  const steps = readTranscript('claude', line('a', 'Read', { file_path: '/var/folders/x/s/inputs/source.png' }, EP)).steps;
  assert.equal(viewerRefusals({ steps, pictures, own: ['/private/var/folders/x/s'] }).length, 1);
});
test('the watch waits for a second try, then ends the session and keeps the first refusal whatever is read later', () => {
  let t = 0, r = [{ file: 'a.png' }]; const w = refusalWatch(() => r, { afterMs: 20, now: () => t });
  assert.equal(w.stop(), null); t = 10; r = []; assert.equal(w.stop(), null); r = [{ file: 'a.png' }]; t = 25; assert.equal(w.stop(), null); assert.equal(w.kept(), null);
  t = 45; assert.equal(w.stop(), 'pictures refused'); r = []; assert.equal(w.stop(), 'pictures refused'); assert.deepEqual(w.kept(), [{ file: 'a.png' }]);
});
test('a new refusal gets its own time when another picture has just recovered', () => {
  let t = 0, r = [{ file: 'a.png' }]; const w = refusalWatch(() => r, { afterMs: 20, now: () => t });
  assert.equal(w.stop(), null); t = 19; r = [{ file: 'b.png' }]; assert.equal(w.stop(), null); t = 21; assert.equal(w.stop(), null); t = 39; assert.equal(w.stop(), 'pictures refused');
});
test('a watch that cannot read the transcript does not end the session or the batch', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'viewer-stop-'));
  try { const r = await runSession({ cmd: 'sleep', args: ['0.3'], env: {} }, { cwd: d, outFile: path.join(d, 'o'), errFile: path.join(d, 'e'), over: () => false, stop: () => { throw new Error('half a file'); }, everyMs: 50 }); assert.equal(r.ended, 'done'); } finally { fs.rmSync(d, { recursive: true, force: true }); }
});
test('runSession ends a session at once when stop() gives a reason, and says it', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'viewer-stop-'));
  try {
    const t = Date.now(), r = await runSession({ cmd: 'sleep', args: ['30'], env: {} }, { cwd: d, outFile: path.join(d, 'o'), errFile: path.join(d, 'e'), over: () => false, stop: () => 'pictures refused', everyMs: 50 });
    assert.equal(r.ended, 'pictures refused'); assert.equal(r.error, null); assert.ok(Date.now() - t < 5000);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});
test('a command with no stand-in is recorded as not checked', async () => { assert.equal((await checkViewer({ args: [] }, { cli: 'codex', cwd: '/t', files: ['a.png'] })).checked, false); });

// the real claude program under the session's real sandbox, with a stand-in for its service: no model is called
const has = (() => { try { execFileSync('/usr/bin/which', ['claude'], { stdio: 'ignore' }); return process.platform === 'darwin'; } catch { return false; } })();
test('the installed claude opens a held picture under the session\'s sandbox, and a command that cannot is refused', { skip: has ? false : 'needs macOS and the claude command' }, async () => {
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'unpaint-session-viewer-'))), sessionHome = fs.mkdtempSync(path.join(os.tmpdir(), 'unpaint-iso-viewer-')), gate = await startGate([]);
  try {
    fs.mkdirSync(path.join(cwd, 'inputs'));
    const file = 'inputs/source.png', files = [file, 'inputs/study_1.png', 'inputs/study_2.png'], png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEklEQVR4nGP4z8CAFWEXHbQSACj/P8Fu7N9hAAAAAElFTkSuQmCC', 'base64');
    for (const f of files) fs.writeFileSync(path.join(cwd, f), png);
    const call = sessionCall({ cli: 'claude', id: 'claude-sonnet-5-6', key: 'viewer' }, { prompt: 'x', cwd, sessionHome, gate, eyesOnly: files, images: [path.join(cwd, file)] });
    const before = fs.readdirSync(cwd, { recursive: true }).sort();
    // as a level 4 session is started (its prompt and first pictures on stdin), and as one without pictures is
    const plain = sessionCall({ cli: 'claude', id: 'claude-sonnet-5-6', key: 'viewer' }, { prompt: 'x', cwd, sessionHome, gate, eyesOnly: files });
    assert.deepEqual(await checkViewer(call, { cli: 'claude', cwd, files, env: cleanEnv() }), { checked: true, opened: files });
    assert.deepEqual(await checkViewer(plain, { cli: 'claude', cwd, files: [file], env: cleanEnv() }), { checked: true, opened: [file] });
    assert.deepEqual(fs.readdirSync(cwd, { recursive: true }).sort(), before, 'the folder is as it was');
    assert.deepEqual(call.scratch.flatMap(d => fs.readdirSync(d)), [], 'the scratch folders are empty'); assert.deepEqual([gate.passed, gate.refused], [{}, []], 'nothing went to the session\'s gate');
    // the same profile with no program let through: the fault of 21 Dec, whatever its cause
    const blind = p => p.replace(/ \(require-not \(require-any (?:\(process-path "[^"]*"\) ?)+\)\)/, ''), args = call.args.map(blind);
    assert.notDeepEqual(args, call.args);
    await assert.rejects(checkViewer({ ...call, args }, { cli: 'claude', cwd, files: [file], env: cleanEnv() }), /cannot open 1 of 1 pictures.*EPERM/s);
  } finally { await gate.stop(); fs.rmSync(cwd, { recursive: true, force: true }); fs.rmSync(sessionHome, { recursive: true, force: true }); }
});
