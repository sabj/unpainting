// Repo-side loader, portable L4b source exporter, and CPU script verifier for Auto wash import.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { readPlanFile } from '../../src/planner/config/plan-file.mjs';
import { planListing } from '../../src/planner/script/plan-edit.mjs';
import { BOX, physicalPigment } from '../../src/palette/box.mjs';
import { washBrushGroup } from '../../src/painter/calibration.mjs';
import { planScriptWashes } from '../../src/planner/script/script-washes.mjs';
import { checkAuthored } from '../author.mjs';
import { namesShapes, resolveNumbered } from '../study-shapes.mjs';
import {
  AUTO_SOURCE_FORMAT,
  assertOpenBookLevel,
  filmRgbFromMix,
  labFromRgb,
  rgbToHex,
  nearestDilution,
} from './import-auto-core.mjs';

function buildPigmentSpecs() {
  const specs = {};
  for (const entry of BOX) {
    const p = physicalPigment(entry);
    specs[entry.key] = {
      name: entry.name,
      K: p.K.map(v => +v.toFixed(6)),
      S: p.S.map(v => +v.toFixed(6)),
    };
  }
  return specs;
}

function classifyEdgeSides(sh, q, w, h, cellMm) {
  const softCells = q.edges?.softCells ?? [];
  const hardCells = q.edges?.hardCells ?? [];
  const softBySide = { top: 0, bottom: 0, left: 0, right: 0 };
  const hardBySide = { top: 0, bottom: 0, left: 0, right: 0 };

  if (softCells.length || hardCells.length) {
    const ids = sh.ids;
    const id = sh.id;
    const mask = ids ? null : sh.mask;
    const within = (x, y) => {
      if (x < 0 || x >= w || y < 0 || y >= h) return false;
      const i = y * w + x;
      return ids ? ids[i] === id : Boolean(mask?.[i]);
    };
    const r = Math.max(1, Math.round(Math.min(1, (q.strokes?.[0]?.radiusMm ?? 2) / 2) / Math.max(1e-6, cellMm)));
    const sideOf = idx => {
      const x = idx % w;
      const y = (idx / w) | 0;
      let dx = 0;
      let dy = 0;
      for (let j = -r; j <= r; j++) {
        dx += Number(within(x - r, y + j)) - Number(within(x + r, y + j));
        dy += Number(within(x + j, y - r)) - Number(within(x + j, y + r));
      }
      return Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'bottom' : 'top');
    };
    for (const idx of softCells) softBySide[sideOf(idx)]++;
    for (const idx of hardCells) hardBySide[sideOf(idx)]++;
  }

  let bestSide = null;
  let bestCount = 0;
  for (const side of ['top', 'bottom', 'left', 'right']) {
    if (softBySide[side] > bestCount) {
      bestCount = softBySide[side];
      bestSide = side;
    }
  }

  return {
    policy: q.edges?.policy ?? null,
    softCount: softCells.length,
    hardCount: hardCells.length,
    softBySide,
    hardBySide,
    bestSide,
    softOnBestSide: bestSide ? softBySide[bestSide] : 0,
    hardOnBestSide: bestSide ? hardBySide[bestSide] : 0,
    hasSoftEdges: Boolean(q.softEdges?.length),
    softEdgesCount: q.softEdges?.length ?? 0,
  };
}

function measureReserveOverlap(strokes, protectedCells, w, h, cellMm) {
  if (!protectedCells || !strokes?.length) {
    return { overlappingWashCells: 0, sampledStrokeCells: 0, overlappingShare: 0 };
  }
  const touched = new Set();
  const overlapped = new Set();
  for (const st of strokes) {
    const pts = st.points ?? [];
    for (let k = 0; k < pts.length; k++) {
      const a = pts[k];
      const b = pts[Math.min(pts.length - 1, k + 1)];
      const dist = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const steps = Math.max(1, Math.ceil(dist / Math.max(cellMm, 0.5)));
      for (let s = 0; s <= steps; s++) {
        const t = steps > 0 ? s / steps : 0;
        const x = Math.floor((a[0] + (b[0] - a[0]) * t) / cellMm);
        const y = Math.floor((a[1] + (b[1] - a[1]) * t) / cellMm);
        if (x < 0 || x >= w || y < 0 || y >= h) continue;
        const i = y * w + x;
        touched.add(i);
        if (protectedCells[i]) overlapped.add(i);
      }
    }
  }
  return {
    overlappingWashCells: overlapped.size,
    sampledStrokeCells: touched.size,
    overlappingShare: touched.size ? +(overlapped.size / touched.size).toFixed(4) : 0,
  };
}

