import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareWetBed, chargeBedPoints, hasWetBedInterior } from './wet-steps.mjs';

test('a filament is a brush touch; a bed has water beside its interior', () => {
  assert.equal(hasWetBedInterior([11, 22, 33, 44, 45, 46], 10), false);
  assert.equal(hasWetBedInterior([12, 21, 22, 23, 32], 10), true);
  assert.equal(hasWetBedInterior([10, 9, 11, 0, 20], 10), false, 'rows do not wrap');
});

// a bed the clean brush wets to glossy, the pickup takes to damp: the order and the brushes the sheet uses
test('without a physical clock the wet-bed helper can still pick up excess water', () => {
  const calls = []; let bed = { moistShare: 0, waterP50: 0, waterMax: 0, saturationMax: 0 };
  const out = prepareWetBed({
    settings: { radius: 9, loadWater: 123, depositDepth: 0.2, wetMix: 0.85 }, bristles: 18, seed: 911, pigments: 3, target: 'sheet', points: ['p'], prepOpts: { lift: false },
    observe: () => bed, gate: () => ({ saturationMax: 0 }),
    createBrush: o => ({ o }), dip: (b, d) => calls.push(`dip ${d.water} [${d.conc}] depth ${b.o.depositDepth} load ${b.o.loadWater} bridge ${b.o.bridge}`),
    thirsty: (_b, t) => calls.push(`thirsty ${t.water}`),
    stroke: (b, target, points) => { calls.push(`stroke ${target}`); bed = b.o.depositDepth === 0 && calls.some(c => c.startsWith('thirsty')) ? { moistShare: 1, waterP50: 0.1 } : { moistShare: 1, waterP50: 0.4 }; },
  });
  assert.deepEqual(calls, ['dip 0.55 [0,0,0] depth 0 load 123 bridge 0', 'stroke sheet', 'dip 0.08 [0,0,0] depth 0 load 123 bridge 0', 'thirsty 0.08', 'stroke sheet']);
  assert.equal(out.paper.waterP50, 0.1);
});

test('repeated prewet passes increase clean-water load so deep cold-press pits bridge', () => {
  const dips = []; let passes = 0;
  const out = prepareWetBed({
    settings: { radius: 9 }, bristles: 18, seed: 911, pigments: 1, target: 'sheet', points: ['p'], prepOpts: { lift: false },
    observe: () => ({ moistShare: passes >= 3 ? 0.85 : 0.6, waterP50: 0.08, waterMax: 0.12, saturationMax: 0.1 }),
    gate: () => ({ saturationMax: 0.1 }), advance: () => {},
    createBrush: o => ({ o }), dip: (_b, d) => dips.push(+d.water.toFixed(2)), thirsty: () => {},
    stroke: () => { passes++; },
  });
  assert.deepEqual(dips, [0.55, 0.7, 0.85]);
  assert.equal(out.paper.moistShare, 0.85);
});

