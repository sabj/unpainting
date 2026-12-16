// A live sheet whose GPU work fails (live-sheet.mjs fail): the brush a stroke is owed rejects with the engine's own error
// and nothing hangs; later operations reject with the same error; destroy() rejects what is still owed. The engine is a
// stub (no GPU): its section stroke goes down, and the stroke's GPU work then fails out of turn, as engine-core.mjs
// later() reports it, or the stroke op itself rejects.
import test from 'node:test';
import assert from 'node:assert/strict';
import { LiveSheet } from './live-sheet.mjs';
import { Engine } from './engine-core.mjs';
import { createBrush, dip } from '../brush.mjs';
import { makePaper } from '../paper.mjs';
import { createSheet, DEFAULTS } from '../sheet.mjs';

const W = 48, H = 40, PIGS = [{ K: [0.35, 0.49, 0.66], S: [0.06, 0.025, 0.014], rho: 0.05, omega: 1.4, gamma: 0.15 }];
const composer = () => ({ ready: Promise.resolve(), setPigments() {}, size() {}, setBase() {}, setGraphite() {}, bind() {}, destroy() {} });
const brush = () => { const b = createBrush({ model: 'section', radius: 4, bristles: 12, capacity: 30, belly: 4, feed: 0.25, give: 0.85, free: 0.4, wetness: 0.9, wetMix: 0.5, seed: 3 }); dip(b, { water: 0.85, conc: [0.3] }); return b; };
const LINE = [{ x: 8, y: 10, p: 0.6 }, { x: 38, y: 30, p: 0.8 }];
// settles within `ms`, or says it hung
const within = (p, ms = 2000) => Promise.race([p, new Promise((_, reject) => setTimeout(() => reject(new Error('hung: never settled')), ms).unref())]);

// a stub engine: records ops; `onStroke(m, hooks)` decides what a section stroke does
async function stubbed(t, onStroke) {
  const real = Engine.create, ops = [], infos = [];
  let hooks = null;
  Engine.create = async (device, { onBrush, onError }) => {
    hooks = { onBrush, onError };
    return { gpu: { K: 1, o: {}, knownDry: false, pipelinesReady: false, topMask: 0, archives: new Map(), setAct() {}, setOptions() {}, destroy() { ops.push('destroy'); } },
      async run(m) { ops.push(m.op); if (m.op === 'sectionStroke') infos.push(m.info); if (m.op === 'sectionStroke') return onStroke(m, hooks); return {}; } };
  };
  t.after(() => { Engine.create = real; });
  const device = { queue: { done: 0, async onSubmittedWorkDone() { this.done++; } } };
  const live = await LiveSheet.create(device, { sheet: createSheet(makePaper(W, H, { seed: 5 }), PIGS), O: DEFAULTS, composer: composer() });
  return { live, ops, infos, device, hooks: () => hooks };
}

test('a stroke whose GPU work fails out of turn rejects with that error; the sheet then refuses every operation', async t => {
  const boom = new Error('runSectionStroke: out of memory');
  const { live, ops } = await stubbed(t, (m, { onError }) => { queueMicrotask(() => onError(boom.stack, undefined, boom)); });
  const reported = []; live.onError = text => reported.push(text);
  await assert.rejects(within(live.stroke(brush(), LINE)), e => e === boom);
  assert.equal(live.waiting.size, 0, 'no brush still owed');
  assert.deepEqual(reported, [boom.message]);
  await assert.rejects(within(live.step(4)), e => e === boom);
  await assert.rejects(within(live.dry(100)), e => e === boom);
  await assert.rejects(within(live.stroke(brush(), LINE)), e => e === boom);
  assert.throws(() => { throw live.failure; }, e => e === boom);
  const before = ops.length; live.setResist(new Uint8Array(W * H)); await new Promise(r => setTimeout(r, 10));
  assert.equal(ops.length, before, 'an operation nobody awaits is not sent to a failed engine (and raises no unhandled rejection)');
  live.destroy();
});

test('a section stroke op that rejects fails the sheet with its error, and its brush ticket is not left waiting', async t => {
  const boom = new Error('sectionStroke rejected');
  const { live } = await stubbed(t, () => { throw boom; });
  await assert.rejects(within(live.stroke(brush(), LINE)), e => e === boom);
  assert.equal(live.waiting.size, 0);
  await assert.rejects(within(live.idle()), e => e === boom);
  live.destroy();
});

test('a device lost while a brush is owed rejects it; destroy() rejects what is owed without reporting an error', async t => {
  const { live, hooks } = await stubbed(t, () => {});   // goes down; the brush never comes back on its own
  live.brushBack = false;
  const p = live.stroke(brush(), LINE);
  await new Promise(r => setTimeout(r, 5));
  assert.equal(live.waiting.size, 1);
  // engine-core.mjs's device watcher reports a loss as onError(text, deviceText)
  hooks().onError('GPU device error: device lost', 'device lost');
  await assert.rejects(within(p), /device lost/);
  live.destroy();
  const { live: second } = await stubbed(t, () => {});
  const reported = []; second.onError = text => reported.push(text);
  const q = second.stroke(brush(), LINE);
  second.destroy();
  await assert.rejects(within(q), /destroyed/);
  assert.deepEqual(reported, [], 'destroy is not an error');
  await assert.rejects(within(second.step(1)), /destroyed/);
});

test('brushBack false: the stroke asks for no brush (noBrush), the brush keeps its planned load, and pending waits for the GPU', async t => {
  // engine-core.mjs calls onBrush with null for a noBrush stroke once it is submitted (section-brush-gpu.mjs reads nothing)
  const { live, infos, device } = await stubbed(t, (m, { onBrush }) => { queueMicrotask(() => onBrush(m.slot, m.seq, m.info.noBrush ? null : undefined)); });
  live.brushBack = false;
  const b = brush(); await within(live.stroke(b, LINE));
  const water = b.hairs.map(h => h.water);
  assert.equal(infos.at(-1).noBrush, true);
  assert.equal(device.queue.done, 1, 'pending waited for the submitted stroke to finish');
  assert.equal(live.waiting.size, 0);
  assert.equal(live.failure, undefined);
  assert.deepEqual(b.hairs.map(h => h.water), water);
  live.brushBack = true; live.stroke(brush(), LINE);
  assert.equal(infos.at(-1).noBrush, false);
  live.destroy();
});
