import test from 'node:test';
import assert from 'node:assert/strict';
import { MARK_SETTINGS, asMeasured, drawingMarks, edgeAsRidge, marksEdit } from './l4b-auto-marks.mjs';
import { CORRECT_SETTINGS, correctionsFrom, rgb2lab, lab2rgb } from './l4b-auto-correct.mjs';

const SHEET = { widthMm: 100, heightMm: 80, cellMm: 0.5 };
const LISTING = { of: 'test-plan', brushesMm: [1.2, 3, 5, 7, 10], sheet: { widthMm: 100, heightMm: 80 }, washes: [] };
const BUDGET = { controlAutoPlanned: 200, maxPaintStrokes: 400 };

function makeLabPlane(w, h, fn) {
  const n = w * h, L = new Float32Array(n), A = new Float32Array(n), B = new Float32Array(n);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [l, a, b] = fn(x, y);
      const i = y * w + x;
      L[i] = l; A[i] = a; B[i] = b;
    }
  }
  return { w, h, L, A, B };
}

function stepEdgeMark(id = 'e1') {
  // Moving up from y=65 to y=15 along x=50: left of travel is x < 50, right of travel is x > 50.
  return {
    id,
    kind: 'edge',
    polarity: 'dark',
    dark_side: 'right',
    path: [[50, 65], [50, 50], [50, 35], [50, 15]],
    width_mm: 0.6,
    length_mm: 50,
    rgb: lab2rgb([52, 0, 0]),
    dark_rgb: lab2rgb([52, 0, 0]),
    surround_rgb: lab2rgb([78, 0, 0]),
    contrast_de: 26,
    salience: 0.5,
  };
}

test('(a) synthetic wash step-edge (L*=78 to L*=52) skips Round 1 and emits 0 edge strokes when already met in proof', async () => {
  const w = 200, h = 160, k = w / SHEET.widthMm;
  const edge = stepEdgeMark('e1');
  const measured = new Map([
    ['e1', {
      dl: 26,
      dl_line: 0.4,
      edge_mm: 0.35,
      fwhm_mm: 99,
      on_rgb: lab2rgb([51.6, 0, 0]),
      light_rgb: lab2rgb([78, 0, 0]),
      dark_rgb: lab2rgb([52, 0, 0]),
    }],
  ]);
  const catalogue = { paper: { lab: [95, 0, 0] }, marks: [edge], drawing: [] };

  // Round 1 (corrections === null): step-edges are unconditionally skipped.
  const r1 = marksEdit({
    catalogue,
    listing: LISTING,
    washStrokes: 40,
    budget: BUDGET,
    sheet: SHEET,
    corrections: null,
    measured,
  });
  assert.equal(r1.counts.markStrokesWritten, 0);
  assert.equal(r1.counts.byKind.edge, 0);
  assert.equal(r1.edit.patch.length, 0);

  // Proof already meets the step-edge (L*=78 on x < 50, L*=52 on x >= 50).
  const T = makeLabPlane(w, h, x => (x / k < 50 ? [78, 0, 0] : [52, 0, 0]));
  const P = makeLabPlane(w, h, x => (x / k < 50 ? [78, 0, 0] : [52, 0, 0]));
  const mc = await correctionsFrom({
    labImages: { w, h, P, T },
    passes: [],
    catalogue,
    marks: [edge],
    sheet: SHEET,
    paperL: 95,
  });
  assert.equal(mc.edgeDeficit.has('e1'), false);

  const r2 = marksEdit({
    catalogue,
    listing: LISTING,
    washStrokes: 40,
    budget: BUDGET,
    sheet: SHEET,
    corrections: mc,
    measured,
  });
  assert.equal(r2.counts.markStrokesWritten, 0);
  assert.equal(r2.counts.byKind.edge, 0);
  assert.equal(r2.edit.patch.length, 0);

  // Even when cross-boundary contrast is < 0.65 because the light side darkened, emit 0 strokes if dark side is within S.markDeadbandL.
  const PdarkLight = makeLabPlane(w, h, x => (x / k < 50 ? [60, 0, 0] : [53.5, 0, 0]));
  const mcDeadband = await correctionsFrom({
    labImages: { w, h, P: PdarkLight, T },
    passes: [],
    catalogue,
    marks: [edge],
    sheet: SHEET,
    paperL: 95,
  });
  assert.equal(mcDeadband.edgeDeficit.has('e1'), false);
  const r2Deadband = marksEdit({
    catalogue,
    listing: LISTING,
    washStrokes: 40,
    budget: BUDGET,
    sheet: SHEET,
    corrections: mcDeadband,
    measured,
  });
  assert.equal(r2Deadband.counts.markStrokesWritten, 0);
});

