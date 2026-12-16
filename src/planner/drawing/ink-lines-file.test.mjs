import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { execFileSync } from 'node:child_process';
import { holdInkLines, inkLineFlags } from './ink-lines-file.mjs';
import { inkRecipeArgs, INK_RECIPES } from './ink-recipe.mjs';

const flags = argv => { const opt = (n, d) => { const i = argv.lastIndexOf('--' + n); return i >= 0 ? argv[i + 1] : d; }; return { argv, opt, num: (n, d) => Number(opt(n, d)) }; };

// a 60 x 40 white target with one dark line along row 10
async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ink-lines-')), w = 60, h = 40, px = Buffer.alloc(w * h * 3, 235);
  for (let x = 0; x < w; x++) px.fill(60, 3 * (10 * w + x), 3 * (10 * w + x) + 3);
  await sharp(px, { raw: { width: w, height: h, channels: 3 } }).png().toFile(path.join(dir, 'target.png'));
  const line = y => ({ points: Array.from({ length: 11 }, (_, k) => [5 + 5 * k, y]), weight: 0.8 });
  fs.writeFileSync(path.join(dir, 'open-lines.json'), JSON.stringify({ image: { w, h }, lines: [line(10.5), line(30.5)] }));
  fs.writeFileSync(path.join(dir, 'close-lines.json'), JSON.stringify({ image: { w, h }, lines: [line(30.5)] }));
  return dir;
}

test('measuring alone leaves the files and the pens as they were', async () => {
  const dir = await setup(), f = flags(['--drawingfile', path.join(dir, 'open'), '--inkdarkcap', '1']);
  const r = await holdInkLines({ ...f, image: path.join(dir, 'target.png'), root: dir, out: dir, sheetMm: 120 });
  assert.equal(f.argv.length, 4);
  assert.equal(r.opening.out, null);
  assert.equal(r.closing, null);
  assert.equal(await holdInkLines({ ...flags([]), image: path.join(dir, 'target.png'), out: dir, sheetMm: 120 }), null, 'no flag, no work');
});

test('the ink flags refuse negative values', () => {
  assert.throws(() => inkLineFlags(flags(['--inkdarkcap', '-1']).num), /darkCap/);
  assert.equal(inkLineFlags(flags([]).num).measure, false);
});

test('a drawing file is drawn as it is: its darkness is read, its lines are never cut or rewritten', async () => {
  const dir = await setup(), f = flags(['--drawingfile', path.join(dir, 'open'), '--drawinglast', path.join(dir, 'close'), '--inkdarkmatch', '1']);
  const r = await holdInkLines({ ...f, image: path.join(dir, 'target.png'), root: dir, out: dir, sheetMm: 120 });
  assert.equal(f.argv.length, 6, 'the pens keep the files they were given');
  assert.equal(r.opening.out, null); assert.equal(r.closing.out, null);
  assert.ok(!fs.existsSync(path.join(dir, 'ink-opening-lines.json')));
  assert.ok(r.opening.stats.peakAbsorbance > 0 && r.opening.stats.inkAbsorbance > 0);
  assert.equal(r.pixelMm, 2);
  assert.ok(fs.existsSync(path.join(dir, 'ink-lines.json')));
});

