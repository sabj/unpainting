import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { analyzeCommandStream, auditCommandFile, resolveCommandLog, spearman } from './command-humanity.mjs';

const checkpoint = (w = 1000, h = 1000) => ({ kind: 'checkpoint', paper: { bounds: [0, 0, w - 1, h - 1] } });

function stroke({ intent = 'p1', band = 1, x0 = 0, y0 = 0, x1 = 100, y1 = 0, r = 10, cells = 2000, moist = 0.8, conc = 0.5, dep = 100 } = {}) {
  return {
    kind: 'pigment',
    status: 'EXECUTED',
    intent,
    valueBand: band,
    primary: { cells, moistShare: moist, dry: moist === 0 },
    brushBefore: { pigmentConcentration: [conc], pigmentMass: [1000] },
    brushAfter: { pigmentConcentration: [conc], pigmentMass: [1000 - dep] },
    geometry: [{ x: x0, y: y0, r, p: 0.8 }, { x: x1, y: y1, r, p: 0.8 }],
  };
}

test('spearman handles monotonic, inverted, and tied series', () => {
  assert.ok(Math.abs(spearman([1, 2, 3, 4], [10, 20, 30, 40]) - 1) < 1e-9);
  assert.ok(Math.abs(spearman([1, 2, 3, 4], [40, 30, 20, 10]) + 1) < 1e-9);
  assert.equal(spearman([1, 2, 3], [5, 5, 5]), 0);
  assert.equal(spearman([1], [1]), 0);
});

test('honest broad-to-fine, wet-to-dry painting scores low with zero flags', async () => {
  const cmds = [checkpoint(1000, 1000)];
  // Stage 1: broad wet wash (6 varied horizontal sweeps, wide brush r=30)
  for (let i = 0; i < 6; i++) {
    cmds.push(stroke({ intent: 's1/sky', band: 1, x0: 10 + i * 5, y0: 50 + i * 70, x1: 800 + (i % 3) * 60, y1: 60 + i * 70 + (i % 2) * 20, r: 30, cells: 30000, moist: 0.9, conc: 0.2, dep: 500 }));
  }
  // Stage 2: mid wet-damp wash (r=18)
  for (let i = 0; i < 6; i++) {
    cmds.push(stroke({ intent: 's2/hill', band: 2, x0: 100, y0: 400 + i * 50, x1: 700 + i * 25, y1: 420 + i * 55, r: 18, cells: 15000, moist: 0.6, conc: 0.5, dep: 400 }));
  }
  // Stage 3: shadow glaze (r=12)
  for (let i = 0; i < 6; i++) {
    cmds.push(stroke({ intent: 's3/shadow', band: 3, x0: 200, y0: 500 + i * 30, x1: 600, y1: 520 + i * 35, r: 12, cells: 8000, moist: 0.1, conc: 1.0, dep: 300 }));
  }
  // Stage 4: varied dry texture (r=5, varied angles & lengths)
  for (let i = 0; i < 8; i++) {
    const ang = (i * 0.65) % Math.PI;
    const len = 25 + (i % 4) * 20;
    cmds.push(stroke({ intent: 's4/scrub', band: 4, x0: 250 + i * 40, y0: 600, x1: 250 + i * 40 + Math.cos(ang) * len, y1: 600 + Math.sin(ang) * len, r: 5, cells: 900, moist: 0, conc: 1.8, dep: 100 }));
  }
  // Stage 5: few crisp accents (r=2.5)
  for (let i = 0; i < 4; i++) {
    cmds.push(stroke({ intent: 's5/accents', band: 5, x0: 300 + i * 90, y0: 650, x1: 315 + i * 90, y1: 660, r: 2.5, cells: 150, moist: 0, conc: 3.0, dep: 40 }));
  }

  const r = await analyzeCommandStream(cmds);
  assert.equal(r.reportOnly, true);
  assert.deepEqual(r.flags, []);
  assert.ok(r.microMarks.depositShare < 0.05);
  assert.equal(r.cadence.mechanicalShare, 0);
  assert.ok(r.progression.scaleOrderCorr < -0.9);
  assert.ok(r.progression.concentrationOrderCorr > 0.9);
  assert.ok(r.moisture.separation > 0.9);
  assert.ok(r.anomaly < 0.1);
});

test('catches micro-mark dab swarms that rebuild a picture out of tiny touches', async () => {
  const cmds = [checkpoint(1000, 1000)];
  // 2 broad washes + 80 tiny dabs carrying most of the pigment
  cmds.push(stroke({ intent: 's1/base', band: 1, x0: 0, y0: 100, x1: 900, y1: 100, r: 30, cells: 40000, moist: 0.8, conc: 0.2, dep: 200 }));
  for (let i = 0; i < 80; i++) {
    const x = (i % 10) * 80 + 50, y = Math.floor(i / 10) * 80 + 50;
    cmds.push(stroke({ intent: 's4/dabs', band: 4, x0: x, y0: y, x1: x + 4, y1: y + 3, r: 2, cells: 50, moist: 0, conc: 1.5, dep: 50 }));
  }
  const r = await analyzeCommandStream(cmds);
  assert.ok(r.microMarks.depositShare > 0.9);
  assert.ok(r.microMarks.countShare > 0.95);
  assert.ok(r.flags.includes('micro-mark heavy'));
  assert.ok(r.flags.includes('single-band burst'));
});

