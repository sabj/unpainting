// Level 4's data, as files the model may select from. Two sets, each a list of shapes with a number and an outline
// as polygons in sheet millimetres: the block-in study's flat shapes as the planner read them, before they become
// washes (written by the painter beside its plan: src/planner/coarse/study-shapes-out.mjs), and the plan's washes as
// shapes (shapesData here: the wash's number as in auto/washes.txt, the study it came from, its colour, its area and
// the named forms it lies in). A script may name the block-in's shapes by number: `"shapes": [12, 13]`
// (its region is those shapes), `"reserve": [40]` (paper it is laid round) or, in a stroke, `"along": 12` (the
// stroke runs along that shape's long axis); the numbers are turned into millimetres here, before the script is
// checked, so the painter is handed plain regions and points as always. Pure: nothing is read or written here.

const round1 = v => +Number(v).toFixed(1);

/** The shapes of a plan as data. `plan`: value-plan.json. {format, sheet, shapes: [{n, study, stage, kind, what, colour, areaMm2, boxMm, forms, polygons}]}. */
export function shapesData(plan, sheet) {
  const shapes = (plan.passes ?? []).map((q, i) => {
    const polygons = (q.outline ?? []).map(l => (l.points ?? l).map(p => [round1(p[0]), round1(p[1])])).filter(P => P.length >= 3), all = polygons.flat();
    let boxMm = null;
    if (all.length) {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (let k = 0; k < all.length; k++) {
        const x = all[k][0], y = all[k][1];
        if (x < x0) x0 = x;
        if (y < y0) y0 = y;
        if (x > x1) x1 = x;
        if (y > y1) y1 = y;
      }
      boxMm = [x0, y0, x1, y1];
    }
    return { n: i + 1, study: q.studyLayer != null ? q.studyLayer + 1 : null, stage: q.stage ?? null, kind: q.kind ?? null, what: String(q.thing ?? '').slice(0, 90), colour: q.colour ? q.colour.map(Math.round) : null, areaMm2: Math.round(Number(q.areaMm2) || 0),
      boxMm,
      forms: (q.forms ?? []).filter(f => f.share >= 0.05).map(f => ({ name: f.name, share: +Number(f.share).toFixed(2) })), polygons };
  });
  return { format: 'study-shapes 1', note: 'Each shape is one wash of the code planner\'s plan as it read the studies; "n" is its number (as in auto/washes.txt). Polygons are sheet millimetres. In your own script a passage may name shapes by number: "shapes": [n, ...] for its region, "reserve": [n, ...] for paper it is laid round; a stroke may say "along": n.', sheet, shapes };
}

/** The medial spine of a set of polygons: a curved polyline along the shape's interior cross-section midpoints when the
 * shape bends (arch, limb, crescent), or a clean 2-point centerline for a straight/rectangular shape. */
