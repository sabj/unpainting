import {loadPhysical, splitLoads} from '../planner/config/brushes.mjs';
import {scriptStrokePaths} from '../planner/script/script-stroke-paths.mjs';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import {execFileSync} from 'node:child_process';
import {loadLines, hasLines} from '../planner/drawing/lines.mjs';
import {selectValueInk} from '../planner/config/value-shared.mjs';
import {DEFAULT_SHEET_MM} from '../physics/sheet-size.mjs';
import {renderLayers} from '../physics/km.mjs';
import {planLedger, valueStats} from '../palette/plan-values.mjs';

// CPU compiler evidence: physical wash path geometry and predicted band optics, NEVER a physics output.

const esc=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
/** Preview the saved command geometry. A missing compiler result is an error, never an invitation to invent lanes. */
export function commandedPreviewPaths(shape, plan, w, sheetMm) {
  if (shape._strokePlan?.paths) return shape._strokePlan.paths;
  const command = plan.instructions?.find(p => p.id === shape._valuePlan?.id);
  const strokes = shape._valuePlan?.strokes ?? command?.strokes;
  if (!Array.isArray(strokes)) throw Error(`preview: no commanded paths for passage ${shape._valuePlan?.id}`);
  return scriptStrokePaths(strokes, { scale: 1, cellsPerMm: w / sheetMm, splay: .03 });
}
export async function writeValuePreview({plan,out,w,h,pigments,paperRGB,target,photo,subject='subject',name=subject,root,opening='',closing='',version='W4',variant='lighttodark',date,sheetMm=DEFAULT_SHEET_MM}){
 const t0=performance.now(),sha=execFileSync('git',['-C',root,'rev-parse','HEAD'],{encoding:'utf8'}).trim(),stamp=date??new Intl.DateTimeFormat('en-CA',{timeZone:'America/Los_Angeles'}).format(new Date()).replaceAll('-','');
 const label=`${subject}-art-compile-${variant}-${version}-${w}px-${sha.slice(0,7)}-${stamp}`;
 const K=pigments.length,n=w*h,paths=[],panels=[];
 const marks=createMarkPreview(w,h,pigments,paperRGB,plan.protectedCells);
 const targetHash=(await import('node:crypto')).createHash('sha256').update(fs.readFileSync(target)).digest('hex');
 const drawing=(file,first)=>file&&hasLines(file)?selectValueInk(loadLines(file,w,h,{keepOrder:true}),{first,w,h,sourceInk:plan.style?.structure==='ink'||!first,density:plan.value.values,reserves:plan.protectedCells,subject,styleSelection:plan.style?{style:plan.style.name,reason:plan.style.reason}:null,shaped:plan.instructions[0]?.shaped}):[];
 const open=drawing(opening,true),close=drawing(closing,false);
 let drawings=[];
 const panel=async(stage)=>{
  const rgb=marks.pixels(),lines=drawings.map(g=>`<polyline points="${g.points.map(p=>`${p.x},${p.y}`).join(' ')}" fill="none" stroke="#66594d" stroke-opacity="${plan.style&&plan.style.name!=='precise-watercolor'?plan.style.ink:.32}" stroke-width=".5"/>`).join('');

  const painted=await sharp(Buffer.from(rgb),{raw:{width:w,height:h,channels:3}}).composite([{input:Buffer.from(`<svg width="${w}" height="${h}">${lines}</svg>`)}]).png().toBuffer();
  const caption=[stage,`${subject} ${name} | photo: ${path.basename(photo||'unknown')} | target: ${path.basename(target)} @ ${targetHash.slice(0,7)}`,`marks-only preview | ${plan.style?.name??variant} | ${version} | ${w}px | code ${sha.slice(0,7)} | CPU | ${stamp} PT | ours`];
  // Wide captions under each panel retain exact required text at readable scale.
  const pw=Math.max(540,w),ph=Math.round(h*pw/w),cap=88;
  const text=Buffer.from(`<svg width="${pw}" height="${cap}"><rect width="100%" height="100%" fill="#202020"/>${caption.map((s,i)=>`<text x="8" y="${20+i*22}" font-size="${i===1?9:11}" font-family="Arial" fill="white">${esc(s)}</text>`).join('')}</svg>`);
  const stageImage=await sharp({create:{width:pw,height:ph+cap,channels:3,background:'#fff'}}).composite([{input:await sharp(painted).resize(pw,ph).toBuffer(),left:0,top:0},{input:text,left:0,top:ph}]).png().toBuffer();
  panels.push(stageImage);await sharp(stageImage).toFile(path.join(out,label+'-stage-'+String(panels.length-1)+'.png'));
 };
 await panel('0 reserve whites / catchlights; no opaque correction');drawings=open;await panel(`opening drawing: ${open.length} selected structure paths (CPU)`);
 for(let band=1;band<=5;band++){
  for(const L of plan.layers.filter(l=>l.value===band))for(const sh of L.shapes){
   const m=sh.mask,isDirectStrokes=sh._valuePlan?.kind==='strokes'&&Array.isArray(sh._valuePlan?.strokes)&&sh._valuePlan.strokes.length>0;
   const p=commandedPreviewPaths(sh,plan,w,sheetMm),load=markLoad(L,sh,K);
   const factors=sh._strokePlan?.factors;
   if(factors)for(let i=0;i<p.length;i++)marks.paint([p[i]],load.map(v=>v*factors[i]),{clip:m});
   else marks.paint(p,load,{clip:sh._valuePlan.shaped&&!isDirectStrokes?m:undefined});
   paths.push({id:sh._valuePlan.id,valueBand:band,phase:sh._valuePlan.phase,regions:sh._valuePlan.regions,load,paths:p,...(factors?{factors}: {})});
  }
  await panel(`${band} ${band===1?'light wash':band<=3?'dry middle values':'LAST dry-base cross-region shadow glaze'}; value band ${band}/5`);
 }
 // The planned sheet without any ink: every compiled wash mark, no drawing overlay, no caption.
 await sharp(Buffer.from(marks.pixels()),{raw:{width:w,height:h,channels:3}}).png().toFile(path.join(out,'planned-wash.png'));
 drawings=[...open,...close];await panel(`closing ink: ${close.length} selective paths; dry paint required`);
 const pw=Math.max(540,w),ph=Math.round(h*pw/w)+88,cols=4,head=54;
 const header=Buffer.from(`<svg width="${cols*pw}" height="${head}"><rect width="100%" height="100%" fill="#111"/><text x="10" y="20" fill="white" font-family="Arial" font-size="16">CPU compiled band progression; marks-only preview; no physics. No control column.</text><text x="10" y="42" fill="white" font-family="Arial" font-size="14">OWNER VERDICT: none recorded | marks-only preview / registered paths</text></svg>`);
 const board=path.join(out,label+'.png');await sharp({create:{width:cols*pw,height:head+2*ph,channels:3,background:'#333'}}).composite([{input:header,left:0,top:0},...panels.map((input,i)=>({input,left:i%cols*pw,top:head+Math.floor(i/cols)*ph}))]).png().toFile(board);
 const physicalMm=sheetMm,physical=loadPhysical({root,W2:w,H2:h,opt:(key,fallback)=>key==='sheetmm'?String(physicalMm):fallback,num:(key,fallback)=>key==='physical'?1:key==='sheetmm'?physicalMm:fallback});
 const loads=g=>g.paths.flatMap(ps=>splitLoads(ps,physical.loadCells(physical.pick(Math.max(...ps.map(p=>p.r))),plan.instructions.find(i=>i.id===g.id)?.texture?'dry brush':g.phase==='shadow'?'glazed':'wet on dry')));
 const counts=Array.from({length:5},(_,i)=>({band:i+1,strokes:paths.filter(p=>p.valueBand===i+1).reduce((s,g)=>s+g.paths.length,0),finiteLoadStrokes:paths.filter(p=>p.valueBand===i+1).reduce((s,g)=>s+loads(g).length,0),contacts:paths.filter(p=>p.valueBand===i+1).reduce((s,g)=>s+g.paths.reduce((a,ps)=>a+ps.reduce((v,p,j)=>v+(j?Math.ceil(Math.hypot(p.x-ps[j-1].x,p.y-ps[j-1].y)/.7):1),0),0),0)}));
 fs.writeFileSync(path.join(out,'value-mark-counts.json'),JSON.stringify({scope:'planned gestures, physical finite-load stroke calls, and 0.7-cell centerline contact stations; actual summed contact cells require GPU audit',bands:counts,total:counts.reduce((a,b)=>({strokes:a.strokes+b.strokes,contacts:a.contacts+b.contacts}),{strokes:0,contacts:0})},null,2));
 fs.writeFileSync(path.join(out,'value-shaped-paths.svg'),`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h+40}"><rect width="100%" height="100%" fill="white"/><text x="4" y="18" font-size="10">${esc(label)} | planned centerlines; no physics</text><g transform="translate(0,40)">${paths.map(g=>g.paths.map(ps=>`<polyline points="${ps.map(p=>`${p.x},${p.y}`).join(' ')}" fill="none" stroke="${['#a99','#d90','#a70','#369','#234'][g.valueBand-1]}" stroke-opacity=".4" stroke-width=".6"/>`).join('')).join('')}</g></svg>`);
 fs.writeFileSync(path.join(out,'value-compiled-paths.json'),JSON.stringify({stage:'CPU compile NOT physical execution',w,h,paths,opening:open,closing:close}));
 const settings={valueCaps:[.16,.32,.5,.75,1],geometry:plan.geometry,stage:'CPU marks-only preview',drawing:{opening:open.length,closing:close.length},targetSHA256:targetHash};
 fs.writeFileSync(path.join(out,'LABEL.json'),JSON.stringify({subject,photo:'art',layer:'compile',variant,version,width:w,source:sha,date:stamp,targetSHA256:targetHash},null,2));
 return {board,settings,seconds:(performance.now()-t0)/1000};
}

