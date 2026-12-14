import test from 'node:test';
import { studyShapesDoc } from './study-shapes-out.mjs';
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { planStudyWashes, nestParents, GLAZE_STEP_L } from './study-washes.mjs';
import { strokeFootprint } from '../washes/wash-coverage.mjs';
import { laneFill } from '../washes/sweep-fill.mjs';
import { BOX, boxPigment } from '../../palette/box.mjs';
import { labOf } from '../../palette/colour.mjs';
import { filmLab } from '../washes/puddles.mjs';

// These fixtures exercise authored cluster composition. Auto's fitted-form route
// (including single studies and no SAM) is covered in form-passages.test.mjs.
const CLUSTER_READ = { join: GLAZE_STEP_L };

const PAPER = [252, 251, 248], pigments = ['hansa', 'ultramarine', 'cadred', 'umber'].map(key => boxPigment(BOX.find(p => p.key === key) ?? BOX[0]));
// a block-in study, 160 x 100 mm on 0.5 mm cells: a tan wall with a darker tan cast shadow on it, a dark blue door,
// white paper round it, and (with `rim`) a one-cell anti-aliased rim of an in-between colour round the door
function study({ rim = false } = {}) {
  const w = 320, h = 200, rgb = new Uint8ClampedArray(w * h * 3);
  for (let i = 0; i < w * h; i++) {
    const x = (i % w) / 2, y = ((i / w) | 0) / 2; let c = [255, 255, 255];
    if (x >= 20 && x < 140 && y >= 15 && y < 90) {
      c = [225, 200, 160];
      if (x - 30 > (y - 25) * 0.5 && x - 30 < (y - 25) * 0.5 + 25 && y >= 25 && y < 75) c = [170, 145, 110];
      if (x >= 95 && x < 110 && y >= 55 && y < 90) c = [45, 55, 75];
      if (rim && x >= 94.5 && x < 110.5 && y >= 54.5 && y < 55) c = [130, 120, 115];
    }
    rgb.set(c, i * 3);
  }
  return { w, h, rgb };
}
function plan(st) {
  const log = console.log; console.log = () => {};
  try { return planStudyWashes({ k: pigments.length, w: st.w, h: st.h, studies: [{ rgb: st.rgb, file: 'test', read: CLUSTER_READ }], paperRGB: PAPER, pigments, sheetWidthMm: 160, washBrushMm: 5, washKitMm: [38, 25.4, 7, 5] }); } finally { console.log = log; }
}

test('the study\'s flat shapes: three painted, the white left as paper, each one mix', () => {
  // (the rim, 8 mm2, is under the study's least size of 12 mm2 and joins a neighbour)
  const p = planWith(study({ rim: true }), {}, null, 12);
  assert.equal(p.summary.shapes - p.summary.paperShapes, 3, JSON.stringify(p.summary));
  assert.ok(p.summary.reservedShare > 0.35, 'the paper round the wall');
  // the wall one wash; the shadow and the door each built by two or more glazes
  const washes = p.instructions.filter(q => q.stage !== 2);
  assert.equal(washes.filter(q => !q.glaze).length, 1);
  assert.ok(washes.filter(q => q.glaze && q.castShadow).length >= 2 && washes.filter(q => q.glaze && !q.castShadow).length >= 2, washes.map(q => q.thing).join(' | '));
  assert.ok(p.mixes.every(m => m.mix.length === pigments.length));
  // the shapes as read, before they become washes, come back with the plan for writing out (study-shapes-out.mjs): a label for every plan cell, a colour and a cell count for every shape
  const r = p.studyShapes; assert.equal(r.label.length, r.pw * r.ph); assert.equal(r.shapes.length, p.summary.shapes); assert.equal(r.shapes.reduce((a, x) => a + x.cells, 0), r.pw * r.ph); assert.equal(r.shapes.filter(x => x.light).length, p.summary.paperShapes);
  assert.equal(studyShapesDoc(r).shapes.filter(x => !x.paper && x.polygons.length).length, 3);
});

test('wash within wash: the wall is laid first and carried under its shadow; the shadow goes over it dry; the door is last', () => {
  const p = plan(study()), washes = p.instructions.filter(q => q.stage !== 2);
  const L = washes.map(q => labOf(q.colour, 0, PAPER)[0]);
  // (the shadow and the door are glazed, each glaze darker than the last, every first glaze before any second; the later
  // studies' touches are the last value step)
  assert.deepEqual(washes.map(q => q.stage), [1, ...washes.slice(1).map(() => 3)]);
  const step = q => Number(/glaze (\d) of/.exec(q.thing)?.[1] ?? 0);
  for (let i = 2; i < washes.length; i++) assert.ok(step(washes[i]) >= step(washes[i - 1]), washes.map(q => q.thing).join(' | '));
  assert.ok(L.slice(1).every(v => v < L[0]), L.join(' '));
  // the wall's wash covers the shadow too: nearly the whole wall less the door
  assert.ok(washes[0].areaMm2 > 0.85 * (120 * 75 - 15 * 35), `${washes[0].areaMm2}`);
  assert.ok(p.layers.every(l => l.shapes.every(s => s._valuePlan.strokes.every(st => st.points.every(q => Number.isFinite(q[0]) && Number.isFinite(q[1]))))));
});

test('nesting: a darker shape of like hue nests on the lighter one it borders; a shape of another hue does not', () => {
  const shapes = [
    { lab: [85, 5, 25], chroma: 25, paper: false, rim: 100, border: new Map([[1, 40], [2, 20]]) },
    { lab: [65, 4, 19], chroma: 19, paper: false, rim: 80, border: new Map([[0, 40]]) },
    { lab: [30, 0, -25], chroma: 25, paper: false, rim: 60, border: new Map([[0, 20]]) },
  ];
  assert.deepEqual(nestParents(shapes), [-1, 0, -1]);
});

test('a shadow falls only on a lighter shape at least its size: a large shape beside a small paler strip of its hue is laid as a plain wash, not a cool glaze', () => {
  // a teal-grey background over the whole study with a 60 x 2 mm paler strip of its hue in it (Manet's background)
  const w = 320, h = 200, rgb = new Uint8ClampedArray(w * h * 3);
  for (let i = 0; i < w * h; i++) { const x = (i % w) / 2, y = ((i / w) | 0) / 2; rgb.set(x >= 50 && x < 110 && y >= 48 && y < 50 ? [180, 198, 191] : [142, 165, 157], i * 3); }
  const p = plan({ w, h, rgb }), washes = p.instructions.filter(q => q.stage !== 2);
  assert.ok(!washes.some(q => /shadow/.test(q.thing)), washes.map(q => q.thing).join(' | '));
  // the strip's paler wash is carried under it as before, and the background (even in the study) is built by glazes over
  // nearly the whole sheet, the last at its own value
  const big = washes.filter(q => q.areaMm2 > 0.9 * 160 * 100), Lbg = labOf([142, 165, 157], 0, PAPER)[0];
  assert.ok(big.some(q => Math.abs(labOf(q.colour, 0, PAPER)[0] - Lbg) < 3), washes.map(q => `${q.thing} ${q.areaMm2} ${q.colour}`).join(' | '));
});

test('a darker shape over a smaller paler one of its hue is built by glazes in its own colour, each over the parts the finest study shows darker, never one coat at the block-in value', () => {
  // White Ships' hull shadow: the block-in has the background at one dark grey-teal; the finest study has its left half
  // much paler
  const w = 320, h = 200, block = new Uint8ClampedArray(w * h * 3), fine = new Uint8ClampedArray(w * h * 3), col = [97, 108, 105];
  for (let i = 0; i < w * h; i++) {
    const x = (i % w) / 2, y = ((i / w) | 0) / 2, strip = x >= 50 && x < 110 && y >= 48 && y < 50;
    block.set(strip ? [180, 198, 191] : col, i * 3); fine.set(strip ? [180, 198, 191] : x < 80 ? [190, 200, 196] : col, i * 3);
  }
  const log = console.log; console.log = () => {};
  let p; try { p = planStudyWashes({ k: pigments.length, w, h, studies: [{ rgb: block, file: 'block', read: CLUSTER_READ }, { rgb: fine, file: 'fine' }], paperRGB: PAPER, pigments, sheetWidthMm: 160, washBrushMm: 5, washKitMm: [38, 25.4, 7, 5] }); } finally { console.log = log; }
  const glazes = p.instructions.filter(q => q.stage !== 2 && q.glaze && (q.familyId || q.familyIds?.length)), say = glazes.map(q => `${q.thing} ${q.areaMm2} ${q.colour}`).join(' | ');
  assert.ok(glazes.length >= 2 && !glazes.some(q => q.castShadow), say);
  // the first glaze covers the whole background, the last only the half the finest study keeps dark, at its value and hue
  assert.ok(glazes[0].areaMm2 > 0.9 * 160 * 100 && glazes.at(-1).areaMm2 < 0.7 * glazes[0].areaMm2, say);
  const [L, a, b] = labOf(glazes.at(-1).colour, 0, PAPER), [L0, a0, b0] = labOf(col, 0, PAPER);
  assert.ok(Math.abs(L - L0) < 3 && Math.hypot(a - a0, b - b0) < 2, say);
});

