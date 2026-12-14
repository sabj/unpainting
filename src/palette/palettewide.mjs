// --palettewide 1: a palette that reaches the picture's saturated local colours, and a puddle per local colour.
// The recovered palette clusters by density, so a small saturated passage (a red shirt, a clear sky) forms no cluster,
// and mixes of greyed directions cannot leave the greyed gamut. This picks box pans (box.mjs) on whole-sheet mean
// CIEDE2000 plus the mean hue-and-chroma error over the picture's local colours (k-means on a* b* of chromatic cells,
// each at least `minShare` of the sample, plus the toned greys), so a 3% colour counts as much as a 30% one.
// A monochrome lean palette is returned as it is.
// Puddle labels cut each passage again by local colour, so a passage spanning a shirt and a sky does not mix to grey
// (blockin.mjs `puddles`). DOM free.
import { chooseBox, sampleSource, sampleError, renderedLab, renderedUnique } from './boxpick.mjs';
import { boxPigment, BOX } from './box.mjs';
import { chromaOf } from './palette.mjs';
import { channelDensity, unmix } from './pigments.mjs';
import { renderLayers } from '../physics/km.mjs';
import { labPlanes, deltaE2000 } from './colour.mjs';
import { guardForcedBox, guardNote } from './paint-guard.mjs';

/** Share of the sample a hue cluster needs before a named box is extended for it. */
const EXPLICIT_MIN_SHARE = 0.02;
const hueChroma = (L, a1, b1, a2, b2) => deltaE2000([L, a1, b1], [L, a2, b2]);

/** Deterministic k-means on points (m x d, flat), seeded by farthest-point from the first. @returns labels, centres */
export function kmeans(P, m, d, K, { iters = 20 } = {}) {
  if (!m) return { labels: new Int32Array(0), centres: [] };
  const centres = [Array.from({ length: d }, (_, c) => P[c])];
  const dist = (i, ctr) => { let s = 0; for (let c = 0; c < d; c++) { const v = P[i * d + c] - ctr[c]; s += v * v; } return s; };
  const near = new Float64Array(m).fill(Infinity);
  while (centres.length < Math.min(K, m)) {
    let far = 0, fd = -1;
    for (let i = 0; i < m; i++) { near[i] = Math.min(near[i], dist(i, centres[centres.length - 1])); if (near[i] > fd) { fd = near[i]; far = i; } }
    if (fd <= 1e-9) break;
    centres.push(Array.from({ length: d }, (_, c) => P[far * d + c]));
  }
  const labels = new Int32Array(m);
  for (let it = 0; it < iters; it++) {
    for (let i = 0; i < m; i++) { let best = 0, bd = Infinity; for (let k = 0; k < centres.length; k++) { const v = dist(i, centres[k]); if (v < bd) { bd = v; best = k; } } labels[i] = best; }
    const sum = centres.map(() => new Float64Array(d)), cnt = new Float64Array(centres.length);
    for (let i = 0; i < m; i++) { cnt[labels[i]]++; for (let c = 0; c < d; c++) sum[labels[i]][c] += P[i * d + c]; }
    for (let k = 0; k < centres.length; k++) if (cnt[k]) for (let c = 0; c < d; c++) centres[k][c] = sum[k][c] / cnt[k];
  }
  return { labels, centres };
}

/**
 * The picture's local colours on the chooser's sample: its chromatic cells (chroma at least `minChroma`) clustered on
 * a* b*, each cluster kept when it holds `minShare` of the sample. @returns [{ cells (sample indices), share, L, C, h }]
 */
export function localColours(sample, { K = 8, minChroma = 8, minShare = 0.005, greyChroma = 6, greyL = 85 } = {}) {
  const { m, lab } = sample, idx = [], greys = [];
  for (let s = 0; s < m; s++) {
    const C = Math.hypot(lab.a[s], lab.b[s]);
    if (C >= minChroma) idx.push(s);
    else if (C < greyChroma && lab.L[s] < greyL) greys.push(s);
  }
  const P = new Float32Array(idx.length * 2);
  idx.forEach((s, q) => { P[q * 2] = lab.a[s]; P[q * 2 + 1] = lab.b[s]; });
  const { labels, centres } = kmeans(P, idx.length, 2, K);
  return centres.map((_, k) => {
    const cells = idx.filter((_, q) => labels[q] === k);
    let L = 0, a = 0, b = 0; for (const s of cells) { L += lab.L[s]; a += lab.a[s]; b += lab.b[s]; }
    const c = Math.max(1, cells.length);
    return { cells: Int32Array.from(cells), share: cells.length / m, L: L / c, C: Math.hypot(a, b) / c, h: ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360 };
  }).concat(greyColour(lab, greys, m)).filter(r => r.share >= minShare).sort((p, q) => q.share - p.share);
}

