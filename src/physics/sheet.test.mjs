import test from 'node:test';
import assert from 'node:assert/strict';
import { makePaper } from './paper.mjs';
import { createSheet, deposit, soak, step, blot, dry, fix, totals, tapeSheet, DEFAULTS } from './sheet.mjs';

const pigments = [{ K: [0.35, 0.49, 0.66], S: [0.06, 0.025, 0.014], rho: 0.05, omega: 1.4, gamma: 0.15 }];
const wetBlock = (w = 64) => {
  const sheet = createSheet(makePaper(w, w, { seed: 5 }), pigments);
  for (let y = 16; y < 48; y++) for (let x = 16; x < 48; x++) deposit(sheet, y * w + x, 0.8, [0.05]);
  step(sheet);
  return sheet;
};

// what a full or partial contact leaves: the held film plus the unwicked share of the free film
const waterLeft = (W0, strength, contact = 1) => DEFAULTS.film + (W0 - DEFAULTS.film) * (1 - Math.min(1, strength * contact / 0.5));

test('a tissue wicks the free film down toward the held film and takes its share of the suspended pigment, and nothing beside it', () => {
  const sheet = wetBlock(), w = sheet.w;
  const mask = new Uint8Array(sheet.n);
  for (let y = 16; y < 48; y++) for (let x = 16; x < 32; x++) mask[y * w + x] = 1;   // half the block
  const W0 = Float32Array.from(sheet.W), G0 = Float32Array.from(sheet.G[0]);
  const s0 = Float32Array.from(sheet.s), P0 = Float32Array.from(sheet.P[0]), D0 = Float32Array.from(sheet.D[0]);
  const strength = 0.28, pigmentShare = 0.75; // light press (eff <= 0.30): free film only, pores untouched
  const taken = blot(sheet, mask, { strength, pigmentShare });
  let water = 0, pigment = 0, pressed = 0;
  for (let i = 0; i < sheet.n; i++) {
    const wet = mask[i] && sheet.M[i] && W0[i] >= DEFAULTS.film;
    if (wet) {
      const left = waterLeft(W0[i], strength), q = G0[i] * pigmentShare;
      assert.ok(Math.abs(sheet.W[i] - left) < 1e-6, `water left at ${i}`);
      assert.ok(Math.abs(sheet.G[0][i] - (G0[i] - q)) < 1e-7, `pigment left at ${i}`);
      water += W0[i] - left; pigment += q; pressed++;
    } else {
      assert.equal(sheet.W[i], W0[i], `water changed outside the tissue at ${i}`);
      assert.equal(sheet.G[0][i], G0[i], `pigment changed outside the tissue at ${i}`);
    }
    assert.equal(sheet.s[i], s0[i], `pore water changed at ${i}`);
    assert.equal(sheet.P[0][i], P0[i], `pore pigment changed at ${i}`);
    assert.equal(sheet.D[0][i], D0[i], `deposit changed at ${i}`);
  }
  assert.ok(pressed > 0, 'the tissue found no wet cells to press');
  assert.ok(Math.abs(taken.water - water) < 1e-5, `${taken.water} != ${water}`);
  assert.ok(Math.abs(taken.pigment[0] - pigment) < 1e-6, `${taken.pigment[0]} != ${pigment}`);
});

