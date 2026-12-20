import { OPERATION_NAMES, footprint, handToolOperation } from './worker/operations.js';
import { runTape, SHEET_FIELDS } from './worker/live-tape.js';
import { tapeBase } from './worker/tape-sheet.js';
import { releasePath } from './ui/contact.js';
import { handBrushOptions, needsRedip, penNeedsRedip } from './brush-load.js';
// The paint lab's simulation: a sheet of paper, water and pigment, and the instruments that touch it. Runs off the
// page's thread; the page sends strokes and settings, and the worker draws into the page's canvas.
//
// The sheet is a real piece of paper: a size in inches and a resolution in dots per inch. Brush and nib sizes arrive in
// millimetres, and the brush's load, the time step and the pen's reach scale with the resolution, so the same painting at
// another dpi is the same painting at finer or coarser grain.
//
// The sheet lives on the GPU (media/gpu/live-sheet.js, over the engine the painter uses): strokes, steps, drying, masking
// fluid, the tissue, the lifting tool and the hair dryer run there, and the colour is drawn there from the same buffers.
// Without WebGPU the lab does not run. The sheet comes back only to be kept (autosave) or saved as a picture.
import { makePaperGpu } from './media/gpu/paper-gpu.js';
import { SURFACES, DEFAULT_SURFACE, paperOptions, paperReflectance } from './media/papers.js';
import { createSheet, liftResist, setClip, DEFAULTS } from './media/sheet.js';
import { layerRT } from './media/km.js';
import { PIGMENTS as PALETTE, BY_KEY, SHEET_START } from './media/pigments.js';
import { normalizeMix, mixConcentrations } from './media/mixing.js';
import { createBrush, dip } from './media/brush.js';
import { addPigment } from './media/lab-media.js';
import { createPen, dipPen } from './media/pen.js';
import { createPencil } from './media/pencil.js';
import { createDryer, dryerReach, TICK, HOLD, AIR } from './media/dryer.js';
import { playDemo } from './worker/demos.js';
import { nextChunkSteps } from './worker/pacing.js';
import { EXAMPLES, setTargetPlan } from './targets/examples.js';
import { packSheet, unpackSheet } from './worker/sheet-state.js';
import { markStats, brushPigment } from './worker/marks.js';
import { savedSheet, saveSheet } from './worker/autosave.js';
import { decodeState } from './worker/history.js';
import { createHistoryEncoder } from './worker/history-encoder.js';

// Pigments (pigments.js): K and S per channel with density, staining power and granulation. A sheet carries only the
// pigments it has used: it starts with six, and the first stroke in another adds it (takePigments below), so a sheet
// painted in two colours costs what it did before the palette grew. The WebGPU sheet holds at most sixteen.
if (PALETTE.length > 16) throw new Error('the palette has more pigments than a sheet can hold');
let NAMES = [...SHEET_START], PIGS = NAMES.map(k => BY_KEY[k]);
const MM = 25.4, REF_DPI = 60; // the resolution the brush and pen were tuned at
// Drying spends the largest GPU budget on unchanged physics steps, with no display-frame
// step limit. Short awaited chunks keep input responsive; only presentation frames are skipped.
const GPU_BUDGET_MS = { stroke: 4, idle: 8, play: 250, intro: 250, fast: 400, skip: 1500, drying: 1500 };

// Load the live sheet dynamically: its engine fetches a shader at load, which must not delay onmessage.
let liveModule = null;
const loadLive = () => (liveModule ??= import('./media/gpu/live-sheet.js'));

let paused = false, ticks = 0, strokes = 0, paperSeed = 7, lastTool = null, marks = [];
let W = 0, H = 0, N = 0, dpi = REF_DPI, res = 1, paperIn = [8, 6], paper, sheet, graphite /* the pencil's, as it goes up with a new sheet */, active = null, speed = 2, dryer = false, dirty = true, generation = 0, wasWet = false;
let device = null, live = null, physName = '', physReason = '', physCtx = null, gpuCanvas = null, gpuEpoch = 0, renderMs = 0, renderCount = 0;
let skipRender = false, frameCount = 0, smoothShown = false, smoothTimer = 0;
const SMOOTH_AFTER_MS = 700;
const smoothable = wetCells => Boolean(physCtx && !skipRender && !active && !pendingInput && inputQuiet() && !wetCells && strokes > 0 && !demoPlaying);
// A frame's steps go to the GPU in chunks of about CHUNK_MS each, the chunk's size found by feedback on their times, until
// the frame's budget is spent. Pointer down, pause and clear end it at the next chunk.
const CHUNK_MS = 8, DRY_CHUNK_MS = 8, DRY_RENDER_MS = 500, FRAME_MS = 16;
let chunkSteps = 2, inputArrived = false, pendingInput = 0, lastDryBoost = 1;
let dryWait = null, dryPeak = 0, dryStart = 0, lastDryDraw = 0;
let quickDry = false, quickDryStarted = 0;
let quality = 'fast'; // Full retains the resolution-scaled clock; Fast prioritizes interactive working time.
let skipping = false; // the demonstration was asked to skip to its end
// The band at a wash's edge where water evaporates faster, and so the dark rim, is two cells at the reference 60 dpi: about
// 0.85 mm. Held at two cells it shrank to a quarter millimetre at 200 dpi and the rim all but vanished; it is a length.
const edgeCells = () => Math.max(DEFAULTS.edgeWidth, Math.round(DEFAULTS.edgeWidth * dpi / REF_DPI));
let surface = DEFAULT_SURFACE, paperMemo = null, baseIsBare = true;
let fastScript = false;
let demoPlaying = null, simTime = 0, gpuFrameMs = 0, moveT = 0, lastInputDraw = 0;
// what went where, for the Live benchmark (paintlab-live-tape-perf.test.mjs)
const stats = { sectionGpuStrokes: 0, up: 0, fullUp: 0, fullDown: 0, dryMs: 0 };  // up and the full transfers stay 0: nothing goes up or down while painting
let stepDebt = 0, lastDt = null, lastWet = false, frameMs = 0, stepMs = 0, stepCount = 0, strokeMs = 0;

// ---- ordering ------------------------------------------------------------------------------------------------------
// Everything that touches the sheet runs one at a time, in the order it was asked for: an operation can wait on the GPU,
// and the frame timer must not run in the middle of a stroke.
let tail = Promise.resolve();
const locked = fn => { const r = tail.then(fn); tail = r.catch(() => {}); return r; };

const scaleReservoirEligible = t => {
  const diameterIn = t.sizeMm / MM;
  return t.tool === 'flat' && Math.abs(t.water - 1) < 0.001 && Math.abs(H / W - 3 / 4) < 0.005 && diameterIn >= 0.25 && diameterIn <= 0.5;
};
const physicsOptions = () => ({ ...DEFAULTS, fixedBed: 0, sizing: SURFACES[surface].sizing, edgeWidth: edgeCells() });

/** Put `s` (a sheet.js sheet with its planes) on the GPU in place of the current sheet. */
async function goLive(s, baseR, { O = physicsOptions(), warm = true } = {}) {
  const { LiveSheet } = await loadLive();
  if (live) {
    await live.pending;
    // An advance can resolve before its queued GPU work completes.
    await device.queue.onSubmittedWorkDone();
    live.destroy();
    live = null;
  }
  sheet = s;
  live = await LiveSheet.create(device, { sheet: s, O: { ...O, realtime: quality === 'fast' }, baseR, graphite, warm });
  live.onError = text => onFailure(new Error(text));
  lastDt = null; lastDryBoost = 1;
}

