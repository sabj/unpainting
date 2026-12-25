import test from 'node:test';
import assert from 'node:assert/strict';
import { monoPaints, monoAt } from './mono-mix.mjs';
import { BOX, boxPigment } from '../../palette/box.mjs';
import { filmLab } from '../washes/puddles.mjs';
import { labOf } from '../../palette/colour.mjs';
import { renderLayers } from '../../physics/km.mjs';
// the sRGB of a flat film of these amounts over the paper
const film = amounts => Array.from(renderLayers([pigments.map((_, j) => Float32Array.of(amounts[j] ?? 0))], pigments.map(q => ({ K: q.K, S: q.S ?? [0, 0, 0] })), Uint8ClampedArray.from(PAPER), 1, 1));

const PAPER = [252, 251, 248], keys = ['ultramarine', 'sienna', 'sapgreen', 'rose'], pigments = keys.map(key => boxPigment(BOX.find(p => p.key === key)));
// a w x h picture in bands of the given sRGB colours
const bands = (colours, w = 96, h = 64) => { const rgb = new Uint8ClampedArray(w * h * 3); for (let i = 0; i < w * h; i++) rgb.set(colours[Math.floor((i % w) * colours.length / w)], i * 3); return { rgb, w, h }; };

test('a brown wash drawing is near-monochrome: one or two of the palette\'s paints, mixed at each value as the subject is', () => {
  const browns = [0.3, 0.8, 1.6, 3, 5].map(t => film([0.1 * t, 0.9 * t])), { rgb, w, h } = bands(browns);
  const m = monoPaints(rgb, w, h, pigments, PAPER);
  assert.ok(m.mono, m.note);
  assert.ok(m.pigments.includes(1), `burnt sienna in ${m.pigments}`);
  const mix = monoAt(m, 50);
  assert.equal(mix.length, pigments.length); assert.ok(Math.abs(mix.reduce((a, v) => a + v, 0) - 1) < 1e-9);
  // its film at some strength is a brown: warm (b* > a* > 0), not the blue-grey a drifted study would pick
  const lab = filmLab(mix.map(v => v * 2), pigments, PAPER); assert.ok(lab[2] > 5 && lab[1] > 0, lab.join(' '));
});

test('a picture in several hues is not near-monochrome', () => {
  const { rgb, w, h } = bands([[200, 60, 60], [60, 90, 200], [80, 160, 70], [230, 210, 120]]);
  const m = monoPaints(rgb, w, h, pigments, PAPER);
  assert.equal(m.mono, false, m.note);
  assert.ok(labOf([200, 60, 60], 0, PAPER)[1] > 30);
});

test('a sepia drawing on a cream sheet is read against its own sheet: its brown paints, not the cream\'s yellow', () => {
  const box = ['hansa', 'rawsienna', 'lampblack', 'ultramarine', 'rose', 'sienna'].map(key => ({ ...boxPigment(BOX.find(p => p.key === key)), name: key }));
  const CREAM = [248, 245, 216], on = (amounts, paper) => Array.from(renderLayers([box.map((_, j) => Float32Array.of(amounts[j] ?? 0))], box.map(q => ({ K: q.K, S: q.S ?? [0, 0, 0] })), Uint8ClampedArray.from(paper), 1, 1));
  // lamp black and raw sienna, one to one, in five strengths, with the cream sheet round them (Tiepolo's Bacchus)
  const browns = [0.15, 0.35, 0.7, 1.2, 2].map(t => on([0, 0.5 * t, 0.5 * t], CREAM)), w = 120, h = 80, rgb = new Uint8ClampedArray(w * h * 3);
  for (let i = 0; i < w * h; i++) { const x = i % w, y = (i / w) | 0; rgb.set(x < 20 || x >= 100 || y < 10 || y >= 70 ? CREAM : browns[Math.floor((x - 20) * browns.length / 80)], i * 3); }
  // painted on a white sheet, it is still read against its own cream
  const m = monoPaints(rgb, w, h, box, PAPER);
  assert.ok(m.mono, m.note);
  assert.deepEqual([...m.pigments].sort(), [1, 2], m.note);
  assert.match(m.note, /own sheet 248\/245\/216/);
  // and its mix at a middle value is a brown on the white sheet: warm, b* over a*, no yellow of hansa in it
  const mix = monoAt(m, 60), lab = filmLab(mix.map(v => v * 1.5), box, PAPER);
  assert.equal(mix[0], 0); assert.ok(lab[2] > lab[1] && lab[1] > 0, lab.join(' '));
});

