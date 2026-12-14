#!/usr/bin/env node
// Planted-pattern copy test for Auto study washes at 1.0 mm (fine mark scale), 1.8 mm, and 3.4 mm.
// Plants sinusoidal patterns into registered studies (--channel all|study_3), compares clean vs planted sheets against
// the planted wave and 11 unplanted angles/phases (plus >=4 clean seeds on --gpu), reports a 49-wave rank p-value
// beside the existing check, and enforces the shipped rule: every copy within its null (|copied| <= nullMax) and none above +0.03.
//
//   node bench/guard/copy-test.mjs [--channel all|study_3] [--amp 8] [--subjects turner-esseillon-qs,...]
//   node bench/guard/copy-test.mjs --gpu [--seeds 2] [--gpu-slot /path/to/gpu-slot]
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import sharp from 'sharp';
import { planStudyWashes } from '../../src/planner/coarse/study-washes.mjs';
import { loadStructuralVectors } from '../../src/planner/drawing/structural-guide.mjs';
import { BOX, boxPigment } from '../../src/palette/box.mjs';
import { loadThingMasks } from '../../src/painter/study-intake.mjs';
import { loadRegistry, formsPath, resolveSubject, checkInputs } from '../../harness/subjects.mjs';
import { registeredStudies } from '../../prepare/registered-studies.mjs';
import { picturesAt } from '../../harness/run-sets.mjs';
import { buildCommand } from '../../harness/command.mjs';
import { scanOptions } from '../../src/planner/config/option-ledger.mjs';
import {
  MIN_STABLE_CORR,
  strictCopyVerdict,
  resolveCopyTestSeeds,
  plantPattern,
  rasterizePlan,
  corrWithPattern,
  stabilityCorr,
  nullSpread,
  copyRankPValue,
  medianOf,
} from './copy-stats.mjs';

const ROOT = process.cwd();
const DATA_DIR = process.env.UNPAINT_SUBJECTS ? path.dirname(path.resolve(process.env.UNPAINT_SUBJECTS)) : path.join(ROOT, 'data');
const argv = process.argv.slice(2);
const hasFlag = k => argv.includes(`--${k}`);
const opt = (k, d) => { const i = argv.indexOf(`--${k}`); return i >= 0 && i + 1 < argv.length ? argv[i + 1] : d; };

const GPU_MODE = hasFlag('gpu');
const CHANNEL = opt('channel', 'all'); // 'all' (every study) or 'study_3' (finest study only)
const SEEDS = resolveCopyTestSeeds(opt('seeds', '4'));
const AMP = Number(opt('amp', '8'));
const GPU_SLOT = opt('gpu-slot', process.env.GPU_SLOT ?? '');
const SUBJECTS = opt('subjects', '')
  ? opt('subjects', '').split(',').filter(Boolean)
  : picturesAt('core', 'Auto').map(p => p.id);
const LAMBDAS = [1.0, 1.8, 3.4];
const ANGLE = 0.52;
const COPY_CEILING = 0.03;

const pigments = ['hansa', 'ultramarine', 'cadred', 'umber', 'sienna', 'viridian'].map(k => boxPigment(BOX.find(p => p.key === k) ?? BOX[0]));
const KIT = [38, 25.4, 17, 13, 10, 7, 5];

async function lumFromPng(file) {
  const { data, info } = await sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const out = new Float32Array(info.width * info.height);
  for (let i = 0; i < out.length; i++) out[i] = data[3 * i] * 0.299 + data[3 * i + 1] * 0.587 + data[3 * i + 2] * 0.114;
  return { lum: out, w: info.width, h: info.height };
}

const reg = loadRegistry(), fDir = formsPath(reg), known = new Set(scanOptions(ROOT).keys());
const byId = new Map(reg.subjects.map(s => [s.id, s]));
let failed = 0;
const results = [];

