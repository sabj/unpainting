// What the sheet gained since a moment, and its picture: the ink and wash layers (finish.mjs ink.jpg, wash.jpg), a drawing
// stage's own layer (drawing.mjs layer-<stage>.jpg), the ink proof (ink-native.png) and the plan (plan.jpg). On a GPU sheet
// the thicknesses stay on the GPU as kept thicknesses (GpuLink.thicknessKeep), the layer is composed there over the paper
// (optical-gpu.mjs GpuLayerPicture) and only the 8-bit picture comes down. A CPU sheet keeps planes and renders them here.
import { thickness, thicknessTotals } from '../../physics/sheet.mjs';
import { renderLayers } from '../../physics/km.mjs';
import { renderInkProof, isGraphitePigment } from '../../planner/drawing/ink-res.mjs';

const allChannels = sheet => Array.from({ length: sheet.K }, (_, k) => k);
const isKept = v => v != null && typeof v === 'object' && typeof v.kept === 'string';
const subLayer = (a, b) => {
  const len = a.length, out = new Float32Array(len);
  if (!b) { for (let i = 0; i < len; i++) { const v = a[i]; out[i] = v > 0 ? v : 0; } return out; }
  for (let i = 0; i < len; i++) { const v = a[i] - b[i]; out[i] = v > 0 ? v : 0; }
  return out;
};

/** The thickness now (every layer and the wet paint, every channel) as `key`: { kept: key } on the GPU, planes on the CPU. */
export function keepThickness(sheet, key) {
  const link = sheet._gpu;
  if (link) { link.thicknessKeep(sheet, key, allChannels(sheet)); return { kept: key }; }
  return thickness(sheet).map(a => Float32Array.from(a));
}

/** What the sheet gained since `before` (keepThickness), max(0, now - before), as `key`; `before` is let go. */
export function keepGain(sheet, before, key) {
  const link = sheet._gpu;
  if (link) { link.keptGain(sheet, key, asKept(sheet, before, `${key}-before`).kept, true); return { kept: key }; }
  const b = planesOf(sheet, before);
  return thickness(sheet).map((a, j) => subLayer(a, b[j]));
}

/** Let a kept thickness go (nothing for planes or null). */
export function dropKept(sheet, value) { if (isKept(value)) sheet._gpu?.keptDrop(value.kept); }

/**
 * The 8-bit RGB (3 bytes a cell, `base` under it) of one layer: max(0, `from` - `minus`) per pigment in `mask` (every one
 * when null; 0 for the bare paper), where `from` and `minus` are kept thicknesses or planes and `from` null is the sheet now.
 */
export function gainPicture(sheet, { from = null, minus = null, mask = null, base, pigments }) {
  const link = sheet._gpu;
  if (link) {
    return link.layerPicture(sheet, { from: from == null ? null : asKept(sheet, from, 'picture-from').kept, minus: minus == null ? null : asKept(sheet, minus, 'picture-minus').kept, mask, base });
  }
  const A = from == null ? thickness(sheet) : planesOf(sheet, from), B = minus == null ? null : planesOf(sheet, minus);
  const layer = A.map((a, j) => (mask == null || (mask >>> j) & 1 ? subLayer(a, B?.[j]) : new Float32Array(a.length)));
  return renderLayers([layer], pigments, base, sheet.n, 1);
}

/** The ink proof (ink-res.mjs renderInkProof) of channel `inkAt` over white, from the sheet now. */
export function inkProof(sheet, { pigments, inkAt }) {
  const { w: width, h: height, n } = sheet;
  if (!sheet._gpu) return renderInkProof({ thickness: thickness(sheet), pigments, inkAt, width, height });
  if (!Number.isInteger(inkAt) || !pigments[inkAt]) throw new Error('Ink proof requires a valid native ink channel');
  const white = Buffer.alloc(n * 3, 255);
  if (isGraphitePigment(pigments[inkAt])) return { width, height, pixels: white };
  // the other channels are zero: a zero share adds nothing to the mixed K and S, so this is the ink alone over white
  return { width, height, pixels: Buffer.from(gainPicture(sheet, { mask: 1 << inkAt, base: white, pigments }).buffer) };
}

/** One layer of host planes (`layer`, one per pigment, `n` cells) over `base`: on the sheet's GPU when it has one. */
export function planesPicture(sheet, layer, pigments, base, n) {
  const link = sheet._gpu;
  if (!link) return renderLayers([layer], pigments, base, n, 1);
  const planes = new Float32Array(layer.length * n); layer.forEach((a, k) => planes.set(a, k * n));
  return link.layerPicture(sheet, { planes, n, pigments, base });
}

/** Each channel's thickness now summed over the sheet (K numbers): on the GPU there, only the sums come down. */
export function pigmentTotals(sheet) {
  return sheet._gpu ? sheet._gpu.thicknessSums(sheet) : thicknessTotals(sheet);
}

/** For a saved painting: planes (a kept thickness brought down once) or null. */
export function exportKept(sheet, value) {
  if (!isKept(value)) return value ?? null;
  return sheet._gpu.keptRead(value.kept);
}

/** A saved value back on this sheet: kept on the GPU as `key` (planes go up once), or planes on the CPU. */
export function importKept(sheet, value, key) {
  if (value == null) return null;
  return sheet._gpu ? asKept(sheet, value, key) : planesOf(sheet, value);
}

function asKept(sheet, value, key) {
  if (isKept(value)) return value;
  sheet._gpu.keptWrite(key, value); return { kept: key };
}
function planesOf(sheet, value) {
  if (isKept(value)) throw new Error(`kept thickness ${value.kept} is on a GPU this sheet does not have`);
  return value;
}
