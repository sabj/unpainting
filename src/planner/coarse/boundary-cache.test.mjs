import test from 'node:test';
import assert from 'node:assert/strict';
import { FittedBoundary } from './boundary-cache.mjs';

test('a later partial passage reuses the fitted shared edge in either direction', () => {
  const boundary = new FittedBoundary();
  const raw = [[0, 0], [1, 0], [2, 0], [3, 0]];
  const fitted = [[0, 0], [1.5, 0.3], [3, 0]];
  boundary.remember([0, 1, 2, 3], raw, fitted);
  const pieces = [boundary.edge(0, 1), boundary.edge(1, 2), boundary.edge(2, 3)];
  assert.deepEqual(pieces[1], [...boundary.edge(2, 1)].reverse());
  assert.deepEqual(pieces[0].at(-1), pieces[1][0]);
  assert.deepEqual(pieces[1].at(-1), pieces[2][0]);
  assert.ok(pieces.flat().some(p => p[0] === 1.5 && p[1] === 0.3), 'the fitted bend survives subdivision');
  for (let i = 1; i <= 2; i++) assert.ok(boundary.vertices.get(i)[1] > 0, 'subdivision stays on the fitted line, not the cell edge');
});

test('closed fitted holes retain their closing edge and disconnected chains stay separate', () => {
  const boundary = new FittedBoundary();
  const hole = [[1, 1], [3, 1], [3, 3], [1, 3], [1, 1]];
  boundary.remember([0, 1, 2, 3, 0], hole, hole);
  boundary.remember([10, 11], [[8, 8], [9, 8]], [[8, 8], [9, 8]]);
  assert.deepEqual(boundary.edge(3, 0), [[1, 3], [1, 1]]);
  assert.equal(boundary.edge(3, 10), undefined);
  assert.deepEqual(boundary.edge(11, 10), [[9, 8], [8, 8]]);
});

test('typed native cache reuses fitted bends and endpoint-only edges in both directions', () => {
  const boundary = new FittedBoundary({ width: 8, height: 8 });
  boundary.remember([0, 1, 2, 3], [[0, 0], [1, 0], [2, 0], [3, 0]], [[0, 0], [1.5, 0.3], [3, 0]]);
  assert.equal(boundary.edges.size, 1, 'only the edge containing the bend needs an extra record');
  assert.deepEqual(boundary.edge(1, 2), [...boundary.edge(2, 1)].reverse());
  assert.deepEqual(boundary.edge(0, 1).at(-1), boundary.edge(1, 2)[0]);
  assert.equal(boundary.edge(3, 11), undefined);
});
