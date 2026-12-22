import test from 'node:test';
import assert from 'node:assert/strict';
import { GpuSheet, SRC, analyse } from './stepfull.mjs';
import { FINISH_WET_SCAN } from './finish-wet-scan.mjs';
import { edgeFeedWgsl, EF_TAIL } from './edge-feed-wgsl.mjs';
import { encodeEfWatch, encodeFilmMixWake, EF_FOOT_DIRTY_OFFSET } from './active-tile-dispatch.mjs';
import { FM_STILL } from '../film-mix.mjs';

const TILE = 16;
const EF_NONE = 0xffffffff;

// Mirror the GPU tile list, p5c_tile CTR[14] tracking, ef_watch (whole-sheet) and ef_watch_tiles (active-tile).
function makeWatchSim(w, h) {
  const n = w * h, tw = Math.ceil(w / TILE), th = Math.ceil(h / TILE), ntiles = tw * th;
  const M = new Uint32Array(n), EVER = new Uint32Array(n);
  const S = new Float32Array(n), cap = new Float32Array(n).fill(0.5);
  const wetQueue = new Set();
  let tl = [];
  let ctr14 = 0;

  const tileOf = (x, y) => Math.floor(y / TILE) * tw + Math.floor(x / TILE);
  const isDamp = i => M[i] === 1 || S[i] > 0.02 * cap[i];
  const inFoot = i => M[i] === 1 || EVER[i] === 1;

  function setCell(x, y, { m = 0, ever = 0, s = 0 } = {}) {
    const i = y * w + x;
    M[i] = m; EVER[i] = ever; S[i] = s;
    if (isDamp(i)) wetQueue.add(tileOf(x, y));
  }

  function buildTileList() {
    const active = new Set();
    for (const t of wetQueue) {
      const tx = t % tw, ty = Math.floor(t / tw);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = tx + dx, ny = ty + dy;
        if (nx >= 0 && ny >= 0 && nx < tw && ny < th) active.add(ny * tw + nx);
      }
    }
    tl = [...active];
    wetQueue.clear();
  }

  function stepTransition(changes) {
    buildTileList();
    const activeSet = new Set(tl);
    for (const { x, y, f = 0, s } of changes) {
      const i = y * w + x;
      assert.ok(activeSet.has(tileOf(x, y)), `cell (${x},${y}) must lie in active TL`);
      if (s !== undefined) S[i] = s;
      // Mirrors p5c_tile in stepfull.wgsl
      if (f === 1) {
        if (EVER[i] !== 1) ctr14 = 1;
        M[i] = 1; EVER[i] = 1;
      } else if (f === 2) {
        if (EVER[i] !== 1) ctr14 = 1;
        M[i] = 0;
      }
    }
    // Mirrors wetfrontier_tile rebuilding next step's wetQueue from TL
    for (const t of tl) {
      const x0 = (t % tw) * TILE, y0 = Math.floor(t / tw) * TILE;
      let any = false;
      for (let ly = 0; ly < TILE && y0 + ly < h; ly++) {
        for (let lx = 0; lx < TILE && x0 + lx < w; lx++) {
          if (isDamp((y0 + ly) * w + (x0 + lx))) any = true;
        }
      }
      if (any) wetQueue.add(t);
    }
  }

  function baseline({ singleFeedingBox = false } = {}) {
    let foot = 0, footDamp = 0, bx0 = EF_NONE, by0 = EF_NONE, bx1 = 0, by1 = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (inFoot(i)) {
        foot++;
        if (isDamp(i)) footDamp++;
      }
      if (isDamp(i)) {
        bx0 = Math.min(bx0, x); by0 = Math.min(by0, y);
        bx1 = Math.max(bx1, x); by1 = Math.max(by1, y);
      }
    }
    const fastWatch = singleFeedingBox && foot > 0 && footDamp === foot ? 1 : 0;
    ctr14 = 0; // discoverBoxes clears CTR[14] alongside ef_box_finalize
    return { foot, footDamp, bx0, by0, bx1, by1, fastWatch };
  }

  function watchWholeSheet(base) {
    let foot = 0, footDamp = 0, bx0 = EF_NONE, by0 = EF_NONE, bx1 = 0, by1 = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (inFoot(i)) {
        foot++;
        if (isDamp(i)) footDamp++;
      }
      if (isDamp(i)) {
        bx0 = Math.min(bx0, x); by0 = Math.min(by0, y);
        bx1 = Math.max(bx1, x); by1 = Math.max(by1, y);
      }
    }
    if (base.fastWatch === 1) return foot !== base.foot || footDamp !== base.footDamp;
    return foot !== base.foot || bx0 !== base.bx0 || by0 !== base.by0 || bx1 !== base.bx1 || by1 !== base.by1;
  }

  function watchActiveTiles(base) {
    let footDamp = 0, bx0 = EF_NONE, by0 = EF_NONE, bx1 = 0, by1 = 0;
    for (const t of tl) {
      const x0 = (t % tw) * TILE, y0 = Math.floor(t / tw) * TILE;
      for (let ly = 0; ly < TILE && y0 + ly < h; ly++) {
        for (let lx = 0; lx < TILE && x0 + lx < w; lx++) {
          const x = x0 + lx, y = y0 + ly, i = y * w + x;
          if (isDamp(i)) {
            if (inFoot(i)) footDamp++;
            bx0 = Math.min(bx0, x); by0 = Math.min(by0, y);
            bx1 = Math.max(bx1, x); by1 = Math.max(by1, y);
          }
        }
      }
    }
    let moved = ctr14 !== 0;
    if (base.fastWatch === 1) {
      if (footDamp !== base.footDamp) moved = true;
    } else if (bx0 !== base.bx0 || by0 !== base.by0 || bx1 !== base.bx1 || by1 !== base.by1) {
      moved = true;
    }
    return moved;
  }

  return { setCell, stepTransition, baseline, watchWholeSheet, watchActiveTiles, tl: () => tl, ntiles };
}

