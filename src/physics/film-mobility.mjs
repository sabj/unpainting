// Lubrication conductance per unit pressure slope, before rho*g/(3*mu).
// levelFloor is the water held in the tooth, not part of the free film. Two
// half cells are hydraulic resistances in series: average 1/h^3, not h.
// Thus a face closes continuously as either free film disappears. Averaging
// the total depths gave a newly connected, almost-damp cell a finite flux.
export function filmMobility(wa, wb, floor) {
  const a = Math.max(0, wa - floor), b = Math.max(0, wb - floor);
  const lo = Math.min(a, b), hi = Math.max(a, b);
  if (!(lo > 0)) return 0;
  const r = lo / hi;
  // This form avoids multiplying two tiny cubes (underflow in float32).
  return 2 * lo * lo * lo / (1 + r * r * r);
}

// Fibre steering on the implicit lubrication conductance: in a thin film (at or below
// glossyFloor) the paper fibres channel water identically to base 0.5.2; above glossyFloor
// steering relaxes smoothly toward isotropic levelling, avoiding vertical fibre-curtain streaks
// on flooded tilted skies. Symmetric in (wa, wb).
export function levelPermeability(ff, perm, wa, wb, floor, glossyFloor = .185) {
  if (!(ff > 0)) return 1;
  if (Math.min(wa, wb) <= Math.fround(glossyFloor)) return 1 - ff + ff * (0.25 + 1.75 * perm);
  const hFree = Math.max(0, Math.min(wa, wb) - glossyFloor);
  const scale = hFree * 20;
  const ffEff = ff / (1 + scale * scale);
  return 1 - ffEff + ffEff * (0.25 + 1.75 * perm);
}

export function filmMobilityWgsl() {
  return `fn filmMobility(wa: f32, wb: f32, floor: f32) -> f32 {
  let a = max(0.0, wa - floor); let b = max(0.0, wb - floor);
  let lo = min(a, b); let hi = max(a, b);
  if (!(lo > 0.0)) { return 0.0; }
  let r = lo / hi;
  return 2.0 * lo * lo * lo / (1.0 + r * r * r);
}
fn levelPermeability(ff: f32, perm: f32, wa: f32, wb: f32, floor: f32, glossyFloor: f32) -> f32 {
  if (!(ff > 0.0)) { return 1.0; }
  if (min(wa, wb) <= glossyFloor) { return 1.0 - ff + ff * (0.25 + 1.75 * perm); }
  let hFree = max(0.0, min(wa, wb) - glossyFloor);
  let scale = hFree * 20.0;
  let ffEff = ff / (1.0 + scale * scale);
  return 1.0 - ffEff + ffEff * (0.25 + 1.75 * perm);
}`;
}
