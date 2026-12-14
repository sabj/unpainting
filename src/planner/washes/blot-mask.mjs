// Where a crumpled tissue touches the sheet in a blot passage of a painting script (`kind: "blot"`), and how firmly.
// Pure geometry, seeded: the same passage and seed give the same contacts and the same mask, so a replay rebuilds it.
//
//   blotPickup(firmness)                        what a press of that firmness takes: { strength, pigmentShare }
//   blotContacts(p, { seed })                   the presses of a passage (mm): one at each `at`, a row along each
//                                               `points` path, or as many as cover its region
//   blotFootprintMask(contacts, w, h, cellMm)   all of a passage's presses as one contact field in [0, 1]
import { handOf, placesIn, areaOf, inside } from '../script/script-marks.mjs';

/** The tissue's width when the passage names none (mm): a sheet of kitchen towel crumpled to a wad. */
export const BLOT_DEFAULT_MM = 18;
/** A firm press: the firmness at which the tissue lies in even contact inside its edge. */
const FIRM_STRENGTH = 0.65;
// A light press wicks part of the free film and leaves more of the pigment; a medium one takes the whole free film
// (sheet.mjs: strength 0.5 at full contact); a firm one also lies evenly on the paper.
const BLOT_WORDS = Object.freeze({
  light: { strength: 0.35, pigmentShare: 0.60 },
  medium: { strength: 0.50, pigmentShare: 0.85 },
  firm: { strength: FIRM_STRENGTH, pigmentShare: 0.92 },
});
export const BLOT_FIRMNESS = Object.freeze(Object.keys(BLOT_WORDS));

/** What a press takes at full contact, { strength, pigmentShare } for sheet.mjs blot(): from a word (light, medium,
 *  firm) or a firmness in (0, 1], 1 a firm press. */
export function blotPickup(firmness) {
  if (Object.hasOwn(BLOT_WORDS, firmness)) return { ...BLOT_WORDS[firmness] };
  if (!(Number.isFinite(firmness) && firmness > 0 && firmness <= 1)) throw new RangeError(`blot firmness is light, medium, firm or a number above 0 and up to 1, not ${firmness}`);
  return { strength: +(0.25 + 0.40 * firmness).toFixed(3), pigmentShare: +(0.45 + 0.48 * firmness).toFixed(3) };
}

const regionsOf = p => (p.regions?.length ? p.regions : p.region?.length ? [p.region] : []).filter(P => Array.isArray(P) && P.length >= 3);
const round3 = v => +v.toFixed(3);

// one press of the wad: an ellipse (mm) with three low lobes, so that no press is an ellipse stencil
function press(x, y, rx, ry, angle, rng) {
  return {
    x: round3(x), y: round3(y), rx: round3(Math.max(1.5, rx)), ry: round3(Math.max(1.5, ry)), angle: round3(angle),
    featherMm: round3(Math.max(2.5, Math.min(9, 0.55 * Math.min(rx, ry)))),
    p1: round3(rng.range(0, 2 * Math.PI)), p2: round3(rng.range(0, 2 * Math.PI)), p3: round3(rng.range(0, 2 * Math.PI)),
    a1: round3(rng.range(0.06, 0.14)), a2: round3(rng.range(0.05, 0.12)), a3: round3(rng.range(0.03, 0.08)),
  };
}

// whether (x, y) lies well inside press d: within `share` of its nominal ellipse (its lobes and its torn edge reach
// in by less than a third of it)
function within(d, x, y, share) {
  const ca = Math.cos(-d.angle), sa = Math.sin(-d.angle), px = x - d.x, py = y - d.y;
  return Math.hypot((px * ca - py * sa) / d.rx, (px * sa + py * ca) / d.ry) < share;
}
// the distance (mm) from (x, y) to the nearest edge of the polygons
function edgeDistance(polys, x, y) {
  let best = Infinity;
  for (const P of polys) for (let i = 0, j = P.length - 1; i < P.length; j = i++) {
    const [ax, ay] = P[j], [bx, by] = P[i], dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
    const t = len2 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len2)) : 0;
    best = Math.min(best, Math.hypot(x - ax - t * dx, y - ay - t * dy));
  }
  return best;
}

