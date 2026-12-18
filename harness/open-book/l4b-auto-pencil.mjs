// L4B Auto, the pencil: lines of the original too thin for the smallest brush are drawn, traced from the original.
// One rule for every sheet: a dark line narrower than the rigger's lightest touch is a drawn line; everything wider is
// paint. A sheet without such lines gets no drawing. The prepared drawing is not laid: it is drawn from a study, and its
// lines sit where the study put them.
import fs from 'node:fs';
import path from 'node:path';

export const PENCIL_SETTINGS = Object.freeze({
  mostWidthMm: 0.45,      // the rigger's lightest touch is about 0.35 mm; under this a brush overstates the line
  leastLengthMm: 2,
  leastContrast: 6,
  widthMm: [0.2, 0.45],
  darkPerDE: 1 / 40,      // a line 40 dE darker than its ground is drawn at full darkness
  dark: [0.25, 0.9],
  when: 'after',          // over the dry washes, where a line on a light ground shows; under a dark wash it would be lost
  surroundLeastL: 45,     // pencil does not show on a ground darker than this; such a line stays with the brush
});

const L = ([r, g, b]) => { const f = v => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }, y = 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); return y > 0.008856 ? 116 * Math.cbrt(y) - 16 : 903.3 * y; };

/** The marks a pencil draws: {ids: Set of mark ids, own: lines of a lines edit}. */
export function pencilLines(catalogue, S = PENCIL_SETTINGS) {
  const ids = new Set(), own = [];
  for (const m of catalogue?.marks ?? []) {
    if (m.kind !== 'ridge' || m.polarity !== 'dark' || !(m.path?.length >= 2)) continue;
    if (!(m.width_mm < S.mostWidthMm) || (m.length_mm ?? 0) < S.leastLengthMm || (m.contrast_de ?? 0) < S.leastContrast) continue;
    if (L(m.surround_rgb ?? [255, 255, 255]) < S.surroundLeastL) continue;
    ids.add(m.id);
    own.push({ points: m.path, medium: 'pencil', widthMm: +Math.min(S.widthMm[1], Math.max(S.widthMm[0], m.width_mm)).toFixed(2), dark: +Math.min(S.dark[1], Math.max(S.dark[0], m.contrast_de * S.darkPerDE)).toFixed(2), when: S.when });
  }
  return { ids, own };
}
