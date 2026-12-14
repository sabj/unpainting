import {DRY_TAIL_CHUNK_DT} from '../physics/time-chunks.mjs';
import {renderCells} from '../physics/km.mjs';
import fs from 'node:fs';
import path from 'node:path';

// Native Fast uses larger drying steps on both backends; it keeps the same transport and dry-admission rules.
// The resulting transport/settling schedule differs from Full, so the two modes are not pixel-equivalent.
export function nativePaintMode(mode = 'fast') {
  if (!['fast', 'full'].includes(mode)) throw Error('--mode takes fast or full');
  return {
    mode,
    approximate: mode === 'fast',
    approximation: mode === 'fast'
      ? `ordinary CLI dry uses dt >= 14 after leveling, split into substeps no longer than ${DRY_TAIL_CHUNK_DT}; only pore-local evaporation finishes analytically, after the surface is gone and no pore can wick`
      : 'prior ordinary drying schedule unchanged',
    scope: 'paint-plate ordinary dry calls, including its calibration; other instrument APIs retain their schedules',
    wetFlow: 'unchanged',
    dryAdmission: 'actual whole-footprint/neighbor/material checks unchanged',
  };
}
export function nativeDryOptions(mode, options) {
  nativePaintMode(mode);
  if (mode === 'full') return options;
  // Watched checkpoints keep their step schedule, so requested snapshots stay at the same physical times.
  if (options?.onStep) return options;
  const dt = options?.dt ?? 2;
  if (!Number.isFinite(dt) || dt <= 0) throw Error('ordinary dry dt must be finite and positive');
  return {...options, dt: Math.max(14, dt), analyticTail: true};
}

// Fast mode: between strokes' flows the GPU edge feed's geometry trails the moving outline by up to this many steps
// (src/physics/gpu/stepfull.mjs EF_STROKE_LAG), not remade at every step. Full mode and other callers: remade at once.
export const FAST_EDGE_LAG = 16;
export function nativeEdgeLagPolicy(mode) {
  nativePaintMode(mode);
  return { environmentVariable: 'GPU_EDGE_LAG', value: mode === 'fast' ? String(FAST_EDGE_LAG) : '0' };
}

// CLI policy only: generic GpuLink callers keep their own environment.
export function nativeUploadPolicy(mode, explicit) {
  nativePaintMode(mode);
  const value = explicit ?? (mode === 'fast' ? '1' : '0');
  return {
    environmentVariable: 'GPU_DIRTY_UPLOAD', value,
    enabled: value === '1',
    selection: explicit == null ? 'native-mode-default' : 'explicit-environment',
    scope: 'tracked CPU fallback dirty-bbox uploads; full readbacks, logical stroke bounds and conservative fallback unchanged; other upload optimizations unchanged',
  };
}

// CLI Fast approximation for opted-in broad numerical pigment washes only. Spatial sampling changes
// transfer, so it is not pixel-equivalent. Keeps the nominal distance between flow calls.
export function nativeBodyCadence({mode,enabled=false,detail=false,instructionBound=false,technique='',radiusCells,mmPerCell,every,spacing=1.4}) {
 if(!['fast','full'].includes(mode))throw Error('body cadence mode takes fast or full');
 if(!Number.isFinite(spacing)||spacing<.7||spacing>1.4)throw Error('Fast body spacing takes .7..1.4 cells');
 const selected=enabled&&mode==='fast'&&!detail&&!instructionBound&&!technique.startsWith('dry brush')&&['wet on dry','wet on wet','glazed','wet on dry graded','wet on wet graded','glazed graded'].includes(technique)&&Number.isFinite(radiusCells)&&Number.isFinite(mmPerCell)&&radiusCells*mmPerCell>=4;
 return {spacing:selected?spacing:.7,every:selected?Math.max(1,Math.round(every*.7/spacing)):every,approximated:selected&&spacing!==.7};
}

