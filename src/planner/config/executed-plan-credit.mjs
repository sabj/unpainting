import {executedInkCredit} from '../drawing/structural-guide.mjs';
import {strokeFootprint,strokeContactCells} from '../washes/wash-coverage.mjs';
import {ContactWorkspace} from '../../physics/brush.mjs';

// Apply credit after the opening drawing actually ran. Partial ink coverage
// cannot erase an uncovered end: only a completely inked stroke is satisfied.
export function creditExecutedInk(layers, paths, w, h, mm) {
  const nativeCells=paths.filter(s=>(s.medium==='ink'||s.medium?.endsWith('-ink'))&&s.dark>0).map(s=>s.deposited?.mm).filter(v=>Number.isFinite(v)&&v>0);
  const fineMm=Math.min(mm,...nativeCells),scale=mm/fineMm;
  if(Math.abs(scale-Math.round(scale))>1e-9||nativeCells.some(cell=>Math.abs(cell/fineMm-Math.round(cell/fineMm))>1e-9))throw Error('ink credit needs a commensurate native comparison grid');
  const fineW=Math.round(w*scale),fineH=Math.round(h*scale);
  const ink=executedInkCredit(paths,fineW,fineH,fineMm), satisfied=[];
  if(!ink)return satisfied;
  const fineWork=new ContactWorkspace(),coarseWork=new ContactWorkspace();
  for(const layer of layers) {
    layer.shapes=layer.shapes.filter(sh=>{
      const vp=sh._valuePlan;
      if(vp?.stage!==4||!vp.strokes?.length)return true;
      const kept=[];
      for(const [index,st] of vp.strokes.entries()) {
        const footprint=strokeContactCells([st],fineW,fineH,fineMm,{workspace:fineWork});
        if(footprint.length&&footprint.every(q=>ink[q]))satisfied.push({passage:vp.id,stroke:index,featureIds:st.featureIds??[]});
        else kept.push(st);
      }
      if(kept.length===vp.strokes.length)return true;
      vp.strokes=kept;
      const mask=strokeFootprint(kept,w,h,mm,{workspace:coarseWork});
      sh.mask=mask;sh.ids=mask;sh.id=1;
      sh.area=mask.reduce((s,v)=>s+v,0);
      sh.box={x0:w,y0:h,x1:-1,y1:-1};
      for(let q=0;q<mask.length;q++)if(mask[q]){const x=q%w,y=Math.floor(q/w);sh.box.x0=Math.min(sh.box.x0,x);sh.box.x1=Math.max(sh.box.x1,x);sh.box.y0=Math.min(sh.box.y0,y);sh.box.y1=Math.max(sh.box.y1,y);}
      return kept.length>0;
    });
    layer.area=layer.shapes.reduce((s,sh)=>s+sh.area,0);
  }
  return satisfied;
}
