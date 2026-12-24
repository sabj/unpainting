import { installDrawingExecution } from './drawing-execution.mjs';
import { createBrushReceiptJournal } from '../brush-receipt-spool.mjs';
import { deliveryRecord, measuredUndercoat } from '../../planner/config/execution-delivery.mjs';
import { prepareStudyLoads } from '../study-intake.mjs';
import {washInstrument,washInstrumentsByGroup} from '../calibration.mjs';
import {paperUnder} from '../runtime.mjs';
import {studyReserve} from '../study-intake.mjs';
import {matchesReserve} from '../../planner/config/study-reserve.mjs';
import {planSwatchJobs,swatchJobKey,validateDryMark} from '../calibration.mjs';
import {createOpticalFramer} from '../../physics/gpu/optical-framer.mjs';
import {createCalibrationPool, GPU_SCRAP, longestFirst} from '../calibration.mjs';
import {createSwatchCalibration} from '../calibration.mjs';
import {mmSpacingDefault} from '../../planner/config/look-scale.mjs';
// Brush and pen strokes, the value plan, the sheet of paper, looks, marks and scrap calibration.
// Stage 3 of 7 of src/painter/paint-plate.mjs. The stages run in order and share one object, ctx: see the entry file.
import {createNativeOperationRecorder} from './native-operation-recorder.mjs';
import {MessageChannel} from 'node:worker_threads';
import {compactLowerLayers} from '../../physics/layer-storage.mjs';
import {certifyZeroPaper} from '../../physics/paper-certificate.mjs';
import {check} from '../../physics/checks.mjs';
import {layIntoWetBed} from '../wet-steps.mjs';
import {waitBesideDamp} from '../wet-steps.mjs';
import {prepareWetBed, chargeBedPoints, hasWetBedInterior} from '../wet-steps.mjs';
import {isTinyTouch, tinyTouchRecord} from '../../planner/config/tiny-touch.mjs';
import {drawFineMaterial, drawOnFineSheet, fineGestures} from '../../planner/config/fine-material.mjs';
import {drawMaterial, sourceDrawingCaps} from '../../planner/drawing/material-profiles.mjs';
import {estimatePaper, targetValueMap} from '../../planner/config/value-shared.mjs';
import {planStudyWashes} from '../../planner/coarse/study-washes.mjs';
import {studyShapesDoc} from '../../planner/coarse/study-shapes-out.mjs';
import {planScriptWashes} from '../../planner/script/script-washes.mjs';
import {monoPaints} from '../../planner/config/mono-mix.mjs';
import {splitPlanEdit,planEditStep} from '../script-exec.mjs';
import {admissionSheet} from '../../physics/gpu/admission.mjs';
import {readPlanFile,writePlanFile,planHash} from '../../planner/config/plan-file.mjs';
import {shrinkPlan} from '../../planner/config/plan-shrink.mjs';
import {studyThingMasks} from '../study-intake.mjs';
import {washStrokeHold} from '../../planner/washes/wash-strokes.mjs';
import {roleBrushMm,washKitMm} from '../../planner/washes/brush-footprint.mjs';
import {writeValuePreview} from '../previews.mjs';
import {writePlanValueCheck} from '../previews.mjs';
import {DEFAULT_SHEET_MM} from '../../physics/sheet-size.mjs';
import {recordGraphiteBatch} from '../runtime.mjs';
import {chargeFactor} from '../../planner/config/scrap-swatch.mjs';
import {createInstrumentCal, chargedFromOwnSwatch} from '../../planner/config/instrument-cal.mjs';
import {representativeMarks, representativeMarksByGroup, markRadiusGroup, markKey, isMarkPassage} from '../../planner/washes/mark-swatch.mjs';
import {isDampPassage, underOf, dampCharge} from '../../planner/config/damp-swatch.mjs';
import {nativeDryOptions} from '../runtime.mjs';
import {measurePaperBatch, measureBrush} from '../../planner/washes/wetdry.mjs';
import {productionWaterLoad} from '../calibration.mjs';
import {cachedStep, cachedStepSync, codeHash} from '../../planner/config/run-cache.mjs';
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import sharp from 'sharp';
import {makePaper} from '../../physics/paper.mjs';
import {makePaperGpu} from '../../physics/gpu/paper-gpu.mjs';
import {paperRelief} from '../../physics/paper-relief.mjs';
import {subcellSpread, SUBCELL_GAIN} from '../../physics/subcell-grain.mjs';
import {createSheet, step, dry as physicalDry, layersOf, thickness, thicknessTotals, DEFAULTS} from '../../physics/sheet.mjs';
import {rectCells} from '../../physics/gpu/paper-cells.mjs';
import {attachGpu} from '../../physics/gpu/link.mjs';
import {backendLine} from '../../physics/gpu/backend-record.mjs';
import {renderLayers, renderCells} from '../../physics/km.mjs';
import {renderSheet} from '../../physics/render-cache.mjs';
import {dip as dipBrush, thirsty} from '../../physics/brush.mjs';
import {pencilDraw as physicalPencilDraw} from '../../planner/drawing/pencil-line.mjs';
import {execution} from '../../palette/composite.mjs';
import {planDensityOver} from '../../palette/plan-optics.mjs';
import {gaussian} from '../../planner/config/density.mjs';
// Optional stages, one module each, off unless their flag is given.
import {sampledInkAbsorbance, matchInkLoad, sampleGestures, INK_STRENGTH_QUANTILE} from '../../planner/drawing/ink-match.mjs';
import {makeInkRes} from '../../planner/drawing/ink-res.mjs';
import {loadPhysical} from '../../planner/config/brushes.mjs';
import {fillSheetBase, WHITE_PAPER_RGB} from '../../planner/washes/sheet-tone.mjs';
import {sealAtBirth} from '../../../bench/guard/seal-maps.mjs';
import {createWetTrace} from './wet-trace.mjs';
import {wetOnDryGate, passageReach, pathsReach} from '../wet-steps.mjs';
import {kappaOf,REF_MM} from '../../physics/tuft-section.mjs';

export function installNativeRecording(ctx, { opticalUnder = () => null, gpuPost = () => null, recorderOptions = {}, recordLink = ctx.sheet._gpu ?? null } = {}) {
 const { opt, out, OUT_W, OUT_H, CODE_HASH, GPU_INFO, INKRES, picture } = ctx;
 if(opt('marks','0')==='0')return;
 ctx.NATIVE_UNOBSERVED_ROUTES=[];
 // On a GPU sheet each operation's picture is composed there as picture() is, compared there with the last one, and only
 // the box that changed goes to the recorder (GpuLink.recordSnap): the painter does not wait for it.
 const ownsGpu=ctx.sheet._gpu===recordLink,recordChannel=recordLink?new MessageChannel():null;let recordSeq=0;
 if(recordLink)recordLink.recordPort(recordChannel.port1);
 ctx.NATIVE_RECORDER=createNativeOperationRecorder({directory:path.join(out,'native-operations'),width:OUT_W,height:OUT_H,provenance:{code:CODE_HASH,backend:GPU_INFO,recording:ctx.RECORDING.level},resumeFrom:opt('resumestate','')?path.join(opt('resumestate',''),'native-operations'):null,gpuPort:recordChannel?.port2??null,...recorderOptions});
 const recordPicture=event=>{
  if(!recordLink||(ownsGpu&&ctx.sheet._gpu!==recordLink)){ctx.NATIVE_RECORDER.capture(picture(),event);return;}
  recordLink.initOptical(ctx.sheet,null);const id=++recordSeq;
  recordLink.recordSnap(ctx.sheet,id,opticalUnder(),gpuPost());ctx.NATIVE_RECORDER.captureGpu(id,event);
 };
 ctx.NATIVE_MARK_COUNTS={brush:0,ink:0,graphite:0};
 ctx.NATIVE_VECTOR_COUNTS={ink:0,graphite:0};
 const recordingFailed=error=>{ctx.NATIVE_RECORDING_FAILURE=error.message;console.error('NATIVE RECORDING FAILED: '+error.message+'; capture stopped, painting continues to retain its final image, and this run will fail.');};
 // the recorder copies the frame into its own slot before capture returns, so the pen sheet's kept composition is handed
 // over as it is (composeKept), not a copy of it. Every operation is counted; under --recording full each is also
 // photographed, otherwise only the first (and the film's frames under medium, NATIVE_FILM_CAPTURE). Each event names
 // the marks laid so far, so a sparse record still accounts for every mark.
 ctx.NATIVE_CAPTURE=(operation,details={})=>{if(ctx.NATIVE_RECORDING_FAILURE)return;try{if(Object.hasOwn(ctx.NATIVE_MARK_COUNTS,operation))ctx.NATIVE_MARK_COUNTS[operation]++;const vector=operation.replace(/^vector-/,'');if(operation.startsWith('vector-')&&Object.hasOwn(ctx.NATIVE_VECTOR_COUNTS,vector))ctx.NATIVE_VECTOR_COUNTS[vector]++;if(!ctx.RECORDING.everyOperation&&operation!=='initial')return;recordPicture({operation,stage:ctx.STAGE??{stage:'paper'},marks:{...ctx.NATIVE_MARK_COUNTS},vectors:{...ctx.NATIVE_VECTOR_COUNTS},...details});}catch(error){recordingFailed(error);}};
 // a film frame already rendered (rgb), or rendered here when the film's frame worker drew it
 ctx.NATIVE_FILM_CAPTURE=(rgb,event)=>{if(ctx.NATIVE_RECORDING_FAILURE||!ctx.RECORDING.onFilm)return;try{ctx.NATIVE_RECORDER.capture(rgb??picture(),event??{operation:'film',stage:ctx.STAGE??{stage:'paper'},marks:{...ctx.NATIVE_MARK_COUNTS},vectors:{...ctx.NATIVE_VECTOR_COUNTS}});}catch(error){recordingFailed(error);}};
 if(INKRES)for(const name of ['wet','carry','settle']){const original=INKRES[name];INKRES[name]=(...args)=>{const value=original(...args);ctx.NATIVE_CAPTURE('ink-'+name);return value;};}
 if(!opt('resumestate',''))ctx.NATIVE_CAPTURE('initial');
}

