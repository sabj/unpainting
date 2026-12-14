// Mixes: the colour a brush is loaded with for one wash.
//
// A wash is one shape and one mix. The mix is judged for the shape as a whole: the amounts of the box paints whose flat
// film returns the shape's colour (mixFor), or, over paint already laid, the amounts that bring what is under the shape
// to its colour (mixOver). Any combination of the paints may be mixed and a picture has as many mixes as it has washes.
// A mix is never computed from the cells a stroke covers: it has one colour to answer, the shape's.
// Plan time only.
import { renderLayers } from '../../physics/km.mjs';
import { filmLight, colourLight } from '../config/mass-tone.mjs';
import { opticalMix } from '../config/optical-mix.mjs';
import { studyLab } from '../coarse/study-colour.mjs';

const sumOf = a => { let s = 0; for (const v of a) s += v; return s; };

/** Lab of a flat film of `amounts` (one per pigment) over the paper. */
export function filmLab(amounts, pigments, paperRGB, reference = paperRGB) {
  const out = renderLayers([pigments.map((_, j) => Float32Array.of(amounts[j]))], pigments.map(q => ({ K: q.K, S: q.S ?? [0, 0, 0] })), Uint8ClampedArray.from(paperRGB), 1, 1);
  return studyLab(out, 0, paperRGB, reference);
}

/** The strongest wash searched for, as total paint. A colour darker than a mix can go is asked at this. */
const MAX_STRENGTH = 64;
/** The strength (total paint) at which a film of `mix` (proportions) returns the light of `rgb`; 0 when the colour is the paper's or lighter. */
function strengthFor(mix, rgb, pigments, paperRGB) {
  const paper = Array.from(paperRGB, v => v / 255), kk = [0, 0, 0], ss = [0, 0, 0];
  mix.forEach((a, j) => { for (let c = 0; c < 3; c++) { kk[c] += a * pigments[j].K[c]; ss[c] += a * (pigments[j].S?.[c] ?? 0); } });
  const light = t => filmLight(kk.map(v => v * t), ss.map(v => v * t), paper), want = colourLight(rgb[0], rgb[1], rgb[2]);
  if (want >= light(0) || !(kk[0] + kk[1] + kk[2] > 0)) return 0;
  if (light(MAX_STRENGTH) >= want) return MAX_STRENGTH;
  let lo = 0, hi = MAX_STRENGTH;
  for (let it = 0; it < 48; it++) { const mid = (lo + hi) / 2; if (light(mid) > want) lo = mid; else hi = mid; }
  return (lo + hi) / 2;
}

/** The amounts of each pigment whose flat film returns the light of one colour (sRGB 0..255) in that colour's own mix. */
export function mixFor(rgb, pigments, paperRGB) {
  const k = pigments.length;
  const raw = opticalMix(rgb, new Array(k).fill(0), pigments, paperRGB), total = sumOf(raw);
  if (!(total > 1e-6)) return new Array(k).fill(0);
  const mix = Array.from(raw, v => v / total), strength = strengthFor(mix, rgb, pigments, paperRGB);
  return mix.map(v => v * strength);
}

/**
 * The amounts of each pigment to lay over a film of `under` (amounts already on the paper) so that the two together
 * return the light of `rgb`. Solve the combined film's absorption and scattering subject to nonnegative additions,
 * then set its strength at the requested light. Independent fits on bare paper are not additive recipes.
 * All zeros when what is under is already as dark as the colour.
 */
export function mixOver(rgb, under, pigments, paperRGB) {
  if (!under.some(v => v > 1e-9)) return mixFor(rgb, pigments, paperRGB);
  const paper = Array.from(paperRGB, v => v / 255), kk = [0, 0, 0], ss = [0, 0, 0];
  for (let j = 0; j < pigments.length; j++) for (let c = 0; c < 3; c++) {
    kk[c] += under[j] * pigments[j].K[c]; ss[c] += under[j] * (pigments[j].S?.[c] ?? 0);
  }
  if (filmLight(kk, ss, paper) <= colourLight(...rgb)) return pigments.map(() => 0);
  const mix = opticalMix(rgb, under, pigments, paperRGB), want = colourLight(...rgb);
  if (!(sumOf(mix) > 1e-6)) return pigments.map(() => 0);
  const light = t => {
    const K = [...kk], S = [...ss];
    for (let j = 0; j < pigments.length; j++) for (let c = 0; c < 3; c++) {
      K[c] += t * mix[j] * pigments[j].K[c]; S[c] += t * mix[j] * (pigments[j].S?.[c] ?? 0);
    }
    return filmLight(K, S, paper);
  };
  let lo = 0, hi = 1;
  while (light(hi) > want && hi < MAX_STRENGTH) hi *= 2;
  for (let it = 0; it < 40; it++) { const mid = (lo + hi) / 2; if (light(mid) > want) lo = mid; else hi = mid; }
  return mix.map(v => v * (lo + hi) / 2);
}
