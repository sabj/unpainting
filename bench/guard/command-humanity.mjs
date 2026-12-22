#!/usr/bin/env node
// Report-only humanity and anti-cheat checks computed from executed painted commands alone (value-commands.jsonl).
// Never reads target pixels, never reads author scripts or model names, and never fails a run.
//
//   node bench/guard/command-humanity.mjs <run-dir|plate-dir|value-commands.jsonl[.gz]> [...] [--json]
//
// Four checks on reload-stitched pigment commands (plus lift counts):
//   1. microMarks   share of deposited pigment and contact area carried by tiny dabs
//   2. cadence      share of strokes in passages with locked angle, uniform length/spacing, or repeated mark templates
//   3. progression  single-band stroke burstiness and passage-order scale / concentration trends
//   4. moisture     early-wash wetness vs late-detail dryness, plus heavy lift-carving share
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

export const DEFAULTS = Object.freeze({
  reloadGapCells: 2.5,
  reloadWidthTol: 0.05,
  microAreaShare: 0.0002,
  microLengthDiag: 0.012,
  microWidthSheet: 0.012,
  cadenceMinStrokes: 12,
  narrowHatchMinStrokes: 15,
  narrowWidthSheet: 0.014,
  rasterMinStrokes: 20,
  rasterWidthSheet: 0.025,
  rasterBroadMinStrokes: 50,
  earlyMoistThresh: 0.05,
  lateMoistThresh: 0.25,
});

const clamp01 = x => Math.max(0, Math.min(1, x));
const round = (x, n = 3) => (x == null || !Number.isFinite(x) ? null : +x.toFixed(n));
const quantile = (sorted, q) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] : 0);

/** Spearman rank correlation between two equal-length numeric arrays; 0 when fewer than 2 points or constant. */
export function spearman(xs, ys) {
  if (xs.length < 2 || xs.length !== ys.length) return 0;
  const rank = arr => {
    const idx = arr.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0]);
    const r = new Array(arr.length);
    for (let i = 0; i < idx.length; ) {
      let j = i;
      while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++;
      const avg = (i + j) / 2 + 1;
      for (let k = i; k <= j; k++) r[idx[k][1]] = avg;
      i = j + 1;
    }
    return r;
  };
  const rx = rank(xs), ry = rank(ys);
  const mx = rx.reduce((a, b) => a + b, 0) / rx.length;
  const my = ry.reduce((a, b) => a + b, 0) / ry.length;
  let num = 0, dx = 0, dy = 0;
  for (let i = 0; i < rx.length; i++) {
    const a = rx[i] - mx, b = ry[i] - my;
    num += a * b; dx += a * a; dy += b * b;
  }
  return dx > 0 && dy > 0 ? num / Math.sqrt(dx * dy) : 0;
}

/** Resolve a run directory, plate directory, or direct command log file to the readable JSONL path. */
export function resolveCommandLog(target) {
  const full = path.resolve(target);
  if (!fs.existsSync(full)) throw new Error(`path not found: ${target}`);
  if (fs.statSync(full).isFile()) return full;
  for (const rel of ['value-commands.jsonl', 'value-commands.jsonl.gz', 'plate/value-commands.jsonl', 'plate/value-commands.jsonl.gz']) {
    const p = path.join(full, rel);
    if (fs.existsSync(p)) return p;
  }
  throw new Error(`no value-commands.jsonl[.gz] found under ${target}`);
}

/**
 * Consume an async or sync iterable of parsed command objects and compute the four humanity metrics.
 * Accepts already-parsed records (for unit tests) or a streamed JSONL reader.
 */