export function longAxis(polygons) {
  const P = polygons.flat(), n = P.length; if (n < 2) return null;
  const cx = P.reduce((a, p) => a + p[0], 0) / n, cy = P.reduce((a, p) => a + p[1], 0) / n;
  let xx = 0, xy = 0, yy = 0; for (const [x, y] of P) { xx += (x - cx) ** 2; xy += (x - cx) * (y - cy); yy += (y - cy) ** 2; }
  const a = 0.5 * Math.atan2(2 * xy, xx - yy), ux = Math.cos(a), uy = Math.sin(a), vx = -uy, vy = ux;
  let lo = Infinity, hi = -Infinity; for (const [x, y] of P) { const t = (x - cx) * ux + (y - cy) * uy; lo = Math.min(lo, t); hi = Math.max(hi, t); }
  const len = hi - lo;
  const straight = [[round1(cx + lo * ux), round1(cy + lo * uy)], [round1(cx + hi * ux), round1(cy + hi * uy)]];
  if (!(len > 2)) return straight;
  // Sample perpendicular slices along the principal axis and find interior span midpoints across all polygon edges.
  const bins = Math.max(5, Math.min(13, Math.round(len / 5)));
  const samples = [];
  for (let b = 0; b < bins; b++) {
    const t = lo + ((b + 0.5) / bins) * len;
    const cuts = [];
    for (const poly of polygons) {
      const m = poly.length;
      if (m < 3) continue;
      for (let i = 0; i < m; i++) {
        const A = poly[i], B = poly[(i + 1) % m];
        const tA = (A[0] - cx) * ux + (A[1] - cy) * uy, tB = (B[0] - cx) * ux + (B[1] - cy) * uy;
        if ((tA <= t) === (tB <= t) || Math.abs(tB - tA) < 1e-9) continue;
        const f = (t - tA) / (tB - tA);
        const sA = (A[0] - cx) * vx + (A[1] - cy) * vy, sB = (B[0] - cx) * vx + (B[1] - cy) * vy;
        cuts.push(sA + f * (sB - sA));
      }
    }
    if (cuts.length < 2) continue;
    cuts.sort((p, q) => p - q);
    // Pick the widest interior interval [cuts[2k], cuts[2k+1]] so holes or concave arcs stay inside the body.
    let bestMid = (cuts[0] + cuts[1]) / 2, bestW = cuts[1] - cuts[0];
    for (let k = 2; k + 1 < cuts.length; k += 2) {
      const w = cuts[k + 1] - cuts[k];
      if (w > bestW) { bestW = w; bestMid = (cuts[k] + cuts[k + 1]) / 2; }
    }
    samples.push({ t, s: bestMid });
  }
  if (samples.length < 3) return straight;
  // Measure perpendicular deviation from the straight chord connecting the first and last sample.
  const s0 = samples[0], s1 = samples[samples.length - 1], dt = s1.t - s0.t || 1;
  let maxBend = 0;
  for (const sm of samples) {
    const lineS = s0.s + ((sm.t - s0.t) / dt) * (s1.s - s0.s);
    const dev = Math.abs(sm.s - lineS);
    if (dev > maxBend) maxBend = dev;
  }
  if (maxBend <= Math.max(1.0, 0.04 * len)) return straight;
  return samples.map(sm => [round1(cx + sm.t * ux + sm.s * vx), round1(cy + sm.t * uy + sm.s * vy)]);
}

/** Whether a script names study shapes by number anywhere. */
export function namesShapes(script) {
  return (script?.passages ?? []).some(p => p.shapes || p.reserve || (Array.isArray(p.strokes) && p.strokes.some(s => s?.along != null))) || (script?.lights ?? []).some(l => l?.shapes);
}

/**
 * A script whose passages name shapes by number, with the numbers turned into millimetres: `shapes` into `regions`,
 * `reserve` into `reserveRegions`, a stroke's `along` into its `points`, a light's `shapes` into its regions. Throws,
 * naming the passage, for a number the data does not hold. The script given is not altered.
 */
export function resolveNumbered(script, data) {
  const by = new Map(data.shapes.map(s => [s.n, s]));
  const polys = (list, who) => (Array.isArray(list) ? list : [list]).flatMap(n => { const s = by.get(Number(n)); if (!s) throw new Error(`painting script, ${who}: there is no shape ${n} in resources/shapes.json (1 to ${data.shapes.length})`); if (!s.polygons.length) throw new Error(`painting script, ${who}: shape ${n} has no outline to use`); return s.polygons; });
  const passages = (script.passages ?? []).map(p => {
    const who = `passage ${p.id ?? '?'}`, { shapes, reserve, ...rest } = p, out = { ...rest };
    if (shapes) out.regions = [...(p.regions ?? (p.region?.length ? [p.region] : [])), ...polys(shapes, who)], delete out.region;
    if (reserve) out.reserveRegions = [...(p.reserveRegions ?? []), ...polys(reserve, who)];
    if (Array.isArray(p.strokes)) out.strokes = p.strokes.map(s => { if (s?.along == null) return s; const { along, ...st } = s, axis = longAxis(polys(along, who)); return { ...st, points: axis.map(q => [q[0], q[1], 0.6]) }; });
    return out;
  });
  const lights = (script.lights ?? []).flatMap(l => (l?.shapes ? polys(l.shapes, 'a light').map(region => ({ ...l, shapes: undefined, region })) : [l]));
  return { ...script, passages, ...(script.lights ? { lights } : {}) };
}
