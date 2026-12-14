import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makePaper } from './paper.mjs';
import { createSheet, deposit, step, dry, layersOf, totals, DEFAULTS } from './sheet.mjs';
import { createBrush } from './brush.mjs';
import { liftStroke, looseLiftShare, driedLiftShare } from './lift.mjs';

const ULTRA = { K: [0.46, 0.34, 0.04], S: [0.02, 0.02, 0.02], rho: 0.047, omega: 0.5, gamma: 0.85, floc: 0.3, dUm: 2, rhoP: 2350 };
const PHTHALO = { K: [0.49, 0.14, 0.03], S: [0.02, 0.02, 0.02], rho: 0.032, omega: 20, gamma: 0, dUm: 0.08, rhoP: 1500 };
const INK = { K: [0.55, 0.55, 0.55], S: [0.01, 0.01, 0.01], rho: 0.05, omega: 100, gamma: 0 };

test('liftability follows pigment staining resistance and spares waterproof ink', () => {
  assert.ok(looseLiftShare(0.5) > 0.9, 'non-staining loose deposit lifts >90%');
  assert.ok(looseLiftShare(20) < looseLiftShare(0.5), 'staining pigment resists loose lift more than non-staining');
  assert.ok(driedLiftShare(0.5) > 0.32 && driedLiftShare(0.5) < 0.45, 'single-pass dried non-staining lift is realistic (~35-42%)');
  assert.ok(driedLiftShare(20) < 0.10, 'single-pass dried staining lift stays below 10%');
  assert.equal(looseLiftShare(60), 0);
  assert.equal(driedLiftShare(100), 0);
});

test('liftStroke lifts both suspended G and settled valley deposit D cleanly from a wet granulating wash', () => {
  const paper = makePaper(80, 80, { relief: 'cold', seed: 19, mmPerCell: 0.25, coldPress: { mmPerCell: 0.25 } });
  const sheet = createSheet(paper, [ULTRA, INK]);
  for (let y = 12; y < 68; y++) for (let x = 12; x < 68; x++) {
    const i = y * 80 + x;
    sheet.s[i] = paper.capacity[i];
    deposit(sheet, i, 0.22, [2.0, 0]);
  }
  // Lay a waterproof ink line through the middle before settling
  for (let x = 20; x < 60; x++) sheet.D[1][40 * 80 + x] = 0.5;
  for (let t = 0; t < 25; t++) step(sheet, { ...DEFAULTS, dt: 0.5 });
  const inkBefore = totals(sheet).pig[1];

  // Verify real loose deposit D and suspended G accumulated before lifting
  let dCenterBefore = 0, gCenterBefore = 0;
  for (let x = 30; x < 50; x++) {
    dCenterBefore += sheet.D[0][40 * 80 + x];
    gCenterBefore += sheet.G[0][40 * 80 + x];
  }
  assert.ok(dCenterBefore > 0.05, `expected settled deposit D before lift, got ${dCenterBefore}`);

  const brush = createBrush({ model: 'section', flat: false, radius: 14, seed: 3 });
  const res = liftStroke(sheet, brush, [{ x: 24, y: 40, p: 0.9 }, { x: 56, y: 40, p: 0.9 }], { strength: 0.95, feather: 0.35 });
  assert.ok(res.cells > 100 && res.budgetWater > 0 && res.budgetMl > 0);
  assert.ok(res.waterLifted > 0 && res.saturation > 0 && res.saturation <= 1);

  let dCenterAfter = 0, gCenterAfter = 0;
  for (let x = 30; x < 50; x++) {
    dCenterAfter += sheet.D[0][40 * 80 + x];
    gCenterAfter += sheet.G[0][40 * 80 + x];
  }
  assert.ok(dCenterAfter < dCenterBefore * 0.28, `loose valley deposit D must lift cleanly (${dCenterAfter} vs ${dCenterBefore})`);
  assert.ok(gCenterAfter < gCenterBefore * 0.25, `suspended G at center must lift cleanly (${gCenterAfter} vs ${gCenterBefore})`);
  // Waterproof ink is completely untouched
  assert.equal(totals(sheet).pig[1], inkBefore, 'waterproof ink must not be lifted');
});

