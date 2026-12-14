// Native-resolution source tiling, free reference zooms (`see`), and side-by-side region crops.
// Every crop is extracted directly from the registered full-resolution image BEFORE any display resize,
// is NEVER upscaled above source pixels, carries exact sheet-mm grid ticks, and returns image bytes only
// (never numeric image statistics, colour readings, or measurements of the source).
import sharp from 'sharp';

/** Maximum long side (px) for any native tile, free `see` crop, or side-by-side region look. */
export const TILE_MAX_PX = 1568;
/** Maximum native pixel span per tile body so each tile stays <= TILE_MAX_PX after grid margins. */
export const TILE_MAX_BODY_PX = 1400;
/** Pixel overlap between adjacent native source tiles so marks crossing a seam remain visible whole. */
export const TILE_OVERLAP_PX = 80;
/** Hard cap on native source tiles emitted at round 0 / session start. */
export const TILE_MAX_COUNT = 9;
/** Maximum free reference zooms (`see`) allowed per try (0 look units each). */
export const SEE_MOST = 12;

const DEFAULT_PAD = 44;
const DEFAULT_PAD_TOP = 54;

const escXml = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const round1 = v => +v.toFixed(1);

function validateSheetAndBox(sheet, box, meta) {
  const sheetW = sheet?.widthMm, sheetH = sheet?.heightMm || (meta ? sheetW * meta.height / meta.width : NaN);
  if (!(sheetW > 0 && sheetH > 0 && Number.isFinite(sheetW) && Number.isFinite(sheetH)) ||
    !Array.isArray(box) || box.length !== 4 || !box.every(Number.isFinite) ||
    !(box[2] > box[0] && box[3] > box[1]) || box[0] < 0 || box[1] < 0 || box[2] > sheetW + 1e-6 || box[3] > sheetH + 1e-6) {
    throw new Error('region crop needs an ordered box inside the sheet in millimetres');
  }
  return { sheetW, sheetH };
}

/** Expand a requested sheet-mm box by a small context margin (clamped to sheet bounds). */
export function expandCropBox(sheet, box, marginMm = null) {
  const { sheetW, sheetH } = validateSheetAndBox(sheet, box);
  const [bx0, by0, bx1, by1] = box;
  const spanX = Math.max(1, bx1 - bx0), spanY = Math.max(1, by1 - by0);
  const m = marginMm ?? Math.min(6, Math.max(2, +(0.08 * Math.max(spanX, spanY)).toFixed(1)));
  return [
    Math.max(0, bx0 - m),
    Math.max(0, by0 - m),
    Math.min(sheetW, bx1 + m),
    Math.min(sheetH, by1 + m),
  ];
}

function tileSpan(length, count, overlap) {
  if (count <= 1) return length;
  const ov = Math.min(overlap, Math.floor(length / (count + 1)));
  return Math.min(length, Math.ceil((length + (count - 1) * ov) / count));
}

function axisSegments(length, count, overlap) {
  if (count <= 1) return [[0, length]];
  const span = tileSpan(length, count, overlap);
  const segs = [];
  for (let i = 0; i < count; i++) {
    const start = i === count - 1 ? length - span : Math.round(i * (length - span) / (count - 1));
    segs.push([Math.max(0, start), Math.min(length, start + span)]);
  }
  return segs;
}

/**
 * Choose a (cols, rows) grid that covers `width` x `height` at native pixels with `overlap`,
 * using the fewest tiles needed and capping total tiles at `maxTiles` (default 9).
 */
