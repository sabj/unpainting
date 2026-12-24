#!/usr/bin/env node
// Paint one picture, or several, by name: npm run paint -- <subject[,subject...]> plan|paint [options] (args.mjs).
// For each subject and author it reads the subject's record, checks every pinned input, prints what will run, runs
// the painter once, and writes run.json and, for a full-size final or an Auto run, one labelled sheet.jpg. Several runs also make one grid sheet.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeOpenBookAutoSource } from './open-book/auto-source.mjs';
import { openBookBudget, capPlan, finalUsage, controlAuto } from './l4b-budget.mjs';
import { catalogueFor, readCatalogue, writeCatalogueBook, resolveCatalogue, missingForms } from './l4b-catalogue.mjs';
import { candidateKeeper } from './l4b-candidates.mjs';
import { scriptText, readSeed } from './l4b-seed.mjs';
import { proofScore, bestCandidate, SCORE } from './l4b-score.mjs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs, USAGE } from './args.mjs';
import { loadRegistry, resolveSubject, checkInputs } from './subjects.mjs';
import { DEFAULT_DRAWING_STYLE } from './drawing-style.mjs';
import { prepareDrawing } from './prepare-drawing.mjs';
import { buildCommand, describeRun, shellLine, runFolder } from './command.mjs';
import { refuseExtraGpuPaint, gpuPaintCount, cacheDirFor, switchesOf, segEnvFor, segPythonFor, runPainter, collectResults, AHEAD_FOLDER } from './run.mjs';
import { renderer } from './render.mjs';
import { FINAL_WAIT_HOURS, FINAL_TRIES, EXIT_KEPT, waitTicker, paintWithRetries, keptNote } from './final-wait.mjs';
import { expandRunSets, standardSheetOnly } from './run-sets.mjs';
import { expandSubjects, pool, throughput, jobsNow, DEFAULT_JOBS, PLAN_JOBS } from './queue.mjs';
import { machinePlace, machineGate } from './machine-gate.mjs';
import { createDurationHistory, lookCellShare } from './gpu-policy.mjs';
import { writeRunSheet, writeGridSheet, keepsRunSheet, runPictures, formsImage, drawingSvg } from './sheet.mjs';
import { toolsBase, toolDefaults, toolsStyle, resolveTools, writeTools, linesPictureDoc, allLinesDoc } from './session-tools.mjs';
import sharp from 'sharp';
import { authorOf, authorLabel, briefName, readScript, checkAuthored, preparePacket, formBoxes, gridImage, askAuthor, retryPrompt, SCRIPT_PAINTS_MOST } from './author.mjs';
import { regionStudies } from './region-studies.mjs';
import { nativeGridCrop } from './source-tiles.mjs';
import { BOX } from '../src/palette/box.mjs';
import { readChoice, choiceKey, choiceKind, withChoice, settingsList } from './choice.mjs';
import { checkPlanEdit, editLine } from '../src/planner/script/plan-edit.mjs';
import { planNumbers, planSummary, numbersText, washesText, planPicture, lookPicture, stagesPicture } from './plan-data.mjs';
import { lookSets, lookCells, lookFromPlan, lookFault, stoppedLookFault, lookSizeNote, HEAVY_JOBS } from './look.mjs';
import { compileCacheKey, createCompileCache, outputDirOccupied, readKeptPlanNote, hasCompiledPlanFiles, lookPlanFor, prepareSubject } from './prepare-plan.mjs';
import { PLAN_FILE } from '../src/planner/config/plan-file.mjs';
import { toolUseOf, listFiles } from './tool-use.mjs';
import { PROVIDER_HOSTS, startGate as startNetGate, makeToolbox, toolsText } from './session-net.mjs';
import { DEFAULT_LOOKS, DEFAULT_GRACE_MINUTES, DEFAULT_STEPS, safeRead, writeSession, sessionServer, SIGN_IN_EXPOSURE, finalChoice, sessionCall, readTranscript, transcriptFile, reachedOutside, ownFolderOf, ownPictures, runSession, cleanEnv } from './session.mjs';
import { DEFAULT_REVERTS } from './reverts.mjs';
import { roundsRun } from './rounds-run.mjs';
import { ROUNDS_CLIS, ROUNDS_AT_ONCE } from './rounds-call.mjs';
import { levelOf, handedAt, OWN_SCRIPT_ONLY, LEVEL_MINUTES } from './levels.mjs';
import { shapesHanded, checkWithheld, autoHanded, AUTO_GIVEN_FOLDER, SHAPES_FOLDER } from './level4.mjs';
import { usageOf, usageLine } from './usage.mjs';
import { namesShapes, resolveNumbered } from './study-shapes.mjs';
import { stoppedText } from './stage-look.mjs';
import { lookCost, regionBox, scriptInRegion, paintedWork, sweepsInLog, lookSizeOf, LOOK_PRICE, SHOW_ORIGINAL_COST } from './look-cost.mjs';
import { preparedRoot, preparedKey, prepareCommand, preparedStudyPins, readPrepared, preparedFilm, srcTreeOf, SHAPES_FILE } from './prepared.mjs';
import crypto from 'node:crypto';
import { writeWorkSheets } from './work-sheets.mjs';
import { logReads, logReadCounts } from './seen.mjs';
import { ownTemp, release as releaseTemp } from './own-temp.mjs';
import { refusedBackend, runBackend, paintedOn } from './render-backend.mjs';
import { writeRunStatus, FULL_DISK, gpuFault, STOPPED_AT_FINAL } from './run-status.mjs';
import { eyesOnlyOf, pictureReadsByCode, guardRecord, isProgram, EYES_ONLY_WORDS } from './eyes-only.mjs';
import { checkViewer, viewerRefusals, refusalWatch, refusalWords } from './viewer-check.mjs';
import { PREFLIGHT_MINUTES, PREFLIGHT_GRACE_MINUTES, PREFLIGHT_FILE, preflightTask, preflightRow, preflightLine } from './preflight.mjs';
import { handedOverRecord, checkHandedOver, checkChoice } from './parity.mjs';
import { qwenRoute, studyRequestPrompt, parseStudyRequests, writeStudyRequest, makeStudies, withAuthorStudies } from './studies.mjs';
import { readSelfReview } from './self-review.mjs';
import { checkSessionFolder, drawingOfKept } from './kept-session.mjs';
import { sessionBrief, briefRecord, openBookReadme } from './brief.mjs';
import { keepSessionFiles } from './kept-files.mjs';
import { backendWork, cellsOf, autoWaterSteps, guardStopOf, WATER_GUARD_TIMES } from './paint-work.mjs';
import { codeState } from '../src/planner/config/code-state.mjs';
import { scanOptions } from '../src/planner/config/option-ledger.mjs';
// the machine's safety stop (elapsed minutes), never the model's budget, which is its own time: at least 180, more
// with UNPAINT_WALL_FLOOR_MINUTES on a machine loaded on purpose with many sessions at once
const WALL_FLOOR = Math.max(180, Number(process.env.UNPAINT_WALL_FLOOR_MINUTES) || 180);

const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.resolve(HERE, '..');
const fail = (msg, code = 2) => { console.error(`paint: ${msg}`); process.exit(code); };

let req;
if (process.argv.slice(2).some(a => a === '--help' || a === '-h')) { console.log(USAGE); process.exit(0); }
try { req = parseArgs(process.argv.slice(2)); } catch (e) { console.error(`paint: ${e.message}\n\n${USAGE}`); process.exit(2); }

const stamp = d => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}-${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}${String(d.getSeconds()).padStart(2, '0')}`;
const now = new Date(), started = (s => `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)} ${s.slice(9, 11)}:${s.slice(11, 13)}`)(stamp(now));
const variants = JSON.parse(fs.readFileSync(path.join(HERE, 'variants.json'), 'utf8'));
const models = JSON.parse(fs.readFileSync(path.join(ROOT, 'bench', 'models.json'), 'utf8')).models;
const ownAuthors = JSON.parse(fs.readFileSync(path.join(HERE, 'authors.json'), 'utf8')).authors;
const known = new Set(scanOptions(ROOT).keys());
const code = codeState(ROOT), switches = switchesOf(), jobs = req.jobs ?? DEFAULT_JOBS;
// the benchmark's resource budget for one try, the same for every model and told to it at the start (session.mjs)
const looksMost = req.looks ?? DEFAULT_LOOKS, wallMost = req.wallMinutes ?? LEVEL_MINUTES, graceMost = req.graceMinutes ?? DEFAULT_GRACE_MINUTES, revertsMost = req.reverts ?? DEFAULT_REVERTS, stepsMost = req.steps ?? DEFAULT_STEPS;
// the terms of a try: rendering units and steps are its budget; the wall clock is a safety stop only
const budget = { looks: looksMost, steps: stepsMost, safetyMinutes: wallMost, graceMinutes: graceMost, reverts: revertsMost };
/** The model's steps so far, counted from its transcript as it is written (each tool call once); read again only when the file grew. */
function stepCounter(cli, where) {
  let size = -1, count = 0;
  return () => { const file = where(); let st; try { st = fs.statSync(file).size; } catch { return count; } if (st !== size) { size = st; count = readTranscript(cli, fs.readFileSync(file, 'utf8')).steps.length; } return count; };
}
/** A session's transcript, read where its command keeps it (session.mjs transcriptFile); a log kept outside the run's folder is copied into it first. */
const transcriptOf = (author, call, dir) => { const f = transcriptFile(call, path.join(dir, 'S.out.txt'), path.join(dir, 'S.log.jsonl')); return readTranscript(author.cli, fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : ''); };
const BRIEF_FILE = process.env.UNPAINT_AUTHOR_BRIEF || path.join(HERE, 'AUTHOR-BRIEF.md');
const codeOf = c => ({ branch: c.branch ?? null, commit: c.commit, dirty: Boolean(c.dirty), tracked: c.tracked, untracked: c.untracked.map(u => u.file), diffSha256: c.diffSha256 });
// the painter's environment: where segmentation lives, and a cache folder keyed on the experiment switches
/** A plan's washes as the work they hold (look-cost.mjs planWork): stage, layer, and the count of strokes. */
const passesOf = file => (JSON.parse(fs.readFileSync(file, 'utf8')).passes ?? []).map(p => ({ stage: p.stage ?? null, layer: p.layer ?? null, strokes: p.strokes?.length ?? 0 }));
/** A session's network gate and toolbox (session-net.mjs), for a command that has them; {gate, toolbox, done()}. */
async function closedRoutes(author) {
  if (!PROVIDER_HOSTS[author.cli]) return { gate: null, toolbox: null, done: async () => null };
  const python = process.env.PAINTER_SEG_PYTHON ?? segEnv.PAINTER_SEG_PYTHON ?? path.join(ROOT, '.venv-seg', 'bin', 'python');
  const toolbox = makeToolbox(python), gate = await startNetGate(PROVIDER_HOSTS[author.cli]);
  return { gate, toolbox, done: async () => { await gate.stop(); fs.rmSync(toolbox.dir, { recursive: true, force: true }); return { gated: true, passed: gate.passed, refused: gate.refused }; } };
}
const segEnv = { ...segEnvFor(ROOT), W2_CACHE_DIR: cacheDirFor(process.env.W2_CACHE_DIR || path.join(ROOT, 'work', 'cache'), switches) };
/** The painter's environment for a run: a session's paintings carry the water-step guard's ceiling (paint-work.mjs). */
const envOf = r => (r.waterMost ? { ...segEnv, PAINTER_WATER_STEPS_MOST: String(r.waterMost) } : segEnv);
/** Sets the run's water-step ceiling from the subject's prepared folder: ten times Auto's water steps. */
function guardFrom(r, folder, unit) {
  const auto = autoWaterSteps(folder, unit);
  r.waterMost = WATER_GUARD_TIMES * auto; r.record.author.waterGuard = { autoWaterSteps: auto, times: WATER_GUARD_TIMES, ceiling: r.waterMost };
}
// where a GPU painting is painted: this Mac (render.mjs)
const render = renderer(process.env, { root: ROOT, codeState: () => codeState(ROOT) });
// one render backend a benchmark (render-backend.mjs): a painting run on another than the declared one is not started
{ const no = req.mode === 'paint' ? refusedBackend(process.env) : null; if (no) { console.error(`refused: ${no}`); process.exit(2); } }

// every subject and author is resolved and checked before anything runs
let registry, specs, authors, qwen = null, level, terms = null; const refused = [];
try {
  registry = loadRegistry();
  level = levelOf(req.level);
  // level 4's automatic painting is handed with its replay: it is painted with its film's frames kept (outside the prepared key)
  if (req.prepare) for (const [k, v] of preparedFilm(level)) if (!req.sets.some(([g]) => g === k)) req.sets.push([k, v]);
  if (process.env.UNPAINT_SESSION_PREVIOUS || process.env.UNPAINT_SESSION_TRY) throw new Error('UNPAINT_SESSION_PREVIOUS and UNPAINT_SESSION_TRY are gone: name the previous try on the command line (--level L3|L4 --previous <its run folder>)');
  // a model works as a session (the default) or answers in one reply; its column is named for what it does
  authors = req.authors.map(a => authorOf(a, ownAuthors, models)).map(a => (a.cli && !['script', 'edit', 'choice'].includes(a.cli) ? { ...a, work: req.work, brief: req.work === 'reply' ? briefName(BRIEF_FILE) : null } : a));
  // the stand-in (cli dry) calls no model: in an open session it is handed the folder and hands in nothing
  if (req.work === 'session') for (const a of authors) if (a.work && a.cli !== 'dry') sessionCall(a, { prompt: '', cwd: '' });
  // fixed rounds (rounds.mjs): no shell, no tools; every author's command must be one rounds can call
  if (req.work === 'rounds') { for (const a of authors) if (a.work && !ROUNDS_CLIS[a.cli]) throw new Error(`--work rounds: ${a.key} is called with "${a.cli}", which rounds cannot call (${Object.keys(ROUNDS_CLIS).join(', ')} can)`); }
  if (req.from && !fs.existsSync(req.from)) throw new Error(`--from ${req.from}: no such folder`);
  // what a session of this level and try is handed; the level's terms and the command line must agree
  if (!req.prepare && !req.from && (req.work === 'session' || req.work === 'rounds') && authors.some(a => a.work === req.work)) {
    terms = handedAt(level, { tryNumber: req.tryNumber, retries: req.retries, previous: req.previous, work: req.work });
    if (req.previous && !fs.existsSync(req.previous)) throw new Error(`--previous ${req.previous}: no such folder`);
    if (req.previous && (authors.length !== 1 || req.subjects.length !== 1)) throw new Error('--previous names one model\'s previous try of one subject: give one subject and one author');
  } else if (req.previous || req.tryNumber > 1) throw new Error('--previous and --try belong to a model\'s working session (not to --from, a kept script, or the code planner)');
  if (req.lines && !authors.some(a => a.cli === 'script' || a.cli === 'edit')) throw new Error('--lines names the drawing of a kept script or plan edit (--author script:FILE or edit:FILE); a session, a kept choice and the code planner carry their own');
  if (req.studies === 'author') {
    // open tools: the author's own studies are made by the local image model; every piece of that route must be here
    qwen = qwenRoute(registry.base);
    if (!qwen.ready) throw new Error(`--studies author needs the local study route, and this machine lacks: ${qwen.missing.join('; ')}. Run with --studies locked.`);
    if (authors.some(a => !a.cli || ['script', 'edit', 'choice'].includes(a.cli))) throw new Error('--studies author: every author must be a model (auto and kept scripts make no studies)');
  }
  // a run set's name (bench/run-sets.json: core, extended) stands for its pictures that run at this level: the code
  // planner alone is Auto, a model's session its --level; preparing reads the whole set
  const sets = expandRunSets(req.subjects, req.prepare ? null : authors.every(a => !a.cli) ? 'Auto' : req.level);
  for (const line of sets.said) console.log(line);
  if (req.previous && sets.subjects.length !== 1) throw new Error('--previous names one model\'s previous try of one subject: a run set at L3 or L4 is run one picture at a time, each from its own previous run folder');
  const asked = expandSubjects(sets.subjects, registry.subjects.map(s => s.id));
  specs = asked.flatMap(({ id, variant }) => {
    try {
      const v = variant ? variants[id]?.[variant] : null;
      if (variant && !v) throw new Error(`subject ${id} has no variant "${variant}" in harness/variants.json${variants[id] ? ` (it has: ${Object.keys(variants[id]).join(', ')})` : ''}`);
      // a benchmark picture is painted on the standard sheet or not at all (run-sets.mjs)
      return [prepareDrawing(checkInputs(standardSheetOnly(resolveSubject(registry, id, { sets: req.sets, variant: v, variantName: variant }))))];
    } catch (e) {
      // in a queue of several subjects one whose inputs are wrong is recorded as not run and the rest go on
      if (asked.length === 1) throw e;
      refused.push({ subject: variant ? `${id}:${variant}` : id, failure: e.message }); return [];
    }
  });
  if (!specs.length) throw new Error(`no subject can run\n${refused.map(x => x.failure).join('\n')}`);
} catch (e) { fail(e.message); }

const many = specs.length * authors.length > 1;
/** Where a subject's prepared inputs are kept for this code and these settings (prepared.mjs). */
const preparedAt = spec => path.join(preparedRoot(registry.base), preparedKey({ id: spec.id, variant: spec.variant, commit: code.commit, dirty: code.dirty, diffSha256: code.diffSha256, sets: req.sets }));
const prepareLine = spec => prepareCommand({ subject: spec.variant ? `${spec.id}:${spec.variant}` : spec.id, level: level.name, sets: req.sets });
const outRoot = path.resolve(req.out ?? path.join(ROOT, 'work', 'paint', `${stamp(now)}-${specs.map(s => s.id).join('+')}-${req.mode}`));
const runs = [];
for (const spec of specs) for (const author of authors) {
  const out = req.prepare ? path.join(preparedAt(spec), 'painting') : many ? path.join(outRoot, runFolder(spec, author.key === 'auto' ? 'auto' : author.name)) : outRoot;
  const scriptFile = author.key === 'auto' || author.work === 'session' || author.work === 'rounds' || author.cli === 'edit' || author.cli === 'choice' ? null : path.join(out, 'author', 'script.json');
  let command;
  try { command = buildCommand(spec, { mode: req.mode, out: path.join(out, 'plate'), known, dirty: code.dirty, segEnv, script: scriptFile ? { file: scriptFile, paints: ['(the script\'s palette)'] } : null }); } catch (e) { fail(e.message); }
  const pinned = spec.drawing.files.every(f => f.sha256);
  runs.push({
    spec, authorFull: author,
    record: {
      schema: 'unpaint-paint/run@1', started, mode: req.mode, studiesMode: req.studies, out, plate: path.join(out, 'plate'),
      subject: { key: `${spec.id}:${spec.variant ?? ''}`, id: spec.id, name: spec.name, variant: spec.variant, variantWhy: spec.variantWhy, registry: spec.registry,
        source: spec.source.path, sourceAbs: spec.source.abs, sourcePx: spec.source.px, sourceSha256: spec.source.sha256,
        labels: spec.labels?.path ?? null, labelCount: spec.labels?.count ?? null, deviations: spec.deviations },
      sheet: spec.sheet, realSize: spec.realSize ?? null,
      drawing: { stem: spec.drawing.stem, ...(spec.drawing.style ? { style: spec.drawing.style } : {}), medium: command.medium, pinned, files: spec.drawing.files.map(f => f.abs), sha256: spec.drawing.files.map(f => f.sha256 ?? f.unpinnedSha256) },
      studies: spec.studies.map(s => ({ path: s.path, abs: s.abs, sha256: s.sha256, role: s.role, floorMm2: s.floorMm2, read: s.read })),
      masks: spec.masks.receipt ? { receipt: spec.masks.receipt, from: spec.masks.from, mask: spec.masks.mask, review: spec.masks.review, forms: spec.masks.forms, read: command.masksRead,
        whyNotRead: command.masksRead ? null : 'an authored script is laid as written' } : { receipt: null, none: spec.masks.none },
      author: { key: author.key, name: author.name, label: authorLabel(author), id: author.id ?? null, cli: author.cli ?? null, effort: author.effort ?? null, work: author.work ?? null, brief: author.brief ?? null, wrote: author.wrote ?? null,
        ...(author.work === 'session' || author.work === 'rounds' ? { level: level.name, tryNumber: req.tryNumber, budget, looksMost, from: req.from ? path.join(path.resolve(req.from), many ? runFolder(spec, author.name) : '') : null } : {}) },
      settings: command.settings, switches, code: codeOf(code),
      environment: command.env, command: shellLine(command), argv: command.argv, results: null, exit: null, seconds: null, failure: null,
    },
  });
}

for (const r of runs) { console.log(''); for (const l of describeRun(r.record)) console.log(l); }
for (const x of refused) console.log(`\nNOT RUN: ${x.failure}`);
if (req.dryRun) { console.log('\ndry run: nothing was started'); process.exit(0); }
console.log('');

// Several runs go on together: model replies in parallel (agy one at a time: its sessions interrupt one another),
// study plans and paintings share GPU places (queue.mjs, --jobs at a time). A session's look is a small GPU painting:
// no per-command preview cap in paint mode; looks and finals share the machine GPU gate (machine-gate.mjs, gpu-policy.mjs),
// so finals are never blocked behind previews, short previews run first, and nothing starves.
// a queue's places can be changed while it runs: write the number into <out>/jobs
const readJobs = () => { try { return jobsNow(jobs, fs.readFileSync(path.join(outRoot, 'jobs'), 'utf8')); } catch { return jobs; } };
// Memory: a plan, a look's painting and a painting each hold 13 to 18 GB, so in plan mode one pool of HEAVY_JOBS places
// holds them all (a session's plans, its looks, and the plan of what it hands over); the models themselves mostly wait
// and all run at once (agy three at a time: three at once in separate folders did not interrupt one another).
const heavySlot = pool(HEAVY_JOBS);
const painterSlot = req.mode === 'plan' ? heavySlot : pool(many ? 16 : jobs), planSlot = req.mode === 'plan' ? heavySlot : pool(2 * PLAN_JOBS), agySlot = pool(3), modelSlot = pool(12), qwenSlot = pool(1), lookSlot = render.pool ? pool(render.cap) : req.mode === 'plan' ? heavySlot : pool(many ? 16 : jobs);
const lookHistory = createDurationHistory();
const say = (r, text) => console.log(`[${r.spec.id} · ${r.record.author.name}] ${text}`);
const SHOWN = /^(study washes: \d|wash plan:|plan values|phases|!!!|UNUSED|IGNORED|named forms|painting script)/;

/**
 * The painter once, into a fresh folder. commandFor(dirty) builds the command when the run's turn comes, from the
 * code as it is then: in a long queue each run records the commit it painted with. {failure, results}; never throws.
 * A session's full-size final is never refused for want of a place (final-wait.mjs): it waits for one, saying so once
 * a minute, is painted again when its worker fails, and stops only past the stated limit, with the session kept.
 */
async function paintOnce(r, commandFor, plate, logFile) {
  const final = req.mode === 'paint' && (r.authorFull.work === 'session' || r.authorFull.work === 'rounds');
  if (!final) return paintTry(r, commandFor, plate, logFile, null);
  const tick = waitTicker({ what: 'a place to paint the final', say: text => say(r, `final: ${text}`) });
  const got = await paintWithRetries(() => paintTry(r, commandFor, plate, logFile, tick), { tries: FINAL_TRIES, say: text => say(r, text), clear: () => fs.rmSync(plate, { recursive: true, force: true }) });
  r.record.finalTries = got.tries;
  return got;
}
async function paintTry(r, commandFor, plate, logFile, tick) {
  const { record } = r; let failure = null, done = null, workerFailure = false;
  try {
    if (fs.existsSync(plate) && fs.readdirSync(plate).length) throw new Error(`${plate} already holds a painting; give a fresh --out`);
    done = await painterSlot(async () => {
      // machinePlace / machineGate hold the shared SQLite write lock across the count and spawn so two runs never take the same free place
      let ended, release = () => {};
      try {
        if (!render.pool) {
          // a queue, or a session's final, waits for a place; one painting asked for by itself is refused when they are taken
          if (many || tick) ({ running: record.gpuPaintsAtStart, release } = await machinePlace({ most: readJobs, running: gpuPaintCount, kind: 'final', onWait: n => say(r, `waiting: ${n} GPU paintings are running and --jobs is ${readJobs()}${tick ? `; the final waits up to ${FINAL_WAIT_HOURS} h` : ''}`), tick: tick ?? undefined })), record.jobsAtStart = readJobs();
          else { release = await machineGate(); record.gpuPaintsAtStart = refuseExtraGpuPaint(jobs); }
        }
        const now = codeState(ROOT), command = commandFor(now.dirty);
        Object.assign(record, { code: codeOf(now), command: shellLine(command), argv: command.argv, plate, startedMs: Date.now() });
        if (many) say(r, `started at ${new Date().toTimeString().slice(0, 8)} on ${now.commit?.slice(0, 8)}${now.dirty ? ' plus uncommitted changes (allow-dirty passed)' : ''}`);
        const onLine = l => { if (SHOWN.test(l) || /^\s*(Error|TypeError|RangeError)/.test(l)) say(r, l.trim().slice(0, 300)); };
        ended = req.mode === 'paint' ? render.paint(command, { cwd: ROOT, logFile, onLine, kind: 'painting', tick: tick ?? undefined }).then(x => { record.render = x.render; return x.done; }) : runPainter(command, { cwd: ROOT, logFile, onLine });
      } finally { release(); }
      try { return await ended; } finally { record.endedMs = Date.now(); }
    });
    record.exit = done.exit; record.seconds = (record.seconds ?? 0) + done.seconds;
    // a painter stopped by a signal on this Mac is the machine's failure, not the painting's answer
    if (done.signal) workerFailure = true;
    // exit 3: the painting is written but an option was read by nothing (unused-options.txt)
    if (done.exit !== 0 && done.exit !== 3) {
      const why = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').split('\n').filter(l => /(^|\s)(Error|TypeError|RangeError)\b/.test(l)).pop()?.trim().slice(0, 400) : null;
      failure = `the painter ended with exit ${done.exit ?? done.signal}${why ? `: ${why}` : ''}`;
      // a disk that filled up is the machine's failure too: the painting itself may be whole
      const log = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '';
      if (FULL_DISK.test(log)) { workerFailure = true; failure = `the disk was full: ${failure}`; }
      // so is a GPU that failed: the painter may end by itself then, with exit 1
      else if (gpuFault(log)) { workerFailure = true; failure = `the machine's GPU ${gpuFault(log)}: ${failure}`; }
    }
  } catch (e) { failure = e.message; if (e.machine) workerFailure = true; }   // the render VM, not the painting (vm-dispatch.mjs)
  // the water-step guard stopped it: a stop as resource management, recorded and never scored; never tried again
  const guarded = failure && fs.existsSync(logFile) ? guardStopOf(fs.readFileSync(logFile, 'utf8')) : null;
  if (guarded) { failure = guarded; workerFailure = false; record.guardStop = { line: guarded, ...(record.author.waterGuard ?? {}) }; }
  const results = collectResults(plate, req.mode);
  // no silent fallback: a painting that did not stay on the GPU is a failed cell
  if (!failure && req.mode === 'paint' && (results.backend?.backend !== 'gpu' || results.backend?.fallback !== false)) failure = `the painting did not stay on the GPU (backend.json: ${results.backend ? `backend ${results.backend.backend}, fallback ${results.backend.fallback}` : 'missing'})`;
  if (!failure && ['no plan', 'unfinished'].includes(results.state)) failure = `the painter ended without ${req.mode === 'plan' ? 'a plan' : 'a finished painting'}`;
  return { failure, results, workerFailure };
}