test('liftStroke obeys finite brush capacity: saturates along long wet strokes, weakens, and redeposits carried pigment', () => {
  const paper = makePaper(140, 50, { relief: 'cold', seed: 5, mmPerCell: 0.25, coldPress: { mmPerCell: 0.25 } });
  const sheet = createSheet(paper, [ULTRA]);
  // Left half loaded with blue wash; right half clean wet water (to test dirty-brush redeposit after saturation!)
  for (let y = 8; y < 42; y++) for (let x = 8; x < 132; x++) {
    const i = y * 140 + x;
    sheet.s[i] = paper.capacity[i];
    deposit(sheet, i, 0.24, [x < 80 ? 2.5 : 0]);
  }
  const massStart = totals(sheet).pig[0];
  // Small brush with tight explicit water capacity (0.008 ml -> saturates partway across the 110-cell stroke!)
  const smallBrush = createBrush({ model: 'section', flat: false, radius: 6, seed: 7 });
  const res = liftStroke(sheet, smallBrush, [{ x: 14, y: 25, p: 0.95 }, { x: 124, y: 25, p: 0.95 }], {
    strength: 0.95, feather: 0.25, waterMl: 0.008,
  });

  // Verify asymptotic capacity saturation and exact mass conservation (sheet + brush)
  assert.ok(res.saturation >= 0.90, `small brush must saturate on long wet stroke (saturation=${res.saturation.toFixed(3)})`);
  const massEnd = totals(sheet).pig[0];
  assert.ok(Math.abs((massEnd + res.carriedPigment[0]) - massStart) < 1e-4, `total pigment across sheet + brush must be conserved (diff=${Math.abs((massEnd + res.carriedPigment[0]) - massStart)})`);

  // Early segment (x=18..30) lifts far more than late pigmented segment (x=66..78) after brush fills up
  let early = 0, late = 0, cleanZoneGain = 0;
  for (let x = 18; x < 30; x++) early += sheet.G[0][25 * 140 + x] + sheet.D[0][25 * 140 + x];
  for (let x = 66; x < 78; x++) late += sheet.G[0][25 * 140 + x] + sheet.D[0][25 * 140 + x];
  for (let x = 86; x < 118; x++) cleanZoneGain += sheet.G[0][25 * 140 + x];
  assert.ok(early < late * 0.55, `early stroke lifts much stronger than saturated tail (early=${early.toFixed(3)} vs late=${late.toFixed(3)})`);
  assert.ok(res.pigmentRedeposited[0] > 0 && cleanZoneGain > 0, `saturated dirty brush redeposits carried pigment into clean wet film (${cleanZoneGain.toFixed(4)})`);
});

