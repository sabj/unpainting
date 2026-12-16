// The palette, pigment demand, masks and the order of the layers.
// Stage 2 of 7 of src/painter/paint-plate.mjs. The stages run in order and share one object, ctx: see the entry file.
import {materialProfile} from '../../planner/drawing/material-profiles.mjs';
import {WHITE_PAPER_RGB} from '../../planner/washes/sheet-tone.mjs';
import {preparedInkMaterial,activeInkDrawing} from '../../../harness/drawing-material.mjs';
import {boundsOf} from '../../planner/config/mask-bounds.mjs';
import {DEFAULT_SHEET_MM} from '../../physics/sheet-size.mjs';
import {resolveOutlineMedium, describeOutlineMedium} from '../../planner/drawing/outline-medium.mjs';
import {earlyDryBoundary} from '../wet-steps.mjs';
import {cachedStep, codeHash} from '../../planner/config/run-cache.mjs';
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import sharp from 'sharp';
import {pickPalette, paletteOptions} from '../../palette/palettepick.mjs';
import {widePalette} from '../../palette/palettewide.mjs';
import {BOX, boxPigment} from '../../palette/box.mjs';
import {pickPaletteGpu, widePaletteGpu} from '../../physics/gpu/palette-gpu.mjs';
import {paintGuardOptions} from '../../palette/paint-guard.mjs';
import {channelDensity} from '../../palette/pigments.mjs';
import {measureLine} from '../../planner/drawing/pencil-line.mjs';
import {components, minFilter, maxFilter} from '../../planner/config/raster.js';
import {gaussian} from '../../planner/config/density.mjs';
import {setClip as physicalSetClip, stableClipMask} from '../../physics/sheet.mjs';
import {separate} from '../../planner/drawing/inkwash.mjs';
import {finishField} from '../../planner/washes/finish.mjs';
import {pigmentPhysics} from '../../planner/washes/pigment-physics.mjs';
import {planLinework} from '../../planner/drawing/linework-plan.mjs';
import {inkCapOnScrap} from '../../planner/drawing/ink-scrap.mjs';
import {eraseWeights, eraserDabs, ERASER_MM} from '../../planner/drawing/pencil-erase.mjs';
import {planLines as planLineChoice} from '../../planner/drawing/drawing-plan.mjs';
import {preparedSourceReserves} from './prepared-source-reserves.mjs';
import {sourcePenShare} from '../../planner/drawing/pen-share.mjs';
import {inkKFromSource} from '../../planner/drawing/ink-hue.mjs';
import {loadStructuralVectors} from '../../planner/drawing/structural-guide.mjs';

