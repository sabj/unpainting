// A step longer than its chunk is taken as several shorter ones (kinetic events as well as transport).
// An ordinary step: chunks of at most 2. The fast dry's tail (analyticTail, the sheet already level): chunks of at most
// DRY_TAIL_CHUNK_DT, since nothing there moves fast enough to need the short chunk and every chunk is a whole step's
// dispatches on the GPU.
export const STEP_CHUNK_DT = 2;
// (7 against 14, White Ships look 38 against rc4: mean 0.69 against 1.31 levels, 0.15% against 0.87% of pixels over 8;
// at 14 on full-size Mittens, multi-stroke first washes lose up to 22% of rim optical density, whereas 7 keeps rims <2%)
export const DRY_TAIL_CHUNK_DT = 7;
export function timeChunks(dt, chunkDt = STEP_CHUNK_DT) { return Math.max(1, Math.ceil(dt / chunkDt)); }

// A dry looks at whether its surface is level every levelEvery steps from its `level` step on (at most `levelMax`). The
// fast dry looks every 5, so the level phase, the costliest steps of a dry, ends within 5 steps of being level, not 25.
export const levelEvery = analyticTail => (analyticTail ? 5 : 25);

// ---- How a drying spends its time ----
// A wash levels within seconds, its rims form over the next minutes while film still stands, and then the paper only drains.
// Each step is as long as what is happening allows. Against steps of 0.0125 s while levelling and 0.125 s after, over 24
// kinds of wash (three cell sizes, four depths of water, two sets of options), these lie 0.15 to 1.3% of the wash's paint
// off. Steps of 0.1 s while levelling and strides of 14 s after it in pieces of 2 s lay 0.28 to 1.4% off, further in 23 of
// the 24, and were twice as many. Longer than 0.3 s while levelling, single washes come out with another outline; 14 s as
// soon as the film is gone moves the paint of a very wet wash.
export const LEVEL_DT = 0.3;
const FILM_FINE = 60, FILM_LEG = 20, DAMP_FINE = 120, DAMP_LEG = 40, TAIL_LEGS = [10, 10, 20];

// Water that runs into damp paint gains one cell a step at most, and the levelling behind it feeds it (backrun.mjs). While it
// does, the two are done in several moves inside a levelling step, each no longer than the front needs for 0.4 of a cell (it
// creeps about 1 mm a second) or 0.1 s. A wash laid against one a minute old, in cells of 0.26 mm, has 2.3, 2.9 and 1.3% of
// its paint off fine steps on three papers; without this 4.6, 6.8 and 3.4%, in 0.6.1's steps 2.9, 3.6 and 1.9%.
// Washes on dry paper, floods and charges into a wet wash never do it. A cell counts when a move gives it 0.0001 mm.
export const CREEPS = 1e-4;
const CREEP_DT = 0.1, CREEP_CELL = 0.4;
/** Steps from one look at whether it does to the next, on the GPU: close together just after paint is laid, when a front sets out. */
const CREEP_LOOKS = [1, 2, 2, 2, 2, 4, 4];
export const creepLook = k => CREEP_LOOKS[k] ?? 8;
/** Moves of the levelling and the creep in a step of `dt` on cells of `mm`: 1 unless water is running into damp paint. */
export const creepMoves = (dt, mm, creeping) => (creeping && dt > 1.2 * CREEP_DT && dt <= LEVEL_DT + 1e-9 ? Math.ceil(dt / Math.max(CREEP_DT, CREEP_CELL * mm) - 1e-9) : 1);

/** A wait of `count` steps of `dt` with the sheet wet, as [{ steps, dt }]: the first five as they are, for what was just laid. */
export function settleSteps(count, dt) {
  if (!(dt > 0 && dt < LEVEL_DT) || count <= 5) return [{ steps: count, dt }];
  const rest = (count - 5) * dt, steps = Math.ceil(rest / LEVEL_DT - 1e-9);
  return [{ steps: 5, dt }, { steps, dt: rest / steps }];
}
/** The level phase of a drying asked for in steps of `dt`: the same seconds, in steps of LEVEL_DT at most (as fastLevelPlan's). */
export function levelPlan(dt, level, levelMax) {
  if (!(dt > 0 && dt < LEVEL_DT)) return null;
  const least = level * dt, more = Math.max(0, levelMax - level) * dt, a = Math.ceil(least / LEVEL_DT - 1e-9), b = Math.ceil(more / LEVEL_DT - 1e-9);
  const segments = [];
  if (a) segments.push({ from: 0, to: a, dt: least / a });
  if (b) segments.push({ from: a, to: a + b, dt: more / b });
  return { segments, levelStep: a, levelMaxStep: a + b, postCheckEvery: 8 };
}
/**
 * The steps of a drying past its level phase, leg by leg: next(film) says whether film still stands and returns the next
 * { steps, dt, chunk }, the longest piece a step may be taken in. 1 s for a minute, 2 s while film stands and for two
 * minutes after it is gone, and then `dt`, each in one piece.
 */
