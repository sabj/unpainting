// The GPU half of the sheet backend, in a worker thread. The painter's main thread runs the brush and blocks on
// Atomics.wait for the few results it needs (a rectangle of the sheet, a dry, a layer); everything else is posted and
// runs in order. Rectangles and layers travel in SharedArrayBuffers named in workerData.
import { parentPort, workerData } from 'node:worker_threads';
import { openGpu, GpuSheet } from './stepfull.mjs';
import { writeAdapterEvidence } from './link.mjs';
import { GpuOpticalComposite } from './optical-gpu.mjs';
import { createHash } from 'node:crypto';
import { observeFrontier } from './frontier-layout.mjs';
import { instrumentDispatches } from './dispatch-profile.mjs';
import { watchDevice, markBroken, assertHealthy, brokenReason } from './device-health.mjs';

// Direct library callers may choose one thread. The pool starts on the first large curved edge or pressure grid.
const edgePool = workerData.edgeThreads > 1 ? await import('../sheet-par.mjs') : null;
edgePool?.useEdgeThreads(workerData.edgeThreads);
const keepAlive = setInterval(() => {}, 1000);
const RING_FLOATS = 6144; // must match link.mjs
const ring = new Float32Array(workerData.ring), done = new Int32Array(workerData.done), sumData = new Float32Array(workerData.sum);
const ctrl = new Int32Array(workerData.ctrl), rectData = new Float32Array(workerData.rect), layerData = new Float32Array(workerData.layer), err = new Uint8Array(workerData.err);
function ack() { Atomics.store(ctrl, 0, 1); Atomics.notify(ctrl, 0); }
function fail(msg, status = 0) {
  try{opticalPort?.postMessage({error:String(msg)});}catch{}
  const b = new TextEncoder().encode(String(msg).slice(0, err.length - 1));
  err.fill(0); err.set(b); ctrl[2] = 1;
  Atomics.store(ctrl, 3, status || 2);
  Atomics.notify(ctrl, 3);
  for (let i = 0; i < done.length; i++) {
    Atomics.store(done, i, -1);
    Atomics.notify(done, i);
  }
  ack();
}
process.on('uncaughtException', err => {
  console.error('[gpu-worker uncaught]', err);
  fail(err.stack ?? err.message, 2);
});
process.on('unhandledRejection', reason => {
  console.error('[gpu-worker unhandled]', reason);
  fail(reason?.stack ?? reason?.message ?? String(reason), 2);
});
process.on('exit', () => {
  if (Atomics.load(ctrl, 3) === 0) {
    Atomics.store(ctrl, 3, 2);
    Atomics.notify(ctrl, 3);
  }
});
// ctrl: 0 ack, 1 int result, 2 failed, 3 status (0 booting, 1 ready, 2 unavailable), 4 layer returned by a dry, 5 layer pushed by a dry, 6 wet tiles left by the last step
let gpu = null, sheet = null, chain = Promise.resolve(), watcher = null;
const queuedDrys=[];let queuedPaperZero=false,queuedCleanZeroBase=false;
let fullBrushPigments = false;
function signedZero(a) { const bits = new Uint32Array(a.buffer, a.byteOffset, a.length); return bits.includes(0x80000000); }
// GPU_SIGNED_ZERO=ignore (Fast): a -0 pigment value is zero; strokes keep the active-pigment kernel instead of switching
// every later stroke to the all-pigment one for bit-exact signed zeros
const IGNORE_SIGNED_ZERO = process.env.GPU_SIGNED_ZERO === 'ignore';
function brushPigments(m) { if (IGNORE_SIGNED_ZERO) { m.data[35] = 0; return; } fullBrushPigments ||= m.data[35] !== 0; if (fullBrushPigments) m.data[35] = 1; }

