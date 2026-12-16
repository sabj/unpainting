import {graphitePlan, unpackContacts} from './graphite-plan.mjs';
import {TAPE} from './brush.mjs';
// a slow wander in 0..1 along the arc length, seeded per stroke: the pressure a hand gives a line
const wander = (s, seed) => 0.5 + 0.25 * Math.sin(s * 0.045 + seed) + 0.25 * Math.sin(s * 0.11 + 2.3 * seed);

/** How proud each fibre stands, 0 (deepest hollow) to 1 (highest crest), from the paper's `proud` (5th to 95th percentile), kept on the paper. */
function proudness(paper) {
  if (paper._proudRank) return paper._proudRank;
  const src = paper.proud ?? paper.height, s = Float32Array.from(src).sort(), lo = s[Math.floor(0.05 * s.length)], hi = s[Math.floor(0.95 * s.length)], r = new Float32Array(src.length);
  for (let i = 0; i < src.length; i++) r[i] = Math.max(0, Math.min(1, (src[i] - lo) / (hi - lo || 1)));
  return (paper._proudRank = r);
}

/**
 * The share of a stroke's graphite a cell takes. The lead touches the fibres that stand proud and skips the hollows
 * between them; pressed lighter it touches fewer, so a light line breaks on the tooth and a firm one fills in.
 * `v` is the stroke's pressure there (0..1), `tooth` how much the paper's relief decides (0 none, 1 all).
 * Before: the paper's absolute height times 1.4, capped at 1, which every cell above 0.71 reached (half the sheet), so the
 * line hardly broke.
 */
export function toothTake(paper, i, v, tooth) {
  if (!(tooth > 0) || !(paper?.proud || paper?.height)) return 1;
  const gate = tooth * 0.8 * (1 - Math.min(1, v)), pr = proudness(paper)[i];
  return (1 - tooth) + tooth * Math.max(0, Math.min(1, (pr - gate) / (1 - gate)));
}

/**
 * Lay strokes [{points: [{x, y, s?}]}] (sheet cells) dry into sheet.D[k]. `amount` is the core's deposit (the
 * measured mean density), `width` the line's width in cells, `vary` how far pressure wanders (0..1).
 * Each cell keeps the most graphite any point of one stroke gives it (a max, so nothing pools); crossing strokes add.
 */
export function pencilDraw(sheet, strokes, k, { amount, width = 1.2, vary = 0.35, tooth = 0.4, spacing = 0.35, seed = 1, pressureReference = null, beforeStroke = null, afterStroke = null, trackMask = null, batchDryGate = false, arcScale = 1, skipOffSheetPlanning = false, usePointWidths = false, ordinal = 0 } = {}) {
  if (pressureReference !== null && (!Number.isFinite(pressureReference) || pressureReference <= 0)) throw new Error('pencil pressureReference must be finite and positive');
  // On a GPU sheet only the trajectory is planned here. The loop below is the CPU oracle.
  const { w, h } = sheet, paper = sheet.paper, D = sheet.D?.[k], gpu = sheet._gpu;
  let maxWidth=width;
  if(usePointWidths) for(const g of strokes) for(const p of g.points??[]) maxWidth=Math.max(maxWidth,p.nw??width);
  if(gpu) return drawGpu(sheet,strokes,k,{amount,width,vary,tooth,spacing,seed,pressureReference,arcScale,usePointWidths,ordinal},
    {beforeStroke,afterStroke,trackMask,batchDryGate,skipOffSheetPlanning},Math.ceil(maxWidth/2+1));
  const r = width / 2, R = Math.ceil(maxWidth / 2 + 1), best = new Map();
  let drawn = 0, cellsLaid = 0, offSheetSkipped=0;
  strokes.forEach((g, gi) => {
    const P = g.points; if (!P || P.length < 2) return;
    best.clear();
    if(skipOffSheetPlanning){let x0=Infinity,y0=Infinity,x1=-Infinity,y1=-Infinity;for(const p of P){x0=Math.min(x0,p.x);y0=Math.min(y0,p.y);x1=Math.max(x1,p.x);y1=Math.max(y1,p.y);}if(x1+.5+R<0||y1+.5+R<0||x0+.5-R>=w||y0+.5-R>=h){beforeStroke?.({gesture:g,ordinal:gi,cells:[]});drawn++;offSheetSkipped++;afterStroke?.({gesture:g,ordinal:gi,offSheet:true,skipped:true});return;}}
    let arc = 0; const sd = seed * 7.13 + (gi + ordinal) * 1.618;
    // the stroke's darkness from the plan's pressure share: over pressureReference when set, which keeps the line-role
    // hierarchy across strokes; otherwise normalised to the stroke's strongest point
    let smax = pressureReference ?? 0; if (pressureReference === null) for (const q of P) smax = Math.max(smax, q.s ?? 1);
    for (let j = 1; j < P.length; j++) {
      const a = P[j - 1], b = P[j], L = Math.hypot(b.x - a.x, b.y - a.y), m = Math.max(1, Math.ceil(L / spacing));
      for (let q = 0; q <= m; q++) {
        const u = q / m, x = a.x + (b.x - a.x) * u + 0.5, y = a.y + (b.y - a.y) * u + 0.5;
        const sh = ((a.s ?? 1) + ((b.s ?? 1) - (a.s ?? 1)) * u) / (smax || 1);
        const role = Math.max(0, Math.min(1, sh));
        const p = (1 - vary + vary * wander((arc + L * u) * arcScale, sd)) * (pressureReference === null ? 0.55 + 0.45 * role : role);
        for (let yy = Math.floor(y - R); yy <= Math.ceil(y + R); yy++) for (let xx = Math.floor(x - R); xx <= Math.ceil(x + R); xx++) {
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
          const contactRadius=usePointWidths?((a.nw??width)+((b.nw??width)-(a.nw??width))*u)/2:r;
          const cover = Math.min(1, contactRadius + 0.5 - Math.hypot(xx + 0.5 - x, yy + 0.5 - y)); if (cover <= 0) continue;
          const i = yy * w + xx, v = cover * p, o = best.get(i);
          if (o == null || v > o) best.set(i, v);
        }
      }
      arc += L;
    }
    beforeStroke?.({ gesture:g, ordinal:gi, cells:[...best.keys()] });
    if(TAPE && sheet._tape) TAPE.push({k:'g',pigment:k,points:P,options:{amount,width,vary,tooth,spacing,seed,pressureReference,arcScale,usePointWidths,ordinal:gi+ordinal}});
    for (const [i, v] of best) { D[i] += amount * v * toothTake(paper, i, v, tooth); cellsLaid++; }
    drawn++;
    afterStroke?.({gesture:g,ordinal:gi,offSheet:!best.size});
  });
  return { drawn, cells: cellsLaid, offSheetSkipped };
}

