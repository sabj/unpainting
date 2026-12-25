import {makePaper} from '../physics/paper.mjs';
import {createSheet, step, dry as physicalDry, thicknessTotals} from '../physics/sheet.mjs';
import {scriptBrushOptions, scriptWaterLoad} from '../planner/script/script-brush.mjs';
import {strokeLoadCellsFor} from '../planner/config/brushes.mjs';
import {measurePaper as rawMeasurePaper} from '../planner/washes/wetdry.mjs';
import {calibrateDryMark, SWATCH, swatchMask, swatchLanes, scrapDelivery} from '../planner/config/scrap-swatch.mjs';
import {markLayout, markDelivery, markRadiusGroup, pressedRadius, isMarkPassage, representativeMarksByGroup, swatchDepth, markKey, representativeMarks, washPatch, patchDepth} from '../planner/washes/mark-swatch.mjs';
import {dampScrap, liftShare, DAMP_CHANNEL, isDampPassage} from '../planner/config/damp-swatch.mjs';
import {createBrush as rawBrush, dip as rawDip, stroke as rawStroke, candidateContact as rawContact, thirsty, setWashSplat} from '../physics/brush.mjs';
import {washPaths, brushedWashPaths, sweepCover, footprintSpread, containPaths, setSweepIntervals} from '../physics/wash.mjs';
import {distanceToZero} from '../planner/config/raster.js';
import {LANE_OVERLAP, FLAT_OVERLAP} from '../planner/washes/wash-strokes.mjs';
import {painterBrushOptions, isSection} from './stages/painter-brush.mjs';
import {dabSpacingFactor} from '../planner/config/look-scale.mjs';
import {nativeDryOptions} from './runtime.mjs';
import {prepareWetBed, layIntoWetBed, waitBesideDamp} from './wet-steps.mjs';
import {Worker,MessageChannel,receiveMessageOnPort} from 'node:worker_threads';
import {availableParallelism} from 'node:os';
import {valueTechnique} from '../planner/config/value-shared.mjs';
import {instrumentKey, swatchTechnique, chargedFromOwnSwatch} from '../planner/config/instrument-cal.mjs';
import {scriptStrokePaths} from '../planner/script/script-stroke-paths.mjs';
import {contactSweeps, countedPressed} from '../planner/washes/cover-width.mjs';
import {inputHash,cachedStepSync} from '../planner/config/run-cache.mjs';
import {TUFT} from '../physics/tuft-section.mjs';
import {attachGpu} from '../physics/gpu/link.mjs';

/** From this many cells a wet mark's scrap is held by the GPU engine the painting itself is stepped by; a third as many when
 *  a damp wash is laid under the mark first, which is most of its work. The two readings of a mark lie within about 1%. */
export const GPU_SCRAP = 40000;
const scrapMm = config => (config.PAPER_OPTS.mmPerCell ?? config.cellMm ?? 0) * config.w / config.FINAL_W;
const layoutOf = (config, mark) => markLayout(mark, scrapMm(config), mark.washSample ? { scale: config.PAPER_OPTS.scale ?? 1 } : undefined);
/** Is this mark tried on the GPU? `L`: its layout. One that is dried on its scrap, a patch or a separate mark, takes the
 *  processor far longer than one read as the brush lifts. */
const onGpuScrap = (config, T, mark, L) => config.gpuScrap > 0 && L.width * L.height >= config.gpuScrap / (!mark.washSample || mark.patch ? 2.5 : mark.damp ? 3 : T.intoWet ? 1 : 0);
/** The same of a pool's job, before it is given to a worker. */
const wantsGpu = (config, { kind, T, mark }) => { const m = mark ?? T.sample; return config.gpuScrap > 0 && Boolean(m) && onGpuScrap(config, T, { ...m, damp: m.damp || kind === 'damp' }, layoutOf(config, m)); };
/**
 * What a trial mark's reading depends on, for its place in the cache. A mark is tried at the final painting's cell size
 * on a scrap of its own, so it reads the same for a look at half size, a look at a box and the final. The sheet's cells
 * and the plan's commonest brush are left out; a scrap wider than the sheet is spaced as the sheet is, so it keeps them.
 */
export function swatchInputs(config, job) {
  const mark = job.mark ?? job.T?.sample;
  if (!mark) return { config, job };
  const { brush, BRUSH, GCHUNK, w, cellMm, paperSize, CAL, STOCK_TECHNIQUES, PAPER_OPTS, ...own } = config;
  const { mmPerCell, coldPress, ...paper } = PAPER_OPTS, { mmPerCell: _, ...relief } = coldPress ?? {}, damp = mark.damp || job.kind === 'damp';
  return { job, config: { ...own, paper, relief: coldPress ? relief : null, cellMm: +scrapMm(config).toFixed(6),
    ...(layoutOf(config, mark).width >= w ? { w } : {}),
    // a mark laid into damp paint has a stock wash under it
    ...(damp ? { under: CAL?.['wet on wet'], wash: STOCK_TECHNIQUES?.find(T => T.name === 'wet on wet') } : {}) } };
}
const onGpu = (scrap, O) => { attachGpu(scrap, O, { mode: 'on', log: () => {}, worker: idleGpu }); idleGpu = null; return scrap; };
/** Take the scrap off again. The GPU thread is kept for this thread's next one: starting one takes longer than a mark does. */
const offGpu = scrap => { idleGpu = scrap._gpu.release(); };
let idleGpu = null;


