import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_PRIOR_WHOLE_SECONDS,
  STARVATION_LIMIT_MS,
  WHOLE_LOOK_CELL_SHARE,
  createDurationHistory,
  estimateLookSeconds,
  lookCellShare,
  pickNextTicket,
} from './gpu-policy.mjs';

const T = (name, askedMs, opts = {}) => ({
  name,
  most: 4,
  askedMs,
  kind: 'preview',
  estSeconds: DEFAULT_PRIOR_WHOLE_SECONDS,
  ...opts,
});

test('lookCellShare computes ex-ante cell fraction for whole, region, and stage-stopped looks', () => {
  assert.equal(lookCellShare({ cells: 540, fullCells: 1080 }), WHOLE_LOOK_CELL_SHARE);
  assert.equal(lookCellShare({ cells: 1080, fullCells: 1080, regionShare: 0.08 }), 0.08);
  assert.equal(lookCellShare({ cells: 540, fullCells: 1080, until: 2, stages: 5 }), 0.1);
  assert.equal(lookCellShare({ cells: 1080, fullCells: 1080, regionShare: 0.0001 }), 0.01);
});

test('duration history predicts causally from session history, global history, or default prior', () => {
  const h = createDurationHistory();
  assert.equal(h.estimate('s1', { cellShare: WHOLE_LOOK_CELL_SHARE }), 300);
  assert.equal(h.estimate('s1', { cellShare: 0.05 }), 60);

  // Record a fast session s1 (160s whole) and a slow session s2 (400s whole)
  h.record('s1', { kind: 'whole', cellShare: WHOLE_LOOK_CELL_SHARE, seconds: 160 });
  h.record('s2', { kind: 'whole', cellShare: WHOLE_LOOK_CELL_SHARE, seconds: 400 });
  assert.equal(h.estimate('s1', { cellShare: WHOLE_LOOK_CELL_SHARE }), 160);
  assert.equal(h.estimate('s2', { cellShare: WHOLE_LOOK_CELL_SHARE }), 400);
  // New session s3 falls back to global normalized mean (280s)
  assert.equal(h.estimate('s3', { cellShare: WHOLE_LOOK_CELL_SHARE }), 280);
  assert.equal(estimateLookSeconds({ cellShare: 0.125 }, { whole: [200] }, null), 100);
});

test('finals and legacy tickets without kind are never blocked by non-expired previews', () => {
  const now = 200_000;
  const tickets = [
    T('01-tiny', 100_000, { kind: 'preview', estSeconds: 30 }),
    T('02-final-late', 190_000, { kind: 'final' }),
    T('03-final-early', 150_000, { kind: 'final' }),
  ];
  assert.equal(pickNextTicket(tickets, now).name, '03-final-early');

  // Legacy ticket omitting kind is treated as a final so it is never blocked behind previews
  const withLegacy = [
    T('01-tiny', 100_000, { kind: 'preview', estSeconds: 30 }),
    { name: '02-legacy', most: 4, askedMs: 180_000 },
  ];
  assert.equal(pickNextTicket(withLegacy, now).name, '02-legacy');
});

test('short-preview-first prefers shorter previews and ages waiting previews linearly', () => {
  const tickets = [
    T('01-long', 0, { estSeconds: 400 }),
    T('02-short', 10_000, { estSeconds: 180 }),
  ];
  // At t=100s: long score = 400 - 0.5*100 = 350; short score = 180 - 0.5*90 = 135 -> short wins
  assert.equal(pickNextTicket(tickets, 100_000).name, '02-short');

  // At t=500s, if a brand-new short preview arrives at t=490s (score=175), old long preview (400 - 0.5*500 = 150) wins via aging
  const aged = [
    T('01-long', 0, { estSeconds: 400 }),
    T('02-fresh-short', 490_000, { estSeconds: 180 }),
  ];
  assert.equal(pickNextTicket(aged, 500_000).name, '01-long');
});

test('starvation bound guarantees an expired preview runs ahead of fresh tiny previews and fresh finals', () => {
  const now = STARVATION_LIMIT_MS + 10_000;
  const tickets = [
    T('01-starved', 0, { kind: 'preview', estSeconds: 1000 }),
    T('02-tiny', now - 1000, { kind: 'preview', estSeconds: 10 }),
    T('03-fresh-final', now - 1000, { kind: 'final' }),
  ];
  assert.equal(pickNextTicket(tickets, now).name, '01-starved');

  // Among multiple expired tickets, oldest askedMs wins regardless of kind or estimate
  const twoExpired = [
    T('02-exp-newer', 5_000, { kind: 'final' }),
    T('01-exp-older', 1_000, { kind: 'preview', estSeconds: 900 }),
  ];
  assert.equal(pickNextTicket(twoExpired, now).name, '01-exp-older');
  assert.equal(pickNextTicket([], now), null);
});