test('a picture with no paper in it is read against the sheet it is painted on', () => {
  // every cell a mid colour: no bright region large enough to be paper
  const w = 96, h = 64, rgb = new Uint8ClampedArray(w * h * 3);
  for (let i = 0; i < w * h; i++) rgb.set(i % 2 ? [150, 110, 80] : [140, 100, 70], i * 3);
  assert.match(monoPaints(rgb, w, h, pigments, PAPER).note, /no paper shows in the subject/);
});

test('warm washes beside greys of the same value are not near-monochrome: a pair mixed by value alone would paint both one colour', () => {
  const box = ['rawsienna', 'ultramarine', 'rose', 'hansa'].map(key => ({ ...boxPigment(BOX.find(p => p.key === key)), name: key }));
  const on = (blue, t) => Array.from(renderLayers([box.map((_, j) => Float32Array.of([(1 - blue) * t, blue * t][j] ?? 0))], box.map(q => ({ K: q.K, S: q.S ?? [0, 0, 0] })), Uint8ClampedArray.from(PAPER), 1, 1));
  // raw sienna washes from pale to deep, and greys of raw sienna and ultramarine as light as the middle washes: both paints
  // reach every colour, and no paper shows (a toned landscape painted to the edge)
  const { rgb, w, h } = bands([on(0.15, 0.75), on(0.15, 1), on(0.15, 1.6), on(0.15, 2.2), on(0.5, 0.9), on(0.5, 1.45)]);
  const m = monoPaints(rgb, w, h, box, PAPER);
  assert.equal(m.mono, false, m.note);
  assert.match(m.note, /two colours of one value/);
  // the washes alone are near-monochrome
  const alone = bands([on(0.15, 0.75), on(0.15, 1), on(0.15, 1.6), on(0.15, 2.2)]);
  assert.ok(monoPaints(alone.rgb, alone.w, alone.h, box, PAPER).mono);
});

test('a near-grey brown is not given to a pair whose small miss is another hue', () => {
  const paint = key => ({ ...boxPigment(BOX.find(p => p.key === key)), name: key }), CREAM = [242, 231, 208], ink = [paint('lampblack'), paint('rawsienna')];
  const on = t => Array.from(renderLayers([[.72 * t, .28 * t].map(v => Float32Array.of(v))], ink.map(q => ({ K: q.K, S: q.S ?? [0, 0, 0] })), Uint8ClampedArray.from(CREAM), 1, 1));
  const browns = [.2, .45, .8, 1.3, 2].map(on), w = 120, h = 80, rgb = new Uint8ClampedArray(w * h * 3);
  for (let i = 0; i < w * h; i++) { const x = i % w, y = (i / w) | 0; rgb.set(x < 20 || x >= 100 || y < 10 || y >= 70 ? CREAM : browns[Math.floor((x - 20) * browns.length / 80)], i * 3); }
  const read = keys => monoPaints(rgb, w, h, keys.map(paint), PAPER);
  assert.ok(read(['lampblack', 'rawsienna', 'phthalogreen']).mono, 'its own two paints are a pair for it');
  // phthalo green and burnt sienna come within 5.6 of it: on colours of chroma 7 that is a green
  const green = read(['phthalogreen', 'sienna', 'cadyellow']);
  assert.equal(green.mono, false, green.note);
  assert.match(green.note, /best 5\.\d a\*b\* off/);
  // with an earth and a blue in the box too, three paints in one puddle reach it
  const three = read(['phthalogreen', 'rawsienna', 'sienna', 'ultramarine']);
  assert.ok(three.mono, three.note); assert.equal(three.pigments.length, 3, three.note); assert.ok(three.fit < 2, three.note);
  for (const L of [35, 60, 85]) { const mix = monoAt(three, L); assert.ok(Math.abs(mix.reduce((a, v) => a + v, 0) - 1) < 1e-9); assert.equal(mix.filter(v => v > 0).length, 3); }
});
