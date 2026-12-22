import test from 'node:test';
import assert from 'node:assert/strict';
import { createInkedCellsCache } from './inked-cells-cache.mjs';

test('empty ink channel returns null with zero reads until a drawing phase may add ink', () => {
  let reads = 0;
  let current = new Uint8Array([0, 1, 0]);
  const cache = createInkedCellsCache({ read: () => { reads++; return current; }, rewets: true, initiallyEmpty: true });

  assert.equal(cache.get(), null);
  assert.equal(cache.get(), null);
  assert.equal(reads, 0);

  // Removing operations (lift/erase/blot) cannot add ink to an empty channel.
  cache.invalidate({ mayAddInk: false });
  assert.equal(cache.get(), null);
  assert.equal(reads, 0);

  // A drawing phase can add ink, triggering a fresh read.
  cache.invalidate({ mayAddInk: true });
  assert.equal(cache.get(), current);
  assert.equal(reads, 1);
});

test('waterproof ink reads once and reuses across washes until invalidated', () => {
  let reads = 0;
  let mask = new Uint8Array([1, 1, 0]);
  const cache = createInkedCellsCache({ read: () => { reads++; return mask; }, rewets: false, initiallyEmpty: false });

  assert.equal(cache.get(), mask);
  assert.equal(cache.get(), mask);
  assert.equal(reads, 1);

  mask = new Uint8Array([0, 1, 0]);
  cache.invalidate();
  assert.equal(cache.get(), mask);
  assert.equal(reads, 2);

  // If a lift/erase clears all ink, subsequent reads short-circuit until ink may be added.
  mask = null;
  cache.invalidate();
  assert.equal(cache.get(), null);
  assert.equal(cache.get(), null);
  assert.equal(reads, 3);
});

test('soluble ink reads on every check while ink is present', () => {
  let reads = 0;
  const masks = [new Uint8Array([1, 0]), new Uint8Array([1, 1])];
  const cache = createInkedCellsCache({ read: () => masks[reads++] ?? null, rewets: true, initiallyEmpty: false });

  assert.equal(cache.get(), masks[0]);
  assert.equal(cache.get(), masks[1]);
  assert.equal(reads, 2);
});
