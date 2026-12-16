// The 0.5.2 source light selectors, run during preparation and handed to the sheet as masks.
import sharp from 'sharp';
import {smallLights, paperDensity, cellShare, keepLargestLights} from '../../planner/coarse/lights.mjs';
import {components, removeSmall, open as openMask} from '../../planner/config/raster.js';

export async function preparedSourceReserves({image, rgb, w, h, paperRGB, num}) {
  const n = w * h;
  const {data, info} = await sharp(image).flatten({background:'#ffffff'}).resize({width:num('finewidth',1400),withoutEnlargement:true}).removeAlpha().raw().toBuffer({resolveWithObject:true});
  const radius = Math.max(1, Math.round(num('lightcells',4) * info.width / w));
  const {mask:fine} = smallLights(paperDensity(data,info.width*info.height,paperRGB),info.width,info.height,{radius,depth:num('lightdepth',0.25),white:num('lightwhite',0.12),ratio:num('lightratio',0),enclose:num('lightenclose',6),hold:num('lighthold',0.5)});
  const share = cellShare(fine,info.width,info.height,w,h);
  const cover = num('lightcover',0.15), raw = new Uint8Array(share.length);
  for (let i = 0; i < share.length; i++) raw[i] = share[i] >= cover ? 1 : 0;
  const small = keepLargestLights(raw,w,h,{min:num('lightmin',2),max:num('lightmax',24)});
  const pl=0.2126*paperRGB[0]+0.7152*paperRGB[1]+0.0722*paperRGB[2];
  const white = num('highlightwhite',0.05), pale = new Uint8Array(n);
  for (let i = 0; i < n; i++) { const l=0.2126*rgb[3*i]+0.7152*rgb[3*i+1]+0.0722*rgb[3*i+2]; pale[i] = Math.max(0,-Math.log(Math.max(0.02,Math.min(1,l/pl))))<white?1:0; }
  const {labels,areas,count} = components(removeSmall(openMask(pale,w,h,1),w,h,num('maskmin',60)),w,h);
  // the components that touch the sheet's two-cell border, in one pass over the cells
  const edge=new Uint8Array(count+1);
  for(let i=0;i<n;i++){const id=labels[i];if(!id||edge[id])continue;const x=i%w,y=(i/w)|0;if(x<2||y<2||x>w-3||y>h-3)edge[id]=1;}
  const enclosed=[];
  for(let id=1;id<=count;id++) {
    if(areas[id]<num('maskmin',60)) continue;
    if(!edge[id]) enclosed.push({id,area:areas[id]});
  }
  enclosed.sort((a,b)=>b.area-a.area);
  const keep=new Set(enclosed.slice(0,num('maskcount',12)).map(e=>e.id));
  const mask=new Uint8Array(n);
  for(let i=0;i<n;i++) mask[i]=small.mask[i]||keep.has(labels[i])?1:0;
  return {mask, smallKept:small.kept, smallDropped:small.dropped, enclosed:enclosed.length, enclosedKept:keep.size};
}
