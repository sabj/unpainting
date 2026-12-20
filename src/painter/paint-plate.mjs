#!/usr/bin/env node
// Paint a plate with the simulated instruments: glazes of recovered pigment laid by a brush on absorbent paper.
// Usage: node src/painter/paint-plate.mjs --image <reference> --width 700 --out work/plate
//
// This file runs the stages of a painting in order. The work is in src/painter/stages:
//   setup.mjs    options and the source image
//   plan.mjs     the palette, pigment demand, masks and the order of the layers
//   sheet.mjs    brush and pen strokes, the value plan, the sheet of paper, looks, marks and scrap calibration
//   pen.mjs      film frames and the plan of the pen drawing
//   drawing.mjs  the order of work, reserves, the drawing passes and the preparation stage
//   paint.mjs    passage brushes, touch-ups, stops at passage boundaries, and the paint loop
//   finish.mjs   lifting, the closing pen, gouache, and the files a finished painting writes
// The stages were one script and still share its names through one object, ctx. A stage reads the names it needs
// from ctx at its top and hands on the names later stages need at its end. A name that more than one stage changes
// lives on ctx itself (ctx.sheet, ctx.STAGE, ctx.layers). Put new logic in small modules under src/ or tools/ with
// unit tests, not in a stage.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createPaintLog} from './runtime.mjs';
import {maintainRunCache} from '../planner/config/cache-budget.mjs';
import {onCheckFailure} from '../physics/checks.mjs';
import {destroyAuxGpuDevice} from '../physics/gpu/aux-device.mjs';

import {setup} from './stages/setup.mjs';
import {plan} from './stages/plan.mjs';
import {sheetAndBrushes} from './stages/sheet.mjs';
import {penPlan} from './stages/pen.mjs';
import {drawing} from './stages/drawing.mjs';
import {paint} from './stages/paint.mjs';
import {finish} from './stages/finish.mjs';

// PAINT_MEMLOG=s: print process.memoryUsage (MB) every s seconds, to find what grows on big sheets.
// Also guard against silent off-heap RSS leaks: warn loudly above 8 GiB (+4 GiB steps) and, when
// PAINT_MAX_RSS_MB is set, abort cleanly with a diagnostic breakdown instead of hanging until SIGKILL.
{
  const t0 = Date.now(), memLogS = Number(process.env.PAINT_MEMLOG) || 0, maxRssMb = Number(process.env.PAINT_MAX_RSS_MB) || 0;
  let nextWarnMb = 8192;
  const formatMem = m => `rss ${(m.rss/1048576)|0} heapUsed ${(m.heapUsed/1048576)|0} heapTotal ${(m.heapTotal/1048576)|0} external ${(m.external/1048576)|0} arrayBuffers ${(m.arrayBuffers/1048576)|0}`;
  if (memLogS > 0) setInterval(() => console.log(`memlog ${((Date.now()-t0)/1000).toFixed(0)}s ${formatMem(process.memoryUsage())}`), memLogS * 1000).unref();
  setInterval(() => {
    const m = process.memoryUsage(), rssMb = (m.rss / 1048576) | 0;
    if (rssMb >= nextWarnMb) {
      console.error(`!!! memory warning at ${((Date.now()-t0)/1000).toFixed(0)}s: ${formatMem(m)} MB`);
      nextWarnMb = rssMb + 4096;
    }
    if (maxRssMb > 0 && rssMb >= maxRssMb) {
      console.error(`!!! aborting: rss ${rssMb} MB reached PAINT_MAX_RSS_MB=${maxRssMb} (${formatMem(m)} MB)`);
      process.exit(137);
    }
  }, 15000).unref();
}

// The splay of the wash flat (the brush that lays shaped value planes, and its scrap calibration). Shaped-plane lanes
// are spaced by this brush's edge reach (edgeHalfWidth).
const WASH_FLAT_SPLAY = 0.03;
// This file: the painter's entry point. The repository root is two folders up.
const ENTRY_FILE = fileURLToPath(import.meta.url);
const JSONL = createPaintLog();
const removeLogFailureHook = onCheckFailure(JSONL.flush);
process.on('exit', JSONL.close);
process.on('uncaughtExceptionMonitor', JSONL.flush);
const ctx = { WASH_FLAT_SPLAY, ENTRY_FILE, JSONL, sheet: null };
// Drawing-only and canary runs exit before the normal finish block.
process.once('exit', code => { if (code === 0) maintainRunCache(ctx.root, ctx.RUN_CACHE); });
try {
  await setup(ctx);
  await plan(ctx);
  const studies = ctx.PREPARED.stack;
  if (studies && !studies.flat) {
    const stem = ctx.opt('drawingfile', '').replace(/-lines\.json$/, '');
    if (stem && ctx.opt('draw', '1') !== '0' && ['first', 'both'].includes(ctx.opt('drawing', 'first'))) {
      studies.preparedDrawing = JSON.parse(fs.readFileSync(path.resolve(ctx.root, stem + '-vectors.json'), 'utf8'));
      const linesFile = path.resolve(ctx.root, stem + '-lines.json');
      if (fs.existsSync(linesFile)) studies.preparedLines = JSON.parse(fs.readFileSync(linesFile, 'utf8'));
      studies.drawingScale = ctx.num('scale', 1) * Math.round(ctx.num('inkres', 1));
      studies.drawingInk = ctx.INK;
      studies.drawingGraphite = ctx.GRAPHITE;
      studies.drawingFill = ctx.num('inkfill', 1);
    }
  }
  await sheetAndBrushes(ctx);
  if (studies) {
    delete studies.preparedDrawing;
    delete studies.preparedLines;
  }
  await penPlan(ctx);
  await drawing(ctx);
  await paint(ctx);
  await finish(ctx);
} finally {
  try { ctx.sheet?._gpu?.close(); } catch {}
  try { destroyAuxGpuDevice(); } catch {}
  JSONL.close();
  removeLogFailureHook();
  process.off('exit', JSONL.close);
  process.off('uncaughtExceptionMonitor', JSONL.flush);
}
process.exit(process.exitCode ?? 0);
