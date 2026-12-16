import test from 'node:test';
import assert from 'node:assert/strict';
import { planWashGesture } from './wash-gesture.mjs';
import { heldContactField } from '../config/held-contact.mjs';
import { strokeContactCells } from './wash-coverage.mjs';
import { ContactWorkspace } from '../../physics/brush.mjs';

test('planWashGesture carries a broad belly around a pinpoint interior reserve with zero reserve contact and >=97% interior coverage', () => {
  const mm = 0.5, w = 240, h = 160;
  // 80 x 50 mm rectangle (x: 20..100, y: 15..65) with a 2 x 2 mm interior reserve at (60, 40)
  const loops = [{ points: [[20, 15], [100, 15], [100, 65], [20, 65]] }];
  const barred = new Uint8Array(w * h);
  for (let y = 78; y < 82; y++) for (let x = 118; x < 122; x++) barred[y * w + x] = 1;
  const kit = [1.2, 3, 5, 7, 10, 13, 17, 25.4];
  const res = planWashGesture(loops, { w, h, mm, edges: null, barred, kitMm: kit, water: 0.76, finalWidth: w });
  assert.ok(res.brushMm >= 13, `expected broad belly >= 13 mm, got ${res.brushMm}`);
  assert.ok(res.strokes.length >= 2 && res.strokes.length <= 24, `expected lean gesture count, got ${res.strokes.length}`);

  const field = heldContactField(loops, w, h, mm, null);
  const cells = strokeContactCells(res.strokes, w, h, mm, { workspace: new ContactWorkspace() });
  let inside = 0, intended = 0, barHits = 0, heldHits = 0;
  for (let q = 0; q < w * h; q++) if (field.inside[q] && !barred[q]) intended++;
  for (const q of cells) {
    if (barred[q]) barHits++;
    else if (field.inside[q]) inside++;
    else if (field.at(q)) heldHits++;
  }
  const cov = inside / intended;
  assert.equal(barHits, 0, `expected zero reserve hits, got ${barHits}`);
  assert.equal(heldHits, 0, `expected zero held overrun, got ${heldHits}`);
  assert.ok(cov >= 0.97, `expected >= 97% coverage, got ${(100 * cov).toFixed(2)}%`);
});

test('planWashGesture respects held edges while allowing soft edges to breathe without hollowing the interior', () => {
  const mm = 0.5, w = 220, h = 160;
  const loops = [{ points: [[20, 20], [90, 20], [90, 60], [20, 60]] }];
  // Left & top edges held; right & bottom edges softened
  const heldCells = [], softCells = [];
  for (let x = 40; x <= 180; x++) { heldCells.push(40 * w + x); softCells.push(120 * w + x); }
  for (let y = 40; y <= 120; y++) { heldCells.push(y * w + 40); softCells.push(y * w + 180); }
  const edges = { boundaries: [{ kind: 'held', cells: heldCells }, { kind: 'softened', cells: softCells }] };
  const res = planWashGesture(loops, { w, h, mm, edges, barred: null, kitMm: [1.2, 3, 5, 7, 10, 13, 17], water: 0.76, finalWidth: w });
  const field = heldContactField(loops, w, h, mm, edges);
  const cells = strokeContactCells(res.strokes, w, h, mm, { workspace: new ContactWorkspace() });
  let inside = 0, intended = 0, heldHits = 0;
  for (let q = 0; q < w * h; q++) if (field.inside[q]) intended++;
  for (const q of cells) {
    if (field.inside[q]) inside++;
    else if (field.at(q)) heldHits++;
  }
  assert.equal(heldHits, 0, `expected zero held-edge overrun, got ${heldHits}`);
  assert.ok(inside / intended >= 0.96, `expected >= 96% interior coverage, got ${(100 * inside / intended).toFixed(2)}%`);
});

