// A damp/thirsty brush lifting passage of a painting script (`kind: "lift"`): sweeps a clean damp
// physical brush across wet, damp, or dried washes to lift soft cloud tops, glowing rims, and
// sunbeams. Uses `src/physics/lift.mjs` (`liftStroke`), which lifts surface water, suspended pigment,
// loose unfixed deposit (including granulating valley grains), and re-wetted top glazes according
// to each pigment's staining resistance (omega), leaving waterproof ink and graphite untouched.
// Nothing here reads the subject.
import { createBrush } from '../../physics/brush.mjs';
import { liftStroke } from '../../physics/lift.mjs';
import { sweeps, scattered, handOf, written, handled, PRESSURES } from '../script/script-marks.mjs';
import { organicOutline } from '../washes/wash-edge.mjs';

const WAITS = new Set(['dry', 'damp', 'none']);
const DEFAULT_MM = 12;

const regionsOf = p => (p.regions?.length ? p.regions : p.region?.length ? [p.region] : []).filter(P => P?.length >= 3);

function pressureList(p) {
  const v = p.handling?.pressure;
  if (v == null) return [0.35, 0.9, 0.35];
  if (typeof v === 'number') return [v];
  if (Array.isArray(v)) return v.map(Number);
  return PRESSURES[v] ?? [0.35, 0.9, 0.35];
}

function liftWidthMm(p, brushes) {
  if (p.brush && brushes?.[p.brush]?.widthMm > 0) return brushes[p.brush].widthMm;
  return p.widthMm ?? DEFAULT_MM;
}

function liftFlat(p, brushes) {
  if (p.brush && brushes?.[p.brush]) {
    const b = brushes[p.brush];
    if (b.flat != null) return Boolean(b.flat);
    if (b.kind === 'flat' || b.shape === 'flat') return true;
    if (b.kind === 'round' || b.shape === 'round') return false;
  }
  return Boolean(p.flat);
}

/** Throws, saying what is wrong, for a lift passage that cannot be laid. */
export function checkLift(p, at, brushes = {}) {
  if (p.paint || p.charges?.length) throw Error(`${at}: a lift passage lays no paint: it takes no paint or charges`);
  if (p.brush != null && !brushes[p.brush]) throw Error(`${at}: brush ${p.brush} is not in the kit`);
  const mm = liftWidthMm(p, brushes);
  if (!(mm >= 0.5 && mm <= 80)) throw Error(`${at}: a lift passage's brush width must be 0.5 to 80 mm, not ${mm}`);
  if (p.wait != null && !WAITS.has(p.wait)) throw Error(`${at}: wait ${p.wait} is not dry, damp or none`);
  const strength = p.strength ?? 0.9;
  if (!Number.isFinite(strength) || !(strength > 0 && strength <= 1)) throw Error(`${at}: lift strength must be above 0 and up to 1, not ${p.strength}`);
  const given = Array.isArray(p.strokes) && p.strokes.length;
  const hasRegions = regionsOf(p).length > 0;
  if (!given && !hasRegions) throw Error(`${at}: a lift passage needs its strokes or a region to lift`);
  if (given) for (const s of p.strokes) {
    if (Array.isArray(s?.points)) {
      if (s.points.length < 2) throw Error(`${at}: every lift stroke needs at least two points`);
      for (const q of s.points) if (!Number.isFinite(q?.[0]) || !Number.isFinite(q?.[1]) || (q[2] != null && !(q[2] >= 0 && q[2] <= 1.2))) throw Error(`${at}: a lift point is [x, y, pressure] in mm`);
    } else if (!Array.isArray(s?.at) && !Array.isArray(s?.from)) {
      throw Error(`${at}: every lift stroke needs "points" or "at"/"from"`);
    }
  }
  const pr = pressureList(p);
  if (!pr.length || pr.some(v => !Number.isFinite(v) || v < 0 || v > 1.2)) throw Error(`${at}: lift pressure must be 0 to 1.2`);
}

