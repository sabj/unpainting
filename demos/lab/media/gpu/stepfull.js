// Generated from src/media/gpu/stepfull.mjs by tools/lab/sync-site-media.mjs. Edit the source.
// A whole sheet.mjs step on the GPU with the sheet resident (see stepfull.wgsl). Node with the `webgpu` package (Dawn),
// or a browser's navigator.gpu passed to openGpu. sheet.mjs stays the reference and the fallback.
import { slideRate, reposeStep } from '../grain-field.js';
import { PaperReadback } from './paper-readback.js';
import { PaperGate } from './paper-gate.js';
import { RectTransfer } from './rect-transfer.js';
import { PigmentCells } from './pigment-cells.js';
import {FINISH_WET_SCAN, FINISH_WET_SCAN_14} from './finish-wet-scan.js';
import { edgeFeedWgsl, EF_RMAX, EF_BMAX, EF_TAIL } from './edge-feed-wgsl.js';
import { boxGeometryKey, keepGeometry } from './edge-geometry-cache.js';
import { filmLevelWgsl } from './film-level-wgsl.js';
import { levelOn, levelBudget, levelBuffers, levelUniforms, encodeLevel, adaptLevel, selectLevelRegime } from './film-level-host.js';
import { wetBoxes, solveEdgeBoxGpu } from './edge-geometry.js';
import { GpuContactDistance, contactGrid } from './contact-distance.js';
import { GpuDryingPressure } from './drying-pressure-gpu.js';
import {fastDryChunk, adaptiveFastDryChunk} from './fast-dry-chunk.js';
import { finishQuietDryTail } from './quiet-dry-tail.js';
import { edgeRefreshKey } from './edge-refresh-options.js';
import {strokePlanBudget,strokePlanShader,planMiB} from './stroke-plan-budget.js';
import { runStrokePrefixDiagnostic } from './stroke-prefix-diagnostic.js';
import { GpuTimestamps } from './gpu-timestamps.js';
import { flowTime, poreTime } from '../flow-time.js';
import { timeChunks, DRY_TAIL_CHUNK_DT, levelEvery, thinDryWarmup, fastLevelPlan, planStepAt } from '../time-chunks.js';
import { SIZING } from '../sizing.js';
import { settleSpeed, settleDiffusion } from '../settling.js';
import { grainDrag } from '../grain-water.js';
import { BrushReadbacks } from './brush-readbacks.js';
import { SectionBrushGpu } from './section-brush-gpu.js';
import { permeability } from './permeability.js';
import { workerCount } from './workers.js';

// GPU_WGSL_FILE: another copy of the shader, for timing experiments on a variant without editing this one
// Node reads the shader from disk; a browser (navigator.gpu, see openGpu) fetches it next to this module.
const ENV = typeof process !== 'undefined' ? process.env : {};
const WGSL_FILE = ENV.GPU_WGSL_FILE ? ENV.GPU_WGSL_FILE : new URL('./stepfull.wgsl', import.meta.url);
const WGSL = typeof process !== 'undefined' && process.versions?.node ? (await import('node:fs')).readFileSync(WGSL_FILE, 'utf8')
  : await fetch(WGSL_FILE).then(r => { if (!r.ok) throw new Error(`stepfull.wgsl: ${r.status}`); return r.text(); });
const TILE = 16;
const envNum = (k, d) => { const v = Number(ENV[k] ?? d); return Number.isFinite(v) ? v : d; };
// one dispatch builds a step's tile list (GPU_SPARSE_ALL=0: three separate dispatches)
const onesCache = new Map(), ONES = n => onesCache.get(n) ?? (onesCache.set(n, new Float32Array(n).fill(1)), onesCache.get(n));
// the most steps the edge feed runs between looks at whether its geometry has moved (efSteps)
const EF_BATCH = Math.max(1, envNum('GPU_EDGE_BATCH', 25));
// Between strokes' flows (advance, not a dry), a moved outline remakes the feed's geometry only once this many steps have
// passed since it was last made: the geometry (a pressure solve over the whole wet box, about 200 ms at full size) then
// trails the wash's front by a few steps while it is being painted. A dry remakes it at once, as the CPU sheet does.
// Set by the painter's fast mode (tools/painter/native-paint-mode.mjs nativeEdgeLagPolicy: 16); otherwise 0, at once.
const EF_STROKE_LAG = Math.max(0, envNum('GPU_EDGE_LAG', 0));
const SPARSE_ALL = ENV.GPU_SPARSE_ALL !== '0';
const KEEP = []; // Dawn's instance, adapter and device must stay reachable or the GC frees them under the running device

export async function openGpu(gpu) {
  if (!gpu) throw new Error('no WebGPU implementation');
  KEEP.push(gpu);
  const adapter = await gpu.requestAdapter(); if (!adapter) throw new Error('no WebGPU adapter'); KEEP.push(adapter);
  const L = adapter.limits;
  const device = await adapter.requestDevice({ requiredFeatures: ENV.GPU_TIMESTAMPS === '1' && adapter.features.has('timestamp-query') ? ['timestamp-query'] : [], requiredLimits: {
    maxStorageBuffersPerShaderStage: Math.min(ENV.GPU_FUSE_WETSCAN === '0' ? 12 : 14, L.maxStorageBuffersPerShaderStage),
    maxStorageBufferBindingSize: L.maxStorageBufferBindingSize, maxBufferSize: L.maxBufferSize,
    // the brush kernel keeps its hairs (16 KB) and the feed's log (9.6 KB) in workgroup memory
    maxComputeWorkgroupStorageSize: Math.min(32768, L.maxComputeWorkgroupStorageSize),
  } });
  KEEP.push(device); return { adapter, device };
}

const UF = [['w', 'u'], ['h', 'u'], ['n', 'u'], ['tw', 'u'], ['th', 'u'], ['ntiles', 'u'], ['K', 'u'], ['hasTop', 'u'], ['holdOn', 'u'], ['cap', 'u'], ['nAct', 'u'], ['p3', 'u'],
  ...['dt', 'evap', 'edgeEvap', 'edgeWidth', 'capE', 'absorb', 'film', 'flow', 'ff', 'flowDepth', 'diffuse', 'cd', 'settle', 'liftDepth', 'rewetLift', 'granFill', 'holdCap', 'slide', 'slideFill', 'capStep', 'capEps', 'capDelta', 'sizing', 'wickFilter', 'wetEps', 'paperDry', 'capSigma', 'spill', 'spillHeight', 'dampEase', 'pinning', 'pinFibre',
  // encloseEase and slideCap, holeFill and holeSpan in cells, marangoni and slope; pads keep the pigment table that
  // follows on a 16-byte boundary
  'enclose', 'slideCap', 'holeFill', 'padB', 'filmDiff', 'filmDepth', 'holeSpan', 'mar', 'slope', 'padC', 'mmPerCell', 'edgeFlowDepth',
  // the paper's tooth range and the unit its hollows are measured in (paper.mjs toothHollow), for settling
  'toothLo', 'toothSpan', 'hollowUnit', 'groundPhys', 'poreHalo', 'poreReach', 'padTime2', 'lvFloor',
  // the film branch's sheet (sheet.mjs DEFAULTS): stranding only in a film thinner than holdDepth, a mix settling at its
  // mean speed (coSettle), and the film's levelling (film-level-wgsl.mjs: lvK0 the face conductance per h^3, lvTx and
  // lvTy the board's fall a cell, lvTan and lvDm the meniscus, lvR its reach in cells, lvIt the CG budget and lvSubs the parallel transport budget, fillRef the hollow fill's reference load)
  'holdDepth', 'coSettle', 'fillRef', 'lvK0', 'lvTx', 'lvTy', 'lvTan', 'lvDm', 'lvR', 'lvIt', 'lvSubs', 'lvBoxes', 'brC', 'brPush', 'brHead', 'brPad2'].map(k => [k, 'f'])];
export { UF, UBYTES_EXPORT as UBYTES, SRC_EXPORT as SRC, PRELUDE, analyse, precompilePipelines };
// settling needs the paper's hollow unit (paper.mjs toothHollow): a paper made without it cannot settle on the GPU
const hollowUnitOf = paper => { if (!(paper?.hollowUnit > 0)) throw new Error('GPU sheet: the paper has no hollowUnit (make it with makePaper or scanPaper)'); return paper.hollowUnit; };
const UOFF = Object.fromEntries(UF.map(([k], i) => [k, i * 4]));
const UBYTES = UF.length * 4 + 512 + 64 + 256; const UBYTES_EXPORT = UBYTES;
const PRELUDE = `struct U {\n${UF.map(([k, t]) => `  ${k}: ${t === 'u' ? 'u32' : 'f32'},`).join('\n')}\n  pa: array<vec4<f32>, 16>,\n  pb: array<vec4<f32>, 16>,\n  kl: array<vec4<u32>, 4>,\n  pc: array<vec4<f32>, 16>,\n}\n@group(0) @binding(0) var<uniform> u: U;\nfn pigA(k: u32) -> vec4<f32> { return u.pa[k]; }\nfn pigB(k: u32) -> vec4<f32> { return u.pb[k]; }\nfn pigC(k: u32) -> vec4<f32> { return u.pc[k]; }\n`;
const SRC = PRELUDE + WGSL + edgeFeedWgsl({ parallel: true }) + filmLevelWgsl() + 'fn efHalted() -> bool { return false; }\n'; const SRC_EXPORT = SRC;

