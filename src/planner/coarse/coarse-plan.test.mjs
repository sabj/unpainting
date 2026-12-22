import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import sharp from 'sharp';

import { BOX, boxPigment } from '../../palette/box.mjs';
import { planCoarseWashes, readGrayPngSync, selectWashStudyIndex, MAX_COATS_SLICE2 } from './coarse-plan.mjs';
import { selectGlazeStudies } from './coarse-plan-glazes.mjs';
import { readPaintingStyle } from '../config/painting-reading.mjs';

const PAPER = [252, 251, 248];
const TONED_PAPER = [208, 185, 159];
const PIGMENTS = ['ultramarine', 'umber', 'ochre', 'cadred'].map(key => boxPigment(BOX.find(p => p.key === key)));
const KIT = [38, 25.4, 17, 10, 7, 5];

function makeRgb(w, h, fn) {
  const buf = new Uint8ClampedArray(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b] = fn(x, y);
      const i = (y * w + x) * 3;
      buf[i] = Math.max(0, Math.min(255, Math.round(r)));
      buf[i + 1] = Math.max(0, Math.min(255, Math.round(g)));
      buf[i + 2] = Math.max(0, Math.min(255, Math.round(b)));
    }
  }
  return buf;
}

test('readGrayPngSync decodes 8-bit grayscale PNG exactly', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gray-png-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const w = 37, h = 29;
  const raw = Uint8Array.from({ length: w * h }, (_, i) => (i * 19 + (i >> 3) * 7) & 255);
  const file = path.join(dir, 'ramp.png');
  await sharp(Buffer.from(raw), { raw: { width: w, height: h, channels: 1 } }).toColourspace('b-w').png().toFile(file);
  const decoded = readGrayPngSync(file);
  assert.equal(decoded.width, w);
  assert.equal(decoded.height, h);
  assert.deepEqual(decoded.data, raw);
});

test('the declared wash order wins over filenames, including names with old prompt tokens', () => {
  assert.equal(selectWashStudyIndex([
    { file: 'bonington-study-s3L8-s11.png' },
    { file: 'bonington-study-s1L8-s11.png' },
    { file: 'bonington-study-s4L8-s11.png' },
  ]), 0);
  assert.equal(selectWashStudyIndex([{ file: 'study.png' }]), 0);
  const mixed = [{ file: 'earlier-guide.png' }, { level: 'study_1' }, { file: 'later-guide.png' }];
  assert.equal(selectWashStudyIndex(mixed), 1);
  const agreed = selectGlazeStudies(mixed, selectWashStudyIndex(mixed));
  assert.equal(agreed.s3Study, mixed[0]);
  assert.equal(agreed.s4Study, mixed[2]);
});

