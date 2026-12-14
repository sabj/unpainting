// Optical calibration changes load, never the submitted drawing geometry.
export function drawingStrength(strokes, { kind, share, cap }) {
  if (!(share >= 0) || !Number.isFinite(share)) throw Error('drawing strength needs a finite nonnegative share');
  return strokes.map(s => ({ ...s, dark: kind === 'ink' && s.medium === 'graphite'
    ? Math.min(.4, s.dark) : Math.min(cap, (s.fitDark ?? s.dark) * share) }));
}
