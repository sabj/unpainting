// Cloud Studies: node --test demos/clouds/clouds.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { makeSpec, planSky, planStats, planDigest, skyField, contours, chaikin, seedOf, sunAngles, REGIMES, LANDS, W_MM, H_MM } from './sky.mjs';
import { PIGMENTS, PIG_KEYS, NK } from './palette.js';
import { Painter, paintPlan, paintSky, upsampleLayers, makeCloudPaper } from './paint.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');

test('palette is the proof\'s physicalPigment(BOX) paints, number for number', async () => {
  const { BOX, physicalPigment } = await import(path.join(ROOT, 'src/palette/box.mjs'));
  assert.equal(PIGMENTS.length, NK);
  PIG_KEYS.forEach((key, i) => {
    const want = physicalPigment(BOX.find(p => p.key === key));
    const got = PIGMENTS[i];
    assert.equal(got.key, key);
    for (const f of ['K', 'S']) for (let c = 0; c < 3; c++) assert.ok(Math.abs(got[f][c] - want[f][c]) < 1e-8, `${key}.${f}[${c}]`);
    for (const f of ['rho', 'omega', 'gamma']) assert.ok(Math.abs(got[f] - want[f]) < 1e-8, `${key}.${f}`);
  });
});

test('lift.js is src/physics/lift.mjs with browser import paths', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/physics/lift.mjs'), 'utf8');
  const copy = fs.readFileSync(path.join(HERE, 'lift.js'), 'utf8').split('\n').slice(1).join('\n')
    .replace("'../lab/media/sheet.js'", "'./sheet.mjs'").replace("'../lab/media/paper-certificate.js'", "'./paper-certificate.mjs'").replace("'../lab/media/tuft-section.js'", "'./tuft-section.mjs'");
  assert.equal(copy, src);
});

test('seeds: digits are used as typed, words hash to a stable positive seed', () => {
  assert.equal(seedOf('42'), 42);
  assert.equal(seedOf('0'), 1);
  assert.equal(seedOf('sunday sky'), seedOf('sunday sky'));
  assert.notEqual(seedOf('sunday sky'), seedOf('monday sky'));
  assert.ok(seedOf('sunday sky') > 0);
});

test('every regime x landscape: the spec honours the choice and is deterministic', () => {
  for (const regime of REGIMES) for (const land of LANDS) {
    const a = makeSpec(1234, { regime, land }), b = makeSpec(1234, { regime, land });
    assert.equal(a.regime, regime); assert.equal(a.land, land);
    assert.equal(a.stormy, regime === 'storm' || regime === 'breaking');
    assert.deepEqual(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b)));
    assert.ok(a.horizon >= 84 && a.horizon <= 104);
    assert.ok(a.clusters.length >= 2, `${regime}/${land} has clouds`);
    const { azimuth, altitude } = sunAngles(a);
    assert.ok(Number.isFinite(azimuth) && Number.isFinite(altitude));
  }
  // Auto keeps the seed's own draw: choosing that regime explicitly gives the same sky
  for (let seed = 1; seed <= 12; seed++) {
    const auto = makeSpec(seed);
    const explicit = makeSpec(seed, { regime: auto.regime, land: auto.land });
    assert.deepEqual(JSON.parse(JSON.stringify(explicit)), JSON.parse(JSON.stringify(auto)));
  }
  assert.notDeepEqual(makeSpec(1).sun, makeSpec(2).sun);
});