test('readPaintingStyle reports measured distributions, grid/technique knobs, and ignores form names', () => {
  const pw = 40, ph = 40, pn = pw * ph;
  const makeInputs = ({ Lval, darkL, paperFrac, rampVal, drawn, drawingMedium, paperRGB, mmX = 1, forms = null }) => {
    const L = new Float32Array(pn).fill(Lval);
    const A = new Float32Array(pn).fill(2);
    const B = new Float32Array(pn).fill(5);
    const paperMask = new Uint8Array(pn);
    const paperN = Math.round(pn * paperFrac);
    for (let i = 0; i < paperN; i++) paperMask[i] = 1;
    const paintedStart = paperN;
    const darkN = Math.max(2, Math.round((pn - paperN) * 0.05));
    for (let i = paintedStart; i < paintedStart + darkN; i++) L[i] = darkL;
    const rampMm = new Float32Array(pn).fill(rampVal);
    return readPaintingStyle({ L, A, B, paperMask, rampMm, pw, ph, mmX, drawn, drawingMedium, paperRGB, named: forms ? { forms } : null });
  };

  const softHighKey = makeInputs({ Lval: 78, darkL: 42, paperFrac: 0.02, rampVal: 3.2, drawn: false, drawingMedium: 'none', paperRGB: [238, 225, 207], mmX: 0.75 });
  const inkReserve = makeInputs({ Lval: 35, darkL: 10, paperFrac: 0.45, rampVal: 1.5, drawn: true, drawingMedium: 'ink', paperRGB: PAPER, mmX: 1.0 });
  const pencilWall = makeInputs({ Lval: 60, darkL: 60, paperFrac: 0, rampVal: 2.0, drawn: false, drawingMedium: 'graphite', paperRGB: PAPER, forms: [{ kind: 'wall', cells: pn }] });
  const pencilOther = makeInputs({ Lval: 60, darkL: 60, paperFrac: 0, rampVal: 2.0, drawn: false, drawingMedium: 'graphite', paperRGB: PAPER, forms: [{ kind: 'other', cells: pn }] });
  const pencilNone = makeInputs({ Lval: 60, darkL: 60, paperFrac: 0, rampVal: 2.0, drawn: false, drawingMedium: 'graphite', paperRGB: PAPER });

  assert.deepEqual(pencilWall, pencilOther, 'identical measured inputs with renamed form kinds yield identical readings');
  assert.deepEqual(pencilWall, pencilNone, 'omitting form kinds yields identical reading');
  assert.equal(softHighKey.archetype, undefined);
  assert.equal(softHighKey.formShares, undefined);
  assert.equal(softHighKey.paperShare, undefined);
  assert.equal(softHighKey.s1PaperShare, undefined);
  assert.equal(softHighKey.reserveLevel, undefined);
  assert.equal(softHighKey.lineMedium, 'none');
  assert.equal(softHighKey.tonedPaper, true);
  assert.equal(softHighKey.darkP02L, 42);
  assert.equal(softHighKey.medianEdgeRampMm, 3.2);
  assert.equal(softHighKey.knobs.softRampMm, 1.5);
  assert.equal(inkReserve.lineMedium, 'ink');
  assert.equal(inkReserve.tonedPaper, false);
  assert.equal(inkReserve.reserve.name, 'planned-reserve-mask');
  assert.equal(inkReserve.reserve.share, 0.45);
  assert.equal(inkReserve.knobs.softRampMm, 2);
  assert.ok(softHighKey.oneLine.includes('wash only'));
  assert.ok(inkReserve.oneLine.includes('ink & wash'));
  assert.ok(pencilWall.oneLine.includes('pencil & wash'));
});