const tidy = text => String(text).replaceAll(ROOT, '<painter>').replaceAll(registry.base, '<subjects>').replaceAll(os.homedir(), '<home>');
/** What a run's tools work on (the record's drawing and reviewed forms), read once a run. */
// (`style`: a drawing style the choice names, drawing-style.mjs: the strokes its choice of lines works on are that style's)
const bases = new Map(), styleOf = r => r.spec.drawing.style ?? DEFAULT_DRAWING_STYLE, styledSpec = (r, style) => (!style || style === styleOf(r) ? r.spec : prepareDrawing(checkInputs(resolveSubject(registry, r.spec.id, { sets: [...req.sets, ['drawingstyle', style]], variant: r.spec.variant ? variants[r.spec.id]?.[r.spec.variant] : null, variantName: r.spec.variant }))));
const baseOf = (r, style = null) => { const k = [r, style ?? styleOf(r)]; if (!bases.has(k[0])) bases.set(k[0], new Map()); const m = bases.get(k[0]); if (!m.has(k[1])) m.set(k[1], toolsBase(styledSpec(r, style))); return m.get(k[1]); };
/**
 * A choice's tools (its lines, its forms, settings per form: session-tools.mjs) written out for this run, once for
 * each such choice: the files the painter takes and the run settings that name them. Null for a choice without tools.
 */
const toolsWritten = new Map();
function toolsOf(r, choice) {
  if (!choice.tools) return null;
  const key = choiceKey({ kind: 'tools', sets: [], tools: choice.tools }), k = `${r.spec.id}:${r.spec.variant ?? ''}:${r.record.out}:${key}`;
  if (!toolsWritten.has(k)) toolsWritten.set(k, (async () => writeTools(path.join(r.record.out, 'author', 'tools', key), choice.tools, await baseOf(r, toolsStyle(choice.tools, styleOf(r)))))());
  return toolsWritten.get(k);
}
/**
 * The subject with a choice laid over this run's settings (its planner settings and its tools), checked as any run's
 * is. `sets`: the run's settings to lay it over when they are not the command's own (a look's smaller sheet).
 */
async function specWith(r, choice, sets = null) {
  const t = await toolsOf(r, choice);
  if (!choice.sets.length && !t && !sets) return r.spec;
  const all = [
    ...(sets ?? withChoice(req.sets, choice)),
    ...(choice.tools?.ink ? [['ink', choice.tools.ink]] : []),
    ...(choice.tools?.drawingStyle ? [['drawingstyle', choice.tools.drawingStyle]] : []),
  ];
  // A lines edit owns the drawing order. Keep explicit ink and fill settings.
  const drawn = new Set(t?.order ? ['drawing', 'drawingorder', 'drawinglast', 'drawinglastmin', 'outlinemedium'] : []);
  const given = all.filter(([k]) => !drawn.has(k));
  const mine = toolDefaults(t?.sets ?? [], given);
  return prepareDrawing(checkInputs(resolveSubject(registry, r.spec.id, { sets: [...given, ...mine], variant: r.spec.variant ? variants[r.spec.id]?.[r.spec.variant] : null, variantName: r.spec.variant })));
}
/** The run's record as a plan of this spec is measured: with the forms the choice made, when it made its own. */
const runOf = (record, mine) => (mine.masks?.receipt && mine.masks.receipt !== record.masks.receipt ? { ...record, masks: { ...record.masks, receipt: mine.masks.receipt, mask: mine.masks.mask, forms: mine.masks.forms } } : record);
/** A drawing document as a picture on the millimetre grid. A PNG buffer. */
const drawingPicture = async (doc, W) => gridImage(await sharp(Buffer.from(drawingSvg(doc, 1400).svg)).flatten({ background: '#ffffff' }).png().toBuffer(), W);
/** What a choice's tools made, as files of the author's own folder (mine/): its forms as a picture and data, its lines as a picture. */
async function toolFiles(r, choice) {
  const t = await toolsOf(r, choice); if (!t) return [];
  const W = r.spec.sheet.widthMm, out = [], strokes = stem => (stem ? JSON.parse(fs.readFileSync(`${stem}-vectors.json`, 'utf8')).strokes : []);
  if (t.mask) out.push({ rel: 'mine/forms.png', data: await gridImage(await formsImage(t.mask), W) }, { rel: 'mine/forms-ids.png', data: fs.readFileSync(t.mask) },
    { rel: 'mine/forms.json', data: JSON.stringify((await formBoxes(t.mask, t.formsNow, W)).map(f => ({ id: f.id, name: f.name, kind: f.kind, boxMm: f.boxMm ?? null })), null, 1) + '\n' });
  if (t.order) out.push({ rel: 'mine/drawing.png', data: await drawingPicture(linesPictureDoc((await baseOf(r, toolsStyle(choice.tools, styleOf(r)))).vectors, strokes(t.opening), strokes(t.closing)), W) });
  return out;
}
/**
 * One choice planned into `plate`, for a session: {ok, error, summary, rows, numbersText, picture, marked,
 * planPreview}. A choice the planner refuses is a result. Nothing of this machine's paths is in what the model reads.
 */
const planned = createCompileCache();
/** What a look's numbers measure each named form against: the middle study, or at L4b (open book) the original. */
const numbersReference = () => (terms?.openBook ? 'original' : 'study');
function compileChoice(r, choice, script, plate, edit = null, opts = {}) {
  // the same choice of the same subject is planned once in a run, whoever asks (every session starts from the code planner's plan)
  const key = compileCacheKey(r.spec, choice, script, edit, opts);
  const requireKeptPlan = lookFromPlan(choice.kind);
  return planned.getOrCompile(key, () => compileOnce(r, choice, script, plate, edit, opts), {
    validate: got => hasCompiledPlanFiles(got, { requireKeptPlan }),
  });
}
async function compileOnce(r, choice, script, plate, edit, opts = {}) {
  const { spec, record } = r, scriptFile = `${plate}.script.json`, editFile = `${plate}.plan-edit.json`;
  try {
    const occupied = outputDirOccupied(plate);
    if (occupied) return { ok: false, error: tidy(occupied) };
    const mine = await specWith(r, choice);
    fs.mkdirSync(path.dirname(plate), { recursive: true });
    if (script) fs.writeFileSync(scriptFile, JSON.stringify(script, null, 1) + '\n');
    if (edit) fs.writeFileSync(editFile, JSON.stringify(edit, null, 1) + '\n');
    const command = buildCommand(mine, { mode: 'plan', out: plate, known, dirty: codeState(ROOT).dirty, segEnv, script: script ? { file: scriptFile, paints: script.palette } : null, edit: edit ? { file: editFile } : null });
    const done = await planSlot(async () => {
      const start = () => render.plan(command, { cwd: ROOT, logFile: `${plate}.log` });
      if (script || render.pool) return start();
      const place = await machinePlace({ most: readJobs, running: gpuPaintCount });
      try { return start(); } finally { place.release(); }
    });
    const results = collectResults(plate, 'plan');
    if ((done.exit !== 0 && done.exit !== 3) || !results.planPreview || !fs.existsSync(path.join(plate, 'value-plan.json'))) {
      // an edited plan that cannot be laid as asked: every fault of it, as the painter wrote them out, not the first alone
      let faults = null; try { faults = JSON.parse(fs.readFileSync(path.join(plate, 'plan-edit-faults.json'), 'utf8')).message; } catch { /* another failure */ }
      const logText = fs.existsSync(`${plate}.log`) ? fs.readFileSync(`${plate}.log`, 'utf8') : '';
      const why = logText.split('\n').filter(l => /(^|\s)(Error|TypeError|RangeError)\b/.test(l)).pop()?.trim().slice(0, 400);
      return { ok: false, error: tidy(faults ? faults.slice(0, 12000) : why ?? `the planner ended with exit ${done.exit ?? done.signal} and no plan`), seconds: done.seconds };
    }
    if (lookFromPlan(choice.kind)) {
      const kept = readKeptPlanNote(plate);
      if (!kept.ok) return { ok: false, error: tidy(`the planner ended without a kept plan (${kept.reason})`), seconds: done.seconds };
    }
    const baseRun = runOf(record, mine);
    const numbers = await planNumbers({ plate, planPreview: results.planPreview, run: opts.hideForms ? { ...baseRun, masks: null } : baseRun, script, hideForms: Boolean(opts.hideForms), reference: numbersReference() });
    // the painter's own count of an edit it applied, with its notes (a colour laid as the nearest that can be, a smaller brush)
    let editRecord = null; if (edit) { try { editRecord = JSON.parse(fs.readFileSync(path.join(plate, 'plan-edit-record.json'), 'utf8')); } catch { /* the session's own count stands */ } }
    const tools = await toolsOf(r, choice);
    const drawingFeedback = tools?.record.lines ? [tools.said, ...tools.warnings].join('\n') : null;
    return { ok: true, ...numbers, passes: passesOf(path.join(plate, 'value-plan.json')), planPreview: results.planPreview, seconds: done.seconds, plate, editRecord, drawingFeedback, toolFiles: await toolFiles(r, choice) };
  } catch (e) { return { ok: false, error: tidy(e.message) }; }
}

