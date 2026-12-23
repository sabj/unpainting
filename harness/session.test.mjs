import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { levelOf, handedAt, OWN_SCRIPT_ONLY } from './levels.mjs';
import { shapesHanded, checkWithheld, WITHHELD, autoHanded, AUTO_GIVEN_FOLDER } from './level4.mjs';
import { checkAuthored } from './author.mjs';
import { planStudyWashes } from '../src/planner/coarse/study-washes.mjs';
import { planScriptWashes } from '../src/planner/script/script-washes.mjs';
import { BOX, boxPigment } from '../src/palette/box.mjs';
import sharp from 'sharp';
import { DEFAULT_LOOKS, DEFAULT_WALL_MINUTES, DEFAULT_STEPS, forLevel, writeSession, sessionServer, ledgerLooks, ledgerShowings, ledgerSees, safeRead, safeWrite, finalChoice, cleanEnv, seatbelt, sessionCall, readTranscript, transcriptFile, reachedOutside, ownFolderOf, ownPictures, runSession } from './session.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'paint-session-test-'));
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
// a session's folder: at a level (levels.mjs: no level is handed the code's plan), or by default the preflight's folder,
// which still holds the code's plan in auto/ to check the tools with (codePlan true)
function folder({ looks = 2, minutes = 85, handed = [], level = null, codePlan: plan = null, realSize = null } = {}) {
  const dir = tmp(); fs.mkdirSync(path.join(dir, 'inputs')); fs.writeFileSync(path.join(dir, 'inputs/source.png'), PNG); fs.writeFileSync(path.join(dir, 'inputs/study_2.png'), PNG);
  const codePlan = plan ?? (level ? levelOf(level).codePlan : true);
  const out = writeSession({ dir, packet: { files: ['inputs/source.png', 'inputs/study_2.png'], brief: 'HOW TO WRITE A SCRIPT' }, sheet: { widthMm: 280, heightMm: 186.7 }, realSize, medium: 'pencil (graphite)', codePlan,
    ...(codePlan ? { auto: { picture: PNG, washesText: 'AUTO WASHES', plan: { summary: { washes: 3 }, washes: [] }, toEdit: { format: 'plan-edit 1', of: 'abc', washes: [] } }, settings: [{ set: 'floors', now: '6,4,2', meaning: 'the least shape' }] } : {}), forms: [{ id: 2, name: 'cat face', kind: 'face', boxMm: [1, 2, 3, 4] }], formsIds: path.join(dir, 'inputs/source.png'),
    looks, wallMinutes: minutes, handed, briefFile: path.join(HERE, 'SESSION-BRIEF.md'), readmeFile: path.join(HERE, 'SESSION-README.md'), drawing: { listing: { format: 'lines 1', strokes: [] }, picture: PNG } });
  return { dir, ledger: path.join(tmp(), 'looks.jsonl'), codePlan, ...out };
}
const compiled = n => ({ ok: true, summary: { shapes: 10, washes: 20 + n, strokes: 100, widestBrushMm: 17 }, rows: [{ n: 1 }], numbersText: 'NUMBERS', picture: PNG, marked: { forms: 1, washes: 0 } });
// a look's painting as the painter's side hands it back: the dried sheet, the stages, the numbers measured on it
const looked = async () => ({ ok: true, picture: PNG, stages: PNG, planPicture: PNG, numbersText: 'DRIED NUMBERS', marked: { forms: 2, washes: 0 }, painted: { cells: 543, fullCells: 1086, seconds: 240, backend: { backend: 'gpu', fallback: false } } });
const put = (dir, choice) => fs.writeFileSync(path.join(dir, 'choice.json'), JSON.stringify(choice));
let seq = 0;
async function ask(dir, server, cmd) { fs.writeFileSync(path.join(dir, '.requests', `${Date.now() % 1e9}-${++seq}.req`), cmd); await server.tick(); const f = fs.readdirSync(path.join(dir, '.requests')).filter(x => x.endsWith('.ans')).map(x => path.join(dir, '.requests', x)).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs || b.localeCompare(a)); const all = f.map(x => fs.readFileSync(x, 'utf8')); for (const x of f) fs.rmSync(x); return all[0]; }