test('planCoarseWashes plans Slice 1 from s1 with graded washes, wet-in-wet charges, and reserved whites', () => {
  const w = 120, h = 120;
  // Flat poster s3 (should NOT override s1's soft gradients & charges!)
  const s3 = makeRgb(w, h, (x, y) => (y < 55 ? [210, 225, 240] : [220, 200, 180]));
  // s1 wash study:
  //   - true bare-paper cloud highlight at (24, 20)
  //   - smoothly graded blue sky (darker at top y=0 -> paler near y=54)
  //   - pale skin face (y >= 55, x < 80) with soft rose cheek blush centered at (40, 86)
  //   - crisp dark hair/dress block on right (x >= 80, y >= 55)
  const s1 = makeRgb(w, h, (x, y) => {
    if ((x - 24) ** 2 + (y - 20) ** 2 < 49) return [255, 255, 255]; // bare paper highlight
    if (y < 55) {
      const t = y / 54; // 0 at top (darker blue) -> 1 at horizon (pale warm cream)
      return [115 + 120 * t, 145 + 95 * t, 205 + 38 * t];
    }
    if (x >= 80) return [42, 36, 34]; // crisp dark mass
    // Pale face with soft Gaussian rose cheek blush (smooth transition, not flat!)
    const d2 = ((x - 42) / 14) ** 2 + ((y - 86) / 12) ** 2;
    const blush = Math.exp(-d2);
    return [236 - 26 * blush, 214 - 72 * blush, 196 - 68 * blush];
  });
  const thingIds = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    thingIds[y * w + x] = y < 55 ? 1 : (x >= 80 ? 3 : 2);
  }
  const thingMasks = { width: w, height: h, ids: thingIds, names: ['sky', 'face', 'hair'], kinds: ['sky', 'face', 'hair'] };

  const log = console.log;
  console.log = () => {};
  let plan;
  try {
    plan = planCoarseWashes({
      k: PIGMENTS.length,
      w, h,
      studies: [
        { rgb: s3, file: 'support.png' },
        { rgb: s1, file: 'test-study_1.png', level: 'study_1' },
      ],
      paperRGB: PAPER,
      pigments: PIGMENTS,
      sheetWidthMm: 120,
      washBrushMm: 5,
      washKitMm: KIT,
      drawingMedium: 'none',
      thingMasks,
    });
  } finally {
    console.log = log;
  }

  assert.equal(plan.summary.reader, 'coarse-regions');
  assert.equal(plan.summary.washStudy, 'test-study_1.png');
  assert.equal(plan.summary.reading.lineMedium, 'none');
  assert.equal(plan.summary.reading.archetype, undefined);
  assert.ok(plan.summary.coatStats.maxCoats <= MAX_COATS_SLICE2);
  assert.ok(plan.protectedCells[20 * w + 24] === 1, 'bare paper highlight is reserved');
  assert.ok(plan.summary.hierarchy.gradedWashes >= 1, 'smooth sky gradient planned as a graded wash');
  assert.ok(plan.summary.hierarchy.wetCharges >= 1, 'soft cheek blush planned as a wet-in-wet charge');

  // Verify graded wash attaches sh._plane and wet charge sits immediately after its host in the SAME bin!
  const allShapes = plan.layers.flatMap(l => l.shapes);
  assert.ok(allShapes.some(sh => sh._plane != null), 'graded wash attaches sh._plane for physical load grading');
  const chargeLayers = plan.layers.filter(l => l.shapes.some(sh => sh._valuePlan.kind === 'charge'));
  assert.ok(chargeLayers.length >= 1, 'charge appears in a wet bin layer');
  for (const l of chargeLayers) {
    assert.equal(l._keepWet, true, 'charge bin stays wet');
    for (let i = 0; i < l.shapes.length; i++) {
      const vp = l.shapes[i]._valuePlan;
      if (vp.kind === 'charge') {
        assert.equal(vp.move, 'wet on wet');
        assert.ok(i > 0, 'charge follows its host wash in the same bin');
        assert.equal(l.shapes[i - 1]._valuePlan.id, vp.dampParent, 'charge immediately follows its dampParent host');
      }
    }
  }
});

test('planCoarseWashes on toned paper does not falsely reserve warm midtones as bare paper', () => {
  const w = 96, h = 96;
  // Warm cushion/hillside matching TONED_PAPER [208, 185, 159] — should be painted, NOT reserved!
  const s1 = makeRgb(w, h, (x, y) => (y < 20 && x < 20 ? [255, 255, 255] : TONED_PAPER));
  const log = console.log;
  console.log = () => {};
  let plan;
  try {
    plan = planCoarseWashes({
      k: PIGMENTS.length,
      w, h,
      studies: [{ rgb: s1, file: 'toned-s1L8.png' }],
      paperRGB: TONED_PAPER,
      pigments: PIGMENTS,
      sheetWidthMm: 96,
      washBrushMm: 5,
      washKitMm: KIT,
      drawingMedium: 'none',
    });
  } finally {
    console.log = log;
  }
  assert.equal(plan.summary.reading.tonedPaper, true);
  assert.equal(plan.protectedCells[8 * w + 8], 1, 'true white in s1 is reserved');
  assert.equal(plan.protectedCells[60 * w + 60], 0, 'toned-paper warm midtone in s1 is NOT reserved as bare paper');
});

