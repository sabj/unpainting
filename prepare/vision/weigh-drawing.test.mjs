import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { weigh, chain, ringOf, weighedStem, planWeighed, writeWeighed, overlayWith, measuredOf, isFrameBorderStroke } from './weigh-drawing.mjs';
import { decideLine, sourceLine } from '../../harness/line-decision.mjs';

// a 120 x 90 mm sheet: at 1200 px across a mm is 10 px, so a 10 mm stroke is 100 px and the picture 1200 x 900 px
const line = (seq, mm, over = {}) => ({ seq, part: 'inner', medium: 'graphite', fitDark: 0.5, dark: 0.5, path: [[0, 5], [mm, 5]], widths:[.3,.3], outline:[[[0,4.85],[mm,4.85],[mm,5.15],[0,5.15]]], ...over });
const doc = () => ({ medium: 'pencil', sheetMm: 120, heightMm: 90, mediumMap: { keep: 'pencil at 1 of the fitted darkness (fills 0.5)' }, strokes: [
  line(0, 10), line(1, 30, { fitDark: 0.4 }), line(2, 20), line(3, 1), line(4, 40, { drop: true }), line(5, 30, { part: 'tone' }), line(6, 25, { medium: 'ink', fitDark: undefined, dark: 0.8 })] });
const G = { sheetMm: 120, heightMm: 90 };

test('weighed stems keep the style before the version', () => {
  assert.equal(weighedStem('a-std-layin-v3'), 'a-std-layin-asdrawn-052-v1');
  assert.equal(weighedStem('mittens-std-layin-v2'), 'mittens-std-layin-v2-asdrawn-052-v1');
});

test('weighing keeps every stroke supported by the drawing study without budget or rank cuts, retaining tags, borders and sub-tip specks', () => {
  const d = { kind: 'pencil', share: 0.5, density: 0.5, inkProfile: null, why: [] };
  const before = JSON.stringify(doc()), w = weigh(doc(), d, G);
  assert.equal(JSON.stringify(doc()), before);
  // Geometry is retained independently of the optical fit, including drop/tone tags.
  assert.deepEqual(w.strokes.map(s => s.seq), [0, 1, 2, 3, 4, 5, 6], 'every submitted stroke survives regardless of tags or density');
  assert.equal(w.strokes[1].dark, 0.2); assert.equal(w.strokes.find(s => s.seq === 6).dark, 0.4, 'an ink stroke without a fitted darkness is weighed from the darkness it was drawn at');
  assert.ok(w.strokes.every(s => s.medium === 'graphite'));
  assert.equal(w.weighed.share, 0.5); assert.match(w.chosen, /as drawn/, 'a chosen drawing is laid exactly as it stands');
  assert.throws(() => weigh(doc(), decideLine(sourceLine({ value: 'none' }, {})), G), /no line/);
  assert.equal(weigh({ ...doc(), strokes: [line(0, 0.05)] }, d, G).strokes.length, 1);
});

test('a pen-over-pencil drawing preserves graphite strokes as graphite and ink strokes as ink, calibrating ink to source contrast', () => {
  const d = decideLine(sourceLine({ value: 'ink', strength: 'visible', lineColour: 'brown' }, { density: 0.075, contrast: 13 }));
  const w = weigh(doc(), d, G);
  assert.equal(w.medium, 'ink');
  const inkStrokes = w.strokes.filter(s => s.medium === 'ink');
  const graphiteStrokes = w.strokes.filter(s => s.medium === 'graphite');
  assert.deepEqual(inkStrokes.map(s => s.seq), [6], 'ink stroke stays ink');
  assert.deepEqual(graphiteStrokes.map(s => s.seq), [0, 1, 2, 3, 4, 5], 'graphite strokes stay graphite and are not dropped or retagged as ink');
  assert.ok(graphiteStrokes.every(s => s.dark <= 0.40 + 1e-9), 'graphite lay-in stays restrained');
  assert.ok(Math.abs(w.weighed.strength.predictedContrast - 13) < .01);
});

