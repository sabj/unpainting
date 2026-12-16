// Read-only full-recording evidence. An outline and a sheet footprint are
// different objects. Regional changes are not pigment provenance when old
// paint moves or a later passage shares the same wet bed.
import {rasterizeRings} from '../drawing/ink-vectors.mjs';
import {rectCells} from '../../physics/gpu/paper-cells.mjs';
import {thickness} from '../../physics/sheet.mjs';

function outlineCoverage(intent,w,h,mm) {
  const out=new Float32Array(w*h);
  const r=rasterizeRings((intent.outline??[]).map(l=>l.points),w,h,mm);
  for(let y=0;y<r.h;y++)out.set(r.cov.subarray(y*r.w,(y+1)*r.w),(y+r.y0)*w+r.x0);
  return out;
}

const massOf=(sheet,channels)=>{
  const fields=thickness(sheet,{channels}),out=new Float32Array(sheet.n);
  for(const field of fields)if(field)for(let i=0;i<out.length;i++)out[i]+=field[i];
  return out;
};

// sheet.W made current over the whole sheet
const water=sheet=>sheet._gpu?.readPaper(sheet,rectCells([0,0,sheet.w,sheet.h],sheet.w));

export function beginPassageGeometry(intent,sheet,channels,emit) {
  if(!intent.outline?.length)return null;
  water(sheet);
  const mm=sheet.paper.mmPerCell,coverage=outlineCoverage(intent,sheet.w,sheet.h,mm);
  const before=massOf(sheet,channels),waterBefore=Float32Array.from(sheet.W);
  let neighbourWet=0,insideWet=0,outlineCells=0;
  for(let i=0;i<coverage.length;i++) {
    if(coverage[i]>0){outlineCells+=coverage[i];if(sheet.W[i]>0)insideWet+=coverage[i];}
    else if(sheet.W[i]>0)neighbourWet++;
  }
  const start={intent:intent.id,outlineAreaMm2:outlineCells*mm*mm,
    insideWetAreaMm2:insideWet*mm*mm,otherWetAreaMm2:neighbourWet*mm*mm,
    meaning:'positive regional pigment change against passage start; includes redistribution of pre-existing pigment, and later shared passages at natural dry; not tagged-pigment provenance'};
  emit({...start,stage:'before'});
  return {intent:intent.id,brushDone:false,capture(stage){
    water(sheet);
    const mass=massOf(sheet,channels);
    let holding=0,wetted=0,newWater=0,gain=0,outside=0,loss=0;
    const outsideAt=[1e-9,1e-6,1e-3].map(threshold=>({threshold,cells:0,outsideCells:0}));
    for(let i=0;i<mass.length;i++) {
      const d=mass[i]-before[i];
      if(d>0){gain+=d;outside+=d*(1-coverage[i]);}else loss-=d;
      if(d>1e-6)holding++;
      if(sheet.W[i]>1e-6)wetted++;
      if(sheet.W[i]-waterBefore[i]>1e-6)newWater++;
      for(const row of outsideAt)if(d>row.threshold){row.cells++;row.outsideCells+=1-coverage[i];}
    }
    const record={...start,stage,pigmentGain:gain,pigmentLoss:loss,outsidePigmentGain:outside,
      outsideGainShare:gain?outside/gain:null,holdingAreaMm2:holding*mm*mm,
      wettedAreaMm2:wetted*mm*mm,newWaterAreaMm2:newWater*mm*mm,thresholds:outsideAt};
    emit(record);return record;
  }};
}