async function newSheet({ paperW = 8, paperH = 6, dpi: d = REF_DPI, seed = 7, surface: kind = surface, skipLoad = false }) {
  operation = null; masksDirty = true; replayPoint = null;
  heldTool = null; demoPlaying = null; generation++; dryWait = null; quickDry = false; dryPeak = 0; dryStart = 0; active = null; ticks = 0; simTime = 0; strokes = 0; paperSeed = seed; lastTool = null; wasWet = false; marks = []; stepDebt = 0; lastDt = null; lastWet = false;
  dpi = d; res = dpi / REF_DPI; paperIn = [paperW, paperH];
  W = Math.round(paperW * dpi); H = Math.round(paperH * dpi); N = W * H;
  if (gpuCanvas) { gpuCanvas.width = W; gpuCanvas.height = H; }
  surface = SURFACES[kind] ? kind : DEFAULT_SURFACE;
  graphite = new Float32Array(N);
  if (skipLoad) { dirty = true; postMessage({ type: 'sheet', width: W, height: H, dpi, paperIn, surface, physics: 'webgpu' }); return; }
  // a fine sheet's paper takes a moment to make, and New sheet asks for the same paper again
  const memo = paperKey(surface, W, H, dpi, seed);
  if (paperMemo?.key === memo && paperMemo.pending) {
    const pending = paperMemo.pending; paperMemo = null;
    try { paperMemo = { key: memo, paper: await pending.paper }; } catch { paperMemo = null; }
  }
  // mmPerCell tells the brush the cell's real size, for the hand's millimetre-scale wander and the wet rim's tooth
  if (paperMemo?.key !== memo) paperMemo = { key: memo, paper: { ...await makePaperGpu(device, W, H, paperOptions(surface, dpi, seed)), mmPerCell: MM / dpi } };
  paper = paperMemo.paper;
  NAMES = [...SHEET_START]; PIGS = NAMES.map(k => BY_KEY[k]);
  baseIsBare = true;
  // A page showing the sheet draws the blank paper first, then compiles Section (still before any stroke: this holds the lock).
  const early = Boolean(physCtx);
  await goLive(createSheet(paper, PIGS), bareBase(), { warm: !early });
  dirty = true;
  postMessage({ type: 'sheet', width: W, height: H, dpi, paperIn, surface, physics: 'webgpu' });
  if (early) { await render(); dirty = false; }
}

// The first stroke in a pigment the sheet does not carry yet adds it: the same sheet on the GPU with one more pigment.
async function takePigments(keys) {
  const added = keys.filter(key => !NAMES.includes(key));
  if (!added.length) return;
  NAMES = [...NAMES, ...added]; PIGS = [...PIGS, ...added.map(key => BY_KEY[key])];
  const bigger = createSheet(paper, PIGS);
  for (const key of ['clip', 'edge', 'steps', 'clock']) bigger[key] = sheet[key];
  const next = await live.grow(bigger, { ...live.o });
  next.onError = live.onError; live = next; sheet = bigger; lastDt = null;
  dirty = true;
}

// the bare paper's reflectance, its colour shaded by its surface: a new sheet's base before any wash is folded into it
const bareBase = () => paperReflectance(paper, surface, dpi);
const concOf = (pigment, amount) => NAMES.map(k => (k === pigment ? amount : 0));

// ---- instruments ---------------------------------------------------------------------------------------------------
// A brush stroke is planned here and laid on the GPU. The next segment is planned with the brush the last one left, so
// it waits for that; this one goes on while the frame is drawn.
async function laying(work) {
  const t0 = performance.now();
  await live.pending;
  live.onChunk = demoPlaying ? null : async () => { await render(); dirty = false; lastInputDraw = performance.now(); };
  try { work(); } finally { live.onChunk = null; }
  stats.sectionGpuStrokes++;
  strokeMs += performance.now() - t0;
}
let operation = null, postedOperation, masksDirty = true;
function nameOperation(kind, mask = null, extra = {}) {
  operation = { kind, label: OPERATION_NAMES[kind] || kind, mask, ...extra };
  postMessage({ type: 'operation', ...operation });
}
async function handOperation(a, b) {
  const { mask, rect } = await handToolOperation(sheet, live, active.kind, a, b, active.radius);
  if (active.kind === 'mask') masksDirty = true;
  operation = { ...operation, mask, rect }; dirty = true;
}
let heldTool = null;
const toolLoad = () => { const a = active || heldTool; if (a?.kind === 'pen') return { water: a.pen.ink, pigment: a.pen.ink * a.pen.conc.reduce((s, v) => s + v, 0) }; if (a?.kind === 'brush') return { water: a.brush.resW + a.brush.hairs.reduce((s, h) => s + h.water, 0), pigment: brushPigment(a.brush) }; return null; };
async function begin(pt, t) {
  quickDry = false;
  if (['mask', 'blot', 'lift'].includes(t.tool)) {
    active = { kind: t.tool, radius: t.sizeMm / 2 / MM * dpi, last: pt };
    nameOperation(t.tool); await handOperation(pt, pt); return;
  }
  if (t.tool === 'water') nameOperation('water');
  // the hair dryer blows rather than marks: no pigment, no stroke counted, a nozzle whose airflow reaches the size set
  if (t.tool === 'dryer') {
    const dryerTool = createDryer({ radius: (t.sizeMm / MM) * dpi, res });
    active = { kind: 'dryer', dryer: dryerTool, last: pt };
    nameOperation('dryer', footprint(W, H, pt, pt, dryerTool.radius));
    if (!demoPlaying) { await render(); dirty = false; lastInputDraw = performance.now(); }
    await live.blow(dryerTool, pt, TICK, AIR); dirty = true;
    return;
  }
  // a palette pigment the sheet has not used yet joins it before the brush is dipped; an unknown name paints in walnut
  const paintKey = BY_KEY[t.pigment] ? t.pigment : SHEET_START[0];
  const painting = t.tool === 'round' || t.tool === 'flat';
  if (t.tool === 'pen') await takePigments(['walnut']);
  const mixture = painting && t.mixture ? normalizeMix(t.mixture) : null;
  if (painting) await takePigments(mixture ? Object.keys(mixture) : [paintKey]);
  const signature = JSON.stringify({ ...t, autoRedip: undefined });
  const autoRedip = t.autoRedip !== false;
  if (!demoPlaying && heldTool?.signature === signature && !(heldTool.kind === 'brush' && needsRedip(heldTool.brush, autoRedip))) {
    const { pen } = heldTool;
    if (pen && penNeedsRedip(pen, autoRedip)) dipPen(pen, pen.conc);
    const mark = { mm: pen ? heldTool.mark.mm : t.sizeMm, paint: 0, before: pen ? (pen.ink + pen.drop) * 7 : toolLoad()?.pigment || 0 };
    active = { ...heldTool, last: pt, mark }; marks.push(mark); strokes++; return;
  }
  heldTool = null;
  dryPeak = 0; dryStart = ticks;
  strokes++;
  const sizeRef = (t.sizeMm / 2 / MM) * REF_DPI, radius = (t.sizeMm / 2 / MM) * dpi; // radius in the reference pixels and in this sheet's
  const pigment = t.tool === 'pen' ? 'walnut' : t.tool === 'pencil' ? 'graphite' : t.tool === 'water' ? 'none' : paintKey;
  lastTool = { name: t.tool, size: t.sizeMm, pigment: mixture ? 'mix' : pigment, ...(mixture ? { mixture, concentration: t.amount, water: t.water } : {}), reservoir: t.reservoirMode === 'area' && scaleReservoirEligible(t) ? 'scale-aware' : null };
  const mark = { mm: t.sizeMm, tool: t.tool, paint: 0, before: 0 };
  if (t.tool === 'pen') {
    // the nib, flex, reach and reservoir are physical: a finer sheet has more cells across the same nib and more ink to fill them
    const nibMm = ((0.6 + sizeRef * 0.08) / REF_DPI) * MM; mark.mm = nibMm;
    const pen = createPen({ nib: (0.6 + sizeRef * 0.08) * res, flex: 1.5 * res, reach: 12 * res, travel: 1.5 * res, reservoir: 250 * res * res, drop: 2 * res * res, strength: 0.6 + t.amount });
    dipPen(pen, concOf('walnut', 7)); // a drawing ink is several units of pigment per unit of water, not one
    mark.before = (pen.ink + pen.drop) * 7; marks.push(mark);
    active = { kind: 'pen', pen, last: pt, mark, signature }; return;
  }
  if (t.tool === 'pencil') { mark.mm = (((0.5 + sizeRef * 0.05) * 2) / REF_DPI) * MM; marks.push(mark); active = { kind: 'pencil', pencil: createPencil({ point: (0.5 + sizeRef * 0.05) * res, hardness: 0.5 }), last: pt, mark }; return; }
  const flat = t.tool === 'flat', water = t.tool === 'water';
  const seed = (paperSeed * 997 + strokes * 7919) % 2147483647;
  // a hair's load grows with the resolution so a brush holds as much paint per inch of sheet as it did at the reference
  const brushOptions = handBrushOptions(t, { dpi, res, seed });   // Row, Tuft or Section (the default)
  const { belly } = brushOptions;
  const brush = createBrush(brushOptions);
  // Opt-in Lab experiment, admitted only for a full wet brush; lower-water scale cases failed the coverage/travel gate.
  if (!water && t.reservoirMode === 'area' && scaleReservoirEligible(t)) {
    const referenceScale = 720 / W;
    const referenceRadius = radius * referenceScale;
    const referenceBristles = Math.max(12, Math.round(referenceRadius * (flat ? 2.3 : 2)));
    const reference = createBrush({ ...brushOptions, radius: referenceRadius, bristles: referenceBristles });
    const hairLength = b => b.hairs.reduce((sum, hair) => sum + hair.len, 0);
    const areaScale = Math.sqrt((W / 720) * (H / 540));
    const targetLoad = brush.capacity * (hairLength(reference) + reference.hairs.length * belly) * areaScale ** 2;
    brush.belly = Math.max(0, (targetLoad / brush.capacity - hairLength(brush)) / brush.hairs.length);
  }
  dip(brush, { water: t.water, conc: water ? concOf(null, 0) : mixture ? mixConcentrations(mixture, t.amount, NAMES) : concOf(paintKey, t.amount) });
  mark.before = brushPigment(brush); marks.push(mark);
  active = { kind: 'brush', brush, last: pt, mark, signature };
  // The brush first marks the paper on the first move, which gives the footprint its heading. A contact laid as the
  // pointer goes down has none, and a wide brush left a hairline across the start of every stroke.
}
async function move(pt) {
  if (!active) return;
  const a = active.last, b = pt, still = Math.hypot(b.x - a.x, b.y - a.y) < 0.4;
  if (still) {
    if (active.kind === 'dryer' && pt.dwell) { await live.blow(active.dryer, a, HOLD, AIR); dirty = true; }
    if (active.kind === 'pen' && pt.dwell) { await live.pen(active.pen, [{ ...a, dwell: pt.dwell }]); dirty = true; }
    return;
  }
  if (['mask', 'blot', 'lift'].includes(active.kind)) { await handOperation(a, b); active.last = pt; return; }
  if (operation && ['dryer', 'water'].includes(operation.kind)) operation = { ...operation, mask: footprint(W, H, a, b, active.dryer?.radius ?? active.brush?.radius ?? 1) };
  if (active.kind === 'dryer') await live.blow(active.dryer, b, TICK, AIR);
  else if (active.kind === 'brush') { const br = active.brush; await laying(() => live.stroke(br, [a, b], { lift: false })); }
  else if (active.kind === 'pen') { const v = Math.max(0.3, b.v ?? 1); await live.pen(active.pen, [{ ...a, v }, { ...b, v }]); }
  else await live.pencil(active.pencil, [a, b]);
  active.last = pt; dirty = true;
}
async function end(endpoint) {
  if (active?.kind === 'brush') {
    const br = active.brush, last = active.last, tail = endpoint ?? last;
    await laying(() => live.stroke(br, releasePath(last, tail), { lift: true }));
    await live.pending;
    active.mark.paint = Math.max(0, active.mark.before - brushPigment(br));
  } else if (active?.kind === 'pen') active.mark.paint = Math.max(0, active.mark.before - (active.pen.ink + active.pen.drop) * 7);
  if (!demoPlaying && active?.signature) heldTool = active;
  active = null; operation = null; dirty = true;
}

