// The wash kit under a form's widest brush (the formbrush setting, per form or for the block-in).

/** The brushes of `kitMm` no wider than `ceilingMm`; the smallest alone when none is. */
export function kitUnder(kitMm, ceilingMm) {
  if (!(ceilingMm < Infinity)) return kitMm;
  const fit = kitMm.filter(v => v <= ceilingMm + 1e-9);
  return fit.length === kitMm.length ? kitMm : fit.length ? fit : [Math.min(...kitMm)];
}
