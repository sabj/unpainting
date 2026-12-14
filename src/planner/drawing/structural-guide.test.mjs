import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildStructuralGuide, corridorKitFor, loadStructuralVectors } from './structural-guide.mjs';
import { planStudyWashes } from '../coarse/study-washes.mjs';
import { labOf } from '../../palette/colour.mjs';
import { touchesFrom } from '../washes/touch-layer.mjs';
import { prepareDrawing } from '../../../harness/prepare-drawing.mjs';
import { drawing as runDrawing } from '../../painter/stages/drawing.mjs';

const PAPER = [252, 251, 248];
const PIGS = [
  { name: 'ultramarine', K: [2.2, 1.3, 0.25], S: [0, 0, 0] },
  { name: 'sienna', K: [0.45, 1.5, 2.7], S: [0, 0, 0] },
  { name: 'umber', K: [1.9, 2.1, 2.4], S: [0, 0, 0] },
];

const mkStroke = (pathPts, extra = {}) => ({
  seq: 0,
  part: 'outline',
  medium: 'pencil',
  fitDark: 0.45,
  dark: 0.45,
  drawn: 'path',
  path: pathPts,
  widths: pathPts.map(() => 0.25),
  ...extra,
});

const rectCells = (pw, ph, x0, y0, x1, y1) => {
  const cells = [], mask = new Uint8Array(pw * ph);
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const q = y * pw + x;
      cells.push(q);
      mask[q] = 1;
    }
  }
  return { cells, mask };
};

test('boundary discipline tightens ROUND_MM and GROW_MM only along contoured wash edges', () => {
  const pw = 120, ph = 80, mmX = 0.5; // 60 x 40 mm
  const vectors = {
    sheetMm: 60,
    heightMm: 40,
    strokes: [
      mkStroke([[10, 10], [30, 10]]),
      mkStroke([[30, 10], [30, 30]]),
      mkStroke([[30, 30], [10, 30]]),
      mkStroke([[10, 30], [10, 10]]),
    ],
  };
  const guide = buildStructuralGuide(vectors, pw, ph, mmX);
  assert.ok(guide && guide.strokeCount === 4);

  const contoured = rectCells(pw, ph, 20, 20, 60, 60); // 10..30 mm x 10..30 mm
  const openWash = rectCells(pw, ph, 75, 20, 110, 60); // 37.5..55 mm x 10..30 mm

  const rContoured = guide.roundMmFor(contoured.cells, 1.0, contoured.mask);
  const gContoured = guide.growMmFor(contoured.cells, 0.4, contoured.mask);
  assert.equal(rContoured.tightened, true);
  assert.ok(rContoured.mm < 0.7, `expected tightened ROUND_MM, got ${rContoured.mm}`);
  assert.equal(gContoured.tightened, true);
  assert.ok(gContoured.mm < 0.25, `expected tightened GROW_MM, got ${gContoured.mm}`);

  const rOpen = guide.roundMmFor(openWash.cells, 1.0, openWash.mask);
  const gOpen = guide.growMmFor(openWash.cells, 0.4, openWash.mask);
  assert.equal(rOpen.tightened, false);
  assert.equal(rOpen.mm, 1.0);
  assert.equal(gOpen.tightened, false);
  assert.equal(gOpen.mm, 0.4);
});

