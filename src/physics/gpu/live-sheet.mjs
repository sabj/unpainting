// A sheet painted live in a browser worker (Paint Lab), on the GPU from the first stroke to the saved picture. It drives
// engine-core.mjs directly: section strokes planned by brush.mjs, steps watched as they go, drying, masking fluid, the
// tissue, the lifting tool and the hair dryer as kernels, undo as copies of GPU buffers. Its colour is drawn by
// compose-gpu.mjs from the same buffers. The `sheet` it is made from keeps only what brush.mjs plans with (size, paper,
// pigments, clip and masking fluid as 0/1 masks, layer count); its water and pigment planes go to the GPU once and are
// dropped. Nothing is read back in the paint loop: a stroke's brush comes back (a few hundred floats), a step's wet tile
// count, and the whole sheet only when asked for (read(), to keep a copy on disk).
import { Engine } from './engine-core.mjs';
import { Composer } from './compose-gpu.mjs';
import { PencilGpu } from './pencil-gpu.mjs';
import { PenGpu, planPen, TOUCH } from './pen-gpu.mjs';
import { beginPlan, markFlow, packPlan, planInfo, settleHairs } from './section-plan.mjs';
import { stroke as brushStroke, planRowStroke } from '../brush.mjs';
import { RowBrushGpu } from './row-brush-gpu.mjs';
import { FinishLive } from './finish-live.mjs';
import { markTiles } from './mark-tiles.mjs';
import { LiftGpu, liftArgs, liftSums } from './lift-gpu.mjs';
import { planLift, liftResult } from '../lift.mjs';

const FIELDS = ['W', 's', 'M', 'ever', 'G', 'P', 'D'];

export class LiveSheet {
  /**
   * Put `sheet` (sheet.mjs, its planes as they are) on `device`. `O` the physics options, `baseR` the paper's reflectance
   * (n x 3) with any older layers in it, `graphite` (n), `composer` one to reuse (a sheet with more pigments), `warm` false
   * to let the sheet's shaders compile after the first frame.
   */
  static async create(device, { sheet, O, baseR = null, graphite = null, composer = null, warm = true }) {
    const s = new LiveSheet(); let failure = null;
    s.device = device; s.sheet = sheet; s.pending = Promise.resolve(); s.waiting = new Map(); s.seq = 0;
    s.wetTiles = 0; s.surfaceTiles = 0; s.surfaceWet = sheet.M.some(v => v !== 0);
    const o = { ...O, mmPerCell: sheet.paper?.mmPerCell > 0 ? sheet.paper.mmPerCell : (O.mmPerCell > 0 ? O.mmPerCell : 0.3) };
    if (sheet.tilt) { o.tiltX = sheet.tilt.x ?? 0; o.tiltY = sheet.tilt.y ?? 0; }
    const top = sheet.layers.at(-1) ?? null, count = sheet.layers.length;
    s.engine = await Engine.create(device, {
      sheet, top, O: o,
      options: { resident: true, persistent: true, batch: false, asyncPipelines: true, lazyPipelines: true, deferPipelines: !warm, maxLvSubs: 16, edgeLag: o.edgeLag ?? (o.realtime ? 64 : 0) },
      onBrush: (slot, seq, state) => s.arrived(seq, state),
      onError: (text, device, error) => s.fail(error ?? new Error(text)),
    });
    // the pigments the steps work on: those wet or in the top layer, and each stroke's (as the Lab's adapter kept them)
    const holds = a => a?.some(v => v !== 0);
    s.wetBits = 0; s.topBits = 0;
    for (let k = 0; k < sheet.K; k++) { if ([sheet.G[k], sheet.P[k], sheet.D[k]].some(holds)) s.wetBits |= 1 << k; if (holds(top?.[k])) s.topBits |= 1 << k; }
    s.engine.gpu.setAct((s.wetBits | s.topBits) >>> 0);
    // brush.mjs plans against these; the planes themselves now live on the GPU
    for (const f of FIELDS) sheet[f] = null;
    sheet.layers = Array.from({ length: count }, () => []); sheet.fixedBedLower = null;
    s.composer = composer ?? new Composer(device);
    try { await s.composer.ready; } catch (e) { failure = e; }
    if (failure) { s.engine.gpu.destroy(); throw failure; }
    s.composer.setPigments(sheet.pigments);
    if (!composer) { s.composer.size(sheet.w, sheet.h); if (baseR) s.composer.setBase(baseR); if (graphite) s.composer.setGraphite(graphite); }
    s.composer.bind(s.engine.gpu);
    // the dried layers under the top, oldest first: the engine's archive ids (0 for one glazed into the paper at create)
    s.ids = new Array(Math.max(0, count - 1)).fill(0); s.saved = Object.assign(new Map(), { live: s });
    s.link = new Link(s); sheet._gpu = s.link;
    return s;
  }
  // brushBack false: a section stroke's brush keeps the state it was planned to (as a plan runner that dips before every
  // stroke wants), and the GPU's answer is not waited for or settled into it
  get gpu() { return this.engine.gpu; }
  get knownDry() { return this.gpu.knownDry; }
  get K() { return this.gpu.K; }
  get o() { return this.gpu.o; }
  // A sheet made with warm false compiles its shaders after the first frame: its first operations wait for them.
  // Once the sheet failed (fail()), every operation rejects with the first error.
  run(m) { return this.failure ? this.rejected() : this.runNow(m); }
  async runNow(m) { if (this.gpu.pipelinesReady) await this.gpu.ensureReady(); return this.engine.run(m); }
  // the first failure as a rejected promise, already handled, so an operation nobody awaits raises no unhandled rejection
  rejected() { const p = Promise.reject(this.failure); p.catch(() => {}); return p; }

