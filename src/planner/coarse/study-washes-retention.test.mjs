import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { planStudyWashes } from './study-washes.mjs';
import { strokeFootprint } from '../washes/wash-coverage.mjs';
import { weigh } from '../../../prepare/vision/weigh-drawing.mjs';
import { loadStructuralVectors } from '../drawing/structural-guide.mjs';
import { layVectors } from '../drawing/ink-vectors.mjs';
import { makePaper } from '../../physics/paper.mjs';
import { createSheet, thickness, dry } from '../../physics/sheet.mjs';
import { createBrush, dip, stroke } from '../../physics/brush.mjs';

const pigment = {K:[.35,.49,.66],S:[.06,.025,.014],rho:.05,omega:1.4,gamma:.15};

test('retention: distinct study darks and submitted drawing strokes deposit real pigment on paper while one wash carries nearby faint variations', async () => {
  const w=64,h=48,mm=.125,pn=w*h, rgb=new Uint8ClampedArray(pn*3);
  for(let q=0;q<pn;q++) rgb.set([215,195,165],q*3);
  const dot=10*w+10, tint=10*w+30, dark=30*w+40, faint=30*w+10;
  rgb.set([50,45,40],dot*3);
  rgb.set([250,245,237],tint*3);
  rgb.set([45,35,30],dark*3);
  rgb.set([211,192,164],faint*3);
  for(let x=15;x<30;x++) rgb.set([80,70,60],(20*w+x)*3);
  const log=console.log; console.log=()=>{};
  let plan;
  try {
    plan=planStudyWashes({k:1,w,h,studies:[{rgb,fineRgb:rgb,fineW:w,fineH:h,file:'synthetic'}],
      pigments:[pigment],paperRGB:[255,255,255],sheetWidthMm:w*mm,washBrushMm:.8,washKitMm:[.8,1.4,3]});
  } finally {console.log=log;}
  // Verify distinct dark accents deposit real pigment attributable to accent strokes (not merely the pale ground wash).
  const cleanGround=Array.from({length:100},(_,i)=>(4+Math.floor(i/10))*w+(45+i%10));
  const required=[
    { label:'dark dot', cells:[dot] },
    { label:'dark accent', cells:[dark] },
    { label:'dark bar', cells:Array.from({length:15},(_,i)=>20*w+15+i) },
  ];
  const fullSheet=createSheet(makePaper(w,h,{mmPerCell:mm,seed:9}),[pigment]);
  const groundOnlySheet=createSheet(makePaper(w,h,{mmPerCell:mm,seed:9}),[pigment]);
  const accentSheet=createSheet(makePaper(w,h,{mmPerCell:mm,seed:9}),[pigment]);
  const paintCommand=(targetSheet,passage,command)=>{
    const radius=command.radiusMm/mm;
    const brush=createBrush({model:'section',radius,variety:0,capacity:100,belly:12,feed:.4,give:.9,free:.4,film:.25,bridge:.78});
    const conc=Math.max(0.02,passage.plannedPigmentMass/Math.max(1,passage.area));
    dip(brush,{water:(command.waterLoad??passage.load.water)*(command.water??1),conc:[conc]});
    stroke(brush,targetSheet,command.points.map(p=>({x:p[0]/mm,y:p[1]/mm,p:p[2]??1,r:radius*(p[4]??1)})));
  };
  const isAccentPassage=passage=>passage.colour[0]<150;
  for(const passage of plan.instructions) {
    for(const command of passage.strokes) {
      assert.ok(strokeFootprint([command],w,h,mm).some(Boolean),`passage ${passage.id} stroke has positive sheet contact`);
      paintCommand(fullSheet,passage,command);
      if(isAccentPassage(passage)) paintCommand(accentSheet,passage,command);
      else paintCommand(groundOnlySheet,passage,command);
    }
    dry(fullSheet,30000);
    if(isAccentPassage(passage)) dry(accentSheet,30000);
    else dry(groundOnlySheet,30000);
  }
  const fullFilm=thickness(fullSheet)[0], groundOnlyFilm=thickness(groundOnlySheet)[0], accentFilm=thickness(accentSheet)[0];
  const mean=(film,cells)=>cells.reduce((s,q)=>s+film[q],0)/cells.length;
  const groundStrength=Math.max(...plan.instructions.filter(p=>!isAccentPassage(p)).map(p=>p.plannedPigmentMass/Math.max(1,p.area)));
  assert.ok(mean(groundOnlyFilm,cleanGround)>0,'ground wash deposits nonzero pigment on clean ground');
  assert.equal(mean(accentFilm,cleanGround),0,'dark accent strokes stay off clean ground away from accents');
  for(const req of required) {
    const accentHits=[];
    for(const passage of plan.instructions) {
      if(!isAccentPassage(passage)) continue;
      for(const [index,command] of passage.strokes.entries()) {
        const contact=strokeFootprint([command],w,h,mm);
        if(req.cells.some(q=>contact[q])) accentHits.push({passage,command,index});
      }
    }
    assert.ok(accentHits.length>0,`${req.label} has an executed dark accent stroke covering its geometry`);
    assert.ok(accentHits.some(({passage})=>passage.plannedPigmentMass/Math.max(1,passage.area)>groundStrength*2),
      `${req.label} planned dark strength exceeds the pale ground wash`);
    const accentDelivered=mean(accentFilm,req.cells);
    assert.ok(accentDelivered>0,`${req.label} receives nonzero pigment deposit attributable to its accent stroke`);
    assert.ok(mean(fullFilm,req.cells)>mean(groundOnlyFilm,req.cells),
      `${req.label} deposit (${mean(fullFilm,req.cells).toFixed(4)}) exceeds ground-only deposit (${mean(groundOnlyFilm,req.cells).toFixed(4)})`);
  }

  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'retention-drawing-'));
  try {
    const strokes=[
      {seq:0,path:[[1,1]],widths:[.12],outline:[[[.94,.94],[1.06,.94],[1.06,1.06],[.94,1.06]]]},
      {seq:1,path:[[2,1],[2.03,1]],widths:[.12,.12],outline:[[[1.94,.94],[2.09,.94],[2.09,1.06],[1.94,1.06]]]},
      {seq:2,path:[[1,3],[6,3]],widths:[.12,.12],outline:[[[1,2.94],[6,2.94],[6,3.06],[1,3.06]]]},
    ].map(s=>({...s,medium:'ink',part:'small',dark:.4,fitDark:.4}));
    const weighed=weigh({sheetMm:w*mm,heightMm:h*mm,strokes},{kind:'ink',share:1,why:[]},{sheetMm:w*mm,heightMm:h*mm});
    // The production loader requires explicit provenance for a weighed drawing.
    fs.writeFileSync(path.join(dir,'drawing-vectors.json'),JSON.stringify({...weighed,structuralSource:'original-vectors.json'}));
    fs.writeFileSync(path.join(dir,'original-vectors.json'),JSON.stringify({strokes}));
    const {drawingDoc}=loadStructuralVectors('drawing',dir), executed=[];
    const field=new Float32Array(pn);
    layVectors(drawingDoc,field,w,h,mm,d=>d,{each:(s,cells,indices)=>{assert.ok(cells>0,`drawing ${s.seq} deposits ink`);executed.push({...s,deposited:{width:w,height:h,mm,indices}});}});
    assert.equal(executed.length,strokes.length);
    const {executedInkCredit}=await import('../drawing/structural-guide.mjs');
    assert.ok(executedInkCredit(executed,w,h,mm).some(Boolean));
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});

