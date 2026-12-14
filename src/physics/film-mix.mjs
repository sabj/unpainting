// Wet-in-wet spreading of suspended pigment in the surface film (sheet.mjs: filmMixBegin at the start of a step,
// filmMixBox in stepBox section 1b, filmMixEnd at its end; the GPU's film-mix-wgsl.mjs does the same arithmetic in
// float32).
//
// Physics. In a wet film the paint a brush touches in is carried sideways by the small flows the touch sets going: the
// brush's discharge, the surface-tension difference between paint and clean water, the film levelling under it. Over
// seconds their net effect is an effective spreading of the suspended pigment, whose rate rises steeply with how much
// free film stands on the paper and is zero where there is none, and which dies away as the flows do. A filmed sky
// (clouds proof, 3 Dec 2026) sets the scale: a touch on wet paper went from a 7 mm soft edge (10-90% of the tone step)
// to 9-19 mm ten seconds later and about 20 mm at twenty, and stopped; at ten seconds blue into a flooded lavender wash
// read 19-25 mm and a touch on paper just past its shine 4-9 mm; a crisp edge on dry paper stayed crisp.
//
// The law. Each block of cells (below) and pigment keeps a stir: the share of its suspended pigment that is fresh. Paint
// laid since the last step is fresh, read at the start of a step before anything else moves paint (what the block holds
// against what it held at the end of the last step, over every block of the step's wet area, wet yet or not, so paint
// the flow carries into a block is never taken for fresh); a block outside the last step's wet area is all fresh; a
// loss in between (a lift) takes fresh and old pigment alike. The fresh pigment decays as exp(-t / filmMixTau) and goes with
// the pigment the mixing moves (pigment leaving a block carries that block's stir). Across a face between two wet
// blocks the mixing moves pigment down the difference in concentration at D = filmMix * phi(h / filmMixHalf) * the
// larger stir of the two, phi(x) = x^3 / (1 + x^3), h the shallower film (W, mm) of the cells meeting there. Cubic like
// the film's own lubrication mobility (h^3) where the film is thin, so a damp tooth film barely moves paint and dry
// paper not at all; it levels off in a flood. No stir, no mixing: paint laid next to paint of its own strength stays
// put, and a wash standing in a wide bed of clean water stops spreading seconds after it was laid instead of filling
// the bed. filmMix 14, filmMixHalf 0.08 and filmMixTau 6 s (sheet.mjs DEFAULTS) put a stroke laid into paper just past
// its shine, wet paper and a flood at the filmed reaches ten seconds on, growing at most a little more by twenty
// (film-reach.test.mjs).
//
// The sheet left to dry (sheet.mjs dry()) is still: nothing touches it, so from filmMixStill to filmMixWake the stir is
// not taken and the exchange does not run, and the dry over, no pigment is fresh. A wash dried straight after it was
// laid does not mix on in its first seconds of drying; it keeps the darker edge its outward drying flow carries pigment
// into (edge-feed.mjs) and its interior stays as even as it was laid.
//
// It moves suspended pigment (G) only, never settled (D) or soaked (P) pigment, and only between cells that both hold
// a film: nothing crosses into dry paper, so a stroke on dry paper or a wash laid up to a reserved shape keeps its edge.
// Every face moves the same amount out of one cell and into the other: pigment mass is conserved.
//
// Cost. The spread it must reach (10-25 mm) is a hundred cells; an explicit stencil on the cells would need hundreds of
// sweeps a wet-in-wet touch. So it runs on blocks of FM_B x FM_B cells: each connected wet block sums its film and
// pigment over its cells with W > 0, and a block split by a dry or zero-water gap splits into its 4-connected wet
// components (at most FM_MAX_COMP = 8 in a 4 x 4 bipartite grid, statically addressed at slot = 8 * b + c so neither
// CPU nor GPU can ever overflow or diverge in allocation), each exchanging across its own wet micro-faces with
// equal-and-opposite flux and distributing gains/losses strictly within its own component.
const FM_SUBS = 64;
export const FM_B = 4, FM_FACE = 0.225, FM_STILL = 1e-3, FM_T = 4, FM_MAX_COMP = 8;

