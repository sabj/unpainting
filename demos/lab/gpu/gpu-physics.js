// The lab's side of the WebGPU sheet, backed by the 0.5 stepfull engine (media/gpu/stepfull.js).
// One stepfull GpuSheet is created per sheet (top dried layer + summed fixed bed; no attach).
// Shaders compile asynchronously on createComputePipelineAsync starting at page load without blocking first paint.
//
// Every call is async and must run under the worker's lock, in order. Nothing here touches the DOM.
import { stroke } from '../media/brush.js';
import { SectionBrushGpu } from '../media/gpu/section-brush-gpu.js';
import { Composer } from './gpu-compose.js';
import { GpuFinish } from './gpu-finish.js';
import { FreshMap } from './fresh.js';
import { strokePlanBudget, planMiB } from '../media/gpu/stroke-plan-budget.js';

// Load stepfull dynamically so its top-level fetch('stepfull.wgsl') never delays a module worker's onmessage registration.
let stepfullMod = null;
const loadStepfull = () => (stepfullMod ??= import('../media/gpu/stepfull.js'));

/** Precompile the 0.5 stepfull shaders asynchronously on `device` without blocking first paint. */
/** @public Used by demos/fungi through a dynamic import. */
export async function precompileStepfull(device, opts = {}) {
  const sf = await loadStepfull();
  return sf.precompilePipelines(device, opts);
}

const PLANES = K => 4 + 3 * K;
const KEEP = []; // Dawn's instance, adapter and device must stay reachable in Node tests

/** A device with the limits the 0.5 kernels need. Throws when there is no WebGPU or only a software adapter. */
export async function openDevice(gpu = globalThis.navigator?.gpu) {
  if (!gpu) throw new Error('no navigator.gpu');
  KEEP.push(gpu);
  const adapter = await gpu.requestAdapter();
  if (!adapter) throw new Error('no WebGPU adapter');
  KEEP.push(adapter);
  const soft = adapter.info ?? {};
  if (adapter.isFallbackAdapter || soft.isFallbackAdapter || /swiftshader|llvmpipe|lavapipe|software/i.test(`${soft.vendor} ${soft.architecture} ${soft.description}`)) {
    throw new Error('software WebGPU adapter');
  }
  const L = adapter.limits;
  const device = await adapter.requestDevice({
    requiredFeatures: adapter.features.has('timestamp-query') ? ['timestamp-query'] : [],
    requiredLimits: {
      maxStorageBuffersPerShaderStage: Math.min(14, L.maxStorageBuffersPerShaderStage),
      maxStorageBufferBindingSize: L.maxStorageBufferBindingSize,
      maxBufferSize: L.maxBufferSize,
      maxComputeWorkgroupStorageSize: Math.min(32768, L.maxComputeWorkgroupStorageSize),
    },
  });
  KEEP.push(device);
  const info = adapter.info ?? {};
  return { adapter, device, name: [info.vendor, info.architecture, info.description].filter(Boolean).join(' ') || 'webgpu' };
}

function sheetMasks(sheet, K) {
  let wet = 0, top = 0;
  const topLayer = sheet.layers.at(-1);
  for (let k = 0; k < K; k++) {
    for (const plane of [sheet.G[k], sheet.P[k], sheet.D[k]]) {
      if (plane?.some(v => v !== 0)) { wet |= 1 << k; break; }
    }
    if (topLayer?.[k]?.some(v => v !== 0)) top |= 1 << k;
  }
  return { wet, top };
}

function rectWetMask(sheet, rect, K, cur) {
  const [x0, y0, rw, rh] = rect, w = sheet.w, { G, P, D } = sheet;
  let mask = cur;
  for (let k = 0; k < K; k++) {
    if ((mask >>> k) & 1) continue;
    const g = G[k], p = P[k], d = D[k];
    rows: for (let y = y0; y < y0 + rh; y++) {
      for (let i = y * w + x0, end = i + rw; i < end; i++) {
        if (g[i] !== 0 || p[i] !== 0 || d[i] !== 0) { mask |= 1 << k; break rows; }
      }
    }
  }
  return mask;
}

/**
 * Adapter around the 0.5 engine's StepfullGpuSheet providing the browser sheet lifecycle
 * (wetMask, advanceSurface, wetTiles/surfaceTiles, time-budgeted dry, fixInto with GPU fold,
 * and active-channel tracking).
 */
export class StepfullAdapter {
  static async create(device, sheet, options, cfg = {}) {
    const { GpuSheet: StepfullGpuSheet } = await loadStepfull();
    const o = { ...options, mmPerCell: sheet.paper?.mmPerCell > 0 ? sheet.paper.mmPerCell : (options?.mmPerCell > 0 ? options.mmPerCell : 0.3) };
    if (sheet.tilt) { o.tiltX = sheet.tilt.x ?? 0; o.tiltY = sheet.tilt.y ?? 0; }
    const edgeLag = o.edgeLag !== undefined ? o.edgeLag : (o.realtime ? 64 : 0);
    const gs = await StepfullGpuSheet.create(device, sheet, o, {
      asyncPipelines: true,
      lazyPipelines: true,
      deferPipelines: cfg.deferPipelines ?? true,
      resident: true,
      persistent: true,
      batch: false,
      edgeLag,
      maxLvSubs: 16,
      ...cfg,
    });
    return new StepfullAdapter(gs, sheet);
  }