/** A mixed-size passage needs the reading of the instrument that will actually execute this stroke. */
export function groupCalibration(reading, group) {
  const r = reading?.byGroup?.get(group);
  if (!(r?.cal > 0) || !Number.isFinite(r.cal)) throw Error(`mark calibration: missing or invalid brush group ${group}`);
  return r.cal;
}
export function markCalibration(reading, radiusMm) {
  if (!(radiusMm > 0) || !Number.isFinite(radiusMm)) throw Error('mark calibration: stroke has no finite positive brush radius');
  return groupCalibration(reading, markRadiusGroup(radiusMm));
}

export function createSwatchCalibration(config) {
 const {PIGS,O,PAPER_OPTS,GCHUNK,BRUSH,FINAL_W,UPRIGHT,WASH_FLAT_SPLAY,NATIVE_PAINT_MODE,PB,w,valuePlan,brush,channels,options,spacing,CAL={},STOCK_TECHNIQUES}=config;
 const opt=(key,fallback)=>options[key]??fallback, num=(key,fallback)=>Number(opt(key,fallback));
 setSweepIntervals(config.coverage);setWashSplat(config.WASH_SPLAT_SETTINGS?.enabled,{water:config.WASH_SPLAT_SETTINGS?.water??2});
 const measurePaper=(target,cells,options={})=>rawMeasurePaper(target,cells,{uniform:config.uniform,...options});
 const swatchBrush=()=>brush;
 let gpuHeld=false;
 const WET=T=>T.water>=0.3?Math.min(1,T.water*num('waterscale',1)):T.water;
 const MIX=T=>T.intoWet?T.wetMix:T.wetMix*num('drymix',1);
 const washBridge=(T,b)=>num('loadedcontact',0)>0&&!T.name.startsWith('dry brush')?0:b;
 const createBrush=o=>rawBrush(painterBrushOptions(o));
 // on a scrap the GPU holds the brush carries the scrap's one paint: its kernel wants as many as the sheet has
 const dip=(b,o)=>rawDip(b,!gpuHeld&&channels>o.conc.length?{...o,conc:[...o.conc,...new Array(channels-o.conc.length).fill(0)]}:o);
 const dab=(o,t)=>spacing?{...o,spacing:(o?.spacing??0.7)*dabSpacingFactor({width:w,finalWidth:FINAL_W,onSheet:!t||t.w>=w})}:o;
 const stroke=(b,t,p,o)=>rawStroke(b,t,p,dab(o,t));
 const candidateContact=(b,t,p,o)=>rawContact(b,t,p,dab(o,t));
const section = isSection(painterBrushOptions({}));
const scrapSwatches = (techniques, drySwatch = (scrap,max,o,options)=>physicalDry(scrap,max,o,nativeDryOptions(NATIVE_PAINT_MODE.mode,options)), { damp = false } = {}) => {
  const { want } = SWATCH;
  const CHUNK = opt('gradedwash', '1') !== '0' && !(section && PB) ? Math.max(2, Math.round(GCHUNK)) : 0;
  const layout = (lap = null, roundWash = false, radiusMm = null, pressure = null) => {
    const mask = swatchMask(), { width: SW, height: SH } = SWATCH;
    if (section) {
      const sheetMm = PAPER_OPTS.mmPerCell ?? config.cellMm ?? 0;
      if(radiusMm>0&&!(sheetMm>0))throw Error('round wash calibration needs the physical sheet cell size');
      const brush = radiusMm>0?{radius:radiusMm/sheetMm,flat:false}:swatchBrush(), mm = radiusMm>0?sheetMm:sheetMm > 0 ? Math.max(sheetMm * w / FINAL_W, 32 * brush.radius * sheetMm / (SWATCH.x1 - SWATCH.x0)) : 0;
      const radius = mm > 0 ? brush.radius * sheetMm / mm : brush.radius, flat = roundWash ? false : brush.flat;
      const contactRadius=pressure>0&&!flat?pressedRadius(radius,pressure):radius;
      const paths = swatchLanes(contactRadius, { overlap: lap ?? (flat ? FLAT_OVERLAP : LANE_OVERLAP) });
      if(pressure>0)for(const path of paths)for(const point of path){point.p=pressure;point.r=radius;}
      const counted=pressure>0?paths.map(path=>path.map(p=>({...p,r:contactRadius}))):paths;
      const cover = sweepCover(counted, mask, SW, SH);
      if (!(cover > 0)) throw Error('wash swatch: no contact in measurement area');
      const under = opt('undercover', '1') !== '0' ? 1 / Math.min(1, cover) : 1;
      const spread = Math.max(1, footprintSpread(counted, mask, SW, SH));
      return { mask, paths, bedPaths: washPaths(mask, SW, SH, { pad: 1.5, minRadius: 1, minLength: 3 }), flat, under: under / Math.max(1, cover) / spread,
        paperOptions: mm > 0 ? { ...PAPER_OPTS, seed: 5, mmPerCell: mm, ...(PAPER_OPTS.coldPress ? { coldPress: { ...PAPER_OPTS.coldPress, mmPerCell: mm } } : {}) } : null };
    }
    let paths = washPaths(mask, SW, SH, { pad: 1.5, minRadius: 1, minLength: 3 });
    if (opt('calpipe', '0') !== '0') {
      const lanes = brushedWashPaths(mask, SW, SH, { pad: 1.5, minRadius: 1, minLength: 3, maxRadius: Math.min(BRUSH, 16), seed: 17, overlap: num('overlap', 0.15) });
      paths = containPaths(lanes, distanceToZero(mask, SW, SH), SW, SH, { minRadius: 0.8, minLength: 2, slack: num('slack', 0.5) }).map(pts => {
        const total = pts.reduce((a, q, i) => a + (i ? Math.hypot(q.x - pts[i - 1].x, q.y - pts[i - 1].y) : 0), 0) || 1;
        let run = 0;
        return pts.map((q, i) => { if (i) run += Math.hypot(q.x - pts[i - 1].x, q.y - pts[i - 1].y); const u = run / total;
          return { ...q, p: Math.max(0.18, Math.min(1, (0.72 + 0.28 * Math.sin(Math.PI * u)) * Math.min(Math.min(1, u / num('land', 0.06)), Math.min(1, (1 - u) / num('lift', 0.10))))) }; });
      });
    }
    const under = opt('calpipe', '0') !== '0' && opt('undercover', '1') !== '0' ? 1 / Math.max(num('underfloor', 0.4), Math.min(1, sweepCover(paths, mask, SW, SH))) : 1;
    return { mask, paths, under, flat: true };
  };
  const plainSquare = layout(), lapped = new Map(), squareOf = T => {
    if (!section || (!Number.isFinite(T?.lap) && !T?.roundWash && !T?.radiusMm)) return plainSquare;
    const key = `${Number.isFinite(T?.lap) ? T.lap : 'std'}|${T?.roundWash ? 'round' : 'std'}|${T?.radiusMm}|${T?.pressure}`;
    if (!lapped.has(key)) lapped.set(key, layout(Number.isFinite(T?.lap) ? T.lap : null, Boolean(T?.roundWash),T?.radiusMm,T?.pressure));
    return lapped.get(key);
  };
  const paintOpts = (r, T, sq = squareOf(T)) => ({ flat: sq.flat, radius: r, bristles: Math.max(12, Math.ceil(r * 2)), capacity: 100, belly: 12, feed: 0.4, give: 0.9, free: num('washfree', 0.4), film: 0.25, splay: WASH_FLAT_SPLAY, stiffness: 8, wetMix: MIX(T), bridge: washBridge(T, T.bridge), bridgeSoft: T.bridgeSoft, seed: 11 });
  const contactOf = (scrap, pts, r, T, sq) => { const b = createBrush(paintOpts(r, T, sq)); rawDip(b, { water: WET(T), conc: [0] }); const c = candidateContact(b, scrap, pts, { upright: UPRIGHT, clip: null, neighborRadius: 0, includeTouched: false }); return c.cells.filter(i => c.primaryMask[i]); };
  const prepareBedFor = sq => valuePlan ? (scrap, pts, r, T, _lane, cells = contactOf(scrap, pts, r, T, sq)) => prepareWetBed({ settings: paintOpts(r, T, sq), bristles: Math.max(12, Math.ceil(r * 2)), seed: 911, pigments: scrap.K, target: scrap, points: pts, prepOpts: { upright: UPRIGHT, lift: false },
    observe: () => measurePaper(scrap, cells, { uniform: false }), gate: () => measurePaper(scrap, cells, { stats: 'gate' }), advance: () => step(scrap, { ...O, dt: 2 }), createBrush, dip, thirsty, stroke }) : null;
  const settle = valuePlan ? (scrap, cells) => { const observe = () => measurePaper(scrap, cells, { uniform: false }); layIntoWetBed({ paper: observe(), observe, step: o => step(scrap, o), O, info: { scrap: 'wet on wet swatch', cells: cells.length } }); } : null;
  const envOf = (sq = plainSquare) => { const { under, flat: _flat, paperOptions, ...lanes } = sq; return { ...lanes, pigment: PIGS[0], physics: O, paperOptions: paperOptions ?? { ...PAPER_OPTS, seed: 5 }, charge: want * num('strength', 2.2) * under, upright: UPRIGHT, water: WET, dip, stroke, step, dry: drySwatch, settle,
    waterBrush: r => createBrush({ flat: sq.flat, radius: r, bristles: Math.max(12, Math.ceil(r * 2)), capacity: 100, belly: 12, feed: 0.4, give: 0.9, free: 0.4, film: 0.25, seed: 5 }),
    paintBrush: (r, T) => createBrush(paintOpts(r, T, sq)), prepareBed: prepareBedFor(sq) }; };
  return techniques.map(T => {
    if(T.sample){
      // The sample's complete gesture carries its real landing, pressure
      // changes, turns and finite reloads. Sum conserved pigment mass; a dry
      // cannot change that sum, so there is no need to dry this scrap merely
      // to measure how much the instrument released.
      const r=scrapMark(T,{...T.sample,damp});
      // a patch is read for the film its overlapping lanes leave where they reach (mark-swatch.mjs washPatch)
      if(T.sample.patch)return {technique:T,plain:{delivered:r.covered,all:r.covered,escape:0,edge:null,lift:0},graded:null};
      const plain={delivered:r.mass,all:r.mass,escape:1-r.whole/r.mass,edge:null,lift:r.lift??0,...(r.nativeFootprintCells?{nativeFootprintCells:r.nativeFootprintCells}: {}),...(r.executionPaperSample?{executionPaperSample:true}:{})};
      return {technique:T,plain,graded:null};
    }
    const env = envOf(squareOf(T));
    if (damp) {
      const scrap = dampScrap({ pigment: env.pigment, paperOptions: env.paperOptions, wait: dampWait,
        lay: under => scrapDelivery(DAMP_WASH(), { ...env, charge: env.charge * CAL['wet on wet'], scrap: under, channel: DAMP_CHANNEL.under, finish: false }) });
      const before = thicknessTotals(scrap)[DAMP_CHANNEL.under], plain = scrapDelivery({ ...T, intoWet: false }, { ...env, scrap, channel: DAMP_CHANNEL.own });
      return { technique: T, plain: { ...plain, lift: liftShare(before, thicknessTotals(scrap)[DAMP_CHANNEL.under]) }, graded: null };
    }
    return { technique: T, plain: scrapDelivery(T, env), graded: CHUNK ? scrapDelivery({ ...T, name: `${T.name} graded`, chunk: CHUNK }, env) : null };
  });
};
const DAMP_WASH = () => STOCK_TECHNIQUES.find(T => T.name === 'wet on wet');
const dampWait = (scrap, cells) => waitBesideDamp({ observe: () => measurePaper(scrap, cells, { uniform: false }), step: o => step(scrap, o), O });
const scrapMark = (T, mark) => {
  const sheetMm = PAPER_OPTS.mmPerCell ?? config.cellMm ?? 0, L = markLayout(mark, sheetMm * w / FINAL_W,mark.washSample?{scale:PAPER_OPTS.scale??1}:undefined), cfg = config.brushConfig;
  const loadCells = PB && cfg ? r => strokeLoadCellsFor(cfg, mark.kit, r, L.mm, T.name) : null;
  const opts = (r, T) => ({ flat: Boolean(mark.flat), radius: r, bristles: Math.max(12, Math.ceil(r * 2)), capacity: 100, belly: 12, feed: 0.4, give: 0.9, free: num('washfree', 0.4), film: 0.25, splay: WASH_FLAT_SPLAY, stiffness: 8, wetMix: MIX(T), bridge: washBridge(T, T.bridge), bridgeSoft: T.bridgeSoft, seed: mark.seed ?? 11, variety:mark.variety, ...scriptBrushOptions(mark.kit, r, cfg), ...(mark.angle != null ? { bladeAngle: mark.angle } : {}) });
  const contactOf = (scrap, pts, r, T) => { const b = createBrush(opts(r, T)); rawDip(b, { water: WET(T), conc: [0] }); const c = candidateContact(b, scrap, pts, { upright: UPRIGHT, clip: null, neighborRadius: 0, includeTouched: false }); return c.cells.filter(i => c.primaryMask[i]); };
  const prepareBed = (scrap, pts0, r0, T) => { const r = Math.max(2 * r0, 6), pts = pts0.map(q => ({ ...q, r, p: 1 })), cells = contactOf(scrap, pts, r, T);
    return prepareWetBed({ settings: opts(r, T), bristles: Math.max(12, Math.ceil(r * 2)), seed: 911, pigments: scrap.K, target: scrap, points: pts, prepOpts: { upright: UPRIGHT, lift: false },
    observe: () => measurePaper(scrap, cells, { uniform: false }), gate: () => measurePaper(scrap, cells, { stats: 'gate' }), advance: () => step(scrap, { ...O, dt: 2 }), createBrush, dip, thirsty, stroke }); };
  const settle = (scrap, cells) => { const observe = () => measurePaper(scrap, cells, { uniform: false }); layIntoWetBed({ paper: observe(), observe, step: o => step(scrap, o), O, info: { scrap: 'wet on wet mark swatch', cells: cells.length } }); };
  const env = { width: L.width, height: L.height, native: L.native, loadCells: L.native ? loadCells : null, pigment: PIGS[0], physics: O, paperOptions: { ...PAPER_OPTS, seed: 5, mmPerCell: L.mm, ...(PAPER_OPTS.coldPress ? { coldPress: { ...PAPER_OPTS.coldPress, mmPerCell: L.mm } } : {}) },
    upright: mark.held === 'fixed' ? true : UPRIGHT, water: T => scriptWaterLoad(WET(T), mark, PB), dip, stroke, step, settle, prepareBed, settled: !mark.washSample || Boolean(mark.patch),
    dry: mark.washSample ? ()=>{} : (scrap, max, o, options) => physicalDry(scrap, max, o, nativeDryOptions(NATIVE_PAINT_MODE.mode, options)), paintBrush: (r, T) => createBrush(opts(r, T)) };
  if(mark.washSample&&!L.mask.some(Boolean)){
    // A sub-cell point can fall between every centre used by the geometric
    // disc estimate. Measure the same brush's real native contact instead of
    // declaring that the physical stroke has no footprint or aborting its plate.
    L.mask=null;
  }
  const measured=r=>{if(r.nativeFootprintCells)console.log(`native point swatch: geometric footprint unresolved; measured ${r.nativeFootprintCells} deposited native cells (${mark.radiusMm}mm radius)`);return r;};
  const washMask = () => L.native ? Uint8Array.from({ length: L.width * L.height }, (_, i) => i % L.width >= 4 && i % L.width < L.width - 4 && i / L.width >= 4 && i / L.width < L.height - 4 ? 1 : 0) : swatchMask();
  const washLanes = () => L.native ? Array.from({ length: Math.max(1, Math.ceil((L.height - 8) / 6)) }, (_, i) => [{ x: 4, y: 7 + 6 * i, r: 4, p: 0.8 }, { x: L.width - 4, y: 7 + 6 * i, r: 4, p: 0.8 }]) : swatchLanes((SWATCH.x1 - SWATCH.x0) / 16);
  const gpu = onGpuScrap(config, T, mark, L);
  let held = null; const hold = scrap => { if (!gpu) return scrap; gpuHeld = true; return held = onGpu(scrap, O); };
  try {
  const scrap = mark.damp ? dampScrap({ width: L.width, height: L.height, hold, mask: L.native ? washMask() : null, pigment: env.pigment, paperOptions: env.paperOptions, wait: dampWait,
    lay: under => { const mask = washMask(), paths = washLanes(); scrapDelivery(DAMP_WASH(), { ...env, mask, paths, charge: SWATCH.want * num('strength', 2.2) * CAL['wet on wet'] / Math.max(1, sweepCover(paths, mask, L.width ?? SWATCH.width, L.height ?? SWATCH.height)), scrap: under, channel: DAMP_CHANNEL.under, finish: false }); } }) : null;
  if (!scrap) {
    let reading;
    const wide = gpu ? hold(createSheet(makePaper(L.width, L.height, env.paperOptions), [env.pigment])) : null;
    try { reading=markDelivery(T,{...env,...(wide?{scrap:wide}:{}),mask:L.mask,paths:L.paths,charge:SWATCH.want*num('strength',2.2)/L.cover}); }
    catch(error){if(!mark.washSample||!mark.origin||!config.paperSize||!error.message.includes('no footprint'))throw error;}
    if(reading?.mass>0||!mark.washSample||!mark.origin||!config.paperSize)return measured(reading);
    // A point-scale scrap must not move a live contact onto different tooth.
    // Retry the same submitted gesture on an integer crop of its execution
    // paper, retaining native relief, heading, phase and the real sheet edge.
    const [sw,sh]=config.paperSize,full=makePaper(sw,sh,PAPER_OPTS);
    const dx=Math.round(mark.origin[0]/L.mm-L.paths[0][0].x),dy=Math.round(mark.origin[1]/L.mm-L.paths[0][0].y);
    const x0=Math.max(0,dx),y0=Math.max(0,dy),width=Math.min(sw,dx+L.width)-x0,height=Math.min(sh,dy+L.height)-y0;
    if(!(width>0&&height>0))throw Error('wash sample is outside execution paper');
    const paper={...full,w:width,h:height,n:width*height};
    for(const [key,v]of Object.entries(full))if(ArrayBuffer.isView(v)&&v.length===sw*sh){const a=new v.constructor(width*height);for(let y=0;y<height;y++)a.set(v.subarray((y+y0)*sw+x0,(y+y0)*sw+x0+width),y*width);paper[key]=a;}
    const paths=L.paths.map(path=>path.map(p=>({...p,x:p.x+dx-x0,y:p.y+dy-y0})));
    const native=createSheet(paper,[env.pigment]);
    reading=markDelivery(T,{...env,scrap:native,width,height,mask:null,paths,charge:SWATCH.want*num('strength',2.2)/L.cover});
    if(!(reading.mass>0))throw Error('submitted wash touch deposits no pigment on execution paper');
    return measured({...reading,executionPaperSample:true});
  }
  const before = thicknessTotals(scrap)[DAMP_CHANNEL.under], r = markDelivery({ ...T, intoWet: false }, { ...env, mask: L.mask, paths: L.paths, charge: SWATCH.want * num('strength', 2.2) / L.cover, scrap, channel: DAMP_CHANNEL.own });
  return measured({ ...r, lift: liftShare(before, thicknessTotals(scrap)[DAMP_CHANNEL.under], (L.mask?.reduce((a, v) => a + v, 0)??r.nativeFootprintCells) / ((SWATCH.x1 - SWATCH.x0) * (SWATCH.y1 - SWATCH.y0))) });
  } finally { gpuHeld = false; if (held?._gpu) offGpu(held); }
};
 return {scrapSwatches,scrapMark};
}