// ---- render --------------------------------------------------------------------------------------------------------
// What the page's brush preview needs from the brush in hand, sent with the frame: the tuft's tip and bend, each hair's length
// (tuft only) and the water it carries as a share of a full hair. Null between strokes, and for the pen and pencil.
const cursorState = () => {
  if (active?.kind !== 'brush') return null;
  const b = active.brush;
  return { tip: b.tip ? { x: b.tip.x, y: b.tip.y } : null, bend: b.bend, len: b.model === 'tuft' ? b.hairs.map(h => h.len) : null, sat: b.hairs.map(h => h.water / (b.capacity * h.len || 1)) };
};

async function render() {
  const t0 = performance.now();
  let drawn = 0;
  const wetCells = lastWet ? 1 : 0;
  if (live && !failed) {
    // A dry sheet left alone is shown smooth: drawn at twice its resolution with the paper's grain and brought back, on the
    // GPU (live-sheet.mjs smooth). It is drawn again only when something changed.
    // It waits until the sheet has been left alone a moment, so it never holds up a stroke or a playback.
    const smooth = smoothable(wetCells);
    if (!smooth || !smoothShown || dirty) { live.draw(physCtx); smoothShown = false; clearTimeout(smoothTimer); }
    if (smooth && !smoothShown) smoothTimer = setTimeout(() => locked(async () => {
      if (!live || failed || smoothShown || dirty || !smoothable(lastWet ? 1 : 0)) return;
      try { await live.smooth(physCtx); smoothShown = true; } catch (error) { console.warn("smooth view failed", error); live.draw(physCtx); }
    }).catch(() => {}), SMOOTH_AFTER_MS);
    drawn = gpuEpoch;
  }
  renderMs += performance.now() - t0; renderCount++;
  const drawnMove = moveT; moveT = 0;
  if (demoPlaying === 'live' && quality === 'full') await live.idle();
  const drying = !active && !paused && Boolean(wetCells) && (!demoPlaying || fastScript || Boolean(dryWait));
  const wetArea = live ? (dryWait === 'surface' ? live.surfaceTiles : live.wetTiles) : 0;
  if (drying) dryPeak = Math.max(dryPeak, wetArea || 0);
  const dryingProgress = drying && dryPeak ? Math.max(0, 1 - wetArea / dryPeak) : 0;
  postMessage({ type: 'frame', operation: operation === postedOperation ? undefined : operation, masks: masksDirty ? { resist: sheet.resist, clip: sheet.clip } : undefined, replayPoint: replayPoint || (demoPlaying && active?.last ? { ...active.last, r: active.brush?.radius || active.pen?.nib || 1 } : null), load: toolLoad(), drying, dryingProgress, dryingSteps: ticks - dryStart, quickDry, quality, moveT: drawnMove, gpuSteps: chunkSteps, gpuFrameMs, wet: wetCells, layers: sheet.layers.length, dryer, paused, ticks, strokes, lastTool, paperSeed, renderMs, renderCount, gpuDrawn: drawn, marks: markStats(marks, MM), stepMs, stepCount, cursor: cursorState(), physics: 'webgpu' });
  masksDirty = false; postedOperation = operation;
}