function summarizeBrushGroups(strokes) {
  const byKey = new Map();
  for (const st of strokes) {
    const key = st.brushGroup;
    if (!byKey.has(key)) {
      byKey.set(key, {
        key,
        shape: st.flat || st.kind === 'lane' ? 'flat' : 'round',
        radiusMm: +Number(st.radiusMm).toFixed(3),
        widthMm: +(2 * Number(st.radiusMm)).toFixed(3),
        strokes: 0,
        points: 0,
        boxMm: [Infinity, Infinity, -Infinity, -Infinity],
      });
    }
    const g = byKey.get(key);
    g.strokes++;
    g.points += st.points.length;
    for (const pt of st.points) {
      if (pt[0] < g.boxMm[0]) g.boxMm[0] = pt[0];
      if (pt[1] < g.boxMm[1]) g.boxMm[1] = pt[1];
      if (pt[0] > g.boxMm[2]) g.boxMm[2] = pt[0];
      if (pt[1] > g.boxMm[3]) g.boxMm[3] = pt[1];
    }
  }
  return [...byKey.values()].map(g => ({
    ...g,
    boxMm: Number.isFinite(g.boxMm[0]) ? g.boxMm.map(v => +v.toFixed(1)) : null,
  }));
}

function computePaintPreview(mix, paints, pigmentSpecs) {
  const keys = [];
  const amounts = [];
  for (let j = 0; j < paints.length; j++) {
    const v = Number(mix?.[j] ?? 0);
    if (v > 1e-7) {
      keys.push(paints[j]);
      amounts.push(v);
    }
  }
  if (!keys.length) return null;
  const total = amounts.reduce((a, v) => a + v, 0);
  const pigments = keys.map(k => ({ key: k, ...pigmentSpecs[k] }));
  const rgb = filmRgbFromMix(amounts, pigments, [255, 255, 255]);
  const lab = labFromRgb(rgb, [255, 255, 255]);
  const parts = {};
  for (let i = 0; i < keys.length; i++) {
    const share = amounts[i] / total;
    if (share > 1e-5) parts[keys[i]] = +share.toFixed(4);
  }
  return {
    pigments: parts,
    dilution: nearestDilution(lab[0]),
    swatch: rgbToHex(rgb),
    strength: +total.toFixed(5),
  };
}

/**
 * Extract a portable L4b-only Auto source bundle from an in-memory `{ note, plan }` pair
 * (such as returned by `readPlanFile` or constructed in synthetic tests).
 */