/** A dry mark is charged at the load it is really laid with (scrap-swatch.mjs calibrateDryMark): fresh scraps, each laid
 *  at the last one's factor, until the core is under its limit. Null for a mark laid into wet. `first`: the mark's own reading. */
export function validateDryMark(config, T, mark, first) {
  if (mark.damp || T.intoWet) return null;
  return calibrateDryMark(factor => createSwatchCalibration({ ...config, options: { ...config.options, strength: config.options.strength * factor } }).scrapMark(T, mark), first);
}

const noReads={start(){},stop(){return [];},current(){return null;},replay(){}},NOT_KEPT=Symbol('not kept');
/** One job's reading, from the cache or tried now. `keptOnly`: from the cache or null. */
export function trySwatch(swatches, config, cache, job, { keptOnly = false, log = console.log } = {}) {
 const lay=()=>{
  if(keptOnly)throw NOT_KEPT;
  if(job.kind!=='mark')return {reading:swatches.scrapSwatches([job.T],undefined,{damp:job.kind==='damp'})[0]};
  // a mark whose trials fail is the painter's to deal with (it tries its passage's longer strokes): the reason goes back with the reading
  const reading=swatches.scrapMark(job.T,job.mark);let validated=null;
  try{validated=validateDryMark(config,job.T,job.mark,reading);}catch(error){validated={error:error.message};}
  return {reading,...(validated?{validated}:{})};
 };
 const step=inputs=>cachedStepSync({...cache,track:noReads,log,name:'passage-swatch',inputs},lay);
 try{
  let result=step(swatchInputs(config,job));
  // a touch too small for a scrap was tried on this sheet's own paper: another sheet's is another reading
  const {reading:read}=result.value;
  if((read?.executionPaperSample??read?.plain?.executionPaperSample)&&result.cached)result=step({config,job});
  return {value:result.value.reading,...(result.value.validated?{validated:result.value.validated}:{}),cached:result.cached};
 }catch(error){if(error===NOT_KEPT)return null;return {error:{message:error.message,stack:error.stack}};}
}