test('stems are planned for sources with a line, written as new files, never over existing ones, and pinned with the measured line in the overlay', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weigh-'));
  try {
    const put = (n, v) => fs.writeFileSync(path.join(dir, n), JSON.stringify(v));
    put('a-std-layin-v2-vectors.json', doc()); put('a-std-layin-v2-lines.json', { lines: [1] });
    const subjects = [{ id: 'a', class: { value: 'pencil', strength: 'faint', lineColour: 'grey' }, source: { px: [1200, 900] }, inputs: { drawingVectors: { stem: 'a-std-layin-v2' } } },
      { id: 'b', class: { value: 'none' }, source: { px: [1200, 900] }, inputs: { drawingVectors: { stem: 'a-std-layin-v2' } } }];
    const measures = { a: { density: 0.125, contrast: 16, penDensity: 0.4 }, b: { density: 0.2, contrast: 12, penDensity: 0.1 } };
    const items = planWeighed(subjects, dir, measures);
    assert.deepEqual(items.map(i => [i.ids, i.to]), [[['a'], 'a-std-layin-v2-asdrawn-052-v1']], 'a source with no line has no stem');
    assert.throws(() => planWeighed(subjects, dir, { b: measures.b }), /has not been measured/);
    writeWeighed(items);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'a-std-layin-v2-asdrawn-052-v1-lines.json'), 'utf8')), { lines: [1] });
    assert.throws(() => writeWeighed(items), /already exists/);
    const ov = overlayWith({ drawings: [] }, subjects, dir, measures);
    assert.deepEqual(ov.drawings.map(o => [o.id, o.drawn?.stem, o.drawn?.share, o.line.value]), [['a', 'a-std-layin-v2-asdrawn-052-v1', 1, 'pencil'], ['b', undefined, undefined, 'none']]);
    assert.ok(ov.drawings[0].drawn.files.every(f => /^[0-9a-f]{64}$/.test(f.sha256)));
    assert.deepEqual(measuredOf({ measurements: { line_density: 5, line_contrast: 9, pen_density: 3 } }), { density: 5, contrast: 9, penDensity: 3 });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('fitted fragments of one line are joined into the continuous line, ends within the gap and directions agreeing, in either orientation; others are left', () => {
  const mk = (seq, pts, medium = 'ink') => ({ seq, medium, dark: 0.5, path: pts, widths: pts.map(() => 0.3) });
  const j = chain([mk(0, [[0, 0], [2.5, 0], [5, 0]]), mk(1, [[10, 0.1], [8, 0.1], [6, 0.1]]), mk(2, [[11, 0], [13, 0], [15, 0]]), mk(3, [[0, 20], [5, 20]]), mk(4, [[5.5, 0], [5.5, 5]]), mk(5, [[0.5, -2], [2.5, -2]], 'graphite')]);
  const line = j.find(s => s.seq === 0);
  assert.deepEqual(line.path.map(p => p[0]), [0, 2.5, 5, 6, 8, 10, 11, 13, 15], 'three fragments, one of them given backwards, are one stroke');
  assert.equal(line.joinedFrom, 3); assert.equal(line.outline.length, 1);
  assert.deepEqual(j.map(s => s.seq).sort(), [0, 3, 4, 5], 'a stroke turning away, one far off and one of another medium stay apart');
  assert.equal(ringOf([[0, 0], [10, 0]], [1, 1]).length, 4);
});

test('a prepared pen drawing keeps both graphite lay-in (as graphite) and ink lines/fills (as ink), retaining drop and tone geometry', () => {
  const drawing = { ...doc(), medium: 'ink', strokes: [
    line(0, 30, { medium: 'ink' }),
    line(1, 30, { medium: 'graphite', dark: 0.12, fitDark: 0.85 }),
    line(2, 1, { medium: 'ink', part: 'fill', fill: true, path: undefined }),
    line(3, 1, { medium: 'ink', part: 'fill', path: undefined }),
    line(4, 30, { medium: 'ink', part: 'tone' }),
    line(5, 1, { medium: 'ink', part: 'fill', fill: true, drop: true }),
    line(6, 1, { medium: 'graphite', part: 'fill', fill: true, dark: 0.15, fitDark: 0.7 })
  ] };
  const before = JSON.stringify(drawing), decision = { kind: 'ink', share: 1, density: 0, why: [] };
  const all = weigh(drawing, decision, G);
  assert.deepEqual(all.strokes.map(s => s.seq), [0, 1, 2, 3, 4, 5, 6], 'graphite lay-in and ink lines/fills all survive without a density budget');
  assert.equal(all.strokes.find(s => s.seq === 0).medium, 'ink');
  assert.equal(all.strokes.find(s => s.seq === 1).medium, 'graphite');
  assert.equal(all.strokes.find(s => s.seq === 1).dark, 0.12, 'graphite lay-in keeps its restrained darkness rather than unattenuated fitDark');
  assert.equal(all.strokes.find(s => s.seq === 6).medium, 'graphite');
  assert.equal(JSON.stringify(drawing), before);
});