export function chooseTileGrid(width, height, { maxBody = TILE_MAX_BODY_PX, overlap = TILE_OVERLAP_PX, maxTiles = TILE_MAX_COUNT } = {}) {
  if (!(width > 0 && height > 0)) throw new Error('source tiles need positive image dimensions');
  if (width <= maxBody && height <= maxBody) return { cols: 1, rows: 1, tileW: width, tileH: height };
  let minCols = 1;
  while (minCols < maxTiles && tileSpan(width, minCols, overlap) > maxBody) minCols++;
  let minRows = 1;
  while (minRows < maxTiles && tileSpan(height, minRows, overlap) > maxBody) minRows++;
  if (minCols * minRows <= maxTiles && tileSpan(width, minCols, overlap) <= maxBody && tileSpan(height, minRows, overlap) <= maxBody) {
    return { cols: minCols, rows: minRows, tileW: tileSpan(width, minCols, overlap), tileH: tileSpan(height, minRows, overlap) };
  }
  // Source exceeds maxTiles at maxBody: pick (cols, rows) with cols * rows <= maxTiles minimizing largest raw tile side.
  let best = null;
  for (let c = 1; c <= maxTiles; c++) {
    for (let r = 1; r * c <= maxTiles; r++) {
      const tw = tileSpan(width, c, overlap), th = tileSpan(height, r, overlap);
      const worst = Math.max(tw, th), count = c * r;
      if (!best || worst < best.worst || (worst === best.worst && count < best.count)) {
        best = { cols: c, rows: r, tileW: tw, tileH: th, worst, count };
      }
    }
  }
  return { cols: best.cols, rows: best.rows, tileW: best.tileW, tileH: best.tileH };
}

/**
 * Exact pixel and sheet-mm boxes for tiling a `width` x `height` source across `sheet`.
 * Row-major order (top-left to bottom-right), 1-indexed.
 */
export function sourceTileBoxes(width, height, sheet, opts = {}) {
  const sheetW = sheet?.widthMm, sheetH = sheet?.heightMm || sheetW * height / width;
  if (!(sheetW > 0 && sheetH > 0)) throw new Error('source tiles need positive sheet dimensions');
  const overlap = opts.overlap ?? TILE_OVERLAP_PX;
  const grid = chooseTileGrid(width, height, opts);
  const xs = axisSegments(width, grid.cols, overlap);
  const ys = axisSegments(height, grid.rows, overlap);
  const tiles = [];
  let index = 0;
  for (let row = 0; row < ys.length; row++) {
    for (let col = 0; col < xs.length; col++) {
      const [left, right] = xs[col], [top, bottom] = ys[row];
      tiles.push({
        index: ++index,
        col,
        row,
        cols: grid.cols,
        rows: grid.rows,
        pixelBox: [left, top, right, bottom],
        boxMm: [
          round1(left / width * sheetW),
          round1(top / height * sheetH),
          round1(right / width * sheetW),
          round1(bottom / height * sheetH),
        ],
        rawPx: [right - left, bottom - top],
      });
    }
  }
  return tiles;
}

async function extractMmRect(image, sheet, cropMm, pixelBox = null) {
  const meta = await sharp(image).metadata();
  const sheetW = sheet.widthMm, sheetH = sheet.heightMm || sheetW * meta.height / meta.width;
  let left, top, right, bottom;
  if (pixelBox) {
    left = Math.max(0, Math.min(meta.width - 1, Math.round(pixelBox[0])));
    top = Math.max(0, Math.min(meta.height - 1, Math.round(pixelBox[1])));
    right = Math.max(left + 1, Math.min(meta.width, Math.round(pixelBox[2])));
    bottom = Math.max(top + 1, Math.min(meta.height, Math.round(pixelBox[3])));
  } else {
    left = Math.max(0, Math.min(meta.width - 1, Math.floor(cropMm[0] / sheetW * meta.width + 1e-9)));
    top = Math.max(0, Math.min(meta.height - 1, Math.floor(cropMm[1] / sheetH * meta.height + 1e-9)));
    right = Math.max(left + 1, Math.min(meta.width, Math.ceil(cropMm[2] / sheetW * meta.width - 1e-9)));
    bottom = Math.max(top + 1, Math.min(meta.height, Math.ceil(cropMm[3] / sheetH * meta.height - 1e-9)));
  }
  const rawW = right - left, rawH = bottom - top;
  const actualBox = [
    left / meta.width * sheetW,
    top / meta.height * sheetH,
    right / meta.width * sheetW,
    bottom / meta.height * sheetH,
  ];
  const rawCrop = await sharp(image).extract({ left, top, width: rawW, height: rawH }).flatten({ background: '#ffffff' }).png().toBuffer();
  return { rawCrop, rawW, rawH, actualBox, pixelBox: [left, top, right, bottom], meta };
}