// ---- time ----------------------------------------------------------------------------------------------------------
// One frame: the steps the speed setting asks for, a fix when the sheet has just dried, and a render when anything changed.
// The time step shrinks and the steps multiply with the square of the resolution, so a finer sheet dries on the same clock.
const handInterrupted = new Error('idle work interrupted by input');
let lastInputYield = 0;
const yieldToInput = async () => {
  if (performance.now() - lastInputYield >= 2) {
    await sleep(0); // a promise microtask alone cannot deliver worker messages
    lastInputYield = performance.now();
  }
  if (pendingInput || active || !inputQuiet()) throw handInterrupted;
};
const yieldPhysicsToInput = async () => {
  await yieldToInput();
  if (inputArrived || paused) throw handInterrupted;
};
async function frame(force = false, exact = false) {
  // A timer already queued ahead of pointerdown must not start another long drying frame.
  if (!sheet || !live || (!exact && (pendingInput || demoPlaying === 'live'))) return;
  // A held hand and its lift/next-stroke grace period own the GPU queue. Recorded/scripted passages retain their own
  // flow and drying schedule.
  if (!force && !exact && !demoPlaying && (active || !inputQuiet())) {
    if (dirty && !skipRender) { await render(); dirty = false; }
    return;
  }
  const realtime = Boolean(quality === 'fast' && (!demoPlaying || fastScript || Boolean(dryWait)) && !exact);
  if (live.o?.realtime !== realtime) live.setOptions({ realtime });
  const gpuContact = active?.kind === 'brush';
  const liveSection = realtime && (!active || gpuContact);
  if (quality === 'fast' && !exact && !demoPlaying && !liveSection && (active || !inputQuiet())) {
    if (dirty && !skipRender) { await render(); dirty = false; }
    return;
  }
  if (paused && !force) { if (dirty) { await render(); dirty = false; } return; }
  // Wait for deferred initial shader compilation outside the per-step timer so one-time startup compile isn't billed to stepMs.
  if (live.gpu.pipelinesReady) await live.gpu.ensureReady();
  // A deliberate Dry layer or demo drying stage uses the existing strong dryer at every resolution.
  const t0 = performance.now(), strongDry = !exact && quality === 'fast' && (quickDry || Boolean(dryWait) || dryer && demoPlaying === 'fast');
  const dt = strongDry ? 2 : (dryer || quickDry ? 2 : 0.3) / (res * res);
  // Fast drying accelerates evaporation in both the film and the paper's pores.
  const dryBoost = strongDry ? 4 : 1;
  const dryingOptions = { dt, evap: DEFAULTS.evap * dryBoost, edgeEvap: DEFAULTS.edgeEvap * dryBoost, paperDry: DEFAULTS.paperDry * dryBoost };
  // Present more often, retaining the old 40 ms clock's steps per second.
  stepDebt += (force ? 1 : speed * (exact ? 1 : FRAME_MS / 40)) * res * res; const want = Math.floor(stepDebt); stepDebt -= want;
  let wet = false, steps = 0;
  if (dt !== lastDt || dryBoost !== lastDryBoost) { live.setOptions(dryingOptions); lastDt = dt; lastDryBoost = dryBoost; }
  // A stroke's points wait on each frame, so a stroke takes the small budget even while a demonstration plays. A step's cost
  // follows the wet area. A check that counts steps runs them all.
  const fastDry = !exact && !active && (quickDry || dryer || Boolean(dryWait));
  const mode = active ? 'stroke' : fastDry ? 'drying' : skipping ? 'skip' : demoPlaying ?? 'idle';
  // Hold this sheet while awaiting GPU completion.
  const ph = live, run = liveSection && !fastDry ? (speed > 0 || force ? Math.max(1, Math.round(speed * (active ? 0.5 : 1.5))) : 0) : exact ? want : quality === 'fast' && active && !gpuContact && demoPlaying !== 'play' && demoPlaying !== 'intro' ? 0 : fastDry ? Infinity : want, t1 = performance.now();
  let any = false; inputArrived = false;
  while (steps < run) {
    if (!exact && steps > 0 && (performance.now() - t1 >= GPU_BUDGET_MS[mode] || inputArrived || (!force && paused))) break;
    // A glaze must stop at the surface-dry boundary: large idle batches can otherwise continue into pore drying before the next layer.
    const boundary = dryWait === 'surface' ? Math.max(1, want) : Infinity;
    const surfaceBatch = !exact && fastDry && dryWait === 'surface' && Math.floor(chunkSteps) >= boundary;
    const wave = surfaceBatch ? boundary * Math.max(1, Math.floor(chunkSteps / boundary)) : boundary;
    const n = exact ? run : Math.min(run - steps, wave, realtime || mode === 'stroke' ? 1 : Math.max(1, Math.floor(chunkSteps)));
    const measured = !ph.knownDry, t2 = performance.now();
    let ran = n;
    try {
      if (surfaceBatch) { const result = await ph.stepSurface(n, boundary); wet = result.wet; ran = result.steps; }
      else wet = await ph.step(n, { checkWet: !(realtime && active), yieldControl: !force && !exact && !demoPlaying ? yieldPhysicsToInput : null });
    } catch (error) {
      if (error !== handInterrupted) throw error;
      wet = lastWet; break; // geometry preparation was cancelled before a physical step
    }
    any = true; steps += ran; ticks += ran;
    if (measured && !exact) chunkSteps = nextChunkSteps(chunkSteps, ran, performance.now() - t2, fastDry ? DRY_CHUNK_MS : CHUNK_MS);
    // Present about two drying frames per second; every physics step still runs.
    lastWet = wet;
    if (fastDry && !inputArrived && !skipRender && !skipping && (dirty || performance.now() - lastDryDraw >= DRY_RENDER_MS)) {
      await render(); dirty = false; lastDryDraw = performance.now();
    }
    if (!wet || (dryWait === 'surface' && !ph.surfaceWet)) break;
  }
  if (!any) wet = lastWet;
  else if (!exact) gpuFrameMs = performance.now() - t1;
  lastWet = wet;
  stepMs += performance.now() - t0; stepCount += steps; simTime += steps * dt;
  if (quickDry && (!wetNow() || performance.now() - quickDryStarted > 12000)) {
    const ready = !wetNow(); quickDry = false; dirty = true;
    operation = null; postMessage({ type: 'dry-layer-done', ready });
  }
  // the sheet has just dried: its paint becomes the top layer, and the layer under it goes into the paper's colour
  if (!wet && wasWet && !active) { if (await live.fix()) baseIsBare = false; dirty = true; }
  wasWet = wet;
  if ((wet || dirty) && !pendingInput && !skipRender && !skipping) { await render(); dirty = false; }
  frameCount++;
  frameMs += performance.now() - t0;
}
const frameLocked = (force, exact) => locked(() => frame(force, exact));
let frameQueued = false;
setInterval(() => { if (frameQueued || pendingInput) return; frameQueued = true; locked(() => { frameQueued = false; return frame(); }).catch(onFailure); }, FRAME_MS);

// Whether water still stands on the paper. A demonstration's next layer waits for this, not for the pores to dry.
const wetNow = () => Boolean(live?.surfaceWet);

// ---- demonstrations ------------------------------------------------------------------------------------------------
const sleep = ms => new Promise(r => setTimeout(r, ms));
// A script's strokes and waits, counted by running it against a sheet that does nothing
async function countSteps(script, W, H) {
  let n = 0; const none = async () => {};
  await script({ W, H, begin: async () => { n++; }, move: none, end: none, pauseFor: none, alive: () => true, dryAll: async () => { n++; }, settle: async () => { n++; } });
  return n;
}
async function play(name, allowed = () => true) {
  const gen = generation, alive = () => gen === generation && allowed();
  const pauseFor = ms => (skipping ? Promise.resolve() : sleep(ms));
  // dryAll waits for the water standing on the surface to go, as a painter waits before the next layer; dryAll(true) waits
  // until the pores are dry too, for a painting handed back dry
  const dryAll = async (full = false) => {
    const wetting = full ? () => lastWet || wetNow() : wetNow;
    const was = dryer; dryer = true;
    dryWait = full ? 'full' : 'surface'; dryPeak = 0; dryStart = ticks;
    try { while (alive() && await locked(wetting)) await sleep(0); }
    finally { dryWait = null; }
    dryer = was;
  };
  // settle(s): let the wet paint move for as long as s seconds of the reference clock (60 dpi at speed 2) move it, however
  // long a fine sheet takes to get there
  const settle = async seconds => {
    const until = simTime + seconds * 15;
    for (let t = 0; t < 4500 && alive() && simTime < until; t++) await sleep(40);
  };
  // Progress: the strokes laid and the waits for paint to settle or dry, out of the script's own count of them
  const example = EXAMPLES[name], script = example ? api => example.play(api) : api => playDemo(name, api);
  const total = await countSteps(script, W, H);
  let done = 0;
  const tell = phase => postMessage({ type: 'progress', done, total, phase });
  const waiting = wait => async (...args) => { tell('drying'); await wait(...args); done++; tell('painting'); };
  const api = { W, H, caption: text => postMessage({ type: 'caption', text }), begin: (pt, t) => {
    tell('painting'); postMessage({ type: 'materials', phase: t.tool === 'pen' ? 'Drawing' : t.tool === 'water' ? 'Wetting the paper' : name === 'glaze' ? 'Glazing' : 'Wash', tool: t.tool === 'pen' ? 'Dip pen' : t.tool === 'flat' ? 'Flat brush' : t.tool === 'water' ? 'Water brush' : 'Round brush', pigments: t.tool === 'water' ? [] : [BY_KEY[t.tool === 'pen' ? 'walnut' : t.pigment] || BY_KEY.walnut] }); return locked(() => begin(pt, t)); }, move: pt => locked(() => move(pt)), end: async () => { await locked(end); done++; tell('painting'); }, pauseFor, alive, dryAll: waiting(dryAll), settle: waiting(settle) };
  // Interactive scripts share the resident brush/solver budget.
  fastScript = quality === 'fast';
  demoPlaying = example ? 'fast' : 'play';
  try { return await script(api); } finally { fastScript = false; demoPlaying = null; if (skipping) { skipping = false; dirty = true; } }
}

