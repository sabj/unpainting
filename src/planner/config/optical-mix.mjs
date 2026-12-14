// Plan-time inverse of the same mixed-film K-M optics used by the sheet. A previously laid pigment is a
// lower bound on the film, not an independently fitted recipe to subtract from a fit on bare paper.
import { filmOverGround } from './mass-tone.mjs';

// In three absorption channels a nonnegative least-squares solution needs at most three active pigments.
// Enumerate those bases instead of terminating a projected-gradient recipe before similar pans converge.
function absorptionMix(need, K, allowed = null) {
  const k = K.length;
  const idx = allowed ?? Array.from({ length: k }, (_, i) => i);
  const m = idx.length;
  let best = new Array(k).fill(0), error = need.reduce((s, v) => s + v * v, 0);
  const tryBasis = ids => {
    const n = ids.length, a = ids.map(i => [...ids.map(j => K[i].reduce((s, v, c) => s + v * K[j][c], 0)), K[i].reduce((s, v, c) => s + v * need[c], 0)]);
    for (let c = 0; c < n; c++) {
      let pivot = c;
      for (let r = c + 1; r < n; r++) if (Math.abs(a[r][c]) > Math.abs(a[pivot][c])) pivot = r;
      if (Math.abs(a[pivot][c]) <= Number.EPSILON) return;
      [a[c], a[pivot]] = [a[pivot], a[c]];
      const v = a[c][c];
      for (let j = c; j <= n; j++) a[c][j] /= v;
      for (let r = 0; r < n; r++) if (r !== c) {
        const f = a[r][c];
        for (let j = c; j <= n; j++) a[r][j] -= f * a[c][j];
      }
    }
    const amounts = a.map(r => r[n]);
    if (amounts.some(v => !Number.isFinite(v) || v < 0)) return;
    const e = need.reduce((s, v, c) => s + (ids.reduce((sum, id, j) => sum + amounts[j] * K[id][c], 0) - v) ** 2, 0);
    if (e < error) { error = e; best = new Array(k).fill(0); ids.forEach((id, j) => { best[id] = amounts[j]; }); }
  };
  for (let a = 0; a < m; a++) {
    const i = idx[a];
    tryBasis([i]);
    for (let b = a + 1; b < m; b++) {
      const j = idx[b];
      tryBasis([i, j]);
      for (let c = b + 1; c < m; c++) tryBasis([i, j, idx[c]]);
    }
  }
  return best;
}

/** Nonnegative additions whose accumulated K/S film best reaches one passage colour on this paper. */
export function opticalMix(rgb, under, pigments, paper, allowed = null) {
  const k = pigments.length, K = pigments.map(p => p.K), uK = [0, 0, 0], uS = [0, 0, 0];
  for (let j = 0; j < k; j++) for (let c = 0; c < 3; c++) {
    uK[c] += under[j] * K[j][c];
    uS[c] += under[j] * (pigments[j].S?.[c] ?? 0);
  }
  const error = mix => {
    let sum = 0;
    for (let c = 0; c < 3; c++) {
      let kk = uK[c], ss = uS[c];
      for (let j = 0; j < k; j++) { kk += mix[j] * K[j][c]; ss += mix[j] * (pigments[j].S?.[c] ?? 0); }
      sum += (filmOverGround(kk, ss, paper[c] / 255) - rgb[c] / 255) ** 2;
    }
    return sum;
  };
  let mix = new Array(k).fill(0), best = mix, bestError = error(mix);
  // Alternate an exact channel inversion at the current scattering with a nonnegative absorption solve.
  // Iteration counts and residuals are numerical tolerances, independent of subjects or passage hues.
  for (let it = 0; it < 32; it++) {
    const need = [0, 0, 0];
    for (let c = 0; c < 3; c++) {
      let ss = uS[c];
      for (let j = 0; j < k; j++) ss += mix[j] * (pigments[j].S?.[c] ?? 0);
      // A rendered zero denotes the bottom half of an 8-bit bin, not zero reflectance (infinite absorption).
      const target = (rgb[c] > 0 ? rgb[c] : 0.5) / 255;
      let lo = 0, hi = 1;
      while (filmOverGround(hi, ss, paper[c] / 255) > target) hi *= 2;
      for (let n = 0; n < 40; n++) {
        const mid = (lo + hi) / 2;
        if (filmOverGround(mid, ss, paper[c] / 255) > target) lo = mid; else hi = mid;
      }
      need[c] = (lo + hi) / 2 - uK[c];
    }
    const next = absorptionMix(need, K, allowed);
    const e = error(next);
    if (e < bestError) { bestError = e; best = next; }
    const change = Math.max(...next.map((v, j) => Math.abs(v - mix[j])));
    mix = next;
    if (e < 1e-12 || change < 1e-8) break;
  }
  return best;
}
