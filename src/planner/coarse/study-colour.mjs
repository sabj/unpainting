// A study is authored on white. Transfer its transparent transmittance onto the
// physical sheet channel-by-channel (c_i * p_i): a transparent film of reflectance
// c on white paper yields reflectance c * p on toned paper p, keeping neutral films
// neutral and warm sepia films warm instead of forcing blue pigment to cancel buff.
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