export async function plan(ctx) {
const { JSONL, argv0, argv, PIPELINE, opt, num, optTrack, SPEED_PROFILE,
  root, out, INK_RECIPE, DRAWING_REGISTRATION, RUN_CACHE, holdInk, VALUE_CONFIG,
  phaseMark, w, h, n, lum, paperRGB, CODE_HASH,
  PALETTE_FROM_FILE, paletteFitStarted, AUX_GPU } = ctx;
const { rgb: STUDY_RGB } = ctx.PREPARED;
const studyPalette = ctx.PREPARED.script ? null : ctx.PREPARED.palette;
const paletteReference=studyPalette?.referenceRGB??WHITE_PAPER_RGB;
const PALETTE = (await cachedStep({ ...RUN_CACHE, name: 'palette', code: codeHash(root,[],{dependencies:['src/palette/palettepick.mjs','src/palette/palettewide.mjs','src/palette/paint-guard.mjs','src/painter/study-intake.mjs','src/painter/study-intake.mjs','src/planner/washes/sheet-tone.mjs','src/physics/gpu/palette-gpu.mjs','src/physics/gpu/palette-gpu.wgsl']}), track: optTrack, inputs: { backend: AUX_GPU ? 'gpu' : 'cpu', study: studyPalette, w, h, paperRGB, paletteReference,from: PALETTE_FROM_FILE } }, async () => {
  if (!studyPalette) {
    if (num('paintsextend',0) !== 0) throw Error('without a palette study, scripts require declared pans and --paintsextend 0');
    const keys = opt('paints','').split(',').filter(Boolean);
    if (!keys.length) throw Error('scripts and drawing-only runs require declared --paints pans');
    const pans = keys.map(key => { const p = BOX.find(p => p.key === key); if (!p) throw Error(`unknown declared paint ${key}`); return p; });
    return { pigments: pans.map(p => boxPigment(p)), monochrome: pans.length === 1, paintChroma: 0, box: { keys } };
  }
  let source = studyPalette.rgb, sw = w, sh_ = h;
  console.log(`palette: fitted to prepared input ${studyPalette.file}`);
  // Choose pans in the study's own white-paper coordinates. Adapting its
  // colours to buff here rotates warm washes toward magenta/blue; the actual
  // substrate belongs in the later optical film fit, not this colour reading.
  console.log(`palette colour reference: ${paletteReference.join('/')} (physical sheet ${paperRGB.join('/')})`);
  // --palettecells c: fit the palette on the picture resized to at most c pixels. Default 1.6 M.
  const PALETTE_CELLS = num('palettecells', 1600000);
  if (sw * sh_ > PALETTE_CELLS) {
    const f = Math.sqrt(PALETTE_CELLS / (sw * sh_)), rw = Math.max(1, Math.floor(sw * f)), rh = Math.max(1, Math.floor(sh_ * f));
    source = await sharp(Buffer.from(source.buffer, source.byteOffset, source.byteLength), { raw: { width: sw, height: sh_, channels: 3 } }).resize(rw, rh, { fit: 'fill', kernel: 'lanczos3' }).raw().toBuffer();
    console.log(`palette: fitted on the picture at ${rw}x${rh} (--palettecells ${PALETTE_CELLS})`); sw = rw; sh_ = rh;
  }
  const { palette, note } = AUX_GPU
    ? await pickPaletteGpu(AUX_GPU.device, source, sw, sh_, paletteReference, paletteOptions(opt, num))
    : pickPalette(source, sw, sh_, paletteReference, paletteOptions(opt, num));
  if (note) console.log(note);
  // --paintguard dE: check a forced box (--paints) against the painter's own pick (src/palette/paint-guard.mjs). Default 0, off.
  // --paintguardmode add|replace (default add); --paintguardmax: most paints after adding (default 8).
  // --paintsextend 0: keep a named --paints box as it is. Default 1: it gains pans only for a large hue cluster it cannot reach.
  // --palettewide 1: box paints chosen to reach the picture's local colours (src/palette/palettewide.mjs)
  if (num('palettewide', 0) > 0) {
    const wideOpts = { weight: 1, gain: 0.5, min: 3, max: 6, K: num('pwcolours', 8), keys: opt('paints', '') ? opt('paints', '').split(',') : null, add: opt('paintsadd', '') ? opt('paintsadd', '').split(',') : null, extend: num('paintsextend', 1) > 0, guard: paintGuardOptions(opt, num) };
    const wide = AUX_GPU
      ? await widePaletteGpu(AUX_GPU.device, source, sw, sh_, paletteReference, palette, wideOpts)
      : widePalette(source, sw, sh_, paletteReference, palette, wideOpts);
    console.log(wide.note);
    return wide.palette;
  }
  return palette;
})).value;
SPEED_PROFILE?.add('setup:palette-fit', performance.now() - paletteFitStarted);
// --pigphys: each pigment given a physics by its hue (src/planner/washes/pigment-physics.mjs)
// Box paints carry their published settling physics (granulation, flocculation, staining, density): pigment-physics.mjs.
const PIGS = pigmentPhysics({ pigments: PALETTE.pigments, opt, num, log: console.log });
const COLOUR_BUDGET = num('colourbudget', 0) > 0 && PIGS.length > 1;
console.log(`palette: ${PIGS.length} pigments, ${PALETTE.monochrome ? 'one fluid' : `paint chroma ${PALETTE.paintChroma.toFixed(2)}`}`);
PIGS.forEach((p, j) => console.log(`  ${j}: K ${p.K.map(v => v.toFixed(2)).join('/')}${p.name ? ` ${p.name}` : ''}`));
phaseMark('palette');

ctx.D_SOURCE = channelDensity(STUDY_RGB, n, paperRGB);
const D_AIM = ctx.D_SOURCE;
const STYLE = 0;
if (opt('accents', '0') !== '0') throw new Error('--accents was removed by the anti-cheat rules (keep-if-closer against the target)');
const LIGHT_CELLS = num('lightcells', 4);
const GOUACHE_LIGHTS = false, LIGHT_SHARE = null;
// The physical film is resolved once from the study plan's geometry in sheet.mjs.
const SOURCE_RESERVES = ctx.PREPARED.script ? null : await preparedSourceReserves({image:path.resolve(root,opt('image')),rgb:ctx.PX_SOURCE,w,h,paperRGB,num});
const SMALL = SOURCE_RESERVES?.mask ?? null;
if (SOURCE_RESERVES) console.log(`prepared source reserves: ${SOURCE_RESERVES.smallKept} small lights and ${SOURCE_RESERVES.enclosedKept} enclosed highlights`);
ctx.HOLD = null; ctx.FUR_HOLD = null;
const ART_DENSITY = () => { const pl0 = 0.2126 * paperRGB[0] + 0.7152 * paperRGB[1] + 0.0722 * paperRGB[2]; return Float32Array.from({ length: n }, (_, i) => Math.max(0, -Math.log(Math.max(0.02, Math.min(1, lum(i) / pl0))))); };
const combinedClipCache=new WeakMap();
let clipBaseSource=null, clipBaseWidth=0, clipBaseHeight=0, clipBase=null;
const setClip=(target,mask,box=null)=>{
  const excluded=target===ctx.sheet?(ctx.VALUE_PLAN?.protectedCells):null;
  if(!excluded)return physicalSetClip(target,box?stableClipMask(mask):mask);
  if(clipBaseSource!==excluded||clipBaseWidth!==target.w||clipBaseHeight!==target.h){
    clipBase=new Uint8Array(target.n);
    for(let y=0;y<target.h;y++){
      const sourceRow=Math.floor(y*h/target.h)*w, targetRow=y*target.w;
      for(let x=0;x<target.w;x++)clipBase[targetRow+x]=excluded[sourceRow+Math.floor(x*w/target.w)]?0:1;
    }
    clipBaseSource=excluded;clipBaseWidth=target.w;clipBaseHeight=target.h;
  }
  if(!mask)return physicalSetClip(target,stableClipMask(clipBase));
  const prior=combinedClipCache.get(mask);
  if(prior?.base===clipBase)return physicalSetClip(target,prior.mask);
  const combined=new Uint8Array(target.n);
  if(box){for(let y=box.y0;y<=box.y1;y++)for(let i=y*target.w+box.x0,e=y*target.w+box.x1;i<=e;i++)combined[i]=clipBase[i]&&mask[i]?1:0;}
  else if(mask instanceof Uint8Array&&mask.byteOffset%4===0&&mask.length>=target.n){
    const words=target.n>>>2,baseWords=new Uint32Array(clipBase.buffer,0,words),maskWords=new Uint32Array(mask.buffer,mask.byteOffset,words),outWords=new Uint32Array(combined.buffer,0,words);
    for(let i=0;i<words;i++){
      const v=maskWords[i];
      if((v&0xfefefefe)===0)outWords[i]=baseWords[i]&v;
      else for(let j=i*4,end=j+4;j<end;j++)combined[j]=clipBase[j]&&mask[j]?1:0;
    }
    for(let i=words*4;i<target.n;i++)combined[i]=clipBase[i]&&mask[i]?1:0;
  }else for(let i=0;i<target.n;i++)combined[i]=clipBase[i]&&mask[i]?1:0;
  // Cache only masks whose owner explicitly supplies a stable bounding box.
  if(box)combinedClipCache.set(mask,{base:clipBase,mask:combined});
  physicalSetClip(target,stableClipMask(combined));
};
const COLOUR_TRACE = num('colourtrace', 0) > 0;
// Whites are kept by masking, not by painting round them: a wash flows over the mask and leaves it clean.
const pl = 0.2126 * paperRGB[0] + 0.7152 * paperRGB[1] + 0.0722 * paperRGB[2];
ctx.SRC = new Float32Array(n);
for (let i = 0; i < n; i++) ctx.SRC[i] = Math.max(0, -Math.log(Math.max(0.02, Math.min(1, lum(i) / pl))));

// The rows and columns a passage's cells lie in, found once: the loops that walk its mask walk only these, in the same order
// (a cell outside the box is not in the mask, so it is skipped either way). Empty mask: y1 < y0.
const maskBox = (M) => {
  if (process.env.NOBOX) return { x0: 0, y0: 0, x1: w - 1, y1: h - 1 };
  return boundsOf(M, w, h);
};
const FULLBOX = { x0: 0, y0: 0, x1: w - 1, y1: h - 1 };
// --edgeclear e: share of width and height at each edge read as structureless, so a scan's mount is not grain. Default 0.
const EDGE = (() => { const e = 0, ex = Math.round(e * w), ey = Math.round(e * h); return i => { const x = i % w, y = (i / w) | 0; return x < ex || y < ey || x >= w - ex || y >= h - ey; }; })();
// the wash plan's passes (sheet.mjs) replace this before painting
ctx.layers = []; ctx.steps = 5;


// --finish f: how far each part of the sheet is carried (src/planner/washes/finish.mjs); f is the background's finish. Default 0, off.
// --mask: the subject from u2net (prepare/vision/segment.py, work/masks), used as the finish field directly.
// Where the subject is, kept apart from how far paint is carried: the ground may be carried yet is no place for ink.
ctx.SUBJECT = null;
const MASK_FINISH = await (async () => {
  const name = opt('mask', '');
  if (!name) return null;
  const file = path.resolve(root, name.includes('/') ? name : `work/masks/${name}.png`);
  if (!fs.existsSync(file)) { console.log(`mask: ${path.relative(root, file)} not found, falling back to --finish`); return null; }
  const { data, info } = await sharp(file).resize(w, h, { fit: 'fill' }).greyscale().raw().toBuffer({ resolveWithObject: true });
  const ground = num('maskground', 0), soft = Math.max(1, Math.round(num('masksoft', 0.01) * Math.min(w, h)));
  const m = gaussian(Float32Array.from({ length: info.width * info.height }, (_, i) => data[i] / 255), w, h, soft);
  const F = new Float32Array(n);
  let subj = 0;
  ctx.SUBJECT = m;
  for (let i = 0; i < n; i++) { F[i] = Math.max(m[i], ground); if (m[i] > 0.5) subj++; }
  console.log(`mask: ${path.basename(file)} as the finish field, subject ${(100 * subj / n).toFixed(1)}% of the sheet, ground carried to ${ground}`);
  return F;
})();
const FINISH_FIELD = !MASK_FINISH && num('finish', 0) > 0
  ? await (async () => {
      const { labPlanes } = await import('../../palette/colour.mjs');
      const blurred = new Uint8ClampedArray(n * 3);
      for (let c = 0; c < 3; c++) { const Bc = gaussian(Float32Array.from({ length: n }, (_, i) => ctx.px[i * 3 + c]), w, h, 3); for (let i = 0; i < n; i++) blurred[i * 3 + c] = Bc[i]; }
      return finishField(ctx.SRC, w, h, gaussian, { background: num('finish', 0), subject: num('finishsubject', 0.35), centre: 0.35, lab: labPlanes(blurred, n, paperRGB) });
    })()
  : null;
const FINISH = MASK_FINISH ?? FINISH_FIELD;

// The separator's reading of the source: which cells are pen line, which are wash. Read once; the ink's colour, the
// line budget and the gate on the pen all use it.
const SEP = (await cachedStep({...RUN_CACHE,name:'separator',code:codeHash(root,[],{dependencies:['src/planner/drawing/inkwash.mjs']}),track:optTrack,inputs:{STUDY_RGB,w,h,paperRGB}},async()=>separate(STUDY_RGB,w,h,paperRGB))).value;
// the pen-and-wash ink recipe is for pen drawings; on a brush or photo source it adds pen lines the source lacks
if (INK_RECIPE.recipe === 'wash' && opt('drawing','first') !== 'none' && 100 * SEP.stats.ink / n < 0.5) console.log(`!!! --inkrecipe wash: the target shows ${(100 * SEP.stats.ink / n).toFixed(2)}% pen line, under --penfirst ${0.5}%; the recipe is meant for pen drawings and pen-and-wash, and will draw pen lines this source may not have`);
// The pen-line share every pen or pencil choice below reads (outline medium, drawing stages, line source): one
// reading at 1200 px wide (pen-share.mjs), so --width does not change what is pen. SEP is at the run's grid.
// A run with a graphite outline, no line source and no ink plan never asks, so it skips the extra reading.
const PEN_SHARE = await sourcePenShare({ image: path.resolve(root, opt('image')), sharp });
// Removing ink from the wash target must not erase the evidence used to select finish ink.
const DRAW_DENSITY = ctx.SRC;
// The plan's line set and its linked stages (src/planner/drawing/linework-plan.mjs): the lines
// come from the drawing file, --stages cuts prep (pencil), prep ink and finish ink from that one set. Planning only, before the seal.
// --outlinemedium auto|ink|graphite|<profile>: preparatory drawing medium. graphite (default): the drawing is pencil
// unless ink is asked for (--outlinemedium ink or a plan's medium); ink is being reworked. auto is ink when the source
// shows --penfirst per cent of line or more, else graphite.
const OUTLINE_REQUESTED = opt('outlinemedium', 'graphite');
const OUTLINE = resolveOutlineMedium({ requested: ['auto', 'ink', 'graphite'].includes(OUTLINE_REQUESTED) ? OUTLINE_REQUESTED : (OUTLINE_REQUESTED === 'none' ? 'graphite' : materialProfile(OUTLINE_REQUESTED).kind), share: PEN_SHARE, threshold: 0.5 });
console.log(describeOutlineMedium(OUTLINE));
// the plan states its medium with a reason (plan drawing.reason); the subject's medium may still override it (subject-medium.mjs)
{ const d = VALUE_CONFIG?.drawing ?? PIPELINE?.drawing; if (d?.reason != null) { if (typeof d.reason !== 'string' || !d.reason.trim()) throw new Error('drawing.reason: a sentence saying why the medium'); console.log(`the plan's medium: ${d.medium ?? 'not named'}, because ${d.reason.trim()}`); } }
// planned as kneaded-eraser dabs, so painting lays a plan and reads no map made from the target
const PREP_ERASE = num('preperase', 0.85) > 0 ? eraserDabs(eraseWeights(STUDY_RGB, w, h), w, h, { tile: ERASER_MM / (num('sheetmm', DEFAULT_SHEET_MM) / w) }) : null;
const LINEWORK = await planLinework({ drawingOverride: argv0.includes('--drawing') ? argv0[argv0.lastIndexOf('--drawing')+1] : null, opt, num, argv, out, density: { D: DRAW_DENSITY, w, h }, grid: { w, h }, log: console.log,
  planLines: (ls, image) => { const skip = new Set(opt('drawingskip', '').split(',').map(r => r.trim()).filter(Boolean)); const scaled = ls.filter(g => !skip.has(g.role)).map(g => ({ ...g, length: g.length ?? g.points.reduce((a, q, k) => (k ? a + Math.hypot(q[0] - g.points[k - 1][0], q[1] - g.points[k - 1][1]) : 0), 0) })); return planLineChoice(scaled, num); } });
// Linked stages write new opening and closing files after the hold above; hold those too, so the ink flags reach the
// pens on a staged run as they do on a run with a prepared line file.
if (LINEWORK.files?.prepInk || LINEWORK.files?.finishInk) ctx.INK_LINES = (await holdInk()) ?? ctx.INK_LINES;
if (DRAWING_REGISTRATION) LINEWORK.registration = DRAWING_REGISTRATION;
fs.writeFileSync(path.join(out, 'linework.json'), JSON.stringify(LINEWORK, null, 2));
const STAGE_PLAN = LINEWORK.stages ? LINEWORK : null;
// --penfacelong e: face rule and face-detail walks read only line-shaped ink marks (longest side squared over area >= e). Default 0.
// --penfacelongmin: shortest such mark, in cells at 540 px (default 6).
let FACE_INK_CACHE = null;
const FACE_INK = () => FACE_INK_CACHE ??= (0 > 0 ? (() => {
  const { labels, areas, count } = components(SEP.ink, w, h);
  const bx0 = new Int32Array(count + 1).fill(w), by0 = new Int32Array(count + 1).fill(h), bx1 = new Int32Array(count + 1).fill(-1), by1 = new Int32Array(count + 1).fill(-1);
  for (let i = 0; i < n; i++) { const id = labels[i]; if (!id) continue; const x = i % w, y = (i - x) / w; if (x < bx0[id]) bx0[id] = x; if (x > bx1[id]) bx1[id] = x; if (y < by0[id]) by0[id] = y; if (y > by1[id]) by1[id] = y; }
  const e = 0, minLen = 6 * w / 540, keep = new Uint8Array(count + 1);
  let kept = 0;
  for (let id = 1; id <= count; id++) { const L = Math.max(bx1[id] - bx0[id], by1[id] - by0[id]) + 1; if (L >= minLen && L * L / areas[id] >= e) { keep[id] = 1; kept++; } }
  console.log(`face lines: ${kept} of ${count} marks of the reference are line-shaped`);
  const lines = new Uint8Array(labels.length); for (let i = 0; i < labels.length; i++) { const id = labels[i]; lines[i] = id && keep[id] ? 1 : 0; }
  return lines;
})() : SEP.ink);

// Ink uses a separate material profile. --inkprofile chooses it; --inkk and --inkkscale control absorption.
// --inkfast auto|1|0: 1 sets the ink before washes (waterproof); 0 keeps the material's rewetting. auto (default) is
// waterproof for black ink and soluble for sepia, as a plan's drawing.ink.waterproof defaults. --inkcolour is unused.
const REQUESTED_DRAW_MEDIUM=OUTLINE_REQUESTED==='auto'?OUTLINE.medium:OUTLINE_REQUESTED;
// precise-watercolor is the identity profile for the shaped planner; other styles scale ink and graphite by their weights
const STYLE_ON=()=>!!ctx.VALUE_PLAN?.style&&ctx.VALUE_PLAN.style.name!=='precise-watercolor';
// The pen's ink load. --closingconc f dilutes the closing pen's ink (default 1): a closing accent restates an edge over
// dried washes and should not come out darker than the darkest of them.
const INKLOAD_PLANNED=()=>(STYLE_ON()?num('inkconc',8)*ctx.VALUE_PLAN.style.ink:num('inkconc', 4))*(ctx.DRAW_STAGE==='closing'?num('closingconc',1):1);
const INKLOAD=()=>INKLOAD_PLANNED()*inkDarkCap(ctx.DRAW_STAGE);
// --inkwidthfloor f (default 0 off): no ink line is thinner than f target pixels on the sheet (the nib's widest contact
// rises to it too). --inkdamp d (0..1, default 0): the pen finds the paper at least d damp, so the line feathers a
// little, as on a sheet not yet quite dry (src/physics/pen.mjs).
// with --inkres N the floor is at most one fine cell, so the finer sheet can draw the finer line
const INK_WIDTH_FLOOR_MM=Math.min(num('inkwidthfloor',0)*(ctx.INK_LINES?.pixelMm??0), num('inkres',1)>1 ? num('sheetmm', DEFAULT_SHEET_MM)/(w*Math.round(num('inkres',1))) : Infinity), INK_DAMP=num('inkdamp',0);
if(!(INK_DAMP>=0&&INK_DAMP<=1))throw Error('--inkdamp: a dampness from 0 to 1');
if(num('inkwidthfloor',0)>0&&!ctx.INK_LINES)console.log('ink width floor: no target measured (no --image or --drawing none), so no floor');
// --inkdarkcap c (default 0 off): before each pen stage, a test line on a scrap of the same paper sets the ink load so
// the pen's line on blank paper is c times as dark (in absorbance) as the target's own lines are against what is beside
// them (src/planner/drawing/ink-scrap.mjs). It only ever thins the ink. Measured on the stage's line file; a stage with
// no file keeps its load.
const INK_DARK_CAPS={};
function inkDarkCap(stage){
 const c=num('inkdarkcap',0);if(!(c>0))return 1;
 if(INK_DARK_CAPS[stage])return INK_DARK_CAPS[stage].factor;
 const A=ctx.INK_LINES?.[stage]?.stats?.absorbance;
 if(!(A>0)){INK_DARK_CAPS[stage]={factor:1,why:'no measured target lines for this stage'};console.log(`ink dark cap, ${stage}: no measured target lines, load unchanged`);return 1;}
 const mmPerCell=(ctx.PB?.mm??num('sheetmm', DEFAULT_SHEET_MM))/ctx.W2,p=INK_PROFILE,widthMm=Math.max(INK_WIDTH_FLOOR_MM,p.widthMm[0]+(p.widthMm[1]-p.widthMm[0])*.5**p.pressureExponent);
 const r=inkCapOnScrap({targetAbsorbance:A,cap:c,conc:INKLOAD_PLANNED(),pigment:INK,mmPerCell,widthMm,pen:{damp:INK_DAMP},paperOpts:ctx.PAPER_OPTS});
 INK_DARK_CAPS[stage]={...r,target:A,widthMm,load:INKLOAD_PLANNED()};
 console.log(`ink dark cap, ${stage}: target lines ${A.toFixed(2)} absorbance against what is beside them; a ${widthMm.toFixed(2)} mm scrap line at load ${INKLOAD_PLANNED().toFixed(2)} reads ${r.before.toFixed(2)}, so the load is scaled by ${r.factor.toFixed(3)} (scrap ${r.after.toFixed(2)})`);
 fs.writeFileSync(path.join(out,'ink-dark-cap.json'),JSON.stringify(INK_DARK_CAPS,null,1)+'\n');
 return r.factor;
}
const STYLE_INK_DEFAULT='sepia-ink';
const INK_PROFILE=materialProfile(opt('inkprofile',REQUESTED_DRAW_MEDIUM.endsWith('-ink')?REQUESTED_DRAW_MEDIUM:STYLE_INK_DEFAULT));
const GRAPHITE_PROFILE=materialProfile(opt('graphiteprofile',REQUESTED_DRAW_MEDIUM.startsWith('graphite-')?REQUESTED_DRAW_MEDIUM:'graphite-HB'));
if(INK_PROFILE.kind!=='ink'||GRAPHITE_PROFILE.kind!=='graphite')throw Error('inkprofile/graphiteprofile must use the corresponding material family');
if(!['ink','graphite'].includes(opt('firstpen','ink')))materialProfile(opt('firstpen','ink'));
const OUTLINE_MEDIUM=REQUESTED_DRAW_MEDIUM;
if(!['ink','graphite','none'].includes(OUTLINE_MEDIUM))materialProfile(OUTLINE_MEDIUM);
// --inkk r,g,b overrides the profile's absorption; --inkkscale multiplies it.
const INK_K_DECLARED=opt('inkk','')?opt('inkk','').split(',').map(Number):null;
if(INK_K_DECLARED&&(INK_K_DECLARED.length!==3||INK_K_DECLARED.some(v=>!(v>0))))throw Error('--inkk needs three positive numbers');
const INK_FAST=opt('inkfast','auto')==='auto'?!INK_PROFILE.rewets:num('inkfast',0)>0;
// --inkhue source: the ink takes the hue of the target's own pen lines (src/planner/drawing/ink-hue.mjs); --inkk wins.
// --inkhuegain g (default 1): raises each channel's share of that hue to the power g, so g > 1 is browner.
if(!['profile','source'].includes(opt('inkhue','profile')))throw Error('--inkhue: profile or source');
const SOURCE_INK_HUE = opt('inkhue','profile') === 'source' && !INK_K_DECLARED
  ? inkKFromSource(ctx.PX_SOURCE, separate(ctx.PX_SOURCE,w,h,paperRGB).ink, paperRGB, INK_PROFILE.pigment.K, {gain:num('inkhuegain',1)}) : null;
if (opt('inkhue','profile') === 'source' && !INK_K_DECLARED && !SOURCE_INK_HUE) throw Error('source ink hue cannot be inferred: too few line cells');
if (SOURCE_INK_HUE) console.log(`prepared source ink hue: K ${SOURCE_INK_HUE.K.join(',')} from ${SOURCE_INK_HUE.cells} line cells`);
// Structural drawing vectors (*-vectors.json) are always loaded at plan time when --drawingfile is given,
// even when --drawing none lays zero visible ink or graphite, resolving weighed stems back to the full unweighed
// sibling/base vectors so washes and Stage 4 brushwork read the full structural lay-in while visible drawing lays weighed strokes.
const STRUCTURAL_VECTORS_META=loadStructuralVectors(opt('drawingfile',''),root);
const STRUCTURAL_VECTORS=STRUCTURAL_VECTORS_META.structuralVectors;
const STRUCTURAL_VECTORS_SHA=STRUCTURAL_VECTORS_META.structuralSha;
// An ink drawing with a pencil lay-in under it (strokes of its vectors file marked medium 'graphite') needs graphite on the
// sheet: the lay-in is laid in graphite before the ink, in the opening pen (drawing.mjs layExactVectors; from 3e27d30c)
const DRAWING_DOC=opt('drawing','first')==='none'?null:STRUCTURAL_VECTORS_META.drawingDoc;
const LAYIN_GRAPHITE=DRAWING_DOC?.medium==='ink'&&DRAWING_DOC.strokes.some(q=>q.medium==='graphite'&&!q.wash);
// A closing drawing that holds pencil strokes and says so (pencilAfterWashes: an author's own choice, harness/lines-edit.mjs)
// needs graphite on the sheet too: its pencil is laid over the dry washes (drawing.mjs layExactVectors).
const CLOSING_DOC=(()=>{const base=opt('drawinglast','');if(!base||!['last','both'].includes(opt('drawing','first')))return null;const f=(base.endsWith('-lines.json')?base.slice(0,-'-lines.json'.length):base)+'-vectors.json';return fs.existsSync(f)?JSON.parse(fs.readFileSync(f,'utf8')):null;})();
const DECLARED_INK={...INK_PROFILE.pigment,K:(INK_K_DECLARED??SOURCE_INK_HUE?.K??INK_PROFILE.pigment.K).map(v=>v*num('inkkscale',1))};
const INK_HUE=INK_K_DECLARED||SOURCE_INK_HUE?null:preparedInkMaterial(activeInkDrawing(opt('draw','1')==='0'?'none':opt('drawing','first'),DRAWING_DOC,CLOSING_DOC),paperRGB,DECLARED_INK);
if(INK_HUE)fs.writeFileSync(path.join(out,'ink-material.json'),JSON.stringify({profile:opt('inkprofile',REQUESTED_DRAW_MEDIUM.endsWith('-ink')?REQUESTED_DRAW_MEDIUM:STYLE_INK_DEFAULT),...INK_HUE},null,2));
const PENCIL_AFTER=CLOSING_DOC?.pencilAfterWashes===true&&CLOSING_DOC.strokes.some(q=>q.medium==='graphite'&&!q.wash);
const INK={...DECLARED_INK,omega:INK_FAST?60:INK_PROFILE.pigment.omega,rewets:!INK_FAST,K:INK_HUE?.K??DECLARED_INK.K};
console.log('drawing material profiles:',JSON.stringify({ink:{...INK_PROFILE,pigment:INK,rewets:INK.rewets},graphite:GRAPHITE_PROFILE}));
// --outlinemedium graphite: pen-first outlines in pencil, not ink; graphite is a neutral grey, waterproof and light.
// only on a sheet that will be drawn first (the same test as PEN_FIRST below), so a sheet washed first carries no unused pigment
const DRAWS_FIRST = opt('prep', '0') !== '0' || ['first', 'both'].includes(opt('drawing', 'first'));
// --penpencil <stage.png>: the opening drawing in dry pencil, coloured as the target stage's line (pencil-line.mjs)
const PENCIL = "" && DRAWS_FIRST ? await (async () => {
  const m = await measureLine({ file: path.resolve(root, ""), w, h, sharp, cut: num('pencilcut', 12), log: console.log });
  return { ...m, pig: {...GRAPHITE_PROFILE.pigment,strength:GRAPHITE_PROFILE.concentration} };
})() : null;
const PENCIL_STAGE = DRAWS_FIRST && num('pencilstage', 0) > 0;
const GRAPHITE_OWN = PENCIL ? (({ strength, ...pig }) => pig)(PENCIL.pig) : (STAGE_PLAN?.files.prep || OUTLINE_MEDIUM === 'graphite' || (OUTLINE_MEDIUM !== 'ink' && OUTLINE_MEDIUM !== 'none' && (OUTLINE_MEDIUM === 'none' ? materialProfile('graphite') : materialProfile(OUTLINE_MEDIUM)).kind==='graphite')) && opt('drawing', 'first') !== 'none' && DRAWS_FIRST
  ? GRAPHITE_PROFILE.pigment
  : null;
// (graphite only for an ink drawing's lay-in: LAYIN_ONLY, so nothing else in the run draws in pencil)
const LAYIN_ONLY = !GRAPHITE_OWN && ((LAYIN_GRAPHITE && DRAWS_FIRST && opt('drawing', 'first') !== 'none') || PENCIL_AFTER);
const GRAPHITE = GRAPHITE_OWN ?? (LAYIN_ONLY ? GRAPHITE_PROFILE.pigment : null);
if (LAYIN_ONLY) console.log(`pencil lay-in: ${LAYIN_GRAPHITE && DRAWS_FIRST ? DRAWING_DOC.strokes.filter(q => q.medium === 'graphite').length : 0} strokes of the ink drawing are graphite, laid before the ink${PENCIL_AFTER ? `; ${CLOSING_DOC.strokes.filter(q => q.medium === 'graphite').length} pencil strokes are laid over the dry washes` : ''}`);
// --wickfloor f: least share of a granulating paint's water-borne pigment the pores take, 0..0.9, so peaks stay pale. Default 0.
// A comma list sets it per pigment in palette order; the last value carries on, 0 leaves a pigment alone.
const WICK_FLOORS = String(opt('wickfloor', '0')).split(',').map(v => Math.min(0.9, Math.max(0, Number(v) || 0)));
const wickFloorOf = j => WICK_FLOORS[Math.min(j, WICK_FLOORS.length - 1)];
const WICK_FLOOR = Math.max(...WICK_FLOORS);
// Surface marks, coat strokes, final lights in white gouache and thin darks were planned here from the subject's fine
// detail; they failed the planted-pattern copy test and were removed in 0.4 (last at commit 49447027).
const SHEET_PIGS = [...(WICK_FLOOR > 0 ? PIGS.map((p, j) => (wickFloorOf(j) > 0 ? { ...p, wick: Math.max(wickFloorOf(j), p.wick ?? Math.max(0.05, Math.min(0.9, 1 - p.gamma))) } : p)) : PIGS), ...(INK ? [INK] : []), ...(GRAPHITE ? [GRAPHITE] : [])]; ctx.SHEET_PIGS = SHEET_PIGS;
const GRAPHITE_AT = PIGS.length + (INK ? 1 : 0);
// every brush is dipped for the wash palette; with a separate ink or accent paints on the sheet it carries none of them
ctx.DRAW_STAGE='opening';
const EARLY_DRY_VALUE=num('earlydryvalue',0);earlyDryBoundary({minValue:EARLY_DRY_VALUE,value:0,fullBoundary:false});
if(EARLY_DRY_VALUE)fs.writeFileSync(path.join(out,'early-dry-before.json'),JSON.stringify({minValue:EARLY_DRY_VALUE,scope:'completed original full numeric pan/value dry boundaries; firstwash and intentional connected wet passages unchanged',order:'ordinary physical dry before baseline idle settle, not perstroke dry',water:'original unchanged',pigment:'original requested load and planned demand unchanged'},null,2));ctx.EARLY_DRY_CAPTURED=false;
Object.assign(ctx, { PALETTE, PIGS, COLOUR_BUDGET, STYLE, D_AIM, LIGHT_CELLS, GOUACHE_LIGHTS, LIGHT_SHARE,
  SMALL, setClip, COLOUR_TRACE,
  EDGE, maskBox, FULLBOX,
  FINISH, SEP, OUTLINE, PREP_ERASE, STAGE_PLAN, FACE_INK, REQUESTED_DRAW_MEDIUM, STYLE_ON,
  INKLOAD, INK_WIDTH_FLOOR_MM, INK_DAMP, STYLE_INK_DEFAULT, INK_PROFILE, GRAPHITE_PROFILE, OUTLINE_MEDIUM, INK,
  STRUCTURAL_VECTORS, STRUCTURAL_VECTORS_SHA,
  PENCIL, PENCIL_STAGE, GRAPHITE, GRAPHITE_AT, LAYIN_ONLY,
  EARLY_DRY_VALUE });
}
