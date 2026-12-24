import test from 'node:test';
import assert from 'node:assert/strict';
import { timeChunks, STEP_CHUNK_DT, DRY_TAIL_CHUNK_DT, thinDryWarmup, rampedWaitSteps, fastLevelPlan, planStepAt, settleSteps, levelPlan, dryLegs, LEVEL_DT } from './time-chunks.mjs';
import { createSheet, deposit, step, dry, leaveWet, thickness, tapeSheet, DEFAULTS } from './sheet.mjs';
import { filmMixStill } from './film-mix.mjs';
import { makePaper } from './paper.mjs';

test('an ordinary step is cut into chunks of at most 2, the fast dry tail into longer ones', () => {
  assert.equal(STEP_CHUNK_DT, 2);
  assert.equal(timeChunks(0.1), 1); assert.equal(timeChunks(2), 1); assert.equal(timeChunks(28), 14);
  assert.ok(DRY_TAIL_CHUNK_DT > STEP_CHUNK_DT);
  assert.equal(timeChunks(28, DRY_TAIL_CHUNK_DT), Math.ceil(28 / DRY_TAIL_CHUNK_DT));
  assert.ok(timeChunks(140, DRY_TAIL_CHUNK_DT) < timeChunks(140));
});

test('rampedWaitSteps and fastLevelPlan preserve exact physical durations with fewer steps', () => {
  const wait = rampedWaitSteps(60, 0.1);
  assert.deepEqual(wait, [{ steps: 5, dt: 0.1 }, { steps: 3, dt: 0.5 }, { steps: 4, dt: 1 }]);
  assert.ok(Math.abs(wait.reduce((s, p) => s + p.steps * p.dt, 0) - 6) < 1e-12);
  assert.deepEqual(rampedWaitSteps(10, 0.1), [{ steps: 10, dt: 0.1 }]);
  const plan = fastLevelPlan(0.1, 60, 140);
  assert.equal(plan.levelStep, 12);
  assert.equal(plan.levelMaxStep, 20);
  assert.equal(plan.postCheckEvery, 2);
  assert.equal(planStepAt(plan, 0).dt, 0.1);
  assert.equal(planStepAt(plan, 5).dt, 0.5);
  assert.equal(planStepAt(plan, 8).dt, 1);
  assert.equal(planStepAt(plan, 12).dt, 1);
  assert.equal(fastLevelPlan(0.1, 10, 90), null);
  assert.equal(fastLevelPlan(1, 60, 140), null);
});

test('a measured thin film keeps the minimum wait duration with a half-second step bound', () => {
  for (const dt of [.01, .1, .123, .49]) for (const remaining of [1, 13, 55]) {
    const p = thinDryWarmup(.025, .05, dt, remaining);
    assert.ok(p.steps >= 1 && p.dt <= .5);
    assert.ok(Math.abs(p.steps * p.dt - dt * remaining) < 1e-12);
  }
  for (const args of [[.051,.05,.1,55],[.025,0,.1,55],[.025,.05,.5,55],[.025,.05,.1,0]]) assert.equal(thinDryWarmup(...args),null);
});

test('only a sub-threshold trace doubles the kinetic tail split after its complete warmup', () => {
  for (const depth of [.001, .003, .004]) {
    const p = thinDryWarmup(depth, .05, .1, 55);
    assert.equal(p.tailChunkDt, 2 * DRY_TAIL_CHUNK_DT);
    assert.equal(timeChunks(2 * DRY_TAIL_CHUNK_DT, p.tailChunkDt), 1);
    assert.equal(p.steps * p.dt, 5.5);
  }
  for (const depth of [.004001, .025, .04, .05]) assert.equal(thinDryWarmup(depth, .05, .1, 55).tailChunkDt, DRY_TAIL_CHUNK_DT);
  assert.equal(thinDryWarmup(.003, .05, .1, 55, .002).tailChunkDt, DRY_TAIL_CHUNK_DT);
});