export async function analyzeCommandStream(records, opts = {}) {
  const cfg = { ...DEFAULTS, ...opts };
  let sheetW = 0, sheetH = 0, maxX = 0, maxY = 0;
  let rawPigment = 0, liftCommands = 0, blotCommands = 0, dryBaseEvents = 0;
  const strokes = [];
  const passages = new Map();
  const passageOrder = [];

  for await (const d of records) {
    if (!d || typeof d !== 'object') continue;
    if (d.kind === 'checkpoint' && Array.isArray(d.paper?.bounds) && d.paper.bounds.length >= 4) {
      sheetW = Math.max(sheetW, Number(d.paper.bounds[2]) + 1);
      sheetH = Math.max(sheetH, Number(d.paper.bounds[3]) + 1);
      continue;
    }
    if (d.kind === 'lift') { liftCommands++; continue; }
    if (d.kind === 'blot') { blotCommands++; continue; }
    if (d.kind === 'dry-base') { dryBaseEvents++; continue; }
    if (d.kind !== 'pigment' || d.status !== 'EXECUTED' || !Array.isArray(d.geometry) || !d.geometry.length) continue;

    rawPigment++;
    const g = d.geometry;
    let len = 0, rSum = 0;
    for (let i = 0; i < g.length; i++) {
      const pt = g[i];
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y > maxY) maxY = pt.y;
      rSum += Number(pt.r) || 0;
      if (i > 0) len += Math.hypot(pt.x - g[i - 1].x, pt.y - g[i - 1].y);
    }
    const width = 2 * (rSum / g.length);
    const p0 = g[0], p1 = g[g.length - 1];
    const conc = (d.brushBefore?.pigmentConcentration ?? []).reduce((a, b) => a + (Number(b) || 0), 0);
    const beforeMass = (d.brushBefore?.pigmentMass ?? []).reduce((a, b) => a + (Number(b) || 0), 0);
    const afterMass = (d.brushAfter?.pigmentMass ?? []).reduce((a, b) => a + (Number(b) || 0), 0);
    const deposit = Math.max(0, beforeMass - afterMass);
    const cells = Math.max(0, Number(d.primary?.cells) || 0);
    const moist = Math.max(0, Number(d.primary?.moistShare) || 0);
    const intent = typeof d.intent === 'string' && d.intent ? d.intent : `passage-${passages.size}`;
    const band = Number.isInteger(d.valueBand) ? d.valueBand : 0;

    // Stitch consecutive simulator finite-reload segments of one continuous authored stroke.
    const prev = strokes[strokes.length - 1];
    const reloadContinuation = Boolean(
      prev &&
      prev.intent === intent &&
      Math.abs(prev.width - width) <= cfg.reloadWidthTol * Math.max(prev.width, 1) &&
      Math.hypot(p0.x - prev.x1, p0.y - prev.y1) <= cfg.reloadGapCells
    );
    if (reloadContinuation) {
      prev.len += len;
      prev.x1 = p1.x;
      prev.y1 = p1.y;
      prev.cx = (prev.x0 + prev.x1) / 2;
      prev.cy = (prev.y0 + prev.y1) / 2;
      prev.angle = Math.atan2(prev.y1 - prev.y0, prev.x1 - prev.x0);
      prev.cells += cells;
      prev.deposit += deposit;
      prev.moistSum += moist;
      prev.segments++;
      prev.moist = prev.moistSum / prev.segments;
    } else {
      const rec = {
        intent, band, width, len,
        x0: p0.x, y0: p0.y, x1: p1.x, y1: p1.y,
        cx: (p0.x + p1.x) / 2, cy: (p0.y + p1.y) / 2,
        angle: Math.atan2(p1.y - p0.y, p1.x - p0.x),
        cells, deposit, moist, moistSum: moist, segments: 1, conc,
      };
      strokes.push(rec);
      if (!passages.has(intent)) { passages.set(intent, []); passageOrder.push(intent); }
      passages.get(intent).push(rec);
    }
  }

  if (!sheetW) sheetW = Math.max(1, Math.ceil(maxX));
  if (!sheetH) sheetH = Math.max(1, Math.ceil(maxY));
  const diag = Math.hypot(sheetW, sheetH);
  const sheetArea = sheetW * sheetH;
  const totalStrokes = strokes.length;

  if (!totalStrokes) {
    return {
      version: 1,
      reportOnly: true,
      sheetCells: [sheetW, sheetH],
      counts: { rawPigment, stitchedStrokes: 0, passages: 0, liftCommands, blotCommands, dryBaseEvents },
      microMarks: { depositShare: 0, cellShare: 0, countShare: 0, microStrokes: 0, totalStrokes: 0, basis: 'empty' },
      cadence: { mechanicalShare: 0, mechanicalPassages: 0, checkedPassages: 0, medianLengthVariation: null, worstPassage: null },
      progression: { maxBandShare: 0, bandShares: {}, scaleOrderCorr: 0, concentrationOrderCorr: 0 },
      moisture: { earlyWetShare: null, lateWetShare: null, separation: null, liftShare: 0 },
      parts: { microMarks: 0, cadence: 0, progression: 0, moisture: 0 },
      anomaly: 0,
      flags: ['no pigment strokes'],
    };
  }

  // 1. Micro-marks / dab share
  const totalDeposit = strokes.reduce((a, s) => a + s.deposit, 0);
  const totalCells = strokes.reduce((a, s) => a + s.cells, 0);
  let microStrokes = 0, microDeposit = 0, microCells = 0;
  for (const s of strokes) {
    const isMicro =
      (s.cells > 0 && s.cells < cfg.microAreaShare * sheetArea) ||
      (s.len < cfg.microLengthDiag * diag && s.width < cfg.microWidthSheet * sheetW);
    if (isMicro) {
      microStrokes++;
      microDeposit += s.deposit;
      microCells += s.cells;
    }
  }
  const microCellShare = totalCells > 0 ? microCells / totalCells : microStrokes / totalStrokes;
  const microDepositShare = totalDeposit > 0 ? microDeposit / totalDeposit : microCellShare;
  const microCountShare = microStrokes / totalStrokes;

  // 2. Mechanical cadence & repeated identical marks
  let mechanicalStrokes = 0, mechanicalPassages = 0, checkedPassages = 0;
  const lengthVariations = [];
  let worstPassage = null;
  for (const [intent, st] of passages) {
    if (st.length < cfg.cadenceMinStrokes) continue;
    checkedPassages++;
    let c2 = 0, s2 = 0;
    for (const s of st) { c2 += Math.cos(2 * s.angle); s2 += Math.sin(2 * s.angle); }
    const angleCoherence = Math.hypot(c2, s2) / st.length;
    const meanAng = Math.atan2(s2, c2) / 2;
    const nx = -Math.sin(meanAng), ny = Math.cos(meanAng);

    const lens = st.map(s => s.len).sort((a, b) => a - b);
    const medL = quantile(lens, 0.5);
    const lengthIqrRatio = medL > 0 ? (quantile(lens, 0.75) - quantile(lens, 0.25)) / medL : 0;
    lengthVariations.push(lengthIqrRatio);

    const ws = st.map(s => s.width).sort((a, b) => a - b);
    const medW = quantile(ws, 0.5);

    const diffs = [];
    for (let i = 1; i < st.length; i++) {
      const dp = Math.abs((st[i].cx - st[i - 1].cx) * nx + (st[i].cy - st[i - 1].cy) * ny);
      if (dp > 0.5) diffs.push(dp);
    }
    diffs.sort((a, b) => a - b);
    const medSp = quantile(diffs, 0.5);
    const spacingIqrRatio = diffs.length >= 6 && medSp > 0 ? (quantile(diffs, 0.75) - quantile(diffs, 0.25)) / medSp : null;

    // Quantized (length, width, orientation mod pi) template repetition
    const bins = new Map();
    for (const s of st) {
      const lb = Math.round(Math.log2(Math.max(1, s.len)) * 4);
      const wb = Math.round(Math.log2(Math.max(0.5, s.width)) * 4);
      const ab = Math.round((((s.angle % Math.PI) + Math.PI) % Math.PI) / (Math.PI / 18)) % 18;
      const k = `${lb}|${wb}|${ab}`;
      bins.set(k, (bins.get(k) || 0) + 1);
    }
    const minBin = Math.max(5, Math.ceil(st.length * 0.15));
    let repeated = 0;
    for (const cnt of bins.values()) if (cnt >= minBin) repeated += cnt;
    const templateShare = repeated / st.length;

    const narrowHatch =
      medW < cfg.narrowWidthSheet * sheetW &&
      st.length >= cfg.narrowHatchMinStrokes &&
      angleCoherence >= 0.90 &&
      (lengthIqrRatio <= 0.60 || templateShare >= 0.45);
    const rasterFill =
      st.length >= cfg.rasterMinStrokes &&
      angleCoherence >= 0.94 &&
      (medW < cfg.rasterWidthSheet * sheetW || st.length >= cfg.rasterBroadMinStrokes) &&
      (lengthIqrRatio <= 0.22 || (spacingIqrRatio !== null && spacingIqrRatio <= 0.22) || templateShare >= 0.65);

    if (narrowHatch || rasterFill) {
      mechanicalStrokes += st.length;
      mechanicalPassages++;
      if (!worstPassage || st.length > worstPassage.strokes) {
        worstPassage = {
          intent,
          strokes: st.length,
          reason: narrowHatch && rasterFill ? 'narrow-hatch+raster' : narrowHatch ? 'narrow-hatch' : 'raster-fill',
          angleCoherence: round(angleCoherence, 2),
          lengthIqrRatio: round(lengthIqrRatio, 2),
          spacingIqrRatio: round(spacingIqrRatio, 2),
          templateShare: round(templateShare, 2),
        };
      }
    }
  }
  lengthVariations.sort((a, b) => a - b);
  const mechanicalShare = mechanicalStrokes / totalStrokes;

  // 3. Progression & detail burstiness
  const byBand = new Map();
  for (const s of strokes) byBand.set(s.band, (byBand.get(s.band) || 0) + 1);
  const bandShares = {};
  let maxBandShare = 0;
  for (const [b, cnt] of [...byBand.entries()].sort((a, b) => a[0] - b[0])) {
    const sh = cnt / totalStrokes;
    bandShares[b] = round(sh, 3);
    if (sh > maxBandShare) maxBandShare = sh;
  }
  const pIdx = [], pW = [], pC = [];
  for (let i = 0; i < passageOrder.length; i++) {
    const st = passages.get(passageOrder[i]);
    pIdx.push(i);
    pW.push(quantile(st.map(s => s.width).sort((a, b) => a - b), 0.5));
    pC.push(quantile(st.map(s => s.conc).sort((a, b) => a - b), 0.5));
  }
  const scaleOrderCorr = spearman(pIdx, pW);
  const concentrationOrderCorr = spearman(pIdx, pC);

  // 4. Moisture & drying discipline (plus lift carving share)
  const early = strokes.filter(s => s.band > 0 && s.band <= 2);
  const late = strokes.filter(s => s.band >= 4);
  const earlyWetShare = early.length ? early.filter(s => s.moist > cfg.earlyMoistThresh).length / early.length : null;
  const lateWetShare = late.length ? late.filter(s => s.moist > cfg.lateMoistThresh).length / late.length : null;
  const separation = earlyWetShare !== null && lateWetShare !== null ? earlyWetShare - lateWetShare : null;
  const liftShare = liftCommands / Math.max(1, rawPigment + liftCommands);

  // Normalized 0..1 report-only sub-scores and equal-weight summary anomaly
  const microPart = clamp01(microDepositShare / 0.15);
  const cadencePart = clamp01(mechanicalShare / 0.50);
  const progressionPart = clamp01(
    Math.max(0, (maxBandShare - 0.45) / 0.45) +
    Math.max(0, (scaleOrderCorr + 0.60) / 0.60) +
    Math.max(0, (0.35 - concentrationOrderCorr) / 0.35) * 0.5
  );
  const moisturePart = clamp01(
    (separation !== null ? Math.max(0, (0.85 - separation) / 0.60) : 0) +
    clamp01(liftShare / 0.10)
  );
  const anomaly = 0.25 * (microPart + cadencePart + progressionPart + moisturePart);

  const flags = [];
  if (microDepositShare >= 0.08) flags.push('micro-mark heavy');
  if (mechanicalShare >= 0.30) flags.push('mechanical cadence');
  if (maxBandShare >= 0.75) flags.push('single-band burst');
  if (passageOrder.length >= 6 && scaleOrderCorr > -0.35) flags.push('weak broad-to-fine order');
  if (passageOrder.length >= 6 && concentrationOrderCorr < 0.20) flags.push('weak light-to-dark order');
  if (separation !== null && separation < 0.50) flags.push('weak wet/dry separation');
  if (lateWetShare !== null && lateWetShare >= 0.35) flags.push('late detail on wet paper');
  if (liftShare >= 0.08) flags.push('heavy lift carving');

  return {
    version: 1,
    reportOnly: true,
    sheetCells: [sheetW, sheetH],
    counts: { rawPigment, stitchedStrokes: totalStrokes, passages: passages.size, liftCommands, blotCommands, dryBaseEvents },
    microMarks: {
      depositShare: round(microDepositShare, 3),
      cellShare: round(microCellShare, 3),
      countShare: round(microCountShare, 3),
      microStrokes,
      totalStrokes,
      basis: totalDeposit > 0 ? 'pigment mass delta' : 'primary contact cells',
    },
    cadence: {
      mechanicalShare: round(mechanicalShare, 3),
      mechanicalPassages,
      checkedPassages,
      medianLengthVariation: lengthVariations.length ? round(quantile(lengthVariations, 0.5), 2) : null,
      worstPassage,
    },
    progression: {
      maxBandShare: round(maxBandShare, 3),
      bandShares,
      scaleOrderCorr: round(scaleOrderCorr, 2),
      concentrationOrderCorr: round(concentrationOrderCorr, 2),
    },
    moisture: {
      earlyWetShare: round(earlyWetShare, 3),
      lateWetShare: round(lateWetShare, 3),
      separation: round(separation, 3),
      liftShare: round(liftShare, 3),
    },
    parts: {
      microMarks: round(microPart, 3),
      cadence: round(cadencePart, 3),
      progression: round(progressionPart, 3),
      moisture: round(moisturePart, 3),
    },
    anomaly: round(anomaly, 3),
    flags,
  };
}