/**
 * The sub-steps and the rate per sub-step of the film mixing for a step, and the stir a block keeps after it. Fresh paint
 * stirs at 1 when it arrives and its stir decays as exp(-t / filmMixTau): over a step of dt it mixes for
 * tau * (1 - exp(-dt / tau)) seconds' worth (filmMix * that / sub-steps / cell^2 a sub-step), and keeps exp(-dt / tau).
 */
export function filmMixTime(sheet, o) {
  const D = o.filmMix ?? 0, half = o.filmMixHalf ?? 0, tau = o.filmMixTau ?? 0;
  if (!(D > 0) || !(half > 0) || !(tau > 0) || !(o.dt > 0)) return { iters: 0, rate: 0, half: 0, keep: 0 };
  const mm = o.mmPerCell > 0 ? o.mmPerCell : sheet.paper.mmPerCell > 0 ? sheet.paper.mmPerCell : .3;
  const te = -tau * Math.expm1(-o.dt / tau);
  const block = D * te / ((FM_B * mm) ** 2);   // the largest rate a block face can have, a step
  const iters = Math.min(FM_SUBS, Math.max(1, Math.ceil(block / FM_FACE)));
  return { iters, rate: Math.fround(D * te / iters / (mm * mm)), half: Math.fround(half), keep: Math.fround(Math.exp(-o.dt / tau)) };
}

const f = Math.fround, STILL = f(FM_STILL);
// phi(h / half) * h at a face: the share of filmMix and the film's depth there
const faceWeight = (h, half) => { const x = f(h / half), x3 = f(f(x * x) * x); return f(f(x3 / f(1 + x3)) * h); };

/** 4-neighbour flood fill inside a 4 x 4 bitmask, stopping as soon as bits stabilize (15 rounds max). */
function flood4x4(seed, m) {
  let r = seed & m;
  for (let i = 0; i < 15; i++) {
    const next = (r | (((r & 0x7777) << 1) | ((r & 0xEEEE) >>> 1) | ((r << 4) & 0xFFFF) | (r >>> 4))) & m;
    if (next === r) break;
    r = next;
  }
  return r;
}

/** Whether all wet (W > 0) cells inside a 4 x 4 block form one 4-connected component. */
export function connected4x4(m) {
  m &= 0xFFFF;
  if (!m) return true;
  return flood4x4(m & (-m), m) === m;
}

function compAt(lo, hi, bit) {
  const nib = bit < 8 ? ((lo >>> (bit * 4)) & 15) : ((hi >>> ((bit - 8) * 4)) & 15);
  return nib - 1;
}

const slotOf = (b, c) => (b * FM_MAX_COMP + c);

function buffers(sheet) {
  const wc = Math.ceil(sheet.w / FM_B), hc = Math.ceil(sheet.h / FM_B), nc = wc * hc, K = sheet.K;
  const nSlots = FM_MAX_COMP * nc;
  let b = sheet._filmMix;
  if (!b || b.nc !== nc || b.K !== K) {
    const perSlot = () => Array.from({ length: K }, () => new Float32Array(nSlots));
    const perBlk = () => Array.from({ length: K }, () => new Float32Array(nc));
    b = sheet._filmMix = {
      wc, hc, nc, nSlots, K,
      Wc: new Float32Array(nSlots),
      M4: new Float32Array(16 * nc), // 4 faces (left, up, right, down) x 4 micro-faces t=0..3
      G0: perSlot(), GA: perSlot(), GB: perSlot(), FA: perSlot(), FB: perSlot(),
      list: new Int32Array(nc), seen: new Uint8Array(nc),
      // kept from step to step, per pigment and block: the fresh pigment (FR), the suspended pigment in the block's wet
      // cells at the end of the last step (GE) and that step (ST, sheet.steps); `begun` lists the blocks the step began with
      FR: perBlk(), GE: perBlk(), ST: Array.from({ length: K }, () => new Int32Array(nc).fill(-2)), begun: new Int32Array(nc), nBegun: 0,
      // the exchange's tiles: those holding a stirred block, those it runs on (the ring around them), and the lists of each
      tw: Math.ceil(wc / FM_T), stirT: new Uint8Array(Math.ceil(wc / FM_T) * Math.ceil(hc / FM_T)), ringT: new Uint8Array(Math.ceil(wc / FM_T) * Math.ceil(hc / FM_T)),
      tS: new Int32Array(Math.ceil(wc / FM_T) * Math.ceil(hc / FM_T)), tR: new Int32Array(Math.ceil(wc / FM_T) * Math.ceil(hc / FM_T)), ring: new Int32Array(nc),
      mask16: new Uint16Array(nc),
      compLo: new Uint32Array(nc),
      compHi: new Uint32Array(nc),
      nComp: new Uint8Array(nc),
    };
  }
  return b;
}

