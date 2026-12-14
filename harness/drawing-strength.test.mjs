import test from 'node:test';
import assert from 'node:assert/strict';
import {strengthFor,opticalRamp,sourceInkStrength,sourceDrawingStrength,drawingStrengthAnswer} from './drawing-strength.mjs';

test('a prepared graphite core uses graphite optics while an unmeasured lay-in keeps its load',()=>{
 const observed={...doc(.5).strokes[0],seq:1,medium:'graphite',dark:.1,sourceLine:{L:60}};
 const unmeasured={...observed,seq:2,sourceLine:undefined};
 const out=sourceDrawingStrength([observed,unmeasured],{kind:'ink',profile:'sepia-ink',paperRGB:[248,245,215],width:1200,height:900,sheetMm:120});
 assert.ok(Math.abs(out.strokes[0].sourceStrength.predictedOpeningL-60)<1e-6);
 assert.equal(out.strokes[0].medium,'graphite');
 assert.equal(out.strokes[1],unmeasured);
 assert.equal(out.measured,1);
 assert.deepEqual(sourceDrawingStrength([observed],{contrast:0}),{strokes:[observed],measured:0,limited:[]});
});

test('measured brown pen cores keep their opening value while graphite and unmeasured strokes retain their load',()=>{
 const base={...doc(.5).strokes[0],dark:.2,medium:'ink',sourceLine:{L:44.2}};
 const pencil={...base,seq:1,medium:'graphite',dark:.1},unmeasured={...base,seq:2,sourceLine:undefined};
 const r=sourceInkStrength([base,pencil,unmeasured],{profile:'sepia-ink',paperRGB:[248,245,215],width:1200,height:900,sheetMm:120});
 assert.ok(r.strokes[0].dark>.2);
 assert.ok(Math.abs(r.strokes[0].sourceStrength.predictedOpeningL-44.2)<1e-6);
 assert.equal(r.strokes[1],pencil);assert.equal(r.strokes[2],unmeasured);
 assert.equal(r.measured,1);assert.deepEqual(r.limited,[]);
 const pale=sourceInkStrength([{...base,dark:.9,sourceLine:{L:75}}],{profile:'sepia-ink',paperRGB:[248,245,215],width:1200,height:900,sheetMm:120});
 assert.ok(pale.strokes[0].dark<.9,'measured pale ink is not forced to the aggregate dark load');
 assert.ok(Math.abs(pale.strokes[0].sourceStrength.predictedOpeningL-75)<1e-6);
});
import {layVectors} from '../src/planner/drawing/ink-vectors.mjs';
const doc=width=>({sheetMm:120,heightMm:90,strokes:[{seq:0,fitDark:.5,dark:.5,path:[[10,20],[100,20]],outline:[[[10,20-width/2],[100,20-width/2],[100,20+width/2],[10,20+width/2]]]}]});

test('the sheet gets done, adapted or cannot with measured capability; malformed requests still fail', () => {
 const request={kind:'ink',inkProfile:'black-ink',contrast:12},options={long:120,nativeWidth:120};
 assert.equal(drawingStrengthAnswer(doc(1),request,options).status,'done');
 const limited=drawingStrengthAnswer(doc(.5),{...request,contrast:90},options);
 assert.equal(limited.status,'adapted');
 assert.ok(limited.predictedContrast>0&&limited.shortfall>0&&limited.share>0);
 assert.match(limited.reason,/cannot be resolved/);
 const absent=drawingStrengthAnswer({...doc(1),strokes:[]},request,options);
 assert.equal(absent.status,'cannot');assert.equal(absent.share,0);
 assert.throws(()=>drawingStrengthAnswer(doc(1),{...request,contrast:NaN},options),/finite nonnegative/);
});
test('the physical strength inverse reaches the origin and increases with contrast, in both materials',()=>{
 for(const [kind,inkProfile] of [['pencil',null],['ink','sepia-ink'],['ink','black-ink']]) {
  let prior=-1;
  for(const contrast of [0,.001,2,10.7,20,30]){
   const r=strengthFor(doc(1),{kind,inkProfile,contrast},{long:360});
   assert.ok(r.share>prior);prior=r.share;
   assert.ok(Math.abs(r.predictedContrast-contrast)<.01);
   if(contrast===0)assert.equal(r.share,0);
  }
 }
});
test('partial coverage predicts a stronger load for a thinner footprint; fitted darkness is not a physical gain',()=>{
 const d={kind:'pencil',contrast:10.7},a=strengthFor(doc(.15),d,{long:360}),b=strengthFor(doc(.5),d,{long:360});
 assert.ok(a.share>b.share*1.5);
 const dark=doc(.5);dark.strokes[0].fitDark=1;
 assert.ok(Math.abs(strengthFor(dark,d,{long:360}).share*2-b.share)<.001);
 const curve=opticalRamp('graphite-HB',[220,210,190]);assert.ok(curve(.3)<curve(.1));
});
test('native subcell widening is included rather than asking for excess graphite to compensate twice',()=>{
 const d={kind:'pencil',contrast:10.7};
 const coarse=strengthFor(doc(.15),d,{long:360,nativeWidth:360}),fine=strengthFor(doc(.15),d,{long:360,nativeWidth:1440});
 assert.ok(coarse.share<fine.share,'the coarse pen already widens its subcell line: it needs less fitted darkness');
 for(const width of [360,720,1440]){let last=-1;for(const contrast of [0,2,10.7,15]){const s=strengthFor(doc(.15),{...d,contrast},{long:360,nativeWidth:width});assert.ok(s.share>last);last=s.share;assert.ok(Math.abs(s.predictedContrast-contrast)<.001);}}
});

