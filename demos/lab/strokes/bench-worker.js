// The stroke bench's worker: lays each bench stroke (media/stroke-bench.js, the painter's own strokes and brushes) on the
// WebGPU sheet, dries it and posts its colour. The sheet is Paint Lab's live sheet: the brush, pen and pencil are planned
// on the CPU and laid by its kernels, the water flows and dries there, and its colour is the composer's frame, read back
// once. Without WebGPU the bench says so; the CPU sheet is a reference for the tests only.
import { BENCH_STROKES, layBenchStroke } from '../media/stroke-bench.js';
import { BY_KEY } from '../media/pigments.js';
import { paperReflectance } from '../media/papers.js';

const WASH = BY_KEY.ultramarine, GLAZE = { yellow: BY_KEY.hansa, green: BY_KEY.sapgreen, cyan: BY_KEY.cerulean, rose: BY_KEY.rose };
let gpuDevice = null, physError = '';

// the device and the live sheet, loaded on first use (stepfull.js waits at its top level, and a worker whose own module
// waits drops the messages sent meanwhile)
var loadEngine = async () => {
  const [{ openGpu }, { LiveSheet }, { StandingCounter }] = await Promise.all([import('../media/gpu/stepfull.js'), import('../media/gpu/live-sheet.js'), import('./standing-gpu.js')]);
  return { ...(await openGpu(navigator.gpu, { hardware: true })), LiveSheet, StandingCounter };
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
    // standing water, counted on the GPU in the engine's turn, where the plane was read back before (a bench measurement,
    // between flows): the strokes laid so far go to the GPU, then only the count comes back
    standing: async sheet => {
      const counter = (g.standing ??= new g.StandingCounter(g.device));
      live.engine.standing ??= () => { live.gpu.flushStrokes(); return counter.standing(live.gpu.b.W, sheet.n); };
      return live.run({ op: 'standing' });
    },
    fix: () => live.fix(),
    live: () => live,
  };
};

// the WebGPU sheet's colour: the composer's frame over the same paper, read back once
async function gpuColour(live, sheet, surface) {
  live.setBase(paperReflectance(sheet.paper, surface, 25.4 / sheet.paper.mmPerCell));
  try { return await live.readPixels(); } finally { live.destroy(); }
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
      const { mmPerCell } = data;
      const g = await gpu();
      check();
      send({ type: 'caps', gpu: !!g, gpuName: g?.name ?? '', gpuError: physError });
      if (g) for (const s of BENCH_STROKES) {
        check();
        const t = performance.now();
        try {
          const ops = gpuOps(g);
          const { sheet, steps } = await layBenchStroke(s, { mmPerCell, wash: WASH, glaze: GLAZE, ops: guarded(ops) });
          check();
          const rgba = await gpuColour(ops.live(), sheet, s.paper);
          send({ type: 'stroke', id: s.id, w: sheet.w, h: sheet.h, rgba, steps, ms: performance.now() - t }, [rgba.buffer]);
        } catch (e) {
          check(); if (e === cancelled) throw e;
          send({ type: 'stroke', id: s.id, error: String(e?.message ?? e) });
        }
      }
      send({ type: 'done' });
    } catch (e) {
      if (e !== cancelled) send({ type: 'error', error: String(e?.message ?? e) });
    }
  });
};
