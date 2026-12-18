import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { drawing } from './drawing.mjs';
import { installDrawingExecution } from './drawing-execution.mjs';
import { strengthFor, opticalRamp } from '../../../harness/drawing-strength.mjs';
import { MATERIAL_PROFILES } from '../../physics/drawing-materials.mjs';
import { renderLayers } from '../../physics/km.mjs';
import { createSheet } from '../../physics/sheet.mjs';

function makeFixture(dir, vectorsDoc, extraOpts = {}) {
  const stem = path.join(dir, 'test-drawing');
  const imgFile = path.join(dir, 'src.png');
  fs.writeFileSync(`${stem}-vectors.json`, JSON.stringify(vectorsDoc));
  fs.writeFileSync(`${stem}-lines.json`, JSON.stringify({ medium: vectorsDoc.medium, lines: [] }));
  fs.writeFileSync(imgFile, Buffer.from('stub'));
  const w = 120, h = 90, n = w * h;
  const graphitePig = MATERIAL_PROFILES['graphite-HB'].pigment;
  const inkPig = MATERIAL_PROFILES['black-ink'].pigment;
  const pigs = [{ K: [0.2, 0.2, 0.2], S: [0, 0, 0] }];
  const sheetPigs = [...pigs, inkPig, graphitePig];
  const sheet = createSheet({ w, h, n }, sheetPigs);
  const base = Buffer.alloc(n * 3);
  for (let i = 0; i < n; i++) { base[3 * i] = 252; base[3 * i + 1] = 251; base[3 * i + 2] = 248; }
  const opts = {
    draw: '1', drawing: 'first', drawingfile: stem, sheetmm: '120', image: imgFile,
    inkprofile: 'black-ink', outlinemedium: vectorsDoc.medium === 'pencil' ? 'graphite' : 'ink',
    ...extraOpts,
  };
  const opt = (k, d = '') => (k in opts ? String(opts[k]) : d);
  const num = (k, d = 0) => (k in opts ? Number(opts[k]) : d);
  const ctx = {
    JSONL: { append() {} },
    opt, num,
    measurePaper: () => ({ dry: true, waterMax: 0, saturationMax: 0 }),
    liftResist: () => {},
    SPEED_PROFILE: null,
    root: dir,
    out: dir,
    VALUE_CONFIG: null,
    phaseMark() {},
    PX_RAW: new Uint8Array(n * 3).fill(250),
    TARGET_GUARD: { mode: 'off', beginPaint() {}, assertCleanContext() {} },
    w, h, n,
    createBrush: () => null,
    ANCHORS: null,
    paperRGB: [252, 251, 248],
    PIGS: pigs,
    LIGHT_CELLS: 0,
    SMALL: null,
    setClip() {},
    SEP: { ink: new Uint8Array(n) },
    PREP_ERASE: null,
    STAGE_PLAN: null,
    STYLE_ON: () => false,
    INKLOAD: () => 1,
    OUTLINE_MEDIUM: opts.outlinemedium,
    INK: inkPig,
    PENCIL: vectorsDoc.medium === 'pencil',
    PENCIL_STAGE: false,
    GRAPHITE: true,
    SHEET_PIGS: sheetPigs,
    GRAPHITE_AT: 2,
    dry() {},
    dip() {},
    stroke() {},
    pencilDraw() {},
    SC: 1, W2: w, H2: h, N2: n,
    PB: { mm: 120 },
    paper: null,
    INKRES: null,
    PEN_STATE_AUDIT: null,
    drawingCapsFor: () => ({ pressure: 0.5 }),
    penDraw: () => ({ drawn: 0 }),
    OUT_W: w, OUT_H: h,
    O: {},
    GPU_INFO: null,
    base,
    render: () => Buffer.from(renderLayers([sheet.D], sheetPigs, base, n, 1)),
    view: () => Buffer.from(renderLayers([sheet.D], sheetPigs, base, n, 1)),
    picture: () => Buffer.from(renderLayers([sheet.D], sheetPigs, base, n, 1)),
    BRUSH: null,
    UPRIGHT: false,
    highlights: new Uint8Array(n),
    expected: null,
    sheetDensity: null,
    drainFrames: async () => {},
    mark: null,
    WET: false,
    CAL: null,
    snap: null,
    shoot: async () => {},
    FILM_BY_PAINT: false,
    PEN_FRAMES: 1,
    SOURCE_INK: 0,
    planPen: async () => null,
    FRAME_POLICY: { film: false, all: false },
    RECORDING: { filmFrames: k => k },
    AUTHORED_SCRIPT: true,
    RESUMING: false,
    masked: 0,
    drawnCount: 0,
    prepDrawn: 0,
    layers: [],
    sheet,
  };
  installDrawingExecution(ctx,{geometry:()=>({w,h,mm:1}),out:dir});
  return ctx;
}

