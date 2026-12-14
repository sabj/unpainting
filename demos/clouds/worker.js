// Cloud Studies painting worker: plans a sky from its seed (sky.mjs) and paints it stroke by stroke on the physical
// sheet (paint.mjs), on WebGPU when the browser has it and on the CPU otherwise, posting frames as it goes.
//
// in:  { type: 'paint', id, seed, regime, land, mode: 'live' | 'fast' | 'hires', backend: 'auto' | 'cpu', frameMs? }
//      { type: 'cancel' }   { type: 'warm', mode, backend }
// out: { type: 'ready', backend, gpuReason, gpuName }   { type: 'start', id, w, h, cell, backend, gpuReason, spec, plan }
//      { type: 'frame', id, bitmap | rgba, w, h, fine, progress, stage, cursor, elapsedMs, strokes }
//      { type: 'done', id, elapsedMs, stats }   { type: 'error', id, message }
import { makeSpec, planSky, planStats, planDigest, sunAngles, W_MM, H_MM } from './sky.mjs';
import { paintSky, makeCloudPaper, cloudPaperRecipe, paperBase } from './paint.mjs';
import { PIGMENTS, PIG_KEYS } from './palette.js';

/**
 * Sheets for each mode, by backend (mm a cell; the postcard is 180 x 120 mm): the washes on `base`, then the fine
 * brushwork on `detail` laid over them. The CPU keeps one sheet for both.
 */
export const MODES = Object.freeze({
  fast:  { gpu: { base: 0.25, detail: 0.25 }, cpu: { base: 0.7,  detail: 0.7  }, frameMs: { gpu: 350,  cpu: 900  } },
  live:  { gpu: { base: 0.18, detail: 0.18 }, cpu: { base: 0.5,  detail: 0.5  }, frameMs: { gpu: 280,  cpu: 500  } },
  hires: { gpu: { base: 0.13, detail: 0.13 }, cpu: { base: 0.35, detail: 0.35 }, frameMs: { gpu: 700,  cpu: 1400 } },
  ultra: { gpu: { base: 0.10, detail: 0.10 }, cpu: { base: 0.3,  detail: 0.3  }, frameMs: { gpu: 1100, cpu: 2200 } },
});

let physPromise = null, gpuReason = '';
const papers = new Map();
let latest = 0, queue = Promise.resolve();

function gpuPhysics(backend) {
  if (backend === 'cpu') return Promise.resolve(null);
  if (!physPromise) {
    physPromise = (async () => {
      if (!globalThis.navigator?.gpu) throw new Error('this browser has no WebGPU');
      const { GpuPhysics } = await import('../lab/gpu/gpu-physics.js');
      const phys = await GpuPhysics.create(PIGMENTS, {}, globalThis.navigator.gpu);
      phys.onLost = message => { gpuReason = `GPU lost: ${message}`; physPromise = Promise.resolve(null); };
      return phys;
    })().catch(err => { gpuReason = err?.message ?? String(err); return null; });
  }
  return physPromise;
}

// the paper for each cell size, made once: on the GPU when there is one (Paint Lab's makePaperGpu, which matches the
// CPU makePaper), otherwise on the CPU
function paperFor(cell) {
  let p = papers.get(cell);
  if (!p) {
    p = (async () => {
      const phys = await physPromise;
      if (!phys) return makeCloudPaper(cell);
      const [{ makePaperGpu }, { w, h, options }] = await Promise.all([import('../lab/media/gpu/paper-gpu.js'), cloudPaperRecipe(cell)]);
      return makePaperGpu(phys.device, w, h, options);
    })();
    papers.set(cell, p);
  }
  return p;
}

// Live frames are drawn by the GPU into this canvas and sent to the page as ImageBitmaps, so they never come back
// through the CPU. Without it (no OffscreenCanvas WebGPU context) frames are read back as pixels.
let viewTarget;
function view(phys) {
  if (!phys) return null;
  if (viewTarget === undefined) {
    try {
      const canvas = new OffscreenCanvas(1, 1), ctx = canvas.getContext('webgpu');
      ctx.configure({ device: phys.device, format: 'rgba8unorm', usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT, alphaMode: 'opaque' });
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
  const phys = await gpuPhysics(m.backend);
  if (cancelled()) return;
  const backend = phys ? 'gpu' : 'cpu';
  const mode = MODES[m.mode] ?? MODES.live;
  const { base, detail } = mode[backend];
  const spec = makeSpec(m.seed, { regime: m.regime, land: m.land });
  const ops = planSky(spec);
  const plan = planStats(ops);
  const detailStrokes = planStats(ops.filter(o => o.pass === 'detail')).strokes;
  const paper = await paperFor(base);
  if (cancelled()) return;
  // show the bare sheet as soon as it exists; the first strokes follow once the GPU has its shaders
  postMessage({
    type: 'start', id, w: paper.w, h: paper.h, cell: base, detailCell: detail, backend, gpuReason: phys ? '' : gpuReason,
    gpuName: phys?.name ?? '',
    spec: { seed: spec.seed, regime: spec.regime, land: spec.land, horizon: +spec.horizon.toFixed(1), sun: sunAngles(spec), wind: +spec.wind.toFixed(1), warmth: +spec.warmth.toFixed(2), clusters: spec.clusters.length },
    plan: { ...plan, detailStrokes, digest: planDigest(ops) },
    setupMs: Math.round(performance.now() - t0),
  });
  const look = paperBase(paper), rgba = new Uint8ClampedArray(paper.w * paper.h * 4);
  for (let i = 0, j = 0; j < rgba.length; i += 3, j += 4) { rgba[j] = look[i] * 255; rgba[j + 1] = look[i + 1] * 255; rgba[j + 2] = look[i + 2] * 255; rgba[j + 3] = 255; }
  postMessage({ type: 'frame', id, rgba, w: paper.w, h: paper.h, fine: false, progress: 0, stage: 'Damping the sheet…', cursor: null, elapsedMs: 0, strokes: 0 }, [rgba.buffer]);
  let painter = null;
  const t1 = performance.now();
  try {
    painter = await paintSky(ops, {
      phys, baseCell: base, detailCell: detail, paperFor,
      frameMs: m.frameMs ?? mode.frameMs[backend],
      isCancelled: cancelled,
      fine: false,
      fineFinal: true,
      onPass: (name, p) => {
        painter = p;
        if (name !== 'base') postMessage({ type: 'pass', id, name, w: p.sheet.w, h: p.sheet.h, cell: p.cell });
      },
      target: view(phys),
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
    // open the GPU and start its shaders compiling, then lay out the paper on the CPU while they compile
    queue = queue.then(async () => {
      const phys = await gpuPhysics(m.backend);
      const cells = (MODES[m.mode] ?? MODES.live)[phys ? 'gpu' : 'cpu'];
      phys?.precompile(Math.round(W_MM / cells.base) * Math.round(H_MM / cells.base)).catch(() => {});
      postMessage({ type: 'ready', backend: phys ? 'gpu' : 'cpu', gpuReason: phys ? '' : gpuReason, gpuName: phys?.name ?? '' });
      if (phys) { await paperFor(cells.base); await paperFor(cells.detail); }   // without WebGPU the page shows recorded skies
    });
  }
};
