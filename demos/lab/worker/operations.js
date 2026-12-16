// Sheet-space operation geometry shared by replay, hand tools, and their overlays.
import {applyResist, blot} from '../media/sheet.js';
export const OPERATION_NAMES = {
 mask: 'Masking the lights', unmask: 'Removing the mask', clip: 'Setting the passage boundary',
 unclip: 'Removing the passage boundary', dry: 'Drying the paper', dryer: 'Drying this area',
 lift: 'Lifting paint', blot: 'Blotting', water: 'Rewetting the paper',
 dip: 'Loading the brush', ink: 'Loading the pen', flow: 'Letting the wash settle'
};
export function footprintRect(w, h, a, b, radius) {
 const x=Math.max(0,Math.min(w-1,Math.floor(Math.min(a.x,b.x)-radius))), y=Math.max(0,Math.min(h-1,Math.floor(Math.min(a.y,b.y)-radius)));
 return [x,y,Math.max(0,Math.max(0,Math.min(w-1,Math.ceil(Math.max(a.x,b.x)+radius)))-x+1),Math.max(0,Math.max(0,Math.min(h-1,Math.ceil(Math.max(a.y,b.y)+radius)))-y+1)];
}
export function footprint(w, h, a, b, radius, rect = [0,0,w,h]) {
 const [x0,y0,rw,rh]=rect, mask=new Uint8Array(rw*rh), dx=b.x-a.x, dy=b.y-a.y, d=dx*dx+dy*dy;
 const bounds=footprintRect(w,h,a,b,radius);
 for(let y=Math.max(y0,bounds[1]);y<Math.min(y0+rh,bounds[1]+bounds[3]);y++)
 for(let x=Math.max(x0,bounds[0]);x<Math.min(x0+rw,bounds[0]+bounds[2]);x++){
  const t=d?Math.max(0,Math.min(1,((x-a.x)*dx+(y-a.y)*dy)/d)):0;
  if(Math.hypot(x-a.x-t*dx,y-a.y-t*dy)<=radius)mask[(y-y0)*rw+x-x0]=1;
 }
 return mask;
}
// Masking fluid, the tissue and the lifting tool on the GPU sheet (live-sheet.js) over the footprint from a to b. The
// masking fluid is a 0/1 mask kept here too (brush planning reads it); paint changes only on the GPU.
export async function handToolOperation(sheet, live, kind, a, b, radius) {
 const rect=footprintRect(sheet.w,sheet.h,a,b,radius), mask=footprint(sheet.w,sheet.h,a,b,radius,rect);
 if(!mask.some(Boolean))return {mask,rect};
 if(kind==='mask') {
  const full=Uint8Array.from(sheet.resist??new Uint8Array(sheet.n));let changed=false;
  for(let j=0;j<mask.length;j++)if(mask[j]){const i=(rect[1]+Math.floor(j/rect[2]))*sheet.w+rect[0]+j%rect[2];if(!full[i]){full[i]=1;changed=true;}}
  // Extend the film without changing when it first went on.
  if(changed){if(!sheet.resist)applyResist(sheet,full);else{sheet.resist=full;sheet.resistStrength=null;live.setResist(full);}}
 } else if(kind==='blot')blot(sheet,mask,{rect});
 else {blot(sheet,mask,{strength:.7,pigmentShare:.9,rect});await live.liftPores(mask,rect);}
 return {mask,rect};
}
// The same on a CPU sheet: the reference the GPU tools are tested against.
export function applyHandOperation(sheet, kind, mask, rect = null) {
 const index=j=>rect?(rect[1]+Math.floor(j/rect[2]))*sheet.w+rect[0]+j%rect[2]:j;
 if(kind==='mask') {
  // Extend the existing film without changing when it was first applied.
  if(!sheet.resist){
   const full=rect?new Uint8Array(sheet.n):mask;
   if(rect)for(let j=0;j<mask.length;j++)if(mask[j])full[index(j)]=1;
   applyResist(sheet,full);
  }
  else for(let j=0;j<mask.length;j++)if(mask[j]){const i=index(j);sheet.resist[i]=1;if(sheet.resistStrength)sheet.resistStrength[i]=1;}
 } else if(kind==='blot')blot(sheet,mask,{rect});
 else if(kind==='lift') {
  // A damp lifting tool removes mobile colour; staining/settled colour remains.
  blot(sheet,mask,{strength:.7,pigmentShare:.9,rect});
  for(let j=0;j<mask.length;j++){const i=index(j);if(mask[j]&&!sheet.resist?.[i])for(let k=0;k<sheet.K;k++)sheet.P[k][i]*=.6;}
 }
}