test('(b) washed-out step-edge (P_dark_L = 66 vs T_dark_L = 52) emits an edgeAsRidge stroke aimed at L* ~ 52, not L* < 38', async () => {
  const w = 200, h = 160, k = w / SHEET.widthMm;
  const darkWashRgb = lab2rgb([52, 2, 6]);
  const lightWashRgb = lab2rgb([78, 0, 0]);
  const edge = {
    ...stepEdgeMark('e2'),
    rgb: lab2rgb([52, 2, 6]),
    dark_rgb: darkWashRgb,
    surround_rgb: lightWashRgb,
  };
  // Include a slightly darker boundary trough in on_rgb (dl_line < S.drawLineL) to verify dark_rgb calibration.
  const measured = new Map([
    ['e2', {
      dl: 28,
      dl_line: 2.0,
      edge_mm: 0.4,
      fwhm_mm: 99,
      on_rgb: lab2rgb([50, 2, 6]),
      light_rgb: lightWashRgb,
      dark_rgb: darkWashRgb,
    }],
  ]);
  const catalogue = { paper: { lab: [95, 0, 0] }, marks: [edge], drawing: [] };

  const T = makeLabPlane(w, h, x => (x / k < 50 ? [78, 0, 0] : [52, 2, 6]));
  const P = makeLabPlane(w, h, x => (x / k < 50 ? [78, 0, 0] : [66, 2, 6]));
  const mc = await correctionsFrom({
    labImages: { w, h, P, T },
    passes: [],
    catalogue,
    marks: [edge],
    sheet: SHEET,
    paperL: 95,
  });

  assert.equal(mc.edgeDeficit.has('e2'), true);
  const def = mc.edgeDeficit.get('e2');
  assert.ok(def.share < 0.65, `expected contrast share < 0.65, got ${def.share}`);
  assert.ok(def.darkErrL >= CORRECT_SETTINGS.markDeadbandL, `expected darkErrL >= ${CORRECT_SETTINGS.markDeadbandL}, got ${def.darkErrL}`);

  // believedAt returns dark wash on x > 50 and light wash on x <= 50; previously lumOf(b)/lumOf(light_rgb) squared darkness to L* < 38.
  const sampledX = [];
  const believedAt = x => {
    sampledX.push(x);
    return x > 50 ? darkWashRgb : lightWashRgb;
  };

  const r2 = marksEdit({
    catalogue,
    listing: LISTING,
    washStrokes: 40,
    budget: BUDGET,
    sheet: SHEET,
    corrections: mc,
    measured,
    believedAt,
  });

  assert.equal(r2.counts.byKind.edge, 1);
  assert.ok(r2.counts.markStrokesWritten >= 1);
  assert.equal(r2.edit.patch.length, 1);

  const passage = r2.edit.patch[0].own;
  const aimL = rgb2lab(...passage.colour)[0];
  assert.ok(aimL >= 50.5 && aimL <= 53.5, `expected step-edge aim L* ~ 52, got ${aimL.toFixed(2)}`);
  assert.ok(aimL >= 38 && passage.stage === 4, `step-edge trenched into stage 5 darks: L*=${aimL.toFixed(2)}, stage=${passage.stage}`);

  // Verify stroke geometry and believedAt sampling are both shifted onto the dark side (x > 50).
  const expectedShift = 50 + 0.6 * Math.max(MARK_SETTINGS.edgeWidthMm[0], Math.min(MARK_SETTINGS.edgeWidthMm[1], edge.width_mm));
  for (const st of passage.strokes) {
    for (const [px] of st.points) {
      assert.ok(Math.abs(px - expectedShift) < 0.15, `expected shifted x ~ ${expectedShift.toFixed(2)}, got ${px}`);
    }
  }
  assert.ok(sampledX.length > 0 && sampledX.every(x => x > 50.1), 'believedAt must be sampled along shifted dark-side path');

  // Verify cached measured.json entries without dark_rgb still reconstruct L* ~ 52 rather than trenching.
  const cachedMeasured = new Map([
    ['e2', {
      dl: 27.8,
      dl_line: 1.8,
      edge_mm: 0.4,
      fwhm_mm: 99,
      on_rgb: lab2rgb([50.2, 2, 6]),
      light_rgb: lightWashRgb,
    }],
  ]);
  const r2Cached = marksEdit({
    catalogue,
    listing: LISTING,
    washStrokes: 40,
    budget: BUDGET,
    sheet: SHEET,
    corrections: mc,
    measured: cachedMeasured,
    believedAt,
  });
  const cachedL = rgb2lab(...r2Cached.edit.patch[0].own.colour)[0];
  assert.ok(cachedL >= 50.5 && cachedL <= 53.5, `expected cached step-edge aim L* ~ 52, got ${cachedL.toFixed(2)}`);
});