function pickLabelEvery(step, defaultEvery, pxPerMm, minLabelPx) {
  let every = defaultEvery;
  while (every * pxPerMm < minLabelPx && every < 1000) every += step;
  return every;
}

async function renderGriddedPanel({ rawCrop, rawW, rawH, W, H, actualBox, requestBox = null, pad = DEFAULT_PAD, padTop = DEFAULT_PAD_TOP, label = null, outline = false }) {
  const [rx0, ry0, rx1, ry1] = actualBox;
  const cropMmW = Math.max(0.5, rx1 - rx0), cropMmH = Math.max(0.5, ry1 - ry0);
  const sx = W / cropMmW, sy = H / cropMmH, maxSpan = Math.max(cropMmW, cropMmH);
  const step = maxSpan <= 55 ? 2 : maxSpan <= 135 ? 5 : 10;
  const majorEvery = step === 2 ? 10 : step === 5 ? 20 : 50;
  const baseLabelEvery = step === 2 ? 4 : step === 5 ? 10 : 20;
  const labelEveryX = pickLabelEvery(step, baseLabelEvery, sx, 28);
  const labelEveryY = pickLabelEvery(step, baseLabelEvery, sy, 18);
  const parts = [];
  if (label) {
    parts.push(`<text x="${(pad + W / 2).toFixed(1)}" y="18" text-anchor="middle" fill="#222222" font-size="13" font-weight="600">${escXml(label)}</text>`);
  }
  const topTickY = padTop - 10;
  for (let mm = Math.ceil(rx0 / step) * step; mm <= rx1 + 1e-6; mm += step) {
    const x = (pad + (mm - rx0) * sx).toFixed(1), major = mm % majorEvery === 0;
    parts.push(`<line x1="${x}" y1="${padTop}" x2="${x}" y2="${padTop + H}" stroke="#ff0000" stroke-opacity="${major ? 0.55 : 0.22}" stroke-width="${major ? 1.8 : 1}"/>`);
    if (mm % labelEveryX === 0) {
      parts.push(`<text x="${x}" y="${topTickY}" text-anchor="middle" fill="#c80000">${mm}</text><text x="${x}" y="${padTop + H + 26}" text-anchor="middle" fill="#c80000">${mm}</text>`);
    }
  }
  for (let mm = Math.ceil(ry0 / step) * step; mm <= ry1 + 1e-6; mm += step) {
    const y = (padTop + (mm - ry0) * sy).toFixed(1), major = mm % majorEvery === 0;
    parts.push(`<line x1="${pad}" y1="${y}" x2="${pad + W}" y2="${y}" stroke="#0000ff" stroke-opacity="${major ? 0.55 : 0.22}" stroke-width="${major ? 1.8 : 1}"/>`);
    if (mm % labelEveryY === 0) parts.push(`<text x="4" y="${Number(y) + 5}" fill="#0000c8">${mm}</text>`);
  }
  if (outline && requestBox) {
    const qx = (pad + (requestBox[0] - rx0) * sx).toFixed(1), qy = (padTop + (requestBox[1] - ry0) * sy).toFixed(1);
    const qw = ((requestBox[2] - requestBox[0]) * sx).toFixed(1), qh = ((requestBox[3] - requestBox[1]) * sy).toFixed(1);
    parts.push(`<rect x="${qx}" y="${qy}" width="${qw}" height="${qh}" fill="none" stroke="#0f6b6e" stroke-width="2" stroke-dasharray="6,4" stroke-opacity="0.75"/>`);
  }
  const body = rawW === W && rawH === H
    ? rawCrop
    : await sharp(rawCrop).resize(W, H, { fit: 'fill', kernel: sharp.kernel.lanczos3 }).png().toBuffer();
  const outW = W + 2 * pad, outH = H + padTop + pad;
  const grid = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${outW}" height="${outH}" font-family="Helvetica, Arial, sans-serif" font-size="13">${parts.join('')}</svg>`);
  const buffer = await sharp({ create: { width: outW, height: outH, channels: 3, background: '#ffffff' } })
    .composite([{ input: body, left: pad, top: padTop }, { input: grid, left: 0, top: 0 }])
    .png().toBuffer();
  return { buffer, stepMm: step, px: [outW, outH], bodyPx: [W, H], pxPerMm: +Math.min(sx, sy).toFixed(1), pxPerMmX: +sx.toFixed(2), pxPerMmY: +sy.toFixed(2) };
}

