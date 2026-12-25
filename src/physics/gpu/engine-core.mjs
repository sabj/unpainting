// The engine: a sheet that lives on the GPU, and every operation on it, run in the order asked. It knows no platform: no
// node: modules, no environment, no threads. node-host.mjs runs it in the painter's GPU thread; a browser's module worker
// can import it and await run() itself.
import { GpuSheet } from './stepfull.mjs';
import { canSkipFix, isDryAtEpoch, markDryDone, markDryFixed, invalidateDryState, invalidateFixedState } from './dry-state.mjs';
import { GpuOpticalComposite, GpuLayerPicture } from './optical-gpu.mjs';
import { instrumentDispatches } from './dispatch-profile.mjs';
import { watchDevice } from './device-health.mjs';
import { FineSheetGpu } from './fine-sheet-gpu.mjs';
import { PenGpu } from './pen-gpu.mjs';
import { graphitePass } from './graphite-gpu.mjs';
import { KitGpu } from './kit-gpu.mjs';
import { LiftGpu } from './lift-gpu.mjs';
import { markTiles } from './mark-tiles.mjs';
import { RowBrushGpu, rowBrushAnswer } from './row-brush-gpu.mjs';
import { FinishEngine } from './finish-engine.mjs';
import { FramePost, FrameDelta } from './frame-post-gpu.mjs';

const negativeZero = a => new Uint32Array(a.buffer, a.byteOffset, a.length).includes(0x80000000);
const holds = a => a.some(v => v !== 0);
const without = new Set(['step', 'init', 'prof']); // ops a serial profile does not time
// The operations that leave every dried layer under the top as it is; after any other the finish engine's running sum of
// them is made afresh (finish-engine.mjs below).
const KEEPS_LAYERS = new Set(['opts', 'act', 'idle', 'step', 'sectionStroke', 'rowStroke', 'brushState', 'brushReceipts', 'fix', 'dry', 'dryBegin', 'dryAdvance', 'dryEnd', 'dryQueued', 'drainDrys', 'dryStats', 'resist', 'fixedBed',
  'paperGate', 'sheetGate', 'recordPaper', 'paperReceipts', 'paperCells', 'opticalInit', 'opticalFrame', 'opticalSnap', 'recordSnap', 'finish', 'layerPicture', 'graphite', 'graphiteContacts', 'depositAdd', 'adoptLayer',
  'thicknessKeep', 'thicknessRead', 'thicknessSums', 'deliveries', 'deliveryCells', 'held', 'keptRead', 'keptWrite', 'keptGain', 'keptDrop', 'kitWet', 'memory', 'prof']);

export class Engine {
  /**
   * Put `sheet` on `device`. `sheet` is plain data as sheet.mjs holds it, `top` its newest dried layer or null, `O` the
   * physics options, `options` engine-options.mjs. `onBrush(slot, seq, state)` receives a stroke's brush when it is asked
   * for or done; `onError(text, deviceText, error)` a device error, or a failure in work nobody awaited (with its error). `layer` is room for K planes: a fix
   * that cannot leave the superseded layer on the GPU puts it there.
   */
  static async create(device, { sheet, top = null, O, options = {}, onBrush, onError, layer, profileContext }) {
    const e = new Engine();
    Object.assign(e, { options, onBrush, onError, layer, chain: Promise.resolve(), pendingSteps: 0, queuedDrys: [], queuedZero: null, wetMask: 0, topMask: 0,
      brushMasks: new Map(), opticalChain: Promise.resolve(), timings: options.profile ? {} : null });
    e.watcher = watchDevice(device, text => { e.broken = text; onError(`GPU device error: ${text}`, text); }, options);
    if (e.timings || options.timestamps) instrumentDispatches(device, profileContext);
    sheet.layers = top ? [top] : [];
    e.fullBrushPigments = [...sheet.G, ...sheet.D, ...sheet.P, ...(top ?? [])].some(negativeZero);
    const gpu = e.gpu = await GpuSheet.create(device, sheet, O, options); await gpu.idle();
    if (e.timings) {
      if (options.profileSerial) gpu.timings = e.timings;
      // Inclusive wall times, without extra submissions or waits. Nested reads can include earlier queued work; GPU
      // timestamps measure execution.
      for (const name of ['efRefresh', 'readWords', 'readStepStatus', 'readDryChunk', 'runSectionStroke', 'surfaceLevel']) {
        const original = gpu[name]?.bind(gpu);
        if (original) gpu[name] = async (...args) => { const start = performance.now(); try { return await original(...args); } finally { e.time(`phase:${name}`, start); } };
      }
    }
    if (options.asyncDry) {
      for (let k = 0; k < gpu.K; k++) { if ([sheet.G[k], sheet.D[k], sheet.P[k]].some(holds)) e.wetMask |= 1 << k; if (top && holds(top[k])) e.topMask |= 1 << k; }
      e.setChannels();
    }
    return e;
  }
  time(name, start, n = 1) { const t = this.timings[name] ??= { ms: 0, n: 0 }; t.ms += performance.now() - start; t.n += n; }
  setChannels() { this.gpu.setAct((this.wetMask | this.topMask) >>> 0); }

