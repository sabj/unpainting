// A study is authored on white. Transfer its transparent transmittance onto the
// physical sheet channel-by-channel (c_i * p_i): a transparent film of reflectance
// c on white paper yields reflectance c * p on toned paper p, keeping neutral films
// neutral and warm sepia films warm instead of forcing blue pigment to cancel buff.
// A study drawn in the picture's own colours has the sheet's tone in it already, so the tone comes out of it first
// (studyOnWhite, at intake). Laid through the sheet with the tone still in, a cream sky came out tan.
import { labOf } from '../../palette/colour.mjs';
const linear = v => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
const encode = v => 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
const same = (a, b) => a.every((v, i) => v === b[i]);

export function studyOnPaper(colour, paper, reference) {
  if (same(paper, reference)) return colour;
  const c = Array.from(colour, linear), p = Array.from(paper, linear), r = Array.from(reference, linear);
  return c.map((v, i) => encode(Math.min(p[i], v * (p[i] / Math.max(1e-6, r[i])))));
}

export function studyLab(rgb, i, paper, reference) {
  if (same(paper, reference)) return labOf(rgb, i, reference);
  const p = Array.from(paper, linear), r = Array.from(reference, linear);
  return labOf([0, 1, 2].map(c => encode(Math.min(1, linear(rgb[3 * i + c]) * (r[c] / Math.max(1e-6, p[c]))))), 0, reference);
}

/**
 * Are these studies in the picture's own colours, its sheet's tone and all, or on white? By what they show where the
 * picture is bare paper (`bare`, a cell mask): nearer the sheet's colour than white. One answer for the set, so its levels
 * stay comparable. False when no paper shows.
 */
export function studiesShowSheet(studies, bare, paper) {
  const at = []; for (let i = 0; i < bare.length; i++) if (bare[i]) at.push(i);
  if (!at.length || !studies.length) return false;
  const lab = c => labOf(c, 0, [255, 255, 255]), sheet = lab(paper);
  const shown = studies.map(({ rgb }) => lab([0, 1, 2].map(c => { const v = Uint8Array.from(at, i => rgb[3 * i + c]).sort(); return v[v.length >> 1]; })));
  const mean = [0, 1, 2].map(c => shown.reduce((a, v) => a + v[c], 0) / shown.length);
  return Math.hypot(...mean.map((v, c) => v - sheet[c])) < Math.hypot(100 - mean[0], mean[1], mean[2]);
}

/** A study in the picture's own colours as it would be on white paper: every colour over the sheet's, in place. */
export function studyOnWhite(rgb, paper) {
  const table = paper.map(p => Uint8ClampedArray.from({ length: 256 }, (_, v) => Math.round(encode(Math.min(1, linear(v) / Math.max(1e-6, linear(p)))))));
  for (let i = 0; i < rgb.length; i += 3) for (let c = 0; c < 3; c++) rgb[i + c] = table[c][rgb[i + c]];
  return rgb;
}

/**
 * The studies as this sheet's planner reads them, in place. Studies in the picture's own colours carry its sheet's tone. On a
 * toned sheet a study is laid through the sheet, so the tone comes out of it, once, or a cream sky is painted tan. A light sheet
 * is its own reference (value-mix.mjs valueRefOf) and stays in: it is then the bare paper their paints are picked against, or
 * its cream counts as a colour to mix and a brown drawing gets a box of yellows and greens. Returns true when the tone came out.
 */
export function readStudiesOn(studies, bare, paper, toned) {
  if (!studiesShowSheet(studies, bare, paper)) return false;
  for (const st of studies) {
    if (!toned) st.referenceRGB = paper;
    else for (const rgb of [st.rgb, st.fineRgb]) if (rgb) studyOnWhite(rgb, paper);
  }
  return toned;
}
