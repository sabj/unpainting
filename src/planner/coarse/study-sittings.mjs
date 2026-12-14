// Plan-time edge reading and wet-sitting dependencies. Inputs are registered studies,
// never the target. A crisp mark needs a resolved jump within its brush contact;
// a gradual change belongs to the wash while that wash is still damp.
export function studyMarkEdge({ cells, L, A, B, w, h, contactCells, step }) {
  const own = new Set(cells), jumps = [];
  const radius = Math.max(1, Math.ceil(contactCells));
  for (const q of cells) {
    const x = q % w, y = Math.floor(q / w);
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const xx = x + dx, yy = y + dy;
      if (xx < 0 || xx >= w || yy < 0 || yy >= h || own.has(yy * w + xx)) continue;
      let peak = 0;
      for (let r = -radius; r < radius; r++) {
        const ax = x + r * dx, ay = y + r * dy, bx = ax + dx, by = ay + dy;
        if (ax < 0 || ax >= w || ay < 0 || ay >= h || bx < 0 || bx >= w || by < 0 || by >= h) continue;
        const a = ay * w + ax, b = by * w + bx;
        peak = Math.max(peak, Math.hypot(L[a] - L[b], (A?.[a] ?? 0) - (A?.[b] ?? 0), (B?.[a] ?? 0) - (B?.[b] ?? 0)));
      }
      jumps.push(peak);
    }
  }
  jumps.sort((a, b) => a - b);
  const jump = jumps.length ? jumps[jumps.length >> 1] : 0;
  return { edge: jump >= step ? 'hard' : 'soft', jump, step, contactCells, samples: jumps.length };
}

// Visit s4's lost-edge neighbours consecutively. A lightness sort alone can put
// hundreds of unrelated forms between two washes that need to meet damp.
export function dampNeighbourOrder(units, canOpen = () => true) {
  const pending = new Map(units.map(u => [u.uid, u])), ordered = [];
  const rank = new Map(units.map((u, i) => [u.uid, i]));
  const visit = u => {
    if (!pending.delete(u.uid)) return;
    ordered.push(u);
    for (const id of u.softNeighbors ?? []) if (pending.has(id)) visit(pending.get(id));
  };
  for (const u of units) {
    if (!pending.has(u.uid)) continue;
    const component = [], seen = new Set(), stack = [u];
    while (stack.length) {
      const v = stack.pop();
      if (seen.has(v.uid)) continue;
      seen.add(v.uid); component.push(v);
      for (const id of v.softNeighbors ?? []) if (pending.has(id)) stack.push(pending.get(id));
    }
    // Keep the study's order among washes that can carry a body. A little
    // soft charge must not open the component just because it sorted lighter.
    const opener = component.filter(canOpen).sort((a, b) => rank.get(a.uid) - rank.get(b.uid))[0];
    visit(opener ?? u);
    visit(u); // retain nodes even when a caller supplied a one-way neighbour link
  }
  return ordered;
}

