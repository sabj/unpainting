// Preparation only. Invert the dry drawing's geometric/optical response, not a fitted L*/darkness gain.
// Input is prepared vector geometry and measured paper RGB; no source image is read here.
import { rasterizeRings, isFill, fillFactor } from '../src/planner/drawing/ink-vectors.mjs';
import { layerRT } from '../src/physics/km.mjs';
import { MATERIAL_PROFILES } from '../src/physics/drawing-materials.mjs';

const linear = v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
const lightness = rgb => { const y = .2126 * linear(rgb[0]) + .7152 * linear(rgb[1]) + .0722 * linear(rgb[2]); return y > 216 / 24389 ? 116 * Math.cbrt(y) - 16 : y * 24389 / 27; };
const median = a => { a.sort((x,y) => x-y); return a.length ? a[a.length >> 1] : 0; };
const DISC = []; for (let y=-3;y<=3;y++) for(let x=-3;x<=3;x++) if(x*x+y*y<=9) DISC.push([x,y]);
class DrawingLimit extends Error {
  constructor(message, best) { super(message); this.best = best; }
}

/** A material limit is an explicit drawing answer, not an abort of the sheet.
 * Invalid inputs still throw. The strict inverse remains useful during preparation. */
export function drawingStrengthAnswer(doc, request, options) {
  try {
    const r = strengthFor(doc, request, options);
    return { ...r, status: r.predictedContrast < request.contrast ? 'adapted' : 'done',
      requestedContrast: request.contrast, shortfall: Math.max(0, request.contrast - r.predictedContrast) };
  } catch (e) {
    if (!(e instanceof DrawingLimit)) throw e;
    return { ...e.best, status: e.best.predictedContrast > 0 ? 'adapted' : 'cannot',
      requestedContrast: request.contrast, shortfall: request.contrast - e.best.predictedContrast, reason: e.message };
  }
}
function close(a,w,h) {
  const b = new Float32Array(a.length), c = new Float32Array(a.length);
  for(let y=0;y<h;y++) for(let x=0;x<w;x++) { let v=-Infinity; for(const [dx,dy] of DISC) {const xx=Math.max(0,Math.min(w-1,x+dx)),yy=Math.max(0,Math.min(h-1,y+dy));v=Math.max(v,a[yy*w+xx]);} b[y*w+x]=v; }
  for(let y=0;y<h;y++) for(let x=0;x<w;x++) { let v=Infinity; for(const [dx,dy] of DISC) {const xx=Math.max(0,Math.min(w-1,x+dx)),yy=Math.max(0,Math.min(h-1,y+dy));v=Math.min(v,b[yy*w+xx]);} c[y*w+x]=v; }
  return c;
}
/** Continuous KM reflectance on the painter's RGB convention (as in inkForDarkness/renderLayers). */
function reflectance(p,t,paper) { return paper.map((v,c) => {const [r,tr]=layerRT(p.K[c],p.S[c],t);return r+tr*tr*v/(1-r*v);}); }
export function opticalRamp(profile, paperRGB=[252,251,248],pigment=null) {
  const p=pigment??MATERIAL_PROFILES[profile]?.pigment; if(!p) throw Error(`drawing strength: unknown material ${profile}`);
  const paper=paperRGB.map(v=>v/255), white=[1,1,1], T=[0], D=[0], L=[lightness(paper)];
  for(let i=1;i<=2048;i++) {const t=64*(i/2048)**3, rgb=reflectance(p,t,white);T.push(t);D.push(1-(rgb[0]+rgb[1]+rgb[2])/3);L.push(lightness(reflectance(p,t,paper)));}
  return d=> {if(!(d>0))return L[0];let lo=0,hi=D.length-1;while(hi-lo>1){const m=(lo+hi)>>1;if(D[m]<d)lo=m;else hi=m;}const f=Math.max(0,Math.min(1,(d-D[lo])/(D[hi]-D[lo])));return L[lo]+f*(L[hi]-L[lo]);};
}

