import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cellsOf, cellNow, envOn, keptElsewhere, pinFault, readMachines, runsIn, versionAt } from './model-test.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url)), SELF = path.join(HERE, 'model-test.mjs');
const COMMIT = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: HERE, encoding: 'utf8' }).trim();
const readJson = f => JSON.parse(fs.readFileSync(f, 'utf8')), wait = ms => new Promise(r => setTimeout(r, ms));
const until = async (f, what) => { for (let i = 0; i < 400; i++) { if (f()) return; await wait(50); } assert.fail(`waited too long for ${what}`); };

// A stand-in for harness/cli.mjs: it prepares, passes a preflight and paints in moments. A file in ctl/ named for a
// cell's <picture>--<author> makes its session go wrong once: "hang" (it paints until ctl/go is there), "final" (it
// hands in and then hangs at its final), "refused" (its provider is out of usage), "limit" (the same, said in the transcript only), "declined" (the model
// answers in words and paints nothing), "broken" (every try fails).
const FAKE = `import fs from 'node:fs'; import path from 'node:path';
const [picture, word, ...o] = process.argv.slice(2), v = k => (o.includes(k) ? o[o.indexOf(k) + 1] : null), ctl = process.env.CTL, out = v('--out'), a = v('--author');
const put = (f, x) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof x === 'string' ? x : JSON.stringify(x)); };
const how = f => { try { const t = fs.readFileSync(path.join(ctl, f), 'utf8'); if (t !== 'broken' && t !== 'never') fs.rmSync(path.join(ctl, f)); return t; } catch { return null; } };
fs.appendFileSync(path.join(ctl, 'log'), [word, picture, a, process.env.UNPAINT_VM_ID ?? 'here', v('--from') ? 'from' : 'new'].join(' ') + '\\n');
const hang = async () => { while (!fs.existsSync(path.join(ctl, 'go'))) await new Promise(r => setTimeout(r, 50)); };
if (word === 'prepare') { const d = path.join(process.env.UNPAINT_PREPARED, picture, '${COMMIT.slice(0, 8)}'); put(path.join(d, 'painting/plate/painting.png'), 'p'); put(path.join(d, 'prepared.json'), {}); }
else if (word === 'preflight') { const bad = how(a); if (bad) put(path.join(out, 'preflight/S.err.txt'), 'Error: You have hit your usage limit until Dec 28'); put(path.join(out, 'preflight.json'), { rows: [{ ok: !bad, seconds: 1, error: bad ? 'exit 1' : null }] }); }
else {
  const w = v('--from') ? null : how(picture + '--' + a), session = { ended: 'done', exit: 0, toolCallsTotal: 3, looks: [{}], submitted: {} };
  const run = x => put(path.join(out, 'run.json'), { mode: 'paint', started: 'x', subject: { id: picture }, code: { commit: '${COMMIT}' }, author: { key: a, name: a, cli: 'claude', level: v('--level'), from: v('--from'), session }, studies: [], render: { workerKind: 'local' }, results: { painting: 'x', backend: { backend: 'gpu', fallback: false } }, ...x });
  if (w === 'hang') await hang();
  if (w === 'final') { run({ results: null, finalNotPainted: true, failure: 'the final was not painted: the run stopped while it was being painted' }); await hang(); }
  if (w === 'broken') { put(path.join(out, 'author/looks.jsonl'), JSON.stringify({ notPainted: 'GPU gone' }) + '\\n'); run({}); process.exit(1); }
  if (w === 'declined') { Object.assign(session, { toolCallsTotal: 0, looks: [], submitted: null }); put(path.join(out, 'author/S.out.txt'), JSON.stringify({ type: 'result', result: 'I would rather not paint this.' })); run({ results: {}, failure: 'nothing handed in' }); process.exit(1); }
  if (w === 'limit') { Object.assign(session, { submitted: null, exit: 1 }); put(path.join(out, 'author/S.out.txt'), JSON.stringify({ type: 'result', is_error: true, result: "You've hit your session limit \u00b7 resets 3am" })); run({ results: {}, failure: 'nothing handed in' }); process.exit(1); }
  if (w === 'refused') { Object.assign(session, { submitted: null, exit: 1 }); put(path.join(out, 'author/S.err.txt'), 'usage_limit'); run({ results: {}, failure: 'nothing handed in' }); process.exit(1); }
  put(path.join(out, 'plate/painting.png'), a); run({});
}`;
function lab(t, more = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'model-test-')), out = path.join(dir, 'out'), ctl = path.join(dir, 'ctl'); fs.mkdirSync(ctl); fs.mkdirSync(out);
  fs.writeFileSync(path.join(dir, 'fake.mjs'), FAKE); fs.writeFileSync(path.join(dir, 'SUBJECTS.json'), '{"subjects":[]}');
  const pins = { commit: COMMIT, ...versionAt('HEAD'), studies: {} };
  fs.writeFileSync(path.join(out, 'test.json'), JSON.stringify({ kind: 'quick', models: ['opus56-m', 'neon-m'], pictures: ['mittens-closeup-qs', 'turner-esseillon-qs'], machines: 'here=2', jobs: 1, tries: 2, have: [], env: { UNPAINT_SUBJECTS: path.join(dir, 'SUBJECTS.json'), UNPAINT_PREPARED: path.join(dir, 'prepared') }, pins, ...more }));
  const kids = [], go = () => { const c = spawn(process.execPath, [SELF, 'go', out], { env: { ...process.env, CTL: ctl, UNPAINT_REBENCH_CLI: path.join(dir, 'fake.mjs'), UNPAINT_MODEL_TEST_DRIVER: '1', UNPAINT_MODEL_TEST_TICK_MS: '50' }, stdio: ['ignore', 'pipe', 'pipe'] }); kids.push(c); c.text = ''; for (const s of [c.stdout, c.stderr]) s.on('data', x => { c.text += x; }); c.end = new Promise(r => c.on('close', () => r(c.text))); return c; };
  t.after(() => { fs.writeFileSync(path.join(ctl, 'go'), ''); for (const k of kids) k.kill('SIGKILL'); return wait(200).then(() => fs.rmSync(dir, { recursive: true, force: true })); });
  return { dir, out, ctl, go, set: (f, x) => fs.writeFileSync(path.join(ctl, f), x), log: () => { try { return fs.readFileSync(path.join(ctl, 'log'), 'utf8').trim().split('\n'); } catch { return []; } }, left: () => readJson(path.join(out, 'left.json')) };
}