test('lanes: a wide band is laid along its length, joining only turns the section tuft can make inside the outline', () => {
  const band = { points: [[0, 0], [120, 10], [120, 40], [0, 30]] }, f = laneFill([band], { kitMm: [38, 25.4, 7, 5], spine: false });
  const big = f.strokes.filter(s => 2 * s.radiusMm === f.brushMm);
  // a lane is a long run of points going one way (each lane wavers a little, so it is a run, not one segment); the lanes
  // of one stroke are joined by short turns at the outline
  const lanes = s => { const out = []; let a = s.points[0], b = a; for (const q of s.points.slice(1)) { const dx = q[0] - b[0], dy = q[1] - b[1], gx = b[0] - a[0], gy = b[1] - a[1], g = Math.hypot(gx, gy), d = Math.hypot(dx, dy); if (d < 1e-9) continue; if (g > 1e-9 && (gx * dx + gy * dy) / (g * d) < 0.85) { out.push([gx, gy]); a = b; } b = q; } out.push([b[0] - a[0], b[1] - a[1]]); return out.filter(([dx, dy]) => Math.hypot(dx, dy) > 30); };
  const n = big.reduce((a, s) => a + lanes(s).length, 0);
  assert.ok(n >= 2 && n <= 4, `${n} lanes of the ${f.brushMm} mm brush`);
  assert.ok(big.length <= n, 'one stroke per lane at most; a tight turn may require lifting');
  assert.ok(f.uncovered < 0.03, `${f.uncovered}`);
  for (const s of big) { assert.ok(s.points[0][2] < 0.5 && s.points[s.points.length - 1][2] < 0.5, 'tapered ends'); for (const [dx, dy] of lanes(s)) assert.ok(Math.abs(dy / dx) < 0.25, 'along the band'); }
});

test('a toned sheet: only the study\'s white is bare paper; a lit tint lighter than the buff is washed, its mix and value both read against white', () => {
  // Manet's buff sheet; the study (an image on white): a lit cheek lighter than the buff, a grey-green ground, its white
  const SHEET = [208, 185, 159], SKIN = [235, 211, 187], GROUND = [120, 140, 130], WHITE = [255, 255, 255], w = 200, h = 150, rgb = new Uint8ClampedArray(w * h * 3);
  for (let i = 0; i < w * h; i++) { const x = (i % w) / 2; rgb.set(x > 80 ? WHITE : x < 40 ? SKIN : GROUND, i * 3); }
  const log = console.log; console.log = () => {};
  try {
    const p = planStudyWashes({ k: pigments.length, w, h, studies: [{ rgb, file: 'toned' }], paperRGB: SHEET, pigments, sheetWidthMm: 100, washBrushMm: 5, washKitMm: [25.4, 7, 5] });
    // the white (a fifth of the sheet) is the only paper
    assert.ok(Math.abs(p.summary.reservedShare - 0.2) < 0.03, `${p.summary.reservedShare}`);
    const film = q => { const m = p.mixes[q.mixId]; return { m, lab: filmLab(m.mix.map(v => v * m.strength), pigments, SHEET, WHITE) }; };
    for (const [want, area] of [[SKIN, 40 * 75], [GROUND, 40 * 75]]) {
      const hue = Math.atan2(labOf(want, 0, WHITE)[2], labOf(want, 0, WHITE)[1]);
      const q = p.instructions.find(x => x.stage === 1 && x.areaMm2 > 0.9 * area && Math.abs(Math.atan2(labOf(x.colour, 0, WHITE)[2], labOf(x.colour, 0, WHITE)[1]) - hue) < 0.5);
      assert.ok(q, p.instructions.map(x => `${x.thing} ${x.areaMm2} ${x.colour}`).join(' | '));
      // Contrast is transferred into the sheet's scalar light, preserving hue; study and film share that reference.
      const { lab } = film(q), aim = labOf(q.colour, 0, WHITE);
      assert.ok(Math.abs(lab[0] - aim[0]) < 1.5, `${lab} for ${aim}`);
      assert.ok(Math.hypot(lab[1] - aim[1], lab[2] - aim[2]) < 6, `${lab} for ${aim}`);
    }
  } finally { console.log = log; }
});

test('a toned sheet: a shadow lighter than the buff in a channel is cooled against the study\'s white, not clipped to the buff', { todo: 'fails on 0.6.0 (open fault)' }, () => {
  // Manet's buff sheet; the study: a lit face with a pink cheek on it, darker than the face and lighter than the buff in red
  const SHEET = [208, 185, 159], SKIN = [235, 211, 187], CHEEK = [220, 172, 152], WHITE = [255, 255, 255], w = 200, h = 150, rgb = new Uint8ClampedArray(w * h * 3);
  for (let i = 0; i < w * h; i++) { const x = (i % w) / 2, y = ((i / w) | 0) / 2; rgb.set(x > 80 ? WHITE : Math.hypot(x - 40, y - 37) < 14 ? CHEEK : SKIN, i * 3); }
  const log = console.log; console.log = () => {};
  let p; try { p = planStudyWashes({ k: pigments.length, w, h, studies: [{ rgb, file: 'block', read: CLUSTER_READ }, { rgb, file: 'fine' }], paperRGB: SHEET, pigments, sheetWidthMm: 100, washBrushMm: 5, washKitMm: [25.4, 7, 5] }); } finally { console.log = log; }
  const glazes = p.instructions.filter(q => /a cool shadow/.test(q.thing)), say = p.instructions.map(q => `${q.thing} ${q.colour}`).join(' | ');
  assert.ok(glazes.length >= 1, say);
  // each glaze is the cheek's pink moved cooler (a* still pink, b* below the cheek's), never the buff itself
  const [, ca, cb] = labOf(CHEEK, 0, WHITE);
  for (const q of glazes) { const [, a, b] = labOf(q.colour, 0, WHITE); assert.ok(a > ca - 4 && b < cb - 6 && q.colour.join() !== SHEET.join(), say); }
});

// a wall 120 x 75 mm with a window of another hue in it, a small white (a lit stone, 4 x 4 mm) and two cast-shadow bands
// of one colour 1 mm apart; white paper round it
function wallStudy() {
  const w = 320, h = 200, rgb = new Uint8ClampedArray(w * h * 3);
  for (let i = 0; i < w * h; i++) {
    const x = (i % w) / 2, y = ((i / w) | 0) / 2; let c = [255, 255, 255];
    if (x >= 20 && x < 140 && y >= 15 && y < 90) {
      c = [225, 200, 160];
      const u = x - (y - 15) * 0.6;
      if (y >= 20 && y < 85 && ((u >= 30 && u < 40) || (u >= 41 && u < 51))) c = [175, 150, 118];
      if (x >= 100 && x < 115 && y >= 25 && y < 50) c = [45, 55, 75];
      if (x >= 120 && x < 124 && y >= 70 && y < 74) c = [255, 255, 255];
    }
    rgb.set(c, i * 3);
  }
  return { w, h, rgb };
}

test('the under-wash: one connected wash over the wall and under its window, reserving its 4x4 mm white stone as bare paper (R3)', () => {
  const p = plan(wallStudy()), first = p.instructions[0];
  assert.match(first.thing, /under-wash/);
  // under R3, the 16 mm2 white stone (>= 0.1257 mm2 rigger point footprint) is reserved as a bare-paper hole,
  // while the dark window is still under-washed by the wall
  assert.ok(first.areaMm2 > 0.96 * 120 * 75 && first.areaMm2 < 120 * 75 + 2 * 2 * (120 + 75) + 50, `${first.areaMm2}`);
  assert.equal(first.outline.length, 2, 'outer wall outline plus reserved 4x4 mm white stone hole');
});

test('cast-shadow pieces of one colour a millimetre apart are one wash, laid along the bands', () => {
  const p = plan(wallStudy()), shadows = p.instructions.filter(q => q.stage === 3 && q.firstFamilyGlaze && q.castShadow);
  assert.equal(shadows.length, 1, shadows.map(q => q.thing).join(' | '));
  // its strokes run down the bands (a slant of about 59 degrees from level), not across them
  // Measure undirected axis angle (mod 180 deg) across stroke segments so back-and-forth zigzag lanes along the bands
  // and opposite-heading edge pulls along the same 59 deg axis both report their true band angle.
  let bandLen = 0, totalLen = 0;
  for (const s of shadows[0].strokes) {
    for (let q = 1; q < s.points.length; q++) {
      const dx = s.points[q][0] - s.points[q - 1][0], dy = s.points[q][1] - s.points[q - 1][1], len = Math.hypot(dx, dy);
      if (len < 1e-6) continue;
      const deg = ((Math.atan2(dy, dx) * 180 / Math.PI) % 180 + 180) % 180;
      totalLen += len;
      if (deg > 40 && deg < 80) bandLen += len;
    }
  }
  assert.ok(totalLen > 0 && bandLen >= 0.6 * totalLen, `${(100 * bandLen / Math.max(1e-6, totalLen)).toFixed(1)}% along bands`);
});

test('a mast narrower than the smallest brush is one pull down its length, not a row of dots', () => {
  const mast = { points: [[50, 10], [52, 10], [53, 70], [51, 70]] }, f = laneFill([mast], { kitMm: [38, 25.4, 7, 5] });
  assert.equal(f.strokes.length, 1, JSON.stringify(f.strokes.map(s => s.points.length)));
  assert.ok(f.spine);
});

