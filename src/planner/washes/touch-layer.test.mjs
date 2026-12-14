import test from 'node:test';
import assert from 'node:assert/strict';
import { labOf } from '../../palette/colour.mjs';
import { touchesFrom } from './touch-layer.mjs';

// ref is the previous study, not the paint on the sheet. A patch lighter than that study can still be tinted where
// nothing is laid yet (an enclosed light accent on bare paper), so it gets a touch; where paint is already laid the
// caller marks it satisfied (coarse-plan-details.mjs: laid paint at least as dark as the study) and it is left alone,
// since transparent watercolour cannot lighten what is laid. (0.6 merged 613aae58's code with 9a3e7a35's test, which
// expected the lighter patch dropped with no laid-paint information at all.)
const richerStudy = () => {
  const pw = 80, ph = 60, pn = pw * ph, grid = new Uint8ClampedArray(pn * 3).fill(0);
  for (let q = 0; q < pn; q++) grid.set([220, 205, 170], q * 3);
  // a darker streak, a cool stone and an enclosed lighter patch
  for (let y = 10; y < 14; y++) for (let x = 10; x < 50; x++) grid.set([150, 140, 130], (y * pw + x) * 3);
  for (let y = 30; y < 36; y++) for (let x = 30; x < 36; x++) grid.set([170, 190, 205], (y * pw + x) * 3);
  for (let y = 45; y < 55; y++) for (let x = 50; x < 60; x++) grid.set([250, 248, 240], (y * pw + x) * 3);
  const [baseL,baseA,baseB] = labOf([220,205,170],0,[252,251,248]);
  const ref = { L:new Float32Array(pn).fill(baseL), A:new Float32Array(pn).fill(baseA), B:new Float32Array(pn).fill(baseB) };
  const lighter = new Uint8Array(pn);
  for (let y = 45; y < 55; y++) for (let x = 50; x < 60; x++) lighter[y * pw + x] = 1;
  return { pw, ph, grid, ref, lighter };
};

test('richer-study darker and off-hue features get marks, an enclosed lighter accent on unpainted ground is tinted; groups are lightest first', () => {
  const { pw, ph, grid, ref } = richerStudy();
  const out = touchesFrom({ grid, ref, paper: null, pw, ph, mmX: 0.5, paperRGB: [252, 251, 248], minMm2: 2 });
  const touches = out.flatMap(g => g.touches);
  assert.equal(touches.length, 3);
  assert.ok(touches.some(t => ['taper', 'bar', 'swell'].includes(t.name) && t.strokes?.length !== 0));
  assert.ok(touches.some(t => t.cells.includes(50 * pw + 55) && t.strokes.length), 'the enclosed lighter accent is tinted');
  for (let i = 1; i < out.length; i++) assert.ok(out[i - 1].lab[0] >= out[i].lab[0]);
});

test('a lighter patch over laid paint (satisfied) is not painted: watercolour cannot lighten what is laid', () => {
  const { pw, ph, grid, ref, lighter } = richerStudy();
  const out = touchesFrom({ grid, ref, paper: null, satisfiedMask: lighter, pw, ph, mmX: 0.5, paperRGB: [252, 251, 248], minMm2: 2 });
  const touches = out.flatMap(g => g.touches);
  assert.equal(touches.length, 2);
  assert.ok(!touches.some(t => t.cells.includes(50 * pw + 55)), 'lighter patch over laid paint is left alone');
});

