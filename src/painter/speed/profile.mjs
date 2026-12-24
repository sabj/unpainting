import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { FRAME_FILE } from '../../physics/frame-file.mjs';
import { layerStorageStats } from '../../physics/layer-storage.mjs';
import { census } from '../../physics/census.mjs';
import { Session } from 'node:inspector';

// Awaited encode/write durations include libvips queue time and may overlap.
// GPU operation durations include queued work; never sum them with GPU samples.
// 1: the stages' times. 2: the GPU's kernels timed as well, which splits its passes and slows the painting.
export function startSpeedProfile(level) {
  if (!(level > 0)) return null;
  if (level > 1) Object.assign(process.env, { GPU_PROF: '1', GPU_TIMESTAMPS: '1', GPU_TIMESTAMP_KERNELS: '1' });
  const stages = {};
  const images = { calls: 0, ms: 0, frameCalls: 0, frameMs: 0 };
  const original = sharp.prototype.toFile;
  sharp.prototype.toFile = function(file, ...args) {
    const start = performance.now(), result = original.call(this, file, ...args);
    if (!result?.then) return result;
    return result.finally(() => {
      const ms = performance.now() - start; images.calls++; images.ms += ms;
      if (FRAME_FILE.test(path.basename(file))) { images.frameCalls++; images.frameMs += ms; }
    });
  };
  return { add(name, ms) { stages[name] = (stages[name] ?? 0) + ms; }, write(out, details, name = 'speed-profile.json') {
    fs.writeFileSync(path.join(out, name), JSON.stringify({
      wallSeconds: process.uptime(), ...details, images, stages,
      scope: 'Main-thread image encode/write awaits can overlap. Worker GPU breakdown is in backend.json. Phase times are disjoint; operation and kernel times are nested.'
    }, null, 2));
  } };
}

// --- folded from census-write.mjs ---
// Node-only census export; physical media stay browser-loadable.
export function writeCensus(out, sheets, stats = census) {
  if (!stats) return;
  const layers = Object.fromEntries(Object.entries(sheets).filter(([,s]) => s).map(([name,s]) => {
    const storage=layerStorageStats(s);
    return [name, {...storage,allocatedPlaneBytes:storage.allocatedBytes}];
  }));
  const jsonlBytes = Object.fromEntries(fs.readdirSync(out).filter(f => f.endsWith('.jsonl')).map(f => [f, fs.statSync(path.join(out,f)).size]));
  fs.writeFileSync(path.join(out,'census.json'), JSON.stringify({ ...stats, layers, jsonlBytes,
    maxRSSKiB: process.resourceUsage().maxRSS,
    scope: 'Counts include calibration/scrap sheets. firstMarkSeconds is first brush/pen API call, possibly calibration. Allocated bytes describe CPU storage; nonzero plane counts include pending GPU masks. Times are nested, never additive.' }, null, 2));
}

// --- folded from cpu-profile.mjs ---

// Diagnostic only. Sample the painter's main thread while the GPU worker runs normally.
export async function startCpuProfile() {
  const session = new Session();
  session.connect();
  const post = (method, params = {}) => new Promise((resolve, reject) =>
    session.post(method, params, (error, result) => error ? reject(error) : resolve(result)));
  await post('Profiler.enable');
  await post('Profiler.start');
  return {
    async stop(file) {
      try {
        const { profile } = await post('Profiler.stop');
        fs.writeFileSync(file, JSON.stringify(profile));
      } finally {
        session.disconnect();
      }
    },
  };
}
