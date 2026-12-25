// GPU-resident pinned-edge geometry and drying pressure driver.
// Eliminates every-cell EFP, contact-flux and pressure readbacks plus EFL/EFG
// uploads from stepfull.mjs efRefreshNow without altering wet/pressure physics
// or introducing any CPU fallback.
import { dispatch1D } from './dispatch-1d.mjs';
import { EF_BMAX, EF_RMAX } from './edge-feed-wgsl.mjs';
import { EF_FOOT_DIRTY_OFFSET } from './active-tile-dispatch.mjs';
import { edgePressureWgsl } from './edge-pressure-wgsl.mjs';
import {
  efBoxDiscoveryWgsl,
  efBoxSolveWgsl,
  efBoxDataWords,
  EF_PRE_BMAX,
  EF_BOX_HEADER_WORDS,
  EF_BOX_FEED_OFFSET,
  EF_BOX_FEED_WORDS,
  CORNER_ENTRIES,
} from './edge-geometry-wgsl.mjs';

const GROUP = 256;
const CONTACT_GROUP = 128;
const MAX_HISTORY_ENTRIES = 128;
const MAX_HISTORY_BYTES = 64 * 1024 * 1024;
// What the pressure solve may leave of its right side (sheet.o.edgeResidual). One round reaches a few parts in ten
// thousand. The drift is then within 1e-3 of its largest on a plain wash and 1e-2 on a long serpentine. 1e-3 and 5e-7 leave a
// final of 95 washes equally far from a reference in fine steps, and as near each other as two runs. The tests that hold it
// to the CPU cell by cell ask for 5e-7, two rounds.
const STOP_RESIDUAL = 1e-3;
const BOX_FILTER_STRIPES = 16;
// The most puddles in one box the usual solve allows for, the most boxes in one submission, and the bytes read back for each.
const COMPS = 256;
// Iterations encoded for each round of the pressure solve of a box like none before it, by its cells, and the largest
// multigrid level one workgroup takes.
const ROUNDS = [[3000, 8], [30000, 32], [Infinity, 40]];
const SMALL = 1024;
// What follows for a box those leave unsettled. One long passage, or paint in thousands of islands, takes a few thousand.
const HARD_ROUNDS = [16, 32, 64, 128, ...Array(48).fill(256)];
const BATCH_MOST = 16;
const STATUS_BYTES = 96;

const DISCOVERY_ENTRIES = ['ef_box_clear', 'ef_tile_scan', 'ef_box_merge', 'ef_box_filter', 'ef_box_finalize'];
const SOLVE_ENTRIES = [
  'ef_contact_faces', 'ef_contact_seeds', 'ef_contact_vert', 'ef_contact_vert_sweep',
  'ef_contact_horiz', 'ef_contact_flux', 'ef_sat_rows', 'ef_sat_cols',
  'ef_state_reset', 'ef_step_gate', 'ef_restart_gate', 'ef_prep_seeds',
  'ef_build_ex', 'ef_cc_hook', 'ef_cc_jump', 'ef_cc_number', 'ef_cc_assign',
  'ef_comp_accum', 'ef_comp_centroid', 'ef_gauge_dist', 'ef_gauge_pick',
  'ef_init_rhs_mask', 'ef_defect_clear', 'ef_defect', 'ef_defect_finish',
  'ef_prep_b', 'ef_update_sol', 'ef_extract_box', 'ef_scatter_box',
];
const PAR_SOLVE_ENTRIES = ['ef_chamfer_tile', 'ef_geo_tile'];
// The pressure kernels and the bindings each uses (edge-pressure-wgsl.mjs); those in HALVES are made once for each half of
// the buffers they alternate between.
const PRESSURE = {
  cells: [0, 1, 14], tiles: [0, 1, 11], joins: [0, 1], leans: [0, 1], halve: [0, 1, 2], galerkin: [0, 1, 2, 3], invert: [0, 3, 13],
  down0: [0, 1, 4, 5, 6, 8, 9, 10, 11, 12], down1: [0, 1, 2, 5, 6, 12], small: [0, 1, 3, 5, 6, 7, 12, 13],
  up1: [0, 1, 2, 5, 6, 7, 12], up0: [0, 1, 4, 6, 7, 11, 12], along: [0, 1, 7, 8, 9, 11, 12],
  measure: [0, 11, 12], turn: [0, 11, 12], stride: [0, 11, 12],
};
const HALVES = ['down0', 'up0', 'along'];

const PIPE_CACHE = new WeakMap();

function pipeCache(device, async = false) {
  let hit = PIPE_CACHE.get(device);
  if (hit) return hit;
  const discMod = device.createShaderModule({ label: 'ef box discovery', code: efBoxDiscoveryWgsl });
  const solveMod = device.createShaderModule({ label: 'ef box solve', code: efBoxSolveWgsl });
  const pressMod = device.createShaderModule({ label: 'ef box pressure', code: edgePressureWgsl });
  const disc = {}, solve = {}, press = {};
  hit = { disc, solve, press, ready: null };
  const make = (map, key, label, module, entryPoint, constants) => {
    const desc = { label, layout: 'auto', compute: constants ? { module, entryPoint, constants } : { module, entryPoint } };
    if (async && typeof device.createComputePipelineAsync === 'function') {
      return device.createComputePipelineAsync(desc).then(p => { map[key] = p; });
    }
    map[key] = device.createComputePipeline(desc);
    return null;
  };
  const jobs = [];
  for (const name of DISCOVERY_ENTRIES) jobs.push(make(disc, name, name, discMod, name));
  for (const name of SOLVE_ENTRIES) jobs.push(make(solve, name, name, solveMod, name));
  for (const name of PAR_SOLVE_ENTRIES) {
    for (const PAR of [0, 1]) jobs.push(make(solve, `${name}#${PAR}`, `${name}#${PAR}`, solveMod, name, { PAR }));
  }
  for (const name of Object.keys(PRESSURE)) {
    if (!HALVES.includes(name)) jobs.push(make(press, name, `ef_${name}`, pressMod, name));
    else for (const PAR of [0, 1]) jobs.push(make(press, `${name}#${PAR}`, `ef_${name}#${PAR}`, pressMod, name, { PAR }));
  }
  const pending = jobs.filter(Boolean);
  if (pending.length) {
    hit.ready = Promise.all(pending).then(() => { hit.ready = null; return hit; });
    hit.ready.catch(() => { if (PIPE_CACHE.get(device) === hit) PIPE_CACHE.delete(device); });
  }
  PIPE_CACHE.set(device, hit);
  return hit;
}

