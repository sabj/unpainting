// The brief (BRIEF.md, brief.mjs): every placeholder filled, the same text at every level outside the marked level
// block (the painting tips one labelled block in it), and its one example passage a passage the parser takes, with every option it shows reaching the painter.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { briefFor, levelBlock, levelData, withoutLevel, briefRecord, sessionBrief, BRIEF_FILE, BRIEF_VERSION } from './brief.mjs';
import os from 'node:os';
import sharp from 'sharp';
import { checkAuthored } from './author.mjs';
import { resolveNumbered } from './study-shapes.mjs';
import { passageStrokes } from '../src/planner/script/script-washes.mjs';
import { BOX } from '../src/palette/box.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const brushes = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/planner/config/brushes.json'), 'utf8')).brushes, sheet = { widthMm: 200, heightMm: 150 };
const pic = (name, label) => ({ name, label, what: 'what it is.', px: [1200, 900], pxPerMm: 5.6 });
const brief = (given, data = '') => briefFor({ sheet, brushes, paints: BOX, paintsMost: 14, looksMost: 3, wallMinutes: 60, given, data });

test('brief 13 develops landmarks across stages and states the admitted process and detail-look contract', () => {
  const text = brief(levelBlock({ level: 'L2', pictures: [] })).text;
  assert.equal(BRIEF_VERSION, 'brief 13');
  assert.match(text, /Stage 3 — connected mid-values[\s\S]*sockets, the nose plane, major architectural shadows, and hand\/figure\s+silhouettes/);
  assert.match(text, /Stage 4 — local dried glazes[\s\S]*lids, mouth, fingers, windows/);
  assert.match(text, /Stage 5 — selected crisp accents[\s\S]*rigger accents, rigging, whiskers, or hatching/);
  assert.match(text, /Reserve catchlights and crisp paper-white highlights from the opening wash/);
  assert.match(text, /Flooded-bed attainment is measured, not guaranteed/);
  assert.match(text, /actual bed and downgrade must be reported/);
  assert.match(text, /narrowest belly is 1\.2 mm[\s\S]*pressure-dependent\s+0\.4–0\.5 mm point/);
  assert.equal(brushes.rigger.width_mm, 1.2); assert.ok(brushes.rigger.point_width_mm >= 0.4 && brushes.rigger.point_width_mm <= 0.5);
  assert.match(text, /protected edges retain crisp paper-white lights; only explicitly softened/);
  assert.match(text, /Repeating `done`, a failed crop, or clock\s+expiry cannot satisfy/);
  assert.match(text, /current script and drawing through its final stage/);
  assert.match(text, /native size and returned as a zoomed millimetre crop/);
  assert.doesNotMatch(text, /one seamless|band of every reserve|always.*glossy|say done again/);
  assert.doesNotMatch(text, /\bdryFirst\b|what, why, glaze|One side alone cannot be softened/);
  assert.match(text, /- `glaze: \[i, n\]`: recorded as glaze i of n;/);
  assert.match(text, /kind       "wash" \| "strokes" \| "touches" \| "lines" \| "erase" \| "lift" \| "blot"/);
  assert.match(text, /`kind: "blot"` presses a crumpled tissue on the wash just laid, while it is still wet/);
  assert.match(text, /`kind: "lift"` sweeps a clean damp brush over the paint/);
  assert.doesNotMatch(text, /Lifting paint out: not available/);
  assert.match(text, /soften\s+"top" \| "bottom" \| "left" \| "right"/);
  assert.match(text, /Use `soften` only with a mixed edge/);
  // Technique contract (#16) and #24 wording blockers: 1:1 source scale, no "more strokes = better", anti-speck guard, subject-neutral.
  assert.match(text, /More detail than the source[\s\S]*marks smaller than a real brush can make—is wrong/);
  assert.match(text, /thousands of specks/);
  assert.match(text, /Macro \(Stages 1–2[\s\S]*Meso \(Stages 2–3[\s\S]*Micro \(Stages 4–5/);
  assert.match(text, /2–3 zoomed native detail crops/);
  assert.match(text, /Native source views:[\s\S]*up to 9[\s\S]*up to 12 free native source zooms per try/);
  assert.match(text, /native source crop beside your dried sheet crop[\s\S]*boxArea \/ sheetArea/);
  assert.match(text, /free `see` source zooms/);
  assert.match(text, /`paint\.swatch` sets single-layer lightness on white paper and overrides\s+`paint\.dilution`/);
  assert.match(text, /Stage 1–2 underwashes stay luminous and Stage 4 marks step clearly darker/);
  assert.match(text, /re-inspect that same focal zone at native resolution\s+after editing/);
  assert.doesNotMatch(text, /Stroke count costs zero look budget|2–3 dense directional fine-stroke passages|count: 60–250/);
  assert.doesNotMatch(text, /\b(turner|mittens|bonington|prout|tiepolo|morisot|cezanne|cézanne|sargent|homer|guardi|ender|kasha|white[- ]ships)\b/i);
});

test('the brief: every placeholder filled, the same outside the level block at every level, versioned and hashed', () => {
  const l1 = brief(levelBlock({ level: 'L1', pictures: [pic('source.jpg', 'SUBJECT')], notes: ['Nothing else is given.'] }));
  const l2 = brief(levelBlock({ level: 'L2', pictures: [pic('source.jpg', 'SUBJECT'), pic('traced-shapes.jpg', 'TRACED SHAPES')], data: ['the named forms'], forms: true }), levelData([{ title: 'The named forms', text: '- 1. cat (animal)' }]));
  const l4 = brief(levelBlock({ level: 'L4', pictures: [pic('inputs/source.png', 'SUBJECT')], files: [{ name: 'resources/shapes.json', what: 'the traced shapes' }], session: { steps: 1000, reverts: 20, showCost: 0.05, seen: ['auto-result/auto-painting.png'] } }));
  for (const b of [l1, l2, l4]) { assert.doesNotMatch(b.text, /SHEET_W|KIT_LIST|LEVEL_GIVEN|LEVEL_DATA|PAINT_LIST|WALL_LINE|LOOKS_MOST/); assert.equal(b.version, BRIEF_VERSION); assert.match(b.sha256, /^[a-f0-9]{64}$/); }
  assert.equal(withoutLevel(l1.text), withoutLevel(l2.text)); assert.equal(withoutLevel(l1.text), withoutLevel(l4.text));
  assert.equal(l1.templateSha256, l4.templateSha256); assert.notEqual(l1.sha256, l2.sha256);
  assert.match(l2.text, /2\. `traced-shapes\.jpg`, TRACED SHAPES: what it is\. 1200 x 900 px, 5\.6 px per mm\./); assert.match(l2.text, /## Level data[\s\S]*1\. cat \(animal\)/);
  assert.match(l4.text, /an open session/); assert.match(l4.text, /seen\.md/); assert.match(l1.text, /`sienna`: burnt sienna/); assert.match(l1.text, /60 minutes of author time/); assert.match(l1.text, /Unless a passage says otherwise, it is laid on dry paper after everything before it has dried/);
  assert.ok(briefRecord(l1).words > 1000);
  // no advice of method in the text every level shares
  // the painting tips are one labelled block, the same at every level; no advice of method outside it
  const tips = t => /<!-- PAINTING TIPS -->[\s\S]*?<!-- END PAINTING TIPS -->/.exec(t)[0];
  assert.equal(tips(l1.text), tips(l4.text)); assert.match(tips(l1.text), /## Painting tips/); assert.ok(l1.text.indexOf('## Painting tips') > l1.text.indexOf('## Budget and rules') && l1.text.indexOf('## Painting tips') < l1.text.indexOf('## Appendix A'));
  assert.doesNotMatch(withoutLevel(l1.text).replace(tips(l1.text), ''), /usually|advice|tends to|good painters|what has worked|is for the few|read(s)? (well|badly)/i);
});

test('the example passages are passages the parser takes: wet-in-wet wash, shaped strokes, directional count strokes, touches and multi-point lines', () => {
  const text = fs.readFileSync(BRIEF_FILE, 'utf8');
  const blocks = [...text.slice(text.indexOf('## Example passages'), text.indexOf('## Budget and rules')).matchAll(/```json\n([\s\S]*?)```/g)].map(m => JSON.parse(m[1]));
  assert.equal(blocks.length, 4, 'four JSON examples in BRIEF.md');
  // Example 1: 38mm flooded mop wet-in-wet + damp into drop
  const mopScript = { format: 'painting-script 2', sheet: { widthMm: 280, heightMm: 180 }, palette: ['cerulean', 'ultramarine', 'rose', 'sienna'], brushes: { mop: { shape: 'round', widthMm: 38 }, flat: { shape: 'flat', widthMm: 25.4 } }, passages: blocks[0] };
  const checkedMop = checkAuthored(mopScript, { sheetWidthMm: 280 }).script;
  assert.equal(checkedMop.passages.length, 2);
  assert.equal(checkedMop.passages[0].paper, 'wet'); assert.equal(checkedMop.passages[1].into, 'p01'); assert.equal(checkedMop.passages[1].wait, 'damp');
  assert.ok(passageStrokes(checkedMop.passages[0], checkedMop.brushes, 1).length > 0);
  // Example 2: shaped strokes
  const example = blocks[1];
  const script = { format: 'painting-script 2', sheet, palette: ['ultramarine', 'sienna'], brushes: { r10: { shape: 'round', widthMm: 10 }, r4: { shape: 'round', widthMm: 3 } }, passages: [example] };
  const shapes = { shapes: Array.from({ length: 12 }, (_, i) => ({ n: i + 1, polygons: [[[100, 60], [110, 60], [112, 120], [102, 120]]] })) };
  assert.throws(() => checkAuthored(script, { sheetWidthMm: 200 }), /name study shapes by number/, 'without traced shapes `along` is refused');
  const resolved = resolveNumbered(script, shapes), checked = checkAuthored(resolved, { sheetWidthMm: 200 }).script, p = checked.passages[0];
  const st = passageStrokes(p, checked.brushes, 1);
  // the six-point curve kept as written, its pressure rising and falling and its speeds; the placed stroke laid as a comma of the 3 mm brush; the axis stroke with the 3 mm brush
  assert.equal(st[0].points.length, 6); assert.ok(st[0].points[2][2] > 0.8 && st[0].points[5][2] < 0.1); assert.equal(st[0].points[1][3] > 0, true); assert.equal(st[0].radiusMm, 5);
  assert.ok(st.length >= 3); assert.ok(st.slice(1).every(q => q.radiusMm <= 1.6 + 1e-9 || q.points.every(pt => pt.length >= 3)));
  assert.equal(st.at(-1).radiusMm, 1.5); assert.ok(st.at(-1).points.length >= 2);
  // Example 3: directional fine-stroke texture with count
  const dirScript = { format: 'painting-script 2', sheet, palette: ['sienna', 'umber'], brushes: { rigger: { shape: 'round', widthMm: 1.2 } }, passages: [blocks[2]] };
  const checkedDir = checkAuthored(dirScript, { sheetWidthMm: 200 }).script;
  assert.ok(passageStrokes(checkedDir.passages[0], checkedDir.brushes, 1).length >= 50);
  // Example 4: clustered touches + multi-point structural lines
  const tlScript = { format: 'painting-script 2', sheet, palette: ['sapgreen', 'umber', 'ultramarine'], brushes: { r4: { shape: 'round', widthMm: 3 }, rigger: { shape: 'round', widthMm: 1.2 } }, passages: blocks[3] };
  const checkedTL = checkAuthored(tlScript, { sheetWidthMm: 200 }).script;
  assert.ok(passageStrokes(checkedTL.passages[0], checkedTL.brushes, 1).length >= 30);
  assert.equal(passageStrokes(checkedTL.passages[1], checkedTL.brushes, 1).length, 2);
  assert.equal(checkedTL.passages[1].handling.start, undefined, 'lines example omits handling.start for closed-schema compatibility');
});

test('sessionBrief includes factual real-size/scale calibration and documents L4 region beside.png native source crops', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'session-brief-'));
  try {
    const img = await sharp({ create: { width: 100, height: 120, channels: 3, background: '#cccccc' } }).png().toBuffer();
    fs.mkdirSync(path.join(dir, 'inputs'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'inputs/source.png'), img);
    const bonSheet = { widthMm: 289.9, heightMm: 366.6 };
    const got = await sessionBrief({
      level: 'L4', packet: { dir, files: ['inputs/source.png'] }, handed: [], medium: 'pencil', studies: [],
      sheet: bonSheet, realSize: { heightCm: 18.1, widthCm: 14.3, nominal: false, part: false }, sourcePx: [1664, 2104],
      brushes, paints: BOX, paintsMost: 14, looksMost: 3, wallMinutes: 60, v: { steps: 1000, reverts: 20, showCost: 0.05 },
    });
    assert.match(got.text, /Your sheet is 2\.03× the original: a 1 mm mark of the artist's is 2\.03 mm here; the picture you are given carries detail down to about 0\.35 mm on your sheet \(5\.7 source px\/mm\)\./);
    assert.match(got.text, /looks\/N\/beside\.png[\s\S]*full-resolution source[\s\S]*1:1/);
    const l1 = briefFor({ sheet: bonSheet, brushes, paints: BOX, paintsMost: 14, looksMost: 3, wallMinutes: 60, given: levelBlock({ level: 'L1', pictures: [] }) });
    assert.equal(withoutLevel(got.text), withoutLevel(l1.text));
    // Multi-tile packet in L4 sessionBrief reports each tile's true native px/mm and mm box, and keeps shared brief identical.
    const tileImg = await sharp({ create: { width: 960, height: 1190, channels: 3, background: '#cccccc' } }).png().toBuffer();
    fs.writeFileSync(path.join(dir, 'inputs/source-tile-1.png'), tileImg);
    const tiled = await sessionBrief({
      level: 'L4',
      packet: { dir, files: ['inputs/source.png', 'inputs/source-tile-1.png'], tiles: { 'source-tile-1': { boxMm: [0, 0, 152, 190.5], px: [960, 1190], pxPerMm: 5.7, index: 1, total: 4 } } },
      handed: [], medium: 'pencil', studies: [], sheet: bonSheet,
      brushes, paints: BOX, paintsMost: 14, looksMost: 3, wallMinutes: 60, v: { steps: 1000, reverts: 20, showCost: 0.05 },
    });
    assert.match(tiled.text, /`inputs\/source-tile-1\.png`, SUBJECT TILE 1\/4: native-resolution source tile covering x 0–152, y 0–190\.5 mm[\s\S]*5\.7 px per mm\./);
    assert.match(tiled.text, /\.\/unpaint see x0,y0,x1,y1/);
    assert.equal(withoutLevel(tiled.text), withoutLevel(l1.text));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the open-book brief uses the original for fidelity and Auto for complexity', () => {
  const session = { steps: 1000, reverts: 20, wallMinutes: 60, autoBudget: {
    autoUnit: { look: 217 }, autoStrokes: 243, autoWashes: 27, maxStrokes: 486, maxGzipBytes: 9012,
  } };
  const render = openBook => levelBlock({ level: openBook ? 'L4b' : 'L4', pictures: [], session: { ...session, openBook } });
  const text = render(true);
  assert.match(text, /open-book\/original.png. as the sole target/);
  assert.match(text, /at most 486 strokes/);
  assert.doesNotMatch(text, /gzipped bytes|size guard/);
  assert.match(text, /`script\.json` has no size limit/);
  assert.match(text, /rendering unit 217/);
  assert.doesNotMatch(render(false), /open-book\/|sole target|OPEN-BOOK OPTIMIZATION|9012 gzipped/);
});