test('(c) true ridge (L*=35 between L*=70 and L*=55 sides) is written in Round 1', () => {
  const ridgeRgb = lab2rgb([35, 0, 0]);
  const lightSideRgb = lab2rgb([70, 0, 0]);
  const darkSideRgb = lab2rgb([55, 0, 0]);

  // Case 1: catalogued boundary mark with dark_side set, where measurement finds a true dark line (dl_line = 20 >= S.drawLineL).
  const boundaryLine = {
    id: 'm_line',
    kind: 'edge',
    polarity: 'dark',
    dark_side: 'right',
    path: [[50, 65], [50, 45], [50, 25], [50, 15]],
    width_mm: 0.65,
    length_mm: 50,
    rgb: darkSideRgb,
    surround_rgb: lightSideRgb,
    contrast_de: 35,
    salience: 0.6,
  };
  const gLine = {
    dl: 35,
    dl_line: 20,
    edge_mm: 0.35,
    fwhm_mm: 0.65,
    on_rgb: ridgeRgb,
    light_rgb: lightSideRgb,
    dark_rgb: darkSideRgb,
  };
  const promoted = asMeasured(boundaryLine, gLine);
  assert.ok(promoted);
  assert.equal(promoted.kind, 'ridge');
  assert.equal(promoted.dark_side, undefined);
  assert.ok(Math.abs(rgb2lab(...promoted.rgb)[0] - 35) < 1.5);

  const r1Measured = marksEdit({
    catalogue: { paper: { lab: [95, 0, 0] }, marks: [boundaryLine], drawing: [] },
    listing: LISTING,
    washStrokes: 40,
    budget: BUDGET,
    sheet: SHEET,
    corrections: null,
    measured: new Map([['m_line', gLine]]),
  });
  assert.equal(r1Measured.counts.byKind.ridge, 1);
  assert.equal(r1Measured.counts.byKind.edge, 0);
  assert.ok(r1Measured.counts.markStrokesWritten >= 1);
  const st = r1Measured.edit.patch[0].own.strokes[0];
  for (const [px] of st.points) assert.ok(Math.abs(px - 50) < 0.05, `true ridge must stay on path x=50, got ${px}`);

  // Case 2: drawing contour read directly from synthetic original (L*=35 line between L*=70 and L*=55 sides).
  const colourAt = x => (Math.abs(x - 50) <= 0.25 ? ridgeRgb : x < 50 ? lightSideRgb : darkSideRgb);
  const drawingCat = {
    paper: { lab: [95, 0, 0] },
    marks: [],
    drawing: [{
      id: 'd_line',
      source: 'contour',
      dark_side: 'right',
      path: [[50, 65], [50, 40], [50, 15]],
      softness_mm: 0.5,
      length_mm: 50,
      contrast_de: 20,
      salience: 0.5,
    }],
  };
  const drawn = drawingMarks(drawingCat, colourAt);
  assert.equal(drawn.length, 1);
  assert.equal(drawn[0].kind, 'ridge');
  assert.equal(drawn[0].dark_side, undefined);
  assert.ok(drawn[0].dl_line >= MARK_SETTINGS.drawLineL);

  const r1Drawing = marksEdit({
    catalogue: drawingCat,
    listing: LISTING,
    washStrokes: 40,
    budget: BUDGET,
    sheet: SHEET,
    corrections: null,
    colourAt,
  });
  assert.ok(r1Drawing.counts.markStrokesWritten >= 1);
  assert.ok(r1Drawing.counts.drawingStrokes >= 1);
});

