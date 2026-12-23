// L4B Auto's one correction round. A proof is painted from the first plan and compared with the original, and the
// plan is corrected once: each wash's strength by the value error measured over its own outline, each mark's colour
// by the error measured along its own path. The final is then painted from scratch with the corrected plan. The
// number of rounds is fixed and the same for every subject.
import fs from 'node:fs';
import path from 'node:path';

let _sharp;
const getSharp = async () => (_sharp ??= (await import('sharp')).default);

export const CORRECT_SETTINGS = Object.freeze({
  rounds: 1,
  washLeastMm2: 12,        // washes smaller than this keep their strength
  washDeadbandDE: 2, washMostL: 25, washMostAB: 18,      // value errors under this (L*) are left
  washGain: 0.6,           // share of the measured density error corrected
  washStrength: [0.45, 2.5],
  markDeadbandL: 3,
  markGain: 1.5,           // share of a mark's value error added to its aim
  markLeast: 0.5, markSideMm: 1, markLeastRatio: 0.95, markDeadband: 0.05, missingGain: 1, missingLeast: 0.5, washLighterL: 2, washLeastCells: 40, aimLeastL: 8,           // an aim is moved at most this far (L*)
});

const f = v => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
const lumOf = ([r, g, b]) => 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
const g3 = t => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
export const rgb2lab = (r, g, b) => {
  const R = f(r), G = f(g), B = f(b), fx = g3((0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047), fy = g3(0.2126 * R + 0.7152 * G + 0.0722 * B), fz = g3((0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
};
export const lab2rgb = ([L, a, b]) => {
  const fy = (L + 16) / 116, fx = fy + a / 500, fz = fy - b / 200, inv = t => (t ** 3 > 216 / 24389 ? t ** 3 : (116 * t - 16) / (24389 / 27));
  const X = inv(fx) * 0.95047, Y = inv(fy), Z = inv(fz) * 1.08883;
  const lin = [3.2406 * X - 1.5372 * Y - 0.4986 * Z, -0.9689 * X + 1.8758 * Y + 0.0415 * Z, 0.0557 * X - 0.204 * Y + 1.057 * Z];
  return lin.map(v => Math.round(255 * Math.max(0, Math.min(1, v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055))));
};

/** An image as Lab planes at w x h. */
async function labImage(file, w, h) {
  const sharp = await getSharp();
  const { data } = await sharp(file).removeAlpha().resize(w, h, { fit: 'fill' }).raw().toBuffer({ resolveWithObject: true });
  const n = w * h, L = new Float32Array(n), A = new Float32Array(n), B = new Float32Array(n);
  for (let i = 0; i < n; i++) { const c = rgb2lab(data[3 * i], data[3 * i + 1], data[3 * i + 2]); L[i] = c[0]; A[i] = c[1]; B[i] = c[2]; }
  return { w, h, L, A, B };
}

/** The sheet's bare paper as the proof shows it: the lightness only one cell in 200 passes. */
const topOf = L => { const hist = new Uint32Array(101); for (let i = 0; i < L.length; i++) hist[Math.max(0, Math.min(100, Math.round(L[i])))]++; let left = L.length / 200; for (let v = 100; v >= 0; v--) { left -= hist[v]; if (left <= 0) return v; } return 100; };

/** A colour made deeper by a factor on its light (linear), its hue kept. */
export function deeper(rgb, factor, least = 0.2) {
  const k = Math.max(least, Math.min(1, factor)), lin = v => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }, un = v => Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055));
  return rgb.map(v => un(lin(v) * k));
}

/** A colour no darker than a lightness the paints can reach (an aim under it stops the painter). */
export const floorL = (rgb, least) => { const c = rgb2lab(...rgb); return c[0] >= least ? rgb : lab2rgb([least, c[1], c[2]]); };