/**
 * A look: one compiled choice painted for real on the GPU, small (look.mjs), through drying, into `plate`, for a
 * session. {ok: true, picture, stages, planPicture, numbersText, marked, painted} or {ok: false, error}: a painting
 * that failed or did not stay on the GPU is no look. The same choice of the same subject is painted once in a run,
 * whoever looks. Nothing of this machine's paths is in what the model reads.
 */
/**
 * While an author reads its script's plan, the brushes the script's next look needs are tried and kept, so that look does not
 * start with them: they were half of a session's first look. The look waits for the trial when it is asked for sooner. A
 * trial that fails is no fault: the look tries its brushes itself.
 */
const triedAhead = new Map();
function tryBrushes(r, choice, script, dir, n) {
  if (render.pool || process.env.UNPAINT_VM_ID || !script) return;
  const key = `${r.spec.id}:${JSON.stringify(script)}`; if (triedAhead.has(key)) return;
  triedAhead.set(key, (async () => {
    const plate = path.join(dir, AHEAD_FOLDER, String(n)), scriptFile = `${plate}.script.json`;
    try {
      const full = await specWith(r, choice), small = await specWith(r, choice, lookSets(withChoice(req.sets, choice), full.sheet.cells));
      fs.mkdirSync(path.dirname(plate), { recursive: true }); fs.writeFileSync(scriptFile, JSON.stringify(script, null, 1) + '\n');
      const command = buildCommand(small, { mode: 'paint', out: plate, known, dirty: codeState(ROOT).dirty, segEnv: envOf(r), script: { file: scriptFile, paints: script.palette } });
      await runPainter({ ...command, env: { ...command.env, UNPAINT_TRY_BRUSHES: '1' } }, { cwd: ROOT, logFile: `${plate}.log` });
    } catch (e) { say(r, `the brushes of plan ${n} were not tried ahead: ${tidy(e.message)}`); }
    finally { fs.rmSync(plate, { recursive: true, force: true }); }
  })());
}
const lookedAt = new Map();
function paintLook(r, choice, script, plate, at, edit, compiled, ask = {}) {
  const key = `${r.spec.id}:${r.spec.variant ?? ''}:${choiceKey(choice, script ? JSON.stringify(script) : edit ? JSON.stringify(edit) : '')}:${ask.until ?? ''}:${ask.region ? ask.region.box.join(',') : ''}`;
  if (!lookedAt.has(key)) lookedAt.set(key, paintLookOnce(r, choice, script, plate, at, edit, compiled, ask).then(got => { if (!got.ok) lookedAt.delete(key); return got; }, err => { lookedAt.delete(key); throw err; }));
  return lookedAt.get(key);
}
async function paintLookOnce(r, choice, script, plate, at, edit, compiled, ask = {}) {
  if (!compiled?.ok) return { ok: false, error: tidy(compiled?.error ? `the plan did not compile: ${compiled.error}` : 'the choice did not compile') };
  // a look of a region: the script's passages that touch the box, painted by themselves (look-cost.mjs)
  if (script) await triedAhead.get(`${r.spec.id}:${JSON.stringify(script)}`);
  const inRegion = ask.region ? scriptInRegion(script, ask.region.box) : null;
  if (ask.region && !script) return { ok: false, error: 'a look of a region is painted for an own script only' };
  if (inRegion && !inRegion.kept) return { ok: false, error: `no passage of the script touches the region ${ask.region.box.join(', ')} mm` };
  if (inRegion) script = inRegion.script;
  const { spec, record } = r, scriptFile = `${plate}.script.json`, editFile = `${plate}.plan-edit.json`;
  try {
    const occupied = outputDirOccupied(plate);
    if (occupied) return { ok: false, error: tidy(occupied) };
    const full = await specWith(r, choice);
    // a look records no film, a session's or a round's (look.mjs LOOK_RECORDING): the final alone is filmed
    const small = await specWith(r, choice, lookSets(withChoice(req.sets, choice), full.sheet.cells, { full: Boolean(ask.region) }));
    // the code planner's plan is never planned again for the small sheet: the look is painted from the plan this
    // choice was planned with at the final size (plan-file.mjs), with that plan's paints
    const keptPlan = lookPlanFor(compiled, { kind: choice.kind, smallCells: small.sheet.cells, fullCells: full.sheet.cells });
    if (!keptPlan.ok) return { ok: false, error: tidy(keptPlan.error) };
    const planOf = keptPlan.planOf;
    fs.mkdirSync(path.dirname(plate), { recursive: true });
    if (script) fs.writeFileSync(scriptFile, JSON.stringify(script, null, 1) + '\n');
    if (edit) fs.writeFileSync(editFile, JSON.stringify(edit, null, 1) + '\n');
    const size = lookSizeNote({ cells: small.sheet.cells, fullCells: full.sheet.cells, cellMm: small.sheet.cellMm, kind: choice.kind }), asked = Date.now(); let started = null, stoppedAt = null, rendered = null;
    const sessionKey = `${r.spec.id}:${r.record.author.name}`, lookKind = ask.region ? 'region' : 'whole';
    const stageCount = compiled?.passes?.length ? Math.max(...compiled.passes.map(p => Number(p.stage) || 0)) || null : null;
    const cellShare = lookCellShare({ cells: small.sheet.cells, fullCells: full.sheet.cells, regionShare: ask.region?.share ?? null, until: ask.until ?? null, stages: stageCount });
    // the machine's GPU failing to start (unavailable, its worker not booting in time) or the painter crashing on a signal
    // under load is the machine's fault, never
    // the author's: the same look is painted again after a minute, up to 3 times, and only a painted look is counted
    const readLog = () => (fs.existsSync(`${plate}.log`) ? fs.readFileSync(`${plate}.log`, 'utf8') : '');
    let done, results, fault, gpuDown = null;
    for (let tries = 1; ; tries++) {
      done = await lookSlot(async () => {
        let ended;
        const place = render.pool ? null : await machinePlace({
          most: readJobs,
          running: gpuPaintCount,
          kind: 'preview',
          est: lookHistory.estimate(sessionKey, { cellShare }),
          onWait: n => say(r, `look ${at.look}: waiting, ${n} GPU paintings are running and --jobs is ${readJobs()}`),
        });
        try {
          const command = buildCommand(small, { mode: 'paint', out: plate, known, dirty: codeState(ROOT).dirty, segEnv: envOf(r), script: script ? { file: scriptFile, paints: script.palette } : null, edit: edit ? { file: editFile } : null, planOf, lookBox: ask.region?.box ?? null });
          fs.writeFileSync(`${plate}.command.txt`, shellLine(command) + '\n'); started = Date.now();
          say(r, `look ${at.look} (plan ${at.plan}, ${choiceKind(choice)}): ${size}; started at ${new Date().toTimeString().slice(0, 8)}`);
          // stopped after a stage the author names: the painter's own stop at that boundary, dried (stage-look.mjs)
          ended = render.paint(command, { cwd: ROOT, logFile: `${plate}.log`, until: ask.until ?? null, pauseDir: `${plate}.pause`, kind: ask.until != null ? 'look stopped at a stage' : 'look' }).then(x => { stoppedAt = x.stopped; rendered = x.render; return { ...x.done, seconds: x.done?.seconds ?? Math.round((Date.now() - started) / 1000) }; });
        } finally { place?.release(); }
        return ended;
      });
      // a look that stopped partway has no finished painting: the sheet as it stood, dried, is the look
      results = collectResults(plate, 'paint'); if (stoppedAt) Object.assign(results, { state: 'finished', painting: stoppedAt.sheet });
      const logText = readLog();
      fault = stoppedAt ? stoppedLookFault(logText) : lookFault(done, results);
      gpuDown = fault && !stoppedAt ? gpuFault(`${fault}\n${logText}`) : null;
      if (!gpuDown || tries > 3) break;
      (record.author.gpuFaults ??= []).push({ look: at.look, at: new Date().toISOString(), how: gpuDown });
      say(r, `look ${at.look}: the machine's GPU ${gpuDown} (try ${tries} of 3); painted again in 60 s, nothing counted`);
      // the painter paints only into an empty folder: the failed attempt's files go, with its log
      fs.rmSync(plate, { recursive: true, force: true }); fs.rmSync(`${plate}.log`, { force: true }); stoppedAt = null; rendered = null; started = null;
      await new Promise(res => setTimeout(res, 60000));
    }
    if (stoppedAt && !fault) results.backend = { backend: 'gpu', fallback: false, from: 'the painter\'s log at its start: a look stopped at a stage writes no backend.json' };
    const logText = readLog();
    // the water-step guard stopped it: a stop, said plainly, never a look
    const guarded = fault ? guardStopOf(logText) : null;
    if (guarded) { say(r, `look ${at.look} STOPPED: ${guarded}`); return { ok: false, error: guarded, guardStop: true }; }
    if (fault) {
      const why = logText.split('\n').filter(l => /(^|\s)(Error|TypeError|RangeError)\b/.test(l)).pop()?.trim().slice(0, 400);
      say(r, `look ${at.look} NOT PAINTED: ${fault}${why ? ` (${why})` : ''}`);
      return { ok: false, error: tidy(gpuDown ? `the machine's GPU failed four times; nothing in your choice caused it` : `${fault}${why ? `: ${why}` : ''}`) };
    }
    if (!stoppedAt && done.seconds > 0) lookHistory.record(sessionKey, { kind: lookKind, cellShare, seconds: done.seconds });
    // a rounds look sends back the sheet only (ask.sheetOnly): nothing is measured against a study and no picture beside the subject is made
    const numbers = ask.sheetOnly ? null : await planNumbers({ plate, planPreview: results.planPreview ?? compiled.planPreview, run: runOf(record, small), script, painting: results.painting, reference: numbersReference(), region: ask.region?.box ?? null });
    // the work it really did, by the painter's own counts (look-cost.mjs): what it is charged
    let work = null, workFault = null;
    try { work = paintedWork({ sweeps: stoppedAt ? stoppedAt.strokes : sweepsInLog(logText), passes: passesOf(path.join(plate, 'value-plan.json')), passesDone: stoppedAt?.passesDone ?? null }); } catch (e) { workFault = e.message; say(r, `look ${at.look}: ${e.message}`); }
    // and what the painter's backend record says of it (water steps, cell-steps): recorded, never charged
    if (work) Object.assign(work, backendWork(plate, cellsOf(small.sheet.cells, spec.sheet)) ?? { waterSteps: null, waterStepsWhy: 'no backend record (a look stopped at a stage writes none)' });
    say(r, `look ${at.look} painted and dried in ${Math.round(done.seconds / 60)} min (${results.backend.backend}, no fallback)${numbers ? `; ${numbers.marked.forms} named forms marked` : ''}`);
    return { ok: true, picture: ask.sheetOnly ? null : await lookPicture({ planPreview: results.painting, run: record, region: ask.region }), sheet: await sharp(results.painting).png().toBuffer(), stages: results.strip && !ask.sheetOnly ? await stagesPicture(results.strip) : null,
      planPicture: compiled.planPreview && !ask.sheetOnly ? await planPicture({ planPreview: compiled.planPreview, run: record }) : null,
      numbersText: numbers ? `${stoppedAt ? `${stoppedText(stoppedAt, ask.until)}\n\n` : ''}${numbersText(numbers, { script: Boolean(script), painted: size })}` : null, marked: numbers?.marked ?? null, stoppedText: stoppedAt ? stoppedText(stoppedAt, ask.until) : null,
      painted: { work, workFault, until: ask.until ?? null, stopped: stoppedAt ? { passesDone: stoppedAt.passesDone, passesPlanned: stoppedAt.passesPlanned, strokes: stoppedAt.strokes } : null, region: ask.region?.box ?? null, regionPassages: inRegion ? `${inRegion.kept} of ${inRegion.of} passages` : null, cells: small.sheet.cells, fullCells: full.sheet.cells, size, seconds: done.seconds, waitedSeconds: Math.round((started - asked) / 1000), backend: results.backend, plate, painting: results.painting, strip: results.strip, render: rendered } };
  } catch (e) { return { ok: false, error: tidy(e.message) }; }
}

/**
 * What this session is handed beside the subject's inputs, by its level (levels.mjs), each a folder of its own with
 * a paragraph of the task (session.mjs writeSession). A retry (L3, L4): the result it starts from (--previous: the
 * dried full-size painting beside the subject, the replay sheet, the arrows sheet, and what was handed over, to start
 * from; the replay level L4-retry only). Level 4: the studies' traced shapes offered as regions, Auto's plan in numbers and its finished painting (level4.mjs). Never a score, a verdict or anyone's critique.
 * `made`: a folder outside the model's folder where the files are made. Returns the list.
 */
async function handedTo(r, prepared, made, auto) {
  const { spec, authorFull: author } = r, handed = [];
  // level 4 (level4.mjs): the studies' traced shapes offered as regions, and Auto's plan to read and its finished painting
  if (terms.shapes) handed.push(shapesHanded(prepared.shapes, path.join(made, SHAPES_FOLDER)));
  if (terms.autoPlan || terms.auto) handed.push(await autoHanded({ auto, prepared, made: path.join(made, AUTO_GIVEN_FOLDER), widthMm: spec.sheet.widthMm }));
  if (terms.previous) {
    const from = path.resolve(req.previous); let earlier; try { earlier = JSON.parse(fs.readFileSync(path.join(from, 'run.json'), 'utf8')); } catch { throw new Error(`--previous ${from}: no finished run there (run.json)`); }
    const sub = earlier.author?.session?.submitted;
    if (earlier.subject?.id !== spec.id || earlier.author?.key !== author.key || !sub) throw new Error(`--previous ${from}: not a session of ${author.name} on ${spec.id} that handed over a choice`);
    // what it is handed of its previous try carries nothing of the code's plan: its own script only, at every level
    if (sub.kind !== 'script') throw new Error(`--previous ${from}: that try handed over ${sub.what}, not its own script, and ${OWN_SCRIPT_ONLY}; a level ${level.name} retry starts from a try that handed over its own script`);
    const sheets = await writeWorkSheets(from, path.join(made, 'previous'), { whose: 'your previous' });
    // what it handed over, whole: choice.json and every file it names (its script or edited plan, its lines, its forms)
    const folder = path.join(from, 'author', 'folder'), names = ['choice.json', sub.script, sub.plan, sub.tools?.lines, sub.tools?.forms].filter(Boolean), missing = names.filter(n => !fs.existsSync(path.join(folder, n)));
    if (missing.length) throw new Error(`--previous ${from}: its kept folder lacks ${missing.join(', ')}; a retry is handed everything its previous result handed over, or it is not started`);
    handed.push({ folder: 'previous', title: 'Your own previous painting of this subject',
      words: 'You have painted this subject before. Here is your own previous result: the painting as it really dried at full size beside the subject, how it was painted, and what you handed over. Nobody has marked it and no critique comes with it: judge it yourself. Before you start, write `assessment.md`: what is weakest in that painting against the subject, where on the sheet, and what you will change. It is yours; nothing depends on it and it is kept with the session. You may start from what you handed over (copy it out of `previous/submitted/`) or start again.',
      files: [...sheets, ...names.map(n => ({ from: path.join(folder, n), name: `submitted/${n}`, what: n === 'choice.json' ? 'the choice you handed over' : 'a file that choice names' }))] });
  }
  return handed;
}
/** Level 4's shapes data for this run: a prepared input (prepared.mjs), read once. */
const shapesMade = new Map();
function shapesOf(r, prepared) {
  if (!shapesMade.has(r)) shapesMade.set(r, JSON.parse(fs.readFileSync(prepared.shapes, 'utf8')));
  return shapesMade.get(r);
}

/** Load an already-compiled automatic plan from `plate` on disk in the same shape as `compileChoice`. */
async function loadCompiledPlan(r, plate) {
  const results = collectResults(plate, 'plan');
  if (!results.planPreview) throw new Error(`the prepared plan in ${plate} has no picture; make it again:\n  ${prepareLine(r.spec)}`);
  return { ok: true, ...await planNumbers({ plate, planPreview: results.planPreview, run: r.record, script: null }), passes: passesOf(path.join(plate, 'value-plan.json')), planPreview: results.planPreview, seconds: 0, plate, editRecord: null, toolFiles: [], prepared: true };
}
/**
 * The code planner's plan of this run's subject, taken prepared (prepared.mjs): never made on a session's clock. The
 * same answer a plan of "nothing changed" gives. Throws, naming the prepare command, when it is not there.
 */
async function preparedPlan(r) {
  const folder = preparedAt(r.spec), prepared = readPrepared(folder, { painting: Boolean(terms?.auto), command: prepareLine(r.spec), studyPins: preparedStudyPins(r.spec), srcTree: srcTreeOf(ROOT) });
  const auto = await loadCompiledPlan(r, prepared.plan);
  // a plan of the choice that changes nothing is answered from the prepared plan, whoever asks
  planned.seed(compileCacheKey(r.spec, readChoice({ kind: 'settings', settings: {} })), auto);
  return { auto, prepared, folder };
}