// Marks for the GPU go to this many workers: more only wait on it, and the processor's marks behind them
const GPU_WORKERS = 3, POOL_SIZE = () => Math.max(1, Math.min(12, availableParallelism() - 2)), WORKER = new URL('./calibration-worker.mjs', import.meta.url);
/**
 * Trial marks tried while the painting is under way. Workers take `jobs` ([key, job], in the order the washes come), and
 * `read(key)` waits for the one it is asked for. A mark reads the same whenever it is tried, so nothing else changes.
 * The painter blocks its own thread between brushstrokes, so jobs are handed out by a shared count and results are taken
 * off their ports by hand; neither needs its event loop. A mark no worker brings within `patience` ms is left to the caller.
 */
export function swatchesAhead(config, cache, jobs, { size = POOL_SIZE(), patience = 120000 } = {}) {
 const results=new Map(),own=createSwatchCalibration(config),left=[];let kept=0;
 for(const [key,job] of jobs){const r=trySwatch(own,config,cache,job,{keptOnly:true,log:()=>{}});if(r){results.set(key,r);if(r.cached)kept++;}else left.push([key,job]);}
 const list=[[],[]];for(const j of left)list[wantsGpu(config,j[1])?0:1].push(j);
 const turn=new Int32Array(new SharedArrayBuffer(12)),names=new Set(left.map(([key])=>key)),slots=[];
 const gpuWorkers=Math.min(GPU_WORKERS,size,list[0].length),most=[gpuWorkers,Math.min(size-gpuWorkers,list[1].length)];
 for(const gpu of [true,false])for(let i=0;i<most[gpu?0:1];i++){
  const {port1,port2}=new MessageChannel(),worker=new Worker(WORKER,{workerData:{config,cache,list,turn,gpu,port:port2},transferList:[port2],execArgv:[],stdout:true});
  worker.stdout.resume();worker.on('error',()=>{});worker.unref();port1.unref();slots.push({worker,port:port1});
 }
 const close=()=>{for(const {worker,port} of slots.splice(0)){port.close();worker.terminate();}};
 const drain=()=>{for(const {port} of slots)for(let m;(m=receiveMessageOnPort(port));)results.set(m.message.key,m.message.result);if(slots.length&&results.size>=jobs.length)close();};
 let waited=0;
 return {
  size:jobs.length,kept,get waited(){return waited;},
  read(key){
   if(!results.has(key)&&names.has(key)&&slots.length){
    const t=performance.now();
    for(let last=t,seen=Atomics.load(turn,2);;){drain();if(results.has(key))break;
     Atomics.wait(turn,2,seen,Math.min(1000,patience));const now=Atomics.load(turn,2);if(now!==seen){seen=now;last=performance.now();}else if(performance.now()-last>patience)break;}
    waited+=performance.now()-t;
   }
   return results.get(key)??null;
  },
  close,
 };
}
export function createCalibrationPool(config, cache, size = POOL_SIZE()) {
 const workers=[],queue=[],gpuQueue=[];let failed=null,closed=false;
 const gpuWorkers=Math.min(GPU_WORKERS,size);
 const fail=error=>{failed=error;for(const slot of workers){slot.job?.reject(error);slot.job=null;}for(const job of [...queue.splice(0),...gpuQueue.splice(0)])job.reject(error);};
 // the GPU's workers take the processor's marks when the GPU has none left
 const next=slot=>slot.gpu&&gpuQueue.length?gpuQueue.shift():queue.shift();
 const dispatch=slot=>{if(slot.job||failed||closed)return;const job=next(slot);if(!job)return;slot.job=job;slot.worker.postMessage(job.input);};
 const start=gpu=>{
  const slot={gpu,worker:new Worker(WORKER,{workerData:{config,cache},execArgv:[],stdout:true}),job:null};
  slot.worker.stdout.resume();
  slot.worker.on('message',result=>{const job=slot.job;slot.job=null;if(result.error)job.resolve({error:result.error});else job.resolve({value:result.value,...(result.validated?{validated:result.validated}:{}),cached:result.cached});dispatch(slot);});
  slot.worker.on('error',fail);slot.worker.on('exit',code=>{if(!closed)fail(new Error(`calibration worker exited (${code})`));});workers.push(slot);return slot;
 };
 return {
  run(input){if(closed||failed)return Promise.reject(failed??new Error('calibration pool closed'));return new Promise((resolve,reject)=>{
   const gpu=wantsGpu(config,input),of=workers.filter(s=>s.gpu===gpu),most=gpu?gpuWorkers:Math.max(1,size-gpuWorkers);
   (gpu?gpuQueue:queue).push({input,resolve,reject});let slot=of.find(s=>!s.job);if(!slot&&of.length<most)slot=start(gpu);if(slot)dispatch(slot);});},
  async close(){closed=true;fail(new Error('calibration pool closed'));await Promise.all(workers.map(s=>s.worker.terminate()));},
 };
}