test('retention: every wash books only its final brush footprint and reports its unresolved area', () => {
  const w=96,h=64,mm=.25,rgb=new Uint8ClampedArray(w*h*3).fill(255);
  for(let y=0;y<h;y++) for(let x=0;x<w;x++) {
    if(x>=8&&x<86&&y>=8+x*.1&&y<45+x*.1) rgb.set([185,170,145],(y*w+x)*3);
  }
  const log=console.log;console.log=()=>{};
  let p;
  try {p=planStudyWashes({k:1,w,h,studies:[{rgb,file:'slanted synthetic',read:{join:7}}],
    pigments:[pigment],paperRGB:[255,255,255],sheetWidthMm:w*mm,washBrushMm:1.4,washKitMm:[1.4,3,5]});}
  finally {console.log=log;}
  assert.ok(p.instructions.length>0);
  const washKitMm=[1.4,3,5], detailKitMm=[0.4,0.8,1.4,2.4,4,6.5,10];
  for(const sh of p.layers.flatMap(l=>l.shapes)) {
    const intent=sh._valuePlan, contact=strokeFootprint(intent.strokes,w,h,mm);
    assert.deepEqual(sh.mask,contact,'the inventory cannot credit a polygon the brush missed');
    assert.equal(sh.area,contact.reduce((a,v)=>a+v,0));
    assert.equal(intent.unresolvedAreaMm2,intent.unresolvedCells.length*mm*mm);
    const allowedKit=intent.kind==='strokes'?detailKitMm:washKitMm;
    assert.ok(intent.strokes.every(s=>allowedKit.some(d=>Math.abs(s.radiusMm*2-d)<1e-3)),
      `every ${intent.kind} stroke diameter must belong to its declared kit ${allowedKit.join(',')}`);
  }
  assert.equal(p.summary.wedgeFills,0,'there is one fill planner, with no outer repair pass');
});
