import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_LOOK_UNITS, LEAST_LOOK_COST, LOOK_PRICE, lookSizeOf, readLookAsk, regionBox, lookCost, costLine, scriptInRegion, SHOW_ORIGINAL_COST, showCost } from './look-cost.mjs';

const rows = [...Array(3).fill({ stage: 1 }), ...Array(5).fill({ stage: 3 }), ...Array(2).fill({ stage: 4 })];
test('a look has a fixed price: 0.3 for a half-size look of the whole sheet, 1.0 full size, its share when partial or regional, never under 0.05', () => {
  assert.equal(DEFAULT_LOOK_UNITS, 3); assert.equal(LEAST_LOOK_COST, 0.05); assert.deepEqual(LOOK_PRICE, { half: 0.3, full: 1 });
  assert.deepEqual(lookCost(rows), { cost: 0.3, size: 'half', washShare: 1, regionShare: null, washes: 10, of: 10, stages: [{ stage: 1, cost: 0.09 }, { stage: 3, cost: 0.24 }, { stage: 4, cost: 0.3 }] });
  assert.deepEqual(lookCost(rows, { size: 'full' }).stages, [{ stage: 1, cost: 0.3 }, { stage: 3, cost: 0.8 }, { stage: 4, cost: 1 }]);
  assert.equal(lookCost(rows, { until: 3, size: 'full' }).cost, 0.8); assert.equal(lookCost(rows, { until: 2, size: 'full' }).cost, 0.3, 'a stage the plan has no washes in adds nothing'); assert.equal(lookCost(rows, { until: 9 }).cost, 0.3);
  assert.equal(lookCost(rows, { regionShare: 0.5, size: 'full' }).cost, 0.5); assert.equal(lookCost(rows, { regionShare: 0.5 }).cost, 0.15, 'half of 0.3 is above the 0.05 floor');
  assert.equal(lookCost(rows, { until: 1, regionShare: 0.001, size: 'full' }).cost, LEAST_LOOK_COST, 'no look is under 0.05');
  assert.equal(lookCost([], {}).cost, 0.3); assert.throws(() => lookCost(rows, { size: 'quarter' }), /half or full size/);
  assert.equal(lookSizeOf(543, 1086), 'half'); assert.equal(lookSizeOf(731, 731), 'full');
  assert.equal(costLine(rows, 2.4), ' A look of this plan costs 0.3 of your 2.4 units left; stopped after a stage, its share (--until 1: 0.09, --until 3: 0.24); a look of a region of your own script, its share of the sheet\'s area; never under 0.05. The price is fixed by size and share: how you paint costs nothing.');
});

test('what a look is asked of is read from its words; a region is a box in millimetres or a named form', () => {
  assert.deepEqual(readLookAsk([]), { until: null, region: null }); assert.deepEqual(readLookAsk(['--until', '3']), { until: 3, region: null });
  assert.deepEqual(readLookAsk(['--until', '2', '--region', '10,20,110,90']), { until: 2, region: [10, 20, 110, 90] }); assert.deepEqual(readLookAsk(['--region', 'cat', 'face']), { until: null, region: 'cat face' });
  assert.throws(() => readLookAsk(['--until', 'soon']), /--until: the number of a stage/); assert.throws(() => readLookAsk(['--fast']), /"--fast" is not understood/); assert.throws(() => readLookAsk(['--region']), /a box in millimetres/);
  const sheet = { widthMm: 200, heightMm: 100 }, forms = [{ name: 'cat face', boxMm: [50, 0, 150, 50] }];
  assert.deepEqual(regionBox([150, 80, 50, -20], { sheet }), { box: [50, 0, 150, 80], name: null, share: 0.4 }); assert.deepEqual(regionBox('cat face', { sheet, forms }), { box: [50, 0, 150, 50], name: 'cat face', share: 0.25 });
  assert.equal(regionBox(null, { sheet }), null); assert.throws(() => regionBox('dog', { sheet, forms }), /there is no form "dog" with a box \(the forms: cat face\)/); assert.throws(() => regionBox([300, 0, 400, 50], { sheet }), /off the sheet/);
});

test('a region look of a script paints the passages that touch the box, and what they are laid into', () => {
  const script = { palette: ['ochre'], passages: [{ id: 'sky', region: [[0, 0], [200, 0], [200, 40], [0, 40]] }, { id: 'face', region: [[60, 50], [100, 50], [100, 90], [60, 90]] }, { id: 'cheek', into: 'face', strokes: [{ points: [[70, 60], [80, 70]] }] }, { id: 'far', strokes: [{ points: [[180, 90], [190, 95]] }] }, { id: 'eye', into: 'ground', strokes: [{ at: [75, 65] }] }, { id: 'ground', region: [[0, 95], [50, 95], [50, 100]] }] };
  const got = scriptInRegion(script, [65, 55, 90, 80]);
  assert.deepEqual(got.script.passages.map(p => p.id), ['face', 'cheek', 'eye', 'ground'], 'in the script\'s own order; the wash a kept passage is dropped into is kept'); assert.deepEqual([got.kept, got.of], [4, 6]); assert.equal(script.passages.length, 6); assert.deepEqual(got.script.palette, ['ochre']);
});

