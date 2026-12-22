// Epoch-stamped dry and fixation certificates for GpuSheet and Engine.
// Consecutive dry() and fix() calls on an already-dry sheet skip empty-tile
// solver loops, edge-feed scans and fixation readbacks; any write or epoch
// bump invalidates the certificate immediately.

function stateOf(gpu) {
  return (gpu._dryState ??= {
    dryEpoch: -1,
    dryZero: false,
    wokenEpoch: -1,
    fixedEpoch: -1,
    clean: false,
  });
}

/** True when `gpu` is known to hold zero wet tiles (M == 0, S <= 0.02 * cap, empty queue) at its current epoch. */
export function isDryAtEpoch(gpu) {
  if (!gpu?.knownDry) return false;
  const st = gpu._dryState;
  return !st || st.dryEpoch === gpu.epoch;
}

/** True when a dry() call with `analyticTail` can skip solver stepping with zero state change. */
export function canSkipDry(gpu, { analyticTail = false } = {}) {
  if (!isDryAtEpoch(gpu)) return false;
  if (!analyticTail) return true;
  return Boolean(gpu._dryState?.dryZero);
}

/** True when fmix_wake already ran after `gpu` became dry at its current epoch. */
export function canSkipWake(gpu) {
  return isDryAtEpoch(gpu) && gpu._dryState?.wokenEpoch === gpu.epoch;
}

/** True when Engine.layFixed can skip gpu.fix() because fixation already completed at this dry epoch. */
export function canSkipFix(gpu, { dryZero = false } = {}) {
  if (!isDryAtEpoch(gpu)) return false;
  const st = gpu._dryState;
  if (!st || st.fixedEpoch !== gpu.epoch) return false;
  return !dryZero || st.dryZero;
}

/** Record that `gpu` reached zero wet tiles at its current epoch. */
export function markDryDone(gpu, { dryZero = false, woken = false } = {}) {
  const st = stateOf(gpu);
  const same = st.dryEpoch === gpu.epoch;
  const upgradedZero = Boolean(dryZero) && !(same && st.dryZero);
  st.dryEpoch = gpu.epoch;
  st.dryZero = Boolean(dryZero || (same && st.dryZero));
  if (woken) st.wokenEpoch = gpu.epoch;
  else if (!same) st.wokenEpoch = -1;
  if (!same || upgradedZero) { st.fixedEpoch = -1; st.clean = false; }
  gpu.knownDry = true;
}

/** Record that `gpu.fix()` completed at the current dry epoch (D, P and EVER are empty). */
export function markDryFixed(gpu, { clean = false } = {}) {
  if (!isDryAtEpoch(gpu)) return;
  const st = stateOf(gpu);
  st.fixedEpoch = gpu.epoch;
  st.clean = Boolean(clean);
}

/** Clear dry and fixation certificates after any sheet write, edit, upload or restore. */
export function invalidateDryState(gpu) {
  gpu.knownDry = false;
  const st = gpu._dryState;
  if (!st) return;
  st.dryEpoch = -1;
  st.dryZero = false;
  st.wokenEpoch = -1;
  st.fixedEpoch = -1;
  st.clean = false;
}

/** Clear only the fixation certificate when pigment planes change without wetting the sheet. */
export function invalidateFixedState(gpu) {
  const st = gpu._dryState;
  if (!st) return;
  st.fixedEpoch = -1;
  st.clean = false;
}
