// Carry out a sky plan (sky.mjs) on the physical Unpainting sheet: cold-press paper, the section brush, the sheet's
// water and pigment transport, tissue blots, damp-brush lifts and Kubelka-Munk compositing, from demos/lab/media.
// Two backends share one sequence of operations:
//   gpu  WebGPU (demos/lab/gpu/gpu-physics.js): section-brush strokes, flows and the dry run on the GPU; lifts and
//        blots on the CPU copy between a download and an upload.
//   cpu  the same brushes and flows on the CPU. Flows run in coarser time steps, and a dry lets the sheet settle
//        briefly and then fixes the wash where it lies (the Spore Studies fast path), so a sky still lands in
//        well under a minute without a GPU.
// DOM free: runs in a module worker and in Node (clouds.test.mjs).
import { makePaper } from '../lab/media/paper.js';
import { DEFAULTS, createSheet, step, fix, blot, setTilt } from '../lab/media/sheet.js';
import { createBrush, dip, stroke } from '../lab/media/brush.js';
import { renderCells } from '../lab/media/km.js';
import { paperReflectance } from '../lab/media/papers.js';
import { liftStroke } from './lift.js';
import { PIGMENTS, PAPER_RGB } from './palette.js';
import { W_MM, H_MM, opCost } from './sky.mjs';

/** The bare paper's reflectance (0..1, 3 a cell): its colour lit across its own cold-press relief (Paint Lab's paper). */
export function paperBase(paper) {
  return paperReflectance(paper, 'cold', 25.4 / paper.mmPerCell);
}

/** The sheet's transport: the engine defaults with the proof's fine postcard settling. */
export const TRANSPORT = Object.freeze({ ...DEFAULTS, fixedBed: 0, granFill: 1.2, slideCap: 1, gran: 0.6 });
export const PAPER_SEED = 11;

/** The postcard's size in cells and its paper recipe at `cell` mm per cell (scripts/lab/clouds-101-proof.mjs makeStudioSheet). */
export function cloudPaperRecipe(cell, seed = PAPER_SEED) {
  return {
    w: Math.round(W_MM / cell), h: Math.round(H_MM / cell),
    options: { relief: 'cold', tooth: 0.35, cockle: { rmsMm: 0.01 }, seed, mmPerCell: cell, coldPress: { mmPerCell: cell, bumpMm: [0.25, 0.85], cover: 2.0, swell: 0.14 } },
  };
}

/** Cold-press postcard paper at `cell` mm per cell, made on the CPU (the worker makes it on the GPU when it can). */
export function makeCloudPaper(cell, seed = PAPER_SEED) {
  const { w, h, options } = cloudPaperRecipe(cell, seed);
  return makePaper(w, h, options);
}

function brushOf(desc, cell) {
  const r = (desc.widthMm / 2) / cell;
  return createBrush({
    model: 'section', flat: desc.flat, radius: r, bristles: Math.max(14, Math.ceil(r * 2)),
    capacity: desc.capacity, belly: 14, feed: 0.45, give: 0.9, free: 0.4, film: 0.25, splay: 0.03, stiffness: 8,
    wetMix: desc.wetMix, bridge: 0.75, bridgeSoft: 2.5, depositDepth: desc.depositDepth, seed: desc.seed,
  });
}

const pathLen = pts => { let s = 0; for (let i = 1; i < pts.length; i++) s += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); return s; };

