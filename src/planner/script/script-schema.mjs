// Closed author contract. Recognized fields that BASE cannot execute are errors, not promises in the plan metadata.
import { PRESSURE_WORDS } from './script-short.mjs';
import { MARK_KINDS } from '../washes/marks-index.mjs';
import { BLOT_FIRMNESS } from '../washes/blot-mask.mjs';

const list = s => s.split(' ');
export const SCHEMA_FIELDS = Object.freeze({
  script: list('format sheet brushes palette passages lights author subject approach plan review changed shapeSource cropOf'),
  sheet: list('widthMm heightMm'), brush: list('widthMm shape bladeAngle held'), light: list('what region shapes'),
  passage: list('id kind stage region regions paths strokes paint brush paper into wait edges soften graded tilt handling count character charges shapes reserve reserveRegions widthMm strength feather flat glaze what why leave'),
  handling: list('mark direction pressure lengthMm path hold bladeAngle held start speed load look'),
  stroke: list('points from at direction lengthMm pressure path brush mark hold bladeAngle held start speed load look along reverse'),
  character: list('size spread denser'), paint: list('pigments dilution swatch'), charge: list('pigments dilution swatch at brush'),
  graded: list('direction start end'),
});
const fields = (obj, keys, at) => {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw Error(`${at}: expected an object`);
  for (const key of Object.keys(obj)) if (!keys.includes(key)) throw Error(`${at}: unknown field "${key}"`);
};
const choice = (obj, key, values, at) => {
  if (obj[key] != null && !values.includes(obj[key])) throw Error(`${at}: ${key} must be one of ${values.join(', ')}`);
};
const polygon = P => Array.isArray(P) && P.length >= 3 && P.every(q => Array.isArray(q) && q.length === 2 && q.every(Number.isFinite));
const point = q => Array.isArray(q) && q.length >= 2 && q.length <= 4 && q.every(Number.isFinite) && (q[2] == null || q[2] >= 0 && q[2] <= 1.2) && (q[3] == null || q[3] > 0);

function handling(h, at, erase = false) {
  for (const [key, values] of Object.entries({ path: 'straight curved s-curve zigzag flick wobble', hold: 'side upright', held: 'fixed', start: 'point belly', speed: 'slow medium fast', load: 'flooded loaded damp dry' })) choice(h, key, list(values), at);
  choice(h, 'mark', Object.keys(MARK_KINDS), at);
  if (h.direction != null && h.direction !== 'form' && !Number.isFinite(h.direction)) throw Error(`${at}: direction must be degrees or form`);
  if (h.pressure != null && !(erase && Number.isFinite(h.pressure)) && !Object.hasOwn(PRESSURE_WORDS, h.pressure) && !(Array.isArray(h.pressure) && h.pressure.length && h.pressure.every(v => Number.isFinite(v) && v >= 0 && v <= 1.2))) throw Error(`${at}: invalid pressure`);
  if (h.lengthMm != null && !(Number.isFinite(h.lengthMm) && h.lengthMm > 0)) throw Error(`${at}: lengthMm must be positive`);
  if (h.bladeAngle != null && !Number.isFinite(h.bladeAngle)) throw Error(`${at}: bladeAngle must be finite`);
}

