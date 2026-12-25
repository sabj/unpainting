// The sheet a target was painted on, read from the target itself, and which of its cells are bare paper.
// One estimate serves the painter's sheet colour (--paperrgb auto) and the planner's reserved lights (--paperrel,
// --paperlights), so the lights are measured against the same paper the plate is painted on.
//
// Paper is read as a material, never as a subject. The lightest connected region of the picture is the sheet when it
// covers at least 1% of the cells, shows along at least 30% of the border zone (a mount or a frame line may cut the
// region off the border, so the border is matched by colour), is light (L* 75 or more) and near neutral (chroma 24 or
// under: white, cream, grey or buff). Anything else (a crop with no margin, a photograph, a dark painting) shows no
// paper and is painted on white. There is no hue test: a cool grey sheet counts as much as a warm cream one.
//
// For crops with no margin (no visible paper along the border zone) the plate is painted on white paper and the lights are
// measured against that white: a pale cream sail or a pale stone facade is a pale wash, never bare paper. A light is reserved
// only where the subject is at the paper's own lightness (the tolerance below).
import { components } from './raster.js';
import { labOf } from '../../palette/colour.mjs';

export const WHITE_SHEET = Object.freeze([252, 251, 248]);
export const PAPER_RULE = Object.freeze({
  lightCut: 6,            // luminance (0-255) below the 96th percentile that still counts as lightest
  minShare: 0.01,         // the region covers at least this share of the cells
  borderMargin: 0.04,     // the border zone is the outer share of each side
  minBorderShare: 0.30,   // the paper shows along at least this share of the border zone
  borderTol: 22,          // a border cell within this of the paper, per channel, shows the paper
  minL: 75,               // paper is light
  maxChroma: 24,          // and near neutral
  toleranceL: 5,          // a cell this far below the paper in L* is still bare paper (one tea glaze)...
  toleranceC: 6,          // ...when it is no more than this much more chromatic than the paper (delta E > 5 is a different colour)...
  fullToleranceL: 85,     // ...at the full L* tolerance on a sheet this light or lighter...
  noToleranceL: 72,       // ...and at none on a sheet this dark or darker (nothing in it is paper)
});
const D65 = [255, 255, 255];

/** L*a*b* of one colour against D65 white. */
const labOfColour = rgb => labOf(rgb, 0, D65);

/**
 * The largest connected region among the lightest cells: luminance at or above the 96th percentile less lightCut.
 * Returns {rgb (mean), cells, share, touchesBorder} or null when there is none.
 */
function lightestRegion(rgb, w, h, { lightCut = PAPER_RULE.lightCut } = {}) {
  const n = w * h;
  if (!(n > 0) || !rgb || rgb.length < 3 * n) return null;
  const lum = Float32Array.from({ length: n }, (_, i) => 0.2126 * rgb[3 * i] + 0.7152 * rgb[3 * i + 1] + 0.0722 * rgb[3 * i + 2]);
  const sorted = Float32Array.from(lum).sort(), cut = sorted[Math.floor(n * 0.96)] - lightCut;
  const c = components(Uint8Array.from(lum, v => (v >= cut ? 1 : 0)), w, h), size = new Uint32Array(c.count + 1);
  for (let i = 0; i < n; i++) if (c.labels[i]) size[c.labels[i]]++;
  let best = 0; for (let k = 1; k <= c.count; k++) if (size[k] > size[best]) best = k;
  if (!best) return null;
  const sum = [0, 0, 0]; let touchesBorder = false;
  for (let i = 0; i < n; i++) {
    if (c.labels[i] !== best) continue;
    for (let q = 0; q < 3; q++) sum[q] += rgb[3 * i + q];
    const x = i % w, y = (i / w) | 0; if (x === 0 || y === 0 || x === w - 1 || y === h - 1) touchesBorder = true;
  }
  // the share of its cells within mx, my of the picture's edge
  const outer = (mx, my) => { let o = 0; for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (c.labels[y * w + x] === best && (x < mx || y < my || x >= w - mx || y >= h - my)) o++; return o / size[best]; };
  return { rgb: sum.map(v => v / size[best]), cells: size[best], share: size[best] / n, touchesBorder, outer };
}

/** Share of the border zone (outer borderMargin of each side) within borderTol of `colour`, per channel. */
function perimeterShare(rgb, w, h, colour, { borderMargin = PAPER_RULE.borderMargin, borderTol = PAPER_RULE.borderTol } = {}) {
  const mx = Math.max(1, Math.round(borderMargin * w)), my = Math.max(1, Math.round(borderMargin * h));
  let total = 0, match = 0;
  const near = (x,y) => { const i=y*w+x; return colour.every((v,c)=>Math.abs(rgb[3*i+c]-v)<=borderTol); };
  // Measure exposed perimeter length, not the area of a thick border strip.
  // A narrow margin or a frame inset still exposes the same paper edge even
  // when the painting fills most of the strip behind it.
  for(let x=0;x<w;x++) for(const bottom of [false,true]) {
    total++; for(let d=0;d<my;d++) if(near(x,bottom?h-1-d:d)){match++;break;}
  }
  for(let y=1;y<h-1;y++) for(const right of [false,true]) {
    total++; for(let d=0;d<mx;d++) if(near(right?w-1-d:d,y)){match++;break;}
  }
  return total ? match / total : 0;
}