  constructor(gs, sheet) {
    this.gs = gs;
    this.capacity = sheet.paper.capacity;
    this.wetTiles = gs.ntiles;
    this.surfaceWet = sheet.M.some(v => v !== 0);
    this.surfaceTiles = this.surfaceWet ? gs.ntiles : 0;
    const { wet, top } = sheetMasks(sheet, gs.K);
    this.wetChannelMask = wet;
    this.topChannelMask = top;
    gs.setAct((wet | top) >>> 0);
    this.efPackRb = null;
  }

  get device() { return this.gs.device; }
  get b() { return this.gs.b; }
  get w() { return this.gs.w; }
  get h() { return this.gs.h; }
  get n() { return this.gs.n; }
  get K() { return this.gs.K; }
  get tw() { return this.gs.tw; }
  get th() { return this.gs.th; }
  get ntiles() { return this.gs.ntiles; }
  get hasTop() { return this.gs.hasTop; }
  get o() { return this.gs.o; }
  get act() { return this.gs.act; }
  get lv() { return this.gs.lv; }
  get ef() { return this.gs.ef; }
  get efOn() { return this.gs.efOn; }
  get p() { return this.gs.p; }
  get bg() { return this.gs.bg; }
  get SB() { return this.gs.SB; }
  get epoch() { return this.gs.epoch; }
  get knownDry() { return this.gs.knownDry; }
  set knownDry(v) { this.gs.knownDry = v; }
  get sectionBrush() { return this.gs.sectionBrush; }
  get gpuDistanceBoxes() { return this.gs.gpuDistanceBoxes; }
  get dryingPressure() { return this.gs.dryingPressure; }
  get contactDistance() { return this.gs.contactDistance; }
  get pigments() { return this.gs.pigments; }
  set pigments(v) { this.gs.pigments = v; }

  async ensureReady() {
    await this.gs.ensureReady();
  }

  setOptions(o) {
    const next = { ...o };
    if (next.realtime !== undefined && next.edgeLag === undefined) {
      next.edgeLag = next.realtime ? 64 : 0;
    }
    this.gs.setOptions(next);
  }

  upload(sheet) {
    this.capacity = sheet.paper.capacity;
    if (sheet.tilt) this.gs.setOptions({ tiltX: sheet.tilt.x ?? 0, tiltY: sheet.tilt.y ?? 0 });
    this.gs.upload(sheet);
    const { wet, top } = sheetMasks(sheet, this.gs.K);
    this.wetChannelMask = wet;
    this.topChannelMask = top;
    this.gs.setAct((wet | top) >>> 0);
    this.surfaceWet = sheet.M.some(v => v !== 0);
    this.wetTiles = this.gs.ntiles;
    this.surfaceTiles = this.surfaceWet ? this.gs.ntiles : 0;
  }

  async download(sheet) {
    await this.gs.download(sheet);
  }

  async syncDown(sheet, rect) {
    await this.ensureReady();
    await this.gs.syncDown(sheet, rect);
  }

  syncUp(sheet, rect) {
    this.wetChannelMask = rectWetMask(sheet, rect, this.gs.K, this.wetChannelMask);
    this.gs.setAct((this.wetChannelMask | this.topChannelMask) >>> 0);
    this.surfaceWet = true;
    this.gs.knownDry = false;
    if (this.gs.pipelinesReady) {
      // Pipelines are still compiling off-thread; writeBuffer upload needs no compute shader.
      this.gs.upload(sheet);
      return;
    }
    this.gs.syncUp(sheet, rect);
  }

  syncUpChanged(sheet, rect, inner) {
    this.wetChannelMask = rectWetMask(sheet, rect, this.gs.K, this.wetChannelMask);
    this.gs.setAct((this.wetChannelMask | this.topChannelMask) >>> 0);
    this.surfaceWet = true;
    this.gs.knownDry = false;
    if (this.gs.pipelinesReady) {
      this.gs.upload(sheet);
      return;
    }
    if (inner && inner[2] > 0 && inner[3] > 0) {
      const [ix, iy, iw, ih] = inner, a = iw * ih, K = this.gs.K, w = sheet.w;
      const p = new Float32Array(a * this.gs.planes());
      for (let y = 0; y < ih; y++) {
        const o = (iy + y) * w + ix, j = y * iw;
        p.set(sheet.W.subarray(o, o + iw), j);
        p.set(sheet.s.subarray(o, o + iw), a + j);
        for (let x = 0; x < iw; x++) { p[2 * a + j + x] = sheet.M[o + x]; p[3 * a + j + x] = sheet.ever[o + x]; }
        for (let k = 0; k < K; k++) {
          p.set(sheet.G[k].subarray(o, o + iw), (4 + k) * a + j);
          p.set(sheet.P[k].subarray(o, o + iw), (4 + K + k) * a + j);
          p.set(sheet.D[k].subarray(o, o + iw), (4 + 2 * K + k) * a + j);
        }
      }
      this.gs.writeRect(inner, p, rect);
    } else {
      this.gs.writeRect(null, null, rect);
    }
  }