test('narrow corridor sizing selects 1-4 mm brushes for contoured narrow strips and skips broad or unlined washes', () => {
  const pw = 160, ph = 120, mmX = 0.5; // 80 x 60 mm
  const vectors = {
    sheetMm: 80,
    heightMm: 60,
    strokes: [
      // Narrow 2.5 mm corridor at x = 10..12.5 mm, y = 10..50 mm
      mkStroke([[10, 10], [10, 50]]),
      mkStroke([[12.5, 10], [12.5, 50]]),
      // Interior line across a broad 30 x 30 mm wash at x = 40..70, y = 10..40 mm
      mkStroke([[55, 10], [55, 40]]),
    ],
  };
  const guide = buildStructuralGuide(vectors, pw, ph, mmX);
  assert.ok(guide);

  const corridor = rectCells(pw, ph, 20, 20, 25, 100); // 10..12.5 mm x 10..50 mm (2.5 mm wide)
  const unlinedStrip = rectCells(pw, ph, 4, 20, 9, 100); // 2..4.5 mm x 10..50 mm (no contours)
  const broadWash = rectCells(pw, ph, 80, 20, 140, 80); // 40..70 mm x 10..40 mm

  const cw = guide.corridorWidthMm(corridor.cells);
  assert.ok(cw != null && cw >= 1.0 && cw <= 3.5, `expected ~2.5 mm corridor, got ${cw}`);
  const kit = corridorKitFor(cw);
  assert.ok(kit.every(b => b >= 1.2 && b <= 4.0), `expected 1-4 mm kit, got ${JSON.stringify(kit)}`);
  assert.ok(Math.max(...kit) <= 3.5);

  assert.equal(guide.corridorWidthMm(unlinedStrip.cells), null, 'unlined strip should not step down');
  assert.equal(guide.corridorWidthMm(broadWash.cells), null, 'broad wash with interior line must stay broad');
});

test('Stage 4 tangent alignment aligns coherent vectors and respects contradicting strong study flow', () => {
  const pw = 120, ph = 80, mmX = 0.5; // 60 x 40 mm
  const vecAngle = 35 * Math.PI / 180;
  const dx = Math.cos(vecAngle) * 20, dy = Math.sin(vecAngle) * 20;
  const vectors = {
    sheetMm: 60,
    heightMm: 40,
    strokes: [mkStroke([[20 - dx / 2, 20 - dy / 2], [20 + dx / 2, 20 + dy / 2]])],
  };
  const guide = buildStructuralGuide(vectors, pw, ph, mmX);
  const qCenter = 40 * pw + 40; // (20 mm, 20 mm)

  const al = guide.alignAngle(qCenter, 0.1, 0.25);
  assert.equal(al.aligned, true);
  assert.ok(Math.abs(al.angle - vecAngle) < Math.abs(0.1 - vecAngle), 'angle should move toward structural vector');

  // Strongly coherent perpendicular study flow (> 45 deg off) must NOT be overridden.
  const perp = vecAngle + Math.PI / 2;
  const held = guide.alignAngle(qCenter, perp, 0.85);
  assert.equal(held.aligned, false);
  assert.equal(held.angle, perp);
});

test('negative control: flat studies with dense planted vector hatching and outlines invent zero accents and zero wash seams', () => {
  const w = 160, h = 120, sheetWidthMm = 80;
  const makeFlat = rgb => {
    const buf = new Uint8ClampedArray(w * h * 3);
    for (let i = 0; i < w * h; i++) { buf[i * 3] = rgb[0]; buf[i * 3 + 1] = rgb[1]; buf[i * 3 + 2] = rgb[2]; }
    return buf;
  };
  const mid = [180, 175, 165];
  const studies = [
    { rgb: makeFlat(mid), file: 's1.png', minMm2: 20 },
    { rgb: makeFlat(mid), file: 's2.png', minMm2: 12 },
    { rgb: makeFlat(mid), file: 's4.png', minMm2: 4 },
  ];
  // Dense planted hatching AND outline vectors across the flat wash.
  const strokes = [];
  for (let y = 10; y <= 50; y += 3) {
    strokes.push(mkStroke([[10, y], [70, y]], { part: 'hatch', dark: 0.9, fitDark: 0.9 }));
    strokes.push(mkStroke([[10, y + 1.5], [70, y + 1.5]], { part: 'outline', dark: 0.9, fitDark: 0.9 }));
  }
  const vectors = { sheetMm: sheetWidthMm, heightMm: 60, strokes };
  const log = console.log; console.log = () => {};
  let baseline, guided;
  try {
    baseline = planStudyWashes({ k: PIGS.length, w, h, studies, paperRGB: PAPER, pigments: PIGS, sheetWidthMm, washBrushMm: 5, washKitMm: [25.4, 13, 7, 5, 3], drawn: false, structuralVectors: null });
    guided = planStudyWashes({ k: PIGS.length, w, h, studies, paperRGB: PAPER, pigments: PIGS, sheetWidthMm, washBrushMm: 5, washKitMm: [25.4, 13, 7, 5, 3], drawn: false, structuralVectors: vectors, structuralVectorsSha: 'neg-control-sha' });
  } finally { console.log = log; }

  assert.equal(guided.summary.drawn, false);
  assert.ok(guided.summary.structuralGuide && guided.summary.structuralGuide.strokes > 0);
  assert.equal(guided.summary.washesByStage[3], 0, 'must invent zero Stage 4 accents on flat study');
  assert.equal(guided.summary.touchLog.length, 0, 'must emit zero touch marks on flat study');
  assert.equal(guided.summary.structuralGuide.alignedMarks, 0, 'must align zero unconfirmed marks');
  assert.equal(guided.summary.washes, baseline.summary.washes, 'must invent zero extra wash seams');
  assert.equal(guided.summary.shapes, baseline.summary.shapes, 'must not split flat wash into extra shapes');
});