  // A section stroke's brush comes back as a ticket: settled by the engine's onBrush, rejected when the sheet fails.
  ticket(seq) { return this.failure ? this.rejected() : new Promise((resolve, reject) => this.waiting.set(seq, { resolve, reject })); }
  arrived(seq, state) { const t = this.waiting.get(seq); this.waiting.delete(seq); t?.resolve(state); }
  /**
   * The sheet cannot go on (a device error or loss, a failure in GPU work nobody awaited, a stroke that failed to go
   * down, or destroy()): every brush still owed rejects with the first error, `pending` rejects with it, and so does
   * every later operation. `report` false (destroy) does not call onError.
   */
  fail(error, { report = true } = {}) {
    const first = !this.failure;
    if (first) { this.failure = error instanceof Error ? error : new Error(String(error)); this.failed = this.failure.message; }
    for (const t of this.waiting.values()) t.reject(this.failure);
    this.waiting.clear();
    this.pending = this.rejected();
    if (first && report) this.onError?.(this.failed);
  }

  setOptions(o) {
    const next = { ...o };
    if (next.realtime !== undefined && next.edgeLag === undefined) next.edgeLag = next.realtime ? 64 : 0;
    this.gpu.setOptions(next);
  }

  /** A stroke of `brush` along `path` (brush.mjs stroke options). Its brush comes back by the time `pending` resolves. */
  stroke(brush, path, options = {}) { if (this.failure) return this.rejected(); brushStroke(brush, this.sheet, path, options); return this.pending; }