const asyncDry=process.env.GPU_ASYNC_DRY==='1' && process.env.GPU_RESIDENT==='1';let workerWetMask=0,workerTopMask=0;const brushMasks=new Map();
function strokeMask(m){if(!asyncDry)return;workerWetMask|=(m.info.mask??0)|(brushMasks.get(m.info.restore??m.info.state)??0);const mask=(workerWetMask|workerTopMask)>>>0;gpu.setAct(mask);brushMasks.set(m.info.state,mask);}
// A pore-only dry tail preserves inert G outside M. Neither water-zero nor a
// new TOP certifies pigment-zero; old TOP pigment could also have lifted.
function driedMask(r,zeroBase){if(!asyncDry)return;if(zeroBase)workerWetMask=0;else workerWetMask|=workerTopMask;if(r.pushed)workerTopMask=r.topMask??0;gpu.setAct(workerWetMask|workerTopMask);}
// A pushed layer and zero water do not rule out inert G outside M. Reuse the
// whole-sheet G/P/D reduction: eight metadata bytes, no wet-field download.
async function dryZeroBase(r) {
  if (!r.pushed || !gpu.lastDryZero) return false;
  const metadata = await gpu.uploadMetadata([0, 0, gpu.w, gpu.h]);
  return metadata.mask === 0 && (IGNORE_SIGNED_ZERO || !metadata.signedZero);
}

// the frame worker's port (framer.mjs), and the order frames and finished layers are handed to it in: the order they were
// taken in the queue, whatever order their read-backs land in
let opticalPort=null,opticalChain=Promise.resolve();
let framePort = null, frameChain = Promise.resolve();
const toFrames = (p, build) => { frameChain = frameChain.then(() => p).then(v => { const { msg, transfer } = build(v); framePort.postMessage(msg, transfer); }).catch(e => { console.error('gpu worker frame error', e); fail(e.stack ?? e.message); }); };

// Normal profiling preserves scheduling. Serial profiling is diagnostic only: its wall timings include queue waits.
const PROF = process.env.GPU_PROF === '1' ? {} : null;
const SERIAL_PROF = !!PROF && process.env.GPU_PROF_SERIAL === '1';
globalThis.GPU_PROF = SERIAL_PROF ? PROF : null;
const padd = (k, ms, n = 1) => { const e = PROF[k] ??= { ms: 0, n: 0 }; e.ms += ms; e.n += n; };

// Consecutive step messages collapse into one gpu.step(n): the steps are only needed when something reads or writes the sheet
// (a rectangle, a dry, a finish), and one submit per step costs more than the step does on a small wet area.
let pendingSteps = 0;
const flushSteps = async () => {
  if (!pendingSteps) return;
  const n = pendingSteps, t = PROF ? performance.now() : 0, efBefore = PROF?.['phase:efRefresh']?.ms ?? 0; pendingSteps = 0; await gpu.advance(n);
  if (PROF) {
    if (SERIAL_PROF) await gpu.idle();
    const elapsed = performance.now() - t;
    padd('advance', elapsed, n);
    padd('advanceNonPressure', elapsed - ((PROF['phase:efRefresh']?.ms ?? 0) - efBefore), n);
  }
};