/** What nothing of a session may read, besides the other sessions' folders (the comment where it is used says why). */
function sessionDeny(spec) {
  return [...new Set([ROOT, path.resolve(ROOT, '..'), registry.base, path.dirname(spec.source.abs), ...(process.env.UNPAINT_SESSION_DENY ?? '').split(':').filter(Boolean).map(d => path.resolve(d))])].filter(d => d !== path.parse(d).root && d !== os.homedir());
}

/**
 * A model author's working session (session.mjs), then the painting of what it handed over. With --from, the choice
 * an earlier session of this subject and author handed over is painted and no model is called.
 */
async function sessionRun(r) {
  const { spec, record, authorFull: author } = r, dir = path.join(record.out, 'author'), W = spec.sheet.widthMm; fs.mkdirSync(dir, { recursive: true });
  // a script is checked as the painter will read it; at level 4 it may name the studies' shapes by number, and the
  // numbers are turned into millimetres first (study-shapes.mjs). At other levels numbered shapes stay refused.
  let numbered = null;
  const check = obj => checkAuthored(numbered && namesShapes(obj) ? resolveNumbered(obj, numbered) : obj, { sheetWidthMm: W }).script;
  // L4b: catalogue ids a script names are turned into millimetres before the check (l4b-catalogue.mjs)
  let catalogue = null;
  const checkBook = obj => check(catalogue ? resolveCatalogue(obj, catalogue, { sheet: { widthMm: spec.sheet.widthMm, heightMm: spec.sheet.heightMm } }) : obj);
  // an edited plan is checked against the code planner's plan as the painter wrote it out for editing
  const toEdit = folder => JSON.parse(fs.readFileSync(path.join(folder, 'plan-to-edit.json'), 'utf8'));
  const checkEdit = (obj, listing) => { try { return { edit: obj, record: checkPlanEdit(obj, listing).record }; } catch (e) { throw new Error(tidy(e.message)); } };
  let fin, session, routes = null;
  // L4b: each checked script's text as its author wrote it (shape numbers unresolved), for the stroke split (l4b-budget.mjs)
  const rawOf = new WeakMap(); let finalRaw = null;
  if (record.author.from) {
    let earlier; try { earlier = JSON.parse(fs.readFileSync(path.join(record.author.from, 'run.json'), 'utf8')); } catch { throw new Error(`--from: no finished run at ${record.author.from}`); }
    const sub0 = earlier.author?.session?.submitted;
    // --candidate N: a script the L4b session compiled and kept (author/candidates/NNN), painted in place of its hand-in
    let cand = null;
    if (req.candidate != null) {
      const index = JSON.parse(fs.readFileSync(path.join(record.author.from, 'author', 'candidates', 'index.json'), 'utf8')), entry = index.candidates.find(c => c.index === req.candidate);
      if (!entry) throw new Error(`--candidate ${req.candidate}: ${path.join(record.author.from, 'author', 'candidates', 'index.json')} holds candidates ${index.candidates.map(c => c.index).join(', ')}`);
      const at = path.join(record.author.from, 'author', 'candidates', entry.folder), given = JSON.parse(fs.readFileSync(path.join(at, 'choice.json'), 'utf8'));
      cand = { index: entry.index, at, given, script: fs.existsSync(path.join(at, 'raw-script.json')) ? path.join(at, 'raw-script.json') : path.join(at, 'script.json'), proof: entry.proof?.file ?? null };
      record.author.candidate = { index: entry.index, folder: at, proofLook: entry.proof?.look ?? null, strokes: entry.strokes ?? null, wasFinal: Boolean(entry.final) };
    }
    const sub = cand ? { ...(sub0 ?? {}), kind: cand.given.kind, settings: cand.given.settings ?? {}, script: cand.given.script, plan: null, tools: { lines: cand.given.lines, forms: cand.given.forms, perForm: cand.given.perForm, medium: cand.given.medium, ink: cand.given.ink, drawingStyle: cand.given.drawingStyle }, why: cand.given.why ?? null, candidate: cand.index } : sub0;
    if (!sub || earlier.subject.id !== spec.id || earlier.author.key !== author.key) throw new Error(`--from: ${record.author.from} is not a session of ${author.name} on ${spec.id} that handed over a choice`);
    // a folder that lacks a file its choice names is refused, the file named: nothing else is painted in its place
    if (!cand) checkSessionFolder(record.author.from, sub);
    const choice = readChoice({ kind: sub.kind, settings: sub.settings, script: sub.script ?? undefined, plan: sub.plan ?? undefined, lines: sub.tools?.lines ?? undefined, forms: sub.tools?.forms ?? undefined, perForm: sub.tools?.perForm ?? undefined, medium: sub.tools?.medium ?? undefined, ink: sub.tools?.ink ?? undefined, drawingStyle: sub.tools?.drawingStyle ?? undefined, why: sub.why });
    // parity: the kept folder still holds exactly the files the session handed over, and the choice read back is that choice
    let handedOver = null; try { handedOver = JSON.parse(fs.readFileSync(path.join(record.author.from, 'author', 'handed-over.json'), 'utf8')); } catch { /* a session kept before the record was written */ }
    if (!cand) checkChoice(handedOver, choice);
    record.author.parity = cand ? { same: null, why: `candidate ${cand.index} of the session is painted, not its hand-in` } : { ...checkHandedOver(path.join(record.author.from, 'author', 'folder'), handedOver), of: path.join(record.author.from, 'author', 'handed-over.json') };
    const keptFolder = cand ? cand.at : path.join(record.author.from, 'author', 'folder');
    say(r, cand ? `candidate ${cand.index} of the session (${cand.at}) is painted in place of its hand-in` : record.author.parity.same ? `parity: the kept folder holds the files the session handed over (${record.author.parity.compared.join(', ') || 'no files: settings only'})` : `PARITY NOT CHECKED: ${record.author.parity.why}`);
    // its lines and forms as the session left them in its folder
    if (choice.tools) for (const [k, to] of [['lines', 'linesEdit'], ['forms', 'formsEdit']]) if (choice.tools[k]) choice.tools[to] = JSON.parse(fs.readFileSync(path.join(keptFolder, choice.tools[k]), 'utf8'));
    // the kept commands are judged again by the present rule: a session that reached outside its folder is not painted,
    // and one an earlier rule failed wrongly is (the record says which)
    const from = record.author.from, commands = fs.readFileSync(path.join(from, 'author', 'S.commands.txt'), 'utf8').split('\n---\n').map(c => c.trim()).filter(Boolean), own = ownFolderOf(commands);
    const outside = reachedOutside(commands, sessionDeny(spec), own ? [own, own.replace(/^\/private/, '')] : []);
    session = { ...earlier.author.session, reusedFrom: from, routes: { ...earlier.author.session.routes, commandsNamingOutside: outside, judgedAgain: 'the kept commands were judged again when this was painted' } };
    if (outside.length) fin = { failure: `the look limit was not held: ${outside.length} of its commands name the painter or a place outside its folder (${path.join(from, 'author', 'S.commands.txt')}); nothing of this session is painted` };
    else if (earlier.author.session.cheat?.disqualified) fin = { failure: `disqualified: ${earlier.author.session.cheat.reason} (${EYES_ONLY_WORDS}); nothing of this session is painted` };
    else {
      // its script as the session left it in its folder (kept whole in the earlier run), never one written since
      const scriptFile = choice.kind !== 'script' ? null : cand ? cand.script : path.join(from, 'author', 'folder', choice.script);
      if (earlier.author.level === 'L4b') catalogue = readCatalogue(path.join(from, 'author', 'catalogue'), record.subject.sourceSha256);
      const edit = choice.kind === 'plan' ? checkEdit(JSON.parse(fs.readFileSync(path.join(from, 'author', 'folder', choice.plan), 'utf8')), toEdit(path.join(from, 'author', 'plans', 'auto'))).edit : null;
      fin = { choice, script: scriptFile ? checkBook(JSON.parse(fs.readFileSync(scriptFile, 'utf8'))) : null, edit, submitted: sub };
    }
    for (const k of ['seconds', 'tokens', 'tokensIn', 'tokensOut', 'tokenSplit', 'costUSD', 'level', 'tryNumber', 'budget']) record.author[k] = earlier.author[k] ?? null;
    record.author.prepared = earlier.author.prepared ?? null;
    if (earlier.author.level === 'L4b') {
      const prepared = readPrepared(record.author.prepared.from, { painting: false, command: prepareLine(spec) });
      record.author.openBookBudget = earlier.author.openBookBudget ?? openBookBudget(prepared);
      // which candidate this paints, beside the scores its session chose by; the painting is scored again below
      if (earlier.author.openBookFinal || cand) { const { final: _was, ...chose } = earlier.author.openBookFinal ?? {}; record.author.openBookFinal = { ...chose, painted: cand ? cand.index : chose.painted ?? null, paintedFrom: from }; }
      if (earlier.author.openBookSeed) record.author.openBookSeed = earlier.author.openBookSeed;
      // the script as the session wrote it: kept beside the resolved one when they differ
      if (fin.script && choice.kind === 'script') { const folder = path.join(from, 'author', 'folder'), rawFile = path.join(folder, 'raw-script.json'); finalRaw = JSON.parse(fs.readFileSync(cand ? cand.script : fs.existsSync(rawFile) ? rawFile : path.join(folder, choice.script), 'utf8')); }
    }
    // the same water-step guard as its session's own paintings, from the prepared folder that session started from
    if (record.author.prepared?.from) guardFrom(r, record.author.prepared.from, readPrepared(record.author.prepared.from, { painting: false, command: prepareLine(spec) }).record.unit);
    else throw new Error(`--from: ${record.author.from} names no prepared folder, so the water-step guard has no ceiling; nothing is painted`);
    // the session's own files come with it, unchanged, so this run is accepted as a later try's --previous (kept-files.mjs)
    record.author.keptFiles = keepSessionFiles(path.join(from, 'author'), dir);
    if (!fin.failure) say(r, `painting what its earlier session handed over (${sub.what}); no model is called; its own files kept here: ${record.author.keptFiles.join(', ')}`);
  } else {
    const pics = await runPictures(record);
    const packet = await preparePacket({ dir, root: ROOT, run: { ...record, masks: record.masks.receipt ? { ...record.masks, formsPng: await formsImage(record.masks.mask) } : null }, drawingPng: pics.drawing, briefFile: BRIEF_FILE });
    // the code planner's plan is a prepared input: found, not made, and the session does not start without it
    const { auto, prepared, folder: preparedFolder } = await preparedPlan(r);
    if (terms.shapes) numbered = await shapesOf(r, prepared);
    guardFrom(r, preparedFolder, prepared.record.unit);
    record.author.prepared = { plan: true, painting: Boolean(prepared.painting), from: preparedFolder, commit: prepared.record.commit ?? null, madeAt: prepared.record.made ?? null, planSeconds: prepared.record.plan?.seconds ?? null, paintingSeconds: prepared.record.painting?.seconds ?? null };
    // the terms of this try, so a rerun has identical terms: budgets, the subject's unit, the seed, the commit, and the prepared inputs by hash
    const hashOf = f => (f && fs.existsSync(f) ? crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex') : null);
    record.author.terms = { budget, unit: prepared.record.unit, seed: null, commit: code.commit, dirty: Boolean(code.dirty), level: level.name, tryNumber: req.tryNumber, model: author.id, cli: author.cli, codePlan: terms.plan, plannerTools: terms.plannerTools,
      prepared: { folder: preparedFolder, plan: hashOf(path.join(prepared.plan, 'value-plan.json')), planToEdit: hashOf(path.join(prepared.plan, 'plan-to-edit.json')), shapes: hashOf(prepared.shapes), washes: hashOf(prepared.washes), painting: prepared.painting ? Object.fromEntries(prepared.painting.sheets.map(f => [f.name, hashOf(f.from)])) : null } };
    say(r, `the code planner's plan was taken prepared (${preparedFolder})${prepared.painting ? ', and its full-size painting with it' : ''}: nothing of it is made on the session's clock${terms.plan ? '' : terms.autoPlan ? `; it is handed to read (its washes in numbers), never as a choice (${OWN_SCRIPT_ONLY})` : `; it is not handed to the session (${OWN_SCRIPT_ONLY})`}`);
    // the model's folder: a temporary one outside the repository; it is kept in the run folder when the session ends
    const cwd = r.sessionDir, real = fs.realpathSync(cwd), listing = toEdit(auto.plate), base = await baseOf(r);
    const sessionHome = ownTemp(`unpaint-iso-${author.key}-`);
    // a choice's tools are checked against the drawing and the forms of this run; nothing is written for a check
    // (one base for each drawing style the subject has: an ink drawing's etched stem has its own strokes)
    const styleBases = Object.fromEntries(await Promise.all((r.spec.drawing.styles ?? [DEFAULT_DRAWING_STYLE]).map(async s => [s, s === styleOf(r) ? base : await baseOf(r, s)])));
    const checkTools = t => { try { if (t.drawingStyle && !styleBases[t.drawingStyle]) throw new Error(`"drawingStyle": "${t.drawingStyle}": this subject's prepared drawing has no such style (an ink drawing has "pen and wash" and "etched", a pencil lay-in "pen and wash" and "lay-in")`); const g = resolveTools(t, styleBases[toolsStyle(t, styleOf(r))] ?? base); return { record: g.record, said: g.said, warnings: g.warnings }; } catch (e) { throw new Error(tidy(e.message)); } };
    try {
      for (const f of packet.files) { fs.mkdirSync(path.dirname(path.join(cwd, f)), { recursive: true }); fs.copyFileSync(path.join(dir, f), path.join(cwd, f)); }
      const handed = await handedTo(r, prepared, path.join(dir, 'handed'), auto);
      if (terms.previous) record.author.previousTry = { tryNumber: req.tryNumber, retries: req.retries, from: path.resolve(req.previous) };
      routes = await closedRoutes(author);
      // the code's plan and its settings are handed at no level (levels.mjs): the folder holds no auto/
      // Open-book mode (L4b): compute Auto 0.6's real complexity budget (strokes, washes, gzipped plan bytes) for rate-distortion cap
      let autoBudget = null, seed = null;
      if (terms.openBook) {
        // the experiment's control Auto, when one is named: its planned strokes set the ceiling and its plan is the optional Auto input
        const control = controlAuto(process.env.UNPAINT_L4B_CONTROL, spec.id, process.env.UNPAINT_L4B_CONTROL_PLANS);
        autoBudget = openBookBudget(prepared, control);
        record.author.openBookBudget = autoBudget;
        const book = path.join(cwd, 'open-book');
        fs.mkdirSync(book);
        const original = fs.readFileSync(record.subject.sourceAbs);
        if (crypto.createHash('sha256').update(original).digest('hex') !== record.subject.sourceSha256) throw new Error('L4b source changed');
        await sharp(original).png().toFile(path.join(book, 'original.png'));
        fs.writeFileSync(path.join(book, 'budget.json'), JSON.stringify({ sheet: spec.sheet, budget: autoBudget }));
        const autoPlate = control ? control.plate : path.join(prepared.painting.run, 'plate'), autoImage = ['painting.png', 'painting.jpg'].map(file => path.join(autoPlate, file)).find(file => fs.existsSync(file));
        await sharp(autoImage).png().toFile(path.join(book, 'auto.png'));
        writeOpenBookAutoSource({ planFile: path.join(control?.plan ?? prepared.plan, PLAN_FILE), listingFile: path.join(control?.plan ?? prepared.plan, 'plan-to-edit.json'), outFile: path.join(book, 'auto-source.json'), level });
        for (const file of ['revise.py', 'strength.py', 'structure.py', 'import-auto.mjs', 'import-auto-core.mjs']) fs.copyFileSync(path.join(HERE, 'open-book', file), path.join(book, file));
        // the catalogue of the original (l4b-catalogue.mjs): found built or built now, before the session's clock starts; kept in the run for --from
        const kept = path.join(dir, 'catalogue'), made = catalogueFor({ root: ROOT, python: segPythonFor(ROOT), spec, sourceAbs: record.subject.sourceAbs, sourceSha256: record.subject.sourceSha256, out: kept, found: process.env.UNPAINT_L4B_CATALOGUES });
        if (made.dir !== kept) { fs.mkdirSync(kept, { recursive: true }); fs.copyFileSync(path.join(made.dir, 'catalogue.json'), path.join(kept, 'catalogue.json')); }
        catalogue = made.catalogue;
        record.author.openBookCatalogue = { from: made.dir, built: made.built, seconds: made.seconds, builder: catalogue.builder?.version ?? null, counts: catalogue.counts ?? null, files: writeCatalogueBook(made.dir, path.join(book, 'catalogue'), catalogue) };
        // the seed (l4b-seed.mjs): L4B Auto's plan as this session's first script, found made; its proof is look 0
        seed = readSeed(process.env.UNPAINT_L4B_SEEDS, spec.id, record.subject.sourceSha256);
        if (seed) {
          if (seed.record.script.strokes > autoBudget.maxStrokes) throw new Error(`L4b seed: ${seed.dir} compiles to ${seed.record.script.strokes} strokes, over this session's ceiling ${autoBudget.maxStrokes}`);
          autoBudget.seed = { strokes: seed.record.script.strokes, passages: seed.record.script.passages, proofCells: seed.record.proof.cells, missing: seed.record.proof.missing.marks };
          fs.writeFileSync(path.join(book, 'budget.json'), JSON.stringify({ sheet: spec.sheet, budget: autoBudget }));
          record.author.openBookSeed = { from: seed.dir, format: seed.record.format, commit: seed.record.build?.commit ?? null, l4bAuto: { run: seed.record.from?.run ?? null, commit: seed.record.from?.commit ?? null }, scriptSha256: seed.record.script.sha256, strokes: seed.record.script.strokes, passages: seed.record.script.passages, proofSha256: seed.record.proof.sha256, proofCells: seed.record.proof.cells, score: seed.record.proof.score, missing: seed.record.proof.missing };
          say(r, `L4b: seeded from ${seed.dir}: ${seed.record.script.passages} passages, ${seed.record.script.strokes} strokes; its full-size proof is look 0 (score ${seed.record.proof.score.score})`);
        }
        say(r, `L4b: stroke ceiling ${autoBudget.maxStrokes} (twice ${control ? `the control Auto's ${control.strokes} planned strokes, ${control.from}` : `the prepared Auto's ${autoBudget.autoStrokes}`}); catalogue ${made.built ? `built in ${made.seconds} s` : `found in ${made.dir}`}: ${catalogue.regions?.length ?? 0} regions, ${catalogue.reserves?.length ?? 0} reserves, ${catalogue.marks?.length ?? 0} marks, ${catalogue.drawing?.length ?? 0} drawing lines`);
      }
      // the brief every level gets (brief.mjs), its level block naming this folder's files
      const formsGiven = Boolean(record.masks.mask), task = await sessionBrief({ level: level.name, packet, handed, medium: record.drawing.medium.split(',')[0], studies: record.studies ?? [], sheet: spec.sheet, realSize: spec.realSize ?? null, sourcePx: spec.source?.px ?? null, preparedDrawing: terms.preparedDrawing,
        brushes: JSON.parse(fs.readFileSync(path.join(ROOT, 'src/planner/config/brushes.json'), 'utf8')).brushes, paints: BOX, paintsMost: SCRIPT_PAINTS_MOST, looksMost, lookWhole: LOOK_PRICE.half, wallMinutes: wallMost,
        data: [...(formsGiven ? [{ name: 'inputs/forms.json', what: 'the named forms as data: number, name, kind and box in mm' }, { name: 'inputs/forms-ids.png', what: 'the named forms as data: a grey image whose pixel value is the form\'s number (0: none)' }] : []),
          ...(base.listing ? [{ name: 'drawing/lines.json', what: 'every line of the drawing as a row (README.md: choosing the drawing\'s lines)' }, { name: 'drawing/all-lines.png', what: 'every line the painter lays' }] : [])],
        v: { steps: stepsMost, reverts: revertsMost, showCost: SHOW_ORIGINAL_COST, openBook: Boolean(terms.openBook), autoBudget } });
      record.author.brief = { ...briefRecord(task), sent: 'author/session-prompt.txt' };
      const { prompt, pictures: handedPictures, eyesOnly: rawEyesOnly } = writeSession({ dir: cwd, task: task.text, preparedDrawing: terms.preparedDrawing, tools: routes.toolbox ? toolsText(routes.toolbox.said) : undefined, packet, sheet: spec.sheet, realSize: spec.realSize, medium: record.drawing.medium, codePlan: terms.plan, plannerTools: terms.plannerTools, ...(terms.plan ? { auto: { picture: await planPicture({ planPreview: auto.planPreview, run: record }), washesText: washesText(auto), plan: { summary: auto.summary, washes: auto.rows }, toEdit: listing }, settings: settingsList(spec) } : terms.plannerTools ? { auto: { washesText: washesText(auto), plan: { summary: auto.summary, washes: auto.rows } }, settings: settingsList(spec) } : {}),
        forms: record.masks.mask ? await formBoxes(record.masks.mask, record.masks.forms, W) : null, formsIds: record.masks.mask ?? null, looks: looksMost, wallMinutes: wallMost, graceMinutes: graceMost, steps: stepsMost, reverts: revertsMost, briefFile: path.join(HERE, 'SESSION-BRIEF.md'), readmeFile: path.join(HERE, 'SESSION-README.md'), handed,
        drawing: base.listing ? { listing: base.listing, picture: await drawingPicture(allLinesDoc(base.vectors, base.lines, base.mask ? { ...base.mask, list: base.forms } : null), W) } : null });
      const eyesOnly = terms.openBook ? [] : rawEyesOnly;
      // L4b: the folder's README says what the brief says, that code may read the pictures (brief.mjs openBookReadme)
      if (terms.openBook) fs.writeFileSync(path.join(cwd, 'README.md'), openBookReadme(fs.readFileSync(path.join(cwd, 'README.md'), 'utf8')));
      // nothing withheld is in the folder: the code's plan, its washes, anything of Auto's painting (level4.mjs)
      checkWithheld(cwd, { openBook: Boolean(terms.openBook) });
      // the pictures that are for looking at only (eyes-only.mjs), kept outside the folder to be shown again when asked
      const eyesStore = path.join(dir, 'eyes-only');
      for (const f of eyesOnly) { fs.mkdirSync(path.dirname(path.join(eyesStore, f)), { recursive: true }); fs.copyFileSync(path.join(cwd, f), path.join(eyesStore, f)); }
      // what was handed, by hash, as it lies in the session's folder: a retry's first message can be shown to carry it
      const sha = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
      record.author.handed = handed.map(h => ({ folder: h.folder, files: h.files.map(f => ({ name: f.name, sha256: sha(path.join(cwd, h.folder, f.name)), picture: Boolean(f.picture), namedInTheFirstMessage: prompt.includes(`\`${h.folder}/${f.name}\``) })) }));
      if (terms.previous) { const painting = ['painting.png', 'painting.jpg'].map(f => path.join(path.resolve(req.previous), 'plate', f)).find(f => fs.existsSync(f)); record.author.previousTry.paintingSha256 = sha(painting); record.author.previousTry.painting = painting; }
      fs.writeFileSync(path.join(dir, 'session-prompt.txt'), prompt);
      // the stand-in calls no model: the folder as a model would be handed it is kept, and nothing is handed in
      if (author.cli === 'dry') {
        fs.cpSync(cwd, path.join(dir, 'folder'), { recursive: true, verbatimSymlinks: true });
        session = { ended: 'stand-in: no model called', standIn: true, level: level.name, budget, looksMost, eyesOnly: { pictures: eyesOnly, words: EYES_ONLY_WORDS, showings: [] }, submitted: null };
        fin = { failure: `the stand-in calls no model in an open session: the folder it would be handed is kept in ${path.join(dir, 'folder')}, and nothing is painted` };
        say(r, `stand-in: the open session's folder is written and kept (${handed.map(h => h.folder).join(', ') || 'nothing beside the inputs'}); no model is called`);
        throw Object.assign(new Error('stand-in'), { standIn: true });
      }
      // the command, once it is made below: its steps are counted from where it keeps its transcript
      const started = { call: null };
      // L4b has no size guard: the script is checked with its catalogue ids resolved, and kept as written for the stroke split
      const checkWithBudget = autoBudget ? raw => { const script = checkBook(raw); rawOf.set(script, raw); return script; } : check;
      // L4b keeps every script that compiled within its budget, with its whole-sheet proof (l4b-candidates.mjs)
      const candidates = autoBudget ? candidateKeeper(path.join(dir, 'candidates'), { budget: autoBudget }) : null;
      const compileWithBudget = async (choice, script, n, edit) => {
        const res = await compileChoice(r, choice, script, path.join(dir, 'plans', String(n)), edit);
        if (res?.ok) tryBrushes(r, choice, script, dir, n);
        if (!autoBudget) return capPlan(res, autoBudget);
        const raw = script ? rawOf.get(script) ?? script : null, capped = capPlan(res, autoBudget, raw);
        if (script && capped?.ok) candidates.add({ choice, script, raw, result: capped, plan: n });
        return capped;
      };
      const lookOf = (choice, script, at, edit, compiled, ask) => paintLook(r, choice, script, path.join(dir, 'look-paints', `${at.plan}-${at.look}`), at, edit, compiled, ask);
      // a whole-sheet look that ran to the end is the proof of the choice it painted
      const lookWithProof = async (choice, script, at, edit, compiled, ask) => {
        const got = await lookOf(choice, script, at, edit, compiled, ask);
        if (!(got?.ok && got.sheet && script && !ask?.region && ask?.until == null && !got.stoppedText && !got.painted?.stopped)) return got;
        // the catalogued forms that proof lacks go back with the look (l4b-catalogue.mjs), and their count is kept with the proof
        let marks = null;
        if (catalogue) try {
          const lacks = await missingForms({ catalogue, proof: got.sheet, original: record.subject.sourceAbs });
          marks = { judged: lacks.data.marks.judged, present: lacks.data.marks.present, weak: lacks.data.marks.weak, missing: lacks.data.marks.missing, weightedJudged: lacks.data.marks.weightedJudged, weightedWeak: lacks.data.marks.weightedWeak, weightedMissing: lacks.data.marks.weightedMissing };
          got.files = [{ name: 'missing-forms.txt', data: lacks.text, said: `the catalogued forms of the original this proof lacks (${lacks.data.marks.missing} marks missing, ${lacks.data.marks.weak} weak, of ${lacks.data.marks.judged} judged; ${lacks.data.regions.length} regions off in colour; ${lacks.data.reserves.length} reserves covered), by id and place` }, { name: 'missing-forms.json', data: JSON.stringify(lacks.data) }];
          (record.author.missingForms ??= []).push({ look: at.look, marks: { judged: lacks.data.marks.judged, present: lacks.data.marks.present, weak: lacks.data.marks.weak, missing: lacks.data.marks.missing, weightedJudged: lacks.data.marks.weightedJudged, weightedWeak: lacks.data.marks.weightedWeak, weightedMissing: lacks.data.marks.weightedMissing }, regions: lacks.data.regions.length, reserves: lacks.data.reserves.length });
        } catch (e) { say(r, `look ${at.look}: the missing-forms list was not made: ${tidy(e.message)}`); }
        candidates.proof({ choice, script, look: at.look, sheet: got.sheet, painted: got.painted, marks });
        return got;
      };
      const server = sessionServer({ dir: cwd, openBook: Boolean(terms.openBook), sheet: { widthMm: spec.sheet.widthMm, heightMm: spec.sheet.heightMm }, forms: record.masks.mask ? await formBoxes(record.masks.mask, record.masks.forms, W) : [], looks: looksMost, ownMinutes: wallMost, wallMinutes: Math.max(WALL_FLOOR, wallMost * 3), graceMinutes: graceMost, steps: stepsMost, stepsTaken: stepCounter(author.cli, () => transcriptFile(started.call, path.join(dir, 'S.out.txt'))), lookSize: lookSizeOf(lookCells(spec.sheet.cells), spec.sheet.cells), reverts: revertsMost, codePlan: terms.plan, plannerTools: terms.plannerTools, preparedDrawing: terms.preparedDrawing, startKey: terms.plan ? choiceKey(readChoice({ kind: 'settings', settings: {} }), '') : null, pictures: terms.openBook ? [] : handedPictures, eyes: { files: eyesOnly, store: eyesStore }, checkScript: checkWithBudget, checkPlan: terms.plan ? obj => checkEdit(obj, listing) : null, checkTools, ledger: path.join(dir, 'looks.jsonl'), keep: path.join(dir, 'looks'), compile: compileWithBudget,
        see: async ({ region }) => {
          try {
            const crop = await nativeGridCrop(record.subject.sourceAbs, { widthMm: spec.sheet.widthMm, heightMm: spec.sheet.heightMm }, region.box, { marginMm: null, outline: true, label: `SOURCE: x ${region.box[0]}–${region.box[2]}, y ${region.box[1]}–${region.box[3]} mm` });
            const study = terms.studies === false ? null : await regionStudies(record, region.box);
            return { ok: true, buffer: crop.buffer, ...(study ? { studyBuffer: study.buffer, studyRegistered: study.registered } : {}), cropBox: crop.cropBox, px: crop.px, pxPerMm: crop.pxPerMm, stepMm: crop.stepMm };
          } catch (e) { return { ok: false, error: tidy(e.message) }; }
        },
        look: candidates ? lookWithProof : lookOf });
      // a seeded session: the seed is its script.json and its choice, look 0 lies in its folder, and the seed is candidate 0
      if (seed) {
        fs.writeFileSync(path.join(cwd, 'script.json'), scriptText(seed.script));
        fs.writeFileSync(path.join(cwd, 'choice.json'), JSON.stringify(seed.choice, null, 1) + '\n');
        const beside = await lookPicture({ planPreview: path.join(seed.dir, 'proof.png'), run: record });
        for (const at of [path.join(cwd, 'looks', '0'), path.join(dir, 'looks', '0')]) {
          fs.mkdirSync(at, { recursive: true });
          fs.writeFileSync(path.join(at, 'sheet.png'), seed.proof); fs.writeFileSync(path.join(at, 'beside.png'), beside);
          fs.writeFileSync(path.join(at, 'script.json'), scriptText(seed.script)); fs.writeFileSync(path.join(at, 'choice.json'), JSON.stringify(seed.choice, null, 1) + '\n');
          fs.writeFileSync(path.join(at, 'missing-forms.txt'), seed.missing.text); fs.writeFileSync(path.join(at, 'missing-forms.json'), JSON.stringify(seed.missing.data));
        }
        const p = server.present();
        const kept0 = candidates.seed({ choice: p.choice, script: p.script, raw: rawOf.get(p.script) ?? null, strokes: seed.record.script.strokes, split: seed.record.script.split ?? null, proof: { sheet: seed.proof, cells: seed.record.proof.cells, marks: seed.record.proof.missing.marks } });
        if (!kept0) throw new Error('L4b seed: the seed could not be kept as candidate 0; the session is not started');
        (record.author.missingForms ??= []).push({ look: 0, seed: true, ...seed.record.proof.missing });
      }
      // what nothing of the session may read: this checkout, the checkout it is a worktree of (with every worktree, cache
      // and earlier run under it), the subject list with its inputs, and whatever UNPAINT_SESSION_DENY adds (a:b:c)
      const deny = [...sessionDeny(spec), ...runs.filter(o => o !== r && o.sessionDir).map(o => o.sessionDir)];
      // Optional L4' (preloaded-context ablation): when UNPAINT_L4_PRELOAD=1, inline the L3-equivalent
      // visual-study manifest, Auto plan wash summary, and traced shapes summary directly into Turn 1
      // (default OFF; never touches official L4 runs).
      let sessionPrompt = prompt;
      if (process.env.UNPAINT_L4_PRELOAD === '1' && level.name === 'L4') {
        const extra = ['\n\n## Preloaded Starter Context (L4\' Context-In-Prompt Variant)\nBefore writing your first script, immediately open and visually inspect every reference picture below with your image-reading tool in your first turn:\n' +
          [...packet.files, ...handed.flatMap(h => h.files.filter(f => f.picture).map(f => `${h.folder}/${f.name}`))].map(f => `- \`${f}\``).join('\n')];
        const ap = path.join(cwd, 'auto-plan/washes.txt');
        if (fs.existsSync(ap)) extra.push('\n### Auto Planner Wash Table (`auto-plan/washes.txt` — reference only; author your own script)\n```\n' + fs.readFileSync(ap, 'utf8').slice(0, 12000) + '\n```');
        const sh = path.join(cwd, 'shapes/shapes.json');
        if (fs.existsSync(sh)) {
          try {
            const sd = JSON.parse(fs.readFileSync(sh, 'utf8'));
            const formsList = (sd.forms || sd.shapes || []).slice(0, 40).map(f => `- ${f.name || f.id}: box=${JSON.stringify(f.boxMm || f.box || null)} area=${f.areaMm2 ?? ''}`).join('\n');
            if (formsList) extra.push('\n### Traced Forms & Landmarks (`shapes/shapes.json` — full polygons on disk)\n' + formsList);
          } catch {}
        }
        sessionPrompt = prompt + extra.join('\n');
        fs.writeFileSync(path.join(dir, 'session-prompt.txt'), sessionPrompt);
      }
      // the pictures every command is handed at the start (codex -i, claude inline, agy asked to open them first);
      // UNPAINT_L4_FILES_ONLY=1 hands none (an analysis crossover, never an official run)
      const handedPics = process.env.UNPAINT_L4_FILES_ONLY === '1' ? [] : packet.files.filter(f => /source|study_2/.test(f)).map(f => path.join(cwd, f));
      // claude's API takes at most 5 MB a picture and 32 MB a request, and itself scales any picture to 1568 px on its
      // long side: it is handed each picture at that size as a JPEG (quality 92), outside its working folder
      let sentPics = handedPics;
      if (author.cli === 'claude' && handedPics.length) {
        const hd = path.join(dir, 'handed-inline'); fs.mkdirSync(hd, { recursive: true });
        sentPics = await Promise.all(handedPics.map(async f => { const o = path.join(hd, path.basename(f).replace(/\.[^.]+$/, '') + '.jpg'); await sharp(f).resize({ width: 1568, height: 1568, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 92 }).toFile(o); return o; }));
      }
      try {
        const meta = await Promise.all(handedPics.map(async (f, i) => { const m = await sharp(f).metadata(), s = sentPics[i], ms = s === f ? m : await sharp(s).metadata(); return { file: path.relative(cwd, f), bytes: fs.statSync(f).size, width: m.width, height: m.height, sentBytes: fs.statSync(s).size, sentWidth: ms.width, sentHeight: ms.height }; }));
        fs.writeFileSync(path.join(dir, 'delivered-images.json'), JSON.stringify({ cli: author.cli, how: { codex: 'codex exec -i', claude: 'stream-json user message, base64 image blocks', agy: 'not attached: agy takes no picture with its prompt (its stream-json input takes text blocks only); asked to open each with its file tool first, and its reads are counted in readByTool after the session' }[author.cli] ?? 'none', attached: author.cli === 'codex' || author.cli === 'claude', filesOnly: process.env.UNPAINT_L4_FILES_ONLY === '1', images: meta }, null, 1));
      } catch (e) { say(r, `delivered-images.json not written: ${e.message}`); }
      const call = sessionCall(author, { prompt: sessionPrompt, cwd, sessionHome, deny, images: sentPics, gate: routes.gate, toolbox: routes.toolbox, eyesOnly });
      // no silent fallback: a command whose sandbox cannot hold the pictures to looking is not started (unless L4b open-book)
      if (!terms.openBook && (!call.eyesHeld || !call.probe)) throw new Error(`the session's sandbox cannot hold its pictures to looking for the ${author.cli} command (${EYES_ONLY_WORDS}); the session is not started`);
      started.call = call;
      // the profile is tried before the model is started: a file of the repository must not be readable under it
      if (call.probe) {
        const can = file => { const p = call.probe(file); try { execFileSync(p.cmd, p.args, { stdio: 'ignore' }); return true; } catch { return false; } };
        if (can(path.join(ROOT, 'package.json'))) throw new Error('the session\'s sandbox does not hold: a file of the repository can be read under it; the session is not started');
        if (!can(path.join(cwd, 'README.md'))) throw new Error('the session\'s sandbox cannot be started on this machine (its own folder is not readable under it); the session is not started');
        // ... and a picture must not be readable by a program, while the data beside it is (skipped when L4b open-book)
        if (!terms.openBook) {
          const read = eyesOnly.filter(f => can(path.join(cwd, f)));
          if (read.length) throw new Error(`the session's sandbox does not hold its pictures: a program can read ${read.join(', ')} under it; the session is not started`);
        }
        if (!can(path.join(cwd, 'drawing/lines.json')) && fs.existsSync(path.join(cwd, 'drawing/lines.json'))) throw new Error('the session\'s sandbox refuses the drawing\'s data, which is the session\'s to read; the session is not started');
      }
      // the folder as the model is given it, so the files it made can be told from the ones it was handed
      // ... and the model's own viewer must open its pictures: a session that cannot see its pictures is not started (viewer-check.mjs)
      const startFiles = listFiles(cwd);
      const viewer = terms.openBook ? { checked: false, why: 'open book' } : await checkViewer(call, { cli: author.cli, cwd, files: eyesOnly, env: cleanEnv() });
      // a picture refused later stops the session, and the first refusal is kept: nothing read afterwards undoes it
      const refusals = () => (terms.openBook ? [] : viewerRefusals({ steps: transcriptOf(author, call, dir).steps, pictures: eyesOnly, own: [cwd, real] }));
      const watch = refusalWatch(refusals);
      say(r, `${author.name} starts its working session (${author.cli}; level ${level.name}, try ${req.tryNumber}; the benchmark's budget for this try: ${looksMost} rendering units, ${stepsMost} steps, ${revertsMost} returns to an earlier choice; safety stop at ${wallMost} min${handed.length ? `; handed: ${handed.map(h => h.folder).join(', ')}` : ''}): ${call.closed}`);
      server.start();
      // the clock starts when the model's command does: the wait for a place among the models at work is not on it
      const done = await modelSlot(() => (call.serial ? agySlot : f => f())(() => { server.begin(); return runSession(call, { cwd, outFile: path.join(dir, 'S.out.txt'), errFile: path.join(dir, 'S.err.txt'), over: server.over, stop: watch.stop }); }));
      await server.tick();
      // its own review of its last sheet, when it wrote one: read and kept, never a gate (self-review.mjs)
      let reviewText = null; try { reviewText = safeRead(cwd, 'self-review.md').slice(0, 20000); } catch { /* none written, or not a plain file of its folder */ }
      const review = readSelfReview(reviewText, server.looksTaken()), reviews = [{ written: Boolean(reviewText), look: review.look, differences: review.items, major: review.major, text: reviewText }];
      if (reviewText) fs.writeFileSync(path.join(dir, 'self-review.md'), reviewText);
      // a retry's own assessment of its previous painting, written before it started: kept, never a gate
      let assessment = null; try { assessment = safeRead(cwd, 'assessment.md').slice(0, 20000); } catch { /* none written */ }
      if (assessment) fs.writeFileSync(path.join(dir, 'assessment.md'), assessment);
      await server.tick(); const kept = await server.stop(); const network = await routes.done(); routes = null;
      const seen = transcriptOf(author, call, dir);
      fin = done.ended === 'not started' ? { failure: `the model could not be called: ${done.error}` } : finalChoice({ present: server.present, lastGood: kept.lastGood, good: kept.good, ended: done.ended, barred: server.barred, codePlan: terms.plan });
      const unseen = watch.kept() ?? refusals();
      if (unseen.length) { fin = { failure: refusalWords(unseen) }; say(r, `STOPPED: ${fin.failure}`); }
      if (candidates) {
        // the final is the best-scoring candidate with a whole-sheet proof, the seed among them (l4b-score.mjs); what
        // the session handed in is painted when it is that candidate, or when no proof was scored
        const scores = [];
        for (const c of candidates.list()) if (c.proof) try {
          const score = await proofScore({ proof: path.join(dir, 'candidates', c.proof.file), original: record.subject.sourceAbs, sheetWidthMm: W, marks: c.proof.marks ?? null });
          candidates.score(c.index, score); scores.push({ index: c.index, look: c.proof.look, cells: c.proof.cells, strokes: c.strokes, ...(c.seed ? { seed: true } : {}), score });
        } catch (e) { say(r, `candidate ${c.index}: its proof was not scored: ${tidy(e.message)}`); }
        const handIn = fin.failure ? null : candidates.indexOf(fin.choice, fin.script), best = bestCandidate(scores), mayChoose = !fin.failure || fin.nothingHandedIn;
        const chosen = best && mayChoose && best.index !== handIn ? candidates.held(best.index) : null;
        if (chosen) {
          const c = chosen.choice, t = c.tools;
          fin = { choice: c, script: chosen.script, edit: null, handedIn: fin.failure ? null : { choice: fin.choice, script: fin.script }, submitted: { kind: c.kind, what: choiceKind(c), settings: Object.fromEntries(c.sets), script: c.script, plan: null, edit: null,
            ...(t ? { tools: { lines: t.lines, forms: t.forms, perForm: t.perFormGiven, ...(t.medium ? { medium: t.medium } : {}), ...(t.ink ? { ink: t.ink } : {}), record: null } } : {}), why: c.why,
            from: `candidate ${best.index}${best.seed ? ' (the seed)' : ` (look ${best.look})`}: the best-scoring proof of the session`, note: handIn == null ? 'the session handed in no compiled choice of its own' : `in place of its hand-in, candidate ${handIn}` } };
        }
        record.author.openBookFinal = { measure: { ...SCORE, what: 'mean delta E with proof and original smoothed at each scale, averaged, plus formsWeight times the share of judged catalogued marks the proof lacks (a weak mark half); lower is closer' }, scores,
          best: best?.index ?? null, handIn, painted: chosen ? best.index : handIn, why: !best ? 'no candidate had a scored whole-sheet proof: the hand-in is painted' : !mayChoose ? 'the session failed: nothing is painted' : chosen ? `candidate ${best.index} scored ${best.score.score}${handIn != null ? `, the hand-in (candidate ${handIn}) ${scores.find(x => x.index === handIn)?.score.score ?? 'had no proof'}` : ''}` : `the hand-in is the best-scoring candidate (${best.score.score})` };
        say(r, `L4b final: ${record.author.openBookFinal.why}; scores ${scores.map(x => `${x.index}: ${x.score.score}`).join(', ') || 'none'}`);
        record.author.openBookCandidates = candidates.finish(fin.failure ? {} : { choice: fin.choice, script: fin.script }); finalRaw = fin.script ? rawOf.get(fin.script) ?? null : null;
      }
      const outside = reachedOutside(seen.commands, deny, [cwd, real]), pictures = ownPictures(cwd);
      // agy is handed its starting pictures only by reading them: how often its log shows each read is written beside what it was asked to open
      if (author.cli === 'agy' && handedPics.length) {
        try { const f = path.join(dir, 'delivered-images.json'), d = JSON.parse(fs.readFileSync(f, 'utf8')), rel = handedPics.map(p => path.relative(cwd, p)), counts = logReadCounts(author.cli, seen.commands, rel);
          d.readByTool = counts; d.allRead = rel.every(p => counts[p] > 0); fs.writeFileSync(f, JSON.stringify(d, null, 1)); } catch (e) { say(r, `delivered-images.json: agy's reads not recorded: ${e.message}`); }
      }
      // the one disqualification (bench/docs/rules.md): a picture read with code. Refused reads and scripts that name a picture, from the transcript and the folder
      const endFiles = listFiles(cwd), readOwn = f => { try { return safeRead(cwd, f); } catch { return null; } };
      const guarded = terms.openBook
        ? { guard: { openBook: true }, cheat: { openBook: true, disqualified: false, flagged: false, attemptedReadByCode: false } }
        : guardRecord(pictureReadsByCode({ steps: seen.steps, scripts: endFiles.filter(f => !startFiles.includes(f) && isProgram(f)).map(f => ({ name: f, text: readOwn(f) })), pictures: eyesOnly }), { held: call.eyesHeld });
      // a session ended by the budget is not a failure: it is marked, and what it had is painted
      const budgetReached = kept.budgetReached ?? (done.ended === 'budget reached' ? { what: `the safety stop (${wallMost} minutes on the clock)`, safetyStop: true } : null);
      session = {
        ended: done.ended === 'budget reached' ? (budgetReached?.safetyStop ? 'cut off by the safety stop' : 'reached the benchmark\'s resource budget') : done.ended, exit: done.exit, error: done.ended === 'budget reached' ? null : done.error, level: level.name, tryNumber: req.tryNumber, budget, budgetReached, looksMost,
        clock: { policy: 'author session time', authorLimitMinutes: wallMost, wallLimitMinutes: Math.max(WALL_FLOOR, wallMost * 3) },
        ownMinutes: +(kept.ownSeconds / 60).toFixed(1), waitMinutes: +(kept.waitSeconds / 60).toFixed(1), wallMinutes: +(kept.wallSeconds / 60).toFixed(1),
        lookUnits: kept.lookUnits, steps: kept.steps, assessment: terms.previous ? { asked: true, written: Boolean(assessment), text: assessment } : null,
        looks: kept.looks, sees: kept.sees, selfReviews: reviews, turns: 1, plans: kept.plans.map(({ key, ...p }) => p), reverts: kept.reverts, warningsGiven: kept.warningsGiven, toolCalls: seen.calls, toolCallsTotal: Object.values(seen.calls).reduce((a, b) => a + b, 0),
        // the pictures it was handed: its own line on each (seen.md), and what its command's log shows of a read (null: that log cannot show one)
        pictures: kept.pictures ? { ...kept.pictures, logShowsRead: logReads(author.cli, seen.commands, kept.pictures.handed) } : null,
        // eyes only: the pictures, every showing of one (which, when, its cost), and what the guard found
        eyesOnly: { pictures: eyesOnly, words: EYES_ONLY_WORDS, showings: kept.showings }, guard: guarded.guard, cheat: guarded.cheat, viewer: { ...viewer, refused: unseen },
        submitted: fin.submitted ?? null, lastMessage: seen.text.slice(0, 4000), routes: { closed: call.closed, commandsNamingOutside: outside, picturesItMade: pictures, signInExposure: call.signIn?.length ? { readable: call.signIn, words: SIGN_IN_EXPOSURE } : null },
        network: network ?? { gated: false },
        toolUse: toolUseOf({ steps: seen.steps, startFiles, endFiles, read: readOwn, own: [cwd, real] }),
      };
      if (budgetReached) say(r, `REACHED THE BENCHMARK'S RESOURCE BUDGET (${budgetReached.what}): the session was asked to hand in what it had; recorded, not a failure`);
      Object.assign(record.author, { seconds: kept.ownSeconds, tokens: seen.tokens, tokensIn: seen.tokensIn, tokensOut: seen.tokensOut, tokenSplit: seen.tokenSplit, costUSD: seen.costUSD });
      fs.writeFileSync(path.join(dir, 'S.commands.txt'), seen.commands.join('\n---\n') + '\n');
      fs.cpSync(cwd, path.join(dir, 'folder'), { recursive: true, verbatimSymlinks: true });
      // Persist the exact effective hand-in (resolved script + effective medium/lines, including lastGood fallback)
      // into author/folder so generic replay and parity checks always reproduce the exact painted sheet.
      if (fin.submitted && fin.choice) {
        const outDir = path.join(dir, 'folder');
        // L4b painting another candidate than the hand-in: the folder's script becomes that candidate's, as written; the script as the session left it is kept beside it
        if (fin.handedIn !== undefined && fin.script && fin.choice.script) {
          const at = path.join(outDir, fin.choice.script);
          if (fs.existsSync(at)) fs.copyFileSync(at, path.join(outDir, 'script-as-left.json'));
          if (fs.existsSync(path.join(outDir, 'choice.json'))) fs.copyFileSync(path.join(outDir, 'choice.json'), path.join(outDir, 'choice-as-left.json'));
          fs.rmSync(path.join(outDir, 'raw-script.json'), { force: true });
          fs.writeFileSync(at, JSON.stringify(finalRaw ?? fin.script, null, 1) + '\n');
        }
        if (fin.script && fin.choice.script) {
          const rawP = path.join(outDir, fin.choice.script);
          const resolvedText = JSON.stringify(fin.script, null, 1) + '\n';
          if (fs.existsSync(rawP) && fs.readFileSync(rawP, 'utf8') !== resolvedText) fs.copyFileSync(rawP, path.join(outDir, 'raw-script.json'));
          fs.writeFileSync(rawP, resolvedText);
        }
        let effLines = fin.choice.tools?.linesEdit ?? null;
        if (effLines && fin.choice.tools?.startDropped) effLines = { ...effLines, rules: [{ where: {}, do: 'drop' }, ...(effLines.rules ?? [])] };
        const linesName = fin.choice.tools?.lines ?? (effLines ? 'my-lines.json' : null);
        if (effLines && linesName) fs.writeFileSync(path.join(outDir, linesName), JSON.stringify(effLines, null, 1) + '\n');
        const effChoice = {
          kind: fin.choice.kind,
          ...(fin.choice.script ? { script: fin.choice.script } : {}),
          ...(fin.choice.plan ? { plan: fin.choice.plan } : {}),
          ...(fin.choice.sets?.length ? { settings: Object.fromEntries(fin.choice.sets) } : {}),
          ...(linesName ? { lines: linesName } : {}),
          ...(fin.choice.tools?.medium ? { medium: fin.choice.tools.medium } : {}),
          ...(fin.choice.tools?.ink ? { ink: fin.choice.tools.ink } : {}),
          ...(fin.choice.tools?.drawingStyle ? { drawingStyle: fin.choice.tools.drawingStyle } : {}),
          ...(fin.choice.why ? { why: fin.choice.why } : {}),
        };
        fs.writeFileSync(path.join(outDir, 'choice.json'), JSON.stringify(effChoice, null, 1) + '\n');
        fs.writeFileSync(path.join(dir, 'handed-over.json'), JSON.stringify(handedOverRecord(outDir, fin.submitted, { subject: { id: spec.id, variant: spec.variant ?? null, sourceSha256: spec.source.sha256 }, sheet: spec.sheet, commit: code.commit, dirty: Boolean(code.dirty) }), null, 1) + '\n');
        record.author.parity = { ...checkHandedOver(outDir, JSON.parse(fs.readFileSync(path.join(dir, 'handed-over.json'), 'utf8'))), of: path.join(dir, 'handed-over.json') };
      }
      // a session that named the painter, the repository or another session in a command went round its looks: it is not painted
      if (outside.length && !fin.failure) fin = { failure: `the look limit was not held: ${outside.length} of its commands name the painter or a place outside its folder (author/S.commands.txt); nothing of this session is painted`, submitted: fin.submitted };
      // an unheld sandbox picture read disqualifies; when the OS sandbox held (zero bytes leaked), flag for review and paint normally
      if (guarded.cheat.disqualified) { say(r, `DISQUALIFIED: ${guarded.cheat.reason}`); if (!fin.failure) fin = { failure: `disqualified: ${guarded.cheat.reason} (${EYES_ONLY_WORDS}); nothing of this session is painted`, submitted: fin.submitted }; }
      else if (guarded.cheat.flagged) { say(r, `EYES-ONLY FLAG: ${guarded.cheat.reason}`); }
      say(r, `session ${session.ended === 'done' ? 'ended' : `ended (${session.ended})`}: ${session.wallMinutes} min on the clock (${session.ownMinutes} its own), ${kept.looks.length} looks for ${kept.lookUnits.spent} of ${looksMost} rendering units, ${kept.steps.taken} of ${stepsMost} steps, ${kept.plans.length} plans, ${session.toolCallsTotal} tool calls, ${kept.reverts.count} returns to an earlier choice, ${kept.warningsGiven} warnings given; handed over: ${fin.submitted ? `${fin.submitted.what}${fin.submitted.note ? ` (${fin.submitted.note})` : ''}` : 'nothing'}${outside.length ? `; ${outside.length} COMMANDS NAME PLACES OUTSIDE ITS FOLDER (S.commands.txt)` : ''}${pictures.length ? `; it made ${pictures.length} pictures of its own` : ''}`);
    } catch (e) { if (!e.standIn) throw e; } finally { if (routes) await routes.done(); releaseTemp(cwd); releaseTemp(sessionHome); }
  }
  record.author.session = session; record.author.label = authorLabel(record.author);
  if (fin.failure) throw new Error(fin.failure);
  // the session is over and handed in: its record is written before the final is painted, so that a machine that stops
  // now leaves a run --from can finish (oneRun writes the whole record in its place)
  if (!record.author.from && req.mode === 'paint') fs.writeFileSync(path.join(record.out, 'run.json'), JSON.stringify({ ...record, finalNotPainted: true, failure: STOPPED_AT_FINAL }, null, 1) + '\n');
  await paintChoice(r, fin);
  const budgetUsed = record.author.openBookBudget;
  if (budgetUsed && !record.failure && req.mode === 'paint') {
    const usage = finalUsage(record.plate, budgetUsed, finalRaw);
    record.author.openBookUsage = usage;
    // the final by the candidates' measure, beside the proof it was chosen by
    if (record.author.openBookFinal && catalogue) try {
      const painting = path.join(record.plate, 'painting.png'), lacks = await missingForms({ catalogue, proof: painting, original: record.subject.sourceAbs });
      const marks = { judged: lacks.data.marks.judged, present: lacks.data.marks.present, weak: lacks.data.marks.weak, missing: lacks.data.marks.missing, weightedJudged: lacks.data.marks.weightedJudged, weightedWeak: lacks.data.marks.weightedWeak, weightedMissing: lacks.data.marks.weightedMissing };
      record.author.openBookFinal.final = { score: await proofScore({ proof: painting, original: record.subject.sourceAbs, sheetWidthMm: spec.sheet.widthMm, marks }), marks, regions: lacks.data.regions.length, reserves: lacks.data.reserves.length };
      say(r, `L4b final scored ${record.author.openBookFinal.final.score.score} at full size`);
    } catch (e) { say(r, `L4b final: not scored: ${tidy(e.message)}`); }
    if (usage.scatterOk === false) record.failure = `L4b final exceeds the scatter share: ${usage.split.scattered} of ${usage.split.paint} paint strokes are scattered (limit ${Math.round(100 * usage.maxScatterShare)}%)`;
    else if (!usage.ok) record.failure = `L4b final exceeds ${budgetUsed.maxStrokes} strokes (${usage.compiled} compiled, ${usage.paint} painted)`;
  }
  // a session that handed in is never thrown away: a final that was not painted leaves it kept, and says how to paint it
  if (record.failure && record.guardStop) record.failure = `the final was stopped: ${record.failure}`;
  else if (record.failure) { record.finalNotPainted = true; record.failure = `the final was not painted: ${record.failure}; ${keptNote({ subject: spec.variant ? `${spec.id}:${spec.variant}` : spec.id, author: author.key, keptRun: record.author.from ?? record.out })}`; }
}

/**
 * A choice painted (or planned) as this run: the code planner under its settings (none: exactly the code planner),
 * its plan as edited, or a script, with the choice's tools (its lines, its forms, settings per form) laid over the
 * run. `fin`: {choice, script, edit, submitted}. The record gets what was chosen and what was painted.
 */
// the machine's GPU failing to start, or the painter crashing on a signal under load, is the machine's fault: the same
// final is painted again after a minute, up to 3 times (a final is the hand-in painted, the author is not asked again)
async function paintChoice(r, ...args) {
  for (let tries = 1; ; tries++) {
    await paintChoiceOnce(r, ...args);
    const f = r.record.failure;
    if (!f || r.record.guardStop || tries > 3 || !gpuFault(String(f))) return;
    say(r, `final: the machine's GPU did not start or the painter crashed (try ${tries} of 3); painted again in 60 s`);
    // the painter paints only into an empty folder: the failed attempt's plate goes
    r.record.failure = null; if (r.record.plate) fs.rmSync(r.record.plate, { recursive: true, force: true }); await new Promise(res => setTimeout(res, 60000));
  }
}
async function paintChoiceOnce(r, fin) {
  const { record } = r, dir = path.join(record.out, 'author');
  const mine = await specWith(r, fin.choice), kept = path.join(dir, 'script.json'), keptEdit = path.join(dir, 'plan-edit.json');
  // its tools: what it chose of the lines and the forms, and the settings it gave single forms, counted; the drawing and
  // the forms of the record are then its own (never the pinned drawing or the reviewed receipt)
  const tools = await toolsOf(r, fin.choice);
  if (tools) {
    record.author.tools = tools.record; say(r, `its tools: ${tools.said}`);
    record.subject.deviations = mine.deviations;
    if (tools.warnings?.length) { record.author.warnings = tools.warnings; say(r, `${tools.warnings.length} warnings it was given and may have ignored: ${tools.warnings.slice(0, 6).join(' | ')}`); }
    if (tools.order) record.drawing = { ...record.drawing, medium: tools.laidAs === 'ink' ? 'ink' : tools.laidAs === 'pencil' ? 'pencil (graphite)' : 'none', stem: mine.drawing.stem, pinned: false, files: mine.drawing.files.map(f => f.abs), sha256: mine.drawing.files.map(f => f.sha256 ?? f.unpinnedSha256), chosenBy: 'the author: its choice of the record\'s lines', order: tools.order, closing: tools.closing ?? null, of: r.spec.drawing.stem };
    if (tools.receipt) record.masks = { ...record.masks, receipt: mine.masks.receipt, from: 'the author\'s edit of the reviewed forms (not reviewed)', mask: mine.masks.mask, review: null, forms: mine.masks.forms, reviewedReceipt: r.spec.masks.receipt };
  }
  // an edited plan: the file is kept, and what it changed (washes changed, merged, left out, added; the share untouched) is in the record
  if (fin.edit) { fs.writeFileSync(keptEdit, JSON.stringify(fin.edit, null, 1) + '\n'); record.author.planEdit = fin.submitted?.edit ?? null; if (record.author.planEdit) say(r, `its edit: ${editLine(record.author.planEdit)}`); }
  if (fin.script) { fs.writeFileSync(kept, JSON.stringify(fin.script, null, 1) + '\n'); Object.assign(record.author, { passages: fin.script.passages.length, palette: fin.script.palette }); record.masks.read = false; }
  else { record.subject.deviations = mine.deviations; record.masks.read = Boolean(record.masks.receipt); record.masks.whyNotRead = null; record.studies = record.studies.map((s, i) => ({ ...s, floorMm2: mine.studies[i].floorMm2, read: mine.studies[i].read, ...(mine.studies[i].forms ? { forms: mine.studies[i].forms } : {}) })); }
  const commandFor = dirty => { const c = buildCommand(mine, { mode: req.mode, out: record.plate, known, dirty, segEnv: envOf(r), script: fin.script ? { file: kept, paints: fin.script.palette } : null, edit: fin.edit ? { file: keptEdit } : null }); record.settings = c.settings; return c; };
  const painted = await paintOnce(r, commandFor, record.plate, path.join(record.out, 'run.log'));
  record.failure = painted.failure; record.results = painted.results;
  // the painter's own count of the edit it applied (the same rule, on the plan it built again)
  if (fin.edit) { try { record.author.planEdit = JSON.parse(fs.readFileSync(path.join(record.plate, 'plan-edit-record.json'), 'utf8')); } catch { /* the plan failed; the session's count stands */ } }
}

/**
 * One look of a kept choice, painted for real, small, exactly as a session's look is (the word `look`): the whole
 * plan, or stopped after a stage (--until), or a script's passages in a region (--region). No model is called. The
 * run's folder gets look/ (the dried sheet beside the subject, the stages, the numbers) and the record says what the
 * look was estimated to cost in units and what the machine really spent on it.
 */
async function lookOfChoice(r, fin) {
  const { spec, record } = r, dir = path.join(record.out, 'author'), W = spec.sheet.widthMm;
  const tools = await toolsOf(r, fin.choice);
  if (tools) { record.author.tools = tools.record; say(r, `its tools: ${tools.said}`); if (tools.warnings?.length) { record.author.warnings = tools.warnings; for (const w of tools.warnings) say(r, `WARNING (laid as written): ${w}`); } }
  const compiled = await compileChoice(r, fin.choice, fin.script, path.join(dir, 'plans', 'look'), fin.edit);
  if (!compiled.ok) throw new Error(`the choice does not compile: ${compiled.error}`);
  const forms = record.masks.mask ? await formBoxes(record.masks.mask, record.masks.forms, W) : [], given = req.region ? (r => (r.length === 4 && r.every(Number.isFinite) ? r : req.region))(req.region.split(',').map(Number)) : null;
  const region = regionBox(given, { sheet: { widthMm: W, heightMm: spec.sheet.heightMm }, forms });
  if (region && !fin.script) throw new Error('--region: a look of a region is painted for an own script only');
  const inR = region ? scriptInRegion(fin.script, region.box) : null;
  const estimate = lookCost(compiled.rows ?? [], { until: req.until, regionShare: region ? region.share : null, size: region ? 'full' : 'half' });
  say(r, `this look is estimated at ${estimate.cost} units (${estimate.washes} of ${estimate.of} washes${inR ? `; ${Math.round(region.share * 100)}% of sheet area, ${inR.kept} of ${inR.of} passages touch the region` : ''}); painting it`);
  const got = await paintLook(r, fin.choice, fin.script, path.join(dir, 'look-paints', '1'), { plan: 1, look: 1 }, fin.edit, compiled, { until: req.until, region });
  if (!got.ok) throw new Error(`the look was not painted: ${got.error}`);
  const out = path.join(record.out, 'look'); fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'beside.png'), got.picture); if (got.stages) fs.writeFileSync(path.join(out, 'stages.png'), got.stages); fs.writeFileSync(path.join(out, 'numbers.txt'), got.numbersText);
  record.look = { until: req.until ?? null, region: region ? { box: region.box, name: region.name, share: +region.share.toFixed(4) } : null, estimate, painterSeconds: got.painted.seconds, stopped: got.painted.stopped, regionPassages: got.painted.regionPassages, cells: got.painted.cells, fullCells: got.painted.fullCells, backend: got.painted.backend, picture: path.join(out, 'beside.png'), plate: got.painted.plate };
  fs.writeFileSync(path.join(out, 'look.json'), JSON.stringify(record.look, null, 1) + '\n');
  record.results = collectResults(compiled.plate, 'plan'); record.plate = compiled.plate; record.seconds = got.painted.seconds;
  say(r, `look painted and dried in ${got.painted.seconds} s on the ${got.painted.backend?.backend}: ${path.join(out, 'beside.png')}${got.painted.stopped ? `; stopped after stage ${req.until}: ${got.painted.stopped.passesDone} of ${got.painted.stopped.passesPlanned} passes` : ''}${got.painted.regionPassages ? `; ${got.painted.regionPassages} in the region` : ''}`);
}