// each listed block's suspended pigment over its wet cells, row by row, into out[k]
function blockSums(sheet, B, list, nb, out) {
  const { w, h, M, G, K } = sheet, { wc } = B;
  for (let r = 0; r < nb; r++) {
    const b = list[r], bx = (b % wc) * FM_B, by = ((b / wc) | 0) * FM_B;
    for (let k = 0; k < K; k++) {
      const Gk = G[k]; let s = 0;
      for (let y = by; y < by + FM_B && y < h; y++) for (let x = bx; x < bx + FM_B && x < w; x++) { const i = y * w + x; if (M[i] === 1) s = f(s + Gk[i]); }
      out[k][b] = s;
    }
  }
}

/**
 * The start of a step, before anything moves paint: what has come into each block's wet cells since the end of the
 * last step (paint laid between steps) is fresh, stirring at 1; a block outside the last step's boxes is all fresh. A
 * loss since then (a lift) takes fresh and old pigment alike. Every block the step's boxes touch begins (and ends) the
 * step, wet or not, so what the flow carries into a block during the step is in its sum at the step's end.
 */
export function filmMixBegin(sheet, o, boxes) {
  if (!(filmMixTime(sheet, o).iters > 0) || !sheet.K || sheet._filmMix?.still) return;
  const B = buffers(sheet), { K } = sheet, { wc, seen, begun, FR, GE, ST, GA } = B, id = sheet.steps;
  let nb = 0;
  for (const [x0, y0, x1, y1] of boxes) for (let by = y0 >> 2; by <= y1 >> 2; by++) for (let bx = x0 >> 2; bx <= x1 >> 2; bx++) {
    const b = by * wc + bx; if (!seen[b]) { seen[b] = 1; begun[nb++] = b; }
  }
  B.nBegun = nb;
  blockSums(sheet, B, begun, nb, GA);
  for (let r = 0; r < nb; r++) {
    const b = begun[r]; seen[b] = 0;
    for (let k = 0; k < K; k++) {
      const gs = GA[k][b], ge = GE[k][b]; let F;
      if (ST[k][b] !== id - 1) F = gs;
      else { const gain = f(gs - ge); F = gain > 0 ? f(FR[k][b] + gain) : ge > 0 ? f(FR[k][b] * f(gs / ge)) : 0; }
      if (F > gs) F = gs;
      // a stir below FM_STILL is none
      FR[k][b] = F < f(STILL * gs) ? 0 : F;
    }
  }
}

/**
 * The sheet left to dry (sheet.mjs dry()): the brush is away and the film it stirred is still. Until filmMixWake the
 * steps neither take the stir nor run the exchange.
 */
export function filmMixStill(sheet) { if (sheet.K) buffers(sheet).still = true; }

/**
 * The dry over: no pigment is fresh, and the next step takes what stands as laid: each block's suspended pigment over
 * its wet cells, row by row as blockSums, counts as the last step's.
 */
