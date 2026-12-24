import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as calibration from './calibration.mjs';
const { groupCalibration, markCalibration } = calibration;

test('a missing brush-size reading cannot silently take the overall factor', () => {
  const r = { cal: 1, byGroup: new Map([['fine', { cal: 4 }]]) };
  assert.equal(groupCalibration(r, 'fine'), 4);
  assert.throws(() => groupCalibration(r, 'broad'), /missing or invalid brush group/);
  assert.throws(() => groupCalibration({ cal: 1 }, 'fine'), /missing or invalid brush group/);
  assert.throws(() => groupCalibration({ byGroup: new Map([['fine', { cal: NaN }]]) }, 'fine'), /invalid brush group/);
  for (const radius of [undefined, 0, NaN]) assert.throws(() => markCalibration(r, radius), /no finite positive brush radius/);
});

test('the browser brush has no dormant washFill or markFill branches', () => {
  const code = fs.readFileSync(new URL('../../demos/lab/media/brush.js', import.meta.url), 'utf8');
  assert.doesNotMatch(code, /\b(?:washFill|markFill)\b/);
});

import { makePaper } from '../physics/paper.mjs';
import { createSheet, thickness, dry, DEFAULTS } from '../physics/sheet.mjs';
import { createBrush, dip, stroke } from '../physics/brush.mjs';
import { calibrateDryMark } from '../planner/config/scrap-swatch.mjs';

test('a narrow point between geometric cell centres is calibrated from its physical native brush contact',()=>{
 const pigment={K:[.35,.49,.66],S:[.02,.02,.02],rho:.05,omega:1.4,gamma:0};
 const T={name:'wet on dry',passes:1,water:.78,wetMix:.7,bridge:.92,bridgeSoft:3,intoWet:false,sample:{native:true,washSample:true,radiusMm:.6,pressure:.119,lengthMm:1.227,points:[[0,0,.119],[0,.4255,.119],[0,.851,.119],[0,1.227,.119]]}};
 const c=calibration.createSwatchCalibration({PIGS:[pigment],O:DEFAULTS,PAPER_OPTS:{mmPerCell:.26,scale:1,seed:5,coldPress:{mmPerCell:.26}},GCHUNK:24,BRUSH:8,FINAL_W:1112,UPRIGHT:false,WASH_FLAT_SPLAY:.03,NATIVE_PAINT_MODE:{mode:'full'},PB:false,w:1112,valuePlan:true,brush:{radius:8,flat:false},channels:1,options:{},CAL:{},STOCK_TECHNIQUES:[]});
 const [reading]=c.scrapSwatches([T]);
 assert.ok(reading.plain.nativeFootprintCells>0,'the actual brush touches native paper cells');
 assert.ok(reading.plain.delivered>0&&Number.isFinite(reading.plain.delivered),'the measured pigment release calibrates this touch');
});

test('a short live landing followed by lifted travel releases measurable pigment', () => {
 const pigment={K:[.35,.49,.66],S:[.02,.02,.02],rho:.05,omega:1.4,gamma:0};
 const T={name:'wet on dry',passes:1,water:.78,wetMix:.7,bridge:.92,bridgeSoft:3,intoWet:false,sample:{native:true,washSample:true,radiusMm:.6,pressure:.06,lengthMm:5,points:[[0,0,.06],[0,.1,.06],[0,.5,.015],[0,5,.015]]}};
 const c=calibration.createSwatchCalibration({PIGS:[pigment],O:DEFAULTS,PAPER_OPTS:{mmPerCell:.26,scale:1,seed:5,coldPress:{mmPerCell:.26}},GCHUNK:24,BRUSH:8,FINAL_W:1112,UPRIGHT:false,WASH_FLAT_SPLAY:.03,NATIVE_PAINT_MODE:{mode:'full'},PB:false,w:1112,valuePlan:true,brush:{radius:8,flat:false},channels:1,options:{},CAL:{},STOCK_TECHNIQUES:[]});
 const [reading]=c.scrapSwatches([T]);
 assert.ok(reading.plain.delivered>0&&Number.isFinite(reading.plain.delivered));
});