test('a wash left to settle or level is given the same seconds in steps of 0.3 s at most', () => {
  const seconds = parts => parts.reduce((t, p) => t + (p.steps ?? p.to - p.from) * p.dt, 0), near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} against ${b}`);
  const settle = settleSteps(60, 0.1);
  assert.deepEqual(settle[0], { steps: 5, dt: 0.1 }); near(seconds(settle), 6);
  assert.deepEqual(settleSteps(4, 0.1), [{ steps: 4, dt: 0.1 }]); assert.deepEqual(settleSteps(60, 1), [{ steps: 60, dt: 1 }]);
  for (const [level, most] of [[60, 140], [60, 90], [60, 200], [60, 20], [0, 5]]) {
    const plan = levelPlan(0.1, level, most);
    near(seconds(plan.segments.filter(p => p.to <= plan.levelStep)), level * 0.1); near(seconds(plan.segments), Math.max(level, most) * 0.1);
    for (const p of [...plan.segments, ...settle]) assert.ok(p.dt <= LEVEL_DT + 1e-12);
  }
  assert.equal(levelPlan(0.3, 60, 140), null); assert.equal(levelPlan(1, 60, 140), null);
});

test('past the level phase a drying takes 1 s steps for a minute, 2 s till two minutes after the film is gone, then its own', () => {
  const take = (legs, film, n) => Array.from({ length: n }, () => legs(film)).map(L => [L.steps, L.dt, L.chunk]);
  const wet = dryLegs(14);
  assert.deepEqual(take(wet, true, 5), [[20, 1, 1], [20, 1, 1], [20, 1, 1], [10, 2, 2], [10, 2, 2]]);
  assert.deepEqual(take(wet, false, 8), [[20, 2, 2], [20, 2, 2], [20, 2, 2], [10, 14, 14], [10, 14, 14], [20, 14, 14], [50, 14, 14], [50, 14, 14]]);
  assert.deepEqual(take(dryLegs(0.5), true, 1), [[40, 0.5, 0.5]], 'never longer than what was asked for');
});

test('a flow of a settling wash is on the tape once for each step it was asked for', () => {
  const sheet = createSheet(makePaper(24, 18, { seed: 3 }), [{ K: [1, 1, 1], S: [.02, .02, .02], rho: .05, omega: 1, gamma: .3 }]), tape = [];
  for (let i = 100; i < 200; i++) deposit(sheet, i, .3, [.1]);
  sheet._tape = true; tapeSheet(tape); try { leaveWet(sheet, 60, DEFAULTS); } finally { tapeSheet(null); }
  assert.equal(tape.filter(m => m.k === 'f').length, 60);
});

test('a wash dried in the new steps lies nearer the fine answer than in steps of 0.1 s and strides of 14 s', () => {
  const O = { ...DEFAULTS, dt: 0.1, fixedBed: 1, slideCap: 1, edgeEvap: 0.0012, gran: 0.25 }, w = 84, h = 60, blue = { K: [.9, .5, .1], S: [.02, .02, .03], rho: .06, omega: 1, gamma: .4 };
  const wash = () => { const s = createSheet(makePaper(w, h, { seed: 5, mmPerCell: .4 }), [blue]); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (Math.abs(x - 40) < 26 && Math.abs(y - 30) < 14 + 4 * Math.sin(x / 7)) deposit(s, y * w + x, .22, [.12]); return s; };
  // 6 s to settle, 14 s to level, and dry (the film stilled for the last two, as dry() stills it), in steps of these lengths
  const by = (short, long, chunk) => {
    const s = wash(); for (let q = 0; q < Math.round(6 / short); q++) step(s, { ...O, dt: short });
    filmMixStill(s); for (let q = 0; q < Math.round(14 / short); q++) step(s, { ...O, dt: short });
    for (let q = 0; q < 6000 && step(s, { ...O, dt: long }, null, chunk); q++); return s;
  };
  const paint = s => thickness(s)[0], fine = paint(by(.025, .25)), off = s => { const p = paint(s); let sum = 0; for (let i = 0; i < p.length; i++) sum += Math.abs(p[i] - fine[i]); return sum / p.reduce((a, b) => a + b, 0); };
  const now = wash(); leaveWet(now, 60, O); dry(now, 30000, O, { levelMax: 140, dt: 14 });
  const was = off(by(.1, 14, 2)), is = off(now);
  assert.ok(is < 0.8 * was, `${is} against ${was}`); assert.ok(is < 0.005, String(is));
});