test('full recording observes every exact ink and graphite vector even with film disabled, without changing the sheet', async () => {
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'vector-recording-'));
 try {
  for(const medium of ['pencil','ink']) {
   const strokes=Array.from({length:8},(_,i)=>({seq:i,dark:.4,fitDark:.4,part:'outline',medium:medium==='ink'&&i<4?'graphite':'ink',path:[[10,10+i*8],[100,10+i*8]],outline:[[[10,9+i*8],[100,9+i*8],[100,11+i*8],[10,11+i*8]]]}));
   const doc={medium,sheetMm:120,heightMm:90,chosen:'lines edit',strokes};
   const frames=[];let off;
   for(const full of [false,true]) {
    const where=path.join(dir,medium+full);fs.mkdirSync(where);
    const ctx=makeFixture(where,doc),counts={ink:0,graphite:0};ctx.RECORDING.everyOperation=full;
    ctx.NATIVE_CAPTURE=(operation,details)=>{counts[operation.replace(/^vector-/,'')]++;if(ctx.RECORDING.everyOperation)frames.push({operation,...details,pixels:Buffer.from(ctx.view())});};
    const checkpoints=[];
    ctx.shoot=async()=>{if(ctx.STAGE.stage==='drawing') checkpoints.push({...ctx.STAGE,pixels:Buffer.from(ctx.view())});};
    const blank=Buffer.from(ctx.view());
    await drawing(ctx);
    assert.deepEqual(checkpoints.flatMap(f=>f.ids),strokes.map(s=>s.seq));
    assert.equal(checkpoints.length,medium==='pencil'?1:2);
    assert.ok(checkpoints.every(f=>!f.laying));
    assert.notDeepEqual(checkpoints[0].pixels,blank);
    assert.deepEqual(checkpoints.at(-1).pixels,Buffer.from(ctx.view()));
    assert.deepEqual(ctx.NATIVE_VECTOR_EXPECTED,medium==='pencil'?{ink:0,graphite:8}:{ink:4,graphite:4});
    assert.deepEqual(counts,ctx.NATIVE_VECTOR_EXPECTED);
    if(!full)off=ctx.sheet.D.map(a=>a.slice());
    else assert.deepEqual(ctx.sheet.D,off,'recording changes no pigment');
   }
   assert.equal(frames.length,8,'one actual native observation per vector');
   assert.equal(frames.filter(f=>f.operation==='vector-graphite').length,medium==='pencil'?8:4);
   for(let i=1;i<frames.length;i++)assert.notDeepEqual(frames[i].pixels,frames[i-1].pixels,'the sheet already contains this new line');
  }
 } finally {fs.rmSync(dir,{recursive:true,force:true});}
});

const resolvedStroke = (over = {}) => ({
  seq: 1, line: 1, part: 'outline', phase: 'growth', object: 0, medium: 'graphite',
  fitDark: 0.5, dark: 0.5,
  path: [[10, 45], [110, 45]], widths: [1, 1],
  outline: [[[10, 44.5], [110, 44.5], [110, 45.5], [10, 45.5]]],
  ...over,
});