export function extractAutoSource({ note, plan, listing = null, level = 'L4b' }) {
  assertOpenBookLevel(level);
  if (!note || !plan?.layers || !plan?.instructions) {
    throw new Error('auto-source: expected { note, plan } with layers and instructions');
  }
  const w = Number(note.w);
  const h = Number(note.h);
  const sheetWidthMm = Number(note.sheetWidthMm);
  if (!(w > 0 && h > 0 && sheetWidthMm > 0)) {
    throw new Error('auto-source: note must carry positive w, h, and sheetWidthMm');
  }
  const cellMm = sheetWidthMm / w;
  const sheetHeightMm = +(h * cellMm).toFixed(4);
  const paints = note.paints;
  if (!Array.isArray(paints) || !paints.length) {
    throw new Error('auto-source: note.paints must list box pigment keys');
  }
  const pigmentSpecs = buildPigmentSpecs();
  for (const key of paints) {
    if (!Object.hasOwn(pigmentSpecs, key)) {
      throw new Error(`auto-source: unknown box pigment key "${key}"`);
    }
  }

  // Build refId / wash numbering matching plan-to-edit.json (planListing).
  const kitMm = listing?.brushesMm ?? [38, 25.4, 17, 13, 10, 7, 5, 3, 1.2];
  const computedListing = listing ?? planListing(plan, { w, h, sheetWidthMm, kitMm });
  const listingByWash = new Map((computedListing.washes ?? []).map(entry => [entry.wash, entry]));
  const numById = new Map(plan.instructions.map((q, i) => [q.id, i + 1]));

  let protectedCount = 0;
  if (plan.protectedCells) {
    for (let i = 0; i < plan.protectedCells.length; i++) if (plan.protectedCells[i]) protectedCount++;
  }

  const washes = [];
  for (let L = 0; L < plan.layers.length; L++) {
    const layer = plan.layers[L];
    for (const sh of layer.shapes ?? []) {
      const q = sh._valuePlan;
      if (!q) continue;
      const washNum = numById.get(q.id) ?? washes.length + 1;
      const lEntry = listingByWash.get(washNum);
      const b = sh.box;
      const boxMm = b
        ? [+(b.x0 * cellMm).toFixed(1), +(b.y0 * cellMm).toFixed(1), +((b.x1 + 1) * cellMm).toFixed(1), +((b.y1 + 1) * cellMm).toFixed(1)]
        : lEntry?.about?.boxMm ?? null;

      const strokes = (q.strokes ?? []).map((st, idx) => {
        const flat = Boolean(st.flat) || st.kind === 'lane';
        return {
          index: idx,
          brushGroup: washBrushGroup(st),
          kind: st.kind ?? 'sweep',
          radiusMm: Number(st.radiusMm),
          flat,
          ...(st.angle != null ? { angle: Number(st.angle) } : {}),
          ...(st.held != null ? { held: st.held } : {}),
          ...(st.waterLoad != null ? { waterLoad: Number(st.waterLoad) } : {}),
          ...(st.water != null ? { water: Number(st.water) } : {}),
          ...(st.charge != null ? { charge: Number(st.charge) } : {}),
          ...(st.mark != null ? { mark: st.mark } : {}),
          ...(st.variety != null ? { variety: Number(st.variety) } : {}),
          ...(st.seed != null ? { seed: st.seed } : {}),
          ...(st.featureIds != null ? { featureIds: st.featureIds } : {}),
          points: (st.points ?? []).map(pt => pt.map(Number)),
        };
      });

      const mix = Array.from(sh.mix ?? [], Number);
      const gradedPlane = sh._plane
        ? {
            cx: Number(sh._plane.cx),
            cy: Number(sh._plane.cy),
            gx: Number(sh._plane.gx),
            gy: Number(sh._plane.gy),
            shift: Number(sh._plane.shift ?? 0),
            lo: Number(sh._plane.lo ?? 0.5),
            hi: Number(sh._plane.hi ?? 1.5),
            range: Array.isArray(sh._plane.range) ? sh._plane.range.map(v => +Number(v).toFixed(4)) : null,
            cellMm,
            spanL: q.graded?.spanL ?? null,
            r2: q.graded?.r2 ?? null,
          }
        : null;

      washes.push({
        wash: washNum,
        autoId: q.id,
        refId: lEntry?.about?.refId ?? null,
        session: L + 1,
        stage: q.stage ?? layer.value ?? 2,
        phase: q.phase ?? layer._valuePhase ?? null,
        kind: q.kind ?? 'wash',
        move: q.move ?? 'wet on dry',
        what: q.thing ?? lEntry?.about?.what ?? '',
        areaMm2: Math.round(Number(q.areaMm2 ?? (sh.area ?? 0) * cellMm * cellMm)),
        boxMm,
        colour: q.colour ? q.colour.map(Math.round) : null,
        mix,
        paintPreview: computePaintPreview(mix, paints, pigmentSpecs),
        loadWater: q.load?.water != null ? Number(q.load.water) : null,
        glossy: Boolean(q.glossy),
        glaze: Boolean(q.glaze),
        glazeRound: q.glazeRound ?? null,
        glazeRounds: q.glazeRounds ?? null,
        overUnder: Boolean(q.overUnder),
        dampParent: q.dampParent ?? null,
        laneLap: q.laneLap ?? null,
        moistureDecision: q.moistureDecision ?? null,
        forms: (q.forms ?? [])
          .filter(f => f.share >= 0.05)
          .map(f => ({ name: f.name, share: +Number(f.share).toFixed(2) })),
        gradedPlane,
        edges: classifyEdgeSides(sh, q, w, h, cellMm),
        reserveOverlap: measureReserveOverlap(strokes, plan.protectedCells, w, h, cellMm),
        brushGroups: summarizeBrushGroups(strokes),
        strokes,
      });
    }
  }

  return {
    format: AUTO_SOURCE_FORMAT,
    level: 'L4b',
    hash: note.hash ?? null,
    of: computedListing.of ?? null,
    sheet: { widthMm: sheetWidthMm, heightMm: sheetHeightMm },
    grid: { w, h, cellMm: +cellMm.toFixed(6) },
    planGrid: plan.summary?.planGrid ?? null,
    paints: [...paints],
    pigmentSpecs,
    reserve: {
      protectedCells: protectedCount,
      totalCells: w * h,
      share: +(protectedCount / (w * h)).toFixed(4),
      lightShapesCount: plan.lightShapes?.length ?? 0,
    },
    summary: {
      washes: washes.length,
      sessions: plan.layers.length,
      plannedStrokes: washes.reduce((a, x) => a + x.strokes.length, 0),
    },
    washes,
  };
}

/**
 * Load an Auto source from either a compiled `final-plan.bin` file or an already-exported
 * `auto-source.json` file. Refused outside L4b.
 */
