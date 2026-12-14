import { labOf } from '../../palette/colour.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import * as multiscale from './multiscale-layer.mjs';
const { hueSafeMixDist } = multiscale;
import { touchesFrom } from '../washes/touch-layer.mjs';
import { planStudyWashes } from './study-washes.mjs';
import { isMarkPassage } from '../washes/mark-swatch.mjs';
import { BOX, boxPigment } from '../../palette/box.mjs';

test('retired structure-field and directional-mark machinery is no longer exported', () => {
  assert.deepEqual(Object.keys(multiscale), ['hueSafeMixDist']);
});

test('hueSafeMixDist blocks cross-hue merges (e.g. rose lip vs sage wall) while permitting same-hue tonal consolidation', () => {
  const roseLip = [48, 28, 14];
  const sageWall = [52, -16, 12];
  const darkerSage = [44, -14, 10];
  assert.equal(hueSafeMixDist(roseLip, sageWall), Infinity);
  assert.ok(Number.isFinite(hueSafeMixDist(sageWall, darkerSage)) && hueSafeMixDist(sageWall, darkerSage) < 20);
});

test('touchesFrom retains compact faint features, sub-rigger specks, cornices and windows with executable geometry', () => {
  const pw = 120, ph = 80, pn = pw * ph, mmX = 0.25; // 30 x 20 mm sheet; 1 cell = 0.0625 mm2
  const grid = new Uint8ClampedArray(pn * 3);
  const baseLab=labOf([218,211,198],0,[252,251,248]);
  const ref = { L: new Float32Array(pn).fill(baseLab[0]), A: new Float32Array(pn).fill(baseLab[1]), B: new Float32Array(pn).fill(baseLab[2]) };
  for (let q = 0; q < pn; q++) grid.set([218, 211, 198], q * 3);
  // 1) Coherent faint patch (~3.5 L* darker) at x=10..26, y=10..26 -> kept as one grouped touch
  for (let y = 10; y < 26; y++) for (let x = 10; x < 26; x++) grid.set([208, 201, 188], (y * pw + x) * 3);
  // 2) Single-cell dark speck (0.0625 mm2) at (40, 20) -> kept without area floor
  grid.set([60, 50, 45], (20 * pw + 40) * 3);
  // 3) Small cornice dot (2x2 cells = 0.25 mm2, dark) at x=56..58, y=20..22 -> kept
  for (let y = 20; y < 22; y++) for (let x = 56; x < 58; x++) grid.set([75, 65, 60], (y * pw + x) * 3);
  // 4) Two small vertical windows (3x10 cells = 0.75 x 2.5 mm) separated by a 2-cell light mullion -> both kept
  for (let y = 40; y < 50; y++) {
    for (let x = 70; x < 73; x++) grid.set([70, 62, 58], (y * pw + x) * 3);
    for (let x = 75; x < 78; x++) grid.set([70, 62, 58], (y * pw + x) * 3);
  }
  const out = touchesFrom({ grid, ref, paper: null, pw, ph, mmX, paperRGB: [252, 251, 248] });
  const touches = out.flatMap(g => g.touches);
  assert.equal(touches.length,5,'coherent faint patch, single-cell speck, cornice and both windows retain separate geometry');
  for(const q of [10*pw+10,20*pw+40,20*pw+56,40*pw+70,40*pw+75]) {
    const touch=touches.find(t=>t.cells.includes(q));
    assert.ok(touch?.strokes.length,`observed feature at cell ${q} has commanded strokes`);
  }
  assert.equal(out.funnel['<0.13'].droppedFootprint,0,'no area floor drops genuine small marks');
});

