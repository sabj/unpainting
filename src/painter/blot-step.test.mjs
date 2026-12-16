import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { makePaper } from '../physics/paper.mjs';
import { createSheet, deposit, blot as blotSheet, dry as drySheet, fix as fixSheet, totals as sheetTotals, DEFAULTS } from '../physics/sheet.mjs';
import { physicalOf, physicsFields } from '../physics/pigment-physical.mjs';
import { getAuxGpuDevice, destroyAuxGpuDevice } from '../physics/gpu/aux-device.mjs';
import { gpuSlot } from '../../scripts/gpu-test-slot.mjs';
import { blotLayer } from '../planner/washes/blot-passage.mjs';
import { blotContacts } from '../planner/washes/blot-mask.mjs';
import { labOf } from '../palette/colour.mjs';
import { blotStep } from './wet-steps.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ultra = { K: [0.4625, 0.2934, 0.0496], S: [0.02, 0.02, 0.02], ...physicsFields(physicalOf('ultramarine')) };
const passage = wait => ({ id: 'cloud', kind: 'blot', wait, widthMm: 6, strokes: [{ at: [8, 6] }], handling: { pressure: 'firm' } });
const layerOf = wait => blotLayer(passage(wait), blotContacts(passage(wait), { seed: 1 }), { stage: 1 }).layer;

test('blotStep presses the tissue on the wet wash, records what it took, and stops the run on dry paper', async () => {
  const sheet = createSheet(makePaper(80, 60, { seed: 3, mmPerCell: 0.2 }), [ultra]);
  for (let y = 10; y < 50; y++) for (let x = 10; x < 70; x++) deposit(sheet, y * 80 + x, 0.22, [0.16]);
  const c = 30 * 80 + 40, far = 12 * 80 + 12, before = [sheet.G[0][c], sheet.G[0][far], sheet.W[far]];
  const ctx = { sheet, layers: [layerOf('none')], frame: 0, laid: 0 }, lines = [], captured = [];
  ctx.NATIVE_CAPTURE = op => captured.push(op);
  let shots = 0;
  const env = { O: DEFAULTS, out: os.tmpdir(), JSONL: { append: (f, s) => lines.push([path.basename(f), JSON.parse(s)]) }, shoot: async () => { shots++; }, cellMm: 0.2 };
  const log = console.log; let said = ''; console.log = s => { said += s; };
  let done; try { done = await blotStep(ctx, 0, env); } finally { console.log = log; }
  assert.ok(sheet.G[0][c] < 0.1 * before[0] && sheet.W[c] <= DEFAULTS.film + 1e-6, 'the middle of the press is lifted and matte');
  assert.deepEqual([sheet.G[0][far], sheet.W[far]], [before[1], before[2]], 'the wash away from the tissue is as it was');
  assert.deepEqual([shots, captured, ctx.STAGE.stage, ctx.STAGE.step, lines.length, lines[0][0]], [1, ['blot'], 'blot', 'blot cloud', 1, 'value-commands.jsonl']);
  const rec = lines[0][1];
  assert.deepEqual([rec.kind, rec.status, rec.intent, rec.passage, rec.widthMm, rec.wait, rec.presses, rec.paper.dry], ['blot', 'EXECUTED', 'blot/s1/cloud', 'cloud', 6, 'none', 1, false]);
  assert.ok(rec.wetCells === done.wetCells && rec.wetCells > 100 && rec.liftShare > 0.5 && rec.waterRemoved > 0);
  assert.match(said, /^blot cloud: 1 tissue presses \(wet\) over \d+ wet cells took/);
  // "damp": the wash is left a moment first, then pressed
  const damp = createSheet(makePaper(80, 60, { seed: 3, mmPerCell: 0.2 }), [ultra]);
  for (let y = 10; y < 50; y++) for (let x = 10; x < 70; x++) deposit(damp, y * 80 + x, 0.22, [0.16]);
  console.log = () => {}; try { await blotStep({ sheet: damp, layers: [layerOf('damp')] }, 0, env); } finally { console.log = log; }
  assert.equal(lines[1][1].wait, 'damp');
  assert.ok(damp.steps > 0, 'the sheet was stepped before the damp press');
  // dry paper: nothing to lift, so the run stops and says which passage
  const dry = createSheet(makePaper(80, 60, { seed: 3, mmPerCell: 0.2 }), [ultra]);
  await assert.rejects(blotStep({ sheet: dry, layers: [layerOf('none')] }, 0, env), /passage cloud: cannot blot dry paper: there is no wet film under the tissue/);
  assert.equal(lines.length, 2, 'a refused blot records no executed command');
});

