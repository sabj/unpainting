// Cloud Studies: node --test demos/clouds/clouds.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { makeSpec, planSky, planStats, planDigest, skyField, contours, chaikin, seedOf, sunAngles, REGIMES, LANDS, W_MM, H_MM } from './sky.mjs';
import { PIGMENTS, PIG_KEYS, NK } from './palette.js';
import { paintSky, cloudPaperRecipe } from './paint.mjs';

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

// The sky painted on WebGPU in Node, as the worker paints it (the paper made on the GPU too).
async function gpu(t) {
  const { create, globals } = await import('webgpu'); Object.assign(globalThis, globals);
  const { openGpu } = await import('../lab/media/gpu/stepfull.js');
  try { return (await openGpu(create([]))).device; } catch (e) { if (process.env.GPU_REQUIRED === '1') throw e; t.skip(e.message); return null; }
}

test('a sky painted on the GPU: every planned stroke, lift, blot and dry, a dry sheet, a dark storm and painted ground, the same twice', async t => {
  const device = await gpu(t); if (!device) return;
  const { makePaperGpu } = await import('../lab/media/gpu/paper-gpu.js');
  const cell = 1;
  const ops = planSky(makeSpec(9, { regime: 'storm', land: 'mountains' }));
  const paperFor = c => { const { w, h, options } = cloudPaperRecipe(c); return makePaperGpu(device, w, h, options); };
  const run = async () => {
    let frames = 0, last = null;
    const painter = await paintSky(ops, { device, cell, paperFor, frameMs: 0, fineFinal: false, onFrame: f => { frames++; last = f; } });
    const { fields } = await painter.live.read(), stats = painter.stats, layers = painter.sheet.layers.length;
    painter.close();
    return { frames, last, fields, stats, layers };
  };
  const a = await run();
  assert.equal(a.last.progress, 1);
  assert.ok(a.frames > 10);
  assert.equal(a.last.w, 180); assert.equal(a.last.h, 120); assert.equal(a.last.rgba.length, 180 * 120 * 4);
  assert.equal(a.stats.sweeps + a.stats.lifts, planStats(ops).strokes, 'every planned stroke painted once');
  assert.ok(a.stats.lifts > 0 && a.stats.dries > 2, `lifts ${a.stats.lifts}, dries ${a.stats.dries}`);
  assert.ok(a.layers > 3);
  assert.ok(a.fields.W.every(v => v === 0), 'the sheet ends dry');
  for (const planes of [a.fields.G, a.fields.D]) for (const plane of planes) assert.ok(plane.every(v => Number.isFinite(v) && v >= 0));
  // the storm reads dark at the top, the near ground is painted
  const { rgba } = a.last, w = 180, lum = (y0, y1) => { let s = 0, n = 0; for (let y = y0; y < y1; y++) for (let x = 0; x < w; x++) { const q = (y * w + x) * 4; s += rgba[q] + rgba[q + 1] + rgba[q + 2]; n += 3; } return s / n; };
  assert.ok(lum(2, 20) < 200, `storm top ${lum(2, 20).toFixed(0)}`);
  assert.ok(lum(110, 119) < 215, `ground ${lum(110, 119).toFixed(0)}`);
  const b = await run();
  let differ = 0; for (let i = 0; i < rgba.length; i++) if (rgba[i] !== b.last.rgba[i]) differ++;
  t.diagnostic(`second run: ${differ} of ${rgba.length} channels differ`);
  assert.equal(differ, 0, 'the same seed paints the same picture');
});

test('engine-files.js lists every file the worker\'s engine imports (and nothing else)', async () => {
  const { ENGINE_FILES } = await import('./engine-files.js');
  const seen = new Set(), skip = new Set(['worker.js', 'sky.mjs', 'palette.js', 'engine-files.js'].map(f => path.join(HERE, f)));
  const walk = f => {
    if (seen.has(f)) return;
    seen.add(f);
    const code = fs.readFileSync(f, 'utf8');
    for (const m of code.matchAll(/^\s*(?:import|export)\s[^'"]*?from\s+'([^']+)'|^\s*import\s+'([^']+)'|import\('([^']+)'\)|new URL\('([^']+\.wgsl)'/gm)) {
      const s = m[1] ?? m[2] ?? m[3] ?? m[4];
      if (s.startsWith('.') && !s.includes('sheet-par')) walk(path.resolve(path.dirname(f), s));
    }
  };
  walk(path.join(HERE, 'worker.js'));
  const want = [...seen].filter(f => !skip.has(f)).map(f => path.relative(HERE, f)).map(f => f.startsWith('.') ? f : `./${f}`).sort();
  assert.deepEqual([...ENGINE_FILES].sort(), want);
});