export async function sheetAndBrushes(ctx) {
const { WASH_FLAT_SPLAY, ENTRY_FILE, JSONL, opt, num, optTrack, NATIVE_PAINT_MODE,
  SPEED_CONTACT, SPEED_VALUE_CACHE, SPEED_UNIFORM_PAPER, measurePaper, setLookBox, VALUE_CONTACT_WORK,
  SPEED_PROFILE, SPEED_COVERAGE, root, out, RUN_CACHE, STEP_CACHE, VALUE_CONFIG, VALUE_COUNTS,
  WASH_SESSION, phaseMark, w, h, n, FINAL_W, createBrush, physicalStroke: untracedStroke, candidateContact, TONE_MODE,
  SHEET_TONE, CALIBRATED_PLAN, PAPER_RULE, paperRGB, lum, WASH_SPLAT_SETTINGS, CODE_HASH, PIGS,
  setClip, COLOUR_TRACE, OUTLINE, STAGE_PLAN, REQUESTED_DRAW_MEDIUM, INK_WIDTH_FLOOR_MM, INK_DAMP,
  STYLE_INK_DEFAULT, INK_PROFILE, GRAPHITE_PROFILE, INK, GRAPHITE, SHEET_PIGS, GRAPHITE_AT, AUX_GPU } = ctx;
Object.assign(ctx, { colourMass });
installDrawingExecution(ctx,{geometry:()=>({w:W2,h:H2,mm:(PB?.mm??num('sheetmm',DEFAULT_SHEET_MM))/W2}),out});
// WET_TRACE=<file.jsonl>: a read-only record of the sheet's water under each stroke at landing and around each dry (wet-trace.mjs)
const physicalStroke=(b,t,p,o)=>{const result=ctx.WET_TRACE&&t===ctx.sheet?ctx.WET_TRACE.stroke(b,t,p,o,untracedStroke):untracedStroke(b,t,p,o);if(t===ctx.sheet)ctx.NATIVE_CAPTURE?.('brush');return result;};
const tracedDry=(...args)=>ctx.WET_TRACE&&args[0]===ctx.sheet?ctx.WET_TRACE.dry(args,physicalDry):physicalDry(...args);
const dry=(...args)=>{ctx.VALUE_OWN_CONTACT.clear();ctx.VALUE_PIGMENT_CONTACT.clear();args[3]=nativeDryOptions(NATIVE_PAINT_MODE.mode,args[3]);const result=tracedDry(...args);if(args[0]._layerStoragePolicy)compactLowerLayers(args[0],args[0]._layerStoragePolicy());if(args[0]===ctx.sheet){ctx.NATIVE_CAPTURE?.('dry');if(ctx.PASSAGE_GEOMETRY?.length){for(const r of ctx.PASSAGE_GEOMETRY)if(r.brushDone)r.capture('next natural dry');ctx.PASSAGE_GEOMETRY=ctx.PASSAGE_GEOMETRY.filter(r=>!r.brushDone);}}return result;};
const dipLoad=(b,load)=>{const padded=(INK||GRAPHITE)&&load.conc.length<SHEET_PIGS.length?{...load,conc:[...load.conc,...new Array(SHEET_PIGS.length-load.conc.length).fill(0)]}:load;return padded;};
const dip=(b,o)=>{ctx.WET_TRACE?.dipped(b,o.conc.some(v=>v>0));return dipBrush(b,dipLoad(b,o));};
// Opt-in actual numeric production loads only: calibration and pen loads stay unchanged.
const PRODUCTION_WATER=num('productionwater',1);productionWaterLoad({water:1,conc:[0]},PRODUCTION_WATER);
if(PRODUCTION_WATER!==1)fs.writeFileSync(path.join(out,'production-water-before.json'),JSON.stringify({factor:PRODUCTION_WATER,scope:'actual numeric paint/prewet dips after unchanged scrap calibration; ink unchanged',pigment:'same prepared mass through inverse concentration, not a delivery guarantee',admission:'existing native material checks; no automatic baseline-water fallback'},null,2));
const productionDip=(b,o)=>{const requested=o,prepared=productionWaterLoad(o,PRODUCTION_WATER,{authored:false}),result=dip(b,prepared);if(PRODUCTION_WATER!==1){const actual=measureBrush(b),baselineWaterMass=actual.waterMass/PRODUCTION_WATER,intendedPigmentMass=actual.pigmentMass.map((_,j)=>(requested.conc[j]??0)*baselineWaterMass);JSONL.append(path.join(out,'production-water-loads.jsonl'),JSON.stringify({kind:requested.conc.some(v=>v>0)?'actual production paint load':'actual production clean prewet',factor:PRODUCTION_WATER,requested,prepared,actual,baselineWaterMassAtSameBrush:baselineWaterMass,intendedPigmentMass,deliveredPigmentMass:null,meaning:'prepared brush mass only; actual deposition is measured separately; no rewet fallback'})+'\n');}return result;};

// a clean brush made like the painting brush takes its settings, not the GPU stroke it may still have pending (b._pend)
const brushSettings=b=>{const {_pend,...settings}=b;return settings;};
// --touchleastmm2 a: the least area a stroke must touch to be given a wet bed, mm2 (src/planner/config/tiny-touch.mjs). Default 1.2.
const TOUCH_LEAST_MM2=num('touchleastmm2',1.2);
const stroke=(b,target,points,options)=>{
 if(target===ctx.sheet&&LOOK_BOX&&!LOOK_BOX.near(points))return {outsideLook:true};
 if(ctx.VALUE_ACTIVE&&target===ctx.sheet){
  // a wash plan's stroke says whether it is a round's (paint.mjs vectorPaths): a round turns with its path, a lane is swept
  if(ctx.VALUE_ACTIVE.shaped)options={...options,upright:ctx.VALUE_ACTIVE.script&&options?.upright===true?true:ctx.VALUE_ACTIVE.brush?.contact==='point'?false:washStrokeHold(points[0]?.round===true)};
  const fastMode=NATIVE_PAINT_MODE.mode==='fast',fastPaperOpts=fastMode?{uniform:SPEED_UNIFORM_PAPER,stats:'gate'}:{uniform:SPEED_UNIFORM_PAPER};
  const gpuResidentSection=Boolean(target._gpu?.resident&&b.model==='section');
  // The record of a stroke keeps the paper under it and round it as read on the GPU just before it is laid (primary,
  // neighbors), fetched later with the rest. Where it does, no other reading is waited for only to be written down: a
  // wait lets the GPU run dry, twice for every stroke laid into wet paper.
  const canDeferReceipt=Boolean(ctx.WASH_RECEIPT&&gpuResidentSection&&ctx.BRUSH_RECEIPTS);
  // An undipped brush may have lost its last pigment or picked some up. The actual
  // continuation state decides the footprint and prewetting before the next stroke.
  const pending=b._pend;
  if(pending?.hairs&&gpuResidentSection&&(canDeferReceipt||pending.receiptIndex!==undefined))pending.link.settleBrush(b);
  const contactStarted=performance.now(),contact=candidateContact(b,target,points,{...options,clip:null,neighborRadius:3,includeTouched:false,workspace:SPEED_CONTACT?VALUE_CONTACT_WORK:null});
  SPEED_PROFILE?.add('painting:contact-prediction',performance.now()-contactStarted);
  // a wet-into-wet bed is read and prepared under the brush for every value-plan passage laid wet on wet, whether or not
  // the plan names its passage material (one bed rule: src/painter/wet-steps.mjs)
  const ownBed=Boolean(ctx.VALUE_ACTIVE.passageMaterial)||ctx.VALUE_ACTIVE.move==='wet on wet';
  const load=measureBrush(b,{settle:false});
  const cells=contact.cells.filter(i=>!target.resist?.[i]&&(!ownBed||((!target.clip||target.clip[i])&&contact.primaryMask[i]))),neighbors=contact.neighborIndices,paint=load.pigmentMass.some(v=>v>0);
  let _observationCells=null;
  const getObservationCells=()=>{if(!_observationCells)_observationCells=ownBed?cells:[...cells,...neighbors];return _observationCells;};
  const observe=()=>measurePaper(target,getObservationCells(),fastPaperOpts);
  const freshCells=paint&&ownBed?cells.filter(i=>!ctx.VALUE_PIGMENT_CONTACT.has(i)):cells;
  const intoOwnWash=paint&&ctx.VALUE_ACTIVE.markEdge?.edge!=='soft'&&freshCells.length<cells.length*.3;
  const wetMove=['wet on wet','dry on wet'].includes(ctx.VALUE_ACTIVE.move);
  // 'beside damp' (src/painter/wet-steps.mjs): laid against a neighbour still damp; no dry gate, no wet bed of its
  // own; at the passage's first stroke it waits until the neighbour has lost its shine
  const beside=paint&&ctx.VALUE_ACTIVE.move==='beside damp';let besideWaits=0,besideElapsed=0;
  if(beside&&ctx.VALUE_PASSAGE&&!ctx.VALUE_PASSAGE.besideDone){ctx.VALUE_PASSAGE.besideDone=true;const nb=neighbors.filter(i=>!ctx.VALUE_OWN_CONTACT.has(i));if(nb.length)({waits:besideWaits,elapsed:besideElapsed}=waitBesideDamp({observe:()=>measurePaper(target,nb,{uniform:false}),step:o=>step(target,o),O}));JSONL.append(path.join(out,'value-commands.jsonl'),JSON.stringify({kind:'beside-damp',intent:ctx.VALUE_ACTIVE.id,neighbourCells:nb.length,waits:besideWaits,elapsed:besideElapsed})+'\n');}
  let paper=null,own=false;
  if(paint&&!wetMove&&!beside){
    // A separate mark checks its fresh hard edge against the live sheet; a wash checks its whole reach once, at its start:
    // what is wet there afterwards is the wash's own water, crept past its last lane, and no reason to stop and dry it.
    const VP=ctx.VALUE_PASSAGE,once=Boolean(VP?.once);
    // Its reach is where its own strokes go. The sheet's clip is no measure of it: Auto's washes run unclipped, so the clip
    // is the whole sheet, and wet paint anywhere on it had the sheet dried, 276 times for Manet where 40 washes met any.
    if(once&&VP.reach===undefined)VP.reach=(VP.paths?pathsReach(VP.paths,target.w,target.h):null)??passageReach(target.clip,target.w,target.h);
    const gate=wetOnDryGate({cells,neighbors,own:{has:i=>ctx.VALUE_OWN_CONTACT.has(i)},mode:once?'fast':NATIVE_PAINT_MODE.mode,texture:ctx.VALUE_ACTIVE.texture,observeCells:getObservationCells(),passage:once&&VP.reach?{start:!VP.checked,reach:VP.reach}:null,
      measure:(c,kind)=>measurePaper(target,c,fastMode?(kind==='gate'?{uniform:SPEED_UNIFORM_PAPER,stats:'gate'}:fastPaperOpts):{uniform:false,stats:'gate'}),dry:()=>dry(target,30000,O,{levelMax:140,dt:2})});
    paper=gate.paper;own=gate.own;if(once&&VP.reach)VP.checked=true;
    if(gate.dried) JSONL.append(path.join(out,'value-commands.jsonl'),JSON.stringify({kind:'hard-edge-wait',intent:ctx.VALUE_ACTIVE.id,sitting:ctx.VALUE_ACTIVE.sitting??null,paper})+'\n');
    if(gate.dried)check('value-plan dry-paper contact gate failed',paper.dry,{id:ctx.VALUE_ACTIVE.id,band:ctx.VALUE_ACTIVE.valueBand,waterMax:paper.waterMax,saturationMax:paper.saturationMax});
    if(!fastMode&&!canDeferReceipt&&!paper&&!VP?.checked)paper=observe();
  }else if(paint&&!canDeferReceipt&&(!fastMode||(!intoOwnWash&&!(ownBed&&ctx.VALUE_ACTIVE.move==='wet on wet')))){
    paper=observe();
  }
  // a wet bed is judged by its typical cell (median standing water), so it is read cell by cell, never as uniform paper
  const observeBed=()=>measurePaper(target,getObservationCells(),{uniform:false});
  // a stroke whose footprint holds no paintable cell (off the sheet, or wholly on kept paper) has no bed to prepare: it is
  // logged and laid as it is (it can put nothing down), never a stop
  if(paint&&ownBed&&ctx.VALUE_ACTIVE.move==='wet on wet'&&!cells.length){JSONL.append(path.join(out,'value-commands.jsonl'),JSON.stringify({kind:'empty-footprint',intent:ctx.VALUE_ACTIVE.id,note:'no paintable cell under the stroke: no wet bed prepared'})+'\n');ctx.EMPTY_FOOTPRINTS=(ctx.EMPTY_FOOTPRINTS??0)+1;if(ctx.EMPTY_FOOTPRINTS<=5)console.log(`passage ${ctx.VALUE_ACTIVE.id}: a stroke with no paintable cell under it; no wet bed prepared (logged in value-commands.jsonl)`);}
  // a touch under --touchleastmm2 (src/planner/config/tiny-touch.mjs: a stroke so short its brush only lands on its tip) is
  // laid as a plain touch on the paper as it stands: no bed is prepared for it and none waited on (a bed cannot be made
  // on a few cells: the clean brush wets the same tip). Every one is said in the log and kept in tiny-touches.json.
  const SHEET_CELL_MM=num('sheetmm',DEFAULT_SHEET_MM)/target.w;
  const pointContact=cells.length>0&&!hasWetBedInterior(cells,target.w);
  let adaptedTouch=false,preparedBed=false;
  const tinyTouch=paint&&!intoOwnWash&&ownBed&&ctx.VALUE_ACTIVE.move==='wet on wet'&&(pointContact||isTinyTouch(cells.length,SHEET_CELL_MM,TOUCH_LEAST_MM2));
  const strokeAreaMm2=cells.length*SHEET_CELL_MM*SHEET_CELL_MM;
  const isGlossy=Boolean(ctx.VALUE_ACTIVE?.glossy)&&strokeAreaMm2>=120&&(b.radius*SHEET_CELL_MM)>=3.5;
  const chargeIntoWetHost=paint&&ctx.VALUE_ACTIVE.kind==='charge'&&Boolean(ctx.VALUE_ACTIVE.dampParent)&&cells.length>0;
  const hostAlreadyWet=chargeIntoWetHost&&(()=>{const p=observeBed();return p.moistShare>=0.72&&p.waterP50>=0.08;})();
  if(tinyTouch){const t={...tinyTouchRecord({intent:ctx.VALUE_ACTIVE,cells:cells.length,cellMm:SHEET_CELL_MM,points,leastMm2:TOUCH_LEAST_MM2}),reason:pointContact?'contact has no wet-bed interior':'contact smaller than the brush tip'};(ctx.TINY_TOUCHES??=[]).push(t);console.log(`BRUSH TOUCH: ${ctx.VALUE_ACTIVE.id}: ${cells.length} cells, ${t.reason}; pigment laid on existing paper`);JSONL.append(path.join(out,'value-commands.jsonl'),JSON.stringify({kind:'tiny-touch',...t})+'\n');fs.writeFileSync(path.join(out,'tiny-touches.json'),JSON.stringify({kind:'point contacts laid with a wet brush on existing paper',touches:ctx.TINY_TOUCHES},null,1));}
  else if(paint&&!intoOwnWash&&ownBed&&ctx.VALUE_ACTIVE.move==='wet on wet'&&cells.length>0){
    if(!hostAlreadyWet){
      const prepOpts={upright:options.upright,lift:false,spacing:options.spacing};
      const bedPoints=ctx.VALUE_ACTIVE.markEdge?.edge==='soft'?chargeBedPoints(points):points;
      const preparation=(()=>{try{return prepareWetBed({settings:brushSettings(b),bristles:b.hairs.length,seed:911+ctx.VALUE_COMMAND,pigments:SHEET_PIGS.length,target,points:bedPoints,prepOpts,observe:observeBed,gate:()=>measurePaper(target,getObservationCells(),{stats:'gate'}),advance:()=>ctx.clock('flow',()=>step(target,{...O,dt:2})),createBrush,dip,thirsty,stroke,glossy:isGlossy});}catch(e){e.message=`passage ${ctx.VALUE_ACTIVE.id} (value band ${ctx.VALUE_ACTIVE.valueBand}, ${(freshCells.length?freshCells:cells).length} cells in its footprint): ${e.message}`;throw e;}})();paper=preparation.paper;
      JSONL.append(path.join(out,'passage-material-preparation.jsonl'),JSON.stringify({intent:ctx.VALUE_ACTIVE.id,admission:'actual allowed paint footprint; adjacent paper inspected separately',neighbors:fastMode||canDeferReceipt?null:measurePaper(target,neighbors),...preparation})+'\n');
      if(preparation.adaptation){adaptedTouch=true;console.log(`MATERIAL ADAPTATION: ${ctx.VALUE_ACTIVE.id}: ${preparation.adaptation} (${cells.length} cells, ${paper?`moist ${(paper.moistShare*100).toFixed(1)}%`:'laid as the paper is'})`);}
      else preparedBed=true;
    }
  }
  // A wet stroke into a fresh wash waits for the shine to go off, then is laid; uneven paper is counted, not a stop (src/painter/wet-steps.mjs).
  let wetWaits=0;
  // Preparation has already measured the requested bed's material window.
  // Waiting again can carry a glossy bed past that accepted wet state.
  if(paint&&!intoOwnWash&&!tinyTouch&&!adaptedTouch&&!preparedBed&&cells.length&&['wet on wet','dry on wet'].includes(ctx.VALUE_ACTIVE.move)){const observeWet=()=>measurePaper(target,getObservationCells(),{uniform:false});const rewet=()=>{const prepOpts={upright:options.upright,lift:false,spacing:options.spacing};const bedPoints=ctx.VALUE_ACTIVE.markEdge?.edge==='soft'?chargeBedPoints(points):points;const preparation=prepareWetBed({settings:brushSettings(b),bristles:b.hairs.length,seed:7919+ctx.VALUE_COMMAND,pigments:SHEET_PIGS.length,target,points:bedPoints,prepOpts,observe:observeBed,gate:()=>measurePaper(target,getObservationCells(),{stats:'gate'}),advance:()=>ctx.clock('flow',()=>step(target,{...O,dt:2})),createBrush,dip,thirsty,stroke,glossy:isGlossy});ctx.REWETS=(ctx.REWETS??0)+1;console.log(`WET BED RE-WET: ${ctx.VALUE_ACTIVE.id}: its bed went patchy before the stroke (${cells.length} cells); wetted again with clean water (${ctx.REWETS} so far)`);JSONL.append(path.join(out,'value-commands.jsonl'),JSON.stringify({kind:'rewet',intent:ctx.VALUE_ACTIVE.id,cells:cells.length,preparation})+'\n');return observeWet();};({paper,wetWaits}=layIntoWetBed({paper:observeWet(),observe:observeWet,step:o=>step(target,o),O,info:{id:ctx.VALUE_ACTIVE.id,band:ctx.VALUE_ACTIVE.valueBand,cells:cells.length},glossy:isGlossy,rewet}));}
  // Sample before physicalStroke. Only the log waits for the checkpoint.
  const paperRefs=canDeferReceipt&&target===ctx.sheet?[]:null;
  const [primary,neighborPaper]=NATIVE_PAINT_MODE.mode==='fast'?[null,null]:measurePaperBatch(target,[{cells},{cells:neighbors}],{uniform:SPEED_UNIFORM_PAPER},paperRefs);
  const id='value-contact-'+(++ctx.VALUE_COMMAND),record={id,commandId:ctx.VALUE_COMMAND,intent:ctx.VALUE_ACTIVE.id,phase:ctx.VALUE_ACTIVE.phase,valueBand:ctx.VALUE_ACTIVE.valueBand,regions:ctx.VALUE_ACTIVE.regions,crossesRegions:ctx.VALUE_ACTIVE.crossesRegions,kind:paint?'pigment':'clean-water',sitting:ctx.VALUE_ACTIVE.sitting??null,edge:ctx.VALUE_ACTIVE.markEdge?.edge??null,dampParent:ctx.VALUE_ACTIVE.dampParent??null,glazeRound:ctx.VALUE_ACTIVE.glazeRound??null,ownWetEdge:own,paper,wetWaits,primary,neighbors:neighborPaper,brushBefore:load,geometry:points,options};
  if(!Number.isFinite(load.waterMass)||load.pigmentMass.some(v=>!Number.isFinite(v)))throw Error('value-plan nonfinite brush');
  const previousCommand=target._commandId; target._commandId=ctx.VALUE_COMMAND;
  const wetCells=target._gpu&&b.model==='section'?(target.clip?contact.cells.filter(i=>contact.primaryMask[i]&&target.clip[i]):contact.cells.filter(i=>contact.primaryMask[i])):null;
  const strokeOpts=wetCells||canDeferReceipt?{...options,...(wetCells?{_wetCells:wetCells}:{}),...(canDeferReceipt?{_recordReceipt:true}:{})}:options;
  let result; try { result=physicalStroke(b,target,points,strokeOpts); } finally { target._commandId=previousCommand; }
  {const count=VALUE_COUNTS[ctx.VALUE_ACTIVE.valueBand-1];count.strokes++;count.contacts+=cells.length;}
  // Clean-water preparation belongs to this passage too. Otherwise the first
  // pigment stroke dries away the very wet bed prepared for merging its lanes.
  for(const i of contact.cells){ctx.VALUE_OWN_CONTACT.add(i);if(paint)ctx.VALUE_PIGMENT_CONTACT.add(i);}
  const afterIndex=canDeferReceipt&&b._pend?.hairs&&b._pend.link===target._gpu&&b._pend.receiptIndex!==undefined&&b._pend.receiptGen===target._gpu.receiptGen?b._pend.receiptIndex:null;
  const mm=target.paper.mmPerCell>0?target.paper.mmPerCell:REF_MM,brushToSheet=b.model==='section'?kappaOf(b,mm)/(mm*mm):1;
  if(afterIndex!=null){
    if(ctx.WASH_RECEIPT){
      if(paint)ctx.WASH_RECEIPT.pigmentStrokes++;else ctx.WASH_RECEIPT.waterStrokes++;
      (ctx.WASH_RECEIPT._pendingDeltas??=[]).push({paint,brushToSheet,beforePigment:load.pigmentMass,afterIndex});
    }
    ctx.BRUSH_RECEIPTS.recordStroke({record,afterIndex,paperRefs});return result;
  }
  const brushAfter=ctx.WASH_RECEIPT?measureBrush(b):b._pend?.hairs?null:measureBrush(b,{settle:false});
  if(paint&&ctx.WASH_RECEIPT&&brushAfter){ctx.WASH_RECEIPT.pigmentStrokes++;for(let j=0;j<PIGS.length;j++)ctx.WASH_RECEIPT.brushReleasedPigment[j]+=(load.pigmentMass[j]-brushAfter.pigmentMass[j])*brushToSheet;}
  if(!paint&&ctx.WASH_RECEIPT&&brushAfter){ctx.WASH_RECEIPT.waterStrokes++;for(let j=0;j<PIGS.length;j++)ctx.WASH_RECEIPT.waterBrushPigmentChange[j]+=(load.pigmentMass[j]-brushAfter.pigmentMass[j])*brushToSheet;}
  if(paperRefs?.length){
    ctx.BRUSH_RECEIPTS.recordStroke({record,afterIndex:null,brushAfter,paperRefs});return result;
  }
  JSONL.append(path.join(out,'value-commands.jsonl'),JSON.stringify({...record,status:'EXECUTED',brushAfter})+'\n');return result;
 }

 return physicalStroke(b,target,points,options);
};
const pencilDraw=(target,gs,pigment,options)=>{
 const recorded=num('recordgraphite',0)>0||!!opt('preparationbinding','');
 const execute=strokes=>drawMaterial(target,strokes,new Float32Array(target.n).fill(.25),target.w,target.h,{medium:opt('graphiteprofile',REQUESTED_DRAW_MEDIUM.startsWith('graphite-')?REQUESTED_DRAW_MEDIUM:'graphite-HB'),stage:ctx.DRAW_STAGE,mmPerCell:num('sheetmm', DEFAULT_SHEET_MM)/target.w,state:DRAW_MATERIAL_STATE[ctx.DRAW_STAGE],caps:drawingCapsFor(ctx.DRAW_STAGE,true),O,audit:PEN_STATE_AUDIT,graphiteOptions:options,...(ctx.NATIVE_CAPTURE&&target===ctx.sheet?{afterStroke:e=>ctx.NATIVE_CAPTURE(e.skipped?'graphite-skipped':'graphite'),afterDry:()=>ctx.NATIVE_CAPTURE('drawing-dry')}:{}),
  ...(recorded?{graphiteExecute:(sh,paths,k,profileOptions)=>recordGraphiteBatch({sheet:sh,strokes:paths,pigment:k,options:{...profileOptions,seed:options.seed},material:SHEET_PIGS[k],source:{binding:opt('preparationbinding','')||null,target:opt('image',''),guide:"",drawing:opt('drawingfile',''),frame:[target.w,target.h],sheetWidthMm:num('sheetmm', DEFAULT_SHEET_MM)},execute:physicalPencilDraw,observe:measurePaper,record:r=>JSONL.append(path.join(out,'preparation-graphite.jsonl'),JSON.stringify(r)+'\n')})}: {})});
 return execute(gs);};

const SC = num('scale', 1), W2 = w * SC, H2 = h * SC, N2 = W2 * H2; ctx.W2 = W2;
ctx.VALUE_OWN_CONTACT.reserve(N2); ctx.VALUE_PIGMENT_CONTACT.reserve(N2);
// --brushfloor 1: a graded wash runs as one stroke, recharged every --floorchunk px at 1086 wide (default 24). On with --physical.
// Without it the wash is lifted and recharged every --gradedchunk cells (default 6).
// --physical 1 (src/planner/config/brushes.json, src/planner/config/brushes.mjs): brushes from a physical sheet and real brushes
const PB = loadPhysical({ root, opt, num, W2, H2 }); ctx.PB = PB;
if (PB) console.log(`physical: picture ${PB.mm.toFixed(0)} mm wide, ${PB.mmPerCell.toFixed(3)} mm a cell; ${PB.summary()}`);
const GFLOOR = 0 > 0 || !!PB;
const GCHUNK = GFLOOR ? Math.max(6, 24 * W2 / 1086) : 6;
// --paperfibres, --papertooth: shares of the relief that are fibre and tooth; --toothscale: tooth coarseness.
// --papershade: how much the bare sheet's relief shows in its own tone. Default 0.04.
// --paper coldpress (default): the cold-press relief in micrometres at physical size (src/physics/paper-relief.mjs); any other value keeps the value-noise tooth.
const CP_MM = opt('paper', 'coldpress') === 'coldpress' ? (PB ? PB.mmPerCell : num('sheetmm', DEFAULT_SHEET_MM) / W2) : 0;
// --paperphysical 0|1: fibre lengths, density and brush relief in millimetres. Default 1.
const PAPER_PHYSICAL_MM = num('paperphysical', 1) > 0 ? (PB ? PB.mmPerCell : num('sheetmm', DEFAULT_SHEET_MM) / W2) : 0;
const PAPER_OPTS = { ...(PAPER_PHYSICAL_MM > 0 ? { mmPerCell: PAPER_PHYSICAL_MM } : {}), seed: 9, scale: SC, toothScale: num('toothscale', 0.2), fibres: num('paperfibres', 0.5), tooth: num('papertooth', 0.5), proudBlur: 1,
  ...(CP_MM ? { coldPress: { mmPerCell: CP_MM } } : {}) }; ctx.PAPER_OPTS = PAPER_OPTS;
if (CP_MM) console.log(`paper: cold press relief in micrometres at ${CP_MM.toFixed(3)} mm a cell (src/physics/paper-relief.mjs)`);
// the density over the paper's own (a loop: Float32Array.from with a map function is many times slower)
function aboveDensity(D, floor) { const o = new Float32Array(D.length); for (let i = 0; i < D.length; i++) o[i] = Math.max(0, D[i] - floor); return o; }
// the paper's cache key: the code of both makers, and which one made it (the GPU's f32 paper is not the CPU's)
const PAPER_CODE = ['src/physics/paper.mjs', 'src/physics/gpu/paper-gpu.mjs'], PAPER_BACKEND = AUX_GPU ? 'gpu' : 'cpu';
const GPU_PAPER_OUTPUT = { reliefSamples: false }; // the painter uses the surface/height planes and only tests for physical relief
const paper = (await cachedStep({...STEP_CACHE,name:'paper',code:codeHash(root,[],{dependencies:PAPER_CODE}),track:optTrack,inputs:{W2,H2,PAPER_OPTS,backend:PAPER_BACKEND}},async()=>AUX_GPU?makePaperGpu(AUX_GPU.device,W2,H2,PAPER_OPTS,{...GPU_PAPER_OUTPUT,throat:'paint-device'}):makePaper(W2,H2,PAPER_OPTS))).value;

{
 const shaped=num('shapedmarks',0)>0;
  const valueOptions={executionPaper:paper,shaped,pigments:PIGS,subject:VALUE_CONFIG?.subject,k:PIGS.length,density:ctx.SRC,w,h,rgb:ctx.px,paperRGB,sheetWidthMm:num('sheetmm', DEFAULT_SHEET_MM)};

 // The wash plan is read from block-in studies (study-washes.mjs), never from the subject. The squinted-subject plan
 // (layered-washes.mjs) and the light-to-dark value plan were removed in 0.4 (last at commit 49447027).
 valueOptions.washBrushMm=roleBrushMm(root,'shape',{brushes:opt('brushes','src/planner/config/brushes.json')});valueOptions.washKitMm=washKitMm(root,{brushes:opt('brushes','src/planner/config/brushes.json')});valueOptions.pointBrushMm=roleBrushMm(root,'detail',{brushes:opt('brushes','src/planner/config/brushes.json')});
 // under an ink drawing (the ink-and-wash recipe) the washes stay broad: the line carries the structure
 valueOptions.drawn=ctx.EXECUTED_INK_PATHS.length>0;
 valueOptions.drawingMedium=opt('drawing','first')==='none'?'none':OUTLINE.medium;
 // --washplan FILE[:MIN],FILE[:MIN],...: the washes are read from a stack of painter's block-in studies, coarse to fine
 // (images of the subject simplified to flat shapes), registered to the sheet; the subject is not read for them
 // (study-washes.mjs; src/painter/study-intake.mjs). Without one a painting stops; a drawing-only run gets no washes.
 // the default is 'required': a painting stops without a study (a drawing-only run lays no wash)
 // --washplan edit:EDIT.json,STUDY...: the study plan, then an author's edit of it (src/painter/script-exec.mjs)
 const WASH_PLAN_GIVEN=opt('washplan','required'),[PLAN_EDIT,WASH_PLAN]=splitPlanEdit(WASH_PLAN_GIVEN==='required'?'':WASH_PLAN_GIVEN);
 if(WASH_PLAN==='squint')throw Error('--washplan squint was removed in 0.4: the washes are not read from the subject squinted (last at commit 49447027); give --washplan STUDY.png[:MIN],...');
 if(!WASH_PLAN&&num('drawingonly',0)===0)throw Error('no wash plan: give --washplan STUDY.png[:MIN],... (a block-in study registered to the sheet, made by the image model). The washes are never read from the subject: the squinted-subject plan and the light-to-dark value plan were removed in 0.4 (last at commit 49447027)');
 console.log(`wash plan: ${WASH_PLAN?`study (${WASH_PLAN.split(',').map(f=>path.basename(f)).join(', ')})`:'none (drawing only)'}`);
 if(!WASH_PLAN){valueOptions.studies=[{rgb:new Uint8ClampedArray(n*3).fill(255),file:'(none: drawing only)',registered:'blank',minMm2:null}];valueOptions.flat=false;}
 // --washplan script:FILE.json: the washes are a painting script written by an author (script-washes.mjs,
 // docs/painting-script.md): passages in painting order, each laid in whole strokes; no study is read
 const SCRIPT=WASH_PLAN.startsWith('script:')?JSON.parse(fs.readFileSync(path.resolve(root,WASH_PLAN.slice(7)),'utf8')):null;
 ctx.AUTHORED_SCRIPT=Boolean(SCRIPT);
 if(SCRIPT){valueOptions.touchLeastMm2=TOUCH_LEAST_MM2;valueOptions.finalWidth=FINAL_W;}
 // --thingmasks RECEIPT.json (default auto: IMAGE.named-sam.json beside the source, when there is one): the source's named
 // forms (a reviewed SAM id map bound to the source by its receipt) for the study wash plan; --things names the label file
 // the receipt must match. No receipt: no named forms, and the plan is as it was without them.
 const thingMasks=await studyThingMasks({root,source:opt('image'),maskOption:opt('thingmasks','auto'),labelsOption:opt('things','auto'),blockIn:Boolean(WASH_PLAN&&!SCRIPT)});
 // (the drawing reads them too: a pencil lay-in keeps the lines of a face's named features, drawing-default.mjs)
 ctx.THING_MASKS=thingMasks;
 if(thingMasks&&!thingMasks.drawingOnly){valueOptions.thingMasks=thingMasks;console.log(`named forms: ${thingMasks.names.length} forms from a named-sam-v1 receipt (${thingMasks.names.map((n,i)=>`${n}${thingMasks.kinds[i]?` [${thingMasks.kinds[i]}]`:''}`).join(', ')})`);}
 // --seed: the hand of a script's washes (another seed, another hand); --handlanes a (default 1): how much of a hand is
 // in a wash's lanes (script-marks.mjs LANE_HAND: their turning, bowing, swelling and uneven lap; 0 is a ruler)
 if(SCRIPT){valueOptions.script=SCRIPT;valueOptions.seed=Math.round(num('seed',0));valueOptions.hand=Math.max(0,num('handlanes',1));const paper=estimatePaper(valueOptions.rgb,w,h,valueOptions.density);valueOptions.inkValue=targetValueMap(paper?aboveDensity(valueOptions.density,paper.density):valueOptions.density);}
 if(WASH_PLAN&&!SCRIPT){Object.assign(valueOptions,ctx.PREPARED.stack);
  // Studies own their colours at every resolution; the substrate is handled by the pigment fit.
  valueOptions.executedInkPaths = ctx.EXECUTED_INK_PATHS;
  valueOptions.structuralVectors=ctx.STRUCTURAL_VECTORS??null;
  valueOptions.structuralVectorsSha=ctx.STRUCTURAL_VECTORS_SHA??null;
  // a near-monochrome subject is mixed from its own one or two paints, read from it at a coarse scale as the palette is (mono-mix.mjs)
  valueOptions.mono=valueOptions.flat?null:monoPaints(valueOptions.studies.at(-1).rgb,w,h,PIGS,paperRGB);if(valueOptions.mono)console.log(valueOptions.mono.note);
 const paper=estimatePaper(valueOptions.rgb,w,h,valueOptions.density);valueOptions.inkValue=targetValueMap(paper?aboveDensity(valueOptions.density,paper.density):valueOptions.density);}
 const planValues = () => {
   if (SCRIPT) return {plan:planScriptWashes(valueOptions)};
   if (!WASH_PLAN) return {plan:planStudyWashes(valueOptions)};
   if (!AUX_GPU) throw Error('Planning from studies measures pigment deposits. Use --gpu on.');
   const tracer = admissionSheet(paper);
   try {
     const executionPaper = {...paper, measureDeposits:tracer.measure, measureContact:tracer.contact};
     const plan = planStudyWashes({...valueOptions,executionPaper});
     return {plan, admission:tracer.report()};
   } finally { tracer.close(); }
 };
 let admission;
 const valueStarted=performance.now();
 // --planfile own|FILE: a look (--finalwidth) is painted from the final painting's own plan, kept by its plan-only run
 // (src/planner/config/plan-file.mjs), brought onto this sheet's cells (plan-shrink.mjs): the code planner reads its shapes
 // on the cell grid, so planned again for a look it is another plan. Default own: this run plans for itself.
 const PLAN_FROM=opt('planfile','own');
 if(PLAN_FROM!=='own'){
  if(SCRIPT)throw Error('--planfile: a painting script is its own plan at any size; no plan file is read for it');
  const kept=readPlanFile(path.resolve(root,PLAN_FROM),{requireGpu:true}),note=kept.note,names=PIGS.map(p=>p.name??p.key??null);
  if(note.w!==FINAL_W||FINAL_W===w)throw Error(`--planfile: the plan was made on ${note.w} cells across; this sheet is ${w} cells and says its final is ${FINAL_W} (--finalwidth). A look names its final, and the plan is the final's`);
  if(Math.abs(note.h/note.w-h/w)>2/w)throw Error(`--planfile: the plan's sheet is ${note.w} x ${note.h} cells, not the shape of this one (${w} x ${h})`);
  if(Math.abs(note.sheetWidthMm-valueOptions.sheetWidthMm)>0.5)throw Error(`--planfile: the plan is for a sheet ${note.sheetWidthMm} mm wide, this one is ${valueOptions.sheetWidthMm} mm`);
  if(JSON.stringify(note.pigments)!==JSON.stringify(names))throw Error(`--planfile: the plan was mixed from ${note.pigments.join(', ')}; this painting has ${names.join(', ')} (give the plan's paints: --paints ${note.paints?note.paints.join(','):'...'} --paintsextend 0)`);
  ctx.VALUE_PLAN=shrinkPlan(kept.plan,{w:note.w,h:note.h},{w,h,sheetWidthMm:valueOptions.sheetWidthMm});
  console.log(`wash plan: the final painting's own plan (${note.washes} washes planned on ${note.w} x ${note.h} cells, plan hash ${note.hash}) brought onto this look's ${w} x ${h} cells; plan hash here ${planHash(ctx.VALUE_PLAN)}`);
  fs.writeFileSync(path.join(out,'plan-of-final.json'),JSON.stringify({from:note,here:{w,h,washes:ctx.VALUE_PLAN.instructions.length,hash:planHash(ctx.VALUE_PLAN)},washesWithNoCellHere:ctx.VALUE_PLAN.instructions.filter(q=>!(q.area>0)).map(q=>q.id)},null,1)+'\n');
 }else if(SPEED_VALUE_CACHE){
  const cacheInputs={...valueOptions,admissionBackend:PAPER_BACKEND,structuralVectors:ctx.STRUCTURAL_VECTORS_SHA??null};
  const saved=await cachedStep({...RUN_CACHE,name:'value-plan',code:CODE_HASH,track:optTrack,inputs:cacheInputs},async()=>planValues());
  ({plan:ctx.VALUE_PLAN,admission}=saved.value);
 }else ({plan:ctx.VALUE_PLAN,admission}=planValues());
 if (admission) console.log('wash admission',JSON.stringify(admission));
 if(WASH_PLAN&&!SCRIPT&&PLAN_FROM==='own')ctx.VALUE_PLAN=planEditStep({plan:ctx.VALUE_PLAN,file:PLAN_EDIT?path.resolve(root,PLAN_EDIT):null,out,ctx:{w,h,k:PIGS.length,pigments:PIGS,paperRGB,sheetWidthMm:valueOptions.sheetWidthMm,kitMm:valueOptions.washKitMm,mono:valueOptions.mono,seed:num('seed',0)}});
 ctx.VALUE_PLAN.protectedCells = studyReserve(ctx.VALUE_PLAN, w, h);
 if (!SCRIPT && !matchesReserve(ctx.VALUE_PLAN.protectedCells, ctx.VALUE_PLAN.summary?.reserve, w, h))
  throw Error('Auto paper mask differs from the study reserve.');
 SPEED_PROFILE?.add('setup:value-plan',performance.now()-valueStarted);
 ctx.layers=ctx.VALUE_PLAN.layers;ctx.steps=5;
 // --washsession 2: within each band step, a region's pigment passes follow one another, so its wash is charged with
 // all its pigments in one wet session (the planner lists them pigment by pigment).
 if((WASH_SESSION>1||0>0)&&ctx.layers.some(l=>l._erase||l._lift||l._blot))throw Error('--washsession 2 and --darkfirst regroup the passes and would move an erase, lift or blot passage out of its place in the order; paint a plan with one without them');
 if(WASH_SESSION>1){const step=l=>l.shapes[0]?._valuePlan?.id?.split('/')[1]??String(l.value),first=new Map();ctx.layers.forEach((l,i)=>{const g=step(l)+'|'+l._valuePhase;if(!first.has(g))first.set(g,i);});
  ctx.layers=ctx.layers.map((l,i)=>({l,i,g:first.get(step(l)+'|'+l._valuePhase),r:l._order?.region??0})).sort((a,b)=>a.g-b.g||(a.l._valuePhase==='shadow'?a.i-b.i:a.r-b.r||a.l.pigment-b.l.pigment||a.i-b.i)).map(q=>q.l);}
 // --darkfirst: shadow-phase layers (shadow glazes, deep accents) before the middle layers, light first still
 if(0>0){const ph=l=>l._valuePhase==='light'?0:l._valuePhase==='shadow'?1:2;ctx.layers=ctx.layers.map((l,i)=>({l,i})).sort((a,b)=>ph(a.l)-ph(b.l)||a.i-b.i).map(q=>q.l);console.log('darkfirst: '+ctx.layers.map(l=>l._valuePhase[0]).join(''));}
 // a crop rectangle would show as a straight mask edge the subject does not have; the layered plan's shapes are outlines
 // of the squinted subject, which sit a squint's width off a straight subject edge, so the test is the older plan's
 const seams=[];
 const baseMass=new Float32Array(n);for(const l of ctx.layers.filter(l=>l.value===1))for(const sh of l.shapes)for(let y=sh.box.y0;y<=sh.box.y1;y++)for(let x=sh.box.x0;x<=sh.box.x1;x++){const i=y*w+x;if(sh.ids[i]===sh.id)baseMass[i]+=(sh.graded?sh.graded[i]:sh.amount);}
 let warm=0,warmPainted=0;for(let i=0;i<n;i++)if(ctx.px[3*i]-ctx.px[3*i+2]>18&&ctx.px[3*i+1]-ctx.px[3*i+2]>8){warm++;if(baseMass[i]>0)warmPainted++;}
 fs.writeFileSync(path.join(out,'value-region-check.json'),JSON.stringify({source:ctx.VALUE_PLAN.regions.source,band1UnsupportedAxisEdges:seams,regionCount:ctx.VALUE_PLAN.regions.regions.length,regions:ctx.VALUE_PLAN.regions.regions,warmTargetCells:warm,warmCellsWithPositiveBand1Pigment:warmPainted,physicalReserve:'same target-white mask as compiled plan'},null,2));
 ctx.HOLD=ctx.VALUE_PLAN.protectedCells;
 // the block-in study's flat shapes as the planner read them, before they become washes, written out as data (study-shapes-out.mjs)
 if(ctx.VALUE_PLAN.studyShapes)fs.writeFileSync(path.join(out,'study-shapes.json'),JSON.stringify(studyShapesDoc(ctx.VALUE_PLAN.studyShapes))+'\n');
 fs.writeFileSync(path.join(out,'value-plan.json'),JSON.stringify({stage:'executable target-value plan before physical instruments',style:ctx.VALUE_PLAN.style,target:opt('image'),caps:[.16,.32,.50,.75,1],peakDensity:ctx.VALUE_PLAN.value.peak,geometry:ctx.VALUE_PLAN.geometry,omittedReservedOrSpeckDemand:ctx.VALUE_PLAN.omittedDemand,lights:ctx.VALUE_PLAN.lightShapes,explicitLights:VALUE_CONFIG?.reserves??[],mixes:ctx.VALUE_PLAN.mixes,summary:ctx.VALUE_PLAN.summary,passes:ctx.VALUE_PLAN.instructions,drawing:'sparse structure first; lighter selective closing ink after dry gate'},null,2));
 // --valuemaps 1: the value plan as maps for diagnosis (value band per cell, colour region, reserved lights) and every
 // passage's cells in paint order, to value-maps.json.gz. Read by nothing in the painter.
 if(num('valuemaps',0)>0){const caps=[.16,.32,.50,.75,1],vv=ctx.VALUE_PLAN.value.values,band=Array.from(vv,v=>v<=0?0:caps.findIndex(t=>v<=t)+1||5);
  const passes=ctx.layers.flatMap((l,L)=>l.shapes.map(sh=>{const m=sh.mask,cells=[];if(m)for(let i=0;i<n;i++)if(m[i])cells.push(i);return {L,id:sh._valuePlan?.id??null,phase:l._valuePhase??null,value:l.value,pigment:l.pigment,amount:sh.amount,area:sh.area,cells};}));
  fs.writeFileSync(path.join(out,'value-maps.json.gz'),zlib.gzipSync(JSON.stringify({w,h,caps,band,value:Array.from(vv,v=>+v.toFixed(3)),labels:Array.from(ctx.VALUE_PLAN.regions.labels),protected:ctx.VALUE_PLAN.protectedCells?Array.from(ctx.VALUE_PLAN.protectedCells):[],passes})));}
 console.log(ctx.VALUE_PLAN.mixes?`wash plan: ${ctx.layers.length} mixes, ${ctx.VALUE_PLAN.instructions.length} washes in ${ctx.VALUE_PLAN.summary.stages} stages`:`target values: ${ctx.layers.length} pigment/region passes, ${ctx.VALUE_PLAN.instructions.length} connected shapes; five light-to-dark bands; shadows never split by region`);
 // (PHASE_EXIT=drawing-phases-dry: the CPU plan run goes on to the drawing's phases, drawing.mjs)
 if(num('valuepreviewonly',0)&&process.env.PHASE_EXIT!=='drawing-phases-dry'){
  // the plan itself is kept for looks (plan-file.mjs): a look is this plan painted on fewer cells
  if(PLAN_FROM==='own'&&!SCRIPT){const kept=writePlanFile(out,{plan:ctx.VALUE_PLAN,admission,w,h,sheetWidthMm:valueOptions.sheetWidthMm,pigments:PIGS});console.log(`plan kept for looks: ${kept.washes} washes, plan hash ${kept.hash}`);}
  const preview=await writeValuePreview({plan:ctx.VALUE_PLAN,out,w,h,pigments:PIGS,paperRGB,target:path.resolve(root,opt('image')),photo:VALUE_CONFIG?.photo,subject:VALUE_CONFIG?.subject??'subject',name:VALUE_CONFIG?.name,root,opening:opt('drawing','first')==='none'?'':opt('drawingfile',''),closing:opt('drawing','first')==='none'?'':opt('drawinglast',''),variant:opt('valuevariant','lighttodark'),version:opt('valueversion','W4'),sheetMm:num('sheetmm', DEFAULT_SHEET_MM)});
  fs.writeFileSync(path.join(out,'compile-result.json'),JSON.stringify(preview,null,2));console.log('CPU preview',preview.board,preview.seconds);
  const values=await writePlanValueCheck({plan:ctx.VALUE_PLAN,out,w,h,pigments:PIGS,paperRGB,rgb:ctx.px});
  console.log(`plan values: dark share ${values.plan.darkShare} (target ${values.target.darkShare}), mean L* ${values.plan.meanL} (${values.target.meanL}), L5 ${values.plan.L5} (${values.target.L5}), paper share ${values.plan.paperShare} (${values.target.paperShare})`);
  process.exit(0);
 }
}
phaseMark('plan');
// --physics key=value,...: override any sheet constant (src/physics/sheet.mjs DEFAULTS)
const PHYS = Object.fromEntries((opt('physics', '') || '').split(',').filter(Boolean).map(kv => { const [k, v] = kv.split('='); if (!(k in DEFAULTS) && k !== 'edgeFlowDepth') throw new Error(`--physics: no sheet constant ${k}`); return [k, Number(v)]; }));
// Granulation is each pigment's own (gamma, floc from src/planner/washes/pigment-physics.mjs) on this paper, with no scale.
// Settled grains roll into the hollows only until the slope is gone (slideCap 1, sheet.mjs): with no cap, heavy
// granulation overfilled a neighbour, rolled back the next step, and dried as a one-cell checkerboard, not granulation.
ctx.sheet = createSheet(paper, SHEET_PIGS); ctx.sheet._tape = 1;
const LOOK_BOX = setLookBox(ctx.sheet);
// WET_TRACE_PIGMENT=1 also records the whole sheet's pigment change under each stroke (slow: a full-sheet read per stroke)
ctx.WET_TRACE = process.env.WET_TRACE ? createWetTrace({ file: process.env.WET_TRACE, sheet: ctx.sheet, contact: candidateContact, pigment: process.env.WET_TRACE_PIGMENT === '1' ? () => thicknessTotals(ctx.sheet).reduce((a, v) => a + v, 0) : null }) : null;
if (ctx.WET_TRACE) process.once('exit', () => ctx.WET_TRACE.close());
// --probebox x0,y0,x1,y1[;...] (sheet fractions, diagnostic): paint only inside the boxes; compare only with a crop run of the same boxes.
// --ablate dry,accents: skip those passes (diagnostic).
const PROBE = opt('probebox', '') ? (() => {
  const m = new Uint8Array(n);
  for (const b of opt('probebox').split(';')) { const [x0, y0, x1, y1] = b.split(',').map(Number); for (let y = Math.floor(y0 * h); y < Math.min(h, Math.ceil(y1 * h)); y++) for (let x = Math.floor(x0 * w); x < Math.min(w, Math.ceil(x1 * w)); x++) m[y * w + x] = 1; }
  const clip = new Uint8Array(W2 * H2); for (let y = 0; y < H2; y++) for (let x = 0; x < W2; x++) clip[y * W2 + x] = m[((y / SC) | 0) * w + ((x / SC) | 0)];
  return { m, clip };
})() : null;
ctx.PROBE = PROBE;
if (PROBE) setClip(ctx.sheet, PROBE.clip);
const ABLATE = new Set("".split(',').filter(Boolean));
// --inkres N: the pens draw on their own sheet at N times the resolution and the output is N times as wide (src/planner/drawing/ink-res.mjs).
const INKRES = num('inkres', 1) > 1 ? await (async () => { const N=Math.round(num('inkres',1)),opts={...PAPER_OPTS,scale:(PAPER_OPTS.scale??1)*N};const finePaper=(await cachedStep({...STEP_CACHE,name:'fine-paper',code:codeHash(root,[],{dependencies:PAPER_CODE}),track:optTrack,inputs:{W2:W2*N,H2:H2*N,PAPER_OPTS:opts,backend:PAPER_BACKEND}},async()=>makePaperGpu(AUX_GPU.device,W2*N,H2*N,opts,GPU_PAPER_OUTPUT))).value; return makeInkRes({paper:finePaper, N: num('inkres', 1), W2, H2, paperOpts: PAPER_OPTS, pigments: SHEET_PIGS, inkAt: PIGS.length, graphiteAt: GRAPHITE ? GRAPHITE_AT : null, main: ctx.sheet, pad: opt('inkrespad', '') === '' ? null : num('inkrespad', 0.25) * (Math.round(num('inkres', 1)) - 1), gain: num('inkresgain', 1.3 * Math.pow(540 / W2, 0.78)) }); })() : null;
const PEN_STATE_GATE = true, PEN_STATE_AUDIT = [];

const TARGET_EDGE_FILL=new Float32Array(N2);
for(let y=1;y<H2-1;y++)for(let x=1;x<W2-1;x++){const i=y*W2+x;const lum=j=>{const sx=Math.min(w-1,Math.floor((j%W2)*w/W2)),sy=Math.min(h-1,Math.floor(Math.floor(j/W2)*h/H2)),k=3*(sy*w+sx);return (ctx.px[k]+ctx.px[k+1]+ctx.px[k+2])/765;};TARGET_EDGE_FILL[i]=Math.min(1,Math.hypot(lum(i+1)-lum(i-1),lum(i+W2)-lum(i-W2)));}
// planning reads it freely; the pen's closures keep it, so it is sealed here for the paint step (bench/guard/seal-maps.mjs)
const TARGET_DRAW_EDGE=sealAtBirth(ctx.TARGET_GUARD,'TARGET_DRAW_EDGE',TARGET_EDGE_FILL);
// The pen cuts closing runs where the target edge is weak when it plans them (pen.mjs, prepareDrawing); it lays the
// planned runs with no edge map (edgeCut false), so execution reads no target.
const DRAW_MATERIAL_STATE={opening:{used:0},closing:{used:0}};
// Use one policy in planning and execution. The source's own ink is drawn with its short descriptive marks when the
// plan says the target is drawn in pen: a pen-and-wash style, an ink medium in its drawing section, or a prepared line
// file of the target's pen lines (--drawingfile). A painted target with no such plan keeps the sparse caps, since the
// separator also finds "ink" in dark painted edges (foliage, windows) that were never pen lines. --sourceink 0|1
// overrides. CLI limits override both.
const sourceInkDrawing = () => OUTLINE.medium === 'ink' && (opt('sourceink', '') !== '' ? num('sourceink', 0) > 0
  : ctx.VALUE_PLAN?.style?.name === 'ink-and-wash' || VALUE_CONFIG?.drawing?.medium === 'ink' || !!opt('drawingfile', ''));
const drawingCapsFor = (stage, graphite = false) => {
 const defaults = sourceDrawingCaps({medium:graphite?'graphite-HB':opt('inkprofile',STYLE_INK_DEFAULT),stage,sourceInk:sourceInkDrawing()&&(stage==='opening'||!!opt('drawinglast','')),plannedDrawing:!!opt(stage==='closing'?'drawinglast':'drawingfile','')});
 return {lines:num(stage+'lines',defaults.lines),pressure:graphite&&stage==='opening'&&STAGE_PLAN?.files.prep?num('preppressure',1):num(stage+'pressure',defaults.pressure),
  ...(stage==='opening'?{minLengthMm:num('openingminmm',defaults.minLengthMm)}:{edgeMin:num('closingedgemin',defaults.edgeMin)})};
};
// --inkdarkmatch c (default 0 off): before a pen stage's first ink, a sample of its real strokes is drawn on a blank
// sheet of the painting's size and read as the target's lines were read; the ink load is then scaled, up or down, so
// they come out c times as dark as the target's lines (src/planner/drawing/ink-match.mjs). Planning reads only the
// target's measures from ink-lines.json, never its pixels. Written to ink-dark-match.json.
const INK_MATCH={};
function inkDarkMatch(stage,gs,optionsAt,want,w,h){
 if(INK_MATCH[stage])return INK_MATCH[stage].factor;
 const ST=ctx.INK_LINES?.[stage]?.stats, firm=ST?.inkAbsorbance>0, A=firm?ST.inkAbsorbance:ST?.peakAbsorbance;
 if(!(A>0)){INK_MATCH[stage]={factor:1,why:'no measured target lines for this stage'};console.log(`ink dark match, ${stage}: no measured target lines, load unchanged`);return 1;}
 const sample=sampleGestures(gs,60), N=INKRES?.N??1, fw=w*N, fh=h*N;
 const baseOpts=(()=>{const {edgeStrength,state,audit,O:o,...rest}=optionsAt(1);return rest;})();
 const r=cachedStepSync({...RUN_CACHE,name:`ink-dark-match-${stage}`,code:codeHash(root,[],{dependencies:['src/planner/drawing/ink-match.mjs','src/planner/config/fine-material.mjs','src/planner/drawing/material-profiles.mjs','src/physics/draw.mjs','src/physics/pen.mjs']}),track:optTrack,inputs:{stage,A,firm,sample,N,w,h,PAPER_OPTS,INK,baseOpts,...(INKRES?{}:{want})}},()=>{
  const paper=INKRES?INKRES.fine.paper:makePaper(w,h,PAPER_OPTS);
  if(paper.w!==fw||paper.h!==fh)throw Error('Ink calibration paper dimensions differ');
  const absorbance=sampledInkAbsorbance(fw,fh,N>1?fineGestures(sample,N):sample,firm?{quantile:INK_STRENGTH_QUANTILE,paperL:100}:{});
  const scrap=createSheet(paper,[INK]);
  scrap._tapePigmentMap={count:SHEET_PIGS.length,indices:[PIGS.length]};
  const measure=f=>{
   scrap.W.fill(0);scrap.s.fill(0);scrap.M.fill(0);scrap.ever.fill(0);scrap.G[0].fill(0);scrap.P[0].fill(0);scrap.D[0].fill(0);scrap.layers.length=0;
   certifyZeroPaper(scrap);
   const options=optionsAt(f), ink=INKRES?INKRES.remapInk(options.ink):[options.ink[PIGS.length]];
   if(INKRES)drawOnFineSheet(scrap,N,sample,{w,h,...options,ink});
   else drawMaterial(scrap,sample,want,w,h,{...options,ink});
   return absorbance(scrap);
  };
  const res=matchInkLoad({targetAbsorbance:A,cap:num('inkdarkmatch',(ctx.INK_LINES?.[stage]?.stats?.peakAbsorbance??ctx.INK_LINES?.[stage]?.targetAbsorbance)>0?1:0),measure,hi:num('inkloadmax',4)});
  console.log(`ink dark match, ${stage}: target ${firm?'firm lines against paper':'lines'} ${A.toFixed(2)} absorbance; ${sample.length} of the stage's strokes on a blank sheet read ${res.before.toFixed(2)}, so the load is scaled by ${res.factor.toFixed(3)} (now ${res.after.toFixed(2)})`);
  return res;
 }).value;
 INK_MATCH[stage]={...r,target:A,sample:sample.length};
 fs.writeFileSync(path.join(out,'ink-dark-match.json'),JSON.stringify(INK_MATCH,null,1)+'\n');
 return r.factor;
}
const penDraw = (sh,gs,want,w,h,o0) => {
 const stage=ctx.DRAW_STAGE, graphite=o0.ink?.[GRAPHITE_AT]>0, inkAt=PIGS.length;
 const withLoad=f=>({...o0,ink:o0.ink.map((v,j)=>j===inkAt?v*f:v)});
 const matched=!graphite&&INK&&num('inkdarkmatch',(ctx.INK_LINES?.[stage]?.stats?.peakAbsorbance??ctx.INK_LINES?.[stage]?.targetAbsorbance)>0?1:0)>0&&o0.ink?.[inkAt]>0;
 const o=matched?withLoad(inkDarkMatch(stage,gs,f=>({...withLoad(f),medium:opt('inkprofile',REQUESTED_DRAW_MEDIUM.endsWith('-ink')?REQUESTED_DRAW_MEDIUM:STYLE_INK_DEFAULT),stage,mmPerCell:(PB?.mm??num('sheetmm', DEFAULT_SHEET_MM))/w,edgeStrength:null,edgeCut:false,state:{used:0},caps:drawingCapsFor(stage,false),audit:[],allowStarvation:0>0,dryInk:true,O:undefined,widthFloorMm:INK_WIDTH_FLOOR_MM,pen:{...o0.pen,damp:INK_DAMP}}),want,w,h)):o0;
  const execute=paths=>{const options={...o,...(ctx.NATIVE_CAPTURE&&sh===ctx.sheet?{...(graphite?{afterStroke:e=>ctx.NATIVE_CAPTURE(e.skipped?'graphite-skipped':'graphite')}:{afterSegment:()=>ctx.NATIVE_CAPTURE('ink')}),afterDry:()=>ctx.NATIVE_CAPTURE('drawing-dry')}:{}),medium:graphite?opt('graphiteprofile',REQUESTED_DRAW_MEDIUM.startsWith('graphite-')?REQUESTED_DRAW_MEDIUM:'graphite-HB'):opt('inkprofile',REQUESTED_DRAW_MEDIUM.endsWith('-ink')?REQUESTED_DRAW_MEDIUM:STYLE_INK_DEFAULT),stage,mmPerCell:(PB?.mm??num('sheetmm', DEFAULT_SHEET_MM))/w,edgeStrength:null,edgeCut:false,state:DRAW_MATERIAL_STATE[stage],caps:drawingCapsFor(stage,graphite),audit:PEN_STATE_AUDIT,allowStarvation:0>0,dryInk:stage!=='closing'||num('finishinkdamp',0)<=0,...(graphite?{}:{widthFloorMm:INK_WIDTH_FLOOR_MM,pen:{...o.pen,damp:INK_DAMP}})};return INKRES&&!graphite?drawFineMaterial(INKRES,paths,{w,h,...options,cache:{...RUN_CACHE,code:CODE_HASH,track:optTrack}}):drawMaterial(sh,paths,want,w,h,options);};
 return execute(gs);
};
const OUT_W = INKRES ? INKRES.width : W2, OUT_H = INKRES ? INKRES.height : H2;
// --encloseease e: a dry cell held by water on more sides fills more easily (src/physics/sheet.mjs). Set only when used.
const holeSpanAt = mm => Math.max(1, Math.round(num('holerim', 0) / mm));
const O = { ...DEFAULTS, fixedBed: num('fixedbed', 1), edgeEvap: num('edge', DEFAULTS.edgeEvap), granFill: num('granfill', 0), slideCap: 1, ...PHYS, ...(num('encloseease', 0) > 0 ? { encloseEase: num('encloseease', 0) } : {}),
  ...(num('holerim', 0) > 0 ? { holeSpan: holeSpanAt(PB ? PB.mmPerCell : num('sheetmm', DEFAULT_SHEET_MM) / W2) } : {}),
  ...(num('holefill', 0) > 0 ? { holeFill: Math.max(1, Math.round(num('holefill', 0) / (PB ? PB.mmPerCell : num('sheetmm', DEFAULT_SHEET_MM) / W2))) } : {}) };
// --holefill mm: a dry hollow the wash surrounds within mm fills where it is lower than the wet paper beside it.
// --holerim mm: a dry hole the wash holds on all four sides within mm dries without a dark rim.
// Each is set only when used.
// --gpu: the sheet is on the GPU (Metal on Macs via `webgpu`); with no GPU the run stops (setup.mjs, gpu-mode.mjs). Written to backend.json.
// --layercache check: every cached layer sum and render is also worked out the plain way and compared (slow; a test)
if (opt('layercache', '') === 'check') process.env.LAYER_CACHE_CHECK = '1'; else if (opt('layercache', '') === 'off') process.env.LAYER_CACHE = '0';
if (opt('gpustrokes', '')) throw new Error('--gpustrokes was removed: every stroke on a GPU sheet is a GPU section stroke');
if (opt('nobox', '') === '1') process.env.NOBOX = '1';
if (opt('nobox', '') === 'check') process.env.CHECKBOX = '1';
if (opt('needcells', '') === '0') process.env.NEEDCELLS_OFF = '1'; // A/B: the dry-brush marks and drags read the CPU copy as it stands
// a run that paints nothing (--gpu off) stopped at its value preview above; no painting reaches here without the GPU
if (ctx.GPU_MODE !== 'on') throw new Error(`the sheet is about to be painted with --gpu ${ctx.GPU_MODE}: there is no CPU painter`);
const GPU_INFO = { ...attachGpu(ctx.sheet, O, { mode: 'on', edgeThreads: ctx.gpuEdgeThreads }), nativePaintMode: NATIVE_PAINT_MODE };
if (GPU_INFO.backend !== 'gpu' || !ctx.sheet._gpu) throw new Error('the GPU sheet did not attach; nothing is painted on the CPU');
ctx.BRUSH_RECEIPTS = createBrushReceiptJournal({ out, JSONL, sheet: ctx.sheet });
console.log(backendLine(GPU_INFO));
const base = Buffer.alloc(N2 * 3);
const SHADE = num('papershade', 0.04);
const TONE_STAGE = TONE_MODE === '1' || (TONE_MODE === 'auto' && SHEET_TONE.toned);
fillSheetBase(base, paper.height, TONE_STAGE ? WHITE_PAPER_RGB : paperRGB, SHADE);
// --wetrender (on with --wetframes): wet paper renders darker in frames, showing where the water is.
const WETRENDER = opt('wetrender', num('wetframes', 0) > 0 ? '1' : '0') !== '0';
// The CPU sheet's wet paper (a sheet on the GPU shows it in its frames on the GPU, frame-post-gpu.mjs).
const WET_POST = WETRENDER ? { cap: num('wetcap', 0.6), dark: num('wetdark', 0.14) } : null;
const finishRGB = rgb => {
  if (WETRENDER) for (let i = 0; i < N2; i++) { const wv = ctx.sheet.W[i]; if (wv > 1e-4) { const f = 1 - WET_POST.dark * Math.min(1, wv / WET_POST.cap); rgb[i * 3] *= f; rgb[i * 3 + 1] *= f; rgb[i * 3 + 2] *= f * 1.01; } }
  return Buffer.from(rgb.buffer);
};
// With the sheet on the GPU a render is kept with the link's change count (GpuLink.version) and the dried layers' version:
// a frame and the plan-against-sheet mark taken at the same moment render once. The CPU sheet renders every time.
ctx.RENDER_MEMO = null; ctx.RENDER_REUSED = 0;
const getOpticalUnder=paperUnder();
// A sheet on the GPU is pictured there (optical-gpu.mjs, frame-post-gpu.mjs) over `under` (the paper's 8-bit base), with
// the wet paper (--wetrender) and, with `ink`, the fine ink at its own grid: only the 8-bit RGB comes down.
const gpuPost = ink => { const fine = ink && INKRES ? INKRES.version() : null; return WET_POST || fine != null ? { wet: WET_POST, ink: fine } : null; };
const gpuFrame = (under, ink = false) => {
  const link = ctx.sheet._gpu; link.initOptical(ctx.sheet, null);
  return Buffer.from(link.opticalFrame(ctx.sheet, getOpticalUnder(under), gpuPost(ink)).buffer);
};
const renderRaw = () => {
  const link = ctx.sheet._gpu;
  if (!link) return finishRGB(renderSheet(ctx.sheet, SHEET_PIGS, base, N2, 1));
  const key = `${link.version}|${ctx.sheet._layerVer || 0}|${ctx.sheet.layers.length}`;
  if (ctx.RENDER_MEMO && ctx.RENDER_MEMO.key === key) { ctx.RENDER_REUSED++; return Buffer.from(ctx.RENDER_MEMO.rgb); }
  const rgb = gpuFrame(base);
  ctx.RENDER_MEMO = { key, rgb: Buffer.from(rgb) };
  return rgb;
};
const render = () => {const rgb=renderRaw();if(ctx.sheet._layerStoragePolicy)compactLowerLayers(ctx.sheet,ctx.sheet._layerStoragePolicy());return rgb;};
// The picture a mark reads the painted density from, the same on both paths (the frame worker's capture('mark') and here):
// the ordinary paper under the pigment, without the wet render (it shows water, not paint) and without the look's relief
// and grain (pictures only). With --wetrender off this is render(), and shares its memo.
const markPicture = () => {
  if (!WETRENDER) return render();
  const link = ctx.sheet._gpu;
  const rgb = link ? (link.initOptical(ctx.sheet, null), Buffer.from(link.opticalFrame(ctx.sheet, getOpticalUnder(base), null).buffer)) : Buffer.from(renderSheet(ctx.sheet, SHEET_PIGS, base, N2, 1).buffer);
  if (ctx.sheet._layerStoragePolicy) compactLowerLayers(ctx.sheet, ctx.sheet._layerStoragePolicy());
  return rgb;
};
// Paper optics for the pictures only (view()); physics, plan feedback and the tape never see them. All off by default.
// --relief s: bare-sheet relief lit from one side, slope over 0.5 mm, mean-normalised; replaces --papershade.
// --papergrain g: a +-g/2 per-pixel grain on the paper.
// --renderres N: also render painting-fine.jpg at N times resolution, on the GPU (finish-engine.mjs): on cold-press paper
// its finish at N over the look's paper, on other paper the sheet enlarged bilinearly.
const LOOK_RELIEF = num('relief', 0), LOOK_GRAIN = num('papergrain', 0);
const LOOK_RES = Math.max(1, Math.round(num('renderres', 1)));
const LOOK = LOOK_RELIEF > 0 || LOOK_GRAIN > 0 || LOOK_RES > 1;
const LOOK_MM = CP_MM || (PB ? PB.mmPerCell : num('sheetmm', DEFAULT_SHEET_MM) / W2);
const lookHash = i => { const q = Math.sin(i * 12.9898 + 78.233) * 43758.5453; return q - Math.floor(q); };
const lookBase = (hgt, FW, FH, mm) => {
  const FN = FW * FH, shade = new Float32Array(FN), k = (3.5 * LOOK_RELIEF * 0.5) / mm;
  let mean = 0;
  for (let y = 0; y < FH; y++) for (let x = 0; x < FW; x++) {
    const i = y * FW + x, h0 = hgt[i];
    const v = LOOK_RELIEF > 0 ? Math.max(0.9, Math.min(1.05, 0.985 - k * ((hgt[y * FW + Math.min(FW - 1, x + 1)] - h0) + (hgt[Math.max(0, y - 1) * FW + x] - h0)))) : 1 - SHADE + SHADE * h0;
    shade[i] = v; mean += v;
  }
  mean = LOOK_RELIEF > 0 ? mean / FN : 1;
  const b = Buffer.alloc(FN * 3);
  for (let i = 0; i < FN; i++) {
    const t = shade[i] / mean + (LOOK_GRAIN > 0 ? LOOK_GRAIN * (lookHash(i) - 0.5) : 0);
    for (let c = 0; c < 3; c++) b[i * 3 + c] = Math.min(255, paperRGB[c] * t);
  }
  return b;
};
const lookUp = (a, w0, h0, N) => {
  const FW = w0 * N, FH = h0 * N, o = new Float32Array(FW * FH);
  for (let fy = 0; fy < FH; fy++) {
    const sy = (fy + 0.5) / N - 0.5, y0 = Math.max(0, Math.floor(sy)), y1 = Math.min(h0 - 1, y0 + 1), ty = Math.max(0, Math.min(1, sy - y0));
    for (let fx = 0; fx < FW; fx++) {
      const sx = (fx + 0.5) / N - 0.5, x0 = Math.max(0, Math.floor(sx)), x1 = Math.min(w0 - 1, x0 + 1), tx = Math.max(0, Math.min(1, sx - x0));
      o[fy * FW + fx] = (a[y0 * w0 + x0] * (1 - tx) + a[y0 * w0 + x1] * tx) * (1 - ty) + (a[y1 * w0 + x0] * (1 - tx) + a[y1 * w0 + x1] * tx) * ty;
    }
  }
  return o;
};
ctx.LOOK1 = null;
const lookOf = () => ctx.LOOK1 ??= { base: LOOK_RELIEF > 0 || LOOK_GRAIN > 0 ? lookBase(paper.height, W2, H2, LOOK_MM) : base, micro: null };
const view = () => {
  if (!LOOK) return render();
  if (ctx.sheet._gpu) return gpuFrame(lookOf().base);
  return finishRGB(renderLayers(layersOf(ctx.sheet), SHEET_PIGS, lookOf().base, N2, 1));
};
/** The picture as it is shown and written: view() with the fine ink composed at its own grid (OUT_W x OUT_H). */
const picture = (look = true) => {
  if (ctx.sheet._gpu) return gpuFrame(look && LOOK ? lookOf().base : base, true);
  const rgb = look ? view() : render();
  return INKRES ? INKRES.compose(rgb) : rgb;
};
const renderFine = () => {
  const N = LOOK_RES, FW = W2 * N, FH = H2 * N, FN = FW * FH, mm = LOOK_MM / N;
  if (ctx.sheet._gpu) {
    // the look's paper as lookBase makes it: relief lit at 3.5 x relief over 0.5 mm, or shaded by height; grain on top
    const look = { k: LOOK_RELIEF > 0 ? (3.5 * LOOK_RELIEF * 0.5) / mm : 0, grain: LOOK_GRAIN };
    const relief = CP_MM ? { seed: PAPER_OPTS.seed, relief: PAPER_OPTS.relief ?? 'cold', mm: CP_MM } : null;
    const { fine } = ctx.sheet._gpu.finish(ctx.sheet, { N, gain: SUBCELL_GAIN, shade: SHADE, paperRGB, relief, look });
    console.log(`look: painting-fine.jpg ${FW}x${FH} (${N}x, ${mm.toFixed(3)} mm a pixel, the GPU finish${CP_MM ? '' : ', enlarged'}), relief ${LOOK_RELIEF}, grain ${LOOK_GRAIN}`);
    return { buf: Buffer.from(fine.buffer), FW, FH };
  }
  const hgt = CP_MM ? paperRelief(FW, FH, CP_MM / N, { seed: PAPER_OPTS.seed, relief: PAPER_OPTS.relief ?? 'cold' }).height : lookUp(paper.height, W2, H2, N);
  const fbase = lookBase(hgt, FW, FH, mm);
  const Kp = SHEET_PIGS.map(p => p.K), Sp = SHEET_PIGS.map(p => p.S), R = new Float64Array(FN * 3), outF = new Uint8ClampedArray(FN * 3);
  for (let i = 0; i < FN * 3; i++) R[i] = fbase[i] / 255;
  const layers = layersOf(ctx.sheet);
  // on a physical sheet each layer's pigment is spread over the same paper evaluated N times finer (subcell-grain.mjs),
  // not enlarged cells: granulating paint in the fine pits, every cell keeping its own pigment
  const spread = CP_MM && N > 1 ? subcellSpread(SHEET_PIGS, ctx.sheet.paper, N) : null;
  layers.forEach((L, q) => renderCells([spread ? spread(L) : L.map(a => lookUp(a, W2, H2, N))], Kp, Sp, fbase, 0, FN, 1, null, q === layers.length - 1 ? outF : null, R, R));
  console.log(`look: painting-fine.jpg ${FW}x${FH} (${N}x, ${mm.toFixed(3)} mm a pixel), relief ${LOOK_RELIEF}, grain ${LOOK_GRAIN}`);
  return { buf: Buffer.from(outF.buffer), FW, FH };
};
if (LOOK) console.log(`look: relief ${LOOK_RELIEF}, papergrain ${LOOK_GRAIN}, renderres ${LOOK_RES}; pictures only`);

// Read-only pigment accounting, including every wet, pore, deposited and fixed reservoir.
const colourTrace = [];
const traceBox = [.12,.50,.35,.64];
const traceCells=[];
if(COLOUR_TRACE) for(let y=Math.round(traceBox[1]*h);y<Math.round(traceBox[3]*h);y++)for(let x=Math.round(traceBox[0]*w);x<Math.round(traceBox[2]*w);x++) traceCells.push(y*w+x);
function colourMass(stage, extra={}) {
 if(!COLOUR_TRACE)return;
 const held=new Array(PIGS.length).fill(0), mass=thickness(ctx.sheet,{held:true});
 for(const i of traceCells){const x=i%w,y=(i/w)|0;for(let dy=0;dy<SC;dy++)for(let dx=0;dx<SC;dx++){
 const q=(y*SC+dy)*W2+x*SC+dx;
 for(let j=0;j<PIGS.length;j++){held[j]+=mass(j,q)/(SC*SC);}
 }}
 const sum=a=>Array.from({length:PIGS.length},(_,j)=>traceCells.reduce((v,i)=>v+a[i*PIGS.length+j],0));
 colourTrace.push({stage,held,booked:sum(expected),...extra});
}

// --brushshare s: widest brush as a share of the sheet's short side, so it keeps its size against the picture. Default 0.076.
const BRUSH = PB ? Math.max(3 * SC, Math.round(PB.washR)) : Math.max(3 * SC, Math.round(num('brushshare', 0.076) * Math.min(W2, H2)));
// --heading sweep|sheet: hold a wash brush square to its sweep (default) or to the sheet (brush.mjs, stroke's upright).
const UPRIGHT = opt('heading', 'sweep') === 'sheet' ? true : 'sweep';

// The planned reserve governs planning clips and physical masking fluid.
const highlights = ctx.VALUE_PLAN.protectedCells ?? new Uint8Array(n);
ctx.masked = highlights.reduce((sum, v) => sum + v, 0);
console.log(`masking ${(100 * ctx.masked / n).toFixed(1)}% of the sheet from the wash plan`);

// What the plan says the sheet should hold at each point, so each pass is marked against its own job.
const expected = new Float32Array(n * PIGS.length);
const DCAL = () => 1;
const TCAL = () => 1;
// the plan in the sheet's units: the planned layers over the sheet before the first wash (src/palette/plan-optics.mjs)
ctx.WASH_BASE = null;
const planDensity = () => planDensityOver(expected, PIGS, paperRGB, n, ctx.WASH_BASE);
const sheetDensity = big => {
  const D = new Float32Array(n);
  const pl2 = 0.2126 * paperRGB[0] + 0.7152 * paperRGB[1] + 0.0722 * paperRGB[2];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let l = 0, c = 0;
    for (let dy = 0; dy < SC; dy++) for (let dx = 0; dx < SC; dx++) {
      const q = ((y * SC + dy) * W2 + x * SC + dx) * 3;
      l += 0.2126 * big[q] + 0.7152 * big[q + 1] + 0.0722 * big[q + 2]; c++;
    }
    D[y * w + x] = Math.max(0, -Math.log(Math.max(0.02, Math.min(1, l / c / pl2))));
  }
  return D;
};
// Each recorded pass is marked against the plan at once, so no full fields are kept per pass.
// The last pass's painted density is the exception: `covered`, below, reads it cell by cell.
const marks = [];
ctx.lastPainted = null;
// --asyncframes 0: frames and marks wait for their picture on the painter's thread, not the frame worker
// (src/physics/gpu/optical-framer.mjs). Default 1.
ctx.FRAMER = null; let FRAMER_HANDED = false; let MARK_PENDING = new Map();
const PENDING_IO = [];
// Checkpoints cannot carry a frame worker. Keep the normal save path on the
// painter's thread. An explicit async request still gets the save-time error.
const checkpointing = opt('pausedir', '') || opt('resumestate', '');
const asyncFrames = opt('asyncframes', checkpointing ? '0' : '1') !== '0';
const framer = () => {
  if (ctx.FRAMER === false || !ctx.sheet._gpu || !asyncFrames) return null;
  if(!ctx.FRAMER&&ctx.STAGE?.stage!=='paint')return null;
  if (!ctx.FRAMER) {
    if (FRAMER_HANDED) return null; // started once and stopped (a dried layer was rewritten): the painter's frames from here on
    const prepare=(kind='frame')=>{ctx.sheet._gpu.initOptical(ctx.sheet,null);return getOpticalUnder(LOOK&&kind!=='mark'?lookOf().base:base);};
    prepare();ctx.FRAMER=createOpticalFramer({sheet:ctx.sheet,prepare,ink:INKRES,wet:WET_POST,out,outW:OUT_W,outH:OUT_H,n:N2,w,h,W2,SC,paperRGB,onFrame:(rgb,event)=>ctx.NATIVE_FILM_CAPTURE?.(rgb,event)});
    FRAMER_HANDED = true;
  }
  return ctx.FRAMER.active ? ctx.FRAMER : null;
};
// every frame and mark handed to the frame worker done, and the marks put in their places
const drainFrames = async () => {
  if (PENDING_IO.length) await Promise.all(PENDING_IO.splice(0));
  if (!ctx.FRAMER) return;
  const res = await ctx.FRAMER.drain();
  for (const r of res) { const slot = MARK_PENDING.get(r.id); if (!slot) continue; Object.assign(slot.mark, { pass: r.pass, ...r.numbers }); if (slot.last) ctx.lastPainted = r.paintedD; }
  MARK_PENDING.clear();
};
const mark = pass => {
  const F = framer();
  if (F) {
    const id = F.capture('mark'), m = { pass };
    for (const v of MARK_PENDING.values()) v.last = false;
    marks.push(m); MARK_PENDING.set(id, { mark: m, last: true }); ctx.lastPainted = null;
    F.mark(id, pass, planDensity());
    return;
  }
  for (const v of MARK_PENDING.values()) v.last = false;
  const planD = planDensity(), paintedD = sheetDensity(markPicture());
  marks.push({ pass, ...execution(planD, paintedD, w, h, gaussian) });
  ctx.lastPainted = paintedD;
};

