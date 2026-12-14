import test from 'node:test';
import assert from 'node:assert/strict';
import { makePaper } from './paper.mjs';
import { createSheet, dry, step, DEFAULTS } from './sheet.mjs';
import { createBrush, dip, thirsty, stroke } from './brush.mjs';
import { kappaOf } from './tuft-section.mjs';
import { attachGpu } from './gpu/link.mjs';
import { assertDeviceHealthy } from './gpu/device-health.mjs';

const pigments = [
  { K: [.35, .49, .66], S: [.06, .025, .014], rho: .05, omega: 1.4, gamma: .15 },
  { K: [.65, .18, .12], S: [.02, .02, .02], rho: .06, omega: .9, gamma: .35 },
  { K: [.12, .45, .72], S: [.03, .03, .03], rho: .07, omega: .6, gamma: .55 },
];
const O = { ...DEFAULTS, edgeEvap: 0, mmPerCell: .25, fixedBed: 1, granFill: 0, slideCap: 1 };

for (const model of ['row', 'section']) test(`overlapping dark wet BASE ${model} strokes conserve each pigment through flow and fixation`, t => {
  const settings = { GPU_RESIDENT: '1', GPU_BATCH: '1', GPU_ASYNC_DRY: '1', GPU_STROKES: '1',
    GPU_SIGNED_ZERO: 'ignore', GPU_DEMAND_READBACK: '1' };
  const saved = Object.keys(settings).map(key => [key, process.env[key]]);
  Object.assign(process.env, settings);
  const sheet = createSheet(makePaper(64, 56, { seed: 19, mmPerCell: .25 }), pigments);
  const brush = createBrush({ model, flat: true, radius: 8, bristles: 20, capacity: 40, belly: 8,
    feed: .3, free: .4, wetMix: .7, bridge: .65, seed: 23 });
  const scale = model === 'section' ? kappaOf(brush, .25) / (.25 * .25) : 1;
  const inputs = new Float64Array(sheet.K), removals = new Float64Array(sheet.K);
  let checks = 0, maxRelativeError = 0, peakPigment = 0;
  const valid = (plane, label) => {
    for (const value of plane) assert.ok(Number.isFinite(value) && value >= 0, `${label}: invalid mass ${value}`);
  };
  const carried = () => {
    const out = new Float64Array(sheet.K);
    for (const reservoir of [{ water: brush.resW, pig: brush.resP }, ...brush.hairs]) {
      valid([reservoir.water, ...(reservoir.pig ?? [])], 'brush');
      for (let k = 0; k < sheet.K; k++) out[k] += (reservoir.pig?.[k] ?? 0) * scale;
    }
    return out;
  };
  try {
    const info = attachGpu(sheet, O, { mode: process.env.GPU_REQUIRED === '1' ? 'on' : 'auto', log() {} });
    if (info.backend !== 'gpu') {
      assert.match(info.reason, /no WebGPU adapter/); t.skip(info.reason); return;
    }
    assert.equal(info.fallback, false);
    const link = sheet._gpu;
    const check = label => {
      link.settleBrush(brush); link.flushDrys(sheet); link.syncTop(sheet);
      // Always read every plane directly, including pigments outside the wet
      // footprint. Agreement between cached public readers is not a balance.
      link.call({ op: 'down', rect: [0, 0, sheet.w, sheet.h] });
      const packed = link.rectData.slice(0, (4 + 3 * sheet.K) * sheet.n);
      valid(packed, `${label} device`);
      for (let i = 0; i < sheet.n; i++) {
        let density = 0;
        for (let p = 4; p < 4 + 3 * sheet.K; p++) density += packed[p * sheet.n + i];
        peakPigment = Math.max(peakPigment, density);
      }
      const mass = carried();
      for (let k = 0; k < sheet.K; k++) {
        for (let i = 0; i < sheet.n; i++) for (const plane of [4 + k, 4 + sheet.K + k, 4 + 2 * sheet.K + k])
          mass[k] += packed[plane * sheet.n + i];
        for (const layer of sheet.layers) {
          valid(layer[k], `${label} fixed layer ${k}`);
          for (const value of layer[k]) mass[k] += value;
        }
        // Replacing a loaded brush subtracts two large measured reservoirs. The
        // float32 budget scales with supplied mass, including pigment removed
        // on reload, rather than just the small balance left after that removal.
        const expected = inputs[k] - removals[k], error = Math.abs(mass[k] - expected) / Math.max(1, inputs[k]);
        maxRelativeError = Math.max(maxRelativeError, error);
        assert.ok(error <= 1e-5, `${label}, pigment ${k}: sheet+layers+brush=${mass[k]}, input=${inputs[k]}, removed=${removals[k]}`);
      }
      assertDeviceHealthy(sheet); checks++;
    };
    const reload = operation => {
      link.settleBrush(brush);
      const removed = carried(); operation(); const added = carried();
      for (let k = 0; k < sheet.K; k++) { removals[k] += removed[k]; inputs[k] += added[k]; }
      check('measured reload/removal');
    };
    const paths = [
      [{ x: 12, y: 24, p: .9 }, { x: 50, y: 25, p: 1 }],
      [{ x: 16, y: 28, p: 1 }, { x: 48, y: 20, p: .85 }],
      [{ x: 15, y: 21, p: .85 }, { x: 48, y: 30, p: 1 }],
    ];
    for (let wash = 0; wash < 2; wash++) {
      for (let mark = 0; mark < paths.length; mark++) {
        reload(() => dip(brush, { water: 1, conc: mark % 2 ? [1, 4, 7] : [6, 3, .7] }));
        if (mark) {
          link.call({ op: 'down', rect: [0, 0, sheet.w, sheet.h] });
          assert.ok(link.rectData[25 * sheet.w + 30] > .01, 'overlapping strokes must meet a wet bed');
        }
        stroke(brush, sheet, paths[mark], { upright: 'sweep' }); check(`wash ${wash} stroke ${mark}`);
        for (let flow = 0; flow < 3; flow++) { step(sheet, O); check(`wash ${wash} stroke ${mark} flow ${flow}`); }
      }
      if (model === 'row') {
        reload(() => thirsty(brush, { water: .1 }));
        stroke(brush, sheet, paths[0], { upright: 'sweep' }); check(`wash ${wash} pickup stroke`);
        assert.ok(carried().some(v => v > .001), 'thirsty brush actually picks up pigment');
      }
      dry(sheet, 3000, O, { levelMax: 12, dt: 14, analyticTail: true }); check(`wash ${wash} fixation`);
      assert.equal(sheet.layers.length, wash + 1, 'fixation actually pushed a new layer');
    }
    assert.ok(removals.every(v => v > 0), 'measured reloads removed old pigment');
    assert.ok(peakPigment > 1, `the strokes actually laid a dark wash: peak pigment ${peakPigment}`);
    // section strokes run on the GPU; row strokes have no GPU kernel and run on the GPU sheet's CPU copy
    if (model === 'section') { assert.ok((link.stats.strokes ?? 0) >= 6); assert.equal(link.stats.cpuStrokes ?? 0, 0); }
    else { assert.ok((link.stats.cpuStrokes ?? 0) >= 8); assert.equal(link.stats.strokes ?? 0, 0); }
    t.diagnostic(`${checks} whole-system balances; max relative error=${maxRelativeError}; peak pigment=${peakPigment}; fixed layers=${sheet.layers.length}`);
  } finally {
    try { sheet._gpu?.close(); } finally {
      for (const [key, value] of saved) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    }
  }
});