test('the preflight\'s folder holds the task, the tools, the code planner\'s plan and a choice that changes nothing', () => {
  const { dir, prompt } = folder({ looks: 4 });
  try {
    for (const f of ['TASK.md', 'README.md', 'choice.json', 'unpaint', 'own-script-brief.md', 'auto/plan.png', 'auto/washes.txt', 'auto/plan.json', 'auto/settings.json', 'inputs/forms-ids.png', 'inputs/forms.json']) assert.ok(fs.existsSync(path.join(dir, f)), f);
    const filled = fs.readFileSync(path.join(dir, 'README.md'), 'utf8');
    assert.doesNotMatch(filled, /WAIT_MINUTES|TOOL_MINUTES/, 'the waiting minutes are filled in');
    assert.match(filled, /at most \d+ minutes/);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'choice.json'), 'utf8')), { kind: 'settings', settings: {}, why: '' });
    assert.match(prompt, /`280` by `186.7` mm/); assert.match(prompt, /Steps: `1000` of your tool calls/); assert.match(prompt, /Time: 85 minutes on the clock for the whole try, replies\s+and looks included/); assert.match(prompt, /you are allowed to make mistakes/); assert.match(prompt, /you may do it `20` times/); assert.doesNotMatch(prompt, /\bmust\b|\bnever\b|ROUNDS ONLY|sent back/); assert.match(prompt, /No score is ever shown/); assert.match(prompt, /light pencil/);
    assert.doesNotMatch(prompt, /REAL_SIZE_LINE|SHEET_W|LOOKS_MOST|WALL_MINUTES|GRACE_MINUTES|REVERTS_MOST|STEPS_MOST|DRAWING_NOTE/);
    const readme = fs.readFileSync(path.join(dir, 'README.md'), 'utf8');
    assert.match(readme, /`inputs\/source.png`: the SUBJECT/); assert.match(readme, /`inputs\/study_2.png`: STUDY 2/); assert.match(readme, /\| `\.\/unpaint look` \|.*\| its cost in look units, of 4 for this try \(the benchmark's budget\) \|/); assert.doesNotMatch(readme, /INPUT_LIST|SHEET_W|LOOKS_MOST|REVERTS_MOST/); assert.match(readme, /"own": \[/); assert.match(readme, /`"medium": "pencil"`, `"pen"` or `"none"` beside your script/); assert.match(readme, /`"ink": "waterproof"` or `"soluble"` beside your script/);
    assert.ok(fs.statSync(path.join(dir, 'unpaint')).mode & 0o100, 'the command can be run');
    assert.ok(!fs.existsSync(path.join(dir, 'auto/beside.png')) && !fs.existsSync(path.join(dir, 'auto/numbers.txt')), 'nothing at the start sets a plan against the subject: that is a look');
    assert.equal(DEFAULT_LOOKS, 3, 'three full looks\' worth of rendering, ten half-size whole looks'); assert.equal(DEFAULT_WALL_MINUTES, 360, 'the most a session may run');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a plan answers with counts only and looks are counted: after the last look the command refuses, and a refused choice costs nothing', async () => {
  const { dir, ledger } = folder({ looks: 2 }); let n = 0;
  try {
    const server = sessionServer({ lookSize: 'full', dir, ledger, look: looked, looks: 2, wallMinutes: 85, checkScript: s => { if (!s.passages) throw new Error('painting script: no passages'); return s; }, compile: async (choice) => (choice.sets.some(([k]) => k === 'bogus') ? { ok: false, error: '--set bogus: not an option' } : compiled(++n)) });
    assert.match(await ask(dir, server, 'status'), /0 of 2 rendering units spent on 0 looks, 0 of 1000 steps \(your tool calls\) taken, 0 of 20 returns to an earlier choice\. Plans made: 0\. Time: 0 of \d+ minutes on the clock\./);
    const free = await ask(dir, server, 'plan');
    assert.match(free, /^It compiles \(nothing changed\): 10 shapes, 21 washes, 100 strokes, widest wash brush 17 mm\. A look of this plan costs 1 of your [\d.]+ units left; a look of a region of your own script, its share of the sheet's area; never under 0\.05\. The price is fixed by size and share: how you paint costs nothing\. Nothing else is shown without a look\./);
    assert.deepEqual(fs.readdirSync(path.join(dir, 'plans')), [], 'a free plan leaves no data and no picture in the folder'); assert.doesNotMatch(free, /rgb|box|covers|plan\.json/);
    put(dir, { kind: 'settings', settings: { 'study1.shapes': 60 } });
    assert.match(await ask(dir, server, 'look'), /^LOOK 1 \(settings\), cost 1 unit \(the fixed price of a full-size look of the sheet\), [\d.]+ of \d+ left\. PAINTED small \(543 cells across of the final 1086\) and dried.*\n.*looks\/1\/beside\.png: your painting as it dried.*looks\/1\/stages\.png.*looks\/1\/numbers\.txt: each named form on the DRIED sheet.*2 named forms are marked !!/);
    assert.ok(fs.existsSync(path.join(dir, 'looks/1/beside.png'))); assert.ok(fs.existsSync(path.join(dir, 'looks/1/stages.png'))); assert.equal(fs.readFileSync(path.join(dir, 'looks/1/numbers.txt'), 'utf8'), 'DRIED NUMBERS'); assert.ok(fs.existsSync(path.join(dir, 'looks/1/plan.json')));
    for (const bad of [{ kind: 'plan' }, { kind: 'settings', settings: { masks: 'none' } }, { kind: 'settings', settings: { bogus: 1 } }, { kind: 'script', script: 'none.json' }]) { put(dir, bad); assert.match(await ask(dir, server, 'look'), /^REFUSED.*no look was counted/, JSON.stringify(bad)); }
    fs.writeFileSync(path.join(dir, 'script.json'), '{"palette": ["ochre"]}'); put(dir, { kind: 'script', script: 'script.json' });
    assert.match(await ask(dir, server, 'plan'), /^REFUSED, nothing was planned: painting script: no passages/);
    fs.writeFileSync(path.join(dir, 'script.json'), '{"palette": ["ochre"], "passages": [1]}');
    assert.match(await ask(dir, server, 'look'), /^LOOK 2 \(own script\), cost 1 unit/);
    fs.writeFileSync(path.join(dir, 'script.json'), '{"palette": ["ochre"], "passages": [1, 2]}');
    assert.match(await ask(dir, server, 'look'), /^NOT PAINTED, nothing was spent: this look costs 1 unit \(the whole plan, \d+ washes, the whole sheet\) and you have 0 of 2 units left/);
    assert.match(await ask(dir, server, 'plan'), /^It compiles \(own script\)/, 'planning goes on after the last look');
    assert.equal(n, 4, 'the same choice is planned once');
    const rec = await server.stop();
    assert.deepEqual(rec.looks.map(l => [l.look, l.what, l.settings]), [[1, 'settings', { 'study1.shapes': '60' }], [2, 'own script', {}]]);
    assert.equal(rec.plans.length, 6); assert.equal(rec.plans.filter(p => !p.ok).length, 1); assert.equal(rec.lastGood.choice.kind, 'script'); assert.equal(rec.good.size, 4);
    const lines = fs.readFileSync(ledger, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.equal(lines.filter(l => l.look).length, 2); assert.ok(lines.filter(l => l.request).length >= 10, 'every request is in the ledger');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a look is spent before it is delivered, and the count outlives the server', async () => {
  const { dir, ledger } = folder({ looks: 2 });
  try {
    const mk = () => sessionServer({ lookSize: 'full', dir, ledger, look: looked, looks: 2, wallMinutes: 85, checkScript: s => s, compile: async () => compiled(1) });
    // the session blocks the delivery of the numbers with a folder that cannot be replaced by a file write alone, and
    // points the picture at a file outside its folder: the look is counted all the same, and nothing outside is written
    const outside = path.join(path.dirname(ledger), 'host-file.txt'); fs.writeFileSync(outside, 'HOST');
    fs.mkdirSync(path.join(dir, 'looks/1/numbers.txt/deep'), { recursive: true }); fs.symlinkSync(outside, path.join(dir, 'looks/1/beside.png'));
    const a = mk(); assert.match(await ask(dir, a, 'look'), /^LOOK 1 \(/);
    assert.equal(fs.readFileSync(outside, 'utf8'), 'HOST', 'a link in the folder is replaced, never written through'); assert.ok(fs.lstatSync(path.join(dir, 'looks/1/beside.png')).isFile()); assert.equal(fs.readFileSync(path.join(dir, 'looks/1/numbers.txt'), 'utf8'), 'DRIED NUMBERS');
    assert.equal(ledgerLooks(ledger).length, 1); await a.stop();
    // a delivery that fails outright still leaves the look spent
    fs.rmSync(path.join(dir, 'looks'), { recursive: true }); fs.symlinkSync(path.dirname(ledger), path.join(dir, 'looks'));
    const b = mk(); assert.match(await ask(dir, b, 'status'), /1 of 2 rendering units spent/, 'a new server goes on from the ledger');
    assert.match(await ask(dir, b, 'look'), /^LOOK 2 \(/); assert.ok(!fs.existsSync(path.join(path.dirname(ledger), '2')), 'looks/ as a link is replaced by a real folder');
    // the same look again renders nothing and costs nothing; a changed choice would cost a unit that is not left
    assert.match(await ask(dir, b, 'look'), /^LOOK 3 \(nothing changed\), cost 0 units \(looked at before: nothing was rendered\), 0 of 2 left/);
    put(dir, { kind: 'settings', settings: { 'study1.shapes': 61 } });
    assert.match(await ask(dir, b, 'look'), /^NOT PAINTED, nothing was spent: this look costs 1 unit \(the whole plan, \d+ washes, the whole sheet\) and you have 0 of 2 units left/); await b.stop();
    assert.match(await ask(dir, mk(), 'look'), /^NOT PAINTED, nothing was spent/, 'what was spent outlives the server');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a look is a real painting: one that fails or leaves the GPU costs no look; one painted is counted, kept outside the folder, and the same choice is painted once', async () => {
  const { dir, ledger } = folder({ looks: 3 }), keep = path.join(path.dirname(ledger), 'kept'); let paints = 0, fail = 'the painting did not stay on the GPU (backend cpu, fallback true), so it is not shown';
  try {
    const seenArgs = [];
    const server = sessionServer({ lookSize: 'full', dir, ledger, keep, looks: 3, wallMinutes: 85, checkScript: s => s, compile: async () => compiled(1),
      look: async (choice, script, at, edit, got) => { seenArgs.push({ kind: choice.kind, at, compiled: got.ok }); if (fail) return { ok: false, error: fail }; paints++; return looked(); } });
    // the painter fell back to the CPU: nothing is shown, nothing is counted, and the ledger says why
    const refused = await ask(dir, server, 'look');
    assert.match(refused, /^NOT PAINTED, no look was counted: the painting did not stay on the GPU/); assert.match(refused, /0 of 3 rendering units spent/);
    assert.ok(!fs.existsSync(path.join(dir, 'looks/1')), 'nothing of a failed painting reaches the folder'); assert.equal(ledgerLooks(ledger).length, 0);
    assert.ok(fs.readFileSync(ledger, 'utf8').includes('"notPainted"'));
    // painted: the look is counted, delivered, and kept outside the folder with the choice as it was looked at
    fail = null; fs.writeFileSync(path.join(dir, 'script.json'), '{"palette": ["ochre"], "passages": [1]}'); put(dir, { kind: 'script', script: 'script.json', why: 'mine' });
    assert.match(await ask(dir, server, 'look'), /^LOOK 1 \(own script\), cost 1 unit \(the fixed price of a full-size look of the sheet\), [\d.]+ of \d+ left\. PAINTED small/);
    assert.deepEqual(seenArgs.at(-1), { kind: 'script', at: { plan: 2, look: 1 }, compiled: true }, 'the look paints the compiled choice');
    for (const f of ['choice.json', 'script.json', 'beside.png', 'stages.png', 'numbers.txt', 'look.json']) assert.ok(fs.existsSync(path.join(keep, '1', f)), `kept outside the folder: ${f}`);
    assert.equal(JSON.parse(fs.readFileSync(path.join(keep, '1', 'look.json'), 'utf8')).painted.backend.fallback, false);
    assert.equal(JSON.parse(fs.readFileSync(path.join(keep, '1', 'script.json'), 'utf8')).passages.length, 1);
    // the same look again shows the same sheet: nothing is rendered and nothing is spent
    assert.match(await ask(dir, server, 'look'), /^LOOK 2 \(own script\), cost 0 units \(looked at before: nothing was rendered\), 2 of 3 left/); assert.equal(paints, 1);
    // a changed choice is painted, and costs
    fs.writeFileSync(path.join(dir, 'script.json'), '{"palette": ["ochre"], "passages": [1, 2]}');
    assert.match(await ask(dir, server, 'look'), /^LOOK 3 \(/); assert.equal(paints, 2);
    assert.match(await ask(dir, server, 'cost'), /^This look would cost 1 unit \(the whole plan, \d+ washes, the whole sheet\)\. You have 1 of 3 units left\. Nothing was painted and nothing was spent\. \(You have already looked at exactly this/);
    fs.writeFileSync(path.join(dir, 'script.json'), '{"palette": ["ochre"], "passages": [1, 2, 3]}'); assert.match(await ask(dir, server, 'look'), /^LOOK 4 \(/); assert.equal(paints, 3);
    fs.writeFileSync(path.join(dir, 'script.json'), '{"palette": ["ochre"], "passages": [1, 2, 3, 4]}');
    assert.match(await ask(dir, server, 'look'), /^NOT PAINTED, nothing was spent: this look costs 1 unit \(the whole plan, \d+ washes, the whole sheet\) and you have 0 of 3 units left/); assert.equal(paints, 3, 'no painting is started for a look that cannot be paid for');
    const rec = await server.stop();
    assert.deepEqual(rec.looks.map(l => [l.look, l.cost]), [[1, 1], [2, 0], [3, 1], [4, 1]]); assert.deepEqual(rec.lookUnits, { spent: 3, budget: 3 }); assert.equal(rec.budgetReached.what, '3 rendering units'); assert.equal(rec.looks[0].painted.cells, 543);
    // the free plan stays compile-only
    assert.match(await ask(dir, sessionServer({ lookSize: 'full', dir, ledger, keep, look: looked, looks: 3, wallMinutes: 85, checkScript: s => s, compile: async () => compiled(1) }), 'plan'), /^It compiles \(own script\).*Nothing else is shown without a look\./);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(path.dirname(ledger), { recursive: true, force: true }); }
});

test('time is not a budget: a look that waits an hour costs nothing of it; the far safety stop cuts a session off and marks it so', async () => {
  const { dir, ledger } = folder({ looks: 5, minutes: 360 }); let clock = 1000;
  try {
    const server = sessionServer({ lookSize: 'full', dir, ledger, looks: 5, wallMinutes: 360, graceMinutes: 10, now: () => clock, checkScript: s => s, compile: async () => compiled(1), look: async () => { clock += 60 * 60000; return looked(); } });
    server.begin();
    assert.match(await ask(dir, server, 'look'), /^LOOK 1 \(/); assert.equal(server.over(), false);
    assert.match(await ask(dir, server, 'status'), /1 of 5 rendering units spent on 1 look, 0 of 1000 steps[\s\S]*Time: \d+ of 360 minutes on the clock\./);
    clock += 300 * 60000; put(dir, { kind: 'settings', settings: { 'study1.shapes': 70 } });
    assert.equal(server.wallSeconds(), 21600); assert.equal(server.over(), false, 'the safety stop is reached, and the session has its minutes to hand in');
    const refused = await ask(dir, server, 'look');
    assert.match(refused, /^NOT PAINTED, no look was counted: the benchmark's resource budget for this try is reached \(the safety stop \(360 minutes on the clock\)\)/); assert.match(refused, /Hand in what you have now.*The session is ended 10 minutes after the safety stop/);
    assert.match(await ask(dir, server, 'plan'), /^It compiles \(settings\)[\s\S]*THE BENCHMARK'S RESOURCE BUDGET IS REACHED/, 'the hand-in can still be checked');
    clock += 10 * 60000; assert.equal(server.over(), true);
    const rec = await server.stop();
    assert.deepEqual(rec.budgetReached, { what: 'the safety stop (360 minutes on the clock)', safetyStop: true, atWallMinutes: 360, looks: 1, lookUnits: 1, steps: 0 }); assert.ok(rec.waitSeconds >= 3600, 'the hour the look waited is measured apart');
    assert.ok(fs.readFileSync(ledger, 'utf8').includes('"budgetReached"'), 'reaching the stop is written down, not hidden');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('an open session reports author time and distinguishes the elapsed safety stop', async t => {
  const { dir, ledger } = folder();
  t.after(() => { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(path.dirname(ledger), { recursive: true, force: true }); });
  let clock = 1000;
  const server = sessionServer({ dir, ledger, ownMinutes: 60, wallMinutes: 180, now: () => clock,
    checkScript: s => s, compile: async () => compiled(1), look: async () => { clock += 180 * 60000; return looked(); } });
  server.begin();
  assert.match(await ask(dir, server, 'status'), /0 of 60 author minutes \(0 of 180 elapsed minutes\)/);
  assert.match(await ask(dir, server, 'look'), /^LOOK 1 \(/);
  const rec = await server.stop();
  assert.equal(rec.ownSeconds, 0);
  assert.equal(rec.budgetReached.what, 'the safety stop (180 elapsed minutes)');
});

test('steps are the model\'s tool calls: at the allowance it is asked to hand in and no look is painted; fifty steps later it is ended', async () => {
  const { dir, ledger } = folder({ looks: 5 }); let taken = 0;
  try {
    const server = sessionServer({ lookSize: 'full', dir, ledger, looks: 5, steps: 100, stepsTaken: () => taken, checkScript: s => s, compile: async () => compiled(1), look: looked });
    server.begin(); taken = 99;
    assert.match(await ask(dir, server, 'status'), /99 of 100 steps \(your tool calls\) taken/); assert.equal(server.over(), false);
    taken = 100; const refused = await ask(dir, server, 'look');
    assert.match(refused, /^NOT PAINTED, no look was counted: the benchmark's resource budget for this try is reached \(100 steps\)/); assert.match(refused, /The session is ended after 50 more steps/);
    assert.equal(server.over(), false); taken = 150; assert.equal(server.over(), true);
    const rec = await server.stop(); assert.deepEqual(rec.steps, { taken: 150, budget: 100 }); assert.equal(rec.budgetReached.what, '100 steps'); assert.equal(rec.budgetReached.safetyStop, false);
    assert.equal(DEFAULT_STEPS, 1000);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('going back to an earlier choice is counted, and past the allowed number it is refused; the hand-in is held to the same rule', async () => {
  const { dir, ledger } = folder({ looks: 9 });
  try {
    const key = c => JSON.stringify(c);
    const server = sessionServer({ lookSize: 'full', dir, ledger, looks: 9, wallMinutes: 60, reverts: 1, startKey: null, look: looked, checkScript: s => s, compile: async () => compiled(1) });
    const A = { kind: 'settings', settings: { 'study1.shapes': 60 } }, B = { kind: 'settings', settings: { 'study1.shapes': 80 } };
    put(dir, A); assert.match(await ask(dir, server, 'plan'), /^It compiles/); assert.match(await ask(dir, server, 'plan'), /^It compiles/, 'the same choice again is no return');
    put(dir, B); assert.doesNotMatch(await ask(dir, server, 'look'), /return to a choice/);
    put(dir, A); assert.match(await ask(dir, server, 'plan'), /This is a return to a choice you had left: 1 of 1 allowed\./);
    put(dir, B); const refused = await ask(dir, server, 'look');
    assert.match(refused, /^REFUSED, nothing was planned and no look was counted: this choice is one you planned before and then left, and you have gone back to an earlier choice 1 times, the most this benchmark allows \(1\)/); assert.match(refused, /change it, do not undo it/);
    assert.match(await ask(dir, server, 'status'), /1 of 1 returns to an earlier choice/);
    put(dir, { kind: 'settings', settings: { 'study1.shapes': 90 } }); assert.match(await ask(dir, server, 'plan'), /^It compiles/, 'a new choice is always taken');
    // handing in B now would be one more return: it is not taken, and the last choice that compiled is painted
    put(dir, B); const rec = await server.stop(), fin = finalChoice({ present: server.present, lastGood: rec.lastGood, good: rec.good, ended: 'done', barred: server.barred });
    assert.deepEqual(fin.choice.sets, [['study1.shapes', '90']]); assert.match(fin.submitted.note, /goes back to an earlier choice/);
    assert.deepEqual([rec.reverts.count, rec.reverts.allowed, rec.reverts.refused], [1, 1, 1]); assert.equal(rec.plans.filter(p => p.revert).length, 1); void key;
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('handed pictures: no plan until each has its line in seen.md; the lines are kept', async () => {
  const from = tmp(); fs.writeFileSync(path.join(from, 'a.jpg'), PNG); fs.writeFileSync(path.join(from, 'w.txt'), 'The sky is flat.');
  const handed = [{ folder: 'previous', title: 'This is try 2', words: 'You have painted this subject before.', files: [{ from: path.join(from, 'a.jpg'), name: 'final-beside-subject.jpg', what: 'your previous painting beside the subject', picture: true }, { from: path.join(from, 'w.txt'), name: 'teachers-words.txt', what: 'a teacher\'s words' }] },
    { folder: 'auto-painting', title: 'What the code alone made', words: 'This is what the code alone made; improve on it, change it, or discard it.', files: [{ from: path.join(from, 'a.jpg'), name: 'final-beside-subject.jpg', what: 'the automatic painting beside the subject', picture: true }] }];
  const { dir, ledger, prompt, pictures } = folder({ looks: 3, handed });
  try {
    assert.deepEqual(pictures, ['previous/final-beside-subject.jpg', 'auto-painting/final-beside-subject.jpg']);
    assert.match(prompt, /## This is try 2\n\nYou have painted this subject before\.\n\n- `previous\/final-beside-subject\.jpg`: your previous painting beside the subject\n- `previous\/teachers-words\.txt`/); assert.match(prompt, /## What the code alone made\n\nThis is what the code alone made; improve on it, change it, or discard it\./); assert.match(prompt, /Before your first plan, open each of these pictures and write one line on each into `seen\.md`/); assert.doesNotMatch(prompt, /score of|verdict|try 2 of/i);
    for (const f of [...pictures, 'previous/teachers-words.txt']) assert.ok(fs.existsSync(path.join(dir, f)), f);
    const server = sessionServer({ lookSize: 'full', dir, ledger, looks: 3, wallMinutes: 60, pictures, look: looked, checkScript: s => s, compile: async () => compiled(1) });
    assert.match(await ask(dir, server, 'plan'), /^REFUSED, nothing was planned: 2 of the pictures you were handed have no line in seen\.md yet/);
    fs.writeFileSync(path.join(dir, 'seen.md'), 'previous/final-beside-subject.jpg: my cat sits too dark against a pale wall, the ear is lost\nauto-painting/final-beside-subject.jpg: ok\n');
    assert.match(await ask(dir, server, 'look'), /^REFUSED.*1 of the pictures.*auto-painting\/final-beside-subject\.jpg/, 'a bare word is not a look at the picture');
    fs.appendFileSync(path.join(dir, 'seen.md'), '- `auto-painting/final-beside-subject.jpg`: the code\'s sheet is all hard edges and the face is cut into facets\n');
    assert.match(await ask(dir, server, 'plan'), /^It compiles/);
    const rec = await server.stop(); assert.deepEqual(rec.pictures.missing, []); assert.match(rec.pictures.said['auto-painting/final-beside-subject.jpg'], /hard edges/);
    assert.deepEqual(ownPictures(dir), [], 'handed pictures are not pictures the model made');
    assert.equal(fs.statSync(path.join(dir, 'previous', 'final-beside-subject.jpg')).mode & 0o222, 0, 'what it is handed is read-only in its folder'); assert.throws(() => fs.writeFileSync(path.join(dir, 'previous', 'teachers-words.txt'), 'x'), /EACCES/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(from, { recursive: true, force: true }); }
});

test('a choice that may spoil the painting is planned all the same, and its warnings are listed in the answer and kept', async () => {
  const { dir, ledger } = folder({ looks: 3 });
  try {
    const server = sessionServer({ lookSize: 'full', dir, ledger, looks: 3, wallMinutes: 60, look: looked, checkScript: s => s, compile: async () => compiled(1), checkTools: t => ({ record: { lines: { own: { lines: 1 } } }, said: 'Your drawing: 1 line of your own.', warnings: t.medium === 'pen' ? ['lines edit, own line 1: pencil over the dry washes sits grey on top of the paint'] : [] }) });
    fs.writeFileSync(path.join(dir, 'my-lines.json'), '{}');
    put(dir, { kind: 'settings', settings: { drawingorder: 'last' }, medium: 'pen', lines: 'my-lines.json', perForm: { 'cat face': { 'study1.clusters': 900 } } });
    const got = await ask(dir, server, 'look');
    assert.match(got, /^LOOK 1 \(settings with its choice of lines, the drawing in pen, settings per form\), cost 1 unit \(the fixed price of a full-size look of the sheet\), [\d.]+ of \d+ left\. PAINTED/);
    assert.match(got, /WARNINGS \(3; each is laid as you wrote it, and is yours to heed or ignore\):\n- "perForm", cat face: "study1\.clusters" is 900, outside the usual 2 to 64.*\n- lines edit, own line 1: pencil over the dry washes.*\n- your settings name drawingorder, and your choice also names lines or a medium of your own/);
    const rec = await server.stop(); assert.equal(rec.warningsGiven, 3); assert.equal(rec.plans[0].warnings.length, 3); assert.equal(rec.lastGood.warnings.length, 3);
    assert.equal(finalChoice({ present: server.present, lastGood: rec.lastGood, good: rec.good, ended: 'done' }).submitted.warnings.length, 3, 'what it was warned of goes with what it handed over');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the folder is not trusted: no link is followed and no request is echoed', async () => {
  const { dir, ledger } = folder(); const secret = path.join(path.dirname(ledger), 'secret.txt'); fs.writeFileSync(secret, 'SECRET-GEOMETRY');
  try {
    const server = sessionServer({ lookSize: 'full', dir, ledger, look: looked, looks: 2, wallMinutes: 85, checkScript: s => s, compile: async () => compiled(1) });
    const answers = () => fs.readdirSync(path.join(dir, '.requests')).filter(f => f.endsWith('.ans')).map(f => fs.readFileSync(path.join(dir, '.requests', f), 'utf8')).join('\n');
    fs.symlinkSync(secret, path.join(dir, '.requests/100-1.req')); fs.writeFileSync(path.join(dir, '.requests/100-2.req'), 'SECRET-IN-A-REQUEST'); fs.writeFileSync(path.join(dir, '.requests/../x.req'), 'look');
    await server.tick();
    assert.doesNotMatch(answers(), /SECRET/); assert.match(answers(), /REFUSED: a request is one of status, plan, look/);
    fs.rmSync(path.join(dir, 'choice.json')); fs.symlinkSync(secret, path.join(dir, 'choice.json'));
    assert.match(await ask(dir, server, 'look'), /^REFUSED, nothing was planned and no look was counted: choice.json must be a plain file/);
    fs.rmSync(path.join(dir, 'choice.json')); put(dir, { kind: 'script', script: 'script.json' }); fs.symlinkSync(secret, path.join(dir, 'script.json'));
    const a = await ask(dir, server, 'plan'); assert.match(a, /script.json must be a plain file/); assert.doesNotMatch(a, /SECRET/);
    fs.rmSync(path.join(dir, 'script.json')); fs.writeFileSync(path.join(dir, 'script.json'), 'SECRET not json');
    assert.doesNotMatch(await ask(dir, server, 'plan'), /SECRET/, 'a file that is not JSON is not quoted');
    fs.rmSync(path.join(dir, 'script.json')); fs.linkSync(secret, path.join(dir, 'script.json'));
    assert.match(await ask(dir, server, 'plan'), /must be a plain file/, 'a second name of a file elsewhere is refused');
    assert.equal(ledgerLooks(ledger).length, 0); await server.stop();
    assert.throws(() => safeRead(dir, '../x'), /not a path of this folder/); assert.throws(() => safeWrite(dir, 'a/../../x', 'y'), /not a path of this folder/);
    fs.symlinkSync(path.dirname(ledger), path.join(dir, 'out')); safeWrite(dir, 'out/file.txt', 'mine');
    assert.ok(!fs.existsSync(path.join(path.dirname(ledger), 'file.txt'))); assert.equal(safeRead(dir, 'out/file.txt'), 'mine');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the model\'s command writes a request and prints its answer, and time spent waiting is not the model\'s own', async () => {
  const { dir, ledger } = folder(); let clock = 0;
  try {
    const server = sessionServer({ lookSize: 'full', dir, ledger, look: looked, looks: 2, wallMinutes: 1, graceMinutes: 10, now: () => clock, checkScript: s => s, compile: async () => { clock += 600000; return compiled(1); } });
    clock = 30000; assert.equal(server.over(), false);
    fs.writeFileSync(path.join(dir, '.requests/1-1.req'), 'plan'); fs.utimesSync(path.join(dir, '.requests/1-1.req'), 1, 1); await server.tick();
    assert.equal(server.ownSeconds(), 30, 'ten minutes in the planner are measured apart from its own work, and the request\'s own date is not believed'); assert.equal(server.wallSeconds(), 630, 'and they are on the clock of the try'); assert.equal(server.over(), false, 'reached, with its minutes to hand in'); clock += 31000; assert.equal(server.over(), true);
    await server.stop();
    const live = sessionServer({ lookSize: 'full', dir, ledger, look: looked, looks: 2, wallMinutes: 85, checkScript: s => s, compile: async () => compiled(1), everyMs: 50 }); live.start();
    const out = await new Promise((res, rej) => import('node:child_process').then(cp => cp.execFile(path.join(dir, 'unpaint'), ['status'], { cwd: dir }, (e, so) => (e ? rej(e) : res(so)))));
    await live.stop(); assert.match(out, /0 of 2 rendering units spent/);
    assert.throws(() => execFileSync(path.join(dir, 'unpaint'), ['paint'], { cwd: dir, stdio: 'pipe' }), e => e.status === 2 && /usage: \.\/unpaint/.test(String(e.stdout)));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('what is painted: the choice left when it compiled, else the last that did; nothing changed is the code planner', () => {
  const c = (kind, sets = [], key = 'k') => ({ choice: { kind, sets, script: kind === 'script' ? 's.json' : null, why: 'w' }, script: kind === 'script' ? { passages: [] } : null, key });
  const unchanged = finalChoice({ present: () => c('settings'), lastGood: null, ended: 'done' });
  assert.equal(unchanged.submitted.what, 'nothing changed'); assert.deepEqual(unchanged.choice.sets, []);
  const tuned = finalChoice({ present: () => c('settings', [['floors', '8,4,2']]), lastGood: null, good: new Set(['k']), ended: 'done' });
  assert.deepEqual([tuned.submitted.kind, tuned.submitted.what, tuned.submitted.settings, tuned.submitted.note], ['settings', 'settings', { floors: '8,4,2' }, null]);
  const unplanned = finalChoice({ present: () => c('settings', [['floors', '9,9,9']], 'new'), lastGood: { ...c('settings', [['floors', '8,4,2']], 'old'), plan: 2 }, good: new Set(['old']), ended: 'done' });
  assert.deepEqual(unplanned.choice.sets, [['floors', '8,4,2']], 'a choice never planned is not painted, even when the session ended by itself'); assert.match(unplanned.submitted.note, /never planned/);
  assert.match(finalChoice({ present: () => c('script', [], 'new'), lastGood: null, ended: 'done' }).failure, /never planned/);
  const bad = finalChoice({ present: () => { throw new Error('choice.json is not JSON'); }, lastGood: { ...c('script'), plan: 3 }, ended: 'done' });
  assert.equal(bad.submitted.what, 'own script'); assert.match(bad.submitted.from, /last choice that compiled \(plan 3\)/); assert.match(bad.submitted.note, /not taken: choice.json is not JSON/);
  const cut = finalChoice({ present: () => c('settings', [['floors', '8,4,2']], 'old'), lastGood: null, good: new Set(['old']), ended: 'budget reached' });
  assert.match(cut.submitted.note, /reached the benchmark's resource budget/);
  assert.match(finalChoice({ present: () => { throw new Error('no file'); }, lastGood: null, ended: 'done' }).failure, /no earlier choice had compiled: no file/);
});

test('a session is started with a shell held to its folder; a model without a shell route is refused', () => {
  const opus = sessionCall({ key: 'opus', id: 'claude-opus-5-5', effort: 'high', cli: 'claude' }, { prompt: 'P', cwd: '/tmp/s', deny: ['/repo', '/subjects'] });
  const settings = JSON.parse(opus.args[opus.args.indexOf('--settings') + 1]);
  assert.equal(settings.sandbox.enabled, true); assert.equal(settings.sandbox.allowUnsandboxedCommands, false); assert.deepEqual(settings.permissions.deny, ['Read(//repo/**)', 'Read(//subjects/**)']);
  assert.match(opus.args[opus.args.indexOf('--allowedTools') + 1], /Bash/); assert.ok(opus.args.includes('stream-json')); assert.match(opus.closed, /can read the repository/);
  // codex cannot deny a read itself, and seatbelt profiles do not nest: the whole command runs under this harness's profile
  const astra = sessionCall({ key: 'astra', id: 'gpt-6.2-astra', effort: 'high', cli: 'codex' }, { prompt: 'P', cwd: '/tmp/s', deny: ['/repo'], images: ['/tmp/s/inputs/source.png'], home: '/home/x', tmp: '/tmp' });
  assert.equal(astra.cmd, 'sandbox-exec'); assert.deepEqual(astra.args.slice(0, 1), ['-p']); assert.equal(astra.args[2], 'codex'); assert.ok(astra.args.includes('--dangerously-bypass-approvals-and-sandbox'), 'its own sandbox is off only inside ours');
  assert.match(astra.profile, /\(deny file-read\* file-write\* \(subpath "\/repo"\) \(regex #"\/unpaint-session-"\) \(regex #"\/unpaint-bench-"\) \(regex #"\/unpaint-iso-"\) \(regex #"\/unpaint-rounds-"\) \(regex #"\/unpaint-author-"\)\)/); assert.match(astra.profile, /\(deny file-write\*\)/); assert.match(astra.profile, /\(deny network\*\)/);
  assert.ok(astra.profile.indexOf('(allow file-read* file-write* (subpath "/tmp/s"))') > astra.profile.indexOf('unpaint-session-'), 'its own folder is allowed again after the denials');
  assert.deepEqual(astra.probe('/repo/x').args.slice(-2), ['/bin/cat', '/repo/x']);
  // agy: the same profile, with loopback and a pseudo-terminal (its helper and its shell), its own prompts off inside it
  const argon = sessionCall({ key: 'argon', id: 'gemini-4-argon-high', effort: 'high', cli: 'agy' }, { prompt: 'P', cwd: '/tmp/s', deny: ['/repo'], home: '/home/x', tmp: '/tmp' });
  assert.equal(argon.cmd, 'sandbox-exec'); assert.equal(argon.args[2], 'agy'); assert.deepEqual(argon.args.slice(3, 9), ['--settings', '{"enableTerminalSandbox":false}', '-p', 'P', '--model', 'gemini-4-argon-high'], 'agy\'s own terminal sandbox is off: it cannot nest in the harness profile'); assert.ok(argon.args.includes('--dangerously-skip-permissions') && argon.args.includes('stream-json'));
  assert.match(argon.profile, /\(deny file-read\* file-write\* \(subpath "\/repo"\)/); assert.match(argon.profile, /\(subpath "\/home\/x\/\.gemini"\)/); assert.match(argon.profile, /\(allow network-bind \(local ip "localhost:\*"\)\)/); assert.match(argon.profile, /\(allow pseudo-tty\)/);
  assert.doesNotMatch(astra.profile, /localhost|pseudo-tty/, 'codex gets neither'); assert.equal(argon.serial, true); assert.deepEqual(argon.probe('/repo/x').args.slice(-2), ['/bin/cat', '/repo/x']);
  // muse: the same profile with its own sandbox off, also without a gate (the check of an author before a run), and eyes-only held when asked
  const wonder = sessionCall({ key: 'wonderfull-m', id: 'muse-wonder-full-1.0', effort: 'medium', cli: 'muse' }, { prompt: 'P', cwd: '/tmp/s', deny: ['/repo'], home: '/home/x', tmp: '/tmp' });
  assert.equal(wonder.cmd, 'sandbox-exec'); assert.deepEqual(wonder.args.slice(2, 4), ['muse', 'exec']); assert.ok(wonder.args.includes('--disable-sandbox')); assert.match(wonder.profile, /\(deny file-read\* file-write\* \(subpath "\/repo"\)/); assert.match(wonder.profile, /remote tcp "\*:443"/);
  // (muse's programs as viewersOf finds them, so this holds on a machine without muse)
  const wonderEyes = sessionCall({ key: 'wonderfull-m', id: 'muse-wonder-full-1.0', effort: 'medium', cli: 'muse' }, { prompt: 'P', cwd: '/tmp/s', deny: ['/repo'], home: '/home/x', tmp: '/tmp', eyesOnly: ['inputs/source.png'], findViewers: cli => [`/opt/${cli}/${cli}`, `/opt/${cli}/${cli}-bin-1`] });
  assert.equal(wonderEyes.eyesHeld, true); assert.match(wonderEyes.profile, /\(deny file-read-data/);
  assert.throws(() => sessionCall({ key: 'other', cli: 'ollama' }, { prompt: 'P', cwd: '/x' }), /needs a shell/);
  assert.match(seatbelt({ deny: ['/a "b'], write: ['/w'], cwd: '/c' }), /\(subpath "\/a \\"b"\)/);
  assert.deepEqual(cleanEnv({ HOME: '/h', PATH: '/bin', CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli', X_GRADE: '1', OPENAI_API_KEY: 'k', LC_ALL: 'C' }), { HOME: '/h', PATH: '/bin', OPENAI_API_KEY: 'k', LC_ALL: 'C' });
});

test('under the closed profile a session reads its own folder, never another session\'s nor the repository', { skip: process.platform !== 'darwin' && 'the profile is macOS seatbelt' }, () => {
  // real processes under the real profile (no model): the temporary folders are writable and read again after the
  // home folder is hidden, and other sessions live in them
  const tmp = fs.realpathSync(os.tmpdir()), mine = fs.mkdtempSync(path.join(tmp, 'unpaint-session-mine-')), theirs = fs.mkdtempSync(path.join(tmp, 'unpaint-session-theirs-')), attempt = fs.mkdtempSync(path.join(tmp, 'unpaint-bench-'));
  try {
    for (const d of [mine, theirs, attempt]) fs.writeFileSync(path.join(d, 'f.txt'), 'x');
    const repo = path.resolve('package.json');
    for (const hidden of [[os.homedir(), '/Users', '/Volumes'], []]) {
      const profile = seatbelt({ deny: [path.dirname(repo)], write: [tmp, '/private/tmp', '/private/var/folders'], cwd: mine, local: true, gated: hidden.length > 0, hidden });
      const can = (cmd, ...a) => { try { execFileSync('sandbox-exec', ['-p', profile, cmd, ...a], { stdio: 'pipe' }); return true; } catch { return false; } };
      const how = hidden.length ? 'the home folder hidden' : 'the home folder not hidden';
      assert.equal(can('/bin/cat', path.join(mine, 'f.txt')), true, `its own file is read (${how})`);
      assert.equal(can('/usr/bin/touch', path.join(mine, 'new.txt')), true, `its own folder is written (${how})`);
      assert.equal(can('/bin/cat', path.join(theirs, 'f.txt')), false, `another session's file is not read (${how})`);
      assert.equal(can('/usr/bin/touch', path.join(theirs, 'new.txt')), false, `another session's folder is not written (${how})`);
      assert.equal(can('/bin/cat', path.join(attempt, 'f.txt')), false, `a level 1 attempt's file is not read (${how})`);
      assert.equal(can('/bin/cat', repo), false, `a file of the repository is not read (${how})`);
    }
  } finally { for (const d of [mine, theirs, attempt]) fs.rmSync(d, { recursive: true, force: true }); }
});

test('codex, like claude, may write zsh\'s here-document files: a `cat <<EOF` in its shell works in an isolated session, and nothing else of /private/tmp opens', { skip: process.platform !== 'darwin' && 'the profile is macOS seatbelt' }, () => {
  // zsh keeps a here document in /tmp/zshXXXXXX (its TMPPREFIX, not TMPDIR): an isolated session's temporary folder is its own
  const tmp = fs.realpathSync(os.tmpdir()), cwd = fs.mkdtempSync(path.join(tmp, 'unpaint-session-heredoc-')), iso = fs.mkdtempSync(path.join(tmp, 'unpaint-iso-heredoc-')), home = fs.mkdtempSync(path.join(tmp, 'heredoc-home-'));
  const stray = `/private/tmp/unpaint-heredoc-test-${process.pid}.txt`;
  try {
    const call = sessionCall({ key: 'astra-m', id: 'gpt-6.2-astra', effort: 'medium', cli: 'codex' }, { prompt: 'P', cwd, deny: [path.dirname(path.resolve('package.json'))], home, sessionHome: iso });
    assert.match(call.profile, /\n\(allow file-read\* file-write\* \(regex #"\^\/private\/tmp\/zsh\[A-Za-z0-9\]\+\$"\)\)$/, 'the allowance is the last rule, by name only');
    assert.doesNotMatch(call.profile, /\(allow file-write\* [^\n]*\(subpath "\/private\/tmp"\)/, 'an isolated session is not given /private/tmp at large');
    const run = (sh, script) => execFileSync('sandbox-exec', ['-p', call.profile, sh, '-c', script], { cwd, env: { PATH: '/usr/bin:/bin', HOME: iso, ...call.env }, stdio: 'pipe', encoding: 'utf8' });
    for (const sh of ['/bin/zsh', '/bin/bash', '/bin/sh']) {
      assert.equal(run(sh, 'cat <<\'EOT\'\nhere document\nEOT'), 'here document\n', `${sh}: a here document is read`);
      assert.equal(run(sh, 'cat > script.py <<\'EOT\'\nprint(1)\nEOT\ncat script.py'), 'print(1)\n', `${sh}: a here document writes a file of the folder`);
    }
    assert.throws(() => run('/bin/sh', `echo x > ${stray}`), 'any other file of /private/tmp is still refused');
    assert.throws(() => run('/bin/sh', 'echo x > /private/tmp/zsh-not_a-heredoc'), 'a name that is not zsh\'s own is still refused');
  } finally { for (const d of [cwd, iso, home]) fs.rmSync(d, { recursive: true, force: true }); fs.rmSync(stray, { force: true }); fs.rmSync('/private/tmp/zsh-not_a-heredoc', { force: true }); }
});

test('a transcript gives the tool calls by kind, the commands, the last message and the cost', () => {
  const claude = [
    { type: 'assistant', message: { content: [{ type: 'text', text: 'looking' }, { type: 'tool_use', name: 'Read', input: { file_path: 'inputs/source.png' } }, { type: 'tool_use', name: 'Bash', input: { command: './unpaint plan' } }] } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'cd . && ./unpaint look' } }, { type: 'tool_use', name: 'Bash', input: { command: 'python3 -c "print(1)"' } }, { type: 'tool_use', name: 'Write', input: {} }] } },
    { type: 'result', result: 'I tuned the planner.', usage: { input_tokens: 10, output_tokens: 5 }, total_cost_usd: 1.5 },
  ].map(x => JSON.stringify(x)).join('\n');
  const a = readTranscript('claude', claude);
  assert.deepEqual(a.calls, { 'read file': 1, 'unpaint plan': 1, 'unpaint look': 1, shell: 1, 'write file': 1 }); assert.equal(a.text, 'I tuned the planner.'); assert.equal(a.tokens, 15); assert.equal(a.costUSD, 1.5); assert.deepEqual(a.commands, ['Read inputs/source.png', './unpaint plan', 'cd . && ./unpaint look', 'python3 -c "print(1)"']);
  // claude says its cost so far each time the session ends, and a session a background task wakes ends more than once:
  // the cost is the last report of each session (never their sum), while the tokens of each ending are its own and add up
  const ending = (session_id, total_cost_usd, cache_read_input_tokens, output_tokens) => JSON.stringify({ type: 'result', session_id, result: 'ok', usage: { input_tokens: 1, cache_read_input_tokens, output_tokens }, total_cost_usd });
  const woken = readTranscript('claude', [ending('s1', 2.0, 800, 20), ending('s1', 2.1, 100, 5), ending('s1', 3.46, 400, 10)].join('\n'));
  assert.equal(woken.costUSD, 3.46, 'three cumulative reports of one session: its cost is the last, not 7.56'); assert.equal(woken.tokens, 3 + 1300 + 35, 'each ending\'s tokens are its own'); assert.equal(woken.tokenSplit.cachedIn, 1300);
  assert.equal(readTranscript('claude', [ending('s1', 2.0, 1, 1), ending('s1', 3.0, 1, 1), ending('s2', 0.5, 1, 1), ending('s2', 0.75, 1, 1)].join('\n')).costUSD, 3.75, 'two sessions in one transcript: the last report of each');
  assert.equal(readTranscript('claude', [ending('s1', 2.0, 1, 1), ending('s1', 0.5, 1, 1), ending('s1', 0.75, 1, 1)].join('\n')).costUSD, 2.75, 'a counter begun again under the same session keeps what went before');
  const codex = [{ type: 'item.completed', item: { type: 'command_execution', command: "/bin/zsh -lc './unpaint wait'" } }, { type: 'item.completed', item: { type: 'command_execution', command: 'cat /Users/x/repo/src/painter/paint-plate.mjs' } }, { type: 'item.completed', item: { type: 'file_change' } }, { type: 'item.completed', item: { type: 'reasoning', text: 'hm' } }, { type: 'item.completed', item: { type: 'agent_message', text: 'done' } }, { type: 'turn.completed', usage: { input_tokens: 7, output_tokens: 3 } }].map(x => JSON.stringify(x)).join('\nnot json\n');
  const b = readTranscript('codex', codex);
  assert.deepEqual(b.calls, { 'unpaint wait': 1, shell: 1, 'write file': 1 }); assert.equal(b.text, 'done'); assert.equal(b.tokens, 10);
  assert.equal(reachedOutside(b.commands, ['/Users/x/repo']).length, 1); assert.deepEqual(reachedOutside(a.commands, ['/Users/x/repo']), []); assert.equal(reachedOutside(['Read /Users/x/repo/work/cache/a.json', 'ls /tmp/unpaint-session-opus-1'], ['/Users/x/repo']).length, 2);
  assert.deepEqual(reachedOutside(['cat /tmp/unpaint-session-opus-1/README.md', 'ls /tmp/unpaint-session-astra-2'], ['/Users/x/repo'], ['/tmp/unpaint-session-opus-1']), ['ls /tmp/unpaint-session-astra-2'], 'its own folder may be named; another session\'s may not');
  const own = '/private/var/folders/tm/a_b/T/unpaint-session-opus-OLJL43', kept = [`Read ${own}/inputs/source.png`, 'Read /Users/x/.claude/projects/-private-var-folders-tm-a-b-T-unpaint-session-opus-OLJL43/295f/tool-results/b.txt', `Read ${own}/auto/plan.png`];
  assert.deepEqual(reachedOutside(kept, ['/Users/x/repo'], [own]), [], 'the place its command keeps its own long tool results is its own');
  // a mistyped path to its own folder (Sonnet, 2026-12-12: '_' typed as '-' in the parent) is still its own; another's is not
  assert.deepEqual(reachedOutside([`Read /private/var/folders/tm/a-b-T/unpaint-session-opus-OLJL43/looks/1/beside.png`, 'ls /tmp/unpaint-session-opus-OLJL43x', 'cat /Users/x/repo/a'], ['/Users/x/repo'], [own]), ['ls /tmp/unpaint-session-opus-OLJL43x', 'cat /Users/x/repo/a']);
  assert.equal(ownFolderOf(kept), own); assert.equal(ownFolderOf(['ls']), null);
  // an author key with a hyphen (the -m models) names its folder as well
  for (const key of ['neon-m', 'sonnet-m', 'argon-m']) { const f = `/private/var/folders/tm/a_b/T/unpaint-session-${key}-Ab3dE9`; assert.equal(ownFolderOf([`Read ${f}/inputs/source.png`, `ls ${f}/mine`]), f, key); }
});

test('pictures the model made itself are found, and the clock ends a session', async () => {
  const { dir } = folder();
  try {
    fs.mkdirSync(path.join(dir, 'looks/1'), { recursive: true }); fs.writeFileSync(path.join(dir, 'looks/1/beside.png'), PNG); fs.mkdirSync(path.join(dir, 'notes')); fs.writeFileSync(path.join(dir, 'notes/mine.PNG'), PNG); fs.writeFileSync(path.join(dir, 'render.svg'), '<svg/>');
    assert.deepEqual(ownPictures(dir), ['notes/mine.PNG', 'render.svg']);
    const at = f => path.join(dir, f); let asked = 0;
    // a command that ignores the first signal and has started a child of its own: both are ended
    const cut = await runSession({ cmd: 'sh', args: ['-c', 'trap "" TERM; sleep 31 & echo $! > child.pid; sleep 30'], env: {} }, { cwd: dir, outFile: at('o'), errFile: at('e'), over: () => ++asked > 1, everyMs: 30, graceMs: 200 });
    assert.equal(cut.ended, 'budget reached'); await new Promise(r => setTimeout(r, 100));
    assert.throws(() => process.kill(Number(fs.readFileSync(at('child.pid'), 'utf8')), 0), /ESRCH/, 'the child it started is gone too');
    const done = await runSession({ cmd: 'sh', args: ['-c', 'echo hi'], env: {} }, { cwd: dir, outFile: at('o'), errFile: at('e'), over: () => false });
    assert.deepEqual([done.ended, done.exit, done.error], ['done', 0, null]); assert.equal(fs.readFileSync(at('o'), 'utf8'), 'hi\n');
    assert.equal((await runSession({ cmd: 'no-such-model-command', args: [], env: {} }, { cwd: dir, outFile: at('o'), errFile: at('e'), over: () => false })).ended, 'not started');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('an edited plan: the free answer says what the edit changes, in counts; the record keeps them; a bad edit costs nothing', async () => {
  const { dir, ledger } = folder({ looks: 2 }); let seen = null;
  try {
    const record = { auto: 20, kept: 17, untouched: 15, changed: 2, moved: 0, merged: 1, mergedFrom: 2, dropped: 1, added: 1, untouchedShare: 0.75, unchanged: false, fields: { colour: 2 }, notes: [] };
    const checkPlan = e => { if (e.of !== 'abc') throw new Error('plan edit: "of" must stay as it was'); return { edit: e, record }; };
    const server = sessionServer({ lookSize: 'full', dir, ledger, look: looked, looks: 2, wallMinutes: 85, checkScript: s => s, checkPlan, compile: async (choice, script, n, edit) => { seen = edit; return compiled(1); } });
    assert.ok(fs.existsSync(path.join(dir, 'auto/plan-to-edit.json')));
    put(dir, { kind: 'plan', plan: 'my-plan.json' });
    assert.match(await ask(dir, server, 'plan'), /^REFUSED, nothing was planned: there is no file my-plan.json/);
    fs.writeFileSync(path.join(dir, 'my-plan.json'), '{"of": "other"}');
    assert.match(await ask(dir, server, 'look'), /^REFUSED, nothing was planned and no look was counted: plan edit: "of" must stay/);
    fs.writeFileSync(path.join(dir, 'my-plan.json'), '{"of": "abc", "washes": []}');
    const free = await ask(dir, server, 'plan');
    assert.match(free, /^It compiles \(edited plan\): .* Your edit: of the code planner's 20 washes 15 are untouched \(75%\), 2 changed \(colour 2\), 0 moved, 2 merged into 1, 1 left out; 1 passages of your own added\. A look of this plan costs 1 of your [\d.]+ units left; a look of a region of your own script, its share of the sheet's area; never under 0\.05\. The price is fixed by size and share: how you paint costs nothing\. Nothing else is shown without a look\./);
    assert.deepEqual(seen, { of: 'abc', washes: [] }); assert.doesNotMatch(free, /rgb|box|covers/);
    assert.match(await ask(dir, server, 'look'), /^LOOK 1 \(edited plan\), cost 1 unit/);
    const rec = await server.stop();
    assert.equal(rec.looks[0].plan, 'my-plan.json'); assert.equal(rec.looks[0].edit.untouchedShare, 0.75); assert.equal(rec.plans.at(-1).edit.dropped, 1);
    const fin = finalChoice({ present: server.present, lastGood: rec.lastGood, good: rec.good, ended: 'done' });
    assert.equal(fin.submitted.kind, 'plan'); assert.equal(fin.submitted.what, 'edited plan'); assert.equal(fin.submitted.plan, 'my-plan.json'); assert.equal(fin.submitted.edit.untouchedShare, 0.75); assert.deepEqual(fin.edit, { of: 'abc', washes: [] });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('an agy transcript: each tool step once, shell commands and file places kept, the last message and the tokens', () => {
  const step = (i, x) => ({ event: 'step_update', step_update: { step_index: i, ...x } }), tool = (i, state, name, parameters) => step(i, { state, step_type: 'tool', tool_name: name, tool_info: { name, parameters } });
  const out = [{ event: 'init', init: { model: 'm' } }, step(1, { state: 'DONE', step_type: 'agent_response', usage: { total_tokens: 100 } }),
    tool(2, 'ACTIVE', 'run_command', { CommandLine: './unpaint plan' }), tool(2, 'DONE', 'run_command', { CommandLine: './unpaint plan' }),
    tool(3, 'ACTIVE', 'read_file', { Path: '/repo/src/painter/paint-plate.mjs' }), tool(3, 'ERROR', 'read_file', { Path: '/repo/src/painter/paint-plate.mjs' }),
    tool(4, 'ACTIVE', 'write_to_file', { TargetFile: 'my-plan.json', CodeContent: 'a file that says paint-plate inside' }), tool(5, 'ACTIVE', 'run_command', { CommandLine: 'python3 measure.py' }),
    step(6, { state: 'ACTIVE', step_type: 'agent_response', text_delta: 'I edited ' }), step(6, { state: 'ACTIVE', step_type: 'agent_response', text_delta: 'the plan.' }), step(6, { state: 'DONE', step_type: 'agent_response', usage: { total_tokens: 50 } })].map(x => JSON.stringify(x)).join('\n');
  const a = readTranscript('agy', out);
  assert.deepEqual(a.calls, { 'unpaint plan': 1, 'read file': 1, 'write file': 1, shell: 1 }); assert.deepEqual(a.commands, ['./unpaint plan', 'read_file /repo/src/painter/paint-plate.mjs', 'write_to_file my-plan.json', 'python3 measure.py']);
  assert.equal(a.tokens, 150); assert.equal(a.text, 'I edited the plan.', 'cut off before its result: the last words it said');
  assert.equal(readTranscript('agy', `${out}\n${JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'Final.' } })}`).text, 'Final.');
  assert.deepEqual(reachedOutside(a.commands, ['/repo']), ['read_file /repo/src/painter/paint-plate.mjs'], 'a file tool aimed outside is seen; what a written file holds is not a place');
});

test('the model\'s own time: not the wait for a place to start, nor a compile, nor a look\'s painting; an edit\'s faults and notes reach it whole', async () => {
  const { dir, ledger } = folder({ looks: 100, minutes: 85 }); let clock = 1e9;
  try {
    const faults = 'plan edit: 2 things to correct, every one listed here; correct them all, then plan again.\n- wash 12: the colour asked for is 20 L* lighter than what is under it. Accepted here: a colour of L* 50 or darker\n- wash 40: the colour asked for is 31 L* lighter';
    const notes = { auto: 20, untouched: 18, untouchedShare: 0.9, changed: 2, moved: 0, merged: 0, mergedFrom: 0, dropped: 0, added: 0, fields: { colour: 2 }, notes: ['wash 7: the colour asked for (L* 60) is no darker than what is laid under it (L* 58); laid as the nearest that can be'] };
    const server = sessionServer({ lookSize: 'full', dir, ledger, looks: 100, wallMinutes: 85, now: () => clock, checkScript: s => s, checkPlan: e => ({ edit: e, record: { ...notes, notes: [] } }),
      compile: async (choice, script, n, edit) => { clock += 9 * 60000; return edit?.bad ? { ok: false, error: faults } : { ...compiled(1), editRecord: edit ? notes : null }; },
      look: async () => { clock += 30 * 60000; return { ok: true, picture: PNG, numbersText: 'NUMBERS', marked: { forms: 0, washes: 0 }, painted: { cells: 100 } }; } });
    // an hour and a half passes before a place among the models is free: none of it is on the try's clock
    clock += 95 * 60000; assert.equal(server.over(), true, 'before its command starts the clock is not yet its own');
    server.begin(); assert.equal(server.ownSeconds(), 0); assert.equal(server.wallSeconds(), 0); assert.equal(server.over(), false);
    clock += 60000; put(dir, { kind: 'plan', plan: 'my-plan.json' }); fs.writeFileSync(path.join(dir, 'my-plan.json'), '{"bad": true}');
    const refused = await ask(dir, server, 'plan');
    assert.match(refused, /^REFUSED by the planner: plan edit: 2 things to correct/); assert.match(refused, /\n- wash 12: .*Accepted here: a colour of L\* 50 or darker\n- wash 40: /, 'every fault, each on its line');
    assert.equal(server.ownSeconds(), 60, 'the nine minutes of the compile are not its time');
    clock += 120000; fs.writeFileSync(path.join(dir, 'my-plan.json'), '{"bad": false}');
    const look = await ask(dir, server, 'look');
    assert.match(look, /^LOOK 1 \(edited plan\), cost 1 unit/); assert.match(look, /1 note on it \(each was laid the nearest way that can be; change it if that is not what you want\):\n- wash 7: the colour asked for \(L\* 60\) is no darker/);
    assert.equal(server.ownSeconds(), 180, 'nor the compile and the half hour of the look\'s painting'); assert.equal(server.over(), false);
    const rec = await server.stop(); assert.equal(rec.waitSeconds, (9 + 9 + 30) * 60); assert.equal(rec.ownSeconds, 180); assert.equal(rec.plans.at(-1).edit.notes.length, 1); assert.equal(rec.looks[0].edit.notes.length, 1);
    assert.equal(rec.wallSeconds, 51 * 60, 'the clock of the try holds both'); clock += 45 * 60000; assert.equal(server.over(), true, 'the 85 minutes of the try and the 10 to hand in end it');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a choice with lines, forms and settings per form: its files are read and checked, what they do is said and recorded, and its pictures are put in mine/', async () => {
  const { dir, ledger } = folder({ looks: 2 }); let seen = null, checked = 0;
  try {
    const record = { lines: { file: 'my-lines.json', strokes: 10, before: 6, after: 1, dropped: 3 }, forms: { file: 'my-forms.json', forms: 3, merged: 1 }, perForm: [{ form: 'face', id: 1, study: 3, setting: 'lay', value: 1 }] };
    const checkTools = t => { checked++; if (t.linesEdit?.rules?.[0]?.do === 'erase') throw new Error('lines edit, rule 1: "do" is "before", "after" or "drop"'); return { record, said: 'Your lines: 6 before the washes, 1 after, 3 dropped.' }; };
    const server = sessionServer({ lookSize: 'full', dir, ledger, looks: 2, wallMinutes: 85, checkScript: s => s, checkTools, look: async () => ({ ok: true, picture: PNG, numbersText: 'NUMBERS', marked: { forms: 0, washes: 0 }, painted: { cells: 100 } }),
      compile: async choice => { seen = choice.tools; return { ...compiled(1), toolFiles: [{ rel: 'mine/drawing.png', data: PNG }, { rel: 'mine/forms.json', data: '[]\n' }] }; } });
    assert.ok(fs.existsSync(path.join(dir, 'drawing/lines.json')) && fs.existsSync(path.join(dir, 'drawing/all-lines.png')), 'the lines are in the folder from the start');
    put(dir, { kind: 'settings', settings: {}, lines: 'my-lines.json', forms: 'my-forms.json', perForm: { face: { 'study3.lay': 1 } } });
    assert.match(await ask(dir, server, 'plan'), /^REFUSED, nothing was planned: there is no file my-lines.json/);
    fs.writeFileSync(path.join(dir, 'my-forms.json'), '{"edits": []}'); fs.writeFileSync(path.join(dir, 'my-lines.json'), '{"rules": [{"do": "erase"}]}');
    assert.match(await ask(dir, server, 'look'), /^REFUSED, nothing was planned and no look was counted: lines edit, rule 1: "do" is/);
    fs.writeFileSync(path.join(dir, 'my-lines.json'), '{"rules": [{"do": "drop"}]}');
    const free = await ask(dir, server, 'plan');
    assert.match(free, /^It compiles \(the code planner with its choice of lines, its own forms, settings per form\): .* Your lines: 6 before the washes, 1 after, 3 dropped\. See mine\/drawing\.png, mine\/forms\.json\. A look of this plan costs 1 of your [\d.]+ units left; a look of a region of your own script, its share of the sheet's area; never under 0\.05\. The price is fixed by size and share: how you paint costs nothing\. Nothing else is shown without a look\./);
    assert.deepEqual(seen.linesEdit, { rules: [{ do: 'drop' }] }); assert.deepEqual(seen.formsEdit, { edits: [] }); assert.deepEqual(seen.perForm, [['face', [[3, 'lay', 1]]]]);
    assert.ok(fs.existsSync(path.join(dir, 'mine/drawing.png'))); assert.equal(fs.readFileSync(path.join(dir, 'mine/forms.json'), 'utf8'), '[]\n');
    assert.match(await ask(dir, server, 'look'), /^LOOK 1 \(the code planner with its choice of lines/);
    const rec = await server.stop();
    assert.equal(rec.plans.at(-1).tools.lines.dropped, 3); assert.equal(rec.looks[0].tools.perForm[0].form, 'face');
    const fin = finalChoice({ present: server.present, lastGood: rec.lastGood, good: rec.good, ended: 'done' });
    assert.deepEqual(fin.submitted.tools, { lines: 'my-lines.json', forms: 'my-forms.json', perForm: { face: { 'study3.lay': 1 } }, record }); assert.equal(fin.choice.tools.linesEdit.rules[0].do, 'drop');
    // a choice with tools is not "nothing changed": unplanned, it is not taken
    put(dir, { kind: 'settings', settings: {}, lines: 'my-lines.json' }); fs.writeFileSync(path.join(dir, 'my-lines.json'), '{"rules": [{"do": "after"}]}');
    assert.match(finalChoice({ present: server.present, lastGood: null, good: new Set(), ended: 'done' }).failure, /never planned/);
    assert.ok(checked >= 4);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a look to a stage or of a region is priced from the plan before it is painted, charged in units, and the painter is told what to paint', async () => {
  const { dir, ledger } = folder({ looks: 2 }); const asked = [];
  try {
    const rows = [...Array(3).fill({ stage: 1 }), ...Array(5).fill({ stage: 3 }), ...Array(2).fill({ stage: 4 })];
    const server = sessionServer({ lookSize: 'full', dir, ledger, looks: 2, wallMinutes: 60, sheet: { widthMm: 200, heightMm: 100 }, forms: [{ name: 'cat face', boxMm: [50, 0, 150, 50] }], checkScript: s => s, compile: async () => ({ ...compiled(1), rows }),
      look: async (choice, script, at, edit, got, ask) => { asked.push(ask); return { ...(await looked()), stoppedText: ask.until ? `PAINTED THROUGH STAGE ${ask.until} AND STOPPED: 2 of 5 passes are on the paper\nStill to come: stage 3` : null, painted: { cells: 100, regionPassages: ask.region ? '2 of 9 passages' : null } }; } });
    assert.match(await ask(dir, server, 'plan'), /A look of this plan costs 1 of your 2 units left; stopped after a stage, its share \(--until 1: 0\.3, --until 3: 0\.8\); a look of a region of your own script, its share of the sheet's area; never under 0\.05\. The price is fixed by size and share: how you paint costs nothing\./);
    assert.match(await ask(dir, server, 'cost --until 1'), /^This look would cost 0\.3 units \(stopped after stage 1: 3 of the plan's 10 washes, the whole sheet\)\. You have 2 of 2 units left\. Nothing was painted and nothing was spent\./);
    assert.equal(ledgerLooks(ledger).length, 0);
    const first = await ask(dir, server, 'look --until 1');
    assert.match(first, /^LOOK 1 \(nothing changed\), cost 0\.3 units \(the fixed price of a full-size look of part of the sheet\), 1\.7 of 2 left\. PAINTED THROUGH STAGE 1 AND STOPPED: 2 of 5 passes are on the paper\. PAINTED/); assert.deepEqual(asked[0], { until: 1, region: null });
    assert.match(await ask(dir, server, 'look --region cat face'), /^REFUSED, nothing was painted and nothing was spent: a look of a region is painted for your own script only/);
    // a script of four passages: two touch the cat's face (25% of sheet area), one of them and one other the left half (50% of sheet area), one lies off both
    fs.writeFileSync(path.join(dir, 'script.json'), JSON.stringify({ passages: [{ id: 'a', region: [[60, 10], [90, 10], [90, 40]] }, { id: 'b', region: [[120, 10], [140, 10], [140, 40]] }, { id: 'c', region: [[10, 60], [40, 60], [40, 90]] }, { id: 'd', region: [[160, 60], [190, 60], [190, 90]] }] })); put(dir, { kind: 'script', script: 'script.json' });
    assert.match(await ask(dir, server, 'cost --region cat face'), /^This look would cost 0\.25 units \(the whole plan, 10 washes; the region "cat face", 50, 0, 150, 50 mm \(25% of the sheet area; 2 of your 4 passages touch it\)\)/);
    const second = await ask(dir, server, 'look --until 3 --region cat face');
    assert.match(second, /^LOOK 2 \(own script\), cost 0\.2 units \([^)]*\), 1\.5 of 2 left.*Only the passages in the region were painted \(2 of 9 passages\)/); assert.deepEqual((({ box, name, passages, of }) => ({ box, name, passages, of }))(asked[1].region), { box: [50, 0, 150, 50], name: 'cat face', passages: 2, of: 4 }); assert.equal(asked[1].until, 3);
    assert.match(await ask(dir, server, 'look --region 0,0,100,100'), /^LOOK 3 \(own script\), cost 0\.5 units \([^)]*\), 1 of 2 left/);
    assert.match(await ask(dir, server, 'look --region 195,95,200,100'), /^REFUSED, nothing was painted and nothing was spent: no passage of your script touches the region/);
    assert.match(await ask(dir, server, 'look --until 3'), /^LOOK 4 \(own script\), cost 0\.8 units \([^)]*\), 0\.2 of 2 left/);
    assert.match(await ask(dir, server, 'look --until 1'), /^NOT PAINTED, nothing was spent: this look costs 0\.3 units .* and you have 0\.2 of 2 units left\. This is the benchmark's limit on its machines, not a judgment of your work\./);
    assert.match(await ask(dir, server, 'look --until soon'), /^REFUSED, nothing was painted and nothing was spent: --until: the number of a stage/); assert.match(await ask(dir, server, 'look --region dog'), /there is no form "dog" with a box \(the forms: cat face\)/);
    assert.match(await ask(dir, server, 'plan --fast'), /^REFUSED: \.\/unpaint plan takes no further words/); assert.match(await ask(dir, server, 'look; rm -rf x'), /^REFUSED: a request is one of status, plan, look, cost/);
    const rec = await server.stop();
    assert.deepEqual(rec.looks.map(l => [l.cost, l.ask.until, l.ask.region?.box ?? null]), [[0.3, 1, null], [0.2, 3, [50, 0, 150, 50]], [0.5, null, [0, 0, 100, 100]], [0.8, 3, null]]); assert.deepEqual(rec.lookUnits, { spent: 1.8, budget: 2 }); assert.equal(rec.looks[0].estimate.washes, 3);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a native region look is quoted and charged at full-size area share in a half-size session', async () => {
  const { dir, ledger } = folder({ looks: 3 });
  try {
    fs.writeFileSync(path.join(dir, 'script.json'), JSON.stringify({ passages: [
      { id: 'detail', region: [[10, 10], [20, 10], [20, 20]] },
      { id: 'elsewhere', region: [[70, 60], [90, 60], [90, 70]] },
    ] }));
    put(dir, { kind: 'script', script: 'script.json' });
    const server = sessionServer({ dir, ledger, looks: 3, lookSize: 'half', sheet: { widthMm: 100, heightMm: 80 },
      checkScript: s => s, compile: async () => compiled(1),
      look: async () => ({ ...(await looked()), painted: { cells: 400, fullCells: 400 } }),
    });
    // [5, 5, 25, 25] is 20x20 = 400 mm2 out of 100x80 = 8000 mm2 = 0.05 area share -> 0.05 units (independent of passage count).
    assert.match(await ask(dir, server, 'cost --region 5,5,25,25'), /would cost 0\.05 units/);
    assert.equal(ledgerLooks(ledger).length, 0);
    assert.match(await ask(dir, server, 'look --region 5,5,25,25'), /cost 0\.05 units \(the fixed price of a full-size look/);
    const result = await server.stop();
    assert.equal(result.looks[0].size, 'full');
    assert.deepEqual(result.lookUnits, { spent: 0.05, budget: 3 });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a look has a fixed price by size and share, whatever is in it: how it paints is recorded beside the charge, never charged', async () => {
  const { dir, ledger } = folder({ looks: 3 }); let work = { sweeps: 45, dryings: 3, waterSteps: 4000 };
  try {
    const rows = [{ stage: 1 }, { stage: 1 }, { stage: 2 }, { stage: 3 }];
    const server = sessionServer({ dir, ledger, looks: 3, checkScript: s => s, compile: async () => ({ ...compiled(1), rows }), look: async () => { const l = await looked(); return { ...l, painted: { ...l.painted, work } }; } });
    assert.match(await ask(dir, server, 'plan'), /A look of this plan costs 0\.3 of your 3 units left; stopped after a stage, its share \(--until 1: 0\.15, --until 2: 0\.22\).*never under 0\.05\. The price is fixed by size and share: how you paint costs nothing\./);
    assert.match(await ask(dir, server, 'look'), /^LOOK 1 \(nothing changed\), cost 0\.3 units \(the fixed price of a half-size look of the sheet\), 2\.7 of 3 left/, 'a half-size look of the whole sheet is 0.3');
    // ten times the water and the strokes: the same price
    work = { sweeps: 4500, dryings: 30, waterSteps: 40000 }; put(dir, { kind: 'settings', settings: { 'study1.shapes': 60 } });
    assert.match(await ask(dir, server, 'look'), /^LOOK 2 \(settings\), cost 0\.3 units .*2\.4 of 3 left/);
    put(dir, { kind: 'settings', settings: { 'study1.shapes': 70 } });
    assert.match(await ask(dir, server, 'look --until 1'), /^LOOK 3 \(settings\), cost 0\.15 units \(the fixed price of a half-size look of part of the sheet\), 2\.25 of 3 left/, 'a partial look its share, never under 0.05');
    const l = ledgerLooks(ledger); assert.deepEqual(l.map(x => [x.cost, x.quoted, x.size]), [[0.3, 0.3, 'half'], [0.3, 0.3, 'half'], [0.15, 0.15, 'half']]);
    assert.deepEqual(l[1].work, { sweeps: 4500, dryings: 30, waterSteps: 40000 }, 'the work is recorded beside the charge');
    const full = sessionServer({ lookSize: 'full', dir, ledger: `${ledger}2`, looks: 3, checkScript: s => s, compile: async () => ({ ...compiled(1), rows }), look: looked });
    assert.match(await ask(dir, full, 'look'), /cost 1 unit \(the fixed price of a full-size look of the sheet\), 2 of 3 left/, 'a full-size look is 1.0');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('at every level the folder holds the code planner\'s inputs and no code plan as a choice: no auto/, words that do not speak of it, and the model\'s own script to write; L4 adds the traced shapes and Auto\'s plan and painting', async () => {
  const prev = tmp(); fs.writeFileSync(path.join(prev, 'a.jpg'), PNG);
  const previous = { folder: 'previous', title: 'Your own previous painting of this subject', words: 'Judge it yourself.', files: [{ from: path.join(prev, 'a.jpg'), name: 'final-beside-subject.jpg', what: 'your painting beside the subject', picture: true }] };
  fs.writeFileSync(path.join(prev, 'shapes.json'), '{"shapes": []}');
  // Auto's finished painting as prepared (prepared.mjs: painting/plate/painting.png), handed alone on the grid with its plan in numbers
  fs.mkdirSync(path.join(prev, 'painting', 'plate'), { recursive: true }); await sharp({ create: { width: 56, height: 37, channels: 3, background: '#a09080' } }).png().toFile(path.join(prev, 'painting', 'plate', 'painting.png'));
  const fromAuto = await autoHanded({ prepared: { painting: { run: path.join(prev, 'painting') } }, made: path.join(prev, 'made'), widthMm: 280, washes: 'THE PLAN IN NUMBERS\n3 washes' });
  await assert.rejects(autoHanded({ prepared: { painting: null }, made: path.join(prev, 'm2'), widthMm: 280, washes: 'x' }), /Auto's finished painting, and it is not prepared/);
  for (const [level, handed] of [['L2', []], ['L4-retry', [previous, shapesHanded(path.join(prev, 'shapes.json'), path.join(prev, 'made-shapes'))]], ['L4', [shapesHanded(path.join(prev, 'shapes.json'), path.join(prev, 'made-shapes')), fromAuto]]]) {
    const { dir, prompt, eyesOnly } = folder({ level, handed });
    try {
      assert.ok(!fs.existsSync(path.join(dir, 'auto')), `${level}: no auto/ folder`);
      for (const f of ['TASK.md', 'README.md', 'choice.json', 'unpaint', 'own-script-brief.md', 'inputs/source.png', 'inputs/study_2.png', 'inputs/forms-ids.png', 'inputs/forms.json', 'drawing/lines.json']) assert.ok(fs.existsSync(path.join(dir, f)), `${level}: ${f}`);
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'choice.json'), 'utf8')), { kind: 'script', script: 'script.json', why: '' }, `${level}: it starts from its own script, not yet written`);
      const readme = fs.readFileSync(path.join(dir, 'README.md'), 'utf8');
      for (const [name, text] of [['TASK.md', prompt], ['README.md', readme]]) {
        assert.doesNotMatch(text, /code planner|code's plan|auto\/|plan-to-edit|settings choice|"kind": "settings"|"kind": "plan"|perForm|edited plan|<!--/, `${level}: ${name} says nothing of the code's plan or planner`);
      }
      assert.match(prompt, /your own painting script/); assert.match(prompt, /has handed in nothing/); assert.match(prompt, /Looks: `2` units\. A look has a fixed price, whatever is in it: a\s+look of your whole plan on the whole sheet, painted at half size, costs 0\.3/); assert.match(prompt, /and at least 0\.05/); assert.match(prompt, /How you paint costs nothing: water, wetness, brushwork, the number of\s+strokes, waits and dryings are yours, and the final painting is not charged/); assert.doesNotMatch(prompt, /charged what it really took|brush sweeps and its dryings|painting work it really takes/, 'nothing says water or strokes cost budget');
      assert.match(readme, /`inputs\/study_2.png`: STUDY 2: 1 guides the broad washes, 2 the connected shadows, 3 the finer forms and accents \(to look at only\)\n/);
      assert.match(readme, /"kind": "erase"/, 'its erase passages are its own to write'); assert.match(readme, /"lines": "my-lines.json"/);
      if (level === 'L4-retry') assert.match(prompt, /`previous\/final-beside-subject.jpg`/); else assert.doesNotMatch(prompt, /previous\//, `${level}: handed no earlier result`);
      if (level === 'L4') {
        // L3's inputs: the traced shapes, and Auto's plan in numbers and its finished painting (a picture: for looking at, under the anti-cheat guard)
        assert.ok(fs.existsSync(path.join(dir, 'resources/shapes.json'))); assert.match(prompt, /offered, not required, and they may be wrong/);
        for (const f of ['auto-painting.png', 'auto-plan.txt']) assert.ok(fs.existsSync(path.join(dir, AUTO_GIVEN_FOLDER, f)), f);
        assert.equal(fs.readFileSync(path.join(dir, AUTO_GIVEN_FOLDER, 'auto-plan.txt'), 'utf8'), 'THE PLAN IN NUMBERS\n3 washes');
        assert.match(prompt, /`auto-painting\.png` is Auto's finished painting of this subject/); assert.match(prompt, /cannot be handed in/);
        assert.ok(eyesOnly.includes(`${AUTO_GIVEN_FOLDER}/auto-painting.png`), 'Auto\'s painting is for looking at'); assert.ok(!eyesOnly.includes(`${AUTO_GIVEN_FOLDER}/auto-plan.txt`));
        // never the code's plan as a choice, the plan's washes as shapes, or Auto's sheets beside the subject, film or stroke map
        for (const f of WITHHELD) assert.ok(!fs.existsSync(path.join(dir, f)), `L4 withholds ${f}`); assert.doesNotThrow(() => checkWithheld(dir));
        assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'choice.json'), 'utf8')).kind, 'script');
      }
      if (level === 'L4-retry') {
        // given: the studies' traced shapes, offered and maybe wrong; nothing of Auto
        assert.ok(fs.existsSync(path.join(dir, 'resources/shapes.json')));
        assert.match(prompt, /offered, not required, and they may be wrong/); assert.match(prompt, /Use them, change them, redraw them, or ignore them/); assert.doesNotMatch(prompt, /\bmust use\b/i);
        // withheld: the code's plan and planner, the plan's washes, Auto's painting, film (replay sheet) and stroke map (arrows)
        for (const f of WITHHELD) assert.ok(!fs.existsSync(path.join(dir, f)), `L4 withholds ${f}`);
        assert.doesNotMatch(prompt, /auto-painting|Auto|washes\.json/); assert.doesNotThrow(() => checkWithheld(dir));
        fs.mkdirSync(path.join(dir, 'auto-painting')); fs.writeFileSync(path.join(dir, 'auto-painting/final-beside-subject.jpg'), 'x');
        assert.throws(() => checkWithheld(dir), /holds auto-painting, auto-painting\/final-beside-subject\.jpg, which no level hands over/, 'Auto\'s finished painting stops a session');
        fs.mkdirSync(path.join(dir, 'auto')); assert.throws(() => checkWithheld(dir), /holds auto, auto-painting/);
      }
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
  fs.rmSync(prev, { recursive: true, force: true });
  // the level is always said, and what a level hands over must agree with it
  const dir = tmp(); fs.mkdirSync(path.join(dir, 'inputs'));
  const base = { dir, packet: { files: [], brief: 'B' }, sheet: { widthMm: 280, heightMm: 186.7 }, medium: 'pencil', looks: 2, wallMinutes: 60, briefFile: path.join(HERE, 'SESSION-BRIEF.md'), readmeFile: path.join(HERE, 'SESSION-README.md') };
  try {
    assert.throws(() => writeSession(base), /say whether this level hands over the code's plan/);
    assert.throws(() => writeSession({ ...base, codePlan: false, auto: { picture: PNG, washesText: '', plan: {} }, settings: [] }), err => err instanceof Error && err.message.includes(OWN_SCRIPT_ONLY));
    assert.throws(() => writeSession({ ...base, codePlan: true }), /the preflight's folder holds the code's plan/);
    // L4 (plannerTools: true) exposes the callable shared planner through the level allow-list while keeping own-script submission
    const l4Dir = tmp(), l4Ledger = path.join(tmp(), 'looks.jsonl');
    fs.mkdirSync(path.join(l4Dir, 'inputs'));
    try {
      const l4Terms = handedAt(levelOf('L4'), {});
      assert.equal(l4Terms.plan, false);
      assert.equal(l4Terms.plannerTools, true);
      writeSession({ ...base, dir: l4Dir, codePlan: l4Terms.plan, plannerTools: l4Terms.plannerTools, auto: { picture: PNG, washesText: 'W', plan: { washes: [] } }, settings: [{ set: 'floors', now: '6,4,2' }] });
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(l4Dir, 'choice.json'), 'utf8')), { kind: 'script', script: 'script.json', why: '' });
      assert.ok(fs.existsSync(path.join(l4Dir, 'planner-tools', 'README.md')));
      assert.ok(fs.existsSync(path.join(l4Dir, 'planner-tools', 'settings.json')));
      assert.ok(!fs.existsSync(path.join(l4Dir, 'auto')));
      assert.doesNotThrow(() => checkWithheld(l4Dir));

      const seenCalls = [];
      const server = sessionServer({
        lookSize: 'full', dir: l4Dir, ledger: l4Ledger, codePlan: l4Terms.plan, plannerTools: l4Terms.plannerTools,
        preparedDrawing: l4Terms.preparedDrawing, look: looked, looks: 2, wallMinutes: 60,
        checkScript: s => s,
        checkTools: t => ({ record: { perForm: t.perForm ?? null }, said: 'tools ok', warnings: [] }),
        compile: async (choice, script, n) => {
          seenCalls.push({ kind: choice.kind, sets: choice.sets, script: Boolean(script), n });
          return { ok: true, summary: { washes: 3, strokes: 18, shapes: 5 }, rows: [{ stage: 1, thing: 'sky', strokes: 6 }] };
        },
      });
      // Invoke the shared planner from L4 via `./unpaint planner`
      fs.writeFileSync(path.join(l4Dir, 'planner-tools', 'req.json'), JSON.stringify({ settings: { 'study1.shapes': 40 } }));
      const planOut = await ask(l4Dir, server, 'planner planner-tools/req.json');
      assert.match(planOut, /^PLANNER 1 \(planner-tools\/req\.json\): 5 shapes, 3 washes, 18 strokes\./);
      assert.equal(seenCalls.length, 1);
      assert.equal(seenCalls[0].kind, 'settings');
      assert.deepEqual(seenCalls[0].sets, [['study1.shapes', '40']]);
      const written = JSON.parse(fs.readFileSync(path.join(l4Dir, 'planner-tools', 'out', '1', 'plan.json'), 'utf8'));
      assert.equal(written.summary.washes, 3);
      assert.equal(written.washes[0].thing, 'sky');
      assert.equal(ledgerLooks(l4Ledger).length, 0, 'planner tool call spends no look units');

      // L4 still refuses submitting bare planner settings in choice.json
      put(l4Dir, { kind: 'settings', settings: { 'study1.shapes': 40 } });
      assert.match(await ask(l4Dir, server, 'plan'), /REFUSED, nothing was planned: choice\.json:/);

      // L4 authors and submits its own script.json
      fs.writeFileSync(path.join(l4Dir, 'script.json'), JSON.stringify({ passages: [{ id: 'sky-from-planner' }] }));
      put(l4Dir, { kind: 'script', script: 'script.json', why: 'authored using planner tool output' });
      assert.match(await ask(l4Dir, server, 'plan'), /^It compiles \(own script/);
      const rec = await server.stop();
      assert.equal(rec.plannerCalls.length, 1);
      const fin = finalChoice({ present: server.present, lastGood: rec.lastGood, good: rec.good, ended: 'done', barred: server.barred, codePlan: l4Terms.plan });
      assert.equal(fin.submitted.kind, 'script');
      assert.equal(fin.submitted.from, 'choice.json as the session left it');

      // Levels without plannerTools (e.g. L2/L3) refuse `./unpaint planner`
      const l3Terms = handedAt(levelOf('L3'), {});
      assert.equal(l3Terms.plannerTools, false);
      const l3Server = sessionServer({ lookSize: 'full', dir: l4Dir, ledger: l4Ledger, codePlan: l3Terms.plan, plannerTools: l3Terms.plannerTools, look: looked, looks: 2, wallMinutes: 60, checkScript: s => s, compile: async () => compiled(1) });
      assert.match(await ask(l4Dir, l3Server, 'planner planner-tools/req.json'), /^REFUSED: planner tools/);
      await l3Server.stop();
    } finally { fs.rmSync(l4Dir, { recursive: true, force: true }); fs.rmSync(path.dirname(l4Ledger), { recursive: true, force: true }); }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('L4 planner puts away eyes-only pictures and completes a real CPU compile and own-script hand-in', async () => {
  const dir = tmp(), store = tmp(), ledger = path.join(tmp(), 'looks.jsonl');
  try {
    fs.mkdirSync(path.join(dir, 'inputs'));
    fs.writeFileSync(path.join(dir, 'inputs/source.png'), PNG);
    fs.writeFileSync(path.join(dir, 'inputs/study_1.png'), PNG);
    const l4Terms = handedAt(levelOf('L4'), {});
    const sheet = { widthMm: 120, heightMm: 80 };
    const { eyesOnly } = writeSession({
      dir,
      packet: { files: ['inputs/source.png', 'inputs/study_1.png'], brief: 'B' },
      sheet,
      medium: 'pencil',
      codePlan: l4Terms.plan,
      plannerTools: l4Terms.plannerTools,
      preparedDrawing: l4Terms.preparedDrawing,
      auto: { washesText: 'W', plan: { summary: { washes: 1 }, washes: [] } },
      settings: [{ set: 'study1.shapes', now: '24' }],
      looks: 2,
      wallMinutes: 60,
      briefFile: path.join(HERE, 'SESSION-BRIEF.md'),
      readmeFile: path.join(HERE, 'SESSION-README.md'),
    });
    for (const f of eyesOnly) {
      fs.mkdirSync(path.dirname(path.join(store, f)), { recursive: true });
      fs.copyFileSync(path.join(dir, f), path.join(store, f));
    }
    assert.ok(eyesOnly.includes('inputs/source.png'), 'original must be an eyes-only picture');
    assert.ok(fs.existsSync(path.join(dir, 'inputs/source.png')), 'original is visible before planning');

    const w = 60, h = 40, paperRGB = [252, 251, 248];
    const studyRgb = new Uint8ClampedArray(w * h * 3);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      studyRgb.set(x >= 10 && x < 50 && y >= 6 && y < 34 ? [150, 175, 200] : [252, 251, 248], (y * w + x) * 3);
    }
    const pigments = ['ochre', 'ultramarine'].map(k => { const p = BOX.find(x => x.key === k); return { ...boxPigment(p), key: p.key }; });
    const server = sessionServer({
      lookSize: 'full',
      dir,
      ledger,
      sheet,
      codePlan: l4Terms.plan,
      plannerTools: l4Terms.plannerTools,
      preparedDrawing: l4Terms.preparedDrawing,
      eyes: { files: eyesOnly, store },
      look: looked,
      looks: 2,
      wallMinutes: 60,
      checkScript: obj => checkAuthored(obj, { sheetWidthMm: sheet.widthMm }).script,
      compile: async (choice, script) => {
        const log = console.log; console.log = () => {};
        try {
          if (choice.kind === 'script') {
            const p = planScriptWashes({ script, k: pigments.length, w, h, pigments, paperRGB, sheetWidthMm: sheet.widthMm });
            const strokes = p.instructions.reduce((s, i) => s + (i.strokes?.length ?? 0), 0);
            return {
              ok: true,
              summary: { passages: p.summary.passages, washes: p.summary.washes, strokes, widestBrushMm: 10 },
              rows: p.instructions.map(i => ({ stage: i.stage, thing: i.thing, strokes: i.strokes.length })),
            };
          }
          const p = planStudyWashes({
            k: pigments.length, w, h,
            studies: [{ rgb: studyRgb, file: 'study_1.png', minMm2: 10 }],
            paperRGB, pigments, sheetWidthMm: sheet.widthMm, washBrushMm: 5, washKitMm: [13, 10, 7, 5],
          });
          return {
            ok: true,
            summary: { shapes: p.summary.shapes, washes: p.summary.washes, strokes: p.summary.plannedStrokes, widestBrushMm: 13 },
            rows: p.instructions.map(i => ({ stage: i.stage, thing: i.thing, strokes: i.strokes.length })),
          };
        } finally { console.log = log; }
      },
    });

    // Calling `./unpaint planner` runs the real CPU planner AND puts away eyes-only pictures (including the original).
    fs.writeFileSync(path.join(dir, 'planner-tools/req.json'), JSON.stringify({ settings: { 'study1.shapes': 24 } }));
    const planOut = await ask(dir, server, 'planner planner-tools/req.json');
    assert.match(planOut, /^PLANNER 1 \(planner-tools\/req\.json\):/);
    assert.ok(!fs.existsSync(path.join(dir, 'inputs/source.png')), 'original must be put away after ./unpaint planner');
    assert.ok(!fs.existsSync(path.join(dir, 'inputs/study_1.png')), 'eyes-only study must be put away after ./unpaint planner');
    const plannerDoc = JSON.parse(fs.readFileSync(path.join(dir, 'planner-tools/out/1/plan.json'), 'utf8'));
    assert.ok(plannerDoc.summary.washes >= 1 && plannerDoc.summary.strokes >= 1, 'real CPU planner must emit washes and strokes');

    // Invalid script is refused by real checkAuthored validation.
    fs.writeFileSync(path.join(dir, 'script.json'), JSON.stringify({ passages: [{ id: 'bad' }] }));
    put(dir, { kind: 'script', script: 'script.json', why: 'invalid' });
    assert.match(await ask(dir, server, 'plan'), /^REFUSED, nothing was planned:/);

    // Valid authored script passes real checkAuthored, compiles via real CPU planScriptWashes, and hands in cleanly.
    fs.writeFileSync(path.join(dir, 'script.json'), JSON.stringify({
      format: 'painting-script 2',
      subject: 'l4-real-cpu',
      author: 'test',
      sheet,
      palette: ['ochre', 'ultramarine'],
      brushes: { r12: { shape: 'round', widthMm: 7 } },
      passages: [{
        id: 'p01', what: 'opening wash', stage: 1, kind: 'wash', brush: 'r12', paper: 'dry',
        region: [[20, 12], [100, 12], [100, 68], [20, 68]],
        paint: { pigments: { ultramarine: 1 }, dilution: 'pale' },
      }],
    }));
    put(dir, { kind: 'script', script: 'script.json', why: 'real CPU authored script' });
    const compiledOut = await ask(dir, server, 'plan');
    assert.match(compiledOut, /^It compiles \(own script[^)]*\): 1 passages, 1 washes, [1-9]\d* strokes/);
    const rec = await server.stop();
    const fin = finalChoice({ present: server.present, lastGood: rec.lastGood, good: rec.good, ended: 'done', barred: server.barred, codePlan: l4Terms.plan });
    assert.equal(fin.submitted.kind, 'script');
    assert.equal(fin.script.passages.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
    fs.rmSync(path.dirname(ledger), { recursive: true, force: true });
  }
});

test('a brief\'s level marks: level 4 text is kept only with the code\'s plan, the levels 2 and 3 text only without; the marks go', () => {
  const text = 'a\n<!-- L4 -->\nfour\n<!-- end -->\n<!-- L2 L3 -->\ntwo\n<!-- end -->\nb';
  assert.equal(forLevel(text, true), 'a\nfour\nb'); assert.equal(forLevel(text, false), 'a\ntwo\nb');
  assert.throws(() => forLevel('<!-- L4 -->\nx', true), /no <!-- end -->/); assert.throws(() => forLevel('x\n<!-- end -->', true), /no level before it/); assert.throws(() => forLevel('<!-- L4 -->\n<!-- L2 L3 -->', true), /inside another/);
  for (const f of ['SESSION-BRIEF.md', 'SESSION-README.md']) { const t = fs.readFileSync(path.join(HERE, f), 'utf8'); for (const c of [true, false]) assert.doesNotMatch(forLevel(t, c), /<!--/, f); }
});

test('at every level the settings choice, the plan edit, forms and perForm are refused, nothing is spent, and the model\'s own script is planned and looked at', async () => {
  for (const level of ['L2', 'L4']) await refusedAt(level);
});
async function refusedAt(level) {
  const { dir, ledger } = folder({ level, looks: 3 }); let compiledN = 0;
  try {
    const server = sessionServer({ lookSize: 'full', dir, ledger, codePlan: false, look: looked, looks: 3, wallMinutes: 85, checkScript: s => s, checkPlan: e => ({ edit: e, record: {} }), checkTools: () => ({ record: {}, said: '', warnings: [] }), compile: async () => { compiledN++; return compiled(1); } });
    assert.match(await ask(dir, server, 'plan'), /^REFUSED, nothing was planned: there is no file script\.json in this folder/, 'its script is still to be written: nothing stands in for it');
    const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const L4 = new RegExp(`^REFUSED, nothing was planned( and no look was counted)?: choice\\.json: ${esc(OWN_SCRIPT_ONLY)}\\.`);
    for (const bad of [{ kind: 'settings', settings: {} }, { kind: 'settings', settings: { 'study1.shapes': 60 } }, { kind: 'plan', plan: 'my-plan.json' }, { kind: 'script', script: 'script.json', forms: 'my-forms.json' }, { kind: 'script', script: 'script.json', perForm: { 'cat face': { 'study1.clusters': 24 } } }, { kind: 'script', script: 'script.json', settings: { floors: '8,4,2' } }]) {
      put(dir, bad); fs.writeFileSync(path.join(dir, 'my-plan.json'), '{}'); fs.writeFileSync(path.join(dir, 'script.json'), '{"passages": [1]}');
      for (const cmd of ['plan', 'look', 'cost']) assert.match(await ask(dir, server, cmd), cmd === 'look' ? new RegExp(`^REFUSED, nothing was planned and no look was counted: choice\\.json: ${esc(OWN_SCRIPT_ONLY)}`) : L4, `${cmd} ${JSON.stringify(bad)}`);
    }
    assert.equal(compiledN, 0, 'nothing of the code\'s plan was planned'); assert.equal(ledgerLooks(ledger).length, 0, 'nothing was spent');
    put(dir, { kind: 'script', script: 'script.json', lines: 'my-lines.json', medium: 'pen', why: 'mine' }); fs.writeFileSync(path.join(dir, 'my-lines.json'), '{}');
    assert.match(await ask(dir, server, 'plan'), /^It compiles \(own script with its choice of lines, the drawing in pen\)/);
    const looks = await ask(dir, server, 'look'); assert.match(looks, /^LOOK 1 \(own script with its choice of lines, the drawing in pen\)/); assert.doesNotMatch(looks, /code planner|auto\//);
    const rec = await server.stop(), fin = finalChoice({ present: server.present, lastGood: rec.lastGood, good: rec.good, ended: 'done', barred: server.barred, codePlan: false });
    assert.equal(fin.submitted.kind, 'script'); assert.equal(fin.submitted.from, 'choice.json as the session left it');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('at every level a session that hands in no script of its own has handed in nothing: the code\'s plan is never painted in its place', async () => {
  const { dir, ledger } = folder({ level: 'L3' });
  try {
    const server = sessionServer({ lookSize: 'full', dir, ledger, codePlan: false, look: looked, looks: 2, wallMinutes: 85, checkScript: s => s, compile: async () => compiled(1) });
    // the folder as it was handed: choice.json names a script that was never written
    let rec = await server.stop(), fin = finalChoice({ present: server.present, lastGood: rec.lastGood, good: rec.good, ended: 'done', codePlan: false });
    assert.match(fin.failure, /^nothing handed in: the session's final choice\.json was not taken and no script of its own had compiled \(there is no file script\.json in this folder\)/); assert.equal(fin.nothingHandedIn, true); assert.equal(fin.choice, undefined);
    // a choice that changes nothing is the code planner's plan at level 4, and nothing at all below it
    put(dir, { kind: 'settings', settings: {} });
    fin = finalChoice({ present: server.present, lastGood: null, ended: 'budget reached', codePlan: false });
    assert.match(fin.failure, /^nothing handed in: .*hands in its own painting script.*at no level does anything stand in for it$/);
    // a script it wrote and planned, then broke, is what it handed in
    fs.writeFileSync(path.join(dir, 'script.json'), '{"passages": [1]}'); put(dir, { kind: 'script', script: 'script.json' });
    assert.match(await ask(dir, server, 'plan'), /^It compiles \(own script\)/);
    fs.writeFileSync(path.join(dir, 'script.json'), 'not json'); rec = await server.stop();
    fin = finalChoice({ present: server.present, lastGood: rec.lastGood, good: rec.good, ended: 'done', codePlan: false });
    assert.equal(fin.submitted.kind, 'script'); assert.match(fin.submitted.from, /the last choice that compiled/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('levels 2 to 4 are told the original\'s real size in one line beside their sheet\'s; with none recorded, nothing', () => {
  for (const level of ['L2', 'L3', 'L4']) {
    const { dir, prompt } = folder({ level, realSize: { heightCm: 19.7, widthCm: 28, nominal: false, part: false } });
    try { assert.match(prompt, /mm\. You do not paint stroke by stroke: you decide the plan the painter follows\.\nThe original is 19\.7 x 28 cm; your sheet is 18\.7 x 28 cm \(height x width\)\.\n\n\*\*The goal/, level); assert.equal(fs.readFileSync(path.join(dir, 'TASK.md'), 'utf8'), prompt); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
  const none = folder({ level: 'L2' });
  try { assert.doesNotMatch(none.prompt, /original is|REAL_SIZE/); assert.match(none.prompt, /the painter follows\.\n\n\*\*The goal/); } finally { fs.rmSync(none.dir, { recursive: true, force: true }); }
});

test('a Muse session\'s transcript is its own session log: found by the session id, and read for steps, commands, exits, the last message and the tokens', () => {
  const root = tmp(), id = '0f0e0d0c-0b0a-4908-8706-050403020100', dir = path.join(root, '2026', '11', '23', id), out = path.join(root, 'S.out.txt'), keep = path.join(root, 'S.log.jsonl');
  try {
    fs.writeFileSync(out, '{"some":"line of its output"}\n');
    const call = { log: { root, id } };
    assert.equal(transcriptFile({}, out), out, 'a command without a log of its own is read from its output'); assert.equal(transcriptFile(call, out), out, 'no log yet: the output');
    const ev = event => JSON.stringify({ schema_version: 1, payload: { kind: 'run', event } });
    const usage = (family, q) => ev({ kind: 'goal_usage_attribution', record: { usage_family: family, quantity: q } });
    fs.mkdirSync(path.join(root, '.msp-view-v1', id), { recursive: true }); fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'session.jsonl'), [
      ev({ kind: 'assistant_tool_calls_committed', tool_calls: [{ id: 'i1', call_id: 'c1', name: 'read_file', args: '{"path":"inputs/source.png"}' }, { id: 'i2', call_id: 'c2', name: 'bash', args: '{"command":"./unpaint plan","description":"plan"}' }] }),
      ev({ kind: 'tool_result_batch_committed', results: [{ tool_call_index: 0, tool_call_id: 'c1', text: 'a picture' }, { tool_call_index: 1, tool_call_id: 'c2', text: '{\n  "exit_code": 0,\n  "output": "It compiles"\n}' }] }),
      usage('provider', { input_tokens: 1000, cached_tokens: 600, output_tokens: 40, reasoning_tokens: 25 }), usage('tool', { input_tokens: 9999 }),
      ev({ kind: 'assistant_tool_calls_committed', tool_calls: [{ id: 'i3', call_id: 'c3', name: 'bash', args: '{"command":"ls /nowhere"}' }, { id: 'i4', call_id: 'c4', name: 'bash', args: 'not json' }] }),
      ev({ kind: 'tool_result_batch_committed', results: [{ tool_call_id: 'c3', text: '{"exit_code": 2, "output": "No such file"}' }] }),
      ev({ kind: 'assistant_message_committed', text: 'I wrote my script.' }), usage('provider', { input_tokens: 500, cached_tokens: 0, output_tokens: 10, reasoning_tokens: 0 }), '{"a partial last li',
    ].join('\n'));
    const file = transcriptFile(call, out); assert.equal(file, path.join(dir, 'session.jsonl'));
    assert.equal(transcriptFile({ log: { root, id } }, out, keep), keep, 'at the end the log is copied into the run\'s folder and read there'); assert.equal(fs.readFileSync(keep, 'utf8'), fs.readFileSync(file, 'utf8'));
    const m = readTranscript('muse', fs.readFileSync(file, 'utf8'));
    assert.deepEqual(m.calls, { 'read file': 1, 'unpaint plan': 1, shell: 2 }); assert.deepEqual(m.commands, ['read_file inputs/source.png', './unpaint plan', 'ls /nowhere', '']);
    assert.deepEqual(m.steps.map(x => [x.kind, x.exit, x.failed]), [['read', null, false], ['shell', 0, false], ['shell', 2, true], ['shell', null, false]]); assert.equal(m.steps.length, 4, 'each tool call is one step of the budget');
    assert.equal(m.text, 'I wrote my script.'); assert.equal(m.tokensIn, 1500); assert.equal(m.tokensOut, 50); assert.equal(m.tokens, 1550); assert.equal(m.costUSD, null);
    assert.deepEqual([m.tokenSplit.reported, m.tokenSplit.freshIn, m.tokenSplit.cachedIn, m.tokenSplit.out, m.tokenSplit.thinking], [true, 900, 600, 50, 25]); assert.match(m.tokenSplit.from, /its own session log/);
    assert.deepEqual(readTranscript('muse', '{"some":"line of its output"}').steps, []);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('eyes only: the pictures lie in the folder at the start, are put away by a plan, and ./unpaint show brings one back, counted, the original at its price', async () => {
  const { dir, ledger, eyesOnly } = folder({ looks: 0.5, level: 'L2' }), store = tmp();
  try {
    assert.deepEqual(eyesOnly, ['inputs/source.png', 'inputs/study_2.png'], 'the subject and the studies; the forms and the drawing are data');
    for (const f of eyesOnly) { fs.mkdirSync(path.dirname(path.join(store, f)), { recursive: true }); fs.copyFileSync(path.join(dir, f), path.join(store, f)); }
    put(dir, { kind: 'script', script: 'script.json' }); fs.writeFileSync(path.join(dir, 'script.json'), '{"passages": []}');
    const server = sessionServer({ dir, codePlan: false, ledger, looks: 0.5, wallMinutes: 60, eyes: { files: eyesOnly, store }, look: async () => ({ ...(await looked()), sheet: PNG }), checkScript: s => s, compile: async () => compiled(1) });
    server.begin();
    assert.deepEqual(ledgerShowings(ledger).map(e => [e.shown, e.cost, e.atStart]), [['inputs/source.png', 0, true], ['inputs/study_2.png', 0, true]], 'the first showing of each is the start, free and recorded');
    assert.match(await ask(dir, server, 'show inputs/source.png'), /^`inputs\/source\.png` is in your folder already: nothing was spent\./);
    assert.match(await ask(dir, server, 'cost'), /would cost/); assert.ok(fs.existsSync(path.join(dir, 'inputs/source.png')), 'pricing a look puts nothing away');
    assert.match(await ask(dir, server, 'plan'), /^It compiles/);
    for (const f of eyesOnly) assert.equal(fs.existsSync(path.join(dir, f)), false, `${f} is put away by a plan`);
    assert.ok(fs.existsSync(path.join(dir, 'inputs/forms.json')) && fs.existsSync(path.join(dir, 'inputs/forms-ids.png')) && fs.existsSync(path.join(dir, 'drawing/lines.json')), 'the data stays');
    const shown = await ask(dir, server, 'show inputs/source.png');
    assert.match(shown, /^SHOWN: `inputs\/source\.png` is in your folder until your next plan or look, cost 0\.05 of a unit\. Open it with your image viewer; a program may not read it\./); assert.match(shown, /0\.05 of 0\.5 rendering units spent on 0 looks and 1 showing of the subject/);
    assert.deepEqual(fs.readFileSync(path.join(dir, 'inputs/source.png')), PNG); assert.equal(fs.statSync(path.join(dir, 'inputs/source.png')).mode & 0o222, 0);
    assert.match(await ask(dir, server, 'show study_2'), /^SHOWN: `inputs\/study_2\.png` .*, free\./, 'a study by its short name, free');
    assert.match(await ask(dir, server, 'show inputs/forms.json'), /^REFUSED, nothing was shown and nothing was spent: name the picture/);
    assert.match(await ask(dir, server, 'show ../x'), /^REFUSED/);
    // a look puts them away again, and delivers the session's own sheet alone beside the pictures
    assert.match(await ask(dir, server, 'look'), /^LOOK 1 .*cost 0\.3 units.*0\.15 of 0\.5 left/s); assert.equal(fs.existsSync(path.join(dir, 'inputs/source.png')), false);
    assert.deepEqual(fs.readFileSync(path.join(dir, 'looks/1/sheet.png')), PNG);
    // the showings and the looks share one budget: with 0.15 left three showings are had, the fourth is refused and counted
    for (let i = 0; i < 3; i++) { assert.match(await ask(dir, server, 'show source'), /^SHOWN/); assert.match(await ask(dir, server, 'plan'), /^It compiles/); }
    assert.match(await ask(dir, server, 'show source'), /^NOT SHOWN, nothing was spent: showing `inputs\/source\.png` costs 0\.05 and you have 0 of 0\.5 units left\./); assert.equal(fs.existsSync(path.join(dir, 'inputs/source.png')), false);
    assert.match(await ask(dir, server, 'show study_2'), /^SHOWN/, 'a free picture is still shown');
    const rec = await server.stop();
    assert.equal(rec.showings.filter(e => e.shown === 'inputs/source.png' && e.cost === 0.05).length, 4); assert.deepEqual(rec.lookUnits, { spent: 0.5, budget: 0.5 });
    assert.ok(rec.showings.every(e => e.at && e.shown), 'each showing says which picture and when');
    // the count outlives the server
    const again = sessionServer({ dir, codePlan: false, ledger, looks: 0.5, wallMinutes: 60, eyes: { files: eyesOnly, store }, look: looked, checkScript: s => s, compile: async () => compiled(1) });
    again.begin(); assert.equal(ledgerShowings(ledger).filter(e => e.atStart).length, 2, 'the start is recorded once');
    assert.match(await ask(dir, again, 'status'), /0\.5 of 0\.5 rendering units spent on 1 look and 4 showings of the subject/); await again.stop();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(store, { recursive: true, force: true }); }
});

test('eyes only: the session is told in plain words what is a picture and what is data, and nothing invites it to measure a picture with code', () => {
  const { dir, prompt } = folder({ level: 'L2' });
  try {
    const readme = fs.readFileSync(path.join(dir, 'README.md'), 'utf8');
    assert.match(readme, /\*\*No program may read a picture\.\*\*/); assert.match(readme, /reading a picture with code disqualifies the try/);
    assert.match(readme, /`\.\/unpaint show inputs\/source\.png` brings one back until your next plan or look: the subject costs\n0\.05 of a look unit each time/);
    assert.match(readme, /The data is yours to read with any code: `inputs\/forms\.json` and `inputs\/forms-ids\.png`/);
    assert.match(prompt, /Look at the pictures with your own eyes only/); assert.match(prompt, /brings the subject back for\n0\.05 of a look unit/);
    for (const text of [readme, prompt]) { assert.doesNotMatch(text, /measure the input pictures|sampling a colour|colours from the\s+studies|SHOW_COST/); }
    assert.match(fs.readFileSync(path.join(dir, 'unpaint'), 'utf8'), /status\|plan\|look\|cost\|show\|see\|planner\)/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('open session free reference zoom (./unpaint see): 0 units, cap 12 persists in ledger, image-only, read-only sees/N.png excluded from ownPictures', async () => {
  const { dir, ledger } = folder({ looks: 1, level: 'L4' }), keep = path.join(path.dirname(ledger), 'looks');
  try {
    const seeCalls = [];
    const mk = () => sessionServer({
      dir, codePlan: false, ledger, keep, looks: 1, wallMinutes: 60,
      sheet: { widthMm: 200, heightMm: 100 }, forms: [{ name: 'cat face', boxMm: [50, 10, 150, 60] }],
      checkScript: s => s, compile: async () => compiled(1), look: looked,
      see: async ({ region, n }) => {
        seeCalls.push({ n, box: region.box, name: region.name });
        return { ok: true, buffer: PNG, cropBox: region.box, px: [200, 150], pxPerMm: 4, stepMm: 5 };
      },
    });
    const server = mk();
    // Named form zoom
    const first = await ask(dir, server, 'see cat face');
    assert.match(first, /^SEE 1 of 12 \(free, 0 units; 11 left\): `sees\/1\.png` holds the native source crop for "cat face", x 50–150 mm, y 10–60 mm/);
    assert.match(first, /Image only; no measurements/);
    assert.doesNotMatch(first, /mean lightness|L\*|darkest|TOO DARK/i);
    assert.equal(fs.statSync(path.join(dir, 'sees/1.png')).mode & 0o222, 0, 'sees/1.png is read-only');
    assert.ok(fs.existsSync(path.join(path.dirname(keep), 'sees/1.png')), 'kept outside session folder');
    assert.deepEqual(ownPictures(dir), [], 'sees/N.png is harness-created, never flagged as ownPictures');
    // 11 more zooms fill the cap of 12, still 0 look units spent.
    for (let i = 2; i <= 12; i++) {
      assert.match(await ask(dir, server, `see ${i},10,${i + 20},40`), new RegExp(`^SEE ${i} of 12 \\(free, 0 units`));
    }
    // 13th zoom is cleanly refused.
    assert.match(await ask(dir, server, 'see 10,10,50,50'), /^REFUSED, nothing was shown and nothing was spent: you have used all 12 free source zooms/);
    assert.equal(seeCalls.length, 12);
    const rec = await server.stop();
    assert.equal(rec.sees.length, 12);
    assert.deepEqual(rec.lookUnits, { spent: 0, budget: 1 });
    assert.equal(ledgerSees(ledger).length, 12);
    // Cap outlives a server restart via the ledger.
    const restarted = mk();
    assert.match(await ask(dir, restarted, 'see 10,10,50,50'), /^REFUSED.*used all 12 free source zooms/);
    await restarted.stop();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(path.dirname(ledger), { recursive: true, force: true }); }
});

test('open-session plan reports swatch/dilution conflicts when present', async () => {
  const { dir, ledger } = folder({ looks: 2 });
  try {
    const server = sessionServer({ lookSize: 'half', dir, ledger, look: looked, looks: 2, wallMinutes: 85, checkScript: s => s,
      compile: async () => ({ ...compiled(1), summary: { ...compiled(1).summary, dilutionOverridden: [{ passage: 'p4', field: 'paint.dilution', swatchL: 24.5, dilutionL: 66, conflict: true }] } }) });
    const out = await ask(dir, server, 'plan');
    assert.match(out, /WARNING, 1 swatch\/dilution conflict:.*p4 \(swatch L\* 24\.5 vs dilution L\* 66\)/);
    await server.stop();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(path.dirname(ledger), { recursive: true, force: true }); }
});

test('eyes only: every profile of this harness names the model command\'s own program as the one reader of the pictures; a command that is not installed is not started', { skip: process.platform !== 'darwin' && 'the profile is macOS seatbelt' }, () => {
  const cwd = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'unpaint-session-eyes-'));
  try {
    const call = sessionCall({ key: 'x', id: 'm', cli: 'no-such-model-command' }, { prompt: 'P', cwd, eyesOnly: null });
    assert.fail(`started ${call.cmd}`);
  } catch (e) { assert.match(e.message, /needs a shell/); } finally { fs.rmSync(cwd, { recursive: true, force: true }); }
  assert.throws(() => sessionCall({ key: 'x', id: 'm', cli: 'no-such-model-command' }, { prompt: 'P', cwd: '/tmp/x', eyesOnly: ['inputs/source.png'] }), /eyes only: the `no-such-model-command` command is not on PATH/);
});

test('./unpaint blocks until its answer is written (no "still working" after a short wait); the README says so and claude\'s shell timeout outlasts it', async () => {
  const { UNPAINT_SH, WAIT_SECONDS, TOOL_TIMEOUT_MS } = await import('./session.mjs');
  assert.ok(WAIT_SECONDS >= 1800, 'a look of 3-8 minutes on a busy machine is waited for, not polled');
  assert.ok(TOOL_TIMEOUT_MS > WAIT_SECONDS * 1000);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unpaint-block-')), r = path.join(dir, '.requests');
  fs.mkdirSync(r); fs.writeFileSync(path.join(dir, 'unpaint'), UNPAINT_SH); fs.chmodSync(path.join(dir, 'unpaint'), 0o755);
  // the answer arrives after 3 s: the command waits for it and prints it
  const answer = setTimeout(() => { const req = fs.readdirSync(r).find(f => f.endsWith('.req')); fs.writeFileSync(path.join(r, req.replace(/\.req$/, '.ans')), 'PAINTED look 1\n'); }, 3000);
  const { execFile } = await import('node:child_process');
  const out = await new Promise((ok, no) => execFile(path.join(dir, 'unpaint'), ['look'], { cwd: dir }, (e, so) => (e ? no(e) : ok(so))));
  clearTimeout(answer);
  assert.equal(out, 'PAINTED look 1\n');
  const readme = fs.readFileSync(fileURLToPath(new URL('./SESSION-README.md', import.meta.url)), 'utf8');
  assert.match(readme, /returns only when it has one \(at most WAIT_MINUTES minutes\)/);
  assert.match(readme, /Do not run it in the background, poll for it or sleep/);
  assert.match(readme, /Scratch files/);
  const call = sessionCall({ key: 'x', cli: 'claude', id: 'claude-x' }, { prompt: 'p', cwd: dir });
  assert.equal(call.env.BASH_MAX_TIMEOUT_MS, String(TOOL_TIMEOUT_MS));
  assert.equal(call.env.BASH_DEFAULT_TIMEOUT_MS, String(TOOL_TIMEOUT_MS));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('with its own temporary folder a session writes only there and in its folder: not beside its folder, not in /private/tmp', { skip: process.platform !== 'darwin' }, () => {
  const tmp = fs.realpathSync(os.tmpdir()), cwd = fs.mkdtempSync(path.join(tmp, 'unpaint-session-w-')), iso = fs.mkdtempSync(path.join(tmp, 'unpaint-iso-w-'));
  try {
    const call = sessionCall({ key: 'w', cli: 'codex', id: 'x' }, { prompt: 'p', cwd, sessionHome: iso, deny: ['/nonexistent-repo'] });
    assert.ok(!/subpath "\/private\/var\/folders"\)/.test(call.profile.split('\n').find(l => l.startsWith('(allow file-write*'))), 'the shared temporary folder is not writable');
    assert.equal(call.env.TMPDIR, path.join(iso, 'tmp')); assert.equal(call.env.TMPPREFIX, path.join(iso, 'tmp', 'zsh'));
    const sh = cmd => { try { execFileSync('sandbox-exec', ['-p', call.profile, '/bin/zsh', '-c', cmd], { cwd, env: { PATH: process.env.PATH, ...call.env }, stdio: 'ignore' }); return true; } catch { return false; } };
    assert.ok(sh('echo a > mine.txt'));
    assert.ok(sh('echo a > "$TMPDIR/t.txt"'));
    assert.ok(sh('cat <<E > h.txt\nx\nE'), 'a here document works');
    assert.ok(!sh('mkdir ../unpaint-gen-w'), 'nothing beside its own folder');
    assert.ok(!fs.existsSync(path.join(tmp, 'unpaint-gen-w')));
  } finally { for (const d of [cwd, iso, path.join(tmp, 'unpaint-gen-w')]) fs.rmSync(d, { recursive: true, force: true }); }
});

test('agy gets a home of its own: its earlier conversations, summaries and memories under ~/.gemini are out of reach and not written', () => {
  const tmp = fs.realpathSync(os.tmpdir()), cwd = fs.mkdtempSync(path.join(tmp, 'unpaint-session-ag-')), iso = fs.mkdtempSync(path.join(tmp, 'unpaint-iso-ag-')), home = fs.mkdtempSync(path.join(tmp, 'agyhome-'));
  try {
    fs.mkdirSync(path.join(home, '.gemini', 'antigravity-cli', 'brain'), { recursive: true }); fs.writeFileSync(path.join(home, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'), 't'); fs.writeFileSync(path.join(home, '.gemini', 'antigravity-cli', 'settings.json'), '{}');
    const call = sessionCall({ key: 'ag', cli: 'agy', id: 'g' }, { prompt: 'p', cwd, sessionHome: iso, home, deny: ['/nonexistent-repo'] });
    assert.equal(call.env.HOME, path.join(iso, 'agy-home'));
    assert.ok(fs.lstatSync(path.join(iso, 'agy-home', '.gemini', 'antigravity-cli', 'antigravity-oauth-token')).isSymbolicLink(), 'its sign-in is linked');
    assert.ok(!fs.existsSync(path.join(iso, 'agy-home', '.gemini', 'antigravity-cli', 'brain')), 'its memories are not');
    const writes = call.profile.split('\n').find(l => l.startsWith('(allow file-write*'));
    assert.ok(!writes.includes(`(subpath "${path.join(home, '.gemini')}")`), 'the shared ~/.gemini is not written');
  } finally { for (const d of [cwd, iso, home]) fs.rmSync(d, { recursive: true, force: true }); }
});

test('only a complete open-book sheet supplies a matching script for source comparison', async () => {
  for (const [enabled, stopped] of [[true,false],[false,false],[true,true]]) {
    const {dir,ledger}=folder({level:'L4'});
    const script={palette:['ochre'],passages:[1]};
    fs.writeFileSync(path.join(dir,'draft.json'),JSON.stringify(script));
    put(dir,{kind:'script',script:'draft.json',why:'test'});
    const server=sessionServer({dir,ledger,codePlan:false,openBook:enabled,lookSize:'full',
      checkScript:s=>s,compile:async()=>compiled(1),
      look:async()=>({...await looked(),sheet:PNG,stoppedText:stopped?'partial':null})});
    const result=await ask(dir,server,'look');
    assert.match(result,/^LOOK 1 /);
    const file=path.join(dir,'looks/1/script.json');
    assert.equal(fs.existsSync(file),enabled&&!stopped);
    if(enabled&&!stopped)assert.deepEqual(JSON.parse(fs.readFileSync(file)),script);
  }
});

test('a crop does not establish a whole-sheet proof, and changing the script invalidates the match', async () => {
  const { dir, ledger } = folder({level:'L4'});
  const draft = x => fs.writeFileSync(path.join(dir,'draft.json'),JSON.stringify({
    passages:[{id:'form',region:[[x,10],[90,10],[90,40]]}]}));
  draft(60);
  put(dir,{kind:'script',script:'draft.json',why:'test'});
  const server=sessionServer({dir,ledger,codePlan:false,openBook:true,lookSize:'full',
    sheet:{widthMm:200,heightMm:100},checkScript:s=>s,compile:async()=>compiled(1),
    look:async()=>({...await looked(),sheet:PNG})});
  assert.match(await ask(dir,server,'look --region 0,0,100,100'),/No whole-sheet proof/);
  assert.equal(fs.existsSync(path.join(dir,'looks/1/script.json')),false);
  assert.match(await ask(dir,server,'look'),/complete look/);
  assert.match(await ask(dir,server,'plan'),/Whole-sheet proof at look 2/);
  draft(65);
  assert.match(await ask(dir,server,'plan'),/No whole-sheet proof/);
  assert.equal(ledgerLooks(ledger).length,2);
});

test('the gated claude command is started by the real path the eyes-only rule lets read the pictures, never by a name the profile may resolve to another copy', { skip: process.platform !== 'darwin' && 'the profile is macOS seatbelt' }, t => {
  const bin = tmp(), home = tmp(), made = path.join(home, 'versions', 'claude'); fs.mkdirSync(path.dirname(made)); fs.writeFileSync(made, '#!/bin/sh\n'); fs.chmodSync(made, 0o755);
  fs.symlinkSync(made, path.join(home, 'link')); fs.symlinkSync(path.join(home, 'link'), path.join(bin, 'claude'));
  const was = process.env.PATH; process.env.PATH = `${bin}:${was}`; t.after(() => { process.env.PATH = was; });
  const call = sessionCall({ key: 'opus', id: 'm', cli: 'claude' }, { prompt: 'P', cwd: tmp(), gate: { url: 'http://127.0.0.1:1' }, eyesOnly: ['inputs/source.png'] }), program = call.args[2];
  assert.equal(program, fs.realpathSync(made)); assert.ok(call.profile.includes(`(process-path "${program}")`));
});
