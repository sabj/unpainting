// Test oracle for the tiled command stream, independent of the production shader.
import {toothTake} from '../graphite.mjs';

export function graphiteFixture(plan, paper, D) {
  const {index,samples,w,h,runs,tiles,amount,tooth}=plan, bits=new Uint32Array(2*runs);
  for(let r=0;r<runs;r++){
    const j=4*(tiles+r), t=4*index[j+3];
    for(let lane=0;lane<64;lane++){
      const x=lane%8, y=lane>>3, xx=x+index[t], yy=y+index[t+1];
      if(xx>=w||yy>=h)continue;
      const i=yy*w+xx;
      let best=-1;
      for(let a=index[j+1]*8;a<index[j+2]*8;a+=8){
        const dx=(samples[a]+samples[a+4])-x,dy=(samples[a+1]+samples[a+5])-y;
        const cover=Math.min(1,samples[a+2]+samples[a+6]-Math.hypot(dx,dy));
        if(cover>0)best=Math.max(best,cover*(samples[a+3]+samples[a+7]));
      }
      if(best<0)continue;
      bits[r*2+(lane>>5)]|=1<<(lane&31);
      if(D)D[i]+=Math.fround(amount*best*toothTake(paper,i,best,tooth));
    }
  }
  return bits;
}
