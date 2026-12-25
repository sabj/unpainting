// Fit one or two pans to the registered study at plan time. Photograph pixels
// must never be supplied here: the study owns hue, values and mixing proportions.
import { kmeans } from '../coarse/study-shapes.mjs';
import { labOf } from '../../palette/colour.mjs';
import { filmLab } from '../washes/puddles.mjs';
import { sheetColour } from './paper-colour.mjs';

/** The subject is read on a grid about this many cells across, its colours as this many clusters. */
const GRID = 48, COLOURS = 10;
/** A cell is coloured when its chroma (a*b*, against the paper) is at least this; ... */
const CHROMATIC = 5;
/** ... and the subject is near-monochrome when at least this share of its coloured cells lie within HUE_SPAN degrees of their mean hue ... */
const HUE_SHARE = 0.95, HUE_SPAN = 25;
/** ... and one or two paints reach its colours at their own lightness within this mean distance in a*b*, and within HUE_SPAN
 * of their hue: never further off than the sine of it times their chroma. */
const FIT_AB = 6;
/** A pair is mixed by value alone (monoAt), so two colours of one value get one mixture. The subject is not near-monochrome
 * when two of its colours, each at least VALUE_SHARE of its cells, sit within VALUE_SPAN L* and more than VALUE_AB apart in a*b*. */
const VALUE_SHARE = 0.03, VALUE_SPAN = 5, VALUE_AB = 10;
/** Proportions of the second paint tried. */
const RATIOS = [0, 0.15, 0.3, 0.5, 0.7, 0.85, 1];
/** Proportions of three paints tried: every tenth. */
const THIRDS = []; for (let a = 1; a < 9; a++) for (let b = 1; a + b < 10; b++) THIRDS.push([a / 10, b / 10, (10 - a - b) / 10]);

/** The strength (total paint) of proportions `mix` whose film reaches lightness L; with its Lab. */
function atLightness(mix, L, pigments, paperRGB) {
  let lo = 0.01, hi = 32; const lab = t => filmLab(mix.map(v => v * t), pigments, paperRGB);
  if (lab(hi)[0] > L) return { t: hi, lab: lab(hi) };
  for (let it = 0; it < 18; it++) { const mid = Math.sqrt(lo * hi); if (lab(mid)[0] > L) lo = mid; else hi = mid; }
  const t = Math.sqrt(lo * hi); return { t, lab: lab(t) };
}

/**
 * {mono: true, pigments: [j], [j, k] or, where no pair keeps the hue, three, k, fits: [{L, r}] (or {L, props}), fit, hueShare, note}
 * (plain data; monoAt mixes from it) when the
 * w x h sRGB subject is near-monochrome and its paints reach it; else {mono: false, note}. The subject is read against
 * its own sheet where paper shows in it (paper-colour.mjs sheetColour, the paper rule), else against the sheet it is
 * painted on (`paintedOn`), and its paints are fitted as films on that sheet: a sepia drawing on cream read against
 * white has the cream's yellow in every colour, and was fitted with hansa yellow or not at all (painted on
 * white when its cream does not reach the edge of the picture).
 */
