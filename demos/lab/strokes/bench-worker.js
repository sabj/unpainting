// The stroke bench's worker: lays each bench stroke (media/stroke-bench.js, the painter's own strokes and brushes) on the
// CPU sheet and on the WebGPU sheet, dries it and posts its colour. The WebGPU column is Paint Lab's live sheet: the brush,
// pen and pencil are planned on the CPU and laid by its kernels, the water flows and dries there, and its colour is the
// composer's frame, read back once.
import { BENCH_STROKES, layBenchStroke, cpuOps, benchPigments } from '../media/stroke-bench.js';
import { layersOf, DEFAULTS } from '../media/sheet.js';
import { renderLayers } from '../media/km.js';
import { BY_KEY } from '../media/pigments.js';
import { paperReflectance } from '../media/papers.js';

const WASH = BY_KEY.ultramarine, GLAZE = { yellow: BY_KEY.hansa, green: BY_KEY.sapgreen, cyan: BY_KEY.cerulean, rose: BY_KEY.rose };
let gpuDevice = null, physError = '';

// the device and the live sheet, loaded on first use (stepfull.js waits at its top level, and a worker whose own module
// waits drops the messages sent meanwhile)
var loadEngine = async () => {
  const [{ openGpu }, { LiveSheet }] = await Promise.all([import('../media/gpu/stepfull.js'), import('../media/gpu/live-sheet.js')]);
  return { ...(await openGpu(navigator.gpu, { hardware: true })), LiveSheet };
};
async function gpu() {
  if (gpuDevice || physError) return gpuDevice;
  try {
    if (!globalThis.navigator?.gpu) throw new Error('no WebGPU in this browser');
    gpuDevice = await loadEngine();
  } catch (e) { physError = String(e?.message ?? e).slice(0, 200); }
  return gpuDevice;
}

// The WebGPU sheet's ops: the sheet is a live sheet; brush.mjs, pen.mjs and graphite.mjs lay their marks through its link.
const gpuOps = g => {
  let lastO = null, live = null;
  return {
    attach: async (sheet, O) => { live = await g.LiveSheet.create(g.device, { sheet, O: { ...O } }); lastO = O; },
    instrument: async (sheet, points, reach, fn) => { fn(); await live.pending; },
    step: async (sheet, n, O) => { if (O !== lastO) { live.setOptions(O); lastO = O; } return live.step(n); },
    read: () => live.idle(),
    // standing water: the water plane read back (a bench measurement, between flows)
    standing: async sheet => { const data = await live.readRect([0, 0, sheet.w, sheet.h]); let count = 0; for (let i = 0; i < sheet.n; i++) if (data[i] > 1e-3) count++; return count; },
    fix: () => live.fix(),
    live: () => live,
  };
};

// the WebGPU sheet's colour: the composer's frame over the same paper, read back once
async function gpuColour(live, sheet, surface) {
  live.setBase(paperReflectance(sheet.paper, surface, 25.4 / sheet.paper.mmPerCell));
  try { return await live.readPixels(); } finally { live.destroy(); }
}

function colour(sheet, pigments, surface) {
  const base = paperReflectance(sheet.paper, surface, 25.4 / sheet.paper.mmPerCell), paper = new Uint8Array(sheet.n * 3);
  for (let i = 0; i < paper.length; i++) paper[i] = Math.round(255 * base[i]);
  const rgb = renderLayers(layersOf(sheet), pigments, paper, sheet.n), rgba = new Uint8ClampedArray(sheet.n * 4);
  for (let i = 0; i < sheet.n; i++) { rgba[i * 4] = rgb[i * 3]; rgba[i * 4 + 1] = rgb[i * 3 + 1]; rgba[i * 4 + 2] = rgb[i * 3 + 2]; rgba[i * 4 + 3] = 255; }
  return rgba;
}

// A new request cancels at the next ops boundary, then waits for the old run
// to release the shared GPU. No two load/step/read sequences can overlap.
let run = 0, pending = Promise.resolve();
const cancelled = Symbol('cancelled');
onmessage = ({ data }) => {
  if (data.type !== 'run') return;
  const mine = ++run;
  pending = pending.catch(() => {}).then(async () => {
    const check = () => { if (mine !== run) throw cancelled; };
    const send = (message, transfer = []) => { check(); postMessage({ ...message, gen: data.gen }, transfer); };
    const guarded = ops => Object.fromEntries(Object.entries(ops).map(([name, fn]) => [name, async (...args) => {
      check(); const result = await fn(...args); check(); return result;
    }]));
    try {
      check();
      const { mmPerCell, backends } = data;
      const g = backends.includes('gpu') ? await gpu() : null;
      check();
      send({ type: 'caps', gpu: !!g, gpuName: g?.name ?? '', gpuError: physError });
      for (const s of BENCH_STROKES) for (const backend of backends) {
        check();
        if (backend === 'gpu' && !g) continue;
        // CPU ops resolve synchronously: yield so queued reruns can cancel too.
        await new Promise(resolve => setTimeout(resolve, 0));
        check();
        const t = performance.now();
        try {
          const ops = backend === 'gpu' ? gpuOps(g) : cpuOps();
          const { sheet, pigments, steps } = await layBenchStroke(s, { mmPerCell, wash: WASH, glaze: GLAZE, ops: guarded(ops) });
          check();
          const rgba = backend === 'gpu' ? await gpuColour(ops.live(), sheet, s.paper) : colour(sheet, pigments, s.paper);
          send({ type: 'stroke', id: s.id, backend, w: sheet.w, h: sheet.h, rgba, steps, ms: performance.now() - t }, [rgba.buffer]);
        } catch (e) {
          check(); if (e === cancelled) throw e;
          send({ type: 'stroke', id: s.id, backend, error: String(e?.message ?? e) });
        }
      }
      send({ type: 'done' });
    } catch (e) {
      if (e !== cancelled) send({ type: 'error', error: String(e?.message ?? e) });
    }
  });
};