/** Composite the sheet for display: the frozen dried layers once, then the newest layer and the wet wash on top. */
export class Compositor {
  constructor(n, baseR = null) {
    this.n = n;
    this.base = new Float64Array(n * 3);
    this.paper = new Uint8Array(n * 3);
    if (baseR) for (let i = 0; i < n * 3; i++) this.paper[i] = Math.round(baseR[i] * 255);
    else for (let i = 0; i < n; i++) { this.paper[3 * i] = PAPER_RGB[0]; this.paper[3 * i + 1] = PAPER_RGB[1]; this.paper[3 * i + 2] = PAPER_RGB[2]; }
    this.Kp = PIGMENTS.map(p => p.K); this.Sp = PIGMENTS.map(p => p.S);
    this.frozen = []; this.versions = [];
    this.reset();
  }
  reset() { for (let i = 0; i < this.base.length; i++) this.base[i] = this.paper[i] / 255; this.frozen = []; this.versions = []; }
  /** The paper glazed by every dried layer under the newest one (Float64, 3 a cell); `changed` tells whether it moved. */
  frozenBase(sheet) {
    const { n } = this;
    const L = sheet.layers.length, keep = Math.max(0, L - 1);
    let rebuild = this.frozen.length > keep, changed = false;
    for (let i = 0; i < this.frozen.length && !rebuild; i++) if (this.frozen[i] !== sheet.layers[i] || this.versions[i] !== (sheet.layers[i]._cacheVersion ?? 0)) rebuild = true;
    if (rebuild) { this.reset(); changed = true; }
    for (let i = this.frozen.length; i < keep; i++) {
      renderCells([sheet.layers[i]], this.Kp, this.Sp, this.paper, 0, n, 1, null, null, this.base, this.base, null);
      this.frozen.push(sheet.layers[i]); this.versions.push(sheet.layers[i]._cacheVersion ?? 0);
      changed = true;
    }
    return { base: this.base, changed };
  }
  /** RGB bytes (3 per cell) of `sheet` as it would look now. */
  rgb(sheet) {
    const { n } = this;
    const L = sheet.layers.length;
    this.frozenBase(sheet);
    const wet = sheet.G.map((Gk, k) => { const out = new Float32Array(n), Dk = sheet.D[k], Pk = sheet.P[k]; for (let i = 0; i < n; i++) out[i] = Gk[i] + Dk[i] + Pk[i]; return out; });
    const live = L ? [sheet.layers[L - 1], wet] : [wet];
    const out = new Uint8ClampedArray(n * 3);
    renderCells(live, this.Kp, this.Sp, this.paper, 0, n, 1, null, out, this.base, null, null);
    return out;
  }
  /** RGBA bytes for an ImageData. */
  rgba(sheet) {
    const rgb = this.rgb(sheet), n = this.n, out = new Uint8ClampedArray(n * 4);
    for (let i = 0, j = 0; i < n; i++, j += 4) { out[j] = rgb[3 * i]; out[j + 1] = rgb[3 * i + 1]; out[j + 2] = rgb[3 * i + 2]; out[j + 3] = 255; }
    return out;
  }
}

/**
 * A painter for one sky: owns the sheet (and its GPU copy when `phys` is a GpuPhysics) and carries out plan
 * operations. Use `await Painter.create({ cell, paper, phys })`.
 */
export class Painter {
  static async create({ cell, paper = null, phys = null, layers = null }) {
    paper ??= makeCloudPaper(cell);
    const sheet = createSheet(paper, PIGMENTS);
    if (layers) sheet.layers = layers;
    setTilt(sheet, 0, 'bottom');
    const painter = new Painter(sheet, cell, phys);
    if (phys) {
      phys.setOptions({ ...TRANSPORT, dt: 0.6 });
      await phys.load(sheet, painter.baseR, new Float32Array(sheet.n));
      phys.finish?.invalidate(true);
    }
    return painter;
  }

  constructor(sheet, cell, phys) {
    this.sheet = sheet; this.cell = cell; this.phys = phys;
    this.backend = phys ? 'gpu' : 'cpu';
    this.brushes = new Map();
    this.pendingT = 0;
    this.stats = { sweeps: 0, lifts: 0, blots: 0, dries: 0, steps: 0, simSeconds: 0, ms: { stroke: 0, flow: 0, dry: 0, cpu: 0, frame: 0 } };
    this.baseR = paperBase(sheet.paper);
    this.compositor = new Compositor(sheet.n, this.baseR);
    this.cursor = null;
    this.dt = phys ? 0.6 : 2;
  }