test('a dark connected region on a white surround produces a wash', () => {
  const w = 96, h = 96;
  const testPigs = ['cadred', 'hansa', 'cerulean', 'rose'].map(key => boxPigment(BOX.find(p => p.key === key)));
  const s1 = makeRgb(w, h, (x, y) => {
    if (x >= 25 && x < 70 && y >= 25 && y < 70) return [59, 77, 107]; // dark region
    return [255, 255, 255];
  });
  const thingIds = new Uint8Array(w * h);
  for (let y = 25; y < 70; y++) for (let x = 25; x < 70; x++) thingIds[y * w + x] = 1;
  const thingMasks = { width: w, height: h, ids: thingIds, names: ['region'], kinds: ['other'] };
  const log = console.log; console.log = () => {};
  let plan;
  try {
    plan = planCoarseWashes({
      k: testPigs.length, w, h,
      studies: [{ rgb: s1, file: 'synthetic-s1.png' }],
      paperRGB: PAPER, pigments: testPigs, sheetWidthMm: 96,
      washBrushMm: 5, washKitMm: KIT, drawn: true, drawingMedium: 'ink', thingMasks,
    });
  } finally { console.log = log; }
  assert.ok(plan.instructions.length >= 1, 'dark region must produce wash passages');
  assert.ok(plan.summary.paintedShare > 0.14, `region must be painted (got ${plan.summary.paintedShare})`);
});

test('a named form cannot cut a silhouette out of the paper in a single study', () => {
  const w = 80, h = 60;
  const rgb = makeRgb(w, h, (_, y) => y < 40 ? [235, 235, 235] : [108, 122, 140]);
  const read = left => {
    const ids = Uint8Array.from({ length: w * h }, (_, i) => {
      const x = i % w, y = Math.floor(i / w);
      return x >= left && x < left + 18 && y >= 6 && y < 30 ? 1 : 0;
    });
    return planCoarseWashes({
      w, h, studies: [{ rgb: rgb.slice(), file: 'pale.png' }], paperRGB: PAPER,
      pigments: PIGMENTS, k: PIGMENTS.length, sheetWidthMm: 60, washBrushMm: 5, washKitMm: KIT,
      thingMasks: left ? { width: w, height: h, ids, names: ['area'] } : null,
    });
  };
  const plain = read(0);
  assert.ok(plain.protectedCells[0] && !plain.protectedCells[w * h - 1]);
  for (const left of [6, 48]) {
    const labeled = read(left);
    assert.ok(labeled.summary.namedForms);
    assert.equal(labeled.summary.reserve.sha256, plain.summary.reserve.sha256);
    assert.deepEqual(labeled.protectedCells, plain.protectedCells);
  }
});

test('reserve measurement is single, named, repeatable, and separates bare paper from pale painted tones', () => {
  const w = 100, h = 100;
  // The finer study keeps 4% paper and tints the remainder of the pale opening region.
  const s1 = makeRgb(w, h, (_x, y) => (y < 8 ? [255, 255, 255] : y < 28 ? [248, 248, 248] : [100, 100, 100]));
  const s4 = makeRgb(w, h, (_x, y) => (y < 4 ? [255, 255, 255] : y < 28 ? [185, 210, 238] : [100, 100, 100]));
  const thingIds = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) thingIds[y * w + x] = y < 28 ? 1 : 2;
  const thingMasks = { width: w, height: h, ids: thingIds, names: ['sky', 'wall'], kinds: ['sky', 'wall'] };
  const runOnce = () => {
    const log = console.log; console.log = () => {};
    try {
      return planCoarseWashes({
        k: PIGMENTS.length, w, h,
        studies: [{ rgb: s1, file: 'example-study_1.png' }, { rgb: s4, file: 'example-study_3.png' }],
        paperRGB: [255, 255, 255], pigments: PIGMENTS, sheetWidthMm: 100,
        washBrushMm: 5, washKitMm: KIT, drawingMedium: 'pencil', thingMasks, glazes: false,
      }).summary;
    } finally { console.log = log; }
  };
  const sA = runOnce(), sB = runOnce();
  assert.deepEqual(sA.reading, sB.reading, 'repeated runs produce identical painting readings');
  assert.equal(sA.reserve.name, 'planned-reserve-mask');
  assert.deepEqual(sA.reserve, sA.reading.reserve, 'summary and reading expose one identical named reserve measurement');
  assert.equal(sA.reservedShare, sA.reserve.share, 'reservedShare mirrors the single named reserve measurement');
  assert.equal(sA.reading.s1PaperShare, undefined, 'no competing raw s1 reserve field');
  assert.equal(sA.reading.paperShare, undefined, 'no competing paperShare field');
  assert.ok(Math.abs(sA.reserve.share - 0.04) < 0.005, `only the stack-confirmed paper band is reserved (got ${sA.reserve.share})`);
});

