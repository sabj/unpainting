// Water running into damp paint: the levelling and the creep go in several moves a step while it does (time-chunks.mjs creepMoves).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSheet, deposit, step, leaveWet, dry, fix, thickness, DEFAULTS } from './sheet.mjs';
import { filmMixStill, filmMixWake } from './film-mix.mjs';
import { makePaper } from './paper.mjs';
import { creepMoves, LEVEL_DT } from './time-chunks.mjs';

const P = [{ K: [0.4625, 0.2934, 0.0496], S: [0.02, 0.02, 0.02], rho: 0.047, omega: 0.5, gamma: 0.85, floc: 0.3 }, { K: [0.4861, 0.2344, 0.1063], S: [0.02, 0.02, 0.02], rho: 0.032, omega: 20, gamma: 0 }];
const w = 64, h = 48, O = { ...DEFAULTS, dt: 0.1, fixedBed: 1, edgeEvap: 0.0012, mmPerCell: 0.25 }, paper = makePaper(w, h, { seed: 9, mmPerCell: 0.25 });
const rect = (s, x0, x1, water, k) => { for (let y = 8; y < 40; y++) for (let x = x0; x < x1; x++) deposit(s, y * w + x, water, P.map((_, j) => j === k ? water : 0)); };
/** A wash laid against one left to itself for `age` seconds; without one, a plain wash. */
const laid = age => { const s = createSheet(paper, P); if (age) { rect(s, 8, 34, 0.15, 0); for (let q = 0; q < age; q++) step(s, { ...O, dt: 1 }); } rect(s, 34, 56, 0.2, 1); return s; };
const paint = s => { const t = thickness(s), out = new Float64Array(s.n); for (const p of t) if (p) p.forEach((v, i) => { out[i] += v; }); return out; };
const apart = (a, b) => { let d = 0, t = 0; a.forEach((v, i) => { d += Math.abs(v - b[i]); t += b[i]; }); return d / t; };

test('only a levelling step has several moves, more on finer cells, and only while water runs into damp paint', () => {
  assert.deepEqual([0.15, 0.26, 0.52, 1].map(mm => creepMoves(LEVEL_DT, mm, true)), [3, 3, 2, 1]); assert.equal(creepMoves(LEVEL_DT, 0.26, false), 1);
  assert.equal(creepMoves(0.1, 0.26, true), 1); assert.equal(creepMoves(1, 0.26, true), 1);
});

test('a wash against damp paint creeps from its first step; a plain wash never does', () => {
  const beside = laid(60), plain = laid(0); step(beside, O); step(plain, O);
  assert.ok(beside.creeping > 20, `${beside.creeping} cells`); assert.equal(plain.creeping, 0);
  for (let q = 0; q < 40; q++) step(plain, O); assert.equal(plain.creeping, 0);
});

test('a wash against damp paint dries as near fine steps as it did in steps of 0.1 s', () => {
  const now = laid(60); leaveWet(now, 60, O); dry(now, 30000, O, { levelMax: 140, dt: 14 });
  const fine = laid(60); for (let q = 0; q < 240; q++) step(fine, { ...O, dt: 0.025 });
  filmMixStill(fine); for (let q = 0; q < 560; q++) step(fine, { ...O, dt: 0.025 });
  for (let q = 0; q < 20000 && step(fine, { ...O, dt: 0.25 }); q++); filmMixWake(fine); fix(fine);
  // 4.6% with the levelling steps whole, 2.6% in steps of 0.1 s
  const off = apart(paint(now), paint(fine)); assert.ok(off < 0.026, `${(100 * off).toFixed(2)}% of the paint off`);
});

test('a drying counts its limit in steps of the length it was asked for', () => {
  // 2.2 mm of water: 1,201 steps of 6 s dried it, and the shorter steps while film stands are no reason to stop
  const s = createSheet(makePaper(24, 24, { seed: 3, mmPerCell: 0.5 }), P.slice(0, 1)); for (let y = 6; y < 18; y++) for (let x = 6; x < 18; x++) deposit(s, y * 24 + x, 2.2, [0.5]);
  const water = () => s.W.reduce((a, v) => a + v, 0); assert.ok(water() > 300);
  const o = { ...DEFAULTS, dt: 0.1, mmPerCell: 0.5 }; dry(s, 3000, o, { levelMax: 90, dt: 6 }); assert.equal(water(), 0); assert.equal(s.dryLimits ?? 0, 0);
});