  pts(o) {
    const c = this.cell;
    return o.pts.map(([x, y, p]) => ({ x: x / c, y: y / c, p }));
  }

  brush(desc) {
    let b = this.brushes.get(desc.id);
    if (!b) { b = brushOf(desc, this.cell); this.brushes.set(desc.id, b); }
    return b;
  }

  async sweep(o) {
    const { sheet, phys } = this;
    const t0 = performance.now();
    const brush = this.brush(o.brush), path = this.pts(o);
    // Match Paint Lab's sub-cell continuous step (0.7 cells) so stroke edges stay smooth at every resolution
    const spacing = 0.7;
    if (phys) {
      // No wait for the last stroke's reservoir to come back: dip() reloads every hair, this stroke's plan is built
      // now from that load, and the GPU runs submissions in order, so strokes and flows pipeline.
      dip(brush, { water: o.water, conc: o.conc });
      phys.sectionWrote = false; phys.sectionGpuOnly = true;
      try { stroke(brush, sheet, path, { upright: o.upright, speed: o.speed, spacing }); }
      finally { phys.sectionGpuOnly = false; }
    } else {
      dip(brush, { water: o.water, conc: o.conc });
      stroke(brush, sheet, path, { upright: o.upright, speed: o.speed, spacing });
    }
    const end = path[path.length - 1];
    this.cursor = { x: end.x, y: end.y, r: brush.radius, flat: !!o.brush.flat, conc: o.conc };
    this.stats.sweeps++;
    this.stats.ms.stroke += performance.now() - t0;
    // the wash flows for as long as the stroke took; the brush itself does not wait for it
    this.pendingT += pathLen(o.pts) / o.speed;
    await this.flowPending(false);
  }

  /** Run the flow owed by the strokes since the last one: on the GPU in 0.6 s steps, on the CPU in 2 s steps. */
  async flowPending(all) {
    // A CPU step costs about the same whatever its dt (its solvers dominate), so the CPU takes one step for
    // several strokes' worth of time. The GPU keeps 0.6 s steps but runs them every few strokes, so the strokes
    // between flows go to the device back to back.
    const quantum = this.phys ? 2.4 : 16;
    if (this.pendingT < quantum && !(all && this.pendingT > 0.05)) return;
    const t = this.pendingT; this.pendingT = 0;
    const n = this.phys ? Math.max(1, Math.min(8, Math.round(t / 0.6))) : 1;
    await this.flow(n, Math.min(this.phys ? 0.6 : 1.5, t / n));
  }

  /** Transport options on the GPU, set only when they change. Between strokes the pinned-edge geometry is reused
   *  (as Spore Studies does); a settle refreshes it every 160 steps. */
  gpuOptions(dt, settling) {
    const key = `${dt.toFixed(4)}|${settling ? 1 : 0}`;
    if (key === this.optKey) return;
    this.optKey = key;
    this.phys.setOptions({ ...TRANSPORT, dt, ...(settling ? { edgeLag: 160, edgeLagMaxDt: 2.5 } : { edgeLag: 10000, edgeLagMaxDt: 0.7 }) });
  }

  async flow(n, dt, settling = false) {
    const { phys, sheet } = this;
    const t0 = performance.now();
    if (phys) {
      // waits for the strokes queued since the last flow to be laid, so the flow always follows them
      this.gpuOptions(dt, settling);
      await phys.step(n, { checkWet: false });
    } else {
      const o = { ...TRANSPORT, dt };
      for (let i = 0; i < n; i++) step(sheet, o);
    }
    this.stats.steps += n; this.stats.simSeconds += n * dt;
    this.stats.ms.flow += performance.now() - t0;
  }

