// Gate for skipping surface-water kernels during a resident unwatched dry once
// surface water (W) has reached exact +0.0 across all active tiles while M still
// holds cells waiting for saturated pores (S >= capSigma * capacity) to dry.

/**
 * Whether a resident unwatched dry has exact +0.0 surface water across active
 * tiles (CTR[7] === 0) under options where every surface-water pass is a no-op.
 *
 * `counters[7]` is the uint32 bit pattern of max W from wetscan: 0 guarantees
 * exact +0.0 (positive values, -0.0 and NaN all have nonzero uint32 words).
 * Requiring finite `hold` and positive `holdDepth` (DEFAULTS: 2, 0.01) ensures
 * p3a_dep already stranded all suspended G on non-resist cells when W hit 0.
 */
export function canSkipSurfacePasses(counters, options, until = Infinity) {
  if (until !== Infinity || !counters || counters[7] !== 0 || !options) return false;
  if ((options.film ?? 0) < 0 || (options.levelFloor ?? 0) < 0 || (options.wetEps ?? 0) < 0) return false;
  return Number.isFinite(options.hold ?? Infinity) && (options.holdDepth ?? 0.01) > 0;
}

/**
 * Pore-only dispatch mode for a resident dry step:
 * - 'dampOnly': M is empty everywhere (pores + p5a + finish)
 * - 'surfaceDry': W is +0.0 everywhere, M still has cells (pores + p5ab/p5a+p5b + finish)
 * - 'none': full surface and pore step
 */
export function dryPoreMode(resident, dryState) {
  if (!resident || !dryState) return 'none';
  if (dryState.dampOnly) return 'dampOnly';
  if (dryState.surfaceDry) return 'surfaceDry';
  return 'none';
}