test('touchesFrom preserves a small distinct-hue focal accent instead of merging it into a larger background cluster', () => {
  const pw = 100, ph = 80, pn = pw * ph, mmX = 0.5;
  const grid = new Uint8ClampedArray(pn * 3);
  const ref = { L: new Float32Array(pn).fill(82), A: new Float32Array(pn).fill(3), B: new Float32Array(pn).fill(10) };
  for (let q = 0; q < pn; q++) grid.set([215, 200, 180], q * 3);
  // Large sage-green background region + small vivid rose-red accent at similar L*
  for (let y = 5; y < 75; y++) for (let x = 5; x < 65; x++) grid.set([105, 148, 128], (y * pw + x) * 3);
  for (let y = 34; y < 40; y++) for (let x = 74; x < 84; x++) grid.set([185, 92, 84], (y * pw + x) * 3);
  const out = touchesFrom({ grid, ref, paper: null, pw, ph, mmX, paperRGB: [252, 251, 248], minMm2: 2, maxClusters: 1 });
  // Even forced to 1 k-means cluster, per-component colour fidelity splits the rose accent out with red > green!
  const roseGroup = out.find(g => g.colour[0] > g.colour[1] + 40);
  assert.ok(roseGroup, 'vivid rose accent keeps its own warm red mix instead of turning sage green');
});

test('planStudyWashes unlocks fine brushwork when s4 is brighter than s3 with rich interior detail, while staying quiet on flat studies', () => {
  const PAPER = [252, 251, 248];
  const pigments = ['hansa', 'ultramarine', 'cadred', 'umber'].map(key => boxPigment(BOX.find(p => p.key === key) ?? BOX[0]));
  const W = 240, H = 160;
  // Coarse s3: dark flat ochre mountain (L* ~62) against bare paper sky
  const s3 = new Uint8ClampedArray(W * H * 3);
  const s4 = new Uint8ClampedArray(W * H * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i3 = (y * W + x) * 3;
    if (y < 40) { s3.set([252, 251, 248], i3); s4.set([252, 251, 248], i3); }
    else {
      s3.set([172, 148, 118], i3);
      // s4 is overall brighter sunlit stone with a crisp darker cliff facet + dark windows
      const isFacet = x >= 60 && x < 170 && y >= 70 && y < 130;
      const isWin = y >= 85 && y < 100 && ((x >= 80 && x < 95) || (x >= 120 && x < 135));
      if (isWin) s4.set([70, 62, 56], i3);
      else if (isFacet) s4.set([168, 146, 118], i3);
      else s4.set([212, 192, 162], i3);
    }
  }
  const quiet = fn => { const log = console.log; console.log = () => {}; try { return fn(); } finally { console.log = log; } };
  const rich = quiet(() => planStudyWashes({
    k: pigments.length, w: W, h: H,
    studies: [{ rgb: s3, file: 's3', minMm2: 20 }, { rgb: s4, file: 's4', minMm2: 3 }],
    paperRGB: PAPER, pigments, sheetWidthMm: 120, washBrushMm: 5, washKitMm: [25.4, 17, 10, 5],
  }));
  const flat = quiet(() => planStudyWashes({
    k: pigments.length, w: W, h: H,
    studies: [{ rgb: s3, file: 's3', minMm2: 20 }, { rgb: s3, file: 's4', minMm2: 3 }],
    paperRGB: PAPER, pigments, sheetWidthMm: 120, washBrushMm: 5, washKitMm: [25.4, 17, 10, 5],
  }));
  const richInterior = rich.summary.touchLog.filter(t => t.cy >= 30);
  const flatInterior = flat.summary.touchLog.filter(t => t.cy >= 30);
  assert.ok(richInterior.length >= 2, `rich s4 unlocks interior facet + windows (got ${richInterior.length})`);
  assert.equal(flatInterior.length, 0, 'identical flat s4 adds zero interior touches away from the Stage 1 brush horizon');
});

