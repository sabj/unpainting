// Cloud Studies painting worker: plans a sky from its seed (sky.mjs) and paints it stroke by stroke on the physical
// sheet (paint.mjs) on WebGPU, posting frames as it goes. Without WebGPU it says so and the page shows recorded skies.
//
// in:  { type: 'paint', id, seed, regime, land, mode: 'live' | 'fast' | 'hires' | 'ultra', frameMs? }
//      { type: 'cancel' }   { type: 'warm', mode }
// out: { type: 'ready', backend: 'gpu' | 'none', gpuReason, gpuName }   { type: 'start', id, w, h, cell, backend, gpuReason, spec, plan }
//      { type: 'frame', id, bitmap | rgba, w, h, fine, progress, stage, cursor, elapsedMs, strokes }
//      { type: 'done', id, elapsedMs, stats }   { type: 'error', id, message }
import { makeSpec, planSky, planStats, planDigest, sunAngles } from './sky.mjs';
import { PIG_KEYS } from './palette.js';
import { ENGINE_FILES } from './engine-files.js';

// timing marks for headless checks (performance.getEntriesByType('mark') in the worker)
const mark = (name, detail) => { try { performance.mark(name, detail === undefined ? undefined : { detail }); } catch {} };
mark('w:boot');

// The engine's files, asked for all at once as the worker starts (into the HTTP cache), then imported.
for (const f of ENGINE_FILES) fetch(new URL(f, import.meta.url)).then(r => r.arrayBuffer()).catch(() => {});

// The engine is loaded once it is wanted: its modules wait at the top level (stepfull.js), and a worker whose own module
// waits drops the messages sent while it does.
let engineModules = null;
const engine = () => (engineModules ??= Promise.all([import('./paint.mjs'), import('../lab/media/gpu/stepfull.js'), import('../lab/media/gpu/paper-gpu.js'), import('../lab/media/gpu/section-brush-gpu.js'), import('../lab/media/gpu/stroke-plan-budget.js')])
  .then(([paint, { openGpu, precompilePipelines, PRELUDE }, { makePaperGpu }, { SectionBrushGpu }, { strokePlanBudget, planMiB }]) => (mark('w:engine'), { ...paint, openGpu, precompilePipelines, PRELUDE, makePaperGpu, SectionBrushGpu, strokePlanBudget, planMiB })));

/** The sheet for each mode (mm a cell; the postcard is 180 x 120 mm) and the live frame interval. */
export const MODES = Object.freeze({
  fast:  { cell: 0.25, frameMs: 350 },
  live:  { cell: 0.18, frameMs: 280 },
  hires: { cell: 0.13, frameMs: 700 },
  ultra: { cell: 0.10, frameMs: 1100 },
});

let gpuPromise = null, gpuReason = '';
const papers = new Map(), spares = new Map();
let latest = 0, queue = Promise.resolve();

// the device, opened once; null without WebGPU (gpuReason says why)
function openDevice() {
  gpuPromise ??= (async () => {
    const { openGpu, precompilePipelines, makePaperGpu, PAPER_SEED } = await engine();
    const { device, name } = await openGpu(globalThis.navigator?.gpu, { hardware: true });
    mark('w:device');
    // The sheet's and the brush's shaders compile in the GPU process while this thread lays out the paper (Paint Lab's
    // precompile); the sheet and its first stroke find them ready. Async, so a failure shows up where they are used.
    // The paper's own shaders go first (a scrap of plain paper asks for them; the real paper's relief takes this thread a
    // while before it does). The brush's follow for the sheet size asked for (paperFor).
    makePaperGpu(device, 16, 16, { seed: PAPER_SEED }).catch(() => {});
    precompilePipelines(device, { fixedBed: false, lazy: true }).catch(() => {});
    device.lost.then(info => { gpuReason = `GPU lost: ${info.message || info.reason}`; gpuPromise = null; });
    return { device, name };
  })().catch(err => { gpuReason = err?.message ?? String(err); return null; });
  return gpuPromise;
}

// The section brush's shaders hold the sheet's stroke plan size (stroke-plan-budget.mjs: 16 MiB up to 400 k cells, more
// above, as for the live, hires and ultra sheets), so they compile for each size a sheet is asked for, once.
const brushBudgets = new Set();
function precompileBrush(device, cell, { cloudPaperRecipe, SectionBrushGpu, PRELUDE, strokePlanBudget, planMiB }) {
  const { w, h } = cloudPaperRecipe(cell), cells = w * h, words = strokePlanBudget(planMiB(undefined, cells), cells, device.limits).words;
  if (brushBudgets.has(words)) return;
  brushBudgets.add(words);
  SectionBrushGpu.precompile(device, PRELUDE, words).catch(() => {});
}

// the paper for each cell size, made once on the GPU (Paint Lab's makePaperGpu)
function paperFor(cell) {
  let p = papers.get(cell);
  if (!p) {
    p = Promise.all([openDevice(), engine()]).then(([gpu, E]) => { precompileBrush(gpu.device, cell, E); const { w, h, options } = E.cloudPaperRecipe(cell); return E.makePaperGpu(gpu.device, w, h, options); }).then(r => (mark('w:paper', cell), r));
    papers.set(cell, p);
  }
  return p;
}

// A fresh sheet for `cell`, made ahead (while the page shows a film) so a sky starts on it without waiting
function spareFor(cell) {
  let p = spares.get(cell);
  if (!p) {
    p = Promise.all([openDevice(), paperFor(cell), engine()]).then(([gpu, paper, { Painter }]) => Painter.create({ cell, paper, device: gpu.device }));
    p.catch(() => spares.delete(cell));
    spares.set(cell, p);
  }
  return p;
}
function takeSpare(cell) { const p = spares.get(cell); spares.delete(cell); return p ?? null; }