for (const medium of ['ink', 'pencil']) test(`${medium} vectors supply opening and closing measurements without a raster guide`, async t => {
  const dir = await setup(); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [name, y, dark] of [['open', 21, 0.75], ['close', 61, 0.35]]) {
    const linesFile = path.join(dir, `${name}-lines.json`);
    fs.writeFileSync(linesFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(linesFile)), inputKind: 'drawing', medium }));
    fs.writeFileSync(path.join(dir, `${name}-vectors.json`), JSON.stringify({ medium, drawing: { w: 60, h: 40 }, sheetMm: 120,
      strokes: [{ seq: 0, dark, path: [[10, y], [110, y]], outline: [[[10, y - 1], [110, y - 1], [110, y + 1], [10, y + 1]]] }] }));
  }
  const before = fs.readFileSync(path.join(dir, 'open-vectors.json'));
  const f = flags(['--drawingfile', path.join(dir, 'open'), '--drawinglast', path.join(dir, 'close'), '--inkdarkmatch', '1']);
  const r = await holdInkLines({ ...f, root: dir, out: dir, sheetMm: 120 });
  assert.ok(r.opening.stats.inkAbsorbance > r.closing.stats.inkAbsorbance && r.closing.stats.inkAbsorbance > 0);
  assert.equal(r.pixelMm, 2);
  assert.deepEqual(fs.readFileSync(path.join(dir, 'open-vectors.json')), before);
  assert.ok(fs.existsSync(path.join(dir, 'ink-opening-measure.png')));
  assert.ok(fs.existsSync(path.join(dir, 'ink-closing-measure.png')));

  // Exercise setup's registered-command shape: --inkrecipe wash and --drawingfile, no guide option.
  if (medium !== 'ink') return;
  const out = path.join(dir, 'plate');
  const study = path.join(dir, 'study.png');
  await sharp({ create: { width: 60, height: 40, channels: 3, background: '#e1d3bb' } }).png().toFile(study);
  execFileSync(process.execPath, ['src/painter/paint-plate.mjs', '--image', path.join(dir, 'target.png'), '--drawingfile', path.join(dir, 'open'),
    '--washplan', study,
    '--outlinemedium', medium === 'pencil' ? 'graphite' : 'ink', '--inkrecipe', 'wash', '--sheetmm', '120', '--width', '60', '--gpu', 'off', '--valuepreviewonly', '1', '--segments', 'off', '--thingmasks', 'none',
    '--allowdirty', '1', '--out', out], { cwd: new URL('../../../', import.meta.url), env: { ...process.env, PHASE_EXIT: 'palette' }, stdio: 'pipe', timeout: 60000 });
  assert.ok(JSON.parse(fs.readFileSync(path.join(out, 'ink-lines.json'))).opening.stats.inkAbsorbance > 0);

  const source = path.join(dir, 'larger-source.png'), guided = path.join(dir, 'guided');
  await sharp(path.join(dir, 'target.png')).resize(120, 80).png().toFile(source);
  execFileSync(process.execPath, ['src/painter/paint-plate.mjs', '--image', source, '--drawingfile', path.join(dir, 'open'),
    '--drawingguide', path.join(dir, 'target.png'), '--washplan', study, '--inkrecipe', 'wash', '--sheetmm', '120', '--width', '60',
    '--inkwidthfloor', '1', '--inkres', '1', '--gpu', 'off', '--valuepreviewonly', '1', '--segments', 'off', '--thingmasks', 'none', '--allowdirty', '1', '--out', guided],
  { cwd: new URL('../../../', import.meta.url), env: { ...process.env, PHASE_EXIT: 'palette' }, stdio: 'pipe', timeout: 60000 });
  assert.equal(JSON.parse(fs.readFileSync(path.join(guided, 'ink-lines.json'))).pixelMm, 2, 'an explicit 60 px guide retains its own pixel units even with a 120 px source');
});

test('missing prepared vectors fail explicitly rather than skipping ink measurement', async t => {
  const dir = await setup(); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  await assert.rejects(holdInkLines({ ...flags(['--drawingfile', path.join(dir, 'open'), '--inkdarkmatch', '1']), out: dir, sheetMm: 120 }), /require prepared drawing vectors/);
});