  /** `n` steps; with `checkWet`, whether anything is still wet. `yieldControl` may throw to stop before a step. */
  async step(n, { checkWet = true, yieldControl = null } = {}) {
    await this.pending;
    if (this.knownDry) { this.wetTiles = 0; this.surfaceTiles = 0; this.surfaceWet = false; return false; }
    const r = await this.run({ op: 'advance', n, checkWet, yieldControl });
    if (!r) return true;
    Object.assign(this, { wetTiles: r.wetTiles, surfaceTiles: r.surfaceTiles, surfaceWet: r.surfaceWet });
    return r.wet;
  }
  /** Steps in whole quanta of `quantum`, stopping at the first quantum after which no water stands on the surface. */
  async stepSurface(steps, quantum) {
    if (!Number.isInteger(quantum) || quantum < 1 || !Number.isInteger(steps) || steps < quantum || steps % quantum) throw new Error('surface batch needs whole observation quanta');
    if (this.knownDry) return { wet: false, steps: 0 };
    let ran = 0, wet = true;
    while (ran < steps) { wet = await this.step(quantum); ran += quantum; if (!wet || !this.surfaceWet) break; }
    return { wet, steps: ran };
  }
  /** Dry the sheet (engine-core dryWatched), then fix it. Returns the steps taken. */
  async dry(max, params = {}, { budgetMs = Infinity, onProgress = null } = {}) {
    await this.pending;
    const t = await this.run({ op: 'dryWatched', max, params, budgetMs, onProgress });
    this.wetTiles = 0; this.surfaceTiles = 0; this.surfaceWet = false;
    await this.fix();
    return t;
  }
  /** The wet paint becomes the top dried layer; the old top stays in the engine and is glazed into the composer's base. Resolves whether it fixed. */
  async fix() {
    await this.pending;
    const r = await this.run({ op: 'fix', topMask: this.gpu.topMask });
    if (!r.pushed) return false;
    this.wetBits = 0; this.topBits = r.topMask ?? 0; this.run({ op: 'act', mask: this.topBits >>> 0 });
    const layers = this.sheet.layers;
    if (r.hadTop) { this.ids.push(r.archive ?? 0); if (r.archive) this.composer.retire(this.gpu.archives.get(r.archive)); }
    layers.push([]);
    this.wetTiles = 0; this.surfaceTiles = 0; this.surfaceWet = false;
    return true;
  }

  // --- masking fluid, tissue, lifting tool, hair dryer
  /** The masking fluid's 0/1 mask, laid now (sheet.mjs applyResist calls this through the link). */
  setResist(mask) { this.run({ op: 'resist', mask }); }
  /** The fluid comes off the wet planes and the top (sheet.mjs liftResistGpu); keepLayers takes it off the layers under. */
  liftResist(keep, top) { this.run({ op: 'resistLift', keep, top }); }
  /** The dried layers at `indices` (under the top) keep `keep` of every cell, in the engine; the base is glazed again. */
  keepLayers(indices, keep) {
    const ids = this.held(indices.map(i => this.ids[i]));
    if (!ids.length) return;
    this.run({ op: 'keepLayers', ids, keep }); this.refold(); this.fixedBed();
  }
  /** The fixed bed summed again from the layers the engine holds (after a layer was edited). */
  fixedBed() { if (this.o.fixedBed > 0 && this.ids.every(id => id)) this.run({ op: 'fixedBed', lower: this.held(this.ids).map(id => ({ id })) }); }
  /**
   * A damp brush's lift (lift.mjs planLift, lift-gpu.mjs) along `path`, through the wet paint, the top and every dried
   * layer the engine holds. Resolves to what lift.mjs liftStroke returns.
   */
  async lift(brush, path, options = {}) {
    await this.pending;
    const { plan, cells } = planLift(this.sheet, brush, path, options), args = liftArgs(this.sheet, plan), ids = this.held(this.ids);
    for (let k = 0; k < this.K; k++) if (!args.pig[4 * k + 2]) this.wetBits |= 1 << k;
    this.run({ op: 'act', mask: (this.wetBits | this.topBits) >>> 0 });
    this.surfaceWet = true; this.wetTiles ||= 1; this.surfaceTiles ||= 1;
    const v = await this.run({ ...args, ids });
    if (cells) { this.refold(); this.fixedBed(); }
    return liftResult(plan, cells, liftSums(v, this.K, []));
  }
  // archive ids the engine holds, each made the sheet's own first when an undo state still holds its buffer (copy on write)
  held(ids) {
    const out = ids.filter(id => id), g = this.gpu;
    for (const id of out) {
      const item = g.archives.get(id);
      if (!this.saved.has(item.buffer)) continue;
      const copy = this.device.createBuffer({ size: item.buffer.size, usage: item.buffer.usage }), enc = this.device.createCommandEncoder();
      enc.copyBufferToBuffer(item.buffer, 0, copy, 0, item.buffer.size); this.device.queue.submit([enc.finish()]);
      g.archives.set(id, { buffer: copy, ks: item.ks });
    }
    return out;
  }
  // the composer's base glazed again from the paper and the engine's layers, in the engine's turn
  refold() { this.run({ op: 'idle' }).then(() => this.composer.refold(this.ids.filter(id => id).map(id => this.gpu.archives.get(id)))); }
  /** A tissue press: `contact` (n floats) and the values sheet.mjs blot passes. Resolves to what it took. */
  blot(contact, values) { return this.run({ op: 'blot', contact, values }); }
  /** The damp lifting tool's pull on the pores after its blot: pore pigment under `mask` (0/1 over `rect`) keeps 60%, not under masking fluid. */
  liftPores(mask, rect) {
    const { w, n } = this.sheet, keep = new Float32Array(n).fill(1), r = this.sheet.resist;
    for (let j = 0; j < mask.length; j++) if (mask[j]) { const i = (rect[1] + Math.floor(j / rect[2])) * w + rect[0] + j % rect[2]; if (!r?.[i]) keep[i] = 0.6; }
    return this.edit(g => g.edits.pores(g, keep));
  }
  /** The wet paint dried where it lies, with no flow (sheet-edits settle), then fixed. */
  async settle() { await this.pending; await this.edit(g => g.edits.settle(g)); return this.fix(); }
  /** Blow a hair dryer (dryer.js) at `at` for `seconds`; `air` its rates. */
  blow(dryer, at, seconds, air) { return this.edit(g => g.edits.blow(g, dryer, at, seconds, air)); }
  edit(fn) { return this.run({ op: 'idle' }).then(() => { const g = this.gpu; g.edited(); fn(g); this.surfaceWet = true; }); }