  /** Run one operation ({ op, ... }) after all those before it; resolves to what it returns. */
  run(m) { this.watcher.tick(); const done = this.chain.then(() => this.handle(m)); this.chain = done.catch(() => {}); return done; }
  async handle(m) {
    // a broken device gets no new work; its queue only has to empty
    if (this.broken) throw new Error(`GPU device error: ${this.broken}`);
    const { gpu, timings } = this, record = gpu.device.dispatchProfile;
    // Consecutive steps are laid in one go: they matter only when something reads or writes the sheet, and one submit a
    // step costs more than the step does on a small wet area.
    if (m.op === 'step') { this.pendingSteps += m.n; return; }
    if (this.pendingSteps) {
      const n = this.pendingSteps, start = performance.now(); this.pendingSteps = 0;
      if (record) await record.run('step', () => gpu.advance(n));
      else await gpu.advance(n);
      if (timings) { if (this.options.profileSerial) await gpu.idle(); this.time('advance', start, n); }
    }
    // (after as well as before: an operation may sum the layers and then edit them)
    const keeps = KEEPS_LAYERS.has(m.op), start = performance.now(); if (!keeps) this.finisher?.forgetLayers();
    try {
      const result = record ? await record.run(m.op, () => this[m.op](m)) : await this[m.op](m);
      if (this.options.profileSerial && !without.has(m.op)) await gpu.idle();
      return result;
    } finally { if (!keeps) this.finisher?.forgetLayers(); if (timings && m.op !== 'prof') this.time(m.op, start); }
  }
  // work that goes on while later ops run: a failure there ends the engine's run
  later(promise) { promise.catch(e => this.onError(e.stack ?? e.message, undefined, e)); }

  opts({ o }) { this.gpu.setOptions(o); }
  act({ mask }) { if (!this.options.asyncDry) this.gpu.setAct(mask); }
  idle() { return this.gpu.idle(); }

  // --- strokes
  async sectionStroke({ data, slot, seq, info }) {
    const { gpu } = this;
    if (this.options.ignoreSignedZero) data[35] = 0;
    else { this.fullBrushPigments ||= data[35] !== 0; if (this.fullBrushPigments) data[35] = 1; }
    const carried = info.cont === 2 && info.restore !== undefined ? (this.brushMasks.get(info.restore) ?? 0) : 0;
    if (this.options.asyncDry) { this.wetMask |= (info.mask ?? 0) | carried; this.setChannels(); this.brushMasks.set(info.state, (this.wetMask | this.topMask) >>> 0); }
    // not awaited: the next op is handled while the GPU lays this stroke; its brush arrives when it is done
    const laid = gpu.runSectionStroke(data, { ...info, slot, seq }).then(state => { if (state !== null || info.noBrush) this.onBrush(slot, seq, state); });
    const pending = this.pendingSectionStrokes ??= new Set();
    pending.add(laid);
    laid.finally(() => pending.delete(laid));
    if (this.options.profileSerial) return laid;
    this.later(laid);
    // a stroke laid in parts (its flows wait for the edge feed's geometry, section-brush-gpu.mjs strokeEncoding) holds the next op
    if (gpu.encoding) await gpu.encoding;
  }
  /**
   * A row or tuft stroke planned by brush.mjs planRowStroke, laid by row-brush-gpu.mjs as the live sheet lays it
   * (live-sheet.mjs rowNow): `brush` the brush's numbers and hairs (rowBrushState), `flows` [step, n] the sheet's flows
   * after some of its steps, `clip` the clip mask (undefined: the one before), `relief` the paper's relief spread. Answers the brush as it came back
   * (rowBrushAnswer).
   */
  async rowStroke({ brush, plan, flows, clip, mask, relief }) {
    const { gpu } = this;
    if (this.options.asyncDry) { this.wetMask |= mask; this.setChannels(); }   // else the link sent it (act)
    // the paper's relief spread (paper.mjs) is not among the planes the GPU thread was given; the bridge reads it
    this.rows ??= new RowBrushGpu(gpu.device, { w: gpu.w, h: gpu.h, paper: { ...gpu.paper, relief } });
    if (clip !== undefined) this.rows.setClip(clip);
    await gpu.idle(); gpu.edited();
    markTiles(gpu, plan.rect);
    // the stroke lays water: the glossy levelling and the film mix run from here on, as after a section stroke
    // (section-brush-gpu.mjs). Unset, a sheet that started dry never levelled its films (the glossy fallback is exact)
    gpu.noteWaterWrite(false);
    const st = this.rows.begin(gpu, brush, plan); let from = 0;
    for (const [at, n] of flows) {
      if (at > from) this.rows.run(st, from, at - from, false);
      from = Math.max(from, at); await this.advance({ n, checkWet: false }); await gpu.idle(); gpu.edited();
    }
    this.rows.run(st, from, plan.steps - from, true);
    await this.rows.end(st);
    return rowBrushAnswer(brush);
  }
  async brushState({ state, slot, seq }) { this.onBrush(slot, seq, await this.gpu.brushState(state, seq)); }
  async brushReceipts({ count, K = this.gpu.K, out }) {
    if (this.pendingSectionStrokes?.size) await Promise.all([...this.pendingSectionStrokes]);
    this.gpu.flushStrokes();
    if (!count) return;
    if (!this.gpu.sectionBrush) throw new Error('no GPU section brush receipts available');
    const data = await this.gpu.sectionBrush.readReceipts(count, K);
    out.set(data);
  }

