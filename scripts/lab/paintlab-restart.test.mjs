import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';

const root = path.resolve(import.meta.dirname, '../../demos');
const types = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.json': 'application/json' };

test('Chrome Metal: Paint Lab replaces a recently painted sheet and paints again', { timeout: 90000, skip: process.platform !== 'darwin' && 'Chrome on Metal: macOS only' }, async t => {
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname === '/favicon.ico') return void res.writeHead(204).end();
      const name = decodeURIComponent(url.pathname);
      const file = path.resolve(root, '.' + (name.endsWith('/') ? name + 'index.html' : name));
      if (!file.startsWith(root + path.sep)) return void res.writeHead(403).end();
      const data = await readFile(file);
      res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' }).end(data);
    } catch { if (!res.headersSent) res.writeHead(404); res.end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  let browser;
  try {
    browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal'] });
    const page = await browser.newPage({ viewport: { width: 1100, height: 770 } });
    await page.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort());
    const errors = [];
    page.on('crash', () => errors.push('page crashed'));
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await page.addInitScript(() => {
      const OriginalWorker = window.Worker;
      window.__sheetAudit = { sheets: 0, inked: 0, failures: [] };
      window.Worker = class extends OriginalWorker {
        constructor(...args) {
          super(...args);
          this.addEventListener('message', ({ data }) => {
            const a = window.__sheetAudit;
            if (data.type === 'sheet') { a.sheets++; window.__sheetSize = [data.width, data.height]; }
            if (data.type === 'snapshot') window.__snapshotSize = [data.width, data.height];
            if (data.type === 'frame' && data.strokes > 0) a.inked = a.sheets;
            if (['physics-failed', 'gpu-failed'].includes(data.type)) a.failures.push(data.reason);
          });
        }
      };
    });
    await page.goto(origin + '/lab/?intro=0&dpi=60&paper=6x4.5');
    await page.waitForFunction(() => window.__lab?.physics !== 'pending' && (window.__lab?.frames > 0 || window.__lab?.physics !== 'webgpu'), { }, { timeout: 25000 });
    const physics = await page.evaluate(() => ({ runtime: window.__lab.physics, adapter: window.__lab.physicsName, reason: window.__lab.physicsReason }));
    if (physics.runtime !== 'webgpu') {
      if (process.env.GPU_REQUIRED === '1') assert.fail(`Metal is unavailable: ${physics.reason}`);
      return t.skip(`Metal is unavailable: ${physics.reason}`);
    }
    t.diagnostic(JSON.stringify(physics));
    const draw = async () => {
      const r = await page.locator('#canvas').boundingBox();
      assert.ok(r);
      const x = r.x + r.width * .33, y = r.y + r.height * .45;
      await page.mouse.move(x, y); await page.mouse.down();
      await page.mouse.move(x + r.width * .09, y + r.height * .06, { steps: 4 });
      await page.mouse.up();
      await page.waitForFunction(() => window.__sheetAudit.inked === window.__sheetAudit.sheets, { }, { timeout: 12000 });
    };
    for (let i = 0; i < 2; i++) {
      await draw();
      await page.getByRole('button', { name: 'New sheet' }).click();
      await page.waitForFunction(n => window.__sheetAudit.sheets >= n, i + 2, { timeout: 12000 });
    }
    await draw();
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Save image' }).click();
    const png = await readFile(await (await download).path());
    assert.equal(png.toString('ascii', 1, 4), 'PNG');
    const expected = await page.evaluate(() => window.__sheetSize.map(v => v * 2));
    assert.deepEqual(await page.evaluate(() => window.__snapshotSize), expected, 'the fine finish ran, not the native-size fallback');
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], expected);
    assert.deepEqual(await page.evaluate(() => window.__sheetAudit), { sheets: 3, inked: 3, failures: [] });
    assert.deepEqual(errors, []);
  } finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); }
});