test('the first attainable crossing is found before a non-monotonic contrast peak (Astra h36 regression)',()=>{
 const rect=(seq,dark,x0,y0,x1,y1)=>({seq,fitDark:dark,dark,fill:true,outline:[[[x0,y0],[x1,y0],[x1,y1],[x0,y1]]]});
 // Unit coverage: G=.6 on the core, O(G)=.3 on the surrounding stroke.
 const drawing={sheetMm:120,heightMm:90,strokes:[rect(0,.3,0,0,120,90),rect(1,.6,10,44,110,45)]};
 const curve=opticalRamp('black-ink',[139,137,129]);
 const response=s=>curve(Math.min(.9,.3*s))-curve(Math.min(.9,.6*s));
 assert.ok(response(1)<27.35&&response(1.5)>27.35&&response(2)<27.35);
 const r=strengthFor(drawing,{kind:'ink',inkProfile:'black-ink',contrast:27.35},{long:120,nativeWidth:120,paperRGB:[139,137,129]});
 assert.ok(r.share>1&&r.share<1.5,'choose the ascending crossing, before the peak');
 assert.ok(Math.abs(r.predictedContrast-27.35)<.0001);
 assert.ok(Math.abs(response(r.share)-27.35)<.0001);
});

test('stroke darkness caps before half-cell coverage, matching actual native deposition',()=>{
 const drawing={sheetMm:120,heightMm:90,strokes:[{seq:0,fitDark:1,dark:1,fill:true,outline:[[[10,44],[110,44],[110,44.5],[10,44.5]]]}]};
 const field=new Float32Array(120*90);
 layVectors({...drawing,strokes:drawing.strokes.map(s=>({...s,dark:Math.min(.9,s.fitDark*2)}))},field,120,90,1,d=>d);
 assert.ok(Math.abs(Math.max(...field)-.45)<1e-7,'the painter deposits .5 × .9 at strength 2');
 const curve=opticalRamp('black-ink'),maximum=curve(0)-curve(Math.max(...field));
 const r=strengthFor(drawing,{kind:'ink',inkProfile:'black-ink',contrast:maximum-.001},{long:120,nativeWidth:120});
 assert.ok(r.share>.89&&r.share<.9);
 assert.ok(Math.abs(r.predictedContrast-(maximum-.001))<.0001);
 assert.throws(()=>strengthFor(drawing,{kind:'ink',inkProfile:'black-ink',contrast:maximum+1},{long:120,nativeWidth:120}),/cannot be resolved/);
});

test('zero contrast needs no resolved footprint and small positive requests retain a positive dose',()=>{
 for(const [kind,inkProfile] of [['pencil',null],['ink','black-ink']]) {
  const empty=strengthFor({...doc(1),strokes:[]},{kind,inkProfile,contrast:0},{long:120});
  assert.equal(empty.share,0);assert.equal(empty.predictedContrast,0);
  const tiny=strengthFor(doc(1),{kind,inkProfile,contrast:1e-7},{long:120});
  assert.ok(tiny.share>0&&tiny.share<1e-4);
  assert.ok(Math.abs(tiny.predictedContrast-1e-7)<1e-10);
 }
});


