import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { kitNames, brushFor, strokesOf, resolveCatalogue, namesCatalogue, catalogueTables, writeCatalogueBook, readCatalogue, missingForms, CATALOGUE_SCHEMA } from './l4b-catalogue.mjs';

const sheet = { widthMm: 100, heightMm: 80 };
const cat = {
  schema: CATALOGUE_SCHEMA, source: { path: '/somewhere/private/original.jpg', sha256: 'abc' }, sheet: { width_mm: 100, height_mm: 80 },
  regions: [{ id: 'r1', level: 1, parent: null, polygon: [[5, 5], [60, 5], [60, 50], [5, 50]], holes: [[[20, 20], [30, 20], [30, 30], [20, 30]]], area_mm2: 2375, mean_rgb: [120, 130, 140], mean_lab: [53, -2, -7] }],
  reserves: [{ id: 'w1', kind: 'paper', polygon: [[70, 10], [90, 10], [90, 30], [70, 30]], holes: [], area_mm2: 400, mean_rgb: [250, 250, 250], mean_lab: [98, 0, 0] }],
  marks: [
    { id: 'm1', kind: 'ridge', polarity: 'dark', path: [[10, 60], [40, 60], [90, 62]], width_mm: 2, length_mm: 80, rgb: [30, 30, 30], surround_rgb: [200, 200, 200], contrast_de: 60, salience: 0.9 },
    { id: 'm2', kind: 'spot', polarity: 'dark', center: [50, 70], width_mm: 1.5, length_mm: 1.5, rgb: [30, 30, 30], surround_rgb: [200, 200, 200], contrast_de: 60, salience: 0.5 },
    { id: 'm3', kind: 'edge', polarity: 'dark', path: [[10, 72], [30, 72]], width_mm: 0.8, length_mm: 20, rgb: [60, 60, 60], surround_rgb: [200, 200, 200], contrast_de: 40, salience: 0.05, dark_side: 'left' },
  ],
  drawing: [{ id: 'd1', path: [[5, 5], [60, 5]], softness_mm: 0.6, length_mm: 55, contrast_de: 30, dark_side: 'right', salience: 0.4 }],
};

test('a mark is written with the script\'s own round of the width it needs, or one added for it', () => {
  const { names, added } = kitNames({ rigger: { shape: 'round', widthMm: 1.2 }, r3: { shape: 'round', widthMm: 3 }, f5: { shape: 'flat', widthMm: 5 } });
  assert.equal(names[1.2], 'rigger'); assert.equal(names[3], 'r3'); assert.equal(names[5], 'mark5'); assert.deepEqual(added.mark5, { shape: 'round', widthMm: 5 });
  const b = brushFor(2); assert.equal(b.brushMm, 1.2); assert.equal(b.passes, 2);
  const strokes = strokesOf(cat.marks[0], sheet, names);
  assert.equal(strokes.length, 4, 'two side by side, each cut once at 70 mm');
  for (const s of strokes) { assert.equal(s.brush, 'rigger'); for (const [x, y, p] of s.points) assert.ok(x >= 0 && x <= 100 && y >= 0 && y <= 80 && p > 0 && p <= 1); }
  assert.equal(strokesOf(cat.marks[1], sheet, names).every(s => s.points.length === 2), true);
});