/** About how long a job takes beside another: its brush's reach along its path, a bed to wet first, a damp wash to lay under it. */
const jobSize=({kind,T,mark})=>{const m=mark??T.sample;return (m?(m.lengthMm+4*m.radiusMm)*(m.radiusMm+2)*(m.patch?4:1):400)*(T.intoWet?4:1)*(kind==='damp'||m?.damp?6:1);};
/** Jobs in the order a pool should take them: the longest first, so none is left running alone at the end. */
export const longestFirst=jobs=>[...jobs].sort((a,b)=>jobSize(b[1])-jobSize(a[1]));

export const swatchJob=job=>({...job,T:swatchTechnique(job.T),...(job.mark?{mark:{...job.mark,depth:swatchDepth(job.mark.depth)}}:{})});
export const swatchJobKey=job=>{job=swatchJob(job);return job.kind==='mark'?`mark|${instrumentKey(job.T)}|${markKey(job.mark)}`:inputHash(job);};
/** How many of a wash's lanes lie over each cell of it, counted as the painter counts the overlap it divides the charge by
 *  (paint.mjs coverPaths): a script's at the brush's full width, Auto's rounds at the width they are pressed to. */
function washDepth(sh,{SC,W2,H2,w,sheetMm,splay}) {
  const paths=scriptStrokePaths(sh._valuePlan.strokes,{scale:SC,cellsPerMm:W2/sheetMm,splay});
  const script=Boolean(sh._valuePlan.script),strokes=sh._valuePlan.strokes;
  return sweepCover(paths.flatMap((path,i)=>contactSweeps(path,{pressed:countedPressed({separate:false,authoredLane:script,kind:strokes[i].kind??'sweep',round:path[0]?.round,side:Boolean(path[0]?.side)}),separate:false})),sheetMask(sh.mask,{SC,W2,H2,w}),W2,H2);
}
const sheetMask=(coarse,{SC,W2,H2,w})=>{if(SC===1)return coarse;const mask=new Uint8Array(W2*H2);for(let y=0;y<H2;y++)for(let x=0;x<W2;x++)mask[y*W2+x]=coarse[((y/SC)|0)*w+((x/SC)|0)];return mask;};
export function planSwatchJobs(layers,{SC,W2,H2,w,sheetMm,cover=true,coverPower=1,markCount=3,dampShare=.5,splay=.03}) {
 const jobs=new Map(),planned=new Map(),add=job=>{job=swatchJob(job);const key=swatchJobKey(job);if(!jobs.has(key))jobs.set(key,job);};
 for(const layer of layers)for(const sh of layer.shapes??[]){
  if(!sh._valuePlan)continue;
  const baseT=valueTechnique(sh._valuePlan);
  if(!isMarkPassage(sh)&&Array.isArray(sh._valuePlan.strokes)&&sh._valuePlan.strokes.length&&!isDampPassage(sh,dampShare))sh._washDepth=patchDepth(washDepth(sh,{SC,W2,H2,w,sheetMm,splay}));
  const T=washInstrument(baseT,sh);if(!chargedFromOwnSwatch(T,{instrumentOn:true,authored:false}))continue;
  planned.set(instrumentKey(T),T);add({kind:'wash',T});
  const damp=isDampPassage(sh,dampShare);
  if(damp)add({kind:'damp',T});
  if(!isMarkPassage(sh)) {
   const groups=washInstrumentsByGroup(baseT,sh);
   if(groups.length>1)for(const {technique:Tg} of groups){planned.set(instrumentKey(Tg),Tg);add({kind:'wash',T:Tg});if(damp)add({kind:'damp',T:Tg});}
   continue;
  }
  const paths=scriptStrokePaths(sh._valuePlan.strokes,{scale:SC,cellsPerMm:W2/sheetMm,splay});
  const mask=sheetMask(sh.mask,{SC,W2,H2,w});
  const coverPaths=paths.flatMap(pts=>contactSweeps(pts,{separate:true}));
  const depth=sh._cover??(!cover?1:Math.pow(Math.max(1,sweepCover(coverPaths,mask,W2,H2)),coverPower));
  if(layer._sitting)sh._cover=depth;
  for(const {marks} of representativeMarksByGroup(sh._valuePlan.strokes,markCount))for(const mark of marks){
   add({kind:'mark',T,mark:{...mark,depth,damp:false}});
   if(damp)add({kind:'mark',T,mark:{...mark,depth,damp:true}});
  }
 }
 return {jobs,planned};
}