test('a long thin brown shape of the study (a spar) is laid in a pull, not in dabs', () => {
  const w = 320, h = 200, rgb = new Uint8ClampedArray(w * h * 3).fill(255);
  for (let i = 0; i < w * h; i++) { const x = (i % w) / 2, y = ((i / w) | 0) / 2; if (Math.abs(x - 40 - (y - 20) * 0.5) < 1.6 + (y % 7 < 2 ? 0.8 : 0) && y > 20 && y < 90) rgb.set([140, 90, 50], i * 3); }
  const p = plan({ w, h, rgb }), q = p.instructions.filter(r => r.stage !== 2);
  assert.ok(q.length >= 1 && q.every(r => !/dabs/.test(r.thing)), q.map(r => r.thing).join(' | '));
});

test('a near-monochrome subject: every mix is its own paint, and one cluster of the study is laid in nested value steps', () => {
  // one shape of one colour cluster whose lightness runs from pale to mid across it (the coarse clusters hold it as one)
  const w = 320, h = 200, rgb = new Uint8ClampedArray(w * h * 3).fill(255);
  for (let i = 0; i < w * h; i++) { const x = (i % w) / 2, y = ((i / w) | 0) / 2; if (x >= 20 && x < 140 && y >= 15 && y < 90) { const t = (x - 20) / 120; rgb.set([215 - 40 * t, 195 - 40 * t, 170 - 40 * t].map(Math.round), i * 3); } }
  const mono = { mono: true, pigments: [3], k: pigments.length, fits: [], note: 'test' };
  const log = console.log; console.log = () => {};
  try {
    const p = planStudyWashes({ k: pigments.length, w, h, studies: [{ rgb, file: 'mono', read: CLUSTER_READ }], paperRGB: PAPER, pigments, sheetWidthMm: 160, washBrushMm: 5, washKitMm: [38, 25.4, 7, 5], mono });
    const washes = p.instructions.filter(q => q.stage !== 2);
    assert.ok(washes.filter(q => q.glaze && q.overUnder).length >= 1, washes.map(q => q.thing).join(' | '));
    assert.ok(p.mixes.every(m => m.mix.every((v, j) => j === 3 || v === 0)), 'umber only');
    // the steps are smaller than the wash they go over (wash within wash)
    assert.ok(washes.slice(1).every(q => q.areaMm2 < washes[0].areaMm2));
  } finally { console.log = log; }
});

// --- named forms (a SAM id map of the source with each form's name and kind) ---
// the left half of the sheet the ground, the right half sky (kinds with no brush ceiling); a strip at the bottom in no form
const halves = (w, h) => ({ width: w, height: h, ids: Uint8Array.from({ length: w * h }, (_, i) => (((i / w) | 0) >= 0.9 * h ? 0 : i % w < w / 2 ? 1 : 2)), names: ['the ground', 'a wall'], kinds: ['ground', 'building'], provenance: { schema: 'named-sam-v1' } });
function planWith(st, extra = {}, read = null, minMm2 = null) {
  const log = console.log; console.log = () => {};
  try { return planStudyWashes({ k: pigments.length, w: st.w, h: st.h, studies: [{ rgb: st.rgb, file: 'test', read: { ...CLUSTER_READ, ...read }, ...(minMm2 ? { minMm2 } : {}) }], paperRGB: PAPER, pigments, sheetWidthMm: 160, washBrushMm: 5, washKitMm: [38, 25.4, 7, 5], ...extra }); } finally { console.log = log; }
}

test('named forms: every wash records the forms it lies in, with their kinds; without masks the plan is exactly as before', () => {
  const st = wallStudy(), plain = planWith(st), named = planWith(st, { thingMasks: halves(st.w, st.h) });
  assert.ok(plain.instructions.every(q => !('forms' in q)) && !('namedForms' in plain.summary));
  assert.ok(isDeepStrictEqual(JSON.parse(JSON.stringify(planWith(st, { thingMasks: null }).instructions)), JSON.parse(JSON.stringify(plain.instructions))), 'explicitly absent masks preserve every instruction field');
  // the same washes and strokes with masks; each also names its forms
  assert.ok(isDeepStrictEqual(JSON.parse(JSON.stringify(named.instructions.map(({ forms, ...q }) => q))), JSON.parse(JSON.stringify(plain.instructions))), 'adding named forms preserves every instruction field except forms');
  assert.deepEqual(named.summary.namedForms.forms.map(f => [f.id, f.name, f.kind]), [[1, 'the ground', 'ground'], [2, 'a wall', 'building']]);
  // the under-wash of the wall spans both halves; the window (x 100 to 115 of 160 mm) lies in the sky half only
  assert.deepEqual(named.instructions[0].forms.map(f => f.kind).sort(), ['building', 'ground']);
  const windowWash = named.instructions.find(q => q.forms.length === 1 && q.forms[0].share > 0.95 && q.areaMm2 < 600);
  assert.equal(windowWash.forms[0].name, 'a wall');
});

// --- the limits are settings (READ; a wash plan changes one with @name=value after a study) ---
// a 300 x 200 mm sheet at 0.5 mm cells: a tan field with a 4 x 4 mm square of a slightly darker tan in it (16 mm2:
// neither dark nor of another hue, so only its size keeps it), and twelve patches of
// twelve slightly different tans
function fieldStudy() {
  const w = 600, h = 400, rgb = new Uint8ClampedArray(w * h * 3);
  for (let i = 0; i < w * h; i++) {
    const x = (i % w) / 2, y = ((i / w) | 0) / 2; let c = [225, 200, 160];
    const px = Math.floor((x - 20) / 22), py = Math.floor((y - 100) / 40);
    if (x >= 20 && px < 12 && py >= 0 && py < 1 && (x - 20) % 22 < 16 && (y - 100) % 40 < 30) c = [215 - 9 * px, 180 - 7 * px, 150 - 8 * px];
    if (x >= 150 && x < 154 && y >= 40 && y < 44) c = [196, 172, 134];
    rgb.set(c, i * 3);
  }
  return { w, h, rgb };
}
const planField = (read, minMm2 = 6) => { const st = fieldStudy(), log = console.log; console.log = () => {}; try { return planStudyWashes({ k: pigments.length, w: st.w, h: st.h, studies: [{ rgb: st.rgb, file: 'field', minMm2, read: { ...CLUSTER_READ, ...read } }], paperRGB: PAPER, pigments, sheetWidthMm: 300, washBrushMm: 5, washKitMm: [38, 25.4, 7, 5] }); } finally { console.log = log; } };

test('the least shape is the wash plan\'s mm2 and does not grow with the sheet: a 16 mm2 shape is kept on a 300 mm sheet', () => {
  // (0.08% of this sheet is 48 mm2: the square was a sliver under the old sheet-relative floor)
  const small = p => p.instructions.filter(q => q.areaMm2 > 8 && q.areaMm2 < 40);
  assert.ok(small(planField(null, 6)).length >= 1, 'kept at a least size of 6 mm2');
  assert.equal(small(planField(null, 40)).length, 0, 'joined to the field at a least size of 40 mm2');
});

test('the block-in shape count, the colour groups and their join distance are settings with R3/R7 defaults', async () => {
  const { READ, GLAZE_STEP_L } = await import('./study-washes.mjs');
  assert.deepEqual([READ.shapes, READ.clusters, READ.join, READ.leastMm2], [0, 0, GLAZE_STEP_L, null]);
  const dflt = planField({ clusters: 32, join: 6 }), few = planField({ clusters: 32, join: 6, shapes: 4 }), coarse = planField({ clusters: 4, join: 30 });
  assert.ok(dflt.summary.shapes >= 8, `${dflt.summary.shapes} shapes at @clusters=32@join=6`);
  assert.ok(few.summary.shapes < dflt.summary.shapes, `${few.summary.shapes} with @shapes=4`);
  assert.ok(coarse.summary.clusters < dflt.summary.clusters && coarse.summary.shapes < dflt.summary.shapes, `${coarse.summary.clusters} colours, ${coarse.summary.shapes} shapes with @clusters=4@join=30`);
});

// --- no dabs ---
// the wall of wallStudy with a pink patch (14 x 12 mm) of the wall's own value in it
function patchStudy() {
  const st = wallStudy();
  for (let i = 0; i < st.w * st.h; i++) { const x = (i % st.w) / 2, y = ((i / st.w) | 0) / 2; if (x >= 56 && x < 70 && y >= 58 && y < 70) st.rgb.set([232, 185, 175], i * 3); }
  return st;
}

test('no dabs: nothing is dropped into a wash that the study does not show; a small shape of another hue in a family is laid as its own shape', () => {
  const p = planWith(patchStudy());
  assert.equal(p.summary.charges, 0);
  assert.equal(p.instructions.filter(q => q.stage === 2).length, 0, p.instructions.filter(q => q.stage === 2).map(q => q.thing).join(' | '));
  assert.ok(p.instructions.every(q => !/dropped in|dropped into/.test(q.thing)));
  // the patch: one wash of its own, over the dry under-wash, about its own size, pinker than the wall
  const patch = p.instructions.filter(q => q.parentRegionId != null && q.overUnder && q.areaMm2 > 120 && q.areaMm2 < 260 && q.colour[0] - q.colour[2] > 40 && q.colour[1] < 195);
  assert.equal(patch.length, 1, p.instructions.map(q => `${q.thing} ${q.areaMm2} ${q.colour}`).join(' | '));
  assert.equal(patch[0].move, 'wet on dry');
  assert.ok(patch[0].strokes.length >= 1 && patch[0].outline.length >= 1);
});

