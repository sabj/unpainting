import test from 'node:test';
import assert from 'node:assert/strict';
import {washInstrument,washInstrumentsByGroup,washBrushGroup,washCalibration,balanceGroups} from './calibration.mjs';
import {instrumentKey,swatchTechnique} from '../planner/config/instrument-cal.mjs';
import {markLayout} from '../planner/washes/mark-swatch.mjs';
const T={name:'wet on dry',water:.65,wetMix:.55,bridge:.78,bridgeSoft:2.2,passes:1,intoWet:false};
const sh={_valuePlan:{kind:'first wash',strokes:[{kind:'sweep',radiusMm:3,points:[[0,0,.211],[30,0,.211],[60,0,.211]]}]}};
test('a low-pressure dry fur wash calibrates the commanded round at its own pressure',()=>{
 const own=washInstrument(T,sh);
 assert.equal(own.pressure,.211);assert.equal(own.radiusMm,3);assert.equal(own.roundWash,true);
 assert.notEqual(instrumentKey(own),instrumentKey(T));
 assert.equal(swatchTechnique(own).pressure,.211);
 const wet=washInstrument({...T,intoWet:true},sh);
 assert.equal(wet.pressure,.211);assert.equal(wet.intoWet,true);
 assert.equal(wet.sample.washSample,true,'a wet round is tried as its own gesture on the requested wet bed');
 assert.equal(washInstrument(T,{_valuePlan:{...sh._valuePlan,script:{}}}),T,'authored script calibration stays with its own gestures');
 const lifted={_valuePlan:{kind:'first wash',strokes:[{kind:'sweep',radiusMm:2.5,points:[...Array.from({length:30},(_,i)=>[i,0,.015]),[31,0,.3],[32,0,.3]]}]}};
 assert.equal(washInstrument(T,lifted).pressure,.3,'lifted travel below the existing physical contact cutoff does not become the wash pressure');
 const native=markLayout(own.sample,.26);
 assert.equal(native.mm,.26);assert.equal(native.copies,1);
 assert.ok(native.width>=60/.26,'the complete native gesture fits on scrap without reducing the brush or path');
 assert.ok(Number.isFinite(native.cover)&&native.cover>=1);
});

test('native wash scrap keeps authored vertices, excludes lifted contact, and shares the sheet radius floor',()=>{
 const own=washInstrument(T,{_valuePlan:{kind:'first wash',strokes:[{kind:'sweep',radiusMm:.06,points:[[0,0,0],[10,0,0],[20,0,.3]]}]}});
 const layout=markLayout(own.sample,.1,{scale:2});
 assert.equal(layout.paths[0].length,3,'scrap does not create additional reload opportunities');
 assert.ok(layout.paths[0].every(p=>p.r===2),'same two-cell floor as the fine sheet');
 const lifted=markLayout({...own.sample,points:[[0,0,0],[20,0,0]]},.1,{scale:2});
 assert.equal(lifted.mask.reduce((a,b)=>a+b,0),0);
});

test('a native wash sample retains the live point landing and heading on scrap',async()=>{
 const {createSwatchCalibration}=await import('./calibration.mjs');
 const {DEFAULTS}=await import('../physics/sheet.mjs');
 const strokes=[{kind:'sweep',radiusMm:.6,points:[[111.418,96.498,.02975],[111.518,96.498,.02975],[111.7055,96.498,.02975],[111.893,96.498,.02975]]}];
 const own=washInstrument({...T,water:.76},{_valuePlan:{kind:'first wash',strokes}}),L=markLayout(own.sample,.26,{scale:1});
 for(let i=0;i<strokes[0].points.length;i++){
  const p=strokes[0].points[i],q=L.paths[0][i];
  assert.ok(Math.abs((p[0]/.26-q.x)-Math.round(p[0]/.26-q.x))<1e-10);
  assert.ok(Math.abs((p[1]/.26-q.y)-Math.round(p[1]/.26-q.y))<1e-10);
 }
 const pigment={K:[.35,.49,.66],S:[.02,.02,.02],rho:.05,omega:1.4,gamma:0};
 const c=createSwatchCalibration({PIGS:[pigment],O:DEFAULTS,PAPER_OPTS:{mmPerCell:.26,scale:1,seed:5,coldPress:{mmPerCell:.26}},GCHUNK:24,BRUSH:8,FINAL_W:1112,UPRIGHT:false,WASH_FLAT_SPLAY:.03,NATIVE_PAINT_MODE:{mode:'full'},PB:false,w:1112,valuePlan:true,brush:{radius:8,flat:false},channels:1,spacing:true,options:{},CAL:{},STOCK_TECHNIQUES:[]});
 const [reading]=c.scrapSwatches([own]);
 assert.ok(reading.plain.delivered>0&&Number.isFinite(reading.plain.delivered));
});

