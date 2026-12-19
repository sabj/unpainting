#!/usr/bin/env node
// The seed of an L4b session: L4B Auto's finished plan for a subject as an editable painting script, with the dried
// full-size proof of exactly that script and the catalogued forms the proof lacks. A seeded session starts with the
// script as its script.json, the proof as look 0 (no look units) and the seed as candidate 0 (cli.mjs).
//
// One command makes it, the same for every subject:
//
//   node harness/l4b-seed.mjs --subject ID --auto DIR --out DIR [--control DIR] [--catalogue DIR] [--resume 1]
//
// --auto DIR       a finished L4B Auto run of the subject (harness/open-book/l4b-auto.mjs in experiment/l4b-auto):
//                  its receipt.json names the plan edit it painted and the studies its washes were planned on.
// --out DIR        the seed is written to DIR/<subject id>/. UNPAINT_L4B_SEEDS=DIR hands it to L4b sessions.
// --control DIR    the control Auto runs (default UNPAINT_L4B_CONTROL): the seed must fit twice its planned strokes.
// --catalogue DIR  built catalogues, <subject id>/catalogue.json (default UNPAINT_L4B_CATALOGUES; built when absent).
// --resume 1       keep the steps already in the folder.
//
// Steps: (1) L4B Auto's plan edit is compiled again, plan only, which writes the whole plan as a plan file;
// (2) every wash of that plan is imported as a passage with its strokes written out (open-book/import-auto-core.mjs,
// the importer a session uses on Auto's plan); (3) the script is checked and compiled as a session's is, and held
// to the stroke ceiling and the scatter share; (4) it is painted at full size with no drawing; (5) the proof is
// measured against the original (missing forms, and the score every candidate gets). GPU steps wait their turn under
// UNPAINT_GPU_LOCK.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { loadRegistry, resolveSubject, checkInputs } from './subjects.mjs';
import { prepareDrawing } from './prepare-drawing.mjs';
import { buildCommand, shellLine } from './command.mjs';
import { segEnvFor, segPythonFor, lockedCommand } from './run.mjs';
import { scanOptions } from '../src/planner/config/option-ledger.mjs';
import { codeState } from '../src/planner/config/code-state.mjs';
import { PLAN_FILE } from '../src/planner/config/plan-file.mjs';
import { checkAuthored } from './author.mjs';
import { loadAutoSource } from './open-book/auto-source.mjs';
import { importAutoToScript } from './open-book/import-auto-core.mjs';
import { controlAuto, strokeSplit, MAX_SCATTER_SHARE } from './l4b-budget.mjs';
import { catalogueFor, missingForms } from './l4b-catalogue.mjs';
import { proofScore } from './l4b-score.mjs';

export const SEED_FORMAT = 'l4b-seed 1';
/** The choice a seed is painted as, and a seeded session starts with: the script alone, no drawing under it (L4B Auto lays none). */
export const SEED_CHOICE = Object.freeze({ kind: 'script', script: 'script.json', medium: 'none' });
const sha = data => crypto.createHash('sha256').update(data).digest('hex');
const shaFile = f => sha(fs.readFileSync(f));
const readJson = f => JSON.parse(fs.readFileSync(f, 'utf8'));

/**
 * A subject's seed read from `root` (a folder of <subject id>/): {dir, record, script (as written), choice, proof (the
 * dried sheet, a PNG buffer), missing: {text, data}}. Null when `root` is not given or holds no seed of the subject.
 * A seed of another picture, or one whose files are not the ones its record names, is an error: nothing else stands in.
 */
export function readSeed(root, subject, sourceSha256) {
  if (!root) return null;
  const dir = path.join(path.resolve(root), subject), file = path.join(dir, 'seed.json');
  if (!fs.existsSync(file)) return null;
  const record = readJson(file);
  if (record.format !== SEED_FORMAT) throw new Error(`L4b seed: ${file} has format ${record.format}, not ${SEED_FORMAT}`);
  if (record.subject !== subject || record.sourceSha256 !== sourceSha256) throw new Error(`L4b seed: ${dir} is a seed of ${record.subject} (source ${String(record.sourceSha256).slice(0, 8)}), not of this subject's picture`);
  const need = { 'script.json': record.script?.sha256, 'proof.png': record.proof?.sha256 };
  for (const [name, want] of Object.entries(need)) {
    if (!fs.existsSync(path.join(dir, name))) throw new Error(`L4b seed: ${dir} has no ${name}`);
    if (shaFile(path.join(dir, name)) !== want) throw new Error(`L4b seed: ${path.join(dir, name)} is not the file seed.json records`);
  }
  return { dir, record, script: readJson(path.join(dir, 'script.json')), choice: { ...SEED_CHOICE }, proof: fs.readFileSync(path.join(dir, 'proof.png')),
    missing: { text: fs.readFileSync(path.join(dir, 'missing-forms.txt'), 'utf8'), data: readJson(path.join(dir, 'missing-forms.json')) } };
}