test('Slice 2 glazes: selects s2 when present, else s1 residual + s3/s4 agreed shadows; rejects thin edge rings and runs strictly after Slice 1', () => {
  assert.equal(selectGlazeStudies([{ file: 'a-s1.png' }, { file: 'a-s2.png' }, { file: 'a-s4.png' }], 0).s2Study.file, 'a-s2.png');
  const noS2 = selectGlazeStudies([{ file: 'a-s3.png' }, { file: 'a-s1.png' }, { file: 'a-s4.png' }], 1);
  assert.equal(noS2.s2Study, null);
  assert.equal(noS2.s3Study.file, 'a-s3.png');
  assert.equal(noS2.s4Study.file, 'a-s4.png');

  const w = 120, h = 120;
  // s1: pale sunlit stone wall (y>=20) under white sky
  const s1 = makeRgb(w, h, (x, y) => (y < 20 ? [255, 255, 255] : [220, 200, 170]));
  // s2: adds a broad cast shadow mass (x: 40..90, y: 40..95) PLUS a 1px thin outline ring (x=15..16)
  const s2 = makeRgb(w, h, (x, y) => {
    if (y < 20) return [255, 255, 255];
    if (x >= 40 && x < 90 && y >= 40 && y < 95) return [110, 95, 85];
    if (x === 15 && y >= 30 && y < 100) return [80, 70, 65]; // 1px thin outline ring -> must NOT become a glaze
    return [220, 200, 170];
  });
  const log = console.log; console.log = () => {};
  let plan;
  try {
    plan = planCoarseWashes({
      k: PIGMENTS.length, w, h,
      studies: [{ rgb: s1, file: 'test-study_1.png' }, { rgb: s2, file: 'test-study_2.png', level: 'study_2' }],
      paperRGB: PAPER, pigments: PIGMENTS, sheetWidthMm: 120,
      washBrushMm: 5, washKitMm: KIT, drawingMedium: 'pencil',
    });
  } finally { console.log = log; }

  assert.equal(plan.summary.slice, 2);
  assert.ok(plan.summary.glazeStats.glazes >= 1, 'broad shadow mass planned as Slice 2 glaze');
  assert.ok(plan.summary.coatStats.maxCoats <= MAX_COATS_SLICE2);
  // Every glaze layer must sit strictly AFTER all Slice 1 first-wash layers
  let seenGlaze = false;
  for (const layer of plan.layers) {
    const hasGlaze = layer.shapes.some(sh => sh._valuePlan.kind === 'glaze');
    const hasFirst = layer.shapes.some(sh => sh._valuePlan.kind === 'first wash');
    assert.ok(!(hasGlaze && hasFirst), 'glaze and first wash never share one wet bin');
    if (hasGlaze) seenGlaze = true;
    if (seenGlaze) assert.ok(!hasFirst, 'no first wash may follow a glaze bin');
  }
  // Thin 1px outline ring at x=15 must NOT produce a glaze passage there
  const glazePolys = plan.instructions.filter(ins => ins.kind === 'glaze');
  assert.ok(glazePolys.every(ins => ins.outline.every(l => l.points.every(pt => pt[0] > 25))), '1px thin outline ring rejected by morphological opening');
});


