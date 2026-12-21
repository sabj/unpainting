// Planned coverage uses the same towed section tuft as execution, including
// landing, pressure, turns and lift. No sheet pigment or target pixels are read.
import { createBrush, dip, candidateContact, ContactWorkspace, measureStrokeDeposits } from '../../physics/brush.mjs';

function paperCommands(strokes,paper,water,technique) {
  const pm=paper.mmPerCell;
  if (!(pm>0)) throw Error('deposited coverage needs the declared execution paper cell size');
    return  strokes.filter(st=>st.radiusMm>0&&st.points?.length>=2).map(st=>{
      const radius=st.radiusMm/pm;
      return {settings:{model:'section',radius,variety:st.variety??0,flat:Boolean(st.flat),bladeAngle:st.angle??90,
        bristles:Math.max(12,Math.ceil(radius*2)),capacity:100,belly:12,feed:.4,give:.9,free:.4,film:.25,stiffness:8,wetMix:technique?.wetMix??.55,bridge:technique?.bridge??.78,bridgeSoft:technique?.bridgeSoft??2.2},
        path:st.points.map(p=>({x:p[0]/pm,y:p[1]/pm,r:radius*(p[4]??1),p:p[2]??1})),water:(st.waterLoad??water)*(st.water??1),concentration:st.charge??1,upright:st.held==='fixed'};
    });
}

function projectedDeposit(strokes,paper,w,h,mm,origin,water,technique) {
  const pm=paper.mmPerCell,deposited=(paper.measureDeposits ?? measureStrokeDeposits)(paperCommands(strokes,paper,water,technique),paper),out=new Float32Array(w*h);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++) {
    const ax=(origin[0]+x*mm)/pm,bx=(origin[0]+(x+1)*mm)/pm,ay=(origin[1]+y*mm)/pm,by=(origin[1]+(y+1)*mm)/pm;
    const sx0=Math.max(0,Math.floor(ax+1e-9)),sx1=Math.min(paper.w,Math.ceil(bx-1e-9)),sy0=Math.max(0,Math.floor(ay+1e-9)),sy1=Math.min(paper.h,Math.ceil(by-1e-9));
    let amount=0;
    for(let sy=sy0;sy<sy1;sy++)for(let sx=sx0;sx<sx1;sx++) amount+=deposited[sy*paper.w+sx]*Math.max(0,Math.min(bx,sx+1)-Math.max(ax,sx))*Math.max(0,Math.min(by,sy+1)-Math.max(ay,sy));
    out[y*w+x]=amount/((bx-ax)*(by-ay));
  }
  return out;
}

/** Union of contacts on a physical grid. With execution paper, it is measured
 * pigment delivery; without a surface it remains a geometric admission bound. */
export function strokeFootprint(strokes, w, h, mm, { origin = [0, 0], mask = new Uint8Array(w * h), workspace = new ContactWorkspace(), paper = null, water = .62, technique = null } = {}) {
  if (paper) {
    const deposited=projectedDeposit(strokes,paper,w,h,mm,origin,water,technique);
    for(let q=0;q<mask.length;q++)if(deposited[q]>1e-12)mask[q]=1;
    return mask;
  }
  for (const i of strokeContactCells(strokes,w,h,mm,{origin,workspace})) mask[i]=1;
  return mask;
}

/** Sparse primary contact, using the identical native grid and tuft geometry.
 * Reuse the workspace across small marks instead of allocating sheet-sized
 * masks for each point. The returned cell list owns its storage. */
export function strokeContactCells(strokes,w,h,mm,{origin=[0,0],workspace=new ContactWorkspace(),water=.76,paper=null}={}) {
  const sheet={w,h,K:1,paper:paper??{mmPerCell:mm}}, cells=new Set();
  for(const st of strokes) {
    if(!(st.radiusMm>0)||st.points?.length<2)continue;
    const radius=st.radiusMm/mm;
    const brush=createBrush({model:'section',radius,flat:Boolean(st.flat),bladeAngle:st.angle??90,variety:st.variety??(st.seed==null?0:undefined),seed:st.seed??3,capacity:100,belly:12,feed:.4,give:.9,free:.4,film:.25,stiffness:8});
    if(st.seed!=null)dip(brush,{water:st.waterLoad??water,conc:[1]});
    const path=st.points.map(q=>({x:(q[0]-origin[0])/mm,y:(q[1]-origin[1])/mm,r:radius*(q[4]??1),p:q[2]??1}));
    const contact=candidateContact(brush,sheet,path,{workspace,includeTouched:false,upright:st.held==='fixed',...(st.seed!=null?{spacing:.7*Math.max(1,w/540)}:{})});
    for(const i of contact.cells)if(contact.primaryMask[i])cells.add(i);
  }
  return [...cells];
}