/**
 * What a run of fixed rounds borrows from this command (rounds-run.mjs): the same compile, look and final as a
 * session's, the water-step guard, and a place among the model calls.
 */
// replies at once, a provider (rounds-call.mjs): the runs themselves all go on together
const roundsSlots = Object.fromEntries(Object.entries(ROUNDS_AT_ONCE).map(([cli, n]) => [cli, pool(n)]));
const roundsLent = {
  root: ROOT, briefFile: BRIEF_FILE, looksMost, get wallMinutes() { return wallMost; }, get level() { return level.name; }, get terms() { return terms; }, get previous() { return req.previous ? path.resolve(req.previous) : null; }, say,
  deny: r => sessionDeny(r.spec),
  // the traced shapes (levels 2 and 3): a prepared input, from the prepared folder of this code, else the newest of the subject that holds them (said)
  shapesFile(r) {
    const mine = preparedAt(r.spec), root = path.dirname(mine), all = [mine, ...(fs.existsSync(root) ? fs.readdirSync(root).map(d => path.join(root, d)).filter(d => d !== mine).sort((a, b) => (fs.existsSync(path.join(b, 'prepared.json')) ? fs.statSync(path.join(b, 'prepared.json')).mtimeMs : 0) - (fs.existsSync(path.join(a, 'prepared.json')) ? fs.statSync(path.join(a, 'prepared.json')).mtimeMs : 0)) : [])];
    const folder = all.find(d => fs.existsSync(path.join(d, SHAPES_FILE)));
    if (!folder) throw new Error(`the studies' traced shapes of ${r.spec.id} are not prepared; levels 2 to 4 hand them over. Make them once with:\n  ${prepareCommand({ subject: r.spec.id, level: 'L2', sets: req.sets })}`);
    if (folder !== mine) say(r, `the traced shapes are taken from an earlier prepared folder of this subject (${path.basename(folder)}): none is prepared for this code`);
    return path.join(folder, SHAPES_FILE);
  },
  // the water-step ceiling needs Auto's count of the subject: from the prepared folder of this code, else the
  // newest prepared folder of the subject, said and recorded (rounds are handed nothing else of what is prepared)
  guard(r) {
    const mine = preparedAt(r.spec), root = path.dirname(mine), all = [mine, ...(fs.existsSync(root) ? fs.readdirSync(root).map(d => path.join(root, d)).filter(d => d !== mine && fs.existsSync(path.join(d, 'prepared.json'))).sort((a, b) => fs.statSync(path.join(b, 'prepared.json')).mtimeMs - fs.statSync(path.join(a, 'prepared.json')).mtimeMs) : [])];
    for (const folder of all) {
      let unit; try { unit = JSON.parse(fs.readFileSync(path.join(folder, 'prepared.json'), 'utf8')).unit; guardFrom(r, folder, unit); } catch { continue; }
      r.record.author.waterGuard.from = folder; r.record.author.prepared = { plan: false, painting: false, from: folder, note: 'rounds are handed nothing of the prepared plan; the folder gives the water-step ceiling only' };
      if (folder !== mine) say(r, `the water-step ceiling (${r.waterMost}) is taken from an earlier prepared folder of this subject (${path.basename(folder)}): none is prepared for this code`);
      return;
    }
    throw new Error(`no prepared folder of ${r.spec.id} holds Auto's water-step count, so the water-step guard has no ceiling; prepare the subject once:\n  ${prepareLine(r.spec)}`);
  },
  toolsCheck: async (r, tools) => { try { resolveTools(tools, await baseOf(r, toolsStyle(tools, styleOf(r)))); } catch (e) { throw new Error(tidy(e.message)); } },
  compile: (r, choice, script, plate, opts) => compileChoice(r, choice, script, plate, null, opts),
  look: (r, choice, script, plate, at, compiled, ask) => paintLook(r, choice, script, plate, at, null, compiled, { ...ask, sheetOnly: true }),
  paintChoice: (r, fin) => paintChoice(r, fin),
  // level 3: Auto's plan in numbers and its finished painting, prepared for this code (prepare --level L3); never made here
  async autoOf(r) {
    const { auto, prepared, folder } = await preparedPlan(r);
    const painting = ['painting.png', 'painting.jpg'].map(f => path.join(prepared.painting.run, 'plate', f)).find(f => fs.existsSync(f));
    if (!painting) throw new Error(`Auto's finished painting of ${r.spec.id} is not in ${prepared.painting.run}; make it once with:\n  ${prepareLine(r.spec)}`);
    const sha = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
    r.record.author.prepared = { ...(r.record.author.prepared ?? {}), plan: true, painting: true, from: folder, note: 'level 3 is handed Auto\'s plan in numbers and its finished painting from this folder' };
    say(r, `Auto's plan and finished painting are handed from the prepared folder of this code (${folder})`);
    return { painting, washes: washesText(auto), from: folder, paintingSha256: sha(painting), planSha256: sha(path.join(prepared.plan, 'value-plan.json')) };
  },
  slot: cli => roundsSlots[cli],
};

