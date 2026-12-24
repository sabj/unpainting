// Only the planner's replaceable entries belong here. A run can share this cache
// across switch partitions. Group each index with all its binary variants.
import fs from 'node:fs';
import path from 'node:path';

const GiB = 1024 ** 3;
// The disk left free before entries are dropped. A painting asks for 10 GiB to start; at 24, a small machine
// with 22 free dropped every entry after every painting, and each preview tried its brushes again.
const RESERVE = 12 * GiB;
const partition = /^paint-(?:plain|[0-9a-f]{10})$/;
const entry = /^((?:paper|fine-paper|palette|separator|calibration|passage-swatch|value-plan|pen-field|pen-share|fine-drawing|early-lines|floor-paths|ink-dark-match-[a-z0-9-]+)-[0-9a-f]{32})(?:\.json|-[0-9a-f]{16}\.bin)$/;
const paper = /^paper-[0-9a-f]{32}\.bin$/;
const stat = file => fs.lstatSync(file, { throwIfNoEntry: false });

function inventory(dir, partitions, groups) {
  if (!stat(dir)?.isDirectory()) return;
  for (const name of fs.readdirSync(dir)) {
    const file = path.join(dir, name);
    if (partitions && partition.test(name)) {
      inventory(file, false, groups);
      continue;
    }
    const stem = entry.exec(name)?.[1] ?? (paper.test(name) ? name : null);
    if (!stem) continue;
    const info = stat(file);
    if (!info?.isFile() || info.nlink !== 1) continue;
    const id = path.join(dir, stem);
    const group = groups.get(id) ?? { files: [], used: 0, size: 0 };
    group.files.push({ file, info });
    group.size += info.blocks * 512 || info.size;
    group.used = Math.max(group.used, info.mtimeMs, info.atimeMs);
    groups.set(id, group);
  }
}

export function trimRunCache(dir, { budget = 4 * GiB, reserve = RESERVE, free, partitions = false } = {}) {
  const groups = new Map();
  inventory(dir, partitions, groups);
  const rows = [...groups.values()];
  const bytes = rows.reduce((sum, g) => sum + g.size, 0);
  if (!bytes) return { bytes, removed: 0 };
  if (free === undefined) {
    const { bavail, bsize } = fs.statfsSync(dir);
    free = bavail * bsize;
  }
  const need = Math.max(bytes > budget ? bytes - 0.75 * budget : 0, reserve - free);
  let removed = 0;
  if (need > 0) for (const group of rows.sort((a,b) => a.used - b.used)) {
    // Recheck the files in case a worker republished this entry during the scan.
    if (!group.files.every(({file, info}) => {
      const now = stat(file);
      return now?.ino === info.ino && now.ctimeMs === info.ctimeMs && now.nlink === 1;
    })) continue;
    // Evict the index first. Concurrent readers can recompute a missing value.
    group.files.sort((a,b) => Number(b.file.endsWith('.json')) - Number(a.file.endsWith('.json')));
    for (const {file} of group.files) fs.rmSync(file, { force: true });
    removed += group.size;
    if (removed >= need) break;
  }
  return { bytes, removed };
}

export function maintainRunCache(root, cache) {
  if (!cache?.enabled) return;
  try {
    const base = path.resolve(root, 'work', 'cache'), dir = path.resolve(cache.dir);
    const shared = dir === base || (path.dirname(dir) === base && partition.test(path.basename(dir)));
    // For an explicit W2_CACHE_DIR, stay in the assigned leaf.
    if (shared && stat(path.dirname(base))?.isSymbolicLink()) return;
    const { removed } = trimRunCache(shared ? base : dir, { partitions: shared });
    if (removed) console.log('cache: released ' + Math.round(removed / 2 ** 20) + ' MiB of planner entries');
  } catch (error) {
    console.warn('cache: cleanup incomplete (' + error.message + ')');
  }
}
