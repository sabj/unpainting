// Compile cache, kept-plan checks and partial-prepare resumption for harness/cli.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { choiceKey, readChoice } from './choice.mjs';
import { lookFromPlan } from './look.mjs';
import { planWork } from './look-cost.mjs';
import { backendWork } from './paint-work.mjs';
import { preparedStudyPins, sameStudyPins, writePrepared, SHAPES_FILE, WASHES_FILE } from './prepared.mjs';
import { collectResults } from './run.mjs';
import { shapesData } from './study-shapes.mjs';
import { readPlanNote, PLAN_FILE } from '../src/planner/config/plan-file.mjs';

const PLAN_NOTE = 'final-plan.json';
const readJson = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const nonFilmSets = sets => (Array.isArray(sets) ? sets.filter(([k]) => !['video', 'frames'].includes(k)).map(([k, v]) => `${k}=${v}`).sort().join('\n') : '');

/** Cache key for one compiled choice of a subject in the current process. */
export function compileCacheKey(spec, choice, script = null, edit = null, opts = {}) {
  const payload = script ? JSON.stringify(script) : edit ? JSON.stringify(edit) : '';
  return `${spec.id}:${spec.variant ?? ''}:${opts.hideForms ? 'nf:' : ''}${choiceKey(choice, payload)}`;
}

/**
 * In-memory compile cache: deduplicates in-flight compiles, evicts failed or rejected runs,
 * and drops settled entries whose on-disk plan files are missing or stale.
 */
export function createCompileCache() {
  const entries = new Map();
  return {
    getOrCompile(key, runCompile, { validate } = {}) {
      const existing = entries.get(key);
      if (existing) {
        if (!existing.settled) return existing.promise;
        if (existing.value?.ok && (!validate || validate(existing.value))) return existing.promise;
        entries.delete(key);
      }
      const entry = { settled: false, value: null, promise: null };
      entry.promise = Promise.resolve().then(runCompile).then(
        got => {
          entry.settled = true;
          entry.value = got;
          if (!got?.ok && entries.get(key) === entry) entries.delete(key);
          return got;
        },
        err => {
          if (entries.get(key) === entry) entries.delete(key);
          throw err;
        },
      );
      entries.set(key, entry);
      return entry.promise;
    },
    seed(key, value) {
      if (!value?.ok) return false;
      entries.set(key, { settled: true, value, promise: Promise.resolve(value) });
      return true;
    },
    invalidate(key) {
      return entries.delete(key);
    },
    has(key) {
      return entries.has(key);
    },
    size() {
      return entries.size;
    },
  };
}

/** Error message when `dir` already contains stale files or is not a directory; null when clean to write. */
export function outputDirOccupied(dir) {
  if (!fs.existsSync(dir)) return null;
  const st = fs.lstatSync(dir);
  if (!st.isDirectory()) return `${dir} exists and is not a directory; choose a fresh output directory or remove stale files first`;
  if (fs.readdirSync(dir).length > 0) return `${dir} already contains files; choose a fresh output directory or clear stale files first`;
  return null;
}

/** Remove a plan output folder and its sidecar files before a fresh compile. */
export function clearPlanOutput(planDir) {
  fs.rmSync(planDir, { recursive: true, force: true });
  for (const suffix of ['.log', '.script.json', '.plan-edit.json']) {
    fs.rmSync(`${planDir}${suffix}`, { force: true });
  }
}

/** Read and check the kept plan files (`final-plan.bin` and `final-plan.json`) in `dir`. */
export function readKeptPlanNote(dir) {
  const planFile = path.join(dir, PLAN_FILE), noteFile = path.join(dir, PLAN_NOTE);
  const missing = [
    ...(!fs.existsSync(planFile) ? [PLAN_FILE] : []),
    ...(!fs.existsSync(noteFile) ? [PLAN_NOTE] : []),
  ];
  if (missing.length) return { ok: false, missing, reason: `missing ${missing.join(' and ')}` };
  let st;
  try { st = fs.statSync(planFile); } catch (e) { return { ok: false, reason: `${PLAN_FILE} cannot be read: ${e.message}` }; }
  if (!st.isFile() || st.size === 0) return { ok: false, reason: `${PLAN_FILE} is empty` };
  let note;
  try { note = readPlanNote(dir); } catch (e) { return { ok: false, reason: `${PLAN_NOTE} is unreadable: ${e.message}` }; }
  if (!note || typeof note !== 'object' || Array.isArray(note)) return { ok: false, reason: `${PLAN_NOTE} is not a JSON object` };
  return { ok: true, note, file: planFile };
}