// The numeric sheet callback is exercised directly, as the recorder tests exercise renderRaw.
// This is a synthetic observed-state/contact-domain regression, not replay of a saved physical sheet.
const callerSource = (await import('node:fs')).readFileSync(new URL('./stages/sheet.mjs', import.meta.url), 'utf8');
const numericCaller = callerSource.slice(callerSource.indexOf('const stroke=(b,target,points,options)=>{'), callerSource.indexOf(' if(!ctx.AREA_PLAN){', callerSource.indexOf('const stroke=(b,target,points,options)=>{')));
const sourceLine = marker => { const start=numericCaller.indexOf(marker); assert.ok(start>=0,marker); return numericCaller.slice(start,numericCaller.indexOf('\n',start)); };
const { measurePaper } = await import('../planner/washes/wetdry.mjs');
const { layIntoWetBed } = await import('./wet-steps.mjs');
const { resetChecks, setStrict } = await import('../physics/checks.mjs');
function domainFixture(freshCount=34){
 const cells=Array.from({length:100},(_,i)=>i),freshCells=cells.slice(0,freshCount);
 const target={w:10,h:10,n:100,W:Float32Array.from(cells,i=>i<freshCount?.09:.23),s:new Float32Array(100),paper:{capacity:new Float32Array(100).fill(1)}};
 const waitStart=numericCaller.indexOf('const observeWet='),waitBinding=numericCaller.slice(waitStart,numericCaller.indexOf(';',waitStart)+1);
 const observe=new Function('measurePaper','target','SPEED_PAPER','getObservationCells',waitBinding+'return observeWet;')(measurePaper,target,false,()=>cells);
 const prepare=read=>prepareWetBed({
  settings:{radius:9},bristles:18,seed:911,pigments:1,target,points:[{x:5,y:5,r:9,p:1}],prepOpts:{lift:false},
  observe:read,gate:()=>measurePaper(target,cells,false,{stats:'gate'}),
  createBrush:o=>({o}),dip:()=>{},thirsty:b=>{b.pickup=true;},
  // Scripted clean-water actions isolate the observation contract; they are not new brush physics.
  stroke:b=>{for(const i of cells)target.W[i]=b.pickup?Math.min(target.W[i],.1):Math.max(target.W[i],.09);},
  advance:()=>{for(const i of cells)target.W[i]=Math.min(target.W[i],.1);}
 });
 const wait=()=>layIntoWetBed({paper:observe(),observe,O:{},step:()=>{
  for(const i of cells)target.W[i]=Math.max(0,target.W[i]-(i<freshCount?.001:.0005));
 }});
 const bound=new Function('measurePaper','target','freshCells','cells','SPEED_PAPER','getObservationCells',sourceLine('const observeBed=')+';return observeBed;')(measurePaper,target,freshCells,cells,false,()=>cells);
 return {cells,freshCells,target,observe,prepare,wait,bound};
}
test('numeric wet-bed preparation measures the same allowed contact as strict admission, including glossy overlap',()=>{
 resetChecks();setStrict(true);
 try{
  const old=domainFixture();
  const prepared=old.prepare(()=>measurePaper(old.target,old.freshCells,false,{uniform:false}));
  assert.equal(prepared.paper.cells,34);assert.equal(prepared.actions.length,0,'fresh-only bed already passes preparation');
  assert.ok(prepared.paper.moistShare>=.7&&prepared.paper.waterP50<=.15);
  assert.throws(old.wait,/wet wash laid on uneven paper/,'waiting for glossy overlap dries the fresh portion too far');
  const actual=domainFixture(),ready=actual.prepare(actual.bound);
  assert.equal(ready.paper.cells,100,'actual caller must prepare the entire allowed contact');
  assert.deepEqual(ready.actions.map(a=>a.operation),['wait for ordinary absorption and evaporation']);
  const admitted=actual.wait();assert.equal(admitted.wetWaits,0);
  assert.ok(admitted.paper.moistShare>=.7&&admitted.paper.waterP50<=.15,'unchanged strict admission');
 }finally{resetChecks();}
});
test('numeric all-fresh preparation and into-own-wash exemption remain unchanged',()=>{
 const all=domainFixture(100),ready=all.prepare(all.bound);
 assert.equal(ready.paper.cells,100);assert.equal(ready.actions.length,0);assert.equal(all.wait().wetWaits,0);
 const ownBinding=sourceLine('const intoOwnWash=');
 const prepCondition=sourceLine('if(paint&&!intoOwnWash&&ownBed&&').split('{')[0].slice(3,-1);
 const admitted=new Function('freshCells','cells','paint','ownBed','ctx',ownBinding+';return '+prepCondition+';');
 assert.equal(admitted(new Array(29),new Array(100),true,true,{VALUE_ACTIVE:{move:'wet on wet'}}),false,'existing own-wash contact exemption');
 assert.equal(admitted(new Array(34),new Array(100),true,true,{VALUE_ACTIVE:{move:'wet on wet'}}),true,'existing fresh-contact threshold is not changed');
 assert.equal(admitted([],new Array(100),true,true,{VALUE_ACTIVE:{move:'wet on wet',markEdge:{edge:'soft'}}}),true,'a soft accent measures the current damp bed even over previously painted cells');
});


test('a soft point charge wets its bed with the belly and preserves lifted connectors', () => {
  const points = [{ x: 1, y: 2, r: 3, p: .02 }, { x: 2, y: 2, r: 3, p: .6 }, { x: 3, y: 2, r: 3, p: 0 }];
  const bed = chargeBedPoints(points);
  assert.deepEqual(bed.map(p => p.p), [1, 1, 0]);
  assert.deepEqual(bed.map(({ p, ...q }) => q), points.map(({ p, ...q }) => q));
  assert.equal(points[0].p, .02);
});