export function filmMixWake(sheet) {
  const B = sheet._filmMix; if (!B?.still) return;
  B.still = false;
  const { w, h, M, G, K } = sheet, { wc, FR, GE, ST } = B;
  for (let k = 0; k < K; k++) { FR[k].fill(0); GE[k].fill(0); ST[k].fill(sheet.steps - 1); }
  for (let y = 0; y < h; y++) {
    const row = (y >> 2) * wc;
    for (let x = 0; x < w; x++) { const i = y * w + x; if (M[i] === 1) { const b = row + (x >> 2); for (let k = 0; k < K; k++) GE[k][b] = f(GE[k][b] + G[k][i]); } }
  }
}

/** The end of a step: each block the step began with keeps its suspended pigment, and its stir decays for the step. */
export function filmMixEnd(sheet, o) {
  const fm = filmMixTime(sheet, o); if (!(fm.iters > 0) || !sheet.K || sheet._filmMix?.still) return;
  const B = buffers(sheet), { K } = sheet, { begun, nBegun, FR, GE, ST } = B, id = sheet.steps, keep = fm.keep;
  blockSums(sheet, B, begun, nBegun, GE);
  for (let r = 0; r < nBegun; r++) {
    const b = begun[r];
    for (let k = 0; k < K; k++) { const ge = GE[k][b], F = FR[k][b]; FR[k][b] = f((F > ge ? ge : F) * keep); ST[k][b] = id; }
  }
  B.nBegun = 0;
}

/**
 * Section 1b of stepBox: the box's wet cells `wl[0..nw)` in raster order, `wf` their wet faces (1 +x, 2 +y), `act[0..nA)`
 * the pigments with any suspended. Returns whether it ran.
 */