test('ef_watch_tiles and p5c storage bindings stay within Metal 10-buffer ceiling and keep Lab contract intact', () => {
  const info = analyse(SRC + FINISH_WET_SCAN);
  for (const name of ['ef_watch_tiles', 'ef_watch_tiles_end', 'p5c', 'p5c_wetfrontier', 'p5c_wetscan']) {
    const storage = info.uses(name).filter(b => b !== 0);
    assert.ok(storage.length <= 10, `${name} uses ${storage.length} storage buffers`);
  }
  assert.ok(info.uses('ef_watch_tiles').includes(30), 'ef_watch_tiles reads active tile list TL');
  assert.ok(info.uses('ef_watch_tiles_end').includes(33), 'ef_watch_tiles_end reads CTR[14]');
  assert.ok(info.uses('p5c').includes(33), 'p5c writes footprint change flag to CTR[14]');
  assert.ok(!edgeFeedWgsl().includes('ef_watch_tiles'), 'non-parallel Lab edgeFeedWgsl stays unchanged');
  assert.equal(EF_FOOT_DIRTY_OFFSET, 14 * 4);
  assert.ok(EF_TAIL > 15);
});

test('encodeEfWatch dispatches active tiles across persistent, resident-indirect and non-resident modes', () => {
  for (const [label, cfg, expected] of [
    ['persistent', { resident: true, persistent: true, workers: 128, cap: 16 }, [['ef_watch_tiles', 'direct', [128, 1]], ['ef_watch_tiles_end', 'direct', [1]]]],
    ['resident-indirect', { resident: true, persistent: false, workers: 128, cap: 16 }, [['ef_watch_tiles', 'indirect', 'ARGS', 0], ['ef_watch_tiles_end', 'direct', [1]]]],
    ['non-resident', { resident: false, persistent: false, workers: 128, cap: 16 }, [['ef_watch_tiles', 'direct', [16, 1]], ['ef_watch_tiles_end', 'direct', [1]]]],
  ]) {
    const calls = [];
    const pass = {
      setPipeline(name) { this.cur = name; },
      setBindGroup() {},
      dispatchWorkgroups(...args) { calls.push([this.cur, 'direct', args]); },
      dispatchWorkgroupsIndirect(buf, off) { calls.push([this.cur, 'indirect', buf, off]); },
    };
    const host = Object.assign(Object.create(GpuSheet.prototype), {
      ...cfg, efOn: true, efWatchSkip: false, n: 1024 * 1024, b: { ARGS: 'ARGS' },
      p: { ef_watch_tiles: 'ef_watch_tiles', ef_watch_tiles_end: 'ef_watch_tiles_end' },
      bg: { ef_watch_tiles: {}, ef_watch_tiles_end: {} },
    });
    host.efWatch(pass);
    assert.deepEqual(calls, expected, label);
    // Skipped when efWatchSkip or !efOn
    calls.length = 0; host.efWatchSkip = true; encodeEfWatch(host, pass);
    host.efWatchSkip = false; host.efOn = false; encodeEfWatch(host, pass);
    assert.deepEqual(calls, [], `${label}: skipped when disabled`);
  }
});

