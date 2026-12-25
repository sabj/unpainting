import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createCalibrationPool, swatchesAhead} from './calibration.mjs';
import {createSwatchCalibration, validateDryMark} from './calibration.mjs';
import {DEFAULTS} from '../physics/sheet.mjs';
const dry={name:'wet on dry',water:.62,wetMix:.55,bridge:.78,bridgeSoft:2.2,intoWet:false,passes:1};
const wet={...dry,name:'wet on wet',water:.88,intoWet:true};
const config={PIGS:[{K:[.8,.5,.3],S:[.02,.02,.02],rho:.05,omega:1.4,gamma:.15}],O:{...DEFAULTS,edgeEvap:0},PAPER_OPTS:{seed:9,mmPerCell:.52},GCHUNK:4,BRUSH:4,FINAL_W:1086,UPRIGHT:true,WASH_FLAT_SPLAY:.03,NATIVE_PAINT_MODE:{mode:'fast'},PB:true,w:543,valuePlan:true,brush:{radius:4,flat:false},channels:3,spacing:true,coverage:true,uniform:true,options:{},CAL:{'wet on wet':1},STOCK_TECHNIQUES:[dry,wet]};
const mark={radiusMm:2,lengthMm:10,pressure:.6,points:[[0,0,.5],[10,0,.7]],depth:1,damp:false};

test('a short tapered point delivers pigment on native cold-press scrap', () => {
 const mm = 0.26;
 const paper = { ...config.PAPER_OPTS, mmPerCell: mm, coldPress: { mmPerCell: mm } };
 const swatch = createSwatchCalibration({ ...config, w: 1115, FINAL_W: 1115,
   PAPER_OPTS: paper, UPRIGHT: 'sweep', options: { loadedcontact: 1 } });
 const point = { radiusMm: 0.4, lengthMm: 0.53, pressure: 0.53, depth: 1,
   points: [[0, 0, .04, 29], [.13, 0, .95, 58], [.265, 0, .62, 55], [.40, 0, .79, 46], [.53, 0, .02, 22]] };
 const reading = swatch.scrapMark({ ...dry, water: .58 }, point);
 assert.ok(reading.mass > 0 && reading.covered > 0, 'the dried point needs real pigment on the scrap');
});

test('a stock wash worker needs no authored mark or brush identity', async () => {
 const pool = createCalibrationPool(config, { enabled: false, code: 'stock-wash' }, 1);
 try {
  const result = await pool.run({ kind: 'wash', T: dry });
  assert.equal(result.error, undefined, result.error?.message);
  assert.ok(Number.isFinite(result.value.plain.delivered) && result.value.plain.delivered > 0);
 } finally { await pool.close(); }
});

test('parallel mark, damp and lane swatches are exact, ordered, cached and invalidated by inputs and code',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'calibration-')),cache={dir,code:'v1',enabled:true};
 const jobs=[{kind:'mark',T:dry,mark},{kind:'mark',T:dry,mark:{...mark,damp:true}},{kind:'wash',T:dry},{kind:'damp',T:dry}];
 const serial=createSwatchCalibration(config);
 const expected=jobs.map(job=>job.kind==='mark'?serial.scrapMark(job.T,job.mark):serial.scrapSwatches([job.T],undefined,{damp:job.kind==='damp'})[0]);
 const pool=createCalibrationPool(config,cache,2);
 try{
  const cold=await Promise.all(jobs.map(job=>pool.run(job)));cold.forEach((result,i)=>{assert.equal(result.error,undefined);assert.deepEqual(result.value,expected[i]);assert.equal(result.cached,false);});
  const warm=await Promise.all(jobs.map(job=>pool.run(job)));warm.forEach((result,i)=>{assert.deepEqual(result.value,expected[i]);assert.equal(result.cached,true);});
  const changed=await pool.run({...jobs[0],mark:{...mark,pressure:.65}});assert.equal(changed.cached,false);
  const bad=await pool.run({...jobs[0],T:{...dry,passes:0}});assert.match(bad.error.message,/passes/);assert.deepEqual((await pool.run(jobs[0])).value,expected[0]);
 }finally{await pool.close();}
 const next=createCalibrationPool(config,{...cache,code:'v2'},1);try{assert.equal((await next.run(jobs[0])).cached,false);}finally{await next.close();fs.rmSync(dir,{recursive:true,force:true});}
});