export function filmMixBox(sheet, o, wl, wf, nw, act, nA) {
  const fm = filmMixTime(sheet, o); if (!(fm.iters > 0) || !nA || sheet._filmMix?.still) return false;
  const { w, W, G } = sheet, half = fm.half;
  // skipped unless some cell holds both a film and suspended pigment
  let any = false;
  for (let q = 0; q < nw && !any; q++) { const i = wl[q]; if (W[i] > 0) for (let n = 0; n < nA; n++) if (G[act[n]][i] > 0) { any = true; break; } }
  if (!any) return false;
  const B = buffers(sheet), { wc, Wc, M4, G0, GA, GB, FA, FB, list, seen, FR, mask16, compLo, compHi, nComp } = B;

  // 1. Collect touched blocks, build W > 0 connectivity masks, and record unscaled micro-face weights.
  let nb = 0;
  for (let q = 0; q < nw; q++) {
    const i = wl[q], y = (i / w) | 0, x = i - y * w, b = (y >> 2) * wc + (x >> 2);
    if (!seen[b]) {
      seen[b] = 1; list[nb++] = b;
      mask16[b] = 0; compLo[b] = 0; compHi[b] = 0; nComp[b] = 0;
      const mOff = 16 * b;
      for (let e = 0; e < 16; e++) M4[mOff + e] = 0;
    }
    const wi = W[i];
    if (!(wi > 0)) continue;
    const lx = x & 3, ly = y & 3;
    mask16[b] |= 1 << ((ly << 2) | lx);
    const fl = wf[q], mOff = 16 * b;
    if ((fl & 4) && lx === 0) { const wj = W[i - 1]; if (wj > 0) M4[mOff + ly] = faceWeight(wi < wj ? wi : wj, half); }
    if ((fl & 8) && ly === 0) { const wj = W[i - w]; if (wj > 0) M4[mOff + 4 + lx] = faceWeight(wi < wj ? wi : wj, half); }
    if ((fl & 1) && lx === 3) { const wj = W[i + 1]; if (wj > 0) M4[mOff + 8 + ly] = faceWeight(wi < wj ? wi : wj, half); }
    if ((fl & 2) && ly === 3) { const wj = W[i + w]; if (wj > 0) M4[mOff + 12 + lx] = faceWeight(wi < wj ? wi : wj, half); }
  }

  // 2. Partition each block's W > 0 mask into 4-connected components (0..8, statically addressed at 8*b + c).
  const { tw, stirT, ringT, tS, tR, ring } = B, th = Math.ceil(B.hc / FM_T), tileOf = b => (((b / wc) | 0) >> 2) * tw + ((b % wc) >> 2);
  let nS = 0;
  for (let r = 0; r < nb; r++) {
    const b = list[r]; seen[b] = 0;
    let rem = mask16[b], ncB = 0, lo = 0, hi = 0;
    while (rem) {
      const comp = flood4x4(rem & (-rem), mask16[b]);
      if (ncB >= FM_MAX_COMP) throw new Error(`filmMix: 4x4 block ${b} exceeded ${FM_MAX_COMP} components`);
      const nib = ncB + 1;
      for (let bit = 0; bit < 16; bit++) {
        if (comp & (1 << bit)) {
          if (bit < 8) lo |= (nib << (bit * 4)) >>> 0;
          else hi |= (nib << ((bit - 8) * 4)) >>> 0;
        }
      }
      ncB++;
      rem ^= comp;
    }
    compLo[b] = lo >>> 0;
    compHi[b] = hi >>> 0;
    nComp[b] = ncB;
    for (let c = 0; c < ncB; c++) {
      const s = slotOf(b, c);
      Wc[s] = 0;
      for (let n = 0; n < nA; n++) G0[act[n]][s] = 0;
    }
    let s = false; for (let n = 0; n < nA && !s; n++) s = FR[act[n]][b] > 0;
    if (s) { const t = tileOf(b); if (!stirT[t]) { stirT[t] = 1; tS[nS++] = t; } }
  }
  if (!nS) return false;

  let nT = 0;
  for (let r = 0; r < nS; r++) {
    const t = tS[r], tx = t % tw, ty = (t / tw) | 0; stirT[t] = 0;
    for (let y = Math.max(0, ty - 1); y <= ty + 1 && y < th; y++) for (let x = Math.max(0, tx - 1); x <= tx + 1 && x < tw; x++) { const u = y * tw + x; if (!ringT[u]) { ringT[u] = 1; tR[nT++] = u; } }
  }

  // Ring blocks, with outer ring faces closed.
  let nr = 0;
  for (let r = 0; r < nb; r++) {
    const b = list[r]; if (!ringT[tileOf(b)]) continue;
    ring[nr++] = b;
    const bx = b % wc, by = (b / wc) | 0, mOff = 16 * b;
    if ((bx & 3) === 0 && bx > 0 && !ringT[tileOf(b - 1)]) M4[mOff] = M4[mOff + 1] = M4[mOff + 2] = M4[mOff + 3] = 0;
    if ((by & 3) === 0 && by > 0 && !ringT[tileOf(b - wc)]) M4[mOff + 4] = M4[mOff + 5] = M4[mOff + 6] = M4[mOff + 7] = 0;
    if ((bx & 3) === 3 && bx + 1 < wc && !ringT[tileOf(b + 1)]) M4[mOff + 8] = M4[mOff + 9] = M4[mOff + 10] = M4[mOff + 11] = 0;
    if ((by & 3) === 3 && by + 1 < B.hc && !ringT[tileOf(b + wc)]) M4[mOff + 12] = M4[mOff + 13] = M4[mOff + 14] = M4[mOff + 15] = 0;
  }

  // Accumulate Wc and G0 per wet component in row-major order.
  for (let q = 0; q < nw; q++) {
    const i = wl[q], wi = W[i]; if (!(wi > 0)) continue;
    const y = (i / w) | 0, x = i - y * w, b = (y >> 2) * wc + (x >> 2);
    if (!ringT[tileOf(b)]) continue;
    const c = compAt(compLo[b], compHi[b], ((y & 3) << 2) | (x & 3));
    if (c < 0) continue;
    const slot = slotOf(b, c);
    Wc[slot] = f(Wc[slot] + wi);
    for (let n = 0; n < nA; n++) { const k = act[n]; G0[k][slot] = f(G0[k][slot] + G[k][i]); }
  }

  const R = fm.rate, cap = f(FM_FACE);
  for (let n = 0; n < nA; n++) {
    const k = act[n], g0 = G0[k], Fk = FR[k];
    let src = GA[k], dst = GB[k], fs = FA[k], fd = FB[k];
    // 3. Initialize per-component pigment and fresh pigment.
    for (let r = 0; r < nr; r++) {
      const b = ring[r], ncB = nComp[b];
      if (ncB === 1) {
        const s0 = slotOf(b, 0);
        src[s0] = g0[s0];
        fs[s0] = Fk[b] > g0[s0] ? g0[s0] : Fk[b];
      } else if (ncB > 1) {
        let gBlk = 0;
        for (let c = 0; c < ncB; c++) gBlk = f(gBlk + g0[slotOf(b, c)]);
        const fBlk = Fk[b] > gBlk ? gBlk : Fk[b];
        const share = gBlk > 0 ? f(fBlk / gBlk) : 0;
        for (let c = 0; c < ncB; c++) {
          const s = slotOf(b, c);
          src[s] = g0[s];
          fs[s] = f(g0[s] * share);
        }
      }
    }
    for (let it = 0; it < fm.iters; it++) {
      for (let r = 0; r < nr; r++) {
        const b = ring[r], ncB = nComp[b];
        for (let c = 0; c < ncB; c++) {
          substepComp(b, c, ncB, src, fs, Wc, M4, compLo, compHi, nComp, wc, R, cap, dst, fd);
        }
      }
      let t = src; src = dst; dst = t; t = fs; fs = fd; fd = t;
    }
    // Update block fresh pigment by summing component deltas.
    for (let r = 0; r < nr; r++) {
      const b = ring[r], ncB = nComp[b];
      if (ncB === 1) {
        const s0 = slotOf(b, 0);
        const F0 = Fk[b] > g0[s0] ? g0[s0] : Fk[b];
        Fk[b] = f(Fk[b] + f(fs[s0] - F0));
      } else if (ncB > 1) {
        let gBlk = 0;
        for (let c = 0; c < ncB; c++) gBlk = f(gBlk + g0[slotOf(b, c)]);
        const fBlk = Fk[b] > gBlk ? gBlk : Fk[b];
        const share = gBlk > 0 ? f(fBlk / gBlk) : 0;
        let dF = 0;
        for (let c = 0; c < ncB; c++) {
          const s = slotOf(b, c);
          const f0 = f(g0[s] * share);
          dF = f(dF + f(fs[s] - f0));
        }
        Fk[b] = f(Fk[b] + dF);
      }
    }
    // 4. Prolong each component's change strictly back onto its own wet cells.
    const Gk = G[k];
    for (let q = 0; q < nw; q++) {
      const i = wl[q], wi = W[i]; if (!(wi > 0)) continue;
      const y = (i / w) | 0, x = i - y * w, b = (y >> 2) * wc + (x >> 2); if (!ringT[tileOf(b)]) continue;
      const c = compAt(compLo[b], compHi[b], ((y & 3) << 2) | (x & 3));
      if (c < 0) continue;
      const slot = slotOf(b, c);
      const d = f(src[slot] - g0[slot]);
      if (d > 0) Gk[i] = f(Gk[i] + f(d * f(wi / Wc[slot])));
      else if (d < 0) Gk[i] = Math.max(0, f(Gk[i] + f(d * f(Gk[i] / g0[slot]))));
    }
  }
  for (let r = 0; r < nT; r++) ringT[tR[r]] = 0;
  return true;
}

