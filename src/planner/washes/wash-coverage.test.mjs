import { retentionLedger } from './wash-coverage.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { strokeFootprint } from './wash-coverage.mjs';

const line = pressure => [{ radiusMm: 2, points: [[10, 10, pressure], [60, 10, pressure]] }];

test('coverage credits the round point at light pressure and no contact at zero pressure', () => {
  const w = 300, h = 100, mm = 0.25;
  assert.equal(strokeFootprint(line(0), w, h, mm).some(Boolean), false);
  const light = strokeFootprint(line(0.05), w, h, mm);
  const full = strokeFootprint(line(1), w, h, mm);
  const at = (x, y) => Math.floor(y / mm) * w + Math.floor(x / mm);
  assert.equal(light[at(30, 10)], 1);
  assert.equal(light[at(30, 10.5)], 0, 'no invented quarter-radius disc');
  assert.equal(full[at(30, 11.5)], 1);
});

test('section coverage retains a towed landing and clipped lift at physical grid densities', () => {
  for (const mm of [0.13, 0.26, 0.5]) {
    const w = Math.ceil(80 / mm), h = Math.ceil(30 / mm), mask = strokeFootprint(line(1), w, h, mm);
    const at = (x, y) => Math.floor(y / mm) * w + Math.floor(x / mm);
    assert.equal(mask[at(9, 10)], 0, 'the tuft does not paint behind its landing');
    assert.equal(mask[at(30, 11)], 1, 'the belly opens after the hand draws it out');
    assert.equal(mask[at(61, 10)], 0, 'a lifted stroke stops at its commanded end');
  }
});

test('retention: stationary geometry becomes an executable press; charge is booked only at contact', async () => {
  const { executableStroke, strokeDeposits } = await import('./wash-coverage.mjs');
  const dot = executableStroke({radiusMm: .4, points:[[5,5,1]], charge:.3});
  assert.ok(dot.points.length >= 2);
  const mask = strokeFootprint([dot], 100, 100, .1);
  const amounts = strokeDeposits([dot], 100, 100, .1);
  assert.ok(mask.some(Boolean));
  for (let q = 0; q < mask.length; q++) assert.ok(Math.abs(amounts[q] - (mask[q] ? .3 : 0)) < 1e-6);
});

test('retention: reserve clearance changes executable pressure and retains the legal contact, never clipping credit', async () => {
  const {reserveSafeStrokes}=await import('./wash-coverage.mjs');
  const w=100,h=80,mm=.1,barred=new Uint8Array(w*h);
  for(let y=0;y<h;y++) for(let x=45;x<47;x++) barred[y*w+x]=1;
  const submitted=[{radiusMm:.4,points:[[1,4,1],[8,4,1]]}], before=JSON.stringify(submitted);
  const safe=reserveSafeStrokes(submitted,barred,w,h,mm),contact=strokeFootprint(safe,w,h,mm);
  assert.equal(JSON.stringify(submitted),before);
  assert.ok(contact.some(Boolean));
  assert.equal(contact[40*w+20],1,'legal interior retains executable contact');
  assert.ok(contact.every((v,q)=>!v||!barred[q]),'the commanded brush itself avoids reserved paper');
  assert.ok(safe.some(s=>s.points.some(p=>p[2]<1)),'the executor receives the reduced contact pressure');
  const {makePaper}=await import('../../physics/paper.mjs');
  const {createSheet,thickness}=await import('../../physics/sheet.mjs');
  const {createBrush,dip,stroke}=await import('../../physics/brush.mjs');
  const pigment={K:[.35,.49,.66],S:[.06,.025,.014],rho:.05,omega:1.4,gamma:.15};
  const sheet=createSheet(makePaper(w,h,{mmPerCell:mm,seed:9}),[pigment]);
  for(const st of safe) {
    const radius=st.radiusMm/mm,brush=createBrush({model:'section',radius,variety:0});
    dip(brush,{water:.88,conc:[.5]});
    stroke(brush,sheet,st.points.map(p=>({x:p[0]/mm,y:p[1]/mm,p:p[2],r:radius})));
  }
  const film=thickness(sheet)[0];
  assert.ok(film.some(v=>v>0),'retained geometry deposits real pigment');
  assert.ok(film.every((v,q)=>!barred[q]||v===0),'actual pigment also stays out of the reserve');
});

// This reference reads deposited pigment, not another call to the planner's contact predictor.
import { makePaper } from '../../physics/paper.mjs';
import { createSheet, thickness } from '../../physics/sheet.mjs';
import { createBrush, dip, stroke } from '../../physics/brush.mjs';
test('predicted footprint agrees with deposited pigment across widths, translations and native densities', () => {
  const pigment = { K: [.3, .5, .7], S: [.02, .02, .02] };
  for (const mm of [.13, .26, .5]) for (const width of [.4, 1.2, 4]) for (const offset of [0, .37]) {
    const w = Math.ceil(24 / mm), h = Math.ceil(12 / mm), r = width / 2;
    const st = { radiusMm: r, points: [[4 + offset, 6 + offset, 1], [20 + offset, 6 + offset, 1]] };
    const predicted = strokeFootprint([st], w, h, mm);
    const paper = makePaper(w, h, { fibres: 0, tooth: 0 }); paper.mmPerCell = mm;
    const sheet = createSheet(paper, [pigment]);
    const b = createBrush({ model: 'section', radius: r / mm, variety: 0, capacity: 100, belly: 12, feed: .4, give: .9, bridge: .78, bridgeSoft: 2.2 });
    dip(b, { water: .62, conc: [.4] });
    stroke(b, sheet, st.points.map(q => ({ x: q[0] / mm, y: q[1] / mm, r: r / mm, p: q[2] })));
    const mass = thickness(sheet)[0]; let union = 0, both = 0, delivered = 0;
    for (let i = 0; i < predicted.length; i++) {
      const actual = mass[i] > 1e-12;
      delivered += mass[i]; union += Boolean(predicted[i] || actual); both += Boolean(predicted[i] && actual);
    }
    assert.ok(delivered > 0, `${mm} mm/cell, ${width} mm width, translation ${offset}: no pigment reached paper`);
    assert.ok(both / union >= .97, `${mm} mm/cell, ${width} mm width, translation ${offset}: pigment footprint IoU ${both / union}`);
  }
});

// A contact link is not evidence that the rest of a connected feature was painted.
test('retention credit is the supported intersection, preserving every uncovered feature cell',()=>{
  const w=32,h=24,mm=.25,cells=Array.from({length:w*h},(_,q)=>q);
  const stroke={radiusMm:.4,points:[[1,1,.5],[2,1,.5]]};
  const [feature]=retentionLedger([{id:'whole',colour:[150,140,130],cells}],[{id:'grazing',colour:[150,140,130],strokes:[stroke]}],w,h,mm);
  const mask=strokeFootprint([stroke],w,h,mm);
  assert.equal(feature.strokes.length,1);
  assert.deepEqual([...feature.coveredCells].sort((a,b)=>a-b),cells.filter(q=>mask[q]));
  assert.equal(feature.fullyCovered,false);
  assert.ok(feature.coveredCells.length<cells.length/4,'the uncovered body earns no credit');
});
