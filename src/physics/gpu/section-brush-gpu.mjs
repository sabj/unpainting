// Browser/Metal/WebGPU driver for fused small runs and parallel large section steps.
// Keeps section brush execution GPU-resident on the existing GpuSheet buffers without CPU readbacks.
import { WGSL, SMALL_CELLS, SMALL_LANES } from './section-brush-wgsl.mjs';
import { strokePlanShader } from './stroke-plan-budget.mjs';
import { RECEIPT_WGSL, receiptStride, SH_RECEIPT_IDX } from './brush-receipts.mjs';
import { invalidateDryState } from './dry-state.mjs';

const FLOW_WORD = 27; // step record word offset for flow count (matches section-brush-wgsl.mjs)
const X0_WORD = 28;
const Y0_WORD = 29;
const X1_WORD = 30;
const Y1_WORD = 31;
const NONE = 0xFFFFFFFF;
const OFFSHEET = 0xFFFFFFFE;
const MAX_WG = 128;
const SWORK_HDR_BYTES = 24576; // SWork fixed header (~19.5 KB) before trailing data[]
const INIT_DATA_WORDS = 1048576; // 4 MB initial scratch (partials + compacted active cells)
const INIT_RECEIPT_CAPACITY = 2048;
const SECTION_PIPE_CACHE = new WeakMap();
const RECEIPT_PIPE_CACHE = new WeakMap();