test('small positive doses and fitted fragment darkness are not rounded to zero', () => {
  const decision = { kind: 'pencil', share: 1e-8, density: 100, why: [] };
  const result = weigh(doc(), decision, G);
  assert.ok(result.strokes.every(s => s.dark > 0 && s.dark < 1e-4));
  const joined = chain([line(0, 10, { dark: 1e-8, fitDark: 1e-8 }), line(1, 20, { dark: 1e-8, fitDark: 1e-8, path: [[10.1, 5], [20, 5]] })]);
  assert.equal(joined.length, 1); assert.ok(joined[0].dark > 0); assert.ok(joined[0].fitDark > 0);
});


test('part: fill strokes without fill: true are protected from chain joining and retained alongside short ink lines (no budget drop)', () => {
  const fillStroke = { seq: 566, part: 'fill', medium: 'ink', fitDark: 0.7, dark: 0.7, path: [[10, 5], [11.2, 5]], widths: [0.4, 0.4], outline: [[[10, 4.8], [11.2, 4.8], [11.2, 5.2], [10, 5.2]]] };
  const smallStroke = { seq: 589, part: 'small', medium: 'ink', fitDark: 0.5, dark: 0.5, path: [[11.6, 5], [13.2, 5]], widths: [0.3, 0.3], outline: [[[11.6, 4.85], [13.2, 4.85], [13.2, 5.15], [11.6, 5.15]]] };
  const joined = chain([smallStroke, fillStroke]);
  assert.equal(joined.length, 2, 'part: fill stroke must not join an adjacent small stroke');
  const keptFill = joined.find(s => s.seq === 566);
  assert.equal(keptFill.part, 'fill');
  assert.equal(keptFill.joinedFrom, undefined);
  assert.deepEqual(keptFill.outline, fillStroke.outline);
  const drawing = { ...doc(), medium: 'ink', strokes: [smallStroke, fillStroke] };
  const weighed = weigh(drawing, { kind: 'ink', share: 1, density: 0, why: [] }, G);
  assert.deepEqual(weighed.strokes.map(s => s.seq), [589, 566], 'both short line (>= 0.12 mm nib) and part: fill survive with no density budget cut');
});

test('weigh does not throw before native subcell solve when coarse prep falls short, while still refusing impossible contrast', () => {
  const thin = (sheetMm, heightMm) => ({
    medium: 'pencil', sheetMm, heightMm,
    strokes: [{ seq: 0, part: 'outline', medium: 'graphite', fitDark: 0.5, dark: 0.5, drawn: 'path', path: [[10, 45], [110, 45]], widths: [0.05, 0.05], outline: [[[10, 44.975], [110, 44.975], [110, 45.025], [10, 45.025]]] }],
  });
  const decision = { kind: 'pencil', contrast: 25, density: 10, share: 1, why: [] };
  const w120 = weigh(thin(120, 90), decision, { sheetMm: 120, heightMm: 90 });
  assert.ok(Math.abs(w120.weighed.strength.predictedContrast - 25) < 0.01, '120x90 mm 0.05 mm graphite reaches 25 L* with subcell-width compensation');
  assert.ok(w120.weighed.share > 1 && w120.weighed.share < 1.3);
  const w400 = weigh(thin(400, 300), decision, { sheetMm: 400, heightMm: 300 });
  assert.equal(w400.weighed.contrast, 25, 'coarse prep defers to native solve instead of throwing prematurely');
  assert.equal(w400.weighed.strength.deferred, true);
  assert.throws(() => weigh(thin(120, 90), { ...decision, contrast: 90 }, { sheetMm: 120, heightMm: 90 }), /cannot be resolved/);
});