  /** A dip pen (pen.mjs) along `path` (pen-gpu.mjs). Resolves when the pen's ink, drop and clock are back on `pen`. */
  async pen(pen, path, options = {}, flows = null) { await this.pending; return this.penNow(pen, path, options, flows); }
  async penNow(pen, path, options, flows) {
    this.pens ??= new PenGpu(this.device);
    if (pen.conc) { for (let k = 0; k < pen.conc.length; k++) if (pen.conc[k]) this.wetBits |= 1 << k; this.run({ op: 'act', mask: (this.wetBits | this.topBits) >>> 0 }); }
    await this.run({ op: 'idle' }); this.gpu.edited();
    this.surfaceWet = true; this.wetTiles ||= 1; this.surfaceTiles ||= 1;
    if (path.length) {   // the tiles the nib can wet
      const r = Math.ceil(pen.nib + pen.flex + pen.reach + pen.pad + 6), xs = path.map(q => q.x), ys = path.map(q => q.y);
      const x0 = Math.floor(Math.min(...xs)) - r, y0 = Math.floor(Math.min(...ys)) - r;
      markTiles(this.gpu, [x0, y0, Math.ceil(Math.max(...xs)) + r - x0 + 1, Math.ceil(Math.max(...ys)) + r - y0 + 1]);
    }
    if (!flows?.size) { await this.pens.stroke(this.gpu, this.sheet.paper, pen, path, options); return; }
    // the sheet flows after some touches (a recorded stroke's `between`): the touches go in parts, the steps between them
    const touches = planPen(path, options); let from = 0;
    for (const [at, n] of [...flows].sort((a, b) => a[0] - b[0])) {
      if (at > from) await this.pens.run(this.gpu, this.sheet.paper, pen, touches.subarray(TOUCH * from, TOUCH * at));
      from = Math.max(from, at); await this.flowInside(n);
    }
    if (TOUCH * from < touches.length) await this.pens.run(this.gpu, this.sheet.paper, pen, touches.subarray(TOUCH * from));
  }
  // the sheet's flows inside a stroke (its `between`): run here, inside the stroke's turn (step() would wait for it)
  async flowInside(n) { await this.run({ op: 'advance', n, checkWet: false }); await this.run({ op: 'idle' }); this.gpu.edited(); }
  /** A row or tuft stroke planned by brush.mjs planRowStroke (row-brush-gpu.mjs); `flows` the steps after some of its steps. */
  async rowNow(brush, plan, flows, clip = this.sheet.clip ?? null) {
    try {
      this.rows ??= new RowBrushGpu(this.device, { w: this.sheet.w, h: this.sheet.h, paper: this.sheet.paper });
      this.rows.setClip(clip);
      for (let k = 0; k < this.K; k++) if (brush.resP?.[k] > 0 || brush.hairs.some(hr => hr.pig?.[k] > 0)) this.wetBits |= 1 << k;
      this.run({ op: 'act', mask: (this.wetBits | this.topBits) >>> 0 });
      await this.run({ op: 'idle' }); this.gpu.edited();
      this.surfaceWet = true; this.wetTiles ||= 1; this.surfaceTiles ||= 1;
      markTiles(this.gpu, plan.rect);
      this.gpu.noteWaterWrite(false);   // the glossy levelling and film mix run from here on (engine-core rowStroke)
      const st = this.rows.begin(this.gpu, brush, plan); let from = 0;
      for (const [at, n] of [...flows].sort((a, b) => a[0] - b[0])) {
        if (at > from) this.rows.run(st, from, at - from, false);
        from = Math.max(from, at); await this.flowInside(n);
      }
      this.rows.run(st, from, plan.steps - from, true);
      await this.rows.end(st);
    } finally { brush._rowBusy = false; }
  }
  // --- reads and writes of a rectangle, for a host that works on its own copy
  async readRect(rect) { await this.gpu.ensureReady(); return this.run({ op: 'down', rect }); }
  writeRect(rect, data, mask) { this.surfaceWet = true; return this.run({ op: 'up', rect, data, mask }); }
  setGraphite(graphite, rect = null) { this.composer.setGraphite(graphite, rect); }
  /** A pencil (pencil.mjs) along `path`, into the graphite the colour is drawn with (pencil-gpu.mjs). */
  async pencil(pencil, path) {
    await this.pending;
    this.pencils ??= new PencilGpu(this.device, this.sheet.paper);
    this.pencils.stroke(this.composer.gr, pencil, path);
  }
  setBase(baseR) { this.composer.setBase(baseR); }

