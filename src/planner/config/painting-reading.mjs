// Read the painting from prepared helpers (s1 study Lab planes, edge ramp widths,
// planned bare-paper reserve mask, drawing medium, monochrome check, substrate colour).
// Never reads target pixels or branches on semantic form names/archetypes.
import { labOf } from '../../palette/colour.mjs';
import { TECHNIQUES } from '../../physics/brush-kit.mjs';
import { valueRefOf } from '../washes/value-mix.mjs';

/** Default saturation ceiling of prepare/simplify/ramps.py when encoding omits it. */
const DEFAULT_RAMP_MAX_MM = 10.0;

function quantileSorted(arr, q) {
  if (!arr.length) return null;
  const idx = Math.max(0, Math.min(arr.length - 1, Math.floor(q * (arr.length - 1))));
  return arr[idx];
}

/**
 * Summarize measured properties of a painting's prepared inputs before planning washes.
 * All reported values and derived parameters come strictly from measured inputs, grid resolution,
 * substrate optics, and declared brush techniques.
 */
export function readPaintingStyle({
  L, A, B,
  paperMask, reserveMask = paperMask,
  reserveBasis = 's1 bare paper',
  rampMm = null,
  rampMaxMm = DEFAULT_RAMP_MAX_MM,
  pw, ph, mmX,
  drawn = false,
  drawingMedium = null,
  mono = null,
  paperRGB = [252, 251, 248],
  guide = null,
}) {
  const pn = pw * ph;
  let reserveCells = 0;
  for (const cell of reserveMask) reserveCells += Number(Boolean(cell));
  const reserveShare = reserveMask.length > 0 ? reserveCells / reserveMask.length : 0;
  const reserve = {
    name: 'planned-reserve-mask',
    share: reserveShare,
    cells: reserveCells,
    totalCells: reserveMask.length,
    basis: reserveBasis,
  };

  // Value and chroma distributions across painted (non-reserve) cells of s1
  const paintedL = [];
  const paintedC = [];
  for (let q = 0; q < pn; q++) {
    if (paperMask[q]) continue;
    paintedL.push(L[q]);
    paintedC.push(Math.hypot(A[q], B[q]));
  }
  paintedL.sort((a, b) => a - b);
  paintedC.sort((a, b) => a - b);
  const darkP02L = paintedL.length ? +quantileSorted(paintedL, 0.02).toFixed(1) : null;
  const darkP10L = paintedL.length ? +quantileSorted(paintedL, 0.10).toFixed(1) : null;
  const p25L = paintedL.length ? +quantileSorted(paintedL, 0.25).toFixed(1) : null;
  const medianL = paintedL.length ? +quantileSorted(paintedL, 0.50).toFixed(1) : null;
  const p75L = paintedL.length ? +quantileSorted(paintedL, 0.75).toFixed(1) : null;
  const lightP95L = paintedL.length ? +quantileSorted(paintedL, 0.95).toFixed(1) : null;
  const valueSpanL = paintedL.length ? +(lightP95L - darkP02L).toFixed(1) : 0;
  const iqrL = paintedL.length ? +(p75L - p25L).toFixed(1) : 0;
  const medianChroma = paintedC.length ? +quantileSorted(paintedC, 0.50).toFixed(1) : null;

  // Edge ramp distribution across non-saturated transition cells in ramps.png
  const edgeRamps = [];
  const rampCeil = rampMaxMm - 1e-3;
  if (rampMm) {
    for (let q = 0; q < pn; q++) {
      if (paperMask[q]) continue;
      const r = rampMm[q];
      if (r > 0 && r < rampCeil) edgeRamps.push(r);
    }
  }
  edgeRamps.sort((a, b) => a - b);
  const p25EdgeRampMm = edgeRamps.length ? +quantileSorted(edgeRamps, 0.25).toFixed(2) : null;
  const medianEdgeRampMm = edgeRamps.length ? +quantileSorted(edgeRamps, 0.50).toFixed(2) : null;
  const p75EdgeRampMm = edgeRamps.length ? +quantileSorted(edgeRamps, 0.75).toFixed(2) : null;

  // Declared drawing regime
  const lineMedium = drawn || drawingMedium === 'ink'
    ? 'ink'
    : drawingMedium === 'graphite' || drawingMedium === 'pencil'
      ? 'pencil'
      : drawingMedium === 'none'
        ? 'none'
        : guide
          ? 'pencil'
          : 'none';

  // Substrate & monochrome readings
  const paperL = +labOf(paperRGB, 0, [255, 255, 255])[0].toFixed(1);
  const tonedPaper = valueRefOf(paperRGB) !== paperRGB;
  const monochrome = Boolean(mono?.mono);

  // Parameters derived from planning grid resolution and declared technique physics
  const softRampMm = +(2 * mmX).toFixed(3);
  const knobs = {
    softRampMm,
    baseWater: TECHNIQUES['wet on dry'].water,
    firstWashWater: TECHNIQUES['first wash'].water,
    softWater: TECHNIQUES['wet on wet'].water,
  };

  const planEffects = [
    `planning grid cell ${+mmX.toFixed(3)} mm -> soft transition resolution ${softRampMm} mm (2 cells)`,
    `wash water loads from declared techniques (first wash ${knobs.firstWashWater}, wet-on-dry ${knobs.baseWater}, wet-on-wet ${knobs.softWater})`,
  ];
  if (lineMedium === 'ink') {
    planEffects.push('ink medium declared: contoured washes stay wet-on-dry with zero outline overshoot');
  }
  if (tonedPaper) {
    planEffects.push(`toned substrate (paper L* ${paperL}): study values read against D65 white over actual substrate`);
  }
  if (monochrome) {
    planEffects.push('monochrome palette declared: mixing restricted to declared monochrome paints');
  }

  const lineDesc = lineMedium === 'ink' ? 'ink & wash' : lineMedium === 'pencil' ? 'pencil & wash' : 'wash only';
  const rampDesc = medianEdgeRampMm != null ? `median ramp ${medianEdgeRampMm}mm` : 'no interior edge ramps';
  const reserveDesc = `${reserve.name} ${(reserve.share * 100).toFixed(1)}%`;
  const darkDesc = darkP02L != null ? `L* p02=${darkP02L} p50=${medianL} p95=${lightP95L}` : 'no painted cells';
  const oneLine = `${lineDesc} | ${rampDesc} | ${reserveDesc} | ${darkDesc}`;

  return {
    lineMedium,
    monochrome,
    tonedPaper,
    paperL,
    reserve,
    paintedCells: paintedL.length,
    darkP02L,
    darkP10L,
    medianL,
    lightP95L,
    valueSpanL,
    iqrL,
    medianChroma,
    edgeRampCells: edgeRamps.length,
    p25EdgeRampMm,
    medianEdgeRampMm,
    p75EdgeRampMm,
    oneLine,
    knobs,
    planEffects,
  };
}