test('detail touches retain genuine small marks and coherent faint features without a contrast or area veto', () => {
  // 160 x 120 grid at 0.25 mm/cell (40 x 30 mm):
  // 1) Slender horizontal line: 14 x 2 cells = 3.5 x 0.5 mm -> KEPT
  // 2) Compact dark dot/window: 4 x 4 cells = 1.0 x 1.0 mm -> KEPT
  // 3) Identical slender line elsewhere on sheet -> KEPT (no form gate)
  // 4) Compact dark 1-cell speck: 1 x 1 cell = 0.0625 mm2, high contrast -> KEPT (no area floor)
  // 5) Coherent faint patch (~3 L* darker, < GLAZE_STEP_L 7): KEPT as one grouped touch against its surroundings
  const pw = 160, ph = 120, pn = pw * ph, mmX = 0.25;
  const grid = new Uint8ClampedArray(pn * 3);
  for (let q = 0; q < pn; q++) grid.set([225, 222, 215], q * 3);
  for (let y = 30; y < 32; y++) for (let x = 40; x < 54; x++) grid.set([75, 70, 68], (y * pw + x) * 3);
  for (let y = 60; y < 64; y++) for (let x = 40; x < 44; x++) grid.set([75, 70, 68], (y * pw + x) * 3);
  for (let y = 90; y < 92; y++) for (let x = 40; x < 54; x++) grid.set([75, 70, 68], (y * pw + x) * 3);
  // 1-cell high-contrast dark speck (0.0625 mm2)
  grid.set([40, 40, 40], (10 * pw + 10) * 3);
  // coherent faint patch (~3 L* darker than ref L=89 -> L~86, < GLAZE_STEP_L=7)
  for (let y = 10; y < 18; y++) for (let x = 100; x < 108; x++) grid.set([217, 214, 207], (y * pw + x) * 3);

  const [baseL,baseA,baseB] = labOf([225,222,215],0,[252,251,248]);
  const ref = { L:new Float32Array(pn).fill(baseL), A:new Float32Array(pn).fill(baseA), B:new Float32Array(pn).fill(baseB) };
  const out = touchesFrom({ grid, ref, paper: null, pw, ph, mmX, paperRGB: [252, 251, 248] });
  const touches = out.flatMap(g => g.touches);
  assert.equal(touches.length, 5, `expected all five features including the coherent faint patch, got ${JSON.stringify(touches.map(t => ({ name: t.name, area: t.areaMm2 })))}`);
  for (const t of touches) {
    assert.ok(t.strokes.length >= 1, `${t.name} must emit strokes`);
    assert.ok(t.areaMm2 > 0, `${t.areaMm2}`);
  }
  assert.ok(touches.some(t => t.cells.includes(10 * pw + 10)), 'genuine dark 1-cell speck retains an executable dot');
  const faintGroup = out.find(g => g.touches.some(t => t.cells.includes(14 * pw + 104)));
  const faintTouch = faintGroup?.touches.find(t => t.cells.includes(14 * pw + 104));
  assert.ok(faintTouch, 'coherent faint feature is retained without a contrast veto');
  assert.equal(faintTouch.cells.length, 64, 'coherent faint 8x8 patch stays grouped as one feature rather than per-cell scrawl');
  assert.ok(faintGroup.lab[0] < baseL - 2, 'faint feature preserves its contrast against the surrounding ground');
});

test('connected grouping keeps a coherent faint graded feature as one touch instead of per-cell scrawl', () => {
  const pw = 80, ph = 60, pn = pw * ph, mmX = 0.25;
  const grid = new Uint8ClampedArray(pn * 3);
  for (let q = 0; q < pn; q++) grid.set([225, 222, 215], q * 3);
  // 10x10 coherent faint feature graded across ~3.5 L* darker than surrounding ground
  for (let y = 20; y < 30; y++) for (let x = 30; x < 40; x++) {
    const drop = 4 + Math.round(((x - 30) + (y - 20)) * 0.4);
    grid.set([225 - drop, 222 - drop, 215 - drop], (y * pw + x) * 3);
  }
  const [baseL, baseA, baseB] = labOf([225, 222, 215], 0, [252, 251, 248]);
  const ref = { L: new Float32Array(pn).fill(baseL), A: new Float32Array(pn).fill(baseA), B: new Float32Array(pn).fill(baseB) };
  const out = touchesFrom({ grid, ref, paper: null, pw, ph, mmX, paperRGB: [252, 251, 248] });
  const touches = out.flatMap(g => g.touches);
  assert.equal(touches.length, 1, `graded faint feature stays grouped as 1 touch (got ${touches.length})`);
  assert.equal(touches[0].cells.length, 100);
  assert.ok(out[0].lab[0] < baseL - 1.5, 'grouped faint feature stays darker than its surroundings');
});

test('an existing 15x10 patch darkened by ~3 L* with zero displacement retains its touch', () => {
  const pw = 80, ph = 60, pn = pw * ph, mmX = 0.5, paperRGB = [252, 251, 248];
  const bg = [225, 222, 215], patchBefore = [150, 145, 138], patchAfter = [142, 137, 130];
  const [bgL, bgA, bgB] = labOf(bg, 0, paperRGB);
  const [pL0, pA0, pB0] = labOf(patchBefore, 0, paperRGB);
  const [pL1] = labOf(patchAfter, 0, paperRGB);
  assert.ok(pL0 - pL1 > 2.5 && pL0 - pL1 < 4, `expected ~3 L* darkening, got ${(pL0 - pL1).toFixed(2)}`);
  const grid = new Uint8ClampedArray(pn * 3);
  const ref = { L: new Float32Array(pn), A: new Float32Array(pn), B: new Float32Array(pn) };
  for (let y = 0; y < ph; y++) for (let x = 0; x < pw; x++) {
    const q = y * pw + x;
    const inPatch = x >= 20 && x < 35 && y >= 20 && y < 30;
    if (inPatch) {
      ref.L[q] = pL0; ref.A[q] = pA0; ref.B[q] = pB0;
      grid.set(patchAfter, q * 3);
    } else {
      ref.L[q] = bgL; ref.A[q] = bgA; ref.B[q] = bgB;
      grid.set(bg, q * 3);
    }
  }
  const out = touchesFrom({ grid, ref, paper: null, pw, ph, mmX, paperRGB });
  const touches = out.flatMap(g => g.touches);
  assert.equal(touches.length, 1, `expected 1 touch on darkened in-place 15x10 patch, got ${touches.length}`);
  assert.equal(touches[0].cells.length, 150, 'all 150 cells of the darkened 15x10 patch must survive');
  assert.ok(touches[0].strokes.length >= 1, 'darkened 15x10 patch must emit strokes');
});