  /** What is wet, a byte a cell (the edge feed's packed mask, n/2 bytes, read back for an overlay). */
  async wetMask() {
    await this.pending; await this.run({ op: 'idle' });
    const g = this.gpu, n = g.n, mask = new Uint8Array(n);
    if (!(g.efOn && g.b.EFP && g.p.ef_pack)) return mask.fill(1);
    const d = g.device, bytes = Math.ceil(n / 8) * 4, rb = d.createBuffer({ size: Math.max(16, bytes), usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const enc = d.createCommandEncoder(), pass = enc.beginComputePass();
    pass.setPipeline(g.p.ef_pack); pass.setBindGroup(0, g.bg.ef_pack); pass.dispatchWorkgroups(Math.ceil(n / 2048)); pass.end();
    enc.copyBufferToBuffer(g.b.EFP, 0, rb, 0, bytes); d.queue.submit([enc.finish()]);
    await rb.mapAsync(GPUMapMode.READ, 0, bytes);
    const bits = new Uint32Array(rb.getMappedRange(0, bytes).slice(0)); rb.destroy();
    for (let q = 0; q < bits.length; q++) { let word = bits[q]; for (let i = q << 3, end = Math.min(n, i + 8); i < end && word; i++, word >>>= 4) if (word & 13) mask[i] = 1; }
    return mask;
  }

  // --- undo, more pigments, a copy on disk
  /** The whole state as GPU buffers. `bytes` is their size; destroy() frees them. */
  async save() {
    await this.pending;
    const state = await this.run({ op: 'save' }), look = this.composer.save(), sh = this.sheet;
    // the pencil's loose dust and crushed tooth, when there is a pencil
    if (this.pencils) { const enc = this.device.createCommandEncoder(), n = sh.n; look.pencil = [this.pencils.loose, this.pencils.crush].map(b => { const c = this.device.createBuffer({ size: n * 4, usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST }); enc.copyBufferToBuffer(b, 0, c, 0, n * 4); return c; }); this.device.queue.submit([enc.finish()]); const done = look.destroy; look.destroy = () => { done(); for (const b of look.pencil) b.destroy(); }; look.bytes += 8 * n; }
    if (this.rows) { const c = this.device.createBuffer({ size: this.rows.cells.size, usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST }), enc = this.device.createCommandEncoder(); enc.copyBufferToBuffer(this.rows.cells, 0, c, 0, c.size); this.device.queue.submit([enc.finish()]); look.rows = { cells: c, clip: this.rows.clip }; const done = look.destroy; look.destroy = () => { done(); c.destroy(); }; look.bytes += c.size; }
    // the dried layers are shared with the sheet until it edits one (held() copies it then)
    const archives = new Map(this.gpu.archives), saved = this.saved;
    for (const { buffer } of archives.values()) saved.set(buffer, (saved.get(buffer) ?? 0) + 1);
    const release = () => { for (const { buffer } of archives.values()) { const c = saved.get(buffer) - 1; if (c > 0) { saved.set(buffer, c); continue; } saved.delete(buffer); if (![...saved.live.gpu.archives.values()].some(a => a.buffer === buffer)) buffer.destroy(); } };
    const meta = { ids: this.ids.slice(), archives, layers: sh.layers.length, resist: sh.resist?.slice() ?? null, resistStrength: sh.resistStrength?.slice() ?? null, resistFrom: sh.resistFrom ?? null, clip: sh.clip ?? null, edge: sh.edge, steps: sh.steps, clock: sh.clock };
    return { state, look, meta, bytes: state.bytes + look.bytes, destroy() { state.buffer.destroy(); look.destroy(); release(); } };
  }
  /** Put a saved state back (from this sheet, or one of the same size with fewer pigments). The saved buffers stay the caller's. */
  async restore({ state, look, meta }) {
    await this.pending;
    await this.run({ op: 'restore', state });
    this.composer.restore(look);
    const g = this.gpu, keep = new Set([...meta.archives.values()].map(a => a.buffer));
    for (const { buffer } of g.archives.values()) if (!keep.has(buffer) && !this.saved.has(buffer)) buffer.destroy();
    g.archives = new Map(meta.archives); this.ids = meta.ids.slice();
    const sh = this.sheet;
    if (this.pencils) { const enc = this.device.createCommandEncoder(), n = sh.n; [this.pencils.loose, this.pencils.crush].forEach((b, j) => { if (look.pencil) enc.copyBufferToBuffer(look.pencil[j], 0, b, 0, n * 4); else enc.clearBuffer(b); }); this.device.queue.submit([enc.finish()]); }
    if (this.rows) { if (look.rows) { const enc = this.device.createCommandEncoder(); enc.copyBufferToBuffer(look.rows.cells, 0, this.rows.cells, 0, look.rows.cells.size); this.device.queue.submit([enc.finish()]); this.rows.clip = look.rows.clip; } else this.rows.resetContacts(); }
    sh.layers = Array.from({ length: meta.layers }, () => []);
    Object.assign(sh, { resist: meta.resist?.slice() ?? null, resistStrength: meta.resistStrength?.slice() ?? null, resistFrom: meta.resistFrom, clip: meta.clip, edge: meta.edge, steps: meta.steps, clock: meta.clock });
    this.wetBits = state.ks.reduce((m, k) => m | (1 << k), 0); this.topBits = state.topMask ?? 0;
    this.surfaceWet = true; this.wetTiles = 1; this.surfaceTiles = 1;
  }
  /** The same sheet with more pigments (`sheet` the new shell, made by createSheet at the new count): a new engine, the state copied over on the GPU. */
  async grow(sheet, O) {
    const saved = await this.save();
    try {
      const next = await LiveSheet.create(this.device, { sheet, O, composer: this.composer });
      next.saved = this.saved; this.saved.live = next; next.gpu.archiveSequence = this.gpu.archiveSequence; this.gpu.archives = new Map();
      next.pencils = this.pencils; this.pencils = null; next.pens = this.pens; this.pens = null; next.rows = this.rows; this.rows = null; next.finisher = this.finisher; this.finisher = null;
      await next.restore(saved);
      this.engine.gpu.destroy(); this.dead = true;
      return next;
    } finally { saved.destroy(); }
  }
  /** The sheet's planes, its top layer, the composer's base and the pencil's graphite, read back: { fields, top, baseR, graphite }. For a copy on disk. */
  async read() {
    await this.pending;
    await this.gpu.ensureReady();
    const g = this.gpu, { n, K, w, h } = g, data = await this.run({ op: 'down', rect: [0, 0, w, h] });
    const plane = j => data.subarray(j * n, (j + 1) * n).slice();
    const fields = { W: plane(0), s: plane(1), M: Uint8Array.from(plane(2)), ever: Uint8Array.from(plane(3)), G: [], P: [], D: [] };
    for (let k = 0; k < K; k++) { fields.G.push(plane(4 + k)); fields.P.push(plane(4 + K + k)); fields.D.push(plane(4 + 2 * K + k)); }
    let top = null;
    if (g.hasTop) { const t = await g.readWords('TOP', K * n * 4); top = Array.from({ length: K }, (_, k) => new Float32Array(t, k * n * 4, n).slice()); }
    const [baseR, graphite] = await Promise.all([readBuffer(this.device, this.composer.base, n * 12), readBuffer(this.device, this.composer.gr, n * 4)]);
    return { fields, top, baseR: new Float32Array(baseR), graphite: new Float32Array(graphite) };
  }

  draw(ctx) { this.composer.draw(ctx); }
  /** The smooth view of a dry sheet (finish-live.mjs: drawn at twice the resolution, brought back), into `ctx`; nothing read back. */
  async smooth(ctx) { await this.idle(); (this.finisher ??= new FinishLive(this.device)); await this.finisher.show(this, ctx); }
  /** The picture at twice the sheet's resolution, read back once: { rgba, width, height }. */
  async picture() { await this.idle(); await this.gpu.ensureReady(); (this.finisher ??= new FinishLive(this.device)); return this.finisher.picture(this); }
  async readPixels() { await this.pending; this.composer.draw(null); return this.composer.readPixels(); }
  async idle() { await this.pending; await this.run({ op: 'idle' }); }
  destroy({ keepComposer = false } = {}) { this.dead = true; this.fail(new Error('the live sheet was destroyed'), { report: false }); try { this.gpu.destroy(); } catch { /* gone */ } this.pencils?.destroy(); this.pens?.destroy(); this.rows?.destroy(); this.finisher?.destroy(); if (!keepComposer) this.composer.destroy(); }
}

async function readBuffer(device, buffer, bytes) {
  const rb = device.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }), enc = device.createCommandEncoder();
  enc.copyBufferToBuffer(buffer, 0, rb, 0, bytes); device.queue.submit([enc.finish()]);
  await rb.mapAsync(GPUMapMode.READ); const out = rb.getMappedRange().slice(0); rb.destroy(); return out;
}

