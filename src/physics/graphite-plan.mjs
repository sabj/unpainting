// Keep the hand (including both seeded sines) in the same precision on every backend.
// A sample describes the moving point, never a cell or a deposit.
function walkGraphite(P, gi, o, visit) {
  const {seed, ordinal, pressureReference, width, vary, spacing, arcScale, usePointWidths} = o;
  let arc = 0, smax = pressureReference ?? 0;
  const sd = seed * 7.13 + (gi + ordinal) * 1.618;
  if (pressureReference === null) for (const q of P) smax = Math.max(smax, q.s ?? 1);
  for (let j = 1; j < P.length; j++) {
    const a = P[j-1], b = P[j], L = Math.hypot(b.x-a.x,b.y-a.y), m = Math.max(1, Math.ceil(L/spacing));
    const w = usePointWidths ? a.nw ?? width : width, dw = usePointWidths ? (b.nw ?? width)-w : 0;
    for (let q = 0; q <= m; q++) {
      const u = q/m, x = a.x+(b.x-a.x)*u+0.5, y = a.y+(b.y-a.y)*u+0.5;
      const sh = ((a.s ?? 1)+((b.s ?? 1)-(a.s ?? 1))*u)/(smax || 1);
      const role = Math.max(0,Math.min(1,sh)), s = (arc+L*u)*arcScale;
      const wander = 0.5+0.25*Math.sin(s*0.045+sd)+0.25*Math.sin(s*0.11+2.3*sd);
      const p = (1-vary+vary*wander)*(pressureReference === null ? 0.55+0.45*role : role);
      visit(x-0.5,y-0.5,(w+dw*u)/2+0.5,p);
    }
    arc += L;
  }
}

// One list of samples per 8x8 tile per stroke. The workgroup owns all additions
// to its cells, so crossing strokes never race and the order of rounding is fixed.
export function graphitePlan(w,h,items,o) {
  const tiles = new Map(), stride = Math.ceil(w/8);
  let x0=w,y0=h,x1=-1,y1=-1, count=0, runs=0;
  for (const {gesture,ordinal} of items) {
    let lastX,lastY,lastR,lastP;
    walkGraphite(gesture.points,ordinal,o,(x,y,r,p)=>{
      // Adjacent segments share an endpoint. Only omit an identical sample.
      if(x===lastX&&y===lastY&&r===lastR&&p===lastP)return;
      lastX=x;lastY=y;lastR=r;lastP=p;
      const left=Math.max(0,Math.ceil(x-r)), right=Math.min(w-1,Math.floor(x+r));
      const top=Math.max(0,Math.ceil(y-r)), bottom=Math.min(h-1,Math.floor(y+r));
      if (left>right || top>bottom) return;
      x0=Math.min(x0,left);y0=Math.min(y0,top);x1=Math.max(x1,right);y1=Math.max(y1,bottom);
      for(let ty=top>>3;ty<=bottom>>3;ty++) for(let tx=left>>3;tx<=right>>3;tx++) {
        const tile=ty*stride+tx;
        let list=tiles.get(tile); if(!list) tiles.set(tile,list=[]);
        let run=list.at(-1);
        if(run?.ordinal!==ordinal){list.push(run={ordinal,points:[]});runs++;}
        run.points.push(x-8*tx,y-8*ty,r,p);count++;
      }
    });
  }
  if (!count) return null;
  const index=new Uint32Array(4*(tiles.size+runs)), samples=new Float32Array(8*count);
  let t=0,b=tiles.size,a=0;
  for (const [tile,list] of tiles) {
    index.set([tile%stride*8,Math.floor(tile/stride)*8,b,b+list.length],4*t++);
    for(const {ordinal,points} of list){
      index.set([ordinal,a/8,(a+points.length*2)/8,t-1],4*b++);
      for(let q=0;q<points.length;q+=4){
        for(let j=0;j<4;j++){
          const v=points[q+j]; samples[a+j]=v; samples[a+4+j]=v-samples[a+j];
        }
        a+=8;
      }
    }
  }
  return {w,h,index,samples,strokes:items.length,tiles:tiles.size,runs,rect:[x0,y0,x1-x0+1,y1-y0+1],amount:o.amount,tooth:o.tooth};
}

export function unpackContacts({w,index,tiles,runs}, bits) {
  const byStroke=new Map();
  for(let r=0;r<runs;r++){
    const j=4*(tiles+r), id=index[j], t=index[j+3]*4, first=index[t]+index[t+1]*w;
    let cells=byStroke.get(id); if(!cells) byStroke.set(id,cells=[]);
    for(let q=0;q<64;q++) if(bits[2*r+(q>>5)] & (1<<(q&31))) cells.push(first+(q>>3)*w+(q&7));
  }
  return byStroke;
}
