// An authored brush is the kit's brush of its shape at its width: water, load length, belly, spring and tip from brushes.json.
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { kitBrushOf } from './brushes.mjs';

const cfg = JSON.parse(fs.readFileSync(new URL('./brushes.json', import.meta.url), 'utf8'));
const loadCm = (k, uptake = cfg.uptake_ml_per_cm2['wet on dry']) => k.water_ml / (uptake * k.widthMm / 10);

test('a mop carries a big reservoir, a soft tip and little spring against a round of its width', () => {
  const mop = kitBrushOf(cfg, { shape: 'mop', widthMm: 12 }), round = kitBrushOf(cfg, { shape: 'round', widthMm: 12 });
  assert.ok(mop.water_ml > 1.2 * round.water_ml, `${mop.water_ml} vs ${round.water_ml}`);
  assert.ok(mop.tuft.stiffness < 8 && mop.tuft.splay > 0.03 && mop.tuft.belly > 12);
  assert.equal(round.tuft, null);
});
test('a rigger is long hair: a long line from one load, a fine stiff point', () => {
  const rigger = kitBrushOf(cfg, { shape: 'rigger', widthMm: 1.2 }), r4 = kitBrushOf(cfg, { shape: 'round', widthMm: 3 });
  assert.ok(loadCm(rigger) >= loadCm({ ...r4, widthMm: 3 }));
  assert.ok(rigger.tuft.splay < 0.03 && rigger.tuft.stiffness > 8 && rigger.tuft.bristleScale > 1);
});
test('water follows the authored width: a load lays the same line at any width for a mop, more water for a wider round', () => {
  assert.ok(Math.abs(loadCm(kitBrushOf(cfg, { shape: 'mop', widthMm: 20 })) - loadCm(kitBrushOf(cfg, { shape: 'mop', widthMm: 38 }))) < 1e-9);
  const w = mm => kitBrushOf(cfg, { shape: 'round', widthMm: mm }).water_ml;
  assert.ok(w(5) < w(7) && w(7) < w(10) && w(10) < w(17) && w(17) < w(25) && w(2) < w(5) && w(2) > 0);
  assert.equal(kitBrushOf(cfg, { shape: 'round', widthMm: 7 }).water_ml.toFixed(3), '0.180');
});
test('a flat is the flat1in at its width; an unknown shape or width is refused', () => {
  assert.equal(kitBrushOf(cfg, { shape: 'flat', widthMm: 25.4 }).water_ml.toFixed(2), '1.20');
  assert.throws(() => kitBrushOf(cfg, { shape: 'fan', widthMm: 5 }), /no kit brush/);
  assert.throws(() => kitBrushOf(cfg, { shape: 'round' }), /width/);
});
test('every authored shape loads at its contact width; author names never reach the kit lookup', async () => {
  const { loadPhysical } = await import('./brushes.mjs');
  const root = new URL('../../..', import.meta.url).pathname;
  const P = loadPhysical({ root, opt: (k, d) => d, num: (k, d) => (k === 'physical' ? 1 : d), W2: 1200 });
  const r = 6, tech = 'wet on dry';
  assert.equal(P.strokeLoadCells(null, r, tech), P.loadCells(P.pick(r), tech));
  for (const kit of [{ shape: 'round', widthMm: 8 }, { shape: 'flat', widthMm: 25 }, { shape: 'mop', widthMm: 20 }, { shape: 'rigger', widthMm: 1.2 }]) {
    const contact = { ...kit, widthMm: Math.min(kit.widthMm, 2 * r * P.mmPerCell) };
    assert.ok(Math.abs(P.strokeLoadCells(kit, r, tech) - P.kitLoadCells(contact, tech)) < 1e-9);
  }
  const round = { shape: 'round', widthMm: 17 };
  assert.ok(P.strokeLoadCells(round, 1.5 / P.mmPerCell, tech) < P.kitLoadCells(round, tech), 'a 17 mm round using 3 mm of its belly has the shorter load of a 3 mm round');
});

test('physical reload water keeps BASE technique water rather than applying a library dip cycle', async () => {
  const { scriptWaterLoad } = await import('../script/script-brush.mjs');
  assert.equal(scriptWaterLoad(.42, { water: .45 }, true), .42);
  assert.equal(scriptWaterLoad(.42, { water: .45 }, false), .42 * .45);
  assert.equal(scriptWaterLoad(.42, { water: .45, waterLoad: .68 }, true), .68);
});