test('vector paths are measured even when companion lines describe a different drawing', async t => {
  const dir = await setup(); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'open-vectors.json');
  const vec = { sheetMm: 120, heightMm: 80, strokes: [{ seq: 1, dark: 0.6, path: [[10, 41], [110, 41]], outline: [[[10, 40.5], [110, 40.5], [110, 41.5], [10, 41.5]]] }] };
  fs.writeFileSync(file, JSON.stringify(vec)); // no vectors.drawing: the companion supplies only grid dimensions
  const f = flags(['--drawingfile', path.join(dir, 'open'), '--inkdarkmatch', '1']);
  const r = await holdInkLines({ ...f, root: dir, out: dir, sheetMm: 120 });
  assert.equal(r.opening.stats.lines, 1);
  assert.ok(r.opening.stats.inkAbsorbance > 0);
  const { data } = await sharp(path.join(dir, 'ink-opening-measure.png')).raw().toBuffer({ resolveWithObject: true });
  assert.ok(Math.abs(data[3 * (20 * 60 + 20)] - 178.5) <= 1, 'half-cell coverage of 0.6 darkness is 0.3, without thin-line gain');
  vec.strokes[0].dark = 0.2; fs.writeFileSync(file, JSON.stringify(vec));
  const changed = await holdInkLines({ ...f, root: dir, out: dir, sheetMm: 120 });
  assert.ok(changed.opening.stats.inkAbsorbance < r.opening.stats.inkAbsorbance, 'changing the vector invalidates cached measurements');
  vec.drawing = { w: 60, h: 40 }; fs.writeFileSync(file, JSON.stringify(vec));
  fs.rmSync(path.join(dir, 'open-lines.json'));
  assert.ok((await holdInkLines({ ...f, root: dir, out: dir, sheetMm: 120 })).opening.stats.inkAbsorbance > 0, 'vectors suffice without companion paths');
});

test('empty opening stages allow closing measurements, including different and cropped drawing grids', async t => {
  const dir = await setup(); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'open-lines.json'), JSON.stringify({ image: { w: 60, h: 40 }, lines: [], empty: 'pencil opening' }));
  fs.writeFileSync(path.join(dir, 'open-vectors.json'), JSON.stringify({ drawing: { w: 60, h: 40 }, sheetMm: 120, heightMm: 80, strokes: [] }));
  fs.writeFileSync(path.join(dir, 'close-lines.json'), JSON.stringify({ image: { w: 120, h: 80 }, lines: [] }));
  fs.writeFileSync(path.join(dir, 'close-vectors.json'), JSON.stringify({ drawing: { w: 500, h: 500 }, sheetMm: 120, heightMm: 80,
    strokes: [{ seq: 1, dark: 0.8, path: [[10, 60.5], [110, 60.5]], outline: [[[10, 60], [110, 60], [110, 61], [10, 61]]] }] }));
  const f = flags(['--drawingfile', path.join(dir, 'open'), '--drawinglast', path.join(dir, 'close'), '--inkdarkmatch', '1']);
  const r = await holdInkLines({ ...f, root: dir, out: dir, sheetMm: 120, targetW: 120 });
  assert.equal(r.opening, null);
  assert.ok(r.closing.stats.inkAbsorbance > 0);
  assert.equal(r.pixelMm, 1, 'both pens use the shared reference pixel for the width floor');
  const meta = await sharp(path.join(dir, 'ink-closing-measure.png')).metadata();
  assert.deepEqual([meta.width, meta.height], [120, 80], 'the cropped line grid and sheet bounds replace stale parent dimensions');
  fs.rmSync(path.join(dir, 'open-vectors.json'));
  const noOpeningVectors = await holdInkLines({ ...f, root: dir, out: dir, sheetMm: 120 });
  assert.equal(noOpeningVectors.opening, null, 'an explicitly empty opening needs no vector file');
  assert.ok(noOpeningVectors.closing.stats.inkAbsorbance > 0);
  fs.writeFileSync(path.join(dir, 'close-lines.json'), JSON.stringify({ image: { w: 120, h: 80 }, lines: [{ points: [[10, 21], [110, 21]] }] }));
  const legacy = await holdInkLines({ ...f, image: path.join(dir, 'target.png'), root: dir, out: dir, sheetMm: 120 });
  assert.equal(legacy.opening, null, 'legacy explicit guides also allow an empty opening');
  assert.ok(legacy.closing.stats.inkAbsorbance > 0);
  fs.writeFileSync(path.join(dir, 'open-vectors.json'), JSON.stringify({ drawing: { w: 60, h: 40 }, sheetMm: 120, heightMm: 80,
    strokes: [{ seq: 1, dark: 0.8, path: [[10, 21], [110, 21]], outline: [[[10, 20], [110, 20], [110, 22], [10, 22]]] }] }));
  assert.equal((await holdInkLines({ ...f, root: dir, out: dir, sheetMm: 120 })).opening, null, 'an explicitly empty stage stays empty even if untagged source vectors were carried through');
  fs.writeFileSync(path.join(dir, 'open-lines.json'), JSON.stringify({ image: { w: 60, h: 40 }, lines: [] }));
  const both = await holdInkLines({ ...f, root: dir, out: dir, sheetMm: 120, targetW: 120 });
  assert.equal(both.opening.filePixelMm, 2);
  assert.equal(both.closing.filePixelMm, 1);
  assert.equal(both.opening.pixelMm, both.closing.pixelMm);
});

