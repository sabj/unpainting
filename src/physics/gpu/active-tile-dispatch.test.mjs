import test from 'node:test';
import assert from 'node:assert/strict';
import { GpuSheet, SRC, analyse } from './stepfull.mjs';
import { FINISH_WET_SCAN } from './finish-wet-scan.mjs';
import { edgeFeedWgsl, EF_TAIL } from './edge-feed-wgsl.mjs';
import { encodeEfWatch, EF_FOOT_DIRTY_OFFSET } from './active-tile-dispatch.mjs';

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