test('a full-palette fit failure identifies its wash instead of silently dropping it', () => {
  const w = 48, h = 48;
  const rgb = makeRgb(w, h, (x, y) => x >= 12 && x < 36 && y >= 12 && y < 36 ? [40, 40, 40] : [255, 255, 255]);
  const transparent = [{ K: [0, 0, 0], S: [0, 0, 0], rho: .05, omega: 1.4, gamma: 0 }];
  const log = console.log; console.log = () => {};
  try {
    assert.throws(() => planCoarseWashes({
      k: 1, w, h, studies: [{ rgb, file: 'synthetic.png' }], paperRGB: PAPER,
      pigments: transparent, sheetWidthMm: 48, washBrushMm: 5, washKitMm: KIT, glazes: false,
    }), /wash region \d+: unreachable value/);
  } finally { console.log = log; }
});

test('a dry step between two study washes reaches the native painter edge lists', () => {
  const w = 80, h = 48;
  const rgb = makeRgb(w, h, x => x < w / 2 ? [180, 180, 190] : [85, 85, 100]);
  const plan = planCoarseWashes({ k: PIGMENTS.length, pigments: PIGMENTS, w, h,
    studies: [{ file: 's1.png', rgb }, { file: 's3.png', rgb }], rgb, glazes: false,
    sheetWidthMm: 40, washBrushMm: 5, washKitMm: [5, 2] });
  const washes = plan.instructions.filter(i => i.kind === 'first wash' || i.kind === 'wash over');
  assert.ok(washes.length >= 2);
  assert.ok(washes.every(i => i.edges.hardCells.some(q => Math.abs(q % w - w / 2) <= 2)));
});

test('a prepared opening drawing changes the booked wash mass with line weight and coverage', () => {
  const w = 48, h = 48, rgb = makeRgb(w, h, () => [150, 150, 150]);
  const strokes = Array.from({ length: 12 }, (_, i) => ({ seq: i, dark: 0.7, medium: 'ink',
    outline: [[[0, i * 4], [48, i * 4], [48, i * 4 + 2], [0, i * 4 + 2]]] }));
  const plan = (strokes, drawingMedium = 'ink') => planCoarseWashes({
    k: 1, w, h, sheetWidthMm: 48, studies: [{ file: 's1.png', rgb }, { file: 's3.png', rgb }],
    pigments: [{ K: [.5, .5, .5], S: [.02, .02, .02] }], paperRGB: PAPER, washBrushMm: 5,
    drawingMedium, preparedDrawing: { chosen: 'synthetic hatching', medium: 'ink', sheetMm: 48, strokes },
    drawingInk: { K: [.62, .62, .62], S: [.02, .02, .02] }, glazes: false,
  }).instructions.reduce((sum, q) => sum + q.plannedPigmentMass, 0);
  const clear = plan([]);
  assert.equal(plan(strokes, 'none'), clear);
  assert.ok(plan(strokes) < plan(strokes.slice(0, 6)));
  assert.ok(plan(strokes) < plan(strokes.map(s => ({ ...s, dark: .3 }))));
  assert.ok(plan(strokes.slice(0, 6)) < clear);
});

function hashArray(arr) {
  return crypto.createHash('sha256').update(Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength)).digest('hex');
}

