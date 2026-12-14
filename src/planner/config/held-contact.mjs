// Fit the hand to a held edge with the painter's towed, loaded section tuft.
// The outline is a constraint on the motion, never a clip on the paint.
import {createBrush,dip,candidateContact,ContactWorkspace} from '../../physics/brush.mjs';
import {roundHalfWidth,roundPressure} from '../../physics/round-width.mjs';
import {depositedContactCells} from '../washes/wash-coverage.mjs';

const project=(x,y,a,b)=>{const dx=b[0]-a[0],dy=b[1]-a[1],t=Math.max(0,Math.min(1,((x-a[0])*dx+(y-a[1])*dy)/(dx*dx+dy*dy||1)));return [a[0]+t*dx,a[1]+t*dy];};
export function heldContactField(loops,w,h,mm,edges=null) {
  const segments=loops.flatMap(l=>l.points.map((a,i)=>[a,l.points[(i+1)%l.points.length],!l.soft?.[i]]));
  const cache=new Map(),bins=new Map(),pitch=4;
  const key=(x,y)=>`${x},${y}`;
  for(const [i,[a,b]] of segments.entries())for(let y=Math.floor(Math.min(a[1],b[1])/pitch);y<=Math.floor(Math.max(a[1],b[1])/pitch);y++)for(let x=Math.floor(Math.min(a[0],b[0])/pitch);x<=Math.floor(Math.max(a[0],b[0])/pitch);x++){const k=key(x,y);if(!bins.has(k))bins.set(k,[]);bins.get(k).push(i);}
  const boundary=[], bBins=new Map();
  for(const b of edges?.boundaries??[])for(const q of b.cells){
    const px=(q%w+.5)*mm,py=(Math.floor(q/w)+.5)*mm,entry=[px,py,b.kind==='held',boundary.length];
    boundary.push(entry);
    const bk=key(Math.floor(px/pitch),Math.floor(py/pitch));
    if(!bBins.has(bk))bBins.set(bk,[]);
    bBins.get(bk).push(entry);
  }
  // Scan conversion uses exact polygon crossings at native cell centres.
  const inside=new Uint8Array(w*h);
  for(let y=0;y<h;y++){
    const Y=(y+.5)*mm,xs=[];
    for(const [a,b] of segments)if((a[1]>Y)!==(b[1]>Y))xs.push(a[0]+(Y-a[1])*(b[0]-a[0])/(b[1]-a[1]));
    xs.sort((a,b)=>a-b);
    for(let i=0;i+1<xs.length;i+=2)for(let x=Math.max(0,Math.ceil(xs[i]/mm-.5));x<Math.min(w,Math.ceil(xs[i+1]/mm-.5));x++)inside[y*w+x]=1;
  }
  const nearest=(x,y)=>{
    const gx=Math.floor(x/pitch),gy=Math.floor(y/pitch);let best=null,d=Infinity;
    for(let r=0;r<100;r++){
      for(let yy=gy-r;yy<=gy+r;yy++)for(let xx=gx-r;xx<=gx+r;xx++)if(!r||Math.abs(xx-gx)===r||Math.abs(yy-gy)===r)for(const i of bins.get(key(xx,yy))??[]){const [a,b,held]=segments[i],p=project(x,y,a,b),dd=Math.hypot(p[0]-x,p[1]-y);if(dd<d){d=dd;best={x:p[0],y:p[1],d,held};}}
      if(best&&d<(r-1)*pitch)break;
    }
    if(best&&boundary.length){
      const bx=Math.floor(best.x/pitch),by=Math.floor(best.y/pitch);let bd=Infinity,bestIdx=Infinity,proved=false;
      for(let r=0;r<32;r++){
        for(let yy=by-r;yy<=by+r;yy++)for(let xx=bx-r;xx<=bx+r;xx++)if(!r||Math.abs(xx-bx)===r||Math.abs(yy-by)===r)for(const p of bBins.get(key(xx,yy))??[]){
          const dd=(p[0]-best.x)**2+(p[1]-best.y)**2;
          if(dd<bd||(dd===bd&&p[3]<bestIdx)){bd=dd;bestIdx=p[3];best.held=p[2];}
        }
        if(bestIdx<Infinity&&r>=2&&bd<((r-1)*pitch)**2){proved=true;break;}
      }
      if(!proved)for(const p of boundary){
        const dd=(p[0]-best.x)**2+(p[1]-best.y)**2;
        if(dd<bd||(dd===bd&&p[3]<bestIdx)){bd=dd;bestIdx=p[3];best.held=p[2];}
      }
    }
    return best;
  };
  return {inside,nearest,at(q){if(inside[q])return null;if(!cache.has(q)){const p=nearest((q%w+.5)*mm,(Math.floor(q/w)+.5)*mm);cache.set(q,p?.held?p:null);}return cache.get(q);}};
}

/** Correct local placement first; a smaller available belly preserves the asked
 * transverse contact when a long towed body cannot turn in the intended shape. */