// Ten undoable actions, each a copy of the sheet on the GPU. History is bounded by GPU memory too: the oldest go first.
let history = [], historyAt = -1, autosaveEnabled = false, savedTick = -1, saving = false;
const INPUT_IDLE_MS = 250, HISTORY_BYTES = 768 * 1024 * 1024;
let lastInteractiveInput = -Infinity;
const inputQuiet = () => performance.now() - lastInteractiveInput >= INPUT_IDLE_MS;
const free = entry => entry?.saved?.destroy();
async function checkpoint() {
  const entry = { saved: await live.save(), value: stateValue() };
  for (const old of history.splice(historyAt + 1)) free(old);
  history.push(entry);
  while (history.length > 11 || (history.length > 1 && history.reduce((s, e) => s + e.saved.bytes, 0) > HISTORY_BYTES)) free(history.shift());
  historyAt = history.length - 1; historyStatus();
}
// What the GPU copy does not hold: the pigments and the counters.
function stateValue() {
  return { names: NAMES, pigments: PIGS, baseIsBare, ticks, simTime, strokes, marks: marks.slice(), lastTool, paused, dryer, speed, wasWet, lastWet, stepDebt, lastDt };
}
async function travel(delta) {
  const next = historyAt + delta, entry = history[next];
  if (!entry) return;
  // a step back to fewer pigments keeps the sheet's: the extra ones are empty there
  await live.restore(entry.saved);
  const v = entry.value;
  ({ baseIsBare, ticks, simTime, strokes, lastTool, paused, dryer, speed, wasWet, lastWet, stepDebt } = v); marks = v.marks.slice(); lastDt = null;
  masksDirty = true; dirty = true; heldTool = null;
  historyAt = next; historyStatus(); await render();
}
async function replaceSheet(fn) { await fn(); for (const e of history) free(e); history = []; historyAt = -1; await checkpoint(); }
const historyStatus = () => postMessage({ type: 'history', undo: historyAt > 0, redo: historyAt < history.length - 1 });

// A copy on disk: the sheet comes back once the paint is dry and the hand at rest, and on Save.
const reportSaveError = () => postMessage({ type: 'autosave', error: 'Autosave unavailable in this browser. Use Save image to keep a copy.' });
const initialSavedSheet = savedSheet();
initialSavedSheet.then(saved => { if (saved) postMessage({ type: 'resume-available', savedAt: saved.savedAt }); }).catch(reportSaveError);
async function exactState() {
  const { fields, top, baseR, graphite } = await live.read();
  // the encoder takes ownership of every buffer it is given: the live sheet's masks and paper go as copies
  const shell = structuredClone(Object.fromEntries(SHEET_FIELDS.filter(k => !['W', 's', 'M', 'ever', 'G', 'P', 'D', 'layers'].includes(k)).map(k => [k, sheet[k]])));
  // serialised and compressed off this thread (history-encoder.js), so input is not held up
  return (encoder ??= createHistoryEncoder()).encode({ version: 3, fields: { ...shell, ...fields, layers: top ? [top] : [] }, baseR: baseIsBare ? null : baseR, graphite, recordedPaper: NAMES.some(k => k.startsWith('recorded-')) ? structuredClone(paper) : null, paperIn, dpi, surface, seed: paperSeed, ...structuredClone(stateValue()) }).promise;
}
let encoder = null;
const idleSaveReady = () => sheet && live && !active && !demoPlaying && !pendingInput && inputQuiet() && autosaveEnabled && savedTick !== ticks && !lastWet && !wetNow() && live.knownDry;
setInterval(() => {
  if (saving || !idleSaveReady()) return;
  saving = true;
  locked(async () => { if (!idleSaveReady()) return; const at = ticks; await saveSheet(await exactState()); savedTick = at; postMessage({ type: 'autosave', savedAt: Date.now() }); })
    .catch(reportSaveError).finally(() => { saving = false; });
}, 5000);
async function restoreExact(bytes) {
  const v = await decodeState(bytes);
  if (v.version !== 2 && v.version !== 3) { postMessage({ type: 'autosave', error: 'This saved sheet is from an older Paint Lab.' }); return false; }
  await newSheet({ paperW: v.paperIn[0], paperH: v.paperIn[1], dpi: v.dpi, surface: v.surface, seed: v.seed });
  NAMES = v.names; PIGS = v.pigments || NAMES.map(k => BY_KEY[k]); if (v.recordedPaper) paper = v.recordedPaper;
  const s = createSheet(paper, PIGS); Object.assign(s, v.fields); s._liveTape = !!v.recordedPaper;
  graphite = v.graphite; baseIsBare = v.baseIsBare === true;
  ({ ticks, simTime, strokes, lastTool, paused, dryer, speed, wasWet, lastWet, stepDebt } = v); marks = v.marks;
  // an older save keeps every dried layer: those under the top go into the paper's colour here, once
  const baseR = baseIsBare ? bareBase() : v.baseR;
  if (s.layers.length > 1) { glazeInto(baseR, s.layers.slice(0, -1)); s.layers = s.layers.slice(-1); baseIsBare = false; }
  await goLive(s, baseR);
  masksDirty = dirty = true;
  await render();
  return true;
}

// ---- paintings in progress, painted ahead of time ---------------------------------------------------------------------
// A painting script plays each example live on this sheet and saves the sheet it hands back (sheet-state.js) for the
// default papers; loading one is a moment where playing it at 200 dpi is minutes.
const stateFile = (name, d) => new URL(`./examples/${name}-${d}dpi.sheet`, import.meta.url);
async function captureSheet() {
  const { fields, top, baseR, graphite } = await live.read();
  return packSheet({ ...fields, w: W, h: H, n: N, layers: top ? [top] : [] }, baseR, bareBase(), graphite, { paperIn, dpi, surface, seed: paperSeed, names: NAMES, strokes, wet: wetNow() || lastWet });
}
// Load a saved sheet in place of the current one. Resolves false when there is none for this resolution, to play it instead.
async function loadSheet(name, alive = () => true) {
  const reply = await fetch(stateFile(name, dpi)).catch(() => null);
  if (!reply?.ok) return false;
  const { header: h, field } = await unpackSheet(new Uint8Array(await reply.arrayBuffer()));
  if (!alive()) return false;
  await newSheet({ paperW: h.paperIn[0], paperH: h.paperIn[1], dpi: h.dpi, seed: h.seed, surface: h.surface });
  for (const key of h.names.slice(NAMES.length)) { NAMES = [...NAMES, key]; PIGS = [...PIGS, BY_KEY[key]]; }
  const s = createSheet(paper, PIGS);
  s.W.set(field('W')); s.s.set(field('s')); s.M.set(field('M')); s.ever.set(field('ever'));
  h.names.forEach((key, k) => { s.G[k].set(field(`G:${key}`)); s.P[k].set(field(`P:${key}`)); s.D[k].set(field(`D:${key}`)); });
  if (h.top) s.layers = [h.names.map(key => field(`T:${key}`))];
  const baseR = bareBase(), R = [0, 1, 2].map(c => field(`R${c}`)); for (let i = 0; i < N; i++) for (let c = 0; c < 3; c++) baseR[i * 3 + c] *= 1 + R[c][i];
  baseIsBare = false;
  graphite.set(field('graphite'));
  strokes = h.strokes; wasWet = h.wet; lastWet = h.wet;
  await goLive(s, baseR);
  postMessage({ type: 'sheet', width: W, height: H, dpi, paperIn, surface, physics: 'webgpu' });
  dirty = true;
  return true;
}