// A wash's calibration must press the same round, not the stock brush's
// belly at full pressure. Choose a representative commanded stroke by its
// planned contact area. This reads prepared gestures only.

function techniqueForMark(T, mark) {
  if(!mark||mark.flat)return null;
  const p=mark.points.map(q=>q[2]??1).filter(v=>v>=TUFT.liftPressure).sort((a,b)=>a-b);
  if(!p.length)return null;
  const sample={...mark,native:true,washSample:true};
  return {...T,roundWash:true,radiusMm:mark.radiusMm,pressure:p[Math.floor(p.length/2)],sample,sampleKey:inputHash(sample)};
}

/** Key a wash stroke by its declared shape (flat vs round) and physical radius
 * (to 0.1 mm), rather than detail-mark buckets which collapse 3/7/13 mm washes. */
export function washBrushGroup(st) {
  const flat = st?.kind === 'lane' || Boolean(st?.flat);
  const r = Number.isFinite(st?.radiusMm) && st.radiusMm > 0 ? Math.round(st.radiusMm * 10) / 10 : 0;
  return `${flat ? 'flat' : 'round'}:${r}`;
}

export function washCalibration(reading, st) {
  const hit = reading?.byGroup?.get(washBrushGroup(st));
  if (hit?.cal > 0 && Number.isFinite(hit.cal)) return hit.cal;
  return reading.cal;
}

