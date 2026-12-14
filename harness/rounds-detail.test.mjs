import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runRounds, stateHash } from './rounds.mjs';
import { roundsAsker } from './rounds-call.mjs';
import { detailBoxes } from './detail-boxes.mjs';
import { planScriptWashes } from '../src/planner/script/script-washes.mjs';
import { BOX, boxPigment } from '../src/palette/box.mjs';

const sheet = { widthMm: 100, heightMm: 80 };
const box = (x, y, w) => [[x, y], [x + w, y], [x + w, y + w], [x, y + w]];
const fineScript = () => ({ brushes: { rig: { widthMm: 1.2 }, mop: { widthMm: 38 } }, passages: [
  { id: 'base', kind: 'wash', stage: 1, brush: 'mop', region: box(0, 0, 100) },
  { id: 'dense', kind: 'touches', stage: 4, brush: 'rig', count: 100, region: box(10, 10, 12) },
  { id: 'sparse', kind: 'touches', stage: 5, brush: 'rig', count: 1, region: box(75, 60, 2) },
] });
const done = { done: true };
async function run(replies, options = {}) {
  const sent = [], calls = [];
  const result = await runRounds({ sheet, first: { text: 'BRIEF' },
    ask: async message => { sent.push(message); return { ok: true, text: JSON.stringify(replies[message.round] ?? done) }; },
    check: state => structuredClone(state.script),
    compile: async (state, checked) => ({ ok: true, rows: checked.passages.map(p => ({ stage: p.stage })) }),
    look: async (state, checked, compiled, want, n) => {
      calls.push(want);
      const got = { ok: true, images: [`looks/${n}/sheet.jpg`], painted: { cells: 400, fullCells: 400, until: want.until, ...(want.region ? { cropBox: want.region.box } : {}) } };
      return options.result ? options.result(got, calls.length, want) : got;
    }, ...options.rounds,
  });
  return { ...result, sent, calls };
}

test('early done spends the normal budget on the highest-detail region, delivers the crop, then accepts done', async () => {
  const script = fineScript(), r = await run([{ ...script, done: true }, done]);
  assert.equal(r.ended, 'done');
  assert.match(r.rounds[0].doneRefused, /must reach the author/);
  assert.equal(r.rounds[0].automaticDetail, true);
  assert.deepEqual(r.calls[0], { until: null, region: { box: detailBoxes(script, sheet)[0], name: null, share: 0.072 } });
  assert.equal(r.looks[0].cost, 0.07, 'area-based pricing: 24x24 mm on 100x80 mm = 0.072 -> 0.07 units');
  assert.equal(r.looks[0].size, 'full');
  assert.deepEqual(r.sent[1].images, ['looks/1/sheet.jpg']);
  assert.match(r.sent[1].text, /COMPLETION PENDING/);
  assert.equal(r.detailLook.receipt.hash, stateHash(r.state));
  assert.equal(r.detailLook.receipt.stage, 5);
  assert.equal(r.detailLook.receipt.deliveredRound, 1);
});

test('a successful crop already delivered for the current script and final stage is reused without another charge', async () => {
  const script = fineScript(), region = detailBoxes(script, sheet)[0];
  const r = await run([{ ...script, look: { region } }, done]);
  assert.equal(r.calls.length, 1); assert.equal(r.ended, 'done');
  assert.equal(r.rounds[1].automaticDetail, undefined);
  assert.equal(r.detailLook.receipt.deliveredRound, 1);
});

test('a detail crop on a fractional sheet edge stays in bounds and matches its completion receipt', async () => {
  const sheet = { widthMm: 232.96, heightMm: 311.96 };
  const script = { brushes: fineScript().brushes, passages: [
    { id: 'edge', kind: 'lines', stage: 5, brush: 'rig', paths: [[[230, 20], [232.96, 20]]] },
  ] };
  const r = await run([{ ...script, done: true }, done], { rounds: { sheet } });
  assert.deepEqual(detailBoxes(script, sheet), [[224, 14, 232.96, 26]]);
  assert.equal(r.ended, 'done');
  assert.equal(r.calls.length, 1);
  assert.equal(r.detailLook.receipt.deliveredRound, 1);
  assert.equal(r.detailLook.receipt.box[2], sheet.widthMm);
});

test('script, drawing and stage edits each invalidate a crop receipt', async t => {
  for (const edit of [
    { op: 'set', id: 'dense', path: 'count', value: 101 },
    { op: 'drawing', medium: 'pen' },
    { op: 'set', id: 'sparse', path: 'stage', value: 4 },
  ]) await t.test(JSON.stringify(edit), async () => {
    const script = fineScript(), r = await run([{ ...script, look: { region: detailBoxes(script, sheet)[0] } }, { edits: [edit], done: true }, done]);
    assert.equal(r.calls.length, 2); assert.equal(r.rounds[1].automaticDetail, true);
    assert.notEqual(r.looks[0].receipt.hash, r.detailLook.receipt.hash);
    assert.equal(r.detailLook.receipt.hash, stateHash(r.state));
  });
});