/** The cells inside polygons (even-odd), as spans [y, x0, x1]. */
function spans(polys, w, h) {
  let y0 = Infinity, y1 = -Infinity; for (const P of polys) for (const q of P) { y0 = Math.min(y0, q[1]); y1 = Math.max(y1, q[1]); }
  const out = [];
  for (let y = Math.max(0, Math.ceil(y0)); y <= Math.min(h - 1, Math.floor(y1)); y++) {
    const xs = [];
    for (const P of polys) for (let i = 0, j = P.length - 1; i < P.length; j = i++) {
      const [xi, yi] = P[i], [xj, yj] = P[j];
      if ((yi > y) !== (yj > y)) xs.push((xj - xi) * (y - yi) / (yj - yi) + xi);
    }
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) { const a = Math.max(0, Math.ceil(xs[k])), b = Math.min(w - 1, Math.floor(xs[k + 1])); if (b >= a) out.push([y, a, b]); }
  }
  return out;
}

/** Mean of planes over polygons (even-odd), in cell coordinates. Returns [count, ...means]. */
function meanIn(polys, w, h, planes) {
  let y0 = Infinity, y1 = -Infinity; for (const P of polys) for (const q of P) { y0 = Math.min(y0, q[1]); y1 = Math.max(y1, q[1]); }
  const sums = planes.map(() => 0); let n = 0;
  for (let y = Math.max(0, Math.ceil(y0)); y <= Math.min(h - 1, Math.floor(y1)); y++) {
    const xs = [];
    for (const P of polys) for (let i = 0, j = P.length - 1; i < P.length; j = i++) {
      const [xi, yi] = P[i], [xj, yj] = P[j];
      if ((yi > y) !== (yj > y)) xs.push((xj - xi) * (y - yi) / (yj - yi) + xi);
    }
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) for (let x = Math.max(0, Math.ceil(xs[k])); x <= Math.min(w - 1, Math.floor(xs[k + 1])); x++) { n++; planes.forEach((pl, c) => { sums[c] += pl[y * w + x]; }); }
  }
  return [n, ...sums.map(s => s / Math.max(1, n))];
}

/**
 * Compare a proof with the original. Returns {washes: [{wash, colour or strength}], markAim: Map(mark id -> factor on the mark's light), missing, record}.
 * `plate` is the proof's plate folder (painting.png and source.jpg at the sheet's cells); `planDir` holds the wash
 * plan the edit was made from (value-plan.json: pass i is wash i + 1 of its listing).
 */