/** The tissue presses of a blot passage, in sheet millimetres. `widthMm` is the wad's width. A stroke `at` is one
 *  press; a stroke of `points` is a row of overlapping presses along the path; a region is pressed over in as many
 *  presses of varied size as cover it: scattered as a hand sets them, then one more wherever the inside of the
 *  region was still untouched. Like every region it places the hand and cuts nothing off: the lifted edge is the
 *  tissue's, up to about half a press outside the polygon. */
export function blotContacts(p, { seed = 0 } = {}) {
  const rng = handOf(`${seed}/${p.id}/blot`), r0 = Math.max(2, (p.widthMm ?? BLOT_DEFAULT_MM) / 2), out = [];
  const turn = () => rng.range(0, Math.PI);
  if (Array.isArray(p.strokes) && p.strokes.length) {
    for (const s of p.strokes) {
      if (Array.isArray(s.at)) { out.push(press(s.at[0], s.at[1], r0 * rng.range(0.85, 1.2), r0 * rng.range(0.65, 1.0), turn(), rng)); continue; }
      const pts = s.points, step = Math.max(3, 0.85 * r0);
      out.push(press(pts[0][0], pts[0][1], r0 * rng.range(0.85, 1.15), r0 * rng.range(0.65, 1.0), turn(), rng));
      for (let i = 1; i < pts.length; i++) {
        const [ax, ay] = pts[i - 1], [bx, by] = pts[i], n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / step));
        for (let k = 1; k <= n; k++) {
          const u = k / n;
          out.push(press(ax + (bx - ax) * u + rng.range(-0.6, 0.6), ay + (by - ay) * u + rng.range(-0.6, 0.6), r0 * rng.range(0.82, 1.18), r0 * rng.range(0.65, 1.05), turn(), rng));
        }
      }
    }
    return out;
  }
  const polys = regionsOf(p);
  if (!polys.length) return out;
  const count = Math.max(2, Math.round(areaOf(polys) / (Math.PI * r0 * r0 * 0.45)));
  for (const [cx, cy] of placesIn(polys, count, rng, { spread: 'scattered' })) {
    const scale = rng.range(0.68, 1.25);
    out.push(press(cx, cy, r0 * scale * rng.range(0.9, 1.2), r0 * scale * rng.range(0.62, 0.95), turn(), rng));
  }
  // the hand goes back over what it missed: a point inside the region, half a press or more from its edge, that no
  // press covers gets a press of its own
  const gap = 0.5 * r0; let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const P of polys) for (const [x, y] of P) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  for (let y = y0 + gap / 2; y < y1; y += gap) for (let x = x0 + gap / 2; x < x1; x += gap) {
    if (!inside(polys, x, y) || edgeDistance(polys, x, y) < gap || out.some(d => within(d, x, y, 0.7))) continue;
    out.push(press(x, y, r0 * rng.range(0.85, 1.1), r0 * rng.range(0.7, 0.95), turn(), rng));
  }
  return out;
}