// ---- GPU failure ---------------------------------------------------------------------------------------------------
// The WebGPU device is gone or an operation on it failed: the page says the simulation stopped.
const gpuState = () => postMessage({ type: 'gpu-state', epoch: gpuEpoch, ready: Boolean(live && !failed) });
let failed = false;
function onFailure(e) {
  if (failed) return;
  failed = true; console.error('lab worker error', e); postMessage({ type: 'physics-failed', reason: String(e?.message ?? e), stack: String(e?.stack ?? '') });
}
// Save image: the sheet drawn at twice its resolution on the GPU (finish-live.mjs) and read back once, or as it is on screen.
async function snapshot({ native = false } = {}) {
  if (!native) {
    try {
      const { rgba, width, height } = await live.picture();
      postMessage({ type: 'snapshot', rgba, width, height }, [rgba.buffer]);
      return;
    } catch (error) { console.warn('2x finish failed, saving the screen', error); }
  }
  const rgba = await live.readPixels(); postMessage({ type: 'snapshot', rgba, width: W, height: H }, [rgba.buffer]);
}

// ---- start-up ------------------------------------------------------------------------------------------------------
const paperKey = (kind, w, h, d, seed) => `${kind} ${w} ${h} ${d} ${seed}`;
// The first sheet's paper is made on the GPU while the kernels compile; newSheet takes it when the page asks for that sheet.
function prebuildPaper({ paperW = 8, paperH = 6, dpi: d = REF_DPI, seed = 7, surface: kind = DEFAULT_SURFACE } = {}) {
  if (!SURFACES[kind] || !(d > 0)) return;
  const w = Math.round(paperW * d), h = Math.round(paperH * d);
  const built = makePaperGpu(device, w, h, paperOptions(kind, d, seed)).then(p => ({ ...p, mmPerCell: MM / d }));
  built.catch(() => {});
  paperMemo = { key: paperKey(kind, w, h, d, seed), pending: { paper: built } };
}
// A device with the limits the sheet's kernels need (as stepfull.js openGpu, which this worker does not import at start).
async function openDevice(gpu) {
  if (!gpu) throw new Error('no navigator.gpu');
  const adapter = await gpu.requestAdapter(); if (!adapter) throw new Error('no WebGPU adapter');
  const info = adapter.info ?? {}, name = [info.vendor, info.architecture, info.description].filter(Boolean).join(' ') || 'webgpu';
  if (adapter.isFallbackAdapter || info.isFallbackAdapter || /swiftshader|llvmpipe|lavapipe|software/i.test(name)) throw new Error('software WebGPU adapter');
  const L = adapter.limits;
  const device = await adapter.requestDevice({ requiredLimits: { maxStorageBuffersPerShaderStage: Math.min(14, L.maxStorageBuffersPerShaderStage), maxStorageBufferBindingSize: L.maxStorageBufferBindingSize, maxBufferSize: L.maxBufferSize, maxComputeWorkgroupStorageSize: Math.min(32768, L.maxComputeWorkgroupStorageSize) } });
  return { device, name };
}
async function configure({ noWebgpu = false, sheetHint = null }) {
  try {
    if (noWebgpu) throw new Error('WebGPU switched off');
    const opened = await openDevice(globalThis.navigator?.gpu);
    device = opened.device; physName = opened.name;
    device.lost.then(info => { if (info.reason !== 'destroyed') onFailure(new Error(`WebGPU device lost: ${info.message || info.reason}`)); });
    if (sheetHint) prebuildPaper(sheetHint);
    loadLive().catch(() => {});
    // Start the shared sheet shaders while the worker receives the tape.
    // LiveSheet still checks readiness and propagates a failed compilation.
    import('./media/gpu/stepfull.js').then(({ precompilePipelines }) => {
      if (device === opened.device) return precompilePipelines(device, { lazy: true });
    }).catch(() => {});
  } catch (e) { device = null; physReason = String(e?.message ?? e).slice(0, 200); }
  postMessage({ type: 'caps', webgpu: Boolean(device), physics: device ? 'webgpu' : 'none', physicsName: physName, physicsReason: physReason });
}

function onCanvas(data) {
  gpuCanvas = data.canvas;
  try {
    if (data.forceFail) throw new Error('forced');
    physCtx = gpuCanvas.getContext('webgpu'); if (!physCtx) throw new Error('no webgpu canvas context');
    physCtx.configure({ device, format: 'rgba8unorm', usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT, alphaMode: 'opaque' });
  } catch (e) { physCtx = null; postMessage({ type: 'gpu-failed', kind: 'webgpu', reason: String(e?.message ?? e) }); return; }
  gpuEpoch = 1; dirty = true; postMessage({ type: 'renderer', kind: 'webgpu' }); gpuState();
}

let playbackRequest = 0, livePaused = false, liveCarry = false, liveSpeed = 1, replayPoint = null, liveOptions = null;
// Start the first wash's kernels while the paper and drawing are being prepared.
// The section brush reuses the promise for this device and plan size.
async function prepareTapeBrush(d, cells) {
  const [{ SectionBrushGpu }, { PRELUDE }, { strokePlanBudget, planMiB }] = await Promise.all([
    import('./media/gpu/section-brush-gpu.js'), import('./media/gpu/stepfull.js'),
    import('./media/gpu/stroke-plan-budget.js'),
  ]);
  const { words } = strokePlanBudget(planMiB(undefined, cells), cells, d.limits);
  await SectionBrushGpu.precompile(d, PRELUDE, words);
}