// Marks-only CPU approximation. No target or pigment-demand raster is accepted.
export function createMarkPreview(w,h,pigments,paperRGB,reserves){
 const rgb=Float64Array.from({length:w*h*3},(_,i)=>paperRGB[i%3]);
 const coverage=new Float32Array(w*h);
 return {
  paint(paths,load,{clip}={}){
   const colour=renderLayers([load.map(v=>Float32Array.of(v))],pigments,Uint8Array.of(255,255,255),1,1);
   for(const points of paths){
    let bx0=w,by0=h,bx1=-1,by1=-1;
    const dab=p=>{const r=Math.max(.25,p.r??1),pressure=p.p??1;
     if(pressure<=0)return;
     const rOut=r+.5,rOut2=rOut*rOut,rIn=Math.max(0,r-.5),rIn2=rIn*rIn;
     const y0=Math.max(0,Math.floor(p.y-rOut)),y1=Math.min(h,Math.ceil(p.y+rOut));
     for(let y=y0;y<y1;y++){
      const dy=y+.5-p.y,dy2=dy*dy;
      if(dy2>=rOut2)continue;
      const dxOut=Math.sqrt(rOut2-dy2);
      const x0=Math.max(0,Math.floor(p.x-dxOut)),x1=Math.min(w,Math.ceil(p.x+dxOut));
      if(x0<x1){if(x0<bx0)bx0=x0;if(x1-1>bx1)bx1=x1-1;if(y<by0)by0=y;if(y>by1)by1=y;}
      const row=y*w;
      for(let x=x0;x<x1;x++){
       const i=row+x;
       if(coverage[i]>=pressure||reserves?.[i]||(clip&&!clip[i]))continue;
       const dx=x+.5-p.x,d2=dx*dx+dy2;
       if(d2>=rOut2)continue;
       const a=(d2<=rIn2?1:rOut-Math.sqrt(d2))*pressure;
       if(a>coverage[i])coverage[i]=a;
      }
     }
    };
    let lastDab=null;
    const emitDab=pt=>{dab(pt);lastDab=pt;};
    for(let j=0;j<points.length;j++){
     const b=points[j];
     if(j===0){emitDab(b);continue;}
     const a=points[j-1],segLen=Math.hypot(b.x-a.x,b.y-a.y);
     const minR=Math.max(.25,Math.min(a.r??1,b.r??1)),stepPx=Math.max(.5,minR*.25);
     const distFromLast=Math.hypot(b.x-lastDab.x,b.y-lastDab.y),rDiff=Math.abs((b.r??1)-(lastDab.r??1));
     if(j<points.length-1&&distFromLast<stepPx&&rDiff<stepPx)continue;
     const steps=Math.max(1,Math.ceil(segLen/stepPx));
     for(let s=1;s<=steps;s++){const t=s/steps;emitDab({x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t,r:(a.r??1)+((b.r??1)-(a.r??1))*t,p:(a.p??1)+((b.p??1)-(a.p??1))*t});}
    }
    // Transparent glaze, ordered by stroke; untouched paper remains exact.
    for(let y=by0;y<=by1;y++)for(let x=bx0;x<=bx1;x++){
     const i=y*w+x,cov=coverage[i];
     if(cov){coverage[i]=0;for(let c=0;c<3;c++)rgb[i*3+c]*=1-cov*(1-colour[c]/255);}
    }
   }
  },
  pixels(){return Uint8ClampedArray.from(rgb);}
 };
}
export function markLoad(layer,shape,k){
 if(shape.mix)return Array.from({length:k},(_,j)=>shape.mix[j]??0);
 return Array.from({length:k},(_,j)=>(shape.amount??layer.amount??0)*(layer.mixv?.[j]??(j===layer.pigment?1:0)));
}

