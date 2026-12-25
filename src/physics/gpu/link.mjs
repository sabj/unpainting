import { recordWetCells, recordWetBox, syncWetReachVersion, invalidatePaperCertificate } from '../paper-certificate.mjs';
import { poreTime } from '../flow-time.mjs';
import { timeChunks } from '../time-chunks.mjs';
import { beginPlan, markFlow, packPlan, planInfo, settleHairs } from './section-plan.mjs';
import { decodeBrushReceipt, receiptStride, SH_RECEIPT_IDX } from './brush-receipts.mjs';
// The painter's side of the GPU sheet backend. attachGpu(sheet, O, { mode }) starts a worker that holds the sheet on the
// GPU and sets sheet._gpu; with it unset (mode 'off', no adapter, no `webgpu` package) sheet, brush and pen run on the CPU.
// Keeps the GPU copy and the CPU copy agreed: strokes read and write back rectangles, whole-sheet readers call
// coherent(sheet), and whole-sheet CPU writers call cpuWroteAll() so the next GPU step uploads it.
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { FreshMap } from './fresh.mjs';
import { MOIST_CENTER, PaperCells } from './paper-cells.mjs';
import { PAPER_SUMMARY_BYTES } from './paper-gate.mjs';
import { waterStepsMost, checkWaterSteps } from './water-guard.mjs';
// the resource guard of a session's painting (water-guard.mjs): Infinity unless the harness sets it
const WATER_MOST = waterStepsMost();
import { deviceHealth, brokenReason, assertHealthy, markBroken } from './device-health.mjs';
import { engineOptions } from './engine-options.mjs';
import { liftArgs, liftSums } from './lift-gpu.mjs';
import { rowBrushState, settleRowBrush } from './row-brush-gpu.mjs';
import { planRowStroke } from '../brush.mjs';
// one float32 step relative to 1 (2^-23): the rounding a GPU value read back as float32 can carry
const F32_STEP = 2 ** -23;
/** A paint or water amount read back from the GPU: within one float32 step of zero (relative to what the brush can hold) it is zero; further below zero is a fault. */
export function readbackAmount(v, capacity, what) {
  const floor = -F32_STEP * Math.max(1, capacity);
  if (!(v >= floor)) throw new Error(`GPU brush readback: ${what} ${v} is below zero by more than float32 rounding (${floor})`);
  return v < 0 ? 0 : v;
}

// A question of the whole sheet is asked with a list of the cells water can have reached, up to this many: making and
// sending more takes longer than the GPU's scan of every cell.
const SHEET_LIST = 65536;
const reachCells = (reach, n) => { const b = reach?.bounds; return b?.every(Number.isFinite) ? Math.max(0, b[2] - b[0] + 1) * Math.max(0, b[3] - b[1] + 1) : n; };
const PLANES = K => 4 + 3 * K;
// DOWN_TRACE=1: count rectangle reads by caller, printed at exit
const DOWN_TRACE = typeof process !== 'undefined' && process.env.DOWN_TRACE === '1' ? new Map() : null;
if (DOWN_TRACE) process.on('exit', () => { for (const [k, [n, cells]] of [...DOWN_TRACE].sort((a, b) => b[1][0] - a[1][0]).slice(0, 15)) console.error(`DOWN ${n} reads ${cells} cells: ${k}`); });
// the ring the GPU worker leaves finished strokes' brush state in: a slot holds the header, the hairs, the belly and the pool
// of a brush of up to 256 hairs and 16 pigments
const RING_SLOTS = 256, RING_FLOATS = 6144;
const POST_LIMIT = 4 * 1024 * 1024; // floats: 16 MB
const TIMEOUT_MS = 30 * 60 * 1000;
// Maximum staging allocation for a speculative section-brush read.
const PREFETCH_BYTES = 64 * 1024 * 1024;
// the worker ops that only read the sheet: every other op counts as a change (GpuLink.version)
const READ_OPS = new Set(['graphiteContacts', 'fineGraphite', 'fineInit', 'fineWet', 'finePen', 'fineSettle', 'fineDeposit', 'fineDryRect', 'fineErase', 'fineRender', 'fineRead', 'fineWrite', 'down', 'downRects', 'paperCells', 'paperGate', 'sheetGate', 'paperGateBatch', 'recordPaper', 'paperReceipts', 'delta', 'idle', 'prof', 'dryStats', 'brushState', 'brushReceipts', 'lower', 'opticalInit', 'opticalFrame', 'opticalPort', 'opticalSnap', 'drainDrys', 'finish', 'deliveries', 'thicknessKeep', 'deliveryCells', 'held', 'adoptLayer', 'thicknessRead', 'kitWet', 'memory', 'keptGain', 'layerPicture', 'thicknessSums', 'keptRead', 'keptWrite', 'keptDrop', 'recordPort', 'recordSnap']);
const OPT_KEYS = ['flow', 'flowIters', 'diffuse', 'evap', 'edgeEvap', 'edgeWidth', 'absorb', 'film', 'capRate', 'capEps', 'capDelta', 'settle', 'lift', 'looseLift', 'scour', 'liftDepth', 'rewetLift', 'wetEps', 'levelResidual', 'edgeResidual', 'spill', 'spillHeight', 'dampEase', 'pinning', 'pinFibre', 'encloseEase', 'slideCap', 'holeFill', 'holeSpan', 'fibreFlow', 'carryDepth', 'flowDepth', 'gran', 'granFill', 'slide', 'slideFill', 'repose', 'hold', 'sizing', 'wickFilter', 'dt', 'capSigma', 'paperDry', 'marangoni', 'slope', 'filmDiffuse', 'filmDepth', 'glossyDiffuse', 'glossyFloor', 'glossyDepth', 'filmMix', 'filmMixHalf', 'filmMixTau', 'mmPerCell', 'edgeFlowDepth', 'edgeMm', 'reachMm', 'holdDepth', 'coSettle', 'level', 'levelFloor', 'invade', 'push', 'puddle', 'meniscus', 'meniscusMm', 'tiltX', 'tiltY'];

export class GpuLink {
  constructor(worker, shared, sheet, options = engineOptions(process.env)) {
    Object.assign(this, { worker, options, ...shared });
    this.w = sheet.w; this.h = sheet.h; this.n = sheet.n; this.K = sheet.K;
    this.sheet = sheet; this.queuedDrys = 0; this.drainingDrys = false;
    this.version = 0;         // bumped by every op that can change the sheet: what a render was made from is still current while it holds
    this.stale = false;       // the GPU copy is ahead of the CPU copy (outside `fresh`)
    this.fresh = new FreshMap(sheet.w, sheet.h); // tiles the CPU copy is known to match, since the last GPU step
    this.cleanZeroBase = false; // true after a confirmed exact dry+fix: outside gpuDirtyRect, CPU and GPU are both exact 0
    this.gpuDirtyRect = null;
    this.paper = new PaperCells(sheet.w, sheet.h); // what this side knows of the sheet's water and pores
    this.needFullUp = false;  // the CPU wrote the whole sheet
    this.resident = options.resident;
    this.brushKeys = new WeakMap(); this.brushKey = 0; this.brushMasks = new Map(); this.receiptMeta = []; this.receiptGen = 0; this.pendingLayers = [];
    // dried layers the GPU holds (sheet.layers index -> archive id) whose CPU copy was also filled in; a CPU edit of one ends it
    this.gpuCopies = new Map(); this.answers = [];
    this.planning = null; this.seq = 0; this.owners = new Array(RING_SLOTS).fill(null);
    // The pigments that may hold mass on the GPU sheet: those in its wet and unfixed pigment (wetMask) and in the newest dried
    // layer (topMask). The step runs its per-pigment kernels over these alone; see stepfull.wgsl klAt.
    this.wetMask = 0; this.topMask = 0; this.topLifted = false; this.sentMask = -1; this.actCount = [];
    this.lastO = null; this.lastKey = '';
    this.stats = { steps: 0, drys: 0, down: 0, up: 0, downMs: 0, upMs: 0, dryMs: 0, fullDown: 0 };
    this.transferPhase = 'outside-stroke';
  }

  call(msg, transfer) {
    assertHealthy(this.health);
    const { ctrl } = this; if (!READ_OPS.has(msg.op)) this.version++;
    Atomics.store(ctrl, 0, 0); this.worker.postMessage(msg, transfer);
    const waitStart = performance.now();
    while (Atomics.wait(ctrl, 0, 0, TIMEOUT_MS) === 'timed-out') throw new Error(`gpu worker did not answer '${msg.op}'`);
    // time this painter thread spent blocked on the GPU thread, by op (gpuStats.waitMs)
    const elapsed=performance.now()-waitStart;
    const wm = this.stats.waitMs ??= {}; wm[msg.op] = (wm[msg.op] ?? 0) + elapsed;
    const phases=this.stats.waitPhases??={},phase=phases[this.transferPhase]??={calls:0,ms:0,ops:{}};
    phase.calls++;phase.ms+=elapsed;
    const op=phase.ops[msg.op]??={calls:0,ms:0};op.calls++;op.ms+=elapsed;
    assertHealthy(this.health);
    if (ctrl[2]) { ctrl[2] = 0; throw new Error(`gpu worker failed: ${this.errText()}`); }
  }
  errText() { let e = 0; while (e < this.err.length && this.err[e]) e++; return new TextDecoder().decode(this.err.slice(0, e)); }
  post(msg, transfer) { assertHealthy(this.health); if (!READ_OPS.has(msg.op)) this.version++; msg.wait = false; this.worker.postMessage(msg, transfer); }

  // the board's tilt is the sheet's (sheet.mjs setTilt), not an option: it goes to the GPU sheet with the options
  withTilt(o) { const t = this.sheet?.tilt; return { ...o, tiltX: t?.x ?? 0, tiltY: t?.y ?? 0 }; }
  applyOptions(o) {
    if (o === this.lastO && this.sheet?.tilt === this.lastTilt) return;
    this.lastTilt = this.sheet?.tilt; const ot = this.withTilt(o);
    const pick = {}; let key = ''; for (const k of OPT_KEYS) if (ot[k] !== undefined) { pick[k] = ot[k]; key += `${k}=${ot[k]};`; }
    this.lastO = o; if (key === this.lastKey) return;
    const prevVer = this.version;
    this.lastKey = key; this.post({ op: 'opts', o: pick });
    this.paper.follow(prevVer, this.version);
  }