test('(d) identical grey marks over ochre vs blue-slate grounds split into distinct passages when k >= 2', () => {
  const greyRgb = lab2rgb([42, 0, 0]);
  // Identical L* = 62 so 4D [mLab, groundWeight * sLab[0]] had zero distance, requiring 6D ground a*, b* terms to split.
  const ochreRgb = lab2rgb([62, 12, 36]);
  const slateRgb = lab2rgb([62, -4, -22]);

  const marks = [
    { id: 'm1', kind: 'ridge', polarity: 'dark', path: [[15, 15], [45, 15]], width_mm: 1.0, length_mm: 30, rgb: greyRgb, surround_rgb: ochreRgb, contrast_de: 22, salience: 0.5 },
    { id: 'm2', kind: 'ridge', polarity: 'dark', path: [[15, 65], [45, 65]], width_mm: 1.0, length_mm: 30, rgb: greyRgb, surround_rgb: slateRgb, contrast_de: 22, salience: 0.5 },
    { id: 'm3', kind: 'ridge', polarity: 'dark', path: [[55, 25], [85, 25]], width_mm: 1.0, length_mm: 30, rgb: greyRgb, surround_rgb: ochreRgb, contrast_de: 22, salience: 0.5 },
    { id: 'm4', kind: 'ridge', polarity: 'dark', path: [[55, 55], [85, 55]], width_mm: 1.0, length_mm: 30, rgb: greyRgb, surround_rgb: slateRgb, contrast_de: 22, salience: 0.5 },
  ];

  for (const mixesPerSitting of [2, MARK_SETTINGS.mixesPerSitting]) {
    const res = marksEdit({
      catalogue: { paper: { lab: [95, 0, 0] }, marks, drawing: [] },
      listing: LISTING,
      washStrokes: 40,
      budget: BUDGET,
      sheet: SHEET,
      settings: { ...MARK_SETTINGS, mixesPerSitting },
    });
    assert.equal(res.counts.passages, 2, `expected 2 passages for mixesPerSitting=${mixesPerSitting}, got ${res.counts.passages}`);
    const groups = res.edit.patch.map(op => op.own.strokes.map(st => st.points[0][1]));
    for (const ys of groups) {
      assert.equal(ys.length, 2);
      const allOchre = ys.every(y => y <= 30);
      const allSlate = ys.every(y => y >= 50);
      assert.ok(allOchre || allSlate, `warm and cool ground marks mixed in one passage: ys=${JSON.stringify(ys)}`);
    }
  }
});

test('edgeAsRidge clamps L* >= L*(dark_rgb) prior to proof feedback', () => {
  const darkRgb = lab2rgb([54, 4, 10]);
  const darkerTrough = lab2rgb([36, 4, 10]);
  const shifted = edgeAsRidge(
    { id: 'e3', kind: 'edge', dark_side: 'left', path: [[20, 10], [20, 40]], width_mm: 0.8, rgb: darkerTrough, dark_rgb: darkRgb },
    { ...MARK_SETTINGS, edgeDarken: 0.8 }
  );
  assert.ok(rgb2lab(...shifted.rgb)[0] >= rgb2lab(...darkRgb)[0] - 0.5);
});

test('admitted step-edges sample ground_rgb along shifted dark-side path and split warm vs cool dark grounds', () => {
  const greyDark = lab2rgb([50, 0, 0]);
  const lightSide = lab2rgb([80, 0, 0]);
  const ochreDark = lab2rgb([56, 12, 34]);
  const slateDark = lab2rgb([56, -4, -22]);

  const edges = [
    { id: 'ew', kind: 'edge', polarity: 'dark', dark_side: 'right', path: [[30, 35], [30, 10]], width_mm: 0.7, length_mm: 25, rgb: greyDark, dark_rgb: greyDark, surround_rgb: lightSide, contrast_de: 28, salience: 0.5 },
    { id: 'ec', kind: 'edge', polarity: 'dark', dark_side: 'right', path: [[70, 70], [70, 45]], width_mm: 0.7, length_mm: 25, rgb: greyDark, dark_rgb: greyDark, surround_rgb: lightSide, contrast_de: 28, salience: 0.5 },
  ];
  const corrections = {
    edgeDeficit: new Map([
      ['ew', { want: 30, got: 10, darkErrL: 16, tDarkL: 50, pDarkL: 66 }],
      ['ec', { want: 30, got: 10, darkErrL: 16, tDarkL: 50, pDarkL: 66 }],
    ]),
    markAim: new Map(),
  };
  // On the light side (x < 30 or x < 70) return neutral lightSide; only on the shifted dark side (x > 30 / x > 70) return warm vs cool ground.
  const believedAt = (x, y) => {
    if (y < 40) return x > 30 ? ochreDark : lightSide;
    return x > 70 ? slateDark : lightSide;
  };
  const res = marksEdit({
    catalogue: { paper: { lab: [95, 0, 0] }, marks: edges, drawing: [] },
    listing: LISTING,
    washStrokes: 40,
    budget: BUDGET,
    sheet: SHEET,
    corrections,
    believedAt,
    settings: { ...MARK_SETTINGS, mixesPerSitting: 2 },
  });
  assert.equal(res.counts.passages, 2);
});