// --- the brush ceiling by named form ---
// a face 100 x 70 mm of one tan on the left of a 300 x 200 mm sheet, a blue sky 120 x 170 mm on the right
function faceAndSky() {
  const w = 600, h = 400, rgb = new Uint8ClampedArray(w * h * 3).fill(255);
  for (let i = 0; i < w * h; i++) { const x = (i % w) / 2, y = ((i / w) | 0) / 2; if (x >= 20 && x < 120 && y >= 40 && y < 110) rgb.set([225, 190, 160], i * 3); if (x >= 160 && x < 280 && y >= 15 && y < 185) rgb.set([170, 200, 235], i * 3); }
  return { w, h, rgb };
}
const KIT = [38, 25.4, 17, 13, 10, 7, 5];
function planFace(masks, read = null) {
  const st = faceAndSky(), log = console.log; console.log = () => {};
  const thingMasks = masks ? { width: st.w, height: st.h, ids: Uint8Array.from({ length: st.w * st.h }, (_, i) => (i % st.w < 280 ? 1 : 2)), names: ['a face', 'the sky'], kinds: [masks, 'sky'] } : null;
  try { return planStudyWashes({ k: pigments.length, w: st.w, h: st.h, studies: [{ rgb: st.rgb, file: 'face', minMm2: 6, read: { ...CLUSTER_READ, ...read } }], paperRGB: PAPER, pigments, sheetWidthMm: 300, washBrushMm: 5, washKitMm: KIT, thingMasks }); } finally { console.log = log; }
}
const widest = q => Math.max(...q.strokes.map(s => 2 * s.radiusMm));
const inForm = (p, kind) => p.instructions.filter(q => q.forms?.[0]?.kind === kind && q.forms[0].share > 0.9);

test('the brush ceiling: inside a face no wash brush is wider than 17 mm; the sky keeps the mop or the flat; without masks the old choice stands', { todo: 'fails on 0.6.0 (open fault)' }, () => {
  const plain = planFace(null), named = planFace('face');
  // without masks the 100 x 70 mm face is laid with a wide brush, as before
  assert.ok(Math.max(...plain.instructions.filter(q => q.colour[0] > q.colour[2]).map(widest)) > 17);
  const face = inForm(named, 'face'), sky = inForm(named, 'sky');
  assert.ok(face.length >= 1 && sky.length >= 1);
  assert.ok(face.every(q => widest(q) <= 17 + 1e-6), face.map(widest).join(' '));
  assert.ok(Math.max(...face.map(widest)) >= 10, 'a big round, not the smallest brush');
  assert.ok(Math.max(...sky.map(widest)) > 17, sky.map(widest).join(' '));
  // the ceiling is a setting; a form that is not a round kind has none
  assert.ok(inForm(planFace('face', { formbrush: 10 }), 'face').every(q => widest(q) <= 10 + 1e-6));
  assert.ok(Math.max(...inForm(planFace('ground'), 'ground').map(widest)) > 17);
});

test('a soft named form is begun with one pale base wash laid into clean water; its shapes go over it; R3 interior lights downgrade to dry guard; none without masks or with @formbase=0', () => {
  // Hole-free soft form: no narrow interior reserved light -> base wash goes wet-on-wet into clean water.
  const st = patchStudy();
  for (let i = 0; i < st.w * st.h; i++) { const x = (i % st.w) / 2, y = ((i / st.w) | 0) / 2; if (x >= 120 && x < 124 && y >= 70 && y < 74) st.rgb.set([225, 200, 160], i * 3); }
  const face = { width: st.w, height: st.h, ids: new Uint8Array(st.w * st.h).fill(1), names: ['a face'], kinds: ['face'] };
  const p = planWith(st, { thingMasks: face }), base = p.instructions.filter(q => /^base wash of a face/.test(q.thing));
  assert.equal(base.length, 1); assert.equal(p.summary.formBases, 1);
  assert.ok(p.instructions[0] === base[0], 'the base wash is the first instruction (object identity)');
  assert.equal(base[0].move, 'wet on wet');
  assert.ok(base[0].areaMm2 > 0.95 * 120 * 75, `${base[0].areaMm2}`);
  // no family under-wash inside the form; every other wash in it goes over the base, dry, darker than it
  assert.ok(p.instructions.every(q => !/under-wash/.test(q.thing)));
  const L = q => labOf(q.colour, 0, PAPER)[0];
  assert.ok(p.instructions.slice(1).every(q => q.stage >= 3 && q.move === 'wet on dry' && L(q) < L(base[0]) + 3), p.instructions.map(q => `${q.stage} ${q.thing}`).join(' | '));
  // With patchStudy()'s 4x4 mm interior white stone reserved under R3, wet-reach guard downgrades the base wash to dry.
  const pLight = planWith(patchStudy(), { thingMasks: face }), baseLight = pLight.instructions.find(q => /^base wash of a face/.test(q.thing));
  assert.ok(baseLight && baseLight.move === 'wet on dry', 'R3-reserved 4x4 mm interior light triggers wet-reach dry guard');
  assert.ok(planWith(st).instructions.every(q => !/base wash/.test(q.thing)));
  assert.ok(planWith(st, { thingMasks: face }, { formbase: 0 }).instructions.some(q => /under-wash/.test(q.thing)));
});

test('a line-led picture (pen and wash) is not begun with whole-form base washes, unless the study asks for one', () => {
  const st = patchStudy(), face = { width: st.w, height: st.h, ids: new Uint8Array(st.w * st.h).fill(1), names: ['a face'], kinds: ['face'] };
  const lineLed = planWith(st, { thingMasks: face, drawn: true }), washLed = planWith(st, { thingMasks: face }), noForms = planWith(st, { drawn: true });
  assert.ok(lineLed.instructions.every(q => !/base wash/.test(q.thing)), 'no base wash over a pen drawing');
  assert.ok(lineLed.instructions.every(q => q.move !== 'wet on wet' || !/whole form/.test(q.thing)));
  assert.ok(washLed.instructions.some(q => /^base wash of a face/.test(q.thing)), 'a wash-led picture keeps its base wash');
  // without the base wash the line-led plan is the plan the picture had before named forms were read
  assert.deepEqual(lineLed.instructions.map(q => q.thing), noForms.instructions.map(q => q.thing));
  assert.ok(planWith(st, { thingMasks: face, drawn: true }, { formbase: 1 }).instructions.some(q => /^base wash of a face/.test(q.thing)), 'asked for by the study, it is laid');
});

test('the base wash of a dark form is a mid-tone, and the darks go over it', () => {
  // a near-black animal 100 x 70 mm with a lighter grey patch under 8% of it
  const w = 320, h = 200, rgb = new Uint8ClampedArray(w * h * 3).fill(255);
  for (let i = 0; i < w * h; i++) { const x = (i % w) / 2, y = ((i / w) | 0) / 2; if (x >= 20 && x < 120 && y >= 15 && y < 85) rgb.set(x >= 30 && x < 42 && y >= 30 && y < 40 ? [120, 130, 150] : [36, 44, 60], i * 3); }
  const p = planWith({ w, h, rgb }, { thingMasks: { width: w, height: h, ids: new Uint8Array(w * h).fill(1), names: ['a dog'], kinds: ['fur'] } });
  const base = p.instructions[0], L = q => labOf(q.colour, 0, PAPER)[0];
  assert.match(base.thing, /^base wash of a dog/);
  assert.ok(L(base) >= 58 && L(base) <= 62, `${L(base)}`);
  assert.ok(p.instructions.slice(1).some(q => L(q) < 45), 'the darks are laid over it');
});

// --- the block-in's tinted whites ---
// a pale blue sky over a pale ochre wall (both lights, opposed hues), each 120 x 40 mm, white paper round them
function skyAndWall({ sky = [196, 214, 236], margin = [255, 255, 255] } = {}) {
  const w = 320, h = 200, rgb = new Uint8ClampedArray(w * h * 3);
  for (let i = 0; i < w * h; i++) { const x = (i % w) / 2, y = ((i / w) | 0) / 2; rgb.set(x >= 20 && x < 140 && y >= 10 && y < 90 ? (y < 50 ? sky : [236, 218, 186]) : margin, i * 3); }
  return { w, h, rgb };
}