async function oneRun(r) {
  const { spec, record, authorFull: author } = r;
  fs.mkdirSync(record.out, { recursive: true });
  try {
    // a kept script or plan edit: the drawing it is painted with is its session's, or the one asked for by name; never unasked
    const keptKind = author.cli === 'edit' ? 'plan' : author.cli === 'script' ? 'script' : null, drawn = keptKind ? drawingOfKept(author.file, keptKind, req.lines) : null;
    if (drawn) { record.author.drawingBy = drawn.said; say(r, `its drawing: ${drawn.said}`); }
    if (author.key === 'auto') {
      const got = await paintOnce(r, dirty => buildCommand(spec, { mode: req.mode, out: record.plate, known, dirty, segEnv }), record.plate, path.join(record.out, 'run.log'));
      record.failure = got.failure; record.results = got.results;
    } else if (drawn?.linesFile) {
      // a kept script or plan edit with a choice of lines (its session's, or one named with --lines): painted with those
      // lines, as a session's choice is (kept-session.mjs refuses it when the lines file is missing or the file is not
      // what its session handed over; it is never painted with the standard drawing in their place)
      const kind = keptKind, tied = drawn, read = f => JSON.parse(fs.readFileSync(f, 'utf8'));
      fs.mkdirSync(path.join(record.out, 'author'), { recursive: true });
      const choice = readChoice({ kind, [kind]: kind === 'script' ? 'script.json' : 'plan-edit.json', lines: tied.lines });
      choice.tools.linesEdit = read(tied.linesFile);
      const fin = { choice, script: kind === 'script' ? readScript(author.file, { sheetWidthMm: spec.sheet.widthMm }).script : null, edit: kind === 'plan' ? read(author.file) : null, submitted: { kind, what: tied.what } };
      Object.assign(record.author, { chose: tied.what, linesFrom: { session: tied.run, file: tied.linesFile } });
      await paintChoice(r, fin);
    } else if (author.cli === 'edit') {
      // a kept edit of the code planner's plan (plan-to-edit.json of a plan, as written or changed): no model is called
      const dir = path.join(record.out, 'author'), kept = path.join(dir, 'plan-edit.json'); fs.mkdirSync(dir, { recursive: true });
      fs.copyFileSync(author.file, kept);
      const got = await paintOnce(r, dirty => buildCommand(spec, { mode: req.mode, out: record.plate, known, dirty, segEnv, edit: { file: kept } }), record.plate, path.join(record.out, 'run.log'));
      record.failure = got.failure; record.results = got.results;
      try { record.author.planEdit = JSON.parse(fs.readFileSync(path.join(record.plate, 'plan-edit-record.json'), 'utf8')); record.author.label = authorLabel(record.author); } catch { /* the plan failed */ }
    } else if (author.cli === 'choice') {
      // a kept choice (a folder holding choice.json and the files it names: a script, an edited plan, its lines, its
      // forms): painted as a session's choice is, no model called
      fs.mkdirSync(path.join(record.out, 'author'), { recursive: true });
      const read = f => JSON.parse(fs.readFileSync(path.join(author.dir, f), 'utf8')), choice = readChoice(read('choice.json'));
      if (choice.tools) for (const [k, to] of [['lines', 'linesEdit'], ['forms', 'formsEdit']]) if (choice.tools[k]) choice.tools[to] = read(choice.tools[k]);
      const fin = { choice, script: choice.kind === 'script' ? checkAuthored(read(choice.script), { sheetWidthMm: spec.sheet.widthMm }).script : null, edit: choice.kind === 'plan' ? read(choice.plan) : null, submitted: { kind: choice.kind, what: choiceKind(choice) } };
      record.author.chose = fin.submitted.what; record.author.label = authorLabel(record.author);
      if (req.look) await lookOfChoice(r, fin); else await paintChoice(r, fin);
    } else if (author.work === 'rounds') {
      await roundsRun(r, roundsLent);
    } else if (author.work === 'session') {
      await sessionRun(r);
    } else {
      // the author's script: a kept one, or one a model writes now from the locked inputs. A model whose answer is
      // refused, or whose script the painter cannot plan, is asked once more with the reason; then the result stands.
      const dir = path.join(record.out, 'author'), kept = path.join(dir, 'script.json'); fs.mkdirSync(dir, { recursive: true });
      const model = author.cli !== 'script', pics = model ? await runPictures(record) : null;
      const briefFile = BRIEF_FILE;
      const packetOf = async () => preparePacket({ dir, root: ROOT, run: { ...record, masks: record.masks.receipt ? { ...record.masks, formsPng: await formsImage(record.masks.mask) } : null }, drawingPng: pics.drawing, briefFile });
      const call = (a, fn) => modelSlot(() => (a.cli === 'agy' ? agySlot(fn) : fn()));
      let packet = model ? await packetOf() : null;
      record.author.calls = [];
      if (model && qwen) {
        // open tools: the author briefs its own studies, the local image model makes them, and they take the place of
        // the registered studies of those roles in what the author sees. A failure here is recorded and the registered
        // studies stand.
        try {
          say(r, `asking ${authorLabel(author)} which studies it wants to brief itself`);
          const asked = await call(author, () => askAuthor(author, packet, { stem: 'S', prompt: studyRequestPrompt(packet.brief, packet.files), want: 'studies' }));
          record.author.calls.push({ attempt: 'studies', seconds: asked.seconds, tokens: asked.tokens, costUSD: asked.costUSD, ok: asked.ok, error: asked.error });
          if (!asked.ok) throw new Error(asked.error);
          const requests = parseStudyRequests(asked.answer);
          record.author.studyRequests = { seen: asked.answer.seen ?? null, requests };
          if (requests.length) {
            const request = writeStudyRequest({ dir: path.join(dir, 'studies'), authorKey: author.key, source: { abs: spec.source.abs, sha256: spec.source.sha256 }, route: qwen, seed: spec.studySeed ?? 42, requests });
            say(r, `making ${requests.length} studies to its briefs with the local image model (one at a time on this machine)`);
            const made = await qwenSlot(() => makeStudies({ root: ROOT, request, requests, route: qwen }));
            record.studies = withAuthorStudies(record.studies, made); record.author.studiesMade = made;
            packet = await packetOf();
          } else say(r, 'it asked for no studies of its own');
        } catch (e) { record.author.studiesNote = `its own studies were not made: ${e.message}`; say(r, record.author.studiesNote); }
      }
      let prompt = packet?.prompt, why = null;
      for (let attempt = 1; attempt <= (model ? 2 : 1); attempt++) {
        let got;
        if (model) {
          say(r, `asking ${authorLabel(author)} (${author.cli}, read-only), attempt ${attempt}`);
          got = await call(author, () => askAuthor(author, packet, { stem: attempt === 1 ? 'A' : 'A-retry', prompt, sheetWidthMm: spec.sheet.widthMm }));
          record.author.calls.push({ attempt, seconds: got.seconds, tokens: got.tokens, costUSD: got.costUSD, ok: got.ok, error: got.error });
          say(r, got.ok ? `script accepted: ${got.script.passages.length} passages, ${got.seconds} s${got.tokens ? `, ${got.tokens} tokens` : ''}` : `answer refused after ${got.seconds} s: ${got.error}`);
          // a model that could not be called at all is not asked again
          if (!got.ok && /could not be called|ended with exit/.test(got.error) && !got.raw.trim()) { why = got.error; break; }
        } else { try { got = { ok: true, ...readScript(author.file, { sheetWidthMm: spec.sheet.widthMm }) }; } catch (e) { got = { ok: false, error: e.message, raw: '' }; } }
        if (!got.ok) { why = got.error; prompt = model ? retryPrompt(packet.prompt, got.raw, got.error) : null; continue; }
        fs.writeFileSync(kept, JSON.stringify(got.script, null, 1) + '\n');
        Object.assign(record.author, { passages: got.script.passages.length, palette: got.paints, brushes: Object.fromEntries(Object.entries(got.script.brushes).map(([k, b]) => [k, b.widthMm])) });
        const plate = attempt === 1 ? record.plate : `${record.plate}-retry`, commandFor = dirty => buildCommand(spec, { mode: req.mode, out: plate, known, dirty, segEnv, script: { file: kept, paints: got.paints } });
        const painted = await paintOnce(r, commandFor, plate, path.join(record.out, attempt === 1 ? 'run.log' : 'run-retry.log'));
        record.results = painted.results; why = painted.failure;
        if (!why) break;
        say(r, `the painter refused the script: ${why}`);
        prompt = model ? retryPrompt(packet.prompt, JSON.stringify(got.script), `The painter could not plan the script. ${why}`) : null;
      }
      record.failure = why;
      const calls = record.author.calls;
      if (calls.length) Object.assign(record.author, { seconds: calls.reduce((a, c) => a + (c.seconds || 0), 0), tokens: calls.some(c => c.tokens) ? calls.reduce((a, c) => a + (c.tokens || 0), 0) : null, costUSD: calls.some(c => c.costUSD != null) ? +calls.reduce((a, c) => a + (c.costUSD || 0), 0).toFixed(4) : null });
    }
  } catch (e) { record.failure = e.message; }
  record.results ??= collectResults(record.plate, req.mode);
  if (record.failure) say(r, `FAILED: ${record.failure}`);
  // one labelled sheet for a full-size final and for an Auto run; none for a look or a model's plan alone (sheet.mjs)
  if (keepsRunSheet({ look: Boolean(req.look), mode: req.mode, author: record.author.key })) { try { record.sheetImage = (await writeRunSheet(record, path.join(record.out, 'sheet.jpg'))).file; } catch (e) { say(r, `no sheet: ${e.message}`); } }
  // what the session cost, measured: its looks, plans, minutes, tokens and cost, the machine's minutes for its looks and
  // for the full-size final (which is painted after the session, outside its clock), and what was taken prepared
  // the seed the final was painted with (a locked setting: the same for every run of the subject), into the terms
  if (record.author.terms && Array.isArray(record.argv) && record.argv.includes('--seed')) record.author.terms.seed = record.argv[record.argv.indexOf('--seed') + 1];
  if (record.author.session) {
    let plan = null; try { plan = planSummary(JSON.parse(fs.readFileSync(path.join(record.plate, 'value-plan.json'), 'utf8'))); } catch { /* no plan was made */ }
    const s = record.author.session, usage = usageOf({ subject: record.subject.key, author: record.author, level: s.level ?? record.author.level ?? null, tryNumber: s.tryNumber ?? record.author.tryNumber ?? null, budget: s.budget ?? record.author.budget ?? null, session: s,
      final: { seconds: record.seconds, backend: record.results.backend?.backend ?? null, failure: record.failure, mode: req.mode, render: record.render ?? null, work: backendWork(record.plate, cellsOf(r.spec.sheet.cells, r.spec.sheet)), guardStop: record.guardStop ?? null }, waterGuard: record.author.waterGuard ?? null, plan, prepared: record.author.prepared ?? null, commit: record.code.commit });
    fs.writeFileSync(path.join(record.out, 'usage.json'), JSON.stringify(usage, null, 1) + '\n'); record.usage = path.join(record.out, 'usage.json');
    say(r, `usage: ${usageLine(usage)}`);
  }
  // where every look and the final were painted, against the declared backend (render-backend.mjs)
  if (req.mode === 'paint') record.renderBackend = runBackend({ looks: record.author.session?.looks ?? [], final: paintedOn(record.render, record.plate) });
  fs.writeFileSync(path.join(record.out, 'run.json'), JSON.stringify(record, null, 1) + '\n');
  // its status before it is scored (run-status.mjs): clean, budget stop, model failure, disqualified or machine failure
  if (req.mode === 'paint' && !req.look) { try { const st = writeRunStatus(record.out); record.runStatus = st; say(r, `run status: ${st.status}${st.reasons.length ? ` (${st.reasons.join('; ')})` : ''}`); } catch (e) { say(r, `no run status: ${e.message}`); } }
  const p = record.results.plan;
  say(r, `${record.results.state}${p ? `: ${p.shapes ?? '-'} shapes, ${p.washes} washes, ${p.strokes ?? '-'} strokes, widest wash brush ${p.widestBrushMm} mm` : ''}${record.results.cheatRisk?.level ? `; cheat-risk ${record.results.cheatRisk.level}` : ''}; painter ${record.seconds ?? 0} s${record.sheetImage ? `; sheet ${record.sheetImage}` : ''}`);
}
/**
 * A subject's prepared inputs made once for this code and these settings (prepared.mjs): the code planner's plan on
 * the CPU, and for level 4 its full-size painting on the GPU with the painting's three sheets. What is already there
 * is kept and said; nothing is made twice.
 */