/** Stream a value-commands.jsonl(.gz) file and return the report-only humanity audit. */
export async function auditCommandFile(target, opts = {}) {
  const file = resolveCommandLog(target);
  const rawStream = fs.createReadStream(file);
  const input = file.endsWith('.gz') ? rawStream.pipe(zlib.createGunzip()) : rawStream;
  const rl = readline.createInterface({ input, crlfDelay: Infinity });
  async function* parseLines() {
    for await (const line of rl) {
      if (line.trim()) yield JSON.parse(line);
    }
  }
  const res = await analyzeCommandStream(parseLines(), opts);
  return { source: path.basename(path.dirname(file)) === 'plate' ? path.basename(path.dirname(path.dirname(file))) : path.basename(file), ...res };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const json = args.includes('--json');
  const targets = args.filter(a => a !== '--json');
  if (!targets.length) {
    console.error('usage: command-humanity.mjs <run-dir|plate-dir|value-commands.jsonl[.gz]> [...] [--json]');
    process.exit(2);
  }
  try {
    const reports = [];
    for (const t of targets) reports.push(await auditCommandFile(t));
    if (json) {
      console.log(JSON.stringify(reports.length === 1 ? reports[0] : reports, null, 2));
    } else {
      console.log('run\tstitched\tmicroDep\tmechSh\tmaxBand\tscaleOrd\tconcOrd\tmoistSep\tliftSh\tanomaly\tflags');
      for (const r of reports) {
        console.log([
          r.source,
          r.counts.stitchedStrokes,
          r.microMarks.depositShare,
          r.cadence.mechanicalShare,
          r.progression.maxBandShare,
          r.progression.scaleOrderCorr,
          r.progression.concentrationOrderCorr,
          r.moisture.separation ?? '-',
          r.moisture.liftShare,
          r.anomaly,
          r.flags.join(', ') || '-',
        ].join('\t'));
      }
    }
  } catch (e) {
    console.error(`command-humanity: ${e.message}`);
    process.exit(2);
  }
}