test('a pale L* 95 sky tint is washed (named or unnamed) while the white margin stays bare paper', { todo: 'fails on 0.6.0 (open fault)' }, () => {
  // a pale grey-blue sky about 5 L* under the study's white margin (Bonington's and Ender's skies read 94-95 under a white
  // of 98-100), over a grey mountain: both named and unnamed retain the pale tint instead of erasing it to paper
  const w = 320, h = 200, rgb = new Uint8ClampedArray(w * h * 3);
  for (let i = 0; i < w * h; i++) { const x = (i % w) / 2, y = ((i / w) | 0) / 2; rgb.set(x >= 20 && x < 140 && y >= 10 && y < 90 ? (y < 50 ? [236, 239, 244] : [196, 198, 200]) : [255, 255, 255], i * 3); }
  const st = { w, h, rgb }, sky = { width: w, height: h, ids: Uint8Array.from({ length: w * h }, (_, i) => (((i / w) | 0) < 100 ? 1 : 2)), names: ['the sky', 'the mountain'], kinds: ['sky', 'other'] };
  const inSky = q => { const pts = q.outline.flatMap(l => l.points); return Math.min(...pts.map(p => p[0])) < 80 && Math.max(...pts.map(p => p[0])) > 80 && Math.min(...pts.map(p => p[1])) < 30 && Math.max(...pts.map(p => p[1])) > 30; };
  const named = planWith(st, { thingMasks: sky }), plain = planWith(st);
  assert.ok(named.instructions.some(inSky), named.instructions.map(q => q.thing).join(' | '));
  assert.ok(plain.instructions.some(inSky), plain.instructions.map(q => q.thing).join(' | '));
  assert.ok(Math.abs(named.summary.reservedShare - 0.4) < 0.05, `${named.summary.reservedShare}`);
  assert.ok(Math.abs(plain.summary.reservedShare - 0.4) < 0.05, `${plain.summary.reservedShare}`);
  // the mountain is not a shadow cast on the sky: no cool-shadow glaze
  assert.ok(named.instructions.every(q => !/cool shadow/.test(q.thing)), named.instructions.map(q => q.thing).join(' | '));
});

test('a white of the block-in that the richer studies tint is washed in their colour; one they keep white, or with @whites above 1, stays paper', () => {
  // the block-in leaves the sky white; the middle and fine studies show it pale blue (a green field round both, so the
  // white is the sky alone: a white that runs on into a white margin is judged whole, margin and all)
  const field = [128, 150, 110], blockIn = skyAndWall({ sky: [255, 255, 255], margin: field }), rich = skyAndWall({ margin: field }), white = skyAndWall({ sky: [255, 255, 255], margin: field });
  const run = (richer, read = null) => { const log = console.log; console.log = () => {}; try { return planStudyWashes({ k: pigments.length, w: blockIn.w, h: blockIn.h, studies: [{ rgb: blockIn.rgb, file: 'block-in', read: { ...CLUSTER_READ, ...read } }, { rgb: richer.rgb, file: 'middle', minMm2: 4 }, { rgb: richer.rgb, file: 'fine', minMm2: 2 }], paperRGB: PAPER, pigments, sheetWidthMm: 160, washBrushMm: 5, washKitMm: [38, 25.4, 7, 5] }); } finally { console.log = log; } };
  const inSky = q => q.outline.some(l => l.points.some(pt => pt[1] < 40)), blue = q => q.colour[2] > q.colour[0] + 10;
  const p = run(rich);
  assert.ok(p.summary.whitesWashedMm2 > 0.9 * 120 * 40, `${p.summary.whitesWashedMm2}`);
  assert.ok(p.instructions.some(q => inSky(q) && blue(q)), p.instructions.map(q => `${q.thing} ${q.colour}`).join(' | '));
  assert.ok(p.summary.reservedShare < 0.02 && p.summary.paintedShare > 0.97, `${p.summary.reservedShare} ${p.summary.paintedShare}`);
  // a sky the richer studies keep white is a light: 120 x 40 mm of the 160 x 100 mm sheet
  const kept = run(white);
  assert.equal(kept.summary.whitesWashedMm2, 0); assert.ok(Math.abs(kept.summary.reservedShare - 0.3) < 0.02, `${kept.summary.reservedShare}`);
  assert.ok(kept.instructions.every(q => !(inSky(q) && blue(q))));
  // the share is a setting: above 1 no white of the block-in is washed
  const off = run(rich, { whites: 2 });
  assert.equal(off.summary.whitesWashedMm2, 0); assert.ok(off.instructions.every(q => !(inSky(q) && blue(q))));
  assert.ok(Math.abs(off.summary.reservedShare - 0.3) < 0.02, `${off.summary.reservedShare}`);
  // reading the sky from the middle study leaves every other shape as the block-in had it: the wall and the field (their
  // colours and stages; the wall's wash now runs a little over the painted sky's edge)
  const others = pl => pl.instructions.filter(q => !blue(q)).map(q => [q.colour, q.stage]);
  assert.ok(others(off).length >= 2); assert.deepEqual(others(p), others(off));
});

test('a tinted white AND a form read into colours of its own, in one plan: the white is washed as without the form\'s setting, the form is read as without the white', () => {
  // the sky is white in the block-in and pale blue in the richer studies (so the block-in is read a second time); the
  // wall under it is a named form in two near tones, which its own clusters and join keep apart and the study's join merges
  const field = [128, 150, 110], w = 320, h = 200;
  const picture = sky => { const rgb = new Uint8ClampedArray(w * h * 3); for (let i = 0; i < w * h; i++) { const x = (i % w) / 2, y = ((i / w) | 0) / 2; rgb.set(x >= 20 && x < 140 && y >= 10 && y < 90 ? (y < 50 ? sky : x < 80 ? [236, 218, 186] : [226, 206, 172]) : field, i * 3); } return { w, h, rgb }; };
  const blockIn = picture([255, 255, 255]), rich = picture([196, 214, 236]);
  const masks = { width: w, height: h, ids: Uint8Array.from({ length: w * h }, (_, i) => { const x = (i % w) / 2, y = ((i / w) | 0) / 2; return x >= 20 && x < 140 && y >= 50 && y < 90 ? 1 : 0; }), names: ['a wall'], kinds: ['building'], provenance: { schema: 'named-sam-v1' } };
  const run = ({ read = null, forms = null } = {}) => { const log = console.log; console.log = () => {}; try { return planStudyWashes({ k: pigments.length, w, h, studies: [{ rgb: blockIn.rgb, file: 'block-in', read: { ...CLUSTER_READ, ...(read ?? {}) }, ...(forms ? { forms } : {}) }, { rgb: rich.rgb, file: 'middle', minMm2: 4 }, { rgb: rich.rgb, file: 'fine', minMm2: 2 }], paperRGB: PAPER, pigments, sheetWidthMm: 160, washBrushMm: 5, washKitMm: [38, 25.4, 7, 5], thingMasks: masks }); } finally { console.log = log; } };
  const own = { 1: { clusters: 6, join: 2 } };
  const white = run(), both = run({ forms: own }), form = run({ read: { whites: 2 }, forms: own }), neither = run({ read: { whites: 2 } });
  const blue = q => q.colour[2] > q.colour[0] + 10, inWall = q => q.forms?.[0]?.kind === 'building' && q.forms[0].share > 0.8, told = qs => qs.map(q => [q.colour, q.stage]);
  // the white: washed, the same area, the same blue washes, with the form's setting or without
  assert.ok(both.summary.whitesWashedMm2 > 0.9 * 120 * 40); assert.equal(both.summary.whitesWashedMm2, white.summary.whitesWashedMm2);
  assert.ok(both.instructions.some(blue)); assert.deepEqual(told(both.instructions.filter(blue)), told(white.instructions.filter(blue)));
  // the form: its own colours give the wall's darker half a wash of its own over the wall's wash, where the study's colours
  // leave the wall one wash; the same washes with the white or without (the wall's wash runs a little over the sky's edge)
  assert.equal(neither.instructions.filter(inWall).length, 1); assert.equal(form.instructions.filter(inWall).length, 2);
  assert.deepEqual(told(both.instructions.filter(inWall)), told(form.instructions.filter(inWall)));
  // nothing left bare by the two together, and no colour that neither reading has
  assert.ok(both.summary.reservedShare < 0.02 && both.summary.paintedShare > 0.97, `${both.summary.reservedShare} ${both.summary.paintedShare}`);
  // A reading includes its region colours even when its emitted under-wash
  // made a later accent unnecessary. The physical contact footprint can change
  // that decision without introducing a colour from outside either reading.
  const seen = new Set([...white.instructions, ...form.instructions,
    ...white.regions.regions, ...form.regions.regions].map(q => String(q.colour)));
  for (const q of both.instructions) assert.ok(seen.has(String(q.colour)), `a colour of neither reading: ${q.colour}`);
});

test('a re-read white INSIDE a form read into colours of its own takes one of the form\'s colours; the rest of the sheet is as it was (Codex Astra\'s case)', () => {
  // 40 x 10 cells on 40 mm, grey columns: form 1 holds 100, 130 and a white the richer study shows as 120; outside it, 80
  const w = 40, h = 10, grey = cols => { const rgb = new Uint8ClampedArray(w * h * 3); for (let i = 0; i < w * h; i++) rgb.fill(cols[Math.floor((i % w) / 10)], i * 3, i * 3 + 3); return rgb; };
  const masks = { width: w, height: h, ids: Uint8Array.from({ length: w * h }, (_, i) => (i % w < 30 ? 1 : 0)), names: ['a wall'], kinds: ['building'], provenance: { schema: 'named-sam-v1' } };
  const run = whites => { const log = console.log; console.log = () => {}; try { return planStudyWashes({ k: pigments.length, w, h, studies: [{ rgb: grey([100, 130, 255, 80]), file: 'block-in', minMm2: 1, read: { clusters: 4, join: 1, hue: 0, shapes: 0, formbase: 0, whites }, forms: { 1: { clusters: 2 } } }, { rgb: grey([100, 130, 120, 80]), file: 'middle', read: { lay: 0 } }], paperRGB: [255, 255, 255], pigments, sheetWidthMm: 40, washBrushMm: 1, washKitMm: [5, 1], thingMasks: masks }); } finally { console.log = log; } };
  const off = run(2), on = run(0.7), colourAt = (p, x) => p.regions.regions[p.regions.labels[5 * w + x] - 1].colour;
  assert.equal(off.summary.whitesWashedMm2, 0); assert.equal(on.summary.whitesWashedMm2, 100);
  assert.deepEqual(colourAt(on, 25), [130, 130, 130], 'the re-read cells take a colour of the form\'s own two, not the study\'s');
  assert.deepEqual(colourAt(on, 15), [130, 130, 130]); assert.deepEqual(colourAt(on, 5), [100, 100, 100]);
  assert.deepEqual(colourAt(on, 35), [80, 80, 80]); assert.deepEqual(colourAt(off, 35), [80, 80, 80]);
  assert.ok(on.regions.labels.every(id => id >= 1 && id <= on.regions.regions.length), 'no cell without a shape');
});