test('catalogue ids in a script become millimetres and the script given is not altered', () => {
  const raw = { brushes: { rigger: { shape: 'round', widthMm: 1.2 } }, lights: [{ shapes: ['w1'], why: 'paper' }], passages: [
    { id: 'a', kind: 'wash', shapes: ['r1', 4], reserve: ['w1'] },
    { id: 'b', kind: 'strokes', brush: 'rigger', marks: ['m1', 'm2', 'd1'], strokes: [{ along: 'm3', brush: 'rigger', pressure: 'light' }] },
    { id: 'c', kind: 'wash', region: [[0, 0], [1, 0], [1, 1]] }] };
  const before = JSON.stringify(raw);
  assert.equal(namesCatalogue(raw), true);
  const out = resolveCatalogue(raw, cat, { sheet });
  assert.equal(JSON.stringify(raw), before);
  const [a, b, c] = out.passages;
  assert.deepEqual(a.regions, [cat.regions[0].polygon]); assert.deepEqual(a.shapes, [4]); assert.equal(a.reserve, undefined);
  assert.deepEqual(a.reserveRegions, [cat.regions[0].holes[0], cat.reserves[0].polygon]);
  assert.equal(b.marks, undefined); assert.ok(b.strokes.length >= 6);
  assert.deepEqual(b.strokes[0].points[0].length, 2, 'the author\'s own pressure stands on an "along" stroke'); assert.equal(b.strokes[0].pressure, 'light');
  assert.ok(b.strokes.slice(1).every(s => s.brush && s.points.every(q => q.length === 3)));
  assert.deepEqual(c, raw.passages[2]);
  assert.deepEqual(out.lights, [{ why: 'paper', region: cat.reserves[0].polygon }]);
  assert.ok(Object.keys(out.brushes).every(k => k === 'rigger' || /^mark\d/.test(k)));
  assert.throws(() => resolveCatalogue({ passages: [{ id: 'z', kind: 'strokes', marks: ['m99'] }] }, cat, { sheet }), /passage z: there is no "m99"/);
  assert.throws(() => resolveCatalogue({ passages: [{ id: 'z', kind: 'strokes', marks: ['r1'] }] }, cat, { sheet }), /"r1" is a region/);
  assert.throws(() => resolveCatalogue({ passages: [{ id: 'z', kind: 'wash', shapes: ['m1'] }] }, cat, { sheet }), /"m1" is a mark/);
  assert.throws(() => resolveCatalogue({ passages: [{ id: 'z', kind: 'wash', marks: ['m1'] }] }, cat, { sheet }), /"marks" are written strokes/);
  const plain = { passages: [{ id: 'p', kind: 'wash', shapes: [1, 2] }] };
  assert.equal(resolveCatalogue(plain, cat, { sheet }), plain, 'a script that names no id is returned as it is');
});

test('the book holds the tables and no path of this machine', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'l4b-cat-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'from', 'overlays'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'from', 'catalogue.json'), JSON.stringify(cat)); fs.writeFileSync(path.join(dir, 'from', 'overlays', 'regions_1.jpg'), 'x'); fs.writeFileSync(path.join(dir, 'from', 'flat_1.png'), 'x');
  assert.equal(readCatalogue(path.join(dir, 'from'), 'other'), null);
  const names = writeCatalogueBook(path.join(dir, 'from'), path.join(dir, 'book'), readCatalogue(path.join(dir, 'from'), 'abc'));
  assert.deepEqual(names, ['catalogue.json', 'regions.csv', 'reserves.csv', 'marks.csv', 'drawing.csv', 'flat_1.png', 'overlays/regions_1.jpg']);
  assert.doesNotMatch(fs.readFileSync(path.join(dir, 'book', 'catalogue.json'), 'utf8'), /somewhere\/private/);
  assert.match(catalogueTables(cat).marks, /^id,kind,polarity,x,y,[^\n]*\nm1,ridge,dark,40,60,80,2,#1e1e1e,#c8c8c8,60,0\.9,\n/);
});

test('a proof without a mark lists it missing by id and place; the original itself lacks nothing', async () => {
  const w = 400, h = 320, k = 4;
  const svg = withMarks => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="#c8c8c8"/><rect x="20" y="20" width="220" height="180" fill="#78828c"/><rect x="280" y="40" width="80" height="80" fill="#fafafa"/>${withMarks ? `<polyline points="${cat.marks[0].path.map(([x, y]) => `${x * k},${y * k}`).join(' ')}" fill="none" stroke="#1e1e1e" stroke-width="${2 * k}"/><circle cx="200" cy="280" r="3" fill="#1e1e1e"/>` : ''}</svg>`);
  const original = await sharp(svg(true)).png().toBuffer(), bare = await sharp(svg(false)).png().toBuffer();
  const same = await missingForms({ catalogue: cat, proof: original, original });
  assert.equal(same.data.marks.missing, 0); assert.equal(same.data.marks.present, 2); assert.equal(same.data.regions.length, 0); assert.equal(same.data.reserves.length, 0);
  const lacks = await missingForms({ catalogue: cat, proof: bare, original });
  assert.deepEqual(lacks.data.marks.list.map(m => [m.id, m.state]), [['m1', 'missing'], ['m2', 'missing']]);
  assert.match(lacks.text, /m1 +missing dark ridge at 40, 60, 80 mm long, 2 mm wide/);
  const covered = await missingForms({ catalogue: cat, proof: await sharp({ create: { width: w, height: h, channels: 3, background: '#787878' } }).png().toBuffer(), original });
  assert.deepEqual(covered.data.reserves.map(r => r.id), ['w1']);
  assert.match(covered.text, /w1 +box 70, 10, 90, 30, 400 mm2: [\d.]+ L darker than the original/);
});