  // --- drying and fixing
  // A pore-only dry tail keeps inert G outside M. Neither zero water nor a new top layer proves pigment zero, and the old
  // top's pigment may have lifted, so its channels stay in the wet mask until the whole sheet is measured.
  async layFixed(topMask, dryZero, defer) {
    const { gpu } = this;
    if (canSkipFix(gpu, { dryZero })) {
      const clean = Boolean(gpu._dryState?.clean), zero = Boolean(gpu._dryState?.dryZero);
      if (this.options.asyncDry) { if (clean) this.wetMask = 0; else this.wetMask |= this.topMask; this.setChannels(); }
      return { hadTop: false, pushed: false, topMask: gpu.topMask, archive: 0, dryZero: zero, clean };
    }
    const wasTop = gpu.hasTop, r = await gpu.fix(wasTop && !defer ? this.layer.subarray(0, gpu.K * gpu.n) : null, topMask, defer);
    let clean = false; // no pigment left in G, P or D either
    if (r.pushed && dryZero) { const left = await gpu.uploadMetadata([0, 0, gpu.w, gpu.h]); clean = left.mask === 0 && (this.options.ignoreSignedZero || !left.signedZero); }
    if (this.options.asyncDry) { if (clean) this.wetMask = 0; else this.wetMask |= this.topMask; if (r.pushed) this.topMask = r.topMask ?? 0; this.setChannels(); }
    if (isDryAtEpoch(gpu)) markDryFixed(gpu, { clean });
    return { hadTop: r.hadTop, pushed: r.pushed, topMask: r.topMask, archive: r.archive ?? 0, dryZero, clean };
  }
  async fix({ topMask }, steps = 0, dryZero = false) {
    const { gpu } = this, r = await this.layFixed(topMask, dryZero, gpu.resident);
    return { ...r, steps, stillWet: gpu.lastStillWet ?? 0 };
  }
  async dry({ max, o, params, topMask }) { const { gpu } = this; gpu.setOptions(o); const steps = await gpu.dry(max, o, params); return this.fix({ topMask }, steps, gpu.lastDryZero); }
  // a dry in parts, for a watcher: it stops after the steps asked for
  dryBegin({ max, o, params }) { this.gpu.setOptions(o); this.gpu.dryBegin(max, o, params); }
  dryAdvance({ until }) { return this.gpu.dryAdvance(until ?? Infinity); }
  async dryEnd({ topMask }) { const steps = await this.gpu.dryEnd(); return this.fix({ topMask }, steps, this.gpu.lastDryZero); }
  async dryQueued({ max, o, params, initialTopMask }) {
    const { gpu } = this; gpu.setOptions(o);
    const steps = await gpu.dry(max, o, params), oldMask = gpu.topMask ?? initialTopMask ?? 0, r = await this.layFixed(oldMask, gpu.lastDryZero, true);
    this.queuedZero = { dryZero: r.dryZero, clean: r.clean };
    this.queuedDrys.push({ steps, hadTop: r.hadTop, pushed: r.pushed, topMask: r.topMask ?? oldMask, archive: r.archive, oldMask });
  }
  /** What the queued drys did, oldest first, and what the last of them proved to be zero. */
  drainDrys() { const drys = this.queuedDrys; this.queuedDrys = []; return { drys, ...this.queuedZero }; }
  dryStats() { return this.gpu.dryTelemetry ?? {}; }