export function monoPaints(rgb, w, h, pigments, paintedOn) {
  const own = sheetColour(rgb, w, h), paperRGB = own.detected ? own.rgb : paintedOn;
  const read = own.detected ? `read against its own sheet ${own.rgb.join('/')}` : `read against the painting sheet (no paper shows in the subject: ${own.reason})`;
  const step = Math.max(1, Math.round(w / GRID)), rows = [];
  for (let y = Math.floor(step / 2); y < h; y += step) for (let x = Math.floor(step / 2); x < w; x += step) {
    let r = 0, g = 0, b = 0, c = 0; for (let dy = 0; dy < step && y - (step >> 1) + dy < h; dy++) for (let dx = 0; dx < step && x - (step >> 1) + dx < w; dx++) { const i = (y - (step >> 1) + dy) * w + x - (step >> 1) + dx; r += rgb[i * 3]; g += rgb[i * 3 + 1]; b += rgb[i * 3 + 2]; c++; }
    rows.push(...labOf([r / c, g / c, b / c], 0, paperRGB));
  }
  const n = rows.length / 3, hues = [];
  let sa = 0, sb = 0; for (let i = 0; i < n; i++) { const a = rows[i * 3 + 1], b = rows[i * 3 + 2]; if (Math.hypot(a, b) >= CHROMATIC) { const hh = Math.atan2(b, a); hues.push(hh); sa += Math.cos(hh); sb += Math.sin(hh); } }
  if (hues.length < 0.2 * n) return { mono: false, note: `mono: ${(100 * hues.length / n).toFixed(0)}% of the subject coloured; read as a grey picture, not one paint; ${read}` };
  const mean = Math.atan2(sb, sa), near = hues.filter(hh => Math.abs(((hh - mean) * 180 / Math.PI + 540) % 360 - 180) <= HUE_SPAN).length / hues.length;
  if (near < HUE_SHARE) return { mono: false, note: `mono: no (${(100 * near).toFixed(0)}% of the coloured cells within ${HUE_SPAN} degrees of their mean hue); ${read}` };
  const colours = kmeans(Float32Array.from(rows), 3, COLOURS, 12).filter(c => c[0] < 97);
  const share = colours.map(() => 0);
  for (let i = 0; i < n; i++) { let q = 0, d = Infinity; colours.forEach((c, j) => { const v = (rows[i * 3] - c[0]) ** 2 + (rows[i * 3 + 1] - c[1]) ** 2 + (rows[i * 3 + 2] - c[2]) ** 2; if (v < d) { d = v; q = j; } }); if (rows[i * 3] < 97 && colours.length) share[q] += 1 / n; }
  let apart = null;
  for (let i = 0; i < colours.length; i++) for (let j = i + 1; j < colours.length; j++) {
    const a = colours[i], b = colours[j], d = Math.hypot(a[1] - b[1], a[2] - b[2]);
    if (share[i] >= VALUE_SHARE && share[j] >= VALUE_SHARE && Math.abs(a[0] - b[0]) <= VALUE_SPAN && d > VALUE_AB && d > (apart?.d ?? 0)) apart = { d, L: (a[0] + b[0]) / 2 };
  }
  if (apart) return { mono: false, note: `mono: hue held (${(100 * near).toFixed(0)}%) but two colours of one value (L* ${apart.L.toFixed(0)}) are ${apart.d.toFixed(1)} a*b* apart, and a pair is mixed by value alone; ${read}` };
  // every paint alone and every pair at each proportion: the mean a*b* distance to the colours at their own lightness
  const k = pigments.length, cand = [];
  for (let j = 0; j < k; j++) for (let q = j; q < k; q++) {
    const props = q === j ? [0] : RATIOS.slice(1, -1);
    const per = colours.map(c => Math.min(...props.map(r => { const mix = new Array(k).fill(0); mix[j] += 1 - r; mix[q] += r; const f = atLightness(mix, c[0], pigments, paperRGB).lab; return Math.hypot(f[1] - c[1], f[2] - c[2]); })));
    cand.push({ pair: q === j ? [j] : [j, q], e: per.reduce((a, v) => a + v, 0) / per.length });
  }
  cand.sort((a, b) => a.e - b.e);
  // one paint unless a pair is clearly better
  const one = cand.find(c => c.pair.length === 1); let best = one && one.e <= cand[0].e + 1.5 ? one : cand[0];
  // on near-grey colours a small miss is another hue: Guardi's brown washes, read against their cream sheet, came out green
  const chroma = colours.reduce((v, c) => v + Math.hypot(c[1], c[2]), 0) / colours.length, reach = Math.min(FIT_AB, chroma * Math.sin(HUE_SPAN * Math.PI / 180));
  // a warm grey no pair makes is one puddle of three paints (two earths and a blue)
  if (best.e > reach) for (let a = 0; a < k; a++) for (let b = a + 1; b < k; b++) for (let c = b + 1; c < k; c++) {
    const pair = [a, b, c], fits = colours.map(q => {
      let near = null; for (const props of THIRDS) { const mix = new Array(k).fill(0); pair.forEach((j, n) => { mix[j] = props[n]; }); const f = atLightness(mix, q[0], pigments, paperRGB).lab, e = Math.hypot(f[1] - q[1], f[2] - q[2]); if (e < (near?.e ?? Infinity)) near = { L: q[0], props, e }; }
      return near;
    }), e = fits.reduce((v, f) => v + f.e, 0) / fits.length;
    if (e < best.e) best = { pair, e, fits: fits.map(({ L, props }) => ({ L, props })).sort((x, y) => x.L - y.L) };
  }
  if (best.e > reach) return { mono: false, note: `mono: hue held (${(100 * near).toFixed(0)}%) but no one, two or three paints reach it (best ${best.e.toFixed(1)} a*b* off, over the ${reach.toFixed(1)} that keeps colours of chroma ${chroma.toFixed(0)} in their hue); ${read}` };
  // for a pair: its proportion at each colour's lightness, so a value is mixed as the subject mixes it there
  const fits = best.fits ?? (best.pair.length === 1 ? [] : colours.map(c => {
    let br = 0, be = Infinity; for (const r of RATIOS.slice(1, -1)) { const mix = new Array(k).fill(0); mix[best.pair[0]] = 1 - r; mix[best.pair[1]] = r; const f = atLightness(mix, c[0], pigments, paperRGB).lab, e = Math.hypot(f[1] - c[1], f[2] - c[2]); if (e < be) { be = e; br = r; } }
    return { L: c[0], r: br };
  }).sort((a, b) => a.L - b.L));
  return { mono: true, pigments: best.pair, k, fits, fit: best.e, hueShare: near, note: `mono: yes, ${['one paint', 'two paints', 'three paints'][best.pair.length - 1]} (${best.pair.map(j => pigments[j].name ?? `pigment ${j}`).join(' and ')}) reach the subject's ${colours.length} colours within ${best.e.toFixed(1)} a*b* (chroma ${chroma.toFixed(0)}); ${(100 * near).toFixed(0)}% of its coloured cells within ${HUE_SPAN} degrees of their hue; ${read}` };
}

/** The proportions (one per paint of the palette, summing to 1) of a near-monochrome subject's paints at lightness L: for two or
 * three, the proportions its fitted colours have near that lightness. */
export function monoAt(m, L) {
  const mix = new Array(m.k).fill(0);
  if (m.pigments.length === 1) { mix[m.pigments[0]] = 1; return mix; }
  if (m.pigments.length === 3) {
    let sum = 0; for (const f of m.fits) { const wgt = 1 / (1 + (f.L - L) ** 2 / 25); sum += wgt; m.pigments.forEach((j, n) => { mix[j] += wgt * f.props[n]; }); }
    return mix.map(v => v / sum);
  }
  let sw = 0, sr = 0; for (const f of m.fits) { const wgt = 1 / (1 + (f.L - L) ** 2 / 25); sw += wgt; sr += wgt * f.r; }
  const r = sr / sw; mix[m.pigments[0]] = 1 - r; mix[m.pigments[1]] = r; return mix;
}
