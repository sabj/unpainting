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

// The engine is loaded once it is wanted: its modules wait at the top level (stepfull.js), and a worker whose own module
// waits drops the messages sent while it does.
let engineModules = null;
const engine = () => (engineModules ??= Promise.all([import('./paint.mjs'), import('../lab/media/gpu/stepfull.js'), import('../lab/media/gpu/paper-gpu.js')])
  .then(([paint, { openGpu }, { makePaperGpu }]) => ({ ...paint, openGpu, makePaperGpu })));

/** The sheet for each mode (mm a cell; the postcard is 180 x 120 mm) and the live frame interval. */
export const MODES = Object.freeze({
  fast:  { cell: 0.25, frameMs: 350 },
  live:  { cell: 0.18, frameMs: 280 },
  hires: { cell: 0.13, frameMs: 700 },
  ultra: { cell: 0.10, frameMs: 1100 },
});

let gpuPromise = null, gpuReason = '';
const papers = new Map();
let latest = 0, queue = Promise.resolve();

// the device, opened once; null without WebGPU (gpuReason says why)
function openDevice() {
  gpuPromise ??= (async () => {
    const { openGpu } = await engine();
    const { device, name } = await openGpu(globalThis.navigator?.gpu, { hardware: true });
    device.lost.then(info => { gpuReason = `GPU lost: ${info.message || info.reason}`; gpuPromise = null; });
    return { device, name };
  })().catch(err => { gpuReason = err?.message ?? String(err); return null; });
  return gpuPromise;
}

// the paper for each cell size, made once on the GPU (Paint Lab's makePaperGpu)
function paperFor(cell) {
  let p = papers.get(cell);
  if (!p) {
    p = Promise.all([openDevice(), engine()]).then(([gpu, { cloudPaperRecipe, makePaperGpu }]) => { const { w, h, options } = cloudPaperRecipe(cell); return makePaperGpu(gpu.device, w, h, options); });
    papers.set(cell, p);
  }
  return p;
}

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

async function paint(m) {
  const { id } = m;
  const cancelled = () => id !== latest;
  const t0 = performance.now();
  const gpu = await openDevice();
  if (cancelled()) return;
  if (!gpu) { postMessage({ type: 'error', id, message: `no WebGPU: ${gpuReason}` }); return; }
  const mode = MODES[m.mode] ?? MODES.live, { cell } = mode;
  const spec = makeSpec(m.seed, { regime: m.regime, land: m.land });
  const ops = planSky(spec);
  const plan = planStats(ops);
  const detailStrokes = planStats(ops.filter(o => o.pass === 'detail')).strokes;
  const paper = await paperFor(cell);
  if (cancelled()) return;
  // show the bare sheet as soon as it exists; the first strokes follow once the GPU has its shaders
  postMessage({
    type: 'start', id, w: paper.w, h: paper.h, cell, detailCell: cell, backend: 'gpu', gpuReason: '', gpuName: gpu.name,
    spec: { seed: spec.seed, regime: spec.regime, land: spec.land, horizon: +spec.horizon.toFixed(1), sun: sunAngles(spec), wind: +spec.wind.toFixed(1), warmth: +spec.warmth.toFixed(2), clusters: spec.clusters.length },
    plan: { ...plan, detailStrokes, digest: planDigest(ops) },
    setupMs: Math.round(performance.now() - t0),
  });
  let painter = null;
  const t1 = performance.now();
  try {
    const { paintSky } = await engine();
    painter = await paintSky(ops, {
      device: gpu.device, cell, paperFor,
      frameMs: m.frameMs ?? mode.frameMs,
      isCancelled: cancelled,
      fine: false,
      fineFinal: true,
      // the bare sheet as soon as it exists
      onPass: async (name, p) => {
        painter = p;
        const { bitmap, rgba, w, h } = await p.frame({ target: view(gpu.device) });
        postMessage({ type: 'frame', id, bitmap, rgba, w, h, fine: false, progress: 0, stage: 'Damping the sheet…', cursor: null, elapsedMs: 0, strokes: 0 }, [bitmap ?? rgba.buffer]);
      },
      target: view(gpu.device),
      onFrame: async ({ rgba, bitmap, w: fw, h: fh, fine, progress, stage, cursor, stats }) => {
        if (cancelled()) { bitmap?.close(); return; }
        postMessage({ type: 'frame', id, rgba, bitmap, w: fw, h: fh, fine, progress, stage, cursor: cursor && { fx: cursor.fx, fy: cursor.fy, fr: cursor.fr, flat: cursor.flat }, elapsedMs: Math.round(performance.now() - t1), strokes: stats.sweeps + stats.lifts }, [bitmap ?? rgba.buffer]);
        await yieldTask();
      },
    });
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
    queue = queue.then(() => (m.id === latest ? paint(m) : null)).catch(err => postMessage({ type: 'error', id: m.id, message: err?.message ?? String(err) }));
  } else if (m.type === 'cancel') {
    latest = -1;
  } else if (m.type === 'warm') {
    // open the GPU and lay out the paper; without WebGPU the page shows recorded skies
    queue = queue.then(async () => {
      const gpu = await openDevice();
      postMessage({ type: 'ready', backend: gpu ? 'gpu' : 'none', gpuReason: gpu ? '' : gpuReason, gpuName: gpu?.name ?? '' });
      if (!gpu) return;
      // a first sheet compiles the engine's shaders, so the sky's first strokes do not wait for them
      const cell = (MODES[m.mode] ?? MODES.live).cell, paper = await paperFor(cell), { Painter } = await engine();
      (await Painter.create({ cell, paper, device: gpu.device })).close();
    });
  }
};