test('coarse look mark scraps use the final painting cell size for both native and non-native marks', () => {
 const lookCal = createSwatchCalibration(config);
 const finalCal = createSwatchCalibration({ ...config, w: config.FINAL_W, PAPER_OPTS: { ...config.PAPER_OPTS, mmPerCell: config.PAPER_OPTS.mmPerCell * config.w / config.FINAL_W } });
 const nativeMark = { kit: { shape: 'rigger', widthMm: 1.2 }, radiusMm: 0.6, lengthMm: 10, pressure: 0.35, points: [[0, 0, 0.35], [10, 0, 0.35]], depth: 1, damp: false };
 for (const m of [mark, nativeMark]) assert.deepEqual(lookCal.scrapMark(dry, m), finalCal.scrapMark(dry, m));
});

test('a dry mark comes back from the pool already tried at the load it is laid with, the same to the last bit, and cached', async () => {
 const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calibration-')), cache = { dir, code: 'v1', enabled: true }, withStrength = { ...config, options: { ...config.options, strength: 2.2 } };
 const pool = createCalibrationPool(withStrength, cache, 2);
 try {
  const [own, damp] = await Promise.all([pool.run({ kind: 'mark', T: dry, mark }), pool.run({ kind: 'mark', T: dry, mark: { ...mark, damp: true } })]);
  const serial = validateDryMark(withStrength, dry, mark, createSwatchCalibration(withStrength).scrapMark(dry, mark));
  assert.ok(serial.cal > 0 && serial.trials.length >= 1);
  assert.deepEqual(own.validated, serial);
  assert.equal(damp.validated, undefined, 'a mark laid into wet is reckoned from its damp scrap');
  const again = await pool.run({ kind: 'mark', T: dry, mark });
  assert.equal(again.cached, true); assert.deepEqual(again.validated, serial);
 } finally { await pool.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('marks tried ahead read as the pool reads them, to a thread that never yields, and are kept for the next painting', async () => {
 const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calibration-')), cache = { dir, code: 'v1', enabled: true }, withStrength = { ...config, options: { ...config.options, strength: 2.2 } };
 const jobs = [{ kind: 'wash', T: dry }, { kind: 'mark', T: dry, mark }, { kind: 'damp', T: dry }, { kind: 'mark', T: dry, mark: { ...mark, damp: true } }, { kind: 'mark', T: { ...dry, passes: 0 }, mark }].map((job, i) => [`job ${i}`, job]);
 const pool = createCalibrationPool(withStrength, { ...cache, enabled: false }, 2), expected = [];
 try { for (const [, job] of jobs) expected.push(await pool.run(job)); } finally { await pool.close(); }
 const same = (read, i) => { assert.deepEqual(read.value, expected[i].value); assert.deepEqual(read.validated, expected[i].validated); assert.equal(read.error?.message, expected[i].error?.message); };
 const ahead = swatchesAhead(withStrength, cache, jobs, { size: 2 });
 try {
  // no await from here to the last read: the painter holds its thread between brushstrokes
  assert.equal(ahead.kept, 0); assert.equal(ahead.read('no such job'), null);
  for (const i of [3, 0, 4, 1, 2]) same(ahead.read(`job ${i}`), i);
  assert.ok(expected[4].error, 'a mark that cannot be tried comes back with its reason'); assert.ok(ahead.waited > 0);
 } finally { ahead.close(); }
 const again = swatchesAhead(withStrength, cache, jobs.slice(0, 4), { size: 2 });
 try { assert.equal(again.kept, 4); for (const i of [0, 1, 2, 3]) same(again.read(`job ${i}`), i); } finally { again.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a mark no worker brings back is left to the painter', () => {
 const ahead = swatchesAhead(config, { enabled: false, code: 'v1' }, [['one', { kind: 'mark', T: dry, mark }]], { size: 1, patience: 1 });
 try { assert.equal(ahead.read('one'), null); } finally { ahead.close(); }
});