/** True when a cached compiled result still has its required plan files on disk. */
export function hasCompiledPlanFiles(compiled, { requireKeptPlan = false } = {}) {
  if (!compiled?.ok || typeof compiled.plate !== 'string') return false;
  if (!fs.existsSync(path.join(compiled.plate, 'value-plan.json'))) return false;
  if (typeof compiled.planPreview !== 'string' || !fs.existsSync(compiled.planPreview)) return false;
  try { if (fs.statSync(compiled.planPreview).size === 0) return false; } catch { return false; }
  if (requireKeptPlan && !readKeptPlanNote(compiled.plate).ok) return false;
  return true;
}

/**
 * Resolve the kept plan file for a look without masking a failed compile.
 * Returns {ok: true, planOf} or {ok: false, error}.
 */
export function lookPlanFor(compiled, { kind, smallCells, fullCells }) {
  if (!compiled?.ok) {
    return { ok: false, error: compiled?.error ? `the plan did not compile: ${compiled.error}` : 'the choice did not compile' };
  }
  if (!lookFromPlan(kind) || !(smallCells < fullCells)) return { ok: true, planOf: null };
  if (!compiled.plate) return { ok: false, error: 'this choice has no compiled plan directory to paint a look from' };
  const kept = readKeptPlanNote(compiled.plate);
  if (!kept.ok) return { ok: false, error: `this choice has no kept plan to paint a look from (${kept.reason})` };
  if (!Array.isArray(kept.note.paints) || !kept.note.paints.length) {
    return { ok: false, error: 'the plan\'s paints are not box paints, so a look cannot be mixed as the final will be' };
  }
  return { ok: true, planOf: { file: kept.file, paints: kept.note.paints } };
}

/** Return `stored` when its inputs, code state and non-film settings match the current run; otherwise `{}`. */
export function reusablePreparedRecord(stored, { studyPins, srcTree = null, sourceSha256 = null, commit = null, dirty = false, diffSha256 = null, sets = null }) {
  if (!stored || typeof stored !== 'object') return {};
  if (!sameStudyPins(stored.studyPins, studyPins)) return {};
  if (srcTree && stored.srcTree && stored.srcTree !== srcTree) return {};
  if (sourceSha256 && stored.subject?.sourceSha256 && stored.subject.sourceSha256 !== sourceSha256) return {};
  if (commit && stored.commit && stored.commit !== commit) return {};
  if (stored.dirty != null && Boolean(stored.dirty) !== Boolean(dirty)) return {};
  if (dirty && (stored.diffSha256 ?? null) !== (diffSha256 ?? null)) return {};
  if (sets && Array.isArray(stored.sets) && nonFilmSets(stored.sets) !== nonFilmSets(sets)) return {};
  return stored;
}

/** Verify that an existing prepared plan directory is complete and matches the sheet before reusing it. */
export function inspectPreparedPlan(planDir, { cells = null, sheetWidthMm = null } = {}) {
  if (!fs.existsSync(planDir)) return { ok: false, reason: 'plan directory is missing' };
  let dirStat;
  try { dirStat = fs.lstatSync(planDir); } catch (e) { return { ok: false, reason: `plan directory cannot be read: ${e.message}` }; }
  if (!dirStat.isDirectory()) return { ok: false, reason: 'plan path is not a directory' };

  const valuePlan = readJson(path.join(planDir, 'value-plan.json'));
  if (!valuePlan || !Array.isArray(valuePlan.passes)) return { ok: false, reason: 'value-plan.json is missing or unreadable' };
  const planToEdit = readJson(path.join(planDir, 'plan-to-edit.json'));
  if (!planToEdit || typeof planToEdit !== 'object' || Array.isArray(planToEdit)) return { ok: false, reason: 'plan-to-edit.json is missing or unreadable' };
  const studyShapes = readJson(path.join(planDir, 'study-shapes.json'));
  if (!studyShapes || !Array.isArray(studyShapes.shapes)) return { ok: false, reason: 'study-shapes.json is missing or unreadable' };

  const results = collectResults(planDir, 'plan');
  if (!results.planPreview || !fs.existsSync(results.planPreview)) return { ok: false, reason: 'plan preview image is missing' };
  try { if (fs.statSync(results.planPreview).size === 0) return { ok: false, reason: 'plan preview image is empty' }; } catch { return { ok: false, reason: 'plan preview image cannot be read' }; }

  const kept = readKeptPlanNote(planDir);
  if (!kept.ok) return { ok: false, reason: kept.reason };
  const { note } = kept;
  if (!Array.isArray(note.paints) || !note.paints.length) return { ok: false, reason: `${PLAN_NOTE} has no box paints` };
  if (typeof note.hash !== 'string' || !note.hash.length) return { ok: false, reason: `${PLAN_NOTE} has no plan hash` };
  if (cells != null && note.w !== cells) return { ok: false, reason: `${PLAN_NOTE} width (${note.w}) does not match sheet (${cells})` };
  if (sheetWidthMm != null && !(Math.abs(Number(note.sheetWidthMm) - sheetWidthMm) <= 0.5)) {
    return { ok: false, reason: `${PLAN_NOTE} sheetWidthMm (${note.sheetWidthMm}) does not match (${sheetWidthMm})` };
  }
  if (note.washes !== valuePlan.passes.length) {
    return { ok: false, reason: `${PLAN_NOTE} washes (${note.washes}) does not match value-plan.json (${valuePlan.passes.length})` };
  }
  if (note.admission !== undefined && (note.admission?.backend !== 'gpu' || ![note.admission.calls, note.admission.strokes].every(v => Number.isSafeInteger(v) && v >= 0))) {
    return { ok: false, reason: `${PLAN_NOTE} has an invalid GPU admission record` };
  }
  return { ok: true, results, note, valuePlan, studyShapes };
}