function planDecisionSnapshot(plan) {
  return {
    reading: plan.summary.reading,
    reservedShare: plan.summary.reservedShare,
    reserve: plan.summary.reserve ?? null,
    paintedShare: plan.summary.paintedShare,
    hierarchy: plan.summary.hierarchy,
    coatStats: plan.summary.coatStats,
    stages: plan.summary.stages,
    washesByStage: plan.summary.washesByStage,
    mixesCount: plan.summary.mixes,
    washesCount: plan.summary.washes,
    binsCount: plan.summary.bins,
    plannedStrokes: plan.summary.plannedStrokes,
    unreachableMixes: plan.summary.unreachableMixes,
    planGrid: plan.summary.planGrid,
    protectedCellsSha: hashArray(plan.protectedCells),
    regions: {
      labelsSha: hashArray(plan.regions.labels),
      regions: plan.regions.regions,
    },
    mixes: plan.mixes,
    layers: plan.layers.map(l => ({
      value: l.value,
      pigment: l.pigment,
      mixIndex: l.mixIndex,
      mixId: l.mixId,
      mix: l.mix,
      amount: l.amount,
      area: l.area,
      _keepWet: l._keepWet,
      _order: l._order,
      _valuePhase: l._valuePhase,
      shapes: l.shapes.map(sh => ({
        id: sh.id,
        idsSha: hashArray(sh.ids),
        box: sh.box,
        area: sh.area,
        amount: sh.amount,
        mix: sh.mix,
        _plane: sh._plane ?? null,
        firstWash: sh.firstWash,
        dryAfter: sh.dryAfter,
        _dampCharge: sh._dampCharge ?? null,
      })),
    })),
    // Descriptive form membership is attached after compilation. Keep every
    // material and geometry field in the renaming comparison.
    instructions: plan.instructions.map(({ forms, ...decision }) => decision),
    polygons: plan.polygons,
  };
}

test('full-plan renaming invariance: renaming or omitting form kinds does not change any wash plan decision', () => {
  const w = 120, h = 120;
  const s1 = makeRgb(w, h, (x, y) => {
    if (y < 20 && x < 70) return [255, 255, 255]; // bare paper band
    if (y < 50) {
      const t = y / 49;
      return [120 + 110 * t, 150 + 85 * t, 205 + 35 * t]; // graded upper band
    }
    if (y < 85 && x < 75) {
      const d2 = ((x - 36) / 12) ** 2 + ((y - 68) / 10) ** 2;
      const blush = Math.exp(-d2);
      return [234 - 28 * blush, 212 - 70 * blush, 194 - 66 * blush]; // soft interior shift
    }
    if (y < 85) return [42, 36, 34]; // crisp dark mass
    if (x >= 45 && x < 70 && y >= 94 && y < 112) return [52, 60, 76]; // dark embedded rectangle
    return [145, 175, 200]; // lower band
  });
  const s4 = makeRgb(w, h, (x, y) => {
    if (y < 10 && x < 70) return [255, 255, 255];
    if (y < 20 && x < 70) return [190, 212, 236];
    const i = (y * w + x) * 3;
    return [s1[i], s1[i + 1], s1[i + 2]];
  });

  const ids = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let fid = 5;
    if (y < 50) fid = 1;
    else if (y < 85 && x < 75) fid = 2;
    else if (y < 85) fid = 3;
    else if (x >= 45 && x < 70 && y >= 94 && y < 112) fid = 4;
    ids[y * w + x] = fid;
  }

  const labelSets = [
    { names: ['sky', 'face', 'hair', 'window', 'water'], kinds: ['sky', 'face', 'hair', 'window', 'water'] },
    { names: ['a', 'b', 'c', 'd', 'e'], kinds: ['other', 'other', 'other', 'other', 'other'] },
    { names: ['wall', 'water', 'sky', 'foliage', 'roof'], kinds: ['wall', 'water', 'sky', 'foliage', 'roof'] },
  ];

  for (const drawingMedium of ['none', 'pencil', 'ink']) {
    const run = thingMasks => {
      const log = console.log; console.log = () => {};
      try {
        return planDecisionSnapshot(planCoarseWashes({
          k: PIGMENTS.length,
          w, h,
          studies: [
            { rgb: s1, file: 'inv-study-s1L8.png' },
            { rgb: s4, file: 'inv-study-s4L8.png' },
          ],
          paperRGB: PAPER,
          pigments: PIGMENTS,
          sheetWidthMm: 120,
          washBrushMm: 5,
          washKitMm: KIT,
          drawn: drawingMedium === 'ink',
          drawingMedium,
          thingMasks,
          glazes: true,
        }));
      } finally { console.log = log; }
    };

    const baseline = run({ width: w, height: h, ids, ...labelSets[0] });
    for (const alt of labelSets.slice(1)) {
      const renamed = run({ width: w, height: h, ids, ...alt });
      assert.ok(isDeepStrictEqual(renamed, baseline), `plan changed under form renaming (${drawingMedium}, ${alt.kinds.join(',')})`);
    }
    const noMasks = run(null);
    assert.ok(isDeepStrictEqual(noMasks, baseline), `plan changed when thingMasks omitted (${drawingMedium})`);
  }
});

