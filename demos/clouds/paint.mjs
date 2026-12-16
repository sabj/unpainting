// Carry out a sky plan (sky.mjs) on the physical Unpainting sheet, on WebGPU from the first stroke to the picture: cold-press
// paper, the section brush, the sheet's water and pigment transport, tissue blots, damp-brush lifts and Kubelka-Munk
// compositing, all on the engine Paint Lab paints with (live-sheet.js over engine-core.js, from demos/lab/media). The CPU
// plans each stroke and lift; nothing of the sheet comes back but the finished picture. Without WebGPU the page shows
// recorded skies. DOM free: runs in a module worker and in Node (clouds.test.mjs).
import { DEFAULTS, createSheet, blot, setTilt } from '../lab/media/sheet.js';
import { createBrush, dip } from '../lab/media/brush.js';
import { paperReflectance } from '../lab/media/papers.js';
import { LiveSheet } from '../lab/media/gpu/live-sheet.js';
import { PIGMENTS } from './palette.js';
import { tissueContact } from './blot-mask.mjs';
import { W_MM, H_MM, opCost } from './sky.mjs';

/** The bare paper's reflectance (0..1, 3 a cell): its colour lit across its own cold-press relief (Paint Lab's paper). */
export function paperBase(paper) {
  return paperReflectance(paper, 'cold', 25.4 / paper.mmPerCell);
}

/** The sheet's transport: the engine defaults with the proof's fine postcard settling. */
export const TRANSPORT = Object.freeze({ ...DEFAULTS, fixedBed: 0, granFill: 1.2, slideCap: 1, gran: 0.6 });
export const PAPER_SEED = 11;

