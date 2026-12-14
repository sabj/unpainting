import assert from 'node:assert/strict';
import test from 'node:test';
import { detailBoxes } from './detail-boxes.mjs';

const sheet = { widthMm: 160, heightMm: 100 };
const brushes = { mop: { widthMm: 38 }, rig: { widthMm: 1.2 } };
const script = passages => ({ brushes, passages });
const line = (x, y, length = 12, brush = 'rig') => ({ kind: 'lines', brush, paths: [[[x, y], [x + length, y]]] });

test('rank by narrow-mark length per area, so a dense large box beats a small sparse one', () => {
  const dense = { kind: 'lines', brush: 'rig', paths: Array.from({ length: 20 }, (_, i) => [[65, 20 + i], [95, 20 + i]]) };
  const boxes = detailBoxes(script([line(12, 12, 1), dense, line(0, 90, 140, 'mop')]), sheet);
  assert.deepEqual(boxes, [[59, 14, 101, 45], [6, 6, 19, 18]]);
  assert.ok((boxes[0][2] - boxes[0][0]) * (boxes[0][3] - boxes[0][1]) > (boxes[1][2] - boxes[1][0]) * (boxes[1][3] - boxes[1][1]));
});

test('count per area ranks generated touches; region perimeter is not counted as mark length', () => {
  const touch = (x, width, count) => ({ kind: 'touches', brush: 'rig', count, region: [[x, 30], [x + width, 30], [x + width, 50], [x, 50]] });
  assert.deepEqual(detailBoxes(script([touch(10, 1, 1), touch(80, 25, 80)]), sheet)[0], [74, 24, 111, 56]);
});

test('a distant path in the same passage cannot dilute a dense local path cluster', () => {
  const paths = [...Array.from({ length: 15 }, (_, i) => [[20, 20 + i * 0.2], [24, 20 + i * 0.2]]), [[140, 80], [141, 80]]];
  const grouped = { kind: 'lines', brush: 'rig', paths }, sparse = line(80, 20, 2);
  const boxes = detailBoxes(script([grouped, sparse]), sheet);
  assert.deepEqual(boxes, [[14, 14, 30, 28.8], [134, 74, 147, 86], [74, 14, 88, 26]]);
  assert.deepEqual(boxes, detailBoxes(script([...paths.map(path => ({ ...grouped, paths: [path] })), sparse]), sheet));
});

test('stroke brush overrides include fine work in broad passages and exclude broad marks in fine passages', () => {
  const boxes = detailBoxes(script([
    { kind: 'strokes', brush: 'mop', strokes: [{ from: [10, 20], direction: 90, lengthMm: 10, brush: 'rig' }, { points: [[80, 80], [140, 80]] }] },
    { kind: 'strokes', brush: 'rig', strokes: [{ at: [130, 30], direction: 0, lengthMm: 10, brush: 'mop' }] },
  ]), sheet);
  assert.deepEqual(boxes, [[4, 14, 16, 36]]);
});

test('overlap merging is transitive and stable when a later stroke bridges two clusters', () => {
  const a = line(20, 30, 1), b = line(50, 30, 1), bridge = line(30, 30, 12);
  assert.deepEqual(detailBoxes(script([a, b, bridge]), sheet), [[14, 24, 57, 36]]);
  assert.deepEqual(detailBoxes(script([bridge, b, a]), sheet), [[14, 24, 57, 36]]);
});

test('clip boxes to the sheet and keep every candidate for affordable-region selection', () => {
  assert.deepEqual(detailBoxes(script([line(-20, -20, 1), line(0, 0, 1)]), sheet), [[0, 0, 7, 6]]);
  assert.equal(detailBoxes(script([0, 35, 70, 105].map(x => line(x, 60, 1))), sheet).length, 4);
  assert.deepEqual(detailBoxes({ passages: [] }, sheet), []);
});