/** Passage ids for the imported washes: the plan's own id when it has one a script may carry, else s<wash number>. */
function passageIds(washes) {
  const used = new Set();
  return washes.map(w => {
    let id = typeof w.autoId === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,23}$/.test(w.autoId) ? w.autoId : `s${String(w.wash).padStart(3, '0')}`;
    while (used.has(id)) id = `${id}x`;
    used.add(id); return id;
  });
}

/** The whole plan as an import request: every wash, in plan order, strokes as planned. */
export function seedScript(source, { subject, from }) {
  const ids = passageIds(source.washes);
  const made = importAutoToScript({ source, request: {
    author: 'L4B Auto (the seed of an L4b session)', subject,
    approach: `L4B Auto's finished plan (${from}) written out as passages, each wash with its strokes. Edit, replace or remove any of it.`,
    selections: source.washes.map((w, i) => ({ wash: w.wash, id: ids[i] })),
  } });
  // a mix may name a paint it holds none of, which a script may not; and each passage says what it is, not where it came from
  const held = mix => (mix?.pigments ? { ...mix, pigments: Object.fromEntries(Object.entries(mix.pigments).filter(([, v]) => v > 0)) } : mix);
  for (const p of made.script.passages) {
    if (p.paint) p.paint = held(p.paint);
    if (Array.isArray(p.charges)) p.charges = p.charges.map(held);
    if (typeof p.what === 'string') p.what = p.what.replace(/^Imported from Auto wash \d+: /, '');
  }
  return made;
}