// An ink subject's measured pen core is stronger evidence than the aggregate
// contrast of line plus nearby wash. Use the prepared measurement, never the
// photograph, to keep the pen's native weight through optical calibration.
export function sourceInkStrength(strokes, { profile, paperRGB, pigment=null,width, height, sheetMm, fill = 1, softMm = .2, darkCap = 1 }) {
  if(!strokes.some(s=>s.medium!=='graphite'&&Number.isFinite(s.sourceLine?.L)))return {strokes,measured:0,limited:[]};
  const curve=opticalRamp(profile,paperRGB,pigment), limited=[];
  const result=strokes.map(s=>{
    if(s.medium==='graphite'||!Number.isFinite(s.sourceLine?.L))return s;
    const marks=footprints({strokes:[s]},width,height,sheetMm/width,true,fill,softMm);
    const cover=marks.flatMap(r=>Array.from(r.cov).filter(v=>v>0)).sort((a,b)=>a-b);
    if(!cover.length)return s;
    const core=cover[Math.floor(.9*(cover.length-1))], target=s.sourceLine.L;
    let lo=0,hi=1;
    for(let k=0;k<40;k++){const m=(lo+hi)/2;if(curve(m)>target)lo=m;else hi=m;}
    const requested=hi/core,dark=Math.min(darkCap,requested);
    if(requested>darkCap)limited.push(s.seq);
    return {...s,dark,sourceStrength:{L:target,coreCoverage:core,predictedOpeningL:curve(core*dark),materialLimited:requested>darkCap}};
  });
  return {strokes:result,measured:result.filter(s=>s.sourceStrength).length,limited};
}
/** Prepared graphite observations use their own material curve too. An ink
 * drawing's unmeasured graphite construction remains at its submitted load. */
export function sourceDrawingStrength(strokes, options) {
  if(options.contrast===0)return {strokes,measured:0,limited:[]};
  const pen=strokes.map(s=>options.kind==='pencil'?{...s,medium:'graphite'}:s);
  const ink=sourceInkStrength(pen,options);
  const indices=strokes.map((s,i)=>s.medium==='graphite'||options.kind==='pencil'?i:-1).filter(i=>i>=0);
  const graphiteCap=options.graphiteCap??(options.kind==='pencil'?0.45:1);
  const pencil=sourceInkStrength(indices.map(i=>({...strokes[i],medium:'ink'})),{
    ...options,profile:'graphite-HB',pigment:options.graphite??null,darkCap:graphiteCap});
  const result=[...ink.strokes];
  indices.forEach((i,j)=>{result[i]=pencil.strokes[j].sourceStrength?{...pencil.strokes[j],medium:strokes[i].medium}:strokes[i];});
  return {strokes:result,measured:ink.measured+pencil.measured,limited:[...ink.limited,...pencil.limited]};
}

/** Exact area resampling of a scalar footprint; antialias coverage is an area, not optical density to add twice. */
function areaSample(a,sw,sh,w,h) {
  const out=new Float32Array(w*h),sx=sw/w,sy=sh/h,area=sx*sy;
  for(let y=0;y<h;y++)for(let x=0;x<w;x++) {const x0=x*sx,x1=(x+1)*sx,y0=y*sy,y1=(y+1)*sy;let sum=0;
    for(let yy=Math.floor(y0);yy<Math.min(sh,Math.ceil(y1));yy++)for(let xx=Math.floor(x0);xx<Math.min(sw,Math.ceil(x1));xx++)sum+=a[yy*sw+xx]*(Math.min(xx+1,x1)-Math.max(xx,x0))*(Math.min(yy+1,y1)-Math.max(yy,y0));
    out[y*w+x]=sum/area;
  }
  return out;
}

/** Cache each stroke's native area coverage, including layVectors' subcell-width compensation and --inkfill. */
function footprints(doc,w,h,mm,native,fill=1,softMm=0.2) {
  return doc.strokes.flatMap(s=>{
    const dark=s.fitDark??s.dark;if(!(dark>0))return [];
    const r=rasterizeRings(s.outline,w,h,mm);
    let width=0;
    if(native&&!s.fill) {
      if(s.drawn==='path'&&s.widths)width=median(s.widths.filter(v=>v>0));
      else {let area=0,per=0;for(const ring of s.outline)for(let k=0;k<ring.length;k++){const a=ring[k],b=ring[(k+1)%ring.length];area+=(a[0]*b[1]-b[0]*a[1])/2;per+=Math.hypot(b[0]-a[0],b[1]-a[1]);}width=per>0?2*Math.abs(area)/per:0;}
    }
    const gain=width>0&&width<mm?Math.min(3,mm/width):1;
    const thin=fill<1&&isFill(s);
    if(thin) {
      for(let y=0;y<r.h;y++)for(let x=0;x<r.w;x++){const i=y*r.w+x,c=r.cov[i];if(!(c>0))continue;r.cov[i]=Math.min(1,c*gain)*fillFactor(s,(r.x0+x+.5)*mm,(r.y0+y+.5)*mm,fill,softMm);}
    } else {
      for(let i=0;i<r.cov.length;i++)r.cov[i]=Math.min(1,r.cov[i]*gain);
    }
    return [{dark,...r}];
  });
}

