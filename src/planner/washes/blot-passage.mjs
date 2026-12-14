// A tissue blot passage of a painting script (`kind: "blot"`): a clean crumpled tissue pressed on a wash while it is
// wet, to lift a cloud or a soft light out of it. The tissue wicks the free film and the pigment suspended in it
// (src/physics/sheet.mjs blot), and with them the loose deposit lying on the wet surface, by each pigment's staining
// (src/physics/lift.mjs looseLiftShare): a lifting pigment comes back near paper, a staining one keeps a clear tint,
// and what has gone into the pores or dried in an earlier layer stays. Its edge is the torn, soft-crisp edge of the
// tissue (blot-mask.mjs), not the region's outline. Nothing here reads the subject.
//
//   checkBlot(p, at)                    the passage's fields, said plainly when wrong
//   blotLayer(p, contacts, {...})       the plan's layer and instruction for it (the paint step lays it with layBlot)
//   layBlot(sheet, blot, { cellMm })    the presses on the sheet, with a record of what they took
import { blot as blotSheet, coherent, DEFAULTS } from '../../physics/sheet.mjs';
import { looseLiftShare } from '../../physics/lift.mjs';
import { blotPickup, blotFootprintMask, BLOT_DEFAULT_MM, BLOT_FIRMNESS } from './blot-mask.mjs';

/** A tissue's width (mm) may be from this (a pinched corner) to that (a whole sheet of towel laid flat). */
const TISSUE_MM = Object.freeze([3, 80]);
const WAITS = new Set(['none', 'damp']);
/** The firmness when the passage names none: the whole free film comes up, the press still a little uneven. */
const DEFAULT_FIRMNESS = 'medium';

const firmnessOf = p => p.strength ?? p.handling?.pressure ?? DEFAULT_FIRMNESS;
const xy = q => Array.isArray(q) && q.length === 2 && q.every(Number.isFinite);

/** Throws, saying what is wrong, for a blot passage that cannot be laid. */
export function checkBlot(p, at) {
  const mm = p.widthMm ?? BLOT_DEFAULT_MM;
  if (!(mm >= TISSUE_MM[0] && mm <= TISSUE_MM[1])) throw Error(`${at}: a blot passage's "widthMm" is the tissue's width, ${TISSUE_MM[0]} to ${TISSUE_MM[1]} mm, not ${p.widthMm}`);
  if (p.wait != null && !WAITS.has(p.wait)) throw Error(`${at}: a blot is pressed on wet paint: wait "none" (straight on, the default) or "damp", not ${p.wait}`);
  if (p.strength != null && p.handling?.pressure != null) throw Error(`${at}: a blot's firmness is said once: "strength" (above 0, up to 1) or handling.pressure (${BLOT_FIRMNESS.join(', ')}), not both`);
  const f = firmnessOf(p);
  if (!BLOT_FIRMNESS.includes(f) && !(Number.isFinite(f) && f > 0 && f <= 1)) throw Error(`${at}: a blot's firmness is handling.pressure ${BLOT_FIRMNESS.join(', ')} or "strength" above 0 and up to 1, not ${JSON.stringify(f)}`);
  const given = Array.isArray(p.strokes) && p.strokes.length, region = (p.region?.length >= 3) || p.regions?.some(P => P?.length >= 3);
  if (!given && !region) throw Error(`${at}: a blot passage needs a region to press over, or strokes (each one press "at": [x, y] or a row of presses along "points": [[x, y], ...])`);
  if (given) for (const s of p.strokes) {
    if (s?.at != null ? !xy(s.at) || s.points != null : !Array.isArray(s?.points) || s.points.length < 2 || !s.points.every(xy)) throw Error(`${at}: every blot stroke is one press "at": [x, y] or a row of presses along "points": [[x, y], ...] (mm, two or more points)`);
  }
}

/**
 * The plan's layer for a blot passage, and its instruction (value-plan.json's pass). `contacts`: its presses
 * (blotContacts); `underShare`: the share of its contact that lies on the wet wash it follows.
 */
export function blotLayer(p, contacts, { stage, areaMm2 = 0, underShare = 0 }) {
  const widthMm = p.widthMm ?? BLOT_DEFAULT_MM, wait = p.wait ?? 'none', pickup = blotPickup(firmnessOf(p));
  const blot = { widthMm, wait, strength: pickup.strength, pigmentShare: pickup.pigmentShare, presses: contacts.length, underShare: +underShare.toFixed(3) };
  const instruction = {
    id: `blot/s${stage}/${p.id}`, phase: 'blot', stage, valueBand: stage, layer: stage, kind: 'blot',
    thing: `${p.id}: ${p.what ?? 'blotted light'}`, move: wait === 'damp' ? 'blot on damp' : 'blot on wet',
    strokes: [], widestBrushMm: widthMm, areaMm2: +areaMm2.toFixed(1),
    script: { passage: p.id, kind: 'blot', paper: wait === 'damp' ? 'damp' : 'wet', into: p.into ?? null, wait, handling: p.handling ?? null },
    blot,
  };
  const layer = {
    value: stage, pigment: -1, shapes: [], _valuePhase: 'blot', _order: { phase: 'blot', region: 0, shoot: true }, _script: [p.id],
    _blot: { id: p.id, what: p.what ?? '', ...blot, contacts, instruction },
  };
  return { layer, instruction };
}

/**
 * Press a blot passage's tissue on `sheet`: one contact field for all its presses (the paper's relief in it), one
 * blot. Returns what it found and took: { presses, cells, wetCells, waterRemoved, pigmentUnder, suspendedShare,
 * pigmentRemoved, liftShare }, pigment summed over all pigments; suspendedShare and liftShare are of everything under
 * the wet contact, settled or not.
 */
export function layBlot(sheet, blot, { cellMm }) {
  const mask = blotFootprintMask(blot.contacts, sheet.w, sheet.h, cellMm, sheet.paper, { strength: blot.strength });
  coherent(sheet);
  const { W, M, G, D, P, K } = sheet;
  let cells = 0, wetCells = 0, under = 0, suspended = 0;
  for (let i = 0; i < sheet.n; i++) {
    if (!(mask[i] > 0)) continue;
    cells++;
    if (!M[i] || W[i] < DEFAULTS.film) continue;
    wetCells++;
    for (let k = 0; k < K; k++) { under += mask[i] * (G[k][i] + D[k][i] + P[k][i]); suspended += mask[i] * G[k][i]; }
  }
  // the loose deposit comes up by each pigment's staining, as under a damp brush (lift.mjs): ultramarine's grains nearly
  // as freely as what is suspended, a phthalo's a quarter as much, waterproof ink and graphite not at all
  const looseShare = sheet.pigments.map(q => +(blot.pigmentShare * looseLiftShare(q.omega)).toFixed(4));
  const taken = wetCells ? blotSheet(sheet, mask, { strength: blot.strength, pigmentShare: blot.pigmentShare, looseShare }) : { water: 0, pigment: [] };
  const removed = taken.pigment.reduce((a, v) => a + v, 0);
  return { presses: blot.contacts.length, cells, wetCells, waterRemoved: +taken.water.toFixed(4), pigmentUnder: +under.toFixed(5), suspendedShare: under > 0 ? +(suspended / under).toFixed(4) : 0, pigmentRemoved: +removed.toFixed(5), liftShare: under > 0 ? +(removed / under).toFixed(4) : 0 };
}