  async advance(steps, { checkWet = true, yieldControl = null } = {}) {
    await this.ensureReady();
    if (this.gs.knownDry) {
      this.surfaceWet = false; this.wetTiles = 0; this.surfaceTiles = 0;
      return false;
    }
    const epoch = this.gs.epoch;
    // A cold broad wash can exhaust the small parallel levelling budget and
    // enter a 40+ ms single-workgroup continuation. Keep the same CG iterates,
    // tolerance and transport; spend more parallel dispatches before continuing.
    // Replays retain their learned budgets and existing submission cadence.
    if (yieldControl && this.gs.lv && this.gs.lv.iters < 128) {
      this.gs.lv.iters = 128;
      this.gs.setOptions({});
    }
    this.gs.yieldControl = yieldControl;
    try { await this.gs.advance(steps); }
    finally { this.gs.yieldControl = null; }
    if (!checkWet) return true;
    const c = await this.gs.counters({ wet: true });
    if (this.gs.hold > 0) this.gs.hold--;
    this.gs.noteCount(c[0]);
    this.wetTiles = c[1];
    this.surfaceTiles = c[6];
    this.surfaceWet = c[6] > 0 || epoch !== this.gs.epoch;
    if (c[1] === 0 && epoch === this.gs.epoch) this.gs.knownDry = true;
    return c[1] > 0;
  }

  async advanceSurface(steps, quantum) {
    if (!Number.isInteger(quantum) || quantum < 1 || !Number.isInteger(steps) || steps < quantum || steps % quantum) {
      throw new Error('surface batch needs whole observation quanta');
    }
    await this.ensureReady();
    if (this.gs.knownDry) {
      this.surfaceWet = false; this.wetTiles = 0; this.surfaceTiles = 0;
      return { wet: false, steps: 0 };
    }
    let ran = 0, wet = true;
    while (ran < steps) {
      wet = await this.advance(quantum);
      ran += quantum;
      if (!wet || !this.surfaceWet) break;
    }
    return { wet, steps: ran };
  }