// The toned greys (under `greyChroma`, darker than `greyL`) are one more local colour: a slate shirt or black hair has
// no chroma to cluster on, and chromatic pans alone paint it green-brown.
function greyColour(lab, greys, m) {
  let L = 0, a = 0, b = 0; for (const s of greys) { L += lab.L[s]; a += lab.a[s]; b += lab.b[s]; }
  const c = Math.max(1, greys.length);
  return [{ cells: Int32Array.from(greys), share: greys.length / m, L: L / c, C: Math.hypot(a, b) / c, h: ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360, grey: true }];
}

/** Each local colour's mean hue-and-chroma error when the paints unmix and render the sample, and the mean over them. */
export function localError(sample, colours, paints, rendered = undefined) {
  const { lab } = sample, L2 = renderedLab(sample, paints, rendered);
  const per = colours.map(r => { let e = 0; for (const s of r.cells) e += hueChroma(lab.L[s], lab.a[s], lab.b[s], L2.a[s], L2.b[s]); return e / Math.max(1, r.cells.length); });
  return { per, mean: per.length ? per.reduce((x, y) => x + y, 0) / per.length : 0 };
}

/** One exact per-colour solve shared by both score terms, with accumulation order unchanged. No cross-call cache. */
export function wideScore(sample, colours, paints, weight = 1) {
  const rendered = renderedUnique(sample, paints);
  return sampleError(sample, paints, rendered) + weight * localError(sample, colours, paints, rendered).mean;
}

/** Key hues must survive the optical fit, even when their area is too small to earn
 * another pan on whole-sheet mean error. Greys have no meaningful hue to protect. */
export function keyHueCoverage(sample, colours, paints, { minChroma = 20, maxHueError = 12, minChromaRatio = 0.8, minShare = 0 } = {}) {
  const rendered = renderedLab(sample, paints);
  const hues = colours.filter(r => !r.grey && r.C >= minChroma && r.share >= minShare).map(r => {
    let a = 0, b = 0;
    for (const i of r.cells) { a += rendered.a[i]; b += rendered.b[i]; }
    const count = Math.max(1, r.cells.length), C = Math.hypot(a, b) / count;
    const h = ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360;
    const diff = Math.abs(h - r.h), hueError = C < 1 ? 180 : Math.min(diff, 360 - diff);
    const loss = Math.max(0, hueError - maxHueError, r.C * minChromaRatio - C);
    return { h: r.h, C: r.C, share: r.share, fittedHue: h, fittedChroma: C, hueError, loss };
  });
  return { hues, loss: Math.max(0, ...hues.map(r => r.loss)) };
}

/** Fill a measured hue gap with a real pan, within the existing palette cap.
 * This runs before painting and does not alter pigment physics or authored pans. */
export function coverKeyHues(sample, colours, paints, { max = 6, library = BOX, ...options } = {}) {
  let kept = [...paints], coverage = keyHueCoverage(sample, colours, kept, options);
  const added = [];
  while (coverage.loss > 1e-6 && kept.length < max) {
    let best = null;
    for (const pan of library.filter(p => !kept.some(q => q.key === p.key))) {
      const trial = keyHueCoverage(sample, colours, [...kept, pan], options);
      const isImprovement = trial.loss < coverage.loss - 1e-6 && (!best || trial.loss < best.coverage.loss);
      if (isImprovement) best = { pan, coverage: trial };
    }
    if (!best) break;
    kept.push(best.pan); added.push(best.pan.key); coverage = best.coverage;
  }
  return { paints: kept, added, coverage };
}

/** Preserve a small salient focal chromatic hue (e.g., red shawl or figure coat >= 0.04% of sample, C* >= 18)
 * when the chosen palette misses it by > 9 dE, swapping the most redundant pan if whole-sheet error rises <= 0.5. */
