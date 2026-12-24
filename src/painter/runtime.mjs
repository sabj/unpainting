import {DRY_TAIL_CHUNK_DT} from '../physics/time-chunks.mjs';
import {sheetBaseRevision} from '../planner/washes/sheet-tone.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { constants, gzipSync, zstdCompressSync } from 'node:zlib';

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
// They change how the sheet travels between the CPU and the GPU (resident sheet, sparse wet frontier, background
// drying), not what a stroke lays; the drying's fast tail is nativeDryOptions
// (nativeDryOptions in runtime.mjs) and the broad-wash splat spacing nativeBodyCadence.
export const NATIVE_FAST_GPU_ENV = Object.freeze({
  GPU_RESIDENT: '1',          // the sheet lives on the GPU between strokes (setup.mjs)
  GPU_ASYNC_DRY: '1',         // a drying runs on the GPU while the CPU goes on
  GPU_SIGNED_ZERO: 'ignore',
  GPU_SPARSE_ALL: '1', GPU_SKIP_ZERO_LAYER: '1',
  // the driver takes the engine's calls as they are (rented machines always have, harness/vm-setup.sh; the tests check
  // every call), so solver rounds can stop on the GPU the moment the water has settled
  DAWN_FLAGS: 'enable-dawn-features=skip_validation', GPU_GATES: '1',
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


// The optical composite holds every dried layer, the first too: under it is only the paper, as reflectance.
// A fill changes the paper in place. The GPU link identifies immutable reflectance by
// object identity, so give each fill a new array and reuse it across frames and marks.
export function paperUnder() {
 const memo=new WeakMap();
 return base=>{
  const revision=sheetBaseRevision(base), cached=memo.get(base);
  if(cached?.revision===revision)return cached.under;
  // a plain loop: Float64Array.from with a map function walks the Buffer as an iterator (3 s for a 1086 x 1448 sheet)
  const under=new Float64Array(base.length);for(let i=0;i<base.length;i++)under[i]=base[i]/255;
  under._immutable=true;memo.set(base,{revision,under});return under;
 };
}


// Resolve the on-disk names once. Resumes keep an existing log in its original format.
export function createPaintLog(options) {
  const writer = createJSONLWriter(options);
  const destinations = new Map();
  const extensions = new Map([['passage-delivery.jsonl', '.zst'], ['value-commands.jsonl', '.gz']]);
  return {
    ...writer,
    append(file, line) {
      if (!destinations.has(file)) {
        const suffix = extensions.get(path.basename(file));
        const plain = suffix && fs.existsSync(file);
        if (plain && fs.existsSync(file + suffix)) throw Error('Two copies of ' + file);
        destinations.set(file, suffix && !plain ? file + suffix : file);
      }
      writer.append(destinations.get(file), line);
    },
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
      const raw = Buffer.from(state.parts.join(''));
      // Independent checksummed frames keep prior flushes readable after an interruption.
      const data = file.endsWith('.jsonl.zst') ? zstdCompressSync(raw, {
        params: { [constants.ZSTD_c_compressionLevel]: 1, [constants.ZSTD_c_checksumFlag]: 1 },
      }) : file.endsWith('.jsonl.gz') ? gzipSync(raw, { level: 2 }) : raw;
      while (state.offset < data.length) {
        const count = fs.writeSync(state.fd, data, state.offset, data.length - state.offset);
        if (!count) throw Error(`No progress writing ${file}`);
        state.offset += count;
      }
      bytes -= raw.length; state.parts.length = 0; state.offset = 0;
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