  async wetMask() {
    await this.ensureReady();
    const gs = this.gs, n = gs.n, mask = new Uint8Array(n);
    if (gs.efOn && gs.b.EFP && gs.p.ef_pack) {
      const d = gs.device, bytes = Math.ceil(n / 8) * 4;
      if (!this.efPackRb || this.efPackRb.size < bytes) {
        this.efPackRb?.destroy();
        this.efPackRb = d.createBuffer({ size: Math.max(16, bytes), usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
      }
      const enc = d.createCommandEncoder(), pass = enc.beginComputePass();
      pass.setPipeline(gs.p.ef_pack); pass.setBindGroup(0, gs.bg.ef_pack);
      pass.dispatchWorkgroups(Math.ceil(n / 2048)); pass.end();
      enc.copyBufferToBuffer(gs.b.EFP, 0, this.efPackRb, 0, bytes);
      d.queue.submit([enc.finish()]);
      await this.efPackRb.mapAsync(GPUMapMode.READ, 0, bytes);
      const bits = new Uint32Array(this.efPackRb.getMappedRange(0, bytes).slice(0));
      this.efPackRb.unmap();
      for (let q = 0, len = bits.length; q < len; q++) {
        let word = bits[q];
        if (!word) continue;
        const base = q << 3, end = Math.min(n, base + 8);
        for (let i = base; i < end && word; i++, word >>>= 4) if (word & 13) mask[i] = 1;
      }
      return mask;
    }
    const [M, W, S] = await Promise.all([
      gs.readWords('M', n * 4).then(b => new Uint32Array(b)),
      gs.readWords('W', n * 4).then(b => new Float32Array(b)),
      gs.readWords('S', n * 4).then(b => new Float32Array(b)),
    ]);
    const cap = this.capacity;
    for (let i = 0; i < n; i++) if (M[i] || W[i] > 0 || S[i] > 0.02 * cap[i]) mask[i] = 1;
    return mask;
  }

  async dry(max = 40000, params = {}) {
    await this.ensureReady();
    const gs = this.gs;
    if (gs.knownDry) {
      this.surfaceWet = false; this.wetTiles = 0; this.surfaceTiles = 0;
      return 0;
    }
    const { level = 60, levelMax = 4000, levelTol = 0.02, dt = 2, analyticTail = false, allowWet = false, budgetMs = Infinity, onProgress = null } = params;
    if (!Number.isFinite(budgetMs) && !onProgress) {
      gs.dryBegin(max, gs.o, { level, levelMax, levelTol, dt, analyticTail, allowWet });
      await gs.dryAdvance();
      const t = await gs.dryEnd();
      gs.knownDry = true; this.surfaceWet = false; this.wetTiles = 0; this.surfaceTiles = 0;
      return t;
    }
    // Time-budgeted interactive dry driven through stepfull's dryBegin / dryAdvance / dryEnd.
    const started = performance.now();
    const original = { dt: gs.o.dt ?? 1, evap: gs.o.evap, edgeEvap: gs.o.edgeEvap, paperDry: gs.o.paperDry };
    let accelerated = false, lastProgress = started;
    gs.dryBegin(max, gs.o, { level, levelMax, levelTol, dt, analyticTail: false, allowWet });
    let t = 0, chunk = 2;
    try {
      while (gs.dryS && !gs.dryS.done && gs.dryS.t < max) {
        if (!accelerated && performance.now() - started >= budgetMs) {
          accelerated = true;
          gs.dryS.fast = true;
          gs.setOptions({
            dt,
            evap: Math.max(original.evap ?? 0, 1),
            edgeEvap: Math.max(original.edgeEvap ?? 0, 1),
            paperDry: Math.max(original.paperDry ?? 0, 1),
          });
        }
        if (accelerated && gs.dryS.dampOnly) {
          gs.evaporateInPlace(true);
          gs.dryS.done = true;
          if (gs.dryS.lastCounters) { gs.dryS.lastCounters[1] = 0; gs.dryS.lastCounters[6] = 0; gs.dryS.lastCounters[7] = 0; gs.dryS.lastEpoch = gs.epoch; }
          break;
        }
        const tChunk = performance.now();
        const r = await gs.dryAdvance(Math.min(max, gs.dryS.t + chunk));
        const chunkMs = performance.now() - tChunk;
        if (chunkMs > 12) chunk = Math.max(1, Math.floor(chunk / 2));
        else if (chunkMs < 4) chunk = Math.min(accelerated ? 8 : 4, chunk + 1);
        t = r.t;
        const c = gs.dryS?.lastCounters;
        if (c) { this.wetTiles = c[1]; this.surfaceTiles = c[6]; this.surfaceWet = c[6] > 0; }
        if (r.done) break;
        if (onProgress && performance.now() - lastProgress >= 16) {
          await onProgress();
          lastProgress = performance.now();
        }
      }
      t = await gs.dryEnd();
    } finally {
      if (gs.dryS) gs.dryS = null;
      gs.chunkDt = undefined;
      gs.setOptions(original);
    }
    gs.knownDry = true; this.surfaceWet = false; this.wetTiles = 0; this.surfaceTiles = 0;
    return t;
  }

  async fixInto(sheet, onFoldTop = null) {
    await this.ensureReady();
    const gs = this.gs, K = gs.K, n = gs.n;
    const out = gs.hasTop && !onFoldTop ? new Float32Array(K * n) : null;
    const r = await gs.fix(out, undefined, false, onFoldTop);
    if (!r.pushed) return false;
    if (r.hadTop && out) {
      const top = sheet.layers[sheet.layers.length - 1];
      for (let k = 0; k < K; k++) top[k].set(out.subarray(k * n, (k + 1) * n));
    }
    if (r.hadTop && onFoldTop && sheet.layers.length > 0) sheet.layers.pop();
    sheet.layers.push(sheet.pigments.map(() => new Float32Array(n)));
    this.wetChannelMask = 0;
    this.topChannelMask = r.topMask ?? 0;
    gs.setAct(this.topChannelMask >>> 0);
    return true;
  }

  async readWords(name, byteLength, offset = 0) {
    return this.gs.readWords(name, byteLength, offset);
  }

  async runSectionStroke(data, info) {
    await this.ensureReady();
    this.wetChannelMask |= info.mask ?? 0;
    this.gs.setAct((this.wetChannelMask | this.topChannelMask) >>> 0);
    this.surfaceWet = true;
    this.gs.knownDry = false;
    return this.gs.runSectionStroke(data, info);
  }

  async efRefresh() {
    await this.ensureReady();
    return this.gs.efRefresh();
  }

  encodeSteps(enc, steps, measureOrTimer = false) {
    this.gs.encodeSteps(enc, steps, typeof measureOrTimer === 'boolean' ? measureOrTimer : false);
  }

  async idle() {
    if (this.gs.pipelinesReady) {
      await this.gs.device.queue.onSubmittedWorkDone();
      return;
    }
    await this.gs.idle();
  }

  destroy() {
    try { this.efPackRb?.destroy(); } catch {}
    this.efPackRb = null;
    try { this.gs.destroy(); } catch {}
  }
}

export class GpuPhysics {
  static async create(pigments, options, gpu, { onDevice = null } = {}) {
    const [{ adapter, device, name }, sf] = await Promise.all([openDevice(gpu), loadStepfull()]);
    onDevice?.(device);
    try {
      const p = new GpuPhysics(device, name, pigments, options);
      p.adapter = adapter;
      p._sf = sf;
      p.composer = new Composer(device, pigments);
      p.finish = new GpuFinish(device, 2);
      await p.composer.ready;
      if (p.composer.error) throw new Error(`compose shader: ${p.composer.error.slice(0, 200)}`);
      return p;
    } catch (e) { device.destroy(); throw e; }
  }

  constructor(device, name, pigments, options = {}) {
    this.device = device; this.name = name; this.pigments = pigments; this.K = pigments.length;
    this.options = { ...options };
    this.sheet = null;
    this.stale = false; this.topStale = false; this.fresh = null;
    this.stats = { steps: 0, stepMs: 0, down: 0, downMs: 0, downBytes: 0, up: 0, upMs: 0, fixes: 0, fullDown: 0, fullUp: 0 };
    this.lost = null;
    device.lost.then(info => { this.lost = info.message || info.reason || 'device lost'; this.onLost?.(this.lost); });
  }

  /** Put a new (CPU) sheet on the GPU (one stepfull GpuSheet per sheet). */
  async load(sheet, baseR, graphite, { warm = true } = {}) {
    const sf = this._sf ?? (this._sf = await loadStepfull());
    const fit = sf.sheetBufferFit(sheet.n, this.K, this.options.fixedBed > 0, this.device.limits);
    if (fit.over.length) {
      const widest = Math.max(...fit.over.map(([, b]) => b));
      throw new Error(`a ${sheet.w} x ${sheet.h} sheet needs a ${(widest / 1048576).toFixed(0)} MB buffer and this adapter allows ${(fit.limit / 1048576).toFixed(0)} MB`);
    }
    await this.sectionPending;
    this.sectionWrote = false;
    this.sheet?.destroy();
    this.sheet = await StepfullAdapter.create(this.device, sheet, this.options, { deferPipelines: !warm });
    this.composer.attach(this.sheet, baseR, graphite);
    this.w = sheet.w; this.h = sheet.h; this.n = sheet.n;
    this.fresh = new FreshMap(sheet.w, sheet.h); this.stale = false; this.topStale = false;
    this.finish?.invalidate(false);
    if (warm) await this.warmSection(sheet);
    else this.warmSection(sheet).catch(() => {});
    const link = new SectionPlanLink(this, sheet);
    this.sectionLink = link;
    sheet._sectionStroke = (brush, path, options) => {
      sheet._gpu = link;
      try { return stroke(brush, sheet, path, options); }
      finally { sheet._gpu = null; }
    };
  }

  /**
   * Start compiling the sheet and Section brush shaders for a sheet of `cells` cells before the sheet exists, so
   * they compile on the GPU process while the page lays out the paper on the CPU. load() later finds them cached.
   */
  async precompile(cells, { fixedBed = false } = {}) {
    const sf = this._sf ?? (this._sf = await loadStepfull());
    const words = strokePlanBudget(planMiB(undefined, cells), cells, this.device.limits).words;
    await Promise.all([sf.precompilePipelines(this.device, { fixedBed, lazy: true }), SectionBrushGpu.precompile(this.device, sf.PRELUDE, words)]);
  }

  /** Kick off Section shader compilation without blocking first paint when called early. */
  async warmSection(sheet) {
    if (!this.sheet) return;
    const sf = this._sf ?? (this._sf = await loadStepfull());
    await SectionBrushGpu.precompile(this.device, sf.PRELUDE, this.sheet.SB);
  }

  /** Re-upload state into existing GPU buffers without destroying/reallocating them (same W, H, K). */
  upload(sheet) {
    this.stats.fullUp++;
    this.sectionWrote = false;
    this.sheet.upload(sheet);
    this.fresh = new FreshMap(sheet.w, sheet.h); this.stale = false; this.topStale = false;
  }

  setOptions(o) {
    this.options = { ...this.options, ...o };
    this.sheet?.setOptions(o);
  }

  setPigments(pigments) {
    if (pigments.length > 16) throw new Error('GpuPhysics: at most 16 pigments');
    this.pigments = pigments; this.K = pigments.length;
    if (this.sheet) this.sheet.pigments = pigments;
    this.composer.pigments = pigments; this.composer.K = pigments.length;
  }

  // ---- stepping ----------------------------------------------------------------------------------------------------
  /** Run `steps` steps; resolves to whether anything is still wet. */
  async step(steps, opts) {
    await this.sectionPending;
    const gs = this.sheet, t = performance.now(), ran = !gs.knownDry;
    const wet = await gs.advance(steps, opts);
    if (ran) { this.stale = true; this.topStale = true; this.fresh.stale(); this.stats.steps += steps; this.stats.stepMs += performance.now() - t; }
    return wet;
  }

  /** The same steps with stopping at the surface-dry quantum. */
  async stepSurface(steps, quantum) {
    await this.sectionPending;
    const t = performance.now(), result = await this.sheet.advanceSurface(steps, quantum);
    if (result.steps) { this.stale = true; this.topStale = true; this.fresh.stale(); this.stats.steps += result.steps; this.stats.stepMs += performance.now() - t; }
    return result;
  }

  /**
   * Dry (fix) the sheet: pores into the deposit, the deposit becomes the top layer.
   * When `foldOnGpu` is true (no resist/liveTape/fixedBed), folds any superseded TOP directly into GPU BASE.
   */
  async fix(sheet, baseR = null, { foldOnGpu = false, foldFine = false } = {}) {
    await this.sectionPending;
    let foldedOnGpu = false;
    const onFoldTop = foldOnGpu && !(this.sheet.o.fixedBed > 0) ? async () => {
      if (foldFine && this.finish && baseR) {
        const n = this.n, K = this.K, active = this.sheet.act;
        const layer = Array.from({ length: K }, () => new Float32Array(n));
        for (const k of active) {
          layer[k].set(new Float32Array(await this.sheet.readWords('TOP', n * 4, k * n * 4)));
        }
        try {
          if (this.composer.baseAhead) await this.composer.syncBase(baseR);
          await this.finish.foldLayer({ layer, pigments: this.pigments, paper: sheet.paper, baseR });
        } catch {
          this.finish.invalidate(false);
        }
      }
      this.composer.foldTop();
      foldedOnGpu = true;
    } : null;
    const pushed = await this.sheet.fixInto(sheet, onFoldTop);
    this.stale = true; this.topStale = true; this.fresh.stale(); this.stats.fixes++;
    return { pushed, foldedOnGpu };
  }

  // ---- strokes ---------------------------------------------------------------------------------------------------
  rect(points, reach) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const q of points) { if (q.x < x0) x0 = q.x; if (q.x > x1) x1 = q.x; if (q.y < y0) y0 = q.y; if (q.y > y1) y1 = q.y; }
    const b = Math.ceil(reach), X0 = Math.max(0, Math.floor(x0 - b)), Y0 = Math.max(0, Math.floor(y0 - b)), X1 = Math.min(this.w - 1, Math.ceil(x1 + b)), Y1 = Math.min(this.h - 1, Math.ceil(y1 + b));
    if (![X0, Y0, X1, Y1].every(Number.isFinite) || X1 < X0 || Y1 < Y0) return [0, 0, this.w, this.h];
    const A = Math.min(X0, this.w - 1), B = Math.min(Y0, this.h - 1);
    return [A, B, Math.max(1, X1 - A + 1), Math.max(1, Y1 - B + 1)];
  }