function borderShare(rgb,w,h,colour,{borderMargin=PAPER_RULE.borderMargin,borderTol=PAPER_RULE.borderTol}={}) {
  const mx=Math.max(1,Math.round(borderMargin*w)),my=Math.max(1,Math.round(borderMargin*h));
  let total=0,match=0;
  for(let y=0;y<h;y++)for(let x=0;x<w;x++) {
    if(x>=mx&&y>=my&&x<w-mx&&y<h-my)continue;
    total++;const i=y*w+x;
    if(colour.every((v,c)=>Math.abs(rgb[3*i+c]-v)<=borderTol))match++;
  }
  return total?match/total:0;
}

/**
 * The sheet colour of a target. Returns {rgb, detected, candidate, reason}: `rgb` is the target's own paper when the
 * lightest region passes the paper rule, else WHITE_SHEET; `candidate` describes that region (rgb, share, borderShare,
 * L, chroma) or is null; `reason` says why the candidate was refused, or that it is the sheet.
 */
function detectPaper(rgb, w, h, opts, measureBorder) {
  const o = { ...PAPER_RULE, ...opts };
  const region = lightestRegion(rgb, w, h, o);
  if (!region) return { rgb: [...WHITE_SHEET], detected: false, candidate: null, reason: 'no cells' };
  const [L, a, b] = labOfColour(region.rgb), chroma = Math.hypot(a, b), border = measureBorder(rgb, w, h, region.rgb, o);
  const candidate = { rgb: region.rgb.map(v => Math.round(v)), share: region.share, borderShare: border, L, chroma, touchesBorder: region.touchesBorder, outer: region.outer };
  const pct = v => `${(100 * v).toFixed(1)}%`, reasons = [];
  if (region.share < o.minShare) reasons.push(`covers ${pct(region.share)} of the sheet, under ${pct(o.minShare)}`);
  if (border < o.minBorderShare) reasons.push(`shows along ${pct(border)} of the border, under ${pct(o.minBorderShare)}`);
  if (L < o.minL) reasons.push(`L* ${L.toFixed(1)} is under ${o.minL}`);
  if (chroma > o.maxChroma) reasons.push(`chroma ${chroma.toFixed(1)} is over ${o.maxChroma}`);
  const detected = reasons.length === 0;
  return { rgb: detected ? candidate.rgb : [...WHITE_SHEET], detected, candidate, reason: detected ? "the target's own sheet" : reasons.join('; ') };
}

// Study reserve interpretation stays with its existing area rule. Intake is
// a material inference: a thin exposed margin counts by perimeter length.
export const sheetColour=(rgb,w,h,opts={})=>plain(detectPaper(rgb,w,h,opts,borderShare));

/** A picture often comes with its mount or the scanner's bed round it, lighter than its paper: a lightest region with this share
 * of its cells in the outer `width` of the picture. What shows inside is its paper only when no more than `lighter` of the
 * picture is lighter than that by the paper's own tolerance: transparent paint cannot be, so it would be a painted sky or wall. */