function coverFocalChroma(sample, paints, { max = 6, library = BOX, minChroma = 18, minShare = 0.0004, minErr = 9.0 } = {}) {
  const { m, lab } = sample;
  const bins = Array.from({ length: 12 }, () => []);
  for (let s = 0; s < m; s++) {
    const C = Math.hypot(lab.a[s], lab.b[s]);
    if (C < minChroma || lab.L[s] > 88) continue;
    const h = ((Math.atan2(lab.b[s], lab.a[s]) * 180) / Math.PI + 360) % 360;
    bins[Math.floor(h / 30) % 12].push(s);
  }
  const L2 = renderedLab(sample, paints);
  let worst = null;
  for (const cells of bins) {
    if (cells.length / m < minShare) continue;
    let err = 0;
    for (const s of cells) err += hueChroma(lab.L[s], lab.a[s], lab.b[s], L2.a[s], L2.b[s]);
    err /= cells.length;
    if (err > minErr && (!worst || err > worst.err)) worst = { cells, err };
  }
  if (!worst) return { paints, added: null };
  const focalErr = ps => {
    const lr = renderedLab(sample, ps);
    let err = 0;
    for (const s of worst.cells) err += hueChroma(lab.L[s], lab.a[s], lab.b[s], lr.a[s], lr.b[s]);
    return err / worst.cells.length;
  };
  const candidates = library.filter(p => !paints.some(q => q.key === p.key));
  if (paints.length < max) {
    let best = null;
    for (const pan of candidates) {
      const fe = focalErr([...paints, pan]);
      if (fe < worst.err - 3.0 && (!best || fe < best.fe)) best = { pan, fe };
    }
    if (best) return { paints: [...paints, best.pan], added: best.pan.key };
  }
  const baseWhole = sampleError(sample, paints);
  let bestSwap = null;
  for (const pan of candidates) {
    for (let i = 0; i < paints.length; i++) {
      const trial = paints.map((q, j) => (j === i ? pan : q));
      const fe = focalErr(trial);
      if (fe >= worst.err - 3.0) continue;
      const whole = sampleError(sample, trial);
      if (whole > baseWhole + 0.5) continue;
      if (!bestSwap || fe < bestSwap.fe) bestSwap = { trial, key: pan.key, fe };
    }
  }
  return bestSwap ? { paints: bestSwap.trial, added: bestSwap.key } : { paints, added: null };
}

/**
 * The wide palette: box paints chosen on sheet error plus local-colour error (see the head of this file). `lean` is the
 * recovered lean palette; a monochrome lean palette is returned unchanged.
 * @returns { palette, note }
 */