  async settle(o) {
    // on the CPU a short settle is folded into the next flow rather than costing a step of its own
    if (!this.phys && o.seconds < 20) { this.pendingT += o.seconds; return; }
    await this.flowPending(true);
    // the GPU takes the settle in the proof's own steps (at most 24 of them); the CPU in at most three
    const max = this.phys ? 24 : 1;
    const n = Math.max(1, Math.min(max, Math.round(o.seconds / o.dt)));
    await this.flow(n, o.seconds / n, true);
  }

  async dry() {
    const { phys, sheet } = this;
    await this.flowPending(true);
    const t0 = performance.now();
    if (phys) {
      await phys.sectionPending;
      this.gpuOptions(0.6, true);
      if (phys.sheet.ef) { phys.sheet.ef.stale = true; phys.sheet.ef.madeAt = -Infinity; }
      await phys.sheet.dry(200000, { levelMax: 200, dt: 14, analyticTail: true, allowWet: true });
      await phys.fix(sheet, null, { foldOnGpu: false });
    } else {
      // a short real settle, then the wash is fixed where it lies (no tail of slow evaporation steps)
      step(sheet, { ...TRANSPORT, dt: 3 });
      this.stats.steps += 1; this.stats.simSeconds += 3;
      for (let i = 0; i < sheet.n; i++) {
        sheet.W[i] = 0; sheet.s[i] = 0; sheet.M[i] = 0;
        for (let k = 0; k < sheet.K; k++) { sheet.D[k][i] += sheet.G[k][i] + sheet.P[k][i]; sheet.G[k][i] = 0; sheet.P[k][i] = 0; }
      }
      sheet.wetDirty = 1;
      fix(sheet);
    }
    this.stats.dries++;
    this.stats.ms.dry += performance.now() - t0;
  }

  /** CPU-side work on the sheet (lifts, blots): bring the GPU's state down first and send it back after. */
  async onCpu(work) {
    const { phys, sheet } = this;
    await this.flowPending(true);
    const t0 = performance.now();
    if (phys) { await phys.sectionPending; await phys.syncAll(sheet); }
    work();
    if (phys) { phys.upload(sheet); phys.finish?.invalidate(false); }
    this.stats.ms.cpu += performance.now() - t0;
  }

  async lifts(list) {
    await this.onCpu(() => {
      for (const o of list) {
        const brush = brushOf(o.brush, this.cell);
        // lifting takes each cell's peak contact, so its result does not hang on the step; a step of a fifth of the
        // brush keeps wide flat lifts quick
        liftStroke(this.sheet, brush, this.pts(o), { strength: o.strength, feather: o.feather, upright: o.brush.flat ? 'sweep' : false, spacing: Math.max(0.7, brush.radius * 0.2) });
        const end = o.pts[o.pts.length - 1];
        this.cursor = { x: end[0] / this.cell, y: end[1] / this.cell, r: brush.radius, flat: !!o.brush.flat, conc: null };
        this.stats.lifts++;
      }
    });
  }

  async blot(o) {
    const { sheet, cell } = this, { w, h } = sheet;
    const m = new Float32Array(w * h);
    for (let j = 0; j < h; j++) {
      const ym = (j + 0.5) * cell;
      for (let i = 0; i < w; i++) m[j * w + i] = o.mask((i + 0.5) * cell, ym);
    }
    await this.onCpu(() => blot(sheet, m, { strength: o.strength, pigmentShare: o.pigmentShare, looseShare: o.looseShare }));
    this.cursor = null;
    this.stats.blots++;
  }

