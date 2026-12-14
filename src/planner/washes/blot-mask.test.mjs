import test from 'node:test';
import assert from 'node:assert/strict';
import { blotContacts, blotFootprintMask, blotPickup, BLOT_DEFAULT_MM, BLOT_FIRMNESS } from './blot-mask.mjs';
import { inside } from '../script/script-marks.mjs';
import { makePaper } from '../../physics/paper.mjs';

const P = { id: 't', widthMm: 24, strokes: [{ at: [20, 20] }] };
const cellMm = 0.125, w = 320, h = 320;
const mask = (paper = null, seed = 5, p = P) => blotFootprintMask(blotContacts(p, { seed }), w, h, cellMm, paper);
const sum = a => a.reduce((s, v) => s + v, 0);

test('a firmer press takes more: the words and the numbers, and nothing else is a firmness', () => {
  assert.deepEqual(BLOT_FIRMNESS, ['light', 'medium', 'firm']);
  const [light, medium, firm] = BLOT_FIRMNESS.map(blotPickup);
  assert.ok(light.strength < medium.strength && medium.strength < firm.strength);
  assert.ok(light.pigmentShare < medium.pigmentShare && medium.pigmentShare < firm.pigmentShare && firm.pigmentShare <= 1);
  assert.ok(medium.strength >= 0.5, 'a medium press wicks the whole free film (sheet.mjs: strength 0.5 at full contact)');
  assert.ok(blotPickup(0.2).strength < blotPickup(0.9).strength && blotPickup(0.2).pigmentShare < blotPickup(0.9).pigmentShare);
  assert.deepEqual(blotPickup(1), { strength: 0.65, pigmentShare: 0.93 });
  for (const bad of [0, -1, 1.5, NaN, 'heavy', null, [0.5]]) assert.throws(() => blotPickup(bad), RangeError);
});

test('blot mask is deterministic for a seed and differs between seeds', () => {
  assert.deepEqual(mask(), mask());
  assert.notDeepEqual(mask(null, 5), mask(null, 6));
});

test('blot mask is fractional in [0, 1], full inside and zero far away', () => {
  const m = mask(); let part = 0, full = 0;
  for (const v of m) { assert.ok(v >= 0 && v <= 1); if (v > 0 && v < 1) part++; if (v === 1) full++; }
  assert.ok(part > 100 && full > 1000, `${part} partial, ${full} full`);
  assert.equal(m[0], 0);
  assert.equal(sum(blotFootprintMask([], w, h, cellMm)), 0);
});

// the distance from the press's centre to the last full-contact cell, in 72 directions
function radii(m, c) {
  const rs = [];
  for (let a = 0; a < 72; a++) {
    const th = a * Math.PI / 36; let r = 0;
    for (let s = 0; s < 30; s += 0.1) { const x = Math.round((c.x + s * Math.cos(th)) / cellMm), y = Math.round((c.y + s * Math.sin(th)) / cellMm); if (x >= 0 && y >= 0 && x < w && y < h && m[y * w + x] >= 0.99) r = s; }
    rs.push(r);
  }
  return rs;
}

test('the contact edge is torn: its radius jitters between neighbouring directions', () => {
  const rs = radii(mask(), blotContacts(P, { seed: 5 })[0]);
  let jitter = 0; for (let i = 0; i < rs.length; i++) jitter += Math.abs(rs[i] - rs[(i + 1) % rs.length]);
  assert.ok(jitter / rs.length > 0.25, `mean neighbour jitter ${jitter / rs.length} mm`);
});