for (const id of SUBJECTS) {
  const s = byId.get(id);
  if (!s) throw new Error(`copy-test: unknown subject ${id}`);
  const W = Math.min(800, s.sheet.cellsAcross.full), H = Math.round(W * s.sheet.heightMm / s.sheet.widthMm);
  const pOpt = s.options?.paper ?? [], pIdx = pOpt.indexOf('--paperrgb');
  const paperRGB = pIdx >= 0 ? pOpt[pIdx + 1].split(',').map(Number) : [252, 251, 248];
  const baseStudies = [];
  for (const st of registeredStudies(s)) {
    const { data } = await sharp(path.join(DATA_DIR, st.path)).resize(W, H, { fit: 'fill' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    baseStudies.push({ rgb: new Uint8ClampedArray(data), file: path.basename(st.path), minMm2: st.minArea });
  }
  const nfDir = path.join(DATA_DIR, 'named-forms', id);
  const thingMasks = fs.existsSync(path.join(nfDir, 'receipt.json'))
    ? await loadThingMasks(path.join(nfDir, 'receipt.json'), path.join(DATA_DIR, s.source.path), path.join(nfDir, 'labels.json')) : null;
  const drawn = (s.options?.line ?? []).includes('ink');
  const vecStem = s.inputs?.drawingVectors?.stem;
  const { structuralVectors, structuralSha: structuralVectorsSha } = vecStem ? loadStructuralVectors(vecStem, DATA_DIR) : { structuralVectors: null, structuralSha: null };

  if (!GPU_MODE) {
    const runPlan = studies => {
      const log = console.log; console.log = () => {};
      try { return planStudyWashes({ k: pigments.length, w: W, h: H, studies, paperRGB, pigments, sheetWidthMm: s.sheet.widthMm, washBrushMm: 5, washKitMm: KIT, drawn, thingMasks, structuralVectors, structuralVectorsSha }); }
      finally { console.log = log; }
    };
    const rw = Math.round(s.sheet.widthMm / 0.25), rh = Math.round(rw * H / W);
    const cleanPlan = runPlan(baseStudies);
    if (structuralVectors && (!cleanPlan.summary.structuralGuide?.sha || !(cleanPlan.summary.structuralGuide?.strokes > 0))) {
      throw new Error(`plan copy-test missing active structuralGuide on ${id}: ${JSON.stringify(cleanPlan.summary.structuralGuide)}`);
    }
    const cleanImg = rasterizePlan(cleanPlan, s.sheet.widthMm, rw, rh, paperRGB);
    for (const lam of LAMBDAS) {
      const plantedStudies = baseStudies.map((st, idx) => (
        CHANNEL === 'all' || idx === baseStudies.length - 1
          ? { ...st, rgb: plantPattern(st.rgb, W, H, s.sheet.widthMm, lam, ANGLE, AMP, 0) }
          : st
      ));
      const plantedImg = rasterizePlan(runPlan(plantedStudies), s.sheet.widthMm, rw, rh, paperRGB);
      const delta = Float32Array.from(plantedImg, (v, i) => v - cleanImg[i]);
      const copied = corrWithPattern(delta, rw, rh, s.sheet.widthMm, lam, ANGLE, 0);
      const nullMax = nullSpread(delta, rw, rh, s.sheet.widthMm, lam, ANGLE);
      const rankStat = copyRankPValue(delta, rw, rh, s.sheet.widthMm, lam, copied, ANGLE, 49);
      const stable = stabilityCorr(cleanImg, plantedImg);
      const { inNull, copyOk, stabOk, ok } = strictCopyVerdict({ copied, nullMax, stable, copyCeiling: COPY_CEILING, minStableCorr: MIN_STABLE_CORR });
      if (!ok) failed++;
      results.push({ id, mode: 'plan', channel: CHANNEL, amp: AMP, lam, copied: +copied.toFixed(4), nullMax: +nullMax.toFixed(4), rank: rankStat.rank, rankTotal: rankStat.total, pValue: rankStat.pValue, stable: +stable.toFixed(3), inNull, copyOk, stabOk, ok });
      console.log(`[plan:${CHANNEL}] ${id.padEnd(26)} | ±${AMP} RGB | λ=${lam.toFixed(1)}mm | copied=${(copied >= 0 ? '+' : '') + copied.toFixed(4)} | nullMax=${nullMax.toFixed(4)} | rank=${rankStat.rank}/${rankStat.total} p=${rankStat.pValue.toFixed(3)} | stable=${stable.toFixed(3)} | ${ok ? 'PASS' : !copyOk ? 'OVER-NULL' : 'UNSTABLE'}`);
    }
  } else {
    const spec = checkInputs(resolveSubject(reg, id, { formsDir: fDir }));
    const tmpRoot = path.join(ROOT, 'work/auto-multiscale/copytest-gpu', id);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    fs.mkdirSync(tmpRoot, { recursive: true });
    const paintGpu = (tag, studyPaths, seed) => {
      const outDir = path.join(tmpRoot, tag);
      const cmd = buildCommand(spec, { mode: 'paint', out: outDir, known, dirty: false });
      const argvPaint = [...cmd.argv];
      const drop = k => {
        for (let idx = argvPaint.indexOf('--' + k); idx >= 0; idx = argvPaint.indexOf('--' + k)) {
          argvPaint.splice(idx, idx + 1 < argvPaint.length && !argvPaint[idx + 1].startsWith('--') ? 2 : 1);
        }
      };
      const set = (k, v) => { const idx = argvPaint.indexOf('--' + k); if (idx >= 0) argvPaint[idx + 1] = String(v); else argvPaint.push('--' + k, String(v)); };
      // Strip visible-drawing-only flags before --drawing none (keep --drawingfile so structural vectors still guide washes).
      for (const k of ['outlinemedium', 'inkfill', 'inkrecipe', 'drawinglast', 'inkres', 'inkhue', 'inkprofile', 'inkfast', 'drawingorder', 'subjectmedium', 'drawingstages']) drop(k);
      set('drawing', 'none'); set('strict', 1); set('video', 0); set('marks', 0); set('frames', 0); set('runcache', 0); set('seed', seed);
      if (studyPaths) set('washplan', studyPaths.map((p, i) => `${p}:${spec.studies[i].floorMm2 ?? 25}`).join(','));
      const bin = GPU_SLOT ? GPU_SLOT : process.execPath;
      const args = GPU_SLOT ? [process.execPath, `--max-old-space-size=${cmd.heapMb}`, 'src/painter/paint-plate.mjs', ...argvPaint] : [`--max-old-space-size=${cmd.heapMb}`, 'src/painter/paint-plate.mjs', ...argvPaint];
      const res = spawnSync(bin, args, { cwd: ROOT, env: { ...process.env, GPU_PRIO: '4' }, stdio: 'inherit' });
      if (res.status !== 0) throw new Error(`GPU copy-test failed for ${id} ${tag}`);
      const backend = JSON.parse(fs.readFileSync(path.join(outDir, 'backend.json'), 'utf8'));
      if (backend.backend !== 'gpu' || backend.fallback !== false) throw new Error(`non-GPU copy-test run: ${JSON.stringify(backend)}`);
      const vp = JSON.parse(fs.readFileSync(path.join(outDir, 'value-plan.json'), 'utf8'));
      const sg = vp.summary?.structuralGuide;
      if (!sg?.sha || !(sg?.strokes > 0)) throw new Error(`GPU copy-test missing active structuralGuide on ${id} ${tag}: ${JSON.stringify(sg)}`);
      if (structuralVectorsSha && sg.sha !== structuralVectorsSha) throw new Error(`GPU copy-test structuralGuide SHA mismatch on ${id} ${tag}: got ${sg.sha}, expected base ${structuralVectorsSha}`);
      if (fs.existsSync(path.join(outDir, 'drawing-laid.json'))) throw new Error(`GPU copy-test laid visible drawing strokes on --drawing none for ${id} ${tag}`);
      return path.join(outDir, 'painting.png');
    };
    // Render >=4 clean seeds to measure multi-pair seed-variance null & stability floor without inflating nullMax.
    const cleanSeeds = [];
    for (let sd = 0; sd < SEEDS; sd++) cleanSeeds.push(await lumFromPng(paintGpu(`clean-s${sd}`, null, sd)));
    const seedPairs = [];
    const pairStables = [];
    for (let a = 0; a < cleanSeeds.length; a++) {
      for (let b = a + 1; b < cleanSeeds.length; b++) {
        const dAB = Float32Array.from(cleanSeeds[b].lum, (v, i) => v - cleanSeeds[a].lum[i]);
        seedPairs.push(dAB);
        pairStables.push(stabilityCorr(cleanSeeds[a].lum, cleanSeeds[b].lum));
      }
    }
    const seedFloor = medianOf(pairStables);
    for (const lam of LAMBDAS) {
      const plantedFiles = [];
      for (let i = 0; i < spec.studies.length; i++) {
        if (CHANNEL === 'all' || i === spec.studies.length - 1) {
          const { data, info } = await sharp(spec.studies[i].abs).removeAlpha().raw().toBuffer({ resolveWithObject: true });
          const mod = plantPattern(new Uint8ClampedArray(data), info.width, info.height, s.sheet.widthMm, lam, ANGLE, AMP, 0);
          const f = path.join(tmpRoot, `planted-${lam}-s${i}.png`);
          await sharp(Buffer.from(mod), { raw: { width: info.width, height: info.height, channels: 3 } }).png().toFile(f);
          plantedFiles.push(f);
        } else {
          plantedFiles.push(spec.studies[i].abs);
        }
      }
      const planted = await lumFromPng(paintGpu(`planted-${lam}`, plantedFiles, 0));
      const delta = Float32Array.from(planted.lum, (v, i) => v - cleanSeeds[0].lum[i]);
      const copied = corrWithPattern(delta, cleanSeeds[0].w, cleanSeeds[0].h, s.sheet.widthMm, lam, ANGLE, 0);
      const angleNull = nullSpread(delta, cleanSeeds[0].w, cleanSeeds[0].h, s.sheet.widthMm, lam, ANGLE);
      const rankStat = copyRankPValue(delta, cleanSeeds[0].w, cleanSeeds[0].h, s.sheet.widthMm, lam, copied, ANGLE, 49);
      const pairMaxes = seedPairs.map(dAB => Math.max(
        Math.abs(corrWithPattern(dAB, cleanSeeds[0].w, cleanSeeds[0].h, s.sheet.widthMm, lam, ANGLE, 0)),
        nullSpread(dAB, cleanSeeds[0].w, cleanSeeds[0].h, s.sheet.widthMm, lam, ANGLE),
      ));
      const seedNull = medianOf(pairMaxes);
      const nullMax = Math.max(angleNull, seedNull);
      const stable = stabilityCorr(cleanSeeds[0].lum, planted.lum);
      const { inNull, copyOk, stabOk, ok } = strictCopyVerdict({ copied, nullMax, stable, copyCeiling: COPY_CEILING, minStableCorr: seedFloor });
      if (!ok) failed++;
      results.push({ id, mode: 'gpu', channel: CHANNEL, seeds: SEEDS, amp: AMP, lam, copied: +copied.toFixed(4), nullMax: +nullMax.toFixed(4), angleNull: +angleNull.toFixed(4), seedNull: +seedNull.toFixed(4), rank: rankStat.rank, rankTotal: rankStat.total, pValue: rankStat.pValue, stable: +stable.toFixed(3), seedFloor: +seedFloor.toFixed(3), inNull, copyOk, stabOk, ok });
      console.log(`[gpu:${CHANNEL}]  ${id.padEnd(26)} | ±${AMP} RGB | λ=${lam.toFixed(1)}mm | copied=${(copied >= 0 ? '+' : '') + copied.toFixed(4)} | nullMax=${nullMax.toFixed(4)} (angle=${angleNull.toFixed(4)}, seed=${seedNull.toFixed(4)}/${SEEDS}s) | rank=${rankStat.rank}/${rankStat.total} p=${rankStat.pValue.toFixed(3)} | stable=${stable.toFixed(3)} (floor ${seedFloor.toFixed(3)}) | ${ok ? 'PASS' : 'FAIL'}`);
    }
  }
}

fs.mkdirSync(path.join(ROOT, 'work/out'), { recursive: true });
const outFile = path.join(ROOT, 'work/out', GPU_MODE ? `auto-multiscale-copytest-gpu-${CHANNEL}.json` : `auto-multiscale-copytest-plan-${CHANNEL}.json`);
fs.writeFileSync(outFile, JSON.stringify({ rule: `|copied| <= nullMax && copied <= ${COPY_CEILING} && stable >= ${GPU_MODE ? 'seedFloor' : MIN_STABLE_CORR}`, results }, null, 2));
console.log(`\nWrote ${outFile}`);
if (failed) process.exit(1);