function compileReceiptPipeline(d) {
  let cached = RECEIPT_PIPE_CACHE.get(d);
  if (cached) return cached;
  const bglReceipt = d.createBindGroupLayout({
    label: 'section-brush-receipt-bgl',
    entries: [
      { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
    ],
  });
  const layout = d.createPipelineLayout({ bindGroupLayouts: [bglReceipt] });
  const module = d.createShaderModule({ label: 'section-brush-receipt', code: RECEIPT_WGSL });
  const pReceipt = d.createComputePipeline({
    label: 'section_receipt_append',
    layout,
    compute: { module, entryPoint: 'section_receipt_append' },
  });
  cached = { bglReceipt, pReceipt };
  RECEIPT_PIPE_CACHE.set(d, cached);
  return cached;
}

function sectionPipeLayouts(d) {
  // Two bind group layouts so every pipeline stays <= 10 storage buffers per compute stage:
  //   bglEval  (init/eval/scale/commit): U + 7 storage buffers (M, RESIST, W, S, BSTR, BPAP, SW)
  //   bglApply (apply):                  U + 10 storage buffers (M, EVER, RESIST, W, S, G, D, FLAGS2, BSTR, SW)
  const evalEntries = [
    [0, 'uniform'],
    [1, 'storage'],
    [3, 'read-only-storage'],
    [4, 'storage'],
    [5, 'storage'],
    [9, 'storage'],
    [10, 'read-only-storage'],
    [11, 'storage'],
  ];
  const applyEntries = [
    [0, 'uniform'],
    [1, 'storage'],
    [2, 'storage'],
    [3, 'read-only-storage'],
    [4, 'storage'],
    [5, 'storage'],
    [6, 'storage'],
    [7, 'storage'],
    [8, 'storage'],
    [9, 'storage'],
    [11, 'storage'],
  ];
  const bglEval = d.createBindGroupLayout({
    label: 'section-brush-eval-bgl',
    entries: evalEntries.map(([binding, type]) => ({ binding, visibility: GPUShaderStage.COMPUTE, buffer: { type } })),
  });
  const bglApply = d.createBindGroupLayout({
    label: 'section-brush-apply-bgl',
    entries: applyEntries.map(([binding, type]) => ({ binding, visibility: GPUShaderStage.COMPUTE, buffer: { type } })),
  });
  const bglFused = d.createBindGroupLayout({
    label: 'section-brush-fused-bgl',
    entries: [...applyEntries.filter(([b]) => b !== 11), [10, 'read-only-storage']]
      .map(([binding, type]) => ({ binding, visibility: GPUShaderStage.COMPUTE, buffer: { type } })),
  });
  return {
    bglEval, bglApply, bglFused,
    layoutEval: d.createPipelineLayout({ bindGroupLayouts: [bglEval] }),
    layoutApply: d.createPipelineLayout({ bindGroupLayouts: [bglApply] }),
    layoutFused: d.createPipelineLayout({ bindGroupLayouts: [bglFused] }),
  };
}

function sectionPipeSpecs(layouts, module, sectionConstants) {
  const { layoutEval, layoutApply, layoutFused } = layouts;
  const spec = (key, layout, label, entryPoint, constants) => ({
    key,
    desc: { label, layout, compute: { module, entryPoint, constants: { ...sectionConstants, ...constants } } },
  });
  return [
    spec('pInitRound', layoutEval, 'section_init_round', 'section_init', { IS_FLAT: 0, FULL_BRUSH_PIGMENTS: 0 }),
    spec('pInitRoundFull', layoutEval, 'section_init_round_full', 'section_init', { IS_FLAT: 0, FULL_BRUSH_PIGMENTS: 1 }),
    spec('pInitFlat', layoutEval, 'section_init_flat', 'section_init', { IS_FLAT: 1, FULL_BRUSH_PIGMENTS: 0 }),
    spec('pInitFlatFull', layoutEval, 'section_init_flat_full', 'section_init', { IS_FLAT: 1, FULL_BRUSH_PIGMENTS: 1 }),
    spec('pEvalRound', layoutEval, 'section_eval_round', 'section_eval', { IS_FLAT: 0 }),
    spec('pEvalFlat', layoutEval, 'section_eval_flat', 'section_eval', { IS_FLAT: 1 }),
    spec('pScale', layoutEval, 'section_scale', 'section_scale'),
    spec('pApply', layoutApply, 'section_apply', 'section_apply', { FULL_BRUSH_PIGMENTS: 0 }),
    spec('pApplyFull', layoutApply, 'section_apply_full', 'section_apply', { FULL_BRUSH_PIGMENTS: 1 }),
    spec('pCommitRound', layoutEval, 'section_commit_round', 'section_commit_prep', { IS_FLAT: 0, FULL_BRUSH_PIGMENTS: 0 }),
    spec('pCommitRoundFull', layoutEval, 'section_commit_round_full', 'section_commit_prep', { IS_FLAT: 0, FULL_BRUSH_PIGMENTS: 1 }),
    spec('pCommitFlat', layoutEval, 'section_commit_flat', 'section_commit_prep', { IS_FLAT: 1, FULL_BRUSH_PIGMENTS: 0 }),
    spec('pCommitFlatFull', layoutEval, 'section_commit_flat_full', 'section_commit_prep', { IS_FLAT: 1, FULL_BRUSH_PIGMENTS: 1 }),
    ...[false, true].flatMap(isFlat => [false, true].map(full =>
      spec(`pSmall_${Number(isFlat) * 2 + Number(full)}`, layoutFused, 'section_run_small', 'section_run_small', { IS_FLAT: Number(isFlat), FULL_BRUSH_PIGMENTS: Number(full) }))),
  ];
}

function compileSectionPipelines(d, prelude, sbWords, sectionConstants, async) {
  let byKey = SECTION_PIPE_CACHE.get(d);
  if (!byKey) { byKey = new Map(); SECTION_PIPE_CACHE.set(d, byKey); }
  const key = `${sbWords}:${JSON.stringify(sectionConstants ?? null)}`;
  const cached = byKey.get(key);
  if (cached) {
    if (cached.done) return cached.value;
    if (async) return cached.promise;
  }
  const code = prelude + strokePlanShader(WGSL, sbWords);
  const module = d.createShaderModule({ label: 'section-brush', code });
  const layouts = sectionPipeLayouts(d);
  const specs = sectionPipeSpecs(layouts, module, sectionConstants);
  const pack = map => ({
    bglEval: layouts.bglEval, bglApply: layouts.bglApply, bglFused: layouts.bglFused,
    pInitRound: map.pInitRound, pInitRoundFull: map.pInitRoundFull,
    pInitFlat: map.pInitFlat, pInitFlatFull: map.pInitFlatFull,
    pEvalRound: map.pEvalRound, pEvalFlat: map.pEvalFlat, pScale: map.pScale,
    pApply: map.pApply, pApplyFull: map.pApplyFull,
    pCommitRound: map.pCommitRound, pCommitRoundFull: map.pCommitRoundFull,
    pCommitFlat: map.pCommitFlat, pCommitFlatFull: map.pCommitFlatFull,
    pSmall: [map.pSmall_0, map.pSmall_1, map.pSmall_2, map.pSmall_3],
  });
  if (async && typeof d.createComputePipelineAsync === 'function') {
    const entry = { done: false, value: null, promise: null };
    entry.promise = Promise.all(specs.map(async s => [s.key, await d.createComputePipelineAsync(s.desc)])).then(pairs => {
      entry.value = pack(Object.fromEntries(pairs));
      entry.done = true;
      return entry.value;
    });
    entry.promise.catch(() => { if (byKey.get(key) === entry) byKey.delete(key); });
    byKey.set(key, entry);
    return entry.promise;
  }
  const map = {};
  for (const s of specs) map[s.key] = d.createComputePipeline(s.desc);
  const value = pack(map);
  byKey.set(key, { done: true, value, promise: Promise.resolve(value) });
  return value;
}

export class SectionBrushGpu {
  static precompile(device, prelude, sbWords = 4194304, sectionConstants = undefined) {
    return Promise.resolve(compileSectionPipelines(device, prelude, sbWords, sectionConstants, true));
  }

  constructor(sheet, prelude, { asyncPipelines = false } = {}) {
    this.sheet = sheet;
    const d = sheet.device;

    this.dataWords = INIT_DATA_WORDS;
    this.bSwork = d.createBuffer({ size: SWORK_HDR_BYTES + this.dataWords * 4, usage: GPUBufferUsage.STORAGE });

    const compiled = compileSectionPipelines(d, prelude, sheet.SB, sheet.sectionConstants, asyncPipelines);
    if (compiled && typeof compiled.then === 'function') {
      this.ready = compiled.then(c => {
        Object.assign(this, c);
        this.rebuildBindGroups();
        this.ready = null;
      });
    } else {
      Object.assign(this, compiled);
      this.rebuildBindGroups();
      this.ready = null;
    }
  }

  rebuildBindGroups() {
    const sh = this.sheet, d = sh.device;
    const evalBufs = [
      [0, sh.b.U], [1, sh.b.M], [3, sh.b.RESIST], [4, sh.b.W], [5, sh.b.S],
      [9, sh.b.BSTR], [10, sh.b.BPAP], [11, this.bSwork],
    ];
    const applyBufs = [
      [0, sh.b.U], [1, sh.b.M], [2, sh.b.EVER], [3, sh.b.RESIST], [4, sh.b.W],
      [5, sh.b.S], [6, sh.b.G], [7, sh.b.D], [8, sh.b.FLAGS2], [9, sh.b.BSTR], [11, this.bSwork],
    ];
    this.bgFused = d.createBindGroup({
      label: 'section-brush-fused-bg', layout: this.bglFused,
      entries: [...applyBufs.filter(([b]) => b !== 11), [10, sh.b.BPAP]]
        .map(([binding, buffer]) => ({ binding, resource: { buffer } })),
    });
    this.bgEval = d.createBindGroup({
      label: 'section-brush-eval-bg',
      layout: this.bglEval,
      entries: evalBufs.map(([binding, buffer]) => ({ binding, resource: { buffer } })),
    });
    this.bgApply = d.createBindGroup({
      label: 'section-brush-apply-bg',
      layout: this.bglApply,
      entries: applyBufs.map(([binding, buffer]) => ({ binding, resource: { buffer } })),
    });
    if (this.bReceipts && this.bglReceipt) {
      this.bgReceipt = d.createBindGroup({
        label: 'section-brush-receipt-bg',
        layout: this.bglReceipt,
        entries: [{ binding: 0, resource: { buffer: sh.b.BSTR } }, { binding: 1, resource: { buffer: this.bReceipts } }],
      });
    }
  }

  ensureReceipts(needCount, K) {
    const sh = this.sheet, d = sh.device;
    const stride = receiptStride(K);
    if (!this.pReceipt) Object.assign(this, compileReceiptPipeline(d));
    if (this.bReceipts && this.receiptStrideWords === stride && needCount <= this.receiptCapacity) return;
    if (sh.batchEncoder) sh.flushStrokes();
    const limits = d.limits ?? {};
    const limit = Math.min(limits.maxStorageBufferBindingSize ?? Infinity, limits.maxBufferSize ?? Infinity);
    const bytesPerReceipt = stride * 4;
    const needBytes = needCount * bytesPerReceipt;
    if (needBytes > limit) throw new Error(`SectionBrushGpu receipts ${needBytes} B exceeds device limit ${limit} B`);
    let next = this.bReceipts && this.receiptStrideWords === stride ? this.receiptCapacity : INIT_RECEIPT_CAPACITY;
    while (next < needCount) next *= 2;
    const maxCount = Number.isFinite(limit) ? Math.floor(limit / bytesPerReceipt) : next;
    next = Math.min(next, maxCount);
    const nextBuf = d.createBuffer({
      size: Math.max(16, next * bytesPerReceipt),
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
    });
    const oldBuf = this.bReceipts;
    if (oldBuf) {
      const copyBytes = this.receiptStrideWords === stride ? this.receiptCapacity * bytesPerReceipt : 0;
      if (copyBytes > 0) {
        const enc = d.createCommandEncoder();
        enc.copyBufferToBuffer(oldBuf, 0, nextBuf, 0, copyBytes);
        d.queue.submit([enc.finish()]);
      }
      if (typeof d.queue?.onSubmittedWorkDone === 'function') {
        d.queue.onSubmittedWorkDone().finally(() => oldBuf.destroy());
      } else {
        oldBuf.destroy();
      }
    }
    this.bReceipts = nextBuf;
    this.receiptCapacity = next;
    this.receiptStrideWords = stride;
    this.bgReceipt = d.createBindGroup({
      label: 'section-brush-receipt-bg',
      layout: this.bglReceipt,
      entries: [{ binding: 0, resource: { buffer: sh.b.BSTR } }, { binding: 1, resource: { buffer: this.bReceipts } }],
    });
  }

  encodeReceipt(pass) {
    pass.setBindGroup(0, this.bgReceipt);
    pass.setPipeline(this.pReceipt);
    pass.dispatchWorkgroups(1);
  }

  async readReceipts(count, K = this.sheet.K) {
    const sh = this.sheet, d = sh.device;
    sh.flushStrokes();
    if (!count) return new Uint32Array(0);
    const stride = receiptStride(K), bytes = count * stride * 4;
    if (!this.bReceipts || this.receiptStrideWords !== stride || count > this.receiptCapacity) {
      throw new Error(`SectionBrushGpu missing receipts buffer for ${count} strokes (capacity ${this.receiptCapacity ?? 0})`);
    }
    const rb = d.createBuffer({ size: Math.max(16, bytes), usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const enc = d.createCommandEncoder();
    enc.copyBufferToBuffer(this.bReceipts, 0, rb, 0, bytes);
    d.queue.submit([enc.finish()]);
    await rb.mapAsync(GPUMapMode.READ, 0, bytes);
    try { return new Uint32Array(rb.getMappedRange(0, bytes).slice(0)); }
    finally { rb.unmap(); rb.destroy(); }
  }

  ensureScratch(U, nSteps, sp, s0) {
    const lanes = U[0], K = U[1];
    let maxCells = 0;
    for (let s = 0; s < nSteps; s++) {
      const base = s0 + s * sp;
      const x0 = U[base + X0_WORD];
      if (x0 !== NONE && x0 !== OFFSHEET) {
        const nc = (U[base + X1_WORD] - x0 + 1) * (U[base + Y1_WORD] - U[base + Y0_WORD] + 1);
        if (nc > maxCells) maxCells = nc;
      }
    }
    const partWords = MAX_WG * lanes * Math.max(4, 2 + K);
    const needWords = partWords + maxCells * 4;
    if (needWords <= this.dataWords) return;
    const sh = this.sheet;
    if (sh.batchEncoder) sh.flushStrokes();
    const limits = sh.device.limits ?? {};
    const limit = Math.min(limits.maxStorageBufferBindingSize ?? Infinity, limits.maxBufferSize ?? Infinity);
    const needBytes = SWORK_HDR_BYTES + needWords * 4;
    if (needBytes > limit) throw new Error(`SectionBrushGpu scratch ${needBytes} B exceeds device limit ${limit} B`);
    let next = this.dataWords;
    while (next < needWords) next *= 2;
    const maxWords = Number.isFinite(limit) ? Math.floor((limit - SWORK_HDR_BYTES) / 4) : next;
    next = Math.min(next, maxWords);
    const nextBuf = sh.device.createBuffer({ size: SWORK_HDR_BYTES + next * 4, usage: GPUBufferUsage.STORAGE });
    const oldBuf = this.bSwork;
    this.dataWords = next;
    this.bSwork = nextBuf;
    this.rebuildBindGroups();
    if (typeof sh.device.queue?.onSubmittedWorkDone === 'function') {
      sh.device.queue.onSubmittedWorkDone().finally(() => oldBuf.destroy());
    } else {
      oldBuf.destroy();
    }
  }

  pipelines(isFlat, full) {
    return {
      pSmall: this.pSmall[Number(isFlat) * 2 + Number(full)],
      pInit: isFlat ? (full ? this.pInitFlatFull : this.pInitFlat) : (full ? this.pInitRoundFull : this.pInitRound),
      pEval: isFlat ? this.pEvalFlat : this.pEvalRound,
      pScale: this.pScale,
      pApply: full ? this.pApplyFull : this.pApply,
      pCommit: isFlat ? (full ? this.pCommitFlatFull : this.pCommitFlat) : (full ? this.pCommitRoundFull : this.pCommitRound),
    };
  }

  *encodeRuns(getPass, U, nSteps, sp, s0, pipes, firstStep = 0) {
    const { pInit, pEval, pScale, pApply, pCommit, pSmall } = pipes;
    const small = s => U[0] <= SMALL_LANES && this.cells(U, s0 + s * sp) <= SMALL_CELLS;
    if (this.sheet?.device?.dispatchProfile) {
      const bins = this.footprints ??= {};
      for (let s = firstStep; s < nSteps; s++) {
        const cells = this.cells(U, s0 + s * sp);
        const bin = [512, 1024, 2048, 4096].find(n => cells <= n) ?? 'larger';
        bins[bin] = (bins[bin] ?? 0) + 1;
      }
    }
    let parallelReady = false;
    for (let s = firstStep; s < nSteps;) {
      const pass = getPass();
      if (small(s)) {
        do { s++; } while (s < nSteps && !U[s0 + (s - 1) * sp + FLOW_WORD] && small(s));
        pass.setBindGroup(0, this.bgFused); pass.setPipeline(pSmall); pass.dispatchWorkgroups(1);
        this.smallDispatches = (this.smallDispatches ?? 0) + 1;
        parallelReady = false;
      } else {
        pass.setBindGroup(0, this.bgEval);
        if (!parallelReady) { pass.setPipeline(pInit); pass.dispatchWorkgroups(1); }
        const nCells = this.cells(U, s0 + s * sp);
        if (nCells) {
          const nWG = Math.min(MAX_WG, (nCells + 255) >>> 8);
          pass.setPipeline(pEval); pass.dispatchWorkgroups(nWG);
          pass.setPipeline(pScale); pass.dispatchWorkgroups(1);
          pass.setBindGroup(0, this.bgApply); pass.setPipeline(pApply); pass.dispatchWorkgroups(nWG);
          pass.setBindGroup(0, this.bgEval);
        }
        pass.setPipeline(pCommit); pass.dispatchWorkgroups(1);
        this.largeSteps = (this.largeSteps ?? 0) + 1;
        parallelReady = true; s++;
      }
      yield { s: s - 1, flows: U[s0 + (s - 1) * sp + FLOW_WORD] };
    }
  }

  cells(U, base) {
    const x0 = U[base + X0_WORD];
    return x0 === NONE || x0 === OFFSHEET ? 0
      : (U[base + X1_WORD] - x0 + 1) * (U[base + Y1_WORD] - U[base + Y0_WORD] + 1);
  }

  /** Hold subsequent worker messages while a mid-stroke edge-feed refresh splits this stroke. */
  strokeEncoding(data, nSteps, sp, s0) {
    const sh = this.sheet;
    if (!sh.efOn) return null;
    const U = new Uint32Array(data.buffer, data.byteOffset, data.length);
    let flows = false;
    for (let s = 0; s < nSteps && !flows; s++) flows = U[s0 + s * sp + FLOW_WORD] > 0;
    if (!flows) return null;
    let release;
    sh.encoding = new Promise(r => { release = r; });
    return () => { sh.encoding = null; release(); };
  }

  async run(data, info) {
    if (this.ready) await this.ready;
    const sh = this.sheet;
    sh.noteWaterWrite?.((data[7] || 0) > Math.fround(sh.o?.glossyFloor ?? 0.185) + 0.04);
    if (sh.ef) { sh.ef.stale = true; sh.ef.batch = 1; }
    const done = this.strokeEncoding(data, info.nSteps, info.sp, info.s0);
    try {
      if (sh.batch && info.slot !== undefined) return await this.queue(data, info);
      return await this.runNow(data, info, done);
    } finally { done?.(); }
  }

  // noBrush: the caller does not take the brush back (LiveSheet brushBack false), so the stroke is submitted and nothing is read
  async runNow(data, { planFloats, nSteps, sp, s0, rect, cont, h0, onChunk = null, noBrush = false, receiptIndex }, split) {
    const sh = this.sheet, d = sh.device;
    if (sh.lv) sh.lv.light = false;
    const U32 = new Uint32Array(data.buffer, data.byteOffset, data.length);
    if (data.length > sh.SB) throw new Error('GpuSheet: the section stroke plan is too long');
    this.ensureScratch(U32, nSteps, sp, s0);
    if (receiptIndex !== undefined) {
      U32[SH_RECEIPT_IDX] = receiptIndex >>> 0;
      this.ensureReceipts(receiptIndex + 1, U32[1]);
    }
    const wr = (from, to) => { if (to > from) d.queue.writeBuffer(sh.b.BSTR, from * 4, data, from, to - from); };
    if (cont === 2) { wr(0, h0); wr(s0, data.length); }
    else wr(0, data.length);
    sh.bumpFor(rect); sh.gpuAhead = true;
    let enc = d.createCommandEncoder(), pass = sh.timestamps.begin(enc, 'runSectionStroke');
    const pipes = this.pipelines(U32[2] !== 0, data[35] > 0);
    // A fast hand reversal can contain hundreds of contact steps in one input
    // sample. Bound the fused run too, so the sheet can present real partial
    // paint while retaining the original plan, step indices and GPU reservoir.
    const quantum = onChunk ? 24 : nSteps;
    for (let first = 0; first < nSteps; first += quantum) {
      const end = Math.min(nSteps, first + quantum);
      if (onChunk) d.queue.writeBuffer(sh.b.BSTR, 24 * 4, new Uint32Array([end]));
      for (const { flows } of this.encodeRuns(() => pass, U32, end, sp, s0, pipes, first)) {
        if (flows) {
          if (split && !sh.efCanLag()) {
            sh.efWatch(pass); pass.end(); d.queue.submit([enc.finish()]);
            await sh.efMidStroke();
            enc = d.createCommandEncoder(); pass = sh.timestamps.begin(enc, 'runSectionStroke');
          }
          if (sh.ef) { sh.ef.steps = (sh.ef.steps ?? 0) + flows; sh.ef.statusFresh = false; }
          for (let q = 0; q < flows; q++) sh.stepsInPass(pass, 1);
        }
      }
      if (end < nSteps) {
        pass.end(); d.queue.submit([enc.finish()]);
        await d.queue.onSubmittedWorkDone();
        await onChunk();
        enc = d.createCommandEncoder(); pass = sh.timestamps.begin(enc, 'runSectionStroke');
      }
    }
    if (receiptIndex !== undefined) this.encodeReceipt(pass);
    pass.end();
    if (noBrush) { d.queue.submit([enc.finish()]); sh.readCountLater(false); return null; }
    const bytes = planFloats * 4;
    let rb = this.runReadback;
    const reuse = rb && rb.size >= bytes && rb.mapState === 'unmapped';
    if (!reuse) {
      if (!rb || rb.size < bytes) {
        if (rb && rb.mapState === 'unmapped') rb.destroy();
        rb = this.runReadback = d.createBuffer({ size: Math.max(16, bytes), usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
      } else {
        rb = d.createBuffer({ size: Math.max(16, bytes), usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
      }
    }
    enc.copyBufferToBuffer(sh.b.BSTR, 0, rb, 0, bytes);
    d.queue.submit([enc.finish()]);
    sh.readCountLater(false);
    await rb.mapAsync(GPUMapMode.READ, 0, bytes);
    try { return new Float32Array(rb.getMappedRange(0, bytes).slice(0)); }
    finally {
      rb.unmap();
      if (rb !== this.runReadback) rb.destroy();
    }
  }

  destroy() {
    try { this.bSwork?.destroy(); } catch {}
    try { this.runReadback?.destroy(); } catch {}
    try { this.bReceipts?.destroy(); } catch {}
    this.bSwork = null; this.runReadback = null;
    this.bReceipts = null; this.bgReceipt = null; this.receiptCapacity = 0; this.receiptStrideWords = 0;
  }

  async queue(data, info) {
    const sh = this.sheet, d = sh.device;
    if (sh.lv) sh.lv.light = false;
    if (sh.ef) { sh.ef.stale = true; sh.ef.batch = 1; }
    const { planFloats, nSteps, sp, s0, cont, h0, seq, state, restore, receiptIndex } = info;
    const split = !!sh.encoding;
    if (data.length > sh.SB || planFloats > 6144) throw new Error('section stroke exceeds GPU slot');
    const U = new Uint32Array(data.buffer, data.byteOffset, data.length);
    this.ensureScratch(U, nSteps, sp, s0);
    if (receiptIndex !== undefined) {
      U[SH_RECEIPT_IDX] = receiptIndex >>> 0;
      this.ensureReceipts(receiptIndex + 1, U[1]);
    }
    const bytes = data.byteLength, align = Math.ceil(bytes / 4) * 4, cap = 8 * 1024 * 1024;
    if ((sh.batchBytes ?? 0) + align > cap && sh.batchEncoder) sh.flushStrokes();
    let src, off = 0;
    if (d.queue.writeBuffer && align <= cap) {
      src = sh.batchStaging ??= d.createBuffer({ size: cap, usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
      off = sh.batchBytes ?? 0; d.queue.writeBuffer(src, off, data);
    } else {
      src = d.createBuffer({ size: bytes, usage: GPUBufferUsage.COPY_SRC, mappedAtCreation: true });
      new Float32Array(src.getMappedRange()).set(data); src.unmap(); sh.batchItems.push(src);
    }
    let enc = sh.batchEncoder ??= d.createCommandEncoder();
    if (restore !== undefined && cont === 2) {
      const prev = sh.brushSlots.get(restore);
      if (!prev) throw new Error('missing resident section brush');
      enc.copyBufferToBuffer(prev.buffer, h0 * 4, sh.b.BSTR, h0 * 4, (s0 - h0) * 4);
    }
    const cp = (a, b) => { if (b > a) enc.copyBufferToBuffer(src, off + a * 4, sh.b.BSTR, a * 4, (b - a) * 4); };
    if (cont === 2) { cp(0, h0); cp(s0, data.length); }
    else cp(0, data.length);
    const pipes = this.pipelines(U[2] !== 0, data[35] > 0);
    let pass = sh.timestamps.begin(enc, 'queueSectionStroke');
    for (const { flows } of this.encodeRuns(() => pass, U, nSteps, sp, s0, pipes)) {
      if (flows) {
        if (split && !sh.efCanLag()) {
          sh.efWatch(pass); pass.end();
          await sh.efMidStroke();
          enc = sh.batchEncoder ??= d.createCommandEncoder();
          pass = sh.timestamps.begin(enc, 'queueSectionStroke');
        }
        if (sh.ef) { sh.ef.steps = (sh.ef.steps ?? 0) + flows; sh.ef.statusFresh = false; }
        sh.stepsInPass(pass, flows);
      }
    }
    if (receiptIndex !== undefined) this.encodeReceipt(pass);
    pass.end();
    const saved = sh.brushBuffer(state, planFloats * 4);
    enc.copyBufferToBuffer(sh.b.BSTR, 0, saved.buffer, 0, planFloats * 4);
    Object.assign(saved, { seq, bytes: planFloats * 4 });
    sh.batchCount = (sh.batchCount ?? 0) + 1; sh.batchBytes = (sh.batchBytes ?? 0) + align;
    sh.epoch++; invalidateDryState(sh); sh.gpuAhead = true;
    if (sh.batchCount >= 32 || sh.batchBytes >= 8 * 1024 * 1024) sh.flushStrokes();
    return null;
  }
}