export function loadAutoSource(filePath, { listingPath = null, level = 'L4b' } = {}) {
  assertOpenBookLevel(level);
  if (!filePath || !fs.existsSync(filePath)) {
    throw new Error(`auto-source: file not found: ${filePath}`);
  }
  if (filePath.endsWith('.json')) {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (parsed?.format !== AUTO_SOURCE_FORMAT) {
      throw new Error(`auto-source: ${filePath} is not "${AUTO_SOURCE_FORMAT}"`);
    }
    return parsed;
  }
  const { note, plan } = readPlanFile(filePath);
  let listing = null;
  const candidateListing = listingPath ?? path.join(path.dirname(filePath), 'plan-to-edit.json');
  if (candidateListing && fs.existsSync(candidateListing)) {
    listing = JSON.parse(fs.readFileSync(candidateListing, 'utf8'));
  }
  return extractAutoSource({ note, plan, listing, level });
}

/** Export `final-plan.bin` into a portable L4b `auto-source.json` file for sandboxed L4b sessions. */
export function writeOpenBookAutoSource({ planFile, listingFile = null, outFile, level = 'L4b' }) {
  assertOpenBookLevel(level);
  const source = loadAutoSource(planFile, { listingPath: listingFile, level });
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(source));
  return {
    outFile,
    washes: source.summary.washes,
    strokes: source.summary.plannedStrokes,
    bytes: fs.statSync(outFile).size,
  };
}

/**
 * Validate and compile an authored script on CPU using checkAuthored + planScriptWashes.
 * Captures script-planner diagnostics and reports compiled strokes and gzip byte counts.
 */
export function verifyImportedScript(script, { sheetWidthMm, shapes = null, budget = null, compileWidth = 240, quiet = true } = {}) {
  const rawBytes = Buffer.from(JSON.stringify(script));
  const gzipBytes = zlib.gzipSync(rawBytes).length;

  let toCheck = script;
  if (namesShapes(script)) {
    if (!shapes) {
      throw new Error('verify: script references numbered study shapes; pass shapes.json to resolve before compilation');
    }
    toCheck = resolveNumbered(script, shapes);
  }

  const { script: checked, paints } = checkAuthored(toCheck, { sheetWidthMm: sheetWidthMm ?? script.sheet?.widthMm });
  const pigments = paints.map(k => physicalPigment(BOX.find(p => p.key === k)));
  const w = Math.max(40, Math.round(compileWidth));
  const h = Math.max(40, Math.round((w * checked.sheet.heightMm) / checked.sheet.widthMm));

  const logs = [];
  const origLog = console.log;
  if (quiet) console.log = (...args) => logs.push(args.join(' '));
  let plan;
  try {
    plan = planScriptWashes({
      script: checked,
      k: pigments.length,
      w,
      h,
      pigments,
      sheetWidthMm: checked.sheet.widthMm,
    });
  } finally {
    if (quiet) console.log = origLog;
  }

  const autoStrokes = budget?.autoStrokes ?? null;
  const maxGzipBytes = budget?.maxGzipBytes ?? null;
  const compiledStrokes = plan.summary.plannedStrokes;

  return {
    ok: true,
    passages: plan.summary.passages,
    sessions: plan.summary.sessions,
    washes: plan.summary.washes,
    compiledStrokes,
    paintedShare: +plan.summary.paintedShare.toFixed(4),
    strokesNotLaid: plan.summary.strokesNotLaid ?? [],
    smallStrokesLaidDry: plan.summary.smallStrokesLaidDry ?? [],
    tinyTouches: plan.summary.tinyTouches ?? [],
    dilutionOverridden: plan.summary.dilutionOverridden ?? [],
    rawBytes: rawBytes.length,
    gzipBytes,
    budgetCheck: budget
      ? {
          autoStrokes,
          strokeLimit1x: autoStrokes,
          strokeLimit2x: autoStrokes != null ? autoStrokes * 2 : null,
          within1xAutoStrokes: autoStrokes != null ? compiledStrokes <= autoStrokes : null,
          within2xAutoStrokes: autoStrokes != null ? compiledStrokes <= autoStrokes * 2 : null,
          strokeRatioToAuto: autoStrokes ? +(compiledStrokes / autoStrokes).toFixed(4) : null,
          maxGzipBytes,
          withinGzipGuard: maxGzipBytes != null ? gzipBytes <= maxGzipBytes : null,
          gzipRatioToLimit: maxGzipBytes ? +(gzipBytes / maxGzipBytes).toFixed(4) : null,
        }
      : null,
    logs,
  };
}
