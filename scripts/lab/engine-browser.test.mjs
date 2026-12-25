// The engine in a browser: what the painter's thread asks of the GPU thread is recorded, and the same operations run on the
// generated engine-core.js in headless Chrome. The sheet and its dried layer have to come out the same.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createServer } from 'node:http';
import { Worker } from 'node:worker_threads';
import { chromium } from 'playwright';
import { generate } from './sync-site-media.mjs';
import { makePaper } from '../../src/physics/paper.mjs';
import { createSheet, step, dry, coherent, DEFAULTS } from '../../src/physics/sheet.mjs';
import { createBrush, dip, stroke } from '../../src/physics/brush.mjs';
import { attachGpu } from '../../src/physics/gpu/link.mjs';
import { engineOptions } from '../../src/physics/gpu/engine-options.mjs';

const W = 84, H = 68, ENV = { GPU_RESIDENT: '1', GPU_ASYNC_DRY: '1' };
const PIGS = [
  { K: [0.35, 0.49, 0.66], S: [0.06, 0.025, 0.014], rho: 0.05, omega: 1.4, gamma: 0.15 },
  { K: [0.65, 0.18, 0.12], S: [0.02, 0.02, 0.02], rho: 0.06, omega: 0.9, gamma: 0.35 },
];
const READS = new Set(['down', 'downRects', 'delta', 'lower', 'idle', 'prof', 'close', 'brushState', 'paperGate', 'paperCells', 'dryStats', 'drainDrys']);

// typed arrays as base64, everything else as JSON
const pack = v => JSON.stringify(v, (_, a) => ArrayBuffer.isView(a) ? { $: a.constructor.name, b: Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString('base64') } : a === Infinity ? { $: 'Infinity' } : a);

function paintInNode(t) {
  const sent = [], post = Worker.prototype.postMessage, before = Object.keys(ENV).map(k => [k, process.env[k]]);
  Worker.prototype.postMessage = function (m, ...rest) { if (m?.op && !READS.has(m.op)) sent.push(pack(m)); return post.call(this, m, ...rest); };
  Object.assign(process.env, ENV);
  t.after(() => { Worker.prototype.postMessage = post; for (const [k, v] of before) if (v === undefined) delete process.env[k]; else process.env[k] = v; });
  const sheet = createSheet(makePaper(W, H, { seed: 19, mmPerCell: 0.25, coldPress: { mmPerCell: 0.25 } }), PIGS);
  const info = attachGpu(sheet, DEFAULTS, { mode: process.env.GPU_REQUIRED === '1' ? 'on' : 'auto', log() {} });
  if (info.backend !== 'gpu') return { skip: info.reason };
  t.after(() => sheet._gpu.close());
  const wash = (seed, conc, line) => {
    const b = createBrush({ model: 'section', radius: 6, bristles: 18, capacity: 40, belly: 6, feed: 0.25, give: 0.85, free: 0.4, wetness: 0.9, wetMix: 0.5, seed });
    dip(b, { water: 0.85, conc }); stroke(b, sheet, line, { spacing: 0.7, lift: true });
  };
  wash(23, [0.3, 0.1], [{ x: 12, y: 18, p: 0.35 }, { x: 34, y: 24, p: 0.95 }, { x: 72, y: 48, p: 0.3 }]);
  step(sheet, 20, DEFAULTS);
  dry(sheet, 20000, DEFAULTS);
  wash(31, [0, 0.4], [{ x: 20, y: 50, p: 0.8 }, { x: 60, y: 20, p: 0.7 }]);
  step(sheet, 12, DEFAULTS);
  coherent(sheet);
  return { sent, fields: [sheet.W, sheet.s, Float32Array.from(sheet.M), Float32Array.from(sheet.ever), ...sheet.G, ...sheet.P, ...sheet.D], top: sheet.layers.at(-1) };
}