test('a firm full contact leaves matte paper; a partial contact wicks that share of the free film, pigment in proportion', () => {
  const sheet = wetBlock(), w = sheet.w, mask = new Float32Array(sheet.n);
  for (let y = 16; y < 48; y++) for (let x = 16; x < 32; x++) mask[y * w + x] = 1;       // full contact
  for (let y = 16; y < 48; y++) for (let x = 32; x < 48; x++) mask[y * w + x] = 0.4;     // partial contact
  const W0 = Float32Array.from(sheet.W), G0 = Float32Array.from(sheet.G[0]), P0 = Float32Array.from(sheet.P[0]);
  const strength = 0.65, pigmentShare = 0.9;
  const taken = blot(sheet, mask, { strength, pigmentShare });
  let pigment = 0, full = 0, part = 0;
  for (let y = 16; y < 48; y++) for (let x = 16; x < 48; x++) {
    const i = y * w + x, c = mask[i];
    assert.ok(Math.abs(sheet.G[0][i] - G0[i] * (1 - pigmentShare * c)) < 1e-7, `pigment left at ${i}`);
    pigment += (G0[i] - sheet.G[0][i]) + (P0[i] - sheet.P[0][i]);
    if (c === 1) { full++; assert.ok(sheet.W[i] < DEFAULTS.film && sheet.W[i] < DEFAULTS.levelFloor, 'a firm full contact dries below the held film and does not level'); }
    else { part++; assert.ok(Math.abs(sheet.W[i] - waterLeft(W0[i], strength, c)) < 1e-6 && sheet.W[i] > DEFAULTS.film + 1e-4, 'a light partial contact leaves free film'); }
  }
  assert.ok(full > 0 && part > 0);
  assert.ok(Math.abs(taken.pigment[0] - pigment) < 1e-5);
});

test('settled pigment stays under a tissue unless a loose share is given, then each pigment gives up its own share by contact', () => {
  const two = [pigments[0], { ...pigments[0], omega: 20 }], w = 16;
  const wet = () => { const sheet = createSheet(makePaper(w, w, { seed: 5 }), two); for (let i = 0; i < 2 * w; i++) { deposit(sheet, i, 0.3, [0.05, 0.05]); sheet.D[0][i] = sheet.D[1][i] = 0.02; sheet.P[0][i] = 0.01; } return sheet; };
  const mask = new Float32Array(w * w); mask.fill(1, 0, w); mask.fill(0.5, w, 2 * w);
  const plain = wet(), D0 = Float32Array.from(plain.D[0]);
  blot(plain, mask, { strength: 0.65, pigmentShare: 0.9 });
  assert.deepEqual(plain.D[0], D0, 'no loose share: the deposit does not lift');
  const loose = wet(), taken = blot(loose, mask, { strength: 0.65, pigmentShare: 0.9, looseShare: [0.8, 0.2] });
  for (const [i, c] of [[3, 1], [w + 3, 0.5]]) {
    assert.ok(Math.abs(loose.D[0][i] - 0.02 * (1 - 0.8 * c)) < 1e-7, 'the lifting pigment gives up its share of the deposit');
    assert.ok(Math.abs(loose.D[1][i] - 0.02 * (1 - 0.2 * c)) < 1e-7, 'the staining pigment keeps most of its deposit');
    assert.ok(Math.abs(loose.G[1][i] - 0.05 * (1 - 0.9 * c)) < 1e-7, 'suspended pigment lifts alike');
    assert.equal(loose.P[0][i], Math.fround(0.01), 'pore pigment stays');
  }
  assert.ok(Math.abs(taken.pigment[0] - 1.5 * w * (0.05 * 0.9 + 0.02 * 0.8)) < 1e-5 && Math.abs(taken.pigment[1] - 1.5 * w * (0.05 * 0.9 + 0.02 * 0.2)) < 1e-5, 'the inventory counts both');
  for (const bad of [[0.5], [0.5, 1.2], [0.5, NaN]]) assert.throws(() => blot(wet(), mask, { looseShare: bad }), RangeError);
});

test('a tissue on paper with no film takes nothing, dry or damp', () => {
  const sheet = createSheet(makePaper(32, 32, { seed: 5 }), pigments);
  for (let i = 0; i < 64; i++) soak(sheet, i, 0.01, [0.02]);   // into the pores, nothing standing
  const mask = new Uint8Array(sheet.n).fill(1);
  const s0 = Float32Array.from(sheet.s), P0 = Float32Array.from(sheet.P[0]), D0 = Float32Array.from(sheet.D[0]);
  const taken = blot(sheet, mask, { strength: 1, pigmentShare: 1 });
  assert.equal(taken.water, 0);
  assert.equal(taken.pigment[0], 0);
  assert.ok(sheet.W.every(v => v === 0));
  assert.deepEqual(sheet.s, s0);
  assert.deepEqual(sheet.P[0], P0);
  assert.deepEqual(sheet.D[0], D0);
});