/** Turn a submitted point or stationary fragment into a press-and-move mark.
 * The returned geometry must also be passed to the executor. */
export function executableStroke(stroke) {
  if (!stroke.points?.length) throw Error('stroke needs submitted geometry');
  if (stroke.points.some((p, i, a) => i && Math.hypot(p[0] - a[i - 1][0], p[1] - a[i - 1][1]) > 0)) return stroke;
  const p = stroke.points[0], reach = Math.max(.025, stroke.radiusMm / 4);
  return { ...stroke, points: [[p[0] - reach, p[1], ...p.slice(2)], [...p], [p[0] + reach, p[1], ...p.slice(2)]] };
}

/** Deposited contact with the commanded charge, including overlapping strokes.
 * No intended polygon cells can enter this record. */
export function strokeDeposits(strokes, w, h, mm, options = {}) {
  if (options.paper) return projectedDeposit(strokes,options.paper,w,h,mm,options.origin??[0,0],options.water??.62,options.technique);
  const amounts = new Float32Array(w * h), workspace=options.workspace??new ContactWorkspace();
  for (const st of strokes) {
    const charge = st.charge ?? 1;
    if (!(charge >= 0) || !Number.isFinite(charge)) throw Error('stroke charge must be finite and nonnegative');
    for (const q of strokeContactCells([st],w,h,mm,{...options,workspace})) amounts[q] += charge;
  }
  return amounts;
}

/** Link observed features to commanded strokes with positive contact in their geometry.
 * This is geometry retention, separate from the optical undercoat/delivery estimate. */
export function* retentionLedger(features, passages, w, h, mm) {
  const byColour = new Map(), byId = new Map(), workspace = new ContactWorkspace();
  for (const p of passages) for (const [i, st] of (p.strokes ?? []).entries()) {
    const record = { passage: p.id, stroke: i, footprint: null, st };
    const colours = new Set([p.colour].filter(Boolean).map(c => c.map(Math.round).join(',')));
    for (const key of colours) {
      if (!byColour.has(key)) byColour.set(key, []);
      byColour.get(key).push(record);
    }
    for (const id of st.featureIds ?? []) {
      if (!byId.has(id)) byId.set(id, []);
      byId.get(id).push(record);
    }
  }
  for (const f of features) {
    const strokes = [], covered=new Set();
    const candidates = new Set([...(byColour.get(f.colour.join(',')) ?? []), ...(byId.get(f.id) ?? [])]);
    for (const rec of candidates) {
      if (!rec.footprint) {
        rec.footprint = new Set(strokeContactCells([rec.st],w,h,mm,{workspace}));
      }
      const hit=f.cells.filter(q=>rec.footprint.has(q));
      if(hit.length){strokes.push({passage:rec.passage,stroke:rec.stroke});for(const q of hit)covered.add(q);}
    }
    yield { ...f, strokes, coveredCells:[...covered], fullyCovered:covered.size===f.cells.length };
  }
}

/** Resolve reserve collisions by changing commanded contact, never by clipping
 * the booked mask. Lift locally where the declared brush cannot meet the edge.
 * The fill planner measures and reports the resulting unresolved geometry. */