test('the edge is neither a stair-step nor a box: it is graded over a cell or more and no straighter along the axes', () => {
  const m = mask(); let graded = 0, hard = 0, rows = 0, cols = 0;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x; if (m[i] < 0.5) continue;
    const dx = Math.max(Math.abs(m[i] - m[i + 1]), Math.abs(m[i] - m[i - 1])), dy = Math.max(Math.abs(m[i] - m[i + w]), Math.abs(m[i] - m[i - w]));
    if (Math.max(dx, dy) < 0.02) continue;                      // inside, not on the edge
    if (Math.max(dx, dy) > 0.95) hard++; else graded++;
    // an edge cell whose edge runs along a row (the step is across rows only) or along a column
    if (dy > 0.3 && dx < 0.05) rows++; if (dx > 0.3 && dy < 0.05) cols++;
  }
  assert.ok(graded > 500 && hard < 0.02 * graded, `${graded} graded edge cells, ${hard} one-cell steps`);
  assert.ok(rows + cols < 0.15 * graded, `${rows} row-aligned and ${cols} column-aligned of ${graded} edge cells`);
  // and across seeds the lifted shape fills less of its box than an ellipse does (0.785): it has bays and tongues
  for (const seed of [1, 2, 3]) {
    const s = mask(null, seed); let x0 = w, x1 = 0, y0 = h, y1 = 0, a = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (s[y * w + x] >= 0.5) { a++; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    assert.ok(a / ((x1 - x0 + 1) * (y1 - y0 + 1)) < 0.75, `seed ${seed} fills ${a / ((x1 - x0 + 1) * (y1 - y0 + 1))} of its box`);
  }
});

test('paper relief: contact reaches farther over crests than over hollows', () => {
  const n = w * h, crest = new Float32Array(n).fill(1), hollow = new Float32Array(n).fill(0);
  assert.ok(sum(mask({ height: crest })) > sum(mask({ height: hollow })) + 50);
});

test('a light press touches unevenly inside its edge; a firm press is even', () => {
  const m = strength => blotFootprintMask(blotContacts(P, { seed: 5 }), w, h, cellMm, null, { strength });
  const firm = m(blotPickup('firm').strength), light = m(blotPickup('light').strength);
  assert.ok(firm.filter(v => v === 1).length > light.filter(v => v === 1).length);
  assert.ok(light.filter(v => v > 0.5 && v < 0.95).length > 200, 'light contact is mottled');
});

test('T10: a 3 mm firm press reaches full centre contact despite inward crumple', () => {
  const paper = makePaper(96, 72, { seed: 3, mmPerCell: 0.5 });
  const p = { id: 'c', widthMm: 3, strokes: [{ at: [24.25, 18.25] }] };
  const m = blotFootprintMask(blotContacts(p, { seed: 11 }), 96, 72, 0.5, paper);
  assert.equal(m[36 * 96 + 48], 1, 'firm centre must touch fully (original contact 0.054556366)');
});

test('supported firm widths keep full centres across seeds and paper relief, while light centres vary', () => {
  const n = 96 * 72, centre = 36 * 96 + 48, light = new Set();
  for (const widthMm of [3, 4, 6, 12, 24, 80]) for (let seed = 0; seed < 16; seed++) {
    const contacts = blotContacts({ id: 'c', widthMm, strokes: [{ at: [24.25, 18.25] }] }, { seed });
    for (const relief of [0, 0.5, 1]) {
      const paper = { height: new Float32Array(n).fill(relief) };
      assert.equal(blotFootprintMask(contacts, 96, 72, 0.5, paper)[centre], 1, `${widthMm} mm, seed ${seed}, relief ${relief}`);
    }
    light.add(blotFootprintMask(contacts, 96, 72, 0.5, null, blotPickup('light'))[centre]);
  }
  assert.ok(light.size > 1, 'light presses keep seed-dependent centre contact');
  assert.ok([...light].some(v => v > 0 && v < 0.95), 'light centres retain partial contact');
});

test('the tissue\'s width sets the size of a press, with a default', () => {
  const area = widthMm => sum(mask(null, 5, { id: 't', widthMm, strokes: [{ at: [20, 20] }] }));
  assert.ok(area(24) > 2.5 * area(12), `${area(24)} against ${area(12)}`);
  assert.deepEqual(blotContacts({ id: 't', strokes: [{ at: [20, 20] }] }, { seed: 5 }), blotContacts({ id: 't', widthMm: BLOT_DEFAULT_MM, strokes: [{ at: [20, 20] }] }, { seed: 5 }));
});