export function widePalette(px, w, h, paperRGB, lean, { weight = 1, gain = 0.5, min = 3, max = 6, K = 8, minShare = 0.005, minChroma = 8, keys = null, add = null, guard = null, extend = true } = {}) {
  if (!keys && (lean.monochrome || lean.pigments.length < 2)) return { palette: lean, note: `palette wide: the picture is one fluid (chroma ${lean.chroma.toFixed(3)}), kept ${lean.pigments.length} (lean)` };
  const sample = sampleSource(px, w, h, paperRGB, { stride: 3 });
  const colours = localColours(sample, { K, minChroma, minShare });
  const score = paints => wideScore(sample, colours, paints, weight);
  // --paints a,b,c: the painter's own choice of pans from the box, in place of the fit's
  const chosen = keys
    ? (() => { const ps = keys.map(k => BOX.find(p => p.key === k) ?? (() => { throw new Error(`--paints: no box paint ${k} (${BOX.map(p => p.key).join(', ')})`); })()); const s = score(ps); return { paints: ps, e: s, trail: [s] }; })()
    : chooseBox(px, w, h, paperRGB, { min, max, gain, score });
  // --paintsadd a,b,c: the fitted pans stay and these are added for passages that need them, so the figure keeps its
  // colours
  // --paintguard dE: a forced box that fits more than dE worse than the painter's own pick is extended or replaced
  // (paint-guard.mjs). The own pick is the same fit the painter makes without --paints.
  const guarded = keys && guard?.threshold > 0
    ? guardForcedBox({ forced: chosen.paints, own: coverKeyHues(sample, colours, chooseBox(px, w, h, paperRGB, { min, max, gain, score }).paints, { max }).paints, score, threshold: guard.threshold, mode: guard.mode, max: guard.max })
    : null;
  // A named box stays. It grows, by at most two pans, only for a hue cluster holding at least EXPLICIT_MIN_SHARE of the
  // sample that it cannot reach (rendered chroma under 0.8 of the cluster's, or hue off by more than 12 degrees).
  const named = guarded ? guarded.paints : chosen.paints, reach = { minShare: EXPLICIT_MIN_SHARE };
  const unreached = keys && extend ? keyHueCoverage(sample, colours, named, reach).hues.filter(r => r.loss > 1e-6) : [];
  const covered = keys && !extend ? { paints: named, added: [], coverage: null } : keys ? coverKeyHues(sample, colours, named, { max: named.length + 2, ...reach }) : coverKeyHues(sample, colours, chosen.paints, { max });
  const extra = (add || []).map(k => BOX.find(p => p.key === k) ?? (() => { throw new Error(`--paintsadd: no box paint ${k} (${BOX.map(p => p.key).join(', ')})`); })()).filter(p => !covered.paints.some(q => q.key === p.key));
  // A watercolourist's earths: a picture whose local colours are mostly muted warm (stone, sand, wood, old paper) is
  // painted with raw sienna and burnt sienna and greyed with ultramarine, not mixed from a clean yellow, a rose and a blue,
  // whose near-complementary greys dry dull and mauve
  const earths = !keys ? earthPans(colours).filter(p => ![...covered.paints, ...extra].some(q => q.key === p.key)) : [];
  extra.push(...earths);
  const focal = !keys ? coverFocalChroma(sample, [...covered.paints, ...extra], { max: Math.max(max, covered.paints.length + extra.length) }) : { paints: [...covered.paints, ...extra], added: null };
  const paints = focal.paints, changed = covered.added.length || extra.length || Boolean(focal.added) || (guarded && guarded.decision.action !== 'kept');
  const e = changed ? score(paints) : chosen.e, trail = changed ? [...chosen.trail, e] : chosen.trail;
  const n = w * h, chroma = chromaOf(channelDensity(px, n, paperRGB), n);
  const loc = localError(sample, colours, paints);
  const palette = { pigments: paints.map(p => boxPigment(p)), ink: 0, chroma, paintChroma: chroma, inkApart: 0, monochrome: false, wide: true, box: { keys: paints.map(p => p.key), sampleError: e, trail } };
  if (guarded) palette.box.guard = guarded.decision;
  if (covered.added.length || covered.coverage?.loss > 1e-6) palette.hueCoverage = covered.coverage;
  const cols = colours.map((r, q) => `${r.grey ? 'greys ' : ''}h ${r.h.toFixed(0)} C ${r.C.toFixed(0)} ${(100 * r.share).toFixed(1)}% off ${loc.per[q].toFixed(1)}`).join('; ');
  const forNote = keys && covered.added.length ? `; added ${covered.added.join(', ')} for hue ${unreached.map(r => `${r.h.toFixed(0)} C ${r.C.toFixed(0)} (${(100 * r.share).toFixed(1)}%, painted C ${r.fittedChroma.toFixed(0)})`).join(', ')}, which the named pans ${named.map(p => p.key).join(', ')} cannot reach` : '';
  const coverageNote = forNote + (palette.hueCoverage ? `; key hues ${covered.coverage.loss < 1e-6 ? 'covered' : `gap ${covered.coverage.loss.toFixed(1)} at palette limit`}${covered.added.length && !keys ? `, added ${covered.added.join(', ')}` : ''}` : '');
  const guardLine = guarded ? `\n${guardNote(guarded.decision)}` : '';
  return { palette, note: `palette wide: ${paints.length} box paints (${paints.map(p => p.name).join(', ')}), sheet and local error ${trail.map(v => v.toFixed(2)).join(' to ')}; ${colours.length} local colours: ${cols}${coverageNote}${guardLine}` };
}

/** Muted warm local colours: hue (Lab degrees) and chroma between these; their share of the sample that brings in the earths. */
const EARTH_HUE = [45, 90], EARTH_C = [4, 32], EARTH_SHARE = 0.2;
/** The earth pans for a picture whose local colours are mostly muted warm (raw sienna, burnt sienna, ultramarine), or none. */
function earthPans(colours) {
  const share = colours.filter(r => r.h >= EARTH_HUE[0] && r.h <= EARTH_HUE[1] && r.C >= EARTH_C[0] && r.C <= EARTH_C[1]).reduce((a, r) => a + r.share, 0);
  return share >= EARTH_SHARE ? ['rawsienna', 'sienna', 'ultramarine'].map(k => BOX.find(p => p.key === k)) : [];
}