/**
 * F(s) is the median local L* contrast on fixed geometric line cores. Each stroke is capped BEFORE
 * its area coverage is applied; the darkest deposition wins at intersections, then native cells are
 * area-sampled to measurement scale. F need not be monotone once strokes saturate at different strengths.
 */
export function strengthFor(doc, {contrast,kind,inkProfile}, {paperRGB=[252,251,248],pigment=null,long=1200,cap=.9,maxShare=null,background=null,nativeWidth=null,nativeHeight=null,fill=1,softMm=0.2,allowDeferred=false,maxShortfall=0}={}) {
  if(!(contrast>=0)||!Number.isFinite(contrast))throw Error('drawing strength: finite nonnegative contrast required');
  const profile=kind==='ink'?inkProfile:'graphite-HB';
  const material=kind==='ink'?pigment:null;
  if(contrast===0)return {share:0,predictedContrast:0,coverage:0,support:0,backgroundL:opticalRamp(profile,paperRGB,material)(0),backgroundRGB:paperRGB,nativeWidth,nativeHeight};
  const w=Math.round(long*doc.sheetMm/Math.max(doc.sheetMm,doc.heightMm)),h=Math.round(long*doc.heightMm/Math.max(doc.sheetMm,doc.heightMm));
  const nw=nativeWidth??w,nh=nativeWidth?(nativeHeight??Math.round(nw*doc.heightMm/doc.sheetMm)):h;
  const marks=footprints(doc,nw,nh,doc.sheetMm/nw,Boolean(nativeWidth),fill,softMm),field=new Float32Array(nw*nh);
  const deposit=s=>{
    field.fill(0);
    for(const r of marks){const dark=s==null?r.dark:Math.min(cap,r.dark*s);
      for(let y=0;y<r.h;y++)for(let x=0;x<r.w;x++){const i=(r.y0+y)*nw+r.x0+x;field[i]=Math.max(field[i],r.cov[y*r.w+x]*dark);}
    }
    return nativeWidth?areaSample(field,nw,nh,w,h):Float32Array.from(field);
  };
  const G=deposit(null);
  const bg=close(Float32Array.from(G,v=>-v),w,h),support=[];
  // Full width at half maximum: line cores are defined geometrically, independently of requested strength.
  // Counting every antialiased edge pixel biases the inverse dark, especially for subpixel graphite.
  for(let y=0;y<h;y++)for(let x=0;x<w;x++) {const i=y*w+x,a=G[i]+bg[i];if(a<=.01)continue;let peak=0;
    for(const [dx,dy] of DISC){const xx=Math.max(0,Math.min(w-1,x+dx)),yy=Math.max(0,Math.min(h-1,y+dy)),k=yy*w+xx;peak=Math.max(peak,G[k]+bg[k]);}
    if(a>=.5*peak)support.push(i);
  }
  if(!support.length) {
    if(allowDeferred&&marks.length) {
      const bare=opticalRamp(profile,paperRGB,material),zero=bare(0);
      const share=maxShare!=null&&maxShare>0?Math.min(1,maxShare):1;
      if(contrast<=zero-bare(cap))return {share,predictedContrast:0,deferred:true,coverage:0,support:0,backgroundL:zero,backgroundRGB:paperRGB,nativeWidth,nativeHeight};
    }
    throw new DrawingLimit('drawing strength: no resolved line footprint', { share: 0, predictedContrast: 0, coverage: 0, support: 0, backgroundL: opticalRamp(profile,paperRGB,material)(0), backgroundRGB: paperRGB, nativeWidth, nativeHeight });
  }
  // The line is seen against the booked wash, not bare white. A transparent wash reduces a fixed line's L* contrast.
  // Median RGB is sampled only from the OWN planned wash at the fixed geometric line support.
  const against = background ? [0,1,2].map(c=>median(support.map(i=>{
    const x=Math.min(background.width-1,Math.floor(((i%w)+.5)*background.width/w)),y=Math.min(background.height-1,Math.floor((Math.floor(i/w)+.5)*background.height/h));
    return background.data[(y*background.width+x)*3+c];
  }))) : paperRGB;
  const curve=opticalRamp(profile,against,material),zero=curve(0);
  // Before any stroke caps, the optical map commutes with the opening of G. Afterwards recompute
  // the deposited field and its opening: coverage and overlap can change which stroke wins a cell.
  const firstCap=Math.min(...marks.map(r=>cap/r.dark)),rawLastCap=Math.max(...marks.map(r=>cap/r.dark));
  const lastCap=maxShare!=null&&maxShare>0?Math.min(rawLastCap,maxShare):rawLastCap;
  let best={s:0,value:0};
  const at=s=>{
    const g=s<=firstCap?null:deposit(s),b=g?close(Float32Array.from(g,v=>-v),w,h):null;
    const core=support.map(i=>curve(g?g[i]:G[i]*s)),around=support.map(i=>curve(b?-b[i]:-bg[i]*s));
    const value=median(around.map((v,i)=>v-core[i]));if(value>best.value)best={s,value};
    return {s,core,around,value};
  };
  // Both core and surrounding lightness decrease with dose. For ANY s in [a,b],
  // F(s) <= median(around(a)-core(b)). Search left first and prune only with this upper bound,
  // so a falling endpoint cannot hide an earlier attainable peak (unlike doubling + bisection).
  const crossing=(a,b)=>{
    if(median(a.around.map((v,i)=>v-b.core[i]))<contrast)return null;
    const m=(a.s+b.s)/2;
    if(b.s-a.s<=b.s*1e-8||m===a.s||m===b.s)return b.value>=contrast?b:null;
    const mid=at(m);
    return crossing(a,mid)??crossing(mid,b);
  };
  const brackets=[];
  let a=at(0),b=at(Math.min(1,lastCap)),found;
  for(;;){found=crossing(a,b);if(found||b.s>=lastCap)break;brackets.push([a,b]);a=b;b=at(Math.min(lastCap,b.s*2));}
  if(!found) {
    brackets.push([a,b]);
    const searchPeak=(lo,hi)=>{
      if(median(lo.around.map((v,i)=>v-hi.core[i]))<=best.value+1e-2)return;
      const m=(lo.s+hi.s)/2;
      if(hi.s-lo.s<=hi.s*1e-3||m===lo.s||m===hi.s)return;
      const mid=at(m);
      searchPeak(lo,mid);searchPeak(mid,hi);
    };
    for(const [lo,hi] of brackets)searchPeak(lo,hi);
    // Restrained pencil ceiling (maxShare): hold softly at the graphite ceiling without aborting or over-amplifying faint lay-ins.
    if(maxShare!=null&&maxShare>0&&kind==='pencil'&&best.s>0) {
      return {share:best.s,predictedContrast:best.value,coverage:median(support.map(i=>G[i])),support:support.length,backgroundL:zero,backgroundRGB:against,nativeWidth,nativeHeight};
    }
    if(maxShortfall>0&&background&&zero<opticalRamp(profile,paperRGB,material)(0)-.5) {
      const shortfall=contrast-best.value;
      if(best.value>0&&shortfall<=maxShortfall) {
        return {
          share:best.s,predictedContrast:best.value,
          capped:{requested:contrast,attained:best.value,shortfall,maxShortfall,reason:'background-limited booked wash ceiling'},
          coverage:median(support.map(i=>G[i])),support:support.length,backgroundL:zero,backgroundRGB:against,nativeWidth,nativeHeight,
        };
      }
    }
    if(allowDeferred&&contrast<=zero-curve(cap))return {share:best.s||lastCap,predictedContrast:best.value,deferred:true,coverage:median(support.map(i=>G[i])),support:support.length,backgroundL:zero,backgroundRGB:against,nativeWidth,nativeHeight};
    throw new DrawingLimit(`drawing strength: ${contrast} L* cannot be resolved by this geometry (best sampled ${best.value.toFixed(2)})`, { share: best.s, predictedContrast: best.value, coverage: median(support.map(i=>G[i])), support: support.length, backgroundL: zero, backgroundRGB: against, nativeWidth, nativeHeight });
  }
  return {share:found.s,predictedContrast:found.value,coverage:median(support.map(i=>G[i])),support:support.length,backgroundL:zero,backgroundRGB:against,nativeWidth,nativeHeight};
}