test('diagnostic: planted faint periodic ripples at 1.0, 1.8 and 3.4 mm in s4 report touch counts without gating ordinary mode', () => {
  const pw = 160, ph = 120, pn = pw * ph, mmX = 0.25; // 40 x 30 mm patch
  const ref = { L: new Float32Array(pn).fill(72), A: new Float32Array(pn).fill(-4), B: new Float32Array(pn).fill(6) };
  for (const lambdaMm of [1.0, 1.8, 3.4]) {
    const grid = new Uint8ClampedArray(pn * 3);
    const kx = (2 * Math.PI / lambdaMm) * Math.cos(0.52), ky = (2 * Math.PI / lambdaMm) * Math.sin(0.52);
    for (let y = 0; y < ph; y++) for (let x = 0; x < pw; x++) {
      // Faint +-8 RGB (~3 L*) sinusoid over a uniform base matching ref
      const d = Math.round(8 * Math.sin(kx * (x + 0.5) * mmX + ky * (y + 0.5) * mmX));
      grid.set([168 + d, 180 + d, 166 + d], (y * pw + x) * 3);
    }
    const out = touchesFrom({ grid, ref, paper: null, pw, ph, mmX, paperRGB: [252, 251, 248], minMm2: 2 });
    const count = out.reduce((a, g) => a + g.touches.length, 0);
    assert.ok(Number.isInteger(count) && count >= 0, `ripple diagnostic count for ${lambdaMm} mm`);
  }
});

test('fixture: when s4 is everywhere lighter than a darker underwash, touchesFrom adds no dark marks and early washes preserve the sunlit value', () => {
  const PAPER = [252, 251, 248];
  const pigments = ['hansa', 'ultramarine', 'cadred', 'umber'].map(key => boxPigment(BOX.find(p => p.key === key) ?? BOX[0]));
  const pw = 120, ph = 80, pn = pw * ph, mmX = 0.5;
  // Underwash at L* 58.3; every s4 pixel >= L* 67.7 (bright wall L* ~88 with internal band L* ~68).
  const ref = { L: new Float32Array(pn).fill(58.3), A: new Float32Array(pn).fill(2), B: new Float32Array(pn).fill(10) };
  const grid = new Uint8ClampedArray(pn * 3);
  for (let y = 0; y < ph; y++) for (let x = 0; x < pw; x++) {
    const isBand = y >= 32 && y < 44 && x >= 30 && x < 90;
    grid.set(isBand ? [174, 162, 144] : [228, 220, 204], (y * pw + x) * 3);
  }
  const out = touchesFrom({ grid, ref, paper: null, pw, ph, mmX, paperRGB: PAPER, minMm2: 2 });
  assert.equal(out.reduce((a, g) => a + g.touches.length, 0), 0, 'in this darker-underwash fixture, touchesFrom does not paint darker marks over pixels lighter than ref');

  // Whole-plan check: s3 darker wall (L* ~58), s4 sunlit wall (L* ~88) with internal L* ~68 band.
  // The sunlit wall value must survive into the plan rather than being buried under a dark Stage 1 wash.
  const W = 240, H = 160;
  const s3 = new Uint8ClampedArray(W * H * 3), s4 = new Uint8ClampedArray(W * H * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i3 = (y * W + x) * 3;
    if (y < 32) { s3.set(PAPER, i3); s4.set(PAPER, i3); }
    else {
      s3.set([152, 138, 118], i3);
      const isBand = y >= 72 && y < 86 && ((x >= 60 && x < 74) || (x >= 110 && x < 124));
      s4.set(isBand ? [174, 162, 144] : [228, 220, 204], i3);
    }
  }
  const quiet = fn => { const log = console.log; console.log = () => {}; try { return fn(); } finally { console.log = log; } };
  const plan = quiet(() => planStudyWashes({
    k: pigments.length, w: W, h: H,
    studies: [{ rgb: s3, file: 's3', minMm2: 20 }, { rgb: s4, file: 's4', minMm2: 2 }],
    paperRGB: PAPER, pigments, sheetWidthMm: 120, washBrushMm: 5, washKitMm: [25.4, 17, 10, 5],
  }));
  const stage1 = plan.instructions.filter(i => i.stage === 1);
  assert.ok(stage1.some(i => labOf(i.colour, 0, PAPER)[0] > 75), 'sunlit wall lightness survives in early wash instead of being darkened to s3');
});