/**
 * Puddle labels per cell: the plan's amounts as proportions of each pan, clustered (k-means, K puddles) over the cells
 * that hold paint, then every cell given its nearest puddle and the labels smoothed by a majority over a (2r+1) square,
 * so a puddle's edge follows a colour's edge and not the grain. Cells with no paint take their nearest puddle too.
 * @returns { labels (Uint8Array, n), centres (K proportions of the k pans) }
 */
export function puddleLabels(A, k, w, h, { K = 8, floor = 0.04, radius = 2, stride = 2 } = {}) {
  const n = w * h, prop = new Float32Array(n * k), sums = new Float32Array(n);
  for (let i = 0; i < n; i++) { let s = 0; for (let j = 0; j < k; j++) s += A[i * k + j]; sums[i] = s; for (let j = 0; j < k; j++) prop[i * k + j] = s > 1e-6 ? A[i * k + j] / s : 1 / k; }
  const pick = []; for (let i = 0; i < n; i += stride) if (sums[i] >= floor) pick.push(i);
  const P = new Float32Array(pick.length * k); pick.forEach((i, q) => { for (let j = 0; j < k; j++) P[q * k + j] = prop[i * k + j]; });
  const { centres } = kmeans(P, pick.length, k, K);
  const raw = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    let best = 0, bd = Infinity;
    for (let c = 0; c < centres.length; c++) { let s = 0; for (let j = 0; j < k; j++) { const v = prop[i * k + j] - centres[c][j]; s += v * v; } if (s < bd) { bd = s; best = c; } }
    raw[i] = best;
  }
  const labels = new Uint8Array(n), votes = new Int32Array(centres.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    votes.fill(0);
    for (let yy = Math.max(0, y - radius); yy <= Math.min(h - 1, y + radius); yy++) for (let xx = Math.max(0, x - radius); xx <= Math.min(w - 1, x + radius); xx++) votes[raw[yy * w + xx]]++;
    let best = raw[y * w + x]; for (let c = 0; c < votes.length; c++) if (votes[c] > votes[best]) best = c;
    labels[y * w + x] = best;
  }
  return { labels, centres };
}

/** Two puddles whose colours differ by less than this CIEDE2000 (hue and chroma, at one lightness) are one wash: under 2.3 the
 *  eye does not tell them apart (src/palette/colour.mjs: 1 is a just-noticeable difference). */
const PUDDLE_VISIBLE_DE = 2.3;

/**
 * Puddles the eye cannot tell apart are one: a puddle joins the larger puddle whose paint, rendered at this puddle's own mean
 * amount, differs from its own by less than `de` in hue and chroma. The cut then keeps only the colour differences a
 * flat wash would show. `pigments` carry K and S; `A` is the fitted paint per cell (n * k).
 * @returns { labels (Uint8Array, n, the surviving puddle ids), merged (how many puddles joined another) }
 */
export function mergeCloseColours({ labels, centres }, A, k, pigments, paperRGB, { de = PUDDLE_VISIBLE_DE } = {}) {
  const K = centres.length, n = labels.length, total = new Float64Array(K), count = new Float64Array(K);
  for (let i = 0; i < n; i++) { let t = 0; for (let j = 0; j < k; j++) t += A[i * k + j]; total[labels[i]] += t; count[labels[i]]++; }
  const mean = Array.from({ length: K }, (_, c) => (count[c] ? total[c] / count[c] : 0));
  const paper = Uint8ClampedArray.from(paperRGB), optics = pigments.map(q => ({ K: q.K, S: q.S ?? [0, 0, 0] }));
  // the colour of puddle c's paint laid at `amount`, as Lab against the paper
  const colour = (c, amount) => { const out = renderLayers([pigments.map((_, j) => Float32Array.of(centres[c][j] * amount))], optics, paper, 1, 1); return labPlanes(out, 1, paperRGB); };
  const order = Array.from({ length: K }, (_, c) => c).filter(c => count[c] > 0).sort((a, b) => count[b] - count[a]);
  const into = Int32Array.from({ length: K }, (_, c) => c), kept = [];
  for (const c of order) {
    const own = colour(c, mean[c]);
    const host = kept.find(d => hueChroma(own.L[0], own.a[0], own.b[0], colour(d, mean[c]).a[0], colour(d, mean[c]).b[0]) < de);
    if (host === undefined) kept.push(c); else into[c] = host;
  }
  const out = new Uint8Array(n); for (let i = 0; i < n; i++) out[i] = into[labels[i]];
  return { labels: out, merged: order.length - kept.length };
}