/**
 * Cut a crop directly from the full-resolution image with exact sheet-mm grid ticks, NEVER upscaling.
 * Image-only: returns geometry and PNG buffers, never pixel statistics or source measurements.
 */
export async function nativeGridCrop(image, sheet, box, { maxSide = TILE_MAX_PX, pad = DEFAULT_PAD, padTop = DEFAULT_PAD_TOP, marginMm = 0, outline = false, pixelBox = null, label = null } = {}) {
  const meta = await sharp(image).metadata();
  const { sheetW, sheetH } = pixelBox
    ? { sheetW: sheet?.widthMm, sheetH: sheet?.heightMm || sheet?.widthMm * meta.height / meta.width }
    : validateSheetAndBox(sheet, box, meta);
  if (!(sheetW > 0 && sheetH > 0)) throw new Error('region crop needs positive sheet dimensions');
  const cropMm = pixelBox ? null : expandCropBox({ widthMm: sheetW, heightMm: sheetH }, box, marginMm);
  const extracted = await extractMmRect(image, { widthMm: sheetW, heightMm: sheetH }, cropMm, pixelBox);
  const maxBodyW = Math.max(1, maxSide - 2 * pad);
  const maxBodyH = Math.max(1, maxSide - padTop - pad);
  // Never upscale source pixels above 1:1 native resolution.
  const scale = Math.min(1, maxBodyW / extracted.rawW, maxBodyH / extracted.rawH);
  const W = scale === 1 ? extracted.rawW : Math.max(1, Math.round(extracted.rawW * scale));
  const H = scale === 1 ? extracted.rawH : Math.max(1, Math.round(extracted.rawH * scale));
  const panel = await renderGriddedPanel({
    rawCrop: extracted.rawCrop, rawW: extracted.rawW, rawH: extracted.rawH, W, H,
    actualBox: extracted.actualBox, requestBox: box, pad, padTop, label, outline,
  });
  return {
    buffer: panel.buffer,
    rawCrop: extracted.rawCrop,
    cropBox: extracted.actualBox.map(round1),
    stepMm: panel.stepMm,
    px: panel.px,
    bodyPx: panel.bodyPx,
    rawPx: [extracted.rawW, extracted.rawH],
    scale,
    pxPerMm: panel.pxPerMm,
    pxPerMmX: panel.pxPerMmX,
    pxPerMmY: panel.pxPerMmY,
  };
}

/**
 * Generate native-resolution source tiles covering the full sheet with small overlap (capped at 9 tiles).
 * Returns [] when the whole source already fits natively in a single tile (<= maxBody on both sides).
 */
export async function sourceTiles(image, sheet, { maxSide = TILE_MAX_PX, maxBody = TILE_MAX_BODY_PX, overlap = TILE_OVERLAP_PX, maxTiles = TILE_MAX_COUNT, pad = DEFAULT_PAD, padTop = DEFAULT_PAD_TOP } = {}) {
  const meta = await sharp(image).metadata();
  const boxes = sourceTileBoxes(meta.width, meta.height, sheet, { maxBody, overlap, maxTiles });
  if (boxes.length <= 1) return [];
  const out = [];
  for (const t of boxes) {
    const label = `TILE ${t.index}/${boxes.length}: x ${t.boxMm[0]}–${t.boxMm[2]}, y ${t.boxMm[1]}–${t.boxMm[3]} mm`;
    const crop = await nativeGridCrop(image, sheet, t.boxMm, { maxSide, pad, padTop, pixelBox: t.pixelBox, label, outline: false });
    out.push({
      ...t,
      file: `source-tile-${t.index}.png`,
      buffer: crop.buffer,
      cropBox: crop.cropBox,
      stepMm: crop.stepMm,
      px: crop.px,
      bodyPx: crop.bodyPx,
      scale: crop.scale,
      pxPerMm: crop.pxPerMm,
    });
  }
  return out;
}