async function paintInChrome(t, sent) {
  const media = generate(), root = path.resolve(import.meta.dirname, '..', '..', 'demos', 'lab', 'media');
  const server = createServer((req, res) => {
    const name = new URL(req.url, 'http://localhost').pathname.slice(1);
    if (name === '') return void res.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html><title>engine</title>');
    if (!media.has(name) && !/^[\w/.-]+\.wgsl$/.test(name)) return void res.writeHead(404).end();
    res.writeHead(200, { 'Content-Type': name.endsWith('.js') ? 'text/javascript' : 'text/plain' }).end(media.get(name) ?? fs.readFileSync(path.join(root, name)));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => server.close());
  const args = process.platform === 'linux'
    ? ['--use-angle=vulkan', '--enable-features=Vulkan', '--disable-vulkan-surface']
    : ['--use-angle=metal'];
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', ...args] }); t.after(() => browser.close());
  const page = await browser.newPage(), complaints = [];
  page.on('pageerror', e => complaints.push(e.message)); page.on('console', m => { if (m.type() === 'error' && !/favicon/.test(m.location().url)) complaints.push(m.text()); });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  // Newly launched headless Chrome on Linux can return null while the Vulkan adapter starts.
  if (process.platform === 'linux') await page.waitForFunction(async () => Boolean(await navigator.gpu?.requestAdapter()), null, { timeout: 10000, polling: 250 });
  const out = await page.evaluate(async ({ modules, sent, options, W, H, K }) => {
    const unpack = text => JSON.parse(text, (_, a) => { if (a?.$ === 'Infinity') return Infinity; if (!a?.$) return a; const bytes = Uint8Array.from(atob(a.b), c => c.charCodeAt(0)); return new globalThis[a.$](bytes.buffer); });
    const [{ Engine }, { openGpu }] = await Promise.all(modules.map(url => import(url)));
    const errors = [], { device } = await openGpu(navigator.gpu, { hardware: true }), [init, ...ops] = sent.map(unpack), layer = new Float32Array(K * W * H);
    const engine = await Engine.create(device, { ...init, options, layer, onBrush() {}, onError: text => errors.push(text) });
    for (const m of ops) await engine.run(m);
    const fields = new Float32Array((await engine.run({ op: 'down', rect: [0, 0, W, H] })).slice().buffer), top = new Float32Array(K * W * H);
    await engine.run({ op: 'delta', top, topMask: (1 << K) - 1 });
    await engine.close();
    return { errors, fields: Array.from(fields), top: Array.from(top) };
  }, { modules: ['/gpu/engine-core.js', '/gpu/stepfull.js'], sent, options: engineOptions(ENV), W, H, K: PIGS.length });
  assert.deepEqual([...out.errors, ...complaints], []);
  return out;
}

test('the engine lays, steps and dries the same paint in Chrome as in the painter', { timeout: 120000 }, async t => {
  if (process.env.UNPAINT_SOFTWARE_GPU === '1') return t.skip('with no GPU, Chrome and Node paint on two different software ones, which round differently');
  const node = paintInNode(t); if (node.skip) return t.skip(node.skip);
  assert.ok(node.sent.some(m => m.includes('"op":"sectionStroke"')) && node.sent.some(m => m.includes('"op":"dryQueued"')), 'strokes and a queued dry were recorded');
  const chrome = await paintInChrome(t, node.sent), n = W * H;
  const names = ['W', 's', 'M', 'ever', ...['G', 'P', 'D'].flatMap(f => PIGS.map((_, k) => f + k))];
  const largest = (a, b) => a.reduce((m, v, i) => Math.max(m, Math.abs(v - b[i])), 0);
  const off = Object.fromEntries([...names.map((name, q) => [name, largest(node.fields[q], chrome.fields.slice(q * n, (q + 1) * n))]), ...PIGS.map((_, k) => [`top${k}`, largest(node.top[k], chrome.top.slice(k * n, (k + 1) * n))])]);
  t.diagnostic(JSON.stringify(off));
  assert.ok(node.top.some(a => a.some(v => v > 0)) && node.fields[4].some(v => v > 0), 'there is paint to compare');
  for (const [name, d] of Object.entries(off)) assert.ok(d === 0, `${name} differs by ${d}`);
});