test('Item C (R7): pale (> 72 L*) off-hue patch > 20 mm2 qualifying under HUE_OFF is admitted without a 20 mm2 skip', () => {
  // 80 x 60 grid at 0.5 mm/cell (40 x 30 mm): a 12 x 10 cell = 6 x 5 mm = 30 mm2 (> 20 mm2) pale cool patch
  // over a warm pale ground (L* ~ 80 > 72, 0 <= dL < 7, dHue > 9.5) must be admitted by R7.
  const pw = 80, ph = 60, pn = pw * ph, mmX = 0.5;
  const grid = new Uint8ClampedArray(pn * 3);
  for (let q = 0; q < pn; q++) grid.set([212, 200, 175], q * 3); // warm pale ground (L* ~ 81, a* ~ 2, b* ~ 14)
  for (let y = 20; y < 30; y++) for (let x = 20; x < 32; x++) grid.set([186, 204, 214], (y * pw + x) * 3); // cool pale sky/water tint (L* ~ 80, a* ~ -5, b* ~ -8 -> dL ~ 1, dHue ~ 23)
  const ref = { L: new Float32Array(pn).fill(83.5), A: new Float32Array(pn).fill(2), B: new Float32Array(pn).fill(14) };
  const out = touchesFrom({ grid, ref, paper: null, pw, ph, mmX, paperRGB: [252, 251, 248] });
  const touches = out.flatMap(g => g.touches);
  assert.ok(touches.length >= 1, 'pale off-hue 30 mm2 patch must not be skipped');
  assert.ok(touches.some(t => t.cells.includes(25 * pw + 25) && t.strokes.length >= 1), 'patch centre must receive Stage 4 marks');
});

test('retention: tiny dark dots, faint marks and the uninked line end retain positive executable contact while ink-carried cells stay clear', async () => {
  const { labOf } = await import('../../palette/colour.mjs');
  const { strokeFootprint } = await import('./wash-coverage.mjs');
  const pw = 40, ph = 24, mmX = .1, pn = pw * ph, paperRGB = [255,255,255];
  const grid = new Uint8ClampedArray(pn * 3).fill(255);
  const paper = new Uint8Array(pn).fill(0), inkCarriedMask = new Uint8Array(pn);
  const dot = 4 * pw + 4, pale = 8 * pw + 8;
  const line = Array.from({length: 16}, (_, i) => 16 * pw + 5 + i);
  for (const q of [dot, pale, ...line]) { grid.set(q === pale ? [250,248,245] : [40,35,30], q * 3); }
  for (const q of line.slice(0, 12)) inkCarriedMask[q] = 1;
  const [L,A,B] = labOf(paperRGB, 0, paperRGB);
  const ref = { L: new Float32Array(pn).fill(L), A: new Float32Array(pn).fill(A), B: new Float32Array(pn).fill(B) };
  const groups = touchesFrom({ grid, paper, ref, pw, ph, mmX, paperRGB, inkCarriedMask });
  const touches = groups.flatMap(g => g.touches);
  for (const q of [dot, pale, ...line.slice(12)]) {
    const t = touches.find(t => t.cells.includes(q));
    assert.ok(t, `feature cell ${q} retained`);
    assert.ok(t.strokes.length > 0);
    assert.ok(strokeFootprint(t.strokes, pw, ph, mmX).some(Boolean));
  }
  assert.ok(touches.every(t => t.cells.every(q => !inkCarriedMask[q])));
  const kept = Object.values(groups.funnel).reduce((s,r) => s + r.kept, 0);
  assert.ok(kept > 0);
  assert.ok(touches.every(t => t.strokes.length > 0));
});