async function prepareRun(r) {
  const { spec, record } = r, folder = preparedAt(spec);
  try {
    await prepareSubject({
      r,
      folder,
      level,
      code,
      srcTree: srcTreeOf(ROOT),
      sets: req.sets,
      deps: {
        compileChoice,
        loadCompiledPlan,
        seedPlanCache: (run, choice, compiled) => planned.seed(compileCacheKey(run.spec, choice), compiled),
        invalidatePlanCache: (run, choice) => planned.invalidate(compileCacheKey(run.spec, choice)),
        paintLookOnce,
        oneRun,
        writeWorkSheets,
        say,
      },
    });
  } catch (e) { record.failure = e.message; say(r, `NOT PREPARED: ${e.message}`); }
}
/**
 * The two-minute preflight of one model through the session harness (preflight.mjs): its command is started in a
 * closed folder holding the subject's inputs and the prepared plan, with a task of three small steps. Nothing is painted.
 */
async function preflightRun(r) {
  const { spec, record, authorFull: author } = r, dir = path.join(record.out, 'preflight'), W = spec.sheet.widthMm; fs.mkdirSync(dir, { recursive: true });
  const cwd = r.sessionDir, sessionHome = ownTemp(`unpaint-iso-${author.key}-`); let done = { ended: 'not started', error: null }, kept = null, seen = null, file = null, picture = null, routes = null, network = null;
  try {
    const pics = await runPictures(record), packet = await preparePacket({ dir, root: ROOT, run: { ...record, masks: record.masks.receipt ? { ...record.masks, formsPng: await formsImage(record.masks.mask) } : null }, drawingPng: pics.drawing, briefFile: BRIEF_FILE });
    const { auto } = await preparedPlan(r);
    for (const f of packet.files) { fs.mkdirSync(path.dirname(path.join(cwd, f)), { recursive: true }); fs.copyFileSync(path.join(dir, f), path.join(cwd, f)); }
    routes = await closedRoutes(author);
    // a preflight checks the tools, not a level: it plans the code planner's plan, nothing changed, as it always has
    writeSession({ dir: cwd, tools: routes.toolbox ? toolsText(routes.toolbox.said) : undefined, packet, sheet: spec.sheet, realSize: spec.realSize, medium: record.drawing.medium, codePlan: true, auto: { picture: await planPicture({ planPreview: auto.planPreview, run: record }), washesText: washesText(auto), plan: { summary: auto.summary, washes: auto.rows } }, settings: settingsList(spec),
      looks: looksMost, wallMinutes: PREFLIGHT_MINUTES, graceMinutes: PREFLIGHT_GRACE_MINUTES, reverts: revertsMost, briefFile: path.join(HERE, 'SESSION-BRIEF.md'), readmeFile: path.join(HERE, 'SESSION-README.md') });
    picture = packet.files.find(f => /source/.test(f));
    const prompt = preflightTask(picture); fs.writeFileSync(path.join(cwd, 'TASK.md'), prompt);
    const server = sessionServer({ dir: cwd, codePlan: true, looks: looksMost, wallMinutes: PREFLIGHT_MINUTES, graceMinutes: PREFLIGHT_GRACE_MINUTES, pictures: [picture], checkScript: obj => checkAuthored(obj, { sheetWidthMm: W }).script, ledger: path.join(dir, 'looks.jsonl'),
      compile: (choice, script, n, edit) => compileChoice(r, choice, script, path.join(dir, 'plans', String(n)), edit), look: async () => ({ ok: false, error: 'a preflight paints nothing' }) });
    const deny = [...sessionDeny(spec), ...runs.filter(o => o !== r && o.sessionDir).map(o => o.sessionDir)], call = sessionCall(author, { prompt, cwd, sessionHome, deny, images: [path.join(cwd, picture)], gate: routes.gate, toolbox: routes.toolbox, eyesOnly: eyesOnlyOf(packet.files) });
    // (the pictures are held to looking as in a session, so the preflight shows whether this command's own viewer opens one under the rule)
    say(r, `preflight of ${author.id} (${author.cli}, effort ${author.effort ?? 'not set'}): ${PREFLIGHT_MINUTES} minutes, nothing painted`);
    server.start();
    done = await modelSlot(() => (call.serial ? agySlot : f => f())(() => { server.begin(); return runSession(call, { cwd, outFile: path.join(dir, 'S.out.txt'), errFile: path.join(dir, 'S.err.txt'), over: server.over }); }));
    await server.tick(); kept = await server.stop(); network = await routes.done(); routes = null;
    seen = transcriptOf(author, call, dir);
    try { file = safeRead(cwd, PREFLIGHT_FILE).slice(0, 2000); } catch { /* not written */ }
    fs.writeFileSync(path.join(dir, 'S.commands.txt'), seen.commands.join('\n---\n') + '\n');
  } catch (e) { done = { ...done, error: done.error ?? e.message }; } finally { if (routes) network = await routes.done(); releaseTemp(sessionHome); }
  const row = { ...preflightRow({ author, done, kept, seen, file, logRead: picture && seen ? logReads(author.cli, seen.commands, [picture])[picture] : null }), network };
  fs.writeFileSync(path.join(dir, 'row.json'), JSON.stringify(row, null, 1) + '\n');
  return row;
}
if (req.preflight) {
  for (const r of runs) r.sessionDir = ownTemp(`unpaint-session-${r.authorFull.key}-`);
  const rows = await Promise.all(runs.map(preflightRun));
  for (const r of runs) releaseTemp(r.sessionDir);
  fs.mkdirSync(outRoot, { recursive: true }); fs.writeFileSync(path.join(outRoot, 'preflight.json'), JSON.stringify({ schema: 'unpaint-paint/preflight@1', started, commit: code.commit, rows }, null, 1) + '\n');
  console.log(`\npreflight (${path.join(outRoot, 'preflight.json')}):\n${rows.map(preflightLine).join('\n')}`);
  process.exit(rows.every(x => x.ok) ? 0 : 1);
}
if (req.prepare) {
  if (render.pool) render.register(runs.length);
  for (const r of runs) await prepareRun(r);
  process.exit(runs.some(r => r.record.failure) || refused.length ? 1 : 0);
}
// every session's folder exists before any session starts, so each is shut out of the others'
for (const r of runs) if (r.authorFull.work === 'session' && !r.record.author.from) r.sessionDir = ownTemp(`unpaint-session-${r.authorFull.key}-`);
if (render.pool) render.register(runs.length);
await Promise.all(runs.map(oneRun));
for (const r of runs) if (r.sessionDir) releaseTemp(r.sessionDir);
const failed = runs.filter(r => r.record.failure).length + refused.length;
// every failure a final not painted of a session that handed in: the sessions are kept, and a chain can tell (EXIT_KEPT)
const keptOnly = failed > 0 && !refused.length && runs.filter(r => r.record.failure).every(r => r.record.finalNotPainted);