export function dryLegs(dt) {
  let filmed = 0, damp = 0, tail = 0;
  const leg = (seconds, longest) => { const d = Math.min(dt, longest); return { steps: Math.max(1, Math.round(seconds / d)), dt: d, chunk: d }; };
  return film => {
    if (film) { const L = leg(FILM_LEG, filmed < FILM_FINE ? 1 : 2); filmed += FILM_LEG; return L; }
    if (damp < DAMP_FINE) { damp += DAMP_LEG; return leg(DAMP_LEG, 2); }
    return { steps: TAIL_LEGS[tail++] ?? 50, dt, chunk: dt };
  };
}

// Divide a physical wait of `count` steps at `baseDt` into a ramped implicit schedule preserving exact physical time:
// first 5 steps at baseDt (fast initial h^3 levelling), then up to 1.5 s at <=0.5 s, then the remainder at <=1.0 s.
export function rampedWaitSteps(count, baseDt) {
  if (!(baseDt > 0 && baseDt < 0.5) || !(count >= 20)) return [{ steps: count, dt: baseDt }];
  const total = count * baseDt;
  const phases = [];
  const init = Math.min(5, count);
  phases.push({ steps: init, dt: baseDt });
  let rem = total - init * baseDt;
  if (rem > 1e-12) {
    const midDur = Math.min(rem, 1.5);
    const midSteps = Math.ceil(midDur / 0.5);
    phases.push({ steps: midSteps, dt: midDur / midSteps });
    rem -= midDur;
  }
  if (rem > 1e-12) {
    const hiSteps = Math.ceil(rem / 1.0);
    phases.push({ steps: hiSteps, dt: rem / hiSteps });
  }
  return phases;
}

// Fast-mode levelling schedule shared by CPU dry() and GPU dryAdvance(). Preserves the exact physical durations
// level * baseDt and levelMax * baseDt while stepping the implicit solver at 0.1 -> 0.5 -> 1.0 s once level >= 20.
// Returns null for short/coarse schedules (keeping exact step counts for small-level callers).
export function fastLevelPlan(baseDt, level, levelMax) {
  if (!(baseDt > 0 && baseDt < 0.5) || !(level >= 20)) return null;
  const minPhases = rampedWaitSteps(level, baseDt);
  const segments = [];
  let t = 0;
  for (const p of minPhases) { segments.push({ from: t, to: t + p.steps, dt: p.dt }); t += p.steps; }
  const levelStep = t;
  const postDur = Math.max(0, (levelMax - level) * baseDt);
  const postSteps = postDur > 1e-12 ? Math.ceil(postDur / 1.0) : 0;
  if (postSteps > 0) {
    segments.push({ from: t, to: t + postSteps, dt: postDur / postSteps });
    t += postSteps;
  }
  return { segments, levelStep, levelMaxStep: t, postCheckEvery: postSteps > 2 ? 2 : 1 };
}

export function planStepAt(plan, t) {
  for (const seg of plan.segments) if (t < seg.to) return seg;
  return null;
}

// Below the connected-film floor the minimum levelling wait only integrates the slower kinetic processes. Keep its
// full physical duration, in steps capped at half a second, before entering the ordinary tail. Jumping straight to
// seven-second chunks at this boundary changed a faint native wash's rim by 9%, despite very small mean colour error.
export function thinDryWarmup(maxWater, floor, baseDt, remainingSteps, wetEps = .004) {
  if (!(floor > 0) || !(maxWater <= floor) || !(baseDt > 0 && baseDt < .5) || !(remainingSteps > 0)) return null;
  const duration = remainingSteps * baseDt, steps = Math.ceil(duration / .5);
  // Only a sub-threshold trace permits a doubled kinetic chunk after the full warmup. Merely being below
  // the connected-film floor is insufficient: at .025 mm a two-passage wash still changes its rim with that split.
  return { steps, dt: duration / steps, tailChunkDt: maxWater <= wetEps ? 2 * DRY_TAIL_CHUNK_DT : DRY_TAIL_CHUNK_DT };
}