// A swatch sheet for the painter: an ultramarine wash and a phthalo wash, each with a cloud blotted out of its middle
// (or, as the control, the same two washes left alone). Millimetres; the picture is 4 px a mm.
const SHEET = { widthMm: 108, heightMm: 60 }, PX = 4, SWATCH = { ultramarine: 8, phthaloblue: 68 };
const swatchScript = blotted => ({
  format: 'painting-script 2', sheet: SHEET, palette: Object.keys(SWATCH), brushes: { mop: { shape: 'round', widthMm: 12 } },
  passages: Object.entries(SWATCH).flatMap(([key, x0]) => [
    { id: key, kind: 'wash', stage: 1, paper: 'wet', brush: 'mop', region: [[x0, 8], [x0 + 32, 8], [x0 + 32, 52], [x0, 52]], paint: { pigments: { [key]: 1 }, dilution: 'medium' }, handling: { direction: 0, load: 'flooded' } },
    ...(blotted ? [{ id: `${key}-cloud`, kind: 'blot', stage: 1, into: key, wait: 'none', widthMm: 8, handling: { pressure: 'firm' }, region: [[x0 + 8, 22], [x0 + 16, 17], [x0 + 24, 21], [x0 + 25, 31], [x0 + 16, 37], [x0 + 7, 32]] }] : []),
  ]),
});

// A damp wash laid into a blotted wash is the same sitting: the painter must not dry the sheet for it (it did, because
// the passage after a blot opens a new session of the plan, and a damp passage is not laid 'into wet'), so it bleeds
// softly into the still-damp wash as it does without the blot (Unpainting 0.6 clouds proof, blocker B6).
const BAND = { widthMm: 108, heightMm: 60 };
const bandScript = blotted => ({
  format: 'painting-script 2', sheet: BAND, palette: ['ultramarine', 'phthaloblue'], brushes: { mop: { shape: 'round', widthMm: 12 }, r: { shape: 'round', widthMm: 8 } },
  passages: [
    { id: 'wash', kind: 'wash', stage: 1, paper: 'wet', brush: 'mop', region: [[8, 8], [100, 8], [100, 52], [8, 52]], paint: { pigments: { ultramarine: 1 }, swatch: '#c9d2ee' }, handling: { direction: 0, load: 'flooded' } },
    ...(blotted ? [{ id: 'cloud', kind: 'blot', stage: 1, into: 'wash', wait: 'none', widthMm: 10, handling: { pressure: 'firm' }, region: [[14, 18], [30, 16], [34, 30], [28, 42], [14, 40]] }] : []),
    { id: 'band', kind: 'wash', stage: 2, into: 'wash', wait: 'damp', paper: 'damp', edges: 'lost', brush: 'r', region: [[62, 12], [76, 12], [76, 48], [62, 48]], paint: { pigments: { phthaloblue: 1 }, swatch: '#6f9ccc' }, handling: { direction: 90, load: 'loaded' } },
  ],
});

