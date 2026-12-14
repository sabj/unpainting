// Sessions must not cross a glaze, ordered subject or shadow boundary.
const washStep = l => l.shapes?.[0]?._valuePlan?.id?.split('/')[1] ?? String(l.value);
export function sameWash(a, b) {
  return !!(a && b && a.value === b.value && a._valuePhase === b._valuePhase &&
    a._valuePhase !== 'shadow' && washStep(a) === washStep(b) &&
    (a._subject?.rank ?? null) === (b._subject?.rank ?? null) &&
    (a._order?.region ?? null) === (b._order?.region ?? null));
}

// --- folded from wash-weights.mjs ---
// Shares of a wash: how a cell's demand is split across the value bands, and how one passage's charge is split
// across its pans. No target data is read at paint time.

// The value bands of one cell never ask for more than the whole of its demand.
export function normalizeWashWeights(weights) {
  for(let i=0;i<weights[0].length;i++) {
    const sum=weights.reduce((s,a)=>s+a[i],0);
    if(sum>1) for(const a of weights) a[i]/=sum;
  }
}

// Each pan's share of a passage's charge.
export function shapeMix(shape) {
  const total=shape.mix.reduce((s,v)=>s+v,0);
  return shape.mix.map(v=>total>0?v/total:0);
}

// --- folded from prewet-order.mjs ---
// When a wet-on-wet passage's clean water goes down. The scrap swatch that charges the passage (scrap-swatch.mjs) wets
// each lane just before the loaded brush follows it, so the brush meets a freshly wet bed. A passage wetted along its
// own lanes is wetted the same way, each lane just ahead of the brush. Wetting every lane first lets the early lanes
// soak in while the later ones are wetted, so the brush meets a drier bed than on its swatch and lays more than it was
// charged for: a drier bed draws more paint out of the brush.
// A passage wetted over a shape other than its lanes (a graded wash's reach past its edge, an inset) is wetted whole
// first, and a passage that prepares its own bed stroke by stroke (a value plan's passage material) keeps that.

/**
 * @param {{ intoWet: boolean, wetsOwnLanes: boolean, preparesOwnBed: boolean }} passage intoWet: laid into clean
 *   water; wetsOwnLanes: the water goes down along the passage's own lanes; preparesOwnBed: each stroke prepares its
 *   own bed before it is laid.
 * @returns {boolean} true: wet each lane just before it is charged; false: wet the whole passage first.
 */
export function wetsLaneByLane({ intoWet, wetsOwnLanes, preparesOwnBed }) {
  for (const [k, v] of Object.entries({ intoWet, wetsOwnLanes, preparesOwnBed })) if (typeof v !== 'boolean') throw new TypeError(`prewet order: ${k} must be true or false, got ${v}`);
  return intoWet && wetsOwnLanes && !preparesOwnBed;
}

/** A measured native bed prepares its water at contact. Wetting the whole
 * passage as well adds a second bed and an unrequested perimeter stroke. */
export const preparesContactBed = intent => Boolean(intent?.passageMaterial) || intent?.move === 'wet on wet';