  async ensureFresh(sheet, rect) {
    await this.sectionPending;
    this.sectionWrote = false;
    if (!this.stale) return;
    const need = this.fresh.staleBounds(rect); if (!need) return;
    const t = performance.now(); await this.sheet.syncDown(sheet, need); this.fresh.mark(need);
    this.stats.down++; this.stats.downMs += performance.now() - t; this.stats.downBytes += need[2] * need[3] * PLANES(this.K) * 4;
  }

  up(sheet, rect) {
    if (this.sectionWrote) { this.sectionWrote = false; return; }
    const t = performance.now(); this.sheet.syncUp(sheet, rect); if (this.stale) this.fresh.mark(rect);
    this.stats.up++; this.stats.upMs += performance.now() - t;
  }

  upChanged(sheet, rect, inner) {
    if (this.sectionWrote) { this.sectionWrote = false; return; }
    const t = performance.now(); this.sheet.syncUpChanged(sheet, rect, inner); if (this.stale) this.fresh.mark(rect);
    this.stats.up++; this.stats.upMs += performance.now() - t;
  }

  // ---- whole-sheet coherence ---------------------------------------------------------------------------------------
  async syncAll(sheet, baseR = null) {
    await this.sectionPending;
    this.sectionWrote = false;
    if (baseR && this.composer.baseAhead) await this.composer.syncBase(baseR);
    if (!this.stale && !this.topStale) return;
    await this.sheet.download(sheet); this.stale = false; this.topStale = false; this.fresh.fresh(); this.stats.fullDown++;
  }

