// Consume a prepared drawing's measured line weight. No image is opened here.
// Width and optical strength are separate: darkening a thin outline cannot
// reproduce a broad pen stroke. The same geometry rule applies to graphite.
export function measuredDrawingWeight(doc) {
  if(doc.chosen==='lines edit')return doc;
  return {...doc,strokes:doc.strokes.map(s=>{
    const target=s.sourceLine?.widthMm;
    if(s.lineWeight||s.fill||['fill','tone'].includes(s.part)||s.piece==='shade'||!(target>0)||s.path?.length<2||s.widths?.length!==s.path.length)return s;
    const widths=s.widths.filter(w=>w>0).sort((a,b)=>a-b),median=widths[widths.length>>1];
    if(!(median>0))return s;
    const scale=target/median,newWidths=s.widths.map(w=>w*scale);
    if(Math.abs(scale-1)<=1e-6)return {...s,widths:newWidths,lineWeight:{from:'prepared line width',fittedMedianMm:median,measuredMm:target,scale}};
    // Widen each existing piece about the submitted centreline. Rebuilding
    // one ribbon from that line would connect the fitter's separate pieces
    // across lifted gaps, and discard outlined strokes' measured weight.
    // Decide per connected ring (never per vertex) so rings never fold or
    // self-intersect, and detached off-axis islands stay untouched.
    const maxRibbonDist=Math.max(median,0.1)*2.0+0.25;
    const outline=s.outline.map(ring=>{
      const proj=ring.map(p=>{
        let closest=null,best=Infinity;
        for(let i=1;i<s.path.length;i++) {
          const a=s.path[i-1],b=s.path[i],dx=b[0]-a[0],dy=b[1]-a[1],length=dx*dx+dy*dy;
          const t=length?Math.max(0,Math.min(1,((p[0]-a[0])*dx+(p[1]-a[1])*dy)/length)):0;
          const q=[a[0]+t*dx,a[1]+t*dy],distance=(p[0]-q[0])**2+(p[1]-q[1])**2;
          if(distance<best){best=distance;closest=q;}
        }
        return {p,closest,dist:Math.sqrt(best)};
      });
      let ringMax=0;
      for(const item of proj) if(item.dist>ringMax) ringMax=item.dist;
      if(!(ringMax>1e-9)||ringMax>maxRibbonDist) return ring.map(p=>[p[0],p[1]]);
      // One uniform scale per ring preserves topology and winding, capped so
      // no ribbon vertex expands wider than the measured target line width.
      const capFactor=(0.75*target+0.15)/ringMax;
      const factor=scale>1?Math.min(scale,Math.max(1,capFactor)):scale;
      return proj.map(({p,closest})=>[closest[0]+(p[0]-closest[0])*factor,closest[1]+(p[1]-closest[1])*factor]);
    });
    return {...s,widths:newWidths,outline,lineWeight:{from:'prepared line width',fittedMedianMm:median,measuredMm:target,scale}};
  })};
}