test('planWashGesture guarantees zero world-coordinate held hits even when outline edges fall on exact cell centers', () => {
  // Astra adversarial counterexample: x=10.65 at mm=0.3 is column 35 center (35.5 * 0.3)
  const w = 80, h = 80, mm = 0.3;
  const loops = [{ points: [[6.33, 7.56], [10.65, 7.56], [10.65, 9.96], [6.33, 9.96]] }];
  const res = planWashGesture(loops, { w, h, mm, edges: null, barred: null, kitMm: [0.6, 1.5], water: 0.76, finalWidth: w });
  const worldField = heldContactField(loops, w, h, mm, null);
  const cells = strokeContactCells(res.strokes, w, h, mm, { workspace: new ContactWorkspace() });
  const heldHits = cells.filter(q => worldField.at(q));
  assert.equal(heldHits.length, 0, `expected zero world held hits, got ${heldHits.length}: ${heldHits.slice(0, 10)}`);
  assert.ok(res.strokes.length >= 1, 'expected non-empty legal strokes');
});

test('heldContactField spatial hash preserves insertion-order tie-breaking between held and soft boundaries', () => {
  const w = 20, h = 20, mm = 1;
  const loops = [{ points: [[0, 0], [4, 0], [4, 5], [0, 5]] }];
  // Held cell at (3.5, 2.5) listed first, soft cell at (4.5, 2.5) listed second — equidistant from (4, 2.5)
  const edges = {
    boundaries: [
      { kind: 'held', cells: [2 * w + 3] },
      { kind: 'softened', cells: [2 * w + 4] },
    ],
  };
  const field = heldContactField(loops, w, h, mm, edges);
  assert.ok(field.at(2 * w + 5), 'tie must preserve insertion order (held listed first)');
});

test('planWashGesture does not pinch lanes into saw-teeth at actual sheet borders', () => {
  const w = 120, h = 100, mm = 0.5; // 60 x 50 mm sheet
  // Full-width wash touching left (x=0) and right (x=60) sheet borders
  const loops = [{ points: [[0, 10], [60, 10], [60, 40], [0, 40]] }];
  const res = planWashGesture(loops, { w, h, mm, kitMm: [1.2, 3, 7, 13], softBlend: true });
  assert.ok(res.strokes.length > 0);
  const leftPressures = res.strokes.flatMap(st => st.points.filter(([x]) => x < 3).map(p => p[2] ?? 1));
  const rightPressures = res.strokes.flatMap(st => st.points.filter(([x]) => x > 57).map(p => p[2] ?? 1));
  assert.ok(leftPressures.length > 0 && rightPressures.length > 0, 'lanes reach both sheet borders');
  assert.ok(Math.min(...leftPressures) >= 0.35, `left border must not pinch to tip, got min ${Math.min(...leftPressures)}`);
  assert.ok(Math.min(...rightPressures) >= 0.35, `right border must not pinch to tip, got min ${Math.min(...rightPressures)}`);
});


test('a reserve in the workspace margin leaves a narrow pull alone', () => {
  const w = 240, h = 160, mm = 0.5, kitMm = [1.2, 3, 5, 7, 10, 13, 17, 25.4, 38];
  for (const width of [1, 3, 5]) {
    const loops = [{points:[[28,25], [90,25], [90,25+width], [28,25+width]]}];
    const plain = planWashGesture(loops, {w,h,mm,kitMm});
    assert.equal(plain.strokes.length, 1);
    const barred = new Uint8Array(w*h);
    barred[10*w+80] = 1;
    const beside = planWashGesture(loops, {w,h,mm,kitMm,barred});
    assert.equal(beside.strokes.length, 1);
    assert.deepEqual(beside.strokes, plain.strokes);
    for (let y = 50; y < 50+width/mm; y++) barred.fill(1,y*w+116,y*w+120);
    const across = planWashGesture(loops, {w,h,mm,kitMm,barred});
    const cells = strokeContactCells(across.strokes,w,h,mm);
    assert.ok(cells.some(i=>i%w<116) && cells.some(i=>i%w>=120));
    assert.ok(cells.every(i=>!barred[i]));
  }
});