test('a test prepares each picture once, checks each model, paints every cell and says who was left out', async t => {
  const l = lab(t, { models: ['opus56-m', 'astra63-m'] }); l.set('astra63-m', 'never');
  const said = await l.go().end, log = l.log();
  assert.equal(log.filter(x => x.startsWith('prepare')).length, 2); assert.equal(log.filter(x => x.startsWith('preflight astra63-m') || / astra63-m /.test(x)).length, 2, 'the model that is out of usage is asked twice and never given a session');
  assert.equal(log.filter(x => x.startsWith('paint') || / paint /.test(x)).length, 2);
  for (const p of ['mittens', 'turner']) assert.equal(readJson(path.join(l.out, `${p}--opus56-m--L4`, 'run.json')).runStatus.status, 'clean');
  assert.match(said, /not done: .*mittens--astra63-m--L4 \(preflight not passed: .*usage limit until Dec 28/); assert.equal(l.left().length, 2);
  const again = await l.go().end; assert.match(again, /4 sessions, painter \w+, 2 to do/); assert.equal(l.log().filter(x => / paint |^paint/.test(x)).length, 2, 'nothing is painted twice');
});

test('killed in the middle, the test goes on from the disk: a session still running is waited for, a kept one gets its final, a lost one starts again', async t => {
  const l = lab(t, { machines: 'here=4' }); l.set('mittens-closeup-qs--opus56-m', 'hang'); l.set('turner-esseillon-qs--opus56-m', 'final'); l.set('turner-esseillon-qs--neon-m', 'hang');
  const first = l.go(), pid = n => { try { return readJson(path.join(l.out, '_locks', n, 'owner.json')).pid; } catch { return null; } };
  await until(() => fs.existsSync(path.join(l.out, 'mittens--neon-m--L4', 'run.json')) && ['turner--opus56-m--L4', 'turner--neon-m--L4', 'mittens--opus56-m--L4'].every(pid) && fs.readdirSync(path.join(l.out, '_waves')).some(w => w.startsWith('turner--opus56-m') && fs.existsSync(path.join(l.out, '_waves', w, 'run.json'))), 'the sessions to be under way');
  first.kill('SIGKILL'); await first.end;                                   // the app or terminal is gone
  for (const n of ['turner--opus56-m--L4', 'turner--neon-m--L4']) process.kill(pid(n), 'SIGKILL');   // and two of its sessions with it
  assert.equal(cellNow(l.out, { picture: 'mittens-closeup-qs', author: 'opus56-m', level: 'L4' }).state, 'running');
  const second = l.go(); await until(() => /3 to do/.test(second.text) && fs.existsSync(path.join(l.out, 'turner--neon-m--L4', 'run.json')) && fs.existsSync(path.join(l.out, 'turner--opus56-m--L4', 'run.json')), 'the two to be painted');
  l.set('go', ''); const said = await second.end; assert.match(said, /nothing is left to paint/);
  const paints = (p, a) => l.log().filter(x => x.startsWith(`paint ${p}`) && x.includes(` ${a} `)).map(x => x.split(' ').at(-1));
  assert.deepEqual(paints('mittens', 'opus56-m'), ['new'], 'the session that went on was not started twice');
  assert.deepEqual(paints('turner', 'opus56-m'), ['new', 'from'], 'the one that had handed in: only its final');
  assert.deepEqual(paints('turner', 'neon-m'), ['new', 'new'], 'the one that was cut off: again from the start');
});

test('a machine failure is tried again and given up after its tries; a provider out of usage rests its model until a preflight passes', async t => {
  const l = lab(t); l.set('mittens-closeup-qs--opus56-m', 'broken'); l.set('turner-esseillon-qs--neon-m', 'refused');
  const said = await l.go().end;
  assert.deepEqual(l.left().map(x => x.name), ['mittens--opus56-m--L4']); assert.match(l.left()[0].why, /look\(s\) lost on the machine/);
  assert.equal(fs.readdirSync(path.join(l.out, '_failed')).filter(f => f.startsWith('mittens--opus56-m--L4--')).length, 2);
  assert.equal(l.log().filter(x => x.startsWith('preflight') && x.includes('neon-m')).length, 2, 'asked again after the refusal'); assert.match(said, /turner--neon-m--L4: clean/);
});

test('a render machine that cannot be reached is waited for, this Mac goes on, and a kept final stays with its machine', async t => {
  const l = lab(t, { machines: 'here=1,mini=1' }), vm = path.join(l.dir, 'vm'), cli = path.join(l.dir, 'vm-cli'), down = path.join(l.dir, 'down');
  fs.writeFileSync(cli, `#!/bin/sh\n[ -f ${down} ] && { echo "connect to host mini port 22: Operation timed out" >&2; exit 255; }\necho TREE=${versionAt('HEAD').painter}00; echo "/dev/disk1 1 1 99999999 1% /"\n`, { mode: 0o755 });
  const f = path.join(l.out, 'test.json'), doc = readJson(f); Object.assign(doc.env, { UNPAINT_VM_CLI: cli, UNPAINT_VM_REPO: vm }); fs.writeFileSync(f, JSON.stringify(doc)); fs.writeFileSync(down, '');
  // a session of the mini that had handed in when everything stopped
  const kept = path.join(l.out, '_kept', `mittens--opus56-m--L4--${Date.now()}`); fs.mkdirSync(kept, { recursive: true }); fs.writeFileSync(path.join(kept, 'where.json'), '{"machine":"mini"}');
  const go = l.go(); await until(() => ['mittens--neon-m--L4', 'turner--neon-m--L4', 'turner--opus56-m--L4'].every(n => fs.existsSync(path.join(l.out, n, 'run.json'))), 'this Mac to paint its three');
  assert.match(go.text, /mini cannot be reached/); assert.ok(!l.log().some(x => / mini /.test(x))); fs.rmSync(down);
  assert.match(await go.end, /nothing is left to paint/); assert.deepEqual(l.log().filter(x => / mini /.test(x)), ['paint mittens-closeup-qs opus56-m mini from']);
});

test('the file DIR/machines rests a machine while the test runs', async t => {
  const l = lab(t); fs.writeFileSync(path.join(l.out, 'machines'), 'here=0'); const go = l.go(); await until(() => /to do/.test(go.text), 'the start'); await wait(400);
  assert.equal(l.log().filter(x => !x.startsWith('preflight')).length, 0); fs.writeFileSync(path.join(l.out, 'machines'), 'here=2'); assert.match(await go.end, /nothing is left to paint/);
});

test('quick is the core five once at L4; full adds the other ten, a second try and L2; a second try has a name of its own', async () => {
  const quick = cellsOf({ kind: 'quick', models: ['opus56-m', 'neon-m'] }), full = cellsOf({ kind: 'full', models: ['opus56-m'] });
  assert.equal(quick.length, 10); assert.equal(full.length, 35); assert.deepEqual([...new Set(full.map(c => `${c.level} ${c.try}`))], ['L4 1', 'L4 2', 'L2 1']);
  const { cellName } = await import('./rebench.mjs'); assert.equal(new Set(full.map(cellName)).size, 35); assert.equal(cellName(full.find(c => c.try === 2)).slice(-4), '--t2');
  assert.throws(() => cellsOf({ kind: 'quick', models: ['nobody'] }), /not in harness\/authors.json/);
});

test('another painter, brief or studies is refused; machines are read; a render machine gets a gate and a job folder of its own', () => {
  const was = { commit: 'abcdef123456', painter: 'p1', brief: 'b1', studies: { cat: 's1' } };
  assert.equal(pinFault(was, { ...was, studies: { cat: 's1', dog: 's9' } }), null);
  assert.match(pinFault(was, { ...was, painter: 'p2' }), /painter p1 \(commit abcdef12\) and this checkout has p2/); assert.match(pinFault(was, { ...was, studies: { cat: 's2' } }), /other studies of cat/);
  assert.deepEqual([...readMachines('here=3, mini=1')], [['here', 3], ['mini', 1]]); assert.throws(() => readMachines('mini'), /write here=3,mini=1/);
  const here = envOn('here', '/o', { UNPAINT_VM_REPO: '/r/x', CLAUDE_X: '1' }), vm = envOn('mini', '/o', { UNPAINT_VM_REPO: '/r/x' });
  assert.equal(here.UNPAINT_RENDER_BACKEND, 'local'); assert.equal(here.UNPAINT_VM_ID, undefined); assert.equal(here.CLAUDE_X, undefined);
  assert.equal(vm.UNPAINT_VM_ID, 'mini'); assert.equal(vm.UNPAINT_GPU_GATE_DIR, '/o/_gate/mini'); assert.equal(vm.UNPAINT_VM_JOBS, '/r/x/work/vm-jobs');
});

test('the runs of a folder carry the painter, brief and studies they were made with; folders set aside are left out', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runs-in-')), put = (d, more = {}) => { fs.mkdirSync(path.join(dir, d, 'plate'), { recursive: true }); fs.writeFileSync(path.join(dir, d, 'plate', 'painting.png'), d); fs.writeFileSync(path.join(dir, d, 'run.json'), JSON.stringify({ mode: 'paint', subject: { id: 'cat' }, author: { key: 'opus56-m', name: 'Opus', level: 'L4', session: { ended: 'done', exit: 0, toolCallsTotal: 1, looks: [], submitted: {} } }, code: { commit: COMMIT }, studies: [{ sha256: 'a' }], results: { painting: 'x', backend: { backend: 'gpu', fallback: false } }, ...more })); };
  try {
    put('a'); put('sub/b', { studies: [{ sha256: 'b' }] }); put('_failed/c'); put('d', { code: { commit: COMMIT, dirty: true } }); fs.writeFileSync(path.join(dir, 'sub', 'run.json'), JSON.stringify({ schema: 'unpaint-paint/grid@1', mode: 'paint' }));
    const r = runsIn([dir]); assert.deepEqual(r.map(x => path.basename(x.folder)), ['a', 'd', 'b']); const by = n => r.find(x => path.basename(x.folder) === n);
    assert.equal(by('a').painter, versionAt('HEAD').painter); assert.equal(by('a').status, 'clean'); assert.notEqual(by('a').studies, by('b').studies); assert.match(by('d').painter, /^unknown .*with changes/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a run another script paints is taken in while it goes on: running, stopped and blind sessions are told apart', () => {
  // laid out as <model>/<picture>, as the lead's scripts do; a session without a record is known by its path
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'taken-in-'))), cat = 'mittens-closeup-qs', put = (d, files) => { for (const [f, x] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, d, f)), { recursive: true }); fs.writeFileSync(path.join(dir, d, f), typeof x === 'string' ? x : JSON.stringify(x)); } };
  const refused = [{ event: 'init', init: { cwd: '/t/unpaint-session-a' } }, { event: 'step_update', step_update: { step_index: 4, state: 'ERROR', step_type: 'tool', tool_name: 'read_file', tool_info: { parameters: { Path: '/t/unpaint-session-a/looks/2/beside.png' }, error: { message: 'open /t/unpaint-session-a/looks/2/beside.png: operation not permitted' } } } }].map(x => JSON.stringify(x)).join('\n');
  const record = (key, more = {}) => ({ mode: 'paint', subject: { id: cat }, code: { commit: COMMIT }, studies: [{ sha256: 's' }], author: { key, name: key, level: 'L4', cli: key === 'neon-m' ? 'agy' : 'claude', session: { ended: 'done', exit: 0, toolCallsTotal: 3, looks: [{}], submitted: {} } }, results: { painting: 'x', backend: { backend: 'gpu', fallback: false } }, runStatus: { status: 'clean', reasons: [] }, ...more });
  try {
    put(`opus56-m/${cat}`, { 'author/looks.jsonl': '{"look":1}\n{"request":"look"}\n{"look":2}\n' });
    put(`neon-m/${cat}-blind-1223`, { 'author/S.out.txt': refused });
    put(`neon-m/${cat}`, { 'run.json': record('neon-m'), 'author/S.out.txt': refused, 'plate/painting.png': 'p' });     // the harness that ran it called it clean
    put(`haiku55-m/${cat}`, { 'run.json': record('haiku55-m'), 'plate/painting.png': 'p' });
    put(`sonnet56-m/${cat}`, { 'run.json': record('sonnet56-m', { results: null, finalNotPainted: true, failure: 'the final was not painted: the run stopped while it was being painted' }) });
    put('notes/author', { x: 'y' });
    const ps = ['opus56-m', 'sonnet56-m'].map(a => `node harness/cli.mjs ${cat} paint --author ${a} --level L4 --work session --jobs 6 --out ${dir}/${a}/${cat}`).join('\n');
    const rows = runsIn([dir], undefined, ps), by = f => rows.find(r => r.folder === path.join(dir, f)); assert.equal(rows.length, 5);
    assert.deepEqual([by(`opus56-m/${cat}`).status, by(`opus56-m/${cat}`).level, by(`opus56-m/${cat}`).looks], ['running', 'L4', 2]);
    assert.deepEqual([by(`neon-m/${cat}-blind-1223`).status, by(`neon-m/${cat}-blind-1223`).picture], ['stopped', cat]); assert.match(by(`neon-m/${cat}-blind-1223`).reasons.join(), /refused its pictures \(looks\/2\/beside\.png\)/);
    assert.equal(by(`neon-m/${cat}`).status, 'machine failure', 'blind whatever its record says'); assert.equal(by(`haiku55-m/${cat}`).status, 'clean');
    assert.deepEqual([by(`sonnet56-m/${cat}`).status, by(`sonnet56-m/${cat}`).failure], ['running', null], 'its final is being painted');
    assert.equal(runsIn([dir], undefined, '').find(r => r.author === 'sonnet56-m').status, 'machine failure', 'the same record with nobody painting it');
    // and a test takes its finished sessions as done, the blind one not
    const cells = cellsOf({ kind: 'quick', models: ['neon-m', 'haiku55-m'], pictures: [cat] }), test = { have: [dir], pins: { ...versionAt('HEAD'), studies: { [cat]: rows.find(r => r.author === 'haiku55-m').studies } } };
    assert.deepEqual([...keptElsewhere(test, cells, () => true).keys()], ['mittens--haiku55-m--L4']); assert.equal(keptElsewhere({ ...test, pins: { ...test.pins, painter: 'p2' } }, cells, () => true).size, 0);
    assert.equal(keptElsewhere({ ...test, same: ['p2', versionAt('HEAD').painter], pins: { ...test.pins, painter: 'p2' } }, cells, () => true).size, 1, 'a painter that was found to paint alike');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('two copies started at the same moment: one drives, and nothing is prepared or painted twice', async t => {
  for (let i = 0; i < 4; i++) {
    const l = lab(t, { machines: 'here=4' }), said = await Promise.all([l.go(), l.go(), l.go()].map(c => c.end)), log = l.log();
    assert.equal(said.filter(x => /already running/.test(x)).length, 2, said.join('\n---\n')); assert.equal(said.filter(x => /nothing is left to paint/.test(x)).length, 1);
    assert.equal(log.filter(x => x.startsWith('prepare')).length, 2); assert.equal(log.filter(x => x.startsWith('paint')).length, 4);
  }
});

test('a model that answers in words and paints nothing has failed by itself and is not asked again; a limit said in the transcript rests the model', async t => {
  const l = lab(t, { tries: 1 }); l.set('mittens-closeup-qs--opus56-m', 'declined'); l.set('turner-esseillon-qs--neon-m', 'limit');
  assert.match(await l.go().end, /nothing is left to paint/);
  assert.equal(readJson(path.join(l.out, 'mittens--opus56-m--L4', 'run.json')).runStatus.status, 'model failure'); assert.equal(l.log().filter(x => x.startsWith('paint mittens-closeup-qs opus56-m')).length, 1);
  assert.equal(l.log().filter(x => x.startsWith('paint turner-esseillon-qs neon-m')).length, 2); assert.equal(l.log().filter(x => x.startsWith('preflight') && x.includes('neon-m')).length, 2, 'asked again before the second session');
});

test('a painting without its record, or a record without its painting, is the machine\'s loss and is said', () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'half-'))), cat = 'mittens-closeup-qs', put = (f, x) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), typeof x === 'string' ? x : JSON.stringify(x)); };
  const record = (key, more = {}) => ({ mode: 'paint', started: '2', subject: { id: cat }, code: { commit: COMMIT }, studies: [{ sha256: 's' }], author: { key, name: key, level: 'L4', cli: 'claude', session: { ended: 'done', exit: 0, toolCallsTotal: 3, looks: [{}], submitted: {} } }, results: { painting: 'x', backend: { backend: 'gpu', fallback: false } }, ...more });
  try {
    put(`opus56-m/${cat}/plate/painting.png`, 'p');                                                       // no record and no author folder
    put(`sonnet56-m/${cat}/plate/painting.png`, 'p'); put(`sonnet56-m/${cat}/author/looks.jsonl`, ''); put(`sonnet56-m/${cat}/run.json`, '{"mode":"pai');   // cut off while it was written
    put(`haiku55-m/${cat}/run.json`, record('haiku55-m'));                                                 // the painting is gone
    put(`neon-m/${cat}/run.json`, record('neon-m', { results: {}, failure: 'nothing handed in' }));        // the model's own
    const rows = runsIn([dir], undefined, ''), by = a => rows.find(r => r.author === a); assert.equal(rows.length, 4);
    for (const a of ['opus56-m', 'sonnet56-m']) { assert.equal(by(a).status, 'stopped'); assert.match(by(a).reasons.join(), /painting is there and its record \(run\.json\) is not/); }
    assert.equal(by('haiku55-m').status, 'machine failure'); assert.match(by('haiku55-m').reasons.join(), /painting is not there/); assert.equal(by('neon-m').status, 'model failure');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a folder set aside is named so; a model\'s failure stays counted under any name, and the first try is the one that stands', () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aside-'))), cat = 'mittens-closeup-qs', put = (f, x) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), typeof x === 'string' ? x : JSON.stringify(x)); };
  const record = (key, started, more = {}) => ({ mode: 'paint', started, subject: { id: cat }, code: { commit: COMMIT }, studies: [], author: { key, name: key, level: 'L4', cli: 'claude', session: { ended: 'done', exit: 0, toolCallsTotal: 3, looks: [{}], submitted: {} } }, results: { painting: 'x', backend: { backend: 'gpu', fallback: false } }, ...more });
  try {
    put(`opus56-m/${cat}/run.json`, record('opus56-m', '2')); put(`opus56-m/${cat}/plate/painting.png`, 'p');
    put(`opus56-m/${cat}-stopped-1798089000/run.json`, record('opus56-m', '1', { results: {}, failure: 'nothing handed in' }));
    put(`neon-m/${cat}-lostlook-1223/author/looks.jsonl`, '{"look":1}\n{"notPainted":"the painter ended with exit 1 before the sheet was dry"}\n'); put(`neon-m/${cat}-lostlook-1223/author/look-paints/2-1.log`, 'GpuDeviceError: GPU device error: device lost (unknown)');
    put(`neon-m/${cat}/author/looks.jsonl`, '{"look":1}\n{"notPainted":"the painter ended with exit 1 before the sheet was dry"}\n'); put(`neon-m/${cat}.log`, "[x] look 2: the machine's GPU did not start (try 1 of 3); painted again in 60 s, nothing counted\n");
    const rows = runsIn([dir], undefined, `node harness/cli.mjs ${cat} paint --author neon-m --out ${dir}/neon-m/${cat}`), by = f => rows.find(r => r.folder === path.join(dir, f));
    assert.deepEqual(rows.map(r => [path.basename(r.folder) !== cat, r.setAside]).filter(([a, b]) => a !== b), []);
    assert.equal(by(`opus56-m/${cat}-stopped-1798089000`).status, 'model failure'); assert.match(by(`neon-m/${cat}-lostlook-1223`).reasons.join(), /look lost on the machine/); assert.deepEqual(by(`neon-m/${cat}-lostlook-1223`).gpu, ['look 1 lost']);
    assert.match(by(`neon-m/${cat}`).reasons.join(), /look lost on the machine.*stop it and run it again/); assert.deepEqual(by(`neon-m/${cat}`).gpu, ['look 2 painted again']);
    const cells = cellsOf({ kind: 'quick', models: ['opus56-m'], pictures: [cat] }), kept = keptElsewhere({ have: [dir], pins: { ...versionAt('HEAD'), studies: { [cat]: rows.find(r => r.author === 'opus56-m').studies } } }, cells, () => true);
    assert.equal([...kept.values()][0].status, 'model failure', 'a second try does not replace the first');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
