import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

test('order-strokes preserves nib width and explicit geometry on point marks and degenerate zero-length paths', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'order-strokes-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const inFile = path.join(dir, 'in-lines.json');
  const outStem = path.join(dir, 'out');
  fs.writeFileSync(inFile, JSON.stringify({
    source: 'synthetic',
    image: { w: 100, h: 100 },
    stats: {},
    lines: [
      { points: [[5.235, 5.265], [5.235, 5.265]], width: 1.4, widthMm: 0.7, weight: 0.8, role: 'pencil stroke', length: 0 },
      { points: [[15, 20]], width: 0.9, widthMm: 0.45, weight: 0.6, role: 'pencil stroke', length: 0 },
      { points: [[30, 30], [50, 30]], width: 1.2, widthMm: 0.6, weight: 0.9, role: 'pencil stroke', length: 20 },
    ],
  }));
  execFileSync(process.execPath, ['prepare/vision/order-strokes.mjs', inFile, outStem, '--sheetmm', '50'], {
    cwd: path.resolve(import.meta.dirname, '../..'),
    stdio: 'pipe',
  });
  const doc = JSON.parse(fs.readFileSync(`${outStem}-lines.json`, 'utf8'));
  assert.equal(doc.lines.length, 3, 'all three marks (including short/point marks) are retained');
  const degen = doc.lines.find(l => Math.abs(l.points[0][0] - 5.235) < 0.01);
  assert.ok(degen, 'degenerate zero-length mark retained');
  assert.deepEqual(degen.points, [[5.235, 5.265]], 'duplicate points collapse to an explicit single point');
  assert.equal(degen.width, 1.4, 'point mark keeps its actual nib width instead of 0');
  assert.equal(degen.widthMm, 0.7, 'point mark keeps its actual nib widthMm instead of 0');
  const pt = doc.lines.find(l => Math.abs(l.points[0][0] - 15) < 0.01);
  assert.ok(pt, 'explicit single-point mark retained');
  assert.deepEqual(pt.points, [[15, 20]]);
  assert.equal(pt.width, 0.9);
  assert.equal(pt.widthMm, 0.45);
});