  recordTransfer(direction, bytes) {
    const phases = this.stats.transferPhases ??= {};
    const counts = phases[this.transferPhase] ??= { down: 0, up: 0, downBytes: 0, upBytes: 0 };
    counts[direction] = (counts[direction] || 0) + 1;
    counts[direction + 'Bytes'] = (counts[direction + 'Bytes'] || 0) + bytes;
  }
  graphiteContacts(plan) {
    const out = new Uint32Array(new SharedArrayBuffer(plan.runs * 8));
    this.call({ op: 'graphiteContacts', plan, out });
    this.stats.graphiteContactBytes = (this.stats.graphiteContactBytes ?? 0) + out.byteLength;
    return out;
  }
  graphite(sheet, k, plan, trackMask) {
    this.notPlanning('graphite');
    this.flushDrys(sheet); if (this.needFullUp) this.fullUp(sheet);
    const prevVer = this.version;
    this.wetMask |= 1 << k; this.syncAct();
    const counts = trackMask == null ? null : new Uint32Array(new SharedArrayBuffer(8));
    if (counts) this.call({ op: 'graphite', k, plan, trackMask, counts, ...this.layerArgs(sheet) });
    else this.post({ op: 'graphite', k, plan });
    this.staleGpuWrite(plan.rect, 0, 0); this.paper.follow(prevVer, this.version);
    this.stats.graphiteBatches = (this.stats.graphiteBatches ?? 0) + 1;
    this.stats.graphiteBytes = (this.stats.graphiteBytes ?? 0) + plan.samples.byteLength + plan.index.byteLength;
    this.stats.depositAdds = (this.stats.depositAdds ?? 0) + plan.strokes;
    return counts;
  }
  /** Dry vector deposit; `max` keeps the larger of the two. */
  addDeposit(sheet,k,cells,values,max=false) {
    this.notPlanning('a graphite deposit');
    if(!cells.length)return;
    let x0=this.w,y0=this.h,x1=-1,y1=-1;
    for(const i of cells){const y=(i/this.w)|0,x=i-y*this.w;if(x<x0)x0=x;if(x>x1)x1=x;if(y<y0)y0=y;if(y>y1)y1=y;}
    this.flushDrys(sheet);if(this.needFullUp)this.fullUp(sheet);
    const rect=[x0,y0,x1-x0+1,y1-y0+1],prevVer=this.version;
    this.wetMask|=1<<k;this.syncAct();
    this.post({op:'depositAdd',k,cells,values,rect,max},[cells.buffer,values.buffer]);
    this.staleGpuWrite(rect,0,0);
    // a dry deposit changes no water, saturation, mask, resist or layer
    this.paper.follow(prevVer,this.version);
    this.stats.depositAdds=(this.stats.depositAdds??0)+1;
  }
  // --- the pens' fine sheet on the GPU (fine-sheet-gpu.mjs), beside this one; planner/drawing/ink-res.mjs drives it. Only
  // fineCarry changes this sheet.
  fineInit(N, chans, pigments, paper) {
    const { capacity, height, tooth, valley, fdx, fdy, grain, proud } = paper;
    this.fineChans = chans; this.fineN = N;
    this.post({ op: 'fineInit', N, chans, pigments: pigments.map(p => ({ K: Array.from(p.K), S: Array.from(p.S) })), paper: { capacity, height, tooth, valley, fdx, fdy, grain, proud } });
  }
  fineWet(sheet) { this.flushDrys(sheet); if (this.needFullUp) this.fullUp(sheet); this.post({ op: 'fineWet' }); }
  /** Planned touches of pen `id`; sets the pen's ink, drop and clock and returns where it stopped (pen-gpu.mjs run). */
  finePen(id, pen, touches, refillBelow) {
    const { nib, flex, pad, reach, wick, feed, starve, depth, travel, sizing, strength, capacity, damp, patchy, ink, drop, clock, conc } = pen;
    this.call({ op: 'finePen', id, pen: { nib, flex, pad, reach, wick, feed, starve, depth, travel, sizing, strength, capacity, damp, patchy, ink, drop, clock, conc: Array.from(conc) }, touches, refillBelow }, [touches.buffer]);
    const r = this.rectData; pen.ink = r[0]; pen.drop = r[1]; pen.clock = r[2];
    this.stats.finePens = (this.stats.finePens ?? 0) + 1;
    return r[3];
  }
  /** New fine ink carried down into this sheet, inside `rect` of it. */
  fineCarry(sheet, rect) {
    this.notPlanning('carrying fine ink');
    this.flushDrys(sheet); if (this.needFullUp) this.fullUp(sheet);
    const prevVer = this.version;
    for (const c of this.fineChans) this.wetMask |= 1 << c;
    this.syncAct();
    this.post({ op: 'fineCarry', rect });
    this.staleGpuWrite(rect, 0, 0);
    // ink changes no water, saturation, mask, resist or layer
    this.paper.follow(prevVer, this.version);
  }
  fineSettle() { this.post({ op: 'fineSettle' }); }
  fineDeposit(k, cells, values, add = false) { if (cells.length) this.post({ op: 'fineDeposit', k, cells, values, add }, [cells.buffer, values.buffer]); }
  fineDryRect(rect) { this.post({ op: 'fineDryRect', rect }); }
  fineErase(k, factors) { this.post({ op: 'fineErase', k, factors }, [factors.buffer]); }
  /** 8-bit RGB of `count` pixels: 'fine' the fine ink, 'carried' what was carried down (fine-sheet-gpu.mjs render). */
  fineRender(which, count) {
    this.call({ op: 'fineRender', which });
    const bytes = 3 * count; this.stats.fineRenderBytes = (this.stats.fineRenderBytes ?? 0) + bytes;
    return new Uint8Array(this.rectData.buffer, 0, bytes).slice();
  }
  /** Field `name` of the fine sheet, `length` values (a checkpoint), in pieces the shared buffer holds. */
  fineRead(name, length, Type) {
    const out = new Type(length), step = this.rectData.length;
    for (let o = 0; o < length; o += step) {
      const count = Math.min(step, length - o);
      this.call({ op: 'fineRead', name, offset: o, count });
      out.set(new Type(this.rectData.buffer, 0, count), o);
    }
    return out;
  }
  fineWrite(name, data) { this.post({ op: 'fineWrite', name, offset: 0, data }); }
  allPigmentMask() { return ((1 << this.K) - 1) >>> 0; }
  activePigments(mask) {
    const ks = [];
    for (let k = 0; k < this.K; k++) if ((mask >>> k) & 1) ks.push(k);
    return ks;
  }
  activeDownloadMask() {
    const all = this.allPigmentMask();
    if (!this.options.ignoreSignedZero || this.needFullUp || this.queuedDrys > 0) return all;
    const m = this.topLifted ? (this.wetMask | this.topMask) : this.wetMask;
    return (m & all) >>> 0;
  }
  _downMaskedRects(sheet, rects, mask) {
    const start = performance.now(), ks = this.activePigments(mask), K = this.K, nAct = ks.length, planes = 4 + 3 * nAct;
    const activeSet = new Uint8Array(K); for (const k of ks) activeSet[k] = 1;
    this.call({ op: 'downRects', rects, mask });
    const p = this.rectData;
    let base = 0;
    for (const [x, y, rw, rh] of rects) {
      const a = rw * rh;
      for (let row = 0; row < rh; row++) {
        const o = (y + row) * this.w + x, j = base + row * rw;
        sheet.W.set(p.subarray(j, j + rw), o);
        sheet.s.set(p.subarray(a + j, a + j + rw), o);
        for (let col = 0; col < rw; col++) { sheet.M[o + col] = p[2 * a + j + col]; sheet.ever[o + col] = p[3 * a + j + col]; }
        for (let s = 0; s < nAct; s++) {
          const k = ks[s];
          sheet.G[k].set(p.subarray((4 + s) * a + j, (4 + s) * a + j + rw), o);
          sheet.P[k].set(p.subarray((4 + nAct + s) * a + j, (4 + nAct + s) * a + j + rw), o);
          sheet.D[k].set(p.subarray((4 + 2 * nAct + s) * a + j, (4 + 2 * nAct + s) * a + j + rw), o);
        }
        for (let k = 0; k < K; k++) if (!activeSet[k]) {
          sheet.G[k].fill(0, o, o + rw); sheet.P[k].fill(0, o, o + rw); sheet.D[k].fill(0, o, o + rw);
        }
      }
      base += a * planes;
    }
    const bytes = base * 4;
    this.stats.down++; this.stats.downMs += performance.now() - start;
    this.stats.downBytes = (this.stats.downBytes ?? 0) + bytes;
    this.stats.downRects = (this.stats.downRects ?? 0) + rects.length;
    this.recordTransfer('down', bytes);
  }
  down(sheet, rect) {
    if (DOWN_TRACE) { const k = new Error().stack.split('\n').slice(2, 7).map(l => l.trim().replace(/^at /, '').replace(/\(?file:\/\/.*\/(src|tools)\//, '').replace(/\)$/, '')).join(' < '); const e = DOWN_TRACE.get(k) ?? [0, 0]; e[0]++; e[1] += rect[2] * rect[3]; DOWN_TRACE.set(k, e); }
    const mask = this.activeDownloadMask(), all = this.allPigmentMask();
    if (mask !== all) return this._downMaskedRects(sheet, [rect], mask);
    const t = performance.now(); this.call({ op: 'down', rect });
    const [x0, y0, rw, rh] = rect, a = rw * rh, K = this.K, p = this.rectData, w = this.w;
    for (let y = 0; y < rh; y++) {
      const o = (y0 + y) * w + x0, j = y * rw;
      sheet.W.set(p.subarray(j, j + rw), o); sheet.s.set(p.subarray(a + j, a + j + rw), o);
      for (let x = 0; x < rw; x++) { sheet.M[o + x] = p[2 * a + j + x]; sheet.ever[o + x] = p[3 * a + j + x]; }
      for (let k = 0; k < K; k++) {
        sheet.G[k].set(p.subarray((4 + k) * a + j, (4 + k) * a + j + rw), o); sheet.P[k].set(p.subarray((4 + K + k) * a + j, (4 + K + k) * a + j + rw), o); sheet.D[k].set(p.subarray((4 + 2 * K + k) * a + j, (4 + 2 * K + k) * a + j + rw), o);
      }
    }
    this.stats.down++; this.stats.downMs += performance.now() - t; this.stats.downBytes = (this.stats.downBytes || 0) + a * PLANES(K) * 4;
    this.recordTransfer('down', a * PLANES(K) * 4);
  }
  /** Conservative cell reach of one GPU step (flow + capillary pores + spill). */
  stepMargin(sheet, o = {}) {
    const dt = o.dt ?? 1, tc = timeChunks(dt), sub = tc > 1 ? { ...o, dt: dt / tc } : o;
    const p = sheet?.paper ? poreTime(sheet, sub).iters : 2;
    return Math.max(3, tc * (p + 2));
  }
  noteGpuWrite(rect, flows = 0, margin = 4) {
    if (!this.cleanZeroBase) return;
    let r = this.gpuDirtyRect;
    if (rect && rect[2] > 0 && rect[3] > 0) {
      if (!r) r = rect.slice();
      else {
        const x = Math.min(r[0], rect[0]), y = Math.min(r[1], rect[1]);
        r = [x, y, Math.max(r[0] + r[2], rect[0] + rect[2]) - x, Math.max(r[1] + r[3], rect[1] + rect[3]) - y];
      }
    }
    if (flows > 0 && r) {
      const m = flows * margin, x = Math.max(0, r[0] - m), y = Math.max(0, r[1] - m);
      r = [x, y, Math.min(this.w, r[0] + r[2] + m) - x, Math.min(this.h, r[1] + r[3] + m) - y];
    }
    this.gpuDirtyRect = r;
  }
  staleGpuWrite(rect, flows = 0, margin = 4) {
    if (this.cleanZeroBase) {
      this.noteGpuWrite(rect, flows, margin);
      if (this.gpuDirtyRect) {
        this.fresh.staleRect(this.gpuDirtyRect);
        this.stale = !this.fresh.all;
      }
      return;
    }
    this.stale = true;
    this.fresh.stale();
  }
  /** Newly exposed parts of a CPU window, packed together in one GPU read. */
  downRects(sheet,rects) {
    const mask = this.activeDownloadMask(), all = this.allPigmentMask();
    if(rects.length===1 && mask===all)return this.down(sheet,rects[0]);
    if(mask!==all)return this._downMaskedRects(sheet,rects,mask);
    const start=performance.now();this.call({op:'downRects',rects});
    const planes=[sheet.W,sheet.s,sheet.M,sheet.ever,...sheet.G,...sheet.P,...sheet.D],p=this.rectData;
    let base=0;
    for(const [x,y,w,h] of rects){const area=w*h;for(let k=0;k<planes.length;k++)for(let row=0;row<h;row++)planes[k].set(p.subarray(base+k*area+row*w,base+k*area+(row+1)*w),(y+row)*this.w+x);base+=area*planes.length;}
    const bytes=base*4;this.stats.down++;this.stats.downMs+=performance.now()-start;
    this.stats.downBytes=(this.stats.downBytes??0)+bytes;this.stats.downRects=(this.stats.downRects??0)+rects.length;this.recordTransfer('down',bytes);
  }
  // A rectangle going up is packed into a private copy and posted: the worker applies it in order behind the steps, and the
  // brush carries on without waiting. Only a rectangle too big for a cheap copy goes through the shared buffer and waits.
  up(sheet, rect) {
    const t = performance.now(), [x0, y0, rw, rh] = rect, a = rw * rh, K = this.K, w = this.w, post = a * PLANES(K) <= POST_LIMIT;
    const p = post ? new Float32Array(a * PLANES(K)) : this.rectData;
    for (let y = 0; y < rh; y++) {
      const o = (y0 + y) * w + x0, j = y * rw;
      p.set(sheet.W.subarray(o, o + rw), j); p.set(sheet.s.subarray(o, o + rw), a + j);
      for (let x = 0; x < rw; x++) { p[2 * a + j + x] = sheet.M[o + x]; p[3 * a + j + x] = sheet.ever[o + x]; }
      for (let k = 0; k < K; k++) { p.set(sheet.G[k].subarray(o, o + rw), (4 + k) * a + j); p.set(sheet.P[k].subarray(o, o + rw), (4 + K + k) * a + j); p.set(sheet.D[k].subarray(o, o + rw), (4 + 2 * K + k) * a + j); }
    }
    const uploadMask = GpuLink.maskOf(K, k => p.subarray((4 + k) * a, (5 + k) * a), a) | GpuLink.maskOf(K, k => p.subarray((4 + K + k) * a, (5 + K + k) * a), a) | GpuLink.maskOf(K, k => p.subarray((4 + 2 * K + k) * a, (5 + 2 * K + k) * a), a);
    this.wetMask |= uploadMask;this.syncAct();
    if (post) this.post({ op: 'up', rect, mask:uploadMask, data: p }, [p.buffer]); else this.call({ op: 'up', rect, mask:uploadMask });
    this.stats.up++; this.stats.upMs += performance.now() - t; this.stats.upBytes = (this.stats.upBytes || 0) + a * PLANES(K) * 4;
    this.recordTransfer('up', a * PLANES(K) * 4);
  }
  full() { return [0, 0, this.w, this.h]; }
  /** Bits for the pigments with any mass in the planes of `arrays` (K arrays of n floats, or K slices of a packed rectangle). */
  static maskOf(K, get, count) {
    let m = 0;
    for (let k = 0; k < K; k++) {
      const a = get(k);
      let i = 0;
      if (a instanceof Float32Array) {
        const bits = new Uint32Array(a.buffer, a.byteOffset, count);
        // Both signs of zero are inactive; NaNs and all other nonzero words
        // retain the original !== 0 semantics.
        while (i+3 < count && !((bits[i]|bits[i+1]|bits[i+2]|bits[i+3]) & 0x7fffffff)) i += 4;
      }
      for (; i < count; i++) if (a[i] !== 0) { m |= 1 << k; break; }
    }
    return m;
  }
  /** Tell the worker which pigments to work on, when that has changed. */
  syncAct() {
    const m = (this.topMask | this.wetMask) >>> 0;
    if (m === this.sentMask) return;
    const prevVer = this.version;
    this.sentMask = m; this.post({ op: 'act', mask: m });
    this.paper.follow(prevVer, this.version);
    let c = 0; for (let k = 0; k < this.K; k++) c += (m >>> k) & 1;
    this.actCount[c] = (this.actCount[c] || 0) + 1; this.stats.actChanges = (this.stats.actChanges || 0) + 1;
  }
  /** What is on a sheet just handed to the GPU, read off its CPU arrays. */
  initMasks(sheet) {
    const K = this.K, n = this.n;
    this.wetMask = GpuLink.maskOf(K, k => sheet.G[k], n) | GpuLink.maskOf(K, k => sheet.D[k], n) | GpuLink.maskOf(K, k => sheet.P[k], n);
    const top = sheet.layers.length ? sheet.layers[sheet.layers.length - 1] : null;
    this.topMask = top ? GpuLink.maskOf(K, k => top[k], n) : 0;
    this.topLifted = this.topMask !== 0;
    this.sentMask = -1; this.syncAct();
  }

  // A stroke's `between` runs while its plan is being made (brush.mjs sectionStrokeGpu): it may flow the sheet (step, which the
  // plan records) and nothing else. Reading or writing the sheet there would see it as it was before the stroke.
  notPlanning(what) { if (this.planning) throw new Error(`gpu: ${what} inside a GPU stroke's between(); that stroke needs gpuBetween: false`); }
  /** The CPU copy must be current for `rect` before something reads it. */
  ensureFresh(sheet, rect) {
    this.flushDrys(sheet);
    this.notPlanning('a read of the sheet');
    if (this.needFullUp) this.fullUp(sheet);
    // A reader of cells (needCells: the dry-brush marks and drags charge for what the cell holds, dried layers included)
    // must not find the newest layer as the empty placeholder a dry pushed: it comes down once after each dry. A rewet's
    // later lifting from it is left for the next render or thickness to bring down.
    if (this.topPlaceholder && sheet.layers.length) this.syncTop(sheet);
    if (!this.stale) return;
    const need = this.fresh.staleBounds(rect);
    if (!need) return;
    if (this.options.ignoreSignedZero) {
      const exact = this.fresh.staleRectsExact([rect]);
      const exactArea = exact.reduce((s, r) => s + r[2] * r[3], 0);
      if (exact.length && exactArea < need[2] * need[3] * 0.7) {
        this.downRects(sheet, exact);
        for (const r of exact) { this.fresh.mark(r); }
        return;
      }
    }
    this.down(sheet, need); this.fresh.mark(need);
  }

  /** Measure this instant on the device. Omitted reach cells are exactly dry; keep their multiplicity. */
  measurePaper(sheet, cells, reach, full) {
    this.paperStale(sheet);
    if (cells.fullSheet && !full && cells.length === this.n && reachCells(reach, this.n) > SHEET_LIST) return this.measureSheet();
    const q = this.paperQuery(cells, reach, full);
    if (q.result) return q.result;
    const result = this.reducePaper(q.indices, q.total, q.full);
    this.rememberPaper(q, result);
    return result;
  }
  /** Every cell of the sheet: those out of the water's reach are exactly dry, so they change nothing in the answer. */
  measureSheet() {
    const known = this.sheetState;
    if (known?.version === this.version) { this.stats.paperGateReuse = (this.stats.paperGateReuse ?? 0) + 1; return known.result; }
    this.call({ op: 'sheetGate' }); this.notePaperTransfer(1);
    const result = this.decodePaper(this.rectData, this.n, false);
    this.sheetState = { version: this.version, result }; return result;
  }
  paperQuery(cells, reach, full) {
    const { w, paper } = this, wetCells = reach?.wetCells, epoch = reach?.exactEpoch;
    const bounds = [w, this.h, -1, -1];
    let all = null, count = 0;
    if (cells.fullSheet && cells.length === w * this.h && reach?.bounds?.every(Number.isFinite)) {
      const rb = reach.bounds;
      const bx0 = Math.max(0, Math.ceil(rb[0])), by0 = Math.max(0, Math.ceil(rb[1]));
      const bx1 = Math.min(w - 1, Math.floor(rb[2])), by1 = Math.min(this.h - 1, Math.floor(rb[3]));
      if (bx0 <= bx1 && by0 <= by1) {
        if (wetCells) {
          for (let y = by0; y <= by1; y++) {
            const row = y * w;
            for (let x = bx0; x <= bx1; x++) {
              if (wetCells[row + x] !== epoch) continue;
              if (x < bounds[0]) bounds[0] = x; if (x > bounds[2]) bounds[2] = x;
              if (y < bounds[1]) bounds[1] = y; if (y > bounds[3]) bounds[3] = y;
              count++;
            }
          }
          if (count) {
            all = new Uint32Array(count);
            let k = 0;
            for (let y = bounds[1]; y <= bounds[3]; y++) {
              const row = y * w;
              for (let x = bounds[0]; x <= bounds[2]; x++) {
                const i = row + x;
                if (wetCells[i] === epoch) all[k++] = i;
              }
            }
          }
        } else {
          all = new Uint32Array((bx1 - bx0 + 1) * (by1 - by0 + 1));
          bounds[0] = bx0; bounds[1] = by0; bounds[2] = bx1; bounds[3] = by1;
          for (let y = by0; y <= by1; y++) {
            const row = y * w;
            for (let x = bx0; x <= bx1; x++) all[count++] = row + x;
          }
        }
      }
    } else {
      const b = wetCells ? null : reach?.bounds;
      all = new Uint32Array(cells.length);
      for (const i of cells) {
        if (wetCells && wetCells[i] !== epoch) continue;
        const y = (i / w) | 0, x = i - y * w;
        if (b && (x < b[0] || y < b[1] || x > b[2] || y > b[3])) continue;
        if (x < bounds[0]) bounds[0] = x; if (x > bounds[2]) bounds[2] = x;
        if (y < bounds[1]) bounds[1] = y; if (y > bounds[3]) bounds[3] = y;
        all[count++] = i;
      }
    }
    if (!count) return { result: { waterMax: 0, saturationMax: 0, ...(full ? { waterP95: 0, waterP50: 0 } : {}), moistShare: 0, dry: true } };
    const indices = count < all.length ? all.slice(0, count) : all, total = cells.length;
    const result = paper.answer(indices, total, full);
    if (result) this.stats.paperGateReuse = (this.stats.paperGateReuse ?? 0) + 1;
    return { indices, total, bounds, full, result };
  }
  rememberPaper({ indices, total, bounds, full }, result) {
    this.paper.remember({ cells: indices, total, bounds, result, full });
  }
  paperRanks({ indices, total, full }) {
    const omitted = total - indices.length;
    return full ? [.95, .5].map(q => Math.max(-1, Math.min(total - 1, Math.floor(q * total)) - omitted)) : null;
  }
  notePaperTransfer(count, indexBytes = 0) {
    if (count > 0) {
      const bytes = count * PAPER_SUMMARY_BYTES;
      this.stats.paperGate = (this.stats.paperGate ?? 0) + 1;
      this.stats.paperGateSummaries = (this.stats.paperGateSummaries ?? 0) + count;
      this.stats.paperGateBytes = (this.stats.paperGateBytes ?? 0) + bytes;
      this.recordTransfer('paperGate', bytes);
    }
    const ipc = typeof this.worker?.postMessage === 'function' && !this.direct && !this.worker.direct && !this.options?.direct && this.mode !== 'direct' && this.options?.mode !== 'direct';
    if (indexBytes > 0 && ipc) {
      this.stats.paperGateIndex = (this.stats.paperGateIndex ?? 0) + 1;
      this.stats.paperGateIndexBytes = (this.stats.paperGateIndexBytes ?? 0) + indexBytes;
      this.recordTransfer('paperGateIndex', indexBytes);
    }
  }
  measurePaperBatch(sheet, groups, receipts = null) {
    this.paperStale(sheet);
    const requests = groups.map(({ cells, reach, full }) => this.paperQuery(cells, reach, full));
    const missing = requests.filter(q => !q.result);
    if (missing.length) {
      const words = PAPER_SUMMARY_BYTES / 4;
      const queries = missing.map(q => ({ indices: q.indices, ranks: this.paperRanks(q) }));
      let indexBytes = 0;
      for (const q of queries) indexBytes += q.indices.buffer.byteLength;
      if (receipts) {
        const first = this.paperReceiptCount ?? 0;
        this.post({ op: 'recordPaper', queries, first }, queries.map(q => q.indices.buffer));
        this.notePaperTransfer(0, indexBytes);
        let index = first;
        for (const [i, q] of requests.entries()) {
          if (q.result) continue;
          const { slot, bounds } = groups[i];
          receipts.push({ slot, bounds, cells: q.total, full: q.full, index: index++ });
        }
        this.paperReceiptCount = index;
        return requests.map(q => q.result ?? null);
      }
      const out = new Uint32Array(new SharedArrayBuffer(missing.length * PAPER_SUMMARY_BYTES));
      this.call({ op:'paperGateBatch', queries, out });
      this.notePaperTransfer(missing.length, indexBytes);
      const p = new Float32Array(out.buffer);
      for (const [i,q] of missing.entries()) {
        q.result = this.decodePaper(p.subarray(i * words, (i + 1) * words), q.total, q.full);
        this.rememberPaper(q, q.result);
      }
    }
    return requests.map(q => q.result);
  }
  readPaperReceipts() {
    const count = this.paperReceiptCount;
    if (!count) throw Error('No pending paper receipts');
    const out = new Uint32Array(new SharedArrayBuffer(count * PAPER_SUMMARY_BYTES));
    this.call({ op: 'paperReceipts', out });
    this.paperReceiptCount = 0;
    this.stats.paperReceipts = (this.stats.paperReceipts ?? 0) + count;
    this.stats.paperReceiptBytes = (this.stats.paperReceiptBytes ?? 0) + out.byteLength;
    this.recordTransfer('paperReceipt', out.byteLength);
    const p = new Float32Array(out.buffer), words = PAPER_SUMMARY_BYTES / 4;
    for (let i = 4; i < out.length; i += words) if (out[i]) throw Error('Non-finite paper state in receipt');
    return ({ index, cells, full, bounds }) => {
      if (!Number.isInteger(index) || index < 0 || index >= count) throw Error('Missing GPU paper receipt');
      return { cells, bounds, ...this.decodePaper(p.subarray(index*words, (index+1)*words), cells, full) };
    };
  }
  reducePaper(indices, total, full) {
    const exact = indices.byteLength < indices.buffer.byteLength ? indices.slice() : indices;
    const indexBytes = exact.buffer.byteLength;
    this.call({ op: 'paperGate', indices: exact, ranks: this.paperRanks({ indices: exact, total, full }) });
    this.notePaperTransfer(1, indexBytes);
    return this.decodePaper(this.rectData, total, full);
  }
  decodePaper(p, total, full) {
    const u = new Uint32Array(p.buffer, p.byteOffset, PAPER_SUMMARY_BYTES / 4);
    if (u[4]) throw new Error('Non-finite paper state');
    const waterMax = p[0], saturationMax = p[1] / Math.max(1e-8, p[2]), moist = u[3];
    const result = { waterMax, saturationMax, ...(full ? { waterP95: p[5], waterP50: p[6] } : {}), moistShare: moist / total, dry: waterMax <= .004 && saturationMax <= .02 };
    const center = moist ? [(u[7]+u[8]*2**32+moist*.5)/moist, (u[9]+u[10]*2**32+moist*.5)/moist] : null;
    return Object.defineProperty(result, MOIST_CENTER, { value: center });
  }
  /** Bring the water and pores of `cells` into sheet.W and sheet.s, those not there already. */
  readPaper(sheet, cells) {
    if (!this.paperStale(sheet)) return;
    const need = this.paper.take(cells), p = this.rectData, count = need.length, bytes = count * 8;
    if (!count) return;
    this.call({ op: 'paperCells', indices: need });
    for (let q = 0; q < count; q++) { sheet.W[need[q]] = p[2 * q]; sheet.s[need[q]] = p[2 * q + 1]; }
    this.stats.paperCells = (this.stats.paperCells ?? 0) + 1; this.stats.paperCellBytes = (this.stats.paperCellBytes ?? 0) + bytes; this.recordTransfer('paperCells', bytes);
  }
  /** Before a question about the paper: everything queued is in, and what was known of another version is dropped. */
  paperStale(sheet) {
    this.flushDrys(sheet); this.notPlanning('a read of the paper');
    if (this.needFullUp) this.fullUp(sheet);
    if (this.paper.version !== this.version) this.paper.forget(this.version);
    return this.stale;
  }

  // a rectangle that is not a valid box on the sheet (a NaN in a path) falls back to the whole sheet rather than misreading memory
  validRect(rect) {
    const ok = rect.every(Number.isFinite) && rect[0] >= 0 && rect[1] >= 0 && rect[2] >= 1 && rect[3] >= 1 && rect[0] + rect[2] <= this.w && rect[1] + rect[3] <= this.h;
    return ok ? rect : this.full();
  }
  /** A flow the brush's `between` asked for, following the step just planned. */
  markFlow(plan) { if (plan.row) plan.flows.set(plan.at, (plan.flows.get(plan.at) ?? 0) + 1); else markFlow(plan); }
  /**
   * brush.mjs stroke with a row or tuft brush: the walk planned here (planRowStroke; its `between` may only flow the sheet,
   * counted after the step it follows), the cells laid on the GPU by row-brush-gpu.mjs, as the live sheet lays them
   * (live-sheet.mjs rowNow). The brush comes back before this returns, with the water left on it, as strokeImpl answers.
   */
  rowStroke(brush, sheet, path, options = {}) {
    this.notPlanning('another stroke');
    this.flushDrys(sheet);
    if (this.needFullUp) this.fullUp(sheet);
    const planning = { row: true, flows: new Map(), at: 0 };
    const between = options.between ? s => { planning.at = s; options.between(s); } : undefined;
    this.planning = between ? planning : null;
    let plan; try { plan = planRowStroke(brush, sheet, path, { ...options, between }); } finally { this.planning = null; }
    let mask = 0;
    for (let k = 0; k < this.K; k++) if (brush.resP?.[k] > 0 || brush.hairs.some(hr => hr.pig?.[k] > 0)) mask |= 1 << k;
    this.wetMask |= mask; this.syncAct();
    const flows = [...planning.flows].sort((a, b) => a[0] - b[0]), flowCount = flows.reduce((t, [, n]) => t + n, 0);
    const clip = sheet.clip ?? null, sameClip = this.rowClip === clip; this.rowClip = clip;
    const prevVer = this.version, rect = this.validRect(plan.rect);
    this.call({ op: 'rowStroke', brush: rowBrushState(brush), plan, flows, clip: sameClip ? undefined : clip, mask, relief: sheet.paper.relief });
    const left = settleRowBrush(brush, this.rectData);
    const [x, y, w, h] = rect;
    recordWetBox(sheet, x, y, x + w - 1, y + h - 1, flowCount);
    this.staleGpuWrite(rect, flowCount, this.stepMargin(sheet, this.lastO ?? {}));
    if (flowCount) { this.topStale = true; this.topLifted = true; }
    this.paper.changed(rect, flowCount, prevVer, this.version);
    this.stats.strokes = (this.stats.strokes || 0) + 1;
    this.stats.rowGpuStrokes = (this.stats.rowGpuStrokes || 0) + 1;
    this.stats.strokeSteps = (this.stats.strokeSteps || 0) + plan.steps;
    syncWetReachVersion(sheet);
    return left;
  }
  /** Plan a section-brush stroke (brush.mjs sectionStrokeGpu): header, hairs+belly, then compact per-step geometry records. */
  beginSectionPlan(sheet, brush, p) {
    this.notPlanning('another stroke');
    if (this.needFullUp) this.fullUp(sheet);
    const plan = beginPlan(sheet, brush, p); plan.wetRecorded = false; plan.recordReceipt = Boolean(p.recordReceipt);
    if (p.wetCells?.length) { recordWetCells(sheet, p.wetCells, p.wetCells.length); plan.wetRecorded = true; }
    const carried = brush._pend?.hairs && brush._pend.link === this ? (this.brushMasks.get(brush._pend.state) ?? 0) : 0;
    this.wetMask |= plan.mask | carried;
    this.syncAct();
    syncWetReachVersion(sheet);
    return plan;
  }
  endSectionPlan(sheet, brush, plan, rect) {
    if (!plan.n) { brush._cont = 0; delete brush._restore; return; }
    const { H0, HS, lanes, K } = plan, { data, flows: flowCount, box } = packPlan(sheet, plan), hasFlow = flowCount > 0;
    const cont = brush._cont | 0; brush._cont = 0;
    if (cont && brush._pend) { this.owners[brush._pend.slot] = null; brush._pend = null; }
    const seq = ++this.seq, slot = this.resident ? 0 : seq % RING_SLOTS, held = this.owners[slot];
    if (held && !this.resident) this.settleBrush(held);
    // A tracer is discarded at lift. Every new one can reuse the same device slot.
    let state = this.options.admission ? 0 : this.brushKeys.get(brush);
    if (state === undefined) { state = ++this.brushKey; this.brushKeys.set(brush, state); }
    const restore = cont === 2 ? brush._restore : undefined; delete brush._restore;
    const carried = cont === 2 && restore !== undefined ? (this.brushMasks.get(restore) ?? 0) : 0;
    this.brushMasks.set(state, (plan.mask | carried | this.wetMask | this.topMask) >>> 0);
    let receiptIndex;
    if (this.resident && plan.recordReceipt) {
      receiptIndex = this.receiptMeta.length;
      this.receiptMeta.push({ brushK: brush.K, capacity: brush.capacity });
      new Uint32Array(data.buffer, data.byteOffset, data.length)[SH_RECEIPT_IDX] = receiptIndex;
    }
    if (!this.resident) this.owners[slot] = brush;
    brush._pend = this.lastPend = { link: this, seq, slot, state, H0, HS, lanes, K, hairs: true, section: true, ...(receiptIndex !== undefined ? { receiptIndex, receiptGen: this.receiptGen } : {}) };
    const plannedBytes = data.byteLength;
    const validRect = this.validRect(rect);
    const prevVer = this.version;
    this.post({ op: 'sectionStroke', data, seq, slot, info: planInfo(plan, validRect, { cont, state, restore, ...(receiptIndex !== undefined ? { receiptIndex } : {}) }) }, [data.buffer]);
    const postStrokeVer = this.version;
    if (this.strokePlanMiB > 16) {
      this.pendingPlanBytes = (this.pendingPlanBytes ?? 0) + plannedBytes;
      if (this.pendingPlanBytes >= 16 * 1024 * 1024) {
        this.call({ op: 'idle', planQueue: true });
        this.pendingPlanBytes = 0;
        this.stats.planQueueFlushes = (this.stats.planQueueFlushes ?? 0) + 1;
      }
    }
    const planBox = box ?? validRect, hasBox = !!box;
    if (hasBox && !plan.wetRecorded) recordWetBox(sheet, plan.x0, plan.y0, plan.x1, plan.y1, flowCount);
    this.staleGpuWrite(planBox, flowCount, this.stepMargin(sheet, this.lastO ?? {}));
    // A queued dry may not have installed its TOP mask yet. Latch the possibility
    // of lifting even when the painter currently knows of no top pigment.
    if (hasFlow) { this.topStale = true; this.topLifted = true; }
    if (this.version === postStrokeVer) this.paper.changed(hasBox ? planBox : null, flowCount, prevVer, this.version);
    this.stats.strokes = (this.stats.strokes || 0) + 1;
    this.stats.sectionGpuStrokes = (this.stats.sectionGpuStrokes || 0) + 1;
    this.stats.strokeSteps = (this.stats.strokeSteps || 0) + plan.n;
    syncWetReachVersion(sheet);
  }
  /** Take a posted stroke's result into its brush: hairs, belly and the generator's state. Waits if the GPU has not got there. */
  settleBrush(brush) {
    const p = brush._pend; if (!p) return;
    const t0 = performance.now(), { slot, seq, H0, HS, lanes, K } = p;
    if (this.resident) { this.call({op:'brushState',slot,seq,state:p.state}); this.stats.brushReads=(this.stats.brushReads??0)+1; }
    for (let v; (v = Atomics.load(this.done, slot)) !== seq;) {
      if (this.ctrl[2]) { this.ctrl[2] = 0; throw new Error(`gpu worker failed: ${this.errText()}`); }
      if (Atomics.load(this.ctrl, 3) === 2) throw new Error('gpu worker died');
      { const t0 = performance.now(); Atomics.wait(this.done, slot, v, 1000); const wm = this.stats.waitMs ??= {}; wm.brushRing = (wm.brushRing ?? 0) + performance.now() - t0; }
    }
    const R = this.ring, RU = new Uint32Array(R.buffer, R.byteOffset, R.length), o = slot * RING_FLOATS;
    if (p.hairs) {   // not when the brush has been dipped since: the hairs are the dip's
      // float32 rounding can leave a hair a hair's-breadth below empty (seen: -1e-10); within one float32 step of what
      // the brush can hold (2^-23 x its capacity) that is zero, and anything further below is a real fault and stops
      settleHairs(brush, R, o, p, (v, what) => readbackAmount(v, brush.capacity, what));
    }
    brush.rs.s = RU[o + 23] | (RU[o + 22] << 16);
    brush._pend = null; this.owners[slot] = null; this.stats.settleMs = (this.stats.settleMs || 0) + performance.now() - t0;
  }
  /** Resolve all GPU-appended compact per-stroke brush receipts in one host readback without per-stroke brushState reads. */
  readBrushReceipts({ reset = true } = {}) {
    const meta = this.receiptMeta, count = meta.length;
    if (!count) return [];
    const stride = receiptStride(this.K);
    const out = new Uint32Array(new SharedArrayBuffer(Math.max(4, count * stride * 4)));
    this.call({ op: 'brushReceipts', count, K: this.K, out });
    this.stats.brushReceiptReads = (this.stats.brushReceiptReads ?? 0) + 1;
    this.stats.brushReceiptBytes = (this.stats.brushReceiptBytes ?? 0) + out.byteLength;
    const resolved = new Array(count);
    for (let i = 0; i < count; i++) {
      resolved[i] = decodeBrushReceipt(out, i, this.K, meta[i].brushK, meta[i].capacity);
    }
    if (reset) { this.receiptMeta = []; this.receiptGen++; }
    return resolved;
  }

  step(sheet, o) {
    if (this.planning) { this.applyOptions(o); this.markFlow(this.planning); this.stats.steps++; sheet.steps++; if (this.stats.steps > WATER_MOST) checkWaterSteps(this.stats.steps, WATER_MOST); return true; }
    if (this.needFullUp) this.fullUp(sheet);
    this.applyOptions(o);
    const prevVer = this.version;
    this.post({ op: 'step', n: 1 }); this.stats.steps++; sheet.steps++; if (this.stats.steps > WATER_MOST) checkWaterSteps(this.stats.steps, WATER_MOST);
    this.paper.changed(null, 1, prevVer, this.version);
    this.topStale = true;
    if (this.topMask) this.topLifted = true;
    this.staleGpuWrite(null, 1, this.stepMargin(sheet, o));
    return true;
  }
  flushDrys(sheet = this.sheet) {
    if(!this.queuedDrys || this.drainingDrys)return;
    this.drainingDrys=true;const t=performance.now();
    try {
      this.call({op:'drainDrys'});const count=this.ctrl[1],meta=new Uint32Array(this.rectData.buffer,this.rectData.byteOffset,count*6);this.queuedDrys=0;
      let exactPaperZero=false;
      if(this.pendingPaperZero){
        this.pendingPaperZero=false;
        if(this.ctrl[12]===1 && this.paper.version===this.version && !this.needFullUp){
          // Only unmodified tiles are marked fresh. Later stroke/flow tiles stay
          // stale and will be read back before any paper observation uses them.
          sheet.W.fill(0);sheet.s.fill(0);sheet.M.fill(0);exactPaperZero=true;
        }else this.paper.forget(this.version);
        if(this.ctrl[12]!==1){this.lastDryZero=false;invalidatePaperCertificate(sheet);}
      }
      for(let q=0;q<count;q++){
        const at=q*6,steps=meta[at],hadTop=meta[at+1],pushed=meta[at+2],mask=meta[at+3],archive=meta[at+4],oldMask=meta[at+5];
        this.stats.drySolverIterations=(this.stats.drySolverIterations??0)+steps;this.stats.drySolverCalls=(this.stats.drySolverCalls??0)+1;
        // Drying can lift the old TOP, and a pore-only tail leaves inert G
        // outside M untouched. Water-zero metadata cannot retire these pigments.
        this.wetMask |= oldMask;
        if(!pushed)continue;
        if(hadTop){this.pendingLayers.push({index:sheet.layers.length-1,mask:oldMask,id:archive});this.stats.deferredLayers=(this.stats.deferredLayers??0)+1;}
        this.topMask=mask;sheet.layers.push(this.layerPlanes(sheet,mask));this.topPlaceholder=true;
      }
      if(exactPaperZero && this.ctrl[13]===1 && this.dryQueuedVersion===this.version){
        // The worker separately certified G/P/D zero after the layer push, and
        // no later stroke/flow/write may have invalidated that certificate.
        sheet.ever.fill(0);
        for(let k=0;k<this.K;k++){sheet.G[k].fill(0);sheet.P[k].fill(0);sheet.D[k].fill(0);}
        this.wetMask=0;this.topLifted=false;this.stale=false;this.fresh.fresh();this.cleanZeroBase=true;this.gpuDirtyRect=null;
      }
      this.stats.dryDrains=(this.stats.dryDrains??0)+1;this.stats.dryDrainMs=(this.stats.dryDrainMs??0)+performance.now()-t;
    } finally {this.drainingDrys=false;}
  }
  /**
   * dry() on the GPU. With `watch` ({ onStep, steps }), onStep(t) is called as the CPU's dry calls it, after step t when the
   * sheet was wet going into it, with the sheet as it stands then (whatever reads it brings down what it needs, as at any other
   * time). `steps`, the t that matter to the watcher, lets the GPU run on between them; without it the dry stops at every step.
   */
  dry(sheet, max, o, params, watch = null) {
    this.lastDryZero = false;
    this.cleanZeroBase = false; this.gpuDirtyRect = null;
    this.notPlanning('a dry');
    if(this.options.asyncDry && !watch && max>0){
      if(this.needFullUp)this.fullUp(sheet);this.applyOptions(o);
      this.post({op:'dryQueued',max,o:this.optPick(o),params:{...params,allowWet:false},initialTopMask:this.topMask});this.queuedDrys++;
      this.wetMask |= this.topMask;
      this.stats.maxQueuedDrys=Math.max(this.stats.maxQueuedDrys??0,this.queuedDrys);
      this.stale=true;this.topStale=true;this.fresh.stale();this.stats.drys++;
      this.stats.queuedDrys=(this.stats.queuedDrys??0)+1;
      // Only the analytic tail promises exact zero on successful completion.
      // allowWet:false alone rejects a wet limit but permits residual pore traces.
      this.lastDryZero = params.analyticTail === true;
      // Track subsequent mutations, but do not expose zero values until the worker
      // confirms an exact tail (a threshold-only dry may retain pore traces).
      this.paper.known(this.version,[]);this.dryQueuedVersion=this.version;this.pendingPaperZero=true;
      if(this.queuedDrys>=Math.max(1,Math.min(128,Math.floor(this.rectData.length/6))))this.flushDrys(sheet);
      // the offline painter ignores dry's step count; consumers drain metadata lazily
      return 0;
    }
    this.flushDrys(sheet);
    if (this.needFullUp) this.fullUp(sheet);
    // Fixation moves D/P, but neither a pushed layer nor exact dry water proves
    // G is empty. Keep candidates (including possible old-TOP lift) until known.
    this.wetMask |= this.topMask;
    const t = performance.now(); this.applyOptions(o);
    if (!watch) this.call({ op: 'dry', max, o: this.optPick(o), params, topMask: this.topMask });
    else {
      this.call({ op: 'dryBegin', max, o: this.optPick(o), params });
      const at = watch.steps ? [...watch.steps].filter(v => Number.isInteger(v) && v >= 0).sort((a, b) => a - b) : null;
      const advance = until => { this.call({ op: 'dryAdvance', until }); this.stale = true; this.topStale = true; if (this.topMask) this.topLifted = true; this.fresh.stale(); return { t: this.ctrl[1], done: this.ctrl[8] === 1 }; };
      let done = false;
      for (let q = 0; at ? q < at.length : true; q++) {
        const s = at ? at[q] : q;
        if (s >= max) break;
        // into step s: is the sheet still wet after s steps (the CPU's step(s) would return false and the dry end)?
        if (at) ({ done } = advance(s)); if (done) break;
        ({ done } = advance(s + 1));
        watch.onStep(s); this.stats.dryWatched = (this.stats.dryWatched || 0) + 1;
        if (this.needFullUp) throw new Error('gpu: a dry\'s onStep wrote the sheet; that is not supported with the sheet on the GPU');
      }
      this.call({ op: 'dryEnd', topMask: this.topMask });
    }
    this.lastStillWet = this.ctrl[6]; // read by sheet.mjs dry, which records the continued check
    this.stats.drys++; this.stats.dryMs += performance.now() - t;
    this.stats.drySolverIterations=(this.stats.drySolverIterations??0)+this.ctrl[1];this.stats.drySolverCalls=(this.stats.drySolverCalls??0)+1;
    this.takeFixed(sheet);
    return this.ctrl[1];
  }
  /** fix() alone: the deposit becomes the top dried layer, with the water left where it stands. */
  fix(sheet) {
    this.notPlanning('a fix'); this.flushDrys(sheet); if (this.needFullUp) this.fullUp(sheet);
    this.lastDryZero = false; this.cleanZeroBase = false; this.gpuDirtyRect = null;
    this.call({ op: 'fix', topMask: this.topMask }); this.takeFixed(sheet);
  }
  /** Follow the worker's layFixed: the layer it pushed, and what its dry proved to be zero. */
  takeFixed(sheet) {
    const K = this.K, n = this.n, ctrl = this.ctrl, dryZero = ctrl[12] === 1, cleanZeroBase = ctrl[13] === 1 && ctrl[5] === 1;
    if (ctrl[5]) {
      // the superseded layer comes back for the pigments it holds; the new one gets planes for the pigments it holds and
      // shares the sheet's zero plane for the rest, as sheet.mjs fix does (dried layers are kept for the whole run)
      if (ctrl[4]) {
        if (ctrl[9]) { this.pendingLayers.push({ index: sheet.layers.length - 1, mask: this.topMask, id: ctrl[9] }); this.stats.deferredLayers = (this.stats.deferredLayers ?? 0) + 1; }
        else { const top = sheet.layers[sheet.layers.length - 1]; for (let k = 0; k < K; k++) if ((this.topMask >>> k) & 1) top[k].set(this.layerData.subarray(k * n, (k + 1) * n)); }
      }
      this.topMask = ctrl[7] >>> 0;
      sheet.layers.push(this.layerPlanes(sheet, this.topMask)); this.topPlaceholder = true;
    }
    this.stale = true; this.topStale = true; this.fresh.stale();
    this.lastDryZero = dryZero;
    if(dryZero){
      sheet.W.fill(0);sheet.s.fill(0);sheet.M.fill(0);this.paper.known(this.version,[]);
      if(cleanZeroBase){
        sheet.ever.fill(0);
        for(let k=0;k<K;k++){sheet.G[k].fill(0);sheet.P[k].fill(0);sheet.D[k].fill(0);}
        this.wetMask=0;this.topLifted=false;this.stale=false;this.fresh.fresh();this.cleanZeroBase=true;this.gpuDirtyRect=null;
      }
    }
    this.syncAct();
  }
  /** Masking fluid on (sheet.resist) or, with null, gone. */
  setResist(mask) { this.notPlanning('masking fluid'); this.call({ op: 'resist', mask: mask ? Uint8Array.from(mask) : null }); }
  /** Masking fluid off the live sheet: each cell keeps `keep` of its water and pigment, and of the top layer's with `top`. */
  liftResist(sheet, keep, top) {
    this.notPlanning('masking fluid'); if (this.needFullUp) this.fullUp(sheet);
    this.call({ op: 'resistLift', keep, top }); this.staleGpuWrite(null); if (top) this.topStale = true;
  }
  /** A tissue press (sheet.mjs blot), and its account. */
  blot(sheet, contact, values) {
    this.notPlanning('a blot'); this.flushDrys(sheet); if (this.needFullUp) this.fullUp(sheet);
    this.call({ op: 'blot', contact, values }); this.staleGpuWrite(null);
    const K = this.K, sums = Array.from(new Float64Array(this.rectData.buffer, 0, K + 4));
    return { water: sums[0], pigment: sums.slice(1, K + 1), under: sums[K + 1], suspended: sums[K + 2], wetCells: sums[K + 3] };
  }
  /** A dried layer's planes: its own for the pigments in `mask`, the sheet's shared zero plane for the rest. */
  layerPlanes(sheet, mask) {
    const zero = sheet._zeroLayer || (sheet._zeroLayer = new Float32Array(this.n));
    return sheet.pigments.map((_, k) => ((mask >>> k) & 1 ? new Float32Array(this.n) : zero));
  }
  optPick(o) { const p = {}, ot = this.withTilt(o); for (const k of OPT_KEYS) if (ot[k] !== undefined) p[k] = ot[k]; return p; }

  /** Make the CPU copy current everywhere (a render, thickness, a direct read). */
  syncAll(sheet) {
    this.flushDrys(sheet);
    this.notPlanning('a read of the whole sheet');
    if (this.stale) { this.down(sheet, this.full()); this.stats.fullDown++; this.stale = false; this.fresh.fresh(); sheet.wetDirty = 1; }
    this.syncTop(sheet);
  }
  /** Complete immutable CPU layer placeholders before rendering or editing them. */
  syncLower(sheet, limit = Infinity, channelMask = null) {
    this.flushDrys(sheet);
    const eligible = this.pendingLayers.filter(p => p.index < limit && (channelMask === null || (p.mask & channelMask) !== 0));
    if (!eligible.length) return;
    const cap = 64 * 1024 * 1024; let at = 0; // bytes a batch, unless one layer alone is larger
    while (at < eligible.length) {
      const batch = []; let bytes = 0;
      while (at < eligible.length) {
        const pending = eligible[at], ks = this.activePigments(pending.mask), size = ks.length * this.n * 4;
        if (batch.length && bytes + size > cap) break;
        batch.push({pending, ks}); bytes += size; at++;
      }
      const values = new Float32Array(new SharedArrayBuffer(Math.max(4, bytes)));
      this.call({op:'lower', ids:batch.map(v=>v.pending.id), out:values, keep:true});
      let offset = 0;
      for (const {pending, ks} of batch) {
        const layer = sheet.layers[pending.index]; layer._cacheVersion = (layer._cacheVersion ?? 0) + 1;
        for (const k of ks) { layer[k].set(values.subarray(offset, offset+this.n)); offset += this.n; }
      }
      this.stats.lowerBytes = (this.stats.lowerBytes ?? 0) + bytes;
      this.stats.lowerDown = (this.stats.lowerDown ?? 0) + batch.length;
      this.stats.lowerBatches = (this.stats.lowerBatches ?? 0) + 1;
    }
    // the GPU keeps its copy (the finish, deliveries and the optical composite read it there)
    for (const p of eligible) this.gpuCopies.set(p.index, p);
    const synced = new Set(eligible);
    this.pendingLayers = this.pendingLayers.filter(pending => !synced.has(pending));
  }
  /** The CPU wrote into these dried layers: the GPU's copies of them are stale and go. */
  layersEdited(sheet, changed) {
    for (const [index, { id }] of this.gpuCopies) if (changed.includes(sheet.layers[index])) { this.gpuCopies.delete(index); this.post({ op: 'dropLayer', id }); }
  }
  /** The dried layer at `index` as the GPU holds it ({ index, mask, id }); a layer only the CPU held goes up once, for good. */
  gpuLayer(sheet, index) {
    const held = this.pendingLayers.find(p => p.index === index) ?? this.gpuCopies.get(index); if (held) return held;
    const layer = sheet.layers[index], ks = [];
    for (let k = 0; k < this.K; k++) if (layer[k] !== sheet._zeroLayer && layer[k].some(v => v !== 0)) ks.push(k);
    const data = new Float32Array(ks.length * this.n); ks.forEach((k, q) => data.set(layer[k], q * this.n));
    this.call({ op: 'adoptLayer', ks, data }, [data.buffer]);
    const entry = { index, mask: ks.reduce((m, k) => m | (1 << k), 0) >>> 0, id: this.ctrl[1] }; this.gpuCopies.set(index, entry);
    return entry;
  }
  /**
   * Masking fluid off the dried layers at `indices`, on the GPU: each keeps `keep` of every cell (none where it is 0).
   * Nothing comes down; the CPU's copies of them are stale until read (syncLower).
   */
  keepLayers(sheet, indices, keep) {
    const held = indices.map(i => this.gpuLayer(sheet, i));
    this.post({ op: 'keepLayers', ids: held.map(p => p.id), keep });
    for (const p of held) if (this.gpuCopies.get(p.index) === p) { this.gpuCopies.delete(p.index); this.pendingLayers.push(p); }
    this.pendingLayers.sort((a, b) => a.index - b.index);
  }
  invalidateOptical() {
    // CPU edits to archived layers must be recomposed, not shown from the optical archive or its masking checkpoint.
    this.opticalReady=false;
    this.lastOpticalBase=null;
    this.stats.opticalInvalidations=(this.stats.opticalInvalidations??0)+1;
  }
  /** The dried layers under the top, oldest first: { id } of those the GPU still holds (nothing comes down), else the planes. */
  lowerLayers(sheet) {
    const onGpu = new Map([...this.gpuCopies.values(), ...this.pendingLayers].map(p => [p.index, p.id]));
    return sheet.layers.slice(0, -1).map((layer, i) => onGpu.has(i) ? { id: onGpu.get(i) } : layer);
  }
  initOptical(sheet, micro) {
    if(this.opticalReady)return;
    this.flushDrys(sheet);
    this.call({op:'opticalInit', micro, count:sheet.layers.length, resistFrom:sheet.resist?sheet.resistFrom??sheet.layers.length:null, lower:this.lowerLayers(sheet)});
    this.opticalReady=true;
    this.lastOpticalBase=null;
  }
  /**
   * The finish (finish-engine.mjs) at N cells a cell, rendered on the GPU from its own layers; `relief` { seed, relief, mm }.
   * Returns { fine, coarse } (packed RGB; coarse only with wantCoarse). The picture is the one thing that comes back.
   */
  finish(sheet, { N, gain, shade, paperRGB, relief, wantCoarse = false, ink = null, look = null }) {
    this.flushDrys(sheet); if (this.needFullUp) this.fullUp(sheet);
    const FN = sheet.n * N * N, fine = new Uint8Array(new SharedArrayBuffer(FN * 3)), coarse = wantCoarse ? new Uint8Array(new SharedArrayBuffer(sheet.n * 3)) : null;
    this.call({ op: 'finish', lower: this.lowerLayers(sheet), N, gain, shade, paperRGB: Array.from(paperRGB), relief, wantCoarse, ink, look, topMask: this.topMask >>> 0, wetMask: (this.wetMask | this.topMask) >>> 0, outFine: fine, outCoarse: coarse });
    this.stats.finishBytes = (this.stats.finishBytes ?? 0) + FN * 3 + (coarse ? sheet.n * 3 : 0);
    return { fine, coarse };
  }
  layerArgs(sheet) { this.flushDrys(sheet); if (this.needFullUp) this.fullUp(sheet); return { lower: this.lowerLayers(sheet), topMask: this.topMask >>> 0, wetMask: (this.wetMask | this.topMask) >>> 0 }; }
  // --- the pencil and its erasers (kit-gpu.mjs): a pigment edited through every plane that holds it, on the GPU
  /** How many of `cells` (all with null) hold water (kit-graphite.mjs isWet). */
  wetCount(sheet, cells = null) {
    this.flushDrys(sheet); if (this.needFullUp) this.fullUp(sheet);
    this.call({ op: 'kitWet', cells: cells ? Uint32Array.from(cells) : null }); return this.ctrl[1];
  }
  /** The dried layers under the top and below `upto` as the GPU holds them (a layer only the CPU had goes up). */
  heldLower(sheet, upto = Infinity) { return Array.from({ length: Math.max(0, Math.min(upto, sheet.layers.length - 1)) }, (_, i) => this.gpuLayer(sheet, i)); }
  // after an edit of `held` layers (and the wet planes, and the top with `top`) on the GPU: the CPU's copies are stale
  editedOnGpu(held, top) {
    for (const p of held) if (this.gpuCopies.get(p.index) === p) { this.gpuCopies.delete(p.index); this.pendingLayers.push(p); }
    this.pendingLayers.sort((a, b) => a.index - b.index);
    this.staleGpuWrite(null); if (top) this.topStale = true;
    if (held.length || top) this.invalidateOptical();
  }
  /**
   * Pigments `ks` times `factors` (n floats) in the wet planes and in the dried layers below `upto` (the top too when it is
   * below); `positive` only where a plane holds something. With `stats` (a channel): { cells, lift } of the cells lifted
   * that hold it, before. Returns the edited layers.
   */
  scaleChannels(sheet, ks, factors, { upto = Infinity, positive = false, stats = null } = {}) {
    const args = this.layerArgs(sheet), held = this.heldLower(sheet, upto), top = sheet.layers.length > 0 && sheet.layers.length - 1 < upto;
    this.call({ op: 'kitScale', ks, factors, ids: held.map(p => p.id), top, wet: true, positive, stats, ...args });
    const v = new Float64Array(this.rectData.buffer, 0, 2), r = { cells: v[0], lift: v[1] };
    this.editedOnGpu(held, top);
    return { ...r, layers: held.map(p => sheet.layers[p.index]) };
  }
  /** kit-graphite.mjs rubOut at rub strengths `v` (n floats): [graphite before, graphite lifted, paint lifted]; the layers. */
  rubOut(sheet, v, gmask, smask) {
    const args = this.layerArgs(sheet), held = this.heldLower(sheet);
    this.call({ op: 'kitRub', v, gmask, smask, ids: held.map(p => p.id), top: sheet.layers.length > 0, wet: true, ...args });
    const r = Array.from(new Float64Array(this.rectData.buffer, 0, 3));
    this.editedOnGpu(held, sheet.layers.length > 0);
    return { sums: r, layers: held.map(p => sheet.layers[p.index]) };
  }
  /** lift.mjs liftStroke on the GPU along `plan` (its events and the brush's numbers): what liftCpu returns. */
  liftStroke(sheet, plan) {
    const K = this.K, args = liftArgs(sheet, plan);
    this.flushDrys(sheet); if (this.needFullUp) this.fullUp(sheet);
    const held = this.heldLower(sheet), top = sheet.layers.length > 0;
    for (let k = 0; k < K; k++) if (!args.pig[4 * k + 2]) this.wetMask |= 1 << k; // carried pigment may go back into the film
    this.call({ ...args, ids: held.map(p => p.id) });
    const v = new Float64Array(this.rectData.buffer, 0, 4 + 4 * K);
    this.editedOnGpu(held, top); this.syncAct();
    return liftSums(v, K, held.map(p => sheet.layers[p.index]));
  }
  /** Keep the thickness of painting channel `c` before an eraser (followErase); fineFollow lifts the fine sheet's as it went. */
  fineFollowBefore(sheet, c) { this.thicknessKeep(sheet, 'erase', [c]); }
  fineFollow(sheet, k, c) { this.post({ op: 'fineFollow', key: 'erase', k, c, ...this.layerArgs(sheet) }); }
  /** The thickness of `channels` (every layer and the wet paint), summed on the GPU: K entries, planes at those channels. */
  thicknessRead(sheet, channels) {
    const n = this.n, out = new Float32Array(new SharedArrayBuffer(Math.max(4, channels.length * n * 4)));
    this.call({ op: 'thicknessRead', channels, out, ...this.layerArgs(sheet) });
    this.stats.thickBytes = (this.stats.thickBytes ?? 0) + out.byteLength;
    const planes = new Array(this.K); channels.forEach((k, c) => { planes[k] = out.slice(c * n, (c + 1) * n); });
    return planes;
  }
  /** Keep max(0, the thickness now - the one kept as `minus`) of every channel as `key`; `drop` lets `minus` go. */
  keptGain(sheet, key, minus, drop = false) { this.post({ op: 'keptGain', key, minus, drop, ...this.layerArgs(sheet) }); }
  /**
   * The 8-bit RGB (3 bytes a cell) of one layer over `base`, composed on the GPU: max(0, `from` - `minus`) over the
   * channels in `mask` (kept thicknesses, or null: the thickness now, nothing), or `planes` (K planes of `n` floats in one
   * Float32Array, of `pigments`, with no sheet behind them: the plan).
   */
  layerPicture(sheet, { from = null, minus = null, mask = null, base, planes = null, n = this.n, pigments = null }) {
    const out = new Uint8Array(new SharedArrayBuffer(Math.max(4, Math.ceil(3 * n / 4) * 4)), 0, 3 * n);
    const msg = planes ? { op: 'layerPicture', planes, n, pigments: pigments.map(p => ({ K: Array.from(p.K), S: Array.from(p.S) })), base, out } : { op: 'layerPicture', from, minus, mask, base, out, ...this.layerArgs(sheet) };
    this.call(msg);
    this.stats.pictureBytes = (this.stats.pictureBytes ?? 0) + 3 * n;
    return out.slice();
  }
  /** Each channel's thickness now (every layer and the wet paint), summed over the sheet on the GPU: K numbers. */
  thicknessSums(sheet) {
    const out = new Float64Array(new SharedArrayBuffer(8 * this.K));
    this.call({ op: 'thicknessSums', out, ...this.layerArgs(sheet) });
    return Array.from(out);
  }
  /** Read the same channel count used by thicknessKeep, in the original order. */
  keptRead(key, count = this.K) {
    const n = this.n, out = new Float32Array(new SharedArrayBuffer(count * n * 4));
    this.call({ op: 'keptRead', key, out });
    this.stats.thickBytes = (this.stats.thickBytes ?? 0) + out.byteLength;
    return Array.from({ length: count }, (_, k) => out.slice(k * n, (k + 1) * n));
  }
  keptDrop(key) { this.post({ op: 'keptDrop', key }); }
  keptWrite(key, planes) {
    const n = this.n, data = new Float32Array(planes.length * n); planes.forEach((a, k) => data.set(a, k * n));
    this.post({ op: 'keptWrite', key, data }, [data.buffer]);
  }
  /** Keep the thickness of `channels` (every layer and the wet paint) on the GPU as `key`; nothing comes down. */
  thicknessKeep(sheet, key, channels) { this.post({ op: 'thicknessKeep', key, channels, ...this.layerArgs(sheet) }); }
  /**
   * For each region (`masks` over the plan grid, `w` plan cells a row, SC sheet cells a side) the numbers of
   * execution-delivery.mjs washDelivery, against the thickness kept as `before` (or none), summed on the GPU:
   * [{ added, inside, prior, cells, covered, increased }]. `drop` lets the kept thickness go.
   */
  deliveries(sheet, { before = null, masks, SC, w, channels, drop = false }, use = null) {
    const C = channels.length, width = 3 * C + 3, out = new Float64Array(new SharedArrayBuffer(Math.max(8, masks.length * width * 8)));
    let answer = null;
    this.later({ op: 'deliveries', before, masks, SC, w, channels, drop, ...this.layerArgs(sheet) }, out, v => {
      answer = masks.map((_, r) => { const a = Array.from(v.subarray(r * width, (r + 1) * width)); return { added: a.slice(0, C), inside: a.slice(C, 2 * C), prior: a.slice(2 * C, 3 * C), cells: a[3 * C], covered: a[3 * C + 1], increased: a[3 * C + 2] }; });
      use?.(answer);
    });
    if (!use) { this.collect(true); return answer; }
  }
  /**
   * Post `msg` and go on: `use(out)` runs once the engine has put its answer into `out` (shared memory), at a collect. For
   * answers that only feed logs, which the painter never waits for.
   */
  later(msg, out, use) {
    const flag = new Int32Array(new SharedArrayBuffer(4));
    this.post({ ...msg, out, flag }); this.answers.push({ flag, out, use });
  }
  /** Use the answers that are in, oldest first; with `wait`, all of them. */
  collect(wait = false) {
    while (this.answers.length) {
      const a = this.answers[0];
      while (Atomics.load(a.flag, 0) === 0) {
        if (!wait) return;
        Atomics.wait(a.flag, 0, 0, 250); assertHealthy(this.health);
        if (this.ctrl[2]) { this.ctrl[2] = 0; throw new Error(`gpu worker failed: ${this.errText()}`); }
      }
      this.answers.shift(); a.use(a.out);
    }
  }
  /**
   * inkMoved's sums ({ total, now, left } for each of `channels`) of the thickness now against the one kept as `key`
   * (thicknessKeep with the same channels); `drop` lets the kept one go.
   */
  heldMoved(sheet, key, channels, drop = false) {
    this.call({ op: 'held', before: key, channels, drop, ...this.layerArgs(sheet) });
    const v = new Float64Array(this.rectData.buffer, 0, 3 * channels.length);
    return channels.map((_, c) => ({ total: v[3 * c], now: v[3 * c + 1], left: v[3 * c + 2] }));
  }
  /** deliveryRecord's cells and deposits since the thickness kept as `key`, worked out on the GPU; keeps the new one. */
  deliveryCells(sheet, key, channels, use = null) {
    const C = channels.length, n = this.n, out = new Float32Array(new SharedArrayBuffer(4 * (1 + n * (C + 1))));
    let answer = null;
    this.later({ op: 'deliveryCells', before: key, channels, ...this.layerArgs(sheet) }, out, v => {
      const m = v[0], cells = Uint32Array.from(v.subarray(1, 1 + m));
      answer = { cells, deposits: Array.from({ length: C }, (_, c) => v.slice(1 + m * (1 + c), 1 + m * (2 + c))) };
      use?.(answer);
    });
    if (!use) { this.collect(true); return answer; }
  }
  /** The bytes a frame comes down as: the painting's cells, or with the fine ink (post.ink) the fine sheet's pixels. */
  frameBytes(post) { return 3 * this.n * (post?.ink != null ? this.fineN * this.fineN : 1); }
  /**
   * The picture as it stands, composed on the GPU (optical-gpu.mjs) over `base`, with what `post` asks for (frame-post-gpu.mjs:
   * { wet: { cap, dark }, ink: the fine sheet's version }). Only its 8-bit RGB comes down.
   */
  opticalFrame(sheet, base, post = null) {
    this.flushDrys(sheet);
    if(this.needFullUp)this.fullUp(sheet);
    const sameBase=!!(base?._immutable&&this.lastOpticalBase===base), bytes=this.frameBytes(post);
    this.lastOpticalBase=base?._immutable?base:null;
    this.call({op:'opticalFrame',base:sameBase?null:base,post});
    this.stats.opticalFrames=(this.stats.opticalFrames??0)+1;
    this.stats.frameBytes=(this.stats.frameBytes??0)+bytes;
    this.stats.opticalReadBytes=(this.stats.opticalReadBytes??0)+Math.ceil(bytes/4)*4;
    return new Uint8ClampedArray(this.rectData.buffer,0,bytes).slice();
  }
  /** Where recordSnap's answers go: the native recorder's port (native-operation-recorder.mjs gpuPort). */
  recordPort(port) { this.post({ op: 'recordPort', port }, [port]); }
  /**
   * opticalFrame's picture without waiting for it: the GPU compares it with the last one it recorded and sends only the
   * changed box, as capture `id`, to the recordPort. The painter goes on at once.
   */
  recordSnap(sheet, id, base, post = null) {
    this.flushDrys(sheet);
    if(this.needFullUp)this.fullUp(sheet);
    const sameBase=!!(base?._immutable&&this.lastOpticalBase===base);
    this.lastOpticalBase=base?._immutable?base:null;
    this.post({op:'recordSnap',id,base:sameBase?null:base,post});
    this.stats.recordFrames=(this.stats.recordFrames??0)+1;
  }
  /** The newest dried layer, brought down if the GPU has changed it (a rewet lifts a little of it back). */
  syncTop(sheet, withSums = false, channelMask = null) {
    this.flushDrys(sheet);
    this.syncLower(sheet, Infinity, channelMask);
    if (this.topStale && sheet.layers.length) {
      // only the planes of the pigments the layer holds: the others are zero (a rewet lifts, it never adds)
      const fullMask = this.topMask >>> 0;
      const mask = channelMask === null ? fullMask : (fullMask & channelMask) >>> 0;
      if (channelMask !== null && mask === 0) return;
      const partial = channelMask !== null && mask !== fullMask;
      const paired = !partial && withSums && this.resident && !this.needFullUp && this.stale && this.sumsVersion !== this.version;
      if (paired) {
        const t = performance.now(), sumMask = (this.topMask | this.wetMask) >>> 0;
        this.call({op: 'delta', topMask: mask, sumMask}); this.storeSums(sumMask, t, true);
      } else this.call({op: 'delta', topMask: mask});
      const top = sheet.layers[sheet.layers.length - 1], n = this.n;
      for (let k = 0; k < this.K; k++) if ((mask >>> k) & 1) top[k].set(this.topData.subarray(k * n, (k + 1) * n));
      if (!partial) { this.topStale = false; this.topPlaceholder = false; }
      // only the tiles that changed came down (delta-read.mjs): ctrl[1] bytes, for the top and any sums with it
      this.stats.topDown = (this.stats.topDown || 0) + 1; this.stats.topBytes = (this.stats.topBytes || 0) + this.ctrl[1];
    }
  }
  /**
   * G + D + P per pigment, as K arrays of n floats (valid until the next call), or null when the CPU copy is current and the
   * caller should sum it itself. Brought down from the GPU as sums, a third of the whole sheet's pigment.
   */
  wetSums(sheet, channelMask = null) {
    this.flushDrys(sheet);
    this.notPlanning('a read of the pigment sums');
    if (this.needFullUp || !this.stale) return null; // the CPU copy is the current one
    if (this.resident && this.sumsVersion === this.version) return this.sums;
    const mask = (this.topMask | this.wetMask) >>> 0;
    if (channelMask !== null && (mask & channelMask) === 0) {
      const zero = sheet._zeroLayer || (sheet._zeroLayer = new Float32Array(this.n));
      const out = new Array(this.K);
      for (let k = 0; k < this.K; k++) if ((channelMask >>> k) & 1) out[k] = zero;
      return out;
    }
    // only the pigments that can hold anything wet or unfixed come down (wetMask and the newest layer's, which a rewet can
    // lift); a plane that held something last time and cannot now is cleared once
    const t = performance.now(); this.call({ op: 'delta', sumMask: mask });
    return this.storeSums(mask, t);
  }
  // sumData holds the GPU's sums for every pigment it was last asked for; only changed tiles came down (delta-read.mjs)
  storeSums(mask, t, paired = false) {
    const K = this.K, n = this.n;
    if (!this.sums) { this.sums = Array.from({ length: K }, () => new Float32Array(n)); this.sumsLive = 0; }
    for (let k = 0; k < K; k++) {
      if ((mask >>> k) & 1) this.sums[k].set(this.sumData.subarray(k * n, (k + 1) * n)); else if ((this.sumsLive >>> k) & 1) this.sums[k].fill(0);
    }
    this.sumsLive = mask; this.sumsVersion = this.version;
    this.stats.sums = (this.stats.sums || 0) + 1; this.stats.sumsMs = (this.stats.sumsMs || 0) + performance.now() - t; if (!paired) this.stats.sumBytes = (this.stats.sumBytes || 0) + this.ctrl[1];
    return this.sums;
  }
  /** The CPU wrote the whole sheet (masking, blotting, a CPU-only dry): the next GPU op uploads it. */
  cpuWroteAll() { this.notPlanning('a write of the whole sheet'); this.version++; this.cleanZeroBase=false; this.gpuDirtyRect=null; this.needFullUp = true; }
  fullUp(sheet) {
    this.flushDrys(sheet);
    this.cleanZeroBase = false; this.gpuDirtyRect = null;
    this.needFullUp = false; this.wetMask = 0; this.topMask = 0; this.up(sheet, this.full());
    this.setResist(sheet.resist);
    if (sheet.layers.length) {
      const top = sheet.layers[sheet.layers.length - 1], n = this.n; for (let k = 0; k < this.K; k++) this.layerData.set(top[k], k * n); this.topMask = GpuLink.maskOf(this.K, k => top[k], n); this.call({ op: 'topUp', mask:this.topMask });
       this.syncAct();
    }
    if (sheet._fixedBed) this.call({ op: 'fixedBed', lower: this.lowerLayers(sheet) });
    this.stale = false; this.fresh.fresh(); this.topStale = false;
    this.paper.known(this.version);
  }
  fixedLayersChanged(sheet, changed) {
    // the bed is summed again on the GPU from the layers there (and any the CPU alone holds)
    this.call({ op: 'fixedBed', lower: this.lowerLayers(sheet) });
    const top = sheet.layers.at(-1);
    if (top && changed.includes(top)) {
      for (let k=0;k<this.K;k++) this.layerData.set(top[k],k*this.n);
      this.topMask=GpuLink.maskOf(this.K,k=>top[k],this.n);
      this.call({op:"topUp",mask:this.topMask});this.syncAct();
    }
  }
  /** Give the sheet up and keep its GPU thread, whose device holds every kernel already compiled (half to two thirds of a
   *  small sheet's time), for attachGpu's `worker`. Null when the device is broken: the thread is closed then. */
  release() {
    if (this.closed) return null;
    try { this.call({ op: 'idle' }); } catch { this.close(); return null; }
    this.closed = true; this.worker.removeAllListeners('error'); this.worker.removeAllListeners('exit');
    return this.worker;
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    try {
      Atomics.store(this.ctrl, 0, 0);
      this.worker.postMessage({ op: 'close' });
      Atomics.wait(this.ctrl, 0, 0, 5000);
    } catch { /* already gone */ }
    this.worker.terminate();
  }
}

/**
 * Start a GPU thread ahead of its sheet: it opens the device and compiles a painting's kernels, several at once, while the
 * painter reads its plan (a second and a half, one after another, when the sheet was put on the GPU and in its first steps).
 * Hand it to attachGpu as `worker`, with the same `edgeThreads`.
 */
export function warmGpu({ edgeThreads = 1, fixedBed = false } = {}) {
  const memory = Object.fromEntries(Object.entries({ ctrl: 64, err: 512, adapterMetadata: 4096, strokePlanMetadata: 32, rect: 16, layer: 16, ring: 16, done: 4, sum: 16, top: 16 }).map(([k, bytes]) => [k, new SharedArrayBuffer(bytes)]));
  const worker = new Worker(fileURLToPath(new URL('./node-host.mjs', import.meta.url)), { workerData: { ...memory, health: deviceHealth(), options: engineOptions(process.env), edgeThreads } });
  worker.unref(); worker.on('error', () => {}); worker.postMessage({ op: 'warm', fixedBed });
  return worker;
}

/**
 * Put `sheet` on the GPU if the mode allows and a GPU is there. mode: 'off' | 'auto' | 'on'. Returns
 * { backend: 'gpu' | 'cpu', mode, adapter?, reason? }. A missing GPU always throws; CPU requires explicit off.
 */
export function attachGpu(sheet, O, { mode = 'auto', log = m => console.error(m), edgeThreads = 1, admission = false, worker: kept = null } = {}) {
  if (!['auto', 'on', 'off'].includes(mode)) throw Error(`GPU mode must be on, auto or off: ${mode}`);
  const note = { mode };
  if (mode === 'off') return sheet._gpuInfo = { ...note, backend: 'cpu', fallback: false, reason: '--gpu off' };
  const defaults = engineOptions(process.env);
  const options = admission ? Object.freeze({...defaults, admission, resident:true}) : defaults;
  const K = sheet.K, n = sheet.n, ctrlSab = new SharedArrayBuffer(64), errSab = new SharedArrayBuffer(512);
  const adapterMetadata = new SharedArrayBuffer(4096),strokePlanMetadata=new SharedArrayBuffer(32);
  const rectSab = new SharedArrayBuffer(4 * PLANES(K) * n), layerSab = new SharedArrayBuffer(4 * K * n);
  const ringSab = new SharedArrayBuffer(4 * RING_SLOTS * RING_FLOATS), doneSab = new SharedArrayBuffer(4 * RING_SLOTS), sumSab = new SharedArrayBuffer(4 * K * n), topSab = new SharedArrayBuffer(4 * K * n);
  const ctrl = new Int32Array(ctrlSab);
  const health = deviceHealth(); // a device error in the GPU thread, seen by every later call (device-health.mjs)
  const gpuData = { ctrl: ctrlSab, health, options, edgeThreads, err: errSab, adapterMetadata,strokePlanMetadata, rect: rectSab, layer: layerSab, ring: ringSab, done: doneSab, sum: sumSab, top: topSab };
  const worker = kept ?? new Worker(fileURLToPath(new URL('./node-host.mjs', import.meta.url)), { workerData: gpuData });
  worker.unref();
  let workerDied = null;
  let link = null;
  worker.on('error', e => {
    workerDied = e;
    markBroken(health, e.message ?? String(e));
    Atomics.store(ctrl, 3, 2);
    Atomics.store(ctrl, 0, 1);
    Atomics.notify(ctrl, 0);
    Atomics.notify(ctrl, 3);
  });
  worker.on('exit', code => {
    if (Atomics.load(ctrl, 3) === 0) {
      workerDied = new Error(`GPU worker exited prematurely with code ${code}`);
      markBroken(health, `GPU worker exited during boot with code ${code}`);
      Atomics.store(ctrl, 3, 2);
      Atomics.store(ctrl, 0, 1);
      Atomics.notify(ctrl, 0);
      Atomics.notify(ctrl, 3);
    } else if (code !== 0 && !link?.closed) {
      markBroken(health, `GPU worker exited prematurely with code ${code}`);
      Atomics.store(ctrl, 3, 2);
      Atomics.store(ctrl, 0, 1);
      Atomics.notify(ctrl, 0);
      Atomics.notify(ctrl, 3);
      for (let i = 0; i < shared.done.length; i++) {
        Atomics.store(shared.done, i, -1);
        Atomics.notify(shared.done, i);
      }
    }
  });
  const shared = { ctrl, health, err: new Uint8Array(errSab), rectData: new Float32Array(rectSab), layerData: new Float32Array(layerSab), ring: new Float32Array(ringSab), done: new Int32Array(doneSab), sumData: new Float32Array(sumSab), topData: new Float32Array(topSab) };
  link = new GpuLink(worker, shared, sheet, options);
  const o = { ...O }; sheet._fixedBed = O.fixedBed > 0;
  const paper = sheet.paper, top = sheet.layers.length ? sheet.layers[sheet.layers.length - 1] : null;
  const transfers = [];
  const clone = a => {
    if (!a) return a;
    const out = a.slice();
    // Buffer.slice() and custom views may still alias the owner's storage.
    // Only transfer genuinely private copies; shared buffers remain shared.
    if (out.buffer instanceof ArrayBuffer && out.buffer !== a.buffer) transfers.push(out.buffer);
    return out;
  };
  worker.postMessage({
    op: 'init', O: o, ...(kept ? { shared: gpuData } : {}),
    sheet: {
      w: sheet.w, h: sheet.h, n, K, pigments: sheet.pigments, W: clone(sheet.W), s: clone(sheet.s), M: clone(sheet.M), ever: clone(sheet.ever), resist: clone(sheet.resist),
      G: sheet.G.map(clone), P: sheet.P.map(clone), D: sheet.D.map(clone), edge: new Float32Array(0), layers: [],
      paper: { w: sheet.w, h: sheet.h, n, capacity: paper.capacity, grain: paper.grain, fdx: paper.fdx, fdy: paper.fdy, height: paper.height, grainH: paper.grainH, throat: paper.throat, ...(paper.throatOnPaintDevice === true ? { throatOnPaintDevice: true, fibre: paper.fibre, fibreHalf: paper.fibreHalf } : {}), valley: paper.valley, surface: paper.surface, tooth: paper.tooth, proud: paper.proud, toothLo: paper.toothLo, toothSpan: paper.toothSpan, hollowUnit: paper.hollowUnit, zUm: paper.zUm ? true : undefined, mmPerCell: paper.mmPerCell ?? 0 },
    },
    top: top ? top.map(clone) : null,
  }, transfers);
  const bootT0 = Date.now();
  while (Atomics.load(ctrl, 3) === 0) {
    if (Date.now() - bootT0 > 30000) { Atomics.store(ctrl, 3, 2); break; }
    Atomics.wait(ctrl, 3, 0, 200);
  } // booting
  if (Atomics.load(ctrl, 3) !== 1 || brokenReason(health)) {
    const timedOut = Atomics.load(ctrl, 3) === 2 && !link.errText();
    const reason = brokenReason(health) ? `GPU device error while starting: ${brokenReason(health)}` : workerDied ? String(workerDied.message ?? workerDied) : link.errText() || (timedOut ? 'GPU worker boot timed out after 30s' : 'GPU unavailable');
    worker.terminate();
    throw new Error(`--gpu ${mode} but the GPU sheet is unavailable: ${reason}; nothing is painted on the CPU instead (Unpainting paints on the GPU only)`);
  }
  Atomics.store(ctrl, 0, 0);
  const planMeta=new Float64Array(strokePlanMetadata);link.strokePlanCapacity=3900000*(planMeta[1]||16)/16;link.strokePlanMiB=planMeta[1]||16;link.stats.strokePlanBudget={requestedMiB:planMeta[0]||16,effectiveMiB:link.strokePlanMiB,effectiveWords:link.strokePlanMiB*1024*1024/4,gpuBufferBytes:link.strokePlanMiB*1024*1024+sheet.n*4,maxStorageBufferBindingSize:planMeta[2],maxBufferSize:planMeta[3],fallback:planMeta[0]!==planMeta[1]};
  sheet._gpu = link;
  if(options.asyncDry){
    let layers=sheet.layers;
    Object.defineProperty(sheet,'_rawLayers',{configurable:true,get(){return layers;}});
    Object.defineProperty(sheet,'layers',{enumerable:true,configurable:true,get(){link.flushDrys(sheet);return layers;},set(value){link.flushDrys(sheet);layers=value;}});
  }
  link.lastO = null; link.applyOptions(O); link.initMasks(sheet);
  // the dried layers it starts with under the top, summed on the GPU
  if (sheet._fixedBed && sheet.layers.length > 1) link.call({ op: 'fixedBed', lower: link.lowerLayers(sheet) });
  const adapterEvidence = readAdapterEvidence(new Uint8Array(adapterMetadata));
  const info = { ...note, backend: 'gpu', fallback: false, adapter: 'webgpu (Dawn)', adapterEvidence, tile: 16 };
  sheet._gpuInfo = info; log('[gpu] sheet running on the GPU');
  return info;
}

export const gpuStats = sheet => {
  const link = sheet._gpu; if (!link) return null;
  link.flushDrys(sheet);
  const out = { ...link.stats };
  link.call({ op: 'memory' }); { const v = new Float64Array(link.rectData.buffer, 0, 4); out.gpuMemory = { liveMB: v[0] / 2 ** 20, peakMB: v[1] / 2 ** 20, layersMB: v[2] / 2 ** 20, layers: v[3] }; }
  if(link.options.fastDryChunk==='200'){link.call({op:'dryStats'});out.fastDry={requestedChunk:200,actualFastChunk:link.ctrl[4],successfulCalls:link.ctrl[1],counterReadbacks:link.ctrl[12],counterReadWaitMs:link.ctrl[13]/1000,acceleratedIterations:link.ctrl[14],acceleratedChunks:link.ctrl[15],lastWetCounter:link.ctrl[6],timingScope:'Awaited counter map/readback including preceding queued GPU work; excludes fix. Actual iterations may exceed original50-step stop because dry is observed less often; pre-level schedule and final actualwet==0 unchanged.'};}
  if (link.options.profile || link.options.timestamps) { // the worker's GPU time by kind (engine-core.mjs prof)
    link.call({ op: 'prof' }); out.gpuProf = JSON.parse(new TextDecoder().decode(new Uint8Array(link.rectData.buffer).slice(0, link.ctrl[1])));
  }
  return out;
};

// --- folded from adapter-evidence.mjs ---
// Optional startup metadata on its own channel, separate from error/note bytes.
export function writeAdapterEvidence(buffer,evidence){if(!buffer)return false;const bytes=new TextEncoder().encode(JSON.stringify(evidence));buffer.fill(0);if(bytes.length>=buffer.length)return false;buffer.set(bytes);return true;}
export function readAdapterEvidence(buffer){if(!buffer)return null;const end=buffer.indexOf(0);try{return JSON.parse(new TextDecoder().decode(buffer.subarray(0,end<0?buffer.length:end)));}catch{return null;}}
