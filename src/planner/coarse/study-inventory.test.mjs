import test from 'node:test';
import assert from 'node:assert/strict';
import { studyInventory } from './study-inventory.mjs';
import { boundaryGraph } from './boundary-graph.mjs';

test('native study inventory data structure indexes exact connected cells and splits at form boundaries (without prescribing per-cell strokes)', () => {
  const w = 1024, h = 1024, rgb = new Uint8Array(w * h * 3);
  for (let q = 0; q < w * h; q++) rgb.set([(q % w + Math.floor(q / w)) % 2 + 190, 180, 170], q * 3);
  const inventory = studyInventory(rgb, w, h);
  assert.equal(inventory.count, w * h);
  assert.equal(inventory.cells.length, w * h);
  assert.equal(inventory.offsets.length, w * h + 1);
  let seen = 0;
  for (const feature of inventory.features(3)) {
    assert.equal(feature.cells.length, 1);
    assert.equal(feature.id, `3:${seen}`);
    assert.equal(feature.colour[0], rgb[seen * 3]);
    seen++;
  }
  assert.equal(seen, w * h);
  const forms = studyInventory(new Uint8Array(12).fill(180), 2, 2, Uint8Array.of(1, 2, 1, 2));
  assert.deepEqual([...forms.features()].map(f => [...f.cells]), [[0, 2], [1, 3]]);
});

test('typed boundary adjacency preserves all sides and oriented region ownership at native junctions', () => {
  const w = 128, h = 96, labels = Uint32Array.from({ length: w * h }, (_, q) => q + 1);
  const g = boundaryGraph(labels, w, h);
  assert.equal(g.count, w * (h + 1) + (w + 1) * h);
  const counts = new Uint8Array(g.count);
  for (let vertex = 0; vertex < g.degree.length; vertex++) {
    assert.ok(g.degree[vertex] <= 4);
    for (let i = 0; i < g.degree[vertex]; i++) {
      const edge = g.adjacency[vertex * 4 + i];
      assert.ok(g.u[edge] === vertex || g.v[edge] === vertex);
      counts[edge]++;
    }
  }
  assert.ok(counts.every(c => c === 2));
  assert.deepEqual([g.left[0], g.right[0]], [-1, 1]);
  assert.deepEqual([g.left[w], g.right[w]], [1, w + 1]);
});
