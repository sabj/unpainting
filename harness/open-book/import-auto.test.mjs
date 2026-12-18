import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { BOX, physicalPigment } from '../../src/palette/box.mjs';
import { renderLayers } from '../../src/physics/km.mjs';
import { labOf } from '../../src/palette/colour.mjs';
import { planScriptWashes } from '../../src/planner/script/script-washes.mjs';
import { levelOf, BENCHMARK_LEVELS } from '../levels.mjs';
import { checkWithheld } from '../level4.mjs';
import { levelBlock } from '../brief.mjs';

import {
  assertOpenBookLevel,
  catalogAutoWashes,
  filmRgbFromMix,
  labFromRgb,
  simulateScriptMix,
  simplifyStrokePoints,
  importAutoToScript,
} from './import-auto-core.mjs';
import {
  extractAutoSource,
  verifyImportedScript,
} from './auto-source.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

function makeSyntheticPlan({ w = 180, h = 120, sheetWidthMm = 240 } = {}) {
  const cellMm = sheetWidthMm / w;
  const n = w * h;
  const paints = ['ultramarine', 'sienna', 'hansa'];

  const makeBoxShape = (x0Mm, y0Mm, x1Mm, y1Mm, idVal = 1) => {
    const ids = new Uint8Array(n);
    const x0 = Math.max(0, Math.floor(x0Mm / cellMm));
    const y0 = Math.max(0, Math.floor(y0Mm / cellMm));
    const x1 = Math.min(w - 1, Math.floor(x1Mm / cellMm));
    const y1 = Math.min(h - 1, Math.floor(y1Mm / cellMm));
    let area = 0;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        ids[y * w + x] = idVal;
        area++;
      }
    }
    return { ids, id: idVal, box: { x0, y0, x1, y1 }, area, w };
  };

  // Wash 1: broad wet-on-wet graded first wash with mixed brush groups (round:6, flat:3.25) and clamping plane.
  const s1Geom = makeBoxShape(10, 10, 120, 80, 1);
  const w1Cx = 65 / cellMm;
  const w1Cy = 45 / cellMm;
  const w1Gx = 0.025 * cellMm; // per-cell slope scaled to grid so mm slope = 0.025 / mm
  const w1Plane = { cx: w1Cx, cy: w1Cy, gx: w1Gx, gy: 0, shift: 0, lo: 0.5, hi: 1.5, range: [0.5, 1.5] };
  const q1 = {
    id: 'light/d0/r1/m0',
    phase: 'light',
    stage: 1,
    kind: 'first wash',
    move: 'wet on wet',
    mixId: 0,
    thing: 'synthetic sky base',
    colour: [190, 205, 225],
    areaMm2: +(s1Geom.area * cellMm * cellMm).toFixed(1),
    load: { water: 0.76 },
    glossy: true,
    widestBrushMm: 12,
    forms: [{ name: 'sky', share: 0.92 }],
    graded: { gx: w1Gx, gy: 0, range: [0.5, 1.5], spanL: 8.2, r2: 0.95 },
    edges: { policy: 'wet on wet', softCells: [], hardCells: [] },
    outline: [{ points: [[10, 10], [120, 10], [120, 80], [10, 80]] }],
    strokes: [
      {
        kind: 'sweep',
        radiusMm: 6,
        variety: 0,
        seed: 101,
        points: [[15, 20, 0.75], [50, 20.1, 0.8], [85, 20, 0.8], [115, 20, 0.75]],
      },
      {
        kind: 'sweep',
        radiusMm: 6,
        variety: 0,
        seed: 102,
        points: [[15, 55, 0.7], [65, 55, 0.85], [115, 55, 0.7]],
      },
      {
        kind: 'sweep',
        radiusMm: 3.25,
        flat: true,
        angle: 35,
        held: 'fixed',
        waterLoad: 0.55,
        charge: 1.25,
        water: 0.8,
        variety: 0,
        seed: 103,
        points: [[20, 72, 0.65, 45, 1], [65, 72, 0.8, 60, 1], [110, 72, 0.65, 50, 1]],
      },
    ],
  };
  const sh1 = { ...s1Geom, amount: 0.5, mix: [0.35, 0.1, 0.05], _plane: w1Plane, _valuePlan: q1 };

  // Wash 2: beside damp neighbour in session 1 (touches wash 1).
  const s2Geom = makeBoxShape(115, 10, 220, 80, 2);
  const q2 = {
    id: 'light/d0/r2/m1',
    phase: 'light',
    stage: 1,
    kind: 'charge',
    move: 'beside damp',
    dampParent: 'light/d0/r1/m0',
    mixId: 1,
    thing: 'synthetic warm join',
    colour: [210, 175, 140],
    areaMm2: +(s2Geom.area * cellMm * cellMm).toFixed(1),
    load: { water: 0.62 },
    widestBrushMm: 10,
    forms: [{ name: 'cloud', share: 0.8 }],
    edges: { policy: 'beside damp', softCells: [], hardCells: [] },
    outline: [{ points: [[115, 10], [220, 10], [220, 80], [115, 80]] }],
    strokes: [
      {
        kind: 'sweep',
        radiusMm: 5,
        variety: 0,
        seed: 201,
        points: [[122, 30, 0.75], [170, 30, 0.8], [212, 30, 0.75]],
      },
      {
        kind: 'sweep',
        radiusMm: 5,
        variety: 0,
        seed: 202,
        points: [[122, 60, 0.75], [170, 60, 0.8], [212, 60, 0.75]],
      },
    ],
  };
  const sh2 = { ...s2Geom, amount: 0.4, mix: [0.05, 0.25, 0.1], _valuePlan: q2 };

  // Wash 3: wet on dry glaze on stage 4 with bottom-only soft cells + hard cells on top/left/right.
  const s3Geom = makeBoxShape(30, 60, 140, 120, 3);
  const softCells3 = [];
  const hardCells3 = [];
  for (let x = s3Geom.box.x0; x <= s3Geom.box.x1; x++) {
    softCells3.push(s3Geom.box.y1 * w + x); // bottom edge soft
    hardCells3.push(s3Geom.box.y0 * w + x); // top edge hard
  }
  for (let y = s3Geom.box.y0 + 1; y < s3Geom.box.y1; y++) {
    hardCells3.push(y * w + s3Geom.box.x0);
    hardCells3.push(y * w + s3Geom.box.x1);
  }
  const q3 = {
    id: 'glaze/mid/g1/m2',
    phase: 'shadow',
    stage: 4,
    kind: 'glaze',
    move: 'wet on dry',
    glaze: true,
    glazeRound: 1,
    glazeRounds: 2,
    mixId: 2,
    thing: 'synthetic hill glaze',
    colour: [110, 95, 85],
    areaMm2: +(s3Geom.area * cellMm * cellMm).toFixed(1),
    load: { water: 0.58 },
    widestBrushMm: 7,
    laneLap: 0.4,
    moistureDecision: { locked: true, move: 'wet on dry', source: 'reserve-guard' },
    forms: [{ name: 'hill', share: 1.0 }],
    edges: { policy: 'firm glaze: wet-on-dry', softCells: softCells3, hardCells: hardCells3 },
    softEdges: [[[30, 120], [140, 120]]],
    outline: [{ points: [[30, 60], [140, 60], [140, 120], [30, 120]] }],
    strokes: [
      {
        kind: 'lane',
        radiusMm: 3.5,
        variety: 0,
        seed: 301,
        points: [[35, 75, 0.85], [85, 75, 0.85], [135, 75, 0.85]],
      },
      {
        kind: 'sweep',
        radiusMm: 3.5,
        variety: 0,
        seed: 302,
        points: [[35, 100, 0.85], [85, 100, 0.85], [135, 100, 0.85]],
      },
    ],
  };
  const sh3 = { ...s3Geom, amount: 1.2, mix: [0.5, 0.6, 0.1], _valuePlan: q3 };

  // Wash 4: strokes passage exercising rare point features (q[4] != 1, extreme pressures/speeds, 1-pt stroke, plane on strokes, dry on dry).
  const s4Geom = makeBoxShape(150, 90, 225, 145, 4);
  const q4 = {
    id: 'dark/d2/r9/m3',
    phase: 'dark',
    stage: 4,
    kind: 'strokes',
    move: 'dry on dry',
    mixId: 3,
    thing: 'synthetic dry accents',
    colour: [60, 50, 45],
    areaMm2: +(s4Geom.area * cellMm * cellMm).toFixed(1),
    load: { water: 0.22 },
    widestBrushMm: 2.4,
    forms: [{ name: 'accent', share: 1.0 }],
    edges: { policy: 'wet on dry', softCells: [], hardCells: [] },
    outline: [{ points: [[150, 90], [225, 90], [225, 145], [150, 145]] }],
    strokes: [
      {
        kind: 'sweep',
        radiusMm: 1.2,
        mark: 'edge',
        featureIds: [7, 8],
        variety: 0.25,
        seed: 401,
        points: [
          [155, 100, 0.02, 1.2, 0.6],
          [185, 110, 1.12, 480, 1.4],
          [215, 120, 1.35, 40, 1.0],
        ],
      },
      {
        kind: 'sweep',
        radiusMm: 0.6,
        mark: 'reverse',
        variety: 0,
        seed: 402,
        points: [[160, 130, 0.6, 25, 1.0], [210, 135, 0.5, 30, 1.0]],
      },
      {
        kind: 'sweep',
        radiusMm: 0.6,
        points: [[170, 140, 0.5]], // degenerate single-point stroke
      },
    ],
  };
  const sh4 = {
    ...s4Geom,
    amount: 0.003,
    mix: [0.001, 0.002, 0], // below 0.01 scriptMix floor
    _plane: { cx: 185 / cellMm, cy: 115 / cellMm, gx: 0.01 * cellMm, gy: 0, shift: 0, lo: 0.5, hi: 1.5, range: [0.8, 1.2] },
    _valuePlan: q4,
  };

  // Wash 5: ultra-heavy mix (> 32 ceiling) with multi-side soft edges.
  const s5Geom = makeBoxShape(15, 100, 80, 145, 5);
  const softCells5 = [];
  const hardCells5 = [];
  for (let x = s5Geom.box.x0; x <= s5Geom.box.x1; x++) {
    softCells5.push(s5Geom.box.y0 * w + x); // top
    softCells5.push(s5Geom.box.y1 * w + x); // bottom
  }
  for (let y = s5Geom.box.y0 + 1; y < s5Geom.box.y1; y++) {
    hardCells5.push(y * w + s5Geom.box.x0);
    hardCells5.push(y * w + s5Geom.box.x1);
  }
  const q5 = {
    id: 'dark/d2/r10/m4',
    phase: 'dark',
    stage: 3,
    kind: 'wash over',
    move: 'wet on dry',
    mixId: 4,
    thing: 'synthetic deep core',
    colour: [15, 15, 18],
    areaMm2: +(s5Geom.area * cellMm * cellMm).toFixed(1),
    load: { water: 0.58 },
    widestBrushMm: 5,
    forms: [{ name: 'shadow', share: 1.0 }],
    edges: { policy: 'wet on dry', softCells: softCells5, hardCells: hardCells5 },
    outline: [{ points: [[15, 100], [80, 100], [80, 145], [15, 145]] }],
    strokes: [
      { kind: 'sweep', radiusMm: 2.5, variety: 0, seed: 501, points: [[20, 120, 0.8], [75, 120, 0.8]] },
    ],
  };
  const sh5 = { ...s5Geom, amount: 40, mix: [20, 20, 0], _valuePlan: q5 };

  // Reserve patch overlapping wash 1.
  const protectedCells = new Uint8Array(n);
  for (let y = Math.floor(15 / cellMm); y <= Math.floor(25 / cellMm); y++) {
    for (let x = Math.floor(40 / cellMm); x <= Math.floor(60 / cellMm); x++) {
      protectedCells[y * w + x] = 1;
    }
  }

  const note = {
    w,
    h,
    sheetWidthMm,
    paints,
    pigments: paints.map(k => BOX.find(p => p.key === k).name),
    washes: 5,
    hash: `syn-${w}x${h}`,
  };
  const plan = {
    layers: [
      { value: 1, pigment: 0, mixId: 0, shapes: [sh1, sh2], mix: [0.7, 0.2, 0.1], amount: 0.45, area: s1Geom.area + s2Geom.area, _keepWet: true, _valuePhase: 'light' },
      { value: 3, pigment: 1, mixId: 2, shapes: [sh3, sh4, sh5], mix: [0.4, 0.5, 0.1], amount: 1.0, area: s3Geom.area + s4Geom.area + s5Geom.area, _keepWet: true, _valuePhase: 'shadow' },
    ],
    instructions: [q1, q2, q3, q4, q5],
    mixes: [
      { mix: [0.7, 0.2, 0.1], strength: 0.5, stage: 1 },
      { mix: [0.125, 0.625, 0.25], strength: 0.4, stage: 1 },
      { mix: [5 / 12, 6 / 12, 1 / 12], strength: 1.2, stage: 4 },
      { mix: [1 / 3, 2 / 3, 0], strength: 0.003, stage: 4 },
      { mix: [0.5, 0.5, 0], strength: 40, stage: 3 },
    ],
    protectedCells,
    lightShapes: [{ id: 1, cells: protectedCells.reduce((a, v) => a + v, 0), reason: 'synthetic light' }],
    summary: { plannedStrokes: 10 },
  };
  return { note, plan };
}

