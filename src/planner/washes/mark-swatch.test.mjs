import test from 'node:test';
import assert from 'node:assert/strict';
import { representativeMark, representativeMarks, markKey, markLayout, readMark, washPatch } from './mark-swatch.mjs';
import { SWATCH } from '../config/scrap-swatch.mjs';

const touch = (x, y, len, r = 3) => ({ radiusMm: r, points: [[x, y, 0.2], [x + len / 2, y, 0.9], [x + len, y, 0.15]] });

test('the mark that stands for a passage is the stroke at the middle of its planned cover, moved to the origin', () => {
  const m = representativeMark([touch(10, 10, 4), touch(50, 20, 8), touch(30, 30, 20)]);
  assert.equal(m.lengthMm, 20, 'half the passage\'s planned paint lies in its longest stroke'); assert.deepEqual(m.points[0].slice(0, 2), [0, 0]); assert.equal(m.radiusMm, 3);
  assert.ok(Math.abs(m.pressure - (0.2 + 0.9 + 0.15) / 3) < 1e-9);
  assert.equal(representativeMark([]), null);
});

test('several marks stand for a passage whose marks differ: one from each equal share of its planned cover, light and heavy', () => {
  const light = (x, len) => ({ radiusMm: 6, points: [[x, 0, 0.05], [x + len, 0, 0.1]] }), heavy = (x, len) => ({ radiusMm: 6, points: [[x, 0, 0.4], [x + len, 0, 0.7]] });
  const strokes = [...Array.from({ length: 30 }, (_, i) => light(i, 6)), ...Array.from({ length: 6 }, (_, i) => heavy(i, 25))];
  const three = representativeMarks(strokes, 3);
  assert.equal(three.length, 3);
  assert.ok(three[0].pressure < 0.1 && three[2].pressure > 0.5, 'a light touch and a heavy stroke are both tried');
  assert.ok(three[1].pressure > 0.5, 'most of the planned paint is in the heavy strokes, though there are five times as many light ones');
  assert.equal(representativeMarks([touch(0, 0, 8)], 3).length, 1, 'one stroke is tried once');
  assert.deepEqual(representativeMarks([], 3), []);
  assert.throws(() => representativeMarks(strokes, 0), /whole number/);
});

test('markKey shares nearby geometry and orientation while separating brush, contact, pressure profile, speed, length and shape class', () => {
  const a = representativeMark([touch(0, 0, 8)]), b = representativeMark([touch(5, 5, 8.4)]);
  const rotated = representativeMark([{ radiusMm: 3, points: [[0, 0, 0.2], [2.8, 2.8, 0.9], [5.66, 5.66, 0.15]] }]);
  assert.equal(markKey(a), markKey(b), 'slight position and length jitter share a reading');
  assert.equal(markKey(a), markKey(rotated), 'rotation of a non-fixed stroke shares a reading');
  assert.notEqual(markKey(a), markKey(representativeMark([touch(0, 0, 8, 1)])));
  assert.notEqual(markKey(a), markKey(representativeMark([touch(0, 0, 20)])));
  assert.notEqual(markKey(a), markKey(representativeMark([{ radiusMm: 3, points: [[0, 0, 0.4], [4, 0, 0.4], [8, 0, 0.4]] }])), 'even vs swell pressure profile');
  assert.notEqual(markKey(a), markKey(representativeMark([{ radiusMm: 3, points: [[0, 0, 0.2, 20], [4, 0, 0.9, 20], [8, 0, 0.15, 20]] }])), 'speed class');
  assert.notEqual(markKey(a), markKey(representativeMark([{ radiusMm: 3, points: [[0, 0, 0.2], [4, 4, 0.9], [0, 8, 0.15]] }])), 'bent vs straight shape class');
});

test('diagonal native mark layouts align horizontally to avoid giant square scraps while flats keep orientation', () => {
  const diag = representativeMark([{ kit: { shape: 'rigger', widthMm: 1.2 }, radiusMm: 0.6, points: [[0, 0, 0.3], [28, 28, 0.3]] }]);
  const L = markLayout(diag, 0.26);
  assert.equal(L.mm, 0.26);
  assert.ok(L.width > 150 && L.height < 60, `expected narrow horizontal strip, got ${L.width}x${L.height}`);
  for (const held of [undefined, 'fixed']) {
    const flatMark = representativeMark([{ kit: { shape: 'flat', widthMm: 3 }, flat: true, angle: 45, ...(held ? { held } : {}), radiusMm: 1.5, points: [[0, 0, 0.6], [10, 10, 0.6]] }]);
    const F = markLayout(flatMark, 0.26);
    assert.ok(F.height > 60, `flat (${held ?? 'turning'}) keeps sheet orientation, got ${F.width}x${F.height}`);
  }
});

test('the swatch sets the mark out apart from its copies, inside the scrap, at the sheet\'s cell size when it fits', () => {
  const L = markLayout(representativeMark([touch(0, 0, 8, 1.3)]), 0.23);
  assert.equal(L.mm, 0.23); assert.ok(L.copies >= 2 && L.copies <= 4);
  for (const p of L.paths.flat()) assert.ok(p.x > 0 && p.x < L.width && p.y > 0 && p.y < L.height);
  assert.ok(Math.abs(L.paths[1][0].y - L.paths[0][0].y) >= 2 * 1.3 / 0.23, 'copies do not touch');
  assert.ok(L.mask.reduce((a, v) => a + v, 0) > 50);
  // a wide brush is tried on wider cells, never under six to its radius, however long the mark: tried at two to its
  // radius a 5 mm round read a fifth less paint than it lays
  for (const [long, r] of [[60, 6], [52, 2.5], [150, 4]]) {
    const big = markLayout(representativeMark([touch(0, 0, long, r)]), 0.23);
    assert.ok(r / big.mm >= 6 - 1e-9, `${r / big.mm} cells to a ${2 * r} mm round's radius`); assert.ok(big.copies >= 1);
    for (const p of big.paths.flat()) assert.ok(p.x > 0 && p.x < big.width && p.y > 0 && p.y < big.height);
  }
});