test('a lost transition carries one measured passage through more than three adjacent washes', () => {
  const w = 100, h = 24;
  const study = makeRgb(w, h, x => {
    const v = 60 + 30 * Math.floor(x / 20);
    return [v, v, v];
  });
  const finerStudy = makeRgb(w, h, () => [120, 120, 120]);
  const options = {
    k: PIGMENTS.length, w, h, pigments: PIGMENTS,
    studies: [{ rgb: study, file: 's1.png' }, { rgb: finerStudy, file: 's4.png' }],
    sheetWidthMm: 100, washBrushMm: 5, washKitMm: [5, 2], glazes: false,
  };
  assert.throws(() => planCoarseWashes({ ...options, boundaryReference: finerStudy }), /registered study/);
  const plan = planCoarseWashes(options);
  const washes = plan.instructions.filter(q => q.kind === 'first wash');
  assert.equal(washes.length, 5);
  assert.equal(new Set(washes.map(q => q.continuityRegionId)).size, 1);
  assert.ok(washes.every(q => q.edges.boundaries.some(b => b.kind === 'lost')));
});

test('a centred pale remnant deposits pigment at native sheet density', async()=>{
  const {shapeGeometry,markFor}=await import('../washes/marks-index.mjs');
  const {representativeMark}=await import('../washes/mark-swatch.mjs');
  const {createSwatchCalibration}=await import('../../painter/calibration.mjs');
  const {DEFAULTS}=await import('../../physics/sheet.mjs');
  const pigment={K:[.35,.49,.66],S:[.02,.02,.02],rho:.05,omega:1.4,gamma:0},w=1112,mm=.26;
  const swatches=createSwatchCalibration({PIGS:[pigment],O:DEFAULTS,PAPER_OPTS:{mmPerCell:mm,scale:1,seed:5,coldPress:{mmPerCell:mm}},GCHUNK:24,BRUSH:8,FINAL_W:w,UPRIGHT:false,WASH_FLAT_SPLAY:.03,NATIVE_PAINT_MODE:{mode:'full'},PB:false,w,valuePlan:true,brush:{radius:8,flat:false},channels:1,options:{},CAL:{},STOCK_TECHNIQUES:[]});
  const T={name:'wet on dry',passes:1,water:.76,wetMix:.7,bridge:.92,bridgeSoft:3,intoWet:false};
  const centred=markFor(shapeGeometry([10*40+10],40,.751),{what:'',edge:'crisp',kit:[1.2,3,5],seed:410});
  const sample={...representativeMark(centred.strokes),native:true,washSample:true};
  const [reading]=swatches.scrapSwatches([{...T,sample}]);
  assert.ok(reading.plain.delivered>0&&Number.isFinite(reading.plain.delivered),'the centred physical gesture deposits pigment at sheet density');
});