async function liveTape(data, current) {
  const tape = data.tape; livePaused = false; liveCarry = false; demoPlaying = 'live';
  if (tape.marks.some(mark => mark.k === 's')) prepareTapeBrush(device, tape.w * tape.h).catch(() => {});
  const saved = data.checkpoint ? await decodeState(data.checkpoint) : null; if (!current()) return;
  await locked(async () => {
    if (!current()) return;
    // An imported plan (lab.js, ?import=) states its real size; recorded tapes are 60 dpi.
    await newSheet({ paperW: tape.paperIn?.[0] ?? tape.w / 60, paperH: tape.paperIn?.[1] ?? tape.h / 60, dpi: tape.dpi ?? 60, seed: tape.paper?.seed ?? 9, skipLoad: true });
    demoPlaying = 'live';
    PIGS = tape.pigments; NAMES = PIGS.map((_, i) => `recorded-${i}`);
    paper = await makePaperGpu(device, W, H, tape.paper);
    const s = createSheet(paper, PIGS); s._liveTape = true;
    if (saved) Object.assign(s, saved.fields);
    // a checkpoint keeps its layers whole: the older ones go into the paper's colour here, once
    const baseR = Float32Array.from(tapeBase(tape, paper), v => v / 255), lower = s.layers.slice(0, -1);
    if (lower.length) { glazeInto(baseR, lower); if (tape.opts?.fixedBed > 0) { s.fixedBedLower = new Float32Array(N); for (const layer of lower) for (const plane of layer) for (let i = 0; i < N; i++) s.fixedBedLower[i] += plane[i]; } s.layers = s.layers.slice(-1); }
    baseIsBare = false;
    await goLive(s, baseR, { O: { ...DEFAULTS, ...tape.opts }, warm: false });
    paused = false; masksDirty = true; strokes = saved?.tape.done || 0; await render();
    postMessage({ type: 'live-ready', liveRun: data.liveRun, done: strokes, total: tape.strokeCount });
  });
  // An import's pen drawing (its first data.fastStrokes strokes) is laid without per-stroke frames or waits; a frame is
  // shown about four times a second. Full recorded playback retains its original pacing.
  let dryerReady = false;
  const interactive = () => quality === 'fast';
  const fast = done => done < (data.fastStrokes || 0); let fastNow = false, fastDrawn = 0;
  const fastFrame = async () => { if (performance.now() - fastDrawn < 250) return false; fastDrawn = performance.now(); await locked(async () => { if (current()) { await render(); dirty = false; } }); return true; };
  let completed = saved?.tape.done || 0, deadline = performance.now(), strokeStart = 0, lastPresent = 0, presentTravelMs = 0, sawWash = tape.marks.slice(0, saved?.tape.index || 0).some(m => m.k === 's');
  try {
    await runTape(tape, {
      sheet: () => sheet,
      ready: async () => { while (livePaused && current() && !liveCarry) await sleep(30); return current() && !liveCarry; },
      begin: (tool, isPen, { mark, done, total }) => {
        operation = null; active = isPen ? { kind: 'pen', pen: tool } : { kind: 'brush', brush: tool };
        strokeStart = deadline = performance.now(); lastPresent = 0; presentTravelMs = 0; fastNow = fast(done); if (fastNow && done > 0) return;
        const conc = isPen ? tool.conc : tape.pigments.map((_, i) => (tool.resP?.[i] || 0) + tool.hairs.reduce((n, h) => n + (h.pig?.[i] || 0), 0)), phase = isPen ? (sawWash ? 'Closing ink' : 'Drawing') : mark.wt ? 'Rewetting the paper' : tool.radius > 4 ? 'Washes' : 'Darks & detail';
        if (!isPen && !mark.wt) sawWash = true;
        postMessage({ type: 'operation', liveRun: data.liveRun, kind: mark.wt ? 'water' : 'paint', label: phase, done, total });
        postMessage({ type: 'materials', liveRun: data.liveRun, phase, tool: isPen ? 'Dip pen' : mark.wt ? 'Water brush' : tool.flat ? 'Flat brush' : 'Round brush', pigments: tape.pigments.map((p, i) => ({ ...p, amount: conc[i] || 0 })).filter(p => p.amount > 0), done, total });
      },
      end: async () => {
        if (current()) {
          await live.pending;
          // Flush the last deposited point before lifting, including very short strokes.
          if (presentTravelMs > 0 && !fastNow) await locked(() => render());
          presentTravelMs = 0; active = null; replayPoint = null;
        }
      },
      touch: (pts, reach, fn) => locked(async () => {
        if (!current()) return null;
        if (active?.kind === 'brush') await laying(fn);
        else { fn(); await live.pending; }   // a recorded pen: pen.js draws with the live sheet's pen kernel
        return null;
      }),
      present: async (pt, r, done, distance, contact) => {
        if (!current()) return;
        if (fastNow) { replayPoint = null; await fastFrame(); return; }
        replayPoint = contact?.mask.some(Boolean) ? { ...pt, r, contact } : null;
        const travelMs = distance / 110 * 1000 / liveSpeed;
        deadline += travelMs; presentTravelMs += travelMs;
        // Deposition keeps every sample. Present only the latest applied contact once a display interval has accumulated.
        if (lastPresent && presentTravelMs < 16 && performance.now() - lastPresent < 16) return;
        await locked(async () => { if (!current()) return; await render(); dirty = false; });
        presentTravelMs = 0;
        const wait = Math.min(40, deadline - performance.now()); if (wait > 0) await sleep(wait); else deadline = performance.now();
        lastPresent = performance.now();
      },
      operation: async (event, apply) => {
        if (!current()) return;
        active = null; replayPoint = null;
        if (['dip', 'ink'].includes(event.kind) && fast(event.done)) { if (!liveCarry) await apply(); return; }
        if (interactive() && event.kind === 'flow' && performance.now() - lastPresent < 16) {
          liveOptions = tape.marks[event.index]?.o ?? null; try { await apply(); } finally { liveOptions = null; }
          return;
        }
        let mask = event.mask;
        if (event.kind === 'dry' || event.kind === 'flow') mask = await locked(() => live.wetMask());
        if (interactive() && event.kind === 'paint' && tape.marks[event.index]?.k === 'g') { await apply(); return; }
        operation = { ...event, mask }; postMessage({ type: 'operation', liveRun: data.liveRun, ...operation });
        if (!interactive() || performance.now() - lastPresent >= 16) { await locked(() => render()); lastPresent = performance.now(); }
        // Show the affected area before and after the action, including removal.
        const hold = ['dip', 'ink', 'flow'].includes(event.kind) ? 35 : 180;
        if (!interactive()) await sleep(Math.max(20, hold / liveSpeed));
        while (livePaused && current() && !liveCarry) await sleep(30);
        if (!current() || liveCarry) return;
        // An imported event may carry its own transport options (o) for flow and drying.
        liveOptions = tape.marks[event.index]?.o ?? null; try { await apply(); } finally { liveOptions = null; } if (!current()) return; masksDirty = true;
        if (!interactive() || performance.now() - lastPresent >= 16) { await locked(() => current() ? render() : undefined); lastPresent = performance.now(); await sleep(0); } if (!interactive()) await sleep(Math.max(20, hold / liveSpeed));
        if (current()) operation = null;
        // An import pauses once its pen drawing is down and dry, and offers the washes.
        if (current() && data.pauseAfter === event.index) { livePaused = true; await locked(() => current() ? render() : undefined); postMessage({ type: 'live-paused', liveRun: data.liveRun, done: event.done, total: event.total }); }
      },
      progress: async (done, total) => {
        if (!current()) return; strokes = completed = done;
        if (fastNow) { if (await fastFrame() || done === data.fastStrokes) postMessage({ type: 'progress', liveRun: data.liveRun, done, total, phase: 'painting' }); return; }
        if (!interactive() || performance.now() - lastPresent >= 16) { await locked(async () => { await render(); dirty = false; }); lastPresent = performance.now(); await sleep(0); }
        postMessage({ type: 'progress', liveRun: data.liveRun, done, total, phase: 'painting' });
        if (!interactive()) await sleep(Math.max(30 / liveSpeed, 280 / liveSpeed - (performance.now() - strokeStart)));
      },
      // a recorded graphite mark (graphite.js pencilDraw) is added on the GPU; masking fluid, a blot and a clip go there too
      mutate: (fn) => locked(async () => { if (!current()) return; fn(); dirty = true; }),
      flow: (isDry, m) => locked(async () => {
        if (!current()) return;
        const opts = { ...DEFAULTS, ...tape.opts, ...(liveOptions ?? {}) }, quick = interactive();
        live.setOptions({ ...opts, realtime: quick, mmPerCell: sheet.paper?.mmPerCell ?? 0.3 });
        // Compilation time must not spend the quick dry's evaporation budget.
        if (isDry && quick && !dryerReady) {
          const { precompilePipelines } = await import('./media/gpu/stepfull.js');
          await precompilePipelines(device, { lazy: true, waitForExtras: true });
          if (!current()) return;
          dryerReady = true;
        }
        const t = performance.now();
        if (isDry) await live.dry(m?.m ?? 40000, { level: m?.l ?? 60, levelMax: m?.lm ?? 4000, levelTol: m?.lt ?? 0.02, dt: quick ? Math.max(m?.dt ?? 2, 8) : m?.dt ?? 2 }, { budgetMs: quick ? 180 : Infinity, onProgress: quick ? async () => { await render(); await sleep(0); } : null });
        else await live.step(1, { checkWet: false });
        if (isDry) stats.dryMs += performance.now() - t;
        lastDt = null; ticks++; dirty = true;
      }),
    }, saved?.tape);
  } finally {
    if (current()) {
      active = null; replayPoint = null; operation = null; if (!interactive()) demoPlaying = null; paused = false;
      await locked(async () => { await render(); await checkpoint(); });
      demoPlaying = null; dirty = true;
      postMessage({ type: 'played', liveRun: data.liveRun, name: 'live', example: true, wet: wetNow() || lastWet, strokes: completed });
    }
  }
}
// Kubelka-Munk glazes of dried layers over a reflectance, once, for a loaded sheet's older layers.
function glazeInto(R, layers) {
  for (const layer of layers) for (let i = 0; i < N; i++) {
    let xt = 0; for (let k = 0; k < layer.length; k++) xt += layer[k][i];
    if (xt <= 1e-7) continue;
    for (let c = 0; c < 3; c++) {
      let Kc = 0, Sc = 0; for (let k = 0; k < layer.length; k++) { const f = layer[k][i] / xt; Kc += f * PIGS[k].K[c]; Sc += f * PIGS[k].S[c]; }
      const [Rl, Tl] = layerRT(Kc, Sc, xt), r = R[i * 3 + c]; R[i * 3 + c] = Rl + (Tl * Tl * r) / (1 - Rl * r);
    }
  }
}

