// Options and the source image.
// Stage 1 of 7 of src/painter/paint-plate.mjs. The stages run in order and share one object, ctx: see the entry file.
import {warmGpu} from '../../physics/gpu/link.mjs';
import {PRESSURE_SOLVER} from '../../physics/drying-pressure.mjs';
import {EpochCells} from '../../planner/config/epoch-cells.mjs';
import {setStrict, writeContinuedChecks} from '../../physics/checks.mjs';
import {scaleBrushForDensity} from '../../physics/brush-density.mjs';
import {painterBrushOptions, isSection} from './painter-brush.mjs';
import {startStudyReads} from '../../planner/coarse/coarse-plan.mjs';
import {framePolicy} from '../speed/frame-policy.mjs';
import {recordingPolicy} from './recording.mjs';
import {startSpeedProfile} from '../speed/profile.mjs';
import {runSpeedSequence} from '../speed/sequence.mjs';
import {setTextureVariety} from '../../planner/washes/shaped-marks.mjs';
import {availableParallelism} from 'node:os';
import {DEFAULT_SHEET_MM} from '../../physics/sheet-size.mjs';
import {finalWidthOf, mmSpacingDefault, dabSpacingFactor} from '../../planner/config/look-scale.mjs';
import {nativeBodyCadence} from '../runtime.mjs';
import {nativePaintMode, nativeEdgeLagPolicy} from '../runtime.mjs';
import {measurePaper as physicalMeasurePaper} from '../../planner/washes/wetdry.mjs';
import {lookBox} from '../look-box.mjs';
import {codeHash, digest} from '../../planner/config/run-cache.mjs';
import {setPaperStore} from '../../physics/paper.mjs';
import {diskPaperStore} from '../../physics/paper-store.mjs';
import {createStepBacks} from '../../planner/config/step-backs.mjs';
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import {prepareOutputDirectory} from '../runtime.mjs';
import {isSwitchWord} from '../../planner/config/option-check.mjs';
import {checkCodeState} from '../../planner/config/code-state.mjs';
import sharp from 'sharp';
import {setThreads, threadStats} from '../../physics/sheet.mjs';
import {createBrush as createBrushRaw, stroke as physicalStrokeRaw, candidateContact as candidateContactRaw, ContactWorkspace, setWashSplat} from '../../physics/brush.mjs';
import {setSweepIntervals, setFlowRectangle} from '../../physics/wash.mjs';
import {linePaths, readLineText} from '../../planner/drawing/lines.mjs';
import {liftResist as physicalLiftResist} from '../../physics/sheet.mjs';
import {expandRecipe} from '../../planner/config/recipe.mjs';
import {reportUnusedPlanKeys} from '../../planner/config/plan-keys.mjs';
import {versionStamp, versionLine} from '../../planner/config/painter-version.mjs';
import {holdInkLines} from '../../planner/drawing/ink-lines-file.mjs';
import {inkRecipeArgs, drawingInkResArgs} from '../../planner/drawing/ink-recipe.mjs';
import {mediumForRun} from '../../planner/config/medium-run.mjs';
import {subjectMediumNote} from '../../planner/config/subject-medium.mjs';
import {bindLineTarget} from '../../planner/drawing/lines.mjs';
import {registerDrawingFile, lineTargetOf} from '../../planner/drawing/drawing-registration.mjs';
import {prepareSegments} from '../../planner/coarse/segment-prep.mjs';
import {outputRelative, planFileDigest} from '../../planner/config/early-lines-cache.mjs';
import {refuseRemoved} from '../../planner/config/removed-options.mjs';
import {lineSource} from '../../planner/drawing/line-source.mjs';
import {runMethods, describeMethods} from '../../planner/config/run-methods.mjs';
import {createTargetGuard, writeGuardReport, DEFAULT_MODE, HARD_LOOK_BUDGET} from '../../../bench/guard/no-target.mjs';
import {checkSourceScale, sourceReadable} from './source-scale.mjs';
import {preparedPaintingInputs, declaredPaper, preparedColourReference} from '../study-intake.mjs';
import {sourcePenShare} from '../../planner/drawing/pen-share.mjs';
import {detectSheetTone} from '../../planner/washes/sheet-tone.mjs';
import {valueRefOf} from '../../planner/washes/value-mix.mjs';
import {studiesShowSheet, studyOnWhite} from '../../planner/coarse/study-colour.mjs';
import {bareCells} from '../../planner/config/paper-colour.mjs';
import {getAuxGpuDevice} from '../../physics/gpu/aux-device.mjs';
import {painterGpuMode} from '../gpu-mode.mjs';