// which bindings each entry point touches, found from the source: its own body plus the helpers it calls
function analyse(src) {
  const decl = [...src.matchAll(/@group\(0\) @binding\((\d+)\) var<([^>]*)> (\w+)/g)].map(m => ({ binding: +m[1], kind: m[2], name: m[3] }));
  const code = src.replace(/^@group\(0\).*$/gm, '').replace(/\/\/.*$/gm, ''); // declarations must not count as part of the function before them
  const starts = [...code.matchAll(/^(?:@compute[^\n]*\n)?fn (\w+)\(/gm)].map(m => ({ name: m[1], at: m.index }));
  const bodies = new Map(starts.map((s, i) => [s.name, code.slice(s.at, i + 1 < starts.length ? starts[i + 1].at : code.length)]));
  const uses = name => {
    const seen = new Set(), out = new Set(), walk = f => {
      if (seen.has(f)) return; seen.add(f); const b = bodies.get(f);
      for (const d of decl) if (new RegExp(`\\b${d.name}\\b`).test(b)) out.add(d.binding);
      for (const g of bodies.keys()) if (g !== f && new RegExp(`\\b${g}\\(`).test(b)) walk(g);
    }; walk(name); return [...out].sort((a, b) => a - b);
  };
  const entries = [...src.matchAll(/@compute[^\n]*\nfn (\w+)\(/g)].map(m => m[1]);
  const usesSym = (name, sym) => {
    const seen = new Set(), rx = new RegExp(`\\b${sym}\\b`), walk = f => {
      if (seen.has(f)) return false; seen.add(f); const b = bodies.get(f) ?? '';
      if (rx.test(b)) return true;
      for (const g of bodies.keys()) if (g !== f && new RegExp(`\\b${g}\\(`).test(b) && walk(g)) return true;
      return false;
    }; return walk(name);
  };
  return { decl, entries, uses, usesSym };
}

// Entry points only needed for legacy GPU_STEP=old, non-parallel edge-feed, or non-section strokes.
// In async browser mode these compile lazily on first use instead of delaying startup.
const LAZY_BROWSER_ENTRIES = new Set([
  'phase1', 'faces', 'wsc', 'pflux_k', 'ppout', 'apply_w0', 'apply_w1', 'apply_g', 'p3a', 'dep_k',
  'slide_out', 'slide_apply', 'cap_s', 'cap_p', 'faces_wsc', 'pflux_sc',
  'ef_begin', 'ef_prep', 'ef_apply', 'ef_continue', 'ef_round_prep',
  'stroke_run', 'stroke_metered', 'stroke_end', 'splat_run', 'gdp_sum',
]);
const PIPE_CACHE = new WeakMap();

function buildShaderSources(device, sbWords, out4Cut, demandReadback) {
  const fuseWet = ENV.GPU_FUSE_WETSCAN !== '0';
  const maxStorage = device.limits?.maxStorageBuffersPerShaderStage ?? 14;
  const strokeSource = strokePlanShader(SRC, sbWords)
    + (fuseWet && maxStorage >= 10 ? FINISH_WET_SCAN : '')
    + (fuseWet && maxStorage >= 14 ? FINISH_WET_SCAN_14 : '');
  const demandShaderSource = strokeSource.replace('const OUT4_CUT: u32 = 4294967295u;', `const OUT4_CUT: u32 = ${out4Cut}u;`);
  const ordinarySource = demandReadback
    ? demandShaderSource
    : demandShaderSource.replace(/@compute[^\n]*\nfn upload_metadata_rect[\s\S]*?\n}/, '').replace(/^@group\(0\) @binding\(43\).*$/m, '');
  return { strokeSource, demandShaderSource, ordinarySource, fuseWet, maxStorage };
}

function getBaseCache(device, { sbWords = 4194304, out4Cut = 4294967295, demandReadback = ENV.GPU_DEMAND_READBACK === '1', async = false, lazy = false } = {}) {
  let byKey = PIPE_CACHE.get(device);
  if (!byKey) { byKey = new Map(); PIPE_CACHE.set(device, byKey); }
  const { strokeSource, demandShaderSource, ordinarySource, fuseWet, maxStorage } = buildShaderSources(device, sbWords, out4Cut, demandReadback);
  const tier = maxStorage >= 14 ? 14 : maxStorage >= 10 ? 10 : 8;
  const key = `${sbWords}:${out4Cut}:${demandReadback ? 1 : 0}:${fuseWet ? 1 : 0}:${tier}:${lazy ? 1 : 0}`;
  let base = byKey.get(key);
  if (base) return base;
  const info = analyse(strokeSource);
  if (globalThis.DEBUG_USES) for (const e of info.entries) console.log(e, info.uses(e).map(b => info.decl.find(x => x.binding === b)?.name).join(','));
  if (!demandReadback || ENV.GPU_DEMAND_READBACK !== '1') info.entries = info.entries.filter(name => name !== 'upload_metadata_rect');
  const kind = Object.fromEntries(info.decl.map(x => [x.binding, x.kind]));
  const names = Object.fromEntries(info.decl.map(x => [x.binding, x.name]));
  const module = device.createShaderModule({ code: ordinarySource });
  const uses = {}, bgl = {}, fixedBedEntries = new Set();
  for (const name of info.entries) {
    const use = [0, ...info.uses(name).filter(b => b !== 0)];
    uses[name] = use;
    bgl[name] = device.createBindGroupLayout({ entries: use.map(binding => ({ binding, visibility: GPUShaderStage.COMPUTE, buffer: { type: kind[binding] === 'uniform' ? 'uniform' : kind[binding] === 'storage, read' ? 'read-only-storage' : 'storage' } })) });
    if (info.usesSym(name, 'FIXED_BED')) fixedBedEntries.add(name);
  }
  const hasFullOverride = strokeSource.includes('override FULL_BRUSH_PIGMENTS');
  const compileList = lazy ? info.entries.filter(n => !LAZY_BROWSER_ENTRIES.has(n)) : info.entries;
  const makeDesc = (name, constants) => ({
    label: constants ? `${name}#${JSON.stringify(constants)}` : name,
    layout: device.createPipelineLayout({ bindGroupLayouts: [bgl[name]] }),
    compute: constants ? { module, entryPoint: name, constants } : { module, entryPoint: name },
  });
  const baseP = {}, fixedP = {}, extraP = {};
  base = { module, info, uses, bgl, names, fixedBedEntries, hasFullOverride, strokeSource, demandShaderSource, ordinarySource, baseP, fixedP, extraP, makeDesc, ready: null, fixedReady: null };
  const useAsync = async && typeof device.createComputePipelineAsync === 'function';
  if (useAsync) {
    const jobs = compileList.map(async name => { baseP[name] = await device.createComputePipelineAsync(makeDesc(name)); });
    if (!lazy) {
      for (const name of ['stroke_run', 'stroke_metered']) {
        if (hasFullOverride) jobs.push(device.createComputePipelineAsync(makeDesc(name, { FULL_BRUSH_PIGMENTS: 1 })).then(p => { baseP[name + '_full'] = p; }));
      }
    }
    base.ready = Promise.all(jobs).then(() => {
      if (!lazy && !hasFullOverride) for (const name of ['stroke_run', 'stroke_metered']) baseP[name + '_full'] = baseP[name];
      base.ready = null;
      return base;
    });
    base.ready.catch(() => { if (byKey.get(key) === base) byKey.delete(key); });
  } else {
    for (const name of compileList) baseP[name] = device.createComputePipeline(makeDesc(name));
    if (!lazy) {
      for (const name of ['stroke_run', 'stroke_metered']) {
        baseP[name + '_full'] = hasFullOverride ? device.createComputePipeline(makeDesc(name, { FULL_BRUSH_PIGMENTS: 1 })) : baseP[name];
      }
    }
  }
  byKey.set(key, base);
  return base;
}

function ensureFixedBedPipelines(device, base, async) {
  if (base.fixedDone) return null;
  if (base.fixedReady) return base.fixedReady;
  const list = [...base.fixedBedEntries].filter(n => !LAZY_BROWSER_ENTRIES.has(n) || base.baseP[n]);
  const useAsync = async && typeof device.createComputePipelineAsync === 'function';
  if (useAsync) {
    base.fixedReady = Promise.all(list.map(async name => {
      base.fixedP[name] = await device.createComputePipelineAsync(base.makeDesc(name, { FIXED_BED: 1 }));
    })).then(() => { base.fixedDone = true; base.fixedReady = null; });
    base.fixedReady.catch(() => { base.fixedReady = null; });
    return base.fixedReady;
  }
  for (const name of list) base.fixedP[name] = device.createComputePipeline(base.makeDesc(name, { FIXED_BED: 1 }));
  base.fixedDone = true;
  return null;
}

function warmExtraPipelines(device, base, afterDone) {
  if (typeof device.createComputePipelineAsync !== 'function' || base.efWarmStarted) return;
  base.efWarmStarted = true;
  Promise.resolve(afterDone).then(() => {
    const warmExtra = (name, constants, key) => {
      if (!base.bgl[name] || base.extraP[key]) return;
      device.createComputePipelineAsync(base.makeDesc(name, constants)).then(pipe => { base.extraP[key] = pipe; }).catch(() => {});
    };
    for (const kind of ['ef_prep_parallel', 'ef_apply_parallel']) {
      for (let r = 0; r < EF_RMAX; r++) warmExtra(kind, { ROUND: r }, `${kind}#${r}`);
    }
    const warmLv = (name, constants) => warmExtra(name, constants, `${name}#${JSON.stringify(constants)}`);
    warmLv('lv_boxes', { LVLIGHT: 1 });
    for (const LVPAR of [0, 1]) for (const LVMEN of [0, 1]) warmLv('lv_dist', { LVPAR, LVMEN });
    for (const name of ['lv_cg_a', 'lv_cg_c']) {
      warmLv(name, { LVPAR: 0, LVK0: 1 });
      warmLv(name, { LVPAR: 0 });
      warmLv(name, { LVPAR: 1 });
    }
    for (const name of ['lv_cg_d', 'lv_cg_continue']) {
      warmLv(name, { LVPAR: 0 });
      warmLv(name, { LVPAR: 1 });
    }
    for (let r = 0; r < 16; r++) {
      warmLv('lv_s1', { LVROUND: r });
      warmLv('lv_s2', { LVROUND: r });
    }
    for (let r = 0; r <= 16; r++) warmLv('lv_transport_continue', { LVROUND: r });
    GpuDryingPressure.precompile(device).catch(() => {});
    GpuContactDistance.precompile(device).catch(() => {});
  }).catch(() => {});
}

/** Kick off asynchronous shader/pipeline compilation for a device without blocking first paint. */
function precompilePipelines(device, { sbWords = 4194304, fixedBed = true, out4Cut = 4294967295, lazy = true } = {}) {
  const base = getBaseCache(device, { sbWords, out4Cut, demandReadback: false, async: true, lazy });
  const waits = [];
  if (base.ready) waits.push(base.ready);
  if (fixedBed) {
    const fb = ensureFixedBedPipelines(device, base, true);
    if (fb) waits.push(fb);
  }
  const done = waits.length ? Promise.all(waits).then(() => base) : Promise.resolve(base);
  warmExtraPipelines(device, base, done);
  return done;
}

/** The largest per-sheet storage buffers for n cells and K pigments, and which pass the device's binding/buffer limits. */
export function sheetBufferFit(n, K, fixedBed, limits) {
  const f = n * 4, kf = f * Math.max(1, K), sizes = { OUT4: kf * 4, QXY: kf * 2, PAPER: f * 4, G: kf, DEP: fixedBed ? f * 3 : f };
  const limit = Math.min(limits.maxStorageBufferBindingSize, limits.maxBufferSize);
  return { sizes, limit, over: Object.entries(sizes).filter(([, b]) => b > limit) };
}

export class GpuSheet {
  static async create(device, sheet, o, cfg = {}) {
    const g = new GpuSheet(); let failure = null;
    // out of memory while the sheet starts is a failed start (the CPU sheet takes over), not an uncaptured device error
    device.pushErrorScope('out-of-memory'); device.pushErrorScope('validation');
    try { await g.init(device, sheet, o, cfg); } catch (error) { failure = error; }
    const scoped = await device.popErrorScope(), oom = await device.popErrorScope(), validation = scoped ?? oom;
    if (failure || validation) {
      for (const buffer of Object.values(g.b ?? {})) buffer.destroy();
      throw failure ?? new Error(`GpuSheet initialization failed: ${validation.message}`);
    }
    return g;
  }

  async init(device, sheet, o, cfg = {}) {
    this.allocationGeneration=(this.allocationGeneration??0)+1;
    this.demandSetup=null;this.demandSetupCount=0;
    const { w, h, n, K, paper } = sheet, d = device;
    if (K > 16) throw new Error('GpuSheet: at most 16 pigments');
    this.resident = cfg.resident ?? (ENV.GPU_RESIDENT === '1');
    this.persistent = this.resident && (cfg.persistent ?? (ENV.GPU_PERSISTENT !== '0'));
    this.batch = this.resident && (cfg.batch ?? (ENV.GPU_BATCH !== '0')); this.batchItems = []; this.brushSlots = new Map(); this.archives = new Map(); this.archiveSequence = 0;
    this.efStrokeLag = cfg.edgeLag;
    this.efLagMaxDt = cfg.edgeLagMaxDt ?? 0.25;
    this.maxLvSubs = cfg.maxLvSubs ?? 0;
    this.asyncPipelines = !!cfg.asyncPipelines;
    this.o = { ...o }; this.device = d; this.timestamps = new GpuTimestamps(d); this.w = w; this.h = h; this.n = n; this.K = K; this.act = Array.from({ length: K }, (_, k) => k);
    this.paper = paper; this.mmPerCell = paper?.mmPerCell > 0 ? paper.mmPerCell : 0.3;
    this.tw = Math.ceil(w / TILE); this.th = Math.ceil(h / TILE); this.ntiles = this.tw * this.th;
    this.workers = workerCount(this.ntiles);
    this.pigments = sheet.pigments;
    // every field is bound whole: a plane set past the device's binding limit (OUT4 is 16 bytes x pigments x cells) cannot
    // run; say which and how big instead of failing in validation
    const fit = sheetBufferFit(n, K, o.fixedBed > 0, d.limits);
    if (fit.over.length) throw new Error(`GpuSheet: ${w}x${h} with ${K} pigments needs ${fit.over.map(([k, b]) => `${k} ${(b / 2 ** 30).toFixed(2)} GiB`).join(', ')}, over this device's ${(fit.limit / 2 ** 30).toFixed(2)} GiB binding limit; use fewer pigments or a smaller sheet`);
    const mk = (bytes, usage = 0) => d.createBuffer({ size: Math.max(16, bytes), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST | usage });
    const f = n * 4, B = this.b = {};
    for (const k of ['M', 'EVER', 'RESIST', 'W', 'FX', 'FY', 'WSC', 'WENT', 'DEP']) B[k] = mk(f);
    B.S = mk(f * 3);
    if (o.fixedBed > 0) { B.DEP.destroy(); B.DEP = mk(f * 3); }
    for (const k of ['PAPER', 'PAPER2', 'PAPER3', 'BPAP']) B[k] = mk(f * 4);
    // the stroke plan and the hairs (up to SB floats), then the brush's last touch of each cell and the paper's capacity
    this.strokePlanBudget=strokePlanBudget(planMiB(ENV.GPU_STROKE_PLAN_MIB,n),n,d.limits);this.SB=this.strokePlanBudget.words;B.BSTR=mk(this.strokePlanBudget.gpuBufferBytes);
    this.resistMask = null;
    for (const k of ['G', 'P', 'D', 'TOP', 'QX', 'QY', 'SC', 'OUTM']) B[k] = mk(f * K);
    B.DD = mk(f * K * 2);
    B.FXY = mk(f * 2); B.QXY = mk(f * 2 * K);   // the fused step's fluxes (stepsInPass)
    // Split OUT4 by pigment planes when one binding would exceed the device limit.
    const out4Max = d.limits.maxStorageBufferBindingSize, planeBytes = f * 4;
    this.out4Planes = planeBytes * K > out4Max ? Math.max(1, Math.floor(out4Max / planeBytes)) : 4096;
    if (this.out4Planes < K && planeBytes * (K - this.out4Planes) > out4Max) throw Error('OUT4 needs more than two bindings at this sheet size');
    B.OUT4 = mk(planeBytes * Math.min(K, this.out4Planes)); B.OUT4B = mk(this.out4Planes < K ? planeBytes * (K - this.out4Planes) : 16);
    B.TL = mk((this.ntiles + 1) * 4); B.FLAGS2 = mk((6 * this.ntiles + 3) * 4);
    B.RC = d.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }); B.CTR = mk((16 + this.ntiles) * 4); B.ARGS = mk(48, GPUBufferUsage.INDIRECT); B.U = d.createBuffer({ size: UBYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    if (ENV.GPU_DEMAND_READBACK === '1') B.UPLOAD_META = mk(8);
    const put = (buf, arr, off = 0) => d.queue.writeBuffer(buf, off, arr);
    // paper: constant for a sheet
    const { px, py } = permeability(paper), P4 = new Float32Array(n * 4), P2 = new Float32Array(n * 4), P3 = new Float32Array(n * 4), hv = paper.surface || paper.valley || paper.height;
    if (!paper.grainH) throw new Error('GPU sheet: the paper has no grainH (make it with makePaper or scanPaper)');
    if (!paper.throat) throw new Error('GPU sheet: the paper has no throat (make it with makePaper or scanPaper)');
    for (let i = 0; i < n; i++) {
      P4.set([paper.capacity[i], paper.grain[i], paper.fdx[i], paper.fdy[i]], i * 4); P2.set([px[i], py[i], 0, 0], i * 4);
      P3.set([paper.tooth[i], paper.throat[i], hv[i], paper.grainH[i]], i * 4);
    }
    put(B.PAPER, P4); put(B.PAPER2, P2); put(B.PAPER3, P3);
    // what a brush reads of the paper: height, tooth, valley and how proud the fibres stand (brush.mjs)
    const PB = new Float32Array(n * 4);
    const bv = paper.valley || paper.height;   // the brush meets the valley, not the water's cockled surface (brush.mjs)
    for (let i = 0; i < n; i++) PB.set([paper.height[i], paper.tooth[i], bv[i], paper.proud ? paper.proud[i] : paper.height[i] - bv[i]], i * 4);
    put(B.BPAP, PB); put(B.BSTR, paper.capacity, this.SB * 4);
    this.cap = this.ntiles; this.hold = 0; this.epoch = 0; this.knownDry = false; this.lastCount = this.ntiles; this.pending = false;
    this.efAlloc(o.edgeEvap > 0); this.lvAlloc(levelOn(o));
    this.setOptions(this.o);
    const out4Cut = this.out4Planes < K ? this.out4Planes * n : 4294967295;
    const base = getBaseCache(d, { sbWords: this.SB, out4Cut, demandReadback: ENV.GPU_DEMAND_READBACK === '1', async: this.asyncPipelines, lazy: !!cfg.lazyPipelines });
    const fbWait = this.o.fixedBed > 0 ? ensureFixedBedPipelines(d, base, this.asyncPipelines) : null;
    this._pipeBase = base;
    this.demandShaderSource = base.demandShaderSource;
    this.module = base.module;
    this.uses = { ...base.uses };
    this.bgl = { ...base.bgl };
    this.names = base.names;
    this.p = {}; this.bg = null; this.lvPipes = null;
    const finishPipelines = () => {
      this.p = { ...base.baseP, ...(this.o.fixedBed > 0 ? base.fixedP : {}) };
      this.bg = {};
      for (const name of base.info.entries) {
        this.bg[name] = d.createBindGroup({ layout: this.bgl[name], entries: this.uses[name].map(binding => ({ binding, resource: { buffer: this.bufFor(this.names[binding]) } })) });
      }
      for (const name of ['stroke_run', 'stroke_metered']) this.bg[name + '_full'] = this.bg[name];
      this.pipelinesReady = null;
    };
    const waits = [base.ready, fbWait].filter(Boolean);
    if (waits.length) {
      const ready = Promise.all(waits).then(() => finishPipelines());
      if (this.asyncPipelines) warmExtraPipelines(d, base, ready);
      if (cfg.deferPipelines) {
        this.pipelinesReady = ready;
      } else {
        await ready;
      }
    } else {
      finishPipelines();
      if (this.asyncPipelines) warmExtraPipelines(d, base, null);
    }
    this.upload(sheet);
  }

  /** Wait for deferred async pipelines to finish compiling before encoding compute passes. */
  async ensureReady() {
    if (this.pipelinesReady) await this.pipelinesReady;
  }

  /** Compile a lazily-skipped entry point on demand (e.g. legacy edgeWidth > 6 or non-section strokes). */
  pipe(name) {
    let hit = this.p[name];
    if (hit) return hit;
    const base = this._pipeBase;
    if (!base) return undefined;
    if (name === 'stroke_run_full' || name === 'stroke_metered_full') {
      const root = name.slice(0, -5);
      hit = base.baseP[name] ??= base.hasFullOverride
        ? this.device.createComputePipeline(base.makeDesc(root, { FULL_BRUSH_PIGMENTS: 1 }))
        : this.pipe(root);
      this.p[name] = hit;
      return hit;
    }
    if (!this.bgl[name]) return undefined;
    const useFixed = this.o.fixedBed > 0 && base.fixedBedEntries.has(name);
    const store = useFixed ? base.fixedP : base.baseP;
    hit = store[name] ??= this.device.createComputePipeline(base.makeDesc(name, useFixed ? { FIXED_BED: 1 } : undefined));
    this.p[name] = hit;
    return hit;
  }

  // ---- the pinned-edge feed (edge-geometry.mjs on the host, edge-feed-wgsl.mjs on the GPU) ----
  /** Its buffers: whole-sheet ones while the feed is on, 16-byte stubs while it is off (a sheet that never feeds pays nothing). */
  efAlloc(on) {
    const d = this.device, n = this.n, B = this.b;
    const mk = bytes => d.createBuffer({ size: Math.max(16, bytes), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
    for (const k of ['EFL', 'EFG', 'EFS', 'EFC', 'EFB', 'EFP', 'EF_META', 'EF_ARGS']) B[k]?.destroy();
    B.EFL = mk(on ? (1 + 2 * n) * 4 : 16); B.EFG = mk(on ? n * 16 : 16); B.EFS = mk(on ? n * 16 : 16); B.EFC = mk(on ? n * 4 * this.K : 16); B.EFP = mk(on ? Math.ceil(n / 8) * 4 : 16);
    B.EFB = mk(Math.max(16 + EF_BMAX * (EF_RMAX + 1), EF_TAIL + 3) * 4);
    B.EF_META = mk(EF_BMAX * 16);
    B.EF_ARGS = d.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT });
    this.efOn = on; this.ef = { count: 0, boxes: 0, rounds: 4, recent: [], key: null, scratch: {}, stale: true };
    if (this.bg) for (const name of Object.keys(this.bg)) if (name.startsWith('ef_')) this.bg[name] = d.createBindGroup({ layout: this.bgl[name], entries: this.uses[name].map(binding => ({ binding, resource: { buffer: this.bufFor(this.names[binding]) } })) });
  }
  /** The prep and apply pipelines of round r (the WGSL's ROUND override). */
  efPipe(kind, r) {
    const key = `${kind}#${r}`;
    if (!this.p[key]) {
      const store = this._pipeBase?.extraP;
      this.p[key] = store?.[key] ?? (this.device.createComputePipeline({ label: key, layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.bgl[kind]] }), compute: { module: this.module, entryPoint: kind, constants: { ROUND: r } } }));
      if (store) store[key] = this.p[key];
    }
    return this.p[key];
  }
  /**
   * Bring the edge feed's geometry up to date with the sheet: read the wet mask, damp pores and water the GPU holds, find
   * the boxes a CPU step would work in, and where their footprint changed solve the geometry again and upload it.
   */
  async efRefresh(packedBits = null) {
    if (!this.efOn) return false;
    const { n, w, h } = this, ef = this.ef;
    const profile = this.device.dispatchProfile ? (ef.refreshProfile ??= { calls: 0, readMs: 0, geometryMs: 0, solves: 0, pressureMs: 0, pressure: {} }) : null;
    if (profile) profile.calls++;
    let bits = packedBits;
    if (!bits) {
      const started = profile ? performance.now() : 0;
      // the mask, footprint and damp pores packed four bits a cell on the GPU (ef_pack): an eighth of one field to read
      const encoder = this.device.createCommandEncoder(), pack = encoder.beginComputePass();
      pack.setPipeline(this.p.ef_pack); pack.setBindGroup(0, this.bg.ef_pack); pack.dispatchWorkgroups(Math.ceil(n / 2048)); pack.end();
      bits = new Uint32Array(await this.readWords('EFP', Math.ceil(n / 8) * 4, 0, encoder));
      if (profile) profile.readMs += performance.now() - started;
    }
    // the unpacked fields are kept between refreshes; clear only the previously occupied span and unpack non-zero words
    const U = ef.unpacked?.M.length === n ? ef.unpacked : (ef.unpacked = { M: new Uint8Array(n), ever: new Uint8Array(n), damp: new Uint8Array(n), water: new Uint8Array(n), span: null });
    const { M, ever, damp, water } = U;
    if (U.span) {
      const [s0, s1] = U.span;
      M.fill(0, s0, s1); ever.fill(0, s0, s1); damp.fill(0, s0, s1); water.fill(0, s0, s1);
    }
    // what ef_watch will compare each step against: the footprint's size and the box round the wet and damp cells
    let foot = 0, footDamp = 0, bx0 = 0xffffffff, by0 = 0xffffffff, bx1 = 0, by1 = 0, loI = n, hiI = -1;
    for (let q = 0, len = bits.length; q < len; q++) {
      let word = bits[q];
      if (!word) continue;
      const base = q << 3, end = Math.min(n, base + 8);
      if (base < loI) loI = base;
      if (end > hiI) hiI = end;
      for (let i = base; i < end && word; i++, word >>>= 4) {
        const b = word & 15;
        if (!b) continue;
        const mi = b & 1, ei = (b >> 1) & 1, di = (b >> 2) & 1;
        M[i] = mi; ever[i] = ei; damp[i] = di; water[i] = b >> 3;
        if (mi || ei) { foot++; if (di) footDamp++; }
        if (di) { const y = (i / w) | 0, x = i - y * w; if (x < bx0) bx0 = x; if (y < by0) by0 = y; if (x > bx1) bx1 = x; if (y > by1) by1 = y; }
      }
    }
    U.span = hiI > loI ? [loI, hiI] : null;
    // wetBoxes asks M[i] || s[i] > 0.02 capacity[i]: the packed bit answers it with a capacity of 1 and s of 1 or 0
    const boxes = bx0 <= bx1 ? wetBoxes({ w, h, M: damp, s: damp, capacity: ONES(n) }, Math.max(2, this.poreTime.iters), [bx0, by0, bx1, by1]) : [];
    if (boxes.length > EF_BMAX) throw new Error(`GPU edge feed: ${boxes.length} wet boxes, more than ${EF_BMAX}`);
    const resist = this.resistMask, o = this.o, mm = o.mmPerCell > 0 ? o.mmPerCell : this.mmPerCell;
    // the footprint the geometry depends on: each box, and the cells in it the wash has wet (edge-feed.mjs `key` and mask)
    let hash = 0x811c9dc5;
    const mix = v => { hash = Math.imul(hash ^ v, 16777619) >>> 0; };
    mix(Math.round(mm * 1e6)); mix(Math.round((o.edgeMm ?? 1) * 1e6)); mix(Math.round(o.edgeEvap * 1e9)); mix(Math.round((o.reachMm ?? 1.5) * 1e6)); mix(o.holeSpan ?? 0);
    // (edge-feed.mjs keeps its geometry while the mask is the same, however its box moved: the box only bounds the mask)
    // A box with no surface water has no feed (edgeFeed returns before its geometry), so its footprint does not count.
    const wetBox = ([x0, y0, x1, y1]) => { for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (water[y * w + x]) return true; return false; };
    const feeding = boxes.filter(wetBox);
    for (const [x0, y0, x1, y1] of feeding) { mix(0xb0c5); for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { const i = y * w + x; if (M[i] || ever[i]) mix(resist?.[i] ? ~i : i); } }
    this.device.queue.writeBuffer(this.b.EFB, 16, new Uint32Array([0, 0, 0xffffffff, 0xffffffff, 0, 0, foot, bx0, by0, bx1, by1]));
    const fastWatch = boxes.length === 1 && feeding.length === 1 && foot > 0 && footDamp === foot ? 1 : 0;
    this.device.queue.writeBuffer(this.b.EFB, EF_TAIL * 4, new Uint32Array([fastWatch, 0, footDamp]));
    ef.stale = false;
    const key = `${feeding.length}:${hash}`;
    if (key === ef.key) return false;
    // EFG holds the geometry of the cells the last refresh wrote (cells lo to hi) and zeros elsewhere: this one clears
    // those, writes its own and sends the GPU only the span of cells either touched, not the whole 16 bytes a cell sheet
    if (ef.G?.length !== 4 * n) { ef.G = new Float32Array(4 * n); ef.span = null; }
    const L = ef.listBuf ??= new Uint32Array(1 + 2 * n), G = ef.G;
    let length = 1;
    const was = ef.span; if (was) G.fill(0, 4 * was[0], 4 * (was[1] + 1));
    let b = 0, lo = Infinity, hi = -1;
    // each box's geometry is kept by its key (edge-geometry-cache.mjs): only the boxes that changed are solved again
    const opts = `${mm}:${o.edgeMm ?? 1}:${o.edgeEvap}:${o.reachMm ?? 1.5}:${o.holeSpan ?? 0}`, kept = ef.boxGeo ?? new Map(), seen = new Map();
    // Geometry depends on the keyed footprint, not its current water. Keep a
    // bounded history across temporarily dry boxes and later glazes as well
    // as the current refresh's boxes. Values own their arrays (keepGeometry).
    const history = ef.geometryHistory ??= new Map();
    for (const box of feeding) {
      const sheet = { w, h, M, ever, resist }, bkey = boxGeometryKey(sheet, box, opts, o.holeSpan ?? 0);
      let geo = kept.get(bkey);
      if (geo === undefined && history.has(bkey)) {
        geo = history.get(bkey).geo;
        if (profile) profile.historyHits = (profile.historyHits ?? 0) + 1;
      }
      if (geo === undefined) {
        const grid = contactGrid(box, mm, o.edgeMm ?? 1, this.device.limits);
        if (grid) this.contactDistance ??= new GpuContactDistance(this.device);
        this.dryingPressure ??= new GpuDryingPressure(this.device);
        const pressure = profile ? { solve: async (...args) => {
          const start = performance.now();
          const result = await this.dryingPressure.solve(...args);
          const ms = performance.now() - start, backend = result.backend ?? 'unknown';
          profile.pressureMs += ms;
          const counts = profile.pressure[backend] ??= { calls: 0, ms: 0, cells: 0 };
          counts.calls++; counts.ms += ms; counts.cells += args[1];
          if (result.reason) {
            const reason = (counts.reasons ??= {})[result.reason] ??= { calls: 0, ms: 0, cells: 0 };
            reason.calls++; reason.ms += ms; reason.cells += args[1];
          }
          return result;
        } } : this.dryingPressure;
        const started = profile ? performance.now() : 0;
        geo = await solveEdgeBoxGpu(sheet, o, box, mm, ef.scratch, {
          contact: this.contactDistance, pressure, packed: this.b.EFP, grid,
        });
        if (profile) { profile.geometryMs += performance.now() - started; profile.solves++; }
        if (grid) this.gpuDistanceBoxes = (this.gpuDistanceBoxes ?? 0) + 1;
        if (geo?.solve) ef.pressureSolve = geo.solve;
        geo = keepGeometry(geo);
      }
      seen.set(bkey, geo);
      if (history.has(bkey)) history.delete(bkey);
      else ef.geometryHistoryBytes = (ef.geometryHistoryBytes ?? 0) + (geo ? geo.order.byteLength + geo.ex.byteLength + geo.fx.byteLength + geo.fy.byteLength : 0);
      history.set(bkey, { geo, bytes: geo ? geo.order.byteLength + geo.ex.byteLength + geo.fx.byteLength + geo.fy.byteLength : 0 });
      while (history.size > 128 || ef.geometryHistoryBytes > 64 * 1024 * 1024) {
        const oldest = history.keys().next().value;
        ef.geometryHistoryBytes -= history.get(oldest).bytes; history.delete(oldest);
      }
      if (!geo) continue;
      const { order, ex, fx, fy } = geo;
      for (let q = 0; q < order.length; q++) { const i = order[q]; G[4 * i] = ex[q]; G[4 * i + 1] = fx[q]; G[4 * i + 2] = fy[q]; }
      for (let q = 0; q < order.length; q++) {
        const i = order[q];
        if (fx[q] > 0) G[4 * i + 3] += fx[q]; else if (fx[q] < 0) G[4 * (i + 1) + 3] -= fx[q];
        if (fy[q] > 0) G[4 * i + 3] += fy[q]; else if (fy[q] < 0) G[4 * (i + w) + 3] -= fy[q];
      }
      for (const i of order) { L[length++] = i; L[length++] = b; if (i < lo) lo = i; if (i + w > hi) hi = Math.min(n - 1, i + w); }
      b++;
    }
    ef.boxGeo = seen;
    L[0] = (length - 1) / 2;
    const q = this.device.queue;
    q.writeBuffer(this.b.EFL, 0, L, 0, length);
    const now = hi >= lo ? [lo, hi] : null, from = Math.min(now?.[0] ?? Infinity, was?.[0] ?? Infinity), to = Math.max(now?.[1] ?? -1, was?.[1] ?? -1);
    if (to >= from) q.writeBuffer(this.b.EFG, 16 * from, G, 4 * from, 4 * (to - from + 1));
    ef.span = now;
    q.writeBuffer(this.b.EFB, 0, new Uint32Array([b]));
    ef.count = L[0]; ef.boxes = b; this.efWriteRounds(); ef.key = key;
    return true;
  }
  efWriteRounds() { this.device.queue.writeBuffer(this.b.EFB, 4, new Uint32Array([EF_RMAX])); }
  /** One step's feed, encoded in the step's pass: compact lists fuse into ef_small (1 dispatch); larger lists use parallel rounds. */
  efEncode(pass) {
    const ef = this.ef; if (!this.efOn || !ef.count) return;
    if (ef.regime) (ef.pendingRegimes ??= new Set()).add(ef.regime);
    if (ef.count <= 4096 && this.p.ef_small) {
      pass.setPipeline(this.p.ef_small); pass.setBindGroup(0, this.bg.ef_small); pass.dispatchWorkgroups(1);
      return;
    }
    const groups = Math.ceil(ef.count / 256);
    pass.setPipeline(this.p.ef_reset); pass.setBindGroup(0, this.bg.ef_reset); pass.dispatchWorkgroups(1);
    pass.setPipeline(this.p.ef_begin_parallel); pass.setBindGroup(0, this.bg.ef_begin_parallel); pass.dispatchWorkgroups(groups);
    // Direct dispatch avoids Dawn's per-indirect validation passes. Large lists
    // still encode all EF_RMAX rounds in parallel with GPU-side gating:
    // never fall back to single-workgroup ef_continue (which stalls 1/40 GPU cores for 20-250 ms/step).
    for (let r = 0; r < EF_RMAX; r++) {
      pass.setPipeline(this.efPipe('ef_prep_parallel', r)); pass.setBindGroup(0, this.bg.ef_prep_parallel); pass.dispatchWorkgroups(groups);
      pass.setPipeline(this.efPipe('ef_apply_parallel', r)); pass.setBindGroup(0, this.bg.ef_apply_parallel); pass.dispatchWorkgroups(groups);
    }
  }
  /** After a batch's last step: has the footprint or the wet box moved since the geometry was made? (ef_watch) The host
   *  reads the answer once a batch and remakes the geometry from the state the batch left, so the steps before the last
   *  need no look of their own (a whole-sheet pass each, 12 s of GPU on full-size Mittens). */
  efWatch(pass) {
    if (!this.efOn || this.efWatchSkip) return;
    pass.setPipeline(this.p.ef_watch); pass.setBindGroup(0, this.bg.ef_watch); pass.dispatchWorkgroups(Math.ceil(this.n / 256));
    pass.setPipeline(this.p.ef_watch_end); pass.setBindGroup(0, this.bg.ef_watch_end); pass.dispatchWorkgroups(1);
  }
  /** Water the feed has evaporated (since the sheet was made or last fixed), summed in double precision. */
  async edgeEvaporated() {
    if (!this.efOn) return 0;
    const v = new Float32Array(await this.readWords('EFS', this.n * 16)); let t = 0;
    for (let i = 3; i < v.length; i += 4) t += v[i];
    return t;
  }

  // ---- the CPU step's boxes, their hollow fill and the film's levelling (film-level-wgsl.mjs, film-level-host.mjs) ----
  /** Its buffers: the boxes always (the slide reads each box's fill); the levelling's per-cell fields while levelling is on. */
  lvAlloc(on) {
    const d = this.device, B = this.b, size = levelBuffers(this.w, this.h, this.n, this.ntiles, on);
    const mk = (bytes, usage = 0) => d.createBuffer({ size: Math.max(16, bytes), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST | usage });
    for (const k of B.LVX ? ['LVA', 'LVB', 'LVF', 'LVP'] : Object.keys(size)) { B[k]?.destroy(); B[k] = mk(size[k], k === 'LVI' ? GPUBufferUsage.INDIRECT : 0); }
    this.lvBig = on; this.lv ??= levelBudget(this.ntiles); this.lv.tracksWrites = true;
    if (this.maxLvSubs && this.lv.subs > this.maxLvSubs) this.lv.subs = this.maxLvSubs;
    if (this.bg) for (const name of Object.keys(this.bg)) if (name.startsWith('lv_')) this.bg[name] = d.createBindGroup({ layout: this.bgl[name], entries: this.uses[name].map(binding => ({ binding, resource: { buffer: this.bufFor(this.names[binding]) } })) });
  }
  lvMm(o = this.o) { return o.mmPerCell > 0 ? o.mmPerCell : (this.mmPerCell > 0 ? this.mmPerCell : 0.3); }
  /** pipeline `name` with the levelling's overrides */
  lvPipe(name, constants) {
    // by the overrides object first (film-level-host.mjs makes each once): no key is built for a dispatch
    const byName = this.lvPipes ??= new Map(), seen = byName.get(name) ?? byName.set(name, new Map()).get(name), hit = seen.get(constants);
    if (hit) return hit;
    const useFixed = this.o.fixedBed > 0 && this._pipeBase?.fixedBedEntries.has(name);
    const allConst = useFixed ? { ...constants, FIXED_BED: 1 } : constants;
    const key = `${name}#${JSON.stringify(allConst)}`;
    if (!this.p[key]) {
      const store = this._pipeBase?.extraP;
      this.p[key] = store?.[key] ?? this.device.createComputePipeline({ label: key, layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.bgl[name]] }), compute: { module: this.module, entryPoint: name, constants: allConst } });
      if (store) store[key] = this.p[key];
    }
    seen.set(constants, this.p[key]); return this.p[key];
  }
  /** One step's boxes and levelling, encoded after the step's tile list. */
  lvEncode(pass) {
    if (!this.lv || !this.b?.LVX) return;   // (a sheet stood up without its buffers, as the scheduling tests make one)
    const tiles = this.persistent ? this.workers : Math.max(1, Math.min(this.cap, this.ntiles));
    if (this.lv.since === 0) this.lv.epoch = this.epoch; else if (this.lv.epoch !== this.epoch) this.lv.epoch = -1;
    encodeLevel((name, groups, constants = null, indirectOffset) => {
      pass.setPipeline(constants ? this.lvPipe(name, constants) : this.p[name]); pass.setBindGroup(0, this.bg[name]);
      if (indirectOffset === undefined) pass.dispatchWorkgroups(groups);
      else pass.dispatchWorkgroupsIndirect(this.b.LVI, indirectOffset);
    }, this.o, this.lvMm(), this.lv, tiles);
  }
  /** The levelling's budgets brought up to what the last steps needed (film-level-host.mjs adaptLevel). */
  async lvAdapt(status) {
    if (!this.b?.LVS) return;
    const v = status ?? new Uint32Array(await this.readWords('LVS', 48));
    this.device.queue.writeBuffer(this.b.LVS, 12, new Uint32Array(9));
    const changed = adaptLevel(this.lv, v, this.lv.epoch !== this.epoch);
    let clamped = false;
    if (this.maxLvSubs) {
      if (this.lv.subs > this.maxLvSubs) { this.lv.subs = this.maxLvSubs; clamped = true; }
      if (this.lv.regimes) for (const r of Object.values(this.lv.regimes)) if (r.subs > this.maxLvSubs) r.subs = this.maxLvSubs;
    }
    if (changed || clamped) this.setOptions({});
  }
  /** The levelling's counts since the sheet was made (the most CG iterations and substeps a step used, the solves and
   *  boxes that got less than they needed), and the budgets now. */
  levelStats() { const { iters, subs, boxes, total, lightSteps } = this.lv ?? {}; return { ...(total ?? {}), lightSteps, budget: { iterations: iters, subs, boxes } }; }

  bufFor(name) { return name === 'u' ? this.b.U : name === 'rc' ? this.b.RC : name === 'PACK' ? this.pack() : this.b[name]; }
  pack() { return this.b.PACK ?? (this.b.PACK = this.device.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE })); }

  /** Uniform values for the options and pigments. dt changes between dry()'s phases: call again with { dt }. */
  setOptions(o) {
    this.flushStrokes();
    const { device: d } = this, sheet = this, u = new ArrayBuffer(UBYTES), U32 = new Uint32Array(u), F32 = new Float32Array(u);
    const edgeBefore = this.ef && edgeRefreshKey(this, this.o, this.poreTime);
    this.o = { ...this.o, ...o }; o = this.o;
    if (o.edgeLag !== undefined) this.efStrokeLag = o.edgeLag;
    if (o.edgeLagMaxDt !== undefined) this.efLagMaxDt = o.edgeLagMaxDt;
    if (this.b?.EF && (o.edgeEvap > 0) !== !!this.efOn && typeof d.createBuffer === 'function') this.efAlloc(o.edgeEvap > 0);
    if (this.b?.LVX && levelOn(o) && !this.lvBig) this.lvAlloc(true);
    const set = (k, v) => { const i = UOFF[k] / 4; if (UF.find(x => x[0] === k)[1] === 'u') U32[i] = v; else F32[i] = v; };
    set('w', this.w); set('h', this.h); set('n', this.n); set('tw', this.tw); set('th', this.th); set('ntiles', this.ntiles); set('K', this.K);
    set('p3', this.resident ? (this.persistent ? 2 : 1) : 0); set('cap', this.cap); set('hasTop', this.hasTop ? 1 : 0); set('holdOn', Number.isFinite(o.hold ?? Infinity) ? 1 : 0);
    const requestedDt = o.dt ?? 1;
    if (!Number.isFinite(requestedDt) || requestedDt < 0) throw new RangeError('dt must be finite and nonnegative');
    this.timeChunks = timeChunks(requestedDt, this.chunkDt);
    const dt = requestedDt / this.timeChunks, sub = { ...o, dt };
    if (this.ef) {
      // Keep the existing geometry-poll cadence after large dt jumps, independently of the solver budgets.
      if (this.ef.lastDt !== undefined && dt >= 4 && dt > 2 * this.ef.lastDt) this.ef.batch = 1;
      this.ef.lastDt = dt;
      const ef = this.ef, key = dt <= 0.25 ? 'stroke' : dt <= 1.25 ? 'level' : 'fast';
      if (ef.regime !== key) {
        const regimes = ef.regimes ??= {};
        if (ef.regime) regimes[ef.regime] = { rounds: ef.rounds, recent: ef.recent };
        const budget = regimes[key] ??= { rounds: key === 'stroke' ? 4 : key === 'level' ? 12 : 24, recent: [] };
        Object.assign(ef, budget); ef.regime = key;
      }
    }
    if (this.lv) {
      selectLevelRegime(this.lv, dt, this.ntiles);
      if (this.maxLvSubs && this.lv.subs > this.maxLvSubs) this.lv.subs = this.maxLvSubs;
    }
    this.flowTime = flowTime(sheet, sub); this.poreTime = poreTime(sheet, sub);
    if (this.ef && edgeBefore !== edgeRefreshKey(this, o, this.poreTime)) this.ef.stale = true;
    const fraction = this.flowTime.fraction;
    Object.entries({
      dt, evap: o.evap, edgeEvap: o.edgeEvap, edgeWidth: o.edgeWidth, capE: o.edgeWidth + 1, absorb: o.absorb, film: o.film, flow: o.flow * fraction, ff: o.fibreFlow ?? 0.6,
      flowDepth: o.flowDepth ?? 0.12, diffuse: Math.min(0.25, Math.max(0, o.diffuse * fraction)), cd: o.carryDepth ?? 0.08, settle: o.settle, liftDepth: o.liftDepth ?? 0.15,
      rewetLift: o.rewetLift, granFill: o.granFill ?? 0, holdCap: Number.isFinite(o.hold ?? Infinity) ? o.hold : 0, slide: slideRate(o.slide ?? 0, sheet.paper.mmPerCell), slideFill: o.slideFill ?? 1,
      capStep: this.poreTime.fraction, capEps: o.capEps, capDelta: o.capDelta, sizing: o.sizing ?? SIZING, wickFilter: o.wickFilter ?? 0.2,
      wetEps: o.wetEps, paperDry: o.paperDry, capSigma: o.capSigma, spill: o.spill, spillHeight: o.spillHeight, dampEase: o.dampEase, pinning: o.pinning ?? 0, pinFibre: o.pinFibre ?? 0,
      enclose: o.encloseEase ?? 0, slideCap: o.slideCap ?? 0, holeFill: o.holeFill ?? 0, padB: this.workers, filmDiff: Math.max(0, (o.filmDiffuse ?? 0) * fraction), filmDepth: o.filmDepth ?? 0.03,
      padC: ENV.GPU_SPARSE_TIGHT === '0' || ENV.GPU_STEP === 'old' || o.edgeWidth + 1 > 7 || this.poreTime.iters > TILE ? 0 : 1, holeSpan: o.holeSpan ?? 0, mar: (o.marangoni ?? 0) * fraction, slope: o.slope ?? 0,
      mmPerCell: o.mmPerCell > 0 ? o.mmPerCell : (this.mmPerCell > 0 ? this.mmPerCell : (this.paper?.mmPerCell > 0 ? this.paper.mmPerCell : 0.3)),
      edgeFlowDepth: o.edgeFlowDepth ?? 0.06,
      ...levelUniforms(o, dt, this.lvMm?.(o) ?? 0.3, this.lv ?? levelBudget()),
      poreHalo: Math.max(1, Math.ceil(this.poreTime.iters / TILE)), poreReach: Math.max(2, this.poreTime.iters),
      toothLo: this.paper?.toothLo ?? 0, toothSpan: this.paper?.toothSpan ?? 0, hollowUnit: hollowUnitOf(this.paper), groundPhys: this.paper?.zUm ? 1 : 0,
    }).forEach(([k, v]) => set(k, v));
    const base = UF.length;
    const gran = o.gran ?? 1, scour = o.scour ?? 0;
    (this.pigments ?? []).forEach((p, k) => {
      const gg = p.gamma * gran, mob = p.wick ?? Math.max(0.05, Math.min(0.9, 1 - p.gamma));
      F32.set([gg, (p.rho / p.omega) * o.lift * o.looseLift, scour / p.omega, gg > 0 ? reposeStep(o.repose ?? 0, sheet.paper.mmPerCell) / gg : 0], base + k * 4);
      F32.set([settleSpeed(p) * (o.settle ?? 1), p.omega, p.floc ?? 0, mob], base + 64 + k * 4);
      F32.set([settleDiffusion(p) * (o.settle ?? 1), grainDrag(settleSpeed(p)), 0, 0], base + 144 + k * 4);   // pc: diffusion, slide drag (independent of settle); after kl (16 u32)
    });
    set('nAct', this.act.length); this.act.forEach((k, a) => { U32[UF.length + 128 + a] = k; });
    d.queue.writeBuffer(this.b.U, 0, u);
  }
  /** The pigments that may hold mass (bit k of `mask`): the per-pigment kernels work on these alone. */
  setAct(mask) {
    const list = []; for (let k = 0; k < this.K; k++) if ((mask >>> k) & 1) list.push(k);
    if (list.length === this.act.length && list.every((k, a) => k === this.act[a])) return;
    this.act = list; this.setOptions({});
  }

  /** Copy a whole CPU sheet to the GPU. */
  upload(sheet) {
    if (this.lv) this.lv.light = false;   // written: no light levelling from here (see lvWritten)
    this.paper = sheet.paper; this.mmPerCell = sheet.paper?.mmPerCell > 0 ? sheet.paper.mmPerCell : 0.3;
    const { device: d, b: B, n, K, w, h } = this, put = (buf, arr, off = 0) => d.queue.writeBuffer(buf, off, arr);
    const u32 = a => { const o = new Uint32Array(n); for (let i = 0; i < n; i++) o[i] = a[i]; return o; };
    put(B.W, sheet.W); put(B.S, sheet.s); put(B.M, u32(sheet.M)); put(B.EVER, u32(sheet.ever));
    this.resistMask = sheet.resist ? Uint8Array.from(sheet.resist) : null; this.writeResist();
    for (let k = 0; k < K; k++) { put(B.G, sheet.G[k], k * n * 4); put(B.P, sheet.P[k], k * n * 4); put(B.D, sheet.D[k], k * n * 4); }
    this.hasTop = sheet.layers.length > 0;
    if (this.hasTop) { const top = sheet.layers[sheet.layers.length - 1]; for (let k = 0; k < K; k++) put(B.TOP, top[k], k * n * 4); }
    if (this.o.fixedBed > 0) {
      const bed = sheet.fixedBedLower ?? new Float32Array(n);
      if (!sheet.fixedBedLower) for (const layer of sheet.layers.slice(0,-1)) for (const plane of layer) for (let i=0;i<n;i++) bed[i] += plane[i];
      put(B.DEP, bed, n * 8);
    }
    this.setOptions({});
    // wet tiles: any cell wet or holding pore water
    const fl = new Uint32Array(2 * this.ntiles + 1), cap = sheet.paper.capacity;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x; if (sheet.M[i] || sheet.s[i] > 0.02 * cap[i]) fl[((y / TILE) | 0) * this.tw + ((x / TILE) | 0)] = 1; }
    if (this.resident) for (let t = 0; t < this.ntiles; t++) if (fl[t]) fl[this.ntiles + fl[2 * this.ntiles]++] = t;
    put(B.FLAGS2, fl);
    put(B.FLAGS2, new Uint32Array(this.ntiles), (5 * this.ntiles + 3) * 4);
    if (this.resident) {
      const dirty = new Uint32Array(3 * this.ntiles + 2), top = sheet.layers.at(-1);
      for (let i = 0; i < n; i++) {
        let any = !!(sheet.ever[i] || sheet.M[i] || sheet.s[i]);
        for (let k = 0; k < K && !any; k++) any = !!(sheet.G[k][i] || sheet.P[k][i] || sheet.D[k][i] || top?.[k][i]);
        if (any) dirty[Math.floor(Math.floor(i / w) / 16) * this.tw + Math.floor((i % w) / 16)] = 1;
      }
      for (let t = 0; t < this.ntiles; t++) if (dirty[t]) dirty[this.ntiles + dirty[3 * this.ntiles]++] = t;
      put(B.FLAGS2, dirty, (2 * this.ntiles + 1) * 4);
    }
    if (this.efOn) {
      const v = new Float32Array(4 * n); if (sheet.edgePending?.length === n) for (let i = 0; i < n; i++) v[4 * i + 2] = sheet.edgePending[i];
      put(B.EFS, v); this.ef.stale = true;
    }
    this.gpuAhead = false; this.epoch++; this.knownDry = false;
  }

  /** Encode `steps` steps into one compute pass. */
  encodeSteps(enc, steps, measure = false) { const pass = this.timestamps.begin(enc, 'encodeSteps'); this.stepsInPass(pass, steps, measure); pass.end(); }
  stepsInPass(pass, steps, measure = false) {
    const o = this.o, K = this.K, B = this.b;
    if (o.dt === 0) return;
    steps *= this.timeChunks;
    const flowIters = this.flowTime.iters, poreIters = this.poreTime.iters;
    const nD = this.cap;
    const go = (name, indirectOffset = 0, dispatch = null) => { if (indirectOffset === 12 && !this.act.length) return; pass.setPipeline(this.p[name] ?? this.pipe(name)); pass.setBindGroup(0, this.bg[name]); if (dispatch) pass.dispatchWorkgroups(...dispatch); else if (this.persistent && indirectOffset < 24) pass.dispatchWorkgroups(this.workers, indirectOffset === 12 ? this.act.length : 1); else if (this.resident) pass.dispatchWorkgroupsIndirect(B.ARGS, indirectOffset); else pass.dispatchWorkgroups(nD, indirectOffset ? this.act.length : 1); };
    const pores = fused => {
      for (let p = 0; p < poreIters; p++) {
        if (fused) go('cap_sp'); else { go('cap_s'); go('cap_p', 12); }
        if (p + 1 < poreIters) go('cap_commit');
      }
    };
    const nT = Math.ceil(this.ntiles / 64);
    // The next step consumes the frontier, but only observations need wet counts/max W.
    const fuseStep = !!this.b.W && ENV.GPU_FUSE_FACES !== '0' && ENV.GPU_FUSE_WETSCAN !== '0';
    const finish = last => {
      const scan = measure && last;
      if (scan && this.p.p5c_wetscan) go('p5c_wetscan');
      else if (!scan && fuseStep && this.p.p5c_wetfrontier) go('p5c_wetfrontier');
      else { go('p5c'); go(scan ? 'wetscan' : 'wetfrontier'); }
      this.wetCountersDirty = !scan;
    };
    // Once M is empty, no wet front can form without a stamped source. Keep
    // capillary transport and pore drying, but skip the surface-only passes.
    if (this.resident && this.dryS?.dampOnly) {
      for(let s=0;s<steps;s++) {
        if (SPARSE_ALL) go('sparse_all',0,[1]); else { go('sparse_start',0,[1]); go('sparse_build',24); go('tiles_args',0,[1]); }
        pores(ENV.GPU_STEP !== 'old' && o.edgeWidth + 1 <= 7);
        go('p5a'); finish(s === steps - 1);
      }
      return;
    }
    // the fused step (18 dispatches a step; its edge region holds edgeWidth up to 6); GPU_STEP=old: the 29-dispatch step
    if (!(ENV.GPU_STEP === 'old') && o.edgeWidth + 1 <= 7) {
      for (let s = 0; s < steps; s++) {
        this.efEncode(pass);
        if (this.resident && SPARSE_ALL) go('sparse_all', 0, [1]); else { if (this.resident) { go('sparse_start', 0, [1]); go('sparse_build', 24); } else { go('tiles_prep', 0, [nT]); go('tiles_build', 0, [nT]); } go('tiles_args', 0, [1]); }
        this.lvEncode?.(pass);
        go('edge_phase1');
        for (let it = 0; it < flowIters; it++) {
          if (ENV.GPU_FUSE_FACES !== '0') go('faces_pflux'); else { go('faces_wsc'); go('pflux_sc'); }
          const fusedApply = it === 0 ? 'apply_f0_p3a_dep' : 'apply_f1_p3a_dep';
          if (it === flowIters - 1 && fuseStep && this.p[fusedApply]) go(fusedApply);
          else go(it === 0 ? 'apply_f0' : 'apply_f1');
        }
        if (!(flowIters > 0 && fuseStep && this.p[flowIters === 1 ? 'apply_f0_p3a_dep' : 'apply_f1_p3a_dep'])) go('p3a_dep');
        if ((o.slide ?? 0) > 0) {
          go('slide_out_all');
          // Pore catch reads EVER; fusing with slide application would exceed Metal's ten storage buffers.
          go('slide_apply_all');
        }
        pores(true);
        if (fuseStep && this.p.p5ab) go('p5ab'); else { go('p5a'); go('p5b'); }
        finish(s === steps - 1); if (s === steps - 1) this.efWatch(pass);
      }
      return;
    }
    for (let s = 0; s < steps; s++) {
      this.efEncode(pass);
      if (this.resident) { go('sparse_start', 0, [1]); go('sparse_build', 24); } else { go('tiles_prep', 0, [nT]); go('tiles_build', 0, [nT]); } go('tiles_args', 0, [1]);
      this.lvEncode?.(pass);
      go('phase1');
      for (let it = 0; it < flowIters; it++) {
        go('faces'); go('wsc'); if (K) { go('pflux_k', 12); go('ppout', 12); }
        go(it === 0 ? 'apply_w0' : 'apply_w1'); if (K) go('apply_g', 12);
      }
      go('p3a');
      if ((o.slide ?? 0) > 0) { go('dep_k'); go('slide_out', 12); go('slide_apply', 12); }
      pores(false); go('p5a'); go('p5b'); finish(s === steps - 1); if (s === steps - 1) this.efWatch(pass);
    }
  }

  /**
   * Lay one planned stroke: the brush's steps in order, the sheet's flow after each step the plan flags (a count of flows
   * in the step record's word 15), then the lift-off. `data` is the plan (Float32Array, ints bitcast), `planFloats` the
   * floats before the steps, `rect` the box the stroke can touch. Returns the floats before the steps as they stand
   * after it (header, hairs, belly) for the brush to take back.
   */
  async strokePrefixDiagnostic(data,info,request) {
    if(ENV.GPU_STROKE_PREFIX_CHECK!=='1')throw Error('Stroke-prefix diagnostic disabled');
    return runStrokePrefixDiagnostic(this,data,info,request);
  }
  async runSectionStroke(data, info) {
    if (this.pipelinesReady) await this.pipelinesReady;
    this.sectionBrush ??= new SectionBrushGpu(this, PRELUDE, { asyncPipelines: this.asyncPipelines });
    return this.sectionBrush.run(data, info);
  }
  async runStroke(data, { planFloats, nSteps, sp, s0, rect, lift, cont, h0, slot, seq, state, restore }) {
    if (this.ef) { this.ef.stale = true; this.ef.batch = 1; }   // paint laid here can move the edge feed's footprint
    const done = this.strokeEncoding?.(data, nSteps, sp, s0);
    try {
      if (this.batch && slot !== undefined) return await this.queueStroke(data, { planFloats, nSteps, sp, s0, rect, lift, cont, h0, slot, seq, state, restore });
      return await this.runStrokeNow(data, { planFloats, nSteps, sp, s0, rect, lift, cont, h0 }, done);
    } finally { done?.(); }
  }
  /**
   * With the edge feed on, a stroke whose plan runs the sheet's flow between its steps is laid in parts: before each flow
   * the brush's deposit and the flows so far are submitted, and the feed's geometry made again where the wet outline moved
   * (efMidStroke), as the CPU sheet's edgeFeed finds its footprint at the start of every step. `this.encoding` holds the
   * next message (the worker waits for it) until the stroke's last part is submitted. Returns the release, or null when
   * the stroke is laid in one go.
   */
  strokeEncoding(data, nSteps, sp, s0) {
    if (!this.efOn) return null;
    const U = new Uint32Array(data.buffer, data.byteOffset, data.length);
    let flows = false; for (let s = 0; s < nSteps && !flows; s++) flows = U[s0 + s * sp + 6] > 0;
    if (!flows) return null;
    let release; this.encoding = new Promise(r => { release = r; });
    return () => { this.encoding = null; release(); };
  }
  /** Whether a mid-stroke flow may reuse the current edge-feed geometry under GPU_EDGE_LAG (matching efSteps). */
  efCanLag() {
    if (!this.efOn || !this.ef) return false;
    const efLag = this.efStrokeLag ?? EF_STROKE_LAG, maxDt = this.efLagMaxDt ?? 0.25;
    return (this.o.dt ?? 0.1) <= maxDt && efLag > 0 && this.ef.count > 0
      && ((this.ef.steps ?? 0) - (this.ef.madeAt ?? -Infinity)) < efLag;
  }
  /** Before a flow inside a stroke: has the wet outline moved since the feed's geometry was made? Then make it again. */
  async efMidStroke() {
    if (!this.ef.stale) {
      const st = new Uint32Array(await this.readWords('EFB', 20));
      if (st[4]) this.ef.stale = true;
    }
    if (this.ef.stale) {
      await this.efRefresh();
      this.ef.madeAt = this.ef.steps ?? 0;
    }
  }
  async runStrokeNow(data, { planFloats, nSteps, sp, s0, rect, lift, cont, h0 }, split) {
    if (this.lv) this.lv.light = false;   // written: no light levelling from here (see lvWritten)
    const d = this.device, U32 = new Uint32Array(data.buffer, data.byteOffset, data.length);
    if (data.length > this.SB) throw new Error('GpuSheet: the stroke plan is too long');
    // A stroke that carries straight on from the last one leaves the generator's two words (22, 23) as that one left them,
    // and, with cont 2, the hairs, belly and pool (words h0 up to s0) too.
    const wr = (from, to) => { if (to > from) d.queue.writeBuffer(this.b.BSTR, from * 4, data, from, to - from); };
    if (cont === 2) { wr(0, 22); wr(24, h0); wr(s0, data.length); }
    else if (cont === 1) { wr(0, 22); wr(24, data.length); }
    else wr(0, data.length);
    this.bumpFor(rect); this.gpuAhead = true;
    if (globalThis.GPU_PROF) return this.runStrokeProf(data, { planFloats, nSteps, sp, s0, lift });
    let enc = d.createCommandEncoder(), pass = this.timestamps.begin(enc, 'runStroke');
    const run = () => { pass.setPipeline(this.p[data[35]>0?'stroke_run_full':'stroke_run']); pass.setBindGroup(0, this.bg.stroke_run); pass.dispatchWorkgroups(1); };
    for (let s = 0; s < nSteps; s++) {
      const flows = U32[s0 + s * sp + 6];
      if (!flows && s < nSteps - 1) continue;
      run();
      if (flows && split) {
        this.efWatch(pass); pass.end(); d.queue.submit([enc.finish()]);
        await this.efMidStroke();
        enc = d.createCommandEncoder(); pass = this.timestamps.begin(enc, 'runStroke');
      }
      for (let q = 0; q < flows; q++) this.stepsInPass(pass, 1);
    }
    if (lift) { pass.setPipeline(this.p.stroke_end); pass.setBindGroup(0, this.bg.stroke_end); pass.dispatchWorkgroups(1); }
    pass.end();
    // the brush's state (header, hairs, belly) is copied to a staging buffer behind the stroke and read when it lands
    const bytes = planFloats * 4, rb = d.createBuffer({ size: Math.max(16, bytes), usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    enc.copyBufferToBuffer(this.b.BSTR, 0, rb, 0, bytes);
    d.queue.submit([enc.finish()]);
    this.readCountLater(false);
    if (globalThis.GPU_CAP_DEBUG) { const c = await this.counters({ wet: false }); if (c[4]) console.error(`gpu: a step in a stroke saw ${c[4]} active tiles with room for ${this.cap}`); d.queue.writeBuffer(this.b.CTR, 16, new Uint32Array([0])); }
    await rb.mapAsync(GPUMapMode.READ, 0, bytes);
    const out = new Float32Array(rb.getMappedRange(0, bytes).slice(0)); rb.destroy(); return out;
  }

  // Uploads live in the command stream, so a later plan cannot overwrite BSTR before
  // an earlier dispatch reads it. Brush results stay in a GPU ring until requested.
  async queueStroke(data, info) {
    if (this.lv) this.lv.light = false;   // written: no light levelling from here (see lvWritten)
    if (this.ef) { this.ef.stale = true; this.ef.batch = 1; }   // paint laid here can move the edge feed's footprint
    const { planFloats, nSteps, sp, s0, rect, lift, cont, h0, slot, seq, state, restore } = info, split = !!this.encoding;
    if (data.length > this.SB || planFloats > 6144) throw new Error('stroke exceeds GPU slot');
    const d = this.device, U = new Uint32Array(data.buffer, data.byteOffset, data.length);
    const bytes = data.byteLength, align = Math.ceil(bytes / 4) * 4, cap = 8 * 1024 * 1024;
    if ((this.batchBytes ?? 0) + align > cap && this.batchEncoder) this.flushStrokes();
    let src, off = 0;
    if (d.queue.writeBuffer && align <= cap) {
      src = this.batchStaging ??= d.createBuffer({ size: cap, usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
      off = this.batchBytes ?? 0; d.queue.writeBuffer(src, off, data);
    } else {
      src = d.createBuffer({ size: bytes, usage: GPUBufferUsage.COPY_SRC, mappedAtCreation: true });
      new Float32Array(src.getMappedRange()).set(data); src.unmap(); this.batchItems.push(src);
    }
    let enc = this.batchEncoder ??= d.createCommandEncoder();
    if(restore!==undefined) {
      const prev=this.brushSlots.get(restore); if(!prev) throw new Error('missing resident brush');
      enc.copyBufferToBuffer(prev.buffer,22*4,this.b.BSTR,22*4,8);
      if(cont===2) enc.copyBufferToBuffer(prev.buffer,h0*4,this.b.BSTR,h0*4,(s0-h0)*4);
    }
    const cp = (a,b) => { if (b>a) enc.copyBufferToBuffer(src,off+a*4,this.b.BSTR,a*4,(b-a)*4); };
    if (cont === 2) { cp(0,22); cp(24,h0); cp(s0,data.length); }
    else if (cont === 1) { cp(0,22); cp(24,data.length); }
    else cp(0,data.length);
    const serial=data[34]>0 && ENV.GPU_METERED_SERIAL!=='0';
    const kernel=(serial?'stroke_metered':'stroke_run')+(data[35]>0?'_full':'');
    let pass = this.timestamps.begin(enc, serial?'meteredStroke':'queueStroke');
    for (let s=0;s<nSteps;s++) {
      const flows=U[s0+s*sp+6]; if (!flows && s<nSteps-1) continue;
      pass.setPipeline(this.p[kernel]); pass.setBindGroup(0,this.bg[kernel]); pass.dispatchWorkgroups(1);
      // with the edge feed on, the batch is submitted before each flow and the feed's geometry brought up to date (runStroke)
      if (flows && split) { this.efWatch(pass); pass.end(); await this.efMidStroke(); enc = this.batchEncoder ??= d.createCommandEncoder(); pass = this.timestamps.begin(enc, serial?'meteredStroke':'queueStroke'); }
      if (flows) this.stepsInPass(pass,flows);
    }
    if(lift) { pass.setPipeline(this.p.stroke_end); pass.setBindGroup(0,this.bg.stroke_end); pass.dispatchWorkgroups(1); }
    pass.end();
    const saved = this.brushBuffer(state, planFloats * 4);
    enc.copyBufferToBuffer(this.b.BSTR,0,saved.buffer,0,planFloats*4);
    Object.assign(saved,{seq,bytes:planFloats*4});
    this.batchCount=(this.batchCount??0)+1; this.batchBytes=(this.batchBytes??0)+align;
    this.epoch++; this.knownDry=false; this.gpuAhead=true;
    if(this.batchCount>=32 || this.batchBytes>=8*1024*1024) this.flushStrokes();
    return null;
  }
  brushBuffer(state, bytes) {
    let saved = this.brushSlots.get(state);
    if (!saved || saved.buffer.size < bytes) {
      // Keep an old buffer alive until commands restoring it have been submitted.
      if (saved) this.batchItems.push(saved.buffer);
      saved = { buffer: this.device.createBuffer({ size: Math.max(16, bytes), usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST }) };
      this.brushSlots.set(state, saved);
    }
    return saved;
  }
  flushStrokes() {
    if(!this.batchEncoder) return;
    const retired = this.batchItems;
    this.device.queue.submit([this.batchEncoder.finish()]); this.batchEncoder=null;
    this.batchItems=[]; this.batchCount=0; this.batchBytes=0;
    if (retired.length) {
      const done = typeof this.device.queue?.onSubmittedWorkDone === 'function' ? this.device.queue.onSubmittedWorkDone() : null;
      if (done && typeof done.finally === 'function') done.finally(() => { for (const b of retired) b.destroy(); });
      else for (const b of retired) b.destroy();
    }
  }
  async brushState(state,seq) {
    this.flushStrokes();
    const item=this.brushSlots.get(state);
    if(!item || item.seq!==seq) throw new Error('stale GPU brush slot');
    const readbacks = this.brushReadbacks ??= new BrushReadbacks(this.device);
    return readbacks.read(item.buffer, item.bytes);
  }

  // GPU_PROF: the same stroke with the brush's runs and the flows between them submitted and waited for one at a time, so the
  // GPU's time splits into brush and flow (each submit adds its own small latency to both)
  async runStrokeProf(data, { planFloats, nSteps, sp, s0, lift }) {
    if (this.lv) this.lv.light = false;   // written: no light levelling from here (see lvWritten)
    if (this.ef) { this.ef.stale = true; this.ef.batch = 1; }   // paint laid here can move the edge feed's footprint
    const d = this.device, U32 = new Uint32Array(data.buffer, data.byteOffset, data.length), P = globalThis.GPU_PROF;
    const book = (k, t, n = 1) => { const e = P[k] ??= { ms: 0, n: 0 }; e.ms += performance.now() - t; e.n += n; };
    const one = async (fn) => { const enc = d.createCommandEncoder(), pass = this.timestamps.begin(enc, 'runStrokeProf'); fn(pass); pass.end(); d.queue.submit([enc.finish()]); await d.queue.onSubmittedWorkDone(); };
    let brushSteps = 0, last = 0; P._lastBrushMs = 0;
    for (let s = 0; s < nSteps; s++) {
      const flows = U32[s0 + s * sp + 6];
      if (!flows && s < nSteps - 1) continue;
      let t = performance.now();
      await one(pass => { pass.setPipeline(this.p[data[35]>0?'stroke_run_full':'stroke_run']); pass.setBindGroup(0, this.bg.stroke_run); pass.dispatchWorkgroups(1); });
      P._lastBrushMs += performance.now() - t; book('brush', t, s + 1 - last); brushSteps += s + 1 - last; last = s + 1;
      if (flows) { t = performance.now(); await one(pass => this.stepsInPass(pass, flows)); book('strokeFlow', t, flows); const e = P.strokeFlowTiles ??= { ms: 0, n: 0 }; e.n += flows * this.cap; }
    }
    { // by the brush's hair count: where the brush's time goes (cells from the plan's cell block: a table of lanes + 1 words a step, two words a cell)
      const lanes = U32[0], cells = (U32[33] - U32[31] - nSteps * (lanes + 1)) / 2, b = lanes <= 16 ? 'h16' : lanes <= 32 ? 'h32' : lanes <= 64 ? 'h64' : lanes <= 128 ? 'h128' : 'hbig';
      const e = (P.brushBy ??= {})[b] ??= { ms: 0, steps: 0, cells: 0, n: 0 }; e.ms += P._lastBrushMs ?? 0; e.steps += nSteps; e.cells += cells; e.n++;
    }
    const t = performance.now(), bytes = planFloats * 4, rb = d.createBuffer({ size: Math.max(16, bytes), usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const enc = d.createCommandEncoder();
    if (lift) { const pass = this.timestamps.begin(enc, 'runStrokeProf'); pass.setPipeline(this.p.stroke_end); pass.setBindGroup(0, this.bg.stroke_end); pass.dispatchWorkgroups(1); pass.end(); }
    enc.copyBufferToBuffer(this.b.BSTR, 0, rb, 0, bytes); d.queue.submit([enc.finish()]);
    this.readCountLater(false);
    await rb.mapAsync(GPUMapMode.READ, 0, bytes); book('strokeEnd', t);
    const out = new Float32Array(rb.getMappedRange(0, bytes).slice(0)); rb.destroy(); return out;
  }

  /** Lay planned splats, the flows between them where the plan says, and return the brush's water left ([W]). */
  async runSplat(data, info) {
    if (this.lv) this.lv.light = false;   // written: no light levelling from here (see lvWritten)
    if (this.ef) { this.ef.stale = true; this.ef.batch = 1; }   // paint laid here can move the edge feed's footprint
    if (this.batch) return this.queueSplat(data, info);
    const { nRec, offRec, flowsBefore, rect } = info;
    this.flushStrokes();
    const d = this.device, U32 = new Uint32Array(data.buffer, data.byteOffset, data.length);
    if (data.length > this.SB) throw new Error('GpuSheet: the splat plan is too long');
    d.queue.writeBuffer(this.b.BSTR, 0, data);
    this.bumpFor(rect); this.gpuAhead = true;
    const enc = d.createCommandEncoder(), pass = this.timestamps.begin(enc, 'runSplat');
    for (let q = 0; q < flowsBefore; q++) this.stepsInPass(pass, 1);
    for (let s = 0; s < nRec; s++) {
      const flows = U32[offRec + 6 * s + 5];
      if (!flows && s < nRec - 1) continue;
      pass.setPipeline(this.p.splat_run); pass.setBindGroup(0, this.bg.splat_run); pass.dispatchWorkgroups(1);
      for (let q = 0; q < flows; q++) this.stepsInPass(pass, 1);
    }
    pass.end();
    const rb = d.createBuffer({ size: 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    enc.copyBufferToBuffer(this.b.BSTR, 0, rb, 0, 16); d.queue.submit([enc.finish()]);
    this.readCountLater(false);
    await rb.mapAsync(GPUMapMode.READ); const out = new Float32Array(rb.getMappedRange().slice(0)); rb.unmap(); rb.destroy();
    return new Float32Array([out[3]]);
  }

  queueSplat(data, { nRec, offRec, flowsBefore, state, restore, seq }) {
    if (this.lv) this.lv.light = false;   // written: no light levelling from here (see lvWritten)
    if (this.ef) { this.ef.stale = true; this.ef.batch = 1; }   // paint laid here can move the edge feed's footprint
    if (data.length > this.SB) throw new Error('GpuSheet: the splat plan is too long');
    const d = this.device, words = new Uint32Array(data.buffer, data.byteOffset, data.length);
    const bytes = data.byteLength, align = Math.ceil(bytes / 4) * 4, cap = 8 * 1024 * 1024;
    if ((this.batchBytes ?? 0) + align > cap && this.batchEncoder) this.flushStrokes();
    let src, off = 0;
    if (d.queue.writeBuffer && align <= cap) {
      src = this.batchStaging ??= d.createBuffer({ size: cap, usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
      off = this.batchBytes ?? 0; d.queue.writeBuffer(src, off, data);
    } else {
      src = d.createBuffer({ size: bytes, usage: GPUBufferUsage.COPY_SRC, mappedAtCreation: true });
      new Float32Array(src.getMappedRange()).set(data); src.unmap(); this.batchItems.push(src);
    }
    const enc = this.batchEncoder ??= d.createCommandEncoder();
    enc.copyBufferToBuffer(src, off, this.b.BSTR, 0, data.byteLength);
    if (restore !== undefined) {
      const prev = this.brushSlots.get(restore); if (!prev) throw new Error('missing resident splat brush');
      enc.copyBufferToBuffer(prev.buffer, 12, this.b.BSTR, 12, 4);
    }
    const pass = this.timestamps.begin(enc, 'queueSplat');
    if (flowsBefore) this.stepsInPass(pass, flowsBefore);
    for (let s = 0; s < nRec; s++) {
      const flows = words[offRec + 6 * s + 5];
      if (!flows && s < nRec - 1) continue;
      pass.setPipeline(this.p.splat_run); pass.setBindGroup(0, this.bg.splat_run); pass.dispatchWorkgroups(1);
      if (flows) this.stepsInPass(pass, flows);
    }
    pass.end();
    const saved = this.brushBuffer(state, 16);
    enc.copyBufferToBuffer(this.b.BSTR, 0, saved.buffer, 0, 16);
    Object.assign(saved, { seq, bytes: 16 });
    this.batchCount = (this.batchCount ?? 0) + 1; this.batchBytes = (this.batchBytes ?? 0) + align;
    this.epoch++; this.knownDry = false; this.gpuAhead = true;
    if (this.batchCount >= 32 || this.batchBytes >= 8 * 1024 * 1024) this.flushStrokes();
    return null;
  }

  setCap(cap) {
    this.cap = ENV.GPU_FULLCAP ? this.ntiles : Math.max(1, Math.min(this.ntiles, Math.ceil(cap)));
    this.device.queue.writeBuffer(this.b.U, UOFF.cap, new Uint32Array([this.cap]));
  }
  // Direct dispatches are cheaper than indirect ones (Dawn validates indirect arguments with an extra pass), so the host
  // sizes them from the last tile count it read back, with room for growth; the shader flags an undersized dispatch.
  noteCount(count) {
    this.lastCount = count;
    const want = count * 1.5 + 16 + 3 * Math.sqrt(count);
    this.setCap(this.hold > 0 ? Math.max(this.cap, want) : want);
  }
  // `canDry` false: the count only sizes the next dispatches. Read at a brush stroke, it predates paint laid past the
  // stroke's last flow step, so "nothing wet" there must not skip later steps.
  readCountLater(canDry = true) {
    if (this.resident) return;
    if (this.pending) return; if (canDry) this.measureWetCounters(); this.pending = true;
    const d = this.device, rb = this.cbuf ?? (this.cbuf = d.createBuffer({ size: 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }));
    const enc = d.createCommandEncoder(); enc.copyBufferToBuffer(this.b.CTR, 0, rb, 0, 16); d.queue.submit([enc.finish()]);
    const epoch = this.epoch;
    rb.mapAsync(GPUMapMode.READ).then(() => { const v = new Uint32Array(rb.getMappedRange(0, 16).slice(0)); rb.unmap(); this.pending = false; if (this.hold > 0) this.hold--; this.noteCount(v[0]); if (canDry && v[1] === 0 && epoch === this.epoch) this.knownDry = true; }, () => { this.pending = false; });
  }
  /** Apply edge-feed & levelling status words returned from the GPU, adapting rounds from recent observed demand. */
  async applyEdgeStatus(st) {
    this.efForced = st[2];
    if (st[3] > 0) this.device.queue.writeBuffer(this.b.EFB, 12, new Uint32Array([0]));
    if (st.length > 5) await this.lvAdapt(st.subarray(5));
    const prevBatch = this.ef.batch ?? 1;
    const maxBatch = this.dryS?.fast ? Math.max(EF_BATCH, 50) : EF_BATCH;
    if (st[4]) { this.ef.stale = true; this.ef.batch = 1; } else this.ef.batch = Math.min(maxBatch, 2 * prevBatch);
    const ef = this.ef, keys = [...(ef.pendingRegimes ?? [])];
    if (!keys.length && ef.regime) keys.push(ef.regime);
    const tune = (budget, key, shrink) => {
      const floor = key === 'stroke' ? 4 : key === 'level' ? 12 : key === 'fast' ? 24 : ef.count > 4096 ? 8 : 1;
      if (st[3] > 0.75 * budget.rounds && budget.rounds < EF_RMAX) {
        budget.rounds = Math.min(EF_RMAX, Math.max(floor, Math.ceil(1.5 * st[3])));
        budget.recent = [];
      }
      if (shrink && st[3] > 0) {
        (budget.recent ??= []).push(st[3]);
        if (budget.recent.length > 4) budget.recent.shift();
        if (budget.recent.length === 4) budget.rounds = Math.min(budget.rounds, Math.max(floor, Math.ceil(1.5 * Math.max(...budget.recent))));
      }
    };
    if (!keys.length) tune(ef, null, true);
    for (const key of keys) tune(key === ef.regime ? ef : ef.regimes[key], key, keys.length === 1);
    ef.pendingRegimes?.clear();
    this.ef.statusFresh = true;
    return prevBatch;
  }
  /**
   * Steps with the edge feed on: its geometry is brought up to date before each chunk of each step, as the CPU sheet finds
   * its boxes and footprint at the start of each (step() alone, which cannot wait for a readback, keeps the last geometry).
   */
  async efSteps(steps, measure = false, { deferSubmit = false } = {}) {
    this.flushStrokes();
    // Inside the fast-mode stroke-lag window (EF_STROKE_LAG > 0) geometry is not refreshed anyway: submit without
    // stalling the GPU queue on a synchronous readEdgeStatus round trip or whole-sheet ef_watch scan.
    // Count lag in physical 0.1s step-equivalents and never lag across long ramped steps (dt > 0.25), so a wash's
    // post-stroke settle wait refreshes its full pinned-edge geometry promptly.
    const efLag = this.efStrokeLag ?? EF_STROKE_LAG, maxDt = this.efLagMaxDt ?? 0.25;
    const stepWeight = Math.max(1, Math.round((this.o.dt ?? 0.1) / 0.1));
    if (!measure && steps > 0 && efLag > 0 && (this.o.dt ?? 0.1) <= maxDt && this.ef.count > 0 && (this.ef.steps ?? 0) - (this.ef.madeAt ?? -Infinity) < efLag) {
      const remLag = efLag - ((this.ef.steps ?? 0) - (this.ef.madeAt ?? -Infinity));
      const k = Math.min(Math.floor(remLag / stepWeight) || 1, steps);
      this.ef.steps = (this.ef.steps ?? 0) + k * stepWeight;
      const enc = this.device.createCommandEncoder();
      this.efWatchSkip = true;
      try { this.encodeSteps(enc, k, false); } finally { this.efWatchSkip = false; }
      this.device.queue.submit([enc.finish()]);
      this.readCountLater(); this.gpuAhead = true;
      if (k === steps) return;
      steps -= k;
    }
    const batchCap = this.dryS?.fast ? Math.max(EF_BATCH, steps) : EF_BATCH;
    let batch;
    const minDryBatch = measure && this.dryS?.analyticTail ? 60 : 1;
    for (let done = 0; done < steps;) {
      const allowLag = !measure && (this.o.dt ?? 0.1) <= maxDt && efLag > 0 && this.ef.count > 0;
      const sinceMade = (this.ef.steps ?? 0) - (this.ef.madeAt ?? -Infinity);
      const lagLeft = allowLag ? Math.max(0, efLag - sinceMade) : 0;
      if (lagLeft > 0 && !batch) {
        const k = Math.min(Math.floor(lagLeft / stepWeight) || 1, steps - done);
        this.ef.steps = (this.ef.steps ?? 0) + k * stepWeight;
        this.ef.statusFresh = false;
        batch = this.device.createCommandEncoder();
        this.encodeSteps(batch, k, false);
        done += k;
        continue;
      }
      let prevBatch = this.ef.batch ?? 1, packedBits = null;
      const curLagging = allowLag && sinceMade < efLag;
      if (batch || !this.ef.statusFresh) {
        const packNow = this.ef.stale && !curLagging && Boolean(this.p?.ef_pack && this.b?.EFP);
        const res = await this.readEdgeStatus(batch, packNow ? { pack: true } : undefined);
        batch = undefined;
        const st = packNow ? res.st : res;
        if (packNow) packedBits = res.bits;
        prevBatch = await this.applyEdgeStatus(st);
      }
      const lagging = allowLag && (this.ef.steps ?? 0) - (this.ef.madeAt ?? -Infinity) < efLag;
      if (this.ef.stale && !lagging) {
        const changed = await this.efRefresh(packedBits);
        this.ef.madeAt = this.ef.steps ?? 0;
        if (changed === false && this.ef.batch === 1 && prevBatch >= 1) {
          this.ef.batch = Math.min(batchCap, 2 * prevBatch);
        }
      }
      const afterSince = (this.ef.steps ?? 0) - (this.ef.madeAt ?? -Infinity);
      const postLag = allowLag ? Math.max(0, Math.floor((efLag - afterSince) / stepWeight)) : 0;
      const stepBatch = Math.max(this.ef.batch, minDryBatch, postLag);
      const k = Math.min(stepBatch, steps - done); this.ef.steps = (this.ef.steps ?? 0) + k * stepWeight;
      this.ef.statusFresh = false;
      batch = this.device.createCommandEncoder();
      this.encodeSteps(batch, k, measure && done + k === steps); done += k;
    }
    if (deferSubmit) { this.gpuAhead = true; return batch ?? null; }
    if (batch) this.device.queue.submit([batch.finish()]);
    this.readCountLater(); this.gpuAhead = true;
    return null;
  }
  step(steps = 1, chunk = 20, measure = false) {
    this.flushStrokes();
    const limit = this.resident ? steps : chunk;
    for (let done = 0; done < steps;) {
      const enc = this.device.createCommandEncoder(), k = Math.min(limit, steps - done);
      this.encodeSteps(enc, k, done + k === steps && (measure || (!this.resident && !this.pending))); this.device.queue.submit([enc.finish()]); done += k;
    }
    this.readCountLater(); this.gpuAhead = true;
  }
  /**
   * Advance `steps` steps: the active tile count is read back every `chunk` steps and sizes the
   * next chunk, as dry() does. A bare step(n) never yields, so its readback cannot land and every step of a long batch would
   * dispatch for the whole sheet (about 1.1 ms a step on an empty one). Short batches take the plain path.
   */
  async advance(steps, chunk = 25) {
    if (this.efOn) { await this.efSteps(steps); return; }
    await this.lvAdapt?.();
    if (this.resident) { this.step(steps, chunk); return; }
    if (this.knownDry) return; // nothing wet and nothing written since: a step changes nothing (the CPU sheet returns early too)
    if (steps <= chunk) { this.step(steps, chunk); return; }
    for (let done = 0; done < steps; done += chunk) {
      this.step(Math.min(chunk, steps - done), chunk);
      const c = await this.counters(); this.noteCount(c[0]); await this.lvAdapt?.();
      if (globalThis.GPU_PROF) { const f = globalThis.GPU_PROF.advanceTiles ??= { ms: 0, n: 0 }; f.n += Math.min(chunk, steps - done) * c[0]; }
      if (c[1] === 0) { this.knownDry = true; return; }
    }
  }
  async idle() { this.flushStrokes(); await this.device.queue.onSubmittedWorkDone(); await this.lvAdapt?.(); }

  // Both solvers report on the same completed work. Copy their status together after the
  // preceding batch, before the host chooses the next batch length or changes either budget.
  // With `pack: true`, also dispatch ef_pack and read EFP in the same submit/map (saving a GPU wait).
  async readEdgeStatus(batch, { pack = false } = {}) {
    const d = this.device, level = this.lvBig && levelOn(this.o), statusBytes = level ? 68 : 20;
    const efpBytes = pack ? Math.ceil(this.n / 8) * 4 : 0, bytes = statusBytes + efpBytes;
    const key = pack ? 'EDGE_PACK_RB' : 'EDGE_STATUS_RB';
    const make = () => d.createBuffer({ size: Math.max(68, bytes), usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const cached = !pack ? (this.b[key] ??= make()) : (this.b[key]?.size >= bytes ? this.b[key] : (this.b[key]?.destroy?.(), this.b[key] = make()));
    const rb = cached.mapState === 'unmapped' ? cached : make();
    try {
      const enc = batch ?? d.createCommandEncoder();
      if (pack) {
        const p = enc.beginComputePass();
        p.setPipeline(this.p.ef_pack); p.setBindGroup(0, this.bg.ef_pack); p.dispatchWorkgroups(Math.ceil(this.n / 2048)); p.end();
      }
      enc.copyBufferToBuffer(this.b.EFB, 0, rb, 0, 20);
      if (enc.clearBuffer) enc.clearBuffer(this.b.EFB, 12, 4);
      if (level) enc.copyBufferToBuffer(this.b.LVS, 0, rb, 20, 48);
      if (pack) enc.copyBufferToBuffer(this.b.EFP, 0, rb, statusBytes, efpBytes);
      d.queue.submit([enc.finish()]);
      await rb.mapAsync(GPUMapMode.READ, 0, bytes);
      const words = new Uint32Array(rb.getMappedRange(0, bytes).slice(0));
      return pack ? { st: words.subarray(0, statusBytes / 4), bits: words.subarray(statusBytes / 4) } : words;
    } finally {
      if (rb !== cached) rb.destroy();
      else if (rb.mapState === 'mapped') rb.unmap();
    }
  }

  /** Fold dry chunk counters, optional surface-level pass, edge status and level status into one submit & map. */
  async readDryChunk(batch, { needLevel = false, readEdge = false, readLevel = false, quietCheck = false } = {}) {
    const d = this.device, enc = batch ?? d.createCommandEncoder();
    if (needLevel) {
      enc.clearBuffer(this.b.CTR, 8, 4);
      const pass = this.timestamps.begin(enc, 'dry-level');
      pass.setPipeline(this.p.level_k); pass.setBindGroup(0, this.bg.level_k);
      if (this.persistent) pass.dispatchWorkgroups(this.workers); else pass.dispatchWorkgroupsIndirect(this.b.ARGS, 0);
      pass.end();
    }
    if (quietCheck) {
      enc.clearBuffer(this.b.CTR, 48, 4);
      const pass = this.timestamps.begin(enc, 'quiet-dry-check');
      pass.setPipeline(this.p.quiet_dry_probe); pass.setBindGroup(0, this.bg.quiet_dry_probe);
      pass.dispatchWorkgroups(Math.ceil(this.n / 256)); pass.end();
    }
    const bytes = 32 + (readEdge ? 20 : 0) + (readLevel ? 48 : 0) + (quietCheck ? 4 : 0);
    const make = () => d.createBuffer({ size: 104, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const cached = this.b.DRY_CHUNK_RB ??= make();
    const rb = cached.mapState === 'unmapped' ? cached : make();
    try {
      enc.copyBufferToBuffer(this.b.CTR, 0, rb, 0, 32);
      let off = 32;
      if (readEdge) {
        enc.copyBufferToBuffer(this.b.EFB, 0, rb, off, 20);
        enc.clearBuffer(this.b.EFB, 12, 4);
        if (this.ef) this.ef.clearedPeak = true;
        off += 20;
      }
      if (readLevel) enc.copyBufferToBuffer(this.b.LVS, 0, rb, off, 48);
      if (quietCheck) enc.copyBufferToBuffer(this.b.CTR, 48, rb, bytes - 4, 4);
      d.queue.submit([enc.finish()]);
      await rb.mapAsync(GPUMapMode.READ, 0, bytes);
      const words = new Uint32Array(rb.getMappedRange(0, bytes).slice(0));
      const c = words.subarray(0, 8);
      const edge = readEdge ? words.subarray(8, 13) : null;
      const level = readLevel ? words.subarray(readEdge ? 13 : 8, (readEdge ? 13 : 8) + 12) : null;
      return { c, edge, level, quietBlocked: quietCheck ? words.at(-1) : undefined };
    } finally {
      if (rb !== cached) rb.destroy();
      else if (rb.mapState === 'mapped') rb.unmap();
    }
  }

  async readWords(name, byteLength, offset = 0, encoder = null) {
    this.flushStrokes();
    const d = this.device, rb = d.createBuffer({ size: Math.max(16, byteLength), usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    try {
      const enc = encoder ?? d.createCommandEncoder(); enc.copyBufferToBuffer(this.b[name], offset, rb, 0, byteLength); d.queue.submit([enc.finish()]);
      await rb.mapAsync(GPUMapMode.READ); return rb.getMappedRange().slice(0);
    } finally { rb.destroy(); }
  }
  /** [active tile count of the last step, wet tile count after it, largest face depth difference (if level_k ran)] */
  // one staging buffer kept for it: a dry reads the counters every 25 steps
  async counters({ wet = true } = {}) {
    this.flushStrokes();
    if (wet) this.measureWetCounters();
    if (this.ctrBusy) return new Uint32Array(await this.readWords('CTR', 32));
    const d = this.device, rb = this.ctrRb ?? (this.ctrRb = d.createBuffer({ size: 32, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }));
    this.ctrBusy = true;
    try {
      const enc = d.createCommandEncoder(); enc.copyBufferToBuffer(this.b.CTR, 0, rb, 0, 32); d.queue.submit([enc.finish()]);
      await rb.mapAsync(GPUMapMode.READ); const out = new Uint32Array(rb.getMappedRange().slice(0)); rb.unmap(); return out;
    } finally { this.ctrBusy = false; }
  }

  // TL/ARGS still describe the last simulated step. Repeated reads reuse its
  // measurement; the frontier was already rebuilt separately for subsequent flow.
  measureWetCounters() {
    if (!this.wetCountersDirty) return;
    const enc = this.device.createCommandEncoder();
    enc.clearBuffer(this.b.CTR, 4, 4);
    enc.clearBuffer(this.b.CTR, 24, 8);
    const pass = this.timestamps.begin(enc, 'wet-counters');
    pass.setPipeline(this.p.wetmeasure); pass.setBindGroup(0, this.bg.wetmeasure);
    if (this.persistent) pass.dispatchWorkgroups(this.workers);
    else if (this.resident) pass.dispatchWorkgroupsIndirect(this.b.ARGS, 0);
    else pass.dispatchWorkgroups(this.cap);
    pass.end(); this.device.queue.submit([enc.finish()]);
    this.wetCountersDirty = false;
  }

  /** Copy the GPU state back into a CPU sheet (fields the step changes). */
  async download(sheet) {
    await this.lvAdapt?.();
    this.flushStrokes();
    const { n, K } = this;
    const top = this.hasTop && sheet.layers.length ? sheet.layers[sheet.layers.length - 1] : null;
    const planes = [['W', [sheet.W]], ['S', [sheet.s]], ['M', [sheet.M]], ['EVER', [sheet.ever]],
      ['G', sheet.G], ['P', sheet.P], ['D', sheet.D], ...(top ? [['TOP', top]] : [])];
    const bytes = n * 4 * (4 + K * (top ? 4 : 3));
    if (bytes <= Math.min(this.device.limits.maxBufferSize, 128 * 1024 * 1024)) {
      if (!this.snapshotRb || this.snapshotRb.size < bytes) {
        this.snapshotRb?.destroy();
        this.snapshotRb = this.device.createBuffer({ size: Math.max(16, bytes), usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
      }
      const rb = this.snapshotRb;
      try {
        const enc = this.device.createCommandEncoder(); let offset = 0;
        for (const [name, fields] of planes) {
          const size = fields.length * n * 4;
          enc.copyBufferToBuffer(this.b[name], 0, rb, offset, size); offset += size;
        }
        this.device.queue.submit([enc.finish()]);
        await rb.mapAsync(GPUMapMode.READ, 0, bytes);
        const data = rb.getMappedRange(0, bytes); offset = 0;
        for (const [name, fields] of planes) {
          const ArrayType = name === 'M' || name === 'EVER' ? Uint32Array : Float32Array;
          for (const field of fields) { field.set(new ArrayType(data, offset, n)); offset += n * 4; }
        }
      } catch (error) {
        rb.destroy(); this.snapshotRb = null; throw error;
      } finally { if (this.snapshotRb === rb && rb.mapState === 'mapped') rb.unmap(); }
    } else {
      const f32 = async (name, k = 0) => new Float32Array(await this.readWords(name, n * 4, k * n * 4));
      const u32 = async name => new Uint32Array(await this.readWords(name, n * 4));
      sheet.W.set(await f32('W')); sheet.s.set(await f32('S'));
      const M = await u32('M'), E = await u32('EVER'); for (let i = 0; i < n; i++) { sheet.M[i] = M[i]; sheet.ever[i] = E[i]; }
      for (let k = 0; k < K; k++) { sheet.G[k].set(await f32('G', k)); sheet.P[k].set(await f32('P', k)); sheet.D[k].set(await f32('D', k)); }
      if (top) for (let k = 0; k < K; k++) top[k].set(await f32('TOP', k));
    }
    // the feed's unmet demand is the sheet's state (edge-feed.mjs), carried with it
    if (this.efOn) { const v = new Float32Array(await this.readWords('EFS', n * 16)), p = sheet.edgePending?.length === n ? sheet.edgePending : (sheet.edgePending = new Float64Array(n)); let t = 0; for (let i = 0; i < n; i++) { p[i] = v[4 * i + 2]; t += p[i]; } sheet.edgeDemandPending = t; }
    sheet.wetDirty = 1; this.gpuAhead = false;
  }

  planes() { return 4 + 3 * this.K; }
  ensurePack(area) {
    const need = area * this.planes() * 4;
    if (this.b.PACK && this.b.PACK.size >= need) return;
    if (this.b.PACK) this.b.PACK.destroy();
    // a storage binding's size must be a multiple of 4 bytes: need * 1.5 is not when the rectangle's area times the planes is odd
    this.b.PACK = this.device.createBuffer({ size: Math.ceil(Math.max(need * 1.5, 1 << 20) / 4) * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
    for (const name of ['pack_rect', 'unpack_rect']) this.bg[name] = this.device.createBindGroup({ layout: this.bgl[name], entries: this.uses[name].map(binding => ({ binding, resource: { buffer: this.bufFor(this.names[binding]) } })) });
  }
  rectPass(enc, name, [x0, y0, rw, rh]) {
    const pass = this.timestamps.begin(enc, 'rectPass'); pass.setPipeline(this.p[name]); pass.setBindGroup(0, this.bg[name]);
    pass.dispatchWorkgroups(Math.ceil(rw / 16), Math.ceil(rh / 16)); pass.end();
  }
  /** Read a rectangle [x0, y0, w, h] into packed planes: W, s, M, ever, G[K], P[K], D[K]. */
  async readRect(rect) {
    this.flushStrokes();
    const [x0, y0, rw, rh] = rect, area = rw * rh, bytes = area * this.planes() * 4, d = this.device;
    this.ensurePack(area); d.queue.writeBuffer(this.b.RC, 0, new Uint32Array([x0, y0, rw, rh]));
    const rb = this.rb && this.rb.size >= bytes ? this.rb : (this.rb?.destroy(), this.rb = d.createBuffer({ size: Math.ceil(Math.max(bytes * 1.5, 1 << 20) / 4) * 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }));
    const enc = d.createCommandEncoder(); this.rectPass(enc, 'pack_rect', rect); enc.copyBufferToBuffer(this.b.PACK, 0, rb, 0, bytes); d.queue.submit([enc.finish()]);
    await rb.mapAsync(GPUMapMode.READ, 0, bytes); const out = new Float32Array(rb.getMappedRange(0, bytes).slice(0)); rb.unmap(); return out;
  }
  async readRects(rects, mask) {
    this.flushStrokes();
    this.rectTransfer ??= new RectTransfer(this.device);
    return this.rectTransfer.read(this, rects, mask);
  }
  async readPigmentCells(k,cells) {
    this.flushStrokes();this.pigmentCells ??= new PigmentCells(this.device);
    return this.pigmentCells.read(this,k,cells);
  }
  writePigmentCells(k,cells,data,rect) {
    if(this.lv)this.lv.light=false;
    if(this.ef){this.ef.stale=true;this.ef.batch=1;}
    this.flushStrokes();this.pigmentCells ??= new PigmentCells(this.device);
    const enc=this.pigmentCells.write(this,k,cells,data);
    this.device.queue.writeBuffer(this.b.RC,0,new Uint32Array(rect));
    this.rectPass(enc,'mark_rect',rect);
    this.device.queue.submit([enc.finish()]);this.bumpFor(rect);
  }
  /** Observation only: packed W/s plus required wet-recipient M, no pigment/layer read or simulator arithmetic. */
  async readPaperGate(indices, full = false) {
    this.flushStrokes();this.paperGate ??= new PaperGate(this.device);
    return this.paperGate.read(this,indices,full);
  }
  async readPaperRects(rects) {
    this.flushStrokes();
    this.paperReadback ??= new PaperReadback(this.device);
    return this.paperReadback.read(this, rects);
  }
  async readPaperRect(rect) { return this.readPaperRects([rect]); }
  /** Write packed planes back (the layout readRect returns) and flag the tiles that hold water. */
  async ensureUploadMetadata() {
    if (this.b.UPLOAD_META) return;
    if (ENV.GPU_DEMAND_READBACK === '0') throw new Error('GPU demand readback is disabled');
    if (this.demandSetup) return this.demandSetup;
    this.demandSetupCount=(this.demandSetupCount??0)+1;
    this.demandSetup=(async()=>{
      const generation=this.allocationGeneration,B=this.b,d=this.device,name='upload_metadata_rect',info=analyse(this.demandShaderSource),kind=Object.fromEntries(info.decl.map(x=>[x.binding,x.kind]));
      const use=[0,...info.uses(name).filter(b=>b!==0)];
      const buffer=d.createBuffer({size:16,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC|GPUBufferUsage.COPY_DST});
      try {
        const module=d.createShaderModule({code:this.demandShaderSource});
        const layout=d.createBindGroupLayout({entries:use.map(binding=>({binding,visibility:GPUShaderStage.COMPUTE,buffer:{type:kind[binding]==='uniform'?'uniform':kind[binding]==='storage, read'?'read-only-storage':'storage'}}))});
        const descriptor={label:name,layout:d.createPipelineLayout({bindGroupLayouts:[layout]}),compute:{module,entryPoint:name}};
        const pipeline=await d.createComputePipelineAsync(descriptor);
        if(this.allocationGeneration!==generation||this.b!==B||this.device!==d)throw new Error('GPU demand metadata allocation changed during setup');
        B.UPLOAD_META=buffer;
        const group=d.createBindGroup({layout,entries:use.map(binding=>({binding,resource:{buffer:this.bufFor(this.names[binding])}}))});
        this.uses[name]=use;this.bgl[name]=layout;this.p[name]=pipeline;this.bg[name]=group;
      }catch(error){if(B.UPLOAD_META===buffer)delete B.UPLOAD_META;buffer.destroy();throw error;}
    })();
    return this.demandSetup;
  }
  async uploadMetadata(rect) {
    await this.ensureUploadMetadata();
    this.flushStrokes();
    const d = this.device;
    d.queue.writeBuffer(this.b.RC, 0, new Uint32Array(rect));
    const enc = d.createCommandEncoder();
    enc.clearBuffer(this.b.UPLOAD_META);
    this.rectPass(enc, 'upload_metadata_rect', rect);
    d.queue.submit([enc.finish()]);
    // synchronous by design; the counter buffer is not reused
    const words = new Uint32Array(await this.readWords('UPLOAD_META', 8));
    return { mask: words[0], signedZero: words[1] !== 0 };
  }
  writeRect(rect, packed, logicalRect = null) {
    if (this.lv) this.lv.light = false;   // written: no light levelling from here (see lvWritten)
    if (this.ef) { this.ef.stale = true; this.ef.batch = 1; }   // paint laid here can move the edge feed's footprint
    this.flushStrokes();
    const d = this.device;
    if (rect) {
      this.ensurePack(rect[2] * rect[3]); d.queue.writeBuffer(this.b.RC, 0, new Uint32Array(rect)); d.queue.writeBuffer(this.b.PACK, 0, packed);
      const enc = d.createCommandEncoder(); this.rectPass(enc, 'unpack_rect', rect); d.queue.submit([enc.finish()]);
    }
    if (logicalRect) {
      // the host changed only the payload: mark the logical rectangle's dirty and wet tiles without copying the rest
      d.queue.writeBuffer(this.b.RC, 0, new Uint32Array(logicalRect));
      const enc = d.createCommandEncoder(); this.rectPass(enc, 'mark_rect', logicalRect); d.queue.submit([enc.finish()]);
    }
    this.bumpFor(logicalRect ?? rect);
  }
  writeRects(rects, packed, logicalRect, mask) {
    if(this.lv)this.lv.light=false;
    if(this.ef){this.ef.stale=true;this.ef.batch=1;}
    this.flushStrokes();this.rectTransfer ??= new RectTransfer(this.device);
    const enc=this.rectTransfer.write(this,rects,packed,mask);
    this.device.queue.writeBuffer(this.b.RC,0,new Uint32Array(logicalRect));
    this.rectPass(enc,'mark_rect',logicalRect);
    this.device.queue.submit([enc.finish()]);this.bumpFor(logicalRect);
  }
  /** Pull a rectangle of the GPU state into the CPU sheet. */
  async syncDown(sheet, rect) {
    const [x0, y0, rw, rh] = rect, a = rw * rh, K = this.K, p = await this.readRect(rect), w = sheet.w;
    for (let y = 0; y < rh; y++) {
      const o = (y0 + y) * w + x0, j = y * rw;
      sheet.W.set(p.subarray(j, j + rw), o); sheet.s.set(p.subarray(a + j, a + j + rw), o);
      for (let x = 0; x < rw; x++) { sheet.M[o + x] = p[2 * a + j + x]; sheet.ever[o + x] = p[3 * a + j + x]; }
      for (let k = 0; k < K; k++) {
        sheet.G[k].set(p.subarray((4 + k) * a + j, (4 + k) * a + j + rw), o); sheet.P[k].set(p.subarray((4 + K + k) * a + j, (4 + K + k) * a + j + rw), o); sheet.D[k].set(p.subarray((4 + 2 * K + k) * a + j, (4 + 2 * K + k) * a + j + rw), o);
      }
    }
    sheet.wetDirty = 1;
  }
  /** Push a rectangle of the CPU sheet to the GPU. */
  syncUp(sheet, rect) {
    const [x0, y0, rw, rh] = rect, a = rw * rh, K = this.K, p = new Float32Array(a * this.planes()), w = sheet.w;
    for (let y = 0; y < rh; y++) {
      const o = (y0 + y) * w + x0, j = y * rw;
      p.set(sheet.W.subarray(o, o + rw), j); p.set(sheet.s.subarray(o, o + rw), a + j);
      for (let x = 0; x < rw; x++) { p[2 * a + j + x] = sheet.M[o + x]; p[3 * a + j + x] = sheet.ever[o + x]; }
      for (let k = 0; k < K; k++) { p.set(sheet.G[k].subarray(o, o + rw), (4 + k) * a + j); p.set(sheet.P[k].subarray(o, o + rw), (4 + K + k) * a + j); p.set(sheet.D[k].subarray(o, o + rw), (4 + 2 * K + k) * a + j); }
    }
    this.writeRect(rect, p);
  }
  // lvWritten: each path that writes the sheet (paint, water, an upload) turns the levelling's light off at once, so not
  // even the flows encoded in the same pass as the write (a stroke's own flows, before its epoch is bumped) go light.
  bumpFor(rect) { this.epoch++; this.knownDry = false; this.hold = 3; this.setCap(this.cap + 1.2 * Math.ceil(rect[2] / 16 + 1) * Math.ceil(rect[3] / 16 + 1)); }

  async resetCounters(...words) { for (const i of words) this.device.queue.writeBuffer(this.b.CTR, i * 4, new Uint32Array([0])); }
  async surfaceLevel() {
    await this.resetCounters(2);
    const enc = this.device.createCommandEncoder();
    const p2 = this.timestamps.begin(enc, 'surfaceLevel'); p2.setPipeline(this.p.level_k); p2.setBindGroup(0, this.bg.level_k); if (this.persistent) p2.dispatchWorkgroups(this.workers); else p2.dispatchWorkgroupsIndirect(this.b.ARGS, 0); p2.end();
    this.device.queue.submit([enc.finish()]);
    const c = await this.counters({ wet: false }); return new Float32Array(c.buffer)[2];
  }
  /** GPU version of sheet.mjs dry(): same schedule (dt, level check every 25 steps, faster time once level). Returns steps taken. */
  async dry(max = 40000, O = this.o, params = {}) { this.dryBegin(max, O, params); await this.dryAdvance(); return this.dryEnd(); }
  // The same dry in parts, so a caller can look at the sheet part way (sheet.mjs dry with onStep): dryBegin, then dryAdvance(t)
  // as often as wanted (each runs until t steps have been taken, the sheet is dry or the limit is reached), then dryEnd. The
  // schedule's decisions fall at the same steps however it is split: the level check at multiples of 25 from `level` on and
  // at levelMax, the faster time from then on.
  dryBegin(max = 40000, O = this.o, { level = 60, levelMax = 4000, levelTol = 0.02, dt = 2, analyticTail = false, allowWet = false } = {}) {
    const oLevel = O.dt ?? 1; this.chunkDt = undefined; this.setOptions({ dt: oLevel });
    const levelPlan = analyticTail ? fastLevelPlan(oLevel, level, levelMax) : null;
    this.dryS = { analyticTail, every: levelEvery(analyticTail), levelPlan, allowWet, t: 0, fast: false, done: false, max, level, levelMax, levelTol, dt, oLevel, fastChunk:50,chunkOverride:ENV.GPU_FAST_DRY_CHUNK == null ? null : fastDryChunk(ENV.GPU_FAST_DRY_CHUNK),counterReads:0,counterReadMs:0,fastIterations:0,fastChunks:0 };
  }
  /** Returns { t, done }: steps taken so far, and whether the sheet was found dry (no step after that changes it). */
  async dryAdvance(until = Infinity) {
    const S = this.dryS; let nextSurface = null;
    while (S.t < S.max && S.t < until && !S.done) {
      const plan = until === Infinity ? S.levelPlan : null;
      const levelAt = plan ? plan.levelStep : S.level, levelMaxAt = plan ? plan.levelMaxStep : S.levelMax;
      if (!S.fast && !S.warmup && S.analyticTail && until === Infinity && S.t === S.every && S.lastCounters && S.lastEpoch === this.epoch) {
        S.warmup = thinDryWarmup(new Float32Array(S.lastCounters.buffer)[7], this.o.levelFloor, S.oLevel, S.level - S.t, this.o.wetEps);
        if (S.warmup) this.setOptions({ dt: S.warmup.dt });
      }
      if (!S.fast && S.warmup?.steps === 0) {
        S.fast = true; S.fastAt = S.t; S.fastBy = 'thin film'; this.chunkDt = S.warmup.tailChunkDt; this.setOptions({ dt: S.dt });
      }
      // the faster time once the surface is level, or once no wet cell holds surface water (the last steps read had no level
      // tile: the surface then measures only the paper's relief, which no step levels)
      const onCheck = plan && !S.warmup
        ? (S.t >= levelAt && (S.t >= levelMaxAt || (S.t - levelAt) % plan.postCheckEvery === 0))
        : (S.t >= levelAt && (S.t >= levelMaxAt || S.t % S.every === 0));
      if (!S.fast && onCheck && (S.t >= levelMaxAt || this.lv?.light || (nextSurface ?? await this.surfaceLevel()) < S.levelTol)) { S.fast = true; S.fastAt = S.t; S.fastBy = this.lv?.light ? 'no film' : 'level'; if (S.analyticTail) this.chunkDt = DRY_TAIL_CHUNK_DT; this.setOptions({ dt: S.dt }); }
      let stop = S.max;
      if (!S.fast) {
        if (S.warmup) stop = Math.min(stop, S.t + S.warmup.steps);
        else if (plan) {
          const seg = planStepAt(plan, S.t);
          if (seg) {
            if (this.o.dt !== seg.dt) this.setOptions({ dt: seg.dt });
            stop = Math.min(stop, seg.to);
          }
          if (S.t >= levelAt && S.t < levelMaxAt) {
            stop = Math.min(stop, S.t + plan.postCheckEvery - ((S.t - levelAt) % plan.postCheckEvery));
          }
        } else {
          if (S.analyticTail && until === Infinity && S.t === 0) stop = Math.min(stop, S.every);
          if (S.t < S.levelMax) stop = Math.min(stop, S.levelMax);
          stop = Math.min(stop, Math.max(Math.floor(S.t / S.every) * S.every + S.every, Math.ceil(S.level / S.every) * S.every));
        }
      } else {
        S.fastChunk = S.chunkOverride ?? adaptiveFastDryChunk(S, this.ntiles, S.lastEpoch === this.epoch ? this.o : undefined);
        // Absorption and pinned-edge loss can clear the surface well before
        // its uniform-evaporation horizon. Probe the first fast batch promptly;
        // a still-mobile film retains the ordinary adaptive budget afterwards.
        if (S.analyticTail && until === Infinity && this.o?.evap > 0 && S.chunkOverride == null && S.fastChunks === 0) S.fastChunk = Math.min(4, S.fastChunk);
        S.maxFastChunk = Math.max(S.maxFastChunk ?? 0, S.fastChunk);
        stop = Math.min(stop, S.t + S.fastChunk);
      }
      const chunk = Math.max(1, Math.min(stop, until) - S.t);
      const nextT = S.t + chunk;
      const nextCheck = plan && !S.warmup
        ? (nextT >= levelAt && nextT < levelMaxAt && (nextT - levelAt) % plan.postCheckEvery === 0)
        : (nextT >= levelAt && nextT < levelMaxAt && nextT % S.every === 0);
      const needLevel = this.resident && !S.fast && nextCheck;
      let c;
      if (this.resident && this.b?.CTR) {
        const useEf = this.efOn && !S.dampOnly;
        const readLevel = !S.dampOnly && this.lvBig && levelOn(this.o);
        let enc = null;
        if (useEf) enc = await this.efSteps(chunk, true, { deferSubmit: true });
        else { this.flushStrokes(); enc = this.device.createCommandEncoder(); this.encodeSteps(enc, chunk, true); this.gpuAhead = true; }
        S.t += chunk; if (S.fast) { S.fastIterations += chunk; S.fastChunks++; } else if (S.warmup) S.warmup.steps -= chunk;
        const readStarted = performance.now();
        const res = await this.readDryChunk(enc, { needLevel, readEdge: useEf, readLevel, quietCheck: S.analyticTail && until === Infinity });
        S.quietBlocked = res.quietBlocked;
        c = res.c; S.counterReads++; S.counterReadMs += performance.now() - readStarted; this.noteCount(c[0]);
        S.lastWetCounter = c[1];
        if (res.edge) {
          const combined = res.level ? Uint32Array.from([...res.edge, ...res.level]) : res.edge;
          await this.applyEdgeStatus(combined);
        } else if (res.level) {
          await this.lvAdapt?.(res.level);
        }
      } else {
        if (this.efOn) await this.efSteps(chunk, true); else this.step(chunk, 25, true);
        S.t += chunk; if (S.fast) { S.fastIterations += chunk; S.fastChunks++; } else if (S.warmup) S.warmup.steps -= chunk;
        if (needLevel) this.encodeLevel();
        const readStarted = performance.now(); c = await this.counters(); S.counterReads++; S.counterReadMs += performance.now() - readStarted; this.noteCount(c[0]);
        S.lastWetCounter = c[1]; if (!this.efOn) await this.lvAdapt?.();
      }
      nextSurface=needLevel?new Float32Array(c.buffer)[2]:null;S.lastCounters=c;S.lastEpoch=this.epoch;
      if (globalThis.GPU_PROF) { const P = globalThis.GPU_PROF, e = P.drySteps ??= { ms: 0, n: 0 }; e.n += chunk; const f = P.dryTiles ??= { ms: 0, n: 0 }; f.n += chunk * c[0]; }
      if (globalThis.DRY_TRACE) console.error(`dry t=${S.t} count=${c[0]} wet=${c[1]} cap=${this.cap} ${(performance.now() - (this._t0 ??= performance.now())).toFixed(0)}ms`);
      if (ENV.DRY_TRACE2) (S.hist??=[]).push(S.t+":"+c[0]+":"+c[1]+":"+new Float32Array(c.buffer)[7].toExponential(1));
      if (this.resident && c[6] === 0 && ENV.GPU_DAMP !== '0') { if(!S.dampOnly) S.dampAt=S.t; S.dampOnly = true; }
      if (S.analyticTail && until === Infinity && c[6] === 0 && c[7] === 0 && (S.quietBlocked === undefined ? await finishQuietDryTail(this) : S.quietBlocked === 0)) {
        if (S.quietBlocked === 0) this.evaporateInPlace(true);
        c[1] = 0; c[6] = 0; c[7] = 0; S.lastEpoch = this.epoch; S.done = true;
        S.analyticTailUsed = true;
        if (globalThis.GPU_PROF) { const entry = globalThis.GPU_PROF.quietDryTail ??= {ms:0,n:0}; entry.n++; }
      }
      if (c[1] === 0) S.done = true;
    }
    return { t: S.t, done: S.done };
  }
  /** sheet.mjs evaporateInPlace: the water left stands where it is and dries there (a dry past its limit, sent with allowWet). */
  evaporateInPlace(poresOnly = false) {
    const e = this.device.createCommandEncoder(), pass = this.timestamps.begin(e, 'quiet-dry-tail');
    const name = poresOnly ? 'quiet_pore_tail' : 'quiet_dry_tail';
    pass.setPipeline(this.p[name]); pass.setBindGroup(0, this.bg[name]); pass.dispatchWorkgroups(Math.ceil(this.n / 256)); pass.end();
    const clear = this.timestamps.begin(e, 'quiet-dry-clear');
    clear.setPipeline(this.p.quiet_dry_clear); clear.setBindGroup(0, this.bg.quiet_dry_clear); clear.dispatchWorkgroups(Math.ceil(this.n / 256)); clear.end();
    this.device.queue.submit([e.finish()]); this.epoch++;
  }
  /** level_k once the last step is done, its maximum into CTR[2] (SheetView pends it behind its batched steps). */
  encodeLevel(){const e=this.device.createCommandEncoder();e.clearBuffer(this.b.CTR,8,4);const pass=this.timestamps.begin(e,'dry-level');pass.setPipeline(this.p.level_k);pass.setBindGroup(0,this.bg.level_k);if(this.persistent)pass.dispatchWorkgroups(this.workers);else pass.dispatchWorkgroupsIndirect(this.b.ARGS,0);pass.end();this.device.queue.submit([e.finish()]);}
  async dryEnd() {
    const S = this.dryS; this.dryS = null;
    if (ENV.DRY_TRACE2) { const z=new Uint32Array(await this.readWords("CTR",64)); console.error(`CUM tileSteps=${z[8]} mTileSteps=${z[9]} steps=${z[10]} wetTileSteps=${z[11]}`); }
    if (ENV.DRY_TRACE2) console.error(`DRYT t=${S.t} fastAt=${S.fastAt} level=${S.level} levelMax=${S.levelMax} dt=${S.dt} tail=${S.analyticTail} tailUsed=${!!S.analyticTailUsed} adaptive=${!!S.adaptiveUsed} damp=${!!S.dampOnly} dampAt=${S.dampAt} cnt=${S.lastCounters?.[0]} hist=${(S.hist??[]).join(",")}`);
    let c;if(this.resident&&S.lastCounters&&S.lastEpoch===this.epoch)c=S.lastCounters;else{const readStarted=performance.now();c=await this.counters();S.counterReads++;S.counterReadMs+=performance.now()-readStarted;} this.lastStillWet = 0; if (c[1] !== 0) { if (!S.allowWet) throw new Error(`Sheet is still wet after dry() limit of ${S.max} steps`); this.lastStillWet = c[1]; this.evaporateInPlace(); }
    this.lastDryZero = !!(S.analyticTailUsed || c[1] !== 0);
    this.chunkDt = undefined; this.setOptions({ dt: S.oLevel });
    const m=this.dryTelemetry??(this.dryTelemetry={calls:0,counterReads:0,counterReadMs:0,fastIterations:0,fastChunks:0});m.calls++;m.counterReads+=S.counterReads;m.counterReadMs+=S.counterReadMs;m.fastIterations+=S.fastIterations;m.fastChunks+=S.fastChunks;m.fastChunk=S.fastChunk;m.maxFastChunk=Math.max(m.maxFastChunk??0,S.maxFastChunk??0);m.lastWetCounter=c[1];m.analyticTailCalls=(m.analyticTailCalls??0)+(S.analyticTailUsed?1:0);m.fastByNoFilm=(m.fastByNoFilm??0)+(S.fastBy==='no film'?1:0);m.levelSteps=(m.levelSteps??0)+(S.fastAt??S.t);
    return S.t;
  }
  /**
   * sheet.mjs fix(): pores into the deposit, then the deposit becomes the top dried layer. When there was a top layer its
   * final contents go to `topOut` (K planes of n floats). Returns { hadTop, pushed }.
   */
  async fix(topOut = null, topMask = undefined, deferTop = false, onBeforeOverwriteTop = null) {
    const d = this.device, enc = d.createCommandEncoder();
    // a fixed wash has no contact-line demand left (edge-feed.mjs resetEdgeFeed), and its footprint is gone
    if (this.efOn) {
      enc.clearBuffer(this.b.EFS);
      enc.clearBuffer(this.b.EFB, 12, 8);
      this.ef.count = 0; this.ef.boxes = 0; this.ef.key = null; this.ef.madeAt = -Infinity;
      this.ef.stale = true; this.ef.batch = 1; this.ef.statusFresh = true;
    }
    enc.clearBuffer(this.b.CTR, 12, 4);
    enc.clearBuffer(this.b.CTR, 20, 4);
    const pass = this.timestamps.begin(enc, 'fix');
    if (this.resident) { pass.setPipeline(this.p.fix_args); pass.setBindGroup(0, this.bg.fix_args); pass.dispatchWorkgroups(1); }
    pass.setPipeline(this.p.fix_a); pass.setBindGroup(0, this.bg.fix_a);
    if (this.resident) pass.dispatchWorkgroupsIndirect(this.b.ARGS, 36); else pass.dispatchWorkgroups(Math.ceil(this.w / 16), Math.ceil(this.h / 16)); pass.end();
    const rb = this.ctrRb ?? (this.ctrRb = d.createBuffer({ size: 32, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }));
    enc.copyBufferToBuffer(this.b.CTR, 0, rb, 0, 32);
    d.queue.submit([enc.finish()]);
    await rb.mapAsync(GPUMapMode.READ);
    const cf = new Uint32Array(rb.getMappedRange().slice(0));
    rb.unmap();
    if (cf[3] === 0) return { hadTop: false, pushed: false };
    this.topMask = cf[5]; // the pigments in the layer being fixed: all that is left on the sheet once it has dried
    const hadTop = this.hasTop;
    if (this.optical) {
      // Only resident fix_args prepares the sparse tile list and indirect dispatch.
      // Ordinary fix still archives a complete TOP layer; compose it in full.
      if (hadTop && this.opticalCount > 1) this.optical.append(this.b.TOP, this.resident ? {sparse:true,flags:this.b.FLAGS2,args:this.b.ARGS} : {});
      this.opticalCount++;
    }
    if (hadTop && onBeforeOverwriteTop) await onBeforeOverwriteTop();
    // the superseded layer's planes, only those of the pigments it holds (`topMask`, the link's; the others are zero)
    if (hadTop && topOut) await this.readTop(topOut, topMask);
    const e2 = d.createCommandEncoder();
    let archive = 0;
    if (hadTop && deferTop) {
      const ks = []; for (let k = 0; k < this.K; k++) if (topMask === undefined || (topMask >>> k) & 1) ks.push(k);
      const bytes = Math.max(16, ks.length * this.n * 4);
      const buffer = d.createBuffer({ size: bytes, usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
      ks.forEach((k, q) => e2.copyBufferToBuffer(this.b.TOP, k * this.n * 4, buffer, q * this.n * 4, this.n * 4));
      archive = ++this.archiveSequence; this.archives.set(archive, { buffer, ks });
    }
    const p2 = this.timestamps.begin(e2, 'fix');
    p2.setPipeline(this.p.fix_b); p2.setBindGroup(0, this.bg.fix_b);
    if (this.resident) p2.dispatchWorkgroupsIndirect(this.b.ARGS, 36); else p2.dispatchWorkgroups(Math.ceil(this.w / 16), Math.ceil(this.h / 16)); p2.end();
    if (this.resident) {
      // Copy only tile metadata, never full sheet fields. A temporary buffer is
      // needed because WebGPU does not allow copying a buffer onto itself.
      const tmp = this.fixQueue ??= d.createBuffer({ size: (this.ntiles + 1) * 4, usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
      e2.copyBufferToBuffer(this.b.FLAGS2, (4 * this.ntiles + 1) * 4, tmp, 0, this.ntiles * 4);
      e2.copyBufferToBuffer(this.b.FLAGS2, (5 * this.ntiles + 2) * 4, tmp, this.ntiles * 4, 4);
      e2.copyBufferToBuffer(tmp, 0, this.b.FLAGS2, (3 * this.ntiles + 1) * 4, this.ntiles * 4);
      e2.copyBufferToBuffer(tmp, this.ntiles * 4, this.b.FLAGS2, (5 * this.ntiles + 1) * 4, 4);
    }
    d.queue.submit([e2.finish()]);
    this.hasTop = true; this.setOptions({});
    return { hadTop, pushed: true, topMask: cf[5], archive };
  }
  /** Bring down an immutable lower layer only when a CPU consumer needs it. */
  async readArchive(id, out) {
    this.flushStrokes();
    const item = this.archives.get(id); if (!item) throw new Error(`Unknown GPU layer ${id}`);
    const d = this.device, bytes = item.buffer.size;
    const rb = d.createBuffer({ size: bytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const enc = d.createCommandEncoder(); enc.copyBufferToBuffer(item.buffer, 0, rb, 0, bytes); d.queue.submit([enc.finish()]);
    await rb.mapAsync(GPUMapMode.READ);
    const data = new Float32Array(rb.getMappedRange());
    item.ks.forEach((k, q) => out.set(data.subarray(q * this.n, (q + 1) * this.n), k * this.n));
    rb.unmap(); rb.destroy(); item.buffer.destroy(); this.archives.delete(id);
  }

  /** Read immutable layers in one bounded transfer, retaining their exact CPU contents. */
  async readArchives(ids, out) {
    this.flushStrokes();
    const items = ids.map(id => { const item = this.archives.get(id); if (!item) throw new Error("Unknown GPU layer " + id); return item; });
    const bytes = items.reduce((n, item) => n + item.ks.length * this.n * 4, 0);
    if (bytes) {
      const d = this.device, rb = d.createBuffer({ size: bytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      const enc = d.createCommandEncoder(); let offset = 0;
      for (const item of items) { const size = item.ks.length * this.n * 4; if (size) enc.copyBufferToBuffer(item.buffer, 0, rb, offset, size); offset += size; }
      d.queue.submit([enc.finish()]);
      await rb.mapAsync(GPUMapMode.READ); out.set(new Float32Array(rb.getMappedRange()));
      rb.unmap(); rb.destroy();
    }
    for (const id of ids) { this.archives.get(id).buffer.destroy(); this.archives.delete(id); }
  }

  /** One transfer for all requested top-layer planes, instead of a round trip per pigment. */
  async readTop(out, mask = undefined) {
    this.flushStrokes();
    const d = this.device, pb = this.n * 4, ks = [];
    for (let k = 0; k < this.K; k++) if (mask === undefined || (mask >>> k) & 1) ks.push(k);
    if (!ks.length) return;
    const bytes = ks.length * pb;
    if (!this.topRb || this.topRb.size < bytes) {
      this.topRb?.destroy();
      this.topRb = d.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    }
    const enc = d.createCommandEncoder();
    ks.forEach((k, q) => enc.copyBufferToBuffer(this.b.TOP, k * pb, this.topRb, q * pb, pb));
    d.queue.submit([enc.finish()]);
    await this.topRb.mapAsync(GPUMapMode.READ, 0, bytes);
    const data = new Float32Array(this.topRb.getMappedRange(0, bytes));
    ks.forEach((k, q) => out.set(data.subarray(q * this.n, (q + 1) * this.n), k * this.n));
    this.topRb.unmap();
  }

  /** Pack TOP rows into pigment-major regional planes. */
  async readTopRect(out, rect, mask = undefined) {
    this.flushStrokes();
    const [x0, y0, rw, rh] = rect;
    if (!rect.every(Number.isInteger) || x0 < 0 || y0 < 0 || rw < 1 || rh < 1 || x0 + rw > this.w || y0 + rh > this.h) throw new RangeError('invalid top rectangle');
    const d = this.device, a = rw * rh, ks = [];
    for (let k = 0; k < this.K; k++) if (mask === undefined || (mask >>> k) & 1) ks.push(k);
    if (!ks.length) return;
    const bytes = ks.length * a * 4;
    if (!this.topRb || this.topRb.size < bytes) {
      this.topRb?.destroy();
      this.topRb = d.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    }
    const enc = d.createCommandEncoder();
    ks.forEach((k, q) => {
      for (let y = 0; y < rh; y++) enc.copyBufferToBuffer(this.b.TOP, (k * this.n + (y0 + y) * this.w + x0) * 4, this.topRb, (q * a + y * rw) * 4, rw * 4);
    });
    d.queue.submit([enc.finish()]);
    await this.topRb.mapAsync(GPUMapMode.READ, 0, bytes);
    try {
      const data = new Float32Array(this.topRb.getMappedRange(0, bytes));
      ks.forEach((k, q) => out.set(data.subarray(q * a, (q + 1) * a), k * a));
    } finally { this.topRb.unmap(); }
  }

  /** fix() for a CPU sheet whose layer list should follow: the superseded layer is filled in and a placeholder is pushed. */
  async fixInto(sheet) {
    const K = this.K, n = this.n, out = this.hasTop ? new Float32Array(K * n) : null, r = await this.fix(out);
    if (!r.pushed) return;
    if (r.hadTop) { const top = sheet.layers[sheet.layers.length - 1]; for (let k = 0; k < K; k++) top[k].set(out.subarray(k * n, (k + 1) * n)); }
    sheet.layers.push(sheet.pigments.map(() => new Float32Array(n)));
  }
  /**
   * G + D + P per pigment into `out` (K planes of n floats), computed here: a third of what coming down whole would carry.
   * With `mask`, only the planes of those pigments come down (the others hold nothing and are left as they are in `out`).
   */
  async wetSums(out, mask = undefined) {
    this.flushStrokes();
    const d = this.device, K = this.K, n = this.n, bytes = K * n * 4, pb = n * 4;
    const rb = this.sumRb ?? (this.sumRb = d.createBuffer({ size: Math.max(16, bytes), usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }));
    const enc = d.createCommandEncoder(), pass = this.timestamps.begin(enc, 'wetSums');
    pass.setPipeline(this.p.gdp_sum); pass.setBindGroup(0, this.bg.gdp_sum); pass.dispatchWorkgroups(Math.ceil(this.w / 16), Math.ceil(this.h / 16)); pass.end();
    const want = k => mask === undefined || (mask >>> k) & 1;
    for (let k = 0; k < K; k++) if (want(k)) enc.copyBufferToBuffer(this.b.DD, k * pb, rb, k * pb, pb);
    d.queue.submit([enc.finish()]);
    await rb.mapAsync(GPUMapMode.READ, 0, bytes);
    const all = new Float32Array(rb.getMappedRange(0, bytes));
    for (let k = 0; k < K; k++) if (want(k)) out.set(all.subarray(k * n, (k + 1) * n), k * n);
    rb.unmap();
  }
  /** Read the live top and wet sums from the same queue state with one map. */
  async readTopAndSums(topOut, sumOut, topMask, sumMask) {
    this.flushStrokes();
    const d = this.device, n = this.n, pb = n * 4, sums = [], top = [];
    for (let k = 0; k < this.K; k++) {
      if ((sumMask >>> k) & 1) sums.push(k);
      if (this.hasTop && (topMask >>> k) & 1) top.push(k);
    }
    const bytes = Math.max(16, (sums.length + top.length) * pb);
    if (!this.topSumRb || this.topSumRb.size < bytes) {
      this.topSumRb?.destroy();
      this.topSumRb = d.createBuffer({size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST});
    }
    const rb = this.topSumRb, enc = d.createCommandEncoder();
    if (sums.length) {
      const pass = this.timestamps.begin(enc, 'wetSums');
      pass.setPipeline(this.p.gdp_sum); pass.setBindGroup(0, this.bg.gdp_sum);
      pass.dispatchWorkgroups(Math.ceil(this.w / 16), Math.ceil(this.h / 16)); pass.end();
    }
    let at = 0;
    for (const k of sums) { enc.copyBufferToBuffer(this.b.DD, k * pb, rb, at, pb); at += pb; }
    for (const k of top) { enc.copyBufferToBuffer(this.b.TOP, k * pb, rb, at, pb); at += pb; }
    d.queue.submit([enc.finish()]);
    await rb.mapAsync(GPUMapMode.READ, 0, bytes);
    try {
      const data = new Float32Array(rb.getMappedRange(0, bytes)); at = 0;
      for (const k of sums) { sumOut.set(data.subarray(at, at + n), k * n); at += n; }
      for (const k of top) { topOut.set(data.subarray(at, at + n), k * n); at += n; }
    } finally { rb.unmap(); }
  }
  /**
   * What a frame is rendered from, copied out in queue order and read back without holding anything up (framer.mjs): the
   * wet sums (G + D + P) of the pigments in `sumMask`, the top dried layer's planes in `topMask`, and the water if `wantW`,
   * packed in that order. Returns a promise of the Float32Array; the GPU carries on meanwhile.
   */
  snapshot({ sumMask, topMask, wantW }) {
    this.flushStrokes();
    const d = this.device, K = this.K, n = this.n, pb = n * 4;
    const ks = m => { const a = []; for (let k = 0; k < K; k++) if ((m >>> k) & 1) a.push(k); return a; };
    const S = ks(sumMask), T = this.hasTop ? ks(topMask) : [], planes = S.length + T.length + (wantW ? 1 : 0);
    const bytes = Math.max(16, planes * pb), rb = d.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const enc = d.createCommandEncoder();
    if (S.length) { const pass = this.timestamps.begin(enc, 'snapshot'); pass.setPipeline(this.p.gdp_sum); pass.setBindGroup(0, this.bg.gdp_sum); pass.dispatchWorkgroups(Math.ceil(this.w / 16), Math.ceil(this.h / 16)); pass.end(); }
    let at = 0;
    for (const k of S) { enc.copyBufferToBuffer(this.b.DD, k * pb, rb, at, pb); at += pb; }
    for (const k of T) { enc.copyBufferToBuffer(this.b.TOP, k * pb, rb, at, pb); at += pb; }
    if (wantW) { enc.copyBufferToBuffer(this.b.W, 0, rb, at, pb); at += pb; }
    d.queue.submit([enc.finish()]);
    return rb.mapAsync(GPUMapMode.READ).then(() => { const out = new Float32Array(rb.getMappedRange().slice(0, Math.max(4, at))); rb.unmap(); rb.destroy(); return { data: out, sums: S, top: T, hasTop: this.hasTop }; });
  }
  /** Replace the top dried layer (K planes of n floats). */
  uploadTop(planes) {
    if (this.resident) {
      // A CPU layer replacement is an exceptional full upload. Conservatively
      // mark its tiles once; subsequent fixes prune the queue on the GPU.
      const dirty = new Uint32Array(3 * this.ntiles + 1); dirty.fill(1, 0, this.ntiles);
      for (let t = 0; t < this.ntiles; t++) dirty[this.ntiles + t] = t;
      dirty[3 * this.ntiles] = this.ntiles;
      this.device.queue.writeBuffer(this.b.FLAGS2, (2 * this.ntiles + 1) * 4, dirty);
    }
    this.device.queue.writeBuffer(this.b.TOP, 0, planes); this.hasTop = true; this.setOptions({}); }
  /** Replace the masking-fluid mask. */
  setResist(mask) { if (this.ef) this.ef.stale = true; if(mask && !this.resistMask)this.optical?.beginMask(mask,this.opticalCount>1?this.b.TOP:null);if(!mask && this.resistMask)this.optical?.endMask();this.resistMask = mask ? Uint8Array.from(mask) : null; this.writeResist(); }
  writeResist() {
    this.flushStrokes();
    const u = new Uint32Array(this.n), r = this.resistMask;
    for (let i = 0; i < this.n; i++) u[i] = r && r[i] === 1 ? 1 : 0;
    this.device.queue.writeBuffer(this.b.RESIST, 0, u);
  }

  destroy() { this.allocationGeneration=(this.allocationGeneration??0)+1;this.demandSetup=null; this.sectionBrush?.destroy(); this.optical?.destroy(); this.contactDistance?.destroy(); this.contactDistance = null; this.dryingPressure?.destroy(); this.dryingPressure = null; this.timestamps.destroy(); this.flushStrokes(); this.batchStaging?.destroy(); this.fixQueue?.destroy(); this.brushReadbacks?.destroy(); this.snapshotRb?.destroy(); this.ctrRb?.destroy(); this.cbuf?.destroy(); this.rb?.destroy(); this.sumRb?.destroy(); this.topRb?.destroy(); this.topSumRb?.destroy(); this.paperReadback?.destroy();this.paperGate?.destroy();this.rectTransfer?.destroy();this.pigmentCells?.destroy(); for(const a of this.archives.values()) a.buffer.destroy(); for(const v of this.brushSlots.values()) v.buffer.destroy(); for (const k of Object.keys(this.b)) this.b[k].destroy(); }
}
