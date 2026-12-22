// Pure scheduling policy for the shared machine GPU gate: no per-command preview cap, finals are never blocked
// behind previews, previews run short-first using ex-ante cell share plus causal completed-preview durations,
// and a hard wait ceiling prevents starvation of any waiting job. Pure: no I/O or clocks.
import { LOOK_SHARE } from './look.mjs';

/** Cell share of a half-width whole-sheet look relative to the full-size final sheet (0.5^2 = 0.25). */
export const WHOLE_LOOK_CELL_SHARE = LOOK_SHARE * LOOK_SHARE;
/** Default ex-ante duration prior (seconds) for a whole-sheet preview before any preview has finished. */
export const DEFAULT_PRIOR_WHOLE_SECONDS = 300;
/** Hard wait bound (ms): any ticket waiting at least this long jumps to the front in oldest-first order. */
export const STARVATION_LIMIT_MS = 600 * 1000;
/** Linear aging credit (seconds of estimate reduction per second waited) for short-preview-first scoring. */
export const AGING_WEIGHT = 0.5;

const MIN_CELL_SHARE = 0.01;

/**
 * Ex-ante fraction of full-sheet cells painted by a look, using only inputs known before painting starts:
 * region area share for a native region look, else (cells / fullCells)^2, scaled by stage share when stopped early.
 */
export function lookCellShare({ cells, fullCells, regionShare = null, until = null, stages = null } = {}) {
  let base = WHOLE_LOOK_CELL_SHARE;
  if (Number.isFinite(regionShare) && regionShare > 0) {
    base = Math.min(1, regionShare);
  } else if (Number.isFinite(cells) && Number.isFinite(fullCells) && fullCells > 0) {
    const ratio = Math.min(1, Math.max(0, cells / fullCells));
    base = ratio * ratio;
  }
  const stageScale =
    Number.isFinite(until) && Number.isFinite(stages) && until > 0 && stages > 0
      ? Math.min(1, until / stages)
      : 1;
  return Math.max(MIN_CELL_SHARE, Math.min(1, base * stageScale));
}

const mean = xs => xs.reduce((a, b) => a + b, 0) / xs.length;

/**
 * Causal ex-ante preview duration estimate in seconds. Uses completed previews from the same session first,
 * then completed previews from any session in this command, else DEFAULT_PRIOR_WHOLE_SECONDS.
 */
export function estimateLookSeconds(
  { cellShare = WHOLE_LOOK_CELL_SHARE } = {},
  sessionHistory = null,
  globalHistory = null,
) {
  const share = Math.max(MIN_CELL_SHARE, Math.min(1, Number.isFinite(cellShare) ? cellShare : WHOLE_LOOK_CELL_SHARE));
  let priorWhole = DEFAULT_PRIOR_WHOLE_SECONDS;
  if (sessionHistory?.whole?.length) priorWhole = mean(sessionHistory.whole);
  else if (sessionHistory?.normalized?.length) priorWhole = mean(sessionHistory.normalized);
  else if (globalHistory?.normalized?.length) priorWhole = mean(globalHistory.normalized);
  return Math.max(1, Math.round(priorWhole * (share / WHOLE_LOOK_CELL_SHARE)));
}

/** Per-command causal tracker of finished preview durations, keyed by session id. */
export function createDurationHistory() {
  const bySession = new Map();
  const global = { normalized: [] };
  return {
    record(sessionId, { kind = 'whole', cellShare = WHOLE_LOOK_CELL_SHARE, seconds }) {
      if (!(Number.isFinite(seconds) && seconds > 0)) return;
      const share = Math.max(MIN_CELL_SHARE, Math.min(1, Number.isFinite(cellShare) ? cellShare : WHOLE_LOOK_CELL_SHARE));
      let entry = bySession.get(sessionId);
      if (!entry) {
        entry = { whole: [], normalized: [] };
        bySession.set(sessionId, entry);
      }
      const normWhole = seconds * (WHOLE_LOOK_CELL_SHARE / share);
      if (kind === 'whole') entry.whole.push(seconds);
      entry.normalized.push(normWhole);
      global.normalized.push(normWhole);
    },
    estimate(sessionId, meta) {
      return estimateLookSeconds(meta, bySession.get(sessionId) ?? null, global);
    },
  };
}

const isFinalTicket = t => t.kind !== 'preview';

const byOldest = (a, b) => a.askedMs - b.askedMs || a.name.localeCompare(b.name);

/**
 * Picks the next ticket to start from `eligible` (tickets whose `most` exceeds the current running count).
 * Order:
 * 1. Starvation guard: any ticket waiting >= `starvationLimitMs` wins, oldest first (beats fresh finals and previews).
 * 2. Finals not blocked: non-expired finals (and legacy tickets without `kind`) go ahead of previews, oldest first.
 * 3. Short-preview-first: non-expired previews ordered by `estSeconds - agingWeight * waitedSeconds`, oldest tie-break.
 */
export function pickNextTicket(
  eligible,
  now,
  { starvationLimitMs = STARVATION_LIMIT_MS, agingWeight = AGING_WEIGHT } = {},
) {
  if (!eligible.length) return null;

  const expired = eligible.filter(t => now - t.askedMs >= starvationLimitMs);
  if (expired.length) return expired.sort(byOldest)[0];

  const finals = eligible.filter(isFinalTicket);
  if (finals.length) return finals.sort(byOldest)[0];

  const score = t => {
    const est = Number.isFinite(t.estSeconds) && t.estSeconds > 0 ? t.estSeconds : DEFAULT_PRIOR_WHOLE_SECONDS;
    return est - agingWeight * Math.max(0, (now - t.askedMs) / 1000);
  };
  return [...eligible].sort((a, b) => {
    const diff = score(a) - score(b);
    return Math.abs(diff) > 1e-9 ? diff : byOldest(a, b);
  })[0];
}