function drawGpu(sheet,strokes,k,o,{beforeStroke,afterStroke,trackMask,batchDryGate,skipOffSheetPlanning},R){
  const {w,h,_gpu:gpu}=sheet;
  const observed=!!(beforeStroke||afterStroke), counts=[];
  let drawn=0,offSheetSkipped=0,cellsLaid=0,wet=0;
  function flush(items){
    if(!items.length)return;
    const plan=graphitePlan(w,h,items.filter(item=>!item.skipped),o);
    // Contact-only queries are batched even when a capture or a dry gate must
    // run between strokes. They have no sheet inputs. Unobserved draws never
    // wait for the device unless the caller actually asks for the cell count.
    const contacts=()=>plan?unpackContacts(plan,gpu.graphiteContacts(plan)):new Map();
    const byStroke=observed?contacts():null;
    if(!observed&&plan&&trackMask==null)counts.push(contacts);
    const together=!afterStroke&&(!beforeStroke||batchDryGate);
    for(const item of items){
      const {gesture,ordinal,skipped}=item, cells=byStroke?.get(ordinal)??[];
      cellsLaid+=cells.length;
      beforeStroke?.({gesture,ordinal,cells});
      if(skipped){offSheetSkipped++;afterStroke?.({gesture,ordinal,offSheet:true,skipped:true});continue;}
      if(TAPE&&sheet._tape)TAPE.push({k:'g',pigment:k,points:gesture.points,options:{...o,ordinal:ordinal+o.ordinal}});
      if(!together&&cells.length)gpu.graphite(sheet,k,items.length===1?plan:graphitePlan(w,h,[item],o),trackMask);
      afterStroke?.({gesture,ordinal,offSheet:!cells.length});
    }
    if(together&&plan){
      const result=gpu.graphite(sheet,k,plan,trackMask);
      if(trackMask!=null){cellsLaid+=result[0];wet+=result[1];}
    }
  }
  let items=[],budget=0;
  strokes.forEach((gesture,ordinal)=>{
    const P=gesture.points; if(!P||P.length<2)return;
    drawn++;
    let skipped=false;
    if(skipOffSheetPlanning){
      let x0=Infinity,y0=Infinity,x1=-Infinity,y1=-Infinity;
      for(const p of P){x0=Math.min(x0,p.x);y0=Math.min(y0,p.y);x1=Math.max(x1,p.x);y1=Math.max(y1,p.y);}
      skipped=x1+.5+R<0||y1+.5+R<0||x0+.5-R>=w||y0+.5-R>=h;
    }
    items.push({gesture,ordinal,skipped});
    if(!skipped) for(let j=1;j<P.length;j++)budget+=2+Math.hypot(P[j].x-P[j-1].x,P[j].y-P[j-1].y)/o.spacing;
    if(budget>=32768||items.length>=512){flush(items);items=[];budget=0;}
  });
  flush(items);
  if(trackMask!=null)return {drawn,cells:cellsLaid,wet,offSheetSkipped};
  return {drawn,get cells(){
    if(counts.length&&!gpu.graphiteContacts)return null; // asynchronous browser replay
    for(const query of counts)for(const cells of query().values())cellsLaid+=cells.length;
    counts.length=0;return cellsLaid;
  },offSheetSkipped};
}
