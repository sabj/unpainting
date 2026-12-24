// GPU-resident pinned-edge geometry and drying pressure driver.
// Eliminates every-cell EFP, contact-flux and pressure readbacks plus EFL/EFG
// uploads from stepfull.mjs efRefreshNow without altering wet/pressure physics
// or introducing any CPU fallback.
import { dispatch1D } from './dispatch-1d.mjs';
import { EF_BMAX, EF_RMAX } from './edge-feed-wgsl.mjs';
import { EF_FOOT_DIRTY_OFFSET } from './active-tile-dispatch.mjs';
import { structuredPressureWgsl } from './drying-pressure-wgsl.mjs';
import {
  efBoxDiscoveryWgsl,
  efBoxSolveWgsl,
  efBoxDataWords,
  EF_PRE_BMAX,
  EF_BOX_HEADER_WORDS,
  EF_BOX_FEED_OFFSET,
  EF_BOX_FEED_WORDS,
} from './edge-geometry-wgsl.mjs';

const GROUP = 256;
const CONTACT_GROUP = 128;
const MAX_HISTORY_ENTRIES = 128;
const MAX_HISTORY_BYTES = 64 * 1024 * 1024;
// The solve says which way paint drifts to a drying edge. To 1e-5 the GPU's water and pigment stay within 1e-4 of the CPU's
// (to 3e-5 they are 4e-4 off on a disc); 5e-7 took four rounds of 32 for what one and a half do.
const STOP_RESIDUAL = 1e-5;
const MAX_RESIDUAL = 2e-5;
const BOX_FILTER_STRIPES = 16;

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
const STRUCTURED_ENTRIES = [
  'clear', 'smooth0', 'smooth1', 'restrictResidual', 'prolong', 'coarseCycle',
  'dot', 'initial', 'direction0', 'multiply', 'alpha', 'update', 'beta', 'direction',
  'buildFine', 'buildCoarse', 'buildInverse',
];
const STRUCTURED_BINDINGS = {
  clear: [1, 7],
  smooth0: [0, 1, 2, 3, 7, 9],
  smooth1: [0, 1, 2, 3, 7, 9],
  restrictResidual: [0, 1, 2, 3, 7, 9],
  prolong: [0, 1, 7, 9],
  coarseCycle: [0, 1, 2, 3, 7, 8, 9],
  dot: [1, 2, 3, 7, 9],
  initial: [3, 7, 9],
  direction0: [1, 4, 7, 9],
  multiply: [0, 3, 4, 5, 7, 9],
  alpha: [3, 7, 9],
  update: [2, 4, 5, 6, 7, 9],
  beta: [3, 7, 9],
  direction: [1, 4, 7, 9],
  buildFine: [0, 9, 10],
  buildCoarse: [0, 9],
  buildInverse: [0, 8, 9],
};

const PIPE_CACHE = new WeakMap();