test('mixed-size wash passages get distinct physical swatches for 3, 7, 13 mm rounds and flat lanes',()=>{
 const mixed={_valuePlan:{kind:'first wash',strokes:[
  {kind:'sweep',radiusMm:6.5,points:[[0,0,.72],[40,0,.72]]},
  {kind:'sweep',radiusMm:3.5,points:[[0,10,.72],[30,10,.72]]},
  {kind:'sweep',radiusMm:1.5,points:[[0,20,.72],[20,20,.72]]},
  {kind:'lane',radiusMm:6.5,points:[[0,30,.8],[40,30,.8]]},
 ]}};
 const groups=washInstrumentsByGroup(T,mixed);
 const keys=groups.map(g=>g.group).sort();
 assert.deepEqual(keys,['flat:6.5','round:1.5','round:3.5','round:6.5'],'3/7/13 mm rounds and flat lanes each get their own group');
 const reading={cal:2.0,byGroup:new Map([['round:6.5',{cal:2.3}],['round:3.5',{cal:3.8}],['round:1.5',{cal:5.3}],['flat:6.5',{cal:2.0}]])};
 assert.equal(washCalibration(reading,{flat:false,radiusMm:6.5}),2.3);
 assert.equal(washCalibration(reading,{flat:false,radiusMm:3.5}),3.8);
 assert.equal(washCalibration(reading,{flat:false,radiusMm:1.5}),5.3);
 assert.equal(washCalibration(reading,{flat:true,radiusMm:6.5}),2.0);
 assert.equal(washBrushGroup({kind:'lane',radiusMm:6.5}),'flat:6.5');
});

test('a script wash whose strokes the artist drew is tried lapped as they overlap: a dry one as a patch, a wet one on lapped lanes',()=>{
 const strokes=sh._valuePlan.strokes,drawn=(depth,more={})=>({_washDepth:depth,_valuePlan:{kind:'wash',strokes,script:{},...more}}),wet={...T,name:'wet on wet',intoWet:true};
 assert.equal(washInstrument(wet,drawn(2.5)).lap,.6);assert.equal(washInstrument(wet,drawn(2)).lap,.5);assert.equal(washInstrument(wet,drawn(9)).lap,.7);
 assert.equal(washInstrument(wet,drawn(1.4)),wet,'about a third, as the stock lanes are');
 assert.equal(washInstrument({...wet,lap:.4},drawn(2.5)).lap,.4,'lanes the planner laid say their own lap');
 assert.equal(washInstrument(wet,drawn(undefined)),wet,'laid into damp paint: its depth is not counted, and it keeps the damp swatch');
 const dry=washInstrument(T,drawn(2.5));assert.equal(dry.sample.patch,2.5);assert.equal(dry.lap,undefined);
});

test('a script\'s wet wash of three brushes charges the small ones by their own swatch beside the widest\'s',()=>{
 const stroke=(r,p)=>({kind:'sweep',radiusMm:r,points:[[0,0,p],[6,0,p],[12,0,p]]}), eye={_valuePlan:{kind:'wash',script:{},strokes:[stroke(2.5,.47),stroke(1.5,.3),stroke(.6,.18)]}};
 const groups=washInstrumentsByGroup({...T,intoWet:true},eye);
 assert.deepEqual(groups.map(g=>g.group),['round:2.5','round:1.5','round:0.6']);
 assert.deepEqual(groups.map(g=>g.technique.pressure),[.47,.3,.18]);
 // Auto's readings of the cat's left eye: the script gave all three 6.86
 const got=balanceGroups(6.86,new Map([['round:2.5',7.82],['round:1.5',16],['round:0.6',12.07]]),16);
 assert.equal(got.get('round:2.5'),6.86,'the wash as a whole is charged as before');
 assert.ok(Math.abs(got.get('round:1.5')-14.04)<.01&&Math.abs(got.get('round:0.6')-10.59)<.01);
 assert.equal(balanceGroups(10,new Map([['round:2',4],['round:1',12]]),16).get('round:1'),16,'held');
 assert.equal(balanceGroups(5,new Map([['round:2',0],['round:1',12]]),16).get('round:1'),5,'a widest brush that reads nothing changes nothing');
});

test('small brushes finish a wide wet wash from the same puddle, and keep their own charge in a small or a dry one',()=>{
 const stroke=(r,p=1)=>({kind:'sweep',radiusMm:r,points:[[0,0,p],[40,0,p],[80,0,p]]}), wash=(...rs)=>({_valuePlan:{kind:'first wash',strokes:rs.map(r=>stroke(r))}});
 assert.deepEqual(washInstrumentsByGroup({...T,intoWet:true},wash(19,5,2.5)),[]);
 assert.equal(washInstrumentsByGroup({...T,intoWet:true},wash(5,2.5)).length,2);
 assert.equal(washInstrumentsByGroup(T,wash(19,5,2.5)).length,3);
});