/** Verify no two boxes overlap; prevents duplicate cell scheduling in EFL/EFG. */
export function assertDisjointBoxes(boxes) {
  for (let i = 0; i < boxes.length; i++) {
    const a = boxes[i];
    for (let j = i + 1; j < boxes.length; j++) {
      const b = boxes[j];
      if (a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3]) {
        throw new Error(`GPU edge feed: overlapping boxes [${a}] and [${b}] after merge`);
      }
    }
  }
}

/** Structured geometric multigrid level dimensions for a cols x rows box, `least` of them however small it is. */
export function structuredLevels(cols, rows, least = 1) {
  let w = cols, h = rows, total = 0;
  const levels = [];
  do {
    levels.push({ offset: total, n: w * h, w, h });
    total += w * h;
    if (w * h <= 16 && levels.length >= least) break;
    w = (w + 1) >> 1;
    h = (h + 1) >> 1;
  } while (levels.length < 15);
  if (levels.at(-1).n > 16) return null;
  return { levels, total };
}

function makeBindGroup(device, pipeline, entries) {
  return device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: entries.map(([binding, buffer]) => ({ binding, resource: { buffer } })),
  });
}

const UNIFORM_BYTES = 96;
function writeSolveUniform(device, buffer, params) {
  const buf = new ArrayBuffer(UNIFORM_BYTES);
  const u32 = new Uint32Array(buf);
  const f32 = new Float32Array(buf);
  u32[0] = params.w;
  u32[1] = params.h;
  u32[2] = params.x0;
  u32[3] = params.y0;
  u32[4] = params.cols;
  u32[5] = params.rows;
  u32[6] = params.fine;
  u32[7] = params.holeSpan;
  u32[8] = params.reach;
  u32[9] = params.dmax;
  u32[10] = params.radius;
  u32[11] = params.samplesPerSide;
  f32[12] = params.mm;
  f32[13] = params.edgeMm;
  f32[14] = params.edgeEvap;
  u32[15] = 0; // pad: always 0 at runtime for Metal-safe double-single rounding
  u32[16] = params.hasResist ? 1 : 0;
  u32[17] = params.numComps ?? 0;
  u32[18] = params.stamp;
  u32[19] = params.useSat ? 1 : 0;
  f32[20] = params.stop;
  device.queue.writeBuffer(buffer, 0, buf);
}

/** Release GPU buffers held by an evicted or destroyed geometry cache entry. */
export function destroyCachedGeometry(entry) {
  if (!entry) return;
  entry.cells?.destroy?.();
  entry.geo?.destroy?.();
}

export class GpuEdgeGeometry {
  static precompile(device) {
    const hit = pipeCache(device, true);
    return hit.ready ?? Promise.resolve(hit);
  }

  constructor(device) {
    this.device = device;
    const hit = pipeCache(device, false);
    this.disc = hit.disc;
    this.solve = hit.solve;
    this.press = hit.press;
    this._ready = hit.ready;
    this.sheetBufs = {};
    this.boxBufs = {};
    this.slots = [];
    this.statusFree = [];
    this.retired = [];
    this.batches = 0;
    this.stamp = 0;
    this.hard = Promise.resolve();
    this.took = []; // the last solves, newest first: { box, cells, iterations, rounds }
  }

  limitStorage() {
    const L = this.device.limits;
    return Math.min(L?.maxStorageBufferBindingSize ?? 1 << 27, L?.maxBufferSize ?? 1 << 28);
  }

  maxWorkgroups() {
    return this.device.limits?.maxComputeWorkgroupsPerDimension ?? 65535;
  }

  grow(store, key, bytes, usage) {
    const need = Math.max(16, Math.ceil(bytes / 4) * 4);
    const limit = (usage & GPUBufferUsage.STORAGE) ? this.limitStorage() : (this.device.limits?.maxBufferSize ?? 1 << 28);
    if (need > limit) throw new RangeError(`GpuEdgeGeometry ${key}: ${need} bytes exceeds device limit ${limit}`);
    const prev = store[key];
    if (prev && prev.size >= need) return prev;
    if (prev) { if (this.batches) this.retired.push(prev); else prev.destroy(); }
    const alloc = Math.min(limit, Math.max(need, Math.ceil(need * 1.25 / 4) * 4));
    return store[key] = this.device.createBuffer({ size: alloc, usage });
  }

