// Physical brush identity shared by the sheet and its scrap. An author's name is only a label.
import DEFAULT_KIT from '../config/brushes.json' with { type: 'json' };
import { kitBrushOf } from '../config/brushes.mjs';

export function scriptBrushOptions(kit, radius, cfg = DEFAULT_KIT) {
  if (!kit) return {};
  const tuft = kitBrushOf(cfg ?? DEFAULT_KIT, kit).tuft;
  const { bristleScale = 1, ...rest } = tuft ?? {};
  return { flat: kit.shape === 'flat', ...rest,
    ...(bristleScale !== 1 ? { bristles: Math.max(12, Math.ceil(radius * 2 * bristleScale)) } : {}) };
}

/** Physical reloads keep BASE's technique water; an explicit authored stroke load replaces it.
 * Library-relative water belongs to the nonphysical single-dip route, not a second dilution of a physical load. */
export const scriptWaterLoad = (water, hand, physical) => (hand?.waterLoad ?? water) * (physical ? 1 : hand?.water ?? 1);