test('ef_watch_tiles matches whole-sheet ef_watch across tile borders on non-multiple-of-16 sheet', () => {
  const sim = makeWatchSim(37, 29);
  sim.setCell(15, 15, { m: 1, ever: 1, s: 0.2 }); // tile (0,0) bottom-right corner
  const base = sim.baseline({ singleFeedingBox: true });

  // Steady step: no movement
  sim.stepTransition([]);
  assert.equal(sim.watchActiveTiles(base), false);
  assert.equal(sim.watchActiveTiles(base), sim.watchWholeSheet(base));

  // Wet front crosses tile border into (16,15) [tile (1,0)] and (36,28) is untouched
  sim.stepTransition([{ x: 16, y: 15, f: 1 }]);
  assert.equal(sim.watchActiveTiles(base), true);
  assert.equal(sim.watchActiveTiles(base), sim.watchWholeSheet(base));

  // Refresh baseline after crossing border, then cross vertical border into (15,16) [tile (0,1)]
  const base2 = sim.baseline({ singleFeedingBox: true });
  sim.stepTransition([]);
  assert.equal(sim.watchActiveTiles(base2), false);
  sim.stepTransition([{ x: 15, y: 16, f: 1 }]);
  assert.equal(sim.watchActiveTiles(base2), true);
  assert.equal(sim.watchActiveTiles(base2), sim.watchWholeSheet(base2));
});

test('ef_watch_tiles handles a tile leaving the active set while EVER stays 1', () => {
  const sim = makeWatchSim(64, 64);
  sim.setCell(4, 4, { m: 1, ever: 1, s: 0.2 });   // tile (0,0)
  sim.setCell(50, 50, { m: 1, ever: 1, s: 0.2 }); // tile (3,3)
  const base = sim.baseline({ singleFeedingBox: false });

  // Tile (0,0) dries completely on this step (still in TL during drying step)
  sim.stepTransition([{ x: 4, y: 4, f: 2, s: 0 }]);
  assert.equal(sim.watchActiveTiles(base), true, 'detects bbox shrink on the drying step');
  assert.equal(sim.watchActiveTiles(base), sim.watchWholeSheet(base));

  // Refresh baseline: tile (0,0) still has EVER=1, but is dry
  const base2 = sim.baseline({ singleFeedingBox: false });

  // Next step: tile (0,0) has LEFT TL; only tile (3,3) and its halo remain active
  sim.stepTransition([]);
  assert.ok(!sim.tl().includes(0), 'dried tile (0,0) left the active set TL');
  assert.equal(sim.watchActiveTiles(base2), false, 'EVER=1 outside TL must not trigger false stale');
  assert.equal(sim.watchActiveTiles(base2), sim.watchWholeSheet(base2));
});

test('ef_watch_tiles handles two separate puddles with independent drying and expansion', () => {
  const sim = makeWatchSim(80, 48);
  // Puddle A in tile (0,0), Puddle B in tile (4,2)
  sim.setCell(2, 2, { m: 1, ever: 1, s: 0.2 });
  sim.setCell(3, 2, { m: 1, ever: 1, s: 0.2 });
  sim.setCell(70, 38, { m: 1, ever: 1, s: 0.2 });
  const base = sim.baseline({ singleFeedingBox: false });

  // Puddle A partially dries (interior cell of bbox shrinks x0 from 2 to 3)
  sim.stepTransition([{ x: 2, y: 2, f: 2, s: 0 }]);
  assert.equal(sim.watchActiveTiles(base), true);
  assert.equal(sim.watchActiveTiles(base), sim.watchWholeSheet(base));

  // Re-baseline and dry rest of Puddle A
  const base2 = sim.baseline({ singleFeedingBox: false });
  sim.stepTransition([{ x: 3, y: 2, f: 2, s: 0 }]);
  assert.equal(sim.watchActiveTiles(base2), true);
  assert.equal(sim.watchActiveTiles(base2), sim.watchWholeSheet(base2));

  // Re-baseline with only Puddle B damp and Puddle A dry (EVER=1 outside TL)
  const base3 = sim.baseline({ singleFeedingBox: false });
  sim.stepTransition([]);
  assert.ok(sim.tl().length < sim.ntiles, 'only Puddle B neighborhood is active');
  assert.equal(sim.watchActiveTiles(base3), false);
  assert.equal(sim.watchActiveTiles(base3), sim.watchWholeSheet(base3));

  // Puddle B expands inside its tile
  sim.stepTransition([{ x: 71, y: 38, f: 1 }]);
  assert.equal(sim.watchActiveTiles(base3), true);
  assert.equal(sim.watchActiveTiles(base3), sim.watchWholeSheet(base3));
});