  captureBase(sheet, { baseIsBare = false } = {}) {
    return !baseIsBare && !sheet.resist && !sheet._liveTape && this.composer.baseAhead;
  }
  captureStateBytes(sheet, options) {
    return this.n * 4 * (4 + this.K * (3 + (this.sheet.hasTop && sheet.layers.length > 0 ? 1 : 0))
      + (this.captureBase(sheet, options) ? 3 : 0));
  }
  captureState(sheet, options) {
    const d = this.device, n = this.n, planes = [], top = this.sheet.hasTop && sheet.layers.length > 0;
    for (const [name, field] of [['W', 'W'], ['S', 's'], ['M', 'M'], ['EVER', 'ever']])
      planes.push({ buffer: this.sheet.b[name], field, Type: sheet[field].constructor, words: n });
    for (const field of ['G', 'P', 'D', ...(top ? ['layers'] : [])]) {
      const name = field === 'layers' ? 'TOP' : field;
      for (let k = 0; k < this.K; k++) planes.push({ buffer: this.sheet.b[name], offset: k * n * 4, field, k, Type: Float32Array, words: n });
    }
    if (this.captureBase(sheet, options)) planes.push({ buffer: this.composer.base, field: 'baseR', Type: Float32Array, words: n * 3 });
    const buffers = [], enc = d.createCommandEncoder();
    // Keep mapping/copying a staging group below a frame's CPU budget.
    const limit = Math.min(d.limits.maxBufferSize, 8 * 1024 * 1024);
    let bytes = 0, group = [];
    const flush = () => {
      if (!bytes) return;
      const rb = d.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
      let at = 0;
      for (const p of group) { enc.copyBufferToBuffer(p.buffer, p.offset ?? 0, rb, at, p.words * 4); p.at = at; at += p.words * 4; }
      buffers.push({ rb, planes: group }); group = []; bytes = 0;
    };
    for (const p of planes) for (let wordOffset = 0; wordOffset < p.words; wordOffset += limit / 4) {
      const words = Math.min(p.words - wordOffset, limit / 4);
      if (bytes + words * 4 > limit) flush();
      group.push({ ...p, offset: (p.offset ?? 0) + wordOffset * 4, words, wordOffset, totalWords: p.words });
      bytes += words * 4;
    }
    flush(); d.queue.submit([enc.finish()]);
    const dispose = () => { for (const { rb } of buffers) rb.destroy(); };
    const fields = {}, result = { fields, top };
    let bufferAt = 0, planeAt = 0;
    return { bytes: planes.reduce((sum, p) => sum + p.words * 4, 0), dispose, read: async (yieldControl = null) => {
      let interrupted = false;
      const checkpoint = async () => {
        if (!yieldControl) return;
        try { await yieldControl(); } catch (error) { interrupted = true; throw error; }
      };
      try {
        for (; bufferAt < buffers.length; bufferAt++, planeAt = 0) {
          await checkpoint();
          const { rb, planes } = buffers[bufferAt];
          await rb.mapAsync(GPUMapMode.READ);
          const data = rb.getMappedRange();
          try {
            for (; planeAt < planes.length; planeAt++) {
              await checkpoint();
              const p = planes[planeAt];
              const raw = new (p.field === 'M' || p.field === 'ever' ? Uint32Array : Float32Array)(data, p.at, p.words);
              let value;
              if (p.wordOffset === 0) {
                value = new p.Type(p.totalWords);
                if (p.field === 'baseR') result.baseR = value;
                else if (p.k === undefined) fields[p.field] = value;
                else (fields[p.field] ??= [])[p.k] = value;
              } else value = p.field === 'baseR' ? result.baseR : p.k === undefined ? fields[p.field] : fields[p.field][p.k];
              value.set(raw, p.wordOffset);
            }
          } finally { rb.unmap(); }
        }
        return result;
      } finally {
        // Input may interrupt between planes. Retain the immutable snapshot and
        // cursor for the next idle attempt; no readback or undo boundary is lost.
        if (!interrupted) dispose();
      }
    } };
  }

