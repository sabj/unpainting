import test from 'node:test';
import assert from 'node:assert/strict';
import { laneFill } from '../washes/sweep-fill.mjs';
import { createBrush, dip, stroke } from '../../physics/brush.mjs';
import { createSheet, thickness } from '../../physics/sheet.mjs';
import { makePaper } from '../../physics/paper.mjs';
const pigment = { K: [.3, .5, .7], S: [.02, .02, .02] };
const makeSheet = (w, h, mm) => createSheet(makePaper(w, h, { mmPerCell: mm, relief: 'hot', fibres: 0, tooth: 0 }), [pigment]);
const deposit = (sheet, radius, path) => {
  const b = createBrush({ model: 'section', radius, variety: 0, bristles: Math.max(12, Math.ceil(radius * 2)), capacity: 100, belly: 12, feed: .4, give: .9, free: .4, film: .25, stiffness: 8, wetMix: .55, bridge: .78, bridgeSoft: 2.2 });
  dip(b, { water: .62, conc: [.4] }); stroke(b, sheet, path);
};

test('slanted wash gaps are accounted for by planned section strokes before execution', () => {
  const mm = 0.2, w = 550, h = 300, sheet = makeSheet(w, h, mm);
  const plan = laneFill([{ points: [[10, 10], [100, 25], [100, 50], [10, 35]] }],
    { kitMm: [5, 7, 13, 25.4], spine: false, mmPerCell:mm, paper:sheet.paper });
  for (const st of plan.strokes) {
    const radius = st.radiusMm / mm;
    const path = st.points.map(q => ({ x: q[0] / mm, y: q[1] / mm, r: radius, p: q[2] ?? 1 }));
    deposit(sheet, radius, path);
  }
  const covered = thickness(sheet)[0];
  let total = 0, bare = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const X = (x + 0.5) * mm, Y = (y + 0.5) * mm;
    if (X >= 10 && X < 100 && Y >= 10 + (X - 10) / 6 && Y < 35 + (X - 10) / 6) {
      total++; bare += !(covered[y * w + x] > 1e-12);
    }
  }
  assert.ok(bare / total < 0.01, `${bare / total} left for an executor to invent`);
  assert.ok(plan.uncovered < 0.01);
  assert.ok(plan.strokes.some(st => st.radiusMm < plan.brushMm / 2), 'unreachable corners have explicit planned strokes');
});

test('coverage is measured on the execution grid, aligned to the sheet even for off-grid fitted outlines', () => {
  const loops = [{ points: [[10.37, 10.12], [90.37, 22.12], [90.37, 46.12], [10.37, 34.12]] }];
  for (const mm of [0.26, 1, 4.375]) {
    const w = Math.ceil(105 / mm), h = Math.ceil(60 / mm), sheet = makeSheet(w, h, mm);
    const plan = laneFill(loops, { kitMm: [5, 7, 13, 25.4], spine: false, mmPerCell: mm, paper:sheet.paper });
    for (const st of plan.strokes) {
      const radius = st.radiusMm / mm;
      const path = st.points.map(q => ({ x: q[0] / mm, y: q[1] / mm, r: radius, p: q[2] ?? 1 }));
      deposit(sheet, radius, path);
    }
    const covered = thickness(sheet)[0];
    let area = 0, bare = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const X = (x + 0.5) * mm, Y = (y + 0.5) * mm;
      if (X >= 10.37 && X < 90.37 && Y >= 10.12 + (X - 10.37) * 0.15 && Y < 34.12 + (X - 10.37) * 0.15) {
        area++; bare += !(covered[y * w + x] > 1e-12);
      }
    }
    assert.ok(Math.abs(plan.uncovered - bare / area) < 1e-12, `${mm} mm/cell: reported ${plan.uncovered}, observed ${bare / area}`);
  }
});
