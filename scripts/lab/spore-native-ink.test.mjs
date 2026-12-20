import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';

const root = path.resolve(import.meta.dirname, '../../demos');
test('Chrome Metal: Spore ink clips and accumulates authored batches without committing preview strokes', { timeout: 40000, skip: process.platform !== 'darwin' && 'Chrome on Metal: macOS only' }, async t => {
  const server = createServer(async (req, res) => {
    try {
      const name = new URL(req.url, 'http://localhost').pathname;
      if (name === '/') return void res.writeHead(200, { 'Content-Type': 'text/html' }).end('<title>Spore ink test</title>');
      if (name === '/favicon.ico') return void res.writeHead(204).end();
      const file = path.resolve(root, '.' + decodeURIComponent(name));
      if (!file.startsWith(root + path.sep)) return void res.writeHead(403).end();
      const data = await readFile(file);
      res.writeHead(200, { 'Content-Type': /\.[m]?js$/.test(file) ? 'text/javascript' : 'application/octet-stream' }).end(data);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal'] });
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    const result = await page.evaluate(async () => {
      const [{ createNativeInkGpu }, { openGpu }, { plateCompositor, fungiShared }] = await Promise.all([
        import('/fungi/native-ink.mjs'), import('/lab/media/gpu/stepfull.js'), import('/fungi/mushrooms.mjs'),
      ]);
      let device, adapter;
      try { ({ device, adapter } = await openGpu(navigator.gpu, { hardware: true })); }
      catch (error) { return { unavailable: error.message }; }
      const width = 37, height = 23, region = { x: 0, y: 0, w: width, h: height };
      const paper = new OffscreenCanvas(4, 4), pc = paper.getContext('2d');
      pc.fillStyle = 'white'; pc.fillRect(0, 0, 4, 4);
      const scratch = new OffscreenCanvas(width, height), c = scratch.getContext('2d', { willReadFrequently: true });
      const rect = (x, y, r, b) => [[x,y],[r,y],[r,b],[x,b]];
      const outline = rect(3, 3, 22, 18), clipped = { outlines: [outline, outline], clip: rect(7, 0, 30, 20), clipRegions: [rect(0, 0, 16, 20), rect(13, 0, 23, 20)], exclude: [rect(9, 8, 12, 12), rect(11, 9, 14, 14)], opacity: .5 };
      const second = { outlines: [rect(5, 5, 19, 15)], opacity: .5 };
      device.pushErrorScope('validation');
      const ink = await createNativeInkGpu(device, { width, height, paper, contact: paper, region });
      let plate, fields;
      const read = bitmap => { c.clearRect(0, 0, width, height); c.drawImage(bitmap, 0, 0); bitmap.close(); return Array.from(c.getImageData(0, 0, width, height).data); };
      const pixel = (values, x, y) => values.slice((y * width + x) * 4, (y * width + x) * 4 + 4);
      try {
        ink.commit([clipped]);
        const committed = read(ink.frame());
        const partial = read(ink.frame([second]));
        const repeated = read(ink.frame([second]));
        const restored = read(ink.frame());
        ink.commit([second]);
        const final = read(ink.frame());
        ink.finish();
        // With no wash pigment, transport optics are transparent; the compositor must reproduce even the padded last row.
        const n = 4, optics = new Float32Array(n * 9); optics.fill(1, n * 6);
        fields = device.createBuffer({ size: optics.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
        device.queue.writeBuffer(fields, 0, optics);
        plate = plateCompositor(device, await fungiShared(device), { fields, sw: 2, sh: 2, ink, W: width, H: height, region });
        const enc = device.createCommandEncoder(); plate.encode(enc); device.queue.submit([enc.finish()]);
        const composed = Array.from(await plate.read());
        return { architecture: adapter.info.architecture, validation: (await device.popErrorScope())?.message ?? null,
          base: pixel(committed, 8, 6), excluded: pixel(committed, 11, 10), clipped: pixel(committed, 5, 6), overlap: pixel(partial, 8, 6), clipUnion: pixel(committed, 14, 6),
          repeatEqual: partial.every((v, i) => v === repeated[i]), restoreEqual: committed.every((v, i) => v === restored[i]),
          finalEqual: partial.every((v, i) => v === final[i]), composeDelta: composed.reduce((d, v, i) => Math.max(d, Math.abs(v-final[i])), 0) };
      } finally { await device.queue.onSubmittedWorkDone(); plate?.close(); fields?.destroy(); await ink.close(); device.destroy(); }
    });
    if (result.unavailable) { if (process.env.GPU_REQUIRED === '1') assert.fail(result.unavailable); return t.skip(result.unavailable); }
    t.diagnostic(JSON.stringify(result));
    assert.equal(result.architecture, 'metal-3'); assert.equal(result.validation, null);
    const near = (actual, expected) => actual.every((v, i) => Math.abs(v - expected[i]) <= 1);
    assert.ok(near(result.base, [152,146,142,255]));
    assert.deepEqual(result.base, result.clipUnion);
    assert.deepEqual(result.excluded, [255,255,255,255]); assert.deepEqual(result.clipped, [255,255,255,255]);
    assert.ok(near(result.overlap, [100,92,85,255]));
    assert.ok(result.repeatEqual && result.restoreEqual && result.finalEqual); assert.ok(result.composeDelta <= 1);
  } finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); }
});
