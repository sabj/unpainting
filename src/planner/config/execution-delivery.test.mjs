import { strokeFootprint } from '../washes/wash-coverage.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {deliveryRecord,measuredUndercoat,inkExecution} from './execution-delivery.mjs';
import {executedInkCredit} from '../drawing/structural-guide.mjs';
import {layVectors} from '../drawing/ink-vectors.mjs';
import {creditExecutedInk} from './executed-plan-credit.mjs';

test('ink credit is fed by executed sheet-unit paths, with no credit for disabled or zero ink',()=>{
  const stroke={seq:0,path:[[1,1],[2,1]],widths:[.2,.2],outline:[[[1,.9],[2,.9],[2,1.1],[1,1.1]]],dark:.4};
  for(const draw of [false,true]) {
    const receipts=[],field=new Float32Array(400);
    if(draw)layVectors({strokes:[stroke]},field,20,20,.2,d=>d,{each:(s,n,indices)=>{const r=inkExecution(s,n,'ink',{width:20,height:20,mm:.2,indices});if(r)receipts.push(r);}});
    const mask=executedInkCredit(receipts,20,20,.2);
    assert.equal(Boolean(mask?.some(Boolean)),draw);
  }
  assert.equal(inkExecution(stroke,0,'ink'),null);
  assert.equal(inkExecution(stroke,2,'graphite-HB'),null);
  assert.equal(inkExecution({...stroke,dark:0},2,'ink'),null);
  assert.throws(()=>inkExecution(stroke,2,'ink'),/measured native/);
  const receipt=inkExecution(stroke,1,'ink',{width:40,height:40,mm:.1,indices:[10*40+10]});
  const actual=executedInkCredit([receipt],20,20,.2);
  assert.equal(actual.reduce((s,v)=>s+v,0),1,'credit comes from measured native cells, not the wider submitted outline');
  assert.equal(actual[5*20+5],1);
  const drawing=fs.readFileSync(new URL('../../painter/stages/drawing.mjs',import.meta.url),'utf8');
  const sheet=fs.readFileSync(new URL('../../painter/stages/sheet.mjs',import.meta.url),'utf8');
  assert.match(drawing,/ctx\.recordInkExecution/);
  assert.match(sheet,/valueOptions\.executedInkPaths = ctx\.EXECUTED_INK_PATHS/);
});

test('only fully executed ink satisfies a mark; uncovered line ends still execute',()=>{
  const path={medium:'ink',dark:.5,path:[[0,1],[2,1]],outline:[[[0,0],[2,0],[2,2],[0,2]]]};
  const field=new Float32Array(50*30);
  layVectors({strokes:[path]},field,50,30,.1,d=>d,{each:(s,n,indices)=>{path.deposited={width:50,height:30,mm:.1,indices};}});
  const dot={radiusMm:.2,points:[[.5,.5,1],[1.5,.5,1]]};
  const end={radiusMm:.2,points:[[1,1,1],[4,1,1]]};
  const make=()=>[{shapes:[{_valuePlan:{id:'marks',stage:4,strokes:[dot,end]}}]}];
  assert.deepEqual(creditExecutedInk(make(),[],50,30,.1),[]);
  const layers=make(),done=creditExecutedInk(layers,[path],50,30,.1);
  assert.equal(done.length,1);
  assert.deepEqual(layers[0].shapes[0]._valuePlan.strokes,[end]);
  assert.ok(layers[0].shapes[0].area>0);
});

test('booked delivery uses deposited pigment amounts and reads damp undercoat only at actual contact',()=>{
  const before=[Float32Array.of(.2,0,3,0)],after=[Float32Array.of(.5,0,2,0)];
  const r=deliveryRecord('wash',before,after);
  assert.deepEqual([...r.cells],[0,2]);
  assert.ok(Math.abs(r.deposits[0][0]-.3)<1e-6);
  assert.equal(r.deposits[0][1],-1,'lifting is measured, not credited as delivery');
  const u=measuredUndercoat(after,Uint8Array.of(1,1,0,0));
  assert.deepEqual(u,{underShare:.5,underFilm:.5,mix:[.25]});
  assert.equal(before[0][0],Math.fround(.2));
});

test('partial fine-grid ink cannot satisfy whole coarse paint cells',()=>{
  const w=32,h=24,mm=.25,stroke={radiusMm:.4,points:[[1,1,.8],[6,1,.8]]};
  const contact=strokeFootprint([stroke],w,h,mm),indices=[];
  for(let q=0;q<contact.length;q++)if(contact[q])indices.push(2*Math.floor(q/w)*(2*w)+2*(q%w));
  const receipt={medium:'ink',dark:.5,path:[[1,1],[6,1]],outline:[[[0,0],[8,0],[8,6],[0,6]]],deposited:{width:2*w,height:2*h,mm:mm/2,indices}};
  const layers=[{shapes:[{_valuePlan:{id:'not-filled',stage:4,strokes:[stroke]}}]}];
  assert.deepEqual(creditExecutedInk(layers,[receipt],w,h,mm),[]);
  assert.deepEqual(layers[0].shapes[0]._valuePlan.strokes,[stroke],'the still-unpainted part must execute');
});

test('wash balance distinguishes delivered pigment, transport, and regional coverage', async () => {
  const { washDelivery } = await import('./execution-delivery.mjs');
  // Existing pigment moves out of the left cell while new paint is laid on the right.
  const r = washDelivery([Float32Array.of(2,0,0,0)],[Float32Array.of(1,3,1,0)],Uint8Array.of(1,1,0,0),[2],{width:2});
  assert.deepEqual(r.commandedPigment,[4]);
  assert.deepEqual(r.netSheetPigment,[3]);
  assert.deepEqual(r.netFootprintPigment,[2]);
  assert.deepEqual(r.pigmentOutsideFootprint,[1]);
  assert.equal(r.coveredCells,2);assert.equal(r.increasedCells,1);
});

test('a clean section brush pickup converts reservoir mass into sheet units at nonreference density',async()=>{
 const {makePaper}=await import('../../physics/paper.mjs'),{createSheet,deposit,thicknessTotals}=await import('../../physics/sheet.mjs');
 const {createBrush,dip,stroke,thirsty}=await import('../../physics/brush.mjs'),{measureBrush}=await import('../washes/wetdry.mjs');
 const {REF_MM,kappaOf}=await import('../../physics/tuft-section.mjs');
 const mm=2*REF_MM,s=createSheet(makePaper(60,36,{mmPerCell:mm,seed:9}),[{K:[1,1,1],S:[0,0,0]}]);
 for(let y=10;y<26;y++)for(let x=4;x<56;x++)deposit(s,y*60+x,.2,[.08]);
 const b=createBrush({model:'section',radius:4,bristles:12,capacity:100,belly:12,feed:.4,give:.9,wetMix:.85});
 dip(b,{water:.08,conc:[0]});thirsty(b,{water:.08});
 const before=thicknessTotals(s)[0],brushBefore=measureBrush(b).pigmentMass[0];
 stroke(b,s,[{x:8,y:18,r:4,p:1},{x:51,y:18,r:4,p:1}]);
 const removed=before-thicknessTotals(s)[0],picked=measureBrush(b).pigmentMass[0]-brushBefore;
 assert.ok(removed>0);assert.ok(Math.abs(removed-picked*kappaOf(b,mm)/(mm*mm))<1e-4);
});