test('cap oversized merged fine-mark clusters to <= 25% of sheet area centered on highest local density', () => {
  const sheetArea = sheet.widthMm * sheet.heightMm;
  const boxArea = b => (b[2] - b[0]) * (b[3] - b[1]);
  // Broad touching fur-like regions spanning >65% of the sheet, with a dense focal pocket around x 110..130, y 20..40.
  const sparse = [
    { kind: 'strokes', brush: 'rig', count: 12, handling: { lengthMm: 6 }, region: [[10, 10], [80, 10], [80, 90], [10, 90]] },
    { kind: 'strokes', brush: 'rig', count: 12, handling: { lengthMm: 6 }, region: [[75, 10], [145, 10], [145, 90], [75, 90]] },
  ];
  const focal = { kind: 'strokes', brush: 'rig', count: 180, handling: { lengthMm: 6 }, region: [[110, 20], [130, 20], [130, 40], [110, 40]] };
  const boxes = detailBoxes(script([...sparse, focal]), sheet);
  assert.equal(boxes.length, 1);
  assert.ok(boxArea(boxes[0]) <= 0.25 * sheetArea + 1e-6, `capped share ${(boxArea(boxes[0]) / sheetArea).toFixed(4)} <= 0.25`);
  // Window must cover the dense focal pocket center (120, 30), not the sparse left side.
  assert.ok(boxes[0][0] <= 120 && boxes[0][2] >= 120 && boxes[0][1] <= 30 && boxes[0][3] >= 30, `focal pocket covered by ${JSON.stringify(boxes[0])}`);
  // A single oversized fine region (>50% of sheet) is also capped <= 25%.
  const giant = { kind: 'touches', brush: 'rig', count: 100, region: [[5, 5], [155, 5], [155, 95], [5, 95]] };
  const single = detailBoxes(script([giant]), sheet);
  assert.equal(single.length, 1);
  assert.ok(boxArea(single[0]) <= 0.25 * sheetArea + 1e-6);
  // Dense individual stroke lists (>100 overlapping marks) stay capped and deterministic.
  const many = { kind: 'strokes', brush: 'rig', strokes: [
    ...Array.from({ length: 60 }, (_, i) => ({ points: [[15 + (i % 10) * 14, 15 + Math.floor(i / 10) * 14], [20 + (i % 10) * 14, 15 + Math.floor(i / 10) * 14]] })),
    ...Array.from({ length: 80 }, (_, i) => ({ points: [[22 + (i % 8), 62 + Math.floor(i / 8)], [25 + (i % 8), 62 + Math.floor(i / 8)]] })),
  ] };
  const cappedMany = detailBoxes(script([many]), sheet);
  assert.ok(cappedMany.every(b => boxArea(b) <= 0.25 * sheetArea + 1e-6));
  assert.ok(cappedMany[0][0] <= 26 && cappedMany[0][2] >= 26 && cappedMany[0][1] <= 66 && cappedMany[0][3] >= 66);
});

test('a box just below 25% sheet area cannot exceed 25% after regionBox 0.1 mm rounding', () => {
  // Sheet 160x100 => 25% = 4000 mm^2. Unpadded region [16.04..83.96] x [16.04..54.02] + PAD_MM(6)
  // gives raw box [10.04, 10.04, 89.96, 60.02] (area 3994.4 <= 4000) whose .toFixed(1) rounding
  // [10.0, 10.0, 90.0, 60.0] is 4000, and [10.04, 10.04, 89.96, 60.06] (area 3997.6 <= 4000)
  // would round outward to [10.0, 10.0, 90.0, 60.1] = 4008 > 4000 without post-rounding capping.
  const nearQuarter = { kind: 'touches', brush: 'rig', count: 50, region: [[16.04, 16.04], [83.96, 16.04], [83.96, 54.06], [16.04, 54.06]] };
  const boxes = detailBoxes(script([nearQuarter]), sheet);
  assert.equal(boxes.length, 1);
  const roundedArea = (boxes[0][2] - boxes[0][0]) * (boxes[0][3] - boxes[0][1]);
  assert.ok(roundedArea <= 0.25 * sheet.widthMm * sheet.heightMm + 1e-6, `rounded area ${roundedArea} must stay <= 4000`);
});
