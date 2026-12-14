import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makePaper } from '../physics/paper.mjs';
import { createSheet, deposit, dry, DEFAULTS, totals } from '../physics/sheet.mjs';
import { liftLayer } from '../planner/config/lift-passage.mjs';
import { liftStep } from './wet-steps.mjs';
import { physicalOf, physicsFields } from '../physics/pigment-physical.mjs';

const ultra = { K: [0.4625, 0.2934, 0.0496], S: [0.02, 0.02, 0.02], ...physicsFields(physicalOf('ultramarine')) };

test('liftStep executes damp-brush lifting, logs commands, and reduces paint cleanly', async () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'lift-step-'));
  const sheet = createSheet(makePaper(80, 60, { seed: 3, mmPerCell: 0.2 }), [ultra]);
  for (let y = 10; y < 50; y++) for (let x = 10; x < 70; x++) {
    sheet.s[y * 80 + x] = sheet.paper.capacity[y * 80 + x];
    deposit(sheet, y * 80 + x, 0.22, [0.16]);
  }
  const { layer } = liftLayer(
    { id: 'puff', kind: 'lift', wait: 'damp', strength: 0.9, widthMm: 4 },
    [{ points: [[4, 6, 0.3], [8, 6, 0.95], [12, 6, 0.3]], radiusMm: 2, kind: 'lift' }],
    { stage: 1, areaMm2: 32, brushes: {}, wait: 'damp', seed: 1 },
  );
  const before = totals(sheet).pig[0];
  const ctx = { sheet, layers: [layer], frame: 0, laid: 0 };
  const tape = [];
  let shots = 0;
  const lines = [];
  const done = await liftStep(ctx, 0, {
    dry,
    O: DEFAULTS,
    out,
    JSONL: { append: (_f, s) => lines.push(s) },
    shoot: async () => { shots++; },
    cellMm: 0.2,
    MARKTAPE: tape,
  });
  const after = totals(sheet).pig[0];
  assert.equal(done.length, 1);
  assert.ok(done[0].liftShare > 0.35, `expected strong feathered mean lift share, got ${done[0].liftShare}`);
  const centerIdx = 30 * 80 + 40;
  const centerAfter = sheet.G[0][centerIdx] + sheet.D[0][centerIdx] + sheet.P[0][centerIdx];
  assert.ok(centerAfter < 0.05, `center of lifted puff should clear cleanly, got ${centerAfter}`);
  assert.ok(after < before, 'sheet pigment must decrease after liftStep');
  assert.equal(shots, 1);
  assert.equal(tape.length, 1);
  assert.equal(tape[0].k, 'l');
  assert.equal(lines.length, 2);
  fs.rmSync(out, { recursive: true, force: true });
});
