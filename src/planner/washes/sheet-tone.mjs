// Intake only: the same exposed-sheet estimate supplies paper colour and the
// optional paper-toning stage. Keep no source pixels after this small decision.
import {intakeSheetColour,WHITE_SHEET,PAPER_RULE} from '../config/paper-colour.mjs';
import {labOf} from '../../palette/colour.mjs';

export const WHITE_PAPER_RGB = WHITE_SHEET;

export function detectSheetTone(rgb,w,h,opts={}) {
  const sheet=intakeSheetColour(rgb,w,h,opts);
  const white=labOf(WHITE_SHEET,0,[255,255,255]),candidate=labOf(sheet.rgb,0,[255,255,255]);
  // Reuse the paper reader's perceptual tolerance rather than requiring a
  // particular brown hue, a 20-byte blue drop and a quarter-sheet of cream.
  const difference=Math.hypot(...candidate.map((v,c)=>v-white[c]));
  const toned=sheet.detected&&difference>PAPER_RULE.toleranceL;
  return {toned,paperRGB:toned?sheet.rgb:null,whiteRGB:[...WHITE_SHEET],
    share:sheet.candidate?.share??0,borderShare:sheet.candidate?.borderShare??0,
    candidate:sheet.candidate,reason:sheet.reason,difference};
}

// The paper and tone stages reuse one buffer. Optical readers cache its contents.
const revisions = new WeakMap();
export const sheetBaseRevision = base => revisions.get(base) ?? 0;

/** Fill `base` (N * 3 bytes) with `rgb` shaded by the cold-press `height` field. */
export function fillSheetBase(base, height, rgb, shade = 0.04) {
  const n = height.length;
  for (let i = 0; i < n; i++) {
    const t = 1 - shade + shade * height[i];
    for (let c = 0; c < 3; c++) base[i * 3 + c] = Math.min(255, rgb[c] * t);
  }
  revisions.set(base, sheetBaseRevision(base) + 1);
  return base;
}