test('zero contrast retains submitted geometry without pigment, while positive unresolvable strokes still throw', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plate-drawing-zero-'));
  try {
    // 1) Calibrated weighed drawing with contrast: 0
    const zeroDoc = {
      medium: 'pencil', sheetMm: 120, heightMm: 90,
      chosen: 'as drawn: weighed to what the source draws',
      weighed: { kind: 'pencil', contrast: 0, share: 0, density: 10 },
      strokes: [resolvedStroke()],
    };
    const ctx1 = makeFixture(dir, zeroDoc);
    await drawing(ctx1);
    assert.equal(ctx1.OPENING_VECTORS.doc.strokes.length,1,'calibration preserves the submitted stroke');
    assert.equal(ctx1.drawnCount,1,'the zero-strength command remains in the execution count');
    assert.equal(ctx1.EXECUTED_INK_PATHS.length,0,'zero pigment earns no executed-ink credit');
    assert.equal(Math.max(...ctx1.sheet.D[2]), 0);

    // 2) Direct vectorHand with an intentional dark: 0 stroke (no Auto weighed field)
    const dir2 = path.join(dir, 'direct-zero');
    fs.mkdirSync(dir2);
    const directZero = { medium: 'pencil', sheetMm: 120, heightMm: 90, chosen: 'lines edit', strokes: [resolvedStroke({ dark: 0 })] };
    const ctx2 = makeFixture(dir2, directZero);
    await drawing(ctx2);
    assert.equal(ctx2.drawnCount,1);
    assert.equal(ctx2.EXECUTED_INK_PATHS.length,0);
    assert.equal(Math.max(...ctx2.sheet.D[2]), 0);

    // 3) Control: positive-darkness stroke too small to hit any cell sample STILL throws inked no cell
    const dir3 = path.join(dir, 'too-fine');
    fs.mkdirSync(dir3);
    const tiny = {
      medium: 'pencil', sheetMm: 120, heightMm: 90, chosen: 'lines edit',
      strokes: [{ seq: 1, medium: 'graphite', dark: 0.5, path: [[10.01, 45.01], [10.02, 45.01]], widths: [0.001, 0.001], outline: [[[10.01, 45.01], [10.02, 45.01], [10.02, 45.011], [10.01, 45.011]]] }],
    };
    const ctx3 = makeFixture(dir3, tiny);
    await assert.rejects(() => drawing(ctx3), /inked no cell/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('authored lines edit is never overwritten by Auto plate calibration even if a stale weighed tag is present', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plate-drawing-edit-'));
  try {
    const editedDoc = {
      medium: 'pencil', sheetMm: 120, heightMm: 90,
      chosen: 'lines edit',
      weighed: { kind: 'pencil', contrast: 12, share: 0.45012, density: 10 },
      strokes: [resolvedStroke({ dark: 0.0563, darkAsDrawn: 0.22506, fitDark: 0.5 })],
    };
    const ctx = makeFixture(dir, editedDoc);
    await drawing(ctx);
    assert.equal(ctx.OPENING_VECTORS.refinedStrength, undefined, 'plate calibration must not run on an authored lines edit');
    assert.equal(ctx.OPENING_VECTORS.doc.strokes[0].dark, 0.0563, 'quarter-weight authored darkness stays 0.0563');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('plate calibration passes --inkfill into strengthFor so deposited L* matches requested L*', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plate-drawing-inkfill-'));
  try {
    const fillStroke = {
      seq: 1, line: 1, part: 'fill', medium: 'ink', fill: true, fitDark: 0.5, dark: 0.5,
      outline: [[[20, 40], [100, 40], [100, 50], [20, 50]]],
    };
    const fillDoc = {
      medium: 'ink', sheetMm: 120, heightMm: 90, fills: 'marked',
      chosen: 'as drawn: weighed to what the source draws',
      weighed: { kind: 'ink', contrast: 12, share: 1, density: 10 },
      strokes: [fillStroke],
    };
    const expected = strengthFor(fillDoc, { kind: 'ink', inkProfile: 'black-ink', contrast: 12 }, { nativeWidth: 120, nativeHeight: 90, fill: 0.25 });
    const ctx = makeFixture(dir, fillDoc, { inkfill: '0.25' });
    await drawing(ctx);
    assert.equal(ctx.OPENING_VECTORS.refinedStrength.fill, 0.25);
    assert.ok(Math.abs(ctx.OPENING_VECTORS.refinedStrength.share - expected.share) < 1e-6);
    const inkPig = MATERIAL_PROFILES['black-ink'].pigment;
    const white = Buffer.alloc(3, 255);
    const cellInk = ctx.sheet.D[1][45 * 120 + 60];
    const rgb = renderLayers([[Float32Array.of(cellInk)]], [inkPig], white, 1, 1);
    const depositedDark = 1 - (rgb[0] + rgb[1] + rgb[2]) / 765;
    const curve = opticalRamp('black-ink');
    const depositedL = curve(0) - curve(depositedDark);
    assert.ok(Math.abs(depositedL - 12) < 0.5, `deposited L* (${depositedL.toFixed(3)}) must match requested 12 L* within 8-bit ramp quantization`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('an unattainable booked-wash contrast records adaptation and the sheet continues regardless of shortfall size', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plate-drawing-capped-'));
  const origLog = console.log;
  const logs = [];
  console.log = (...args) => logs.push(args.join(' '));
  try {
    const halfCellStroke = {
      seq: 1, line: 1, part: 'fill', medium: 'ink', fill: true, fitDark: 1, dark: 1,
      outline: [[[10, 44], [110, 44], [110, 44.5], [10, 44.5]]],
    };
    // Dark uniform booked wash across the whole 120x90 sheet (PIGS[0] has K=[0.2,0.2,0.2]; mix [2.5] gives RGB ~153 -> darker ground)
    const darkLayers = [{ shapes: [{ mix: [3.5], _runs: [0, 120 * 90] }] }];
    // Compute exact attainable peak on that booked wash background
    const darkPig = { K: [0.2, 0.2, 0.2], S: [0, 0, 0] };
    const { plannedLineBackground } = await import('../../../harness/planned-line-background.mjs');
    const bg = plannedLineBackground(darkLayers, [darkPig], [252, 251, 248], 120, 90);
    const bgRGB = [bg.data[0], bg.data[1], bg.data[2]];
    const curve = opticalRamp('black-ink', bgRGB);
    const peak = curve(0) - curve(0.45);

    const cappedDoc = {
      medium: 'ink', sheetMm: 120, heightMm: 90, fills: 'marked',
      chosen: 'as drawn: weighed to what the source draws',
      weighed: { kind: 'ink', contrast: +(peak + 1.5).toFixed(2), share: 1, density: 10 },
      strokes: [halfCellStroke],
    };
    const ctx1 = makeFixture(dir, cappedDoc);
    ctx1.layers = darkLayers;
    await drawing(ctx1);
    assert.equal(ctx1.DRAWING_ANSWER.status, 'adapted');
    assert.ok(ctx1.DRAWING_ANSWER.shortfall > 1.4);
    assert.ok(logs.some(l => /DRAWING ADAPTED: requested .* attained /.test(l)), 'loud log line emitted');
    const laid = JSON.parse(fs.readFileSync(path.join(dir, 'drawing-laid.json'), 'utf8'));
    assert.equal(laid.strength.status, 'adapted');
    assert.equal(laid.strength.requestedContrast, cappedDoc.weighed.contrast);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir,'drawing-answer.json'))).status,'adapted');

    // A larger physical limitation also answers explicitly and continues.
    const dir2 = path.join(dir, 'too-far');
    fs.mkdirSync(dir2);
    const overDoc = {
      ...cappedDoc,
      weighed: { kind: 'ink', contrast: +(peak + 3.5).toFixed(2), share: 1, density: 10 },
    };
    const ctx2 = makeFixture(dir2, overDoc);
    ctx2.layers = darkLayers;
    await drawing(ctx2);
    assert.equal(ctx2.DRAWING_ANSWER.status,'adapted');
    assert.ok(ctx2.DRAWING_ANSWER.shortfall > 3.4);
  } finally {
    console.log = origLog;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