test('an earlier-stage crop or a crop away from fine marks cannot satisfy final-stage detail inspection', async t => {
  const script = fineScript();
  for (const look of [{ until: 3, region: detailBoxes(script, sheet)[0] }, { region: [40, 40, 50, 50] }]) await t.test(JSON.stringify(look), async () => {
    const r = await run([{ ...script, look }, done, done]);
    assert.equal(r.calls.length, 2); assert.equal(r.rounds[1].automaticDetail, true);
    assert.equal(r.detailLook.receipt.stage, 5);
  });
});

test('a crop must reach the compiled final stage when the detail passage omits its stage', async () => {
  const script = { format: 'painting-script 2', sheet, palette: ['ochre'], brushes: fineScript().brushes, passages: [
    { ...fineScript().passages[0], paint: { pigments: { ochre: 1 } } },
    { id: 'eye', kind: 'lines', brush: 'rig', paths: [[[12, 12], [17, 13]]], paint: { pigments: { ochre: 1 } } },
  ] };
  const pigment = { ...boxPigment(BOX.find(p => p.key === 'ochre')), key: 'ochre' };
  const r = await run([{ ...script, look: { until: 1, region: detailBoxes(script, sheet)[0] } }, done, done], { rounds: {
    compile: async (state, checked) => {
      const plan = planScriptWashes({ script: checked, k: 1, w: 100, h: 80, pigments: [pigment], sheetWidthMm: sheet.widthMm });
      return { ok: true, rows: plan.instructions.map(p => ({ stage: p.stage })) };
    },
  } });
  assert.deepEqual(r.compiled.rows.map(p => p.stage), [1, 2]);
  assert.equal(r.checked.passages[1].stage, undefined);
  assert.equal(r.looks[0].receipt.stage, 1);
  assert.equal(r.rounds[1].automaticDetail, true);
  assert.equal(r.calls.length, 2);
  assert.equal(r.detailLook.receipt.stage, 2);
  assert.equal(r.detailLook.receipt.deliveredRound, 2);
});

test('agy certifies crop delivery only after a successful read of that round’s crop file', async t => {
  for (const mode of ['unopened', 'active', 'failed', 'different file', 'relative', 'absolute', 'resent']) await t.test(mode, async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rounds-detail-agy-'));
    const image = path.join(dir, 'crop.jpg'); fs.writeFileSync(image, 'stand-in image');
    const ask = roundsAsker({ key: 'test', id: 'model', cli: 'agy' }, { dir, run: async (call, { cwd, outFile }) => {
      const resumed = call.args.includes('--conversation');
      if (mode === 'resent' && resumed) return { exit: 1 };
      const prompt = call.args[call.args.indexOf('-p') + 1], events = [];
      if (prompt.includes('round-1-1.jpg') && mode !== 'unopened') {
        const file = mode === 'different file' ? 'other.jpg' : mode === 'absolute' ? path.join(cwd, 'round-1-1.jpg') : './round-1-1.jpg';
        events.push({ event: 'step_update', step_update: { step_index: 1, step_type: 'tool', tool_name: 'read_file', state: 'ACTIVE', tool_info: { parameters: { Path: file } } } });
        if (mode !== 'active') events.push({ event: 'step_update', step_update: { step_index: 1, step_type: 'tool', state: mode === 'failed' ? 'ERROR' : 'DONE' } });
      }
      events.push({ event: 'init', conversation_id: 'test-conversation' }, { event: 'result', result: { response: JSON.stringify(prompt.includes('COMPLETION PENDING') ? done : { ...fineScript(), done: true }) } });
      fs.writeFileSync(outFile, events.map(e => JSON.stringify(e)).join('\n'));
      return { exit: 0 };
    } });
    t.after(() => { ask.close(); fs.rmSync(dir, { recursive: true, force: true }); });
    const r = await run([], { rounds: { ask, roundsMost: 2 }, result: got => ({ ...got, images: [image] }) });
    const opened = ['relative', 'absolute', 'resent'].includes(mode);
    assert.equal(r.ended, opened ? 'done' : 'rounds guard');
    assert.equal(r.detailLook.accepted, opened);
    assert.equal(r.looks[0].receipt.deliveredRound, opened ? 1 : null);
    if (opened) assert.equal(r.detailLook.receipt.image, image, 'the adapter maps its private copy back to the original crop');
    if (mode === 'resent') assert.match(r.rounds[1].continuedBy, /transcript, sent again/);
  });
});

