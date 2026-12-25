#!/usr/bin/env node
// The seed of an L4b session: L4B Auto's finished plan for a subject as an editable painting script, with the dried
// full-size proof of exactly that script and the catalogued forms the proof lacks. A seeded session starts with the
// script as its script.json, the proof as look 0 (no look units) and the seed as candidate 0 (cli.mjs).
//
// One command makes it, the same for every subject:
//
//   node harness/l4b-seed.mjs --subject ID --auto DIR --out DIR [--control DIR] [--catalogue DIR] [--resume 1]
//        [--rounds N]
//
// --auto DIR       a finished L4B Auto run of the subject (harness/open-book/l4b-auto.mjs in experiment/l4b-auto):
//                  its receipt.json names the plan edit it painted and the studies its washes were planned on.
// --out DIR        the seed is written to DIR/<subject id>/. UNPAINT_L4B_SEEDS=DIR hands it to L4b sessions.
// --control DIR    the control Auto runs (default UNPAINT_L4B_CONTROL): the seed must fit twice its planned strokes.
// --catalogue DIR  built catalogues, <subject id>/catalogue.json (default UNPAINT_L4B_CATALOGUES; built when absent).
// --resume 1       keep the steps already in the folder.
//
// --rounds N       proofs painted after the first to bring the script's paint to the plan's (default 1).
//
// Steps: (1) L4B Auto's plan edit is compiled again, plan only, which writes the whole plan as a plan file;
// (2) every wash of that plan is imported as a passage with its strokes written out (open-book/import-auto-core.mjs,
// the importer a session uses on Auto's plan); (3) the script is checked and compiled as a session's is, and held
// to the stroke ceiling and the scatter share; (4) it is painted at full size over Auto's drawing; (5) the proof is
// measured against the original (missing forms, and the score every candidate gets). A script's washes leave less
// paint than the plan's, so steps 2 to 5 are done again with each passage's paint scaled by what the painter
// counted on the dried sheet against L4B Auto's own painting, and the closest proof is the seed. GPU steps wait
// their turn under UNPAINT_GPU_LOCK.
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
/** A script as text with one passage a line: a seed of written strokes stays a third of its indented size and still reads and diffs by passage. */
export function scriptText(script) {
  const mark = '"@passages@"', text = JSON.stringify({ ...script, passages: '@passages@' }, null, 1);
  return text.replace(mark, () => `[\n${script.passages.map(x => '  ' + JSON.stringify(x)).join(',\n')}\n ]`) + '\n';
}
/** A seed keeps the drawing Auto's painting has, in its medium. Without it the cat lost an eye that is mostly pencil lines over a soft wash. */
export function seedChoice(spec) {
  const o = new Map(spec.options), order = o.get('drawing') ?? 'none';
  return { kind: 'script', script: 'script.json', medium: order === 'none' ? 'none' : o.get('outlinemedium') === 'ink' ? 'pen' : 'pencil' };
}
const MEDIA = ['none', 'pencil', 'pen'];
const sha = data => crypto.createHash('sha256').update(data).digest('hex');
const shaFile = f => sha(fs.readFileSync(f));
const readJson = f => JSON.parse(fs.readFileSync(f, 'utf8'));

/** The command of a seed's plan or painting: Auto's own options, its drawing with them. */
export const seedCommand = (spec, run) => buildCommand(spec, run);

function checkDrawing(order, file, medium) {
  if (!order || (order === 'none') !== (medium === 'none')) throw new Error(`L4b seed: ${file} has drawing order ${order ?? 'unknown'} and the seed's medium is ${medium}. Rebuild the seed in a fresh folder.`);
  return order;
}

// A resumed round can predate the drawing override. Check the actual dried sheet before scoring it.
export function seedDrawing(plate, paintingSha256, sourceSha256, medium) {
  const file = path.join(plate, 'run-card.json');
  const card = fs.existsSync(file) ? readJson(file) : null;
  const order = checkDrawing(card?.drawing?.order, file, medium);
  if (card.paintingSHA256 !== paintingSha256) throw new Error(`L4b seed: ${file} records another painting`);
  if (card.targetSHA256 !== sourceSha256) throw new Error(`L4b seed: ${file} records another source`);
  return order;
}

