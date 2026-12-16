// kept-thickness.mjs: on a CPU sheet the pictures are the painter's old ones (subLayer + renderLayers, renderInkProof); on a
// GPU sheet only keys, masks and the paper go to the link, and only pictures and sums come back.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makePaper } from '../../physics/paper.mjs';
import { createSheet, thickness } from '../../physics/sheet.mjs';
import { renderLayers } from '../../physics/km.mjs';
import { renderInkProof } from '../../planner/drawing/ink-res.mjs';
import { keepThickness, keepGain, dropKept, gainPicture, inkProof, planesPicture, pigmentTotals, exportKept, importKept } from './kept-thickness.mjs';

const pigments = [{ name: 'a', K: [0.8, 0.5, 0.3], S: [0.02, 0.03, 0.04] }, { name: 'b', K: [0.12, 0.45, 0.72], S: [0.03, 0.03, 0.03] }, { name: 'ink', K: [2.1, 1.9, 1.7], S: [0, 0, 0] }];
const w = 19, h = 11, n = w * h;
const lay = (sheet, seed) => { for (let k = 0; k < sheet.K; k++) for (let i = 0; i < n; i++) sheet.G[k][i] += ((i * 7 + k * 5 + seed) % 11) / 20; };
const subLayer = (a, b) => Float32Array.from(a, (v, i) => { const d = b ? v - b[i] : v; return d > 0 ? d : 0; });
const paper = Buffer.from(Array.from({ length: 3 * n }, (_, i) => 230 + (i % 20)));

test('on a CPU sheet the ink, wash and stage pictures are the old subLayer + renderLayers ones', () => {
  const sheet = createSheet(makePaper(w, h), pigments);
  lay(sheet, 1);
  const before = keepThickness(sheet, 'b'), beforeCopy = before.map(a => a.slice());
  lay(sheet, 4); sheet.G[1][3] = 0; // one cell lost pigment: the gain there is 0
  const ink = keepGain(sheet, before, 'ink');
  const now = thickness(sheet);
  assert.deepEqual(ink, now.map((a, j) => subLayer(a, beforeCopy[j])));
  assert.deepEqual(gainPicture(sheet, { from: ink, base: paper, pigments }), renderLayers([ink], pigments, paper, n, 1));
  assert.deepEqual(gainPicture(sheet, { minus: ink, base: paper, pigments }), renderLayers([now.map((a, j) => subLayer(a, ink[j]))], pigments, paper, n, 1));
  assert.deepEqual(gainPicture(sheet, { minus: null, base: paper, pigments }), renderLayers([now.map(a => subLayer(a, null))], pigments, paper, n, 1));
  assert.deepEqual(gainPicture(sheet, { mask: 0, base: paper, pigments }), renderLayers([now.map(a => new Float32Array(a.length))], pigments, paper, n, 1));
  assert.deepEqual(inkProof(sheet, { pigments, inkAt: 2 }), renderInkProof({ thickness: now, pigments, inkAt: 2, width: w, height: h }));
  const totals = pigmentTotals(sheet); now.forEach((a, k) => assert.ok(Math.abs(totals[k] - a.reduce((s, v) => s + v, 0)) < 1e-9));
  assert.deepEqual(planesPicture(sheet, ink, pigments, paper, n), renderLayers([ink], pigments, paper, n, 1));
  assert.equal(exportKept(sheet, ink), ink); assert.equal(importKept(sheet, ink, 'x'), ink); assert.equal(importKept(sheet, null, 'x'), null);
  dropKept(sheet, ink);
});

test('on a GPU sheet only keys go to the link: kept thicknesses, gains, pictures, saved and restored', () => {
  const calls = [], K = 3;
  const link = {
    K, n,
    thicknessKeep: (s, key, channels) => calls.push(['keep', key, channels.join()]),
    keptGain: (s, key, minus, drop) => calls.push(['gain', key, minus, drop]),
    keptDrop: key => calls.push(['drop', key]),
    keptWrite: (key, planes) => calls.push(['write', key, planes.length]),
    keptRead: key => { calls.push(['read', key]); return Array.from({ length: K }, () => new Float32Array(n)); },
    layerPicture: (s, m) => { calls.push(['picture', m.from, m.minus, m.mask, m.planes ? m.planes.length : null, m.n ?? null, m.base.length]); return new Uint8Array(3 * (m.n ?? n)); },
    thicknessSums: () => { calls.push(['sums']); return [1, 2, 3]; },
  };
  const sheet = { _gpu: link, K, n, w, h };
  const before = keepThickness(sheet, 'ink-before');
  assert.deepEqual(before, { kept: 'ink-before' });
  const ink = keepGain(sheet, before, 'ink-layer');
  assert.deepEqual(ink, { kept: 'ink-layer' });
  gainPicture(sheet, { from: ink, base: paper, pigments });
  gainPicture(sheet, { minus: ink, base: paper, pigments });
  gainPicture(sheet, { mask: 0, base: paper, pigments });
  const proof = inkProof(sheet, { pigments, inkAt: 2 });
  assert.equal(proof.pixels.length, 3 * n);
  const graphite = inkProof(sheet, { pigments: [...pigments.slice(0, 2), { name: 'graphite', K: [1, 1, 1], S: [0, 0, 0] }], inkAt: 2 });
  assert.ok(graphite.pixels.every(v => v === 255));
  planesPicture(sheet, [new Float32Array(7), new Float32Array(7)], pigments.slice(0, 2), Buffer.alloc(21), 7);
  assert.deepEqual(pigmentTotals(sheet), [1, 2, 3]);
  const saved = exportKept(sheet, ink);
  assert.equal(saved.length, K);
  assert.deepEqual(importKept(sheet, saved, 'ink-layer'), { kept: 'ink-layer' });
  dropKept(sheet, ink); dropKept(sheet, null);
  assert.deepEqual(calls, [
    ['keep', 'ink-before', '0,1,2'],
    ['gain', 'ink-layer', 'ink-before', true],
    ['picture', 'ink-layer', null, null, null, null, 3 * n],
    ['picture', null, 'ink-layer', null, null, null, 3 * n],
    ['picture', null, null, 0, null, null, 3 * n],
    ['picture', null, null, 4, null, null, 3 * n],
    ['picture', undefined, undefined, undefined, 14, 7, 21],
    ['sums'],
    ['read', 'ink-layer'],
    ['write', 'ink-layer', K],
    ['drop', 'ink-layer'],
  ]);
});