test('a blot mask has to cover the sheet, and its shares have to be fractions', () => {
  const sheet = createSheet(makePaper(16, 16, { seed: 5 }), pigments);
  assert.throws(() => blot(sheet, new Uint8Array(4)), RangeError);
  for (const bad of [-0.1, 1.5, NaN]) {
    assert.throws(() => blot(sheet, new Uint8Array(sheet.n), { strength: bad }), RangeError);
    assert.throws(() => blot(sheet, new Uint8Array(sheet.n), { pigmentShare: bad }), RangeError);
  }
});

test('a fractional blot mask goes onto the tape in thousandths over the whole sheet; a binary one as it always did', () => {
  const sheet = wetBlock(48), w = sheet.w, rect = [16, 16, 16, 16], mask = new Float32Array(16 * 16), tape = [];
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) mask[y * 16 + x] = +Math.max(0, 1 - Math.hypot(x - 7.5, y - 7.5) / 8).toFixed(3);
  const bin = new Uint8Array(sheet.n); bin[24 * w + 24] = 1;
  sheet._tape = true; tapeSheet(tape);
  try { blot(sheet, mask, { strength: 0.5, pigmentShare: 0.85, looseShare: [0.25], rect }); blot(sheet, bin, { strength: 0.5, pigmentShare: 0.75 }); } finally { tapeSheet(null); }
  assert.deepEqual([tape.length, tape[0].k, tape[0].div, tape[0].m.length, tape[0].s, tape[0].p, tape[0].l], [2, 'b', 1000, sheet.n, 0.5, 0.85, [0.25]]);
  assert.ok(tape[0].m.every(Number.isInteger), 'thousandths are whole numbers');
  assert.equal(tape[0].m[(16 + 7) * w + 16 + 7], Math.round(1000 * mask[7 * 16 + 7]), 'the rectangle lands at its place on the sheet');
  assert.equal(tape[0].m[0], 0);
  assert.deepEqual(tape[1], { k: 'b', m: Array.from(bin), s: 0.5, p: 0.75 });
});

test('a firm tissue press couples (W, S) by proud cold-press relief: crests dry below film and draw down pore water and pigment while conserving mass', () => {
  const sheet = wetBlock(48), w = sheet.w, mask = new Uint8Array(sheet.n);
  for (let y = 16; y < 32; y++) for (let x = 16; x < 32; x++) {
    const i = y * w + x;
    mask[i] = 1;
    sheet.s[i] = sheet.paper.capacity[i] * 0.8;
    sheet.P[0][i] = 0.02;
  }
  const W0 = Float32Array.from(sheet.W), s0 = Float32Array.from(sheet.s), G0 = Float32Array.from(sheet.G[0]), P0 = Float32Array.from(sheet.P[0]);
  const taken = blot(sheet, mask, { strength: 0.65, pigmentShare: 0.92 });
  let dWater = 0, dPig = 0, crestW = 0, crestS = 0, crestN = 0, hollowW = 0, hollowS = 0, hollowN = 0;
  for (let y = 16; y < 32; y++) for (let x = 16; x < 32; x++) {
    const i = y * w + x;
    assert.ok(sheet.W[i] < DEFAULTS.film, `firm press dries surface film below DEFAULTS.film at ${i}: ${sheet.W[i]}`);
    assert.ok(sheet.s[i] < s0[i], `firm press draws down pore saturation at ${i}`);
    assert.ok(sheet.P[0][i] < P0[i], `firm press draws down mobile pore pigment at ${i}`);
    dWater += (W0[i] - sheet.W[i]) + (s0[i] - sheet.s[i]);
    dPig += (G0[i] - sheet.G[0][i]) + (P0[i] - sheet.P[0][i]);
    const tl = sheet.paper.toothLo + sheet.paper.toothSpan * sheet.paper.tooth[i];
    if (sheet.paper.height[i] > tl + 0.02) { crestW += sheet.W[i]; crestS += sheet.s[i] / s0[i]; crestN++; }
    else if (sheet.paper.height[i] < tl - 0.02) { hollowW += sheet.W[i]; hollowS += sheet.s[i] / s0[i]; hollowN++; }
  }
  assert.ok(crestN > 10 && hollowN > 10);
  assert.ok(crestW / crestN < hollowW / hollowN, 'proud crests dry surface film further than hollows');
  assert.ok(crestS / crestN < hollowS / hollowN, 'proud crests draw down pore saturation further than hollows');
  assert.ok(Math.abs(taken.water - dWater) < 1e-4, `water conserved: ${taken.water} vs ${dWater}`);
  assert.ok(Math.abs(taken.pigment[0] - dPig) < 1e-5, `pigment conserved: ${taken.pigment[0]} vs ${dPig}`);
});