async function main() {
  const args = Object.fromEntries(process.argv.slice(2).reduce((a, t, i, all) => (t.startsWith('--') ? [...a, [t.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : '1']] : a), []));
  if (!args.subject || !args.auto || !args.out) { console.error('usage: node harness/l4b-seed.mjs --subject ID --auto DIR --out DIR [--control DIR] [--catalogue DIR] [--resume 1]'); process.exit(2); }
  const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
  const t0 = Date.now(), say = s => console.log(`[l4b-seed ${((Date.now() - t0) / 1000).toFixed(0)}s] ${s}`);
  const auto = path.resolve(args.auto), resume = args.resume === '1';
  const registry = loadRegistry(), spec = prepareDrawing(checkInputs(resolveSubject(registry, args.subject, { sets: [] })));
  const out = path.join(path.resolve(args.out), spec.id);
  if (fs.existsSync(path.join(out, 'seed.json'))) { console.error(`${out}/seed.json exists: a seed is never overwritten`); process.exit(2); }
  fs.mkdirSync(out, { recursive: true });
  const receipt = readJson(path.join(auto, 'receipt.json'));
  if (receipt.subject !== spec.id) throw new Error(`--auto ${auto} is a run of ${receipt.subject}, not ${spec.id}`);
  if (receipt.inputs?.sourceSha256 !== spec.source.sha256) throw new Error(`--auto ${auto} painted another picture than the registered ${spec.id}`);
  if (receipt.withinBudget !== true || !receipt.painting) throw new Error(`--auto ${auto} is not a finished L4B Auto run within its budget`);
  const editFile = [receipt.script?.file, path.join(auto, path.basename(receipt.script?.file ?? 'edit.json'))].find(f => f && fs.existsSync(f));
  if (!editFile) throw new Error(`--auto ${auto}: the plan edit its receipt names is not there`);
  const flats = (receipt.inputs.flats ?? []).map(f => f.file);
  if (flats.length !== 3) throw new Error(`--auto ${auto}: its receipt names ${flats.length} studies, not 3`);
  for (const f of receipt.inputs.flats) if (!fs.existsSync(f.file) || shaFile(f.file) !== f.sha256) throw new Error(`--auto ${auto}: the study ${f.file} is not the file it planned on`);
  const control = controlAuto(args.control ?? process.env.UNPAINT_L4B_CONTROL, spec.id);
  if (!control) throw new Error('give --control DIR or UNPAINT_L4B_CONTROL: the control Auto whose planned strokes set the ceiling');
  const maxStrokes = 2 * control.strokes;

  const python = segPythonFor(ROOT), code = codeState(ROOT), known = new Set(scanOptions(ROOT).keys());
  const env = { ...segEnvFor(ROOT), PAINTER_SEG_PYTHON: python, W2_CACHE_DIR: process.env.W2_CACHE_DIR || path.join(ROOT, 'work', 'cache') };
  const steps = [];
  const run = (command, name) => {
    const log = path.join(out, `${name}.log`), started = Date.now(), fd = fs.openSync(log, 'w');
    fs.writeFileSync(path.join(out, `${name}.command.txt`), shellLine(command) + '\n');
    const [cmd, argv] = lockedCommand(command);
    const r = spawnSync(cmd, argv, { cwd: ROOT, env: { ...process.env, ...command.env }, stdio: ['ignore', fd, fd] });
    fs.closeSync(fd);
    steps.push({ step: name, exit: r.status, seconds: Math.round((Date.now() - started) / 1000) });
    // exit 3 is the painter's own soft ending (checks it continued past, options nothing read): the harness takes it, as cli.mjs does
    if (r.status !== 0 && r.status !== 3) throw new Error(`${name} failed (exit ${r.status}); see ${log}`);
  };

  // 1. L4B Auto's whole plan, compiled again from its plan edit on the studies it used
  const roles = ['block-in (the broad shapes)', 'middle study (later washes)', 'fine study (details and accents)'];
  const autoSpec = { ...spec, studies: flats.map((abs, i) => ({ path: abs, abs, sha256: shaFile(abs), role: roles[i], floorMm2: null, read: {} })) };
  const planDir = path.join(out, 'auto-plan');
  if (!(resume && fs.existsSync(path.join(planDir, PLAN_FILE)))) {
    fs.rmSync(planDir, { recursive: true, force: true });
    say("compiling L4B Auto's plan again (plan only)");
    run(buildCommand(autoSpec, { mode: 'plan', out: planDir, known, dirty: code.dirty, segEnv: env, edit: { file: editFile } }), 'auto-plan');
  }
  const autoStrokes = readJson(path.join(planDir, 'value-plan.json')).passes.reduce((n, p) => n + (p.strokes?.length ?? 0), 0);
  if (receipt.painted?.compiledStrokes != null && autoStrokes !== receipt.painted.compiledStrokes) throw new Error(`the plan compiled again has ${autoStrokes} strokes, L4B Auto's painted plan ${receipt.painted.compiledStrokes}: this code does not plan as the run's did`);

  // 2. every wash as a passage of a painting script
  const source = loadAutoSource(path.join(planDir, PLAN_FILE), { listingPath: path.join(planDir, 'plan-to-edit.json') });
  const made = seedScript(source, { subject: spec.id, from: `commit ${String(receipt.build?.commit).slice(0, 7)}` });
  const { script } = checkAuthored(made.script, { sheetWidthMm: spec.sheet.widthMm });
  const scriptFile = path.join(out, 'script.json');
  fs.writeFileSync(scriptFile, JSON.stringify(script, null, 1) + '\n');
  fs.writeFileSync(path.join(out, 'choice.json'), JSON.stringify(SEED_CHOICE, null, 1) + '\n');
  fs.writeFileSync(path.join(out, 'import-report.json'), JSON.stringify({ counts: made.report.counts, lossesByCategory: made.report.lossesByCategory }, null, 1) + '\n');
  say(`script: ${script.passages.length} passages from ${source.washes.length} washes (${source.summary.plannedStrokes} strokes), ${script.palette.length} paints`);

  // 3. compiled as a session's script is, and held to the session's limits
  const scriptPlan = path.join(out, 'script-plan');
  if (!(resume && fs.existsSync(path.join(scriptPlan, 'value-plan.json')))) {
    fs.rmSync(scriptPlan, { recursive: true, force: true });
    run(buildCommand(spec, { mode: 'plan', out: scriptPlan, known, dirty: code.dirty, segEnv: env, script: { file: scriptFile, paints: script.palette } }), 'script-plan');
  }
  const rowsOf = dir => readJson(path.join(dir, 'value-plan.json')).passes.map(p => ({ id: p.script?.passage ?? p.id ?? null, strokes: p.strokes?.length ?? 0 }));
  const split = strokeSplit(rowsOf(scriptPlan), script), compiled = split.total;
  say(`compiled: ${compiled} strokes (ceiling ${maxStrokes}); scattered ${split.scattered} of ${split.paint}`);
  if (compiled > maxStrokes) throw new Error(`the seed script compiles to ${compiled} strokes, over the ceiling ${maxStrokes}`);
  if (split.scattered > MAX_SCATTER_SHARE * split.paint) throw new Error(`the seed script scatters ${split.scattered} of ${split.paint} paint strokes, over the share a session may`);

  // 4. the proof: the script painted at full size, dried
  const plate = path.join(out, 'plate');
  if (!(resume && fs.existsSync(path.join(plate, 'painting.png')))) {
    fs.rmSync(plate, { recursive: true, force: true });
    say('painting the proof at full size');
    const video = [['video', '0']];
    run(buildCommand({ ...spec, otherSets: [...(spec.otherSets ?? []), ...video] }, { mode: 'paint', out: plate, known, dirty: code.dirty, segEnv: env, script: { file: scriptFile, paints: script.palette } }), 'proof');
  }
  const backend = readJson(path.join(plate, 'backend.json'));
  if (backend.backend !== 'gpu' || backend.fallback !== false) throw new Error(`the proof did not stay on the GPU (${JSON.stringify(backend).slice(0, 200)})`);
  const proof = await sharp(path.join(plate, 'painting.png')).png().toBuffer();
  fs.writeFileSync(path.join(out, 'proof.png'), proof);
  const counts = readJson(path.join(plate, 'stroke-stats.json')).counts;
  if (Math.max(compiled, counts.paint) > maxStrokes) throw new Error(`the proof laid ${counts.paint} paint strokes, over the ceiling ${maxStrokes}`);

  // 5. what the proof lacks, and its score
  const cat = catalogueFor({ root: ROOT, python, spec, sourceAbs: spec.source.abs, sourceSha256: spec.source.sha256, out: path.join(out, 'catalogue'), found: args.catalogue ?? process.env.UNPAINT_L4B_CATALOGUES });
  const lacks = await missingForms({ catalogue: cat.catalogue, proof, original: spec.source.abs });
  fs.writeFileSync(path.join(out, 'missing-forms.txt'), lacks.text);
  fs.writeFileSync(path.join(out, 'missing-forms.json'), JSON.stringify(lacks.data));
  const score = await proofScore({ proof, original: spec.source.abs, sheetWidthMm: spec.sheet.widthMm, marks: lacks.data.marks });
  // L4B Auto's own painting by the same measure: how much the script form loses
  const autoPainting = [receipt.painting, path.join(auto, 'plate', 'painting.png')].find(f => f && fs.existsSync(f));
  const autoLacks = autoPainting ? await missingForms({ catalogue: cat.catalogue, proof: autoPainting, original: spec.source.abs }) : null;
  const autoScore = autoPainting ? await proofScore({ proof: autoPainting, original: spec.source.abs, sheetWidthMm: spec.sheet.widthMm, marks: autoLacks.data.marks }) : null;
  const record = {
    format: SEED_FORMAT, subject: spec.id, sourceSha256: spec.source.sha256, made: new Date().toISOString(),
    build: { commit: code.commit, dirty: code.dirty, diffSha256: code.diffSha256 ?? null },
    command: `node harness/l4b-seed.mjs --subject ${spec.id} --auto ${auto} --out ${path.resolve(args.out)}`,
    from: { run: auto, commit: receipt.build?.commit ?? null, planEdit: editFile, planEditSha256: shaFile(editFile), studies: receipt.inputs.flats, compiledStrokes: receipt.painted?.compiledStrokes ?? null, paintStrokes: receipt.painted?.paint ?? null, paintingSha256: autoPainting ? shaFile(autoPainting) : null, score: autoScore },
    sheet: { widthMm: spec.sheet.widthMm, heightMm: spec.sheet.heightMm, cells: spec.sheet.cells },
    budget: { controlPlannedStrokes: control.strokes, maxStrokes, maxScatterShare: MAX_SCATTER_SHARE, control: control.from },
    script: { file: 'script.json', sha256: shaFile(scriptFile), passages: script.passages.length, palette: script.palette, washes: source.washes.length, strokes: compiled, split, import: { counts: made.report.counts, losses: Object.fromEntries(Object.entries(made.report.lossesByCategory).map(([k, v]) => [k, v.passages])) } },
    choice: SEED_CHOICE,
    proof: { file: 'proof.png', sha256: sha(proof), cells: spec.sheet.cells, painted: counts, backend: backend.backend, score, missing: { marks: { judged: lacks.data.marks.judged, present: lacks.data.marks.present, weak: lacks.data.marks.weak, missing: lacks.data.marks.missing }, regions: lacks.data.regions.length, reserves: lacks.data.reserves.length } },
    catalogue: { from: cat.dir, built: cat.built },
    steps, seconds: Math.round((Date.now() - t0) / 1000),
  };
  fs.writeFileSync(path.join(out, 'seed.json'), JSON.stringify(record, null, 1) + '\n');
  say(`done: ${out}; ${compiled} strokes compiled, ${counts.paint} painted; score ${score.score} (L4B Auto's own painting ${autoScore?.score ?? 'not found'})`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(e => { console.error(`l4b-seed: ${e.message}`); process.exit(1); });
