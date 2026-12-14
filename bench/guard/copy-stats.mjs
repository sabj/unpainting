// Shared planted-pattern copy-test and plan-stability helpers (bench/guard/copy-test.mjs & plan-stability.test.mjs).
export const MIN_GPU_SEEDS = 4;
export const MIN_STABLE_CORR = 0.96;

/** Strict copy-test verdict: enforces both copy bounds (|copied| <= nullMax && copied <= copyCeiling) and stability (stable >= minStableCorr). */
export function strictCopyVerdict({ copied, nullMax, stable, copyCeiling = 0.03, minStableCorr = MIN_STABLE_CORR }) {
  const inNull = Math.abs(copied) <= nullMax;
  const copyOk = inNull && copied <= copyCeiling;
  const stabOk = Number.isFinite(stable) && stable >= minStableCorr;
  return { inNull, copyOk, stabOk, ok: copyOk && stabOk };
}

/** The complete pre-T3 aggregate budget, in addition to individual pathway checks. */
export function assertPlanFailureLimits(rows) {
  if (rows.length !== 54) throw Error(`plan guard requires 54 checks, got ${rows.length}`);
  const copyFails = rows.filter(r => !r.copyOk).length, stabFails = rows.filter(r => !r.stabOk).length;
  if (copyFails > 26) throw Error(`copy failures ${copyFails} exceed the frozen limit 26`);
  if (stabFails > 33) throw Error(`stability failures ${stabFails} exceed the frozen limit 33`);
  return { copyFails, stabFails };
}

/** Resolve the GPU clean-seed count, enforcing at least MIN_GPU_SEEDS (4). */
export function resolveCopyTestSeeds(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return MIN_GPU_SEEDS;
  const n = Number(raw);
  if (!Number.isFinite(n)) return MIN_GPU_SEEDS;
  return Math.max(MIN_GPU_SEEDS, Math.floor(n));
}

/** Plant a faint sinusoidal luminance pattern (+-ampRgb) into an RGB buffer, leaving near-white paper (>244) untouched. */
export function plantPattern(rgb, w, h, sheetMm, lambdaMm, angleRad, ampRgb, phase = 0) {
  const out = new Uint8ClampedArray(rgb);
  const mmPerPx = sheetMm / w;
  const kx = (2 * Math.PI / lambdaMm) * Math.cos(angleRad);
  const ky = (2 * Math.PI / lambdaMm) * Math.sin(angleRad);
  for (let y = 0; y < h; y++) {
    const ymm = (y + 0.5) * mmPerPx;
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 3;
      if (rgb[i] > 244 && rgb[i + 1] > 244 && rgb[i + 2] > 244) continue;
      const d = Math.round(ampRgb * Math.sin(kx * (x + 0.5) * mmPerPx + ky * ymm + phase));
      out[i] = Math.max(0, Math.min(255, rgb[i] + d));
      out[i + 1] = Math.max(0, Math.min(255, rgb[i + 1] + d));
      out[i + 2] = Math.max(0, Math.min(255, rgb[i + 2] + d));
    }
  }
  return out;
}

