// Shared hue distance for the live touch and wash readers.
/**
 * Hue-safe Lab distance between two candidate watercolour mixes.
 * Returns `Infinity` when both mixes are clearly chromatic (C* >= 7) and differ in hue by more than `maxHueDeg`
 * (preventing e.g. a rose lip or warm roof accent from ever merging into a sage-green wall or cool shadow).
 */
export function hueSafeMixDist(labA, labB, maxHueDeg = 38) {
  const dL = labA[0] - labB[0], da = labA[1] - labB[1], db = labA[2] - labB[2];
  const dE = Math.hypot(dL, da, db);
  const cA = Math.hypot(labA[1], labA[2]), cB = Math.hypot(labB[1], labB[2]);
  const cMin = Math.min(cA, cB), cMax = Math.max(cA, cB);
  if (cMin >= 7) {
    const hA = Math.atan2(labA[2], labA[1]) * 180 / Math.PI;
    const hB = Math.atan2(labB[2], labB[1]) * 180 / Math.PI;
    let dH = Math.abs(hA - hB) % 360;
    if (dH > 180) dH = 360 - dH;
    if (dH > maxHueDeg) return Infinity;
    return dE + 0.45 * dH;
  }
  if (cMax >= 16 && cMin < 5) return dE + 24;
  return dE;
}