// --- Pre-Stage-1 backward form-light survival (D + C -> B) & wet-reach moisture guard ---
test('backward form-light survival (D+C->B): near-white focal cap (>=6 mm2) survives block-in absorption, joins paper reserves, and caps bordering Stage-1 brush <= 13 mm', () => {
  // 160 x 100 mm sheet at 0.5 mm cells: dark brown clothing figure (x 30..130, y 15..85) with a 6 x 4 mm (24 mm2)
  // white cap confirmed by Study C and Study D, while Study B paints the whole figure dark brown.
  const w = 320, h = 200, bg = [180, 175, 165], darkFig = [95, 75, 65], capWhite = [252, 251, 248];
  const makeGrid = withCap => {
    const rgb = new Uint8ClampedArray(w * h * 3);
    for (let i = 0; i < w * h; i++) {
      const x = (i % w) / 2, y = ((i / w) | 0) / 2;
      let c = bg;
      if (x >= 30 && x < 130 && y >= 15 && y < 85) {
        c = (withCap && x >= 74 && x < 80 && y >= 42 && y < 46) ? capWhite : darkFig;
      }
      rgb.set(c, i * 3);
    }
    return rgb;
  };
  const bRgb = makeGrid(false), cdRgb = makeGrid(true);
  const masks = {
    width: w, height: h,
    ids: Uint8Array.from({ length: w * h }, (_, i) => {
      const x = (i % w) / 2, y = ((i / w) | 0) / 2;
      return x >= 30 && x < 130 && y >= 15 && y < 85 ? 1 : 2;
    }),
    names: ['laundress', 'wall'], kinds: ['clothing', 'ground'], provenance: { schema: 'named-sam-v1' },
  };
  const log = console.log; console.log = () => {};
  let p;
  try {
    p = planStudyWashes({
      k: pigments.length, w, h,
      studies: [{ rgb: bRgb, file: 'B', minMm2: 30 }, { rgb: cdRgb, file: 'C', minMm2: 6, read: { lay: 0 } }, { rgb: cdRgb, file: 'D', minMm2: 2, read: { lay: 0 } }],
      paperRGB: PAPER, pigments, sheetWidthMm: 160, washBrushMm: 5, washKitMm: KIT, thingMasks: masks,
    });
  } finally { console.log = log; }
  assert.ok(p.summary.formLights.nearWhite >= 1, JSON.stringify(p.summary.formLights));
  assert.ok(p.summary.reservedShare > 0.001, `expected reserved cap paper, got ${p.summary.reservedShare}`);
  // The cap cell at (77, 44) mm must be a paper shape in studyShapes and left unpainted by Stage 1 washes
  const qx = Math.floor(77 / p.studyShapes.cellMm), qy = Math.floor(44 / p.studyShapes.cellMm);
  const capShape = p.studyShapes.shapes[p.studyShapes.label[qy * p.studyShapes.pw + qx]];
  assert.ok(capShape.paper && capShape.light, JSON.stringify(capShape));
  // Stage-1 washes bordering the narrow (<12 mm) confirmed reserve must not use a 17/25.4/38 mm mop
  const figStage1 = p.instructions.filter(q => q.stage === 1 && q.forms?.[0]?.kind === 'clothing');
  assert.ok(figStage1.length >= 1, p.instructions.map(q => `${q.stage} ${q.thing}`).join(' | '));
  assert.ok(figStage1.every(q => widest(q) <= 13 + 1e-6), `expected <=13 mm brush near narrow reserve, got ${figStage1.map(widest).join(', ')}`);
});

test('backward form-light survival (D+C->B): tinted pale form-light (>=11 L* lighter in C & D) books its pale Stage-1 wash at C/D tint and is protected from darker surrounding washes', () => {
  // Warm sunlit sleeve (10 x 6 mm = 60 mm2) inside a dark clothing form: dark brown in B, warm pale ochre in C & D.
  const w = 320, h = 200, bg = [150, 148, 142], darkCoat = [82, 70, 62], paleSleeve = [232, 206, 155];
  const makeGrid = withSleeve => {
    const rgb = new Uint8ClampedArray(w * h * 3);
    for (let i = 0; i < w * h; i++) {
      const x = (i % w) / 2, y = ((i / w) | 0) / 2;
      let c = bg;
      if (x >= 25 && x < 135 && y >= 15 && y < 85) {
        c = (withSleeve && x >= 70 && x < 80 && y >= 45 && y < 51) ? paleSleeve : darkCoat;
      }
      rgb.set(c, i * 3);
    }
    return rgb;
  };
  const bRgb = makeGrid(false), cdRgb = makeGrid(true);
  const masks = {
    width: w, height: h,
    ids: Uint8Array.from({ length: w * h }, (_, i) => {
      const x = (i % w) / 2, y = ((i / w) | 0) / 2;
      return x >= 25 && x < 135 && y >= 15 && y < 85 ? 1 : 2;
    }),
    names: ['coat', 'wall'], kinds: ['clothing', 'ground'], provenance: { schema: 'named-sam-v1' },
  };
  const log = console.log; console.log = () => {};
  let p;
  try {
    p = planStudyWashes({
      k: pigments.length, w, h,
      studies: [{ rgb: bRgb, file: 'B', minMm2: 30 }, { rgb: cdRgb, file: 'C', minMm2: 6, read: { lay: 0 } }, { rgb: cdRgb, file: 'D', minMm2: 2, read: { lay: 0 } }],
      paperRGB: PAPER, pigments, sheetWidthMm: 160, washBrushMm: 5, washKitMm: KIT, thingMasks: masks,
    });
  } finally { console.log = log; }
  assert.ok(p.summary.formLights.tinted >= 1, JSON.stringify(p.summary.formLights));
  const sleeveWash = p.instructions.find(q => q.stage === 1 && q.areaMm2 >= 40 && q.areaMm2 <= 180 && labOf(q.colour, 0, PAPER)[0] > 78);
  assert.ok(sleeveWash, p.instructions.map(q => `${q.stage} ${q.thing} ${q.areaMm2} L=${labOf(q.colour, 0, PAPER)[0].toFixed(1)}`).join(' | '));
  // No darker Stage-1 base wash may cover the sleeve's center cell (75, 48) mm
  const sx = Math.floor(75 / (160 / w)), sy = Math.floor(48 / (160 / w));
  const darkerBase = p.layers.flatMap(l => l.shapes).filter(sh => sh._valuePlan.stage === 1 && labOf(sh._valuePlan.colour, 0, PAPER)[0] < 70);
  for (const sh of darkerBase) assert.equal(sh.mask[sy * w + sx], 0, `darker Stage-1 wash "${sh._valuePlan.thing}" painted across tinted form-light`);
});

test('observed ground lights survive independently of form-class admission gates', () => {
  const w = 320, h = 200, wall = [140, 135, 128], spot = [245, 244, 240];
  const makeGrid = (spotInFig, spotInGround) => {
    const rgb = new Uint8ClampedArray(w * h * 3);
    for (let i = 0; i < w * h; i++) {
      const x = (i % w) / 2, y = ((i / w) | 0) / 2;
      let c = wall;
      if (spotInFig && x >= 40 && x < 46 && y >= 40 && y < 44) c = spot;
      if (spotInGround && x >= 110 && x < 120 && y >= 40 && y < 50) c = spot;
      rgb.set(c, i * 3);
    }
    return rgb;
  };
  const masks = {
    width: w, height: h,
    ids: Uint8Array.from({ length: w * h }, (_, i) => ((i % w) < w / 2 ? 1 : 2)),
    names: ['figure', 'ground'], kinds: ['figure', 'ground'], provenance: { schema: 'named-sam-v1' },
  };
  const log = console.log; console.log = () => {};
  let p;
  try {
    // Study C has a bright spot in figure (not confirmed by D), and both C & D have a spot in non-qualifying ground
    p = planStudyWashes({
      k: pigments.length, w, h,
      studies: [
        { rgb: makeGrid(false, false), file: 'B', minMm2: 30 },
        { rgb: makeGrid(true, true), file: 'C', minMm2: 6, read: { lay: 0 } },
        { rgb: makeGrid(false, true), file: 'D', minMm2: 2, read: { lay: 0 } },
      ],
      paperRGB: PAPER, pigments, sheetWidthMm: 160, washBrushMm: 5, washKitMm: KIT, thingMasks: masks,
    });
  } finally { console.log = log; }
  assert.equal(p.summary.formLights.total, 1, JSON.stringify(p.summary.formLights));
  const light=p.instructions.find(q=>q.formLight && q.forms?.[0]?.name === 'ground');
  assert.ok(light,'the observed ground light has a passage');
  assert.ok(strokeFootprint(light.strokes,w,h,.5).some(Boolean),'the passage has positive contact');
});