onmessage = ({ data }) => {
  if (['down', 'move', 'up'].includes(data.type)) lastInteractiveInput = performance.now();
  if (['reset', 'clear', 'resume', 'down', 'load', 'play', 'intro', 'undo', 'redo', 'base', 'live', 'stop-live'].includes(data.type)) playbackRequest++;
  const request = playbackRequest, current = () => request === playbackRequest;
  const run = fn => locked(fn).catch(onFailure);
  const input = fn => {
    inputArrived = true; pendingInput++;
    return run(async () => { try { return await fn(); } finally { pendingInput--; } });
  };
  if (data.type === 'live') liveTape(data, current).catch(onFailure);
  else if (data.type === 'stop-live') { liveCarry = true; livePaused = false; }
  else if (data.type === 'live-pause') livePaused = !!data.on;
  else if (data.type === 'live-speed') liveSpeed = data.value;
  else if (data.type === 'carry-live') { liveCarry = true; livePaused = false; }
  else if (data.type === 'config') configure(data);
  else if (data.type === 'canvas') run(() => onCanvas(data));
  else if (data.type === 'snapshot') run(() => snapshot(data));
  else if (data.type === 'debug') { if (data.action === 'loseDevice') device?.destroy(); }
  else if (data.type === 'reset') input(() => replaceSheet(() => newSheet(data)));
  else if (data.type === 'resume') input(async () => { const saved = await savedSheet(); if (saved && await restoreExact(saved.bytes)) { autosaveEnabled = true; for (const e of history) free(e); history = []; historyAt = -1; await checkpoint(); } });
  else if (data.type === 'undo' || data.type === 'redo') input(() => travel(data.type === 'undo' ? -1 : 1));
  else if (data.type === 'pause') { inputArrived = true; paused = Boolean(data.on); if (paused) quickDry = false; dirty = true; }
  else if (data.type === 'redip') { heldTool = null; postMessage({ type: 'caption', text: 'Brush dipped. Ready to paint.' }); }
  else if (data.type === 'quality') { inputArrived = true; quality = data.value === 'full' ? 'full' : 'fast'; dirty = true; }
  else if (data.type === 'remove-mask' || data.type === 'remove-boundary') input(async () => {
    if (!sheet || demoPlaying) return;
    if (active) await end();
    const kind = data.type === 'remove-mask' ? 'unmask' : 'unclip';
    nameOperation(kind, kind === 'unmask' ? sheet.resist : sheet.clip); await render();
    await sleep(180);
    if (kind === 'unmask') liftResist(sheet); else setClip(sheet, null);
    masksDirty = true; dirty = true; await render(); await sleep(180); operation = null; await render(); await checkpoint();
  });
  else if (data.type === 'dry-layer') input(async () => {
    if (!sheet || demoPlaying) return;
    if (active) { await end(); await checkpoint(); }
    nameOperation('dry', new Uint8Array(N).fill(1));
    paused = false; quickDry = true; quickDryStarted = performance.now(); dryPeak = 0; dryStart = ticks; dirty = true;
    await render();
  });
  else if (data.type === 'step') { paused = true; dirty = true; run(() => frame(true)); }
  else if (data.type === 'down') input(async () => { await begin(data.pt, data.tool); if (sheet) { await render(); dirty = false; lastInputDraw = performance.now(); } });
  else if (data.type === 'move') input(async () => {
    // Keep every contact sample in order; present the latest batch at least every 16 ms of completed processing, or
    // immediately when the queued input catches up.
    for (const pt of data.pts) await move(pt);
    if (Number.isFinite(data.t)) moveT = data.t;
    if (sheet && (pendingInput === 1 || performance.now() - lastInputDraw >= 14)) { await render(); dirty = false; lastInputDraw = performance.now(); }
  });
  else if (data.type === 'up') input(async () => {
    if (!active) return;
    await end(data.pt);
    // Present the lifted brush and final deposited paint before the undo copy.
    await render(); dirty = false;
    await checkpoint(); autosaveEnabled ||= strokes > 0;
  });
  else if (data.type === 'speed') { inputArrived = true; speed = data.value; }
  else if (data.type === 'skip') { if (demoPlaying) skipping = true; }
  else if (data.type === 'dryer') { inputArrived = true; dryer = data.on; if (dryer) nameOperation('dry', new Uint8Array(N).fill(1)); else operation = null; dirty = true; }
  else if (data.type === 'clear') input(async () => { await replaceSheet(() => newSheet({ paperW: paperIn[0], paperH: paperIn[1], dpi, seed: Number.isFinite(data.seed) ? data.seed : paperSeed })); if (current()) postMessage({ type: 'played', cancelled: true }); });
  // a finished painting handed over as the paper: the painter's own last frame, so the visitor paints on over it. `white`
  // is the lab paper's colour, so a pixel of the painting keeps its colour on the lab's paper, texture included
  else if (data.type === 'base') input(async () => {
    await replaceSheet(async () => {
      await newSheet({ paperW: paperIn[0], paperH: paperIn[1], dpi, seed: paperSeed, ...(SURFACES[data.surface] ? { surface: data.surface } : {}) });
      if (data.width !== W || data.height !== H) throw new Error(`base image ${data.width}x${data.height} does not match the ${W}x${H} sheet`);
      const px = data.rgba, white = data.white, baseR = bareBase();
      for (let i = 0; i < N; i++) for (let c = 0; c < 3; c++) baseR[i * 3 + c] *= Math.min(1.02, px[i * 4 + c] / white[c]);
      baseIsBare = false; live.setBase(baseR); dirty = true;
    });
    if (current()) { await render(); dirty = false; postMessage({ type: 'played', name: 'film', example: true, wet: false, strokes }); }
  });
  else if (data.type === 'capture') run(async () => { const bytes = await captureSheet(); postMessage({ type: 'capture', bytes }, [bytes.buffer]); });
  else if (data.type === 'intro') {
    (async () => {
      const saved = await initialSavedSheet.catch(() => true);
      if (!current()) return;
      if (saved || strokes || active) { postMessage({ type: 'played', cancelled: true }); return; }
      let held = null;
      // A connected wet passage: loaded rounds on dry paper, then cooler charges into overlapping wet footprints.
      // Reserve the center and surrounding white paper. No forced drying separates the hearts.
      const hearts = [
        { scale: 1, pigment: 'rose', amount: 0.35 },
        { scale: 0.88, pigment: 'ultramarine', amount: 0.22 },
        { scale: 0.76, pigment: 'cerulean', amount: 0.3 },
      ];
      demoPlaying = 'intro';
      try {
        for (const heart of hearts) {
          for (let i = 0; i <= 40 && current(); i++) {
            const a = i / 40 * Math.PI * 2, scale = Math.min(W, H) / 65 * heart.scale;
            const pt = { x: W / 2 + scale * 16 * Math.sin(a) ** 3, y: H / 2 - scale * (13 * Math.cos(a) - 5 * Math.cos(2 * a) - 2 * Math.cos(3 * a) - Math.cos(4 * a)), p: 0.85, v: 1 };
            await locked(async () => {
              if (!current()) return;
              if (!i) { await begin(pt, { tool: 'round', pigment: heart.pigment, sizeMm: 12, water: 2, amount: heart.amount, model: 'row' }); held = active; }
              else await move(pt);
              if (i % 2 === 0) { await render(); dirty = false; }
            });
            if (i % 2 === 0) await sleep(25);
          }
          await locked(async () => { if (active === held && held) await end(); held = null; });
          if (!current()) break;
        }
        await locked(async () => { if (current()) { await render(); dirty = false; await checkpoint(); postMessage({ type: 'played', example: false, strokes }); } });
      } finally {
        if (demoPlaying === 'intro') demoPlaying = null;
      }
    })().catch(onFailure);
  }
  else if (data.type === 'load' || data.type === 'play') {
    paused = false;
    if (data.name === 'target') setTargetPlan(data.plan);
    (async () => {
      const loaded = await input(async () => current() && data.type === 'load' && await loadSheet(data.name, current));
      if (!current()) return;
      if (!loaded) {
        await locked(async () => { if (current()) await newSheet({ paperW: paperIn[0], paperH: paperIn[1], dpi, seed: Number.isFinite(data.seed) ? data.seed : paperSeed, ...(SURFACES[data.surface] ? { surface: data.surface } : {}) }); });
        if (!current() || !await play(data.name, current)) return;
      }
      await locked(async () => {
        if (!current()) return;
        await checkpoint(); await render(); dirty = false;
        if (current()) postMessage({ type: 'played', name: data.name, example: Boolean(EXAMPLES[data.name]), wet: EXAMPLES[data.name]?.wet ?? null, strokes });
      });
    })().catch(onFailure);
  }
};