/** A script's dry wash is tried as a patch of itself (mark-swatch.mjs washPatch): the depth its lanes overlap to is
 *  counted when the swatches are planned. A wash laid into wet or damp paint keeps the lane swatch of its technique: tried
 *  as patches, wet washes of 7 to 12 mm rounds took 1.3 to 1.8 times their paint. */
const patchOf = (T, sh, mark) => (sh?._washDepth > 0 && !T.intoWet && !sh._valuePlan.dampParent && mark && !mark.flat ? washPatch(mark, sh._washDepth) : null);
const patched = (T, sample) => ({ ...T, sample, sampleKey: inputHash(sample) });
/** A wet wash whose strokes the artist drew says nothing of how far they lap: its swatch is lapped as they are counted to.
 *  Taken for a third, wet washes lapped by a half to two thirds dried with 0.62 to 0.83 of their paint. */
const lappedAsLaid = (T, sh) => (T.intoWet && !Number.isFinite(T.lap) && sh._washDepth > 1.5 ? { ...T, lap: +Math.min(0.7, Math.round((1 - 1 / sh._washDepth) * 10) / 10).toFixed(1) } : T);

/** Auto's dry wash of several lanes is tried as a patch too. From one of its strokes alone on dry paper the charge for lapped
 *  lanes was read too high a delivery: Manet's shawl, 725 strokes, dried with 0.59 of its paint, a grey for a near black.
 *  A wash of a few short touches is its gestures, and keeps the swatch of one. */