  /**
   * The sheet as RGBA bytes. With `fine` and WebGPU, the Paint Lab's 2x sub-cell finish (finish-gpu.js): wash edges
   * traced between cells and granulation spread over the paper's own relief, at twice the sheet's resolution.
   * Otherwise one pixel a cell. Returns { rgba, w, h, fine }; with a `target` ({ canvas, ctx }: an OffscreenCanvas and
   * its configured WebGPU context) the GPU draws the frame there and it comes back as { bitmap, w, h }, never leaving
   * the GPU.
   */
  async frame({ fine = false, target = null } = {}) {
    const { phys, sheet } = this;
    const t0 = performance.now();
    try {
      if (phys) await phys.sectionPending;
      if (fine && phys?.finish && !phys.lost) {
        await phys.syncAll(sheet);
        try {
          const r = await phys.finish.render({ sheet, pigments: PIGMENTS, paper: sheet.paper, baseR: this.baseR });
          return { rgba: r.fineRgba, w: r.fineWidth, h: r.fineHeight, fine: true };
        } catch (err) { this.fineError = err?.message ?? String(err); }
      }
      if (phys?.composer && !phys.lost) {
        // composite on the GPU (Paint Lab's composer: base, the GPU's top layer and the wet wash) and read back
        // only the pixels; the dried layers under the top one are folded into the base here when they change
        const { base, changed } = this.compositor.frozenBase(sheet);
        if (changed || !this.baseSent) { phys.setBase(Float32Array.from(base)); this.baseSent = true; }
        if (target) {
          if (target.canvas.width !== sheet.w || target.canvas.height !== sheet.h) { target.canvas.width = sheet.w; target.canvas.height = sheet.h; }
          phys.composer.draw(target.ctx);
          return { bitmap: target.canvas.transferToImageBitmap(), w: sheet.w, h: sheet.h, fine: false };
        }
        phys.composer.draw(null);
        return { rgba: await phys.composer.readPixels(), w: sheet.w, h: sheet.h, fine: false };
      }
      if (phys) await phys.syncAll(sheet);
      return { rgba: this.compositor.rgba(sheet), w: sheet.w, h: sheet.h, fine: false };
    } finally { this.stats.ms.frame += performance.now() - t0; }
  }

  close() { this.brushes.clear(); }
}

const abortError = () => Object.assign(new Error('painting cancelled'), { name: 'AbortError' });

/**
 * Paint `ops` with `painter`. `onFrame({ rgba, progress, stage, cursor })` is called at most every `frameMs`
 * (and once at the end); `isCancelled()` is polled between operations.
 */
export async function paintPlan(painter, ops, { onFrame = null, onStage = null, frameMs = 120, fine = false, fineFinal = true, target = null, finalFrame = true, progressBase = 0, progressScale = 1, isCancelled = () => false, now = () => performance.now() } = {}) {
  const total = ops.reduce((s, o) => s + opCost(o), 0) || 1;
  let done = 0, stage = '', lastFrame = -Infinity;
  const show = async (force = false) => {
    if (!onFrame) return;
    const t = now();
    if (!force && t - lastFrame < frameMs) return;
    const img = await painter.frame({ fine: force ? fineFinal : fine, target });
    lastFrame = now();
    const { w, h } = painter.sheet, c = painter.cursor;
    const prog = Math.min(1, progressBase + progressScale * (done / total));
    await onFrame({ ...img, progress: force && prog > 0.999999 ? 1 : prog, stage, cursor: c && { ...c, fx: c.x / w, fy: c.y / h, fr: c.r / w }, stats: painter.stats, final: force, cell: painter.cell });
  };
  for (let i = 0; i < ops.length; i++) {
    if (isCancelled()) throw abortError();
    const o = ops[i];
    switch (o.op) {
      case 'stage': stage = o.label; onStage?.(o); break;
      case 'sweep': await painter.sweep(o); break;
      case 'settle': await painter.settle(o); break;
      case 'dry': await painter.dry(); painter.cursor = null; break;
      case 'blot': await painter.blot(o); break;
      case 'lift': {
        const list = [o];
        while (ops[i + 1]?.op === 'lift') list.push(ops[++i]);
        for (const q of list) done += opCost(q);
        await painter.lifts(list);
        await show();
        continue;
      }
      default: throw new Error(`unknown plan operation ${o.op}`);
    }
    done += opCost(o);
    if (o.op !== 'stage') await show();
  }
  await painter.flowPending(true);
  painter.cursor = null;
  done = total;
  if (finalFrame) await show(true);
}