test('region rounding stays inside fractional sheet edges and keeps narrow crops nonempty', () => {
  const sheet = { widthMm: 232.96, heightMm: 311.96 };
  assert.deepEqual(regionBox([200, 300, 250, 330], { sheet }).box, [200, 300, 232.96, 311.96]);
  assert.equal(regionBox([0, 0, sheet.widthMm, sheet.heightMm], { sheet }).share, 1);
  const forms = [{ name: 'right edge', boxMm: [220, 20, 232.96, 40] }];
  assert.deepEqual(regionBox('right edge', { sheet, forms }).box, [220, 20, 232.96, 40]);
  for (const raw of [[232.95, 0, 232.96, 1], [0, 0, 0.01, 0.01]]) {
    const { box } = regionBox(raw, { sheet });
    assert.ok(box[0] >= 0 && box[1] >= 0 && box[2] <= sheet.widthMm && box[3] <= sheet.heightMm);
    assert.ok(box[2] > box[0] && box[3] > box[1]);
  }
});

test('region passage filtering includes full crossing strokes, centered strokes and brush footprints', () => {
  const script = { brushes: { rig: { widthMm: 1.2 }, broad: { widthMm: 10 } }, passages: [
    { id: 'from', brush: 'rig', strokes: [{ from: [10, 30], direction: 0, lengthMm: 80 }] },
    { id: 'at', brush: 'rig', strokes: [{ at: [90, 30], direction: 0, lengthMm: 60 }] },
    { id: 'inherited', brush: 'rig', handling: { direction: 90, lengthMm: 60 }, strokes: [{ from: [65, 0] }] },
    { id: 'points', brush: 'rig', strokes: [{ points: [[10, 30], [90, 30]] }] },
    { id: 'footprint', brush: 'rig', strokes: [{ brush: 'broad', points: [[50, 20], [90, 20]] }] },
    { id: 'default length', brush: 'broad', strokes: [{ from: [40, 30] }] },
    { id: 'far', brush: 'rig', strokes: [{ from: [10, 70], direction: 0, lengthMm: 80 }] },
    { id: 'disjoint', paths: [[[5, 30], [10, 30]], [[90, 30], [95, 30]]] },
  ] };
  assert.deepEqual(scriptInRegion(script, [60, 24, 75, 35]).script.passages.map(p => p.id), ['from', 'at', 'inherited', 'points', 'footprint', 'default length']);
  assert.equal(scriptInRegion(script, [0, 78, 5, 80]).kept, 0);
});

test('region passage filtering includes a lines path whose brush footprint reaches the crop', () => {
  const script = { brushes: { broad: { widthMm: 10 } }, passages: [
    { id: 'line', kind: 'lines', brush: 'broad', paths: [[[10, 20], [90, 20]]] },
  ] };
  assert.deepEqual(scriptInRegion(script, [60, 22, 75, 24]).script.passages.map(p => p.id), ['line']);
  assert.equal(scriptInRegion(script, [60, 26, 75, 28]).kept, 0);
});

test('the work a painting does is recorded, never charged: brush sweeps and dryings from the plan and the painter', async () => {
  const { planWork, paintedWork, sweepsInLog, dryingsOf } = await import('./look-cost.mjs');
  const passes = [{ stage: 1, layer: 1, strokes: 40 }, { stage: 1, layer: 1, strokes: 20 }, { stage: 2, layer: 2, strokes: 30 }, { stage: 3, layer: 3, strokes: 7 }];
  assert.deepEqual(planWork(passes), { sweeps: 97, dryings: 3 }); assert.deepEqual(planWork(passes, { until: 1 }), { sweeps: 60, dryings: 1 }); assert.equal(dryingsOf([]), 0);
  assert.deepEqual(paintedWork({ sweeps: 55, passes, passesDone: 2 }), { sweeps: 55, dryings: 1 }); assert.deepEqual(paintedWork({ sweeps: 97, passes }), { sweeps: 97, dryings: 3 });
  assert.throws(() => paintedWork({ sweeps: null, passes }), /did not report how many brush sweeps/);
  assert.equal(sweepsInLog('x\n952 brush sweeps, 144 frames, 1221 s\n'), 952); assert.equal(sweepsInLog('nothing'), null);
});

test('showing the original is priced lightly from the look budget: twenty glances are one unit; any other picture is free', () => {
  assert.equal(SHOW_ORIGINAL_COST, 0.05); assert.equal(showCost(true), 0.05); assert.equal(showCost(false), 0);
  assert.equal(Math.round(1 / SHOW_ORIGINAL_COST), 20); assert.ok(SHOW_ORIGINAL_COST <= LEAST_LOOK_COST, 'a glance costs no more than the least look');
});

test('a numbered named region selects one member of a repeated label',()=>{
  const sheet={widthMm:50,heightMm:50};
  const forms=[{id:2,name:'figure',boxMm:[1,1,8,11]},{id:7,name:'figure',boxMm:[22,12,37,28]}];
  assert.deepEqual(regionBox('#7',{sheet,forms}).box,forms[1].boxMm);
  assert.deepEqual(regionBox('figure',{sheet,forms}).box,forms[0].boxMm);
});
