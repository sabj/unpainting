// The engine's home in Node: a worker thread that runs engine-core.mjs for the painter's thread. link.mjs posts operations;
// for those it waits on, the answer goes into shared memory and the wait ends (Atomics.wait there, ack here). Rectangles,
// layers and sums travel in the SharedArrayBuffers named in workerData.
import { parentPort, workerData } from 'node:worker_threads';
import { AsyncLocalStorage } from 'node:async_hooks';
import { openGpu, precompilePipelines } from './stepfull.mjs';
import { Engine } from './engine-core.mjs';
import { writeAdapterEvidence } from './link.mjs';
import { markBroken, brokenReason } from './device-health.mjs';

// Direct library callers may choose one thread. The pool starts on the first large curved edge or pressure grid.
const edgePool = workerData.edgeThreads > 1 ? await import('../sheet-par.mjs') : null;
edgePool?.useEdgeThreads(workerData.edgeThreads);
const keepAlive = setInterval(() => {}, 1000);
const RING_FLOATS = 6144; // must match link.mjs
let shared, options, health, ring, sums, top, rect, layer, done, ctrl, err, mail;
/** The memory shared with the painter for one sheet: a worker kept for another sheet (GpuLink.release) is given that one's. */
function take(data) {
  const floats = name => new Float32Array(data[name]);
  shared = data; ({ options, health } = data);
  ring = floats('ring'); sums = floats('sum'); top = floats('top'); rect = floats('rect'); layer = floats('layer');
  done = new Int32Array(data.done); ctrl = new Int32Array(data.ctrl); err = new Uint8Array(data.err); mail = new Uint8Array(data.rect);
}
take(workerData);
let engine = null, home = null; // home: the device, which outlives a sheet with every kernel compiled for it
const mem = { live: 0, peak: 0 };

function ack() { Atomics.store(ctrl, 0, 1); Atomics.notify(ctrl, 0); }
function setStatus(status) { Atomics.store(ctrl, 3, status); Atomics.notify(ctrl, 3); }
// tell the painter, wherever it waits: on an answer, on a brush, on the start
function fail(message) {
  try { engine?.opticalFrames?.postMessage({ error: String(message) }); } catch { /* the frame worker is gone */ }
  try { engine?.recordFrames?.postMessage({ error: String(message) }); } catch { /* the recorder is gone */ }
  err.fill(0); err.set(new TextEncoder().encode(String(message).slice(0, err.length - 1))); ctrl[2] = 1;
  setStatus(2);
  for (let i = 0; i < done.length; i++) { Atomics.store(done, i, -1); Atomics.notify(done, i); }
  ack();
}
for (const event of ['uncaughtException', 'unhandledRejection']) process.on(event, e => { console.error(`[gpu thread ${event}]`, e); fail(e?.stack ?? e?.message ?? e); });
process.on('exit', () => { if (Atomics.load(ctrl, 3) === 0) setStatus(2); });

async function openHome() {
  const flags = process.env.DAWN_FLAGS?.split(' ') ?? [];
  let webgpu, opened;
  try { webgpu = await import('webgpu'); } catch (e) { return fail(`the webgpu package is not installed (${e.code ?? e.message})`); }
  try { Object.assign(globalThis, webgpu.globals); opened = await openGpu(webgpu.create(flags), { ...options, hardware: true }); } catch (e) { return fail(`no WebGPU adapter (${e.message})`); }
  const { device, adapter } = opened;
  // every buffer the engine makes is counted, live and at its peak (the 'memory' op; gpuStats.gpuMemory)
  const create = device.createBuffer.bind(device);
  device.createBuffer = desc => {
    const b = create(desc), destroy = b.destroy.bind(b); let live = true;
    mem.live += desc.size; mem.peak = Math.max(mem.peak, mem.live);
    b.destroy = () => { if (live) { live = false; mem.live -= desc.size; } destroy(); };
    return b;
  };
  return { device, adapter, flags };
}
/** The device and a painting's kernels, made before there is a sheet (link.mjs warmGpu). What fails here is tried again, and told of, when the sheet comes. */
async function warm({ fixedBed }) {
  try { home ??= await openHome(); if (home) await precompilePipelines(home.device, { fixedBed, lazy: false, waitForExtras: true }); } catch { /* the sheet's own start says what is wrong */ }
}
async function start(m) {
  if (m.shared) take(m.shared);
  if (engine) { await engine.leave(); engine = null; }
  home ??= await openHome(); if (!home) return;
  const { device, adapter, flags } = home;
  try {
    engine = await Engine.create(device, { ...m, options, layer,
      profileContext: options.profile || options.timestamps ? new AsyncLocalStorage() : undefined,
      onBrush(slot, seq, state) { ring.set(state, slot * RING_FLOATS); Atomics.store(done, slot, seq); Atomics.notify(done, slot); },
      onError(text, device) { console.error('[gpu]', text); if (device) markBroken(health, device); fail(text); } });
  } catch (e) { return fail(`the GPU sheet could not start (${e.message})`); }
  const budget = engine.gpu.strokePlanBudget;
  new Float64Array(shared.strokePlanMetadata).set([budget.requestedMiB, budget.effectiveMiB, device.limits.maxStorageBufferBindingSize, device.limits.maxBufferSize]);
  writeAdapterEvidence(new Uint8Array(shared.adapterMetadata), { adapterInfo: Object.fromEntries(['vendor', 'architecture', 'device', 'description'].map(key => [key, String(adapter.info?.[key] ?? '')])), dawnFlags: flags });
  ack(); setStatus(1);
}

