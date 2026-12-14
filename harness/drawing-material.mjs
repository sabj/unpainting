// Choose a source-weighed pen's colour from its prepared line measurements.
// The material keeps its scattering and total absorption. Only the absorption
// direction changes; optical density and native coverage still set line weight.
import {layerRT} from '../src/physics/km.mjs';
import {labToRgb} from '../src/planner/coarse/study-washes.mjs';

const reflectance=(k,s,t,p)=>{const [r,tr]=layerRT(k,s,t);return r+tr*tr*p/(1-r*p);};
const sum=a=>a.reduce((a,b)=>a+b,0);
const median=a=>a.sort((a,b)=>a-b)[a.length>>1];

/** A shared ink channel may take measured colour only from the drawings actually laid. */
export function activeInkDrawing(order,opening,closing) {
 const active=(order==='last'?[closing]:order==='both'?[opening,closing]:order==='first'?[opening]:[]).filter(d=>d?.medium==='ink'&&d.strokes.some(s=>s.medium!=='graphite'));
 if(!active.length||active.some(d=>d.weighed?.kind!=='ink'||d.chosen==='lines edit'))return null;
 return {...active[0],strokes:active.flatMap(d=>d.strokes)};
}

/** Invert this renderer's KM optics, preserving the declared ink's total K. */
export function inkAbsorptionForColour(rgb,paperRGB,pigment) {
 const target=rgb.map(v=>v/255),paper=paperRGB.map(v=>v/255),total=sum(pigment.K);
 // The opaque KM limit establishes reachability without a fitted colour clamp.
 if(target.some((v,c)=>!(v>0)||v>=paper[c])||sum(target.map((v,c)=>pigment.S[c]*(1-v)**2/(2*v)))>=total)return null;
 const at=t=>target.map((v,c)=>{
  if(reflectance(total,pigment.S[c],t,paper[c])>v)return Infinity;
  let lo=0,hi=total;
  for(let i=0;i<60;i++){const k=(lo+hi)/2;if(reflectance(k,pigment.S[c],t,paper[c])>v)lo=k;else hi=k;}
  return (lo+hi)/2;
 });
 let lo=0,hi=1;while(sum(at(hi))>total)hi*=2;
 for(let i=0;i<60;i++){const t=(lo+hi)/2;if(sum(at(t))>total)lo=t;else hi=t;}
 const film=(lo+hi)/2,K=at(film);
 return {K,film,RGB:K.map((k,c)=>255*reflectance(k,pigment.S[c],film,paper[c]))};
}

export function preparedInkMaterial(doc,paperRGB,pigment) {
 if(doc?.medium!=='ink'||doc.weighed?.kind!=='ink'||doc.chosen==='lines edit')return null;
 const lines=doc.strokes.filter(s=>s.medium!=='graphite'&&['L','a','b'].every(k=>Number.isFinite(s.sourceLine?.[k])));
 if(!lines.length)return null;
 const Lab=['L','a','b'].map(k=>median(lines.map(s=>s.sourceLine[k]))),RGB=labToRgb(Lab,[255,255,255]),fit=inkAbsorptionForColour(RGB,paperRGB,pigment);
 return {measured:lines.length,Lab,RGB,...(fit?{K:fit.K,film:fit.film,predictedRGB:fit.RGB}:{K:pigment.K,materialLimited:true,reason:'prepared colour is outside this ink and paper optical range'}),from:'prepared source pen colours; no target pixels'};
}