test('wet-reach moisture guard (Mittens chin fix): Stage 1 wet-on-wet base wash within 14 mm of a narrow (<20 mm) interior reserved light downgrades to wet on dry', () => {
  // Cat face/fur form (120 x 80 mm) with an interior narrow white chin (14 x 8 mm = 112 mm2, width < 20 mm)
  const w = 320, h = 200, rgb = new Uint8ClampedArray(w * h * 3);
  for (let i = 0; i < w * h; i++) {
    const x = (i % w) / 2, y = ((i / w) | 0) / 2;
    let c = [120, 125, 130];
    if (x >= 20 && x < 140 && y >= 10 && y < 90) {
      c = (x >= 73 && x < 87 && y >= 62 && y < 70) ? [255, 255, 255] : [175, 145, 115];
    }
    rgb.set(c, i * 3);
  }
  const masks = {
    width: w, height: h,
    ids: Uint8Array.from({ length: w * h }, (_, i) => {
      const x = (i % w) / 2, y = ((i / w) | 0) / 2;
      return x >= 20 && x < 140 && y >= 10 && y < 90 ? 1 : 2;
    }),
    names: ['Mittens', 'background'], kinds: ['fur', 'other'], provenance: { schema: 'named-sam-v1' },
  };
  const p = planWith({ w, h, rgb }, { thingMasks: masks });
  const base = p.instructions.find(q => /^base wash of Mittens/.test(q.thing));
  assert.ok(base, p.instructions.map(q => q.thing).join(' | '));
  assert.equal(base.move, 'wet on dry', 'wet-on-wet base wash must downgrade to dry clearance near narrow (<20 mm) reserved chin');
  assert.ok(p.summary.wetGuardDowngrades >= 1, JSON.stringify(p.summary));
});

test('tiny 1 mm2 interior reserve stays preserved without forcing a broad wet-on-wet wash dry', () => {
  // 120 x 80 mm fur form with a single 1 x 1 mm white pinpoint highlight inside it
  const w = 120, h = 80, rgb = new Uint8ClampedArray(w * h * 3);
  for (let i = 0; i < w * h; i++) {
    const x = i % w, y = (i / w) | 0;
    let c = [120, 125, 130];
    if (x >= 10 && x < 110 && y >= 5 && y < 75) {
      c = (x === 60 && y === 40) ? [255, 255, 255] : [175, 145, 115];
    }
    rgb.set(c, i * 3);
  }
  const masks = {
    width: w, height: h,
    ids: Uint8Array.from({ length: w * h }, (_, i) => {
      const x = i % w, y = (i / w) | 0;
      return x >= 10 && x < 110 && y >= 5 && y < 75 ? 1 : 2;
    }),
    names: ['Mittens', 'background'], kinds: ['fur', 'other'], provenance: { schema: 'named-sam-v1' },
  };
  const p = planWith({ w, h, rgb, sheetWidthMm: 120 }, { thingMasks: masks });
  const bases = p.instructions.filter(q => /^base wash of Mittens/.test(q.thing));
  const broadBase = bases.find(q => !q.thing.endsWith('(reserve edge)'));
  assert.ok(broadBase, p.instructions.map(q => q.thing).join(' | '));
  const pinpointShape = p.studyShapes.shapes[p.studyShapes.label[40 * w + 60]];
  assert.ok(pinpointShape && (pinpointShape.light || pinpointShape.paper), '1 mm2 white pinpoint highlight stays preserved as a reserved light');
  assert.equal(broadBase.move, 'wet on wet', 'broad wet-on-wet wash is not forced dry by a single 1 mm2 pinpoint reserve');
  assert.ok(broadBase.areaMm2 >= 5900, `broad wet-on-wet wash covers the form outside the tiny reserve edge (got ${broadBase.areaMm2})`);
  const dryArea = bases.filter(q => q.move === 'wet on dry').reduce((s, q) => s + q.areaMm2, 0);
  assert.ok(dryArea <= 30, `dry clearance stays localized around the 1 mm2 pinpoint reserve (got ${dryArea})`);
});

test('1 mm2 pinpoint reserve at (45, 37) with a 1.4 mm minimum brush localizes dry clearance without forcing the 6,015 mm2 opening wash dry', { todo: 'fails on 0.6.0 (open fault)' }, () => {
  const w = 120, h = 80, rgb = new Uint8ClampedArray(w * h * 3);
  for (let i = 0; i < w * h; i++) {
    const x = i % w, y = (i / w) | 0;
    let c = [120, 125, 130];
    if (x >= 10 && x < 110 && y >= 5 && y < 75) {
      c = (x === 45 && y === 37) ? [255, 255, 255] : [175, 145, 115];
    }
    rgb.set(c, i * 3);
  }
  const masks = {
    width: w, height: h,
    ids: Uint8Array.from({ length: w * h }, (_, i) => {
      const x = i % w, y = (i / w) | 0;
      return x >= 10 && x < 110 && y >= 5 && y < 75 ? 1 : 2;
    }),
    names: ['Mittens', 'background'], kinds: ['fur', 'other'], provenance: { schema: 'named-sam-v1' },
  };
  const log = console.log; console.log = () => {};
  let p;
  try {
    p = planStudyWashes({
      k: pigments.length, w, h,
      studies: [{ rgb, file: 's3', minMm2: 20 }, { rgb, file: 's1', minMm2: 6 }, { rgb, file: 's4', minMm2: 2 }],
      paperRGB: PAPER, pigments, sheetWidthMm: 120, washBrushMm: 5, washKitMm: [38, 25.4, 17, 13, 10, 7, 5, 3, 1.4], thingMasks: masks,
    });
  } finally { console.log = log; }
  const pinpointShape = p.studyShapes.shapes[p.studyShapes.label[37 * w + 45]];
  assert.ok(pinpointShape && (pinpointShape.light || pinpointShape.paper), '1 mm2 white pinpoint highlight stays preserved as a reserved light');
  const bases = p.instructions.filter(q => /^base wash of Mittens/.test(q.thing));
  const wetArea = bases.filter(q => q.move === 'wet on wet').reduce((s, q) => s + q.areaMm2, 0);
  const dryArea = bases.filter(q => q.move === 'wet on dry').reduce((s, q) => s + q.areaMm2, 0);
  assert.ok(wetArea >= 5900, `broad opening wash must stay wet on wet (got wetArea=${wetArea}, dryArea=${dryArea})`);
  assert.ok(dryArea <= 30, `dry moisture downgrade must stay localized around the 1 mm2 reserve (got dryArea=${dryArea})`);
  for (const q of bases.filter(x => x.move === 'wet on wet')) {
    const fp = strokeFootprint(q.strokes, w, h, 1);
    assert.equal(fp[37 * w + 45], 0, 'wet-on-wet wash must not contact the reserved pinpoint light');
  }
});

// --- Step 3B: Wet sky charges, cross-form illumination glazes (Study B->C), hawsehole guard & chain consolidation ---
test('wet-sitting sky/cloud volume charge: deeper cloud belly in Study C (>=5 L*, >=25 mm2) books wet-on-wet into the sky sitting', () => {
  const w = 320, h = 200, skyPale = [212, 224, 238], belly = [168, 182, 206];
  const makeGrid = withBelly => {
    const rgb = new Uint8ClampedArray(w * h * 3);
    for (let i = 0; i < w * h; i++) {
      const x = (i % w) / 2, y = ((i / w) | 0) / 2;
      const inBelly = withBelly && x >= 50 && x < 110 && y >= 35 && y < 65;
      rgb.set(inBelly ? belly : skyPale, i * 3);
    }
    return rgb;
  };
  const masks = { width: w, height: h, ids: new Uint8Array(w * h).fill(1), names: ['the sky'], kinds: ['sky'], provenance: { schema: 'named-sam-v1' } };
  const log = console.log; console.log = () => {};
  let p;
  try {
    p = planStudyWashes({
      k: pigments.length, w, h,
      studies: [
        { rgb: makeGrid(false), file: 'B', minMm2: 12 },
        { rgb: makeGrid(true), file: 'C', minMm2: 6 },
        { rgb: makeGrid(true), file: 'D', minMm2: 2, read: { lay: 0 } },
      ],
      paperRGB: PAPER, pigments, sheetWidthMm: 160, washBrushMm: 5, washKitMm: KIT, thingMasks: masks,
    });
  } finally { console.log = log; }
  assert.ok(p.summary.charges >= 1, JSON.stringify(p.summary));
  const ch = p.instructions.find(q => q.stage === 2 && q.kind === 'charge' && q.studyLayer === 2);
  assert.ok(ch, p.instructions.map(q => `${q.stage} ${q.kind} ${q.move} ${q.thing}`).join(' | '));
  assert.equal(ch.move, 'wet on wet');
  // Charge shares the sky base wash's layer sitting (base.dryAfter === false)
  const skyLayer = p.layers.find(l=>l.shapes.some(sh=>sh._valuePlan.id === ch.dampParent && sh.firstWash));
  assert.ok(skyLayer.shapes.some(sh=>sh._valuePlan.id===ch.id),'the actual charge shares its base wash sitting');
  assert.ok(skyLayer.shapes.length >= 2 && skyLayer.shapes[0].dryAfter === false, `expected shared wet sitting, got ${skyLayer.shapes.length} shapes`);
  // Same wet-sitting charge works when the reviewed SAM form kind is explicitly 'cloud'.
  const cloudMasks = { ...masks, names: ['cumulus cloud'], kinds: ['cloud'] };
  let pCloud;
  console.log = () => {};
  try {
    pCloud = planStudyWashes({
      k: pigments.length, w, h,
      studies: [
        { rgb: makeGrid(false), file: 'B', minMm2: 12 },
        { rgb: makeGrid(true), file: 'C', minMm2: 6 },
        { rgb: makeGrid(true), file: 'D', minMm2: 2, read: { lay: 0 } },
      ],
      paperRGB: PAPER, pigments, sheetWidthMm: 160, washBrushMm: 5, washKitMm: KIT, thingMasks: cloudMasks,
    });
  } finally { console.log = log; }
  assert.ok(pCloud.summary.charges >= 1, JSON.stringify(pCloud.summary));
  const chCloud = pCloud.instructions.find(q => q.stage === 2 && q.kind === 'charge' && q.studyLayer === 2);
  assert.ok(chCloud && chCloud.move === 'wet on wet');
});

