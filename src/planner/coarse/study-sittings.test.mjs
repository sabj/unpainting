import test from 'node:test';
import assert from 'node:assert/strict';
import { studyMarkEdge, dampNeighbourOrder, scheduleStudySittings, sittingBoundary } from './study-sittings.mjs';

const edge = (L, cells, contactCells = 2, A = null) => studyMarkEdge({ cells, L, A, w: 21, h: 9, contactCells, step: 7 });
const field = f => Float32Array.from({ length: 21 * 9 }, (_, q) => f(q % 21, Math.floor(q / 21)));
const cells = Array.from({ length: 9 }, (_, y) => y * 21 + 10);
test('a gradual dark turn belongs to the damp wash even when its value is dark', () => {
  assert.equal(edge(field(x => 20 + 2 * x), cells).edge, 'soft');
});
test('a resolved jump in s4 supports a crisp deliberate accent', () => {
  assert.equal(edge(field(x => x === 10 ? 20 : 80), cells).edge, 'hard');
});
test('a pale but crisp hue mark is deliberate too', () => {
  assert.equal(edge(field(() => 80), cells, 2, field(x => x === 10 ? 20 : 0)).edge, 'hard');
});
test('softness uses the contact neighbourhood and never a mark area or value cutoff', () => {
  for (const L of [field(x => 10 + x), field(x => 60 + x)]) {
    assert.equal(edge(L, [4 * 21 + 10]).edge, 'soft');
    assert.equal(edge(L, cells).edge, 'soft');
  }
});
test('s4 lost-edge neighbours stay consecutive despite a value-sort interloper', () => {
  const units = [{ uid: 1, softNeighbors: new Set([3]) }, { uid: 2 }, { uid: 3, softNeighbors: new Set([1]) }];
  assert.deepEqual(dampNeighbourOrder(units).map(u => u.uid), [1, 3, 2]);
});
const shape = (id, stage, extra = {}) => ({ _valuePlan: { id, stage, ...extra } });
test('a soft accent goes immediately into its parent; a deliberate mark stays in detail', () => {
  const a = shape('ground', 1), b = shape('other', 1), soft = shape('turn', 4, { dampParent: 'ground' }), crisp = shape('window', 4);
  const layers = scheduleStudySittings([{ shapes: [a, b], value: 1 }, { shapes: [soft, crisp], value: 5 }]);
  assert.deepEqual(layers[0].shapes, [a, soft, b]);
  assert.deepEqual(layers[1].shapes, [crisp]);
  assert.equal(soft._valuePlan.sitting, 'opening');
  assert.equal(crisp._valuePlan.sitting, 'detail');
});
test('the schedule dries at a stage boundary, never just for another pan or passage', () => {
  const ls = scheduleStudySittings([{ shapes: [shape('a', 1)], pigment: 0 }, { shapes: [shape('b', 1)], pigment: 2 }, { shapes: [shape('shadow', 3)] }]);
  assert.equal(sittingBoundary(ls[0], ls[1]), false);
  assert.equal(sittingBoundary(ls[1], ls[2]), true);
  assert.equal(sittingBoundary(ls[2], null), true);
});
test('an unresolvable damp dependency fails explicitly', () => {
  assert.throws(() => scheduleStudySittings([{ shapes: [shape('bad', 4, { dampParent: 'missing' })] }]), /no owning wash/);
});
test('timing joins damp neighbours after colour reading without changing their mixtures', () => {
  const a = shape('a', 1, { unit: 1, softNeighbors: [3], move: 'wet on dry', edges: {} });
  const b = shape('b', 1, { unit: 2, softNeighbors: [], move: 'wet on dry', edges: {} });
  const c = shape('c', 1, { unit: 3, softNeighbors: [1], move: 'wet on dry', edges: {} });
  for (const [i, sh] of [a, b, c].entries()) Object.assign(sh, { mix: [i + 1], amount: i + 1, area: 10 });
  const ls = scheduleStudySittings([a, b, c].map(sh => ({ value: 1, shapes: [sh] })));
  assert.deepEqual(ls.flatMap(l => l.shapes.map(sh => sh._valuePlan.id)), ['a', 'c', 'b']);
  assert.equal(c._valuePlan.move, 'beside damp');
  assert.deepEqual([a.mix, b.mix, c.mix], [[1], [2], [3]], 's4 timing cannot change a colour mixture');
});
test('a soft opening shape below the native wash body is charged into its neighbour', () => {
  const a = shape('wash', 1, { unit: 1, softNeighbors: [2, 3], move: 'wet on dry' });
  const b = shape('small', 1, { unit: 2, softNeighbors: [1], move: 'wet on dry', resolution: { estimatedSupportWidthCells: 2, minimumWashBodyCells: 4 } });
  const shade = shape('small-shade', 2, { kind: 'charge', move: 'wet on wet' });
  const c = shape('wash-next', 1, { unit: 3, softNeighbors: [1], move: 'wet on dry', resolution: { estimatedSupportWidthCells: 12, minimumWashBodyCells: 4 } });
  const ls = scheduleStudySittings([{ shapes: [a, b, shade, c] }]);
  assert.equal(b._valuePlan.dampParent, 'wash');
  assert.equal(b._valuePlan.move, 'wet on wet');
  assert.equal(b._valuePlan.markEdge.edge, 'soft');
  assert.equal(c._valuePlan.move, 'beside damp');
  assert.equal(shade._valuePlan.dampParent, 'small');
  assert.deepEqual(ls.flatMap(l => l.shapes), [a, b, shade, c]);
});
test('a charge retains its own soft detail when it moves into the owning wash', () => {
  const a = shape('wash', 1), b = shape('charge', 1, { dampParent: 'wash' }), c = shape('detail', 4, { dampParent: 'charge' });
  const ls = scheduleStudySittings([{ shapes: [a, b] }, { shapes: [c] }]);
  assert.deepEqual(ls.flatMap(l => l.shapes), [a, b, c]);
  assert.equal(c._valuePlan.sitting, 'opening');
});
test('cyclic damp ownership cannot silently drop passages', () => {
  assert.throws(() => scheduleStudySittings([{ shapes: [shape('a', 1, { dampParent: 'b' }), shape('b', 1, { dampParent: 'a' })] }]), /cyclic damp/);
});
test('a native wash opens the soft component before its charge for every input order', () => {
  for (const order of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
    const make = (id, unit, softNeighbors, width) => shape(id, 1, { unit, softNeighbors, move: 'wet on dry', resolution: { estimatedSupportWidthCells: width, minimumWashBodyCells: 4 } });
    const all = [make('charge', 1, [2], 2), make('wash', 2, [1], 12), make('crisp', 3, [], 2)];
    const ls = scheduleStudySittings(order.map(i => ({ shapes: [all[i]], value: 1 })));
    const ids = ls.flatMap(l => l.shapes.map(sh => sh._valuePlan.id));
    assert.ok(ids.indexOf('wash') < ids.indexOf('charge'));
    assert.equal(all[0]._valuePlan.dampParent, 'wash');
    assert.equal(all[0]._valuePlan.move, 'wet on wet');
    assert.equal(all[2]._valuePlan.move, 'wet on dry', 'a crisp little mark stays deliberate');
  }
});
test('a wholly narrow soft component has an explicit clean-water start', () => {
  const make = (id, unit, softNeighbors) => shape(id, 1, { unit, softNeighbors, move: 'wet on dry', resolution: { estimatedSupportWidthCells: 2, minimumWashBodyCells: 4 } });
  const a = make('a', 1, [2]), b = make('b', 2, [1]), paper = make('paper-edge', 3, [99]);
  scheduleStudySittings([{ shapes: [a, b, paper] }]);
  for (const sh of [a, b, paper]) { assert.equal(sh._valuePlan.move, 'wet on wet'); assert.equal(sh._valuePlan.markEdge.edge, 'soft'); }
  assert.match(a._valuePlan.paperBefore, /clean water/);
  assert.equal(b._valuePlan.dampParent, 'a');
  assert.match(paper._valuePlan.paperBefore, /clean water/);
});

test('retention: reserve-contact dry decisions survive scheduling for narrow and broad soft neighbours', () => {
  for(const width of [2,12]) {
    const a=shape('wash',1,{unit:1,softNeighbors:[2],move:'wet on dry'});
    const b=shape('reserve-edge',1,{unit:2,softNeighbors:[1],move:'wet on dry',
      resolution:{estimatedSupportWidthCells:width,minimumWashBodyCells:4},
      moistureDecision:{move:'wet on dry',source:'reserve contact geometry',locked:true}});
    for(const sh of [a,b]) Object.assign(sh,{area:1,amount:1,mix:[1]});
    scheduleStudySittings([{shapes:[a,b]}]);
    assert.equal(b._valuePlan.move,'wet on dry');
    assert.equal(b._valuePlan.dampParent,undefined);
  }
});