// A saved plan or painting belongs to the script in its round. Leave that evidence intact on resume.
export function prepareRound(dir, script, resume) {
  const scriptFile = path.join(dir, 'script.json'), scriptPlan = path.join(dir, 'plan'), plate = path.join(dir, 'plate');
  const keepPlan = resume && fs.existsSync(path.join(scriptPlan, 'value-plan.json'));
  const keepProof = resume && fs.existsSync(path.join(plate, 'painting.png'));
  const text = JSON.stringify(script, null, 1) + '\n';
  if (keepPlan || keepProof) {
    if (!fs.existsSync(scriptFile) || shaFile(scriptFile) !== sha(text)) throw new Error(`L4b seed: cannot reuse ${dir} with a different or missing script. Use a fresh folder.`);
  } else fs.writeFileSync(scriptFile, text);
  return { scriptFile, scriptPlan, plate, keepPlan, keepProof };
}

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
  const medium = record.choice?.medium;
  if (!MEDIA.includes(medium)) throw new Error(`L4b seed: wrong drawing medium in ${file}`);
  if (record.proof.drawingOrder == null && Number.isInteger(record.rounds?.chosen)) {
    // Older seeds recorded only the requested medium. Use the chosen round's matching run card.
    seedDrawing(path.join(dir, `round-${record.rounds.chosen}`, 'plate'), record.proof.sha256, sourceSha256, medium);
  } else checkDrawing(record.proof.drawingOrder, file, medium);
  return { dir, record, script: readJson(path.join(dir, 'script.json')), choice: { kind: 'script', script: 'script.json', medium }, proof: fs.readFileSync(path.join(dir, 'proof.png')),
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

/** One setting for every subject: the rounds that bring a script's delivered paint to the plan's. */
export const DELIVERY = Object.freeze({
  rounds: 1,              // proofs painted after the first, each with its paints scaled by what the one before delivered
  factor: [0.5, 3],       // a passage's paint is scaled within this, all rounds together
  leastPigment: 1,        // a wash that commanded or delivered less than this (the painter's units) takes its kind's median
});
const total = list => (list ?? []).reduce((a, v) => a + v, 0);
const median = list => { const q = [...list].sort((a, b) => a - b); return q.length ? q[q.length >> 1] : 1; };
const summary = f => ({ least: +Math.min(...f).toFixed(2), median: +median(f).toFixed(2), most: +Math.max(...f).toFixed(2) });

/**
 * By how much each wash's paint is scaled so that the script leaves on the dried sheet what the plan's painting did.
 * Both plates' wash-dry-delivery.jsonl give, for every wash, the pigment commanded and the pigment found on its
 * place once dry. A wash's factor is the plan's delivered share over the script's, times the factor it already had
 * (`before`), held within DELIVERY.factor; a wash too small to measure takes the median of its kind and lay.
 * `scriptIds`: the passage id of each wash of `source`, in order, null for one left out. Returns {factors, record}.
 */
export function deliveryFactors({ source, scriptIds, autoPlate, plate, before = null, S = DELIVERY }) {
  const rows = f => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
  const sum = () => ({ c: 0, d: 0 }), add = (m, k, r) => { const t = m.get(k) ?? sum(); t.c += total(r.commandedPigment); t.d += Math.max(0, total(r.netSincePassageStart)); m.set(k, t); };
  const auto = new Map(), mine = new Map();
  for (const r of rows(path.join(autoPlate, 'wash-dry-delivery.jsonl'))) add(auto, r.intent, r);
  // a script pass is named <phase>/<stage>/<mix>/<passage id>, with -small or -cN after the id for its parts
  const known = new Set(scriptIds.filter(id => id != null));
  for (const r of rows(path.join(plate, 'wash-dry-delivery.jsonl'))) { let id = String(r.intent).split('/').pop(); while (!known.has(id) && /-[A-Za-z0-9]+$/.test(id)) id = id.replace(/-[A-Za-z0-9]+$/, ''); if (known.has(id)) add(mine, id, r); }
  const kindOf = w => `${w.kind}/${w.move}`, raw = [], byKind = new Map(); let autoD = 0, mineD = 0;
  source.washes.forEach((w, i) => {
    const a = auto.get(w.autoId), m = mine.get(scriptIds[i]);
    const ok = a && m && a.c >= S.leastPigment && m.c >= S.leastPigment && a.d >= S.leastPigment && m.d >= S.leastPigment;
    raw.push(ok ? (a.d / a.c) / (m.d / m.c) : null);
    if (ok) { autoD += a.d; mineD += m.d * (a.c / m.c); (byKind.get(kindOf(w)) ?? byKind.set(kindOf(w), []).get(kindOf(w))).push(raw[i]); }
  });
  const all = median(raw.filter(v => v != null));
  const factors = source.washes.map((w, i) => Math.max(S.factor[0], Math.min(S.factor[1], (before?.[i] ?? 1) * (raw[i] ?? (byKind.has(kindOf(w)) ? median(byKind.get(kindOf(w))) : all)))));
  return { factors, record: { measured: raw.filter(v => v != null).length, of: raw.length, deliveredShare: autoD ? +(mineD / autoD).toFixed(3) : null, factors: summary(factors) } };
}

/**
 * A wash the plan gives no paint to speak of: no pigment of its mix leaves a film a script can state, at the least its
 * paint may be scaled to (the importer reads 1e-7 as none). A script passage must hold some paint, and the least it can
 * hold would show, so such a wash is left out of the seed and recorded. The same washes in every round.
 */
export const holdsNoPaint = wash => !(wash.mix ?? []).some(v => Number(v) * DELIVERY.factor[0] > 1e-7);

/** The whole plan as an import request: every wash that holds paint, in plan order, strokes as planned. `ids`: each wash's
 * passage, null for one left out (`leftOut`). */
export function seedScript(source, { subject, from, factors = null }) {
  const leftOut = source.washes.filter(holdsNoPaint).map(w => ({ wash: w.wash, autoId: w.autoId ?? null, strokes: w.strokes?.length ?? 0, pigment: total(w.mix.map(Number)), why: 'the plan gives it no paint' }));
  const all = passageIds(source.washes), ids = source.washes.map((w, i) => (holdsNoPaint(w) ? null : all[i]));
  const made = importAutoToScript({ source, request: {
    author: 'L4B Auto (the seed of an L4b session)', subject,
    approach: `L4B Auto's finished plan (${from}) written out as passages, each wash with its strokes. Edit, replace or remove any of it.`,
    selections: source.washes.flatMap((w, i) => (ids[i] == null ? [] : [{ wash: w.wash, id: ids[i], ...(factors && factors[i] !== 1 ? { strengthScale: +factors[i].toFixed(4) } : {}) }])),
  } });
  // a mix may name a paint it holds none of, which a script may not; and each passage says what it is, not where it came from
  const held = mix => (mix?.pigments ? { ...mix, pigments: Object.fromEntries(Object.entries(mix.pigments).filter(([, v]) => v > 0)) } : mix);
  for (const p of made.script.passages) {
    if (p.paint) p.paint = held(p.paint);
    if (Array.isArray(p.charges)) p.charges = p.charges.map(held);
    if (typeof p.what === 'string') p.what = p.what.replace(/^Imported from Auto wash \d+: /, '');
  }
  return { ...made, ids, leftOut };
}

async function main() {
  const args = Object.fromEntries(process.argv.slice(2).reduce((a, t, i, all) => (t.startsWith('--') ? [...a, [t.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : '1']] : a), []));
  if (!args.subject || !args.auto || !args.out) { console.error('usage: node harness/l4b-seed.mjs --subject ID --auto DIR --out DIR [--control DIR] [--catalogue DIR] [--resume 1]'); process.exit(2); }
  const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
  const t0 = Date.now(), say = s => console.log(`[l4b-seed ${((Date.now() - t0) / 1000).toFixed(0)}s] ${s}`);
  const auto = path.resolve(args.auto), resume = args.resume === '1';
  const registry = loadRegistry(), spec = prepareDrawing(checkInputs(resolveSubject(registry, args.subject, { sets: [] })));
  const out = path.join(path.resolve(args.out), spec.id);
  const choice = seedChoice(spec);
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

  // 2 to 5, in rounds. A script lays a wash by its own calibration, and the code planner's washes written out as
  // passages leave less paint on the sheet than the plan did. Round 0 is the plan as written; each later round
  // scales every passage's paint by what the round before delivered against what L4B Auto's painting delivered for
  // the same wash (the painter's own counts of pigment on the dried sheet), and is painted again. The round whose
  // proof scores closest to the original is the seed.
  const source = loadAutoSource(path.join(planDir, PLAN_FILE), { listingPath: path.join(planDir, 'plan-to-edit.json') });
  const cat = catalogueFor({ root: ROOT, python, spec, sourceAbs: spec.source.abs, sourceSha256: spec.source.sha256, out: path.join(out, 'catalogue'), found: args.catalogue ?? process.env.UNPAINT_L4B_CATALOGUES });
  const autoPlate = path.join(auto, 'plate'), rounds = args.rounds != null ? Number(args.rounds) : DELIVERY.rounds;
  const rowsOf = dir => readJson(path.join(dir, 'value-plan.json')).passes.map(p => ({ id: p.script?.passage ?? p.id ?? null, strokes: p.strokes?.length ?? 0 }));
  let factors = null; const tried = [];
  for (let round = 0; round <= rounds; round++) {
    const dir = path.join(out, `round-${round}`); fs.mkdirSync(dir, { recursive: true });
    const made = seedScript(source, { subject: spec.id, from: `commit ${String(receipt.build?.commit).slice(0, 7)}`, factors });
    const { script } = checkAuthored(made.script, { sheetWidthMm: spec.sheet.widthMm });
    const { scriptFile, scriptPlan, plate, keepPlan, keepProof } = prepareRound(dir, script, resume);
    say(`round ${round}: ${script.passages.length} passages from ${source.washes.length} washes (${source.summary.plannedStrokes} strokes), ${script.palette.length} paints${made.leftOut.length ? `; left out, no paint planned: ${made.leftOut.map(w => w.autoId ?? w.wash).join(', ')}` : ''}`);
    // compiled as a session's script is, and held to the session's limits
    if (!keepPlan) {
      fs.rmSync(scriptPlan, { recursive: true, force: true });
      run(seedCommand(spec, { mode: 'plan', out: scriptPlan, known, dirty: code.dirty, segEnv: env, script: { file: scriptFile, paints: script.palette } }), `round-${round}-plan`);
    }
    const split = strokeSplit(rowsOf(scriptPlan), script), compiled = split.total;
    if (compiled > maxStrokes) throw new Error(`the seed script compiles to ${compiled} strokes, over the ceiling ${maxStrokes}`);
    if (split.scattered > MAX_SCATTER_SHARE * split.paint) throw new Error(`the seed script scatters ${split.scattered} of ${split.paint} paint strokes, over the share a session may`);
    // the proof: the script painted at full size, dried
    if (!keepProof) {
      fs.rmSync(plate, { recursive: true, force: true });
      say(`round ${round}: painting the proof at full size (${compiled} strokes)`);
      run(seedCommand({ ...spec, otherSets: [...(spec.otherSets ?? []), ['video', '0']] }, { mode: 'paint', out: plate, known, dirty: code.dirty, segEnv: env, script: { file: scriptFile, paints: script.palette } }), `round-${round}-proof`);
    }
    const backend = readJson(path.join(plate, 'backend.json'));
    if (backend.backend !== 'gpu' || backend.fallback !== false) throw new Error(`the proof did not stay on the GPU (${JSON.stringify(backend).slice(0, 200)})`);
    const painting = path.join(plate, 'painting.png');
    const drawingOrder = seedDrawing(plate, shaFile(painting), spec.source.sha256, choice.medium);
    if ((keepPlan || keepProof) && shaFile(path.join(scriptPlan, 'value-plan.json')) !== shaFile(path.join(plate, 'value-plan.json')))
      throw new Error(`L4b seed: ${plate} was painted from a different plan. Use a fresh folder.`);
    const proof = await sharp(painting).png().toBuffer(), counts = readJson(path.join(plate, 'stroke-stats.json')).counts;
    if (Math.max(compiled, counts.paint) > maxStrokes) throw new Error(`the proof laid ${counts.paint} paint strokes, over the ceiling ${maxStrokes}`);
    // what the proof lacks, and its score
    const lacks = await missingForms({ catalogue: cat.catalogue, proof, original: spec.source.abs });
    const score = await proofScore({ proof, original: spec.source.abs, sheetWidthMm: spec.sheet.widthMm, marks: lacks.data.marks });
    const delivery = round < rounds ? deliveryFactors({ source, scriptIds: made.ids, autoPlate, plate, before: factors }) : null;
    tried.push({ round, dir, made, script, scriptFile, split, compiled, plate, backend, proof, drawingOrder, counts, lacks, score, factors: factors ? summary(factors) : null });
    say(`round ${round}: score ${score.score} (colour ${score.colour}, marks lacking ${score.formsShare})${delivery ? `; delivered ${delivery.record.deliveredShare} of what L4B Auto's painting did` : ''}`);
    if (delivery) factors = delivery.factors;
  }
  const best = tried.reduce((a, b) => (b.score.score < a.score.score ? b : a));
  const { made, script, split, compiled, backend, proof, counts, lacks, score } = best, scriptFile = path.join(out, 'script.json');
  fs.copyFileSync(best.scriptFile, scriptFile);
  fs.writeFileSync(path.join(out, 'choice.json'), JSON.stringify(choice, null, 1) + '\n');
  fs.writeFileSync(path.join(out, 'import-report.json'), JSON.stringify({ counts: made.report.counts, lossesByCategory: made.report.lossesByCategory }, null, 1) + '\n');
  fs.writeFileSync(path.join(out, 'proof.png'), proof);
  fs.writeFileSync(path.join(out, 'missing-forms.txt'), lacks.text);
  fs.writeFileSync(path.join(out, 'missing-forms.json'), JSON.stringify(lacks.data));
  say(`round ${best.round} stands closest (${tried.map(t => t.score.score).join(', ')})`);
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
    script: { file: 'script.json', sha256: shaFile(scriptFile), passages: script.passages.length, palette: script.palette, washes: source.washes.length, leftOut: made.leftOut, strokes: compiled, split, import: { counts: made.report.counts, losses: Object.fromEntries(Object.entries(made.report.lossesByCategory).map(([k, v]) => [k, v.passages])) } },
    choice,
    rounds: { settings: DELIVERY, chosen: best.round, of: tried.map(t => ({ round: t.round, score: t.score, strokes: t.compiled, painted: t.counts.paint, paintScaled: t.factors })) },
    proof: { file: 'proof.png', sha256: sha(proof), drawingOrder: best.drawingOrder, cells: spec.sheet.cells, painted: counts, backend: backend.backend, score, missing: { marks: { judged: lacks.data.marks.judged, present: lacks.data.marks.present, weak: lacks.data.marks.weak, missing: lacks.data.marks.missing, weightedJudged: lacks.data.marks.weightedJudged, weightedWeak: lacks.data.marks.weightedWeak, weightedMissing: lacks.data.marks.weightedMissing }, regions: lacks.data.regions.length, reserves: lacks.data.reserves.length } },
    catalogue: { from: cat.dir, built: cat.built },
    steps, seconds: Math.round((Date.now() - t0) / 1000),
  };
  fs.writeFileSync(path.join(out, 'seed.json'), JSON.stringify(record, null, 1) + '\n');
  say(`done: ${out}; ${compiled} strokes compiled, ${counts.paint} painted; score ${score.score} (L4B Auto's own painting ${autoScore?.score ?? 'not found'})`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(e => { console.error(`l4b-seed: ${e.message}`); process.exit(1); });
