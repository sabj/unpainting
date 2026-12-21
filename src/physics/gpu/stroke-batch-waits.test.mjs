import test from 'node:test';
import { AsyncLocalStorage } from 'node:async_hooks';
import assert from 'node:assert/strict';
import { GpuSheet } from './stepfull.mjs';
import { SectionBrushGpu } from './section-brush-gpu.mjs';
import { instrumentDispatches } from './dispatch-profile.mjs';
import { BrushReadbacks } from './stepfull.mjs';
test('deferred cell reads keep their originating op across worker messages', async () => {
  const d = device(), profile = instrumentDispatches(d, new AsyncLocalStorage());
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const deferred = profile.run('deliveryCells', async () => {
    await d.createBuffer({ size: 16 }).mapAsync(1);
    await gate;
    await d.createBuffer({ size: 124 }).mapAsync(1);
  });
  await profile.run('step', () => d.createBuffer({ size: 8 }).mapAsync(1));
  release();
  await deferred;
  assert.deepEqual(profile.snapshot().readbacks, { deliveryCells: { n: 2, bytes: 140 }, step: { n: 1, bytes: 8 } });
});

function device() {
  globalThis.GPUBufferUsage = { COPY_SRC: 1, COPY_DST: 2, MAP_READ: 4 };
  globalThis.GPUMapMode = { READ: 1 };
  return {
    queue: { submit() {}, async onSubmittedWorkDone() {} },
    createBuffer({ size }) { const data = new ArrayBuffer(size); return { size, destroyed: false, async mapAsync() {}, getMappedRange(offset = 0, bytes = size) { return data.slice(offset, offset + bytes); }, unmap() {}, destroy() { this.destroyed = true; } }; },
    createCommandEncoder() { return { copyBufferToBuffer() {}, finish() { return {}; }, beginComputePass() { return { setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, dispatchWorkgroupsIndirect() {}, end() {} }; } }; },
  };
}
for (const pooled of [true, false]) test(`resident section stroke+flow batches do not block before a state decision (${pooled ? 'production writeBuffer' : 'per-stroke uploads'})`, { timeout: 2000 }, async t => {
  const d = device(), uploads = [], maps = [];
  let finishQueue;
  const queueDone = new Promise(resolve => { finishQueue = resolve; });
  d.queue.onSubmittedWorkDone = () => queueDone;
  if (pooled) d.queue.writeBuffer = () => {};
  const create = d.createBuffer;
  d.createBuffer = options => {
    const buffer = create(options);
    if (options.mappedAtCreation) uploads.push(buffer);
    buffer.mapAsync = () => new Promise(resolve => maps.push(resolve));
    return buffer;
  };
  const telemetry = instrumentDispatches(d);
  const h = { device: d, batch: true, SB: 1000, b: { BSTR: {} },
    timestamps: { begin: e => e.beginComputePass() }, batchItems: [], brushSlots: new Map(), epoch: 0,
    stepsInPass(pass, steps) { for (let i = 0; i < steps; i++) pass.dispatchWorkgroups(1); },
    brushBuffer: GpuSheet.prototype.brushBuffer, flushStrokes: GpuSheet.prototype.flushStrokes };
  // the production section-brush queue, its scratch already large enough and its kernels stood in for
  const brush = Object.assign(Object.create(SectionBrushGpu.prototype), { sheet: h, dataWords: Infinity, pSmall: [{}, {}, {}, {}] });
  t.after(() => { finishQueue(); h.brushReadbacks?.destroy(); });
  // one lane and one pigment; one step, off the sheet (one small dispatch), with two flows after it
  const s0 = 40, sp = 33, data = new Float32Array(s0 + sp), U = new Uint32Array(data.buffer);
  U[0] = 1; U[1] = 1; U[s0 + 27] = 2; U[s0 + 28] = 0xFFFFFFFF;
  for (let i = 0; i < 32; i++) {
    const out = await brush.run(data, { planFloats: 40, nSteps: 1, sp, s0, slot: i, seq: i + 1, state: i });
    assert.equal(out, null);
  }
  // flushStrokes defers destruction of per-stroke upload buffers until queue completion.
  // Telemetry counts that callback registration as a wait; the unresolved promise
  // above proves it cannot block stroke submission. Production reuses writeBuffer staging.
  assert.deepEqual(telemetry.waitKinds, pooled ? {} : { queue: 1 });
  assert.equal(telemetry.waits, pooled ? 0 : 1);
  assert.equal(maps.length, 0, '32 strokes and their flow steps must not map GPU state');
  assert.equal(uploads.length, pooled ? 0 : 32);
  assert.ok(uploads.every(buffer => !buffer.destroyed), 'submitted uploads must survive until the queue finishes');
  assert.equal(telemetry.submissions, 1); assert.equal(telemetry.dispatches, 96);
  let stateReady = false;
  const reading = GpuSheet.prototype.brushState.call(h, 31, 32).then(state => { stateReady = true; return state; });
  await Promise.resolve();
  assert.equal(maps.length, 1); assert.equal(stateReady, false, 'a state decision must wait for its map');
  maps.shift()();
  const state = await reading;
  assert.equal(state.length, 40); assert.equal(telemetry.waits, pooled ? 1 : 2);
  assert.deepEqual(telemetry.waitKinds, pooled ? { map: 1 } : { queue: 1, map: 1 });
  assert.deepEqual(telemetry.betweenWaits, pooled ? { '2/2/96': 1 } : { '1/1/96': 1, '1/1/0': 1 });
  await assert.rejects(GpuSheet.prototype.brushState.call(h, 31, 999), /stale/);
  assert.equal(telemetry.waits, pooled ? 1 : 2, 'invalid brush state must not issue a readback');
  finishQueue();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(uploads.every(buffer => buffer.destroyed), 'completed uploads must be retired');
});
test('double-buffered staging overlaps reads and reuses both slots', async () => {
  const d = device(), pending = []; let allocations = 0;
  const create = d.createBuffer;
  d.createBuffer = options => { allocations++; const b = create(options); b.mapAsync = () => new Promise(resolve => pending.push(resolve)); return b; };
  const pool = new BrushReadbacks(d), a = pool.read({}, 16), b = pool.read({}, 16);
  assert.equal(allocations, 2); assert(pool.slots.every(slot => slot.busy));
  pending.splice(0).forEach(resolve => resolve()); await Promise.all([a, b]);
  const c = pool.read({}, 16); pending.splice(0).forEach(resolve => resolve()); await c;
  assert.equal(allocations, 2); pool.destroy();
});
test('dispatch telemetry includes zero-dispatch transfers and queue waits', async () => {
  const d = device(), p = instrumentDispatches(d);
  d.queue.submit([d.createCommandEncoder().finish()]); await d.queue.onSubmittedWorkDone();
  assert.deepEqual(p.snapshot().betweenWaits, { '1/1/0': 1 }); assert.deepEqual(p.waitKinds, { queue: 1 });
});
test('dispatch telemetry counts dispatches and workgroups by kernel and op, readbacks by op', async () => {
  const d = device(); d.createComputePipeline = desc => ({ label: desc.label }); const p = instrumentDispatches(d);
  const a = d.createComputePipeline({ label: 'lv_cg_a#{"LVPAR":1}' }), e = d.createCommandEncoder(), pass = e.beginComputePass();
  p.op = 'step'; pass.setPipeline(a); pass.dispatchWorkgroups(4); pass.dispatchWorkgroups(2, 3); pass.end(); d.queue.submit([e.finish()]);
  p.op = 'down'; await d.createBuffer({ size: 64 }).mapAsync(1);
  const s = p.snapshot();
  assert.deepEqual(s.kernels.lv_cg_a, { dispatches: 2, indirect: 0, workgroups: 10, ops: { step: 2 } });
  assert.equal(s.passes, 1); assert.deepEqual(s.readbacks, { down: { n: 1, bytes: 64 } });
});