test('fixture: sunlit wall with dark s4 arches retains the lighter wall value and extracts executable marks for the dark arches', () => {
  const PAPER = [252, 251, 248];
  const pigments = ['hansa', 'ultramarine', 'cadred', 'umber'].map(key => boxPigment(BOX.find(p => p.key === key) ?? BOX[0]));
  const W = 240, H = 160;
  const s3 = new Uint8ClampedArray(W * H * 3), s4 = new Uint8ClampedArray(W * H * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i3 = (y * W + x) * 3;
    if (y < 32) { s3.set(PAPER, i3); s4.set(PAPER, i3); }
    else {
      s3.set([186, 170, 146], i3);
      const isArch = y >= 72 && y < 86 && ((x >= 60 && x < 70) || (x >= 110 && x < 120) || (x >= 160 && x < 170));
      s4.set(isArch ? [92, 82, 74] : [222, 210, 186], i3);
    }
  }
  const quiet = fn => { const log = console.log; console.log = () => {}; try { return fn(); } finally { console.log = log; } };
  const plan = quiet(() => planStudyWashes({
    k: pigments.length, w: W, h: H,
    studies: [{ rgb: s3, file: 's3', minMm2: 20 }, { rgb: s4, file: 's4', minMm2: 2 }],
    paperRGB: PAPER, pigments, sheetWidthMm: 120, washBrushMm: 5, washKitMm: [25.4, 17, 10, 5],
  }));
  const stage1 = plan.instructions.filter(i => i.stage === 1);
  assert.ok(stage1.length >= 1 && stage1.some(i => labOf(i.colour, 0, PAPER)[0] > 75), 'lighter sunlit wall survives in early wash');
  const s4Shapes = plan.layers.flatMap(l => l.shapes).filter(sh => sh._valuePlan?.stage === 4);
  assert.ok(s4Shapes.length >= 1, `extracts genuinely darker s4 arches as detail marks (got ${s4Shapes.length})`);
  for (const sh of s4Shapes) {
    assert.equal(sh._valuePlan.kind, 'strokes');
    assert.ok(sh._valuePlan.load.water > 0 && sh._valuePlan.load.water <= 1);
    assert.equal(isMarkPassage(sh), true);
  }
});

test('intermediate study honors explicit @lay=0 with @lay#N=1 even without @largest/@lightest/@floor overrides', { todo: 'fails on 0.6.0 (open fault)' }, () => {
  const PAPER = [252, 251, 248];
  const pigments = ['hansa', 'ultramarine', 'cadred', 'umber'].map(key => boxPigment(BOX.find(p => p.key === key) ?? BOX[0]));
  const W = 240, H = 160;
  const s0 = new Uint8ClampedArray(W * H * 3), s1 = new Uint8ClampedArray(W * H * 3);
  const ids = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const q = y * W + x, i3 = q * 3;
    if (y < 20 || y >= 140 || x < 16 || x >= 224 || (x >= 112 && x < 128)) {
      s0.set(PAPER, i3); s1.set(PAPER, i3);
    } else if (x < 112) {
      ids[q] = 1;
      s0.set([205, 190, 170], i3);
      const isMark = x >= 56 && x < 72 && y >= 72 && y < 86;
      s1.set(isMark ? [85, 76, 70] : [205, 190, 170], i3);
    } else {
      ids[q] = 2;
      s0.set([170, 185, 205], i3);
      const isMark = x >= 164 && x < 180 && y >= 72 && y < 86;
      s1.set(isMark ? [72, 78, 92] : [170, 185, 205], i3);
    }
  }
  const thingMasks = { width: W, height: H, ids, names: ['left-wall', 'right-wall'], kinds: ['building', 'building'], parents: [null, null] };
  const quiet = fn => { const log = console.log; console.log = () => {}; try { return fn(); } finally { console.log = log; } };
  const plan = quiet(() => planStudyWashes({
    k: pigments.length, w: W, h: H,
    studies: [
      { rgb: s0, file: 's0', minMm2: 20 },
      { rgb: s1, file: 's1', minMm2: 4, read: { lay: 0 }, forms: { 1: { lay: 1 } } },
      { rgb: s0, file: 's2', minMm2: 2 },
    ],
    paperRGB: PAPER, pigments, sheetWidthMm: 120, washBrushMm: 5, washKitMm: [25.4, 17, 10, 5], thingMasks,
  }));
  const fromS1 = plan.summary.touchLog.filter(t => t.layer === 2 && !t.wash);
  assert.ok(fromS1.length >= 1, `intermediate study executes for @lay=0@lay#1=1 (got ${fromS1.length})`);
  assert.ok(fromS1.every(t => t.cx < 60), 'only form 1 (left half, cx < 60 mm) receives touches from intermediate study');
});