/**
 * A pass's components cut again by puddle: connected pieces that share a component and a puddle label, with any piece
 * under `small` cells folded into the largest neighbouring piece of its own component (so a colour's fringe is laid
 * with its neighbour rather than dropped). Same shape as raster.js components' result.
 */
export function splitByPuddle(labels, puddles, w, h, small, { thin = 0 } = {}) {
  const n = w * h, out = new Int32Array(n), stack = new Int32Array(n), areas = [0];
  let next = 1;
  for (let s = 0; s < n; s++) {
    if (!labels[s] || out[s]) continue;
    let sp = 0, area = 0; stack[sp++] = s; out[s] = next;
    while (sp) {
      const i = stack[--sp]; area++;
      const x = i % w, y = (i - x) / w;
      for (let yy = Math.max(0, y - 1); yy <= Math.min(h - 1, y + 1); yy++) for (let xx = Math.max(0, x - 1); xx <= Math.min(w - 1, x + 1); xx++) {
        const j = yy * w + xx;
        if (!out[j] && labels[j] === labels[i] && puddles[j] === puddles[i]) { out[j] = next; stack[sp++] = j; }
      }
    }
    areas.push(area); next++;
  }
  // fold small pieces into their largest neighbour in the same component, a few rounds so chains of slivers resolve
  for (let round = 0; round < 3; round++) {
    const into = new Int32Array(next).fill(0), bestArea = new Int32Array(next).fill(0);
    for (let i = 0; i < n; i++) {
      const p = out[i]; if (!p || areas[p] >= small) continue;
      const x = i % w, y = (i - x) / w;
      for (let yy = Math.max(0, y - 1); yy <= Math.min(h - 1, y + 1); yy++) for (let xx = Math.max(0, x - 1); xx <= Math.min(w - 1, x + 1); xx++) {
        const j = yy * w + xx, q = out[j];
        if (q && q !== p && labels[j] === labels[i] && areas[q] > bestArea[p]) { bestArea[p] = areas[q]; into[p] = q; }
      }
    }
    let moved = 0;
    for (let i = 0; i < n; i++) { const p = out[i]; if (p && into[p]) { out[i] = into[p]; moved++; } }
    if (!moved) break;
    areas.fill(0); for (let i = 0; i < n; i++) if (out[i]) areas[out[i]]++;
  }
  // A piece a wash would drop (under `small` cells, or with `thin` > 0 and twice its area over its boundary cells under
  // `thin`: a sliver along a cut) joins the neighbour it shares most boundary with, so the cut partitions the component and
  // no cell the uncut wash covered is left bare. A piece with no neighbour is the whole component and stays as it is.
  for (let round = 0; round < 12; round++) {
    const edge = new Int32Array(next), share = new Map();
    for (let i = 0; i < n; i++) {
      const p = out[i]; if (!p) continue;
      const x = i % w, y = (i - x) / w;
      let boundary = false;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1]) {
        const q = j < 0 ? 0 : out[j];
        if (q === p) continue;
        boundary = true;
        if (q && labels[j] === labels[i]) { const key = p * next + q; share.set(key, (share.get(key) ?? 0) + 1); }
      }
      if (boundary) edge[p]++;
    }
    const into = new Int32Array(next);
    const failing = []; for (let p = 1; p < next; p++) if (areas[p] > 0 && (areas[p] < small || (thin > 0 && edge[p] > 0 && 2 * areas[p] / edge[p] < thin))) failing.push(p);
    failing.sort((a, b) => areas[a] - areas[b]);
    const gone = new Set();
    for (const p of failing) {
      let best = 0, bestShare = 0;
      for (let q = 1; q < next; q++) { if (q === p || gone.has(q) || !areas[q]) continue; const sh = share.get(p * next + q) ?? 0; if (sh > bestShare) { bestShare = sh; best = q; } }
      if (best) { into[p] = best; gone.add(p); }
    }
    if (!gone.size) break;
    for (let i = 0; i < n; i++) { const p = out[i]; if (p && into[p]) out[i] = into[p]; }
    areas.fill(0); for (let i = 0; i < n; i++) if (out[i]) areas[out[i]]++;
  }
  const map = new Int32Array(next), dense = [0];
  let c = 0;
  for (let p = 1; p < next; p++) if (areas[p] > 0) { map[p] = ++c; dense.push(areas[p]); }
  for (let i = 0; i < n; i++) if (out[i]) out[i] = map[out[i]];
  return { labels: out, areas: dense, count: c };
}
