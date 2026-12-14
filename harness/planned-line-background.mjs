// The dry wash the painter has planned, before any mark. This reads ONLY the painter's own booked geometry and
// pigment thickness, never source RGB or target maps. It predicts the background against which a line must read.
import { renderLayers } from '../src/physics/km.mjs';
export function plannedLineBackground(layers, pigments, paperRGB, width, height) {
  const n=width*height, fields=pigments.map(()=>new Float32Array(n));
  for(const layer of layers) for(const sh of layer.shapes??[]) {
    const channels=sh.mix.map((v,k)=>[v,k]).filter(([v])=>v>0),gr=sh.graded,denom=gr?Math.max(1e-6,sh.amount):1;
    const add=i=>{const gain=gr?gr[i]/denom:1;for(const [v,k]of channels)fields[k][i]+=v*gain;};
    if(sh._runs){for(let r=0;r<sh._runs.length;r+=2)for(let i=sh._runs[r];i<sh._runs[r+1];i++)add(i);}
    else if(sh.box&&sh.ids){const b=sh.box;for(let y=b.y0;y<=b.y1;y++)for(let i=y*width+b.x0;i<=y*width+b.x1;i++)if(sh.ids[i]===sh.id)add(i);}
    else {const b=sh._mbox??sh.box??{x0:0,y0:0,x1:width-1,y1:height-1};for(let y=b.y0;y<=b.y1;y++)for(let i=y*width+b.x0;i<=y*width+b.x1;i++)if(sh.mask?.[i])add(i);}
  }
  const base=new Uint8Array(n*3);for(let i=0;i<n;i++)base.set(paperRGB,3*i);
  return {data:renderLayers([fields],pigments,base,n,1),width,height};
}

/** The earliest physical drawing phase supplies the calibration footprint; future pencil phases cannot bias it. */
export function firstLaidStrokes(doc, schedule) {
  if(schedule?.opening?.length)return schedule.opening;
  return schedule?.phases?.find(p=>p.strokes.length)?.strokes??doc.strokes;
}