// The GPU settings the main painter (src/painter/paint-plate.mjs, native mode 'fast', its default) runs with, for a caller that
// paints on the same engine without the painter's command line: the level 1 kit (bench/v2/kit/kit.mjs). Each is the value
// src/painter/stages/setup.mjs gives when no option or environment variable overrides it; a variable already set is kept.
// They change how the sheet travels between the CPU and the GPU (resident sheet, demand-window reads, tracked uploads,
// sparse wet frontier, background drying), not what a stroke lays; the drying's fast tail is nativeDryOptions
// (nativeDryOptions in runtime.mjs) and the broad-wash splat spacing nativeBodyCadence.
export const NATIVE_FAST_GPU_ENV = Object.freeze({
  GPU_RESIDENT: '1',          // the sheet lives on the GPU between strokes (setup.mjs)
  GPU_COMPOSITE: '1',         // the lower layers are composited on the GPU
  GPU_ASYNC_DRY: '1',         // a drying runs on the GPU while the CPU goes on
  GPU_DEMAND_READBACK: 'fast', // a CPU brush reads only the 8-cell tiles it touches (demand-policy.mjs)
  GPU_DIRTY_UPLOAD: '1',      // and sends back only the cells it changed (nativeUploadPolicy)
  GPU_SIGNED_ZERO: 'ignore',
  GPU_PAPER_OBSERVE: '1',     // fresh regional paper reads
  GPU_FUSE_WETSCAN: '1', GPU_EDGE_PINGPONG: '1', GPU_SPARSE_ALL: '1', GPU_SKIP_ZERO_LAYER: '1',
});

/** Set the painter's fast GPU settings in `env` where they are unset. Returns what was set and what was kept. */
export function applyNativeFastGpuEnv(env = process.env) {
  const set = [], kept = [];
  for (const [k, v] of Object.entries(NATIVE_FAST_GPU_ENV)) {
    if (env[k] == null) { env[k] = v; set.push(k); } else kept.push(k);
  }
  return { set, kept };
}

// Records the executed graphite batches and material; selection and dry graphite arithmetic stay with
// the production caller.
export function recordGraphiteBatch({sheet,strokes,pigment,options,material,source,execute,observe,record}){
 const observed=[];
 const result=execute(sheet,strokes,pigment,{...options,beforeStroke:({gesture,ordinal,cells})=>{
  const paper=observe(sheet,cells);if(!paper.dry)throw Error('recorded graphite opening requires actual dry paper: '+JSON.stringify(paper));
  observed.push({ordinal,sourceOrdinal:gesture.sourceOrdinal,role:gesture.preparationRole,instruction:gesture.instruction,paper});
 }});
 record({kind:'actual physical dry graphite batch',source,material,pigment,options,strokes,observed,result});
 return result;
}


export function createOpticalUnder(readSheet,pigments,n) {
 let memo=null;
 return (base,micro=null)=>{
  const sheet=readSheet(),link=sheet._gpu;
  if(!memo?.hasLower0||memo.layer0!==sheet.layers[0])link.flushDrys(sheet);
  const hasLower0=sheet.layers.length>1,layer0=hasLower0?sheet.layers[0]:null,layer0Ver=layer0?._cacheVersion??0;
  if(memo?.base===base&&memo.micro===micro&&memo.hasLower0===hasLower0&&memo.layer0===layer0&&memo.layer0Ver===layer0Ver)return memo.under;
  if(hasLower0)link.syncLower(sheet,1);
  const under=new Float64Array(n*3);
  if(hasLower0)renderCells([layer0],pigments.map(p=>p.K),pigments.map(p=>p.S),base,0,n,1,null,null,null,under,micro);
  else for(let i=0;i<under.length;i++)under[i]=base[i]/255;
  under._immutable=true;memo={base,micro,hasLower0,layer0,layer0Ver:layer0?._cacheVersion??0,under};return under;
 };
}


