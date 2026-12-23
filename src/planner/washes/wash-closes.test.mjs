// A wash has no paper showing in it where none was asked for: its ends are closed and gaps that show are touched in.
import test from 'node:test';
import assert from 'node:assert/strict';
import { handOf, sweeps } from '../script/script-marks.mjs';
import { planWashGesture } from './wash-gesture.mjs';
import { strokeContactCells } from './wash-coverage.mjs';
import { loopsMask } from './wash-strokes.mjs';
import { components } from '../config/raster.js';

const MM = 0.4, W = 320, H = 320, box = (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
/** The bare parts of a wash (mm2), laid as the hand lays it. */
function bare(region, strokes, hand = {}) {
  const want = loopsMask([{ points: region }], W, H, MM), left = Uint8Array.from(want);
  strokes.forEach((s, i) => { for (const q of strokeContactCells([{ seed: 100 + i, ...hand, ...s }], W, H, MM, {})) left[q] = 0; });
  let cells = 0, all = 0; for (let i = 0; i < want.length; i++) { all += want[i]; cells += left[i]; }
  return { share: cells / all, left };
}

test('a scripted wash is closed at its ends: one pull of the brush along each, and the lanes start inside it', () => {
  const region = box(15, 15, 90, 95), opts = seed => ({ widthMm: 14, deg: 90, pressure: 0.8, lights: [], rng: handOf(seed), hand: 1 });
  let open = 0, closed = 0;
  for (const seed of ['a', 'b', 'c']) { open += bare(region, sweeps([region], opts(seed)), { variety: 1 }).share / 3; closed += bare(region, sweeps([region], { ...opts(seed), closeEnds: true }), { variety: 1 }).share / 3; }
  assert.ok(open > 0.035, `lanes alone leave a row of points (${open.toFixed(3)} bare)`);
  assert.ok(closed < 0.02 && closed < 0.45 * open, `with the pulls ${closed.toFixed(3)} bare`);
  const across = s => Math.abs(s.points.at(-1)[0] - s.points[0][0]) > 60;
  assert.equal(sweeps([region], { ...opts('a'), closeEnds: true }).filter(across).length, 2, 'one pull at each end');
});

test('no pull is laid over a light at the wash\'s end', () => {
  const region = box(15, 15, 90, 95), light = box(40, 15, 40, 14);
  for (const s of sweeps([region], { widthMm: 14, deg: 90, pressure: 0.8, lights: [light], rng: handOf('a'), hand: 1, closeEnds: true })) {
    assert.ok(!s.points.some(([x, y]) => x > 41 && x < 79 && y < 28), 'the light stays paper');
  }
});

test('Auto touches in a gap that shows, however small a share of the wash it is', () => {
  const region = [[8, 40], [118, 8], [122, 70], [96, 118], [20, 110]];
  const plan = planWashGesture([{ points: region }], { w: W, h: H, mm: MM, kitMm: [1.2, 3, 5, 10, 17, 25.4, 38] });
  const { left } = bare(region, plan.strokes), gaps = [...components(left, W, H, 4).areas].slice(1).map(a => a * MM * MM).filter(a => a >= 3);
  assert.deepEqual(gaps.map(a => +a.toFixed(1)), [], 'no bare part of 3 mm2 or more');
});