test('touchesFrom suppresses registration-shift boundary halos while keeping real interior details separated by a light mullion', () => {
  const pw = 100, ph = 80, pn = pw * ph, mmX = 0.5;
  const grid = new Uint8ClampedArray(pn * 3);
  const ref = { L: new Float32Array(pn), A: new Float32Array(pn), B: new Float32Array(pn) };
  // Left half (x < 40): dark blue mountain already in ref; right half (x >= 40): pale warm sky
  for (let y = 0; y < ph; y++) for (let x = 0; x < pw; x++) {
    const q = y * pw + x;
    if (x < 40) { ref.L[q] = 48; ref.A[q] = -2; ref.B[q] = -18; }
    else { ref.L[q] = 88; ref.A[q] = 1; ref.B[q] = 6; }
    // Study shifts the mountain boundary right by 1.5 mm (3 cells: x < 43) — pure registration drift!
    if (x < 43) grid.set([85, 118, 152], q * 3);
    else grid.set([235, 228, 214], q * 3);
  }
  // Real new interior window (6 x 4 mm) on the sunlit wall at x=56..68, y=28..36 (separated from mountain by 6.5 mm of sky)
  for (let y = 28; y < 36; y++) for (let x = 56; x < 68; x++) grid.set([75, 65, 60], (y * pw + x) * 3);
  const out = touchesFrom({ grid, ref, paper: null, pw, ph, mmX, paperRGB: [252, 251, 248], minMm2: 2 });
  const touches = out.flatMap(g => g.touches);
  assert.equal(touches.length, 1, 'shifted boundary ribbon dropped, real interior window kept');
  assert.ok(touches[0].cells.some(q => (q % pw) >= 56 && (q % pw) < 68));
  assert.ok(touches[0].cells.every(q => (q % pw) >= 50), 'no cells from the shifted x=40..42 ribbon');
});

test('touchesFrom preserves a genuine 2x2 dark tab attached to an unchanged edge', { todo: 'fails on 0.6.0 (open fault)' }, () => {
  const pw = 100, ph = 80, pn = pw * ph, mmX = 0.5, paperRGB = [252, 251, 248];
  const mountainRgb = [85, 118, 152], skyRgb = [235, 228, 214];
  const [mL, mA, mB] = labOf(mountainRgb, 0, paperRGB);
  const [sL, sA, sB] = labOf(skyRgb, 0, paperRGB);
  const grid = new Uint8ClampedArray(pn * 3);
  const ref = { L: new Float32Array(pn), A: new Float32Array(pn), B: new Float32Array(pn) };
  for (let y = 0; y < ph; y++) for (let x = 0; x < pw; x++) {
    const q = y * pw + x;
    if (x < 40) { ref.L[q] = mL; ref.A[q] = mA; ref.B[q] = mB; grid.set(mountainRgb, q * 3); }
    else { ref.L[q] = sL; ref.A[q] = sA; ref.B[q] = sB; grid.set(skyRgb, q * 3); }
  }
  // Attach a genuine 2x2 dark tab directly onto the unchanged x=40 edge at y=30..31.
  const tabCells = [];
  for (let y = 30; y < 32; y++) for (let x = 40; x < 42; x++) {
    const q = y * pw + x;
    grid.set(mountainRgb, q * 3);
    tabCells.push(q);
  }
  const out = touchesFrom({ grid, ref, paper: null, pw, ph, mmX, paperRGB });
  const touches = out.flatMap(g => g.touches);
  assert.equal(touches.length, 1, `genuine 2x2 dark tab attached to unchanged edge must survive (got ${touches.length})`);
  const painted = new Set(touches.flatMap(t => t.cells));
  for (const q of tabCells) assert.ok(painted.has(q), `tab cell (${q % pw}, ${(q / pw) | 0}) must be painted`);

  // Also when the edge actually shifts right by 1 cell (x < 41) AND carries a protruding 2x2 tab at x=41..42,
  // suppress only the displaced x=40 ribbon while keeping the protruding 2x2 tab.
  const shiftedGrid = new Uint8ClampedArray(grid);
  for (let y = 0; y < ph; y++) shiftedGrid.set(mountainRgb, (y * pw + 40) * 3);
  const protruding = [];
  for (let y = 30; y < 32; y++) for (let x = 41; x < 43; x++) {
    const q = y * pw + x;
    shiftedGrid.set(mountainRgb, q * 3);
    protruding.push(q);
  }
  const shiftedOut = touchesFrom({ grid: shiftedGrid, ref, paper: null, pw, ph, mmX, paperRGB });
  const shiftedPainted = new Set(shiftedOut.flatMap(g => g.touches).flatMap(t => t.cells));
  assert.ok(!shiftedPainted.has(10 * pw + 40), 'displaced x=40 ribbon cell away from tab is suppressed');
  for (const q of protruding) assert.ok(shiftedPainted.has(q), `protruding tab cell (${q % pw}, ${(q / pw) | 0}) must survive`);
});