// Callers stringify at append time: records often contain live brush/path objects.
// Bound the pending UTF-8 bytes across all files, and keep one append fd per file.
export function createJSONLWriter({ maxBytes = 1024 * 1024 } = {}) {
  const files = new Map();
  let bytes = 0;
  const flush = () => {
    for (const [file, state] of files) {
      if (!state.parts.length) continue;
      state.fd ??= fs.openSync(file, 'a');
      const data = Buffer.from(state.parts.join(''));
      while (state.offset < data.length) {
        const count = fs.writeSync(state.fd, data, state.offset, data.length - state.offset);
        if (!count) throw Error(`No progress writing ${file}`);
        state.offset += count;
      }
      bytes -= data.length; state.parts.length = 0; state.offset = 0;
    }
  };
  return {
    append(file, line) {
      if (typeof line !== 'string' || !line.endsWith('\n')) throw TypeError('JSONL append needs an immediately serialized line');
      let state = files.get(file);
      if (!state) files.set(file, state = { parts: [], fd: null, offset: 0 });
      state.parts.push(line); bytes += Buffer.byteLength(line);
      if (bytes >= maxBytes) flush();
    },
    flush,
    close() {
      flush();
      for (const state of files.values()) if (state.fd !== null) { fs.closeSync(state.fd); state.fd = null; }
    },
  };
}

// --- folded from canary-stop.mjs ---
// Canary stop for candidate paintings (--canarystop N, default 0 = off).
// After planned pass N the painter saves canary-pass-N.png and canary.json and exits before painting.png, so a
// candidate can be inspected on its first real passages before a full render is spent on it.

// The pass number to stop after, or 0. Anything but 0 or a planned pass number is an error.
export function canaryStopPass(value, passes) {
  if (!Number.isInteger(value) || value < 0 || value > passes) throw Error('--canarystop must be a planned pass number or 0');
  return value;
}

// Write the checkpoint image and record, close the run's frame and GPU resources, and exit.
export async function stopAtCanary({ out, pass, passes, value, brushMarks, backend, writeImage, close }) {
  const image = `canary-pass-${pass}.png`;
  await writeImage(path.join(out, image));
  const record = { kind: 'actual first passages, not a finished painting or art approval', pass, plannedPasses: passes, value, brushMarks, image, backend };
  fs.writeFileSync(path.join(out, 'canary.json'), JSON.stringify(record, null, 2));
  await close();
  console.log(`canary checkpoint after pass ${pass} of ${passes}; inspect before continuing`);
  process.exit(0);
}

// --- folded from pass-cadence.mjs ---
// Which passes take the plan-against-sheet mark and which are filmed, as two separate cadences.
//
// A mark (mark() in src/painter/paint-plate.mjs) renders the sheet and, under --feedbacklag, tells the next pass that the
// sheet is in hand, so that pass reads it instead of predicting it from the ledger. The marks once followed --frames,
// so asking for more film frames made the painter read its sheet more often and changed the painting (Overlook:
// --frames 120 read the sheet on 147 passes instead of 10, and 58% of its pixels moved). Frames are pictures only.
// --markcadence N sets about N marks a painting; --frames only decides which passes --filmby pass films.
//
// Without --markcadence a painting takes MARKS_PER_PAINTING marks, the old --frames default. The recipes pin
// --markcadence to their old --frames (8, src/planner/config/recipe.mjs), so a painting made without capture keeps its marks.

export const MARKS_PER_PAINTING = 40;

/** Whether pass L (0-based) of `passes` falls on a cadence of about `per` a painting, every pass when there are fewer. */
export function passDue(L, passes, per) {
  if (!(per > 0)) throw new Error(`pass cadence: per must be positive, got ${per}`);
  return L % Math.max(1, Math.round(passes / per)) === 0;
}

/** Whether pass L takes the plan-against-sheet mark, at `per` (the --markcadence value, if given) marks a painting. */
export function markDue(L, passes, per) {
  return passDue(L, passes, per == null || per === '' ? MARKS_PER_PAINTING : Number(per));
}

// --- folded from output-directory.mjs ---

// Planning-only callers enter the same CLI as physical painting. Neither may
// erase a previous run just because its --out argument was inherited.
export function prepareOutputDirectory(directory) {
  if (fs.existsSync(directory)) {
    if (!fs.lstatSync(directory).isDirectory()) {
      throw new Error(`Painter output must be a real directory: ${directory}`);
    }
    if (fs.readdirSync(directory).length !== 0) {
      throw new Error(`Painter output already contains files; choose a fresh --out directory: ${directory}`);
    }
  } else {
    fs.mkdirSync(directory, { recursive: true });
  }
  return directory;
}