/** True when a prepared rendering unit has counts and a water-step measurement. */
export function isPreparedUnitReady(unit, folder) {
  if (!(unit?.look > 0) || !(unit?.plan > 0)) return false;
  if (Number.isInteger(unit.waterSteps) && unit.waterSteps > 0) return true;
  return Boolean(backendWork(path.join(folder, 'unit-look', 'plate'))?.waterSteps);
}

/** True when a prepared full-size automatic painting finished cleanly and holds its outputs. */
export function isPreparedPaintingReady(painting, runDir) {
  if (!painting) return false;
  const run = readJson(path.join(runDir, 'run.json'));
  if (!run || run.mode !== 'paint' || run.failure) return false;
  const plate = path.join(runDir, 'plate');
  const hasPainting = ['painting.png', 'painting.jpg'].some(f => fs.existsSync(path.join(plate, f)));
  return hasPainting && fs.existsSync(path.join(plate, 'value-plan.json'));
}

/**
 * Prepare or resume a subject's prepared folder (plan, shapes/washes, unit look, and optional
 * full-size automatic painting + sheets). Reuses verified completed stages and cleans stale
 * outputs before rebuilding incomplete ones.
 */
export async function prepareSubject({ r, folder, level, code, srcTree, sets, deps }) {
  const { spec, record } = r;
  const {
    compileChoice,
    loadCompiledPlan,
    seedPlanCache,
    invalidatePlanCache,
    paintLookOnce,
    oneRun,
    writeWorkSheets,
    say,
    now = () => new Date(),
  } = deps;
  const plan = path.join(folder, 'plan');
  const unitDir = path.join(folder, 'unit-look');
  const unitPlate = path.join(unitDir, 'plate');
  const stored = readJson(path.join(folder, 'prepared.json'));
  const studyPins = preparedStudyPins(spec);
  const was = reusablePreparedRecord(stored, {
    studyPins,
    srcTree,
    sourceSha256: spec.source.sha256,
    commit: code.commit,
    dirty: Boolean(code.dirty),
    diffSha256: code.dirty ? code.diffSha256 : null,
    sets,
  });
  const out = {
    subject: { id: spec.id, variant: spec.variant ?? null, sourceSha256: spec.source.sha256 },
    studyPins,
    commit: code.commit,
    srcTree,
    dirty: Boolean(code.dirty),
    diffSha256: code.dirty ? code.diffSha256 : null,
    sets,
    plan: was.plan ?? null,
    unit: was.unit ?? null,
    painting: was.painting ?? null,
  };
  const choice = readChoice({ kind: 'settings', settings: {} });
  if (stored && was !== stored) {
    invalidatePlanCache(r, choice);
    writePrepared(folder, out);
  }

  let compiled = null;
  const reused = out.plan ? inspectPreparedPlan(plan, { cells: spec.sheet.cells, sheetWidthMm: spec.sheet.widthMm }) : { ok: false, reason: null };
  if (out.plan && reused.ok) {
    say(r, `the plan is already prepared (${plan})`);
    compiled = await loadCompiledPlan(r, plan);
    seedPlanCache(r, choice, compiled);
  } else {
    if (out.plan && reused.reason) {
      say(r, `rebuilding the code planner's plan (${plan} is incomplete or stale: ${reused.reason})`);
      out.plan = null;
      out.unit = null;
      out.painting = null;
      writePrepared(folder, out);
    }
    invalidatePlanCache(r, choice);
    clearPlanOutput(plan);
    say(r, 'preparing the code planner\'s plan');
    compiled = await compileChoice(r, choice, null, plan);
    if (!compiled?.ok) throw new Error(`the code planner's plan did not compile: ${compiled?.error ?? 'unknown planner failure'}`);
    out.plan = { seconds: compiled.seconds, made: now().toISOString(), washes: compiled.summary.washes, strokes: compiled.summary.strokes };
  }

  const raw = path.join(plan, 'study-shapes.json');
  if (!fs.existsSync(raw)) throw new Error(`the planner wrote no study-shapes.json beside its plan (${plan}); remove that folder and prepare again`);
  fs.copyFileSync(raw, path.join(folder, SHAPES_FILE));
  const shapes = JSON.parse(fs.readFileSync(raw, 'utf8'));
  const washes = shapesData(JSON.parse(fs.readFileSync(path.join(plan, 'value-plan.json'), 'utf8')), { widthMm: spec.sheet.widthMm, heightMm: spec.sheet.heightMm });
  fs.writeFileSync(path.join(folder, WASHES_FILE), JSON.stringify(washes) + '\n');
  out.shapes = { file: SHAPES_FILE, shapes: shapes.shapes.length, withOutline: shapes.shapes.filter(x => x.polygons.length).length, washesFile: WASHES_FILE, washes: washes.shapes.length };
  out.made = out.plan.made ?? now().toISOString();
  writePrepared(folder, out);

  if (!isPreparedUnitReady(out.unit, folder)) {
    if (out.unit) {
      say(r, 'rebuilding the subject\'s rendering unit (recorded unit is incomplete or missing water-step count)');
      out.unit = null;
      writePrepared(folder, out);
    }
    fs.rmSync(unitDir, { recursive: true, force: true });
    say(r, 'painting one look of the automatic plan at look size: the subject\'s rendering unit');
    if (!compiled?.ok) throw new Error(`the code planner's plan is not ready for the unit look: ${compiled?.error ?? 'no compiled plan'}`);
    const got = await paintLookOnce(r, choice, null, unitPlate, { plan: 0, look: 0 }, null, compiled, {});
    if (!got.ok || !got.painted?.work) throw new Error(`the unit look was not painted or not counted: ${got.error ?? got.painted?.workFault ?? 'no painted work'}`);
    const w = got.painted.work, pw = planWork(compiled.passes);
    const water = backendWork(unitPlate);
    if (!water?.waterSteps) throw new Error('the unit look\'s backend record has no water-step count (backend.json gpuStats.steps): the water-step guard would have no ceiling');
    out.unit = { look: w.sweeps + w.dryings, lookWork: w, waterSteps: water.waterSteps, plan: pw.sweeps + pw.dryings, planWork: pw, cells: got.painted.cells, seconds: got.painted.seconds, backend: got.painted.backend?.backend ?? null, made: now().toISOString() };
    writePrepared(folder, out);
    say(r, `rendering unit: ${out.unit.look} (${w.sweeps} brush sweeps and ${w.dryings} dryings in one full look of the automatic plan at ${out.unit.cells} cells across; ${out.unit.seconds} s)`);
  }

  if (level.autoPainting) {
    if (isPreparedPaintingReady(out.painting, record.out)) say(r, `the automatic painting is already prepared (${record.out})`);
    else {
      if (out.painting) {
        say(r, `rebuilding the automatic painter's full-size painting (${record.out} is incomplete or failed)`);
        out.painting = null;
        writePrepared(folder, out);
      }
      fs.rmSync(record.out, { recursive: true, force: true });
      say(r, 'preparing the automatic painter\'s full-size painting');
      await oneRun(r);
      if (record.failure) throw new Error(`the automatic painting failed: ${record.failure}`);
      out.painting = { seconds: record.seconds, made: now().toISOString(), backend: record.results.backend?.backend ?? null };
    }
    const sheets = await writeWorkSheets(record.out, path.join(folder, 'sheets'), { whose: 'the automatic painter\'s' });
    out.painting.sheets = sheets.map(f => f.name);
    writePrepared(folder, out);
  }
  say(r, `prepared: ${folder} (the plan${level.autoPainting ? ', the painting and its sheets' : ''}). Sessions of this subject at this commit${sets.length ? ' and these settings' : ''} now start from it`);
  return out;
}
