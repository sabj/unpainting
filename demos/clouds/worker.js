// Cloud Studies painting worker: plans a sky from its seed (sky.mjs) and paints it stroke by stroke on the physical
// sheet (paint.mjs), on WebGPU when the browser has it and on the CPU otherwise, posting frames as it goes.
//
// in:  { type: 'paint', id, seed, regime, land, mode: 'live' | 'fast' | 'hires', backend: 'auto' | 'cpu' }
//      { type: 'cancel' }   { type: 'warm', mode, backend }
// out: { type: 'start', id, w, h, cell, backend, gpuReason, spec, plan }
//      { type: 'frame', id, rgba, w, h, progress, stage, cursor, elapsedMs }
//      { type: 'done', id, elapsedMs, stats }   { type: 'error', id, message }
import { makeSpec, planSky, planStats, planDigest, sunAngles } from './sky.mjs';
import { paintSky, makeCloudPaper } from './paint.mjs';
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

function paperFor(cell) {
  let p = papers.get(cell);
  if (!p) { p = makeCloudPaper(cell); papers.set(cell, p); }
  return p;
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
  paperFor(base);
  if (cancelled()) return;
  let painter = null, started = false;
  const t1 = performance.now();
  try {
    painter = await paintSky(ops, {
      phys, baseCell: base, detailCell: detail, paperFor,
      frameMs: mode.frameMs[backend],
      isCancelled: cancelled,
      fine: false,
      fineFinal: true,
      onPass: (name, p) => {
        painter = p;
        const { w, h } = p.sheet;
        if (!started) {
          started = true;
          postMessage({
            type: 'start', id, w, h, cell: base, detailCell: detail, backend, gpuReason: phys ? '' : gpuReason,
            gpuName: phys?.name ?? '',
            spec: { seed: spec.seed, regime: spec.regime, land: spec.land, horizon: +spec.horizon.toFixed(1), sun: sunAngles(spec), wind: +spec.wind.toFixed(1), warmth: +spec.warmth.toFixed(2), clusters: spec.clusters.length },
            plan: { ...plan, detailStrokes, digest: planDigest(ops) },
            setupMs: Math.round(performance.now() - t0),
          });
        } else postMessage({ type: 'pass', id, name, w, h, cell: p.cell });
      },
      onFrame: async ({ rgba, w: fw, h: fh, fine, progress, stage, cursor, stats }) => {
        if (cancelled()) return;
        postMessage({ type: 'frame', id, rgba, w: fw, h: fh, fine, progress, stage, cursor: cursor && { fx: cursor.fx, fy: cursor.fy, fr: cursor.fr, flat: cursor.flat }, elapsedMs: Math.round(performance.now() - t1), strokes: stats.sweeps + stats.lifts }, [rgba.buffer]);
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
    // open the GPU and lay out the paper for the first sky while the page settles
    queue = queue.then(async () => {
      const phys = await gpuPhysics(m.backend);
      const cells = (MODES[m.mode] ?? MODES.live)[phys ? 'gpu' : 'cpu'];
      paperFor(cells.base); paperFor(cells.detail);
      postMessage({ type: 'ready', backend: phys ? 'gpu' : 'cpu', gpuReason: phys ? '' : gpuReason, gpuName: phys?.name ?? '' });
    });
  }
};
