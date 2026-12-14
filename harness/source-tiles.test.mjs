import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {
  TILE_MAX_PX, TILE_MAX_BODY_PX, TILE_OVERLAP_PX, TILE_MAX_COUNT, SEE_MOST,
  chooseTileGrid, sourceTileBoxes, expandCropBox, nativeGridCrop, sourceTiles, sideBySideRegionCrop, parseSeeAsk,
} from './source-tiles.mjs';

test('tile grid chooses minimal native tiles with overlap and enforces the 9-tile cap', () => {
  assert.equal(TILE_MAX_PX, 1568);
  assert.equal(TILE_MAX_BODY_PX, 1400);
  assert.equal(TILE_OVERLAP_PX, 80);
  assert.equal(TILE_MAX_COUNT, 9);
  assert.equal(SEE_MOST, 12);

  // Small source fits in 1 tile natively.
  assert.deepEqual(chooseTileGrid(896, 1200), { cols: 1, rows: 1, tileW: 896, tileH: 1200 });
  // Portrait and landscape benchmark sizes cover natively within 9 tiles.
  for (const [w, h, expCols, expRows] of [
    [1086, 1448, 1, 2],
    [1488, 1057, 2, 1],
    [1664, 2104, 2, 2],
    [3451, 2363, 3, 2],
    [2902, 4036, 3, 3],
  ]) {
    const g = chooseTileGrid(w, h);
    assert.deepEqual([g.cols, g.rows], [expCols, expRows], `${w}x${h}`);
    assert.ok(g.cols * g.rows <= TILE_MAX_COUNT);
    assert.ok(g.tileW <= TILE_MAX_BODY_PX && g.tileH <= TILE_MAX_BODY_PX, `${w}x${h} stays <= ${TILE_MAX_BODY_PX}`);
  }
  // Oversized scan exceeding 9 native tiles is capped at <= 9 tiles while still covering the full image.
  const huge = chooseTileGrid(6000, 4000);
  assert.ok(huge.cols * huge.rows <= TILE_MAX_COUNT, 'capped at 9 tiles');
  const boxes = sourceTileBoxes(6000, 4000, { widthMm: 300, heightMm: 200 });
  assert.equal(boxes.length, huge.cols * huge.rows);
  assert.equal(boxes[0].pixelBox[0], 0);
  assert.equal(boxes[0].pixelBox[1], 0);
  assert.equal(boxes.at(-1).pixelBox[2], 6000);
  assert.equal(boxes.at(-1).pixelBox[3], 4000);
});

test('sourceTiles emits native-resolution overlapping tiles <= 1568 px, never upscaled, with exact sheet px/mm', async () => {
  const sheet = { widthMm: 290, heightMm: 367 };
  const small = await sharp({ create: { width: 120, height: 160, channels: 3, background: '#c8b8a8' } }).png().toBuffer();
  assert.deepEqual(await sourceTiles(small, sheet), [], 'source fitting inside one native tile emits no extra tiles');

  const big = await sharp({ create: { width: 1664, height: 2104, channels: 3, background: '#d0c0b0' } }).png().toBuffer();
  const tiles = await sourceTiles(big, sheet);
  assert.equal(tiles.length, 4);
  assert.deepEqual(tiles.map(t => t.file), ['source-tile-1.png', 'source-tile-2.png', 'source-tile-3.png', 'source-tile-4.png']);
  for (const t of tiles) {
    const meta = await sharp(t.buffer).metadata();
    assert.deepEqual([meta.width, meta.height], t.px);
    assert.ok(meta.width <= TILE_MAX_PX && meta.height <= TILE_MAX_PX, `tile ${t.index} fits <= 1568 px`);
    assert.equal(t.scale, 1, `tile ${t.index} is native 1:1 without upscaling or downsampling`);
    assert.deepEqual(t.bodyPx, t.rawPx);
    assert.ok(Math.abs(t.pxPerMm - 1664 / 290) <= 0.2, `native px/mm (${t.pxPerMm}) matches source resolution`);
  }
  // Horizontal and vertical overlap between neighbours.
  assert.ok(tiles[0].pixelBox[2] - tiles[1].pixelBox[0] >= TILE_OVERLAP_PX - 1, 'horizontal overlap present');
  assert.ok(tiles[0].pixelBox[3] - tiles[2].pixelBox[1] >= TILE_OVERLAP_PX - 1, 'vertical overlap present');
  assert.equal(tiles[0].pixelBox[0], 0);
  assert.equal(tiles[3].pixelBox[2], 1664);
  assert.equal(tiles[3].pixelBox[3], 2104);
});

