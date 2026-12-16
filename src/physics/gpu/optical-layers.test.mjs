// The optical composite of a resident sheet holds every dried layer on the GPU, the first one too, and is built from the
// fix's archives without reading them down. Its frame matches the CPU render of the same layers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makePaper } from '../paper.mjs';
import { createSheet, dry, step, layersOf, applyResist, DEFAULTS } from '../sheet.mjs';
import { createBrush, dip, stroke } from '../brush.mjs';
import { renderLayers } from '../km.mjs';
import { attachGpu } from './link.mjs';

const pigments = [
  { K: [.35, .49, .66], S: [.06, .025, .014], rho: .05, omega: 1.4, gamma: .15 },
  { K: [.12, .4, .9], S: [.03, .03, .02], rho: .05, omega: 1.4, gamma: .1 },
  { K: [.8, .3, .1], S: [.02, .04, .05], rho: .05, omega: 1.4, gamma: .2 },
];
const O = { ...DEFAULTS, edgeEvap: 0, mmPerCell: .25 };
const base = Uint8Array.from({ length: 64 * 48 * 3 }, (_, i) => 236 + (i * 7) % 17);

function paint(sheet, k, y, seed) {
  const brush = createBrush({ model: 'section', flat: true, radius: 6, bristles: 18, capacity: 60, belly: 8, feed: .3, wetness: 1, free: .5, wetMix: .5, seed });
  dip(brush, { water: 1, conc: pigments.map((_, j) => (j === k ? .5 : 0)) });
  stroke(brush, sheet, [{ x: 8, y, p: .9 }, { x: 56, y: y + 6, p: .9 }], { between: t => { if (t % 3 === 0) step(sheet, O); }, gpuBetween: true });
  dry(sheet, 3000, O, { levelMax: 12, dt: 14, analyticTail: true });
}

for (const masked of [false, true]) test(`optical frame from GPU archives matches the CPU render${masked ? ', with masking fluid' : ''}`, t => {
  const saved = { GPU_RESIDENT: process.env.GPU_RESIDENT, GPU_BATCH: process.env.GPU_BATCH };
  process.env.GPU_RESIDENT = '1'; process.env.GPU_BATCH = '1';
  const sheet = createSheet(makePaper(64, 48, { seed: 3, mmPerCell: .25 }), pigments);
  try {
    const info = attachGpu(sheet, O, { mode: process.env.GPU_REQUIRED === '1' ? 'on' : 'auto', log() {} });
    if (info.backend !== 'gpu') { t.skip(info.reason); return; }
    const link = sheet._gpu;
    paint(sheet, 0, 10, 1);
    if (masked) applyResist(sheet, Uint8Array.from({ length: sheet.n }, (_, i) => (i % 64 > 30 ? 1 : 0)));
    paint(sheet, 1, 20, 2);
    paint(sheet, 2, 28, 3);
    paint(sheet, 0, 34, 4);
    link.flushDrys(sheet);
    assert.ok(sheet.layers.length >= 3, `layers ${sheet.layers.length}`);
    assert.ok(link.pendingLayers.length >= 2, 'the dried layers under the top are still only on the GPU');
    const before = link.stats.lowerBytes ?? 0;
    link.initOptical(sheet, null);
    assert.equal(link.stats.lowerBytes ?? 0, before, 'nothing of the dried layers came down for the composite');
    const under = Float64Array.from(base, v => v / 255); under._immutable = true;
    const frame = link.opticalFrame(sheet, under);
    const ref = renderLayers(layersOf(sheet), pigments, base, sheet.n, 1);
    let worst = 0, off = 0;
    // under masking fluid the frame shows the fluid's own look; outside it the paint is the same
    for (let i = 0; i < ref.length; i++) { if (masked && (i / 3 | 0) % 64 > 30) continue; const d = Math.abs(ref[i] - frame[i]); worst = Math.max(worst, d); if (d) off++; }
    t.diagnostic(`layers ${sheet.layers.length}, worst ${worst}, ${off} of ${ref.length} channels differ`);
    assert.ok(worst <= 1, `worst ${worst}`);
  } finally {
    sheet._gpu?.close();
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});