export function checkFields(s) {
  fields(s, SCHEMA_FIELDS.script, 'painting script');
  fields(s.sheet, SCHEMA_FIELDS.sheet, 'painting script sheet');
  if (!(Number.isFinite(s.sheet.heightMm) && s.sheet.heightMm > 0)) throw Error('painting script: sheet heightMm must be positive');
  for (const [name, b] of Object.entries(s.brushes ?? {})) {
    fields(b, SCHEMA_FIELDS.brush, `brush ${name}`);
    choice(b, 'shape', list('round flat mop rigger'), `brush ${name}`);
    if (!(Number.isFinite(b.widthMm) && b.widthMm > 0)) throw Error(`brush ${name}: widthMm must be positive`);
    if ((b.bladeAngle != null || b.held != null) && b.shape !== 'flat') throw Error(`brush ${name}: bladeAngle and held require shape flat`);
    if (b.bladeAngle != null && !Number.isFinite(b.bladeAngle)) throw Error(`brush ${name}: bladeAngle must be finite`);
    choice(b, 'held', ['fixed'], `brush ${name}`);
  }
  for (const l of s.lights ?? []) {
    if (!Array.isArray(l)) { fields(l, SCHEMA_FIELDS.light, 'painting script light'); if (l.shapes != null) throw Error('painting script light: shapes must be resolved before painting'); }
    if (!polygon(l.region ?? l)) throw Error('painting script light: region must be a polygon in mm');
  }
  let previous = null, prevPaint = null;
  for (const p of s.passages ?? []) {
    const at = `painting script, passage ${p?.id ?? '?'}`;
    fields(p, SCHEMA_FIELDS.passage, at);
    const no = (field, why) => { throw Error(`${at}: ${field} is unsupported here (${why}); remove it`); };
    if (p.stage != null && (!Number.isInteger(p.stage) || p.stage < 1 || p.stage > 5)) no('stage', 'use 1 to 5');
    choice(p, 'wait', list('dry damp none'), at); choice(p, 'paper', list('dry damp wet glossy'), at); choice(p, 'edges', list('found mixed lost'), at);
    choice(p, 'soften', list('top bottom left right'), at);
    if (p.soften && (p.edges === 'found' || p.edges === 'lost')) no('soften', 'select it on a mixed edge');
    if (p.glaze != null && (!Array.isArray(p.glaze) || p.glaze.length !== 2 || !p.glaze.every(v => Number.isInteger(v) && v >= 1) || p.glaze[0] > p.glaze[1])) no('glaze', 'use [i, n] with 1 <= i <= n');
    if (p.tilt != null) no('tilt', 'this engine has no authored sheet tilt operation');
    if (p.shapes != null) no('shapes', 'passages name study shapes by number; resolve them before painting');
    if (p.region && p.regions?.length) no('region', 'choose region or regions, not both');
    for (const P of p.regions ?? (p.region ? [p.region] : [])) if (!polygon(P)) no('region/regions', 'polygons in mm are required');
    for (const P of [...(p.reserve ?? []), ...(p.reserveRegions ?? [])]) if (!polygon(P)) no('reserve/reserveRegions', 'resolve polygons before painting');
    if (p.kind === 'lines' && (p.region || p.regions?.length || p.reserve?.length || p.reserveRegions?.length)) no('region/regions/reserve', 'lines follow paths');
    if (p.paths != null && p.kind !== 'lines') no('paths', 'only lines follow paths');
    if (p.paths && !p.paths.every(P => Array.isArray(P) && P.length >= 2 && P.every(q => point(q) && q.length === 2))) no('paths', 'each path needs two or more xy points');
    const given = Boolean(p.strokes?.length);
    if (given && (p.paths || p.region || p.regions?.length)) no('strokes', 'written strokes replace region/regions/paths');
    if (p.count != null && (!['strokes', 'touches', 'lift'].includes(p.kind) || given)) no('count', 'only scattered strokes, touches or lift regions have a count');
    if (p.count != null && (!Number.isInteger(p.count) || p.count < 1)) no('count', 'use a positive integer');
    if (p.character && (!['strokes', 'touches', 'lift'].includes(p.kind) || given)) no('character', 'only scattered strokes, touches or lift regions use character');
    if (p.widthMm != null && !['erase', 'lift', 'blot'].includes(p.kind)) no('widthMm', 'set the brush width in brushes');
    if (p.strength != null && (!['lift', 'blot'].includes(p.kind) || !Number.isFinite(p.strength) || !(p.strength > 0 && p.strength <= 1))) no('strength', 'only lift and blot accept strength in (0, 1]');
    if (p.feather != null && (p.kind !== 'lift' || !Number.isFinite(p.feather) || p.feather < 0 || p.feather > 2)) no('feather', 'only lift accepts feather in [0, 2]');
    if (p.flat != null && (p.kind !== 'lift' || typeof p.flat !== 'boolean')) no('flat', 'only lift accepts boolean flat');
    // a blot presses a clean tissue on the wet passage before it: nothing of a brush or of paint has a meaning on it
    if (p.kind === 'blot') {
      for (const key of ['paint', 'charges', 'brush', 'paper', 'edges', 'soften', 'glaze', 'reserve', 'reserveRegions']) if (p[key] != null) no(key, 'a blot takes a region or strokes, widthMm, strength or handling.pressure, into and wait');
      if (p.wait === 'dry') no('wait', 'a tissue takes nothing from dry paint: blot straight on (none) or damp');
      if (!previous || previous.kind === 'erase') no('kind', 'a blot follows the wet passage it lifts from');
    }
    const afterWetLift = previous?.kind === 'blot' || previous?.kind === 'lift' && (previous.wait === 'damp' || previous.wait === 'none' || previous.into != null);
    const intoOk = previous != null && previous.kind !== 'erase' && p.wait !== 'dry' && (p.into === previous.id || (afterWetLift && p.into === prevPaint?.id));
    if (p.into != null && !intoOk) no('into', 'name the immediately preceding paint passage and wait damp or none');
    if (p.paper === 'damp' && (!previous || p.wait === 'dry' || p.into == null && !['damp','none'].includes(p.wait))) no('paper', 'damp paper needs a preceding passage and wait damp/none');
    const blade = (h, b) => { if ((h?.bladeAngle != null || h?.held != null) && b?.shape !== 'flat') no('bladeAngle/held', 'these turn a flat blade'); };
    if (p.handling) {
      fields(p.handling, SCHEMA_FIELDS.handling, at);
      const h = p.handling;
      if (p.kind === 'blot') {
        for (const key of Object.keys(h)) if (!['pressure', 'look'].includes(key)) no(`handling.${key}`, 'a tissue press has only its firmness, handling.pressure');
        if (h.pressure != null && !BLOT_FIRMNESS.includes(h.pressure)) no('handling.pressure', `a tissue press is ${BLOT_FIRMNESS.join(', ')}; a number goes in strength`);
        if (h.pressure != null && p.strength != null) no('strength', 'the firmness is said once, as strength or as handling.pressure');
      }
      handling(h, at, p.kind === 'erase' || p.kind === 'lift'); blade(h, s.brushes[p.brush]);
      if (p.kind === 'erase') for (const key of Object.keys(h)) if (!['pressure', 'direction', 'look'].includes(key)) no(`handling.${key}`, 'an eraser uses direction and pressure');
      if (p.kind === 'lift') for (const key of ['mark', 'bladeAngle', 'held', 'load']) if (h[key] != null) no(`handling.${key}`, 'lift sweeps a clean damp brush');
      if (p.kind === 'lines') for (const key of ['direction', 'lengthMm', 'path']) if (h[key] != null) no(`handling.${key}`, 'line paths define their geometry');
      if (p.kind === 'wash' && h.lengthMm != null) no('handling.lengthMm', 'wash lanes follow the region');
      if (h.direction === 'form' && p.kind !== 'wash') no('handling.direction', 'form applies to wash lanes');
    }
    for (const st of p.strokes ?? []) {
      fields(st, SCHEMA_FIELDS.stroke, at);
      if (p.kind === 'blot') {
        for (const key of Object.keys(st)) if (!['points', 'at', 'look'].includes(key)) no(`stroke.${key}`, 'a blot stroke is one press "at" [x, y] or a row of presses along "points"');
        if (st.points && !(st.points.length >= 2 && st.points.every(q => point(q) && q.length === 2))) no('stroke.points', 'a blot path is two or more xy points; the firmness is the passage\'s');
      }
      handling(st, at); blade(st, s.brushes[st.brush ?? p.brush]);
      if (st.mark != null) no('stroke.mark', 'use passage handling.mark for generated marks');
      if (st.along != null || st.reverse != null) no('stroke.along/reverse', 'passages name study shapes by number; resolve traced strokes before painting');
      if (st.brush && !s.brushes[st.brush]) no('stroke.brush', `unknown brush ${st.brush}`);
      if (st.points) {
        if (st.points.length < 2 || !st.points.every(point)) no('stroke.points', 'two or more xy/pressure/speed points are required');
        for (const key of ['from', 'at', 'direction', 'lengthMm', 'path', 'mark', 'start', 'hold']) if (st[key] != null) no(`stroke.${key}`, 'points already define this stroke');
        if (st.pressure != null && st.points.every(q => q[2] != null)) console.log(`PAINTING SCRIPT, PRESSURE SUPERSEDED: ${at}: stroke.pressure is superseded by the explicit point pressures`);
      } else {
        if (p.kind === 'erase') no('stroke.points', 'erasers require explicit points');
        if (st.from && st.at) no('stroke.from/at', 'choose one anchor');
        if (!(st.from ?? st.at)?.every(Number.isFinite) || (st.from ?? st.at).length !== 2) no('stroke.from/at', 'a placed stroke needs an xy anchor');
        if (st.direction === 'form') no('stroke.direction', 'use degrees for a placed stroke');
      }
    }
    if (p.character) {
      fields(p.character, SCHEMA_FIELDS.character, at);
      choice(p.character, 'size', list('even varied'), at); choice(p.character, 'spread', ['scattered', 'clustered', 'along a line'], at); choice(p.character, 'denser', list('top bottom left right edges middle none'), at);
    }
    if (p.paint) fields(p.paint, SCHEMA_FIELDS.paint, at);
    for (const c of p.charges ?? []) {
      fields(c, SCHEMA_FIELDS.charge, at);
      if (!c.at?.length || !c.at.every(q => point(q) && q.length === 2) || !Object.keys(c.pigments ?? {}).length || c.brush && !s.brushes[c.brush]) no('charges', 'a charge needs xy locations, pigments and a brush from the kit');
    }
    if (p.graded) {
      fields(p.graded, SCHEMA_FIELDS.graded, at);
      if (p.kind !== 'wash' || !Number.isFinite(p.graded.direction) || ![p.graded.start, p.graded.end].every(v => Number.isFinite(v) && v >= 0 && v <= 4) || p.graded.start === p.graded.end) no('graded', 'a wash needs degrees and different start/end strengths from 0 to 4');
    }
    previous = p;
    if (p.kind !== 'erase' && p.kind !== 'lift' && p.kind !== 'blot') prevPaint = p;
  }
}
