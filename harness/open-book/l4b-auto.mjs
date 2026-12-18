#!/usr/bin/env node
// L4B Auto: an open-book planner with no author model. It reads the original once (the catalogue), feeds Auto's wash
// planner registered flats cut from the original in place of the studies, and adds one pass of marks placed on the
// original's ridges, edges and spots. Colour comes open-loop from the painter's pigment model. Nothing is rendered,
// compared and refitted.
//
//   node harness/open-book/l4b-auto.mjs --subject ID --out DIR [--cells full|half] [--marks 1|0] [--auto N]
//        [--catalogue DIR] [--frames N]
//
// --auto N       the control Auto's planned strokes on this sheet (the budget is 2 x N). Without it the planner's own
//                wash plan from the flats stands in and the receipt says so.
// --catalogue    a folder holding catalogue.json and flat_1..3.png, already built. Without it build.py runs.
// --marks 0      the ablation: source-fed washes alone.
// Every simulator call takes the shared GPU lane itself when L4B_GPU_LOCK names the lock file.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadRegistry, resolveSubject, checkInputs } from '../subjects.mjs';
import { prepareDrawing } from '../prepare-drawing.mjs';
import { buildCommand, shellLine } from '../command.mjs';
import { segEnvFor, segPythonFor } from '../run.mjs';
import { scanOptions } from '../../src/planner/config/option-ledger.mjs';
import { codeState } from '../../src/planner/config/code-state.mjs';
import sharp from 'sharp';
import { marksEdit, MARK_SETTINGS, RESERVE_SETTINGS } from './l4b-auto-marks.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const sha = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const args = Object.fromEntries(process.argv.slice(2).reduce((a, t, i, all) => (t.startsWith('--') ? [...a, [t.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : '1']] : a), []));
if (!args.subject || !args.out) { console.error('usage: l4b-auto.mjs --subject ID --out DIR [--cells full|half] [--marks 1|0] [--auto N] [--catalogue DIR]'); process.exit(2); }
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
let flats = [1, 2, 3].map(i => path.join(catDir, `flat_${i}.png`));
for (const f of flats) if (!fs.existsSync(f)) throw Error(`missing ${f}`);
const catalogueFile = path.join(catDir, 'catalogue.json');
const catalogue = fs.existsSync(catalogueFile) ? JSON.parse(fs.readFileSync(catalogueFile, 'utf8')) : null;
if (withMarks && !catalogue) throw Error(`missing ${catalogueFile}`);
// Reserves: the original's paper lights are left white in every flat, so the wash planner keeps them as bare paper.
let reserved = null;
if (withMarks && (args.reserves ?? '1') !== '0') {
  const keepMm2 = RESERVE_SETTINGS.leastMm2, polys = (catalogue.reserves ?? []).filter(r => (r.kind ?? 'paper') === 'paper' && (r.area_mm2 ?? 0) >= keepMm2 && r.polygon?.length >= 3);
  if (polys.length) {
    const dir = path.join(out, 'flats'); fs.mkdirSync(dir, { recursive: true });
    flats = await Promise.all(flats.map(async (f, i) => {
      const meta = await sharp(f).metadata(), k = meta.width / spec.sheet.widthMm, d = P => 'M' + P.map(([x, y]) => `${(x * k).toFixed(1)},${(y * k).toFixed(1)}`).join('L') + 'Z';
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${meta.width}" height="${meta.height}"><path fill="#fff" fill-rule="evenodd" d="${polys.map(r => [r.polygon, ...(r.holes ?? [])].map(d).join('')).join('')}"/></svg>`;
      const to = path.join(dir, `flat_${i + 1}.png`);
      await sharp(f).composite([{ input: Buffer.from(svg) }]).png().toFile(to);
      return to;
    }));
    reserved = { polygons: polys.length, areaMm2: Math.round(polys.reduce((a, r) => a + r.area_mm2, 0)), leastMm2: keepMm2 };
  }
}

