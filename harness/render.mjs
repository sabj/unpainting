// Where a GPU painting is painted: this Mac, as always (the render pool mode was removed).
import { runPainter } from './run.mjs';
import { paintThroughStage } from './stage-look.mjs';

/** The UNPAINT_RENDER setting: anything other than unset or 'local' throws, since only local remains. */
export function renderSetting(env) {
  const v = env.UNPAINT_RENDER ?? 'local';
  if (v !== 'local') throw new Error(`UNPAINT_RENDER=${v}: local rendering only (the render pool was removed)`);
  return v;
}

/** This Mac paints command. */
export async function paintHere(command, { cwd, logFile, onLine, until = null, pauseDir = null }, run = runPainter) {
  if (until == null) return { done: await run(command, { cwd, logFile, onLine }), stopped: null, endedEarly: false };
  const x = await paintThroughStage({ command, cwd, logFile, pauseDir, stage: until, run });
  return { done: x.done, stopped: x.stopped, endedEarly: x.endedEarly ?? false };
}

/**
 * The painter starter for this command's settings. paint(command, {cwd, logFile, onLine, until, pauseDir, kind})
 * resolves {done, stopped, endedEarly, render}; render says it painted on this Mac and for how long (the operator's
 * record: never what the model is charged, which stays the painter's own count of its work).
 */
export function renderer(env, { run = runPainter }) {
  const mode = renderSetting(env);
  return { mode, pool: false, cap: null, register: () => null,
    plan: (command, opts) => run(command, opts),
    paint: async (command, opts) => {
      const t = Date.now(), r = await paintHere(command, opts, run);
      const vm = r.done?.vm ?? null;
      return {
        ...r,
        render: vm
          ? { mode: 'vm', worker: vm.vmId, workerKind: 'vm', remoteCommit: vm.remoteCommit, remoteSrcTree: vm.remoteSrcTree, adapter: vm.adapter, waitSeconds: 0, paintSeconds: Math.round((Date.now() - t) / 1000), copySeconds: 0, costUSD: 0 }
          : { mode, worker: 'this Mac', workerKind: 'local', waitSeconds: 0, paintSeconds: Math.round((Date.now() - t) / 1000), copySeconds: 0, costUSD: 0 },
      };
    } };
}