test('the calibrated dry core is measured from deposited pigment and does not pass the planned film', t => {
  const w = 80, h = 40, want = .3, pigment = { K: [.35, .49, .66], S: [.02, .02, .02], rho: .05, omega: 1.4, gamma: 0 };
  const lay = factor => {
    const sheet = createSheet(makePaper(w, h, { mmPerCell: .26, seed: 9 }), [pigment]);
    const b = createBrush({ model: 'section', radius: 3, capacity: 100, belly: 12, give: .9, feed: .4, bridge: .78, bridgeSoft: 2.2, seed: 31 });
    dip(b, { water: .62, conc: [want * 4 * factor] });
    stroke(b, sheet, [{ x: 10, y: 20, p: .35 }, { x: 70, y: 20, p: .35 }]);
    dry(sheet, 20000, DEFAULTS, { levelMax: 140, dt: 14 });
    // Independent transverse measurement of the pigment in the middle of the actual dry line.
    const deposited = thickness(sheet)[0], cells = [];
    for (let y = 17; y <= 23; y++) for (let x = 25; x < 55; x++) cells.push(deposited[y * w + x]);
    cells.sort((a, b) => b - a);
    const core = cells.slice(0, Math.floor(cells.length / 2)).reduce((a, v) => a + v, 0) / Math.floor(cells.length / 2) / want;
    const mass = cells.reduce((a, v) => a + v, 0) / cells.length / want;
    return { core, mass };
  };
  const trial = lay(1); assert.ok(trial.mass > 0);
  // The scalar inverse is a proposal. Production accepts a charge only after
  // a fresh applied-load swatch accounts for concentration-dependent drying.
  const { cal: factor } = calibrateDryMark(lay, trial);
  const actual = lay(factor);
  t.diagnostic(JSON.stringify({ trial, factor, actual }));
  assert.ok(actual.core > .9 && actual.core <= 1, `actual dry core ${actual.core} of the requested film`);
});

test('a mark tried for one look of a painting is kept for its other looks and its final', () => {
  const pigment={K:[.35,.49,.66],S:[.02,.02,.02],rho:.05,omega:1.4,gamma:0}, T={name:'wet on dry',water:.78}, mark={radiusMm:2,lengthMm:20,pressure:.8,points:[[0,0,.8],[0,20,.8]]};
  const at=(w,mmPerCell,more={})=>({PIGS:[pigment],O:DEFAULTS,PAPER_OPTS:{mmPerCell,scale:1,seed:9,coldPress:{mmPerCell}},FINAL_W:1086,w,cellMm:mmPerCell,paperSize:[w,Math.round(w*4/3)],BRUSH:8,GCHUNK:24,options:{strength:2.2},brush:{radius:12,flat:true},CAL:{'wet on wet':1.5},STOCK_TECHNIQUES:[{name:'wet on wet',water:.88}],...more});
  const key=(config,job)=>JSON.stringify(calibration.swatchInputs(config,job)), half=at(543,.52), box=at(1086,.26), job={kind:'mark',T,mark};
  assert.equal(key(half,job),key(box,job),'half size, and a box at full size');
  assert.equal(key(half,job),key(at(543,.52,{brush:{radius:30,flat:false}}),job),'another script, with another commonest brush');
  assert.notEqual(key(half,job),key(at(543,.52,{options:{strength:2.5}}),job),'another strength');
  assert.notEqual(key(half,job),key(half,{...job,mark:{...mark,radiusMm:3}}),'another brush');
  // laid into damp paint it stands on a stock wash, and is charged from that wash's own reading
  const damp={...job,mark:{...mark,damp:true}};
  assert.notEqual(key(half,damp),key(at(543,.52,{CAL:{'wet on wet':1.7}}),damp));
  assert.equal(key(half,job),key(at(543,.52,{CAL:{'wet on wet':1.7}}),job));
  // a stock wash is tried with the plan's commonest brush
  assert.notEqual(key(half,{kind:'wash',T}),key(at(543,.52,{brush:{radius:30,flat:false}}),{kind:'wash',T}));
});
