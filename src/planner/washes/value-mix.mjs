// The mix that brings a place to a colour's VALUE over what is already laid there. A study's shapes and values are
// trusted more than its hues: the mix is the palette's nearest to the colour (puddles.mjs mixFor, or mixOver what is
// under), its strength then set so the whole film reaches the colour's lightness (L*). The hue follows only as far as
// the palette allows. A near-monochrome subject (mono-mix.mjs) is mixed from its own one or two paints at that value.
// Used by the study wash plan (study-washes.mjs) and by an edit of that plan (plan-edit.mjs): one rule for both.
import { labOf } from '../../palette/colour.mjs';
import { mixFor, mixOver, filmLab } from './puddles.mjs';
import { opticalMix } from '../config/optical-mix.mjs';
import { monoAt } from '../config/mono-mix.mjs';
import { studyOnPaper } from '../coarse/study-colour.mjs';

/** A sheet darker than this (L* against white) is toned. */
const TONED_L = 95;

/**
 * A study on white keeps white as its observation reference, including on toned paper. This is a colour
 * coordinate system, not another substrate: pigment fits still render over the actual paper, and their film Lab
 * must use this same reference. Normalising the render to buff while reading the study against white counts the
 * paper's darkness and hue twice. Study whites are reserved as bare paper by the shape reader.
 */
export function valueRefOf(paperCol) {
  return labOf(paperCol, 0, [255, 255, 255])[0] < TONED_L ? [255, 255, 255] : paperCol;
}

/** Fit a passage on the physical substrate. The study's white defines its value reference, not a second paper layer. */
export function mixOnSheet(colour, under, pigments, paperCol) {
  colour = studyOnPaper(colour, paperCol, valueRefOf(paperCol));
  return !under || under.every(v => v <= 1e-9)
    ? mixFor(colour, pigments, paperCol)
    : mixOver(colour, under, pigments, paperCol);
}

/** A value no mixture of these paints reaches over what is laid; `reach`: the darkest and the lightest it can read, when known. */
export class UnreachableValueError extends Error { constructor(message, reach = null) { super(message); this.reach = reach; } }

function scaleToAim(base, under, pigments, paperCol, aim, mono, valueRef) {
  const Lat = t => filmLab(under.map((v, j) => v + t * base[j]), pigments, paperCol, valueRef)[0];
  if (!(base.reduce((a, v) => a + v, 0) > 1e-9)) {
    if (Math.abs(Lat(0) - aim) > .25) throw new UnreachableValueError(`unreachable value L* ${aim.toFixed(2)}: mixture delivers no pigment`);
    return base;
  }
  let lo = mono ? 0.01 : (aim < 50 ? 0.01 : 0.05), hi = mono ? 32 : (aim < 50 ? 48 : 8);
  if (Lat(hi) > aim + .25 || Lat(0) < aim - .25) throw new UnreachableValueError(`unreachable value L* ${aim.toFixed(2)}: search range ${Lat(hi).toFixed(2)}–${Lat(0).toFixed(2)}`, [Lat(hi), Lat(0)]);
  if (Lat(0) <= aim) return base.map(() => 0);
  while (Lat(lo) < aim && lo > 1e-12) lo /= 2;
  for (let it = 0; it < 11; it++) { const mid = Math.sqrt(lo * hi); if (Lat(mid) > aim) lo = mid; else hi = mid; }
  return base.map(v => v * Math.sqrt(lo * hi));
}

function effGammaOf(amounts, pigments) {
  let sum = 0, gSum = 0;
  for (let j = 0; j < amounts.length; j++) {
    const a = amounts[j];
    if (a > 0) { sum += a; gSum += a * (pigments[j]?.gamma ?? 0); }
  }
  return sum > 1e-9 ? gSum / sum : 0;
}

/**
 * The amounts of each pigment to lay over `under` (amounts already there) so the place reads at `colour`'s value.
 * `given`: proportions to keep (a shadow glaze's first mix); `mono`: the subject's own paints; `want(L)`: the
 * lightness aimed at for a colour of lightness L (the study plan may err light). When `smoothForm` is true (sky,
 * cloud, face, pale wall), prefers lower-granulation pigment combinations within <= 1.4 dE of the best optical match.
 */