test('a swatch is read at its core: a narrow track at full film reads full, with its coverage beside it', () => {
  const mask = new Uint8Array(100).fill(1), th = new Float32Array(100);
  for (let i = 0; i < 60; i++) th[i] = 0.3;
  const r = readMark(th, mask, 0.3);
  assert.ok(Math.abs(r.delivered - 1) < 1e-6); assert.ok(Math.abs(r.whole - 0.6) < 1e-6); assert.ok(Math.abs(r.coverage - 0.6) < 1e-6); assert.ok(Math.abs(r.covered - 1) < 1e-6, 'where the paint lies it is the full film');
  assert.ok(Math.abs(r.mass - 0.6) < 1e-6);
});

test('a mark is charged by all the paint it lays: what runs past its planned footprint counts', () => {
  const mask = new Uint8Array(100), th = new Float32Array(100).fill(0.03);
  for (let i = 0; i < 10; i++) mask[i] = 1;
  const r = readMark(th, mask, 0.3);
  assert.ok(Math.abs(r.whole - 0.1) < 1e-6, 'a tenth of the planned film inside the footprint');
  assert.ok(Math.abs(r.mass - 1) < 1e-5, `but the planned paint is all on the scrap: ${r.mass}`);
});

test('a mass is tried as a mass: copies stepped over one another about as deep as the passage\'s marks, keyed apart from lone marks', () => {
  const lone = representativeMark([touch(0, 0, 8, 1.5)]), mass = { ...lone, depth: 3.1 };
  const L = markLayout(mass, 0.23);
  assert.ok(L.copies >= 4, `${L.copies} copies`); assert.ok(L.cover > 2 && L.cover < 4, `cover ${L.cover}`);
  assert.ok(Math.abs(markLayout({ ...lone, depth: 1.1 }, 0.23).cover - 1) < 0.05, 'marks apart do not overlap');
  assert.notEqual(markKey(lone), markKey(mass)); assert.equal(markKey({ ...lone, depth: 1.1 }), markKey(lone));
});

test('a native point swatch preserves zero and very light contact rather than inventing a 0.05 pressure floor', () => {
  const m = representativeMark([{ radiusMm: .6, points: [[4,4,.005],[6,4,0],[9,4,.03]] }]);
  assert.deepEqual(m.points.map(q => q[2]), [.005, 0, .03]);
  assert.equal(markLayout(m, .26).mm, .26);
});

test('a wash is tried as a patch of its own lanes, overlapping as deep, and read where every lane has its neighbours', () => {
  const lane = { radiusMm: 5, kit: { shape: 'round', widthMm: 10 }, points: [[0, 0, 0.2], [10, 1, 0.8], [90, 2, 0.8], [100, 0, 0.1]] };
  for (const depth of [1, 1.5, 2.5, 4]) {
    const patch = washPatch({ ...representativeMark([lane]) }, depth), L = markLayout(patch, 0.26), r = patch.radiusMm / L.mm;
    assert.equal(L.cover, depth); assert.equal(patch.pressure, 0.8);
    const rows = new Set(); for (let i = 0; i < L.mask.length; i++) if (L.mask[i]) rows.add((i / L.width) | 0);
    assert.ok(rows.size, 'there is a middle to read');
    let sum = 0; for (const y of rows) for (const p of L.paths) if (Math.abs(p[0].y - y - 0.5) < r) sum++;
    assert.ok(Math.abs(sum / rows.size - depth) < 0.35, `${sum / rows.size} lanes over a row of the middle, wanted ${depth}`);
    for (const p of L.paths.flat()) assert.ok(p.x > 0 && p.x < L.width && p.y > 0 && p.y < L.height);
  }
  // like washes share a swatch; a lifted path has none
  assert.deepEqual(washPatch(representativeMark([lane]), 2.4), washPatch(representativeMark([{ ...lane, points: lane.points.map(([x, y, p]) => [x * 1.02 + 3, y, p]) }]), 2.55));
  assert.equal(washPatch(representativeMark([{ radiusMm: 5, points: [[0, 0, 0], [40, 0, 0]] }]), 2), null);
});

test('a long scribbled mark is tried on a stretch of itself at its usual pressure', () => {
  const zig = Array.from({ length: 400 }, (_, i) => [10 * (i % 2) + 0.05 * i, i * 0.5, i < 40 ? 0.2 : 0.7]);
  const whole = representativeMark([{ radiusMm: 1.5, points: zig }]), L = markLayout(whole, 0.26);
  assert.ok(whole.lengthMm > 3000); assert.ok(L.width * L.height < 200_000, `${L.width}x${L.height}`);
  const p = L.paths[0].map(q => q.p), mean = p.reduce((a, v) => a + v, 0) / p.length; assert.ok(Math.abs(mean - whole.pressure) < 0.08, `pressed ${mean}, the whole mark ${whole.pressure}`);
  const short = representativeMark([{ radiusMm: 1.5, points: zig.slice(0, 12) }]); assert.ok(short.lengthMm < 130);
  assert.ok(markLayout(short, 0.26).paths[0].length > 12, 'a shorter one is tried whole');
});