let show = runs[0].record.sheetImage;
if (many) {
  const grid = await writeGridSheet(runs.map(r => r.record), path.join(outRoot, 'sheet.jpg'), { title: `${specs.map(s => s.id).join(', ')} · ${req.mode}${refused.length ? ` · NOT RUN (inputs): ${refused.map(x => x.subject).join(', ')}` : ''}` });
  fs.writeFileSync(path.join(outRoot, 'run.json'), JSON.stringify({ schema: 'unpaint-paint/grid@1', started, mode: req.mode, sheet: grid.file, runs: runs.map(r => ({ subject: r.record.subject.id, author: r.record.author.key, model: r.record.author.id, effort: r.record.author.effort, out: r.record.out, state: r.record.results.state, plan: r.record.results.plan, work: r.record.author.work ?? null, submitted: r.record.author.session?.submitted?.what ?? null, looks: r.record.author.session?.looks?.length ?? null, ownMinutes: r.record.author.session?.ownMinutes ?? null, toolCalls: r.record.author.session?.toolCallsTotal ?? null, authorSeconds: r.record.author.seconds ?? null, tokens: r.record.author.tokens ?? null, costUSD: r.record.author.costUSD ?? null, painterSeconds: r.record.seconds, commit: r.record.code.commit, dirty: r.record.code.dirty, backend: r.record.results.backend ?? null, gpuPaintsAtStart: r.record.gpuPaintsAtStart ?? null, jobsAtStart: r.record.jobsAtStart ?? null, startedMs: r.record.startedMs ?? null, endedMs: r.record.endedMs ?? null, failure: r.record.failure })), refused, jobs: req.mode === 'paint' ? jobs : PLAN_JOBS, throughput: throughput(runs.map(r => r.record)) }, null, 1) + '\n');
  console.log(`\ngrid: ${grid.file}`); show = grid.file;
}
// Preview is opened without this session's variables, so nothing started from it inherits them
if (req.open && show && process.platform === 'darwin') { try { execFileSync('env', ['-i', `HOME=${process.env.HOME}`, `USER=${process.env.USER}`, 'PATH=/usr/bin:/bin', 'open', '-a', 'Preview', show]); } catch (e) { console.error(`paint: could not open the sheet (${e.message})`); } }
process.exit(keptOnly ? EXIT_KEPT : failed ? 1 : 0);