/**
 * Side-by-side region look crop: [native source crop | dried sheet crop] cut at the exact same sheet-mm
 * bounds BEFORE any display resize, never upscaling the source. Returns `sheetRawCrop` (dried sheet ONLY)
 * so callers measuring the author's dried sheet never touch source pixels.
 */
export async function sideBySideRegionCrop({ source, painting, sheet, box, maxWidth = TILE_MAX_PX, maxHeight = TILE_MAX_PX, gap = 16, pad = DEFAULT_PAD, padTop = DEFAULT_PAD_TOP, marginMm = null }) {
  const cropMm = expandCropBox(sheet, box, marginMm);
  const [src, sht] = await Promise.all([
    extractMmRect(source, sheet, cropMm),
    extractMmRect(painting, sheet, cropMm),
  ]);
  const maxPanelBodyW = Math.max(1, Math.floor((maxWidth - gap) / 2) - 2 * pad);
  const maxPanelBodyH = Math.max(1, maxHeight - padTop - pad);
  // Size both panels from the native source crop without ever upscaling source pixels.
  const scale = Math.min(1, maxPanelBodyW / src.rawW, maxPanelBodyH / src.rawH);
  const W = scale === 1 ? src.rawW : Math.max(1, Math.round(src.rawW * scale));
  const H = scale === 1 ? src.rawH : Math.max(1, Math.round(src.rawH * scale));
  const [leftPanel, rightPanel] = await Promise.all([
    renderGriddedPanel({ rawCrop: src.rawCrop, rawW: src.rawW, rawH: src.rawH, W, H, actualBox: src.actualBox, requestBox: box, pad, padTop, label: 'SOURCE (NATIVE)', outline: true }),
    renderGriddedPanel({ rawCrop: sht.rawCrop, rawW: sht.rawW, rawH: sht.rawH, W, H, actualBox: sht.actualBox, requestBox: box, pad, padTop, label: 'YOUR SHEET', outline: true }),
  ]);
  const totalW = leftPanel.px[0] + gap + rightPanel.px[0], totalH = leftPanel.px[1];
  const buffer = await sharp({ create: { width: totalW, height: totalH, channels: 3, background: '#ffffff' } })
    .composite([{ input: leftPanel.buffer, left: 0, top: 0 }, { input: rightPanel.buffer, left: leftPanel.px[0] + gap, top: 0 }])
    .png().toBuffer();
  return {
    buffer,
    sheetRawCrop: sht.rawCrop,
    cropBox: sht.actualBox.map(round1),
    sourceCropBox: src.actualBox.map(round1),
    sharedCropMm: cropMm.map(round1),
    stepMm: rightPanel.stepMm,
    px: [totalW, totalH],
    panelPx: leftPanel.px,
    sourceRawPx: [src.rawW, src.rawH],
    sourceScale: scale,
    pxPerMm: rightPanel.pxPerMm,
  };
}

/** Parse `./unpaint see x0,y0,x1,y1 | FORM NAME` (accepting an optional leading `--region`). */
export function parseSeeAsk(words) {
  const w = [...words];
  if (w[0] === '--region') w.shift();
  if (w[0]?.startsWith('-')) throw new Error(`see: "${w[0]}" is not understood; write ./unpaint see x0,y0,x1,y1 or ./unpaint see FORM NAME`);
  const v = w.join(' ').trim();
  if (!v) throw new Error('see: give a box in millimetres, x0,y0,x1,y1, or the name of a form');
  const box = v.split(',').map(Number);
  return box.length === 4 && box.every(Number.isFinite) ? box : v;
}
