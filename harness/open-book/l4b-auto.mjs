#!/usr/bin/env node
// L4B Auto: an open-book planner with no author model. It reads the original through the catalogue (regions with
// their border softness, paper reserves, marks) and paints in fixed rounds, each proof compared with the original.
//
// The first layer is the code planner's washes on Auto's prepared studies. With --base none every wash is written from the
// catalogue's regions instead (level 1 first washes, level 2 glazes, level 3 small darker shapes; soft regions into water,
// hard ones on dry) and none of the planner's is kept. Each round then moves the aims toward the
// original and glazes regions still too light (never far under the original on its light places, one glaze to a
// place over the planner's washes). Marks are written on the original's ridges, edges and spots. The final is the
// round whose proof stands closest to the original at a coarse and a middle scale.
//
//   node harness/open-book/l4b-auto.mjs --subject ID --out DIR --control DIR [--rounds N] [--proofs half|full]
//        [--base auto|none] [--cells half] [--catalogue DIR] [--resume 1] [--washes auto] [--marks 0] [--studies source]
//
// --control DIR  the control Auto's run folder: its receipt.json gives the planned strokes (the budget is twice
//                that) and its studies. --auto N gives the count directly.
// --rounds N     proofs painted and compared (3). --proofs half paints them at half size (quick trials).
// --base         the first layer (auto, the default: the planner's washes; none: catalogue regions).
// --cells half   everything at half size. --catalogue DIR: a catalogue already built. --resume 1: keep what exists.
// --washes auto  the v1 procedure (planner's washes, marks, one correction of the planner's own aims).
// --marks 0, --studies source: v1 ablations.
// Use the session's shared GPU lock. L4B_GPU_LOCK still selects a separate lane when set.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadRegistry, resolveSubject, checkInputs } from '../subjects.mjs';
import { prepareDrawing } from '../prepare-drawing.mjs';
import { paintedUnlessGpuFails } from '../run-status.mjs';
import { buildCommand, shellLine } from '../command.mjs';
import { lockedCommand, segEnvFor, segPythonFor } from '../run.mjs';
import { scanOptions } from '../../src/planner/config/option-ledger.mjs';
import { codeState } from '../../src/planner/config/code-state.mjs';
import sharp from 'sharp';
import { checkPlanEdit } from '../../src/planner/script/plan-edit.mjs';
import { marksEdit, drawingMarks, asMeasured, MARK_SETTINGS, RESERVE_SETTINGS } from './l4b-auto-marks.mjs';
import { correctionsFrom, originalReader, CORRECT_SETTINGS } from './l4b-auto-correct.mjs';
import { washPassages, washCorrections, softBorderShare, proofScore, WASH_SETTINGS } from './l4b-auto-washes.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const sha = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const args = Object.fromEntries(process.argv.slice(2).reduce((a, t, i, all) => (t.startsWith('--') ? [...a, [t.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : '1']] : a), []));
if (!args.subject || !args.out) { console.error('usage: l4b-auto.mjs --subject ID --out DIR [--control DIR | --auto N] [--marks 1|0] [--rounds N] [--resume 1]'); process.exit(2); }
if (args.control && !args.auto) { const c = JSON.parse(fs.readFileSync(path.join(path.resolve(args.control), 'receipt.json'), 'utf8')); args.auto = String(c.plannedStrokes ?? c.planned?.strokes ?? c.strokes?.planned ?? ''); if (!(Number(args.auto) > 0)) throw Error('--control: no planned stroke count in its receipt.json; give --auto N'); }
const rounds = args.rounds != null ? Number(args.rounds) : CORRECT_SETTINGS.rounds;
const out = path.resolve(args.out), withMarks = (args.marks ?? '1') !== '0', half = args.cells === 'half';
if (fs.existsSync(path.join(out, 'plate'))) { console.error(`${out}/plate exists: runs never overwrite a folder`); process.exit(2); }
fs.mkdirSync(out, { recursive: true });
const t0 = Date.now(), say = s => console.log(`[l4b-auto ${((Date.now() - t0) / 1000).toFixed(0)}s] ${s}`);

const registry = loadRegistry();
let spec = prepareDrawing(checkInputs(resolveSubject(registry, args.subject, { sets: [] })));
const python = segPythonFor(ROOT), code = codeState(ROOT);
const env = { ...segEnvFor(ROOT), PAINTER_SEG_PYTHON: python, W2_CACHE_DIR: process.env.W2_CACHE_DIR || path.join(ROOT, 'work', 'cache') };