// Seeded smooth noise in sheet millimetres. Value noise on a lattice shows its grid at the large scales (boxy,
// axis-aligned lobes), so every octave is a sum of plane waves in hashed directions: isotropic, no lattice, seeded by
// the salt alone.
const hash2 = (ix, iy, salt) => {
  let h = Math.imul(ix | 0, 374761393) ^ Math.imul(iy | 0, 668265263) ^ Math.imul(salt | 0, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177); h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
};
const WAVES = 9;
// the waves of one salt: [cos(direction) * frequency, sin(direction) * frequency, phase], in turns per unit
const waveCache = new Map();
function wavesOf(salt) {
  let v = waveCache.get(salt);
  if (!v) {
    v = new Float64Array(3 * WAVES);
    for (let k = 0; k < WAVES; k++) {
      const a = hash2(k, 11, salt) * 2 * Math.PI, f = (0.55 + hash2(k, 37, salt)) * 2 * Math.PI;
      v[3 * k] = Math.cos(a) * f; v[3 * k + 1] = Math.sin(a) * f; v[3 * k + 2] = hash2(k, 23, salt) * 2 * Math.PI;
    }
    if (waveCache.size > 4096) waveCache.clear();
    waveCache.set(salt, v);
  }
  return v;
}
function noise(x, y, salt) {
  const v = wavesOf(salt); let sum = 0;
  for (let k = 0; k < 3 * WAVES; k += 3) sum += Math.cos(x * v[k] + y * v[k + 1] + v[k + 2]);
  return sum / Math.sqrt(WAVES) * 0.35;   // a standard deviation of about 0.25
}
const smooth = t => t * t * (3 - 2 * t);
// A crumpled towel's wrinkle scales in mm (the folds of the sheet down to its fibres) and how far each pulls the
// contact edge in or out. Fractal: each octave is about half the size and 0.6 the reach of the last.
const CRUMPLE = Object.freeze([[9, 2.4], [4.2, 1.7], [2, 1.1], [0.95, 0.7], [0.45, 0.42]]);
// The paper's relief against the tissue: a crest is touched a little farther out than a hollow (mm per unit height).
const RELIEF_REACH_MM = 1.6;
const CRUMPLE_REACH_MM = CRUMPLE.reduce((a, [, amp]) => a + amp * 0.5, 0) + RELIEF_REACH_MM / 2;
// The torn edge itself is crisp: the tissue touches the film or it does not. A halo of looser contact lies outside
// it, patchy where the tissue only brushed the crests.
const EDGE_MM = 0.45, HALO_SHARE = 0.38;

/** All the presses of one blot passage as one contact field in [0, 1] over a w x h sheet of `cellMm` cells.
 *  A crumpled towel touches in an irregular, many-scaled pattern: each press's edge is displaced by fractal crumple
 *  noise and by the paper's relief (`paper.height`: crests reach out, hollows hold back), so the lifted edge is torn
 *  and fibrous, never an ellipse or a polygon. Inside the edge contact is full under a firm press and uneven under a
 *  light one (`strength`, the press's pickup); outside it falls away through a patchy halo. Fractional values are
 *  kept: sheet.mjs blot() scales what it takes by them and records them on the tape. */