test('catches uniform parallel hatching and scanlines while stitching finite-reload splits', async () => {
  // 1. A legitimate broad wash split into 20 chained reload segments should stitch to 2 strokes, NOT flag cadence.
  const chained = [checkpoint(1000, 1000)];
  for (let lane = 0; lane < 2; lane++) {
    for (let seg = 0; seg < 10; seg++) {
      chained.push(stroke({ intent: 's1/wash', band: 1, x0: seg * 90, y0: 100 + lane * 60, x1: (seg + 1) * 90, y1: 100 + lane * 60, r: 25, cells: 4500, moist: 0.9, conc: 0.3, dep: 100 }));
    }
  }
  const rChain = await analyzeCommandStream(chained);
  assert.equal(rChain.counts.rawPigment, 20);
  assert.equal(rChain.counts.stitchedStrokes, 2);
  assert.equal(rChain.cadence.mechanicalShare, 0);

  // 2. 40 separate uniform parallel narrow hatch strokes MUST flag mechanical cadence.
  const hatched = [checkpoint(1000, 1000)];
  for (let i = 0; i < 40; i++) {
    const x = 100 + i * 10;
    hatched.push(stroke({ intent: 's4/hatch', band: 4, x0: x, y0: 200, x1: x + 1, y1: 230, r: 2.5, cells: 300, moist: 0, conc: 1.5, dep: 50 }));
  }
  const rHatch = await analyzeCommandStream(hatched);
  assert.equal(rHatch.cadence.mechanicalShare, 1);
  assert.equal(rHatch.cadence.mechanicalPassages, 1);
  assert.equal(rHatch.cadence.worstPassage.intent, 's4/hatch');
  assert.ok(rHatch.flags.includes('mechanical cadence'));
});

test('catches wet late detail, inverted scale/value order, and heavy lift carving', async () => {
  const cmds = [checkpoint(1000, 1000)];
  // 6 passages going fine->broad and dark->light, with dry early washes and wet late detail + heavy lifting
  const widths = [3, 4, 6, 12, 20, 30];
  const concs = [3.0, 2.5, 2.0, 1.0, 0.5, 0.2];
  const bands = [1, 1, 2, 4, 4, 5];
  const moists = [0.0, 0.0, 0.0, 0.9, 0.9, 0.9];
  for (let p = 0; p < 6; p++) {
    for (let k = 0; k < 3; k++) {
      cmds.push(stroke({ intent: `p${p}`, band: bands[p], x0: 100 + k * 50, y0: 100 + p * 80, x1: 250 + k * 50, y1: 120 + p * 80, r: widths[p], cells: 3000, moist: moists[p], conc: concs[p], dep: 100 }));
    }
  }
  for (let i = 0; i < 10; i++) cmds.push({ kind: 'lift', status: 'EXECUTED', intent: 'p5' });

  const r = await analyzeCommandStream(cmds);
  assert.ok(r.progression.scaleOrderCorr > 0.9);
  assert.ok(r.progression.concentrationOrderCorr < -0.9);
  assert.equal(r.moisture.earlyWetShare, 0);
  assert.equal(r.moisture.lateWetShare, 1);
  assert.equal(r.moisture.separation, -1);
  assert.ok(r.moisture.liftShare > 0.3);
  assert.ok(r.flags.includes('weak broad-to-fine order'));
  assert.ok(r.flags.includes('weak light-to-dark order'));
  assert.ok(r.flags.includes('weak wet/dry separation'));
  assert.ok(r.flags.includes('late detail on wet paper'));
  assert.ok(r.flags.includes('heavy lift carving'));
});

test('auditCommandFile reads plain and gzipped logs and CLI stays report-only (exit 0)', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'humanity-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const plate = path.join(dir, 'run-a', 'plate');
  fs.mkdirSync(plate, { recursive: true });
  const lines = [
    checkpoint(1000, 1000),
    ...Array.from({ length: 25 }, (_, i) => stroke({ intent: 's4/hatch', band: 4, x0: 50 + i * 10, y0: 100, x1: 50 + i * 10, y1: 130, r: 2, cells: 80, moist: 0.9, conc: 1.0, dep: 50 })),
  ].map(o => JSON.stringify(o)).join('\n') + '\n';
  const gz = path.join(plate, 'value-commands.jsonl.gz');
  fs.writeFileSync(gz, zlib.gzipSync(lines));

  assert.equal(resolveCommandLog(path.join(dir, 'run-a')), gz);
  const res = await auditCommandFile(path.join(dir, 'run-a'));
  assert.equal(res.source, 'run-a');
  assert.equal(res.reportOnly, true);
  assert.ok(res.flags.length >= 2);

  // CLI must exit 0 even when multiple flags fire (report-only)
  const mod = fileURLToPath(new URL('./command-humanity.mjs', import.meta.url));
  const out = execFileSync(process.execPath, [mod, path.join(dir, 'run-a'), '--json'], { encoding: 'utf8' });
  const parsed = JSON.parse(out);
  assert.equal(parsed.source, 'run-a');
  assert.equal(parsed.reportOnly, true);
});