// 1. The catalogue: regions, reserves and marks of the original, and three registered flats.
let catDir = args.catalogue ? path.resolve(args.catalogue) : path.join(out, 'catalogue');
if (!args.catalogue) {
  say('reading the original (catalogue)');
  execFileSync(python, [path.join(ROOT, 'harness/open-book/catalogue/build.py'), '--subject', spec.id, '--out', catDir], { cwd: ROOT, stdio: 'inherit' });
}
// The studies the wash planner reads. Default (auto): the prepared studies Auto itself is fed, the control's own when
// --control names its run, so the washes start where the control's do. The original then corrects them: its pale
// passages a study left white are tinted below, and the proof round moves each wash toward the original.
// --studies source: the catalogue's broad flat regions with the original smoothed at two finer scales (the ablation
// "source-fed washes"). --studies flat: the catalogue's three flats.
const studyMode = args.studies ?? 'auto', softStudies = studyMode === 'source' || studyMode === 'soft';
if (!['auto', 'source', 'soft', 'flat'].includes(studyMode)) throw Error('--studies is auto, source or flat');
const controlStudies = args.control ? (JSON.parse(fs.readFileSync(path.join(path.resolve(args.control), 'receipt.json'), 'utf8')).studies ?? []).map(x => x.path) : [];
let flats = studyMode === 'auto' ? (controlStudies.length === 3 ? controlStudies : spec.studies.map(x => x.abs))
  : [1, 2, 3].map(i => path.join(softStudies && i > 1 ? path.join(out, 'studies') : catDir, `flat_${i}.png`));
if (softStudies) execFileSync(python, [path.join(ROOT, 'harness/open-book/l4b_auto_studies.py'), '--original', spec.source.abs, '--width-mm', String(spec.sheet.widthMm), '--out', path.join(out, 'studies')], { cwd: ROOT, stdio: 'inherit' });
for (const f of flats) if (!fs.existsSync(f)) throw Error(`missing ${f}`);
const catalogueFile = path.join(catDir, 'catalogue.json');
const catalogue = fs.existsSync(catalogueFile) ? JSON.parse(fs.readFileSync(catalogueFile, 'utf8')) : null;
if (withMarks && !catalogue) throw Error(`missing ${catalogueFile}`);
// Reserves: the original's paper lights are left white in every flat, so the wash planner keeps them as bare paper.
let reserved = null;
if (withMarks && (args.reserves ?? '1') !== '0') {
  // a "paper" shape as light as the sheet stays bare paper (white in every flat); one a little under it is a pale
  // wash in the original and takes its own colour
  const paperL = catalogue.paper?.lab?.[0] ?? 100, all = (catalogue.reserves ?? []).filter(r => (r.kind ?? 'paper') === 'paper' && (r.area_mm2 ?? 0) >= RESERVE_SETTINGS.leastMm2 && r.polygon?.length >= 3);
  const bare = r => (r.mean_lab?.[0] ?? 100) >= paperL - RESERVE_SETTINGS.paperWithinL, polys = all;
  if (polys.length) {
    const dir = path.join(out, 'flats'); fs.mkdirSync(dir, { recursive: true });
    flats = await Promise.all(flats.map(async (f, i) => {
      const meta = await sharp(f).metadata(), k = meta.width / spec.sheet.widthMm, d = P => 'M' + P.map(([x, y]) => `${(x * k).toFixed(1)},${(y * k).toFixed(1)}`).join('L') + 'Z';
      const svgOf = (rs, fill) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${meta.width}" height="${meta.height}">${rs.map(r => `<path fill="${fill(r)}" fill-rule="evenodd" d="${[r.polygon, ...(r.holes ?? [])].map(d).join('')}"/>`).join('')}</svg>`);
      const to = path.join(dir, `flat_${i + 1}.png`);
      // bare paper of the original is white in the study. A pale passage of the original that the study left white
      // stays white in the first layer (tinted in the study, the planner laid it as a brown patch on sky and water);
      // where a proof then shows it too light, a glaze of the original's own colour answers it
      await sharp(f).removeAlpha().composite([{ input: svgOf(polys.filter(bare), () => '#fff') }]).png().toFile(to);
      return to;
    }));
    reserved = { barePaper: polys.filter(bare).length, barePaperMm2: Math.round(polys.filter(bare).reduce((a, r) => a + r.area_mm2, 0)), tintedPale: 0 };
  }
}