test('cross-form illumination glaze (Study C -> D): shared cool shadow crossing adjacent shapes books as one glazed shadow passage', () => {
  const w = 320, h = 200, wallA = [225, 208, 182], wallB = [218, 200, 174];
  const shA = [180, 170, 166], shB = [174, 164, 160];
  const makeGrid = withShadow => {
    const rgb = new Uint8ClampedArray(w * h * 3);
    for (let i = 0; i < w * h; i++) {
      const x = (i % w) / 2, y = ((i / w) | 0) / 2;
      const inShadow = withShadow && x >= 45 && x < 115 && y >= 30 && y < 70;
      const left = x < 80;
      rgb.set(inShadow ? (left ? shA : shB) : (left ? wallA : wallB), i * 3);
    }
    return rgb;
  };
  const masks = {
    width: w, height: h,
    ids: Uint8Array.from({ length: w * h }, (_, i) => ((i % w) < w / 2 ? 1 : 2)),
    names: ['left wall', 'right wall'], kinds: ['building', 'building'], provenance: { schema: 'named-sam-v1' },
  };
  const log = console.log; console.log = () => {};
  let p;
  try {
    p = planStudyWashes({
      k: pigments.length, w, h,
      studies: [
        { rgb: makeGrid(false), file: 'B', minMm2: 12 },
        { rgb: makeGrid(true), file: 'C', minMm2: 6 },
        { rgb: makeGrid(true), file: 'D', minMm2: 2, read: { lay: 0 } },
      ],
      paperRGB: PAPER, pigments, sheetWidthMm: 160, washBrushMm: 5, washKitMm: KIT, thingMasks: masks,
    });
  } finally { console.log = log; }
  assert.ok(p.summary.illumGlazes >= 1, JSON.stringify(p.summary));
  const ig = p.instructions.filter(q => q.verifiedShadow && q.crossesRegions);
  assert.equal(ig.length, 1, ig.map(q => `${q.thing} ${q.areaMm2}`).join(' | '));
  assert.equal(ig[0].phase, 'shadow');
  assert.equal(ig[0].kind, 'glaze');
  assert.equal(ig[0].glaze, true);
  assert.ok(ig[0].areaMm2 > 0.8 * 70 * 40, `expected merged cross-form shadow area, got ${ig[0].areaMm2}`);
});

test('White Ships hawsehole guard: isolated saturated warm surface stamp on a single pale plane is rejected, while cool shadow is kept', () => {
  const w = 320, h = 200, paleHull = [218, 218, 214], warmStamp = [208, 138, 52], coolShadow = [174, 182, 196];
  const makeGrid = mark => {
    const rgb = new Uint8ClampedArray(w * h * 3);
    for (let i = 0; i < w * h; i++) {
      const x = (i % w) / 2, y = ((i / w) | 0) / 2;
      const inSpot = mark && x >= 65 && x < 95 && y >= 40 && y < 60;
      rgb.set(inSpot ? mark : paleHull, i * 3);
    }
    return rgb;
  };
  const masks = { width: w, height: h, ids: new Uint8Array(w * h).fill(1), names: ['hull'], kinds: ['boat'], provenance: { schema: 'named-sam-v1' } };
  const run = mark => {
    const log = console.log; console.log = () => {};
    try {
      return planStudyWashes({
        k: pigments.length, w, h,
        studies: [
          { rgb: makeGrid(null), file: 'B', minMm2: 12, read: { formbase: 0 } },
          { rgb: makeGrid(mark), file: 'C', minMm2: 6 },
          { rgb: makeGrid(mark), file: 'D', minMm2: 2, read: { lay: 0 } },
        ],
        paperRGB: PAPER, pigments, sheetWidthMm: 160, washBrushMm: 5, washKitMm: KIT, thingMasks: masks,
      });
    } finally { console.log = log; }
  };
  const stamped = run(warmStamp), shadowed = run(coolShadow);
  assert.equal(stamped.summary.illumGlazes, 0, 'saturated warm stamp on pale single plane must be rejected');
  assert.ok(shadowed.summary.illumGlazes >= 1, 'cool 3D shadow on pale single plane must be kept');
});

test('glaze chain consolidation: touching same-band glazes within <=3.0 dE merge into a shared glaze coat', () => {
  // Warm wall with two touching slightly-different shadow bands (within <=3 dE) so coarse clustering keeps them
  // separate at @join=4, then glaze consolidation merges their touching same-band glazes.
  const w = 320, h = 200, rgb = new Uint8ClampedArray(w * h * 3);
  for (let i = 0; i < w * h; i++) {
    const x = (i % w) / 2, y = ((i / w) | 0) / 2;
    let c = [225, 200, 160];
    if (y >= 20 && y < 80) {
      if (x >= 40 && x < 70) c = [165, 142, 110];
      else if (x >= 70 && x < 100) c = [160, 138, 107];
    }
    rgb.set(c, i * 3);
  }
  const p = planWith({ w, h, rgb }, {}, { clusters: 16, join: 1 });
  assert.ok(p.summary.consolidatedGlazes >= 1, JSON.stringify(p.summary));
});

test('reserve-contact geometry governs a large sky too; remote sky charges keep their wet treatment', () => {
  // 160 x 100 mm sky (16000 mm2 >= 1200 mm2) with a narrow 10 x 6 mm white cloud lip on the left and a deeper cloud belly on the right
  const w = 320, h = 200, skyPale = [210, 224, 240], belly = [164, 180, 206];
  const makeGrid = withBelly => {
    const rgb = new Uint8ClampedArray(w * h * 3);
    for (let i = 0; i < w * h; i++) {
      const x = (i % w) / 2, y = ((i / w) | 0) / 2;
      let c = skyPale;
      if (x >= 20 && x < 30 && y >= 45 && y < 51) c = [255, 255, 255]; // narrow < 20 mm white cloud lip (60 mm2)
      else if (withBelly && x >= 90 && x < 140 && y >= 30 && y < 70) c = belly;
      rgb.set(c, i * 3);
    }
    return rgb;
  };
  const masks = { width: w, height: h, ids: new Uint8Array(w * h).fill(1), names: ['the sky'], kinds: ['sky'], provenance: { schema: 'named-sam-v1' } };
  const log = console.log; console.log = () => {};
  let p;
  try {
    p = planStudyWashes({
      k: pigments.length, w, h,
      studies: [
        { rgb: makeGrid(false), file: 'B', minMm2: 12 },
        { rgb: makeGrid(true), file: 'C', minMm2: 6 },
        { rgb: makeGrid(true), file: 'D', minMm2: 2, read: { lay: 0 } },
      ],
      paperRGB: PAPER, pigments, sheetWidthMm: 160, washBrushMm: 5, washKitMm: KIT, thingMasks: masks,
    });
  } finally { console.log = log; }
  const skyBase = p.instructions.find(q => q.kind === 'first wash' && q.forms?.[0]?.name === 'the sky');
  assert.ok(skyBase, p.instructions.map(q => q.thing).join(' | '));
  assert.equal(skyBase.move, 'wet on dry', 'large form kinds cannot bypass the reserve-contact guard');
  assert.equal(skyBase.moistureDecision.locked,true);
  assert.equal(skyBase.moistureDecision.source,'reserve contact geometry');
  assert.ok(p.summary.charges >= 1, `expected wet sky charge, got ${JSON.stringify(p.summary)}`);
});

test('material hints: dry washes laid over an already-painted underwash record overUnder: true on intent', () => {
  const p = plan(study());
  const stage1 = p.instructions.filter(q => q.stage === 1);
  const stage3 = p.instructions.filter(q => q.stage === 3);
  assert.ok(stage1.length >= 1 && stage3.length >= 1);
  assert.ok(stage1.every(q => !q.overUnder), 'Stage 1 washes on bare paper should not set overUnder');
  assert.ok(stage3.every(q => q.overUnder === true), 'Stage 3 washes over painted underwash must set overUnder: true');
});