// What each technique actually delivers, measured on scrap before anything goes on the sheet; charges scale by it.
// --waterscale: scales each technique's wash water (dry brush excepted), capped at a full load. Calibration uses the same load.
const WET = T => (T.water >= 0.3 ? Math.min(1, T.water * num('waterscale', 1)) : T.water);
// --drymix k: scales how much a wet-on-dry or glazed brush trades paint with wet paint under it (wetMix). Default 1.
const MIX = T => (T.intoWet ? T.wetMix : T.wetMix * num('drymix', 1));
// What a graded wash lays over the whole scrap and the share that ran past the swatch's edge. Each graded passage
// is charged for the whole scrap's delivery less that loss, scaled by its own open edge against the swatch's.
let GRADED_CAL = {};
// --loadedcontact 1: a loaded wash or detail brush touches all the paper under it, pits included; dry brush keeps its tooth-skip. Default 0.
const LOADED_CONTACT = num('loadedcontact', 0) > 0;
const washBridge = (T, b) => (LOADED_CONTACT && !T.name.startsWith('dry brush') ? 0 : b);
const STOCK_TECHNIQUES = [
  { name: 'wet on dry', water: 0.62, wetMix: 0.55, bridge: 0.78, bridgeSoft: 2.2, intoWet: false, passes: 1 },
  { name: 'wet on wet', water: 0.88, wetMix: 0.85, bridge: 0.98, bridgeSoft: 3, intoWet: true, passes: 1 },
  { name: 'glazed', water: 0.58, wetMix: 0.3, bridge: 0.82, bridgeSoft: 2.4, intoWet: false, passes: 1 },
  { name: 'dry brush', water: 0.22, wetMix: 0, bridge: 0.38, bridgeSoft: 1.0, intoWet: false, passes: 1 },
];
// The brush the section brush's swatch is laid with: the one that lays most of the wash plan's stroke length (its
// rounds, or a flat where lanes lay most), at its size in cells; with no wash plan, the sheet's wash flat.
const swatchBrush = () => {
  const cpm = W2 / num('sheetmm', DEFAULT_SHEET_MM), by = new Map();
  for (const l of ctx.layers ?? []) for (const sh of l.shapes ?? []) {
    if (isMarkPassage(sh)) continue;
    for (const st of Array.isArray(sh._valuePlan?.strokes) ? sh._valuePlan.strokes : []) {
      let len = 0; for (let q = 1; q < st.points.length; q++) len += Math.hypot(st.points[q][0] - st.points[q - 1][0], st.points[q][1] - st.points[q - 1][1]);
      const key = `${st.kind === 'lane' ? 'flat' : 'round'} ${st.radiusMm}`; by.set(key, (by.get(key) ?? 0) + 2 * (st.radiusMm || 1) * len);
    }
  }
  if (!by.size) return { radius: Math.min(BRUSH, 16), flat: true };
  const [kind, mm] = [...by].sort((a, b) => b[1] - a[1])[0][0].split(' ');
  return { radius: Math.max(SC, Number(mm) * cpm), flat: kind === 'flat' };
};
// (a scrap has the final painting's cells, so a pinhole is as many of them across as it is in the final)
const SWATCH_O = O.holeSpan ? { ...O, holeSpan: holeSpanAt((PB?.mmPerCell ?? num('sheetmm', DEFAULT_SHEET_MM) / W2) * w / FINAL_W) } : O;
// Every brush is tried in full mode, a look's too: a look is charged as its final will be, and the final finds its marks kept
const SWATCH_MODE = 'full';
const SWATCH_CONFIG = {gpuScrap:GPU_INFO.backend==='gpu'?GPU_SCRAP:0,paperSize:[W2,H2],PIGS:[PIGS[0]],O:SWATCH_O,PAPER_OPTS,cellMm:PB?.mmPerCell??num('sheetmm',DEFAULT_SHEET_MM)/W2,GCHUNK,BRUSH,FINAL_W,UPRIGHT,WASH_FLAT_SPLAY,NATIVE_PAINT_MODE:{mode:SWATCH_MODE},PB:Boolean(PB),brushConfig:PB?.cfg??null,w,valuePlan:Boolean(ctx.VALUE_PLAN),uniform:SPEED_UNIFORM_PAPER,coverage:SPEED_COVERAGE,WASH_SPLAT_SETTINGS,brush:swatchBrush(),channels:(INK||GRAPHITE)?SHEET_PIGS.length:0,spacing:Boolean(mmSpacingDefault(FINAL_W)),STOCK_TECHNIQUES,
 options:{gradedwash:opt('gradedwash','1'),calpipe:'0',undercover:opt('undercover','1'),underfloor:num('underfloor',.4),overlap:.15,slack:num('slack',.5),land:.06,lift:.10,washfree:num('washfree',.4),strength:num('strength',2.2),waterscale:num('waterscale',1),drymix:num('drymix',1),loadedcontact:num('loadedcontact',0)}};