// The painter paints on the GPU only. A software GPU (a CI runner's) paints this many times slower than Metal, past the
// test's limits, so there the test is skipped, as it is with no GPU.
test('through the painter: a damp wash laid into a blotted wash is not dried first and runs as soft as it does without the blot', { timeout: 720000 }, async t => {
  const found = await getAuxGpuDevice('on').catch(e => { if (process.env.GPU_REQUIRED === '1') throw e; return null; });
  const info = found?.adapter?.info ?? {}, hardware = found && !(found.adapter?.isFallbackAdapter || /swiftshader|llvmpipe|lavapipe|software/i.test(`${info.vendor} ${info.architecture} ${info.description}`));
  await destroyAuxGpuDevice?.();
  if (!hardware) { if (process.env.GPU_REQUIRED === '1') assert.fail('GPU_REQUIRED=1 but no hardware WebGPU adapter'); return t.skip('no hardware WebGPU adapter'); }
  if (!await gpuSlot(t)) return;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'blot-band-test-')), W = BAND.widthMm * PX, H = BAND.heightMm * PX;
  try {
    const ref = Buffer.alloc(W * H * 3);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const mx = x / PX, my = y / PX, inW = my > 8 && my < 52 && mx > 8 && mx < 100; ref.set(inW ? (mx > 62 && mx < 76 ? [80, 140, 196] : [180, 194, 232]) : [248, 244, 237], (y * W + x) * 3); }
    const image = path.join(tmp, 'ref.png'); await sharp(ref, { raw: { width: W, height: H, channels: 3 } }).png().toFile(image);
    const paint = async name => {
      const file = path.join(tmp, `${name}.json`), out = path.join(tmp, name); fs.writeFileSync(file, JSON.stringify(bandScript(name === 'blotted')));
      execFileSync(process.execPath, [path.join(ROOT, 'src/painter/paint-plate.mjs'), '--image', image, '--washplan', `script:${file}`, '--paints', 'ultramarine,phthaloblue', '--paintsextend', '0',
        '--width', String(W), '--sheetmm', String(BAND.widthMm), '--drawing', 'none', '--segments', 'off', '--video', '0', '--frames', '4', '--runcache', '0', '--allowdirty', '1', '--seed', '7',
        '--gpu', 'on', '--out', out], { cwd: ROOT, stdio: 'pipe', timeout: 330000 });
      const { data } = await sharp(path.join(out, 'painting.png')).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      // the band's 10-90% edge (mm) along rows clear of the blotted patch: L* from the band's middle out to the wash
      const Lrow = (y, x) => labOf(data, Math.round(y * PX) * W + Math.round(x * PX), [255, 255, 255])[0];
      const edge = (y, s) => { const at = d => { let v = 0; for (let k = -2; k <= 2; k++) v += Lrow(y + k / PX, 69 + s * d); return v / 5; };
        const lo = at(0), hi = at(20), z = d => (at(d) - lo) / (hi - lo); let a = 0; while (a < 20 && z(a) < 0.1) a += 0.25; let b = a; while (b < 20 && z(b) < 0.9) b += 0.25; return b - a; };
      const widths = [20, 26, 34, 40].flatMap(y => [edge(y, 1), edge(y, -1)]).sort((a, b) => a - b);
      const dried = fs.readFileSync(path.join(out, 'value-commands.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)).filter(q => q.kind === 'dry-base').map(q => q.intent);
      return { edge: (widths[3] + widths[4]) / 2, dried };
    };
    const blotted = await paint('blotted'), plain = await paint('plain');
    const said = JSON.stringify({ blotted, plain }, (k, v) => (typeof v === 'number' ? +v.toFixed(2) : v));
    assert.ok(![...blotted.dried, ...plain.dried].some(id => id.endsWith('/band')), `the sheet is not dried for the damp band: ${said}`);
    assert.ok(plain.edge > 1.5, `without a blot the damp band runs soft: ${said}`);
    assert.ok(blotted.edge > 0.6 * plain.edge, `after a blot the damp band runs about as soft: ${said}`);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('full-strength blot conserves pigment and leaves zero mobile G on closed cells', () => {
  const sheet = createSheet(makePaper(48, 36, { seed: 5, mmPerCell: 0.2 }), [ultra]);
  for (let y = 4; y < 32; y++) for (let x = 4; x < 44; x++) deposit(sheet, y * 48 + x, 0.25, [0.2]);
  const before = sheetTotals(sheet).pig[0];
  const mask = new Float32Array(sheet.n).fill(1);
  const taken = blotSheet(sheet, mask, { strength: 1, pigmentShare: 0.65 });
  const afterBlot = sheetTotals(sheet).pig[0];
  assert.ok(Math.abs(before - (afterBlot + taken.pigment[0])) < 1e-4, `pigment conserved across blot: before=${before}, after=${afterBlot}, taken=${taken.pigment[0]}`);
  for (let i = 0; i < sheet.n; i++) {
    if (sheet.M[i] === 0) assert.equal(sheet.G[0][i], 0, `no mobile G stranded on dry cell ${i}`);
  }
  drySheet(sheet);
  fixSheet(sheet);
  const afterDry = sheetTotals(sheet).pig[0];
  assert.ok(Math.abs(afterBlot - afterDry) < 1e-4, `pigment conserved across dry()+fix(): before=${afterBlot}, after=${afterDry}`);
});