test('blot closes zero-water cells after both pickup loops and keeps sub-wetEps films active until dry()', () => {
  // Exact zero-water closure: G=1, D=0.25, pigmentShare=0.75, looseShare=[0.2] -> 0.80 removed, 0.45 deposited.
  const paper = makePaper(4, 4, { seed: 5 });
  paper.tooth = null;
  paper.height[0] = 50; // forces proudMod = 1 so strength=1 drains W[0] to exact 0
  const sheet = createSheet(paper, pigments);
  deposit(sheet, 0, 0.2, [1]);
  sheet.s[0] = 0;
  sheet.D[0][0] = 0.25;
  const mask = new Uint8Array(sheet.n);
  mask[0] = 1;
  const taken = blot(sheet, mask, { strength: 1, pigmentShare: 0.75, looseShare: [0.2] });
  assert.equal(sheet.W[0], 0);
  assert.equal(sheet.M[0], 0);
  assert.equal(sheet.G[0][0], 0);
  assert.ok(Math.abs(taken.pigment[0] - 0.80) < 1e-6, `expected 0.80 removed, got ${taken.pigment[0]}`);
  assert.ok(Math.abs(sheet.D[0][0] - 0.45) < 1e-6, `expected 0.45 deposited, got ${sheet.D[0][0]}`);

  // Sub-wetEps positive film: stays active (M=1) so dry()+fix() settles G cleanly with mass conserved.
  const p2 = makePaper(4, 4, { seed: 5 });
  const tl = p2.toothLo + p2.toothSpan * p2.tooth[0];
  p2.height[0] = tl + 2.2 * Math.max(1e-4, (p2.relief || 0.25) * 0.4); // proudMod ~ 0.99 -> leaves 0 < W <= wetEps
  const s2 = createSheet(p2, pigments);
  deposit(s2, 0, 0.2, [0.5]);
  s2.s[0] = 0;
  const m2 = new Uint8Array(s2.n);
  m2[0] = 1;
  blot(s2, m2, { strength: 1, pigmentShare: 0.5 });
  assert.ok(s2.W[0] > 0 && s2.W[0] <= DEFAULTS.wetEps, `expected 0 < W <= wetEps, got ${s2.W[0]}`);
  assert.equal(s2.M[0], 1, 'sub-wetEps positive film stays active');
  const pigAfterBlot = totals(s2).pig[0];
  dry(s2);
  fix(s2);
  assert.equal(s2.G[0][0], 0, 'zero stranded G after dry()+fix()');
  assert.ok(Math.abs(totals(s2).pig[0] - pigAfterBlot) < 1e-5, 'pigment conserved across dry()+fix()');
});