export function valueMix(colour, under, { pigments, paperCol, valueRef = valueRefOf(paperCol), mono = null, given = null, smoothForm = false, cleanMix = false, want = L => L, onUnreachable = issue => console.warn(`value mix: ${issue.message}`) }) {
  const aim = want(labOf(colour, 0, valueRef)[0]);
  const base = given ?? mono ? given ?? monoAt(mono, aim) : mixOnSheet(colour, under, pigments, paperCol);
  const wantLab = labOf(colour, 0, valueRef);
  let best;
  try {
    best = scaleToAim(base, under, pigments, paperCol, aim, mono, valueRef);
  } catch (error) {
    if (!(error instanceof UnreachableValueError) || given) throw error;
    onUnreachable({ message: error.message, pigments: pigments.map((_, i) => i) });
    // Transparent paint cannot raise an existing film's lightness.
    if (filmLab(under, pigments, paperCol, valueRef)[0] <= aim) return under.map(() => 0);
    if (mono) throw error;
    // The joint optical fit can return no usable pigment. Try each available pigment and
    // retain the reachable value whose film is nearest the requested Lab colour.
    let leastError = Infinity;
    for (let j = 0; j < pigments.length; j++) {
      const single = pigments.map((_, i) => i === j ? 1 : 0);
      try {
        const candidate = scaleToAim(single, under, pigments, paperCol, aim, null, valueRef);
        const lab = filmLab(under.map((v, i) => v + candidate[i]), pigments, paperCol, valueRef);
        const de = Math.hypot(lab[0] - aim, lab[1] - wantLab[1], lab[2] - wantLab[2]);
        if (de < leastError) { leastError = de; best = candidate; }
      } catch (candidateError) {
        if (!(candidateError instanceof UnreachableValueError)) throw candidateError;
        onUnreachable({ message: candidateError.message, pigments: [j] });
      }
    }
    if (!best) throw error;
  }
  if (given || mono || pigments.length < 2) return best;
  const labErr = m => {
    const L = filmLab(under.map((v, j) => v + m[j]), pigments, paperCol, valueRef);
    return Math.hypot(L[0] - aim, L[1] - wantLab[1], L[2] - wantLab[2]);
  };
  // Clean watercolour mixing (cleanMix): prefer a luminous 1- or 2-pigment mix (e.g. raw sienna + ultramarine)
  // over a 3-primary mix (yellow + red + blue) whenever the simpler mix stays within tight perceptual tolerance.
  if (cleanMix) {
    const total = best.reduce((a, v) => a + v, 0);
    const active = total > 1e-9 ? best.filter(v => v > 0.02 * total).length : 0;
    if (active >= 2) {
      const sheetCol = studyOnPaper(colour, paperCol, valueRefOf(paperCol));
      const baseDe = labErr(best);
      const trySub = sub => {
        const raw = opticalMix(sheetCol, under, pigments, paperCol, sub);
        if (!(raw.reduce((a, v) => a + v, 0) > 1e-9)) return null;
        try {
          const cand = scaleToAim(raw, under, pigments, paperCol, aim, null, valueRef);
          if (!(cand.reduce((a, v) => a + v, 0) > 1e-9)) return null;
          return { mix: cand, de: labErr(cand) };
        } catch (error) {
          if (!(error instanceof UnreachableValueError)) throw error;
          onUnreachable({ message: error.message, pigments: sub });
          return null;
        }
      };
      let best1 = null;
      for (let i = 0; i < pigments.length; i++) {
        const r = trySub([i]);
        if (r && (!best1 || r.de < best1.de)) best1 = r;
      }
      if (best1 && best1.de <= baseDe + 2.4) {
        best = best1.mix;
      } else if (active >= 3) {
        let best2 = null;
        for (let i = 0; i < pigments.length; i++) {
          for (let j = i + 1; j < pigments.length; j++) {
            const r = trySub([i, j]);
            if (r && (!best2 || r.de < best2.de)) best2 = r;
          }
        }
        if (best2 && best2.de <= baseDe + 2.2) best = best2.mix;
      }
    }
  }
  if (!smoothForm) return best;
  const baseGamma = effGammaOf(best, pigments);
  if (baseGamma <= 0.25) return best;
  const baseDe = labErr(best);
  const gammaWeight = 1.8;
  const maxSmoothDe = 1.4;
  let bestMix = best, bestCost = baseDe + gammaWeight * Math.max(0, baseGamma - 0.25);
  const subsets = [];
  const lowG = pigments.map((p, j) => ((p.gamma ?? 0) <= 0.35 ? j : -1)).filter(j => j >= 0);
  if (lowG.length > 0 && lowG.length < pigments.length) subsets.push(lowG);
  for (let drop = 0; drop < pigments.length; drop++) {
    if ((pigments[drop].gamma ?? 0) > 0.5 && best[drop] > 1e-6) {
      const sub = pigments.map((_, j) => j).filter(j => j !== drop);
      if (sub.length > 0) subsets.push(sub);
    }
  }
  for (const sub of subsets) {
    try {
      const subPigs = sub.map(j => pigments[j]);
      const subUnder = sub.map(j => under[j]);
      const subBase = mixOnSheet(colour, subUnder, subPigs, paperCol);
      const fullBase = new Array(pigments.length).fill(0);
      for (let q = 0; q < sub.length; q++) fullBase[sub[q]] = subBase[q];
      const cand = scaleToAim(fullBase, under, pigments, paperCol, aim, null, valueRef);
      if (!(cand.reduce((a, v) => a + v, 0) > 1e-9)) continue;
      const candDe = labErr(cand);
      if (candDe > baseDe + maxSmoothDe) continue;
      const candCost = candDe + gammaWeight * Math.max(0, effGammaOf(cand, pigments) - 0.25);
      if (candCost < bestCost - 1e-6) { bestCost = candCost; bestMix = cand; }
    } catch (error) {
      if (!(error instanceof UnreachableValueError)) throw error;
      onUnreachable({ message: error.message, pigments: sub });
      // The full-palette fit remains valid when an optional subset cannot reach the value.
    }
  }
  return bestMix;
}