// An answer's way into shared memory: arrays go into the rectangle buffer as they are; numbers go into ctrl, whose words are
// 0 ack, 1 a count (steps, bytes), 2 failed, 3 status (0 starting, 1 ready, 2 gone), 4-7, 9, 12-15 as written here.
const put = { dryAdvance(r) { ctrl[1] = r.t; ctrl[8] = r.done ? 1 : 0; }, delta(bytes) { ctrl[1] = bytes; },
  dry(r) {
    ctrl[1] = r.steps; ctrl[6] = r.stillWet; // wet cells a dry sent with allowWet left to evaporate in place
    ctrl[4] = r.hadTop ? 1 : 0; ctrl[5] = r.pushed ? 1 : 0; ctrl[7] = r.topMask ?? 0; ctrl[9] = r.archive; ctrl[12] = r.dryZero ? 1 : 0; ctrl[13] = r.clean ? 1 : 0;
  },
  drainDrys({ drys, dryZero, clean }) {
    if (drys.length * 6 > rect.length) throw new Error('Dry metadata queue exceeded shared mailbox');
    new Uint32Array(rect.buffer).set(drys.flatMap(d => [d.steps, d.hadTop ? 1 : 0, d.pushed ? 1 : 0, d.topMask, d.archive, d.oldMask]));
    ctrl[1] = drys.length; ctrl[12] = dryZero ? 1 : 0; ctrl[13] = clean ? 1 : 0;
  },
  dryStats(d) { ctrl[1] = d.calls ?? 0; ctrl[4] = d.fastChunk ?? 50; ctrl[6] = d.lastWetCounter ?? -1; ctrl[12] = d.counterReads ?? 0; ctrl[13] = Math.min(2147483647, Math.round((d.counterReadMs ?? 0) * 1000)); ctrl[14] = d.fastIterations ?? 0; ctrl[15] = d.fastChunks ?? 0; },
  prof(profile) {
    const text = new TextEncoder().encode(JSON.stringify({ ...profile, edgeFluxThreads: edgePool?.threads() ?? 1, edgeFluxJobs: edgePool?.stats()?.edgeFlux ?? 0, pressureRestricts: edgePool?.stats()?.pressureRestricts ?? 0 }));
    mail.set(text); ctrl[1] = text.length;
  },
};
put.dryEnd = put.fix = put.dry;
put.adoptLayer = put.kitWet = v => { ctrl[1] = v; };

async function handle(m) {
  if (m.op === 'init') return start(m);
  if (m.op === 'warm') return warm(m);
  if (m.op === 'close') {
    clearInterval(keepAlive);
    try { await engine?.close(); } catch { /* it was broken already */ }
    return ack();
  }
  // what the painter left in shared memory rather than in the message
  if (m.op === 'up') m.data ??= rect.slice(0, m.rect[2] * m.rect[3] * engine.gpu.planes());
  if (m.op === 'topUp') m.planes = layer.slice();
  if (m.op === 'delta') { m.sums = m.sumMask ? sums : null; m.top = m.topMask ? top : null; }
  // an answer collected later (GpuLink.later): its flag goes up when it is in m.out
  if (m.flag) m.done = () => { Atomics.store(m.flag, 0, 1); Atomics.notify(m.flag, 0); };
  if (m.op === 'memory') {
    const a = [...engine.gpu.archives.values()];
    new Float64Array(mail.buffer, 0, 4).set([mem.live, mem.peak, a.reduce((t, x) => t + x.buffer.size, 0), a.length]);
    return ack();
  }
  const answer = await engine.run(m);
  if (put[m.op]) put[m.op](answer);
  else if (ArrayBuffer.isView(answer)) mail.set(new Uint8Array(answer.buffer, answer.byteOffset, answer.byteLength));
  if (m.wait !== false) ack();
}
let started = null;
parentPort.on('message', m => {
  // the engine keeps the order of what it is given; only the start has to be over first
  const turn = m.op === 'init' || m.op === 'warm' ? (started = started ? started.then(() => handle(m)) : handle(m)) : started.then(() => handle(m));
  turn.catch(e => { if (!brokenReason(health)) console.error('gpu thread error', e); fail(e.stack ?? e.message); });
});