test('drawn === false still receives and uses structuralVectors while --drawing none lays zero visible drawing strokes', async () => {
  const w = 240, h = 160, sheetWidthMm = 120; // 120 x 80 mm
  const paintStudy = (addDetail) => {
    const buf = new Uint8ClampedArray(w * h * 3);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 3;
        const xMm = x * sheetWidthMm / w, yMm = y * sheetWidthMm / w;
        // Paper white sky on top, mid-tone wall on left, narrow dark corridor strip at x = 60..63 mm, light stone on right.
        let c = [250, 249, 246];
        if (yMm >= 16 && yMm <= 70) {
          if (xMm >= 12 && xMm < 58) c = [182, 174, 160];
          else if (xMm >= 58 && xMm <= 61) c = [92, 86, 82];
          else if (xMm > 61 && xMm <= 108) c = [208, 200, 186];
        }
        // In s4, add real study-confirmed dark diagonal bars inside the wall at x = 22..48, y = 26..56.
        if (addDetail && xMm >= 22 && xMm <= 48 && yMm >= 26 && yMm <= 56) {
          const d = Math.abs((yMm - 41) - 0.55 * (xMm - 35));
          if (d <= 1.2) c = [72, 66, 62];
        }
        buf[i] = c[0]; buf[i + 1] = c[1]; buf[i + 2] = c[2];
      }
    }
    return buf;
  };
  const studies = [
    { rgb: paintStudy(false), file: 's1.png', minMm2: 12 },
    { rgb: paintStudy(false), file: 's2.png', minMm2: 8 },
    { rgb: paintStudy(true), file: 's4.png', minMm2: 3 },
  ];
  const vectors = {
    sheetMm: sheetWidthMm,
    heightMm: 80,
    strokes: [
      // Wall outer outline
      mkStroke([[12, 16], [58, 16]]),
      mkStroke([[58, 16], [58, 70]]),
      mkStroke([[58, 70], [12, 70]]),
      mkStroke([[12, 70], [12, 16]]),
      // Narrow 3 mm corridor walls
      mkStroke([[61, 16], [61, 70]]),
      // Structural diagonal refining the s4-confirmed dark bar's tangent (~38 deg vs raster bar ~29 deg)
      mkStroke([[22, 31], [48, 51]]),
    ],
  };

  const log = console.log; console.log = () => {};
  let plan;
  try {
    plan = planStudyWashes({
      k: PIGS.length, w, h, studies, paperRGB: PAPER, pigments: PIGS, sheetWidthMm,
      washBrushMm: 5, washKitMm: [25.4, 17, 13, 10, 7, 5, 3], drawn: false,
      structuralVectors: vectors, structuralVectorsSha: 'abc123def456',
    });
  } finally { console.log = log; }

  assert.equal(plan.summary.drawn, false);
  assert.ok(plan.summary.structuralGuide);
  assert.equal(plan.summary.structuralGuide.sha, 'abc123def456');
  assert.equal(plan.summary.structuralGuide.strokes, 6);
  assert.equal(plan.summary.reader, 'coarse-regions');
  const openings = plan.instructions.filter(q => q.kind === 'first wash');
  assert.ok(openings.length > 0);
  for (const wash of openings) {
    assert.ok(plan.studyShapes.shapes.some(s => JSON.stringify(s.loops) === JSON.stringify(wash.outline)),
      'structural guide must retain the fitted outline while sizing brushes and aligning marks');
  }
  assert.ok(plan.summary.structuralGuide.narrowCorridors > 0, 'expected narrow corridor brush sizing');
  assert.ok(plan.summary.structuralGuide.alignedMarks > 0, 'expected Stage 4 mark tangent alignment on s4-confirmed bar');
  // Verify the narrow corridor wash used a <= 4 mm brush.
  const fineWashes = plan.instructions.filter(ins => ins.stage !== 4 && ins.widestBrushMm <= 4.0);
  assert.ok(fineWashes.length > 0, 'expected a narrow-corridor wash to pick a 1-4 mm brush');

  // Verify drawing.mjs with --drawing none + --drawingfile lays zero visible strokes and consumes --drawingfile under --strict 1.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drawing-none-strict-'));
  try {
    const stem = path.join(dir, 'guide');
    const imgFile = path.join(dir, 'src.bin');
    fs.writeFileSync(imgFile, Buffer.from([1, 2, 3]));
    fs.writeFileSync(`${stem}-vectors.json`, JSON.stringify(vectors));
    fs.writeFileSync(`${stem}-lines.json`, JSON.stringify({ inputKind: 'drawing', medium: 'pencil', lines: [] }));
    const optsRead = new Set();
    const opt = (k, d) => { optsRead.add(k); return k === 'drawing' ? 'none' : k === 'drawingfile' ? stem : k === 'image' ? imgFile : k === 'strict' ? '1' : d; };
    const loaded = loadStructuralVectors(opt('drawingfile', ''), dir);
    assert.ok(loaded.structuralSha && loaded.structuralVectors.strokes.length === 6);
    const ctx = {
      opt,
      num: (k, d) => { optsRead.add(k); return Number(d); },
      argv: ['--drawing', 'none', '--drawingfile', stem, '--strict', '1'],
      root: dir,
      out: dir,
      w: 100, h: 100, W2: 100, H2: 100, SC: 1,
      O: {},
      SHEET_PIGS: PIGS,
      PIGS,
      OUTLINE: { medium: 'graphite' },
      GRAPHITE: null,
      GRAPHITE_AT: 3,
      INK: null,
      INKRES: null,
      LAYIN_ONLY: false,
      PEN_STATE_GATE: true,
      PEN_STATE_AUDIT: [],
      DRAW_MATERIAL_STATE: { opening: { used: 0 }, closing: { used: 0 } },
      STAGE_PLAN: null,
      PREP_ERASE: 0,
      PENCIL: null,
      PENCIL_STAGE: false,
      VALUE_PLAN: null,
      VALUE_CONFIG: null,
      INKLOAD: () => 1,
      STYLE_ON: () => false,
      sheet: { w: 100, h: 100, n: 10000 },
      layers: [],
      RECORDING: { filmFrames: k => k },
      FRAME_POLICY: { film: false, all: false },
      TARGET_GUARD: { mode: 'off', beginPaint() {}, assertCleanContext() {} },
      finishDrawingExecution() { assert.equal(this.drawnCount,0); },
      drawnCount: 0,
      prepDrawn: 0,
      JSONL: { append: () => {} },
      clock: (_n, fn) => fn(),
      phaseMark: () => {},
      penDraw: () => { throw new Error('penDraw must not be called when --drawing none'); },
      pencilDraw: () => { throw new Error('pencilDraw must not be called when --drawing none'); },
      render: () => new Uint8ClampedArray(100 * 100 * 3),
    };
    await runDrawing(ctx);
    assert.equal(ctx.drawnCount, 0);
    assert.equal(fs.existsSync(path.join(dir, 'drawing-laid.json')), false);
    assert.ok(optsRead.has('drawingfile') && optsRead.has('drawing'), '--drawingfile and --drawing must both be read under --strict 1');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('loadStructuralVectors resolves weighed -asdrawn-NNN-vN and prepareDrawing stems back to the full unweighed base', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'structural-base-'));
  try {
    const baseStem = path.join(dir, 'plate-std-ink-v2');
    const weighedStem = `${baseStem}-asdrawn-052-v1`;
    const boxLine = (y) => [[[10, y - 0.15], [100, y - 0.15], [100, y + 0.15], [10, y + 0.15]]];
    const fullDoc = {
      medium: 'ink', sheetMm: 120, heightMm: 90,
      strokes: [
        mkStroke([[10, 10], [100, 10]], { seq: 0, part: 'layin', fitDark: 0.4, dark: 0.4, outline: boxLine(10) }),
        mkStroke([[10, 30], [100, 30]], { seq: 1, part: 'outline', fitDark: 0.8, dark: 0.8, outline: boxLine(30) }),
        mkStroke([[10, 50], [100, 50]], { seq: 2, part: 'inner', fitDark: 0.6, dark: 0.6, outline: boxLine(50) }),
      ],
    };
    const weighedDoc = { ...fullDoc, chosen: 'as drawn: weighed to what the source draws', strokes: [fullDoc.strokes[1]] };
    fs.writeFileSync(`${baseStem}-vectors.json`, JSON.stringify(fullDoc));
    fs.writeFileSync(`${baseStem}-lines.json`, JSON.stringify({ inputKind: 'drawing', medium: 'ink', lines: [] }));
    fs.writeFileSync(`${weighedStem}-vectors.json`, JSON.stringify(weighedDoc));

    // Case 1: sibling -asdrawn-052-v1 stem resolves full unweighed base while drawingDoc stays weighed.
    const sib = loadStructuralVectors(weighedStem, dir);
    assert.equal(sib.drawingDoc.strokes.length, 1);
    assert.equal(sib.structuralVectors.strokes.length, 3);
    assert.ok(sib.structuralSha);

    // Case 2: prepareDrawing cache entry records structuralSource pointing back to the unweighed original.
    const spec = {
      sheet: { widthMm: 120, cells: 1200 },
      drawing: {
        stem: 'plate-std-ink-v2',
        abs: baseStem,
        files: [],
        decision: { kind: 'ink', inkProfile: 'drawing-ink', contrast: 20, density: 10, share: 1, why: [], paperRGB: PAPER },
      },
    };
    const prepared = prepareDrawing(spec, { cache: path.join(dir, 'cache') });
    const cached = loadStructuralVectors(prepared.drawing.abs, dir);
    assert.equal(cached.structuralVectors.strokes.length, 3);
    assert.equal(cached.structuralFile, `${baseStem}-vectors.json`);
    assert.ok(cached.drawingDoc.chosen);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('elongated discrete Stage 4 mark rotates g.spine so emitted markFor stroke heading actually aligns to structural vector', () => {
  const pw = 120, ph = 80, mmX = 0.5; // 60 x 40 mm
  const pn = pw * ph;
  const grid = new Uint8ClampedArray(pn * 3);
  const baseLab = labOf([196,196,196],0,PAPER);
  const refL = new Float32Array(pn).fill(baseLab[0]);
  const refA = new Float32Array(pn).fill(baseLab[1]);
  const refB = new Float32Array(pn).fill(baseLab[2]);
  const paper = new Uint8Array(pn);
  for (let y = 0; y < ph; y++) {
    for (let x = 0; x < pw; x++) {
      const q = y * pw + x, i = q * 3;
      const xMm = (x + 0.5) * mmX, yMm = (y + 0.5) * mmX;
      // Elongated horizontal dark bar: 12 mm long x 2.5 mm wide (elong ~ 4.8 >= 3) centered at (30, 20) mm.
      const inBar = xMm >= 24 && xMm <= 36 && yMm >= 18.75 && yMm <= 21.25;
      const v = inBar ? 45 : 196;
      grid[i] = v; grid[i + 1] = v; grid[i + 2] = v;
    }
  }
  // Structural vector tilted +16 deg passing right through the bar's center (30, 20) mm.
  const targetAng = 16 * Math.PI / 180;
  const dx = Math.cos(targetAng) * 14, dy = Math.sin(targetAng) * 14;
  const guide = buildStructuralGuide({
    sheetMm: 60, heightMm: 40,
    strokes: [mkStroke([[30 - dx / 2, 20 - dy / 2], [30 + dx / 2, 20 + dy / 2]])],
  }, pw, ph, mmX);

  const baseGroups = touchesFrom({ grid, ref: { L: refL, A: refA, B: refB }, paper, pw, ph, mmX, paperRGB: PAPER, minMm2: 3, salt: 1 });
  const guidedGroups = touchesFrom({ grid, ref: { L: refL, A: refA, B: refB }, paper, pw, ph, mmX, paperRGB: PAPER, minMm2: 3, salt: 1, structuralGuide: guide });

  const baseTouch = baseGroups.flatMap(g => g.touches).find(t => !t.wash && t.strokes.length);
  const guidedTouch = guidedGroups.flatMap(g => g.touches).find(t => !t.wash && t.strokes.length);
  assert.ok(baseTouch && guidedTouch, 'expected discrete Stage 4 mark on elongated dark bar');
  assert.equal(guidedTouch.name,baseTouch.name,'guidance keeps the selected discrete mark kind');
  assert.ok(guidedTouch.length / guidedTouch.width >= 3, `expected elong >= 3, got ${guidedTouch.length / guidedTouch.width}`);
  assert.equal(guidedTouch.alignedCount, 1);

  const strokeHeading = st => {
    const pts = st.points, a = pts[0], b = pts[pts.length - 1];
    let ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
    while (ang > Math.PI / 2) ang -= Math.PI;
    while (ang <= -Math.PI / 2) ang += Math.PI;
    return ang;
  };
  const hBase = strokeHeading(baseTouch.strokes[0]);
  const hGuided = strokeHeading(guidedTouch.strokes[0]);
  const deltaDeg = (hGuided - hBase) * 180 / Math.PI;
  assert.ok(deltaDeg > 5, `expected emitted markFor stroke heading to rotate toward +16 deg (base=${(hBase * 180 / Math.PI).toFixed(2)} deg, guided=${(hGuided * 180 / Math.PI).toFixed(2)} deg, delta=${deltaDeg.toFixed(2)} deg)`);
});

test('loadStructuralVectors fails loudly when declared structuralSource is missing on disk', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'structural-missing-'));
  try {
    const stem = path.join(dir, 'weighed');
    fs.writeFileSync(`${stem}-vectors.json`, JSON.stringify({
      medium: 'ink', sheetMm: 120, heightMm: 90,
      structuralSource: 'nonexistent-base-vectors.json',
      strokes: [mkStroke([[10, 10], [50, 10]])],
    }));
    assert.throws(() => loadStructuralVectors(stem, dir), /structuralSource.*does not exist/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('one-wall narrow strip does not qualify as a structural corridor (requires opposing walls on both sides)', () => {
  const pw = 160, ph = 120, mmX = 0.5; // 80 x 60 mm
  const oneWallGuide = buildStructuralGuide({
    sheetMm: 80, heightMm: 60,
    // Only the left wall at x = 10 mm; right wall at x = 12.5 mm removed.
    strokes: [mkStroke([[10, 10], [10, 50]])],
  }, pw, ph, mmX);
  const strip = rectCells(pw, ph, 20, 20, 25, 100); // 10..12.5 mm x 10..50 mm
  assert.equal(oneWallGuide.corridorWidthMm(strip.cells), null, '1-wall strip must not step down to narrow corridor brush');
});

test('loadStructuralVectors resolves legacy -asdrawn-v3 stems and fails loudly on orphan weighed stems', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'structural-legacy-'));
  try {
    const baseStem = path.join(dir, 'plate-std-ink');
    const legacyWeighed = `${baseStem}-asdrawn-v3`;
    const fullDoc = { medium: 'ink', sheetMm: 120, heightMm: 90, strokes: [mkStroke([[10, 10], [100, 10]]), mkStroke([[10, 30], [100, 30]])] };
    const weighedDoc = { ...fullDoc, chosen: 'as drawn: weighed to what the source draws', weighed: { kept: 1 }, strokes: [fullDoc.strokes[0]] };
    fs.writeFileSync(`${baseStem}-vectors.json`, JSON.stringify(fullDoc));
    fs.writeFileSync(`${legacyWeighed}-vectors.json`, JSON.stringify(weighedDoc));

    const resolved = loadStructuralVectors(legacyWeighed, dir);
    assert.equal(resolved.drawingDoc.strokes.length, 1);
    assert.equal(resolved.structuralVectors.strokes.length, 2);
    assert.equal(resolved.structuralFile, `${baseStem}-vectors.json`);

    // Orphan weighed doc with no sibling base and no structuralSource must throw loudly.
    const orphanStem = path.join(dir, 'orphan-asdrawn-v3');
    fs.writeFileSync(`${orphanStem}-vectors.json`, JSON.stringify(weighedDoc));
    assert.throws(() => loadStructuralVectors(orphanStem, dir), /no unweighed sibling base or structuralSource/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('retention: structural guidance includes every submitted path and dot regardless of part or length', () => {
  const strokes = ['fill', 'tone', 'hatch', 'texture', 'small'].map((part, i) =>
    mkStroke([[2 + 3 * i, 5], [2.01 + 3 * i, 5]], { part, fill: part === 'fill', drop: true }));
  strokes.push(mkStroke([[18, 5]]));
  const guide = buildStructuralGuide({ sheetMm: 20, heightMm: 10, strokes }, 80, 40, .25);
  assert.equal(guide.strokeCount, strokes.length);
  for (const s of strokes) {
    const [x, y] = s.path[0];
    assert.ok(guide.contour[Math.floor(y / .25) * 80 + Math.floor(x / .25)] > 0);
  }
});

test('retention: ink credit follows loaded executed sheet-unit paths, widths and medium; disabled drawing earns none', async () => {
  const { executedInkCredit } = await import('./structural-guide.mjs');
  const { layVectors } = await import('./ink-vectors.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ink-credit-'));
  try {
    const outline = y => [[[2,y-.1],[8,y-.1],[8,y+.1],[2,y+.1]]];
    const strokes = [2,5].map((y,i) => mkStroke([[2,y],[8,y]], {seq:i,medium:i?'graphite':'ink',outline:outline(y),widths:[.2,.2]}));
    fs.writeFileSync(path.join(dir,'drawing-vectors.json'),JSON.stringify({sheetMm:10,heightMm:8,strokes}));
    const { drawingDoc } = loadStructuralVectors('drawing',dir);
    const executed = [], field = new Float32Array(80*64);
    layVectors({...drawingDoc,strokes:drawingDoc.strokes.filter(s=>s.medium==='ink')},field,80,64,.125,d=>d,{each:(s,n,indices)=>{if(n)executed.push({...s,deposited:{width:80,height:64,mm:.125,indices}});}});
    const mask = executedInkCredit(executed,80,64,.125);
    assert.ok(mask.some(Boolean));
    assert.deepEqual([...mask], [...field].map(v=>v>0?1:0));
    assert.equal(mask[Math.floor(5/.125)*80+Math.floor(5/.125)],0,'graphite cannot earn ink credit');
    assert.equal(executedInkCredit([],80,64,.125),null,'--draw 0 has no executed receipt');
    assert.throws(()=>executedInkCredit(strokes,80,64,.125),/measured native/,'prepared vectors alone cannot earn credit');
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});