test('every regime x landscape: the plan is deterministic, finite and painted in the right passages', () => {
  const digests = new Set();
  for (const regime of REGIMES) for (const land of LANDS) {
    const spec = makeSpec(77, { regime, land });
    const ops = planSky(spec), again = planSky(makeSpec(77, { regime, land }));
    const d = planDigest(ops);
    assert.equal(planDigest(again), d, `${regime}/${land} plan digest is stable`);
    digests.add(d);
    const stats = planStats(ops);
    assert.ok(stats.sweeps > 120, `${regime}/${land}: ${stats.sweeps} sweeps`);
    assert.equal(stats.blots, 1);
    assert.ok(stats.dries >= 3);
    const stages = ops.filter(o => o.op === 'stage').map(o => o.id);
    assert.equal(stages.at(-1), 'done');
    assert.ok(stages.includes('land'));
    if (spec.stormy) { assert.ok(stages.includes('storm-tone') && stages.includes('storm-cores')); }
    else { assert.ok(stages.includes('sky') && stages.includes('shade') && stages.includes('blot')); }
    assert.equal(stages.includes('rays'), regime === 'breaking');
    if (land === 'sea') assert.ok(stats.lifts >= 16, 'glints lifted along the sun path');
    // the fine pass: brushwork for the landscape (and high cloud in fair weather), all after the washes it lies on
    const fine = ops.filter(o => o.pass === 'detail');
    assert.ok(planStats(fine).strokes >= 100, `${regime}/${land}: ${planStats(fine).strokes} fine strokes`);
    assert.ok(fine.every(o => o.op !== 'blot'), 'no tissue in the fine pass');
    const fineStages = fine.filter(o => o.op === 'stage').map(o => o.id);
    assert.ok(fineStages.includes({ downs: 'hedges', sea: 'swell', mountains: 'pines' }[land]), `${regime}/${land} fine stages ${fineStages}`);
    if (regime === 'breaking') assert.ok(stages.includes('rays'));
    if (regime === 'storm') assert.ok(stages.includes('scud'));
    for (const o of ops) {
      if (o.op !== 'sweep' && o.op !== 'lift') continue;
      assert.ok(o.pts.length >= 2);
      for (const [x, y, p] of o.pts) {
        assert.ok(Number.isFinite(x) && Number.isFinite(y) && x > -40 && x < W_MM + 40 && y > -40 && y < H_MM + 40, `${regime}/${land} point ${x},${y}`);
        assert.ok(p >= 0 && p <= 1.2, `pressure ${p}`);
      }
      if (o.op === 'sweep') { assert.equal(o.conc.length, NK); assert.ok(o.conc.every(c => Number.isFinite(c) && c >= 0)); assert.ok(o.water > 0 && o.water <= 1); }
    }
  }
  assert.equal(digests.size, 12, 'all twelve regime/landscape plans differ');
});

test('contours are Chaikin-smoothed curves, not marching-squares chords', () => {
  const square = [[0, 0], [10, 0], [10, 10]];
  const sm = chaikin(square, 2);
  assert.ok(sm.length > square.length);
  assert.ok(!sm.some(([x, y]) => x === 10 && y === 0), 'the corner is cut');
  const turn = line => { let worst = 0; for (let i = 1; i < line.length - 1; i++) { const a = Math.atan2(line[i][1] - line[i - 1][1], line[i][0] - line[i - 1][0]), b = Math.atan2(line[i + 1][1] - line[i][1], line[i + 1][0] - line[i][0]); let d = Math.abs(b - a); if (d > Math.PI) d = 2 * Math.PI - d; worst = Math.max(worst, d); } return worst; };
  const circle = (x, y) => 20 - Math.hypot(x - 90, y - 60);
  const lines = contours(circle, 0, { g: 1, minLen: 5 });
  assert.equal(lines.length, 1);
  assert.ok(turn(lines[0]) < 0.35, `largest turn ${turn(lines[0]).toFixed(2)} rad`);
});

test('the cloud field has lit crowns and shaded bases inside its clouds', () => {
  const F = skyField(makeSpec(7, { regime: 'cumulus' }));
  let inside = 0, lit = 0, shaded = 0;
  for (let i = 0; i < F.C.length; i++) if (F.C[i] > 0.6) { inside++; if (F.L[i] > 0.6) lit++; if (F.S[i] > 0.5) shaded++; }
  assert.ok(inside > 5000, `${inside} cloud cells`);
  assert.ok(lit / inside > 0.15 && shaded / inside > 0.08, `lit ${lit} shaded ${shaded} of ${inside}`);
});