test('ef_watch_tiles handles an empty active set and synthetic M=1 EVER=0 drying', () => {
  const sim = makeWatchSim(32, 32);
  // Empty sheet baseline
  const emptyBase = sim.baseline({ singleFeedingBox: false });
  sim.stepTransition([]);
  assert.equal(sim.tl().length, 0);
  assert.equal(sim.watchActiveTiles(emptyBase), false);
  assert.equal(sim.watchActiveTiles(emptyBase), sim.watchWholeSheet(emptyBase));

  // Synthetic cell with M=1, EVER=0 dries to M=0 (leaving TL next step)
  sim.setCell(5, 5, { m: 1, ever: 0, s: 0 });
  const synthBase = sim.baseline({ singleFeedingBox: true });
  sim.stepTransition([{ x: 5, y: 5, f: 2, s: 0 }]);
  assert.equal(sim.watchActiveTiles(synthBase), true);
  assert.equal(sim.watchActiveTiles(synthBase), sim.watchWholeSheet(synthBase));

  // After refresh on now-dry sheet, empty TL stays steady
  const dryBase = sim.baseline({ singleFeedingBox: false });
  sim.stepTransition([]);
  assert.equal(sim.tl().length, 0);
  assert.equal(sim.watchActiveTiles(dryBase), false);
  assert.equal(sim.watchActiveTiles(dryBase), sim.watchWholeSheet(dryBase));
});

// Mirror film-mix-wgsl.mjs fmix_tick / fmix_begin / fmix_end and compare whole-sheet fmix_wake
// against CTR[15]-bump + active-tile fmix_wake_tiles.
function makeFilmMixSim(w, h, K) {
  const f32 = Math.fround, still = f32(FM_STILL);
  const n = w * h, tw = Math.ceil(w / TILE), th = Math.ceil(h / TILE);
  const wc = Math.ceil(w / 4), hc = Math.ceil(h / 4), nc = wc * hc, PB = K * nc;
  const makeState = () => ({ ctr15: 0, FR: new Float32Array(PB), GE: new Float32Array(PB), ST: new Float32Array(PB) });
  const whole = makeState(), active = makeState(), naiveNoBump = makeState();
  const M = new Uint32Array(n);
  const G = Array.from({ length: K }, () => new Float32Array(n));

  function blockSum(k, b) {
    const x0 = (b % wc) * 4, y0 = Math.floor(b / wc) * 4;
    let s = 0;
    for (let y = y0; y < y0 + 4 && y < h; y++) {
      for (let x = x0; x < x0 + 4 && x < w; x++) {
        const i = y * w + x;
        if (M[i] === 1) s = f32(s + G[k][i]);
      }
    }
    return s;
  }

  function stepBlocks(st, tl, act, keep = f32(0.9)) {
    st.ctr15 += 1;
    const id = f32(st.ctr15);
    const outF = new Map();
    for (const t of tl) {
      const tx = (t % tw) * 4, ty = Math.floor(t / tw) * 4;
      for (let by = ty; by < ty + 4 && by < hc; by++) {
        for (let bx = tx; bx < tx + 4 && bx < wc; bx++) {
          const b = by * wc + bx;
          for (const k of act) {
            const o = k * nc + b, s = blockSum(k, b), ge = st.GE[o];
            let F = 0;
            if (st.ST[o] !== f32(id - 1)) F = s;
            else {
              const gain = f32(s - ge);
              if (gain > 0) F = f32(st.FR[o] + gain);
              else if (ge > 0) F = f32(st.FR[o] * f32(s / ge));
            }
            if (F > s) F = s;
            if (F < f32(still * s)) F = 0;
            st.FR[o] = F; st.ST[o] = -1;
            outF.set(`${k}:${b}`, F);
          }
        }
      }
    }
    // fmix_end
    for (const t of tl) {
      const tx = (t % tw) * 4, ty = Math.floor(t / tw) * 4;
      for (let by = ty; by < ty + 4 && by < hc; by++) {
        for (let bx = tx; bx < tx + 4 && bx < wc; bx++) {
          const b = by * wc + bx;
          for (const k of act) {
            const o = k * nc + b;
            if (st.ST[o] !== -1) continue;
            const s = blockSum(k, b);
            const F = st.FR[o] > s ? s : st.FR[o];
            st.FR[o] = f32(F * keep); st.GE[o] = s; st.ST[o] = id;
          }
        }
      }
    }
    return outF;
  }

  function wakeWhole(st) {
    const id = f32(st.ctr15);
    for (let k = 0; k < K; k++) for (let b = 0; b < nc; b++) {
      const o = k * nc + b;
      st.FR[o] = 0; st.GE[o] = blockSum(k, b); st.ST[o] = id;
    }
  }

  function wakeActive(st, tl, act, { bump = true } = {}) {
    if (bump) st.ctr15 += 1;
    const id = f32(st.ctr15);
    for (const t of tl) {
      const tx = (t % tw) * 4, ty = Math.floor(t / tw) * 4;
      for (let by = ty; by < ty + 4 && by < hc; by++) {
        for (let bx = tx; bx < tx + 4 && bx < wc; bx++) {
          const b = by * wc + bx;
          for (const k of act) {
            const o = k * nc + b;
            st.FR[o] = 0; st.GE[o] = blockSum(k, b); st.ST[o] = id;
          }
        }
      }
    }
  }

  const tileOf = (x, y) => Math.floor(y / TILE) * tw + Math.floor(x / TILE);
  const paint = (x, y, m, g) => { const i = y * w + x; M[i] = m; for (let k = 0; k < K; k++) G[k][i] = f32(g[k] ?? 0); };

  return { whole, active, naiveNoBump, stepBlocks, wakeWhole, wakeActive, tileOf, paint };
}

