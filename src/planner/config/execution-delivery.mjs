// Execution receipts contain sheet pigment only. Intended masks and prepared
// drawing files cannot supply evidence of delivered ink or watercolour.
export function deliveryRecord(id, before, after) {
  if (!id || !before.length || before.length !== after.length || before.some((a,j)=>a.length!==after[j].length)) throw Error('delivery measurement needs matching pigment planes and a passage');
  const deposits=before.map((a,j)=>Float32Array.from(a,(v,q)=>after[j][q]-v));
  const cells=[];
  for(let q=0;q<before[0].length;q++)if(deposits.some(a=>a[q]!==0))cells.push(q);
  return {id,cells:Uint32Array.from(cells),deposits:deposits.map(a=>Float32Array.from(cells,q=>a[q]))};
}

export function measuredUndercoat(planes, mask) {
  if (!planes.length || planes.some(a=>a.length!==mask.length)) throw Error('undercoat measurement needs native pigment planes');
  let cells=0,wet=0;
  const mix=planes.map(()=>0);
  for(let q=0;q<mask.length;q++)if(mask[q]) {
    cells++;
    const total=planes.reduce((s,a)=>s+a[q],0);
    if(total>0){wet++;for(let j=0;j<mix.length;j++)mix[j]+=planes[j][q];}
  }
  if(!cells)throw Error('undercoat measurement has no brush footprint');
  return {underShare:wet/cells,underFilm:wet?mix.reduce((s,v)=>s+v,0)/wet:0,mix:mix.map(v=>v/cells)};
}

// A passage's film demand and native pigment balance. This includes every
// reservoir (the caller supplies thickness), without sampling the subject.
export function washDelivery(before, after, mask, mix, { width, scale = 1, share = 1 } = {}) {
  const added = mix.map(() => 0), inside = mix.map(() => 0), prior = mix.map(() => 0);
  let cells = 0, covered = 0, increased = 0;
  for (let q = 0; q < after[0].length; q++) {
    const i = Math.floor(Math.floor(q / width) / scale) * (width / scale) + Math.floor(q % width / scale);
    let old = 0, now = 0;
    for (let j = 0; j < mix.length; j++) {
      const a = before[j][q], b = after[j][q], d = b - a;
      added[j] += d;
      if (mask[i]) { inside[j] += d; prior[j] += a; old += a; now += b; }
    }
    if (mask[i]) { cells++; if (now > 0) covered++; if (now > old) increased++; }
  }
  return washDeliveryOf({ added, inside, prior, cells, covered, increased }, mix, share);
}
/** washDelivery's record from its sums (a GPU sheet works them out where its layers are: GpuLink.deliveries). */
export function washDeliveryOf({ added, inside, prior, cells, covered, increased }, mix, share = 1) {
  return { cells, commandedPigment: mix.map(v => v * cells * share), netSheetPigment: added,
    netFootprintPigment: inside, priorFootprintPigment: prior,
    pigmentOutsideFootprint: added.map((v,j) => v - inside[j]),
    coveredCells: covered, increasedCells: increased,
    meaning: 'native total pigment change during this passage; regional net includes transport of prior paint' };
}

export function inkExecution(stroke, cells, medium, deposited = null) {
  if(!Number.isInteger(cells)||cells<0)throw Error('ink execution needs a measured cell count');
  if(!cells||!(stroke.dark>0)||!(medium==='ink'||medium.endsWith('-ink')))return null;
  if(!stroke.outline?.length||(!stroke.path?.length&&!stroke.fill))throw Error('executed ink needs a sheet-unit path or declared fill, with its outline');
  if(!deposited)throw Error('executed ink needs measured native deposited cells');
  if(deposited&&!deposited.indices?.length)return null;
  return {...stroke,medium,depositedCells:deposited?.indices.length??cells,...(deposited?{deposited}: {})};
}