test('calibration accounts for --inkfill on marked fills so predicted L* matches deposited L*',()=>{
 const fillDoc={sheetMm:120,heightMm:90,fills:'marked',strokes:[{seq:0,fitDark:.5,dark:.5,fill:true,outline:[[[20,40],[100,40],[100,50],[20,50]]]}]};
 const s=strengthFor(fillDoc,{kind:'ink',inkProfile:'black-ink',contrast:12},{long:120,nativeWidth:120,fill:.25});
 assert.ok(Math.abs(s.predictedContrast-12)<.01);
 const field=new Float32Array(120*90);
 layVectors({...fillDoc,strokes:fillDoc.strokes.map(q=>({...q,dark:Math.min(.9,q.fitDark*s.share)}))},field,120,90,1,d=>d,{fill:.25});
 const curve=opticalRamp('black-ink');
 const deposited=curve(0)-curve(field[45*120+60]);
 assert.ok(Math.abs(deposited-12)<.01,`deposited ${deposited.toFixed(4)} L* must match predicted 12 L* under --inkfill 0.25`);
 assert.throws(()=>strengthFor(fillDoc,{kind:'ink',inkProfile:'black-ink',contrast:25},{long:120,nativeWidth:120,fill:.25}),/cannot be resolved/);
});


test('background-limited shortfall within maxShortfall caps loudly with metadata while bare paper and larger shortfalls still throw',()=>{
 const halfCell={sheetMm:120,heightMm:90,strokes:[{seq:0,fitDark:1,dark:1,fill:true,outline:[[[10,44],[110,44],[110,44.5],[10,44.5]]]}]};
 const darkBg={width:2,height:2,data:Uint8Array.from([117,112,107,117,112,107,117,112,107,117,112,107])};
 const bareBg={width:2,height:2,data:Uint8Array.from([252,251,248,252,251,248,252,251,248,252,251,248])};
 const darkCurve=opticalRamp('black-ink',[117,112,107]),darkMax=darkCurve(0)-darkCurve(.45);
 const bareCurve=opticalRamp('black-ink',[252,251,248]),bareMax=bareCurve(0)-bareCurve(.45);
 // Small background-limited shortfall (1.5 L* <= 2 L*): caps cleanly when maxShortfall=2
 const capped=strengthFor(halfCell,{kind:'ink',inkProfile:'black-ink',contrast:darkMax+1.5},{long:120,nativeWidth:120,background:darkBg,maxShortfall:2});
 assert.ok(capped.capped,'background-limited shortfall within 2 L* records capped metadata');
 assert.ok(Math.abs(capped.capped.requested-(darkMax+1.5))<1e-6);
 assert.ok(Math.abs(capped.capped.attained-darkMax)<.05);
 assert.ok(capped.capped.shortfall>1.4&&capped.capped.shortfall<=2);
 assert.equal(capped.capped.maxShortfall,2);
 // Without maxShortfall (default 0): still throws strictly
 assert.throws(()=>strengthFor(halfCell,{kind:'ink',inkProfile:'black-ink',contrast:darkMax+1.5},{long:120,nativeWidth:120,background:darkBg}),/cannot be resolved/);
 // Larger background-limited shortfall (3 L* > 2 L*): still throws strictly
 assert.throws(()=>strengthFor(halfCell,{kind:'ink',inkProfile:'black-ink',contrast:darkMax+3},{long:120,nativeWidth:120,background:darkBg,maxShortfall:2}),/cannot be resolved/);
 // Bare paper (not background-limited): even a small 1 L* shortfall still throws strictly
 assert.throws(()=>strengthFor(halfCell,{kind:'ink',inkProfile:'black-ink',contrast:bareMax+1},{long:120,nativeWidth:120,background:bareBg,maxShortfall:2}),/cannot be resolved/);
});

test('deferred strength path respects maxShare cap on faint pencil draws without resolved support',()=>{
 const faint={sheetMm:120,heightMm:90,strokes:[{seq:0,fitDark:.005,dark:.005,path:[[10,20],[100,20]],outline:[[[10,19.95],[100,19.95],[100,20.05],[10,20.05]]]}]};
 const r=strengthFor(faint,{kind:'pencil',inkProfile:null,contrast:6},{long:120,allowDeferred:true,maxShare:.75});
 assert.equal(r.deferred,true);
 assert.equal(r.share,.75);
 const uncapped=strengthFor(faint,{kind:'pencil',inkProfile:null,contrast:6},{long:120,allowDeferred:true});
 assert.equal(uncapped.deferred,true);
 assert.equal(uncapped.share,1);
});