test('a clean CPU render pass paints a sky, deterministically, with no lost or invalid paint', async () => {
  const cell = 1.5;
  const spec = makeSpec(5, { regime: 'cumulus', land: 'sea' });
  const ops = planSky(spec);
  const paper = makeCloudPaper(cell);
  const run = async () => {
    const painter = await Painter.create({ cell, paper });
    let frames = 0, last = null;
    await paintPlan(painter, ops, { frameMs: 0, onFrame: f => { frames++; last = f; } });
    return { painter, frames, last };
  };
  const a = await run();
  const { sheet } = a.painter;
  assert.equal(a.last.progress, 1);
  assert.ok(a.frames > 10);
  assert.equal(a.last.w, sheet.w); assert.equal(a.last.h, sheet.h);
  assert.equal(a.last.rgba.length, sheet.w * sheet.h * 4);
  // every pigment field finite and non-negative; something laid; the sheet dry
  for (const layer of sheet.layers) for (const plane of layer) for (const v of plane) assert.ok(Number.isFinite(v) && v >= 0);
  let water = 0; for (let i = 0; i < sheet.n; i++) water += sheet.W[i];
  assert.equal(water, 0, 'the sheet ends dry');
  assert.ok(sheet.layers.length >= 3);
  // the sky reads blue at the top, the sea darker than the paper at the bottom
  const { rgba } = a.last, w = sheet.w, h = sheet.h;
  const mean = (y0, y1) => { const m = [0, 0, 0]; let n = 0; for (let y = Math.floor(y0 * h); y < Math.floor(y1 * h); y++) for (let x = 0; x < w; x++) { const q = (y * w + x) * 4; m[0] += rgba[q]; m[1] += rgba[q + 1]; m[2] += rgba[q + 2]; n++; } return m.map(v => v / n); };
  const top = mean(0.02, 0.12), bottom = mean(0.9, 0.99);
  assert.ok(top[2] > top[0] + 15, `top is blue: ${top.map(Math.round)}`);
  assert.ok(bottom[0] + bottom[1] + bottom[2] < 3 * 200, `sea is painted: ${bottom.map(Math.round)}`);
  assert.equal(a.painter.stats.sweeps + a.painter.stats.lifts, planStats(ops).strokes);
  // the same seed paints the same picture
  const b = await run();
  assert.deepEqual(Array.from(b.last.rgba), Array.from(a.last.rgba));
});

test('dried washes carry over to the finer detail sheet unchanged in tone', () => {
  const w = 4, h = 3, a = new Float32Array(w * h).fill(0.25), b = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) b[i] = i % w;           // a ramp across x
  const zero = new Float32Array(w * h);
  const [[A, B, Z]] = upsampleLayers([[a, b, zero]], w, h, 8, 6);
  assert.equal(A.length, 48);
  assert.ok(A.every(v => Math.abs(v - 0.25) < 1e-7), 'a flat wash stays flat');
  assert.ok(Z.every(v => v === 0));
  const mean = arr => arr.reduce((s, v) => s + v, 0) / arr.length;
  assert.ok(Math.abs(mean(B) - mean(b)) < 0.1, 'the ramp keeps its mean');
  for (let X = 1; X < 8; X++) assert.ok(B[X] >= B[X - 1], 'and its order');
});

test('a two-sheet render: washes on a coarse sheet, fine brushwork on a finer one over them', async () => {
  const spec = makeSpec(9, { regime: 'storm', land: 'mountains' });
  const ops = planSky(spec);
  const passes = [];
  const papers = new Map(), paperFor = c => { if (!papers.has(c)) papers.set(c, makeCloudPaper(c)); return papers.get(c); };
  let last = null;
  const painter = await paintSky(ops, { baseCell: 2, detailCell: 1, paperFor, frameMs: 0, onPass: (name, p) => passes.push([name, p.sheet.w, p.sheet.h]), onFrame: f => { last = f; } });
  assert.deepEqual(passes, [['base', 90, 60], ['detail', 180, 120]]);
  assert.equal(last.progress, 1);
  assert.equal(last.w, 180);
  const { sheet } = painter;
  assert.ok(sheet.layers.length > 3);
  for (const layer of sheet.layers) for (const plane of layer) for (const v of plane) assert.ok(Number.isFinite(v) && v >= 0);
  assert.equal(painter.stats.sweeps + painter.stats.lifts, planStats(ops).strokes, 'every planned stroke painted once');
  // the storm reads dark at the top, the near ground is painted
  const { rgba } = last, w = 180, h = 120, lum = (y0, y1) => { let s = 0, n = 0; for (let y = y0; y < y1; y++) for (let x = 0; x < w; x++) { const q = (y * w + x) * 4; s += rgba[q] + rgba[q + 1] + rgba[q + 2]; n += 3; } return s / n; };
  assert.ok(lum(2, 20) < 200, `storm top ${lum(2, 20).toFixed(0)}`);
  assert.ok(lum(110, 119) < 215, `ground ${lum(110, 119).toFixed(0)}`);
});