export function blotFootprintMask(contacts, w, h, cellMm, paper = null, { strength = FIRM_STRENGTH } = {}) {
  const mask = new Float32Array(w * h);
  if (!contacts?.length || !(w > 0 && h > 0 && cellMm > 0)) return mask;
  const height = paper?.height ?? null;
  const pressMottle = 0.7 * Math.max(0, 1 - strength / FIRM_STRENGTH);
  const firmShare = Math.min(1, Math.max(0, (strength - 0.35) / (FIRM_STRENGTH - 0.35)));
  let pSalt = (contacts.length * 2654435761) | 0;
  for (let k = 0; k < contacts.length; k++) {
    const c = contacts[k];
    pSalt = (Math.imul(pSalt ^ Math.round(c.x * 97 + c.y * 131), 1597334677) ^ Math.round((c.p1 + c.p2 * 3) * 1000)) | 0;
  }
  const core = new Float32Array(w * h);
  for (const [di, d] of contacts.entries()) {
    const ca = Math.cos(-d.angle), sa = Math.sin(-d.angle);
    const reach = Math.max(d.rx, d.ry) * (1 + d.a1 + d.a2 + d.a3) + d.featherMm + CRUMPLE_REACH_MM;
    const ix0 = Math.max(0, Math.floor((d.x - reach) / cellMm)), ix1 = Math.min(w - 1, Math.ceil((d.x + reach) / cellMm));
    const iy0 = Math.max(0, Math.floor((d.y - reach) / cellMm)), iy1 = Math.min(h - 1, Math.ceil((d.y + reach) / cellMm));
    const fe = Math.max(0.5, d.featherMm), minR = Math.min(d.rx, d.ry);
    const salt = Math.round(d.p1 * 1000) ^ Math.imul(Math.round(d.p2 * 1000), 7919) ^ di;
    for (let y = iy0; y <= iy1; y++) {
      const gy = (y + 0.5) * cellMm, py = gy - d.y, row = y * w;
      for (let x = ix0; x <= ix1; x++) {
        const gx = (x + 0.5) * cellMm, px = gx - d.x;
        const qx = (px * ca - py * sa) / d.rx, qy = (px * sa + py * ca) / d.ry, theta = Math.atan2(qy, qx);
        const lobe = 1 + d.a1 * Math.cos(2 * theta + d.p1) + d.a2 * Math.cos(3 * theta + d.p2) + d.a3 * Math.cos(5 * theta + d.p3);
        const rNorm = Math.hypot(qx, qy) / lobe;
        const i = row + x;
        // Firm pressure flattens the tissue at its centre even when crumple or paper relief pulls the edge inward.
        // Establish this before edge culling; light presses have no core, and the outer edge stays entirely torn.
        if (firmShare > 0) {
          const cVal = (rNorm <= 0.46 ? 1 : rNorm >= 0.60 ? 0 : 1 - smooth((rNorm - 0.46) / 0.14)) * firmShare;
          if (cVal > core[i]) core[i] = cVal;
        }
        // the distance in mm from the press's nominal edge: negative inside, positive outside
        let sd = (Math.hypot(qx, qy) - lobe) * minR;
        if (sd > fe + CRUMPLE_REACH_MM) continue;
        // crumple: the edge pushed out where the towel's folds press harder, pulled in where they stand off
        for (let o = 0; o < CRUMPLE.length; o++) sd -= CRUMPLE[o][1] * noise(gx / CRUMPLE[o][0], gy / CRUMPLE[o][0], salt + o * 101);
        if (height) sd -= RELIEF_REACH_MM * (height[i] - 0.5);
        if (sd >= fe) continue;
        const edge = sd <= -EDGE_MM ? 1 : sd >= EDGE_MM ? 0 : 1 - smooth((sd + EDGE_MM) / (2 * EDGE_MM));
        let halo = 0;
        if (sd > -EDGE_MM) {
          const u = Math.min(1, (sd + EDGE_MM) / (fe + EDGE_MM));
          halo = (1 - smooth(u)) * Math.max(0, Math.min(1, 0.55 + 1.3 * (noise(gx / 1.4, gy / 1.4, salt + 977) + 0.5 * noise(gx / 0.6, gy / 0.6, salt + 983))));
        }
        let v = Math.min(1, edge + (1 - edge) * HALO_SHARE * halo);
        if (pressMottle > 0 && edge > 0) v *= 1 - pressMottle * Math.max(0, Math.min(1, 0.5 - 1.6 * noise(gx / 2.2, gy / 2.2, salt + 991)));
        if (v > 0) mask[i] = 1 - (1 - mask[i]) * (1 - v);
      }
    }
  }
  // Shared passage-seeded tissue fold cap after the union: firm press centers reach full pressure while
  // fold valleys between overlapping presses retain organic variation instead of clamping flat at 1.
  for (let y = 0; y < h; y++) {
    const gy = (y + 0.5) * cellMm, row = y * w;
    for (let x = 0; x < w; x++) {
      const i = row + x;
      if (!(mask[i] > 0 || core[i] > 0)) continue;
      const gx = (x + 0.5) * cellMm;
      const foldVal = noise(gx / 6.0, gy / 6.0, pSalt ^ 401) + 0.55 * noise(gx / 2.3, gy / 2.3, pSalt ^ 991);
      const valley = Math.max(0, Math.min(1, 0.46 - 1.35 * foldVal));
      const foldCap = 1 - 0.30 * valley;
      const cap = foldCap + core[i] * (1 - foldCap);
      mask[i] = Math.max(core[i], Math.min(mask[i], cap));
    }
  }
  return mask;
}