/** The postcard's size in cells and its paper recipe at `cell` mm per cell (scripts/lab/clouds-101-proof.mjs makeStudioSheet), for paper-gpu.js. */
export function cloudPaperRecipe(cell, seed = PAPER_SEED) {
  return {
    w: Math.round(W_MM / cell), h: Math.round(H_MM / cell),
    options: { relief: 'cold', tooth: 0.35, cockle: { rmsMm: 0.01 }, seed, mmPerCell: cell, coldPress: { mmPerCell: cell, bumpMm: [0.25, 0.85], cover: 2.0, swell: 0.14 } },
  };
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

/** A painter for one sky on `device`: owns the sheet on the GPU and carries out plan operations. Use `await Painter.create({ cell, paper, device })`. */
export class Painter {
  static async create({ cell, paper, device }) {
    const sheet = createSheet(paper, PIGMENTS);
    setTilt(sheet, 0, 'bottom');
    const live = await LiveSheet.create(device, { sheet, O: { ...TRANSPORT, dt: 0.6 }, baseR: paperBase(paper) });
    live.brushBack = false;
    return new Painter(sheet, cell, live);
  }

  constructor(sheet, cell, live) {
    this.sheet = sheet; this.cell = cell; this.live = live;
    this.brushes = new Map();
    this.pendingT = 0;
    this.stats = { sweeps: 0, lifts: 0, blots: 0, dries: 0, steps: 0, simSeconds: 0, ms: { stroke: 0, flow: 0, dry: 0, lift: 0, frame: 0 } };
    this.cursor = null;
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
    const t0 = performance.now();
    const brush = this.brush(o.brush), path = this.pts(o);
    // dip() reloads every hair, so the stroke is planned from that load at once and the GPU's answer is not settled into
    // the brush (brushBack false): the strokes and flows queue on the GPU in order and nothing waits for them here.
    // Paint Lab's sub-cell step (0.7 cells) keeps edges smooth at every size.
    dip(brush, { water: o.water, conc: o.conc });
    this.live.stroke(brush, path, { upright: o.upright, speed: o.speed, spacing: 0.7 });
    const end = path[path.length - 1];
    this.cursor = { x: end.x, y: end.y, r: brush.radius, flat: !!o.brush.flat, conc: o.conc };
    this.stats.sweeps++;
    this.stats.ms.stroke += performance.now() - t0;
    // the wash flows for as long as the stroke took; the brush itself does not wait for it
    this.pendingT += pathLen(o.pts) / o.speed;
    await this.flowPending(false);
  }

  /** Run the flow owed by the strokes since the last one, in 0.6 s steps every few strokes, so the strokes between flows go to the device back to back. */
  async flowPending(all) {
    if (this.pendingT < 2.4 && !(all && this.pendingT > 0.05)) return;
    const t = this.pendingT; this.pendingT = 0;
    const n = Math.max(1, Math.min(8, Math.round(t / 0.6)));
    await this.flow(n, Math.min(0.6, t / n));
  }

  /** Transport options, set only when they change. Between strokes the pinned-edge geometry is reused (as Spore Studies
   *  does); a settle refreshes it every 160 steps. */
  options(dt, settling) {
    const key = `${dt.toFixed(4)}|${settling ? 1 : 0}`;
    if (key === this.optKey) return;
    this.optKey = key;
    this.live.setOptions({ ...TRANSPORT, dt, ...(settling ? { edgeLag: 160, edgeLagMaxDt: 2.5 } : { edgeLag: 10000, edgeLagMaxDt: 0.7 }) });
  }

  async flow(n, dt, settling = false) {
    const t0 = performance.now();
    await this.live.pending;
    this.options(dt, settling);
    await this.live.step(n, { checkWet: false });
    this.stats.steps += n; this.stats.simSeconds += n * dt;
    this.stats.ms.flow += performance.now() - t0;
  }

  async settle(o) {
    await this.flowPending(true);
    const n = Math.max(1, Math.min(24, Math.round(o.seconds / o.dt)));
    await this.flow(n, o.seconds / n, true);
  }

  async dry() {
    await this.flowPending(true);
    const t0 = performance.now();
    await this.live.pending;
    this.options(0.6, true);
    const ef = this.live.gpu.ef; if (ef) { ef.stale = true; ef.madeAt = -Infinity; }
    await this.live.dry(200000, { levelMax: 200, dt: 14, analyticTail: true, allowWet: true });
    this.stats.dries++;
    this.stats.ms.dry += performance.now() - t0;
  }

  async lifts(list) {
    await this.flowPending(true);
    const t0 = performance.now();
    for (const o of list) {
      const brush = brushOf(o.brush, this.cell);
      // lifting takes each cell's peak contact, so its result does not hang on the step; a step of a fifth of the
      // brush keeps wide flat lifts quick
      await this.live.lift(brush, this.pts(o), { strength: o.strength, feather: o.feather, upright: o.brush.flat ? 'sweep' : false, spacing: Math.max(0.7, brush.radius * 0.2) });
      const end = o.pts[o.pts.length - 1];
      this.cursor = { x: end[0] / this.cell, y: end[1] / this.cell, r: brush.radius, flat: !!o.brush.flat, conc: null };
      this.stats.lifts++;
    }
    this.stats.ms.lift += performance.now() - t0;
  }

  async blot(o) {
    const { sheet, cell } = this, { w, h } = sheet;
    await this.flowPending(true);
    await this.live.pending;
    // the tissue's contact is made on the GPU from the sky's fields (blot-mask.mjs); op.mask is its CPU reference
    await blot(sheet, tissueContact(this.live.device, o.tissue, { w, h, cell }), { strength: o.strength, pigmentShare: o.pigmentShare, looseShare: o.looseShare });
    this.cursor = null;
    this.stats.blots++;
  }

  /**
   * The sheet as a picture. With `fine`, Paint Lab's 2x finish (finish-live.js: wash edges traced between cells,
   * granulation over the paper's own relief), read back once as { rgba, w, h, fine }. Otherwise the composer's frame, one
   * pixel a cell: drawn into `target` ({ canvas, ctx }: an OffscreenCanvas and its WebGPU context) and returned as
   * { bitmap, w, h }, never leaving the GPU; without a target, read back as { rgba, w, h }.
   */
  async frame({ fine = false, target = null } = {}) {
    const { live, sheet } = this;
    const t0 = performance.now();
    try {
      if (fine) { const r = await live.picture(); return { rgba: r.rgba, w: r.width, h: r.height, fine: true }; }
      await live.pending;
      if (target) {
        if (target.canvas.width !== sheet.w || target.canvas.height !== sheet.h) { target.canvas.width = sheet.w; target.canvas.height = sheet.h; }
        live.draw(target.ctx);
        return { bitmap: target.canvas.transferToImageBitmap(), w: sheet.w, h: sheet.h, fine: false };
      }
      return { rgba: await live.readPixels(), w: sheet.w, h: sheet.h, fine: false };
    } finally { this.stats.ms.frame += performance.now() - t0; }
  }

  close() { this.brushes.clear(); this.live.destroy(); }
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

/**
 * Paint a whole sky on `device`: the washes ('base' operations), then, once they are dry, the fine brushwork ('detail'
 * operations) on the same sheet. `paperFor(cell)` makes the paper (paper-gpu.js). Returns the painter that holds the
 * finished sheet; `onPass(name, painter)` is told when it starts. `painter` (a promise of one) is a fresh sheet made ahead.
 */
export async function paintSky(ops, { device, cell, paperFor, painter: ready = null, onPass = null, ...opts }) {
  const painter = (await ready?.catch(() => null)) ?? await Painter.create({ cell, paper: await paperFor(cell), device });
  try { await onPass?.('base', painter); await paintPlan(painter, ops, opts); }
  catch (err) { painter.close(); throw err; }
  return painter;
}
