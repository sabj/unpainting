import test from 'node:test';
import assert from 'node:assert/strict';
import { GpuSheet, UF } from './stepfull.mjs';
import { DEFAULTS } from '../sheet.mjs';
import { flowTime, poreTime } from '../flow-time.mjs';

// Exercise the production uniform writer and dispatch scheduler without a device. fused: a device with the storage
// buffers for the fused finishing kernels (stepfull.mjs buildShaderSources); without them their halves run.
const FUSED = new Set(['p5c_wetfrontier', 'p5c_wetscan', 'p5ab', 'apply_f0_p3a_dep', 'apply_f1_p3a_dep']);
function host(dt, mm, { glossyPossible = false, glossyArmed = false, fused = false } = {}) {
  const events = []; let uniforms;
  const g = Object.assign(Object.create(GpuSheet.prototype), {
    o: { ...DEFAULTS, edgeEvap: 0, dt }, paper: { mmPerCell: mm, hollowUnit: 1 },
    w: 32, h: 32, n: 1024, tw: 2, th: 2, ntiles: 4, cap: 4, K: 1,
    workers: 2, act: [0], pigments: [], b: { U: {}, ARGS: {} }, bg: {},
    glossyPossible, glossyArmed,
    p: new Proxy({}, { get: (_, name) => !fused && FUSED.has(name) ? undefined : name }), flushStrokes() {},
    device: { queue: { writeBuffer(_b, _off, data) { uniforms = new Float32Array(data.slice(0)); } } },
  });
  g.setOptions({});
  const pass = { setPipeline(name) { events.push(name); }, setBindGroup() {}, dispatchWorkgroups() {}, dispatchWorkgroupsIndirect() {} };
  return { g, events, pass, value: name => uniforms[UF.findIndex(([k]) => k === name)] };
}

test('GPU uniforms preserve integrated flow and pore exposure through long-step subdivision', () => {
  for (const mm of [.1, .25, .3]) for (const dt of [.1, 2, 6, 14]) {
    const { g, value } = host(dt, mm), chunks = Math.ceil(dt / 2);
    const sub = { ...g.o, dt: dt / chunks };
    const flow = flowTime(g, sub), pore = poreTime(g, sub);
    assert.equal(g.timeChunks, chunks);
    assert.deepEqual(g.flowTime, flow); assert.deepEqual(g.poreTime, pore);
    assert.ok(Math.abs(value('dt') * chunks - dt) < 1e-6);
    const expected = dt * .25 ** 2 / (2 * mm ** 2) * g.o.flowIters * g.o.flow;
    assert.ok(Math.abs(value('flow') * flow.iters * chunks - expected) < 1e-6);
    assert.ok(Math.abs(value('capStep') * pore.iters * chunks - g.o.capRate * dt * 10 * (.25 / mm) ** 2) < 1e-5);
    assert.ok(value('capStep') <= 2 / 3 + 1e-7);
    assert.ok(value('poreHalo') * 16 >= pore.iters);
    assert.equal(value('poreReach'), Math.max(2, pore.iters));
  }
});

test('pore subcycles publish intermediate fields, with wet-front events only once per kinetic chunk', () => {
  for (const fused of [false, true]) {
    const { g, pass, events } = host(14, .1, { fused });
    g.stepsInPass(pass, 1);
    const count = name => events.filter(e => e === name).length;
    assert.equal(count('cap_commit'), g.timeChunks * (g.poreTime.iters - 1));
    assert.equal(count('cap_sp'), g.timeChunks * g.poreTime.iters);
    assert.equal(count(fused ? 'p5ab' : 'p5a'), g.timeChunks);
    assert.equal(count(fused ? 'p5c_wetfrontier' : 'wetfrontier'), g.timeChunks);
    assert.equal(count('faces_pflux'), g.timeChunks * g.flowTime.iters);
  }
});

test('zero elapsed time dispatches no physics; invalid elapsed time fails before upload', () => {
  const { g, pass, events } = host(0, .1);
  g.stepsInPass(pass, 10); assert.deepEqual(events, []);
  for (const dt of [-1, Infinity, NaN]) assert.throws(() => g.setOptions({ dt }), /dt must be finite and nonnegative/);
});


test('glossy dispatch gate skips all glossy passes when dry, uses single fallback when unarmed, and runs parallel loop when armed', () => {
  const dry = host(14, .26, { fused: true });
  dry.g.stepsInPass(dry.pass, 1);
  assert.equal(dry.value('glossyRate'), 0);
  assert.equal(dry.value('glossyIters'), 0);
  assert.equal(dry.events.filter(e => e.startsWith('glossy_')).length, 0);

  const ordinary = host(14, .26, { glossyPossible: true, glossyArmed: false, fused: true });
  ordinary.g.stepsInPass(ordinary.pass, 1);
  const ordCount = name => ordinary.events.filter(e => e === name).length;
  assert.ok(ordinary.value('glossyRate') > 0);
  assert.equal(ordinary.value('glossyIters'), ordinary.g.glossyTime.iters);
  assert.equal(ordCount('glossy_gate'), ordinary.g.timeChunks);
  assert.equal(ordCount('glossy_scan'), ordinary.g.timeChunks);
  assert.equal(ordCount('glossy_fallback'), ordinary.g.timeChunks);
  assert.equal(ordCount('glossy_settle'), ordinary.g.timeChunks);
  assert.equal(ordCount('glossy_args'), 0);
  assert.equal(ordCount('glossy_flux'), 0);
  assert.equal(ordCount('glossy_apply'), 0);

  const glossy = host(14, .26, { glossyPossible: true, glossyArmed: true, fused: true });
  glossy.g.stepsInPass(glossy.pass, 1);
  const glCount = name => glossy.events.filter(e => e === name).length;
  assert.equal(glCount('glossy_gate'), glossy.g.timeChunks);
  assert.equal(glCount('glossy_scan'), glossy.g.timeChunks);
  assert.equal(glCount('glossy_args'), glossy.g.timeChunks);
  assert.equal(glCount('glossy_flux'), glossy.g.timeChunks * glossy.g.glossyTime.iters);
  assert.equal(glCount('glossy_apply'), glossy.g.timeChunks * glossy.g.glossyTime.iters);
  assert.equal(glCount('glossy_settle'), glossy.g.timeChunks);
  assert.equal(glCount('glossy_fallback'), 0);
});