const stirOf = (g, F) => (g > 0 ? f(F / g) : 0);
const bBitFor = (d, t) => (d === 0 ? (t << 2) : d === 1 ? t : d === 2 ? ((t << 2) | 3) : (12 + t));
const jBitFor = (d, t) => (d === 0 ? ((t << 2) | 3) : d === 1 ? (12 + t) : d === 2 ? (t << 2) : t);

function substepComp(b, c, nCompB, g, F, Wc, M4, compLo, compHi, nComp, wc, R, cap, gOut, FOut) {
  const s = slotOf(b, c), wb = Wc[s];
  if (!(wb > 0)) { gOut[s] = g[s]; FOut[s] = F[s]; return; }
  const cb = f(g[s] / wb), sb = stirOf(g[s], F[s]);
  const loB = compLo[b], hiB = compHi[b], mOff = 16 * b;
  let dg = 0, dF = 0;

  const applyFace = (a, sjSlot, left, capEff) => {
    const wj = Wc[sjSlot]; if (!(a > 0) || !(wj > 0)) return;
    const cj = f(g[sjSlot] / wj), sj = stirOf(g[sjSlot], F[sjSlot]);
    const sl = left ? sj : sb, sr = left ? sb : sj, cl = left ? cj : cb, cr = left ? cb : cj;
    const m = wb < wj ? wb : wj, lim = f(capEff * m);
    let q = f(f(R * a) * (sl > sr ? sl : sr)); if (q > lim) q = lim;
    const flux = f(q * f(cl - cr)), fresh = f(flux * (flux > 0 ? sl : sr));
    if (left) { dg = f(dg + flux); dF = f(dF + fresh); } else { dg = f(dg - flux); dF = f(dF - fresh); }
  };

  for (let d = 0; d < 4; d++) {
    const fOff = mOff + 4 * d;
    const w0 = M4[fOff], w1 = M4[fOff + 1], w2 = M4[fOff + 2], w3 = M4[fOff + 3];
    if (!(w0 > 0) && !(w1 > 0) && !(w2 > 0) && !(w3 > 0)) continue;
    const j = d === 0 ? b - 1 : d === 1 ? b - wc : d === 2 ? b + 1 : b + wc;
    const left = d < 2;
    const nCompJ = nComp[j];
    if (nCompB === 1 && nCompJ === 1) {
      const a = f(f(f(f(w0 + w1) + w2) + w3) * 0.25);
      applyFace(a, slotOf(j, 0), left, cap);
      continue;
    }
    const loJ = compLo[j], hiJ = compHi[j];
    // At most two distinct (cb, cj) pairs can ever exist across a 4-cell face.
    let p0b = -1, p0j = -1, p0w = 0, p1b = -1, p1j = -1, p1w = 0, nPairs = 0;
    for (let t = 0; t < 4; t++) {
      const wt = M4[fOff + t];
      if (!(wt > 0)) continue;
      const cbt = compAt(loB, hiB, bBitFor(d, t));
      const cjt = compAt(loJ, hiJ, jBitFor(d, t));
      if (cbt < 0 || cjt < 0) continue;
      if (nPairs === 0) { p0b = cbt; p0j = cjt; p0w = wt; nPairs = 1; }
      else if (cbt === p0b && cjt === p0j) { p0w = f(p0w + wt); }
      else if (nPairs === 1) { p1b = cbt; p1j = cjt; p1w = wt; nPairs = 2; }
      else if (cbt === p1b && cjt === p1j) { p1w = f(p1w + wt); }
    }
    const capEff = nPairs > 1 ? f(0.5 * cap) : cap;
    if (nPairs >= 1 && p0b === c) applyFace(f(p0w * 0.25), slotOf(j, p0j), left, capEff);
    if (nPairs >= 2 && p1b === c) applyFace(f(p1w * 0.25), slotOf(j, p1j), left, capEff);
  }
  gOut[s] = f(g[s] + dg);
  const Fn = f(F[s] + dF);
  FOut[s] = Fn < 0 ? 0 : Fn > gOut[s] ? gOut[s] : Fn;
}