export function fitHeldStrokes(strokes,field,w,h,mm,{water=.76,kitMm=[],barred=null,workspace=new ContactWorkspace(),finalWidth=w,paper=null,alternatives=true}={}) {
  const sheet={w,h,K:1,paper:paper??{mmPerCell:mm}};
  const contact=st=>{
    const radius=st.radiusMm/mm,b=createBrush({model:'section',radius,flat:Boolean(st.flat),bladeAngle:st.angle??90,variety:0,seed:st.seed,capacity:100,belly:12,feed:.4,give:.9,free:.4,film:.25,stiffness:8});
    dip(b,{water:st.waterLoad??water,conc:[1]});
    const path=st.points.map(p=>({x:p[0]/mm,y:p[1]/mm,r:radius*(p[4]??1),p:p[2]??1}));
    const c=candidateContact(b,sheet,path,{workspace,includeTouched:false,upright:st.held==='fixed',spacing:.7*Math.max(1,finalWidth/540)});
    return c.cells.filter(q=>c.primaryMask[q]);
  };
  const collision=q=>{
    if(barred?.[q]){
      const x=q%w,y=Math.floor(q/w);
      for(let r=1;r<60;r++){
        let best=null,d=Infinity;
        for(let yy=Math.max(0,y-r);yy<=Math.min(h-1,y+r);yy++)for(let xx=Math.max(0,x-r);xx<=Math.min(w-1,x+r);xx++)if(Math.abs(xx-x)===r||Math.abs(yy-y)===r){const i=yy*w+xx,dd=Math.hypot(xx-x,yy-y);if(!barred[i]&&(!field||field.inside[i])&&dd<d){best={x:(xx+.5)*mm,y:(yy+.5)*mm,d:dd*mm,held:true};d=dd;}}
        if(best)return best;
      }
    }
    return field?.at(q);
  };
  return strokes.flatMap(original=>{
    let st={...original,variety:0,seed:original.seed??(31+Math.abs(Math.round(original.points[0][0]*1000+original.points[0][1]*10000))%100000),points:original.points.map(p=>[...p])};
    let dense=false,best=null,least=Infinity,stalled=0;
    for(let attempt=0;attempt<80;attempt++){
      let cells=contact(st);
      const hits=cells.map(q=>[q,collision(q)]).filter(e=>e[1]);
      if(!hits.length&&cells.length){
        const a=st.points[0],b=st.points.at(-1);
        if(paper&&Math.hypot(b[0]-a[0],b[1]-a[1])<=2*st.radiusMm&&!depositedContactCells([st],paper,{water,finalWidth}).length)cells=[];
        else return [st];
      }
      if(!cells.length && !st.points.some(p=>(p[2]??1)>=.02))return [st];
      const score=hits.reduce((v,[q,b])=>v+b.d+mm,0);
      if(cells.length&&score<least){least=score;best={...st,points:st.points.map(p=>[...p])};stalled=0;}else stalled++;
      if(!cells.length){
        // A live point between cell samples is placed on the nearest paper
        // sample; retain its pressure, length, colour and physical brush.
        const p=st.points.find(q=>(q[2]??1)>=.02)??st.points[0];
        let target=null,d=Infinity;
        const gx=Math.floor(p[0]/mm),gy=Math.floor(p[1]/mm),reach=Math.max(4,Math.ceil(4*st.radiusMm/mm));
        for(let y=Math.max(0,gy-reach);y<=Math.min(h-1,gy+reach);y++)for(let x=Math.max(0,gx-reach);x<=Math.min(w-1,gx+reach);x++){
          const q=y*w+x,dd=Math.hypot((x+.5)*mm-p[0],(y+.5)*mm-p[1]);
          if((!field||field.inside[q])&&!barred?.[q]&&dd<d){d=dd;target=[(x+.5)*mm,(y+.5)*mm];}
        }
        if(target)st.points=st.points.map(q=>[q[0]+target[0]-p[0],q[1]+target[1]-p[1],...q.slice(2)]);
        if(attempt>8)for(const p of st.points)if((p[2]??1)>=.02)p[2]=Math.min(1.2,Math.max(.04,(p[2]??1)*1.2));
        continue;
      }
      if(!dense){
        const points=[st.points[0]],step=Math.max(mm,st.radiusMm/2);
        for(let i=1;i<st.points.length;i++){const a=st.points[i-1],b=st.points[i],n=Math.max(1,Math.ceil(Math.hypot(b[0]-a[0],b[1]-a[1])/step));for(let j=1;j<=n;j++)points.push(a.map((v,k)=>v+((b[k]??v)-v)*j/n));}
        st.points=points;dense=true;
      }
      if(stalled===4){
        const width=[...kitMm].sort((a,b)=>b-a).find(v=>v<2*st.radiusMm-1e-6);
        if(width&&!st.flat){const r=width/2;st.points=st.points.map(p=>[p[0],p[1],roundPressure(roundHalfWidth(st.radiusMm,p[2]??1),r),...p.slice(3)]);st.radiusMm=r;best=null;least=Infinity;}
      }
      const changes=st.points.map(()=>({x:0,y:0,d:0}));
      for(const [q,b] of hits){
        const x=(q%w+.5)*mm,y=(Math.floor(q/w)+.5)*mm,dist=Math.hypot(b.x-x,b.y-y)||mm,dx=(b.x-x)/dist*(dist+mm*.55),dy=(b.y-y)/dist*(dist+mm*.55);
        let at=0,near=Infinity;
        for(let i=0;i<st.points.length;i++){const p=st.points[i],d=Math.hypot(p[0]-x,p[1]-y);if(d<near){near=d;at=i;}}
        const reach=Math.max(2,Math.ceil(2*st.radiusMm/Math.max(mm,st.radiusMm/2)));
        for(let i=Math.max(0,at-reach);i<=Math.min(st.points.length-1,at+reach);i++){const f=1-Math.abs(i-at)/(reach+1),d=dist*f;if(d>changes[i].d)changes[i]={x:dx*f,y:dy*f,d};}
      }
      if(stalled>=5 && best){
        st={...best,points:best.points.map(p=>[...p])};
        // Only the offending run bears less of the belly. The rest of the
        // wash keeps its original pressure and soft-edge handling.
        for(const p of st.points)if(hits.some(([q])=>Math.hypot((q%w+.5)*mm-p[0],(Math.floor(q/w)+.5)*mm-p[1])<4*st.radiusMm+mm))p[2]=Math.max(.021,(p[2]??1)*.7);
        best=null;least=Infinity;stalled=0;
      }else st.points=st.points.map((p,i)=>[p[0]+changes[i].x,p[1]+changes[i].y,...p.slice(2)]);
    }
    if(alternatives){
      const variants=[{...original,points:[...original.points].reverse()},
        {...original,flat:true,angle:0},{...original,flat:true,angle:0,points:[...original.points].reverse()}];
      for(const candidate of variants)try{return fitHeldStrokes([candidate],field,w,h,mm,{water,kitMm,barred,workspace,finalWidth,paper,alternatives:false});}catch(error){if(!error.message.startsWith('loaded brush cannot'))throw error;}
    }
    if(original.points.length>2){
      const mid=Math.floor(original.points.length/2);
      return fitHeldStrokes([{...original,points:original.points.slice(0,mid+1)},{...original,points:original.points.slice(mid)}],field,w,h,mm,{water,kitMm,barred,workspace,finalWidth,paper,alternatives});
    }
    if(alternatives && original.points.length===2){
      const [a,b]=original.points,length=Math.hypot(b[0]-a[0],b[1]-a[1]);
      if(length>mm){
        const mid=a.map((v,k)=>(v+(b[k]??v))/2);
        return fitHeldStrokes([{...original,points:[a,mid]},{...original,points:[mid,b]}],field,w,h,mm,{water,kitMm,barred,workspace,finalWidth,paper,alternatives});
      }
      // A sub-cell remnant is a real point press. Find the nearest permitted
      // paper sample and exercise a live, centred pull there with the kit's
      // point. No polygon cell earns credit until pigment actually lands.
      const mx=(a[0]+b[0])/2,my=(a[1]+b[1])/2,centres=[];
      const r=Math.min(original.radiusMm,...kitMm.map(v=>v/2)),reach=Math.max(mm*2,original.radiusMm*2);
      for(let y=Math.max(0,Math.floor((my-reach)/mm));y<Math.min(h,Math.ceil((my+reach)/mm));y++)for(let x=Math.max(0,Math.floor((mx-reach)/mm));x<Math.min(w,Math.ceil((mx+reach)/mm));x++){
        const q=y*w+x;if((!field||field.inside[q])&&!barred?.[q])centres.push([(x+.5)*mm,(y+.5)*mm]);
      }
      centres.sort((p,q)=>Math.hypot(p[0]-mx,p[1]-my)-Math.hypot(q[0]-mx,q[1]-my));
      const angle=Math.atan2(b[1]-a[1],b[0]-a[0]);
      for(const [x,y]of centres.slice(0,16))for(const heading of [angle,angle+Math.PI,angle+Math.PI/2])for(const p of [.04,.06,.1,.16,.25,.4,.65,1]){
        const dx=Math.cos(heading)*Math.min(mm/4,Math.max(.025,length/2)),dy=Math.sin(heading)*Math.min(mm/4,Math.max(.025,length/2));
        const candidate={...original,flat:false,radiusMm:r,variety:0,seed:st.seed,points:[[x-dx,y-dy,p],[x,y,p],[x+dx,y+dy,p]]};
        const cells=contact(candidate);
        if(!cells.length||cells.some(collision))continue;
        if(paper&&!depositedContactCells([candidate],paper,{water,finalWidth}).length)continue;
        return [candidate];
      }
    }
    throw new Error('loaded brush cannot meet held boundary; no contact booked: '
+JSON.stringify({radiusMm:st.radiusMm,points:original.points.length,start:original.points[0],least}));
  });
}