// What brush.mjs and sheet.mjs see as sheet._gpu: a section stroke is planned on the CPU and laid on the GPU; its brush
// comes back before the next stroke is planned. Masking fluid and the tissue go to the live sheet.
class Link {
  constructor(live) { Object.assign(this, { live, w: live.sheet.w, h: live.sheet.h, brushGpu: true, anyBetween: true, planning: null, strokePlanCapacity: 3900000, stats: {} }); }
  notPlanning(what) { if (this.planning) throw new Error(`gpu: ${what} inside a GPU stroke's between()`); }
  step(sheet, o) {
    if (!this.planning) throw new Error('a step outside a stroke: step the live sheet itself');
    if (this.planning.pen) { const f = this.planning.flows; f.set(this.planning.at, (f.get(this.planning.at) ?? 0) + 1); sheet.steps++; return true; }
    if (o && !this.planning.optsApplied) { this.live.setOptions(o); this.planning.optsApplied = true; }
    markFlow(this.planning); sheet.steps++;
    return true;
  }
  beginSectionPlan(sheet, brush, p) { this.notPlanning('another stroke'); return beginPlan(sheet, brush, p); }
  endSectionPlan(sheet, brush, plan, rect) {
    brush._cont = 0; delete brush._restore;
    if (!plan.n) return;
    const live = this.live, seq = ++live.seq, { data } = packPlan(sheet, plan), floor = -(2 ** -23) * Math.max(1, brush.capacity);
    const read = (v, what) => { if (!(v >= floor)) throw new Error(`GPU section brush ${what} below float32 rounding: ${v}`); return v < 0 ? 0 : v; };
    // brushBack false: nothing is read back (section-brush-gpu.mjs noBrush); the ticket still settles once the stroke is
    // submitted, and `pending` waits for the GPU to finish it, as the brush's read did
    const noBrush = live.brushBack === false;
    const back = live.ticket(seq).then(R => noBrush ? live.device.queue.onSubmittedWorkDone() : settleHairs(brush, R, 0, plan, read));
    const valid = rect.every(Number.isFinite) && rect[2] >= 1 && rect[3] >= 1 ? rect : [0, 0, this.w, this.h];
    live.wetBits |= plan.mask; live.run({ op: 'act', mask: (live.wetBits | live.topBits) >>> 0 });
    const sent = live.run({ op: 'sectionStroke', data, slot: 0, seq, info: planInfo(plan, valid, { onChunk: live.onChunk ?? undefined, noBrush }) });
    sent.catch(e => live.fail(e));   // a stroke that did not go down leaves the sheet in no known state
    live.surfaceWet = true; live.wetTiles ||= 1; live.surfaceTiles ||= 1;
    live.pending = Promise.all([sent, back]).then(() => {});
    live.pending.catch(() => {});
  }
  setResist(mask) { this.live.setResist(mask); }
  liftResist(sheet, keep, top) { this.live.liftResist(keep, top); }
  blot(sheet, contact, values) { return this.live.blot(contact, values); }
  graphite(sheet, k, plan) {
    const live = this.live; live.wetBits |= 1 << k; live.run({ op: 'act', mask: (live.wetBits | live.topBits) >>> 0 });
    live.run({ op: 'graphite', k, plan });
  }
  addDeposit(sheet, k, cells, values, max = false) {
    if (!cells.length) return;
    let x0 = this.w, y0 = this.h, x1 = -1, y1 = -1;
    for (const i of cells) { const y = (i / this.w) | 0, x = i - y * this.w; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    const live = this.live; live.wetBits |= 1 << k; live.run({ op: 'act', mask: (live.wetBits | live.topBits) >>> 0 });
    live.run({ op: 'depositAdd', k, cells, values, max, rect: [x0, y0, x1 - x0 + 1, y1 - y0 + 1] });
  }
  /** brush.mjs stroke with a row or tuft brush on this sheet: the walk planned now (its flows counted), the cells on the
   *  GPU in the live sheet's turn. The brush comes back when `live.pending` resolves; until then it cannot be planned with. */
  rowStroke(brush, sheet, path, options = {}) {
    this.notPlanning('another stroke');
    if (brush._rowBusy) throw new Error('a row brush stroke planned before its last stroke came back from the GPU');
    const flows = new Map(), planning = { pen: true, flows, at: 0 };
    const between = options.between ? s => { planning.at = s; options.between(s); } : undefined;
    this.planning = between ? planning : null;
    let plan; try { plan = planRowStroke(brush, sheet, path, { ...options, between }); } finally { this.planning = null; }
    brush._rowBusy = true;
    const live = this.live, clip = sheet.clip ?? null;   // the clip it was planned in (a later setClip may come first)
    live.pending = live.pending.then(() => live.rowNow(brush, plan, flows, clip)); live.pending.catch(() => {});
    return brush.hairs.reduce((s, hr) => s + hr.water, 0) + brush.resW;
  }
  /** pen.mjs penStroke on this sheet: the pen kernel; the sheet's flows inside the stroke are counted here, then run. */
  penStroke(pen, sheet, path, options = {}) {
    let flows = null;
    if (options.between) {
      flows = new Map(); const planning = { pen: true, flows, at: 0 };
      const ticks = planPen(path, options).length / TOUCH;
      this.planning = planning;
      try { for (let t = 1; t <= ticks; t++) { planning.at = t; options.between(t); } } finally { this.planning = null; }
    }
    const live = this.live;
    live.pending = live.pending.then(() => live.penNow(pen, path, options, flows)); live.pending.catch(() => {});
    return pen.ink;
  }
  keepLayers(sheet, indices, keep) { this.live.keepLayers(indices, keep); }
  fixedLayersChanged() {}   // keepLayers and lift sum the fixed bed again themselves
  liftStroke() { throw new Error('a lift on a live sheet: use LiveSheet.lift (its sums come back later)'); }
  syncLower() {}            // the layers under the top are the engine's
  invalidateOptical() {}
}