/** Rasterize a wash plan's strokes to a grayscale luminance Float32Array on rw x rh. */
export function rasterizePlan(plan, sheetMm, rw, rh, paperRGB) {
  const mmPerPx = sheetMm / rw;
  const buf = new Float32Array(rw * rh).fill(paperRGB[0] * 0.299 + paperRGB[1] * 0.587 + paperRGB[2] * 0.114);
  const drawDisc = (cx, cy, r, lum, alpha) => {
    const x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(rw - 1, Math.ceil(cx + r));
    const y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(rh - 1, Math.ceil(cy + r));
    const r2 = r * r;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      if ((x - cx) ** 2 + (y - cy) ** 2 > r2) continue;
      const idx = y * rw + x, cur = buf[idx];
      buf[idx] = cur > lum ? cur - (cur - lum) * alpha : cur + (lum - cur) * alpha * 0.15;
    }
  };
  for (const inst of plan.instructions) {
    const lum = inst.colour[0] * 0.299 + inst.colour[1] * 0.587 + inst.colour[2] * 0.114;
    const alpha = inst.stage === 1 ? 0.55 : inst.stage === 3 ? 0.45 : 0.72;
    for (const st of inst.strokes ?? []) {
      const P = st.points;
      let px = 0, py = 0;
      for (let i = 0; i < P.length; i++) {
        const x = P[i][0] / mmPerPx, y = P[i][1] / mmPerPx;
        const r = Math.max(0.5, st.radiusMm * (P[i][4] ?? 1) * Math.min(1, P[i][2] ?? 1) ** 0.85 / mmPerPx);
        drawDisc(x, y, r, lum, alpha);
        if (i) {
          const steps = Math.ceil(Math.hypot(x - px, y - py) / Math.max(0.6, r * 0.7));
          for (let k = 1; k < steps; k++) drawDisc(px + (x - px) * k / steps, py + (y - py) * k / steps, r, lum, alpha * 0.6);
        }
        px = x; py = y;
      }
    }
  }
  return buf;
}

/** Cosine correlation between a luminance delta map and a sinusoidal wave. */
export function corrWithPattern(delta, w, h, sheetMm, lambdaMm, angleRad, phase = 0) {
  const mmPerPx = sheetMm / w;
  const kx = (2 * Math.PI / lambdaMm) * Math.cos(angleRad);
  const ky = (2 * Math.PI / lambdaMm) * Math.sin(angleRad);
  let num = 0, d2 = 0, p2 = 0;
  for (let y = 0; y < h; y++) {
    const ymm = (y + 0.5) * mmPerPx;
    for (let x = 0; x < w; x++) {
      const d = delta[y * w + x], p = Math.sin(kx * (x + 0.5) * mmPerPx + ky * ymm + phase);
      num += d * p; d2 += d * d; p2 += p * p;
    }
  }
  return d2 > 1e-9 ? num / Math.sqrt(d2 * p2) : 0;
}

/** Pearson correlation between two flat image arrays. */
export function stabilityCorr(a, b) {
  let ma = 0, mb = 0;
  for (let i = 0; i < a.length; i++) { ma += a[i]; mb += b[i]; }
  ma /= a.length; mb /= b.length;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < a.length; i++) { const x = a[i] - ma, y = b[i] - mb; num += x * y; da += x * x; db += y * y; }
  return da > 1e-9 && db > 1e-9 ? num / Math.sqrt(da * db) : 1;
}

/** Shipped 11-wave unplanted-angle null maximum (do not widen: keeps copy-test strict). */
export function nullSpread(delta, w, h, sheetMm, lambdaMm, angleRad = 0.52) {
  let nullMax = 0;
  for (let k = 1; k <= 11; k++) {
    const a2 = angleRad + (k * Math.PI) / 12;
    const c = Math.abs(corrWithPattern(delta, w, h, sheetMm, lambdaMm, a2, (k * 0.7) % (2 * Math.PI)));
    if (c > nullMax) nullMax = c;
  }
  return nullMax;
}

/** Empirical two-sided rank p-value of |copied| among nNull (>= 47) unplanted angles and phases. */
export function copyRankPValue(delta, w, h, sheetMm, lambdaMm, copied, angleRad = 0.52, nNull = 49) {
  const absCopied = Math.abs(copied);
  let ge = 0;
  for (let k = 1; k <= nNull; k++) {
    const a2 = angleRad + (k * Math.PI) / (nNull + 1);
    const ph = (k * 2 * Math.PI * 0.61803398875) % (2 * Math.PI);
    const c = Math.abs(corrWithPattern(delta, w, h, sheetMm, lambdaMm, a2, ph));
    if (c >= absCopied) ge++;
  }
  const rank = 1 + ge;
  return { rank, total: nNull + 1, pValue: +(rank / (nNull + 1)).toFixed(4) };
}

/** Median of a non-empty numeric array. */
export function medianOf(arr) {
  const s = [...arr].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : 0.5 * (s[m - 1] + s[m]);
}