export async function correctionsFrom({ plate, planDir, catalogue, marks = null, missing = null, listing = null, leftOut = new Set(), sheet, paperL, belief = 'wash', markBefore = null, washAims = null, onlyLighter = false, settings = CORRECT_SETTINGS, labImages = null, passes: givenPasses = null }) {
  const S = settings;
  let w, h, P, T;
  if (labImages) ({ w, h, P, T } = labImages);
  else {
    const sharp = await getSharp(), meta = await sharp(path.join(plate, 'painting.png')).metadata();
    w = meta.width; h = meta.height;
    P = await labImage(path.join(plate, 'painting.png'), w, h); T = await labImage(path.join(plate, 'source.jpg'), w, h);
  }
  const k = w / sheet.widthMm;
  const passes = givenPasses ?? (planDir ? JSON.parse(fs.readFileSync(path.join(planDir, 'value-plan.json'), 'utf8')).passes : []);
  // depth under the paper (optical density from luminance): about linear in paint, where L* is not
  const yOf = L => (L > 8 ? ((L + 16) / 116) ** 3 : L / 903.3), yPaper = yOf(Math.max(paperL, topOf(P.L))), depth = L => Math.max(0, -Math.log(Math.max(1e-3, yOf(L)) / yPaper));
  // each cell is judged for the wash laid last over it, so a wash under others is corrected from where it shows
  const owner = new Int32Array(w * h).fill(-1), washes = [], seen = [];
  passes.forEach((q, i) => {
    if (!q.outline?.length || leftOut.has(i + 1)) return;
    for (const [y, x0, x1] of spans(q.outline.map(o => o.points.map(([x, y]) => [x * k, y * k])), w, h)) owner.fill(i, y * w + x0, y * w + x1 + 1);
  });
  // a wash's correction is its aim moved by what the proof missed where the wash shows (Lab), damped: the painter mixes
  // again for the new aim, so hue is corrected with value. A wash without an aim of its own takes more or less paint.
  const aims = listing?.washes ? new Map(listing.washes.map(v => [v.wash, washAims?.get(v.wash) ?? v.colour])) : new Map();
  const n = new Int32Array(passes.length), sum = Array.from({ length: 8 }, () => new Float64Array(passes.length));
  for (let i = 0; i < w * h; i++) { const o = owner[i]; if (o < 0) continue; n[o]++; sum[0][o] += depth(P.L[i]); sum[1][o] += depth(T.L[i]); sum[2][o] += P.L[i]; sum[3][o] += P.A[i]; sum[4][o] += P.B[i]; sum[5][o] += T.L[i]; sum[6][o] += T.A[i]; sum[7][o] += T.B[i]; }
  const lim = (v, m) => Math.max(-m, Math.min(m, v));
  passes.forEach((q, i) => {
    if (!(q.areaMm2 >= S.washLeastMm2) || n[i] < S.washLeastCells) return;
    const m = sum.map(v => v[i] / n[i]), d = [m[5] - m[2], m[6] - m[3], m[7] - m[4]], err = -d[0]; seen.push(err);
    if (Math.hypot(...d) < S.washDeadbandDE) return;
    // over the planner's washes with glazes of the original's regions on them: a wash is only asked lighter (a glaze answers a place too light)
    if (onlyLighter && d[0] < S.washLighterL) return;
    const aim = aims.get(i + 1);
    if (aim) {
      const c = rgb2lab(...aim), to = lab2rgb([Math.max(S.aimLeastL, Math.min(98, c[0] + lim(S.washGain * d[0], S.washMostL))), c[1] + lim(S.washGain * d[1], S.washMostAB), c[2] + lim(S.washGain * d[2], S.washMostAB)]);
      washes.push({ wash: i + 1, colour: to, errL: +err.toFixed(1), moved: +Math.hypot(...d).toFixed(1) });
    } else {
      const strength = Math.max(S.washStrength[0], Math.min(S.washStrength[1], 1 + S.washGain * (m[1] / Math.max(0.03, m[0]) - 1)));
      if (Math.abs(strength - 1) >= 0.03) washes.push({ wash: i + 1, strength: +strength.toFixed(3), errL: +err.toFixed(1) });
    }
  });
  const markAim = new Map(), edgeDeficit = new Map(); let moved = 0, markErr = 0, markN = 0;
  const at = (pl, x, y) => { let s = 0, c = 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const X = Math.round(x * k) + dx, Y = Math.round(y * k) + dy; if (X >= 0 && Y >= 0 && X < w && Y < h) { s += pl[Y * w + X]; c++; } } return c ? s / c : 0; };
  // A mark is judged by how it stands against its own lighter side, in the proof and in the original at the same
  // cells: that contrast is what reads as drawing, whatever the wash under it came out as. A step-edge is judged
  // across its dark and light sides at +-reach, its aim capped at the original's dark-side value so restating it
  // does not trench below the wash.
  const drawLineL = S.drawLineL ?? 3;
  for (const m of marks ?? catalogue.marks ?? []) {
    if (m.polarity !== 'dark' || !Array.isArray(m.rgb)) continue;
    const pts = m.path ?? (m.center ? [m.center] : []); if (!pts.length) continue;
    const reach = Math.max(0.3, (m.width_mm ?? 0.6) / 2) + S.markSideMm, sides = [[], []];
    pts.forEach((q, i) => {
      if (pts.length < 2) { for (let j = 0; j < 4; j++) sides[j % 2].push([q[0] + Math.cos(j * Math.PI / 2) * reach, q[1] + Math.sin(j * Math.PI / 2) * reach]); return; }
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)], dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1;
      sides[0].push([q[0] + dy / l * reach, q[1] - dx / l * reach]); sides[1].push([q[0] - dy / l * reach, q[1] + dx / l * reach]);
    });
    const mean = (pl, list) => list.reduce((a, q) => a + at(pl, q[0], q[1]), 0) / list.length;
    const darkSide = m.dark_side === 'right' ? sides[1] : sides[0], lightSide = m.dark_side === 'right' ? sides[0] : sides[1];
    const tPath = mean(T.L, pts), tDark = m.dark_side ? mean(T.L, darkSide) : tPath;
    const step = Boolean(m.dark_side) && (m.dl_line ?? (tDark - tPath)) < drawLineL;
    const side = step ? lightSide : (mean(T.L, sides[0]) >= mean(T.L, sides[1]) ? sides[0] : sides[1]);   // the original's lighter side
    const pL = step ? mean(P.L, darkSide) : mean(P.L, pts), tL = step ? tDark : tPath;
    const tLight = mean(T.L, side), pLight = mean(P.L, side);
    if (step) {
      const want = tLight - tL, got = pLight - pL, darkErrL = pL - tL;
      if (want > 0 && got / want < 0.65 && darkErrL >= S.markDeadbandL) {
        edgeDeficit.set(m.id, { want: +want.toFixed(2), got: +got.toFixed(2), share: +(got / want).toFixed(3), darkErrL: +darkErrL.toFixed(2), tDarkL: +tL.toFixed(2), pDarkL: +pL.toFixed(2) });
      }
    }
    const rT = yOf(tL) / Math.max(1e-3, yOf(tLight)), rP = yOf(pL) / Math.max(1e-3, yOf(pLight));
    markErr += pL - tL; markN++;
    const was = markBefore?.get(m.id) ?? 1;
    const least = step ? Math.max(S.markLeast, Math.min(1, yOf(tL) / Math.max(1e-3, lumOf(m.dark_rgb ?? m.rgb)))) : S.markLeast;
    if (rT > S.markLeastRatio || Math.abs(Math.log(rT / rP)) < S.markDeadband) { if (was !== 1) markAim.set(m.id, Math.max(least, was)); continue; }
    const aim = Math.max(least, Math.min(1, was * (rT / rP) ** S.markGain));
    markAim.set(m.id, aim); if (Math.abs(aim - was) > 1e-6) moved++;
  }
  // forms the proof lacks: the stroke is solved over what the plan believes is there (its top wash's aim), so its aim
  // is set from that belief, darker by the ratio the proof missed: over the paint really there it lands on the original
  const missingOut = (missing ?? []).map(m => {
    const pts = m.path ?? (m.center ? [m.center] : []), ys = [];
    for (const q of pts) { const X = Math.round(q[0] * k), Y = Math.round(q[1] * k); if (X < 0 || Y < 0 || X >= w || Y >= h) continue; const aim = aims.get(owner[Y * w + X] + 1); ys.push(aim ? lumOf(aim) : yPaper); }
    ys.sort((p, q) => p - q);
    const yOrig = Math.max(1e-3, lumOf(m.rgb)), believed = belief === 'original' ? yOrig : ys.length ? ys[ys.length >> 1] : yPaper, yO = Math.max(1e-3, lumOf(m.rgb)), yP = Math.max(1e-3, lumOf(m.surround_rgb));
    return { ...m, rgb: floorL(deeper(m.rgb, (believed / yO) * (yO / yP) ** S.missingGain, S.missingLeast), S.aimLeastL) };
  });
  const mean = a => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
  let sheetErr = 0; for (let i = 0; i < w * h; i++) sheetErr += P.L[i] - T.L[i];
  return { washes, markAim, edgeDeficit, missing: missingOut, record: { rounds: S.rounds, proofSheetErrL: +(sheetErr / (w * h)).toFixed(2), washesMeasured: seen.length, washErrMeanL: +mean(seen).toFixed(2), washErrMeanAbsL: +mean(seen.map(Math.abs)).toFixed(2), washesChanged: washes.length,
    marksMeasured: markN, markErrMeanL: +(markErr / Math.max(1, markN)).toFixed(2), marksDeepened: moved, edgeDeficits: edgeDeficit.size } };
}

/** A reader of the original in sheet millimetres: (x, y) -> [r, g, b], a 3 x 3 mean of the cells there. */
export async function originalReader(file, widthMm) {
  const sharp = await getSharp();
  const { data, info } = await sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true }), w = info.width, h = info.height, k = w / widthMm;
  return (x, y) => { const s = [0, 0, 0]; let c = 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const X = Math.round(x * k) + dx, Y = Math.round(y * k) + dy; if (X >= 0 && Y >= 0 && X < w && Y < h) { for (let j = 0; j < 3; j++) s[j] += data[3 * (Y * w + X) + j]; c++; } } return s.map(v => Math.round(v / Math.max(1, c))); };
}