test('repeated done and failed crops never satisfy the requirement or spend look units', async t => {
  for (const result of [
    () => ({ ok: false, error: 'crop failed' }),
    got => ({ ...got, images: [] }),
    got => ({ ...got, painted: { ...got.painted, cells: 200 } }),
    got => ({ ...got, painted: { ...got.painted, cropBox: [0, 0, 1, 1] } }),
    () => { throw new Error('image encoder failed'); },
  ]) await t.test(String(result), async () => {
    const r = await run([{ ...fineScript(), done: true }, done, done], { result });
    assert.equal(r.ended, 'look failed'); assert.equal(r.lookUnits.spent, 0);
    assert.ok(r.rounds.every(row => row.doneRefused));
    assert.equal(r.detailLook.accepted, false); assert.equal(r.detailLook.receipt, null);
    assert.ok(r.looks.every(l => l.failed && !l.receipt));
  });
});

test('a crop created on the last allowed turn is not a delivered receipt', async () => {
  const r = await run([{ ...fineScript(), done: true }], { rounds: { roundsMost: 1 } });
  assert.equal(r.ended, 'rounds guard'); assert.equal(r.detailLook.accepted, false);
  assert.equal(r.looks[0].receipt.deliveredRound, null);
});

test('spending more budget after an early done cannot bypass its pending receipt requirement', async () => {
  const edit = n => ({ edits: [{ op: 'set', id: 'dense', path: 'count', value: n }], look: 'whole' });
  const r = await run([{ ...fineScript(), done: true }, ...Array.from({ length: 6 }, (_, i) => edit(101 + i)), done], {
    result: (got, n) => n === 1 ? { ok: false, error: 'first crop failed' } : got,
  });
  assert.equal(r.rounds[7].automaticDetail, true);
  assert.equal(r.ended, 'done');
  assert.equal(r.looks.filter(l => l.receipt).length, 1);
  assert.equal(r.detailLook.receipt.deliveredRound, 8);
});

test('consecutive crop failures reset after a successful look', async () => {
  const script = fineScript(), replies = [{ ...script, done: true }, done, { look: 'whole' }, done, done, done, done];
  const r = await run(replies, { result: (got, n) => [1, 2, 4, 5].includes(n) ? { ok: false, error: 'crop failed' } : got });
  assert.equal(r.ended, 'done'); assert.equal(r.calls.length, 6);
  assert.equal(r.looks.filter(l => l.failed).length, 4);
  assert.equal(r.detailLook.receipt.deliveredRound, 6);
});

test('clock expiry after done or during the mandatory crop cannot be counted as successful completion', async t => {
  await t.test('reply exhausts author clock before a crop', async () => {
    const r = await run([], { rounds: { ownMinutes: 1, ask: async () => ({ ok: true, modelMs: 60_000, text: JSON.stringify({ ...fineScript(), done: true }) }) } });
    assert.equal(r.ended, 'author clock'); assert.equal(r.looks.length, 0); assert.equal(r.detailLook.accepted, false);
  });
  await t.test('wall clock expires during crop, before image delivery', async () => {
    let clock = 0;
    const r = await run([{ ...fineScript(), done: true }], { rounds: { now: () => clock, wallMinutes: 1 }, result: got => { clock = 60_000; return got; } });
    assert.equal(r.ended, 'wall clock'); assert.equal(r.sent.length, 1);
    assert.equal(r.looks[0].receipt.deliveredRound, null); assert.equal(r.detailLook.accepted, false);
  });
});

test('choose the highest-detail affordable region through the final stage, without an unpriced fallback', async () => {
  const script = fineScript(); script.passages = [...Array.from({ length: 5 }, (_, i) => ({ ...script.passages[1], id: `dense${i}` })), script.passages[2]];
  // detailBoxes[0] has area share 0.072 -> 0.07 units; detailBoxes[1] has area share 0.0245 -> 0.05 floor.
  const r = await run([{ ...script, done: true }, done], { rounds: { budget: 0.06 } });
  assert.equal(r.ended, 'done'); assert.deepEqual(r.calls[0].region.box, detailBoxes(script, sheet)[1]);
  assert.equal(r.calls[0].until, null); assert.equal(r.lookUnits.spent, 0.05);
  const impossible = await run([{ ...fineScript(), done: true }], { rounds: { budget: 0.04 } });
  assert.equal(impossible.ended, 'detail look unavailable'); assert.equal(impossible.calls.length, 0);
  assert.equal(impossible.detailLook.accepted, false);
});