test('--inkrecipe v2 adds only the flags the command line leaves unset', () => {
  const add = inkRecipeArgs('v2', ['--inkdamp', '0']);
  assert.ok(!add.includes('--inkdamp'));
  assert.deepEqual(add.filter((_, i) => i % 2 === 0).sort(), Object.keys(INK_RECIPES.v2).filter(k => k !== 'inkdamp').map(k => '--' + k).sort());
  assert.deepEqual(inkRecipeArgs('none', []), []);
  assert.throws(() => inkRecipeArgs('v3', []), /--inkrecipe/);
});

test('--inkrecipe wash turns ink on, traces no source line, and the command line still wins', () => {
  const add = inkRecipeArgs('wash', ['--inkbleed', '0']), opt = n => add[add.indexOf('--' + n) + 1];
  assert.equal(opt('outlinemedium'), 'ink');
  assert.ok(!add.includes('--linesource') && !add.includes('--linemodel'), 'the line is the drawing file (removed in 0.4)');
  assert.equal(opt('inkdarkmatch'), '1');
  assert.ok(!add.includes('--inkbleed'));
  assert.ok(!add.includes('--inkdarkcap'), 'the wash recipe matches the darkness instead of capping it');
});

test('the wash recipe draws on a fine sheet by width, by a hand that chains strokes, and holds no line to the target', () => {
  const opt = (argv, n) => { const a = inkRecipeArgs('wash', argv); return a[a.indexOf('--' + n) + 1]; };
  assert.equal(opt(['--width', '540'], 'inkres'), '4');
  assert.equal(opt(['--width', '1200'], 'inkres'), '2');
  assert.equal(opt(['--width', '800'], 'inkres'), '3');
  assert.equal(opt(['--width', '2400'], 'inkres'), '1');
  assert.ok(!inkRecipeArgs('wash', ['--width', '540', '--inkres', '2']).includes('--inkres'), 'a flag on the command line wins');
  assert.equal(INK_RECIPES.wash.drawinghand, '1');
  assert.equal(INK_RECIPES.wash.drawstroke, '0');
  const fl = (argv) => { const a = inkRecipeArgs('wash', argv); return a[a.indexOf('--inkwidthfloor') + 1]; };
  assert.equal(fl(['--width', '540']), '0', 'on a fine sheet no floor');
  assert.equal(fl(['--width', '2400']), '1');
  for (const k of ['inkdecide', 'linesupport', 'linesmooth', 'linemeasure']) assert.equal(INK_RECIPES.wash[k], undefined, `${k} was removed in 0.4: a drawing file is drawn as it is`);
});

test('wash with --drawingonly 1: black ink, firm ends, a load match past 4x, one opening pen; flags still win', () => {
  const f = argv => { const a = inkRecipeArgs('wash', argv), m = new Map(); for (let k = 0; k < a.length; k += 2) m.set(a[k], a[k + 1]); return m; };
  const only = f(['--drawingonly', '1', '--width', '1224']), plain = f(['--width', '1224']);
  assert.equal(only.get('--inkprofile'), 'drawing-ink'); assert.equal(only.get('--inkhue'), 'profile'); assert.equal(only.get('--drawtaperstart'), '1');
  assert.equal(only.get('--drawing'), 'first'); assert.equal(only.get('--inkloadmax'), '16'); assert.equal(only.get('--drawwant'), '1'); assert.equal(only.get('--inkdarkmatch'), '2'); assert.equal(plain.get('--inkdarkmatch'), '1');
  assert.equal(plain.get('--inkhue'), 'source'); assert.equal(plain.get('--inkprofile'), undefined); assert.equal(plain.get('--drawtaperstart'), '0.7');
  assert.equal(f(['--drawingonly', '1', '--inkhue', 'source']).get('--inkhue'), undefined);
});