const SWATCH_CACHE={dir:RUN_CACHE.dir,enabled:RUN_CACHE.enabled,code:codeHash(root,[],{dependencies:['src/painter/calibration.mjs','src/physics/brush.mjs']})};
let swatches;
const scrapSwatches=(...args)=>swatches.scrapSwatches(...args),scrapMark=(...args)=>swatches.scrapMark(...args);
const gradedReading = g => (g ? { all: g.all, escape: g.escape, edge: g.edge } : null);
const CAL_RESULT = await cachedStep({...STEP_CACHE,name:'calibration',code:SWATCH_CACHE.code,track:optTrack,inputs:SWATCH_CONFIG},async () => {
  const out = {};
  const pool=createCalibrationPool(SWATCH_CONFIG,SWATCH_CACHE);let readings;
  try{readings=await Promise.all(STOCK_TECHNIQUES.map(T=>pool.run({kind:'wash',T})));}finally{await pool.close();}
  for (const result of readings) {
    if(result.error)throw new Error(result.error.message);
    const {technique:T,plain,graded}=result.value;
    out[T.name] = chargeFactor(plain.delivered);
    console.log(`  ${T.name.padEnd(11)} delivers ${plain.delivered.toFixed(2)} of its charge, so it is charged ${out[T.name].toFixed(2)}x`);
    if (!graded) continue;
    out[`${T.name} graded`] = chargeFactor(graded.delivered);
    GRADED_CAL[`${T.name} graded`] = gradedReading(graded);
    console.log(`  ${`${T.name} graded`.padEnd(11)} delivers ${graded.delivered.toFixed(2)} of its charge, so it is charged ${out[`${T.name} graded`].toFixed(2)}x; ${(100 * graded.escape).toFixed(0)}% of what it lays runs past the swatch`);
  }
  return {CAL:out,GRADED_CAL};
});
const CAL = CAL_RESULT.value.CAL;
GRADED_CAL = CAL_RESULT.value.GRADED_CAL;
SWATCH_CONFIG.CAL=CAL;swatches=createSwatchCalibration(SWATCH_CONFIG);
// A passage whose brush load or pass count is not its stock technique's is charged from a swatch laid with its own load
// and passes (src/planner/config/instrument-cal.mjs). A value plan's shadow glaze is one pass of a 0.45-water brush; the
// stock glazed swatch is two passes at 0.58 and lays 2.5 times as much. A passage
// laid into wet is charged the same way (chargedFromOwnSwatch).
// --markswatches n: how many of a mark passage's strokes are tried on scrap, taken where its planned paint lies
// (mark-swatch.mjs representativeMarks); the passage is charged by the mean of what they lay. Default 3.
const MARK_SWATCHES = num('markswatches', 3);
// --dampchargemost k: the most a script's passage laid into wet paint is charged, as a multiple of the same instrument's
// charge on dry paper (damp-swatch.mjs dampCharge). Default 8.
const DAMP_CHARGE_MOST = num('dampchargemost', 8);
// --dampshare s: a script's passage is laid into wet paint, and charged from a swatch laid so, when at least this share
// of its cells already hold paint of its own wet sitting (damp-swatch.mjs isDampPassage). Default 0.5.
const DAMP_SHARE = num('dampshare', 0.5);
const swatchDry = (scrap, max, o, options) => physicalDry(scrap, max, o, nativeDryOptions(SWATCH_MODE, options));
const preparedSwatches=new Map();
ctx.SWATCH_PROFILE={planned:0,cached:0,preparedReads:0,unpreparedReads:0};
const prepared=(job,fallback)=>{const result=preparedSwatches.get(swatchJobKey(job));if(!result){ctx.SWATCH_PROFILE.unpreparedReads++;const t=performance.now();try{return fallback();}finally{SPEED_PROFILE?.add('painting:unprepared-swatch',performance.now()-t);}}if(result.error)throw new Error(result.error.message);ctx.SWATCH_PROFILE.preparedReads++;return result.value;};
const INSTRUMENT_CAL = createInstrumentCal({
  stock: Object.fromEntries(STOCK_TECHNIQUES.map(T => [T.name, { technique: T, cal: CAL[T.name], graded: GRADED_CAL[`${T.name} graded`] ?? null }])),
  // the scrap dries as the stock swatches do, without touching the painting's own wet-contact records
  measure: T => {
    const {plain,graded}=prepared({kind:'wash',T},()=>scrapSwatches([T],swatchDry)[0]);
    // A brush held so lightly that it touched none of its scrap says nothing of its charge. It takes its technique's own;
    // thrown as an error, one such brush among hundreds stopped the painting (Turner; Homer, H36, White Ships and Sargent on rented cards).
    if (T.sample && plain.delivered === 0 && CAL[T.name] > 0) { console.log(`  a ${T.name} brush of ${2*T.sample.radiusMm} mm touched none of its scrap (pressed to ${Math.max(...T.sample.points.map(p=>p[2]??1))}): charged as its technique is, ${CAL[T.name].toFixed(2)}x`); return { cal: CAL[T.name], graded: null }; }
    return { cal: chargeFactor(plain.delivered), graded: gradedReading(graded) };
  },
  // a mark's swatch: the mark itself on the sheet's own paper, its brush a round of its width, charged as a passage of
  // separate marks is, and read for all the paint it lays (mark-swatch.mjs readMark, mass), capped on dry marks by its
  // covered-core reading so partial-coverage marks cannot over-darken their cores. A mark of a passage laid into wet
  // paint (mark.damp) is tried over a damp wash; its reading carries what its brush took up of the wash, and
  // instrumentOf reckons the passage's own factor from both.
  measureMark: (T, mark) => {
    const job={kind:'mark',T,mark},r=prepared(job,()=>scrapMark(T,mark)),ready=preparedSwatches.get(swatchJobKey(job))?.validated;
    if(ready?.error)throw new Error(ready.error);
    const validated=ready??validateDryMark(SWATCH_CONFIG,T,mark,r);
    return { cal: validated?.cal??chargeFactor(r.mass), validatedAtLoad: Boolean(validated), applied:validated?.applied,
      trials:validated?.trials, mass:r.mass,lift:r.lift??0,delivered:r.delivered,whole:r.whole,coverage:r.coverage,covered:r.covered };
  },
  markKey,
  // a script's wash laid into wet paint: its lanes over a damp wash; what it laid of its own paint (all of it: in a wet
  // wash it runs past the swatch's square) and what it took up of the wash
  measureDamp: T => { const {plain}=prepared({kind:'damp',T},()=>scrapSwatches([T],swatchDry,{damp:true})[0]), dry = INSTRUMENT_CAL.of(T).cal; return { cal: dampCharge(plain.all, { lift: plain.lift, under: 1, dry, most: DAMP_CHARGE_MOST }).cal, delivered: plain.all, lift: plain.lift, dry }; },
  log: line => console.log(line),
});
const ownSwatch = T => chargedFromOwnSwatch(T, { instrumentOn: true, authored: false });
// a passage of separate marks (a painting script's strokes, touches and lines) is charged from a swatch of its own mark
// and a script's passage laid into paint still wet from its own sitting from a swatch laid over a damp wash, reckoned
// for the wash that lies under that passage (damp-swatch.mjs); the reading then carries damp: true
const instrumentOf = (T, sh = null) => {
  const baseT=T;
  T=washInstrument(baseT,sh);
  const active=sh??(ctx.VALUE_ACTIVE?ctx.layers.flatMap(l=>l.shapes).find(s=>s._valuePlan?.id===ctx.VALUE_ACTIVE.id):null);
  if(active?.mask && ctx.VALUE_ACTIVE?.id===active._valuePlan?.id && !active._valuePlan?.script && ctx.VALUE_PLAN?.summary?.reader!=='coarse-regions') {
    const mask=active.mask.length===N2?active.mask:Uint8Array.from({length:N2},(_,q)=>active.mask[Math.min(h-1,Math.floor(Math.floor(q/W2)/SC))*w+Math.min(w-1,Math.floor(q%W2/SC))]);
    const u=measuredUndercoat(thickness(ctx.sheet).slice(0,PIGS.length),mask);
    active._valuePlan.measuredUndercoat={grid:[W2,H2],...u};
    active._dampCharge={underShare:u.underShare,underFilm:u.underFilm};
  }
  const damp = isDampPassage(sh, DAMP_SHARE), under = damp ? underOf(sh) : 0;
  if (ownSwatch(T) && isMarkPassage(sh)) {
    const groups = representativeMarksByGroup(sh._valuePlan.strokes, MARK_SWATCHES), depth = sh._cover ?? 1;
    const allMarks = groups.flatMap(g => g.marks);
    const readList = (list, into) => { const rs = list.map(mark => INSTRUMENT_CAL.ofMark(T, { ...mark, depth, damp: into })); return { mass: rs.reduce((a, r) => a + r.mass, 0) / rs.length, validatedCal: rs.every(r=>r.validatedAtLoad)?Math.min(...rs.map(r=>r.cal)):null, lift: rs.reduce((a, r) => a + r.lift, 0) / rs.length }; };
    const calList = list => {
      const dry = readList(list, false), dryCal = !damp&&!T.intoWet?dry.validatedCal:chargeFactor(dry.mass);
      if (!(dryCal>0)) throw Error('mark group has no applied-load calibration');
      if (!damp) return { cal: dryCal, mass: dry.mass };
      const wet = readList(list, true);
      return { ...dampCharge(wet.mass, { lift: wet.lift, under, dry: dryCal, most: DAMP_CHARGE_MOST }), mass: wet.mass, lift: wet.lift, dry: dryCal, under, damp };
    };
    if (allMarks.length) try {
      const byGroup = new Map(), resolvedMarks = [];
      for (const g of groups) {
        if (!g.marks.length) continue;
        try {
          byGroup.set(g.group, calList(g.marks));
          resolvedMarks.push(...g.marks);
        } catch (err) {
          if (!/zero pigment delivery|invalid applied-load delivery|did not converge/.test(err.message)) throw err;
          // A tiny sub-millimetre median stroke can skip cold-press tooth on the
          // fixed scrap seed; retry with the longest strokes in the same radius
          // group before failing loudly.
          const alts = sh._valuePlan.strokes
            .filter(s => markRadiusGroup(s.radiusMm) === g.group)
            .sort((a, b) => (b.points?.length ?? 0) - (a.points?.length ?? 0))
            .slice(0, 4);
          let ok = null;
          for (const alt of alts) {
            const [m] = representativeMarks([alt], 1);
            if (!m) continue;
            try { ok = { res: calList([m]), mark: m }; break; } catch (e2) { if (!/zero pigment delivery|invalid applied-load delivery|did not converge/.test(e2.message)) throw e2; }
          }
          if (!ok && alts.length) {
            // If every sub-mm mark skips cold-press tooth on the fixed scrap seed,
            // widen ONLY the scrap calibration probe to >= 1.0 mm radius and >= 6 mm length
            // so it bridges paper valleys and measures true pigment delivery for this mix/paper.
            const [m] = representativeMarks([alts[0]], 1);
            if (m) {
              const pts = (m.lengthMm ?? 0) >= 3 ? m.points : [[0, 0, Math.max(m.pressure ?? 0.6, 0.65)], [6, 0, Math.max(m.pressure ?? 0.6, 0.65)]];
              const widened = { ...m, radiusMm: Math.max(m.radiusMm ?? 0, 1.0), lengthMm: Math.max(m.lengthMm ?? 0, 6), pressure: Math.max(m.pressure ?? 0.6, 0.65), points: pts };
              try { ok = { res: calList([widened]), mark: widened }; } catch (e2) { if (!/zero pigment delivery|invalid applied-load delivery|did not converge/.test(e2.message)) throw e2; }
            }
          }
          if (!ok) {
            const fallback = [...byGroup.values()].at(-1);
            if (!fallback) throw err;
            byGroup.set(g.group, fallback);
            continue;
          }
          byGroup.set(g.group, ok.res);
          resolvedMarks.push(ok.mark);
        }
      }
      const overall = groups.length === 1 ? byGroup.get(groups[0].group) : calList(resolvedMarks);
      return { graded: null, key: null, stock: false, marks: resolvedMarks.length, byGroup, ...overall };
    } catch (e) { throw new Error(`mark swatch failed for passage ${sh._valuePlan.id}: ${e.message}`, { cause: e }); }
  }
  const washGroups=ownSwatch(T)?washInstrumentsByGroup(baseT,sh):[];
  const attachWashGroups=primary=>{
    if(washGroups.length<=1)return primary;
    const byGroup=new Map();
    for(const {group,technique:Tg} of washGroups) {
      if(damp){const r=INSTRUMENT_CAL.ofDamp(Tg);byGroup.set(group,{...r,...dampCharge(r.delivered,{lift:r.lift,under,dry:r.dry,most:DAMP_CHARGE_MOST}),under,damp});}
      else byGroup.set(group,INSTRUMENT_CAL.of(Tg));
    }
    return {...primary,byGroup};
  };
  if (ownSwatch(T) && damp) { const r = INSTRUMENT_CAL.ofDamp(T); return attachWashGroups({ ...r, ...dampCharge(r.delivered, { lift: r.lift, under, dry: r.dry, most: DAMP_CHARGE_MOST }), under, damp }); }
  return ownSwatch(T) ? attachWashGroups(INSTRUMENT_CAL.of(T)) : INSTRUMENT_CAL.byName(T.name);
};
if (ctx.VALUE_PLAN) {
 const {jobs,planned}=planSwatchJobs(ctx.layers,{SC,W2,H2,w,sheetMm:num('sheetmm',DEFAULT_SHEET_MM),cover:opt('cover','1')!=='0',coverPower:1,markCount:MARK_SWATCHES,dampShare:DAMP_SHARE,splay:WASH_FLAT_SPLAY});
 ctx.SWATCH_PROFILE.planned=jobs.size;
 const started=performance.now(),pool=createCalibrationPool(SWATCH_CONFIG,SWATCH_CACHE);
 try{await Promise.all(longestFirst(jobs).map(async([key,job])=>{const result=await pool.run(job);if(result.cached)ctx.SWATCH_PROFILE.cached++;preparedSwatches.set(key,result);}));}finally{await pool.close();}
 SPEED_PROFILE?.add('setup:passage-swatches',performance.now()-started);
 // the harness has a script's brushes tried while its author reads the plan (harness/cli.mjs tryBrushes): they are kept, and nothing is painted
 if (process.env.UNPAINT_TRY_BRUSHES === '1') { console.log(`brushes tried ahead of a look: ${ctx.SWATCH_PROFILE.planned}, of them kept already ${ctx.SWATCH_PROFILE.cached}`); process.exit(0); }
 for(const T of planned.values())INSTRUMENT_CAL.of(T);
 if (ctx.layers.some(l => l._sitting)) {
   const loads = prepareStudyLoads(ctx.layers, instrumentOf);
   ctx.layers = loads.layers;
   fs.writeFileSync(path.join(out, 'study-load-sittings.json'), JSON.stringify(loads.record, null, 2));
 }
}

Object.assign(ctx, { dry, dip, dipLoad, productionDip, stroke, pencilDraw, SC, H2, N2, GFLOOR, GCHUNK, CP_MM, paper,
  ABLATE, INKRES, PEN_STATE_GATE, PEN_STATE_AUDIT, TARGET_DRAW_EDGE, sourceInkDrawing, drawingCapsFor, penDraw,
  OUT_W, OUT_H, O, GPU_INFO, base, SHADE, TONE_STAGE, render, LOOK_RES, view, picture, renderFine,
  colourTrace, traceBox, traceCells, BRUSH, UPRIGHT, highlights, expected, DCAL, TCAL,
  sheetDensity, marks, PENDING_IO, framer, drainFrames, mark, WET, MIX,
  washBridge, CAL, instrumentOf });
installNativeRecording(ctx, { opticalUnder: () => getOpticalUnder(LOOK ? lookOf().base : base), gpuPost: () => gpuPost(true) });

}