export function reserveSafeStrokes(strokes, barred, w, h, mm, { origin = [0,0], workspace = new ContactWorkspace() } = {}) {
  if (!barred?.some(Boolean)) return strokes;
  const safe = [];
  for (const original of strokes) {
    const st = { ...original, points: original.points.map(p=>[...p]) };
    for (let attempt=0; attempt<24; attempt++) {
      const contact = strokeContactCells([st], w, h, mm, {origin,workspace});
      const collisions = contact.filter(q => barred[q]);
      if (!collisions.length) break;
      if (!attempt) {
        const dense = [st.points[0]], step = Math.max(mm,st.radiusMm/2);
        for(let i=1;i<st.points.length;i++) {
          const a=st.points[i-1],b=st.points[i],n=Math.max(1,Math.ceil(Math.hypot(b[0]-a[0],b[1]-a[1])/step));
          for(let j=1;j<=n;j++) { const t=j/n; dense.push(a.map((v,k)=>v+((b[k]??v)-v)*t)); }
        }
        st.points=dense;
      }
      const reach = 4 * st.radiusMm + 2 * mm;
      for(const p of st.points) if(collisions.some(q=>Math.hypot(origin[0]+(q%w+.5)*mm-p[0],origin[1]+(Math.floor(q/w)+.5)*mm-p[1])<=reach)) {
        p[2] = attempt===23 ? 0 : (p[2]??1)/2;
      }
    }
    const cells = strokeContactCells([st], w, h, mm, {origin,workspace});
    if (cells.some(q=>barred[q])) throw Error('declared brush cannot resolve a reserved contact');
    if(cells.length) safe.push(st);
  }
  return safe;
}

/** Positive pigment laid by the commanded loaded brush on an integer crop of
 * the execution paper. Integer translation retains native relief and phase. */
export function depositedContactCells(strokes,paper,options) {
  return depositedContact(strokes,paper,options,false);
}

export function hasDepositedContact(strokes,paper,options) {
  return depositedContact(strokes,paper,options,true);
}

function depositedContact(strokes,paper,{water=.76,technique=null,finalWidth=paper.w}={},any) {
  if(!strokes.length)return any ? false : [];
  const mm=paper.mmPerCell;
  let ax=Infinity,ay=Infinity,bx=-Infinity,by=-Infinity,radius=0;
  for(const s of strokes){radius=Math.max(radius,s.radiusMm);for(const p of s.points){ax=Math.min(ax,p[0]/mm);ay=Math.min(ay,p[1]/mm);bx=Math.max(bx,p[0]/mm);by=Math.max(by,p[1]/mm);}}
  const pad=4*radius/mm+4,x0=Math.max(0,Math.floor(ax-pad)),y0=Math.max(0,Math.floor(ay-pad));
  const w=Math.max(1,Math.min(paper.w,Math.ceil(bx+pad))-x0),h=Math.max(1,Math.min(paper.h,Math.ceil(by+pad))-y0);
  if (paper.measureContact || paper.measureDeposits) {
    const commands = paperCommands(strokes,paper,water,technique);
    for (const [i,c] of commands.entries()) {
      c.settings.seed = strokes[i].seed ?? 3;
      c.spacing = .7 * Math.max(1,finalWidth/540);
    }
    if (paper.measureContact) return paper.measureContact(commands,[x0,y0,w,h],any);
    const film = paper.measureDeposits(commands), cells = [];
    for (let y=y0; y<y0+h; y++) for (let x=x0; x<x0+w; x++) {
      const q = y*paper.w+x;
      if (film[q]>1e-12) cells.push(q);
    }
    return any ? cells.length>0 : cells;
  }
  const crop={...paper,w,h,n:w*h};
  for(const [key,v] of Object.entries(paper))if(ArrayBuffer.isView(v)&&v.length===paper.w*paper.h){const a=new v.constructor(w*h);for(let y=0;y<h;y++)a.set(v.subarray((y+y0)*paper.w+x0,(y+y0)*paper.w+x0+w),y*w);crop[key]=a;}
  const commands=paperCommands(strokes.map(s=>({...s,points:s.points.map(p=>[p[0]-x0*mm,p[1]-y0*mm,...p.slice(2)])})),crop,water,technique);
  for(const [i,c]of commands.entries()){c.settings.seed=strokes[i].seed??3;c.spacing=.7*Math.max(1,finalWidth/540);}
  const film=measureStrokeDeposits(commands,crop),cells=[];
  for(let q=0;q<film.length;q++)if(film[q]>1e-12)cells.push((Math.floor(q/w)+y0)*paper.w+q%w+x0);
  return any ? cells.length>0 : cells;
}
