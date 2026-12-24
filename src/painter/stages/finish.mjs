import {verifyNativeMarkCoverage} from './native-operation-recorder.mjs';
import {PRESSURE_SOLVER} from '../../physics/drying-pressure.mjs';
import {keepThickness, gainPicture, inkProof, planesPicture, pigmentTotals} from './kept-thickness.mjs';
// Lifting, the closing pen, gouache, and the files a finished painting writes.
// Stage 7 of 7 of src/painter/paint-plate.mjs. The stages run in order and share one object, ctx: see the entry file.
import {compactLowerLayers, layerStorageStats} from '../../physics/layer-storage.mjs';
import {writeCensus} from '../speed/profile.mjs';
import {writeRunCard} from '../../planner/config/run-card.mjs';
import {sourceScaleRecord} from './source-scale.mjs';
import {check} from '../../physics/checks.mjs';
import {DEFAULT_SHEET_MM} from '../../physics/sheet-size.mjs';
import {measurePaperDry} from '../../planner/washes/wetdry.mjs';
import {tapeStats, tapeCounts, panelSVG} from '../stroke-stats.mjs';
import {evaluateGate, printGate} from '../stroke-gate.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {ignoredSettings, badNumbers} from '../../planner/config/option-check.mjs';
import {execFile} from 'node:child_process';
import sharp from 'sharp';
import {paperRelief} from '../../physics/paper-relief.mjs';
import {subcellSpread, SUBCELL_GAIN} from '../../physics/subcell-grain.mjs';
import {step, layersOf, thickness, layersChanged, coherent} from '../../physics/sheet.mjs';
import {gpuStats} from '../../physics/gpu/link.mjs';
import {assertDeviceHealthy} from '../../physics/gpu/device-health.mjs';
import {backendLine} from '../../physics/gpu/backend-record.mjs';
import {measureLine} from '../../planner/drawing/pencil-line.mjs';
import {penEndPosition, eraseFactor} from '../../planner/drawing/pencil-stage.mjs';
import {followErase} from '../../planner/drawing/fine-erase.mjs';
import {retimeRun, codeForImage, concatList, phaseAt, phaseShares, PHASES, labelFrames} from '../../planner/config/film-timeline.mjs';
import {dilate} from '../../planner/config/raster.js';
import {intermediates} from '../../palette/composite.mjs';
import {densityOf} from '../../palette/plan-optics.mjs';
import {gaussian} from '../../planner/config/density.mjs';
import {writeGuardReport} from '../../../bench/guard/no-target.mjs';
import {cheatRisk, stageStrip} from '../../../bench/guard/cheat-risk.mjs';
import {createImageWriteQueue} from './image-write-queue.mjs';
import {renderSubgridLayers} from './subcell-finish.mjs';

export async function finalizeNativeRecording(ctx, { markTape = ctx.MARKTAPE, finalPixels, paintingPngP, out = ctx.out }) {
 if(!ctx.NATIVE_RECORDER)return;
 try{
  if(ctx.NATIVE_RECORDING_FAILURE)throw Error(ctx.NATIVE_RECORDING_FAILURE);
  if(ctx.NATIVE_UNOBSERVED_ROUTES?.length)throw Error('Incomplete native recording: direct marks in '+ctx.NATIVE_UNOBSERVED_ROUTES.join(', '));
  verifyNativeMarkCoverage(markTape,ctx.NATIVE_MARK_COUNTS);
  for(const [medium,expected] of Object.entries(ctx.NATIVE_VECTOR_EXPECTED??{}))if(ctx.NATIVE_VECTOR_COUNTS[medium]!==expected)throw Error(`Incomplete native vector recording: ${medium} submitted=${expected} captured=${ctx.NATIVE_VECTOR_COUNTS[medium]}`);
  await paintingPngP;
  const decoded=await sharp(path.join(out,'painting.png')).removeAlpha().raw().toBuffer();
  if(!decoded.equals(Buffer.from(finalPixels)))throw Error('Native recording final PNG pixel mismatch');
  ctx.NATIVE_RECORDER.finish(decoded,{stage:ctx.STAGE,marks:{...ctx.NATIVE_MARK_COUNTS},vectors:{...ctx.NATIVE_VECTOR_COUNTS}});
 }catch(error){
  ctx.NATIVE_RECORDER.abort(error.message);
  fs.writeFileSync(path.join(out,'native-recording-failure.json'),JSON.stringify({complete:false,error:error.message,paintingRetained:true}));
  console.error('NATIVE RECORDING INCOMPLETE: '+error.message+'; painting and physical tape retained; run FAILED');
  process.exitCode=4;
 }
}