test('a path is a row of overlapping presses along it', () => {
  const p = { id: 'row', widthMm: 8, strokes: [{ points: [[6, 20], [20, 16], [34, 20]] }] }, c = blotContacts(p, { seed: 3 });
  assert.ok(c.length >= 8, `${c.length} presses`);
  for (let i = 1; i < c.length; i++) assert.ok(Math.hypot(c[i].x - c[i - 1].x, c[i].y - c[i - 1].y) < 8, 'neighbours overlap');
  const m = mask(null, 3, p), at = (x, y) => m[Math.round(y / cellMm) * w + Math.round(x / cellMm)];
  for (const [x, y] of [[6, 20], [13, 18], [20, 16], [27, 18], [34, 20]]) assert.ok(at(x, y) >= 0.99, `the path is pressed at ${x}, ${y}`);
  assert.equal(at(20, 34), 0);
});

test('a region is covered: every point well inside it is pressed, and the lifted edge stays near it', () => {
  const region = [[6, 8], [34, 6], [36, 26], [22, 34], [5, 28]], p = { id: 'cloud', widthMm: 10, region };
  for (const seed of [1, 2]) {
    const c = blotContacts(p, { seed }), m = mask(null, seed, p);
    assert.ok(c.every(d => inside([region], d.x, d.y)), 'every press is set down inside the region');
    let missed = 0, far = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const mx = (x + 0.5) * cellMm, my = (y + 0.5) * cellMm, v = m[y * w + x];
      // well inside: 5 mm (a press's half width) from every edge of this convex region
      const deep = inside([region.map(([qx, qy]) => [20.6 + (qx - 20.6) * 0.55, 20.4 + (qy - 20.4) * 0.55])], mx, my);
      if (deep && v < 0.5) missed++;
      if (v >= 0.5 && !inside([region.map(([qx, qy]) => [20.6 + (qx - 20.6) * 1.7, 20.4 + (qy - 20.4) * 1.7])], mx, my)) far++;
    }
    assert.equal(missed, 0, `seed ${seed}: ${missed} cells inside the region were never pressed`);
    assert.equal(far, 0, `seed ${seed}: ${far} pressed cells lie far outside the region`);
  }
});

test('overlapping firm presses reach full pressure at press centers while passage-seeded folds retain interior variation', () => {
  const quad = { id: 'quad', widthMm: 14, strokes: [{ at: [17, 17] }, { at: [23, 17] }, { at: [17, 23] }, { at: [23, 23] }] };
  const m1 = blotFootprintMask(blotContacts(quad, { seed: 1 }), w, h, cellMm);
  const m2 = blotFootprintMask(blotContacts(quad, { seed: 2 }), w, h, cellMm);
  const at = (m, x, y) => m[Math.round(y / cellMm) * w + Math.round(x / cellMm)];
  for (const [x, y] of [[17, 17], [23, 17], [17, 23], [23, 23]]) {
    assert.ok(at(m1, x, y) >= 0.99, `center (${x},${y}) reaches full pressure: ${at(m1, x, y)}`);
  }
  let full = 0, valley = 0, total = 0, diffFull = 0;
  for (let y = Math.round(16 / cellMm); y <= Math.round(24 / cellMm); y += 2) {
    for (let x = Math.round(16 / cellMm); x <= Math.round(24 / cellMm); x += 2) {
      const v1 = m1[y * w + x], v2 = m2[y * w + x];
      total++;
      if (v1 >= 0.999) full++;
      if (v1 < 0.95) valley++;
      if ((v1 >= 0.999) !== (v2 >= 0.999)) diffFull++;
    }
  }
  assert.ok(full > 0 && valley > 0 && full < total, `interior mixes full centers (${full}/${total}) with fold valleys (${valley})`);
  assert.ok(diffFull > 0, 'different passage seeds place full-contact patches at different coordinates');
});