// Plan-time check of the value plan against the target, CPU only: the plan's ledger (every passage booked flat, as the
// painter books it) rendered through the sheet's optics on flat paper, as plan.jpg is after a painting, and its value
// statistics beside the target's at the quality gate's size. Written by --valuepreviewonly; nothing is painted.

const GATE_WIDTH = 300;
async function statsAt(rgb, w, h) {
  const { data, info } = await sharp(Buffer.from(rgb.buffer, rgb.byteOffset, rgb.byteLength), { raw: { width: w, height: h, channels: 3 } }).resize({ width: GATE_WIDTH }).raw().toBuffer({ resolveWithObject: true });
  return valueStats(data, info.width * info.height);
}

export async function writePlanValueCheck({ plan, out, w, h, pigments, paperRGB, rgb }) {
  const n = w * h, k = pigments.length, ledger = planLedger(plan, n, k);
  const layer = pigments.map((_, j) => Float32Array.from({ length: n }, (_, i) => ledger[i * k + j]));
  const flat = new Uint8ClampedArray(n * 3);
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) flat[i * 3 + c] = paperRGB[c];
  const planned = renderLayers([layer], pigments, flat, n, 1);
  await sharp(Buffer.from(planned.buffer, planned.byteOffset, planned.byteLength), { raw: { width: w, height: h, channels: 3 } }).png().toFile(path.join(out, 'plan-ledger.png'));
  const report = { kind: 'plan ledger through the sheet optics on flat paper against the target, both at 300 px; plan time, nothing painted', plan: await statsAt(planned, w, h), target: await statsAt(rgb, w, h) };
  fs.writeFileSync(path.join(out, 'plan-value-check.json'), JSON.stringify(report, null, 2));
  return report;
}
