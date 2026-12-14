// Width of the part of a round tuft pressure lays on the paper. This is the
// section brush's profile, shared by planning and swatch footprint accounting.
import { tuftShape, contactShare, roundProfile } from './tuft-section.mjs';

const shape = tuftShape(false);

/** Half-width in the same units as the belly radius; zero pressure has no contact. */
export function roundHalfWidth(radius, pressure = 1) {
  if (!(pressure > 0)) return 0;
  const start = Math.max(shape.belly, 1 - contactShare(shape, pressure));
  return radius * roundProfile(start, shape.belly) * (1 + 0.15 * Math.max(0, pressure - 1));
}

/** Pressure to lay a requested half-width with a given belly radius. */
export function roundPressure(halfWidth, radius) {
  if (!(halfWidth > 0) || !(radius > 0)) return 0;
  const share = Math.min(1, halfWidth / radius);
  return Math.min(1, (share * (1 - shape.belly) / shape.cMax) ** (1 / 0.85));
}
