import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { planScriptWashes } from './script-washes.mjs';
import { makePaper } from '../../physics/paper.mjs';
import { createSheet, deposit, step, dry, DEFAULTS, totals } from '../../physics/sheet.mjs';
import { liftStep } from '../../painter/wet-steps.mjs';
import { prepareWetBed } from '../../painter/wet-steps.mjs';
import { layIntoWetBed } from '../../painter/wet-steps.mjs';
import { measurePaper } from '../washes/wetdry.mjs';
import { createBrush, dip, thirsty, stroke } from '../../physics/brush.mjs';
import { physicalOf, physicsFields } from '../../physics/pigment-physical.mjs';

const pigments = [
  { key: 'ultramarine', name: 'Ultramarine', K: [0.4625, 0.2934, 0.0496], S: [0.02, 0.02, 0.02], ...physicsFields(physicalOf('ultramarine')) },
  { key: 'sienna', name: 'Burnt Sienna', K: [0.22, 0.56, 0.85], S: [0.02, 0.02, 0.02], ...physicsFields(physicalOf('sienna')) },
];

test('painting-script 2 glossy wet bed + damp lift executes end-to-end with clean valley lift', async () => {
  const script = {
    format: 'painting-script 2',
    sheet: { widthMm: 80, heightMm: 60 },
    brushes: { flat20: { widthMm: 20, shape: 'flat' }, round10: { widthMm: 10, shape: 'round' } },
    passages: [
      {
        id: 'sky',
        stage: 1,
        kind: 'wash',
        paper: 'glossy',
        brush: 'flat20',
        paint: { pigments: { ultramarine: 1 }, dilution: 'medium' },
        region: [[4, 4], [76, 4], [76, 56], [4, 56]],
        handling: { direction: 0, load: 'flooded' },
      },
      {
        id: 'puff',
        stage: 1,
        kind: 'lift',
        brush: 'round10',
        wait: 'damp',
        into: 'sky',
        strokes: [{ points: [[22, 26, 0.3], [40, 22, 0.95], [58, 27, 0.3]] }],
      },
      {
        id: 'shadow',
        stage: 2,
        kind: 'wash',
        paper: 'glossy',
        wait: 'damp',
        into: 'sky',
        brush: 'round10',
        paint: { pigments: { ultramarine: 2, sienna: 1 }, dilution: 'pale' },
        region: [[24, 34], [58, 34], [56, 44], [26, 44]],
      },
    ],
  };

  const w = 160, h = 120, cellMm = 0.5;
  const plan = planScriptWashes({ script, k: 2, w, h, pigments, sheetWidthMm: 80 });
  assert.equal(plan.layers.length, 3);
  assert.equal(plan.layers[0].shapes[0]._valuePlan.glossy, true);
  assert.ok(plan.layers[1]._lift);
  assert.equal(plan.layers[2]._keepWet, true);

  // Verify prepareWetBed(..., { glossy: true }) establishes a glossy sheen > glossyFloor
  const sheet = createSheet(makePaper(w, h, { seed: 5, mmPerCell: cellMm }), pigments);
  const pts = [{ x: 16, y: 60, p: 0.95 }, { x: 144, y: 60, p: 0.95 }];
  const settings = { model: 'section', flat: true, radius: 20, capacity: 100, belly: 12, feed: 0.4, give: 0.9, free: 0.4, film: 0.25, splay: 0.03, stiffness: 8, wetMix: 0.3 };
  const cells = [];
  for (let y = 44; y <= 76; y++) for (let x = 20; x <= 140; x++) cells.push(y * w + x);
  const prep = prepareWetBed({
    settings, bristles: 24, seed: 7, pigments: 2, target: sheet, points: pts, prepOpts: { upright: 'sweep', lift: false },
    observe: () => measurePaper(sheet, cells, false, { uniform: false }),
    gate: () => measurePaper(sheet, cells, false, { stats: 'gate' }),
    advance: () => step(sheet, { ...DEFAULTS, dt: 2 }),
    createBrush, dip, thirsty, stroke, glossy: true,
  });
  assert.ok(prep.paper.waterP50 >= 0.20, `glossy bed must reach >= 0.20 mm sheen, got ${prep.paper.waterP50}`);

  // Verify layIntoWetBed(..., { glossy: true }) admits the glossy sheen with 0 waits
  const waited = layIntoWetBed({
    paper: prep.paper,
    observe: () => measurePaper(sheet, cells, false, { uniform: false }),
    step: o => step(sheet, o),
    O: DEFAULTS,
    glossy: true,
  });
  assert.equal(waited.wetWaits, 0, 'glossy into-wet must not wait for shine to evaporate');

  // Lay ultramarine across the glossy bed, let some settle into D, then run liftStep from the compiled plan
  for (const i of cells) deposit(sheet, i, 0.02, [0.16, 0]);
  for (let t = 0; t < 15; t++) step(sheet, { ...DEFAULTS, dt: 1 });
  const before = totals(sheet).pig[0];
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'clouds-script-'));
  const ctx = { sheet, layers: plan.layers, frame: 0, laid: 0 };
  const recs = await liftStep(ctx, 1, {
    dry, O: DEFAULTS, out,
    JSONL: { append: () => {} },
    shoot: async () => {},
    cellMm,
    MARKTAPE: [],
  });
  const after = totals(sheet).pig[0];
  assert.equal(recs.length, 1);
  assert.ok(after < before, 'liftStep must remove ultramarine cleanly from glossy sky');
  fs.rmSync(out, { recursive: true, force: true });
});