/** Bilinear upsampling of dried layers (pigment per unit area, so values carry over) onto a finer grid. */
export function upsampleLayers(layers, w, h, W, H) {
  const zero = new Float32Array(W * H);
  const sx = w / W, sy = h / H;
  const xi = new Int32Array(W), xj = new Int32Array(W), xt = new Float32Array(W);
  for (let X = 0; X < W; X++) { const u = Math.min(w - 1, Math.max(0, (X + 0.5) * sx - 0.5)), i = Math.floor(u); xi[X] = i; xj[X] = Math.min(w - 1, i + 1); xt[X] = u - i; }
  return layers.map(layer => layer.map(plane => {
    let any = false; for (let i = 0; i < plane.length; i++) if (plane[i] !== 0) { any = true; break; }
    if (!any) return zero;
    const out = new Float32Array(W * H);
    for (let Y = 0; Y < H; Y++) {
      const v = Math.min(h - 1, Math.max(0, (Y + 0.5) * sy - 0.5)), j = Math.floor(v), j1 = Math.min(h - 1, j + 1), ty = v - j;
      const r0 = j * w, r1 = j1 * w, o = Y * W;
      for (let X = 0; X < W; X++) {
        const a = plane[r0 + xi[X]] + (plane[r0 + xj[X]] - plane[r0 + xi[X]]) * xt[X];
        const b = plane[r1 + xi[X]] + (plane[r1 + xj[X]] - plane[r1 + xi[X]]) * xt[X];
        out[o + X] = a + (b - a) * ty;
      }
    }
    return out;
  }));
}

/**
 * Paint a whole sky in two passes: the washes ('base' operations) on a sheet of `baseCell` mm, then, once they
 * are dry, the fine brushwork ('detail' operations) on a sheet of `detailCell` mm laid over the same dried washes
 * (upsampled). With detailCell equal to baseCell both passes share one sheet. Returns the painter that holds the
 * finished sheet; `onPass(name, painter)` is told when each sheet starts.
 */
export async function paintSky(ops, { phys = null, baseCell, detailCell = baseCell, paperFor = makeCloudPaper, onPass = null, ...opts }) {
  const base = ops.filter(o => o.pass !== 'detail'), det = ops.filter(o => o.pass === 'detail');
  const cost = list => list.reduce((s, o) => s + opCost(o), 0);
  // the fine sheet's cells cost more: weigh its share of the bar by its area
  const area = (baseCell / detailCell) ** 2;
  const cBase = cost(base), cDet = cost(det) * (phys ? Math.sqrt(area) : 1), total = cBase + cDet || 1;
  const first = await Painter.create({ cell: baseCell, paper: await paperFor(baseCell), phys });
  onPass?.('base', first);
  await paintPlan(first, base, { ...opts, progressBase: 0, progressScale: cBase / total, finalFrame: !det.length });
  if (!det.length) return first;
  let second = first;
  if (Math.abs(detailCell - baseCell) > 1e-9) {
    if (phys) { await phys.sectionPending; await phys.syncAll(first.sheet); }
    const { sheet } = first, paper = await paperFor(detailCell);
    const layers = upsampleLayers(sheet.layers, sheet.w, sheet.h, paper.w, paper.h);
    second = await Painter.create({ cell: detailCell, paper, phys, layers });
    for (const k of Object.keys(first.stats)) if (typeof first.stats[k] === 'number') second.stats[k] += first.stats[k];
    for (const k of Object.keys(first.stats.ms)) second.stats.ms[k] += first.stats.ms[k];
    first.close();
    onPass?.('detail', second);
  }
  await paintPlan(second, det, { ...opts, progressBase: cBase / total, progressScale: cDet / total, finalFrame: true });
  return second;
}