test('nativeGridCrop cuts directly at native pixels, never upscales, and caps oversized crops at 1568 px', async () => {
  const pixels = Buffer.alloc(300 * 200 * 3, 240);
  for (let y = 60; y < 100; y++) for (let x = 120; x < 180; x++) pixels.set([80, 40, 20], (y * 300 + x) * 3);
  const image = await sharp(pixels, { raw: { width: 300, height: 200, channels: 3 } }).png().toBuffer();
  const crop = await nativeGridCrop(image, { widthMm: 100, heightMm: 50 }, [40, 15, 60, 25], { marginMm: 0, label: 'SOURCE' });
  assert.deepEqual(expandCropBox({ widthMm: 100, heightMm: 50 }, [0, 0, 5, 5]), [0, 0, 7, 7]);
  assert.deepEqual(crop.cropBox, [40, 15, 60, 25]);
  assert.deepEqual(crop.rawPx, [60, 40]);
  assert.deepEqual(crop.bodyPx, [60, 40], 'never upscales small native crops');
  assert.equal(crop.scale, 1);
  const raw = await sharp(crop.rawCrop).raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([raw.info.width, raw.info.height], [60, 40]);
  assert.deepEqual([...raw.data.slice(0, 3)], [80, 40, 20]);
  // No numeric source measurements or colour stats in the result.
  for (const forbidden of ['mean', 'luminance', 'lightness', 'darkest', 'rgb', 'density', 'spectrum']) {
    assert.equal(forbidden in crop, false, `no ${forbidden} measurement on nativeGridCrop`);
  }

  // Oversized crop downscales cleanly to <= 1568 px without ever upscaling.
  const huge = await sharp({ create: { width: 2400, height: 2400, channels: 3, background: '#909090' } }).png().toBuffer();
  const capped = await nativeGridCrop(huge, { widthMm: 200, heightMm: 200 }, [0, 0, 200, 200], { marginMm: 0 });
  assert.ok(capped.scale < 1);
  assert.ok(capped.px[0] <= TILE_MAX_PX && capped.px[1] <= TILE_MAX_PX);
});

test('sideBySideRegionCrop cuts source and dried sheet at matching sheet-mm bounds without upscaling source', async () => {
  const sheet = { widthMm: 100, heightMm: 75 };
  // Source: red patch in [40, 30, 80, 60] mm on white background; Painting: blue patch in same box.
  const make = async rgb => {
    const buf = Buffer.alloc(400 * 300 * 3, 245);
    for (let y = 120; y < 240; y++) for (let x = 160; x < 320; x++) buf.set(rgb, (y * 400 + x) * 3);
    return sharp(buf, { raw: { width: 400, height: 300, channels: 3 } }).png().toBuffer();
  };
  const source = await make([200, 30, 30]);
  const painting = await make([30, 40, 210]);
  const got = await sideBySideRegionCrop({ source, painting, sheet, box: [40, 30, 80, 60], marginMm: 0 });
  assert.deepEqual(got.sourceCropBox, [40, 30, 80, 60]);
  assert.deepEqual(got.cropBox, [40, 30, 80, 60]);
  assert.equal(got.sourceScale, 1, 'native source panel is not upscaled');
  assert.deepEqual(got.sourceRawPx, [160, 120]);
  assert.ok(got.px[0] <= TILE_MAX_PX && got.px[1] <= TILE_MAX_PX);

  // sheetRawCrop must contain ONLY the dried painting (blue), never source (red).
  const rawSheet = await sharp(got.sheetRawCrop).raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([rawSheet.info.width, rawSheet.info.height], [160, 120]);
  assert.ok(rawSheet.data[2] > 180 && rawSheet.data[0] < 60, 'sheetRawCrop holds only dried sheet pixels');

  // Composite places source (red) in left panel body and sheet (blue) in right panel body.
  const comp = await sharp(got.buffer).raw().toBuffer({ resolveWithObject: true });
  const sample = (x, y) => {
    const i = (y * comp.info.width + x) * comp.info.channels;
    return [comp.data[i], comp.data[i + 1], comp.data[i + 2]];
  };
  const leftPx = sample(44 + 83, 54 + 63);
  const rightPx = sample(got.panelPx[0] + 16 + 44 + 83, 54 + 63);
  assert.ok(leftPx[0] > 170 && leftPx[2] < 80, `left panel is native source (${leftPx})`);
  assert.ok(rightPx[2] > 170 && rightPx[0] < 80, `right panel is dried sheet (${rightPx})`);
});

test('parseSeeAsk parses sheet-mm boxes, named forms and optional --region flag', () => {
  assert.deepEqual(parseSeeAsk(['10,20,60,70']), [10, 20, 60, 70]);
  assert.deepEqual(parseSeeAsk(['--region', '10,20,60,70']), [10, 20, 60, 70]);
  assert.equal(parseSeeAsk(['cat', 'face']), 'cat face');
  assert.equal(parseSeeAsk(['--region', 'cat', 'face']), 'cat face');
  assert.throws(() => parseSeeAsk([]), /give a box in millimetres/);
  assert.throws(() => parseSeeAsk(['--until', '2']), /is not understood/);
});