test('L4b-only enforcement refuses all honest L1-L4 and replay levels', () => {
  for (const lvl of [...BENCHMARK_LEVELS, 'L4-retry', 'unknown', null, undefined, { name: 'L4', openBook: false }]) {
    assert.throws(() => assertOpenBookLevel(lvl), /L4b-only importer/);
  }
  assert.doesNotThrow(() => assertOpenBookLevel('L4b'));
  assert.doesNotThrow(() => assertOpenBookLevel(levelOf('L4b')));

  const { note, plan } = makeSyntheticPlan();
  assert.throws(() => extractAutoSource({ note, plan, level: 'L4' }), /L4b-only/);
  const source = extractAutoSource({ note, plan, level: 'L4b' });
  assert.throws(() => catalogAutoWashes(source, {}, { level: 'L3' }), /L4b-only/);
  assert.throws(
    () => importAutoToScript({ source, request: { selections: [{ wash: 1, id: 'p1' }] }, level: 'L4' }),
    /L4b-only/,
  );

  // checkWithheld blocks open-book/ on honest L1-L4 while permitting it in L4b.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'unpaint-l4b-gate-'));
  try {
    fs.mkdirSync(path.join(tmp, 'open-book'));
    assert.throws(() => checkWithheld(tmp), /open-book/);
    assert.throws(() => checkWithheld(tmp, { openBook: false }), /open-book/);
    assert.doesNotThrow(() => checkWithheld(tmp, { openBook: true }));
    fs.mkdirSync(path.join(tmp, 'auto'));
    assert.throws(() => checkWithheld(tmp, { openBook: true }), /auto/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  // Honest L4 brief never mentions the L4b importer or open-book/auto-source.json.
  const l4Text = levelBlock({ level: 'L4', pictures: [], session: { steps: 100, reverts: 5, showCost: 0.05, openBook: false } });
  const l4bText = levelBlock({ level: 'L4b', pictures: [], session: { steps: 100, reverts: 5, showCost: 0.05, openBook: true } });
  assert.doesNotMatch(l4Text, /import-auto\.mjs|auto-source\.json/);
  assert.match(l4bText, /import-auto\.mjs/);
  assert.match(l4bText, /auto-source\.json/);
});

test('inline KM and Lab helpers match engine src/physics/km.mjs, colour.mjs, and script-washes.mjs', () => {
  const keys = ['ultramarine', 'sienna', 'hansa', 'rose'];
  const pigments = keys.map(k => physicalPigment(BOX.find(p => p.key === k)));
  const kmPigs = pigments.map(p => ({ K: p.K, S: p.S }));
  const cases = [
    [0.05, 0, 0, 0],
    [0.4, 0.35, 0.2, 0.05],
    [1.8, 2.4, 0.1, 0.6],
    [0.02, 0.01, 0.15, 0.03],
  ];
  for (const mix of cases) {
    const engineRgb = Array.from(
      renderLayers([pigments.map((_, j) => Float32Array.of(mix[j]))], kmPigs, Uint8ClampedArray.of(255, 255, 255), 1, 1).slice(0, 3),
    );
    const inlineRgb = filmRgbFromMix(mix, pigments, [255, 255, 255]);
    assert.deepEqual(inlineRgb, engineRgb);

    const engineLab = labOf(engineRgb, 0, [255, 255, 255]);
    const inlineLab = labFromRgb(inlineRgb, [255, 255, 255]);
    for (let c = 0; c < 3; c++) assert.ok(Math.abs(engineLab[c] - inlineLab[c]) < 1e-9);
  }

  // Verify simulateScriptMix matches planScriptWashes mix output.
  const paint = { pigments: { ultramarine: 0.4, sienna: 0.6 }, dilution: 'medium', swatch: '#7e716a' };
  const simMix = simulateScriptMix(paint, pigments.slice(0, 2));
  const compiled = planScriptWashes({
    script: {
      format: 'painting-script 2',
      sheet: { widthMm: 100, heightMm: 100 },
      palette: ['ultramarine', 'sienna'],
      brushes: { b: { shape: 'round', widthMm: 5 } },
      passages: [{
        id: 'p1',
        kind: 'wash',
        stage: 2,
        brush: 'b',
        paper: 'dry',
        wait: 'dry',
        edges: 'found',
        paint,
        strokes: [{ points: [[10, 10, 0.8], [80, 10, 0.8]] }],
      }],
    },
    k: 2,
    w: 80,
    h: 80,
    pigments: pigments.slice(0, 2),
    sheetWidthMm: 100,
  });
  const engShapeMix = compiled.layers[0].shapes[0].mix;
  for (let j = 0; j < 2; j++) {
    assert.ok(Math.abs(simMix[j] - engShapeMix[j]) < 1e-5, `mix[${j}]: ${simMix[j]} vs ${engShapeMix[j]}`);
  }
});

test('no automatic inheritance and no mandatory fallback when selections are empty or invalid', () => {
  const { note, plan } = makeSyntheticPlan();
  const source = extractAutoSource({ note, plan, level: 'L4b' });

  // Empty selections with no base script must fail loudly (no fallback to Auto).
  assert.throws(
    () => importAutoToScript({ source, request: { selections: [] }, level: 'L4b' }),
    /0 passages/,
  );

  // Empty selections with an existing author script imports 0 Auto washes and inherits nothing.
  const baseScript = {
    format: 'painting-script 2',
    author: 'independent',
    sheet: { widthMm: 240, heightMm: 160 },
    palette: ['ochre'],
    brushes: { myRound: { shape: 'round', widthMm: 5 } },
    lights: [{ what: 'author light', region: [[5, 5], [15, 5], [15, 15], [5, 15]] }],
    passages: [{
      id: 'own_base',
      stage: 1,
      kind: 'wash',
      brush: 'myRound',
      paper: 'dry',
      wait: 'dry',
      edges: 'found',
      paint: { pigments: { ochre: 1 }, dilution: 'pale', swatch: '#f0e2c0' },
      region: [[10, 10], [80, 10], [80, 60], [10, 60]],
    }],
  };
  const { script: untouched, report } = importAutoToScript({ source, baseScript, request: { selections: [] }, level: 'L4b' });
  assert.equal(report.counts.importedPassages, 0);
  assert.equal(report.autoSource.autoReserveInherited, false);
  assert.deepEqual(untouched.palette, ['ochre']);
  assert.deepEqual(untouched.brushes, { myRound: { shape: 'round', widthMm: 5 } });
  assert.deepEqual(untouched.lights, baseScript.lights);
  assert.equal(untouched.passages.length, 1);

  // Invalid targets, missing author IDs, empty filtered stroke sets, sheet mismatch, palette overflow, and dangling into fail loudly.
  assert.throws(() => importAutoToScript({ source, request: { selections: [{ wash: 99, id: 'x' }] } }), /does not exist/);
  assert.throws(() => importAutoToScript({ source, request: { selections: [{ wash: 1 }] } }), /explicit passage "id"/);
  assert.throws(() => importAutoToScript({ source, request: { selections: [{ wash: 1, brushGroup: 'round:99', id: 'x' }] } }), /not found/);
  assert.throws(
    () => importAutoToScript({ source, request: { selections: [{ wash: 1, keepBoxMm: [200, 140, 230, 155], id: 'x' }] } }),
    /matched 0 strokes/,
  );
  assert.throws(
    () => importAutoToScript({ source, baseScript: { ...baseScript, sheet: { widthMm: 100, heightMm: 100 } }, request: { selections: [{ wash: 1, id: 'x' }] } }),
    /sheet width mismatch/,
  );
  assert.throws(
    () => importAutoToScript({ source, baseScript, request: { allowPaletteAdd: false, selections: [{ wash: 1, id: 'x' }] } }),
    /allowPaletteAdd is false/,
  );

  // Deleting a passage that another depends on via `into` fails unless explicitly edited.
  const chainedBase = {
    ...baseScript,
    passages: [
      baseScript.passages[0],
      { ...baseScript.passages[0], id: 'own_damp', paper: 'damp', wait: 'damp', into: 'own_base' },
    ],
  };
  assert.throws(
    () => importAutoToScript({ source, baseScript: chainedBase, request: { deletePassages: ['own_base'], selections: [] } }),
    /dangling into/,
  );
  const { script: fixed } = importAutoToScript({
    source,
    baseScript: chainedBase,
    request: {
      deletePassages: ['own_base'],
      edits: [{ id: 'own_damp', set: { paper: 'dry', wait: 'dry' }, remove: ['into'] }],
      selections: [],
    },
  });
  assert.equal(fixed.passages.length, 1);
  assert.equal(fixed.passages[0].id, 'own_damp');
});

test('synthetic scale invariance: grid preview scale (180x120) and full scale (720x480) yield identical physical script', () => {
  const low = extractAutoSource({ ...makeSyntheticPlan({ w: 180, h: 120, sheetWidthMm: 240 }), level: 'L4b' });
  const high = extractAutoSource({ ...makeSyntheticPlan({ w: 720, h: 480, sheetWidthMm: 240 }), level: 'L4b' });
  assert.notEqual(low.grid.cellMm, high.grid.cellMm);

  const req = {
    selections: [
      { wash: 1, id: 'sky_base' },
      { wash: 2, id: 'warm_join' },
      { wash: 3, id: 'hill_glaze' },
    ],
  };
  const rLow = importAutoToScript({ source: low, request: req, level: 'L4b' });
  const rHigh = importAutoToScript({ source: high, request: req, level: 'L4b' });

  assert.deepEqual(rLow.script.sheet, rHigh.script.sheet);
  assert.deepEqual(rLow.script.brushes, rHigh.script.brushes);
  assert.deepEqual(rLow.script.palette, rHigh.script.palette);
  assert.equal(rLow.script.passages.length, rHigh.script.passages.length);

  for (let i = 0; i < rLow.script.passages.length; i++) {
    const a = rLow.script.passages[i];
    const b = rHigh.script.passages[i];
    assert.deepEqual(a.strokes, b.strokes);
    assert.deepEqual(a.paint, b.paint);
    assert.deepEqual(a.graded, b.graded);
    assert.equal(a.edges, b.edges);
    assert.equal(a.soften, b.soften);
    assert.equal(a.paper, b.paper);
    assert.equal(a.wait, b.wait);
    assert.equal(a.into, b.into);
  }
});

test('synthetic edge cases report every unrepresentable Auto field precisely and compile cleanly on CPU', () => {
  const source = extractAutoSource({ ...makeSyntheticPlan({ w: 240, h: 160, sheetWidthMm: 240 }), level: 'L4b' });

  // 1. All 5 washes with brush-group split on wash 1, transforms, and standalone beside-damp check.
  const { script, report } = importAutoToScript({
    source,
    level: 'L4b',
    request: {
      author: 'synthetic verifier',
      selections: [
        {
          wash: 1,
          splitByBrushGroup: true,
          idPrefix: 'w1',
          rotateDeg: 90,
          translateMm: [10, 5],
          simplifyTolMm: 0.2,
        },
        { wash: 2, id: 'w2_join' }, // follows w1 (same session 1) -> keeps beside damp!
        { wash: 3, id: 'w3_glaze' }, // single-side soft edge (bottom), lane->flat, softEdges lost, stage-4 glaze uptake!
        { wash: 4, id: 'w4_dry_accents' }, // q[4]!=1, p clamping, v clamping, 1-pt dropped, plane on strokes, dry on dry, floor<0.01!
        { wash: 5, id: 'w5_deep' }, // strength>32 ceiling, multi-side soft edges!
      ],
    },
  });

  // Wash 1 split into two brush groups: round:6 and flat:3.25.
  assert.equal(script.passages[0].id, 'w1_round_6');
  assert.equal(script.passages[1].id, 'w1_flat_3_3');
  assert.equal(script.passages[0].paper, 'glossy');
  assert.equal(script.passages[1].wait, 'none');
  // Rotation by +90 deg rotated graded.direction from 0 to 90 and bladeAngle from 35 to 125!
  assert.equal(script.passages[0].graded.direction, 90);
  assert.equal(script.passages[1].strokes[0].bladeAngle, 125);
  assert.equal(script.passages[1].strokes[0].held, 'fixed');
  assert.equal(script.passages[1].strokes[0].load, 'loaded'); // 0.55 nearest to 0.68 vs 0.42 (diff 0.13)

  // Wash 2 kept beside damp because it follows session 1!
  const p2 = script.passages.find(p => p.id === 'w2_join');
  assert.equal(p2.paper, 'damp');
  assert.equal(p2.wait, 'damp');
  assert.equal(p2.into, 'w1_flat_3_3');

  // Wash 3 mapped single-side soft edge to edges:'mixed', soften:'bottom' and converted kind:'lane' to flat brush.
  const p3 = script.passages.find(p => p.id === 'w3_glaze');
  assert.equal(p3.edges, 'mixed');
  assert.equal(p3.soften, 'bottom');
  assert.deepEqual(p3.glaze, [1, 2]);
  const p3Rep = report.passages.find(r => r.authorId === 'w3_glaze');
  assert.ok(p3Rep.losses.some(l => l.category === 'lane-kind-converted-to-flat-sweep'));
  assert.ok(p3Rep.losses.some(l => l.category === 'glaze-technique-uptake'));
  assert.ok(p3Rep.losses.some(l => l.category === 'lane-lap-dropped'));
  assert.ok(p3Rep.losses.some(l => l.category === 'moisture-lock-metadata-dropped'));
  assert.ok(p3Rep.losses.some(l => l.category === 'edge-softening' && l.softEdgePolylinesLost === 1));

  // Wash 4 preserved dry-on-dry and reported q[4], pressure/speed clamps, degenerate stroke, plane-on-strokes, mix floor.
  const p4 = script.passages.find(p => p.id === 'w4_dry_accents');
  assert.equal(p4.kind, 'strokes');
  assert.equal(p4.handling.load, 'dry');
  assert.equal(p4.graded, undefined);
  assert.equal(p4.strokes.length, 2); // 3rd 1-point stroke dropped
  const p4Rep = report.passages.find(r => r.authorId === 'w4_dry_accents');
  assert.ok(p4Rep.losses.some(l => l.category === 'point-width-multiplier-dropped' && l.points === 2));
  assert.ok(p4Rep.losses.some(l => l.category === 'point-pressure-clamped' && l.clampedAboveSchema12 === 1 && l.clampedByWrittenBelow005 === 1));
  assert.ok(p4Rep.losses.some(l => l.category === 'point-speed-clamped' && l.below2MmPerS === 1 && l.above400MmPerS === 1));
  assert.ok(p4Rep.losses.some(l => l.category === 'degenerate-strokes-dropped' && l.count === 1));
  assert.ok(p4Rep.losses.some(l => l.category === 'graded-demand' && l.kind === 'unrepresentable-on-non-wash'));
  assert.ok(p4Rep.losses.some(l => l.category === 'paint-mix-quantization' && l.clampedFloor === true));

  // Wash 5 reported ceiling clamp and multi-side soft edge unrepresentability.
  const p5 = script.passages.find(p => p.id === 'w5_deep');
  assert.equal(p5.edges, 'found');
  const p5Rep = report.passages.find(r => r.authorId === 'w5_deep');
  assert.ok(p5Rep.losses.some(l => l.category === 'paint-mix-quantization' && l.clampedCeiling === true));
  assert.ok(p5Rep.losses.some(l => l.category === 'edge-softening' && l.kind === 'per-cell-soft-edges-unrepresentable'));

  // Wash 1 reserve overlap was reported, never inherited into script.lights.
  assert.equal(script.lights, undefined);
  const p1Rep = report.passages.find(r => r.authorId === 'w1_round_6');
  assert.ok(p1Rep.losses.some(l => l.category === 'auto-reserve-mask-not-inherited' && l.overlappingWashCells > 0));
  assert.ok(p1Rep.losses.some(l => l.category === 'graded-demand' && l.residual.clampedPoints > 0));

  // Standalone beside-damp wash (without wash 1 before it) downgrades cleanly to wet on dry and reports it.
  const standalone = importAutoToScript({
    source,
    level: 'L4b',
    request: { selections: [{ wash: 2, id: 'solo_join' }] },
  });
  assert.equal(standalone.script.passages[0].paper, 'dry');
  assert.equal(standalone.script.passages[0].wait, 'dry');
  assert.ok(standalone.report.passages[0].losses.some(l => l.category === 'beside-damp-downgraded'));

  // Compile the generated script through real checkAuthored + planScriptWashes on CPU!
  const verified = verifyImportedScript(script, { sheetWidthMm: 240, compileWidth: 160 });
  assert.equal(verified.ok, true);
  assert.equal(verified.passages, 6);
  assert.equal(verified.strokesNotLaid.length, 0);
});

test('simplifyStrokePoints preserves pressure extrema while removing collinear linear points', () => {
  const pts = [
    [0, 0, 0.2],
    [10, 0.05, 0.55], // linear in both xy and pressure -> removable
    [20, 0.05, 0.9], // pressure peak -> must keep
    [30, 0.02, 0.55], // linear in both xy and pressure -> removable
    [40, 0, 0.2],
  ];
  const res = simplifyStrokePoints(pts, 0.2, 0.08);
  assert.equal(res.points.length, 3);
  assert.equal(res.points[1][2], 0.9);
  assert.ok(res.maxDeviationMm <= 0.2);
});

test('standalone L4b CLI works inside an isolated session folder with auto-source.json only', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'unpaint-l4b-cli-'));
  try {
    const book = path.join(tmp, 'open-book');
    fs.mkdirSync(book);
    for (const f of ['import-auto.mjs', 'import-auto-core.mjs']) {
      fs.copyFileSync(path.join(HERE, f), path.join(book, f));
    }
    const source = extractAutoSource({ ...makeSyntheticPlan(), level: 'L4b' });
    fs.writeFileSync(path.join(book, 'auto-source.json'), JSON.stringify(source));
    const spec = {
      author: 'isolated session test',
      selections: [
        { wash: 1, brushGroup: 'round:6', id: 'iso_sky', strengthScale: 1.15, pigmentMap: { hansa: 'ochre' } },
      ],
    };
    fs.writeFileSync(path.join(tmp, 'req.json'), JSON.stringify(spec));

    // Inspect works standalone.
    const inspected = JSON.parse(
      execFileSync(process.execPath, ['open-book/import-auto.mjs', 'inspect', '--auto', 'open-book/auto-source.json', '--json'], {
        cwd: tmp,
        encoding: 'utf8',
      }),
    );
    assert.equal(inspected.totalMatched, 5);

    // Non-L4b level fails loudly via CLI.
    assert.throws(
      () => execFileSync(process.execPath, ['open-book/import-auto.mjs', 'import', '--level', 'L4', '--auto', 'open-book/auto-source.json', '--spec', 'req.json', '--out', 'out.json'], {
        cwd: tmp,
        stdio: 'pipe',
      }),
    );

    // L4b import succeeds standalone and writes valid script + report.
    const summary = JSON.parse(
      execFileSync(process.execPath, [
        'open-book/import-auto.mjs', 'import',
        '--auto', 'open-book/auto-source.json',
        '--spec', 'req.json',
        '--out', 'out-script.json',
        '--report', 'out-report.json',
      ], { cwd: tmp, encoding: 'utf8' }),
    );
    assert.equal(summary.ok, true);
    assert.equal(summary.counts.importedPassages, 1);
    const outScript = JSON.parse(fs.readFileSync(path.join(tmp, 'out-script.json'), 'utf8'));
    assert.deepEqual(outScript.palette, ['ultramarine', 'sienna', 'ochre']);
    assert.equal(outScript.passages[0].id, 'iso_sky');
    const verified = verifyImportedScript(outScript, { sheetWidthMm: 240, compileWidth: 120 });
    assert.equal(verified.ok, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
