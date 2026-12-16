#!/usr/bin/env node
// Copy the painter's physical media (src/physics) into Paint Lab as .js files with './name.js' imports, so the lab paints
// with the painter's own paper, sheet, brush, pen, pencil and optics. The painter repo is the source; the lab's copy is
// generated, and so is the table of published pigment properties the painter and the lab share. It follows each module's relative imports, so a helper the brush comes to need is copied with it; a
// module that imports Node (node:*, sharp) stops the copy, since the browser could not load it.
//   node scripts/lab/sync-site-media.mjs                 write demos/lab/media
//   node scripts/lab/sync-site-media.mjs --check         exit 1 if demos/lab/media differs from src/physics
//   node scripts/lab/sync-site-media.mjs --out DIR       write somewhere else (a scratch copy to test first)
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const SRC = path.join(ROOT, 'src', 'physics');
export const ROOTS = ['paper', 'sheet', 'brush', 'pen', 'pencil', 'graphite', 'km', 'pigment-physical', 'stroke-bench', 'gpu/edge-geometry', 'gpu/contact-distance-wgsl', 'gpu/contact-distance', 'gpu/drying-pressure-wgsl', 'gpu/drying-pressure-gpu', 'gpu/edge-feed-wgsl', 'gpu/film-level-wgsl', 'gpu/film-level-host', 'gpu/paper-gpu', 'gpu/finish-gpu', 'gpu/section-brush-gpu', 'gpu/engine-core', 'gpu/live-sheet'];
// Files a module reads at run time rather than imports (shader-text.mjs fetches a shader beside its module), copied as they are.
const ASSETS = ['gpu/stepfull.wgsl', 'gpu/optical-gpu.wgsl'];
const HEADER = from => `// Generated from src/physics/${from} by scripts/lab/sync-site-media.mjs. Edit the source.\n`;

const relImports = code => [...code.matchAll(/^\s*(?:import|export)\s[^'"]*?from\s+'([^']+)'|^\s*import\s+'([^']+)'/gm)].map(m => m[1] ?? m[2]);

/** Every generated file as { rel path under the lab's media folder: contents }. */
export function generate() {
  const out = new Map(), todo = ROOTS.map(n => `${n}.mjs`);
  while (todo.length) {
    const rel = todo.pop(); if (out.has(rel.replace(/\.mjs$/, '.js'))) continue;
    const file = path.join(SRC, rel);
    if (!file.startsWith(SRC + path.sep)) throw new Error(`${rel} lies outside src/physics; the lab copies only src/physics`);
    let code = fs.readFileSync(file, 'utf8');
    // The browser's async physics adapter captures only section plans. Other tools keep
    // the existing CPU contact path; the painter source needs no browser lifecycle hook.
    if (rel === 'brush.mjs') code = code.replace('export function stroke(brush, sheet, path, options = {}) {',
      `export function stroke(brush, sheet, path, options = {}) {
  if (brush.model === 'section' && sheet._sectionStroke && !sheet._gpu && (!options.between || options.gpuBetween !== false)) {
    return sheet._sectionStroke(brush, path, options);
  }`);
    for (const spec of relImports(code)) {
      if (!spec.startsWith('.')) throw new Error(`src/physics/${rel} imports ${spec}, which the browser cannot load`);
      todo.push(path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec)));
    }
    out.set(rel.replace(/\.mjs$/, '.js'), HEADER(rel) + code.replace(/(from\s+'\.{1,2}\/[^']+)\.mjs'/g, "$1.js'"));
  }
  for (const rel of ASSETS) out.set(rel, HEADER(rel) + fs.readFileSync(path.join(SRC, rel), 'utf8'));
  return out;
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
  const argv = process.argv.slice(2), oi = argv.indexOf('--out'), check = argv.includes('--check');
  const dest = oi >= 0 ? path.resolve(argv[oi + 1] ?? '') : path.join(ROOT, 'demos', 'lab', 'media');
  const files = generate();
  let stale = 0;
  for (const [rel, code] of files) {
    const to = path.join(dest, rel);
    const same = fs.existsSync(to) && fs.readFileSync(to, 'utf8') === code;
    if (check) { if (!same) { stale++; console.error('stale', path.relative(ROOT, to)); } continue; }
    if (same) continue;
    fs.mkdirSync(path.dirname(to), { recursive: true }); fs.writeFileSync(to, code); console.log('wrote', path.relative(ROOT, to));
  }
  if (check && stale) { console.error('run: node scripts/lab/sync-site-media.mjs'); process.exit(1); }
}