// 2. Auto's wash planner, fed the flats in place of the studies.
const roles = ['block-in (the broad shapes)', 'middle study (later washes)', 'fine study (details and accents)'];
spec = { ...spec, studies: flats.map((abs, i) => ({ path: abs, abs, sha256: sha(abs), role: roles[i], floorMm2: null, read: {} })) };
if (half) spec = { ...spec, sheet: { ...spec.sheet, cells: Math.round(spec.sheet.cells / 2) } };
spec.otherSets = [...(spec.otherSets ?? []), ['video', args.video ?? '0'], ...(args.frames ? [['frames', args.frames]] : [])];
const known = new Set(scanOptions(ROOT).keys());
const lock = process.env.L4B_GPU_LOCK;
if (args.dry) { console.log(shellLine(buildCommand(spec, { mode: 'paint', out: path.join(out, 'plate'), known, dirty: code.dirty, segEnv: env }))); process.exit(0); }
function run(command, log) {
  const line = shellLine(command);
  fs.writeFileSync(log.replace(/\.log$/, '.command.txt'), line + '\n');
  const started = Date.now();
  const fd = fs.openSync(log, 'w');
  const r = lock ? spawnSync('lockf', ['-k', lock, command.cmd, ...command.args], { cwd: ROOT, env: { ...process.env, ...command.env }, stdio: ['ignore', fd, fd] })
    : spawnSync(command.cmd, command.args, { cwd: ROOT, env: { ...process.env, ...command.env }, stdio: ['ignore', fd, fd] });
  fs.closeSync(fd);
  return { exit: r.status, seconds: Math.round((Date.now() - started) / 1000), line };
}
const read = (dir, f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
const strokesOf = dir => read(dir, 'value-plan.json').passes.reduce((n, p) => n + (p.strokes?.length ?? 0), 0);

const record = { format: 'l4b-auto receipt 1', subject: spec.id, build: { commit: code.commit, dirty: code.dirty, diffSha256: code.diffSha256 ?? null }, mode: withMarks ? 'washes, reserves and marks' : 'source-fed washes only',
  author: 'none (code planner, open book)', sheet: { widthMm: spec.sheet.widthMm, cells: spec.sheet.cells, proof: half },
  inputs: { source: spec.source.abs, sourceSha256: sha(spec.source.abs), flats: flats.map(f => ({ file: f, sha256: sha(f) })), catalogue: catalogue ? { file: catalogueFile, sha256: sha(catalogueFile), regions: catalogue.regions?.length ?? 0, reserves: catalogue.reserves?.length ?? 0, marks: catalogue.marks?.length ?? 0 } : null,
    drawing: spec.drawing.files.map(f => ({ file: f.abs, sha256: f.sha256 ?? null })) },
  settings: withMarks ? { marks: MARK_SETTINGS, reserves: RESERVE_SETTINGS } : null, reserves: reserved, steps: [] };
const keep = () => fs.writeFileSync(path.join(out, 'receipt.json'), JSON.stringify(record, null, 1) + '\n');

let edit = null, editFile = null, washStrokes = null, written = null;
if (withMarks) {
  say('planning the washes');
  const planDir = path.join(out, 'plan');
  const c = buildCommand(spec, { mode: 'plan', out: planDir, known, dirty: code.dirty, segEnv: env });
  const r = run(c, path.join(out, 'plan.log'));
  record.steps.push({ step: 'wash plan', ...r });
  if (r.exit !== 0) { keep(); throw Error(`wash plan failed (exit ${r.exit}); see ${out}/plan.log`); }
  washStrokes = strokesOf(planDir);
  const autoStrokes = args.auto ? Number(args.auto) : washStrokes;
  const budget = { controlAutoPlanned: autoStrokes, from: args.auto ? '--auto' : 'the wash plan made from the flats (no control count given)', maxPaintStrokes: 2 * autoStrokes };
  const listing = read(planDir, 'plan-to-edit.json');
  written = marksEdit({ catalogue, listing, washStrokes, budget, sheet: { widthMm: spec.sheet.widthMm, heightMm: listing.sheet.heightMm, cellMm: spec.sheet.widthMm / spec.sheet.cells } });
  edit = written.edit; editFile = path.join(out, 'edit.json');
  fs.writeFileSync(editFile, JSON.stringify(edit));
  record.budget = budget; record.planned = written.counts;
  record.script = { file: editFile, rawBytes: fs.statSync(editFile).size, gzipBytes: zlib.gzipSync(fs.readFileSync(editFile)).length };
  say(`marks: ${JSON.stringify(written.counts)}`);
  keep();
}
say('painting');
const plate = path.join(out, 'plate');
const c = buildCommand(spec, { mode: 'paint', out: plate, known, dirty: code.dirty, segEnv: env, edit: editFile ? { file: editFile } : null });
const r = run(c, path.join(out, 'paint.log'));
record.steps.push({ step: 'paint', ...r });
record.seconds = Math.round((Date.now() - t0) / 1000);
if (r.exit !== 0) { keep(); throw Error(`painting failed (exit ${r.exit}); see ${out}/paint.log`); }
const compiled = strokesOf(plate), stats = read(plate, 'stroke-stats.json').counts;
const lines = ['drawing-laid.json', 'drawing-laid-closing.json'].filter(f => fs.existsSync(path.join(plate, f))).reduce((s, f) => s + read(plate, f).laid, 0);
record.painted = { compiledStrokes: compiled, paint: stats.paint, water: stats.water, pen: stats.pen, drawingLines: lines };
if (!record.budget) record.budget = { controlAutoPlanned: args.auto ? Number(args.auto) : null, maxPaintStrokes: args.auto ? 2 * Number(args.auto) : null };
record.withinBudget = record.budget.maxPaintStrokes == null ? null : Math.max(compiled, stats.paint) <= record.budget.maxPaintStrokes;
record.painting = path.join(plate, 'painting.png');
keep();
say(`done: ${record.painting}; paint strokes ${stats.paint}, compiled ${compiled}, budget ${record.budget.maxPaintStrokes}`);