test('fmix_wake and fmix_wake_tiles bindings fit Metal limit and encodeFilmMixWake uses 1 + indirect dispatch', () => {
  const info = analyse(SRC);
  for (const name of ['fmix_wake', 'fmix_wake_tiles']) {
    const storage = info.uses(name).filter(b => b !== 0);
    assert.ok(storage.length <= 10, `${name} uses ${storage.length} storage buffers`);
  }
  assert.deepEqual(info.uses('fmix_wake').filter(b => b !== 0), [33, 34], 'fmix_wake binds only CTR and ARGS');
  assert.ok(info.uses('fmix_wake_tiles').includes(30), 'fmix_wake_tiles reads TL');

  const calls = [], submits = [];
  const pass = {
    setPipeline(name) { this.cur = name; },
    setBindGroup() {},
    dispatchWorkgroups(...args) { calls.push([this.cur, 'direct', args]); },
    dispatchWorkgroupsIndirect(buf, off) { calls.push([this.cur, 'indirect', buf, off]); },
    end() { calls.push(['end']); },
  };
  const device = {
    createCommandEncoder: () => ({ beginComputePass: () => pass, finish: () => 'cmd' }),
    queue: { submit(batch) { submits.push(batch); } },
  };
  const sheet = {
    device, K: 3, act: [0, 2], b: { ARGS: 'ARGS' },
    p: { fmix_wake: 'fmix_wake', fmix_wake_tiles: 'fmix_wake_tiles' },
    bg: { fmix_wake: {}, fmix_wake_tiles: {} },
  };
  encodeFilmMixWake(sheet);
  assert.deepEqual(calls, [['fmix_wake', 'direct', [1]], ['fmix_wake_tiles', 'indirect', 'ARGS', 84], ['end']]);
  assert.equal(submits.length, 1);

  // Empty active pigment list still bumps CTR[15] with 1 workgroup and skips tile dispatch
  calls.length = 0; sheet.act = [];
  encodeFilmMixWake(sheet);
  assert.deepEqual(calls, [['fmix_wake', 'direct', [1]], ['end']]);

  // Zero pigments submits nothing
  calls.length = 0; sheet.K = 0;
  encodeFilmMixWake(sheet);
  assert.deepEqual(calls, []);
});

