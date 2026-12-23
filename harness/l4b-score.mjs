// The one measure every L4b candidate's proof is scored by against the original (lower is closer), and the choice of
// the final among them. Colour: the mean colour difference (delta E, CIE76) with proof and original both smoothed at
// about 6 mm and at 1.5 mm, the two averaged; this is L4B Auto's proof score (open-book/l4b-auto-washes.mjs in
// experiment/l4b-auto). Dark features: at the 1.5 mm scale, mean delta E weighted by the original's darkness below
// L* 55 so losing a small dark feature (such as an eye or deep shadow) costs even on a mostly pale sheet. Forms:
// the share of catalogued marks judged on the proof that it lacks (weighted by contrast and size when present, else
// by count; a weak mark counting half; l4b-catalogue.mjs missingForms). One setting for every subject and proof size.
import sharp from 'sharp';

export const SCORE = Object.freeze({
  scalesMm: [6, 1.5],     // both pictures smoothed at these scales (a Gaussian of half the scale as its sigma)
  mostWidthPx: 900,       // both are read at the proof's width, or this when the proof is wider
  darkLightness: 55,      // original pixels darker than this L* carry weight ((L_cut - L) / L_cut)^2
  darkWeight: 0.35,       // weight on dark-feature delta E at the finest scale
  weakCounts: 0.5,        // a weak mark is half a missing one
  formsWeight: 10,        // delta E a proof lacking every judged mark is charged
});

const lin = v => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
const g3 = t => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
const rgb2lab = (r, g, b) => { const R = lin(r), G = lin(g), B = lin(b), fx = g3((0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047), fy = g3(0.2126 * R + 0.7152 * G + 0.0722 * B), fz = g3((0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883); return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)]; };

/** The share of the judged marks a proof lacks, weighted by contrast and size when available, else by count. Null when none was judged. */
export const formsLacking = (marks, S = SCORE) => {
  if (marks?.weightedJudged > 0) return (marks.weightedMissing + S.weakCounts * marks.weightedWeak) / marks.weightedJudged;
  return marks?.judged > 0 ? (marks.missing + S.weakCounts * marks.weak) / marks.judged : null;
};

/**
 * A proof's score. `proof` and `original`: PNG or JPEG, a buffer or a file; `marks` the missing-forms count of this
 * proof ({judged, weak, missing, weightedJudged?, weightedWeak?, weightedMissing?}), or null when it was not made
 * (colour and dark features stand alone and `formsShare` is null).
 * {score, colour, darkColour, byScaleMm, formsShare, widthPx}.
 */
export async function proofScore({ proof, original, sheetWidthMm, marks = null, S = SCORE }) {
  const meta = await sharp(proof).metadata(), w = Math.min(meta.width, S.mostWidthPx), h = Math.round(meta.height * w / meta.width), k = w / sheetWidthMm, by = {};
  const fineMm = Math.min(...S.scalesMm);
  let darkSum = 0, darkW = 0;
  for (const mm of S.scalesMm) {
    const read = f => sharp(f).removeAlpha().resize(w, h, { fit: 'fill' }).png().toBuffer().then(b => sharp(b).blur(Math.max(0.5, mm * k / 2)).raw().toBuffer());
    const a = await read(proof), b = await read(original); let sum = 0;
    const measureDark = mm === fineMm && S.darkLightness > 0;
    for (let i = 0; i < w * h; i++) {
      const p = rgb2lab(a[3 * i], a[3 * i + 1], a[3 * i + 2]), t = rgb2lab(b[3 * i], b[3 * i + 1], b[3 * i + 2]);
      const de = Math.hypot(p[0] - t[0], p[1] - t[1], p[2] - t[2]);
      sum += de;
      if (measureDark && t[0] < S.darkLightness) {
        const dw = ((S.darkLightness - t[0]) / S.darkLightness) ** 2;
        darkSum += dw * de; darkW += dw;
      }
    }
    by[mm] = +(sum / (w * h)).toFixed(2);
  }
  const colour = +(Object.values(by).reduce((x, y) => x + y, 0) / S.scalesMm.length).toFixed(2);
  const darkColour = darkW > 0 ? +(darkSum / darkW).toFixed(2) : 0;
  const share = formsLacking(marks, S);
  return { score: +(colour + (S.darkWeight ?? 0) * darkColour + (share == null ? 0 : S.formsWeight * share)).toFixed(2), colour, darkColour, byScaleMm: by, formsShare: share == null ? null : +share.toFixed(4), widthPx: w };
}

/**
 * The candidate painted as the final: the lowest score among those with a proof whose forms were counted; a tie goes
 * to the later one. `scored` [{index, score: {score, formsShare}}]. Null when none has a whole score.
 */
export function bestCandidate(scored) {
  const whole = scored.filter(c => Number.isFinite(c.score?.score) && c.score.formsShare != null);
  return whole.length ? whole.reduce((a, b) => (b.score.score <= a.score.score ? b : a)) : null;
}