/** The physical lifting brushstrokes of a lift passage (mm). */
export function liftStrokes(p, brushes = {}, seed = 0) {
  const widthMm = liftWidthMm(p, brushes);
  const rng = handOf(`${seed}/${p.id}/lift`);
  const h = p.handling ?? {}, ch = p.character ?? {};
  const deg = Number(h.direction ?? 0) || 0;
  const pressure = pressureList(p);
  const style = { pressure, path: h.path ?? 'curved', hold: h.hold ?? 'upright', speed: h.speed ?? 'medium', start: h.start };
  if (Array.isArray(p.strokes) && p.strokes.length) {
    return p.strokes.map(s => {
      const w = s.brush && brushes[s.brush] ? brushes[s.brush].widthMm : widthMm;
      if (Array.isArray(s.points) && s.points.length >= 2) {
        return { ...written(s.points.map(([x, y, q]) => [x, y, q ?? 0.9]), { widthMm: w, rng }), kind: 'lift' };
      }
      const [x, y] = s.at ?? s.from ?? [0, 0];
      return { ...handled(x, y, { ...style, deg: Number(s.direction ?? deg), len: Number(s.lengthMm ?? h.lengthMm ?? 2.5 * w), r: w / 2, pressure: Array.isArray(s.pressure) ? s.pressure.map(Number) : pressure, path: s.path ?? style.path, from: !!s.from, rng }), kind: 'lift' };
    });
  }
  const polys = regionsOf(p);
  if (p.count != null && p.count > 0) {
    const lengthMm = Number(h.lengthMm) || 2.5 * widthMm;
    return scattered(polys, { ...style, n: Math.max(1, Math.round(p.count)), widthMm, deg, lengthMm, size: ch.size ?? 'varied', spread: ch.spread ?? 'clustered', denser: ch.denser, lights: [], rng }).map(s => ({ ...s, kind: 'lift' }));
  }
  const guide = polys.map((P, q) => organicOutline(P, { seed: `${seed}/${p.id}/lift/${q}`, wetness: 'wet' }));
  return sweeps(guide, { widthMm, deg, pressure, path: h.path ?? 'curved', lights: [], rng, hand: 1 }).map(s => ({ ...s, kind: 'lift' }));
}

/** The plan's layer and instruction for a lift passage. */
export function liftLayer(p, strokes, { stage, areaMm2 = 0, brushes = {}, wait = null, seed = 0 }) {
  const widthMm = liftWidthMm(p, brushes), flat = liftFlat(p, brushes);
  const wMode = wait ?? p.wait ?? (p.into != null ? 'damp' : 'dry');
  const strength = p.strength ?? 0.9;
  const feather = p.feather ?? 0.4;
  const instruction = {
    id: `lift/s${stage}/${p.id}`,
    phase: 'lift',
    stage,
    valueBand: stage,
    layer: stage,
    kind: 'lift',
    thing: `${p.id}: ${p.what ?? 'lifted light'}`,
    move: wMode === 'dry' ? 'lift on dry' : 'lift on damp',
    strokes,
    widestBrushMm: strokes.reduce((m, st) => Math.max(m, 2 * (st.radiusMm ?? widthMm / 2)), widthMm),
    areaMm2: +areaMm2.toFixed(1),
    script: { passage: p.id, kind: 'lift', paper: wMode === 'dry' ? 'dry' : 'damp', into: p.into ?? null, wait: wMode, handling: p.handling ?? null },
    lift: { widthMm, flat, strength, feather, wait: wMode },
  };
  const layer = {
    value: stage,
    pigment: -1,
    shapes: [],
    _valuePhase: 'lift',
    _order: { phase: 'lift', region: 0, shoot: true },
    _script: [p.id],
    _lift: { id: p.id, what: p.what ?? '', widthMm, flat, strength, feather, wait: wMode, strokes, seed, instruction },
  };
  return { layer, instruction };
}

/** Execute a lift passage's physical brush strokes on `sheet`. Each stroke uses a clean rinsed/blotted brush. */
export function layLift(sheet, lift, { cellMm, onStroke = null }) {
  return lift.strokes.map((st, k) => {
    const rMm = st.radiusMm ?? lift.widthMm / 2;
    const radius = Math.max(1, rMm / cellMm);
    const brush = createBrush({ model: 'section', flat: lift.flat, radius, seed: (lift.seed ?? 0) + 101 + k });
    const pts = st.points.map(q => ({
      x: q[0] / cellMm,
      y: q[1] / cellMm,
      p: Math.max(0, Math.min(1.2, q[2] ?? 0.9)),
      r: radius * (q[4] ?? 1),
    }));
    const r = liftStroke(sheet, brush, pts, { strength: lift.strength ?? 0.9, feather: lift.feather ?? 0.4, upright: lift.flat ? 'sweep' : false });
    const rec = {
      stroke: k + 1,
      cells: r.cells,
      budgetMl: +r.budgetMl.toFixed(4),
      waterLifted: +r.waterLifted.toFixed(5),
      saturation: +r.saturation.toFixed(4),
      pigmentBefore: +r.before.toFixed(5),
      pigmentLifted: +r.lifted.toFixed(5),
      liftShare: +r.share.toFixed(4),
    };
    onStroke?.(rec, st);
    return rec;
  });
}