async function handle(m) {
  // An error can wake the painter before this queued message starts. Do not create
  // more Dawn promises on the broken device while the painter closes the worker.
  if (m.op === 'close') return handleOp(m);
  assertHealthy(workerData.health);
  if (m.op === 'step') { pendingSteps += m.n; return; }
  if (m.op !== 'init') { if (gpu?.device.dispatchProfile) gpu.device.dispatchProfile.op = 'step'; await flushSteps(); }
  if (gpu?.device.dispatchProfile) gpu.device.dispatchProfile.op = m.op;
  if (SERIAL_PROF && m.op !== 'init' && m.op !== 'prof') {
    const t = performance.now();
    if (m.op === 'sectionStroke') {
      brushPigments(m); strokeMask(m);
      const out = await gpu.runSectionStroke(m.data, {...m.info,slot:m.slot,seq:m.seq}); if(out===null) return; ring.set(out, m.slot * RING_FLOATS); Atomics.store(done, m.slot, m.seq); Atomics.notify(done, m.slot);
      padd(m.op, performance.now() - t); return;
    }
    await handleOp(m); await gpu.idle(); padd(m.op, performance.now() - t); return;
  }
  if (!PROF || m.op === 'init' || m.op === 'prof') return handleOp(m);
  const t = performance.now();
  try { return await handleOp(m); } finally { padd(m.op, performance.now() - t); }
}
async function handleOp(m) {
  switch (m.op) {
    case 'init': {
      let webgpu;
      try { webgpu = await import('webgpu'); } catch (e) { return fail(`the webgpu package is not installed (${e.code ?? e.message})`, 2); }
      let device, adapter;
      try { Object.assign(globalThis, webgpu.globals); ({ device, adapter } = await openGpu(webgpu.create(process.env.DAWN_FLAGS ? process.env.DAWN_FLAGS.split(' ') : []))); } catch (e) { return fail(`no WebGPU adapter (${e.message})`, 2); }
      watcher = watchDevice(device, text => { console.error('[gpu] device error:', text); markBroken(workerData.health, text); fail('GPU device error: ' + text); });
      if (PROF || process.env.GPU_TIMESTAMPS === '1') instrumentDispatches(device);
      sheet = m.sheet; sheet.layers = m.top ? [m.top] : [];
      fullBrushPigments = [...sheet.G, ...sheet.D, ...sheet.P, ...(m.top ?? [])].some(signedZero);
      try { gpu = await GpuSheet.create(device, sheet, m.O); await gpu.idle(); } catch (e) { return fail(`the GPU sheet could not start (${e.message})`, 2); }
      if (PROF) {
        // Inclusive wall times, without extra submissions or waits. Nested reads
        // can include earlier queued work; GPU timestamps measure execution.
        for (const name of ['efRefresh', 'readWords', 'readStepStatus', 'readDryChunk', 'runSectionStroke', 'surfaceLevel']) {
          if (typeof gpu[name] !== 'function') continue;
          const original = gpu[name].bind(gpu);
          gpu[name] = async (...args) => {
            const start = performance.now();
            try { return await original(...args); }
            finally { padd(`phase:${name}`, performance.now() - start); }
          };
        }
      }
      if(workerData.strokePlanMetadata)new Float64Array(workerData.strokePlanMetadata).set([gpu.strokePlanBudget.requestedMiB,gpu.strokePlanBudget.effectiveMiB,device.limits.maxStorageBufferBindingSize,device.limits.maxBufferSize]);
      const adapterInfo = Object.fromEntries(['vendor', 'architecture', 'device', 'description'].map(key => [key, String(adapter.info?.[key] ?? '')]));
      writeAdapterEvidence(workerData.adapterMetadata ? new Uint8Array(workerData.adapterMetadata) : null, { adapterInfo, dawnFlags: process.env.DAWN_FLAGS ? process.env.DAWN_FLAGS.split(' ') : [] });
      err.fill(0); err.set(new TextEncoder().encode(String(m.adapterNote ?? 'webgpu')));
      if(asyncDry){for(let k=0;k<gpu.K;k++){if([sheet.G[k],sheet.D[k],sheet.P[k]].some(a=>a.some(v=>v!==0)))workerWetMask|=1<<k;if(m.top?.[k]?.some(v=>v!==0))workerTopMask|=1<<k;}gpu.setAct(workerWetMask|workerTopMask);}
      ack();
      Atomics.store(ctrl, 3, 1); Atomics.notify(ctrl, 3);
      return;
    }
    case 'opticalInit': {
      gpu.flushStrokes(); await gpu.optical?.drain(); gpu.optical?.destroy(); gpu.optical = null;
      gpu.optical = await GpuOpticalComposite.create(gpu.device, gpu.n, gpu.pigments, m.micro, gpu.w);
      const cut = gpu.resistMask && m.resistFrom != null ? Math.min(m.lower.length, Math.max(0, m.resistFrom - 1)) : m.lower.length;
      for (let i = 0; i < cut; i++) gpu.optical.append(m.lower[i]);
      if (gpu.resistMask) gpu.optical.beginMask(gpu.resistMask, m.resistFrom > 1 && m.resistFrom === m.count ? gpu.b.TOP : null);
      for (let i = cut; i < m.lower.length; i++) gpu.optical.append(m.lower[i]);
      gpu.opticalCount = m.count; break;
    }
    case 'opticalPort': opticalPort=m.port;return;
    case 'opticalSnap': {
      gpu.flushStrokes();const wet=gpu.optical.sumWet(gpu.b.G,gpu.b.D,gpu.b.P);
      const {ready}=await gpu.optical.capture(m.base,gpu.hasTop?[gpu.b.TOP,wet]:[wet],true);
      opticalChain=opticalChain.then(()=>ready).then(rgb=>opticalPort.postMessage({id:m.id,rgb},[rgb.buffer])).catch(error=>fail(error.stack??error.message));
      return;
    }
    case 'opticalFrame': {
      gpu.flushStrokes();const wet=gpu.optical.sumWet(gpu.b.G,gpu.b.D,gpu.b.P);
      const rgb=await gpu.optical.frame(m.base,gpu.hasTop?[gpu.b.TOP,wet]:[wet],true);
      new Uint8Array(rectData.buffer,0,rgb.length).set(rgb);break;
    }
    case 'opts': gpu.setOptions(m.o); return;
    case 'act': if(!asyncDry)gpu.setAct(m.mask); return;
    case 'down': { const p = await gpu.readRect(m.rect); rectData.set(p); break; }
    case 'downRects': { rectData.set(await gpu.readRects(m.rects, m.mask)); break; }
    case 'pigmentDown': { rectData.set(await gpu.readPigmentCells(m.k,m.cells)); break; }
    case 'pigmentUp': {
      fullBrushPigments ||= signedZero(m.data);
      if(asyncDry){workerWetMask|=1<<m.k;gpu.setAct(workerWetMask|workerTopMask);}
      gpu.writePigmentCells(m.k,m.cells,m.data,m.rect);break;
    }
    case 'paperGate': { rectData.set(await gpu.readPaperGate(m.indices, m.full)); break; }
    case 'paperDown': { const p = await gpu.readPaperRects(m.rects ?? [m.rect]); rectData.set(p); break; }
    case 'up': { fullBrushPigments ||= m.signedZero || signedZero(m.data ?? rectData); if(asyncDry){workerWetMask|=m.mask??0;gpu.setAct(workerWetMask|workerTopMask);} const [, , rw, rh] = m.rect; gpu.writeRect(m.rect, m.data ?? rectData.slice(0, rw * rh * gpu.planes()), m.logicalRect); break; }
    case 'upRects': { fullBrushPigments ||= m.signedZero || signedZero(m.data); if(asyncDry){workerWetMask|=m.mask??0;gpu.setAct(workerWetMask|workerTopMask);} gpu.writeRects(m.rects,m.data,m.logicalRect,m.transferMask); break; }
    case 'upNoop': { fullBrushPigments ||= m.signedZero; if(asyncDry){workerWetMask|=m.mask??0;gpu.setAct(workerWetMask|workerTopMask);} gpu.writeRect(null, null, m.logicalRect); break; }
    case 'upReduced': {
      gpu.writeRect(m.rect, m.data ?? null, m.logicalRect);
      const metadata = await gpu.uploadMetadata(m.logicalRect);
      fullBrushPigments ||= metadata.signedZero;
      if (asyncDry) { workerWetMask |= metadata.mask; gpu.setAct(workerWetMask | workerTopMask); }
      // 7/8/9 belong to dry routes. These dedicated slots are written before ACK.
      ctrl[10] = metadata.mask; ctrl[11] = metadata.signedZero ? 1 : 0;
      break;
    }
    case 'dryQueued': {
      gpu.setOptions(m.o);const steps=await gpu.dry(m.max,m.o,m.params),oldMask=gpu.topMask??m.initialTopMask??0;
      const r=await gpu.fix(null,oldMask,true);queuedPaperZero=gpu.lastDryZero;queuedCleanZeroBase=await dryZeroBase(r);driedMask(r,queuedCleanZeroBase);queuedDrys.push([steps,r.hadTop?1:0,r.pushed?1:0,r.topMask??oldMask,r.archive??0,oldMask]);break;
    }
    case 'drainDrys': {
      if(queuedDrys.length*6>rectData.length)throw new Error('Dry metadata queue exceeded shared mailbox');
      new Uint32Array(rectData.buffer).set(queuedDrys.flat());ctrl[1]=queuedDrys.length;ctrl[12]=queuedPaperZero?1:0;ctrl[13]=queuedCleanZeroBase?1:0;queuedDrys.length=0;break;
    }
    case 'dry': case 'dryEnd': {
      if (m.op === 'dry') { gpu.setOptions(m.o); ctrl[1] = await gpu.dry(m.max, m.o, m.params); } else ctrl[1] = await gpu.dryEnd(); ctrl[6] = gpu.lastStillWet ?? 0; // wet cells a dry sent with allowWet left to evaporate in place
      // fix(): the layer it supersedes comes back through layerData, the deposit becomes the new top layer
      const defer = gpu.resident && !framePort;
      const r = await gpu.fix(gpu.hasTop && !defer ? layerData.subarray(0, gpu.K * gpu.n) : null, m.topMask, defer);
      ctrl[12] = gpu.lastDryZero ? 1 : 0; // exact whole-sheet zero water/pore certificate
      const zeroBase = await dryZeroBase(r); ctrl[13] = zeroBase ? 1 : 0; // separate zero residual pigment certificate
      driedMask(r,zeroBase);ctrl[9] = r.archive ?? 0;
      ctrl[4] = r.hadTop ? 1 : 0; ctrl[5] = r.pushed ? 1 : 0; ctrl[7] = r.topMask ?? 0;
      // the superseded layer is now under the top: the frame worker lays it into its composite
      if (framePort && r.pushed && r.hadTop) {
        const K = gpu.K, n = gpu.n, ks = []; for (let k = 0; k < K; k++) if (m.topMask === undefined || (m.topMask >>> k) & 1) ks.push(k);
        const data = new Float32Array(ks.length * n); ks.forEach((k, q) => data.set(layerData.subarray(k * n, (k + 1) * n), q * n));
        toFrames(null, () => ({ msg: { type: 'lower', ks, data }, transfer: [data.buffer] }));
      }
      break;
    }
    case 'framePort': framePort = m.port; return;
    case 'snap': {
      const p = gpu.snapshot(m);
      toFrames(p, v => ({ msg: { type: 'snap', id: m.id, ...v }, transfer: [v.data.buffer] }));
      return;
    }
    // a dry in parts (link.mjs dry with a watcher): ctrl[1] the steps taken, ctrl[8] 1 once the sheet is dry
    case 'dryBegin': gpu.setOptions(m.o); gpu.dryBegin(m.max, m.o, m.params); break;
    case 'dryAdvance': { const r = await gpu.dryAdvance(m.until ?? Infinity); ctrl[1] = r.t; ctrl[8] = r.done ? 1 : 0; break; }
    case 'sums': { await gpu.wetSums(sumData, m.mask); break; }
    case 'lowerBatch': { await gpu.readArchives(m.ids, new Float32Array(m.output)); break; }
    case 'lowerDown': { await gpu.readArchive(m.id, layerData); break; }
    case 'topDownRect': { await gpu.readTopRect(layerData, m.rect, m.mask); break; }
    case 'topDown': { await gpu.readTop(layerData, m.mask); break; }
    case 'topSums': { await gpu.readTopAndSums(layerData, sumData, m.mask, m.sumMask); break; }
    case 'fixedBedUp': { gpu.flushStrokes(); gpu.device.queue.writeBuffer(gpu.b.DEP,gpu.n*8,m.bed); break; }
    case 'topUp': { fullBrushPigments ||= signedZero(layerData); const K = gpu.K, n = gpu.n, mask = (m.mask !== undefined ? m.mask : ((1 << K) - 1)) >>> 0; if(asyncDry){workerTopMask=mask;gpu.setAct(workerWetMask|workerTopMask);} gpu.uploadTop(layerData.slice(0, K * n)); gpu.topMask = mask; break; }
    case 'resist': { gpu.setResist(m.mask); break; }
    case 'brushState': {
      const out=await gpu.brushState(m.state,m.seq); ring.set(out,m.slot*RING_FLOATS);
      Atomics.store(done,m.slot,m.seq); Atomics.notify(done,m.slot); break;
    }
    case 'sectionStroke': {
      brushPigments(m); strokeMask(m);
      // not awaited: the next message is handled while the GPU lays this one; its brush state lands in the ring when it is done
      gpu.runSectionStroke(m.data, {...m.info,slot:m.slot,seq:m.seq}).then(out => { if(out===null) return; ring.set(out, m.slot * RING_FLOATS); Atomics.store(done, m.slot, m.seq); Atomics.notify(done, m.slot); }).catch(e => { console.error('gpu worker error', e); fail(e.stack ?? e.message); });
      // a stroke laid in parts (its flows wait for the edge feed's geometry, section-brush-gpu.mjs strokeEncoding) holds the next message
      if (gpu.encoding) await gpu.encoding;
      return;
    }
    case 'idle': await gpu.idle(); break;
    case 'counters': { const c = await gpu.counters(); ctrl[1] = c[1]; ctrl[6] = c[4]; break; }
    case 'demandCheckState': {
      if(process.env.GPU_DEMAND_CHECK!=='1')throw new Error('Demand diagnostic is disabled');
      const hashes={};let frontier=null;
      for(const [name,buffer] of Object.entries(gpu.b)){
        if(['PACK','RC','UPLOAD_META','U'].includes(name))continue;
        let bytes=await gpu.readWords(name,buffer.size);
        if(name==='FLAGS2' && process.env.GPU_DEMAND_RAW==='1'){
          frontier=observeFrontier(new Uint32Array(bytes),gpu.ntiles);
        }
        if(name==='TL'){
          const raw=new Uint32Array(bytes),count=raw[gpu.ntiles];
          bytes=new Uint32Array([count,...Array.from(raw.subarray(0,count)).sort((a,b)=>a-b)]).buffer;
        }
        hashes[name]=createHash('sha256').update(new Uint8Array(bytes)).digest('hex');
      }
      const data=new TextEncoder().encode(JSON.stringify({...(process.env.GPU_DEMAND_LIFECYCLE==='1'?{demandResources:{allocated:!!gpu.b.UPLOAD_META,setupCount:gpu.demandSetupCount??0,generation:gpu.allocationGeneration}}:{}),hashes,act:gpu.act,fullBrushPigments,workerWetMask,workerTopMask,...(frontier?{frontier}:{}),hostEpoch:gpu.epoch,hold:gpu.hold,knownDry:gpu.knownDry}));
      new Uint8Array(rectData.buffer).set(data);ctrl[1]=data.length;break;
    }
    case 'dryStats': {const m=gpu.dryTelemetry??{};ctrl[1]=m.calls??0;ctrl[4]=m.fastChunk??50;ctrl[6]=m.lastWetCounter??-1;ctrl[12]=m.counterReads??0;ctrl[13]=Math.min(2147483647,Math.round((m.counterReadMs??0)*1000));ctrl[14]=m.fastIterations??0;ctrl[15]=m.fastChunks??0;break;}
    case 'prof': { gpu.flushStrokes(); await gpu.lvAdapt(); const b = new TextEncoder().encode(JSON.stringify({ ...(PROF ?? {}), edgeRefreshProfile: gpu.ef?.refreshProfile ?? null, sectionStats: gpu.sectionBrush ? { smallDispatches: gpu.sectionBrush.smallDispatches ?? 0, largeSteps: gpu.sectionBrush.largeSteps ?? 0, footprints: gpu.sectionBrush.footprints } : null, levelStats: gpu.levelStats?.() ?? null, dryTelemetry: gpu.dryTelemetry ?? null, gpuDistanceBoxes: gpu.gpuDistanceBoxes ?? 0, edgeFluxThreads: edgePool?.threads() ?? 1, edgeFluxJobs: edgePool?.stats()?.edgeFlux ?? 0, pressureRestricts: edgePool?.stats()?.pressureRestricts ?? 0, capabilities: { wetCounterPolicy: 'on-demand; frontier maintained every step', fastDryChunkPolicy: 'adaptive 50/150/200; explicit override supported', maxStorageBuffersPerShaderStage: gpu.device.limits.maxStorageBuffersPerShaderStage, fusedWetScan: gpu.device.limits.maxStorageBuffersPerShaderStage >= 10 }, timingScope: SERIAL_PROF ? 'legacy serialized worker wall time' : 'worker handling wall time; data-dependent readbacks include queued GPU work; unawaited stroke execution excluded', dispatchBatches: gpu.device.dispatchProfile?.snapshot(), timestamps: await gpu.timestamps.result(), optical: gpu.optical ? { ...gpu.optical.stats, timestamps: await gpu.optical.timestamps.result() } : null })); new Uint8Array(rectData.buffer).set(b); ctrl[1] = b.length; break; }
    // Drain device-loss callbacks before the painter terminates this worker's native JS environment.
    case 'close': clearInterval(keepAlive);
      // A broken device gets no new Dawn work promises while the painter closes its worker.
      if (!brokenReason(workerData.health)) { try { await opticalChain; } catch {} try { await frameChain; } catch {} try { await gpu?.optical?.drain?.(); } catch {} try { await gpu?.idle(); } catch {} }
      try { const device = gpu?.device; device?.destroy?.(); await device?.lost; } catch {} break;
  }
  if (m.wait !== false) ack();
}
parentPort.on('message', m => { watcher?.tick(); chain = chain.then(() => handle(m)).catch(e => { console.error('gpu worker error', e); fail(e.stack ?? e.message); }); });