// Live frames are drawn by the GPU into this canvas and sent to the page as ImageBitmaps, so they never come back
// through the CPU. Without it (no OffscreenCanvas WebGPU context) frames are read back as pixels.
let viewTarget;
function view(device) {
  if (viewTarget === undefined) {
    try {
      const canvas = new OffscreenCanvas(1, 1), ctx = canvas.getContext('webgpu');
      ctx.configure({ device, format: 'rgba8unorm', usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT, alphaMode: 'opaque' });
      viewTarget = { canvas, ctx };
    } catch { viewTarget = null; }
  }
  return viewTarget;
}

const yieldTask = () => new Promise(r => setTimeout(r, 0));

// the sky's plan: made as the request arrives, while the engine loads and the GPU compiles
function planOf(m) {
  const spec = makeSpec(m.seed, { regime: m.regime, land: m.land });
  const ops = planSky(spec);
  const r = { spec, ops, plan: planStats(ops), detailStrokes: planStats(ops.filter(o => o.pass === 'detail')).strokes };
  mark('w:plan', m.id);
  return r;
}

async function paint(m) {
  const { id } = m;
  const cancelled = () => id !== latest;
  const t0 = performance.now();
  const gpu = await openDevice();
  if (cancelled()) return;
  if (!gpu) { postMessage({ type: 'error', id, message: `no WebGPU: ${gpuReason}` }); return; }
  const mode = MODES[m.mode] ?? MODES.live, { cell } = mode;
  const { spec, ops, plan, detailStrokes } = m.planned ?? planOf(m);
  const paper = await paperFor(cell);
  if (cancelled()) return;
  // show the bare sheet as soon as it exists; the first strokes follow once the GPU has its shaders
  postMessage({
    type: 'start', id, w: paper.w, h: paper.h, cell, detailCell: cell, backend: 'gpu', gpuReason: '', gpuName: gpu.name,
    spec: { seed: spec.seed, regime: spec.regime, land: spec.land, horizon: +spec.horizon.toFixed(1), sun: sunAngles(spec), wind: +spec.wind.toFixed(1), warmth: +spec.warmth.toFixed(2), clusters: spec.clusters.length },
    plan: { ...plan, detailStrokes, digest: planDigest(ops) },
    setupMs: Math.round(performance.now() - t0),
  });
  let painter = null, strokeMarked = false;
  const t1 = performance.now();
  try {
    const { paintSky } = await engine();
    painter = await paintSky(ops, {
      device: gpu.device, cell, paperFor, painter: takeSpare(cell),
      frameMs: m.frameMs ?? mode.frameMs,
      isCancelled: cancelled,
      fine: false,
      fineFinal: true,
      // the bare sheet as soon as it exists
      onPass: async (name, p) => {
        painter = p;
        mark('w:sheet', id);
        const { bitmap, rgba, w, h } = await p.frame({ target: view(gpu.device) });
        postMessage({ type: 'frame', id, bitmap, rgba, w, h, fine: false, progress: 0, stage: 'Damping the sheet…', cursor: null, elapsedMs: 0, strokes: 0 }, [bitmap ?? rgba.buffer]);
        mark('w:frame0', id);
      },
      target: view(gpu.device),
      onFrame: async ({ rgba, bitmap, w: fw, h: fh, fine, progress, stage, cursor, stats }) => {
        if (cancelled()) { bitmap?.close(); return; }
        postMessage({ type: 'frame', id, rgba, bitmap, w: fw, h: fh, fine, progress, stage, cursor: cursor && { fx: cursor.fx, fy: cursor.fy, fr: cursor.fr, flat: cursor.flat }, elapsedMs: Math.round(performance.now() - t1), strokes: stats.sweeps + stats.lifts }, [bitmap ?? rgba.buffer]);
        if (!fine && stats.sweeps + stats.lifts > 0 && !strokeMarked) { strokeMarked = true; mark('w:stroke1', id); }
        await yieldTask();
      },
    });
    mark('w:done', id);
    postMessage({ type: 'done', id, elapsedMs: Math.round(performance.now() - t1), totalMs: Math.round(performance.now() - t0), stats: painter.stats, fineError: painter.fineError ?? '', pigments: PIG_KEYS });
  } catch (err) {
    if (err?.name !== 'AbortError') postMessage({ type: 'error', id, message: err?.message ?? String(err) });
  } finally {
    painter?.close();
  }
}

onmessage = e => {
  const m = e.data;
  if (m.type === 'paint') {
    latest = m.id;
    m.planned = planOf(m);
    queue = queue.then(() => (m.id === latest ? paint(m) : null)).catch(err => postMessage({ type: 'error', id: m.id, message: err?.message ?? String(err) }));
  } else if (m.type === 'cancel') {
    latest = -1;
  } else if (m.type === 'warm') {
    // open the GPU and lay out the paper; without WebGPU the page shows recorded skies
    queue = queue.then(async () => {
      const gpu = await openDevice();
      postMessage({ type: 'ready', backend: gpu ? 'gpu' : 'none', gpuReason: gpu ? '' : gpuReason, gpuName: gpu?.name ?? '' });
      if (!gpu) return;
      // the paper and a first sheet, kept for the first sky
      await spareFor((MODES[m.mode] ?? MODES.live).cell);
      mark('w:warm');
    });
  }
};