function pipeCache(device, async = false) {
  let hit = PIPE_CACHE.get(device);
  if (hit) return hit;
  const discMod = device.createShaderModule({ label: 'ef box discovery', code: efBoxDiscoveryWgsl });
  const solveMod = device.createShaderModule({ label: 'ef box solve', code: efBoxSolveWgsl });
  const pressMod = device.createShaderModule({ label: 'ef structured pressure', code: structuredPressureWgsl });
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
  for (const name of STRUCTURED_ENTRIES) jobs.push(make(press, name, `ef_${name}`, pressMod, name));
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

/** Structured geometric multigrid level dimensions for a cols x rows box. */
export function structuredLevels(cols, rows) {
  let w = cols, h = rows, total = 0;
  const levels = [];
  do {
    levels.push({ offset: total, n: w * h, w, h });
    total += w * h;
    if (w * h <= 16) break;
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

function writeSolveUniform(device, buffer, params) {
  const buf = new ArrayBuffer(80);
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
  u32[18] = 0;
  u32[19] = params.useSat ? 1 : 0;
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
    this.levelUniforms = [];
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
    prev?.destroy();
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

  async readState() {
    const d = this.device, state = this.boxBufs.state, rb = this.boxBufs.stateRead;
    const enc = d.createCommandEncoder();
    enc.copyBufferToBuffer(state, 0, rb, 0, 64);
    d.queue.submit([enc.finish()]);
    await rb.mapAsync(GPUMapMode.READ, 0, 64);
    try { return new Uint32Array(rb.getMappedRange(0, 64).slice(0)); }
    finally { rb.unmap(); }
  }

  async readDefectStatus() {
    const d = this.device, state = this.boxBufs.state, scalar = this.boxBufs.scalar;
    const rb = this.boxBufs.statusRead;
    const enc = d.createCommandEncoder();
    enc.copyBufferToBuffer(state, 0, rb, 0, 64);
    enc.copyBufferToBuffer(scalar, 0, rb, 64, 32);
    d.queue.submit([enc.finish()]);
    await rb.mapAsync(GPUMapMode.READ, 0, 96);
    try {
      const copy = rb.getMappedRange(0, 96).slice(0);
      const u32 = new Uint32Array(copy, 0, 16);
      const f32 = new Float32Array(copy, 0, 24);
      return {
        scale: f32[4],
        relativeResidual: f32[5],
        iterations: f32[16 + 5],
        running: f32[16 + 7],
        numComps: u32[6],
      };
    } finally { rb.unmap(); }
  }

  /**
   * Solve one feeding box's contact distance, edge weights and drying pressure entirely on the GPU.
   * Returns null if the box has no pinned edge or no positive evaporation, or a GPU-resident cache entry.
   */
  async solveBox(sheet, box, mm, { yieldControl = null } = {}) {
    if (this._ready) { await this._ready; this._ready = null; }
    if (yieldControl) await yieldControl();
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

    const H = structuredLevels(cols, rows);
    if (!H) throw new Error(`GPU drying pressure: box ${cols}x${rows} exceeds structured multigrid hierarchy depth`);

    const S = this.boxBufs;
    const stg = GPUBufferUsage.STORAGE;
    const solveU = this.grow(S, 'solveU', 80, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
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
    const state = this.grow(S, 'state', 64, stg | GPUBufferUsage.COPY_SRC);
    this.grow(S, 'stateRead', 64, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST);
    this.grow(S, 'statusRead', 96, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST);

    const params = {
      w, h, x0, y0, cols, rows, fine, holeSpan, reach, dmax, radius, samplesPerSide,
      mm, edgeMm, edgeEvap, hasResist: !!sheet.resistMask, numComps: 0, useSat,
    };
    writeSolveUniform(d, solveU, params);

    const tileX = Math.ceil(cols / 16), tileY = Math.ceil(rows / 16);
    const bgStateReset = makeBindGroup(d, this.solve.ef_state_reset, [[10, state]]);
    const bgStepGate = makeBindGroup(d, this.solve.ef_step_gate, [[10, state]]);
    const bgRestartGate = makeBindGroup(d, this.solve.ef_restart_gate, [[10, state]]);
    const bgChamfer0 = makeBindGroup(d, this.solve['ef_chamfer_tile#0'], [[0, solveU], [8, lev], [10, state]]);
    const bgChamfer1 = makeBindGroup(d, this.solve['ef_chamfer_tile#1'], [[0, solveU], [8, lev], [10, state]]);
    const bgGeo0 = makeBindGroup(d, this.solve['ef_geo_tile#0'], [[0, solveU], [8, lev], [9, geo], [10, state]]);
    const bgGeo1 = makeBindGroup(d, this.solve['ef_geo_tile#1'], [[0, solveU], [8, lev], [9, geo], [10, state]]);
    const bgCcHook = makeBindGroup(d, this.solve.ef_cc_hook, [[0, solveU], [8, lev], [12, comp], [10, state]]);
    const bgCcJump = makeBindGroup(d, this.solve.ef_cc_jump, [[0, solveU], [8, lev], [12, comp], [10, state]]);

    // ---- Phase A1: Contact distance, edge flux, seeds, initial chamfer batch ----
    {
      const enc = d.createCommandEncoder(), pass = enc.beginComputePass();
      pass.setPipeline(this.solve.ef_state_reset); pass.setBindGroup(0, bgStateReset); pass.dispatchWorkgroups(1);

      // Contact distance & cell-averaged flux (all box sizes, any radius)
      pass.setPipeline(this.solve.ef_contact_faces);
      pass.setBindGroup(0, makeBindGroup(d, this.solve.ef_contact_faces, [[0, solveU], [1, B.EFP], [3, sides]]));
      dispatch1D(pass, fine, CONTACT_GROUP, maxWg);

      pass.setPipeline(this.solve.ef_contact_seeds);
      pass.setBindGroup(0, makeBindGroup(d, this.solve.ef_contact_seeds, [[0, solveU], [3, sides], [4, field]]));
      dispatch1D(pass, samples, CONTACT_GROUP, maxWg);

      if (radius <= 64) {
        pass.setPipeline(this.solve.ef_contact_vert);
        pass.setBindGroup(0, makeBindGroup(d, this.solve.ef_contact_vert, [[0, solveU], [4, field], [5, vertical]]));
        dispatch1D(pass, samples, CONTACT_GROUP, maxWg);
      } else {
        pass.setPipeline(this.solve.ef_contact_vert_sweep);
        pass.setBindGroup(0, makeBindGroup(d, this.solve.ef_contact_vert_sweep, [[0, solveU], [4, field], [5, vertical]]));
        dispatch1D(pass, width, CONTACT_GROUP, maxWg);
      }

      pass.setPipeline(this.solve.ef_contact_horiz);
      pass.setBindGroup(0, makeBindGroup(d, this.solve.ef_contact_horiz, [[0, solveU], [4, field], [5, vertical]]));
      dispatch1D(pass, samples, CONTACT_GROUP, maxWg);

      pass.setPipeline(this.solve.ef_contact_flux);
      pass.setBindGroup(0, makeBindGroup(d, this.solve.ef_contact_flux, [[0, solveU], [1, B.EFP], [4, field], [6, flux]]));
      dispatch1D(pass, fine, CONTACT_GROUP, maxWg);

      if (useSat) {
        pass.setPipeline(this.solve.ef_sat_rows);
        pass.setBindGroup(0, makeBindGroup(d, this.solve.ef_sat_rows, [[0, solveU], [1, B.EFP], [7, sat]]));
        dispatch1D(pass, rows, CONTACT_GROUP, maxWg);
        pass.setPipeline(this.solve.ef_sat_cols);
        pass.setBindGroup(0, makeBindGroup(d, this.solve.ef_sat_cols, [[0, solveU], [7, sat]]));
        dispatch1D(pass, cols, CONTACT_GROUP, maxWg);
      }

      pass.setPipeline(this.solve.ef_prep_seeds);
      pass.setBindGroup(0, makeBindGroup(d, this.solve.ef_prep_seeds, [
        [0, solveU], [1, B.EFP], [2, B.RESIST], [7, sat], [8, lev], [9, geo], [10, state],
      ]));
      dispatch1D(pass, fine, GROUP, maxWg);

      const chamferPairs = Math.min(24, Math.max(2, Math.ceil(Math.max(cols, rows) / 24)));
      for (let p = 0; p < chamferPairs; p++) {
        pass.setPipeline(this.solve['ef_chamfer_tile#0']); pass.setBindGroup(0, bgChamfer0); pass.dispatchWorkgroups(tileX, tileY);
        pass.setPipeline(this.solve.ef_step_gate); pass.setBindGroup(0, bgStepGate); pass.dispatchWorkgroups(1);
        pass.setPipeline(this.solve['ef_chamfer_tile#1']); pass.setBindGroup(0, bgChamfer1); pass.dispatchWorkgroups(tileX, tileY);
        pass.setPipeline(this.solve.ef_step_gate); pass.setBindGroup(0, bgStepGate); pass.dispatchWorkgroups(1);
      }
      pass.end();
      d.queue.submit([enc.finish()]);
    }

    let st = await this.readState();
    if (!st[0]) return null; // no pinned seeds in this box
    // Finish chamfer propagation if an extreme serpentine needs more passes.
    for (let guard = 0; st[1] !== 0 && guard < 256; guard++) {
      if (yieldControl) await yieldControl();
      const enc = d.createCommandEncoder(), pass = enc.beginComputePass();
      for (let p = 0; p < 16; p++) {
        pass.setPipeline(this.solve['ef_chamfer_tile#0']); pass.setBindGroup(0, bgChamfer0); pass.dispatchWorkgroups(tileX, tileY);
        pass.setPipeline(this.solve.ef_step_gate); pass.setBindGroup(0, bgStepGate); pass.dispatchWorkgroups(1);
        pass.setPipeline(this.solve['ef_chamfer_tile#1']); pass.setBindGroup(0, bgChamfer1); pass.dispatchWorkgroups(tileX, tileY);
        pass.setPipeline(this.solve.ef_step_gate); pass.setBindGroup(0, bgStepGate); pass.dispatchWorkgroups(1);
      }
      pass.end(); d.queue.submit([enc.finish()]);
      st = await this.readState();
    }
    if (st[1] !== 0) throw new Error('GPU edge geometry: chamfer distance did not converge');

    // ---- Phase A2: Geo propagation along lev ----
    {
      const enc = d.createCommandEncoder(), pass = enc.beginComputePass();
      pass.setPipeline(this.solve.ef_restart_gate); pass.setBindGroup(0, bgRestartGate); pass.dispatchWorkgroups(1);
      const geoPairs = Math.min(24, Math.max(2, Math.ceil(Math.max(cols, rows) / 24)));
      for (let p = 0; p < geoPairs; p++) {
        pass.setPipeline(this.solve['ef_geo_tile#0']); pass.setBindGroup(0, bgGeo0); pass.dispatchWorkgroups(tileX, tileY);
        pass.setPipeline(this.solve.ef_step_gate); pass.setBindGroup(0, bgStepGate); pass.dispatchWorkgroups(1);
        pass.setPipeline(this.solve['ef_geo_tile#1']); pass.setBindGroup(0, bgGeo1); pass.dispatchWorkgroups(tileX, tileY);
        pass.setPipeline(this.solve.ef_step_gate); pass.setBindGroup(0, bgStepGate); pass.dispatchWorkgroups(1);
      }
      pass.end(); d.queue.submit([enc.finish()]);
    }
    st = await this.readState();
    for (let guard = 0; st[1] !== 0 && guard < 256; guard++) {
      if (yieldControl) await yieldControl();
      const enc = d.createCommandEncoder(), pass = enc.beginComputePass();
      for (let p = 0; p < 16; p++) {
        pass.setPipeline(this.solve['ef_geo_tile#0']); pass.setBindGroup(0, bgGeo0); pass.dispatchWorkgroups(tileX, tileY);
        pass.setPipeline(this.solve.ef_step_gate); pass.setBindGroup(0, bgStepGate); pass.dispatchWorkgroups(1);
        pass.setPipeline(this.solve['ef_geo_tile#1']); pass.setBindGroup(0, bgGeo1); pass.dispatchWorkgroups(tileX, tileY);
        pass.setPipeline(this.solve.ef_step_gate); pass.setBindGroup(0, bgStepGate); pass.dispatchWorkgroups(1);
      }
      pass.end(); d.queue.submit([enc.finish()]);
      st = await this.readState();
    }
    if (st[1] !== 0) throw new Error('GPU edge geometry: dry-share propagation did not converge');

    // ---- Phase A3: Build ex + 4-connected components ----
    {
      const enc = d.createCommandEncoder(), pass = enc.beginComputePass();
      pass.setPipeline(this.solve.ef_build_ex);
      pass.setBindGroup(0, makeBindGroup(d, this.solve.ef_build_ex, [
        [0, solveU], [8, lev], [9, geo], [6, flux], [11, exBuf], [12, comp], [10, state],
      ]));
      dispatch1D(pass, fine, GROUP, maxWg);
      pass.setPipeline(this.solve.ef_restart_gate); pass.setBindGroup(0, bgRestartGate); pass.dispatchWorkgroups(1);
      for (let r = 0; r < 10; r++) {
        pass.setPipeline(this.solve.ef_cc_hook); pass.setBindGroup(0, bgCcHook); dispatch1D(pass, fine, GROUP, maxWg);
        pass.setPipeline(this.solve.ef_cc_jump); pass.setBindGroup(0, bgCcJump); dispatch1D(pass, fine, GROUP, maxWg);
        pass.setPipeline(this.solve.ef_step_gate); pass.setBindGroup(0, bgStepGate); pass.dispatchWorkgroups(1);
      }
      pass.end(); d.queue.submit([enc.finish()]);
    }
    st = await this.readState();
    const activeCount = st[2], hasEx = st[7];
    if (!activeCount || !hasEx) return null;
    for (let guard = 0; st[1] !== 0 && guard < 64; guard++) {
      if (yieldControl) await yieldControl();
      const enc = d.createCommandEncoder(), pass = enc.beginComputePass();
      for (let r = 0; r < 8; r++) {
        pass.setPipeline(this.solve.ef_cc_hook); pass.setBindGroup(0, bgCcHook); dispatch1D(pass, fine, GROUP, maxWg);
        pass.setPipeline(this.solve.ef_cc_jump); pass.setBindGroup(0, bgCcJump); dispatch1D(pass, fine, GROUP, maxWg);
        pass.setPipeline(this.solve.ef_step_gate); pass.setBindGroup(0, bgStepGate); pass.dispatchWorkgroups(1);
      }
      pass.end(); d.queue.submit([enc.finish()]);
      st = await this.readState();
    }
    if (st[1] !== 0) throw new Error('GPU edge geometry: component labeling did not converge');

    {
      const enc = d.createCommandEncoder(), pass = enc.beginComputePass();
      pass.setPipeline(this.solve.ef_cc_number);
      pass.setBindGroup(0, makeBindGroup(d, this.solve.ef_cc_number, [[0, solveU], [8, lev], [12, comp], [13, compId], [10, state]]));
      dispatch1D(pass, fine, GROUP, maxWg);
      pass.setPipeline(this.solve.ef_cc_assign);
      pass.setBindGroup(0, makeBindGroup(d, this.solve.ef_cc_assign, [[0, solveU], [8, lev], [12, comp], [13, compId]]));
      dispatch1D(pass, fine, GROUP, maxWg);
      pass.end(); d.queue.submit([enc.finish()]);
    }
    st = await this.readState();
    const numComps = st[6];
    if (!numComps) return null;

    // ---- Phase B: Component means/gauges, RHS, MG hierarchy, double-single defect correction ----
    params.numComps = numComps;
    writeSolveUniform(d, solveU, params);

    const groups = Math.ceil(fine / GROUP);
    if (groups > maxWg) throw new Error(`GPU drying pressure: ${groups} workgroups exceeds device limit ${maxWg}`);
    const coarseN = H.levels.at(-1).n;
    const vecBytes = Math.max(4 * H.total, 4 * 2 * groups, 16);
    const fineBytes = Math.max(4 * fine, 16);
    const compStats = this.grow(S, 'compStats', numComps * 64, stg | GPUBufferUsage.COPY_DST);
    const compMean = this.grow(S, 'compMean', numComps * 16, stg);
    const mask = this.grow(S, 'mask', fineBytes, stg);
    const rhsDs = this.grow(S, 'rhsDs', fine * 8, stg);
    const solDs = this.grow(S, 'solDs', fine * 8, stg);
    const resDs = this.grow(S, 'resDs', fine * 8, stg);
    const faces = this.grow(S, 'faces', H.total * 16, stg);
    const x = this.grow(S, 'x', vecBytes, stg);
    const b = this.grow(S, 'b', vecBytes, stg);
    const tmp = this.grow(S, 'tmp', vecBytes, stg);
    const p = this.grow(S, 'p', fineBytes, stg);
    const ap = this.grow(S, 'ap', fineBytes, stg);
    const out = this.grow(S, 'out', fineBytes, stg);
    const scalar = this.grow(S, 'scalar', 32, stg | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST);
    const inverse = this.grow(S, 'inverse', Math.max(16, 8 * coarseN * coarseN), stg);

    let coarseStart = H.levels.findIndex(L => L.n <= 512);
    if (coarseStart < 0) coarseStart = H.levels.length - 1;
    const levelBindings = [];
    for (let l = 0; l < H.levels.length; l++) {
      const L = H.levels[l];
      const uniform = this.levelUniforms[l] ??= d.createBuffer({ size: 528, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      const words = new Uint32Array(132);
      words.set([L.offset, L.n, fine, groups]);
      H.levels.forEach((lv, k) => words.set([lv.offset, lv.n, H.levels.length, coarseStart], 4 + 4 * k));
      H.levels.forEach((lv, k) => words.set([lv.w, lv.h, 0, 0], 68 + 4 * k));
      words[128] = l;
      d.queue.writeBuffer(uniform, 0, words);
      const all = [faces, x, b, tmp, p, ap, out, scalar, inverse, uniform, mask];
      const map = levelBindings[l] = {};
      for (const name of STRUCTURED_ENTRIES) {
        if (name === 'buildInverse' ? l !== H.levels.length - 1
          : name === 'buildCoarse' || name === 'restrictResidual' ? l === 0
          : ['smooth0', 'smooth1', 'prolong'].includes(name) ? l >= coarseStart : l !== 0) continue;
        map[name] = makeBindGroup(d, this.press[name], STRUCTURED_BINDINGS[name].map(idx => [idx, all[idx]]));
      }
    }

    const bgDefectClear = makeBindGroup(d, this.solve.ef_defect_clear, [[0, solveU], [14, compStats], [10, state]]);
    const bgDefect = makeBindGroup(d, this.solve.ef_defect, [
      [0, solveU], [16, mask], [13, compId], [17, rhsDs], [18, solDs], [19, resDs], [14, compStats], [10, state],
    ]);
    const bgDefectFinish = makeBindGroup(d, this.solve.ef_defect_finish, [[0, solveU], [14, compStats], [10, state], [22, scalar]]);
    const bgPrepB = makeBindGroup(d, this.solve.ef_prep_b, [[0, solveU], [16, mask], [19, resDs], [20, b], [21, out], [22, scalar]]);
    const bgUpdateSol = makeBindGroup(d, this.solve.ef_update_sol, [[0, solveU], [16, mask], [21, out], [18, solDs], [22, scalar]]);

    const encodeDefect = pass => {
      pass.setPipeline(this.solve.ef_defect_clear); pass.setBindGroup(0, bgDefectClear); dispatch1D(pass, numComps, GROUP, maxWg);
      pass.setPipeline(this.solve.ef_defect); pass.setBindGroup(0, bgDefect); dispatch1D(pass, fine, GROUP, maxWg);
      pass.setPipeline(this.solve.ef_defect_finish); pass.setBindGroup(0, bgDefectFinish); pass.dispatchWorkgroups(1);
    };
    const encodePcgPass = (pass, innerIters) => {
      const run = (name, l = 0, wg = Math.ceil(H.levels[l].n / GROUP)) => {
        pass.setPipeline(this.press[name]); pass.setBindGroup(0, levelBindings[l][name]); pass.dispatchWorkgroups(wg);
      };
      const precondition = () => {
        run('clear', 0, Math.ceil(H.total / GROUP));
        for (let l = 0; l < coarseStart; l++) { run('smooth0', l); run('smooth1', l); run('restrictResidual', l + 1); }
        run('coarseCycle', 0, 1);
        for (let l = coarseStart - 1; l >= 0; l--) { run('prolong', l); run('smooth0', l); run('smooth1', l); }
      };
      encodeDefect(pass);
      pass.setPipeline(this.solve.ef_prep_b); pass.setBindGroup(0, bgPrepB); dispatch1D(pass, fine, GROUP, maxWg);
      precondition(); run('dot'); run('initial', 0, 1); run('direction0');
      for (let it = 0; it < innerIters; it++) {
        run('multiply'); run('alpha', 0, 1); run('update');
        precondition(); run('dot'); run('beta', 0, 1); run('direction');
      }
      pass.setPipeline(this.solve.ef_update_sol); pass.setBindGroup(0, bgUpdateSol); dispatch1D(pass, fine, GROUP, maxWg);
    };

    // Setup components, gauges, RHS, MG hierarchy, and run the first pass of 32 PCG iters.
    let totalPasses = 0;
    {
      const enc = d.createCommandEncoder();
      enc.clearBuffer(compStats, 0, numComps * 64);
      enc.clearBuffer(scalar, 0, 32);
      const pass = enc.beginComputePass();
      pass.setPipeline(this.solve.ef_comp_accum);
      pass.setBindGroup(0, makeBindGroup(d, this.solve.ef_comp_accum, [
        [0, solveU], [8, lev], [13, compId], [11, exBuf], [14, compStats], [10, state],
      ]));
      dispatch1D(pass, fine, GROUP, maxWg);

      pass.setPipeline(this.solve.ef_comp_centroid);
      pass.setBindGroup(0, makeBindGroup(d, this.solve.ef_comp_centroid, [[0, solveU], [14, compStats], [15, compMean], [10, state]]));
      dispatch1D(pass, numComps, GROUP, maxWg);

      const bgGaugeDist = makeBindGroup(d, this.solve.ef_gauge_dist, [[0, solveU], [8, lev], [13, compId], [15, compMean], [14, compStats]]);
      pass.setPipeline(this.solve.ef_gauge_dist); pass.setBindGroup(0, bgGaugeDist); dispatch1D(pass, fine, GROUP, maxWg);
      const bgGaugePick = makeBindGroup(d, this.solve.ef_gauge_pick, [[0, solveU], [8, lev], [13, compId], [15, compMean], [14, compStats]]);
      pass.setPipeline(this.solve.ef_gauge_pick); pass.setBindGroup(0, bgGaugePick); dispatch1D(pass, fine, GROUP, maxWg);

      pass.setPipeline(this.solve.ef_init_rhs_mask);
      pass.setBindGroup(0, makeBindGroup(d, this.solve.ef_init_rhs_mask, [
        [0, solveU], [8, lev], [13, compId], [14, compStats], [15, compMean], [11, exBuf], [16, mask], [17, rhsDs], [18, solDs], [10, state],
      ]));
      dispatch1D(pass, fine, GROUP, maxWg);

      // Build structured MG operators directly on GPU
      pass.setPipeline(this.press.buildFine); pass.setBindGroup(0, levelBindings[0].buildFine); pass.dispatchWorkgroups(groups);
      for (let l = 1; l < H.levels.length; l++) {
        pass.setPipeline(this.press.buildCoarse); pass.setBindGroup(0, levelBindings[l].buildCoarse);
        pass.dispatchWorkgroups(Math.ceil(H.levels[l].n / GROUP));
      }
      const last = H.levels.length - 1;
      pass.setPipeline(this.press.buildInverse); pass.setBindGroup(0, levelBindings[last].buildInverse); pass.dispatchWorkgroups(1);

      // One round, then the residual is read; a hard patch goes on below. Four were always run, whatever was left to do.
      encodePcgPass(pass, 32); totalPasses++;
      encodeDefect(pass);
      pass.end();
      d.queue.submit([enc.finish()]);
    }

    let status = await this.readDefectStatus();
    // Escalate Krylov subspace length for hard topologies (e.g. narrow serpentines)
    // without restarting PCG prematurely or falling back to the CPU.
    const schedule = [16, 16, 32, 32, 64, 64, 128, 128, 256, 256, 256, 256];
    for (const inner of schedule) {
      if (!(status.relativeResidual > STOP_RESIDUAL && status.scale > 0)) break;
      if (yieldControl) await yieldControl();
      const enc = d.createCommandEncoder(), pass = enc.beginComputePass();
      encodePcgPass(pass, inner);
      totalPasses++;
      encodeDefect(pass);
      pass.end();
      d.queue.submit([enc.finish()]);
      status = await this.readDefectStatus();
    }

    if (!Number.isFinite(status.relativeResidual) || !(status.relativeResidual <= MAX_RESIDUAL)) {
      throw new Error(`drying pressure did not converge: ${status.relativeResidual}`);
    }

    // ---- Phase C: Extract compact GPU-resident cache entry for this box ----
    const cells = d.createBuffer({ size: Math.max(16, activeCount * 4), usage: GPUBufferUsage.STORAGE });
    const geoBuf = d.createBuffer({ size: Math.max(16, activeCount * 16), usage: GPUBufferUsage.STORAGE });
    try {
      const enc = d.createCommandEncoder(), pass = enc.beginComputePass();
      pass.setPipeline(this.solve.ef_extract_box);
      pass.setBindGroup(0, makeBindGroup(d, this.solve.ef_extract_box, [
        [0, solveU], [8, lev], [11, exBuf], [18, solDs], [23, cells], [24, geoBuf], [10, state],
      ]));
      dispatch1D(pass, fine, GROUP, maxWg);
      pass.end();
      d.queue.submit([enc.finish()]);
    } catch (error) {
      cells.destroy(); geoBuf.destroy();
      throw error;
    }

    return {
      box,
      count: activeCount,
      bytes: activeCount * 20,
      cells,
      geo: geoBuf,
      solve: {
        components: numComps,
        iterations: Math.round(status.iterations),
        relativeResidual: status.relativeResidual,
        backend: 'gpu',
        fallback: false,
        passes: totalPasses,
        structured: true,
      },
    };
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

    const opts = `${mm}:${o.edgeMm ?? 1}:${o.edgeEvap}:${o.reachMm ?? 1.5}:${holeSpan}`;
    const keyParts = feeding.map(f => holeSpan > 0 ? `${f.box.join(',')}:${f.boxHash}` : f.footHash);
    const key = `${opts}|${feeding.length}|${keyParts.join(';')}`;
    ef.stale = false;
    if (key === ef.key) return false;

    const kept = ef.boxGeo ?? new Map();
    const seen = new Map();
    const history = ef.geometryHistory ??= new Map();
    const activeBoxes = [];
    let totalCount = 0;

    for (const item of feeding) {
      if (yieldControl) await yieldControl();
      const bkey = `${opts}|${item.box.join(',')}|${item.boxHash}`;
      let geo = kept.get(bkey);
      if (geo === undefined && history.has(bkey)) {
        geo = history.get(bkey).geo;
        if (profile) profile.historyHits = (profile.historyHits ?? 0) + 1;
      }
      if (geo === undefined) {
        const started = profile ? performance.now() : 0;
        geo = await this.solveBox(sheet, item.box, mm, { yieldControl });
        if (profile) {
          const ms = performance.now() - started;
          profile.geometryMs += ms;
          profile.solves++;
          if (geo?.solve) {
            profile.pressureMs += ms;
            const counts = profile.pressure.gpu ??= { calls: 0, ms: 0, cells: 0 };
            counts.calls++; counts.ms += ms; counts.cells += geo.count;
          }
        }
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
        if (!seen.has(oldest)) destroyCachedGeometry(evicted.geo);
      }
      if (geo) {
        activeBoxes.push({ geo, offset: totalCount, boxIndex: activeBoxes.length });
        totalCount += geo.count;
      }
    }

    // Scatter all active feeding boxes directly into EFG and EFL in one GPU submission.
    const S = this.sheetBufs;
    const scatterU = this.grow(S, 'scatterU', 80, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
    const scatterStage = this.grow(S, 'scatterStage', Math.max(80, activeBoxes.length * 80), GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST);
    if (activeBoxes.length) {
      const stageWords = new Uint32Array(activeBoxes.length * 20);
      for (let idx = 0; idx < activeBoxes.length; idx++) {
        const { geo, offset, boxIndex } = activeBoxes[idx];
        const base = idx * 20;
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
      enc.copyBufferToBuffer(scatterStage, idx * 80, scatterU, 0, 80);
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
    for (const b of this.levelUniforms) b?.destroy?.();
    this.sheetBufs = {};
    this.boxBufs = {};
    this.levelUniforms = [];
  }
}