  // ---- render ----------------------------------------------------------------------------------------------------
  draw(ctx) { this.composer.draw(ctx); }
  presentRgba(ctx, rgba) { this.composer.presentRgba(ctx, rgba); }
  readPixels() { return this.composer.readPixels(); }
  setBase(baseR) { this.composer.setBase(baseR); }
  setGraphite(g) { this.composer.setGraphite(g); }
  async idle() { await this.sectionPending; await this.sheet?.idle(); }
  destroy() { try { this.sheet?.destroy(); this.composer?.release(); this.device?.destroy(); } catch { /* already gone */ } }
}

/** A section-only planning link: geometry stays in brush.js, all cell exchange and mid-stroke flows stay on GPU. */
class SectionPlanLink {
  constructor(phys, sheet) {
    this.phys = phys; this.sheet = sheet; this.w = sheet.w; this.h = sheet.h;
    this.brushGpu = true; this.anyBetween = true; this.planning = null;
    this.strokePlanCapacity = 3900000;
    this.stats = {};
  }
  notPlanning(what) {
    if (this.planning) throw new Error(`gpu: ${what} inside a GPU stroke's between(); that stroke needs gpuBetween: false`);
  }
  step(sheet, o) {
    if (!this.planning) throw new Error('SectionPlanLink.step called outside planning');
    const plan = this.planning;
    if (!plan.optsApplied) {
      if (o) this.phys.setOptions(o);
      plan.optsApplied = true;
    }
    plan.U[plan.S0 + (plan.n - 1) * plan.SP + (plan.flowWord ?? 27)]++;
    plan.flows = (plan.flows ?? 0) + 1;
    this.stats.sectionGpuFlows = (this.stats.sectionGpuFlows ?? 0) + 1;
    sheet.steps++;
    return true;
  }
  beginSectionPlan(sheet, brush, p) {
    const { K, lanes, nClumps } = p, HS = 4 + K, H0 = 64, S0 = H0 + (lanes + 1) * HS, SP = 32 + nClumps;
    const plan = { K, lanes, nClumps, HS, H0, S0, SP, flowWord: 27, n: 0, cap: 0, x0: this.w, y0: this.h, x1: -1, y1: -1 };
    plan.grow = cap => {
      const buf = new ArrayBuffer((S0 + cap * SP) * 4);
      if (plan.F) new Uint8Array(buf).set(new Uint8Array(plan.F.buffer, 0, (S0 + plan.n * SP) * 4));
      plan.cap = cap; plan.F = new Float32Array(buf); plan.U = new Uint32Array(buf);
    };
    plan.grow(128);
    plan.step = () => { if (plan.n === plan.cap) plan.grow(plan.cap * 2); return S0 + plan.n++ * SP; };
    const { F, U } = plan;
    U[0] = lanes; U[1] = K; U[2] = Number(brush.flat); U[3] = Number(!!sheet.wetting);
    F.set([brush.capacity, p.capB, p.keep, p.Hb, p.g, p.kF, p.ka, brush.bridge, p.relief, p.soft, p.tlo, p.tspan, p.ET, p.vr], 4);
    U[18] = p.ends.length; U[22] = brush.rs.s >>> 16; U[23] = brush.rs.s & 65535;
    U[26] = SP; U[27] = H0; U[28] = S0; U[29] = HS;
    F[35] = brush.resP.some(v => Object.is(v, -0)) || brush.hairs.some(h => h.pig.some(v => Object.is(v, -0))) ? 1 : 0;
    p.ends.slice(0, 2).forEach((e, q) => { F.set([e.x, e.y, e.tx, e.ty, e.r2], 36 + q * 5); F.set([e.s0 ?? 0, e.s1 ?? 1e9], 46 + q * 2); });
    for (let j = 0; j <= lanes; j++) {
      const b = H0 + j * HS, hr = brush.hairs[j];
      F[b] = hr ? hr.water : brush.resW;
      if (hr) { F[b + 1] = hr.len; U[b + 2] = hr.clump; }
      const pig = hr ? hr.pig : brush.resP;
      F.set(pig, b + 4);
      for (let k = 0; k < K; k++) if (pig[k] !== 0 || Object.is(pig[k], -0)) plan.mask = (plan.mask ?? 0) | (1 << k);
    }
    return plan;
  }
  endSectionPlan(sheet, brush, plan, rect) {
    this.phys.sectionWrote = true;
    if (!plan.n) return;
    const { F, U, S0, SP, H0, HS, lanes, K } = plan;
    U[24] = plan.n;
    const end = S0 + plan.n * SP, clip = sheet.clip;
    const hasBox = plan.x1 >= plan.x0 && plan.y1 >= plan.y0;
    const rw = hasBox ? plan.x1 - plan.x0 + 1 : 0, rh = hasBox ? plan.y1 - plan.y0 + 1 : 0;
    const offClip = clip && hasBox ? end : 0;
    U[19] = offClip;
    if (offClip) { U[20] = plan.x0; U[21] = plan.y0; U[30] = rw; U[31] = rh; }
    const data = new Float32Array(end + (offClip ? Math.ceil(rw * rh / 32) : 0)); data.set(F.subarray(0, end));
    if (offClip) {
      const du = new Uint32Array(data.buffer);
      for (let y = 0; y < rh; y++) for (let x = 0; x < rw; x++) {
        const c = y * rw + x;
        if (clip[(plan.y0 + y) * this.w + plan.x0 + x]) du[offClip + (c >>> 5)] |= 1 << (c & 31);
      }
    }
    const read = value => {
      const floor = -(2 ** -23) * Math.max(1, brush.capacity);
      if (!(value >= floor)) throw new Error(`GPU section brush readback below float32 rounding: ${value}`);
      return value < 0 ? 0 : value;
    };
    const phys = this.phys;
    phys.sectionWrote = true; phys.stale = true; phys.fresh.stale();
    if (plan.flows > 0) phys.topStale = true;
    this.stats.sectionGpuStrokes = (this.stats.sectionGpuStrokes ?? 0) + 1;
    phys.sectionPending = phys.sheet.runSectionStroke(data, {
      planFloats: S0, nSteps: plan.n, sp: SP, s0: S0, rect, h0: H0, mask: plan.mask, onChunk: phys.sectionProgress,
    }).then(out => {
      for (let j = 0; j <= lanes; j++) {
        const b = H0 + j * HS, hr = brush.hairs[j];
        if (hr) { hr.water = read(out[b]); for (let k = 0; k < K; k++) hr.pig[k] = read(out[b + 4 + k]); }
        else { brush.resW = read(out[b]); for (let k = 0; k < K; k++) brush.resP[k] = read(out[b + 4 + k]); }
      }
    });
    // Keep failures observable at the next awaited physics operation.
    phys.sectionPending.catch(() => {});
  }
  beginStroke() {
    if (this.phys.sectionGpuOnly) throw new Error('Section GPU admission rejected the plan; CPU sheet is stale');
  }
  endStroke() {}
}