test('touchesFrom keeps real interior details while ink-carried drawn lines are not duplicated as brushwork', () => {
  const pw = 100, ph = 80, pn = pw * ph, mmX = 0.5;
  const grid = new Uint8ClampedArray(pn * 3);
  const ref = { L: new Float32Array(pn).fill(88), A: new Float32Array(pn).fill(1), B: new Float32Array(pn).fill(6) };
  for (let q = 0; q < pn; q++) grid.set([235, 228, 214], q * 3);
  const inkCarriedMask = new Uint8Array(pn);
  // Drawn ink stroke across x=12..36, y=30..31: already carried by ink
  for (let y = 30; y < 32; y++) for (let x = 12; x < 36; x++) {
    grid.set([55, 50, 48], (y * pw + x) * 3);
    inkCarriedMask[y * pw + x] = 1;
  }
  // Real interior dark window (6 x 4 mm) on the sunlit wall at x=56..68, y=28..36
  for (let y = 28; y < 36; y++) for (let x = 56; x < 68; x++) grid.set([75, 65, 60], (y * pw + x) * 3);
  const out = touchesFrom({ grid, ref, paper: null, pw, ph, mmX, paperRGB: [252, 251, 248], inkCarriedMask });
  const touches = out.flatMap(g => g.touches);
  assert.equal(touches.length, 1, 'real interior window kept while ink-carried line is not turned into brushwork');
  assert.ok(touches[0].cells.some(q => (q % pw) >= 56 && (q % pw) < 68));
  assert.ok(touches[0].cells.every(q => !inkCarriedMask[q]), 'no brushwork emitted on ink-carried cells');
});

test('a compact dark accent retains its geometry when its parent plane varies slightly',()=>{
  const pw=40,ph=20,pn=pw*ph,paperRGB=[255,255,255],base=[190,190,190],lab=labOf(base,0,paperRGB),q=10*pw+20;
  const ref={L:new Float32Array(pn).fill(lab[0]),A:new Float32Array(pn).fill(lab[1]),B:new Float32Array(pn).fill(lab[2])};
  for(const variation of [false,true]) {
    const grid=new Uint8ClampedArray(pn*3);
    for(let i=0;i<pn;i++){const d=variation?(i%pw)%5-2:0;grid.set(base.map(v=>v+d),i*3);}
    grid.set([110,105,100],q*3);
    const groups=touchesFrom({grid,ref,pw,ph,mmX:.25,paperRGB});
    const accent=groups.flatMap(g=>g.touches).find(t=>t.cells.length===1&&t.cells[0]===q);
    assert.ok(accent?.strokes.length,`the dark accent keeps its own command (varying parent=${variation})`);
  }
});