// Compile timing after mixtures have been read. Reordering during the colour
// reading changes which neighbouring spill is counted as an undercoat and
// couples local colours back to coarse-study variations.
function openingOrder(layers) {
  const rest = [], units = [];
  let inserted = false;
  for (const l of layers) {
    if (!l.shapes.some(sh => sh._valuePlan.unit != null)) { rest.push(l); continue; }
    if (!inserted) { rest.push(null); inserted = true; }
    let current = null;
    for (const sh of l.shapes) {
      const vp = sh._valuePlan;
      if (vp.unit != null) {
        current = { uid: vp.unit, softNeighbors: vp.softNeighbors ?? [], source: l, shapes: [] };
        units.push(current);
      }
      if (!current) throw Error('opening charge precedes its form wash');
      current.shapes.push(sh);
    }
  }
  if (!units.length) return layers;
  const groups = [], seen = new Set(), unitById = new Map(units.map(u => [u.uid, u]));
  const belowBody = u => {
    const b = u.shapes[0]._valuePlan.resolution;
    return b?.estimatedSupportWidthCells < b?.minimumWashBodyCells;
  };
  let group = null;
  for (const u of dampNeighbourOrder(units, u => !belowBody(u))) {
    const locked = u.shapes[0]._valuePlan.moistureDecision?.locked;
    const joins = group && !locked && u.softNeighbors.some(id => seen.has(id));
    if (!joins) { group = { ...u.source, shapes: [] }; groups.push(group); seen.clear(); }
    const vp = u.shapes[0]._valuePlan;
    const body = vp.resolution;
    // A soft shape narrower than a native wash body is a charge, even when
    // it came from the opening study. It follows a wash, or explicitly starts
    // in clean water when its whole component is narrower than a wash body.
    if (!locked && belowBody(u) && u.softNeighbors.length) {
      const parent = joins ? unitById.get(u.softNeighbors.find(id => seen.has(id))).shapes[0]._valuePlan : null;
      if (parent) vp.dampParent = parent.id;
      vp.kind = 'charge';
      vp.move = 'wet on wet';
      vp.markEdge = { edge: 'soft', source: 's4 shared boundary', supportWidthCells: body.estimatedSupportWidthCells, minimumWashBodyCells: body.minimumWashBodyCells };
      vp.paperBefore = parent ? 'damp owning wash; prepare its native contact window' : 'clean water for the soft opening component';
      vp.baseBefore = 'damp';
      vp.edges = { ...vp.edges, policy: parent ? 'soft: charge into the owning s4 transition' : 'soft: start the s4 transition in clean water' };
      for (const charge of u.shapes.slice(1)) if (charge._valuePlan.move === 'wet on wet') charge._valuePlan.dampParent = vp.id;
    } else if (!locked && vp.move !== 'wet on wet') {
      vp.move = joins ? 'beside damp' : 'wet on dry';
      vp.paperBefore = joins ? 'damp neighbour in this sitting' : 'dry at hard contacts';
      vp.baseBefore = joins ? 'damp' : 'dry';
      vp.edges = { ...vp.edges, policy: joins ? 'soft: shared s4 transition meets damp' : 'hard: the edge is where the strokes end' };
    }
    group.shapes.push(...u.shapes); seen.add(u.uid);
  }
  for (const g of groups) {
    g.area = g.shapes.reduce((a, sh) => a + sh.area, 0);
    g.amount = g.shapes.reduce((a, sh) => a + sh.amount * sh.area, 0) / g.area;
  }
  return rest.flatMap(l => l ?? groups);
}

/** Move soft details immediately after their owning wash, keeping crisp details
 * in the final sitting. A dependency is explicit; a missing parent is an error. */
export function scheduleStudySittings(layers) {
  layers = openingOrder(layers);
  const parents = new Map(), children = new Map();
  for (const l of layers) for (const sh of l.shapes) parents.set(sh._valuePlan.id, sh);
  for (const l of layers) for (const sh of l.shapes) {
    const parent = sh._valuePlan.dampParent;
    if (!parent) continue;
    if (!parents.has(parent)) throw Error(`soft accent has no owning wash: ${parent}`);
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(sh);
  }
  const out = [], emitted = new Set(), visiting = new Set();
  const append = (sh, shapes) => {
    if (visiting.has(sh)) throw Error('cyclic damp dependency in study sitting');
    if (emitted.has(sh)) throw Error('repeated damp dependency in study sitting');
    visiting.add(sh); shapes.push(sh);
    for (const child of children.get(sh._valuePlan.id) ?? []) append(child, shapes);
    visiting.delete(sh); emitted.add(sh);
  };
  for (const l of layers) {
    const shapes = [];
    for (const sh of l.shapes) {
      if (sh._valuePlan.dampParent) continue;
      append(sh, shapes);
    }
    if (!shapes.length) continue;
    const stage = l.shapes[0]._valuePlan.stage;
    const sitting = stage <= 2 ? 'opening' : stage === 3 ? 'development' : 'detail';
    for (const sh of shapes) sh._valuePlan.sitting = sitting;
    out.push({ ...l, shapes, _sitting: sitting });
  }
  if (emitted.size !== parents.size) throw Error('cyclic damp dependency in study sitting');
  return out;
}

export const sittingBoundary = (layer, next) => Boolean(layer?._sitting && (!next || next._sitting !== layer._sitting));