export async function finish(ctx) {
const { JSONL, argv0, argv, OPTS_READ, optIdx, NAN_GIVEN, TEXT_READ, WORD_GIVEN, WORD_OK, opt, num, 
  NATIVE_PAINT_MODE, measurePaper, liftResist, OUTPUT_VIDEO, FRAME_POLICY, SPEED_PROFILE,
  CPU_PROFILE, PAINTER, root, out, CODE_STATE, VALUE_CONFIG, WALL_PHASES, phaseMark, srcMeta,
  TARGET_GUARD, w, h, n, SEGMENTS_RECORD, createBrush, paperRGB, PALETTE, PIGS, GOUACHE_LIGHTS,
  LIGHT_SHARE, COLOUR_TRACE, SEP, FACE_INK, INK, PENCIL, 
  PENCIL_STAGE, GRAPHITE, SHEET_PIGS, GRAPHITE_AT, dry, dip, stroke, SC, W2, H2, N2, PB, 
  CP_MM, PAPER_OPTS, paper, ABLATE, INKRES, PEN_STATE_GATE, PEN_STATE_AUDIT, penDraw, OUT_W, OUT_H, O, GPU_INFO, 
  base, SHADE, render, LOOK_RES, view, picture, renderFine, colourTrace, traceBox, colourMass, UPRIGHT,
  expected, sheetDensity, marks, drainFrames, mark, CAL, FRAMES, FULL_TAPE, MARKTAPE, RESUME_AT, shoot, 
  FILM_BY_PAINT, up, SEED, t0, spent, clock, PROF, used, TECHS, LAST, DRAWING, 
  PEN_FIRST, DRAW_LAST, drawPass, PREPF, fadePrep, awareProvenance, awareBoundary } = ctx;
// a painting taken over at the closing boundary has had everything up to the closing drawing (AWARE_SKIP_POST)
const removeFilm=()=>{const value=liftResist(ctx.sheet);ctx.NATIVE_CAPTURE?.('film-remove');return value;};
const AWARE_SKIP_POST = RESUME_AT?.kind === 'closing';
if (!AWARE_SKIP_POST) dry(ctx.sheet, 20000, O, { levelMax: 900 });
colourMass('dried');

if (COLOUR_TRACE) await sharp(render(), {raw:{width:W2,height:H2,channels:3}}).png().toFile(path.join(out,'colour-after-dry.png'));
colourMass('detailed');
if (COLOUR_TRACE) await sharp(render(), {raw:{width:W2,height:H2,channels:3}}).png().toFile(path.join(out,'colour-after-detail.png'));
if (!FILM_BY_PAINT) await shoot();
if (!AWARE_SKIP_POST && marks.length && marks.at(-1)?.pass !== ctx.layers.length) {
  // read the finished washes when the cadence did not land on the last pass, so covered and forms see every pass
  mark(ctx.layers.length);
}
// the mask comes off last, and the paper under it is untouched
if(!AWARE_SKIP_POST&&ctx.VALUE_PLAN&&ctx.RESIST){dry(ctx.sheet,30000,O,{levelMax:140,dt:2});const paper=measurePaperDry(ctx.sheet);check('value-plan film removal requires dry base',paper.dry,{waterMax:paper.waterMax,saturationMax:paper.saturationMax});JSONL.append(path.join(out,'value-commands.jsonl'),JSON.stringify({kind:'physical-film-remove',paper,operation:'existing real liftResist after final shadow; no white overlay'})+'\n');}
if (!AWARE_SKIP_POST && ctx.RESIST) { removeFilm(); dry(ctx.sheet, 20000, O, { levelMax: 200 }); ctx.STAGE = { stage: 'lift', step: 'frisket off' }; if (!FILM_BY_PAINT) await shoot(); }

if (PREPF) { const f = fadePrep();ctx.NATIVE_CAPTURE?.('preparation-fade'); let a = 0; for (const v of PREPF.applied) a += v; console.log(`prep fade: the drawing held at ${(100 * a / N2).toFixed(1)}% on average before the closing pen (${f} cells faded in the last step)`); }
if (DRAW_LAST && DRAWING !== 'none' && !AWARE_SKIP_POST) await awareBoundary({ kind: 'closing' });
if (DRAW_LAST && DRAWING !== 'none') {
  ctx.WASH_THK = keepThickness(ctx.sheet, 'wash-thickness');
  await sharp(view(), { raw: { width: W2, height: H2, channels: 3 } }).jpeg({ quality: 92 }).toFile(path.join(out, 'wash.jpg'));
  if (opt('draw', '1') !== '0') await drawPass(null);
}
colourMass('finished');
if(COLOUR_TRACE) fs.writeFileSync(path.join(out,'colour-trace.json'),JSON.stringify({box:traceBox,pigments:PIGS,trace:colourTrace},null,2));
ctx.STAGE = { stage: 'finished' };
if (FILM_BY_PAINT) await shoot(); else { await shoot(); await shoot(); await shoot(); }
console.log(`techniques: ${Object.entries(used).map(([k, v]) => `${k} ${v}`).join(', ')}`);
if (ctx.dropped) console.log(`${ctx.dropped} passages yielded no brush path and were never painted, carrying ${(100 * ctx.droppedMass / Math.max(1e-6, ctx.plannedMass)).toFixed(1)}% of the planned mass; the plan counts them delivered`);
fs.writeFileSync(path.join(out, 'designed-execution.json'), JSON.stringify({ ...(ctx.DESIGNED_EXECUTION ?? { laneStrokes: 0, brushChoiceStrokes: 0 }), plannedStyle: null }, null, 2));
await drainFrames();
const judged = intermediates(marks, w, h, gaussian);
if (judged.steps.length) console.log(`carried the plan: forms ${(100 * judged.endFormKept).toFixed(0)}% at agreement ${judged.endFormStructure.toFixed(2)}; at one cell ${(100 * judged.endFineKept).toFixed(0)}% at ${judged.endStructure.toFixed(2)} (the tooth, which the plan cannot state)`);
for (const f of judged.flags) console.log(`  ! ${f}`);
{
  // What each pigment was planned against what the sheet holds of it, so a wrong hue can be traced to one pigment.
  // the sheet's sums come from the GPU there (kept-thickness.mjs pigmentTotals): K numbers, not the planes
  const totals = pigmentTotals(ctx.sheet), rows = [], exploded = [];
  for (let j = 0; j < PIGS.length; j++) {
    let planned = 0;
    for (let i = 0; i < n; i++) planned += expected[i * PIGS.length + j];
    const got = totals[j];
    const plannedScaled = planned * SC * SC;
    const ratio = got / Math.max(1e-6, plannedScaled);
    rows.push(`${j} ${ratio.toFixed(2)}`);
    if (!Number.isFinite(got) || !Number.isFinite(ratio) || (plannedScaled > 1e-4 && ratio > 5.0) || (plannedScaled <= 1e-4 && got > 1e6)) {
      exploded.push(`ch ${j} (${PIGS[j]?.name ?? j}): delivered=${got.toExponential(2)} planned=${plannedScaled.toExponential(2)} ratio=${Number.isFinite(ratio) ? ratio.toFixed(2) : String(ratio)}`);
    }
  }
  console.log(`pigment delivered over planned: ${rows.join(', ')}`);
  if (exploded.length && process.env.PAINTER_ALLOW_PIGMENT_EXPLOSION !== '1') {
    throw new Error(`Pigment mass explosion detected (GPU/physics corruption): ${exploded.join('; ')}`);
  }
}
const imageQueue = createImageWriteQueue({ concurrency: 4 });
// Render the plan once through the sheet's optics: used for both plan.jpg (encoded concurrently) and the covered check.
const planRGB = (() => {
  const layer = PIGS.map(() => new Float32Array(n));
  for (let j = 0; j < PIGS.length; j++) {
    const plane = layer[j], stride = PIGS.length;
    for (let i = 0, at = j; i < n; i++, at += stride) plane[i] = expected[at];
  }
  const flat = new Uint8ClampedArray(n * 3);
  for (let i = 0; i < n; i++) { const o = i * 3; flat[o] = paperRGB[0]; flat[o + 1] = paperRGB[1]; flat[o + 2] = paperRGB[2]; }
  // composed on the sheet's GPU when it has one (kept-thickness.mjs planesPicture)
  return planesPicture(ctx.sheet, layer, PIGS, flat, n);
})();
imageQueue.enqueue(() => sharp(Buffer.from(planRGB.buffer, planRGB.byteOffset, planRGB.byteLength), { raw: { width: w, height: h, channels: 3 } })
  .jpeg({ quality: 92 }).toFile(path.join(out, 'plan.jpg')));
if (marks.length) {
  // covered: of the cells the plan washes, the share holding at least half of it by tone. Both sides through the same
  // optics: the plan is rendered on flat paper as plan.jpg is.
  const paintedD = ctx.lastPainted;
  const planD = densityOf(planRGB, paperRGB, n);
  let asked = 0, arrived = 0;
  for (let i = 0; i < n; i++) if (planD[i] > 0.1) { asked++; if (paintedD[i] >= 0.5 * planD[i]) arrived++; }
  const cov = asked ? arrived / asked : 1;
  console.log(`covered: ${(100 * cov).toFixed(0)}% of the cells the plan washes hold half their tone`);
  const by = TECHS.map((name, k) => { let a = 0, b = 0; for (let i = 0; i < n; i++) if (LAST[i] === k + 1 && planD[i] > 0.1) { a++; if (paintedD[i] >= 0.5 * planD[i]) b++; } return a ? `${name} ${(100 * b / a).toFixed(0)}% of ${a}` : null; }).filter(Boolean);
  console.log(`  by the technique that laid it last: ${by.join(', ')}`);
  if (cov < 0.9) console.log(`  ! ${(100 * (1 - cov)).toFixed(0)}% of the planned wash never arrived: passages dropped, or laid as marks with paper between`);
}
phaseMark('painting');
if (TARGET_GUARD.mode !== 'off') { const g = TARGET_GUARD.summary(); console.log(`target guard: ${g.violations} paint-time target reads; source remains sealed through finalization${g.violations ? ' (' + Object.keys(g.byName).join(', ') + ')' : ''}`); }
console.log(`time: ${Object.entries(spent).map(([k, v]) => `${k} ${(v / 1000).toFixed(0)}s`).join(', ')}`);
console.log(`profile: ${Object.entries(PROF).map(([k, v]) => `${k} ${(v / 1000).toFixed(1)}s`).join(', ')}`);
console.log(`${ctx.laid} brush sweeps, ${ctx.frame} frames, ${((Date.now() - t0) / 1000).toFixed(0)} s`);

if(COLOUR_TRACE) { const rgb = picture(false); imageQueue.enqueue(() => sharp(rgb, {raw:{width:OUT_W,height:OUT_H,channels:3}}).png().toFile(path.join(out,'colour-final.png'))); }
// --subgrid N: spread settled pigment over N x N sub-cells by the cold-press relief, each cell keeping its pigment. Default 0.
// Water stays at the sheet's grid. Written as painting-fine.jpg and averaged back as reflectance. Cold-press paper only.
// With the pens on a sheet N times finer (--inkres N) the painting is already N times the sheet: the sub-cell render is
// the painting itself, at the pen's N, with the pen composed over it at its own grid (ink-res.mjs composeFine).
const SUBGRID = Math.round(num('subgrid', 0)) >= 2 && INKRES ? INKRES.N : Math.round(num('subgrid', 0));
if (INKRES && SUBGRID >= 2 && SUBGRID !== Math.round(num('subgrid', 0))) console.log(`subgrid: ${SUBGRID}, the pen sheet's (--inkres ${INKRES.N}), not ${num('subgrid', 0)}: the painting is written at the pen's grid`);
if (SUBGRID >= 2 && !CP_MM) throw new Error('--subgrid: the sub-cell grain needs the cold-press relief in micrometres (--paper coldpress)');
const renderSub = async () => {
  if (SUBGRID < 2) return { coarse: view(), fine: null };
  // the sheet's settled pigment spread over the same paper evaluated N times finer (src/physics/subcell-grain.mjs): each
  // cell keeps its pigment, granulating paint gathers in the fine pits, staining paint only interpolates
  const N = SUBGRID, FW = W2 * N, FH = H2 * N, FN = FW * FH;
  const gain = SUBCELL_GAIN * num('subgridgain', 1);
  // a GPU sheet renders its finish from its own layers, on its own device (finish-engine.mjs); only the picture comes back
  const res = ctx.sheet._gpu
    ? ctx.sheet._gpu.finish(ctx.sheet, { N, gain, shade: SHADE, paperRGB, relief: { seed: PAPER_OPTS.seed, relief: PAPER_OPTS.relief ?? 'cold', mm: CP_MM }, wantCoarse: !INKRES, ink: INKRES ? INKRES.version() : null })
    : (() => {
      const sheetLayers = layersOf(ctx.sheet);
      const hF = paperRelief(FW, FH, CP_MM / N, { seed: PAPER_OPTS.seed, relief: PAPER_OPTS.relief ?? 'cold' }).height;
      const spread = subcellSpread(SHEET_PIGS, ctx.sheet.paper, N, { gain });
      const fbase = new Uint8Array(FN * 3);
      const p0 = paperRGB[0], p1 = paperRGB[1], p2 = paperRGB[2], s0 = 1 - SHADE;
      for (let i = 0; i < FN; i++) {
        const shade = s0 + SHADE * hF[i], o = i * 3;
        const r = p0 * shade, g = p1 * shade, b = p2 * shade;
        fbase[o] = Math.round(r > 255 ? 255 : r);
        fbase[o + 1] = Math.round(g > 255 ? 255 : g);
        fbase[o + 2] = Math.round(b > 255 ? 255 : b);
      }
      return renderSubgridLayers({ sheetLayers, spread, pigments: SHEET_PIGS, fbase, W2, H2, N, wantCoarse: !INKRES, zeroLayer: ctx.sheet._zeroLayer });
    })();
  console.log(`subgrid: settled pigment over ${N}x${N} sub-cells of the paper's relief at ${(CP_MM / N).toFixed(3)} mm, ${INKRES ? 'the painting with the pen over it' : 'painting-fine.jpg'} ${FW}x${FH}${ctx.sheet._gpu ? ' (GPU)' : ''}`);
  return res;
};
const FINAL = await renderSub();
// Keep pigment colour at the same resolution as luminance, including along fine edges.
const paintingJpeg = { quality: 92, chromaSubsampling: '4:4:4' };
if (!INKRES && (LOOK_RES > 1 || FINAL.fine)) {
  // An explicit render size wins. Only one encoder may write painting-fine.jpg.
  const { buf, FW, FH } = LOOK_RES > 1 ? renderFine() : {
    buf: FINAL.fine, FW: FINAL.fineW ?? W2 * SUBGRID, FH: FINAL.fineH ?? H2 * SUBGRID,
  };
  imageQueue.enqueue(() => sharp(buf, { raw: { width: FW, height: FH, channels: 3 } })
    .jpeg(paintingJpeg).toFile(path.join(out, 'painting-fine.jpg')));
}
// on the GPU the finish composes the pen over its fine picture itself (finish-engine.mjs inkRatio)
const FINAL_PIXELS = !INKRES ? FINAL.coarse : FINAL.fine ? (ctx.sheet._gpu ? FINAL.fine : INKRES.composeFine(FINAL.fine)) : picture();
assertDeviceHealthy(ctx.sheet); // a broken GPU device never writes a painting (src/physics/gpu/device-health.mjs)
const paintingPngP = imageQueue.enqueue(() => sharp(FINAL_PIXELS,{raw:{width:OUT_W,height:OUT_H,channels:3}}).png().toFile(path.join(out,'painting.png')));
imageQueue.enqueue(() => sharp(FINAL_PIXELS,{raw:{width:OUT_W,height:OUT_H,channels:3}}).jpeg(paintingJpeg).toFile(path.join(out,'painting.jpg')));
await finalizeNativeRecording(ctx, { markTape: MARKTAPE, finalPixels: FINAL_PIXELS, paintingPngP, out });
let exportedMarkTape = null;
if (MARKTAPE) {
  const { BRUSHES, BRUSHOPTS, PENS, PENOPTS } = await import('../../physics/brush.mjs');
  // The physics reads more than K and S (rho, omega, gamma, floc, wick), so the tape copies every own property of a pigment.
  const asTape = p => Object.fromEntries(Object.entries(p).map(([k, v]) => [k, ArrayBuffer.isView(v) ? Array.from(v) : v]));
  // Everything a player needs to make the same sheet: the paper recipe, the pans, the flow options and the base.
  const { writeMarkTape } = await import('../../physics/mark-tape-write.mjs');
  exportedMarkTape = {
    w: W2, h: H2, scale: 10, sheetWidthMm: PB?.mm ?? num('sheetmm', DEFAULT_SHEET_MM),
    version:2, methods:ctx.RUN_METHODS, paper:PAPER_OPTS, paperRGB, paperShade:SHADE, strokeCount:MARKTAPE.filter(m=>['s','P','g'].includes(m.k)).length,
    base: Array.from(base.subarray(0, 3)),
    opts: O,
    pigments: SHEET_PIGS.map(asTape), brushOpts: BRUSHOPTS, brushes: BRUSHES, penOpts: PENOPTS, pens: PENS, marks: MARKTAPE,
  };
  if (FULL_TAPE) {
    const file = await writeMarkTape(out, exportedMarkTape);
    const strokes = MARKTAPE.filter(m => m.k === 's'), lines = MARKTAPE.filter(m => m.k === 'P');
    const pts = strokes.reduce((a, m) => a + m.d.length, 0), lpts = lines.reduce((a, m) => a + m.d.length, 0);
    console.log(`marks: ${strokes.length} strokes over ${pts} points, ${lines.length} pen lines over ${lpts} points, ${MARKTAPE.length - strokes.length - lines.length} other, ${BRUSHES.length} brushes over ${BRUSHOPTS.length} shapes, ${PENS.length} pens over ${PENOPTS.length} nibs, ${(fs.statSync(file).size / 1048576).toFixed(2)} MB`);
  }
}
let inkJpgP = null;
{
  // Pen last: the ink is what the sheet gained while drawing. Pen first: the ink is what the drawing laid, and the washes
  // are what the sheet holds beyond it (the washes moved some of that ink, so this is the layer as laid, not as left).
  // Each layer is composed over the paper on the GPU from the thicknesses kept there (kept-thickness.mjs); only its picture
  // comes down. With --drawing none no pen ran at all, so there is no wash snapshot to subtract and the ink layer is empty.
  const inkSpec = PEN_FIRST ? (ctx.INK_THK ? { from: ctx.INK_THK } : { mask: 0 }) : ctx.WASH_THK ? { minus: ctx.WASH_THK } : { mask: 0 };
  const inkBuf = Buffer.from(gainPicture(ctx.sheet, { ...inkSpec, base, pigments: SHEET_PIGS }).buffer);
  inkJpgP = imageQueue.enqueue(() => sharp(inkBuf, { raw: { width: W2, height: H2, channels: 3 } }).jpeg({ quality: 92 }).toFile(path.join(out, 'ink.jpg')));
  // Proof export at the actual pen-sheet resolution; the legacy ink.jpg remains the coarse layer.
  // Unlike legacy opening-only ink.jpg, the coarse proof includes the closing pen
  // and the ink remaining after wash transport, excluding paint and graphite.
  const nativeInk = INKRES ? INKRES.nativeInk() : inkProof(ctx.sheet, { pigments: SHEET_PIGS, inkAt: PIGS.length });
  imageQueue.enqueue(() => sharp(nativeInk.pixels, { raw: { width: nativeInk.width, height: nativeInk.height, channels: 3 } }).png().toFile(path.join(out, 'ink-native.png')));
  fs.writeFileSync(path.join(out, 'ink-native.json'), JSON.stringify({ width: nativeInk.width, height: nativeInk.height, sheetWidthMm: PB?.mm ?? num('sheetmm', DEFAULT_SHEET_MM), kind: INKRES ? 'deposited ink on native pen sheet, before wash redistribution' : 'final deposited coarse ink, including wash redistribution', resized: false }) + '\n');
  if (PEN_FIRST) {
    const washBuf = Buffer.from(gainPicture(ctx.sheet, { minus: ctx.INK_THK, base, pigments: SHEET_PIGS }).buffer);
    imageQueue.enqueue(() => sharp(washBuf, { raw: { width: W2, height: H2, channels: 3 } }).jpeg({ quality: 92 }).toFile(path.join(out, 'wash.jpg')));
  }
}
// Final contribution stats need both the finished painting and the exported ink layer.
// (a look keeps the counts alone: what its strokes carry is read off a finished painting)
if (MARKTAPE && !ctx.RECORDING.reports) { JSONL.flush(); fs.writeFileSync(path.join(out, 'stroke-stats.json'), JSON.stringify(tapeCounts(exportedMarkTape), null, 2)); }
else if (MARKTAPE) {
  JSONL.flush();
  await Promise.all([paintingPngP, inkJpgP]);
  const strokeStats = await tapeStats(exportedMarkTape, out);
  const strokeGate = evaluateGate(strokeStats, { mode: opt('strokegate', 'warn'),
    config: opt('strokegateconfig', '') ? JSON.parse(fs.readFileSync(opt('strokegateconfig'), 'utf8')) : {} });
  fs.writeFileSync(path.join(out, 'stroke-stats.json'), JSON.stringify(strokeStats, null, 2));
  fs.writeFileSync(path.join(out, 'stroke-stats.svg'), panelSVG(strokeStats));
  fs.writeFileSync(path.join(out, 'stroke-gate.json'), JSON.stringify(strokeGate, null, 2));
  printGate(strokeGate);
  if (strokeGate.blocks) process.exitCode = 4;
}
// --timeline target|<code>: retime the frames so each phase takes the share the target build gives it (src/planner/config/film-timeline.mjs).
// Milestones come from work/references/manifest.json; a piece with none takes the median. Nothing here paints.
const TIMELINE = opt('timeline', '');
const RETIMED = OUTPUT_VIDEO && TIMELINE && TIMELINE !== '0' ? await (async () => {
  const man = JSON.parse(fs.readFileSync(path.join(root, 'work/references/manifest.json'), 'utf8'));
  const code = TIMELINE === 'target' ? codeForImage(man, opt('image', '')) : TIMELINE;
  // --pencilstage: the pen ends where the target's drawing is complete, measured on its stages up to the drawing stage
  const penEnd = PENCIL_STAGE && code && man.subjects?.[code] ? await (async () => {
    const drawAt = opt('drawstage', ""), live = man.subjects[code].stages.slice().sort((a, b) => a.percent - b.percent);
    const upto = live.filter(st => st.percent <= (live.find(st => drawAt.endsWith(st.file))?.percent ?? 25));
    const shares = [];
    for (const st of upto) { const m = await measureLine({ file: path.join(root, 'work/references', st.file), w, h, sharp, cut: 12, log: () => {}, min: 0 }); shares.push({ position: st.percent / 100, share: m.share }); }
    const e = penEndPosition(shares, num('pencilend', 0.9));
    console.log(`pencil stage: target line share ${shares.map(q => `${Math.round(100 * q.position)}% ${(100 * q.share).toFixed(2)}`).join(', ')}; the drawing is complete at ${(100 * e).toFixed(1)}%`);
    return e;
  })() : null;
  const r = await retimeRun({ sharp, dir: out, frames: FRAMES, manifest: man, code, join: path.join, penEnd });
  const pc = x => Math.round(100 * x);
  console.log(`timeline: ${r.target.code}${r.target.fallback ? ' (median of the targets)' : ''}; phases as filmed ${PHASES.map((p, k) => `${p} ${pc(phaseAt(r.runM, k, FRAMES.length - 1))}`).join(', ')}; re-timed ${PHASES.map(p => `${p} ${pc(phaseShares(r.target.milestones)[p])}`).join(', ')}`);
  return r;
})() : null;
// --phaselabels 1: each frame also carries its painter-order and timeline class (film-timeline.mjs labelFrames). Default 0.
const placed = FRAMES.map((f, i) => {
  const film = FRAMES.length > 1 ? i / (FRAMES.length - 1) : 1;
  return RETIMED ? { ...f, position: RETIMED.positions[i], filmPosition: film } : { ...f, position: film };
});
// --thkdump 1: the finished sheet's pigment thickness per pigment as raw floats (thickness.f32), to compare two runs cell by cell
if (opt('thkdump', '0') !== '0') { coherent(ctx.sheet); const th = thickness(ctx.sheet); fs.writeFileSync(path.join(out, 'thickness.f32'), Buffer.concat(th.map(a => Buffer.from(a.buffer, a.byteOffset, a.byteLength)))); }
if(PEN_STATE_GATE) fs.writeFileSync(path.join(out,'pen-state-audit.json'),JSON.stringify(PEN_STATE_AUDIT,null,2));
if(ctx.sheet._layerStoragePolicy)compactLowerLayers(ctx.sheet,ctx.sheet._layerStoragePolicy());
fs.writeFileSync(path.join(out, 'backend.json'), JSON.stringify({ ...PAINTER, ...GPU_INFO, layerStorage:{main:layerStorageStats(ctx.sheet,{includeNonzero:ctx.RECORDING.reports}),...(INKRES?{fine:layerStorageStats(INKRES.fine,{includeNonzero:ctx.RECORDING.reports})}:{})}, gpuStats: gpuStats(ctx.sheet), performanceOptions: { opticalThreads: ctx.opticalThreads, pressureSolver: PRESSURE_SOLVER } }, null, 1));
console.log(backendLine(GPU_INFO)); // the backend this painting was made on, again at the end (details in backend.json)
fs.writeFileSync(path.join(out, 'frames.json'), JSON.stringify({ ...PAINTER, width: OUT_W, height: OUT_H, presentation: { framePolicy: FRAME_POLICY.all ? 'all' : 'checkpoints', checkpoints: [10,25,50,75,100], video: Boolean(OUTPUT_VIDEO), frameFormat: ctx.FRAME_FORMAT === 'jpg' ? 'jpeg (quality 88)' : `${ctx.FRAME_FORMAT} (lossless)`, requestedTimeline: TIMELINE, retimed: Boolean(RETIMED) }, ...(RETIMED ? { timeline: { target: RETIMED.target.code, fallback: RETIMED.target.fallback, milestones: RETIMED.target.milestones } } : {}), frames: num('phaselabels', 0) > 0 ? labelFrames(placed, RETIMED?.target.milestones ?? null) : placed }, null, 1));
await Promise.all([drainFrames(), imageQueue.flush()]); if (ctx.FRAMER) ctx.FRAMER.close();
phaseMark('finish');
if (OUTPUT_VIDEO) {
  // re-timed, each frame is held for its share of the same running time, and the film is resampled to the frame rate
  const fps = num('fps', 12);
  let input = ['-framerate', String(fps), '-i', path.join(out, `f%04d.${ctx.FRAME_FORMAT}`)], vf = 'pad=ceil(iw/2)*2:ceil(ih/2)*2';
  if (RETIMED) {
    const list = path.join(out, 'timeline.txt');
    fs.writeFileSync(list, concatList(FRAMES.map(f => f.src), RETIMED.positions, FRAMES.length / fps));
    input = ['-f', 'concat', '-safe', '0', '-i', list];
    vf = `fps=${fps},${vf}`;
  }
  await new Promise((res, rej) => execFile('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', ...input, '-vf', vf, '-c:v', 'libx264', '-preset', 'veryfast',
    '-crf', '21', '-pix_fmt', 'yuv420p', path.join(out, 'painting.mp4')], e => (e ? rej(e) : res())));
}
phaseMark('film');
// Every finished painting gets a cheat-risk score (bench/guard/cheat-risk.mjs); a high score asks for review, not exclusion.
// The guard's report is written first so the score can read it. A look is no finished painting: it gets its row of stages, and
// no cheat-risk.json, without which nothing is promoted (bench/guard/promote-check.mjs).
if (TARGET_GUARD.mode !== 'off') writeGuardReport(TARGET_GUARD, out, { image: opt('image', '') });
if (!ctx.RECORDING.reports) {
  try { await stageStrip({ run: out, marks: exportedMarkTape }); } catch (e) { console.error(`stage strip: ${e.message}`); process.exitCode = 4; }
} else try {
  const risk = await cheatRisk({ run: out, sheetMm: num('sheetmm', DEFAULT_SHEET_MM), marks: exportedMarkTape });
  fs.writeFileSync(path.join(out, 'cheat-risk.json'), JSON.stringify(risk, null, 1));
  console.log(`cheat risk: ${risk.level} (${risk.risk})${risk.flags.length ? `, flags ${risk.flags.join(', ')}` : ''}${risk.review ? '; review the stage strip before showing this painting' : ''}`);
} catch (e) {
  fs.writeFileSync(path.join(out, 'cheat-risk.json'), JSON.stringify({ error: e.message, level: null, review: true }, null, 1));
  console.error(`cheat risk: could not score this painting: ${e.message}`);
  process.exitCode = 4;
}
console.log(`phases: ${WALL_PHASES.join(', ')}${ctx.RENDER_REUSED ? `; ${ctx.RENDER_REUSED} renders reused` : ''}`);
console.log(`${out}/painting.jpg${OUTPUT_VIDEO ? `\n${out}/painting.mp4` : '\nvideo disabled; actual stage images, frames and commands retained'}`);
// Typed options the run never read go to unused-options.txt and the run exits 3 after writing its outputs.
// --allowunused 1 turns the exit off. A recipe's defaults do not count.
{
  const given = [...new Set(argv0.filter(a => a.startsWith('--')).map(a => a.slice(2)))];
  const unused = given.filter(k => !OPTS_READ.has(k) && k !== 'allowunused');
  // typed settings that were read but could not act: a switch they need is off, nothing can make them act, or a number option was given a word
  const value = n => { const i = optIdx(n); return i >= 0 ? argv[i + 1] : undefined; };
  const ignored = [...ignoredSettings({ given, value }), ...badNumbers(NAN_GIVEN, TEXT_READ).map(b => ({ flag: b.flag, reason: `--${b.flag} takes a number, got "${b.value}"` }))];
  for (const [flag, word] of WORD_GIVEN) if (!WORD_OK.has(flag)) ignored.push({ flag, reason: `--${flag} takes 0 or 1, got "${word}"` });
  for (const r of ignored) { console.log(`IGNORED OPTION: ${r.reason}`); if (!unused.includes(r.flag)) unused.push(r.flag); }
  if (unused.length) {
    fs.writeFileSync(path.join(out, 'unused-options.txt'), unused.map(k => `--${k}`).join('\n') + '\n');
    console.log(`UNUSED OPTIONS (read by nothing in this run): ${unused.map(k => `--${k}`).join(' ')}`);
    // the job recipe always passes these two and only some paths read them: listed, but they do not fail a run
  const optional = new Set(['drawstage']);
    if (opt('allowunused', '0') === '0' && unused.some(k => !optional.has(k))) process.exitCode = 3;
  }
}