export async function setup(ctx) {
const { ENTRY_FILE } = ctx;
// the last of a repeated flag wins, so a batch script can append overrides to a shared set

// GPU paths default on for painter runs; set 0 to turn one off.
// The defaults live here because generic dry() callers may depend on synchronous counts.
process.env.GPU_RESIDENT ??= '1';
process.env.GPU_ASYNC_DRY ??= '1';
// (runtime.mjs NATIVE_FAST_GPU_ENV says why; a run that sets its own driver flags and leaves the checks on is not gated)
process.env.DAWN_FLAGS ??= 'enable-dawn-features=skip_validation';
process.env.GPU_GATES ??= process.env.DAWN_FLAGS.includes('skip_validation') ? '1' : '0';

const argv0 = process.argv.slice(2);
if(await runSpeedSequence(argv0,ENTRY_FILE))process.exit(0);
// --recipe: a named preset of flags put in front of the command line (src/planner/config/recipe.mjs)
// the drawing medium: the plan's declaration, else graphite; the source's pen share only vetoes an ink request (src/planner/config/medium-run.mjs)
const REPO_ROOT = path.resolve(path.dirname(ENTRY_FILE), '..', '..');
const { argv: argvMedium, decision: MEDIUM_DECISION } = await mediumForRun({ argv: argv0, root: REPO_ROOT, penShareOf: image => sourcePenShare({ image, sharp }), log: console.log });
const { argv, note: RECIPE_NOTE, pipeline: PIPELINE, subjectMedium: SUBJECT_MEDIUM } = expandRecipe({ argv: argvMedium, root: REPO_ROOT });
// an option the painter no longer has stops the run with its reason (src/planner/config/removed-options.mjs)
refuseRemoved(argv);
// every option name the painter asks for, so options given but never read are reported at the end
const OPTS_READ = new Set(['recipe']);
// OPT_TRACK: while a cached step runs (src/planner/config/run-cache.mjs), every option it reads and the raw value it found
let OPT_TRACK = null, optIndex = null, optArgvLen = -1;
const optIdx = n => {
  if (optArgvLen !== argv.length) {
    optIndex = new Map();
    for (let i = 0; i < argv.length; i++) if (typeof argv[i] === 'string' && argv[i].startsWith('--')) optIndex.set(argv[i].slice(2), i);
    optArgvLen = argv.length;
  }
  return optIndex.get(n) ?? -1;
};
// NAN_GIVEN: number options typed with a non-number; TEXT_READ: options also read as text; WORD_GIVEN: 0/1 switches typed
// with a word, unless another read of the option takes words (WORD_OK). See src/planner/config/option-check.mjs.
const NAN_GIVEN = new Map(), TEXT_READ = new Set(), WORD_GIVEN = new Map(), WORD_OK = new Set();
const read = (n, d) => { OPTS_READ.add(n); const i = optIdx(n); if (i >= 0) { if (isSwitchWord(d, argv[i + 1])) WORD_GIVEN.set(n, argv[i + 1]); else if (d !== '0' && d !== '1') WORD_OK.add(n); } if (OPT_TRACK) OPT_TRACK.push([n, i >= 0 ? argv[i + 1] ?? null : null]); return i >= 0 ? argv[i + 1] : d; };
const opt = (n, d) => { TEXT_READ.add(n); return read(n, d); };
const num = (n, d) => { const v = read(n, d), x = Number(v); if (Number.isNaN(x) && optIdx(n) >= 0) NAN_GIVEN.set(n, v); return x; };
// An explicit budget changes planning only; absent/zero preserves every default.
// --texvariety v: how much the short texture marks vary in length and pressure (src/planner/washes/shaped-marks.mjs)
setTextureVariety(num('texvariety', 0));
const optTrack = {
  start() { OPT_TRACK = []; },
  stop() { const r = OPT_TRACK; OPT_TRACK = null; return r; },
  current(n) { const i = optIdx(n); return i >= 0 ? argv[i + 1] ?? null : null; },
  replay(names) { for (const k of names) OPTS_READ.add(k); },
};
const NATIVE_PAINT_MODE = nativePaintMode(opt('mode', 'fast'));
// Reuse the tracked, exact CPU fallback transfer path independently of Fast physics.
// Exact CPU and GPU speed switches (SPEED2, SPEED3): byte-identical paintings, on by default; pass 0 to disable each.
const SPEED_CONTACT = num('speedcontact', 1) > 0;
const SPEED_VALUE_CACHE = num('speedvaluecache', 1) > 0;
const SPEED_COVERAGE = num('speedcoverage', 1) > 0;
setSweepIntervals(SPEED_COVERAGE);
const SPEED_FLOW_RECT = num('speedflowrect', 1) > 0;
setFlowRectangle(SPEED_FLOW_RECT, num('speedprofile', 0) > 0 ? ({ milliseconds }) => SPEED_PROFILE?.add('painting:flow-field', milliseconds) : null);
const SPEED_FILM = num('speedfilm', 1) > 0;
const SPEED_UNIFORM_PAPER = num('speeduniformpaper', 1) > 0;
// --lookbox sheet|x0,y0,x1,y1: a look at a box of the sheet, mm, lays only the strokes that can reach it. Default the whole sheet.
let LOOK_BOX = null, LOOK_SHEET = null;
const setLookBox = sheet => { LOOK_SHEET = sheet; LOOK_BOX = lookBox(opt('lookbox', 'sheet'), { cellMm: num('sheetmm', DEFAULT_SHEET_MM) / sheet.w, w: sheet.w }); return LOOK_BOX; };
const measurePaper = (target, cells, options = {}) => physicalMeasurePaper(target, LOOK_BOX && target === LOOK_SHEET ? LOOK_BOX.cells(cells) : cells, { uniform: SPEED_UNIFORM_PAPER, ...options });
const liftResist = target => {
  const started = performance.now();
  try { return physicalLiftResist(target, { byPlane: SPEED_FILM }); }
  finally { SPEED_PROFILE?.add('painting:film-removal', performance.now() - started); }
};
const VALUE_CONTACT_WORK = new ContactWorkspace();
process.env.GPU_EDGE_LAG = nativeEdgeLagPolicy(NATIVE_PAINT_MODE.mode).value;
// --video 0|1: 0 keeps stage images and passage checkpoints; 1 retains and encodes the film. Default 1.
const OUTPUT_VIDEO = num('video', 1);
if (![0,1].includes(OUTPUT_VIDEO)) throw Error('--video takes 0 or 1');
// 1: fused single-workgroup wet frontier; 0: parallel three-dispatch build.
// Both construct the same active tile set and retain the same cell arithmetic.
process.env.GPU_SPARSE_ALL = String(num('speedfrontier', 1));
process.env.GPU_SKIP_ZERO_LAYER = String(num('speedemptylayers', 1));
// --gpu on|auto: the GPU (both); off only for previews without brush deposits (src/painter/gpu-mode.mjs)
const GPU_MODE = painterGpuMode(opt('gpu', 'on'), { valuePreviewOnly: num('valuepreviewonly', 0) > 0, phaseExit: process.env.PHASE_EXIT ?? '' });
ctx.GPU_MODE = GPU_MODE;
// Parallel optics improved the 540-cell runs; native-size trials showed no gain.
const SPEED_RENDER_THREADS = Math.max(1, Math.min(16, Math.floor(num('speedrenderthreads', GPU_MODE === 'off' || num('width', 700) > 540 ? 1 : Math.min(4, availableParallelism())))));
process.env.KM_PARALLEL_CELLS = SPEED_RENDER_THREADS > 1 ? '1' : '0';
const FRAME_POLICY = framePolicy({ video: OUTPUT_VIDEO, keepAll: num('keepallframes', 0) > 0 });
// --recording full|medium|light: native frames after every stroke, at the film's frames (default), or at the ends only
// with a film of at most 40 frames (src/painter/stages/recording.mjs)
const RECORDING = recordingPolicy(opt('recording', 'medium'));
const SPEED_PROFILE = startSpeedProfile(num('speedprofile', 0));
const CPU_PROFILE = num('speedcpu', 0) > 0 ? await import('../speed/profile.mjs').then(m => m.startCpuProfile()) : null;
const AUX_GPU = await getAuxGpuDevice(GPU_MODE);
void 0; // tracing is selected from argv while GPU modules load

if (RECIPE_NOTE) console.log(RECIPE_NOTE);
// --subjectmedium none|pencil|pen: the drawing medium seen in the picture. With none or pencil an ink drawing, from the
// plan or the command line, is drawn as a light graphite preparatory drawing (src/planner/config/subject-medium.mjs, applied in
// expandRecipe above). Pen, the default: nothing changes.
const NO_PEN_SUBJECT = ['none', 'pencil'].includes(opt('subjectmedium', 'pen'));
if (SUBJECT_MEDIUM) console.log(subjectMediumNote(SUBJECT_MEDIUM.medium, SUBJECT_MEDIUM.asked));
// The release, painter and sim versions and the git commit, recorded in frames.json and backend.json (docs/versions.md)
const PAINTER = versionStamp();
console.log(`${versionLine(PAINTER)}${PAINTER.commit ? ` at ${PAINTER.commit.slice(0, 12)}` : ''}`);
// --threads N: large wet boxes step in row bands on N threads (src/physics/sheet-par.mjs); output is bit-identical.
// All modes can split large wet-edge quadratures without changing their arithmetic.
const cpuThreads = await setThreads(num('threads', Math.max(1, Math.min(6, availableParallelism() - 2))));
if (cpuThreads > 1) process.on('exit', () => console.log(`threads: ${cpuThreads}, sheet jobs: ${JSON.stringify(threadStats())}`));
ctx.opticalThreads = 1;
if (SPEED_RENDER_THREADS > 1) {
  const opticsPool = await import('../../physics/sheet-par.mjs');
  ctx.opticalThreads = opticsPool.threads() > 1 ? opticsPool.threads() : opticsPool.start(SPEED_RENDER_THREADS, { opticsOnly: true });
}
// The GPU may be working while the painter uses its own CPU pool. Budget its helpers from the cores left over.
ctx.gpuEdgeThreads = Math.max(1, Math.min(cpuThreads, availableParallelism() - Math.max(cpuThreads, ctx.opticalThreads)));
// The GPU's thread opens its device and compiles the kernels while the plan is made; the sheet takes it over (sheet.mjs).
ctx.GPU_THREAD = GPU_MODE === 'on' ? warmGpu({ edgeThreads: ctx.gpuEdgeThreads, fixedBed: true }) : null;
const root = path.resolve(path.dirname(ENTRY_FILE), '..', '..');
const out = path.resolve(root, opt('out', 'work/plate'));
// The source is not enlarged: the sheet's cells across (--width x --scale) against the source's pixels across, checked
// before the output folder is touched or anything is prepared. --sourcescale s (default 1): the most sheet cells for
// each source pixel the run accepts (source-scale.mjs). A source that is not there is the image load's error, below.
const SOURCE_FILE = opt('image', '') ? path.resolve(root, opt('image', '')) : null;
const SOURCE_SCALE = SOURCE_FILE && sourceReadable(SOURCE_FILE) ? await (async () => {
  const meta = await sharp(SOURCE_FILE).metadata();
  return checkSourceScale({ image: opt('image', ''), sourceWidth: meta.width, sourceHeight: meta.height, width: num('width', 700), widthGiven: optIdx('width') >= 0, scale: num('scale', 1), allowed: num('sourcescale', 1) });
})() : null;
if (SOURCE_SCALE) console.log(`source: ${SOURCE_SCALE.sourceWidth} x ${SOURCE_SCALE.sourceHeight} px; sheet ${SOURCE_SCALE.sheetWidth} cells wide; source scale ${+SOURCE_SCALE.sourceScale.toFixed(3)} cells a pixel, at most ${SOURCE_SCALE.allowed} (--sourcescale)`);
// a fresh process taking over a saved painting (--resumestate) continues in the painting's own folder
if (opt('resumestate', '')) { if (!['jpg', 'webp', 'png'].some(e => fs.existsSync(path.join(out, `f0000.${e}`)))) throw new Error('--resumestate: ' + out + ' holds no painting to continue'); } else prepareOutputDirectory(out);
// the commit painted from, refused when tracked files or new source files differ from it (src/planner/config/code-state.mjs)
// Failed mid-painting checks stop by default. Explicit --strict 0 is diagnostic continuation;
// its run cannot satisfy the required paper-state contract. --wetgate 1 also forces stops.
const strictCheckSetting = opt('strict', '1'), wetGateSetting = opt('wetgate', '0');
for (const [name, value] of [['strict', strictCheckSetting], ['wetgate', wetGateSetting]]) {
  if (value !== '0' && value !== '1') throw new Error(`--${name} expects 0 or 1; received ${String(value)}`);
}
setStrict(strictCheckSetting === '1' || wetGateSetting === '1'); process.on('exit', () => writeContinuedChecks(out));
const CODE_STATE = checkCodeState({ root, out, allowDirty: num('allowdirty', 0) > 0 });
// --inkrecipe v2|wash: ink flags as one switch (src/planner/drawing/ink-recipe.mjs); flags typed on the command line win,
// and the recipe's flags win over the --recipe preset's. Added before the line source is prepared, since the wash
// recipe picks it.
// The default is none: the drawing is pencil only.
const INK_RECIPE_NAME = opt('inkrecipe', 'none');
const INK_RECIPE = { recipe: INK_RECIPE_NAME };
// the pen-and-wash recipe turns ink on, so a subject with no pen does not take it
if (NO_PEN_SUBJECT && INK_RECIPE.recipe === 'wash') console.log(`ink recipe: wash not applied, the subject medium is ${opt('subjectmedium', 'pen')}`);
else argv.push(...inkRecipeArgs(INK_RECIPE.recipe, argv0));
// a drawing from a file, pencil or pen, goes on the pen's fine sheet at the pen's resolution (ink-recipe.mjs drawingInkResArgs)
const DRAWING_FINE = drawingInkResArgs(argv);
if (DRAWING_FINE.length) { argv.push(...DRAWING_FINE); console.log(`drawing: on the fine sheet at ${DRAWING_FINE[1]} times the painting's resolution (--inkres ${DRAWING_FINE[1]}), pencil as the pen`); }
// The line comes only from a drawing file (src/planner/drawing/line-source.mjs): with none, the run draws no line and says so.
const LINE_SOURCE = lineSource({ drawing: opt('drawing', 'first'), drawingFile: opt('drawingfile', ''), drawingLast: opt('drawinglast', ''), stages: opt('stages', ''), resolve: f => path.resolve(root, f) });
if (LINE_SOURCE.warning) { console.log(LINE_SOURCE.warning); argv.push('--drawing', LINE_SOURCE.drawing); }
console.log(`line source: ${LINE_SOURCE.source}${LINE_SOURCE.file ? ` (${path.basename(LINE_SOURCE.file)})` : ''}`);
// what makes this plate, recorded in the log, the run card and the stroke tape (src/planner/config/run-methods.mjs)
const RUN_METHODS = runMethods({ lineSource: LINE_SOURCE, washPlan: opt('washplan', 'required') === 'required' ? '' : opt('washplan', 'required').replace(/^edit:[^,]*,/, ''), drawingOnly: num('drawingonly', 0) > 0 });
console.log(describeMethods(RUN_METHODS));
// Register during intake, before any drawing or wash reaches the sheet.
const DRAWING_REGISTRATION = opt('drawingfile','') && opt('drawing','first') !== 'none' ? await registerDrawingFile({ base: opt('drawingfile'), image: path.resolve(root, opt('image','')), root, out, width: num('width', 700), argv, log: console.log }) : null;
const RUN_CACHE = {dir:process.env.W2_CACHE_DIR || path.join(root,'work','cache'),enabled:opt('runcache','1')!=='0'};
// every paper the run makes (the sheet's, each calibration scrap's) is kept on disk beside the run cache (paper-store.mjs)
if (RUN_CACHE.enabled) setPaperStore(diskPaperStore(RUN_CACHE.dir, codeHash(root, [], { dependencies: ['src/physics/paper.mjs'] })));
// The target's own line darkness and pixel size, read for --inkdarkmatch, --inkdarkcap and --inkwidthfloor
// (src/planner/drawing/ink-lines-file.mjs); the drawing files are drawn as they are. It runs again in a process that takes
// over a saved painting (--resumestate).
const holdInk = () => opt('drawing','first') !== 'none' && ['inkdarkcap','inkwidthfloor','inkdarkmatch'].some(k => num(k,0)>0)
  ? holdInkLines({ opt, num, image: ("" || opt('drawingguide','')) ? path.resolve(root, "" || opt('drawingguide','')) : null, targetW: srcMeta.width, root, out, sheetMm: num('sheetmm', DEFAULT_SHEET_MM), log: console.log }) : null;

process.env.GPU_SIGNED_ZERO ??= NATIVE_PAINT_MODE.mode==='fast'?'ignore':'exact';
NATIVE_PAINT_MODE.syncPolicy={frames:!FRAME_POLICY.all?'completed passage checkpoints at 10/25/50/75/100 percent and every completed value band; first wash and other stages retained':NATIVE_PAINT_MODE.mode==='fast'?'completed paint boundary every fourth pass and every completed value band; other stages retained; no within-stroke snapshots':'full existing cadence',optical:'GPU optical RGB for frame and density feedback'};
fs.writeFileSync(path.join(out,'native-mode.json'),JSON.stringify(NATIVE_PAINT_MODE,null,2));
const FAST_BODY_ENABLED=NATIVE_PAINT_MODE.mode==='fast'?1:0;
if(![0,1].includes(FAST_BODY_ENABLED))throw Error('--fastbodycadence takes 0 or 1');
const FAST_BODY_SPACING=1.4;
nativeBodyCadence({mode:NATIVE_PAINT_MODE.mode,enabled:Boolean(FAST_BODY_ENABLED),spacing:FAST_BODY_SPACING});
const BODY_CADENCE_RECORD={mode:NATIVE_PAINT_MODE.mode,enabled:Boolean(FAST_BODY_ENABLED),selection:'paint-mode default',spacingCells:FAST_BODY_SPACING,sourceSweepsSelected:0,numericalCallsAttempted:0,approximatedCallsAttempted:0,approximatedCallsReturned:0,scope:'Fast-default broad numerical pigment only, including majorintent; --fastbodycadence0 retains prior sampling; semantic authored/drawing/prewet/calibration/detail unchanged',approximation:'travel samples reduced; nominal distance between flow callbacks retained; legacy calibration retained, transfer may differ',calibrationMatchedToApproximation:false,speedGainEstablished:false};
process.on('exit',()=>fs.writeFileSync(path.join(out,'native-body-cadence.json'),JSON.stringify(BODY_CADENCE_RECORD,null,2)));


console.log(`native paint mode: ${NATIVE_PAINT_MODE.mode}; ${NATIVE_PAINT_MODE.approximation}`);
console.log(`drying pressure: ${PRESSURE_SOLVER === 'mg' ? 'multigrid-preconditioned CG' : 'IC(0) CG (UNPAINT_PRESSURE_SOLVER=ic)'}, relative residual 1e-11 (src/physics/drying-pressure.mjs)`);
if (PIPELINE) fs.writeFileSync(path.join(out, 'pipeline-plan.json'), JSON.stringify({plan:PIPELINE, overrides:argv0},null,2));
const VALUE_CONFIG = opt('valueplan','') ? JSON.parse(fs.readFileSync(path.resolve(root,opt('valueplan','')))) : null;
// value plan keys nothing reads are logged and exit 3 like unused options (src/planner/config/plan-keys.mjs); --allowunusedplan 1 allows them
if(opt('valueplan',''))reportUnusedPlanKeys({file:path.resolve(root,opt('valueplan','')),pipeline:Boolean(PIPELINE),out,allow:opt('allowunusedplan','0')!=='0'});
if(VALUE_CONFIG?.sheet?.widthMm!=null&&Math.abs(num('sheetmm',VALUE_CONFIG.sheet.widthMm)-VALUE_CONFIG.sheet.widthMm)>1e-6)throw Error(`value plan sheet.widthMm ${VALUE_CONFIG.sheet.widthMm} does not match --sheetmm ${num('sheetmm',VALUE_CONFIG.sheet.widthMm)}`);
ctx.LINE_EDGES=null; ctx.VALUE_PLAN=null; ctx.VALUE_ACTIVE=null; ctx.VALUE_OWN_CONTACT=new EpochCells(); ctx.VALUE_PIGMENT_CONTACT=new EpochCells(); ctx.VALUE_COMMAND=0;const VALUE_COUNTS=Array.from({length:5},(_,i)=>({band:i+1,strokes:0,contacts:0}));
// --washsession 1: the shapes of one pass (the fragments of one passage) are laid in one wet session, with no drying
// between them; the sheet dries before the pass and after it. 2: also the passes of one band and region in other
// pigments, charged into the same wet wash. 0 starts every shape on a dry sheet.
// --softwet mm: the plan's soft boundaries get clean water just past them (soft-edges.mjs). Default 0, off.
const SOFT_WET_MM = num('softwet', 0);
const WASH_SESSION = Math.max(0, Math.round(num('washsession', NATIVE_PAINT_MODE.mode==='fast' && opt('valueplan','') ? 1 : 0)));
ctx.WASH_LAST = null;

// where the wall clock goes between the big sections, printed at the end as `phases:` (changes no output)
const WALL_PHASES = [`load ${process.uptime().toFixed(1)}s`]; let phaseT = performance.now();
const phaseMark = name => { const t = performance.now(); WALL_PHASES.push(`${name} ${((t - phaseT) / 1000).toFixed(1)}s`); phaseT = t; if (process.env.PHASE_EXIT === name) { console.log(`phases: ${WALL_PHASES.join(', ')} (PHASE_EXIT)`); process.exit(0); } };

const srcMeta = await sharp(path.resolve(root, opt('image'))).metadata();
bindLineTarget(await lineTargetOf(path.resolve(root, opt('image'))));
ctx.INK_LINES = await holdInk();
const src = sharp(path.resolve(root, opt('image'))).flatten({ background: '#ffffff' }).resize({ width: num('width', 700) });
const { data: PX_SOURCE, info } = await src.removeAlpha().raw().toBuffer({ resolveWithObject: true });
// Material choice is made at intake. Keep only this small decision; the source
// itself is sealed before the first drawing or wash contact.
const SOURCE_PAPER = detectSheetTone(PX_SOURCE,info.width,info.height);
const paperSetupStarted = performance.now();
for (const key of ['drawingguide','penpencil']) if (opt(key,'')) await preparedColourReference(path.resolve(root,opt(key,'')),info.width,info.height,path.resolve(root,opt('image')));
// The comparison preview is an intake artifact. Finalization must never reopen
// the photograph or its raw buffer after the first drawing contact.
const PX_RAW = PX_SOURCE;
await sharp(PX_RAW,{raw:{width:info.width,height:info.height,channels:3}}).jpeg({quality:92}).toFile(path.join(out,'source.jpg'));
// --targetguard gentle|hard|warn|off (bench/guard/no-target.mjs): from the first mark on, px and maps made from it are sealed.
// gentle (default) blocks reads but allows shape-level looks; hard also caps looks (--lookbudget, default 100); warn only records.
const TARGET_GUARD = createTargetGuard({ mode: opt('targetguard', DEFAULT_MODE), targetPaths: [path.resolve(root, opt('image', ''))], log: null, lookBudget: opt('lookbudget', '') === '' ? null : num('lookbudget', HARD_LOOK_BUDGET) });
// Painting-time looks happen only at the step-backs planned here, before the first mark (src/planner/config/step-backs.mjs); with
// --notargetlooks 1 they return null too, so strict mode takes none.
void num('notargetlooks',0);
const STEP_BACKS = createStepBacks(TARGET_GUARD, 1, []);
const paintingLook = STEP_BACKS.look;
process.on('exit', () => { try { fs.mkdirSync(out, { recursive: true }); fs.writeFileSync(path.join(out, 'step-backs.json'), JSON.stringify(STEP_BACKS.record(), null, 2)); } catch (e) { console.error(`step-backs: could not write step-backs.json: ${e.message}`); } });
if (TARGET_GUARD.mode !== 'off') process.on('exit', () => { try { fs.mkdirSync(out, { recursive: true }); writeGuardReport(TARGET_GUARD, out, { image: opt('image', '') }); } catch (e) { console.error(`target guard: could not write target-guard.json: ${e.message}`); } });
ctx.px = TARGET_GUARD.register('px', PX_RAW);
const w = info.width, h = info.height, n = w * h;
// Segments before every painting: SAM's regions of the target, cached by its hash; without SAM the run fails (src/planner/coarse/segment-prep.mjs)
const SEGMENTS_RECORD = await prepareSegments({ image: path.resolve(root, opt('image')), root, out, opt, log: console.log });
// Above 540 px, bristles are capped so GPU strokes fit workgroup memory: (hairs + 2) x (4 + pigments) <= 4000 floats, at most 576.
// Uncapped strokes fall back to the CPU. HAIR_CAP=0 turns the cap off.
// Every painter brush is a section brush (painter-brush.mjs), whose sizes are physical: no density scaling or hair cap.
const createBrush = o => { const b = painterBrushOptions(o); return createBrushRaw(isSection(b) ? b : gpuHairCap(scaleBrushForDensity(b, { renderWidth: w * num('scale', 1) }))); };
// --mmspacing 0|1: space brush dabs by sheet size, not cells, so marks match at any resolution. Default 1 above 540 px.
// --finalwidth own|n: the cells across of the painting this one is a look at (src/planner/config/look-scale.mjs). Default own: this sheet is the painting.
const FINAL_W = (v => finalWidthOf(w, v === 'own' ? null : Number(v)))(opt('finalwidth', 'own'));
if (FINAL_W !== w) console.log(`look: this sheet of ${w} cells is a look at a painting of ${FINAL_W}; its swatches are laid as that painting's are`);
const MM_SPACING_ON = () => { try { return Boolean(mmSpacingDefault(FINAL_W)); } catch { return false; } };
// (a target of fewer cells than the sheet is scrap: a swatch)
const dabSpacing = (o, t) => { if (!MM_SPACING_ON()) return o; const f = dabSpacingFactor({ width: w, finalWidth: FINAL_W, onSheet: !t || t.w >= w }); return { ...(o ?? {}), spacing: (o?.spacing ?? 0.7) * f }; };
const physicalStroke = (b, t, p, o) => physicalStrokeRaw(b, t, p, dabSpacing(o, t));
const candidateContact = (b, t, p, o) => candidateContactRaw(b, t, p, dabSpacing(o, t));
function gpuHairCap(o) {
  let K; try { K = ctx.SHEET_PIGS.length; } catch { K = 16; }
  if (!(w > 540) || process.env.HAIR_CAP === '0' || !(o?.bristles > 0)) return o;
  const cap = Math.min(576, Math.floor(4000 / (4 + K)) - 2);
  return o.bristles > cap ? { ...o, bristles: cap } : o;
}
const ANCHORS = opt('anchors') ? JSON.parse(fs.readFileSync(path.resolve(root,opt('anchors')),'utf8')) : null;
if (ANCHORS) {
 const sha=crypto.createHash('sha256').update(fs.readFileSync(path.resolve(root,opt('image')))).digest('hex');
 if(sha!==ANCHORS.source_sha256) throw new Error('Anchor source hash mismatch');
 if(Math.abs(w/h-ANCHORS.canvas[0]/ANCHORS.canvas[1])>.001) throw new Error('Anchor canvas mismatch');
}


// Intake ends here: all painting decisions use prepared inputs from this point.
const PREPARED = await preparedPaintingInputs({ spec: opt('washplan','required'), root, w, h,
  source: path.resolve(root,opt('image')), paletteFrom: opt('palettefrom',''), drawingOnly: num('drawingonly',0)>0 });
PREPARED.aim = null;
// the plan reads each study's shapes with a slow tool, one after another: they are read side by side from here on
if (PREPARED.stack?.studies && opt('planfile','own') === 'own') startStudyReads(PREPARED.stack.studies.map(st => st.filePath).filter(Boolean), num('sheetmm', DEFAULT_SHEET_MM));
ctx.px = PREPARED.rgb;
const lum = i => 0.2126 * PREPARED.rgb[i * 3] + 0.7152 * PREPARED.rgb[i * 3 + 1] + 0.0722 * PREPARED.rgb[i * 3 + 2];
const TONE_MODE = argv0.includes('--tonestage') ? opt('tonestage','0') : SOURCE_PAPER.toned ? 'auto' : '0', PAPER_RULE = false;
const paperValue = opt('paperrgb',''), paperBase = opt('paperbase','');
// Manual substrate declarations stand; source-paper requests resolve once at intake.
const explicitPaper=argv0.includes('--paperrgb') || /^[0-9.,]+$/.test(paperValue);
// `paperbase source` is a request to infer the substrate, even when an archived
// registry command carries its previous estimate as paperrgb. Re-evaluate the
// exposed paper at intake instead of promoting a painted brown patch to paper.
const sourcePaper=argv0.includes('--paperbase')&&paperBase==='source';
const paperRGB = sourcePaper ? SOURCE_PAPER.paperRGB??SOURCE_PAPER.whiteRGB
  : !explicitPaper&&!argv0.includes('--paperbase')&&!argv0.includes('--tonestage')&&SOURCE_PAPER.toned ? SOURCE_PAPER.paperRGB
  : declaredPaper(explicitPaper ? paperValue : '', argv0.includes('--paperbase') ? paperBase : '', TONE_MODE, num('paperrule',0));
// Studies in the picture's own colours carry its sheet's tone, and the planner lays a study through the sheet: the tone comes
// out of them here, once, or a cream sky is painted tan. (A light sheet is its own reference, value-mix.mjs valueRefOf.)
const STUDIES_SHOW_SHEET = Boolean(PREPARED.stack) && valueRefOf(paperRGB) !== paperRGB
  && studiesShowSheet(PREPARED.stack.studies, bareCells(PX_SOURCE, SOURCE_PAPER.paperRGB ?? paperRGB), paperRGB);
if (STUDIES_SHOW_SHEET) {
  for (const st of PREPARED.stack.studies) { studyOnWhite(st.rgb, paperRGB); if (st.fineRgb) studyOnWhite(st.fineRgb, paperRGB); }
  console.log(`studies: in the picture's own colours; the sheet's tone ${paperRGB.join('/')} is taken out of them once`);
}
const SHEET_TONE = { toned: TONE_MODE !== '0' && paperRGB.some((v,c) => v !== [252,251,248][c]), paperRGB };
fs.writeFileSync(path.join(out,'paper-choice.json'),JSON.stringify({paperRGB,toned:SHEET_TONE.toned,from:sourcePaper?'source paper request remeasured during intake':explicitPaper?'declared substrate':SOURCE_PAPER.toned?'warm exposed sheet measured during intake':'standard white sheet',intake:SOURCE_PAPER},null,2));
const CALIBRATED_PLAN = true;
for (const k of ['calibratedplan', 'instrumentcal', 'darkgain', 'coolgain', 'midgain']) if (optIdx(k) >= 0) throw Error(`--${k} was removed: the plan is calibrated to the declared sheet`);
console.log(`paper: declared substrate ${paperRGB.join('/')}`);
// --palettefrom file: fit the pans to this artwork and paint the photograph with them; content still comes from the photograph.
// --washsplat 1: loaded wash brushes (capacity 50+, dip 0.3+) lay soft round splats instead of hairs (src/physics/brush.mjs). Default off.
// --splatwater s: splat water and wet-film trade, as a multiple of one hair's touch along a sweep. Default 2.
const WASH_SPLAT_SETTINGS={enabled:num('washsplat',0)>0,water:num('splatwater',2)};
setWashSplat(WASH_SPLAT_SETTINGS.enabled,{water:WASH_SPLAT_SETTINGS.water});
// --runcache 0: refit the palette every run instead of reading it from work/cache (src/planner/config/run-cache.mjs). Default 1.
// W2_CACHE_DIR moves the cache: pure, code-and-input-hashed planner entries, so a repeat target reuses them.
// (--washplan edit:EDIT.json,STUDIES is keyed as its studies alone: the edit is applied to the plan AFTER the cached
// steps and is no input of theirs, so an edit of a plan already made reads that plan from the cache instead of making it again)
// (a script is keyed by what it says: each look of a session has its own copy)
const scriptByContent=value=>{const f=/^script:(.+)$/.exec(value)?.[1];return f&&fs.existsSync(path.resolve(root,f))?'script:'+crypto.createHash('sha256').update(fs.readFileSync(path.resolve(root,f))).digest('hex'):value;};
const CACHE_ARGV = {}; for(let i=0;i<argv.length;i++)if(argv[i].startsWith('--')) { const key=argv[i],value=argv[i+1]?.startsWith('--')?true:argv[++i];if(!['--out','--pausedir','--resumestate','--resumeprefix','--allowdirty','--speedprofile','--speedcpu'].includes(key))CACHE_ARGV[key]=outputRelative(key==='--washplan'&&typeof value==='string'?scriptByContent(value.replace(/^edit:[^,]*,/,'')):value,out); }
const planContentHashes=()=>{const hashes={};for(const key of ['valueplan','drawingfile','drawinglast']){const f=opt(key,'');if(f)for(const suffix of ['', '-lines.json','-lines.json.gz','-vectors.json']){const p=path.resolve(root,f+suffix);if(fs.existsSync(p)&&fs.statSync(p).isFile())hashes[key+suffix]=planFileDigest(p,out);}}return hashes;};
const CACHE_PLAN_HASHES=planContentHashes();
const CACHE_CONTEXT={argv:CACHE_ARGV,planHashes:CACHE_PLAN_HASHES,targetSHA256:crypto.createHash('sha256').update(fs.readFileSync(path.resolve(root,opt('image','')))).digest('hex'),mode:opt('mode','fast'),backend:'cpu'};
Object.assign(RUN_CACHE,{context:CACHE_CONTEXT,guard:TARGET_GUARD});
// Steps whose inputs name everything they read (the paper, the palette, the separator, the pen's field, the stock brushes) are
// kept across scripts. Under the whole command line each look of a session missed them all, for its script's file name.
const STEP_CACHE={...RUN_CACHE,context:{}};
const CODE_HASH = RUN_CACHE.enabled ? codeHash(root, [ENTRY_FILE]) : '';
const PALETTE_FROM_FILE = opt('palettefrom', '') && fs.existsSync(path.resolve(root, opt('palettefrom', ''))) ? crypto.createHash('sha256').update(fs.readFileSync(path.resolve(root, opt('palettefrom', '')))).digest('hex') : '';
SPEED_PROFILE?.add('setup:paper-and-cache-key', performance.now() - paperSetupStarted);
const paletteFitStarted = performance.now();
Object.assign(ctx, { LINE_SOURCE, RUN_METHODS, MEDIUM_DECISION, SUBJECT_MEDIUM, argv0, argv, PIPELINE, OPTS_READ, optIdx, NAN_GIVEN, TEXT_READ, WORD_GIVEN, WORD_OK, opt, num,
  optTrack, NATIVE_PAINT_MODE,
  SPEED_CONTACT, SPEED_VALUE_CACHE, SPEED_COVERAGE, SPEED_UNIFORM_PAPER, measurePaper, setLookBox, liftResist,
  VALUE_CONTACT_WORK, OUTPUT_VIDEO, FRAME_POLICY, RECORDING, SPEED_PROFILE, CPU_PROFILE, PAINTER, root, out, STEP_CACHE,
  CODE_STATE, INK_RECIPE, DRAWING_REGISTRATION, RUN_CACHE, holdInk, FAST_BODY_ENABLED,
  FAST_BODY_SPACING, BODY_CADENCE_RECORD, VALUE_CONFIG, VALUE_COUNTS,
  SOFT_WET_MM, WASH_SESSION, WALL_PHASES,
  phaseMark, srcMeta, PX_SOURCE, PX_RAW, TARGET_GUARD, paintingLook, STEP_BACKS, w, h, n, FINAL_W, SEGMENTS_RECORD, createBrush,
  physicalStroke, candidateContact, ANCHORS, PREPARED, lum, TONE_MODE, SHEET_TONE, CALIBRATED_PLAN, PAPER_RULE, paperRGB,
  WASH_SPLAT_SETTINGS, planContentHashes, CODE_HASH, PALETTE_FROM_FILE, paletteFitStarted, SOURCE_SCALE, AUX_GPU });
}