import {makePaper} from '../physics/paper.mjs';
import {createSheet,step,deposit,thicknessTotals,DEFAULTS} from '../physics/sheet.mjs';
import {createBrush,dip,stroke,thirsty,candidateContact} from '../physics/brush.mjs';
test('an unpaintable point reports the missing bed instead of extending water into its neighbours', () => {
for(const angle of [0,Math.PI/4,Math.PI/2,3*Math.PI/4]){
 const sheet=createSheet(makePaper(32,32,{seed:9,mmPerCell:.26,coldPress:{mmPerCell:.26}}),[{K:[.2,.3,.4],S:[.1,.1,.1]}]);
 const settings={model:'section',radius:1.5,bristles:12,capacity:100,belly:12,feed:.4,give:.9,free:.4,film:.25,splay:.02,stiffness:8,wetMix:.85};
 const b=createBrush(settings);dip(b,{water:.58,conc:[.1]});
 const points=[{x:15.1,y:15.1,r:1.5,p:.02},{x:15.1+.3*Math.cos(angle),y:15.1+.3*Math.sin(angle),r:1.5,p:.02}];
 const contact=candidateContact(b,sheet,points,{upright:false,neighborRadius:0,includeTouched:false}); const cells=contact.cells.filter(i=>contact.primaryMask[i]);
 const observe=()=>measurePaper(sheet,cells,true,{uniform:false});
 const got=prepareWetBed({settings,bristles:12,seed:911,pigments:1,target:sheet,points:chargeBedPoints(points),prepOpts:{upright:false,lift:false,spacing:.7},observe,gate:observe,advance:()=>step(sheet,{dt:.1}),createBrush,dip,thirsty,stroke});
 assert.ok(cells.length <= 4, 'a point, rather than a wash');
 if(got.paper.moistShare<.7)assert.ok(got.adaptation,'an unresolved bed is an explicit material answer');
 else assert.ok(got.paper.waterP50<=.15,'a ready bed still passes the unchanged admission');
}

});

test('ordinary tapered bed preparation preserves every submitted pressure and endpoint',()=>{
 const points=[{x:3,y:5,r:4,p:.08},{x:13,y:5,r:4,p:.4},{x:17,y:5,r:4,p:.08}],calls=[];
 let wet=false;
 const observe=()=>({cells:20,moistShare:wet?1:0,waterP50:wet?.1:0,saturationMax:wet?.8:0});
 prepareWetBed({settings:{radius:4},bristles:12,seed:1,pigments:1,target:{},points,prepOpts:{},
   observe,gate:observe,advance:()=>{},createBrush:o=>o,dip:()=>{},thirsty:()=>{},stroke:(_b,_s,path)=>{calls.push(path);wet=true;}});
 assert.deepEqual(calls,[points]);
});

test('waiting for a painted bed to lose its shine retains its pigment instead of picking it up',()=>{
 const sheet=createSheet(makePaper(72,40,{seed:9,mmPerCell:.26,coldPress:{mmPerCell:.26}}),[{K:[.4,.5,.8],S:[.02,.02,.02],rho:.05,omega:1.4,gamma:0}]);
 for(let i=0;i<sheet.n;i++)deposit(sheet,i,.3,[.3]);
 const settings={model:'section',radius:5,bristles:12,capacity:100,belly:12,feed:.4,give:.9,free:.4,film:.25,wetMix:.85,bridge:.98,bridgeSoft:3};
 const points=[{x:10,y:18,r:5,p:.7},{x:60,y:18,r:5,p:.7}],b=createBrush(settings);dip(b,{water:.88,conc:[1]});
 const c=candidateContact(b,sheet,points,{upright:false}),cells=c.cells.filter(i=>c.primaryMask[i]);
 const observe=()=>measurePaper(sheet,cells,true,{uniform:false}),before=thicknessTotals(sheet)[0];let pickups=0;
 const r=prepareWetBed({settings,bristles:12,seed:911,pigments:1,target:sheet,points,prepOpts:{upright:false,lift:false},observe,gate:observe,
  advance:()=>step(sheet,{...DEFAULTS,dt:2}),createBrush,dip,thirsty:(...args)=>{pickups++;return thirsty(...args);},stroke});
 assert.equal(pickups,0);assert.ok(r.actions.some(a=>a.operation==='wait for ordinary absorption and evaporation'));
 assert.ok(r.paper.moistShare>=.7&&r.paper.waterP50<=.15);
 assert.ok(Math.abs(thicknessTotals(sheet)[0]-before)<1e-3);
});