const AUTO_LANES = 4, AUTO_LONG = 3;
const autoPatch = (T, sh, list, mark) => (sh._washDepth > 0 && !T.intoWet && mark && !mark.flat && list.length >= AUTO_LANES && mark.lengthMm >= AUTO_LONG * mark.radiusMm ? washPatch(mark, sh._washDepth, { pressed: true }) : null);
const autoTechnique = (T, sh, list, mark) => { const own = techniqueForMark(T, mark), sample = own && autoPatch(T, sh, list, mark); return sample ? patched(own, sample) : own; };

export function washInstrument(T, sh) {
  if(!isMarkPassage(sh)&&sh?._valuePlan?.script&&Array.isArray(sh._valuePlan.strokes)){
    const [mark]=representativeMarks(sh._valuePlan.strokes.map(s=>({...s,flat:s.kind==='lane'||Boolean(s.flat)})),1),sample=patchOf(T,sh,mark);
    return sample?patched(T,sample):lappedAsLaid(T,sh);
  }
  if(isMarkPassage(sh)||sh?._valuePlan?.script||!Array.isArray(sh?._valuePlan?.strokes))return T;
  const [mark]=representativeMarks(sh._valuePlan.strokes.map(s=>({...s,flat:s.kind==='lane'||Boolean(s.flat)})),1);
  return autoTechnique(T,sh,sh._valuePlan.strokes,mark)??T;
}

/** From this width (mm) a brush lays a wash that smaller ones only finish. The lanes' wide overlap starts here too (sweep-fill.mjs). */
const PUDDLE_MM = 13;

/** A mixed-size wash passage (e.g. 13 mm belly + 7 mm + 3 mm edge refinement)
 * needs each distinct brush shape/size calibrated with its own physical swatch. */
export function washInstrumentsByGroup(T, sh) {
  const script=Boolean(sh?._valuePlan?.script);
  if(isMarkPassage(sh)||(script&&!(sh._washDepth>0&&!T.intoWet&&!sh._valuePlan.dampParent))||!Array.isArray(sh?._valuePlan?.strokes))return [];
  const buckets = new Map();
  for (const s of sh._valuePlan.strokes) {
    const normalized = { ...s, flat: s.kind === 'lane' || Boolean(s.flat) };
    const group = washBrushGroup(normalized);
    if (!buckets.has(group)) buckets.set(group, []);
    buckets.get(group).push(normalized);
  }
  // A wet wash of a wide brush is finished with small ones from the same puddle. Tried on their own, most of what they lay
  // spreads out of the mark and reads as lost; in the wash it stays, and Manet's wall got its edges 3.5 times as strong as
  // its lanes, dark patches round the head.
  if (T.intoWet && 2 * Math.max(...[...buckets.values()].flat().map(s => s.radiusMm || 0)) >= PUDDLE_MM) return [];
  const out = [];
  for (const [group, list] of buckets) {
    if (list[0].flat) {
      out.push({ group, technique: T });
    } else {
      const [mark] = representativeMarks(list, 1);
      const tech = script ? (mark && patchOf(T, sh, mark) ? patched(T, patchOf(T, sh, mark)) : null) : autoTechnique(T, sh, list, mark);
      if (tech) out.push({ group, technique: tech });
    }
  }
  return out;
}

// Drier production load than the scrap calibration; pigment per load is unchanged.
export function productionWaterLoad(load, factor = 1, {authored = false} = {}) {
  if (!Number.isFinite(factor) || factor <= 0 || factor > 1) throw Error('productionwater must be in (0,1]');
  if (!Number.isFinite(load.water) || load.water < 0 || !load.conc.every(v => Number.isFinite(v) && v >= 0)) throw Error('invalid production water load');
  // Authored calibration and scene already own their declared finite water/concentration.
  if (factor === 1 || authored) return load;
  return {...load, water:load.water * factor, conc:load.conc.map(v => v / factor)};
}
