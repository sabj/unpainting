import test from 'node:test';
import assert from 'node:assert/strict';
import { opticalMix } from './optical-mix.mjs';
import { BOX, boxPigment } from '../../palette/box.mjs';
import { renderLayers } from '../../physics/km.mjs';
import { mixFor, mixOver } from '../washes/puddles.mjs';

const pigments = ['hansa', 'ultramarine', 'rose', 'umber'].map(key => boxPigment(BOX.find(p => p.key === key)));
const render = (mix, paper, ps = pigments) => Array.from(renderLayers([mix.map(v => Float32Array.of(v))], ps, Uint8ClampedArray.from(paper), 1));

test('the inverse recovers reachable neutral, sepia and violet films over a coloured underwash', () => {
  for (const paper of [[252, 251, 248], [239, 219, 191]]) {
    for (const [under, added] of [
      [[0.1, 0.2, 0.05, 0], [0.3, 0.8, 0.4, 1.2]],
      [[0.04, 0.1, 0.04, 0.1], [0.1, 0.3, 0.15, 1.4]],
      [[0, 0.12, 0, 0], [0, 0.5, 0.6, 0]],
    ]) {
      const want = render(under.map((v, j) => v + added[j]), paper);
      const mix = opticalMix(want, under, pigments, paper), got = render(under.map((v, j) => v + mix[j]), paper);
      assert.ok(mix.every(v => Number.isFinite(v) && v >= 0));
      got.forEach((v, c) => assert.ok(Math.abs(v - want[c]) <= 1, `${paper}: ${got} for ${want}`));
    }
  }
});

test('a complementary glaze solves the combined film instead of subtracting two independently fitted recipes', () => {
  const paper = [252, 251, 248], ps = ['hansa', 'cerulean', 'cadyellow', 'rose'].map(key => boxPigment(BOX.find(p => p.key === key)));
  const under = mixFor([110, 180, 200], ps, paper), want = [100, 140, 150];
  const over = mixOver(want, under, ps, paper), got = render(under.map((v, j) => v + over[j]), paper, ps);
  got.forEach((v, c) => assert.ok(Math.abs(v - want[c]) <= 2, `${got} for ${want}`));
});