  /**
   * Discover merged wet boxes, feeding boxes, footprint hashes, and update EFB watch baseline
   * entirely on the GPU. Reads only the O(EF_BMAX) box header/descriptors (no per-cell readback).
   */
  async discoverBoxes(sheet, margin, holeSpan) {
    if (this._ready) { await this._ready; this._ready = null; }
    const d = this.device, { w, h, n } = sheet, B = sheet.b;
    const tw32 = Math.ceil(w / 32), th32 = Math.ceil(h / 32), nt32 = tw32 * th32;
    const S = this.sheetBufs;
    const boxU = this.grow(S, 'boxU', 48, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
    const tileSum = this.grow(S, 'tileSum', nt32 * 8 * 4, GPUBufferUsage.STORAGE);
    const boxData = this.grow(S, 'boxData', efBoxDataWords(nt32) * 4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC);
    const readWords = EF_BOX_HEADER_WORDS + EF_BMAX * EF_BOX_FEED_WORDS;
    const readBytes = readWords * 4;
    const boxRead = this.grow(S, 'boxRead', readBytes, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST);

    d.queue.writeBuffer(boxU, 0, Uint32Array.of(
      w, h, n, tw32, th32, nt32, margin, holeSpan, sheet.resistMask ? 1 : 0, 0, 0, 0,
    ));

    const enc = d.createCommandEncoder();
    if (B.CTR && enc.clearBuffer) enc.clearBuffer(B.CTR, EF_FOOT_DIRTY_OFFSET, 4);
    const pass = enc.beginComputePass();
    // Refresh EFP on the GPU for ef_box_filter and per-box contact/prep kernels (never read back to host).
    pass.setPipeline(sheet.p.ef_pack);
    pass.setBindGroup(0, sheet.bg.ef_pack);
    pass.dispatchWorkgroups(Math.ceil(n / 2048));

    pass.setPipeline(this.disc.ef_box_clear);
    pass.setBindGroup(0, makeBindGroup(d, this.disc.ef_box_clear, [[6, boxData]]));
    pass.dispatchWorkgroups(1);

    pass.setPipeline(this.disc.ef_tile_scan);
    pass.setBindGroup(0, makeBindGroup(d, this.disc.ef_tile_scan, [
      [0, boxU], [1, B.M], [2, B.EVER], [3, B.S], [4, B.PAPER], [5, tileSum], [6, boxData],
    ]));
    pass.dispatchWorkgroups(tw32, th32);

    pass.setPipeline(this.disc.ef_box_merge);
    pass.setBindGroup(0, makeBindGroup(d, this.disc.ef_box_merge, [[0, boxU], [5, tileSum], [6, boxData]]));
    pass.dispatchWorkgroups(1);

    pass.setPipeline(this.disc.ef_box_filter);
    pass.setBindGroup(0, makeBindGroup(d, this.disc.ef_box_filter, [[0, boxU], [6, boxData], [7, B.EFP], [8, B.RESIST]]));
    pass.dispatchWorkgroups(BOX_FILTER_STRIPES, EF_BMAX);

    pass.setPipeline(this.disc.ef_box_finalize);
    pass.setBindGroup(0, makeBindGroup(d, this.disc.ef_box_finalize, [[6, boxData], [9, B.EFB]]));
    pass.dispatchWorkgroups(1);
    pass.end();

    enc.copyBufferToBuffer(boxData, 0, boxRead, 0, EF_BOX_HEADER_WORDS * 4);
    enc.copyBufferToBuffer(boxData, EF_BOX_FEED_OFFSET * 4, boxRead, EF_BOX_HEADER_WORDS * 4, EF_BMAX * EF_BOX_FEED_WORDS * 4);
    d.queue.submit([enc.finish()]);

    await boxRead.mapAsync(GPUMapMode.READ, 0, readBytes);
    let words;
    try { words = new Uint32Array(boxRead.getMappedRange(0, readBytes).slice(0)); }
    finally { boxRead.unmap(); }

    const totalBoxes = words[0], feedingCount = words[1], overflow = words[2];
    if (overflow) {
      throw new Error(`GPU edge feed: ${totalBoxes > EF_BMAX ? totalBoxes : `more than ${EF_PRE_BMAX}`} wet boxes, more than ${EF_BMAX}`);
    }
    const feeding = [];
    for (let b = 0; b < feedingCount; b++) {
      const o = EF_BOX_HEADER_WORDS + b * EF_BOX_FEED_WORDS;
      feeding.push({
        box: [words[o], words[o + 1], words[o + 2], words[o + 3]],
        footHash: `${words[o + 5]}:${words[o + 6]}`,
        boxHash: `${words[o + 7]}:${words[o + 8]}`,
      });
    }
    assertDisjointBoxes(feeding.map(f => f.box));
    return { totalBoxes, feeding };
  }

  /**
   * A batch is one submission: any number of boxes solved one after another on the same scratch buffers, and one read of
   * their answers at the end. Each round trip costs as much as solving a small box, so there is one a refresh.
   */
  openBatch() {
    if (!this.batches) for (const old of this.retired.splice(0)) old.destroy();
    this.batches++;
    const batch = { enc: this.device.createCommandEncoder(), jobs: 0, cells: 0, read: this.statusFree.pop() ?? this.device.createBuffer({
      size: BATCH_MOST * STATUS_BYTES, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }) };
    batch.done = new Promise((resolve, reject) => { batch.resolve = resolve; batch.reject = reject; });
    batch.done.catch(() => {});
    return batch;
  }

  /** Send what a batch holds so far, so the GPU works on it while the rest is encoded. */
  sendAhead(batch) {
    this.device.queue.submit([batch.enc.finish()]);
    batch.enc = this.device.createCommandEncoder();
  }

  async submitBatch(batch) {
    const bytes = batch.jobs * STATUS_BYTES;
    try {
      this.device.queue.submit([batch.enc.finish()]);
      await batch.read.mapAsync(GPUMapMode.READ, 0, bytes);
      const words = batch.read.getMappedRange(0, bytes).slice(0);
      batch.read.unmap(); this.statusFree.push(batch.read);
      batch.resolve(words);
    } catch (error) { batch.reject(error); }
    finally { this.batches--; }
  }

  /**
   * Solve one feeding box's contact distance, edge weights and drying pressure entirely on the GPU.
   * Returns null if the box has no pinned edge or no positive evaporation, or a GPU-resident cache entry.
   * In a batch the caller submits; alone it is a batch of one. A box the usual number of passes does not settle (a long
   * serpentine, hundreds of puddles) says so in its status and is solved again by itself with more.
   */
  async solveBox(sheet, box, mm, { yieldControl = null, batch = null } = {}) {
    if (this._ready) { await this._ready; this._ready = null; }
    if (yieldControl) await yieldControl();
    const own = batch ?? this.openBatch();
    let job;
    try { job = this.encodeBox(own, sheet, box, mm); }
    catch (error) { if (!batch) this.batches--; throw error; }
    if (!batch) this.submitBatch(own);
    let status = job.status(await own.done);
    if (status.empty) return null;
    const stop = sheet.o.edgeResidual ?? STOP_RESIDUAL;
    if (status.unsettled || status.relativeResidual > stop && status.scale > 0) {
      const turn = this.hard.then(() => this.solveHard(sheet, box, mm, yieldControl, job, status));
      this.hard = turn.catch(() => {});
      ({ job, status } = await turn);
    }
    if (!Number.isFinite(status.relativeResidual) || !(status.relativeResidual <= 2 * stop)) {
      throw new Error(`drying pressure did not converge: ${status.relativeResidual}`);
    }
    this.took.unshift({ box, cells: (box[2] - box[0] + 1) * (box[3] - box[1] + 1), iterations: Math.round(status.iterations), rounds: status.rounds }); this.took.length = Math.min(8, this.took.length);
    // The compact GPU-resident cache entry, at its exact size now that the count is known.
    const d = this.device, count = status.active, usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST;
    const cells = d.createBuffer({ size: Math.max(16, count * 4), usage }), geo = d.createBuffer({ size: Math.max(16, count * 16), usage });
    const enc = d.createCommandEncoder();
    enc.copyBufferToBuffer(job.cells, job.at * 4, cells, 0, count * 4);
    enc.copyBufferToBuffer(job.geo, job.at * 16, geo, 0, count * 16);
    d.queue.submit([enc.finish()]);
    return {
      box, count, bytes: count * 20, cells, geo,
      solve: {
        components: status.components, iterations: Math.round(status.iterations), relativeResidual: status.relativeResidual,
        backend: 'gpu', fallback: false, passes: job.passes, structured: true,
      },
    };
  }

  /**
   * A box the usual passes left unsettled: more of them, then longer and longer pressure rounds, reading after each. The
   * box encoded last still has its working state, and carries on from there.
   */
  async solveHard(sheet, box, mm, yieldControl, job, status) {
    if (status.unsettled || this.lastJob !== job) {
      let comps = COMPS;
      for (const more of [1, 8, 64, 512]) {
        if (yieldControl) await yieldControl();
        comps = Math.max(comps, status.components);
        const batch = this.openBatch();
        job = this.encodeBox(batch, sheet, box, mm, { more: status.unsettled ? more : 1, comps });
        this.submitBatch(batch);
        status = job.status(await batch.done);
        if (!status.unsettled) break;
      }
      if (status.unsettled) throw new Error('GPU edge geometry: distance or component labelling did not converge');
    }
    for (const inner of HARD_ROUNDS) {
      if (!(status.relativeResidual > (sheet.o.edgeResidual ?? STOP_RESIDUAL) && status.scale > 0)) break;
      if (yieldControl) await yieldControl();
      const batch = this.openBatch();
      job.encodeRounds(batch, [inner]);
      this.submitBatch(batch);
      status = job.status(await batch.done);
    }
    return { job, status };
  }

  /** Encode one box's whole solve into a batch: distance, dry share, sinks, components, pressure, and the compact result. */
  encodeBox(batch, sheet, box, mm, { more = 1, comps = COMPS } = {}) {
    const d = this.device, o = sheet.o, B = sheet.b, { w, h } = sheet;
    const [x0, y0, x1, y1] = box;
    const cols = x1 - x0 + 1, rows = y1 - y0 + 1, fine = cols * rows;
    const edgeMm = o.edgeMm ?? 1, edgeEvap = o.edgeEvap ?? 0, holeSpan = Math.max(0, o.holeSpan ?? 0);
    const reach = Math.max(1, Math.round((o.reachMm ?? 1.5) / mm));
    const dmax = 3 * Math.min(32000, Math.max(1, Math.ceil(Math.hypot(w, h))));
    const width = 2 * cols + 1, height = 2 * rows + 1, samples = width * height;
    const radius = Math.ceil(2 * (edgeMm / mm + 1.5 * Math.SQRT2)) + 1;
    const samplesPerSide = Math.min(64, Math.max(2, Math.ceil(mm / (0.005 * edgeMm))));
    const useSat = reach > 24;
    const maxWg = this.maxWorkgroups();

    const H = structuredLevels(cols, rows, 2);
    if (!H) throw new Error(`GPU drying pressure: box ${cols}x${rows} exceeds structured multigrid hierarchy depth`);
    const groups = Math.ceil(fine / GROUP);
    if (groups > maxWg) throw new Error(`GPU drying pressure: ${groups} workgroups exceeds device limit ${maxWg}`);

    // Several boxes share the scratch buffers within a submission; what differs by box and is written by the CPU does not.
    const S = this.boxBufs, slot = this.slots[batch.jobs] ??= { bufs: {}, levels: [] };
    const stg = GPUBufferUsage.STORAGE;
    const solveU = this.grow(slot.bufs, 'solveU', UNIFORM_BYTES, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
    const sides = this.grow(S, 'sides', fine * 4, stg);
    const field = this.grow(S, 'field', samples * 4, stg);
    const vertical = this.grow(S, 'vertical', samples * 4, stg);
    const flux = this.grow(S, 'flux', fine * 4, stg);
    const sat = this.grow(S, 'sat', useSat ? fine * 4 : 16, stg);
    const lev = this.grow(S, 'lev', 2 * fine * 4, stg);
    const geo = this.grow(S, 'geo', 2 * fine * 4, stg);
    const exBuf = this.grow(S, 'exBuf', fine * 4, stg);
    const comp = this.grow(S, 'comp', fine * 4, stg);
    const compId = this.grow(S, 'compId', fine * 4, stg);
    const state = this.grow(S, 'state', 64, stg | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST);
    const compStats = this.grow(S, 'compStats', comps * 64, stg | GPUBufferUsage.COPY_DST);
    const compMean = this.grow(S, 'compMean', comps * 16, stg);
    const mask = this.grow(S, 'mask', fine * 4, stg);
    const rhsDs = this.grow(S, 'rhsDs', fine * 8, stg);
    const solDs = this.grow(S, 'solDs', fine * 8, stg);
    const resDs = this.grow(S, 'resDs', fine * 8, stg);
    const tileX = Math.ceil(cols / 16), tileY = Math.ceil(rows / 16), upper = H.total - fine;
    const cell = this.grow(S, 'cell', H.total * 4, stg);
    // Levels of SMALL cells or fewer are one workgroup's work.
    const last = H.levels.length - 1, start = Math.max(1, H.levels.findIndex(L => L.n <= SMALL));
    const face = this.grow(S, 'face', upper * 16, stg);
    const full = this.grow(S, 'full', (H.total - H.levels[start].offset) * 100, stg);
    const r = this.grow(S, 'r', fine * 8, stg);
    const b = this.grow(S, 'b', upper * 4, stg);
    const x = this.grow(S, 'x', H.total * 4, stg);
    const y = this.grow(S, 'y', H.total * 4, stg);
    const p = this.grow(S, 'p', fine * 8, stg);
    const ap = this.grow(S, 'ap', fine * 4, stg);
    const out = this.grow(S, 'out', fine * 4, stg);
    const part = this.grow(S, 'part', tileX * tileY * 16, stg);
    const scalar = this.grow(S, 'scalar', 32, stg | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST);
    const inverse = this.grow(S, 'inverse', 1024, stg);
    // The compact result, one box after another (storage offsets come in steps of 256 bytes, so 64 cells).
    const at = Math.ceil(batch.cells / 64) * 64;
    batch.cells = at + fine;
    const cells = this.grow(S, 'outCells', batch.cells * 4, stg | GPUBufferUsage.COPY_SRC);
    const geoOut = this.grow(S, 'outGeo', batch.cells * 16, stg | GPUBufferUsage.COPY_SRC);

    writeSolveUniform(d, solveU, {
      w, h, x0, y0, cols, rows, fine, holeSpan, reach, dmax, radius, samplesPerSide,
      mm, edgeMm, edgeEvap, hasResist: !!sheet.resistMask, numComps: comps, useSat, stamp: ++this.stamp, stop: o.edgeResidual ?? STOP_RESIDUAL,
    });

    const kernel = (pass, name, entries, pipe = this.solve[name]) => { pass.setPipeline(pipe); pass.setBindGroup(0, makeBindGroup(d, pipe, entries)); };
    const all = (pass, name, entries, count, size = GROUP) => { kernel(pass, name, entries); dispatch1D(pass, count, size, maxWg); };
    const tiles = (pass, name, entries) => { kernel(pass, name, entries); pass.dispatchWorkgroups(tileX, tileY); };
    const one = (pass, name, entries) => { kernel(pass, name, entries); pass.dispatchWorkgroups(1); };
    const bgStepGate = makeBindGroup(d, this.solve.ef_step_gate, [[10, state]]);
    // Tile passes until nothing changes: a pass carries a value 16 cells or more, and once settled the rest do nothing.
    const relax = (pass, name, entries) => {
      const half = [0, 1].map(k => { const pipe = this.solve[`${name}#${k}`]; return [pipe, makeBindGroup(d, pipe, entries)]; });
      const pairs = more * (2 + Math.ceil(Math.max(cols, rows) / 64));
      for (let k = 0; k < 2 * pairs; k++) {
        pass.setPipeline(half[k & 1][0]); pass.setBindGroup(0, half[k & 1][1]); pass.dispatchWorkgroups(tileX, tileY);
        pass.setPipeline(this.solve.ef_step_gate); pass.setBindGroup(0, bgStepGate); pass.dispatchWorkgroups(1);
      }
      // Notes a run that had not settled, and arms the next.
      one(pass, 'ef_restart_gate', [[10, state]]);
    };

    const enc = batch.enc;
    enc.clearBuffer(compStats, 0, comps * 64);
    enc.clearBuffer(scalar, 0, 32);
    const corners = this.grow(S, 'corners', CORNER_ENTRIES * 20, stg | GPUBufferUsage.COPY_DST), rule = `${mm}:${edgeMm}`;
    if (this.cornerRule !== rule) { enc.clearBuffer(corners); this.cornerRule = rule; }
    const pass = enc.beginComputePass();
    one(pass, 'ef_state_reset', [[10, state]]);

    // ---- Contact distance and cell-averaged flux (all box sizes, any radius) ----
    all(pass, 'ef_contact_faces', [[0, solveU], [1, B.EFP], [3, sides]], fine, CONTACT_GROUP);
    all(pass, 'ef_contact_seeds', [[0, solveU], [3, sides], [4, field]], samples, CONTACT_GROUP);
    if (radius <= 64) all(pass, 'ef_contact_vert', [[0, solveU], [4, field], [5, vertical]], samples, CONTACT_GROUP);
    else all(pass, 'ef_contact_vert_sweep', [[0, solveU], [4, field], [5, vertical]], width, CONTACT_GROUP);
    all(pass, 'ef_contact_horiz', [[0, solveU], [4, field], [5, vertical]], samples, CONTACT_GROUP);
    all(pass, 'ef_contact_flux', [[0, solveU], [1, B.EFP], [4, field], [6, flux], [27, corners]], fine, CONTACT_GROUP);
    if (useSat) {
      all(pass, 'ef_sat_rows', [[0, solveU], [1, B.EFP], [7, sat]], rows, CONTACT_GROUP);
      all(pass, 'ef_sat_cols', [[0, solveU], [7, sat]], cols, CONTACT_GROUP);
    }
    all(pass, 'ef_prep_seeds', [[0, solveU], [1, B.EFP], [2, B.RESIST], [7, sat], [8, lev], [9, geo], [10, state]], fine);

    // ---- Distance from the pinned edge, and the dry share carried in along it ----
    relax(pass, 'ef_chamfer_tile', [[0, solveU], [8, lev], [10, state]]);
    relax(pass, 'ef_geo_tile', [[0, solveU], [8, lev], [9, geo], [10, state]]);

    // ---- Sinks and 4-connected components ----
    all(pass, 'ef_build_ex', [[0, solveU], [8, lev], [9, geo], [6, flux], [11, exBuf], [12, comp], [10, state]], fine);
    for (let r = 0; r < 8 * more; r++) {
      all(pass, 'ef_cc_hook', [[0, solveU], [8, lev], [12, comp], [10, state]], fine);
      all(pass, 'ef_cc_jump', [[0, solveU], [8, lev], [12, comp], [10, state]], fine);
      pass.setPipeline(this.solve.ef_step_gate); pass.setBindGroup(0, bgStepGate); pass.dispatchWorkgroups(1);
    }
    one(pass, 'ef_restart_gate', [[10, state]]);
    all(pass, 'ef_cc_number', [[0, solveU], [8, lev], [12, comp], [13, compId], [10, state]], fine);
    all(pass, 'ef_cc_assign', [[0, solveU], [8, lev], [12, comp], [13, compId]], fine);

    // ---- Component means and gauges, right side, multigrid hierarchy ----
    // The number of puddles is not known here: every pass over them covers `comps`, and the empty ones add nothing.
    all(pass, 'ef_comp_accum', [[0, solveU], [8, lev], [13, compId], [11, exBuf], [14, compStats], [10, state]], fine);
    all(pass, 'ef_comp_centroid', [[0, solveU], [14, compStats], [15, compMean], [10, state]], comps);
    all(pass, 'ef_gauge_dist', [[0, solveU], [8, lev], [13, compId], [15, compMean], [14, compStats]], fine);
    all(pass, 'ef_gauge_pick', [[0, solveU], [8, lev], [13, compId], [15, compMean], [14, compStats]], fine);
    tiles(pass, 'ef_init_rhs_mask', [
      [0, solveU], [8, lev], [13, compId], [14, compStats], [15, compMean], [11, exBuf], [16, mask], [17, rhsDs], [18, solDs], [10, state],
    ]);

    const levelBindings = H.levels.map((L, l) => {
      const uniform = slot.levels[l] ??= d.createBuffer({ size: 304, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      const C = H.levels[l + 1] ?? L, words = new Uint32Array(76);
      words.set([L.offset, L.n, L.w, L.h, C.offset, C.w, C.h, tileX * tileY, fine, start, last]);
      H.levels.forEach((lv, k) => words.set([lv.offset, lv.n, lv.w, lv.h], 12 + 4 * k));
      d.queue.writeBuffer(uniform, 0, words);
      return new Map([[0, uniform], [1, cell], [2, face], [3, full], [4, r], [5, b], [6, x], [7, y], [8, p], [9, ap], [10, out], [11, part], [12, scalar], [13, inverse], [14, mask]]);
    });
    const made = new Map();
    const run = (pass, name, l, gx, gy = 1, half = '') => {
      const pipe = this.press[name + half], id = `${name}${half}/${l}`;
      if (!made.has(id)) made.set(id, makeBindGroup(d, pipe, PRESSURE[name].map(k => [k, levelBindings[l].get(k)])));
      pass.setPipeline(pipe); pass.setBindGroup(0, made.get(id)); pass.dispatchWorkgroups(gx, gy);
    };
    const across = (l, side) => Math.ceil(H.levels[l][side] / 16), wide = l => Math.ceil(H.levels[l].n / GROUP);
    run(pass, 'cells', 0, groups);
    run(pass, 'tiles', 0, tileX, tileY);
    for (let l = 0; l < last; l++) run(pass, 'joins', l, wide(l + 1));
    for (let l = 0; l < last; l++) run(pass, 'leans', l, wide(l));
    for (let l = 0; l < last; l++) { if (l + 1 < start) run(pass, 'halve', l, wide(l + 1)); else run(pass, 'galerkin', l, Math.ceil(H.levels[l + 1].n / 8)); }
    run(pass, 'invert', last, 1);
    pass.end();
    this.sendAhead(batch);

    // ---- Double-single defect correction around the multigrid solver, then the compact result ----
    const encodeDefect = pass => {
      all(pass, 'ef_defect_clear', [[0, solveU], [14, compStats], [10, state]], comps);
      tiles(pass, 'ef_defect', [[0, solveU], [16, mask], [13, compId], [17, rhsDs], [18, solDs], [19, resDs], [14, compStats], [10, state]]);
      one(pass, 'ef_defect_finish', [[0, solveU], [14, compStats], [10, state], [22, scalar]]);
    };
    // One round: conjugate gradients on the scaled residual. r, p and their halves: a step reads one half and writes the other.
    const encodePcgPass = (pass, innerIters) => {
      const half = v => `#${v & 1}`;
      const cycle = at => {
        for (let l = 1; l < start; l++) run(pass, 'down1', l, across(l, 'w'), across(l, 'h'));
        run(pass, 'small', start, 1);
        for (let l = start - 1; l > 0; l--) run(pass, 'up1', l, across(l, 'w'), across(l, 'h'));
        run(pass, 'up0', 0, tileX, tileY, half(at)); run(pass, 'turn', 0, 1);
      };
      encodeDefect(pass);
      all(pass, 'ef_prep_b', [[0, solveU], [16, mask], [19, resDs], [20, r], [21, out], [22, scalar], [10, state]], fine);
      run(pass, 'down0', 0, tileX, tileY, '#0'); run(pass, 'measure', 0, 1); cycle(1);
      for (let it = 0; it < innerIters; it++) {
        run(pass, 'along', 0, tileX, tileY, half(it)); run(pass, 'stride', 0, 1);
        run(pass, 'down0', 0, tileX, tileY, half(it + 1)); run(pass, 'measure', 0, 1);
        if (it + 1 < innerIters) cycle(it);
      }
      all(pass, 'ef_update_sol', [[0, solveU], [16, mask], [21, out], [18, solDs], [22, scalar]], fine);
    };
    const job = {
      cells, geo: geoOut, at, passes: 0,
      encodeRounds: (batch, rounds) => {
        const slot = batch.jobs++;
        rounds.forEach((inner, k) => {
          if (k) this.sendAhead(batch);
          const pass = batch.enc.beginComputePass(); encodePcgPass(pass, inner); pass.end(); job.passes++;
        });
        const enc = batch.enc;
        enc.clearBuffer(state, 40, 4);
        const pass = enc.beginComputePass();
        encodeDefect(pass);
        const compact = this.solve.ef_extract_box;
        pass.setPipeline(compact);
        pass.setBindGroup(0, d.createBindGroup({ layout: compact.getBindGroupLayout(0), entries: [
          ...[[0, solveU], [8, lev], [11, exBuf], [18, solDs], [10, state]].map(([binding, buffer]) => ({ binding, resource: { buffer } })),
          { binding: 23, resource: { buffer: cells, offset: at * 4, size: fine * 4 } },
          { binding: 24, resource: { buffer: geoOut, offset: at * 16, size: fine * 16 } },
        ] }));
        dispatch1D(pass, fine, GROUP, maxWg);
        pass.end();
        enc.copyBufferToBuffer(state, 0, batch.read, slot * STATUS_BYTES, 64);
        enc.copyBufferToBuffer(scalar, 0, batch.read, slot * STATUS_BYTES + 64, 32);
        job.status = words => {
          const u32 = new Uint32Array(words, slot * STATUS_BYTES, STATUS_BYTES / 4), f32 = new Float32Array(words, slot * STATUS_BYTES, STATUS_BYTES / 4);
          return {
            // no pinned seeds, no wet cell they reach, or nothing evaporating
            empty: !u32[0] || !u32[11] && (!u32[2] || !u32[7] || !u32[6]),
            unsettled: u32[11] !== 0 || u32[6] > comps,
            rounds: u32[12], active: u32[2], components: u32[6], scale: f32[4], relativeResidual: f32[5], iterations: f32[16 + 5],
          };
        };
      },
    };
    job.encodeRounds(batch, this.rounds(box, fine, o.edgeResidual ?? STOP_RESIDUAL));
    this.lastJob = job;
    return job;
  }

  /**
   * Iterations to encode for each round. A round, of 5 to 10 iterations on a plain wash and 50 on one in twenty pieces, takes
   * the box's residual down by 1e-4. One does for a plain wash; the residual is asked of every puddle by itself, so a wash
   * with small ones round it takes a second, and so does a finer residual. A wash is solved again and again as it dries and
   * takes much the same each time, so a box gets the rounds the last one like it took, and a third over in each. What is
   * encoded past need still costs its launches, and a box that runs short costs a round trip for every round more.
   */
  rounds([x0, y0, x1, y1], fine, stop = STOP_RESIDUAL) {
    const like = this.took.find(({ box: q, cells }) => cells < 2 * fine && fine < 2 * cells && q[0] <= x1 && x0 <= q[2] && q[1] <= y1 && y0 <= q[3]);
    if (!like) return Array(stop < 1e-4 ? 2 : 1).fill(ROUNDS.find(([cells]) => fine < cells)[1]);
    const count = Math.max(1, Math.min(4, like.rounds)); return Array(count).fill(Math.min(160, Math.max(6, Math.ceil(1.3 * like.iterations / count) + 1)));
  }

  /**
   * Refresh the sheet's EFG, EFL, and EFB directly on the GPU.
   * Zero per-cell EFP/flux/pressure readbacks; zero EFL/EFG CPU uploads; zero CPU fallback.
   */
  async refresh(sheet) {
    const yieldControl = sheet.yieldControl;
    if (yieldControl) await yieldControl();
    const ef = sheet.ef, o = sheet.o, d = this.device;
    const mm = o.mmPerCell > 0 ? o.mmPerCell : sheet.mmPerCell;
    const margin = Math.max(2, sheet.poreTime.iters);
    const holeSpan = Math.max(0, o.holeSpan ?? 0);
    const profile = d.dispatchProfile ? (ef.refreshProfile ??= { calls: 0, readMs: 0, geometryMs: 0, solves: 0, pressureMs: 0, pressure: {} }) : null;
    if (profile) profile.calls++;

    const discStart = profile ? performance.now() : 0;
    const { feeding } = await this.discoverBoxes(sheet, margin, holeSpan);
    if (profile) profile.readMs += performance.now() - discStart;

    const opts = `${mm}:${o.edgeMm ?? 1}:${o.edgeEvap}:${o.reachMm ?? 1.5}:${holeSpan}:${o.edgeResidual ?? ''}`;
    const keyParts = feeding.map(f => holeSpan > 0 ? `${f.box.join(',')}:${f.boxHash}` : f.footHash);
    const key = `${opts}|${feeding.length}|${keyParts.join(';')}`;
    ef.stale = false;
    if (key === ef.key) return false;

    const kept = ef.boxGeo ?? new Map();
    const seen = new Map();
    const history = ef.geometryHistory ??= new Map();
    const activeBoxes = [];
    let totalCount = 0;

    // Solve every box not met before in one submission, then take them all in order.
    const started = profile ? performance.now() : 0, solves = new Map(), known = new Map();
    const fresh = [];
    let batch = null, running = [];
    const collect = async () => {
      if (batch) this.submitBatch(batch);
      batch = null;
      const settled = await Promise.allSettled(running.map(([, solve]) => solve)), failed = settled.find(r => r.status === 'rejected');
      settled.forEach((r, k) => { if (r.status === 'fulfilled') solves.set(running[k][0], r.value); });
      running = [];
      if (failed) { for (const geo of solves.values()) destroyCachedGeometry(geo); throw failed.reason; }
    };
    for (const item of feeding) {
      if (yieldControl) await yieldControl();
      const bkey = item.key = `${opts}|${item.box.join(',')}|${item.boxHash}`;
      if (kept.get(bkey) !== undefined) { known.set(bkey, kept.get(bkey)); continue; }
      if (history.has(bkey)) {
        known.set(bkey, history.get(bkey).geo);
        if (profile) profile.historyHits = (profile.historyHits ?? 0) + 1;
        continue;
      }
      fresh.push(item);
    }
    // Large ones last: they are the ones that may need a second look, and the last can carry on where it stopped.
    const area = ({ box }) => (box[2] - box[0] + 1) * (box[3] - box[1] + 1);
    for (const item of fresh.sort((a, b) => area(a) - area(b))) {
      // (a browser may stop here for the pointer: what is encoded by then is finished and let go)
      if (yieldControl) try { await yieldControl(); } catch (stop) {
        if (running.length) await collect().catch(() => {});
        for (const geo of solves.values()) destroyCachedGeometry(geo);
        throw stop;
      }
      batch ??= this.openBatch();
      running.push([item.key, this.solveBox(sheet, item.box, mm, { batch })]);
      if (batch.jobs >= BATCH_MOST) await collect(); // the next batch writes its results where this one's are
    }
    if (running.length) await collect();
    if (profile && solves.size) {
      const ms = performance.now() - started;
      profile.geometryMs += ms;
      profile.solves += solves.size;
      profile.pressureMs += ms;
      const counts = profile.pressure.gpu ??= { calls: 0, ms: 0, cells: 0 };
      counts.calls += solves.size; counts.ms += ms;
      for (const geo of solves.values()) counts.cells += geo?.count ?? 0;
    }

    for (const item of feeding) {
      const bkey = item.key;
      const geo = known.has(bkey) ? known.get(bkey) : solves.get(bkey);
      if (!known.has(bkey)) {
        sheet.gpuDistanceBoxes = (sheet.gpuDistanceBoxes ?? 0) + 1;
        if (geo?.solve) ef.pressureSolve = geo.solve;
      }
      seen.set(bkey, geo);
      const entryBytes = geo ? geo.bytes : 0;
      if (history.has(bkey)) history.delete(bkey);
      else ef.geometryHistoryBytes = (ef.geometryHistoryBytes ?? 0) + entryBytes;
      history.set(bkey, { geo, bytes: entryBytes });
      while (history.size > MAX_HISTORY_ENTRIES || (ef.geometryHistoryBytes ?? 0) > MAX_HISTORY_BYTES) {
        const oldest = history.keys().next().value;
        if (oldest === bkey) break;
        const evicted = history.get(oldest);
        ef.geometryHistoryBytes -= evicted.bytes;
        history.delete(oldest);
        if (!known.has(oldest) && !solves.has(oldest)) destroyCachedGeometry(evicted.geo);
      }
      if (geo) {
        activeBoxes.push({ geo, offset: totalCount, boxIndex: activeBoxes.length });
        totalCount += geo.count;
      }
    }

    // Scatter all active feeding boxes directly into EFG and EFL in one GPU submission.
    const S = this.sheetBufs;
    const scatterU = this.grow(S, 'scatterU', UNIFORM_BYTES, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
    const scatterStage = this.grow(S, 'scatterStage', Math.max(1, activeBoxes.length) * UNIFORM_BYTES, GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST);
    if (activeBoxes.length) {
      const stageWords = new Uint32Array(activeBoxes.length * UNIFORM_BYTES / 4);
      for (let idx = 0; idx < activeBoxes.length; idx++) {
        const { geo, offset, boxIndex } = activeBoxes[idx];
        const base = idx * UNIFORM_BYTES / 4;
        stageWords[base + 2] = offset;
        stageWords[base + 3] = boxIndex;
        stageWords[base + 4] = geo.count;
      }
      d.queue.writeBuffer(scatterStage, 0, stageWords);
    }

    d.queue.writeBuffer(sheet.b.EFL, 0, Uint32Array.of(totalCount));
    d.queue.writeBuffer(sheet.b.EFB, 0, Uint32Array.of(activeBoxes.length, EF_RMAX));

    const enc = d.createCommandEncoder();
    enc.clearBuffer(sheet.b.EFG);
    const maxWg = this.maxWorkgroups();
    for (let idx = 0; idx < activeBoxes.length; idx++) {
      const { geo } = activeBoxes[idx];
      enc.copyBufferToBuffer(scatterStage, idx * UNIFORM_BYTES, scatterU, 0, UNIFORM_BYTES);
      const pass = enc.beginComputePass();
      pass.setPipeline(this.solve.ef_scatter_box);
      pass.setBindGroup(0, makeBindGroup(d, this.solve.ef_scatter_box, [
        [0, scatterU], [23, geo.cells], [24, geo.geo], [25, sheet.b.EFG], [26, sheet.b.EFL],
      ]));
      dispatch1D(pass, geo.count, GROUP, maxWg);
      pass.end();
    }
    d.queue.submit([enc.finish()]);

    // Destroy any previously active boxes that were already evicted from history.
    for (const [oldKey, oldGeo] of kept.entries()) {
      if (!seen.has(oldKey) && !history.has(oldKey)) destroyCachedGeometry(oldGeo);
    }
    ef.boxGeo = seen;
    ef.count = totalCount;
    ef.boxes = activeBoxes.length;
    ef.key = key;
    return true;
  }

  destroy() {
    for (const b of Object.values(this.sheetBufs)) b?.destroy?.();
    for (const b of Object.values(this.boxBufs)) b?.destroy?.();
    for (const slot of this.slots) for (const b of [...Object.values(slot.bufs), ...slot.levels]) b?.destroy?.();
    for (const b of [...this.statusFree, ...this.retired]) b.destroy();
    this.sheetBufs = {};
    this.boxBufs = {};
    this.slots = [];
    this.statusFree = [];
    this.retired = [];
    this.cornerRule = null;
  }
}