const MOUNT = Object.freeze({ width: 0.05, share: 0.8, lighter: 0.001 });
const LINEAR = Float64Array.from({ length: 256 }, (_, v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
/** The share of a picture's cells lighter than L*. */
function lighterThan(rgb, L) {
  const most = ((L + 16) / 116) ** 3; let n = 0;
  for (let i = 0; i < rgb.length; i += 3) if (0.2126 * LINEAR[rgb[i]] + 0.7152 * LINEAR[rgb[i + 1]] + 0.0722 * LINEAR[rgb[i + 2]] > most) n++;
  return 3 * n / rgb.length;
}
/**
 * The sheet a target was painted on, at intake. Where the lightest region is a mount, the sheet is read inside it; where none
 * shows inside (a picture painted up to its edge), the lightest region stands. A sheet taken from inside is never darker than
 * anything the picture needs, so every colour of it can still be painted.
 */
export function intakeSheetColour(rgb, w, h, opts = {}) {
  const seen = detectPaper(rgb, w, h, opts, perimeterShare), mx = Math.round(MOUNT.width * w), my = Math.round(MOUNT.width * h), iw = w - 2 * mx, ih = h - 2 * my;
  if (!seen.detected || !(seen.candidate.outer(mx, my) >= MOUNT.share)) return plain(seen);
  const inner = new Uint8ClampedArray(iw * ih * 3);
  for (let y = 0; y < ih; y++) inner.set(rgb.subarray(3 * ((y + my) * w + mx), 3 * ((y + my) * w + mx + iw)), 3 * y * iw);
  const sheet = detectPaper(inner, iw, ih, opts, perimeterShare), bare = sheet.detected && lighterThan(inner, sheet.candidate.L + PAPER_RULE.toleranceL) <= MOUNT.lighter;
  return plain(bare ? { ...sheet, reason: `${sheet.reason}, inside a mount of ${seen.rgb.join('/')}` } : seen);
}
const plain = seen => { if (seen.candidate) { const { outer, ...candidate } = seen.candidate; return { ...seen, candidate }; } return seen; };

/**
 * The reference colours for paper and lights. Returns { sheet, lightRef, detected, reason }.
 * - When the target shows a visible sheet (pass across border and area), both sheet and lights follow that sheet.
 * - When no sheet shows (a crop painted edge-to-edge), the plate is painted on white paper (WHITE_SHEET) and the lights are
 *   measured against that white. A pale tone that is not at the sheet's own lightness takes its pale wash.
 */
export function paperLightReference(rgb, w, h, paperRGB = null, opts = {}) {
  const o = { ...PAPER_RULE, ...opts };
  const sheet = sheetColour(rgb, w, h, o);
  if (paperRGB) {
    const rgbArr = paperRGB.map(Number);
    return { sheet: rgbArr, lightRef: rgbArr, detected: sheet.detected, reason: sheet.detected ? 'relative to declared sheet' : sheet.reason };
  }
  if (sheet.detected) return { sheet: sheet.rgb, lightRef: sheet.rgb, detected: true, reason: sheet.reason };
  return { sheet: [...WHITE_SHEET], lightRef: [...WHITE_SHEET], detected: false, reason: `no visible paper; lights against white (${sheet.reason})` };
}

/**
 * How far a cell may fall from the paper and still be bare paper: {L, C}. L* tolerance is the full toleranceL on a
 * sheet at fullToleranceL or lighter, falling to nothing at noToleranceL (a sheet that dark is no paper at all); the
 * chroma tolerance does not change.
 */
export function lightTolerance(paperRGB, { toleranceL = PAPER_RULE.toleranceL, toleranceC = PAPER_RULE.toleranceC, fullToleranceL = PAPER_RULE.fullToleranceL, noToleranceL = PAPER_RULE.noToleranceL } = {}) {
  const [L] = labOfColour(paperRGB);
  const t = Math.max(0, Math.min(1, (L - noToleranceL) / (fullToleranceL - noToleranceL)));
  return { L: toleranceL * t, C: toleranceC };
}

/**
 * A test (rgb, i) => bool for bare paper against `paper`: the cell's L* is no more than tol.L below the paper's and its
 * chroma no more than tol.C above it (lighter than the paper always is paper).
 */
/** Distance in Lab (a*, b*) from (a, b) to the neutral-white (0,0) -> sheet (pa, pb) segment. */
export function paperChromaDistance(a, b, pa, pb) {
  const p2 = pa * pa + pb * pb;
  const t = p2 > 1e-6 ? Math.max(0, Math.min(1, (a * pa + b * pb) / p2)) : 0;
  return { dChrom: Math.hypot(a - t * pa, b - t * pb), t, dot: a * pa + b * pb };
}

export function paperLightTest(paper, tol = lightTolerance(paper)) {
  const [pL, pa, pb] = labOfColour(paper), pC = Math.hypot(pa, pb), minL = pL - tol.L;
  return (rgb, i) => {
    const [L, a, b] = labOf(rgb, i, D65);
    if (L < minL) return false;
    // Bare paper lies along the neutral-white (0,0) -> physical sheet (pa,pb)
    // chroma segment; hue in the opposite direction (e.g. cool blue sky on warm
    // cream paper) is pigment, not bare paper.
    const { dChrom, t, dot } = paperChromaDistance(a, b, pa, pb);
    if (pC >= 3 && t === 0 && dot < -2) return dChrom <= Math.min(2.0, tol.C);
    return dChrom <= tol.C;
  };
}

/** The cells of a picture that are bare paper of this colour, 1 or 0 each. */
export function bareCells(rgb, paper) {
  const bare = paperLightTest(paper);
  return Uint8Array.from({ length: rgb.length / 3 }, (_, i) => (bare(rgb, i) ? 1 : 0));
}

/** --paperdelta d: cell i is bare paper when no channel is more than d below the paper (a plan's own tolerance). */
export const isPaperLight = (rgb, i, paper, d) => rgb[3 * i] >= paper[0] - d && rgb[3 * i + 1] >= paper[1] - d && rgb[3 * i + 2] >= paper[2] - d;