test('frame detection is preparation evidence; weighing preserves submitted edge-parallel lines', () => {
  const W = 300, H = 200;
  const topBorder = { seq: 0, part: 'inner', medium: 'graphite', fitDark: 0.25, dark: 0.25, path: [[6, 5], [294, 6]], widths: [0.3, 0.3], outline: [[[6, 4.85], [294, 5.85], [294, 6.15], [6, 5.15]]] };
  const rightBorder = { seq: 1, part: 'inner', medium: 'graphite', fitDark: 0.25, dark: 0.25, path: [[293, 12], [294, 185]], widths: [0.3, 0.3], outline: [[[292.85, 12], [293.85, 185], [294.15, 185], [293.15, 12]]] };
  const oobSpan = { seq: 2, part: 'small', medium: 'graphite', fitDark: 0.25, dark: 0.25, path: [[-1.5, 40], [301.5, 52]], widths: [0.2, 0.2], outline: [[[-1.5, 39.9], [301.5, 51.9], [301.5, 52.1], [-1.5, 40.1]]] };
  const realLine = { seq: 3, part: 'outline', medium: 'graphite', fitDark: 0.2, dark: 0.2, path: [[80, 60], [180, 90]], widths: [0.3, 0.3], outline: [[[80, 59.85], [180, 89.85], [180, 90.15], [80, 60.15]]] };
  assert.equal(isFrameBorderStroke(topBorder, W, H), true);
  assert.equal(isFrameBorderStroke(rightBorder, W, H), true);
  assert.equal(isFrameBorderStroke(oobSpan, W, H), true);
  assert.equal(isFrameBorderStroke(realLine, W, H), false);

  const d = decideLine(sourceLine({ value: 'pencil', strength: 'faint', lineColour: 'grey' }, { density: 20, contrast: 12 }));
  const weighed = weigh({ medium: 'pencil', sheetMm: W, heightMm: H, strokes: [topBorder, rightBorder, oobSpan, realLine] }, d, { sheetMm: W, heightMm: H });
  assert.deepEqual(weighed.strokes.map(s => s.seq), [0, 1, 2, 3], 'frame detection alone cannot authorise removing submitted geometry');
  assert.ok(weighed.weighed.share <= d.maxShare + 1e-9, `faint pencil share must stay restrained <= ${d.maxShare}, got ${weighed.weighed.share}`);
  assert.ok(weighed.strokes.every(s => s.dark <= d.darkCap + 1e-9), `faint pencil dark must stay <= ${d.darkCap}`);
});

test('nib width imposes no length floor on short lines, texture or hatching', () => {
  const speck = { seq: 9, part: 'small', medium: 'ink', fitDark: 0.85, dark: 0.85, path: [[40, 40], [40.05, 40]], widths: [0.1, 0.1], outline: [[[40, 39.95], [40.05, 39.95], [40.05, 40.05], [40, 40.05]]] };
  const shortInk = { seq: 0, part: 'small', medium: 'ink', fitDark: 0.85, dark: 0.85, path: [[40, 40], [40.4, 40]], widths: [0.25, 0.25], outline: [[[40, 39.875], [40.4, 39.875], [40.4, 40.125], [40, 40.125]]] };
  const longInk = { seq: 1, part: 'outline', medium: 'ink', fitDark: 0.6, dark: 0.6, path: [[20, 20], [50, 20]], widths: [0.25, 0.25], outline: [[[20, 19.875], [50, 19.875], [50, 20.125], [20, 20.125]]] };
  const dInk = decideLine(sourceLine({ value: 'ink', strength: 'visible', lineColour: 'brown' }, { density: 5, contrast: 15 }));
  const wInk = weigh({ medium: 'ink', sheetMm: 120, heightMm: 90, strokes: [speck, shortInk, longInk] }, dInk, G);
  assert.deepEqual(wInk.strokes.map(s => s.seq), [9, 0, 1], 'both the 0.05 mm speck and the short ink line retain their geometry');

  const tex = line(0, 30, { part: 'texture', fitDark: 0.4 });
  const hatch = line(1, 30, { part: 'hatch', fitDark: 0.4 });
  const contour = line(2, 30, { part: 'outline', fitDark: 0.3 });
  const shortPen = line(3, 0.5, { part: 'small', fitDark: 0.4 });
  const dPen = decideLine(sourceLine({ value: 'pencil', strength: 'faint', lineColour: 'grey' }, { density: 10, contrast: 10 }));
  const wPen = weigh({ medium: 'pencil', sheetMm: 120, heightMm: 90, strokes: [tex, hatch, contour, shortPen] }, dPen, G);
  assert.deepEqual(wPen.strokes.map(s => s.seq), [0, 1, 2, 3], 'supported pencil texture, hatch, contour and 0.5 mm short strokes all survive');
});

test('retention: preparation preserves dots, sub-nib lines, pale fits, tags and edge-parallel paths', () => {
  const strokes = [
    line(0, 0, { path: [[10, 10]], widths: [.12], outline: undefined }),
    line(1, .01), line(2, 3, { drop: true }), line(3, 2, { part: 'tone' }),
    line(4, 20, { fitDark: 0, dark: .1 }),
    line(5, 80, { path: [[1, 1], [81, 1]] }),
  ];
  for (const share of [0, .5]) {
    const out = weigh({ strokes }, { kind: 'ink', share, why: [] }, G);
    assert.deepEqual(out.strokes.map(s => s.path), strokes.map(s => s.path));
    assert.equal(out.weighed.kept, strokes.length);
    if (share > 0) assert.ok(out.strokes.every(s => s.dark > 0));
  }
});