test('fmix_wake matches whole-sheet wake on a tile leaving the active set and proves CTR[15] bump is required', () => {
  const sim = makeFilmMixSim(64, 64, 2);
  const t0 = sim.tileOf(4, 4), t1 = sim.tileOf(50, 50);
  sim.paint(4, 4, 1, [0.4, 0.2]);
  sim.paint(50, 50, 1, [0.3, 0.1]);

  // Pre-dry step stamps FR > 0, GE > 0, ST = 1 on both tiles
  for (const st of [sim.whole, sim.active, sim.naiveNoBump]) sim.stepBlocks(st, [t0, t1], [0, 1]);

  // During dry(), tile t0 dries early and LEAVES TL; tile t1 dries on the final step (still in TL)
  sim.paint(4, 4, 0, [0, 0]);
  sim.paint(50, 50, 0, [0, 0]);
  sim.wakeWhole(sim.whole);
  sim.wakeActive(sim.active, [t1], [0, 1], { bump: true });
  sim.wakeActive(sim.naiveNoBump, [t1], [0, 1], { bump: false });

  // After dry(), fresh paint is laid into t0 (smaller than pre-dry GE!) and t1
  sim.paint(4, 4, 1, [0.1, 0.05]);
  sim.paint(50, 50, 1, [0.1, 0.05]);
  const fWhole = sim.stepBlocks(sim.whole, [t0, t1], [0, 1]);
  const fActive = sim.stepBlocks(sim.active, [t0, t1], [0, 1]);
  const fNaive = sim.stepBlocks(sim.naiveNoBump, [t0, t1], [0, 1]);

  assert.deepEqual(fActive, fWhole, 'CTR[15]-bumped active wake matches whole-sheet wake bit-for-bit');
  const b0 = Math.floor(4 / 4) * Math.ceil(64 / 4) + Math.floor(4 / 4);
  assert.notEqual(fNaive.get(`0:${b0}`), fWhole.get(`0:${b0}`), 'without CTR[15] bump, tile leaving TL keeps stale ST and corrupts F');
});

test('fmix_wake matches whole-sheet wake across tile borders, two separate puddles, empty set and inactive pigments', () => {
  // Non-multiple-of-16 sheet (37 x 29) with puddles straddling tile border x=15/16 and y=15/16
  const sim = makeFilmMixSim(37, 29, 2);
  const borderTiles = [sim.tileOf(15, 15), sim.tileOf(16, 15), sim.tileOf(15, 16), sim.tileOf(16, 16)];
  const farTile = sim.tileOf(36, 28);
  sim.paint(15, 15, 1, [0.25, 0.15]);
  sim.paint(16, 15, 1, [0.25, 0.15]);
  sim.paint(15, 16, 1, [0.25, 0.15]);
  sim.paint(36, 28, 1, [0.35, 0.05]);
  const all = [...borderTiles, farTile];
  sim.stepBlocks(sim.whole, all, [0, 1]);
  sim.stepBlocks(sim.active, all, [0, 1]);

  // Empty-set wake: all tiles dry and left TL (tl = []), and pigment 1 temporarily inactive
  for (const [x, y] of [[15, 15], [16, 15], [15, 16], [36, 28]]) sim.paint(x, y, 0, [0, 0]);
  sim.wakeWhole(sim.whole);
  sim.wakeActive(sim.active, [], [0], { bump: true });

  // Re-wet across tile border and far puddle with both pigments active again
  sim.paint(15, 15, 1, [0.08, 0.04]);
  sim.paint(16, 15, 1, [0.12, 0.06]);
  sim.paint(36, 28, 1, [0.05, 0.02]);
  assert.deepEqual(
    sim.stepBlocks(sim.active, all, [0, 1]),
    sim.stepBlocks(sim.whole, all, [0, 1]),
    'tile borders, two puddles, empty TL and inactive pigment all match bit-for-bit',
  );

  // Partial-wet wake: one puddle dried and left TL, second puddle still wet in TL
  sim.paint(15, 15, 0, [0, 0]);
  sim.paint(16, 15, 0, [0, 0]);
  sim.wakeWhole(sim.whole);
  sim.wakeActive(sim.active, [farTile], [0, 1], { bump: true });
  sim.paint(15, 15, 1, [0.04, 0.02]);
  sim.paint(36, 28, 1, [0.09, 0.02]); // adds +0.04 to still-wet puddle
  assert.deepEqual(
    sim.stepBlocks(sim.active, all, [0, 1]),
    sim.stepBlocks(sim.whole, all, [0, 1]),
    'still-wet puddle in TL keeps exact incremental freshness while dried puddle resets',
  );
});