test('liftStroke on dried wash lifts realistically per pass, compounds across blotted passes, and feathers smoothly', () => {
  const paper = makePaper(80, 80, { relief: 'cold', seed: 7, mmPerCell: 0.25, coldPress: { mmPerCell: 0.25 } });
  const sheet = createSheet(paper, [ULTRA, PHTHALO]);
  for (let y = 12; y < 68; y++) for (let x = 12; x < 68; x++) {
    const i = y * 80 + x;
    deposit(sheet, i, 0.16, [1.5, 1.5]);
  }
  dry(sheet, 200000, DEFAULTS, { levelMax: 150, dt: 10, analyticTail: true });
  const layers = layersOf(sheet);
  assert.ok(layers.length >= 1, 'wash must have fixed into a dried layer');
  const uBefore = layers[0][0][40 * 80 + 40];
  const pBefore = layers[0][1][40 * 80 + 40];

  const brush = createBrush({ model: 'section', flat: false, radius: 14, seed: 4 });
  liftStroke(sheet, brush, [{ x: 24, y: 40, p: 0.9 }, { x: 56, y: 40, p: 0.9 }], { strength: 0.95, feather: 0.45 });

  const uAfter1 = layersOf(sheet)[0][0][40 * 80 + 40];
  const pAfter1 = layersOf(sheet)[0][1][40 * 80 + 40];
  const uShare1 = 1 - uAfter1 / uBefore;
  const pShare1 = 1 - pAfter1 / pBefore;
  assert.ok(uShare1 > 0.25 && uShare1 < 0.48, `single dried pass lifts ~30-42% of ultramarine (got ${(uShare1 * 100).toFixed(1)}%)`);
  assert.ok(pShare1 < 0.10, `staining phthalo resists dried lift (<10%, got ${(pShare1 * 100).toFixed(1)}%)`);
  assert.ok(uShare1 > pShare1 * 3, 'non-staining lifts far more than staining');

  // Second freshly blotted pass lifts further
  liftStroke(sheet, brush, [{ x: 24, y: 40, p: 0.9 }, { x: 56, y: 40, p: 0.9 }], { strength: 0.95, feather: 0.45 });
  const uAfter2 = layersOf(sheet)[0][0][40 * 80 + 40];
  assert.ok(uAfter2 < uAfter1 * 0.78, `second blotted pass lifts further (${uAfter2.toFixed(3)} vs ${uAfter1.toFixed(3)})`);

  // Feathered edge: row-averaged pigment increases smoothly from stroke center (y=40) to edge (y=52) to outside (y=60)
  const rowMean = y => {
    let s = 0;
    for (let x = 28; x <= 52; x++) s += layersOf(sheet)[0][0][y * 80 + x];
    return s / 25;
  };
  const c0 = rowMean(40), cMid = rowMean(52), cOut = rowMean(60);
  assert.ok(c0 < cMid && cMid < cOut, `lifted edge must feather monotonically (${c0.toFixed(3)} < ${cMid.toFixed(3)} < ${cOut.toFixed(3)})`);
});

test('draining a wet film below wetEps settles residual G into D with zero stranded pigment', () => {
  const paper = makePaper(48, 48, { seed: 9, mmPerCell: 0.25 });
  const sheet = createSheet(paper, [ULTRA, PHTHALO]);
  // Thin wet film (W = 0.02 mm) with suspended pigment so a firm damp-brush pass drains W <= wetEps (M -> 0)
  for (let y = 10; y < 38; y++) for (let x = 10; x < 38; x++) {
    deposit(sheet, y * 48 + x, 0.02, [0.08, 0.08]);
  }
  const brush = createBrush({ model: 'section', flat: false, radius: 10, seed: 11 });
  liftStroke(sheet, brush, [{ x: 16, y: 24, p: 1.0 }, { x: 32, y: 24, p: 1.0 }], { strength: 1.0, feather: 0.35 });

  let driedCells = 0;
  for (let i = 0; i < sheet.n; i++) {
    if (!sheet.M[i]) {
      if (sheet.D[0][i] > 0 || sheet.D[1][i] > 0) driedCells++;
      assert.equal(sheet.G[0][i], 0, `cell ${i}: M=0 must not strand ultramarine in G`);
      assert.equal(sheet.G[1][i], 0, `cell ${i}: M=0 must not strand phthalo in G`);
    }
  }
  assert.ok(driedCells > 20, `lift must have drained surface film to M=0 on >20 cells (got ${driedCells})`);
  const beforeDry = totals(sheet).pig.reduce((a, b) => a + b, 0);
  dry(sheet, 200000, DEFAULTS, { levelMax: 100, dt: 10, analyticTail: true });
  const afterDry = totals(sheet).pig.reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(afterDry - beforeDry) < 1e-3 * beforeDry, `mass must survive dry() (${afterDry.toFixed(4)} vs ${beforeDry.toFixed(4)})`);
});