  // --- masking fluid, blotting, the fixed bed
  resist({ mask }) { this.gpu.setResist(mask); }
  resistLift({ keep, top }) { this.gpu.liftResist(keep, top); }
  blot({ contact, values }) { return this.gpu.blot(contact, values); }
  /** The fixed bed summed again from the dried layers under the top (`lower`: { id } or the host's planes). */
  fixedBed({ lower }) { (this.finisher ??= new FinishEngine(this.gpu.device)).fixedBed(this, lower); }
  /** Masking fluid off dried layers under the top (archive ids): each keeps `keep` of every cell. */
  keepLayers({ ids, keep }) { (this.finisher ??= new FinishEngine(this.gpu.device)).keepLayers(this, ids, keep); }
  /** A dried layer only the host held (its planes `data`, pigments `ks`) becomes an archive like the fix's; its id. */
  adoptLayer({ ks, data }) {
    const g = this.gpu, buffer = g.device.createBuffer({ size: Math.max(16, ks.length * g.n * 4), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
    if (ks.length) g.device.queue.writeBuffer(buffer, 0, data);
    const id = ++g.archiveSequence; g.archives.set(id, { buffer, ks }); return id;
  }

  // --- reductions and reads
  paperGate({ indices, ranks }) { return this.gpu.readPaperGate(indices, ranks); }
  sheetGate() { return this.gpu.readSheetGate(); }
  async paperGateBatch({ queries, out }) { out.set(await this.gpu.readPaperGateBatch(queries)); }
  recordPaper({ queries, first }) { this.gpu.recordPaper(queries, first); }
  paperReceipts({ out }) { return this.gpu.paperGate.readReceipts(out); }
  paperCells({ indices }) { return this.gpu.readPaperCells(indices); }
  /** G + D + P and the top layer into the caller's copies, the tiles that changed since its last read; returns bytes read. */
  delta({ sums = null, sumMask = 0, top = null, topMask = 0 }) { return this.gpu.readDelta(sums, sumMask, top, topMask); }
  down({ rect }) { return this.gpu.readRect(rect); }
  downRects({ rects, mask }) { return this.gpu.readRects(rects, mask); }
  takeAdmission({ rect, crop, any }) {
    if (!this.options.admission) throw Error('Only a tracer sheet can be reset during admission');
    return this.gpu.takeAdmission(rect,crop,any);
  }
  lower({ ids, out, keep = false }) { return this.gpu.readArchives(ids, out, keep); }
  dropLayer({ id }) { const item = this.gpu.archives.get(id); if (item) { this.gpu.archives.delete(id); this.gpu.device.queue.onSubmittedWorkDone().then(() => item.buffer.destroy()); } }

  // --- writes from a host that edits its own copy
  up({ rect, data, mask }) { this.fullBrushPigments ||= negativeZero(data); this.wrote(mask ?? 0); this.gpu.writeRect(rect, data); }
  async graphiteContacts(m) {
    const buffer = graphitePass(this.gpu, m);
    try { await buffer.mapAsync(GPUMapMode.READ); m.out.set(new Uint32Array(buffer.getMappedRange())); }
    finally { buffer.destroy(); }
  }
  fineGraphite(m) { graphitePass(this.fine, { ...m, fine: true }, this.finePaper); }
  graphite(m) {
    const g = this.gpu;
    this.wrote(1 << m.k);
    if (g.lv) g.lv.light = false;
    if (g.ef) { g.ef.stale = true; g.ef.batch = 1; }
    g.flushStrokes();
    const laid = graphitePass(g, m, g.paper);
    if (laid) {
      const T = this.thick(m, this.all());
      const done = this.kit.track(this, T, laid, m.trackMask, m.counts); T.destroy(); return done;
    }
  }
  depositAdd({ k, cells, values, rect, max = false }) { this.wrote(1 << k); this.gpu.addPigmentCells(k, cells, values, rect, max); }
  wrote(mask) { if (this.options.asyncDry) { this.wetMask |= mask; this.setChannels(); } }
  topUp({ planes, mask }) {
    this.fullBrushPigments ||= negativeZero(planes);
    if (this.options.asyncDry) { this.topMask = mask; this.setChannels(); }
    this.gpu.uploadTop(planes); this.gpu.topMask = mask;
  }

  // --- frames: composed on the GPU (optical-gpu.mjs, frame-post-gpu.mjs); a snapshot's picture goes to the optical frame
  // port in the order it was taken, whatever order it lands in
  async opticalInit({ micro, count, resistFrom, lower }) {
    const { gpu } = this; gpu.flushStrokes(); await gpu.optical?.drain(); gpu.optical?.destroy(); gpu.optical = null;
    const optical = gpu.optical = await GpuOpticalComposite.create(gpu.device, gpu.n, gpu.pigments, micro, gpu.w, this.options);
    // every dried layer under the top, the first too: a CPU layer's planes, or { id } of one the fix left on the GPU
    const cut = gpu.resistMask && resistFrom != null ? Math.min(lower.length, Math.max(0, resistFrom)) : lower.length;
    lower.forEach((layer, i) => { if (i === cut) this.maskOptical(resistFrom, count); optical.append(layer.id ? this.archiveInto(layer.id, optical.layer) : layer); });
    if (cut === lower.length) this.maskOptical(resistFrom, count);
    gpu.opticalCount = count;
  }
  maskOptical(resistFrom, count) { const { gpu } = this; if (gpu.resistMask) gpu.optical.beginMask(gpu.resistMask, resistFrom >= 1 && resistFrom === count ? gpu.b.TOP : null); }
  /** A dried layer the fix left on the GPU (archive id), laid out as K full planes in `out`; the archive stays. */
  archiveInto(id, out) {
    const g = this.gpu, item = g.archives.get(id); if (!item) throw new Error(`no GPU layer ${id}`);
    const enc = g.device.createCommandEncoder(); enc.clearBuffer(out, 0, g.K * g.n * 4);
    item.ks.forEach((k, q) => enc.copyBufferToBuffer(item.buffer, q * g.n * 4, out, k * g.n * 4, g.n * 4));
    g.device.queue.submit([enc.finish()]);
    return out;
  }
  opticalLayers() { const { gpu } = this; gpu.flushStrokes(); const wet = gpu.optical.sumWet(gpu.b.G, gpu.b.D, gpu.b.P); return gpu.hasTop ? [gpu.b.TOP, wet] : [wet]; }
  opticalFrame({ base, post }) { const layers = this.opticalLayers(); return this.gpu.optical.frame(base, layers, true, this.framePost(post)); }
  opticalPort({ port }) { this.opticalFrames = port; }
  async opticalSnap({ id, base, post }) {
    const layers = this.opticalLayers(), { ready } = await this.gpu.optical.capture(base, layers, true, this.framePost(post));
    this.opticalChain = this.opticalChain.then(() => ready).then(rgb => this.opticalFrames.postMessage({ id, rgb }, [rgb.buffer])); this.later(this.opticalChain);
  }

  // a recording of every operation (native-operation-recorder.mjs): each picture is composed as opticalSnap's is, compared
  // on the GPU with the one before (FrameDelta), and only the changed box goes to the recorder's port, in order
  recordPort({ port }) { this.recordFrames = port; }
  async recordSnap({ id, base, post }) {
    const g = this.gpu, layers = this.opticalLayers(), fp = this.framePost(post);
    const [W, H] = post?.ink != null ? [this.post.WH, this.post.HH] : [g.w, g.h];
    if (this.recordDelta?.W !== W || this.recordDelta?.H !== H) { await this.recordDelta?.drain(); this.recordDelta?.destroy(); this.recordDelta = new FrameDelta(g.device, W, H); }
    const { ready } = await g.optical.captureDelta(this.recordDelta, base, layers, true, fp);
    this.recordChain = (this.recordChain ?? Promise.resolve()).then(() => ready).then(r => this.recordFrames.postMessage({ id, rect: r.rect, rgb: r.rgb }, [r.rgb.buffer]));
    this.later(this.recordChain);
  }
  /**
   * What a frame gets on the GPU after its optical composite (frame-post-gpu.mjs): `post` { wet: { cap, dark } or null,
   * ink: the fine sheet's version or null }. Returns { encode, bytes } for GpuOpticalComposite.capture, or null.
   */
  framePost(post) {
    if (!post || (!post.wet && post.ink == null)) return null;
    const g = this.gpu, N = post.ink != null ? this.fine.N : 0;
    if (this.post?.N !== N) { this.post?.destroy(); this.post = new FramePost(g.device, { n: g.n, W2: g.w, N }); this.postInk = null; }
    if (post.ink != null) this.inkRatio(post.ink);
    const P = this.post, wet = post.wet ? { W: g.b.W, ...post.wet } : null;
    return { bytes: post.ink != null ? 3 * P.nH : 3 * g.n, encode: (enc, frame) => P.encode(enc, frame, { wet, ink: post.ink != null }) };
  }
  /** The fine ink's ratio over the carried ink (frame-post-gpu.mjs), made again when the fine sheet's version moves. */
  inkRatio(version) {
    if (this.postInk === version) return this.post.RATIO;
    this.gpu.flushStrokes();
    this.post.ratio(this.fine.renderInto('carried'), this.fine.renderInto('fine'));
    this.postInk = version;
    return this.post.RATIO;
  }

  /**
   * The finish of the sheet (finish-engine.mjs) from the layers on this device; the picture goes into `outFine` and, with
   * wantCoarse, `outCoarse` (packed RGB).
   */
  async finish(m) {
    this.finisher ??= new FinishEngine(this.gpu.device);
    if (m.ink != null) { if (this.fine?.N !== m.N) throw new Error(`finish: the fine ink is at ${this.fine?.N}, the finish at ${m.N}`); this.framePost({ ink: m.ink }); m.inkRatio = this.inkRatio(m.ink); }
    const r = await this.finisher.render(this, m);
    if (m.outFine && r.fine) m.outFine.set(r.fine);
    if (m.outCoarse && r.coarse) m.outCoarse.set(r.coarse);
  }

  /** Keep the sheet's thickness of `channels` now (every layer and the wet paint) as `key`, for a later delivery. */
  thicknessKeep(m) { this.finisher ??= new FinishEngine(this.gpu.device); this.kept ??= new Map(); const old = this.kept.get(m.key); if (old) this.finisher.give(old); this.kept.set(m.key, this.finisher.thickness(this, m)); }
  /**
   * The cells whose thickness changed since the one kept as `before`, and by how much (execution-delivery.mjs
   * deliveryRecord); the thickness now is kept as `before` in its place. Packed into `out`: count, cells, then C planes of
   * deposits. The work is queued now and the op returns; `done` is called when `out` holds the answer.
   */
  deliveryCells(m) {
    this.finisher ??= new FinishEngine(this.gpu.device);
    if (this.gpu.n >= 1 << 24) throw new Error('deliveryCells: cell indices travel as exact floats, below 2^24');
    const C = m.channels.length, now = this.finisher.thickness(this, m), before = this.kept?.get(m.before);
    if (!before) throw new Error(`no kept thickness ${m.before}`);
    this.kept.set(m.before, now);
    return this.answerLater(m, this.finisher.changedCells(this, { now, before, C }).then(r => {
      before.destroy();
      const out = new Float32Array(1 + r.cells.length * (C + 1)); out[0] = r.cells.length; out.set(r.cells, 1);
      r.deposits.forEach((a, c) => out.set(a, 1 + r.cells.length * (1 + c)));
      return out;
    }));
  }
  /**
   * washDelivery's numbers for each of `masks`, against the thickness kept as `before` (or none): R x (3 C + 3) numbers
   * into `out`, queued now; `done` is called when they are there.
   */
  deliveries(m) {
    this.finisher ??= new FinishEngine(this.gpu.device);
    const C = m.channels.length, now = this.finisher.thickness(this, m), before = m.before == null ? null : this.kept?.get(m.before);
    if (m.before != null && !before) throw new Error(`no kept thickness ${m.before}`);
    const read = this.finisher.deliveries(this, { now, before, masks: m.masks, SC: m.SC, w: m.w, C });
    const gone = [now]; if (m.drop && before) { gone.push(before); this.kept.delete(m.before); }
    gone.forEach(x => this.finisher.give(x)); // (the sums are submitted: a later write waits for them)
    return this.answerLater(m, read);
  }
  // --- the pencil and its erasers (kit-gpu.mjs): one pigment through every plane that holds it
  get kit() { return (this._kit ??= new KitGpu(this.gpu.device)); }
  thick(m, channels) { this.finisher ??= new FinishEngine(this.gpu.device); return this.finisher.thickness(this, { ...m, channels }); }
  all() { return Array.from({ length: this.gpu.K }, (_, k) => k); }
  /** How many of `cells` (all with null) hold water. */
  kitWet({ cells }) { return this.kit.wetCount(this, cells); }
  /**
   * Pigments `ks` times `factors` (n floats) in the wet planes, the top (`top`) and archives `ids`; `positive` only where
   * a plane holds something. With `stats` (a channel), first { cells, lift } of the cells it lifts that hold that pigment.
   */
  async kitScale(m) {
    invalidateFixedState(this.gpu);
    const F = this.kit.upload(m.factors); let r = null;
    if (m.stats != null) { const T = this.thick(m, [m.stats]); const v = await this.kit.lifted(this, T, 0, F); T.destroy(); r = Float64Array.of(v.cells, v.lift); }
    this.kit.scale(this, m.ks, F, m); this.gpu.device.queue.onSubmittedWorkDone().then(() => F.destroy());
    return r ?? new Float64Array(2);
  }
  /** rubOut at rub strengths `v`: graphite (gmask) and the soft paints (smask) lifted in every plane; the sums lifted. */
  async kitRub(m) {
    invalidateFixedState(this.gpu);
    const T = this.thick(m, this.all()), sums = await this.kit.rub(this, T, m.v, m.gmask, m.smask); T.destroy();
    const [KG, KS] = this.kit.keeps(this), bits = mask => this.all().filter(k => (mask >>> k) & 1);
    this.kit.scale(this, bits(m.gmask), KG, m); this.kit.scale(this, bits(m.smask), KS, { ...m, positive: true });
    this.gpu.device.queue.onSubmittedWorkDone().then(() => { KG.destroy(); KS.destroy(); });
    return Float64Array.from(sums);
  }
  /** The fine sheet's pencil (fine channel `k`) lifted as the painting's pigment `c` was since the thickness kept as `key`. */
  fineFollow(m) {
    const before = this.kept?.get(m.key); if (!before) throw new Error(`no kept thickness ${m.key}`);
    const now = this.thick(m, [m.c]), F = this.kit.ratio(this, now, before);
    this.fine.erase(m.k, F); now.destroy(); before.destroy(); this.kept.delete(m.key);
  }
  /** A damp brush's lift (lift.mjs liftStroke) along the CPU's plan of it; the sums (lift-gpu.mjs). */
  async liftStroke(m) {
    const out = await (this._lift ??= new LiftGpu(this.gpu.device)).stroke(this, m);
    markTiles(this.gpu, m.rect); return out;
  }
  /** The thickness of `channels` into the host's `out` (C planes). */
  async thicknessRead(m) {
    this.finisher ??= new FinishEngine(this.gpu.device);
    const d = this.gpu.device, T = this.finisher.thickness(this, m), bytes = m.channels.length * this.gpu.n * 4;
    if (!bytes) { T.destroy(); return; }
    const rb = d.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }), enc = d.createCommandEncoder();
    enc.copyBufferToBuffer(T, 0, rb, 0, bytes); d.queue.submit([enc.finish()]);
    await rb.mapAsync(GPUMapMode.READ); m.out.set(new Float32Array(rb.getMappedRange())); rb.unmap(); rb.destroy(); T.destroy();
  }
  // --- pictures of what a sheet gained (finish.mjs ink.jpg, wash.jpg, the ink proof) and of the plan (plan.jpg): one layer
  // over a paper, composed on the GPU; only the 8-bit picture comes down
  keptOf(key) { const T = this.kept?.get(key); if (!T) throw new Error(`no kept thickness ${key}`); return T; }
  /** Keep max(0, thickness now - kept `minus`) of every channel as `key`; `drop` lets `minus` go. */
  keptGain(m) {
    this.finisher ??= new FinishEngine(this.gpu.device); this.kept ??= new Map();
    const { K, n } = this.gpu, now = this.finisher.thickness(this, { ...m, channels: this.all() }), minus = this.keptOf(m.minus);
    const out = this.finisher.gain(now, minus, K, n, 2 ** K - 1);
    if (m.drop) this.kept.delete(m.minus);
    this.kept.get(m.key)?.destroy(); this.kept.set(m.key, out);
    this.gpu.device.queue.onSubmittedWorkDone().then(() => { now.destroy(); if (m.drop) minus.destroy(); });
  }
  /**
   * The 8-bit RGB of one layer over `base` (3 bytes a cell) into `out`. The layer: `planes` (K planes of `n` floats from the
   * host, `pigments` theirs), or max(0, `from` - `minus`) over the sheet's channels in `mask` (each a kept thickness, or
   * null: `from` the thickness now, `minus` nothing).
   */
  async layerPicture(m) {
    const g = this.gpu, d = g.device, owned = [];
    this.finisher ??= new FinishEngine(d);
    let layer, n = g.n, pigments = g.pigments;
    try {
      if (m.planes) {
        n = m.n; pigments = m.pigments;
        layer = d.createBuffer({ size: Math.max(16, m.planes.byteLength), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST }); owned.push(layer);
        d.queue.writeBuffer(layer, 0, m.planes);
      } else {
        let from;
        if (m.from == null) { from = this.finisher.thickness(this, { ...m, channels: this.all() }); owned.push(from); } else from = this.keptOf(m.from);
        layer = this.finisher.gain(from, m.minus == null ? null : this.keptOf(m.minus), g.K, n, m.mask ?? 2 ** g.K - 1); owned.push(layer);
      }
      const key = JSON.stringify(pigments.map(p => [Array.from(p.K), Array.from(p.S)]));
      if (this.picturer?.key !== key) { this.picturer?.optics.destroy(); this.picturer = { key, optics: await GpuLayerPicture.create(d, pigments) }; }
      m.out.set(await this.picturer.optics.render(layer, n, m.base));
    } finally { d.queue.onSubmittedWorkDone().then(() => owned.forEach(b => b.destroy())); }
  }
  /** The thickness now of every channel, summed over the sheet, into `out` (K doubles). */
  async thicknessSums(m) {
    this.finisher ??= new FinishEngine(this.gpu.device);
    const T = this.finisher.thickness(this, { ...m, channels: this.all() });
    try { const r = await this.finisher.held(this, { now: T, before: T, C: this.gpu.K }); m.out.set(r.map(v => v.now)); }
    finally { T.destroy(); }
  }
  /** A kept thickness (K planes) into `out`, for a saved painting; keptWrite puts one back. */
  async keptRead(m) {
    const d = this.gpu.device, T = this.keptOf(m.key), rb = d.createBuffer({ size: T.size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const enc = d.createCommandEncoder(); enc.copyBufferToBuffer(T, 0, rb, 0, T.size); d.queue.submit([enc.finish()]);
    await rb.mapAsync(GPUMapMode.READ); m.out.set(new Float32Array(rb.getMappedRange(), 0, m.out.length)); rb.unmap(); rb.destroy();
  }
  keptDrop({ key }) { const T = this.kept?.get(key); if (!T) return; this.kept.delete(key); this.gpu.device.queue.onSubmittedWorkDone().then(() => T.destroy()); }
  keptWrite(m) {
    const d = this.gpu.device, T = d.createBuffer({ size: Math.max(16, m.data.byteLength), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
    d.queue.writeBuffer(T, 0, m.data); this.kept ??= new Map(); this.kept.get(m.key)?.destroy(); this.kept.set(m.key, T);
  }
  /** inkMoved's sums ({ total, now, left } per channel) of the thickness now against the one kept as `before`. */
  async held(m) {
    this.finisher ??= new FinishEngine(this.gpu.device);
    const before = this.kept?.get(m.before); if (!before) throw new Error(`no kept thickness ${m.before}`);
    const now = this.finisher.thickness(this, m);
    try { const r = await this.finisher.held(this, { now, before, C: m.channels.length }); return Float64Array.from(r.flatMap(v => [v.total, v.now, v.left])); }
    finally { now.destroy(); if (m.drop) { before.destroy(); this.kept.delete(m.before); } }
  }
  // an answer that only feeds logs: the op returns at once and the answer lands in m.out when the GPU has it
  answerLater(m, promise) {
    const landed = promise.then(v => { m.out.set(v); m.done?.(); });
    if (!m.done) return landed;
    this.later(landed);
  }

  // --- a live sheet (live-sheet.mjs): steps watched as they go, a dry on a time budget, states kept on the GPU
  /** `n` steps; with `checkWet`, what is wet after them: { wet, wetTiles, surfaceTiles, surfaceWet }, or null without. */
  async advance({ n, checkWet = true, yieldControl = null }) {
    const g = this.gpu;
    if (g.knownDry) return { wet: false, wetTiles: 0, surfaceTiles: 0, surfaceWet: false, ran: false };
    const epoch = g.epoch;
    // A cold broad wash can exhaust the small parallel levelling budget and enter a 40+ ms single-workgroup continuation;
    // a watched sheet spends more parallel dispatches first (the same iterates, tolerance and transport).
    if (yieldControl && g.lv && g.lv.iters < 128) { g.lv.iters = 128; g.setOptions({}); }
    g.yieldControl = yieldControl;
    try { await g.advance(n); } finally { g.yieldControl = null; }
    if (!checkWet) return null;
    const c = await g.counters({ wet: true });
    if (g.hold > 0) g.hold--;
    g.noteCount(c[0]);
    if (c[1] === 0 && epoch === g.epoch) markDryDone(g);
    return { wet: c[1] > 0, wetTiles: c[1], surfaceTiles: c[6], surfaceWet: c[6] > 0 || epoch !== g.epoch, ran: true };
  }
  /**
   * A dry the host watches: `onProgress` is awaited about every 16 ms, and after `budgetMs` the rest of it runs on the strong
   * dryer (stronger evaporation, the damp tail dried where it stands). Returns the steps taken.
   */
  async dryWatched({ max = 40000, params = {}, budgetMs = Infinity, onProgress = null }) {
    const g = this.gpu;
    if (g.knownDry) return 0;
    const { level = 60, levelMax = 4000, levelTol = 0.02, dt = 2, allowWet = false, analyticTail = false } = params;
    const started = performance.now(), original = { dt: g.o.dt ?? 1, evap: g.o.evap, edgeEvap: g.o.edgeEvap, paperDry: g.o.paperDry };
    let hurried = false, lastProgress = started, chunk = 2, t = 0;
    // the analytic tail only for a dry taken in one go (no budget, no progress), where it closes the dry as gpu.dry does
    g.dryBegin(max, g.o, { level, levelMax, levelTol, dt, analyticTail: analyticTail && !Number.isFinite(budgetMs) && !onProgress, allowWet });
    try {
      while (g.dryS && !g.dryS.done && g.dryS.t < max) {
        if (!hurried && performance.now() - started >= budgetMs) {
          hurried = true; g.dryS.fast = true;
          g.setOptions({ dt, evap: Math.max(original.evap ?? 0, 1), edgeEvap: Math.max(original.edgeEvap ?? 0, 1), paperDry: Math.max(original.paperDry ?? 0, 1) });
        }
        if (hurried && g.dryS.dampOnly) {
          g.evaporateInPlace(true); g.dryS.done = true;
          if (g.dryS.lastCounters) { g.dryS.lastCounters[1] = 0; g.dryS.lastCounters[6] = 0; g.dryS.lastCounters[7] = 0; g.dryS.lastEpoch = g.epoch; }
          break;
        }
        const t0 = performance.now(), r = await g.dryAdvance(Math.min(max, g.dryS.t + (Number.isFinite(budgetMs) || onProgress ? chunk : Infinity)));
        const ms = performance.now() - t0;
        if (ms > 12) chunk = Math.max(1, Math.floor(chunk / 2)); else if (ms < 4) chunk = Math.min(hurried ? 8 : 4, chunk + 1);
        t = r.t;
        if (r.done) break;
        if (onProgress && performance.now() - lastProgress >= 16) { await onProgress(); lastProgress = performance.now(); }
      }
      t = await g.dryEnd();
    } finally { g.dryS = null; g.chunkDt = undefined; g.setOptions(original); }
    markDryDone(g, { dryZero: g.lastDryZero, woken: true });
    return t;
  }

  /** The sheet's state as GPU buffers (stateCopy), for undo or for a sheet with more pigments; the host keeps them. */
  save() { this.gpu.flushStrokes(); return stateCopy(this.gpu); }
  /** Put a saved state back (from this sheet, or one with fewer pigments of the same size). */
  restore({ state }) { stateRestore(this.gpu, state); }

  // --- the pens' fine sheet (fine-sheet-gpu.mjs, planner/drawing/ink-res.mjs) beside this one; `paper` its paper's fields
  fineInit({ N, chans, pigments, paper }) {
    this.fine?.destroy(); this.fine = new FineSheetGpu(this.gpu.device, this.gpu, { N, chans, pigments, capacity: paper.capacity });
    this.finePaper = paper; this.finePens = new Map();
  }
  fineWet() { this.fine.wet(); }
  /** A pen stroke's planned touches (pen-gpu.mjs planPen) on the fine sheet: the pen's ink, drop, clock and where it stopped. */
  async finePen({ id, pen, touches, refillBelow }) {
    this.pens ??= new PenGpu(this.gpu.device);
    let p = this.finePens.get(id); if (!p) this.finePens.set(id, p = {});
    Object.assign(p, pen);
    const stop = await this.pens.run(this.fine, this.finePaper, p, touches, refillBelow);
    return Float32Array.of(p.ink, p.drop, p.clock, stop);
  }
  fineCarry({ rect }) { this.wrote(this.fine.chans.reduce((m, c) => m | (1 << c), 0)); this.fine.carry(rect); }
  fineSettle() { this.fine.settle(); }
  fineDeposit({ k, cells, values, add = false }) { this.fine.deposit(k, cells, values, add); }
  fineDryRect({ rect }) { this.fine.dryRect(rect); }
  fineErase({ k, factors }) { this.fine.erase(k, factors); }
  fineRender({ which }) { return this.fine.render(which); }
  fineRead({ name, offset, count }) { return this.fine.read(name, offset, count); }
  fineWrite({ name, offset, data }) { this.fine.write(name, offset, data); }

  /** Counters and timings for a finished run. */
  async prof() {
    const { gpu } = this; gpu.flushStrokes(); await gpu.lvAdapt();
    const { maxStorageBuffersPerShaderStage } = gpu.device.limits;
    return { ...(this.timings ?? {}), edgeRefreshProfile: gpu.ef?.refreshProfile ?? null, sectionStats: gpu.sectionBrush ? { smallDispatches: gpu.sectionBrush.smallDispatches ?? 0, largeSteps: gpu.sectionBrush.largeSteps ?? 0, footprints: gpu.sectionBrush.footprints } : null,
      levelStats: gpu.levelStats?.() ?? null, dryTelemetry: gpu.dryTelemetry ?? null, gpuDistanceBoxes: gpu.gpuDistanceBoxes ?? 0,
      capabilities: { wetCounterPolicy: 'on-demand; frontier maintained every step', fastDryChunkPolicy: 'adaptive 50/150/200; explicit override supported', maxStorageBuffersPerShaderStage, fusedWetScan: maxStorageBuffersPerShaderStage >= 10 },
      timingScope: this.options.profileSerial ? 'legacy serialized worker wall time' : 'worker handling wall time; data-dependent readbacks include queued GPU work; unawaited stroke execution excluded',
      dispatchBatches: gpu.device.dispatchProfile?.snapshot(), timestamps: await gpu.timestamps.result(), optical: gpu.optical ? { ...gpu.optical.stats, timestamps: await gpu.optical.timestamps.result() } : null, record: this.recordDelta ? { ...this.recordDelta.stats } : null };
  }
  /** Give the sheet's memory back and leave the device, with its compiled kernels, to the next sheet. */
  async leave() {
    await this.chain; const { gpu } = this;
    await gpu.idle(); this.finisher?.destroy?.(); gpu.destroy();
  }
  /** Let queued frames and device-loss callbacks finish, then give the device up. A broken device gets no new work. */
  async close() {
    await this.chain;
    const settle = p => Promise.resolve(p).catch(() => {});
    if (!this.broken) { await settle(this.opticalChain); await settle(this.recordChain); await settle(this.gpu.optical?.drain?.()); await settle(this.gpu.idle()); }
    const { device } = this.gpu; device.destroy?.(); await settle(device.lost);
  }
}

// A sheet's state copied on the GPU: the water, pores, flags, masking fluid, fixed bed, tile lists and the edge feed's demand
// whole, and the wet, settled, pore and top-layer planes of the pigments the sheet works on (the others hold nothing).
const WHOLE = ['W', 'S', 'M', 'EVER', 'RESIST', 'DEP', 'FLAGS2', 'EFS'], PLANES = ['G', 'P', 'D', 'TOP'];
function stateCopy(g) {
  const d = g.device, n = g.n, ks = g.act.slice(), parts = [];
  let size = 0;
  for (const name of WHOLE) if (g.b[name].size > 16) { parts.push({ name, from: 0, at: size, bytes: g.b[name].size }); size += g.b[name].size; }
  for (const name of PLANES) for (const k of ks) { parts.push({ name, k, from: k * n * 4, at: size, bytes: n * 4 }); size += n * 4; }
  const buffer = d.createBuffer({ size: Math.max(16, size), usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST }), enc = d.createCommandEncoder();
  for (const p of parts) enc.copyBufferToBuffer(g.b[p.name], p.from, buffer, p.at, p.bytes);
  d.queue.submit([enc.finish()]);
  return { buffer, parts, bytes: size, w: g.w, h: g.h, ks, hasTop: g.hasTop, resist: g.resistMask?.slice() ?? null, topMask: g.topMask, glossy: [g.glossyPossible, g.glossyArmed], efOn: g.efOn };
}
function stateRestore(g, s) {
  if (s.w !== g.w || s.h !== g.h) throw new Error('a saved state of another sheet size');
  g.flushStrokes();
  const d = g.device, enc = d.createCommandEncoder();
  for (const name of PLANES) enc.clearBuffer(g.b[name]);
  for (const p of s.parts) {
    if (p.k === undefined && g.b[p.name].size !== p.bytes) { if (p.name === 'EFS') continue; throw new Error(`a saved ${p.name} of another size`); }
    enc.copyBufferToBuffer(s.buffer, p.at, g.b[p.name], p.from, p.bytes);
  }
  d.queue.submit([enc.finish()]);
  g.hasTop = s.hasTop; g.topMask = s.topMask; g.resistMask = s.resist?.slice() ?? null;
  [g.glossyPossible, g.glossyArmed] = s.glossy;
  if (g.lv) g.lv.light = false;
  if (g.ef) { g.ef.stale = true; g.ef.batch = 1; }
  g.epoch++; invalidateDryState(g); g.hold = 3; g.setCap(g.ntiles);
  g.setAct(s.ks.reduce((m, k) => m | (1 << k), 0) >>> 0); g.setOptions({});
}