// 2. Auto's wash planner, fed the flats in place of the studies.
const roles = ['block-in (the broad shapes)', 'middle study (later washes)', 'fine study (details and accents)'];
spec = { ...spec, studies: flats.map((abs, i) => ({ path: abs, abs, sha256: sha(abs), role: roles[i], floorMm2: null, read: {} })) };
if (half) spec = { ...spec, sheet: { ...spec.sheet, cells: Math.round(spec.sheet.cells / 2) } };
spec.otherSets = [...(spec.otherSets ?? []), ['video', args.video ?? '0'], ...(args.frames ? [['frames', args.frames]] : [])];
const known = new Set(scanOptions(ROOT).keys());
const lock = process.env.L4B_GPU_LOCK || process.env.UNPAINT_GPU_LOCK;
if (args.dry) { console.log(shellLine(buildCommand(spec, { mode: 'paint', out: path.join(out, 'plate'), known, dirty: code.dirty, segEnv: env }))); process.exit(0); }
function run(command, log) {
  const line = shellLine(command);
  fs.writeFileSync(log.replace(/\.log$/, '.command.txt'), line + '\n');
  const started = Date.now();
  const fd = fs.openSync(log, 'w');
  const [cmd, args] = lockedCommand(command, { UNPAINT_GPU_LOCK: lock });
  const r = spawnSync(cmd, args, { cwd: ROOT, env: { ...process.env, ...command.env }, stdio: ['ignore', fd, fd] });
  fs.closeSync(fd);
  return { exit: r.status, seconds: Math.round((Date.now() - started) / 1000), line };
}
const read = (dir, f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
const strokesOf = dir => read(dir, 'value-plan.json').passes.reduce((n, p) => n + (p.strokes?.length ?? 0), 0);

const record = { format: 'l4b-auto receipt 1', subject: spec.id, build: { commit: code.commit, dirty: code.dirty, diffSha256: code.diffSha256 ?? null }, mode: withMarks ? 'washes, reserves and marks' : 'washes only', studies: studyMode,
  author: 'none (code planner, open book)', sheet: { widthMm: spec.sheet.widthMm, cells: spec.sheet.cells, proof: half },
  inputs: { source: spec.source.abs, sourceSha256: sha(spec.source.abs), flats: flats.map(f => ({ file: f, sha256: sha(f) })), catalogue: catalogue ? { file: catalogueFile, sha256: sha(catalogueFile), regions: catalogue.regions?.length ?? 0, reserves: catalogue.reserves?.length ?? 0, marks: catalogue.marks?.length ?? 0 } : null,
    drawing: spec.drawing.files.map(f => ({ file: f.abs, sha256: f.sha256 ?? null })) },
  settings: withMarks ? { marks: MARK_SETTINGS, reserves: RESERVE_SETTINGS, correction: { ...CORRECT_SETTINGS, rounds } } : null, reserves: reserved, steps: [] };
const keep = () => fs.writeFileSync(path.join(out, 'receipt.json'), JSON.stringify(record, null, 1) + '\n');

let editFile = null, washStrokes = null;
const plate = path.join(out, 'plate');
const paint = (dir, edit, log, step, of = spec) => {
  const c = buildCommand(of, { mode: 'paint', out: dir, known, dirty: code.dirty, segEnv: env, edit: edit ? { file: edit } : null });
  const file = path.join(out, log), r = paintedUnlessGpuFails(() => {
    const done = run(c, file);
    record.steps.push({ step, ...done }); keep();
    return { exit: done.exit, log: done.exit === 0 ? '' : fs.readFileSync(file, 'utf8') };
  }, { again: (fault, t) => {
    say(`${step}: the machine's GPU ${fault} (try ${t} of 3); painted again in a minute`);
    fs.rmSync(dir, { recursive: true, force: true }); // the painter paints only into an empty folder
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000);
  } });
  if (r.exit !== 0) throw Error(`${step} failed (exit ${r.exit}); see ${out}/${log}`);
};
const washMode = args.washes ?? 'catalogue';
if (!['catalogue', 'auto'].includes(washMode)) throw Error('--washes is catalogue or auto');
if (withMarks && washMode === 'catalogue') {
  // Every wash written from the catalogue's regions; the code planner's own washes are all left out. Proofs are
  // painted at half size, each compared with the original, and the aims carried into the full-size final.
  const autoStrokes = Number(args.auto); if (!(autoStrokes > 0)) throw Error('--washes catalogue needs --control DIR or --auto N for the stroke budget');
  const budget = { controlAutoPlanned: autoStrokes, from: '--auto', maxPaintStrokes: 2 * autoStrokes }; record.budget = budget; record.washes = 'catalogue regions'; record.settings.washes = WASH_SETTINGS;
  const sizes = { half: half ? spec : { ...spec, sheet: { ...spec.sheet, cells: Math.round(spec.sheet.cells / 2) } }, full: spec }, resume = args.resume === '1';   // (--cells half: spec is the half sheet already)
  // the first layer: on a sheet whose broad borders are mostly soft, every wash is written from the catalogue; on a
  // sheet of hard shapes the code planner's washes stay as the first layer and the catalogue's regions glaze them
  const softShare = softBorderShare(catalogue), base = args.base ?? (softShare >= WASH_SETTINGS.softSheet ? 'none' : 'auto');
  record.base = { softBorderShare: +softShare.toFixed(3), firstLayer: base === 'none' ? 'catalogue regions' : "the code planner's washes" };
  say(`soft borders ${(100 * softShare).toFixed(0)}%: first layer ${record.base.firstLayer}`);
  const planOf = size => {
    const dir = path.join(out, `plan-${size}`);
    if (!(resume && fs.existsSync(path.join(dir, 'plan-to-edit.json')))) {
      say(`planning (${size} size)`);
      const r = run(buildCommand(sizes[size], { mode: 'plan', out: dir, known, dirty: code.dirty, segEnv: env }), path.join(out, `plan-${size}.log`));
      record.steps.push({ step: `plan ${size}`, ...r }); if (r.exit !== 0) { keep(); throw Error(`plan failed (exit ${r.exit}); see ${out}/plan-${size}.log`); }
    }
    const listing = read(dir, 'plan-to-edit.json');
    // the original read at every mark, along every wash outline of this plan and over every region
    const measuredFile = path.join(out, `measured-${size}.json`);
    if (!(resume && fs.existsSync(measuredFile))) execFileSync(python, [path.join(ROOT, 'harness/open-book/l4b_auto_measure.py'), '--original', spec.source.abs, '--width-mm', String(spec.sheet.widthMm), '--catalogue', catalogueFile, '--plan', path.join(dir, 'value-plan.json'), '--out', measuredFile], { cwd: ROOT, stdio: 'inherit' });
    const got = JSON.parse(fs.readFileSync(measuredFile, 'utf8')), passes = read(dir, 'value-plan.json').passes;
    // a wash of the planner laid hard-edged where the original has no crisp border along most of its outline is laid into water
    const softLays = listing.washes.filter(v => v.lay === 'wet on dry' && v.about?.laidIn === 'lanes' && v.about?.kind !== 'strokes' && (got.washes[v.wash] ?? 0) >= WASH_SETTINGS.softLay && !passes[v.wash - 1]?.moistureDecision?.locked).map(v => v.wash);
    return { dir, listing, measured: new Map(Object.entries(got.marks)), nearPaper: got.regions, softLays, sheet: { widthMm: spec.sheet.widthMm, heightMm: listing.sheet.heightMm, cellMm: spec.sheet.widthMm / sizes[size].sheet.cells } };
  };
  let aims = null, markCorr = null, washCount = null, perWash = WASH_SETTINGS.strokesPerWash, autoAims = new Map(), without = new Map(), off = new Set();
  // the pale first wash: on a sheet written from the catalogue, its pale first-level regions joined into one outline
  let pale = [];
  if (base === 'none') {
    const file = path.join(out, 'pale.json'), W = WASH_SETTINGS;
    execFileSync(python, [path.join(ROOT, 'harness/open-book/l4b_auto_pale.py'), '--catalogue', catalogueFile, '--out', file, '--pale-l', String(W.paleL), '--grow-mm', String(W.overlapMm), '--lighter-l', String(W.paleLighterL), '--under-paper-l', String(W.paleUnderPaperL), '--hole-least-mm2', String(W.holeLeastMm2)], { cwd: ROOT, stdio: 'inherit' });
    pale = JSON.parse(fs.readFileSync(file, 'utf8')).washes; record.paleWashes = pale.map(w => ({ id: w.id, lab: w.lab, areaMm2: w.area_mm2, members: w.members.length, holes: w.holes.length }));
  }
  const compose = (plan, name) => {
    const under = base === 'auto' ? strokesOf(plan.dir) : 0;
    const wp = washPassages(catalogue, { aims, base, pale, nearPaper: plan.nearPaper, most: Math.max(0, Math.floor((WASH_SETTINGS.washShare * budget.maxPaintStrokes - under) / perWash)) }), est = under + Math.ceil(wp.entries.length * perWash * 1.05);
    const made = marksEdit({ catalogue, listing: { ...plan.listing, washes: [] }, washStrokes: est, budget, sheet: plan.sheet, corrections: markCorr, colourAt: plan.colourAt, measured: plan.measured, believedAt: base === 'auto' ? plan.believedAt : null });
    const edit = { format: 'plan-edit 1', of: plan.listing.of, nearestWithin: 100, darkestReachable: true, patch: [...(base === 'none' ? [{ drop: plan.listing.washes.map(v => v.wash) }] : [...new Set([...plan.softLays, ...autoAims.keys()])].map(n => ({ wash: n, ...(plan.softLays.includes(n) ? { lay: 'wet on wet' } : {}), ...(autoAims.has(n) ? { colour: autoAims.get(n) } : {}) }))), ...wp.entries, ...made.edit.patch.filter(op => op.own)] };
    checkPlanEdit(edit, plan.listing);
    const file = path.join(out, name); fs.writeFileSync(file, JSON.stringify(edit));
    return { file, laid: wp.laid, counts: { ...made.counts, plannerWashesLaidSoft: base === 'none' ? 0 : plan.softLays.length, plannerWashesLightened: autoAims.size, washPassages: wp.entries.length, washStrokesGuessed: est, washesWet: wp.entries.filter(e => e.own.lay === 'wet on wet').length, darkShapes: wp.entries.filter(e => / a dark shape$/.test(e.own.what)).length, paleWashes: pale.length, byLevel: [1, 2, 3].map(l => wp.entries.filter(e => e.own.stage === l).length) }, script: { file, rawBytes: fs.statSync(file).size, gzipBytes: zlib.gzipSync(fs.readFileSync(file)).length } };
  };
  record.rounds = [];
  const rounds = args.rounds != null ? Number(args.rounds) : 3;   // the same for every subject
  // Proofs are painted at the final's own size by default: a half-size proof did not predict the full-size sheet
  // (glazes laid into water run differently on finer cells). --proofs half is for quick trials.
  const finalSize = half ? 'half' : 'full', proofSize = half ? 'half' : (args.proofs ?? 'full');
  if (!['half', 'full'].includes(proofSize)) throw Error('--proofs is half or full');
  record.proofSize = proofSize;
  const tried = [];
  if (rounds > 0) {
    const plan = planOf(proofSize); plan.colourAt = await originalReader(path.join(plan.dir, 'source.jpg'), spec.sheet.widthMm); plan.believedAt = await originalReader(path.join(plan.dir, 'planned-wash.png'), spec.sheet.widthMm);
    for (let round = 1; round <= rounds; round++) {
      const state = { aims, markCorr, washCount, perWash, pale, autoAims: new Map(autoAims) };
      const made = compose(plan, `edit-proof-${round}.json`), dir = path.join(out, `proof-${round}`);
      say(`round ${round}: ${JSON.stringify(made.counts)}`);
      if (args.planonly === '1') { keep(); process.exit(0); }
      if (!(resume && fs.existsSync(path.join(dir, 'painting.png')))) paint(dir, made.file, `proof-${round}.log`, `proof ${round}`, sizes[proofSize]);
      const scored = await proofScore({ plate: dir, sheet: plan.sheet });
      tried.push({ round, state, dir, made, score: scored.score });
      washCount = strokesOf(dir) - made.counts.markStrokesWritten - (base === 'auto' ? strokesOf(plan.dir) : 0); if (made.counts.washPassages > 20) perWash = Math.max(perWash, washCount / made.counts.washPassages);
      const wc = await washCorrections({ plate: dir, catalogue, laid: made.laid, sheet: plan.sheet, base, pale, nearPaper: plan.nearPaper, without, off });
      const missingFile = path.join(out, `missing-${round}.json`);
      const found = spawnSync(python, [path.join(ROOT, 'harness/open-book/l4b_auto_residual.py'), '--proof', path.join(dir, 'painting.png'), '--original', path.join(plan.dir, 'source.jpg'), '--width-mm', String(spec.sheet.widthMm), '--out', missingFile], { encoding: 'utf8' });
      if (found.status !== 0) throw Error(`missing-form search failed: ${found.stderr}`);
      // a form the proof lacks is written only where the original shows a crisp mark at that place, in its colour there
      const missingRead = path.join(out, `missing-${round}-measured.json`);
      execFileSync(python, [path.join(ROOT, 'harness/open-book/l4b_auto_measure.py'), '--original', spec.source.abs, '--width-mm', String(spec.sheet.widthMm), '--marks', missingFile, '--out', missingRead], { cwd: ROOT, stdio: 'ignore' });
      const readAt = JSON.parse(fs.readFileSync(missingRead, 'utf8')).marks, lacking = JSON.parse(fs.readFileSync(missingFile, 'utf8')).marks.map(m => { const g = asMeasured(m, readAt[m.id]); return g && { ...g, surround_rgb: m.surround_rgb }; }).filter(Boolean);
      const mc = await correctionsFrom({ plate: dir, planDir: plan.dir, catalogue, listing: base === 'auto' ? plan.listing : null, washAims: autoAims, onlyLighter: true, leftOut: base === 'auto' ? new Set() : new Set(plan.listing.washes.map(v => v.wash)), marks: [...(catalogue.marks ?? []), ...drawingMarks(catalogue, plan.colourAt)], missing: lacking, markBefore: markCorr?.markAim ?? null, sheet: plan.sheet, paperL: catalogue.paper?.lab?.[0] ?? 90, belief: 'original' });
      for (const c of mc.washes) if (c.colour) autoAims.set(c.wash, c.colour);
      aims = wc.aims; pale = wc.pale; markCorr = { washes: [], markAim: mc.markAim, missing: mc.missing };
      record.rounds.push({ round, planned: made.counts, script: made.script, washStrokes: washCount, score: scored, washes: wc.record, marks: mc.record }); keep();
      say(`round ${round} read: score ${scored.score} ${JSON.stringify(scored.byScaleMm)} ${JSON.stringify(wc.record)}`);
    }
  }
  // the final is painted from the plan of the round whose proof stood closest to the original, so a later round
  // cannot make it worse; when the proofs are the final's size, that proof is the final
  const best = tried.length ? tried.reduce((a, b) => (b.score < a.score ? b : a)) : null;
  if (best) { record.chosenRound = { round: best.round, score: best.score, of: tried.map(t => ({ round: t.round, score: t.score })) }; say(`round ${best.round} stands closest (${tried.map(t => t.score).join(', ')})`); }
  if (best && proofSize === finalSize) {
    fs.cpSync(best.dir, plate, { recursive: true });
    editFile = best.made.file; record.planned = best.made.counts; record.script = best.made.script; record.finalIsProof = best.round; keep();
  } else {
    if (best) ({ aims, markCorr, washCount, perWash, pale, autoAims } = best.state);
    const plan = planOf(finalSize); plan.colourAt = await originalReader(path.join(plan.dir, 'source.jpg'), spec.sheet.widthMm); plan.believedAt = await originalReader(path.join(plan.dir, 'planned-wash.png'), spec.sheet.widthMm);
    const made = compose(plan, 'edit.json');
    editFile = made.file; record.planned = made.counts; record.script = made.script; keep();
    say(`final: ${JSON.stringify(made.counts)}`);
  }
} else if (withMarks) {
  say('planning the washes');
  const planDir = path.join(out, 'plan');
  // --resume 1 takes up a run that stopped: a wash plan and a proof already in the folder are not made again
  const resume = args.resume === '1';
  if (resume && fs.existsSync(path.join(planDir, 'plan-to-edit.json'))) record.steps.push({ step: 'wash plan', resumed: true });
  else {
    const c = buildCommand(spec, { mode: 'plan', out: planDir, known, dirty: code.dirty, segEnv: env });
    const r = run(c, path.join(out, 'plan.log'));
    record.steps.push({ step: 'wash plan', ...r });
    if (r.exit !== 0) { keep(); throw Error(`wash plan failed (exit ${r.exit}); see ${out}/plan.log`); }
  }
  washStrokes = strokesOf(planDir);
  const autoStrokes = args.auto ? Number(args.auto) : washStrokes;
  const budget = { controlAutoPlanned: autoStrokes, from: args.auto ? '--auto' : 'the wash plan made from the flats (no control count given)', maxPaintStrokes: 2 * autoStrokes };
  const listing = read(planDir, 'plan-to-edit.json'), sheet = { widthMm: spec.sheet.widthMm, heightMm: listing.sheet.heightMm, cellMm: spec.sheet.widthMm / spec.sheet.cells };
  const colourAt = await originalReader(path.join(planDir, 'source.jpg'), spec.sheet.widthMm), drawn = drawingMarks(catalogue, colourAt);
  const write = (name, corrections) => {
    const made = marksEdit({ catalogue, listing, washStrokes, budget, sheet, corrections, colourAt }), file = path.join(out, name);
    checkPlanEdit(made.edit, listing);   // faults stop here, before the GPU lane is taken
    fs.writeFileSync(file, JSON.stringify(made.edit));
    return { file, counts: made.counts, dropped: made.dropped, script: { file, rawBytes: fs.statSync(file).size, gzipBytes: zlib.gzipSync(fs.readFileSync(file)).length } };
  };
  let made = write('edit-proof.json', null);
  record.budget = budget;
  say(`marks: ${JSON.stringify(made.counts)}`);
  if (args.planonly === '1') { record.planned = made.counts; keep(); say('plan only: stopped before painting'); process.exit(0); }
  if (rounds > 0) {
    // the fixed correction round: paint a proof, measure it against the original, correct the plan once
    record.proof = { planned: made.counts, script: made.script };
    if (resume && fs.existsSync(path.join(out, 'proof', 'painting.png'))) record.steps.push({ step: 'proof', resumed: true });
    else { say('painting the proof'); paint(path.join(out, 'proof'), made.file, 'proof.log', 'proof'); }
    // forms the proof still lacks, found by comparing it with the original
    const missingFile = path.join(out, 'missing.json');
    const found = spawnSync(python, [path.join(ROOT, 'harness/open-book/l4b_auto_residual.py'), '--proof', path.join(out, 'proof', 'painting.png'), '--original', path.join(planDir, 'source.jpg'), '--width-mm', String(spec.sheet.widthMm), '--out', missingFile], { encoding: 'utf8' });
    if (found.status !== 0) throw Error(`missing-form search failed: ${found.stderr}`);
    const corrections = await correctionsFrom({ plate: path.join(out, 'proof'), planDir, catalogue, listing, leftOut: new Set(made.dropped), marks: [...(catalogue.marks ?? []), ...drawn], missing: JSON.parse(fs.readFileSync(missingFile, 'utf8')).marks, sheet, paperL: catalogue.paper?.lab?.[0] ?? 90 });
    corrections.record.missingForms = JSON.parse(found.stdout.trim().split('\n').at(-1));
    record.correction = { ...corrections.record, washes: corrections.washes };
    say(`correction: ${JSON.stringify(corrections.record)}`);
    made = write('edit.json', corrections);
  }
  editFile = made.file; record.planned = made.counts; record.script = made.script;
  keep();
}
if (record.finalIsProof) say(`the final is proof ${record.finalIsProof}`);
else { say('painting'); paint(plate, editFile, 'paint.log', 'paint'); }   // (--cells half: `spec` is already the half sheet)
record.seconds = Math.round((Date.now() - t0) / 1000);
const compiled = strokesOf(plate), stats = read(plate, 'stroke-stats.json').counts;
const lines = ['drawing-laid.json', 'drawing-laid-closing.json'].filter(f => fs.existsSync(path.join(plate, f))).reduce((s, f) => s + read(plate, f).laid, 0);
record.painted = { compiledStrokes: compiled, paint: stats.paint, water: stats.water, pen: stats.pen, drawingLines: lines };
if (!record.budget) record.budget = { controlAutoPlanned: args.auto ? Number(args.auto) : null, maxPaintStrokes: args.auto ? 2 * Number(args.auto) : null };
record.withinBudget = record.budget.maxPaintStrokes == null ? null : Math.max(compiled, stats.paint) <= record.budget.maxPaintStrokes;
record.painting = path.join(plate, 'painting.png');
keep();
say(`done: ${record.painting}; paint strokes ${stats.paint}, compiled ${compiled}, budget ${record.budget.maxPaintStrokes}`);
