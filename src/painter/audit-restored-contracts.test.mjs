// Failure scenarios retained independently of compatibility-reader tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import { laneFill } from '../planner/washes/sweep-fill.mjs';
import { planStudyWashes } from '../planner/coarse/study-washes.mjs';
import { BOX, boxPigment } from '../palette/box.mjs';
const PAPER = [252, 251, 248];
const pigments = ['hansa', 'ultramarine', 'cadred', 'umber'].map(key => boxPigment(BOX.find(p => p.key === key)));
function plan(st) {
  const log = console.log; console.log = () => {};
  try { return planStudyWashes({ k: pigments.length, w: st.w, h: st.h, studies: [{ rgb: st.rgb, file: 'test' }], paperRGB: PAPER, pigments, sheetWidthMm: 160, washBrushMm: 5, washKitMm: [38, 25.4, 7, 5] }); } finally { console.log = log; }
}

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

test('lanes: a wide band is laid in a few lanes along its length, back and forth without lifting, landing and lifting on the tip, nothing round its outline', () => {
  const band = { points: [[0, 0], [120, 10], [120, 40], [0, 30]] }, f = laneFill([band], { kitMm: [38, 25.4, 7, 5], spine: false });
  const big = f.strokes.filter(s => 2 * s.radiusMm === f.brushMm);
  // a lane is a long run of points going one way (each lane wavers a little, so it is a run, not one segment); the lanes
  // of one stroke are joined by short turns at the outline
  const lanes = s => { const out = []; let a = s.points[0], b = a; for (const q of s.points.slice(1)) { const dx = q[0] - b[0], dy = q[1] - b[1], gx = b[0] - a[0], gy = b[1] - a[1], g = Math.hypot(gx, gy), d = Math.hypot(dx, dy); if (d < 1e-9) continue; if (g > 1e-9 && (gx * dx + gy * dy) / (g * d) < 0.85) { out.push([gx, gy]); a = b; } b = q; } out.push([b[0] - a[0], b[1] - a[1]]); return out.filter(([dx, dy]) => Math.hypot(dx, dy) > 30); };
  const n = big.reduce((a, s) => a + lanes(s).length, 0);
  assert.ok(n >= 2 && n <= 4, `${n} lanes of the ${f.brushMm} mm brush`);
  assert.equal(big.length, 1, 'one stroke: the brush turns at the outline instead of lifting');
  assert.ok(f.uncovered < 0.03, `${f.uncovered}`);
  for (const s of big) { assert.ok(s.points[0][2] < 0.5 && s.points[s.points.length - 1][2] < 0.5, 'tapered ends'); for (const [dx, dy] of lanes(s)) assert.ok(Math.abs(dy / dx) < 0.25, 'along the band'); }
});

test('the under-wash: one connected wash over the wall, under its window and its small white, off the white round it', { todo: 'fails on 0.6.0 (open fault)' }, () => {
  const p = plan(wallStudy()), first = p.instructions[0];
  assert.match(first.thing, /under-wash/);
  // the wall less nothing: the window and the small white are under it; the paper round it is not
  assert.ok(first.areaMm2 > 0.97 * 120 * 75 && first.areaMm2 < 120 * 75 + 2 * 2 * (120 + 75) + 50, `${first.areaMm2}`);
  assert.equal(first.outline.length, 1, 'one outline, no holes');
});

test('a tinted white AND a form read into colours of its own, in one plan: the white is washed as without the form\'s setting, the form is read as without the white', () => {
  // the sky is white in the block-in and pale blue in the richer studies (so the block-in is read a second time); the
  // wall under it is a named form in two near tones, which its own clusters and join keep apart and the study's join merges
  const field = [128, 150, 110], w = 320, h = 200;
  const picture = sky => { const rgb = new Uint8ClampedArray(w * h * 3); for (let i = 0; i < w * h; i++) { const x = (i % w) / 2, y = ((i / w) | 0) / 2; rgb.set(x >= 20 && x < 140 && y >= 10 && y < 90 ? (y < 50 ? sky : x < 80 ? [236, 218, 186] : [226, 206, 172]) : field, i * 3); } return { w, h, rgb }; };
  const blockIn = picture([255, 255, 255]), rich = picture([196, 214, 236]);
  const masks = { width: w, height: h, ids: Uint8Array.from({ length: w * h }, (_, i) => { const x = (i % w) / 2, y = ((i / w) | 0) / 2; return x >= 20 && x < 140 && y >= 50 && y < 90 ? 1 : 0; }), names: ['a wall'], kinds: ['building'], provenance: { schema: 'named-sam-v1' } };
  const run = ({ read = null, forms = null } = {}) => { const log = console.log; console.log = () => {}; try { return planStudyWashes({ k: pigments.length, w, h, studies: [{ rgb: blockIn.rgb, file: 'block-in', ...(read ? { read } : {}), ...(forms ? { forms } : {}) }, { rgb: rich.rgb, file: 'middle', minMm2: 4 }, { rgb: rich.rgb, file: 'fine', minMm2: 2 }], paperRGB: PAPER, pigments, sheetWidthMm: 160, washBrushMm: 5, washKitMm: [38, 25.4, 7, 5], thingMasks: masks }); } finally { console.log = log; } };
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
  const seen = new Set([...told(white.instructions), ...told(form.instructions)].map(String));
  for (const t of told(both.instructions)) assert.ok(seen.has(String(t)), `a wash of neither reading: ${t}`);
});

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


test('a structural guide must still tighten the contoured wash boundary', () => {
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
  assert.ok(plan.summary.structuralGuide.tightenedBoundaries > 0, 'expected tightened boundaries on contoured wash');
  assert.ok(plan.summary.structuralGuide.narrowCorridors > 0, 'expected narrow corridor brush sizing');
  assert.ok(plan.summary.structuralGuide.alignedMarks > 0, 'expected Stage 4 mark tangent alignment on s4-confirmed bar');
  // Verify the narrow corridor wash used a <= 4 mm brush.
  const fineWashes = plan.instructions.filter(ins => ins.stage !== 4 && ins.widestBrushMm <= 4.0);
  assert.ok(fineWashes.length > 0, 'expected a narrow-corridor wash to pick a 1-4 mm brush');


});
