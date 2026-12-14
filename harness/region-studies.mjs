import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { labOf, deltaE2000 } from '../src/palette/colour.mjs';
import { expandCropBox } from './source-tiles.mjs';

const json = file => JSON.parse(fs.readFileSync(file, 'utf8'));

// Coordinates come from the full-subject prepared plan. A previous subject or
// a different set of author-supplied studies must never inherit these shifts.
export function preparedStudyShifts(run) {
  const folder = run.author?.prepared?.from;
  if (!folder || !run.studies?.length) return null;
  try {
    const prepared = json(path.join(folder, 'prepared.json'));
    if (prepared.subject.sourceSha256 !== run.subject.sourceSha256) return null;
    const prior = prepared.studyHashes ? prepared : json(path.join(folder, 'painting/run.json'));
    const priorSheet = prior.studySheet ?? prior.sheet;
    if (priorSheet?.widthMm !== run.sheet.widthMm || priorSheet?.heightMm !== run.sheet.heightMm) return null;
    const hashes = prior.studyHashes ?? prior.studies.map(s => s.sha256);
    if (hashes.length !== run.studies.length || !hashes.every((hash,i) => hash && hash === run.studies[i].sha256)) return null;
    const {planCellMm, layersOfStudy} = json(path.join(folder, 'plan/value-plan.json')).summary;
    if (!(planCellMm > 0) || layersOfStudy.length !== run.studies.length) return null;
    if (!layersOfStudy.every((s,i) => path.basename(s.study) === path.basename(run.studies[i].abs) && s.shift?.length === 2 && s.shift.every(Number.isFinite))) return null;
    return layersOfStudy.map(s => s.shift.map(v => v * planCellMm));
  } catch { return null; } // A legacy preparation may have no verified registration.
}

// All panels share a pixel lattice and full-sheet origin. Restrict the preview
// to real sample density. Displaying a study difference requires no painting.
export async function regionStudies(run, box) {
  const {sheet, studies} = run;
  if (!studies?.length) return null;
  const shifts = preparedStudyShifts(run);
  const bound = expandCropBox(sheet, box), meta = await Promise.all(studies.map(s=>sharp(s.abs).metadata()));
  const ppm = Math.min(480 / Math.max(bound[2]-bound[0], bound[3]-bound[1]),
    ...meta.map(m=>Math.min(m.width/sheet.widthMm,m.height/sheet.heightMm)));
  const w = Math.max(1,Math.round(ppm*sheet.widthMm)), h = Math.max(1,Math.round(ppm*sheet.heightMm));
  const [x0,y0,x1,y1] = bound.map((v,i) => (i<2?Math.floor:Math.ceil)(v*(i%2?h/sheet.heightMm:w/sheet.widthMm)));
  const cw = Math.min(w,x1)-x0, ch = Math.min(h,y1)-y0;
  const cropBox = [x0*sheet.widthMm/w,y0*sheet.heightMm/h,(x0+cw)*sheet.widthMm/w,(y0+ch)*sheet.heightMm/h];
  const clamp = (v,hi)=>Math.max(0,Math.min(hi,v));
  const raws = [];
  for (const [i, study] of studies.entries()) {
    const rgb = await sharp(study.abs).resize(w,h,{fit:'fill'}).flatten({background:'#fff'}).toColourspace('srgb').removeAlpha().raw().toBuffer();
    const dx = Math.round((shifts?.[i][0]??0)*w/sheet.widthMm), dy = Math.round((shifts?.[i][1]??0)*h/sheet.heightMm);
    const body = Buffer.alloc(3*cw*ch);
    for (let y=0;y<ch;y++) for(let x=0;x<cw;x++) {
      const from = 3*(clamp(y0+y-dy,h-1)*w+clamp(x0+x-dx,w-1));
      rgb.copy(body,3*(y*cw+x),from,from+3);
    }
    raws.push(body);
  }
  const letters = studies.map((_,i)=>String.fromCharCode(66+i));
  const panels = [];
  for (let i=0;i<raws.length;i++) {
    panels.push({rgb:raws[i],label:letters[i],row:0,col:i});
    if (!i || !shifts) continue;
    const delta = Buffer.alloc(3*cw*ch);
    for (let k=0;k<cw*ch;k++) {
      const d=deltaE2000(labOf(raws[i-1],k,[255,255,255]),labOf(raws[i],k,[255,255,255]));
      delta.fill(Math.min(255,Math.round(255*d/25)),3*k,3*k+3);
    }
    panels.push({rgb:delta,label:letters[i-1]+' to '+letters[i]+' change',row:1,col:i});
  }
  const head=52, gap=8, bar=23, font='Helvetica,Arial,sans-serif';
  const outW=Math.max(570,raws.length*(cw+gap)+gap),outH=head+(raws.length>1 && shifts?2:1)*(ch+bar+gap)+gap;
  const text=(s,x,y,size)=>`<text x="${x}" y="${y}" font-family="${font}" font-size="${size}" fill="#182728">${s}</text>`;
  let labels = text('Full sheet   x '+cropBox[0].toFixed(1)+'–'+cropBox[2].toFixed(1)+' mm,   y '+cropBox[1].toFixed(1)+'–'+cropBox[3].toFixed(1)+' mm',8,19,15);
  labels += text((shifts?'Registered to B · lighter = larger colour change · white at ΔE00 25':'Supplied study alignment · verified shifts unavailable'),8,39,13);
  const overlays=[];
  for(const p of panels) {
    const left=gap+p.col*(cw+gap),top=head+p.row*(ch+bar+gap);
    labels+=text(p.label,left,top+15,14);
    overlays.push({input:await sharp(p.rgb,{raw:{width:cw,height:ch,channels:3}}).png().toBuffer(),left,top:top+bar});
  }
  const legend=Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${outW}" height="${outH}">${labels}</svg>`);
  const buffer=await sharp({create:{width:outW,height:outH,channels:3,background:'#f8f7f2'}}).composite([...overlays,{input:legend,left:0,top:0}]).png().toBuffer();
  return {buffer,cropBox,registered:!!shifts,shiftsMm:shifts,bodyPx:[cw,ch]};
}
