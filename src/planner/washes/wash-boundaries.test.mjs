import test from 'node:test';
import assert from 'node:assert/strict';
import { measureWashBoundaries } from './wash-boundaries.mjs';

test('one shared outline can hold, soften, disappear and locally overrun in native coordinates', () => {
  const pw = 10, ph = 8, w = 20, h = 16;
  const labels = Int32Array.from({ length: pw * ph }, (_, q) => q % pw < 5 ? 1 : 2);
  const study = Uint8Array.from({ length: labels.length * 3 }, (_, i) => labels[i / 3 | 0] * 80);
  const source = Uint8Array.from(study, (v, i) => {
    const q = i / 3 | 0, y = q / pw | 0, x = q % pw;
    if (y === 3) return x < 6 ? 80 : 160;
    if (y === 4) return 120;
    if (y === 5) return 80 + 8 * x;
    return v;
  });
  const graph = measureWashBoundaries({ labels, pw, ph, w, h, radius: 4, study, source });
  const left = graph.get(1);
  for (const [y, kind] of [[0, 'held'], [3, 'spill'], [4, 'lost'], [5, 'softened']]) {
    const cell = 2 * y * w + 9;
    const edge = left.boundaries.find(b => b.kind === kind && b.cells.includes(cell));
    assert.equal(edge?.neighbor, 2, kind);
    if (kind === 'spill') assert.equal(edge.overrunCells, 2);
  }
  assert.ok(left.hardCells.includes(9));
  assert.ok(left.softCells.includes(10 * w + 9));
  assert.ok(graph.get(2).boundaries.some(b => b.kind === 'held' && b.cells.includes(10)));
});

test('a coherent displacement of a whole outline is registration evidence', () => {
  const pw = 10, ph = 4;
  const labels = Int32Array.from({ length: pw * ph }, (_, q) => q % pw < 5 ? 1 : 2);
  const study = Uint8Array.from({ length: labels.length * 3 }, (_, i) => labels[i / 3 | 0] * 80);
  const source = Uint8Array.from(study, (_, i) => (i / 3 | 0) % pw < 6 ? 80 : 160);
  const graph = measureWashBoundaries({ labels, pw, ph, w: pw, h: ph, radius: 4, study, source });
  assert.deepEqual(graph.get(1).boundaries.map(b => b.kind), ['held']);
});

test('a locally stationary edge has a displacement relative to its shifted neighbours', () => {
  const pw = 10, ph = 5;
  const labels = Int32Array.from({ length: pw * ph }, (_, q) => q % pw < 5 ? 1 : 2);
  const study = Uint8Array.from({ length: labels.length * 3 }, (_, i) => 80 * labels[i / 3 | 0]);
  const source = Uint8Array.from(study, (_, i) => {
    const q = i / 3 | 0;
    return q % pw < (q < pw ? 5 : 6) ? 80 : 160;
  });
  const graph = measureWashBoundaries({ labels, pw, ph, w: pw, h: ph, radius: 4, study, source });
  assert.ok(graph.get(2).boundaries.some(b => b.kind === 'spill' && b.cells.includes(5)));
});