writeRunCard({ provenanceHistory:ctx.PROVENANCE_HISTORY, provenance:awareProvenance(TARGET_GUARD.exportState().looks.count), root, out, args: argv0, expandedArgs: argv, subject: VALUE_CONFIG?.subject ?? null, imageFile: opt('image', ''), planFile: opt('valueplan', '') || opt('plan', ''), drawingFile: opt('drawingfile', ''), drawingOrder: opt('drawing', 'first'), drawingMedium: opt('outlinemedium', 'graphite'), drawingContrastCapped: ctx.DRAWING_CONTRAST_CAPPED ?? null, mediumDecision: ctx.MEDIUM_DECISION ?? null, subjectMedium: opt('subjectmedium', 'pen') !== 'pen' ? { medium: opt('subjectmedium', 'pen'), override: ctx.SUBJECT_MEDIUM ? { asked: ctx.SUBJECT_MEDIUM.asked, drawn: 'graphite', dropped: ctx.SUBJECT_MEDIUM.dropped } : null } : null, code: CODE_STATE, segments: SEGMENTS_RECORD, linework: { source: ctx.LINE_SOURCE?.source ?? null, file: ctx.LINE_SOURCE?.file ?? null }, methods: ctx.RUN_METHODS, gpu: GPU_INFO, dimensions: { sourceWidth: srcMeta?.width ?? null, sourceHeight: srcMeta?.height ?? null, paintWidth: OUT_W, paintHeight: OUT_H, enlargement: srcMeta?.width ? +(OUT_W / srcMeta.width).toFixed(2) : null, ...(ctx.SOURCE_SCALE ? sourceScaleRecord(ctx.SOURCE_SCALE) : {}) }, palette: PALETTE.box ? { keys: PALETTE.box.keys, guard: PALETTE.box.guard ?? null } : null, phases: WALL_PHASES, caption: { subject: path.basename(opt('image', ''), path.extname(opt('image', ''))), role: null, codeSHA: (CODE_STATE?.commit ?? '').slice(0, 8) || null, looking: opt('notargetlooks', '0') === '1' ? 'strict' : 'looking', speed: opt('mode', 'full'), sourcePx: srcMeta?.width ? `${srcMeta.width}x${srcMeta.height}` : null, renderWidth: OUT_W, sheetMm: num('sheetmm', DEFAULT_SHEET_MM), date: new Date().toISOString() }, seconds: process.uptime(), exitCode: process.exitCode ?? 0 });
if (SPEED_PROFILE) SPEED_PROFILE.write(out, { phases: WALL_PHASES, painting: spent, cpu: PROF, swatches: { ...ctx.SWATCH_PROFILE, waitedSeconds: +((ctx.SWATCHES_AHEAD?.waited ?? 0) / 1000).toFixed(2) } });
if (CPU_PROFILE) await CPU_PROFILE.stop(path.join(out, 'main.cpuprofile'));

JSONL.flush();
writeCensus(out, { main: ctx.sheet, fine: INKRES?.fine });
}
