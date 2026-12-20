// A section-brush stroke as the GPU lays it (section-brush-gpu.mjs): a header, the hairs and the belly, then one record a
// step, and the clip's bits behind them. brush.mjs sectionStrokeGpu fills the steps; link.mjs (the painter) and live-sheet.mjs
// (a browser worker) post the plan to engine-core.mjs and take the brush back from it, both through these.

import { SH_RECEIPT_IDX, SH_RECEIPT_FLOOR, RECEIPT_NONE, receiptFloor } from './brush-receipts.mjs';

/** A new plan for `brush`, its header and hairs written. plan.mask holds the pigments the brush carries. */
export function beginPlan(sheet, brush, { K, lanes, nClumps, capB, keep, Hb, g, kF, ka, relief, soft, tlo, tspan, ET, vr, ends }) {
  const HS = 4 + K, H0 = 64, S0 = H0 + (lanes + 1) * HS, SP = 32 + nClumps;
  const plan = { K, lanes, nClumps, HS, H0, S0, SP, flowWord: 27, n: 0, cap: 0, F: null, U: null, x0: sheet.w, y0: sheet.h, x1: -1, y1: -1, mask: 0 };
  plan.grow = cap => {
    const buf = new ArrayBuffer((S0 + cap * SP) * 4);
    if (plan.F) new Uint8Array(buf).set(new Uint8Array(plan.F.buffer, 0, (S0 + plan.n * SP) * 4));
    plan.cap = cap; plan.F = new Float32Array(buf); plan.U = new Uint32Array(buf);
  };
  plan.grow(128);
  plan.step = () => { if (plan.n === plan.cap) plan.grow(plan.cap * 2); return S0 + plan.n++ * SP; };
  const { F, U } = plan;
  U[0] = lanes; U[1] = K; U[2] = brush.flat ? 1 : 0; U[3] = sheet.wetting ? 1 : 0;
  F[4] = brush.capacity; F[5] = capB; F[6] = keep; F[7] = Hb;
  F[8] = g; F[9] = kF; F[10] = ka; F[11] = brush.bridge;
  F[12] = relief; F[13] = soft; F[14] = tlo; F[15] = tspan;
  F[16] = ET; F[17] = vr; U[18] = ends.length; U[19] = 0;
  U[22] = brush.rs.s >>> 16; U[23] = brush.rs.s & 65535;
  U[25] = 0; U[26] = SP; U[27] = H0; U[28] = S0; U[29] = HS; U[SH_RECEIPT_IDX] = RECEIPT_NONE; F[SH_RECEIPT_FLOOR] = receiptFloor(brush.capacity);
  F[35] = brush.resP.some(v => Object.is(v, -0)) || brush.hairs.some(h => h.pig.some(v => Object.is(v, -0))) ? 1 : 0;
  for (let q = 0; q < ends.length && q < 2; q++) {
    const e = ends[q], b = 36 + 5 * q;
    F[b] = e.x; F[b + 1] = e.y; F[b + 2] = e.tx; F[b + 3] = e.ty; F[b + 4] = e.r2;
    F[46 + 2 * q] = e.s0 ?? 0; F[47 + 2 * q] = e.s1 ?? 1e9;
  }
  for (let j = 0; j < lanes; j++) {
    const hr = brush.hairs[j], b = H0 + j * HS;
    F[b] = hr.water; F[b + 1] = hr.len; U[b + 2] = hr.clump; F[b + 3] = 0;
    for (let k = 0; k < K; k++) F[b + 4 + k] = hr.pig[k];
  }
  const bb = H0 + lanes * HS;
  F[bb] = brush.resW;
  for (let k = 0; k < K; k++) F[bb + 4 + k] = brush.resP[k];
  for (let k = 0; k < K; k++) {
    let any = brush.resP[k] > 0;
    for (let j = 0; j < lanes && !any; j++) any = brush.hairs[j].pig[k] > 0;
    if (any) plan.mask |= 1 << k;
  }
  return plan;
}

/** A flow the brush's `between` asked for, following the step just planned. */
export function markFlow(plan) { plan.U[plan.S0 + (plan.n - 1) * plan.SP + plan.flowWord]++; }

/**
 * The finished plan as the GPU takes it: { data, flows, box } where box is the cells its steps reach ([x, y, w, h]) or null.
 * A clip (sheet.clip) goes along as one bit a cell of that box.
 */
export function packPlan(sheet, plan) {
  const { F, U, S0, SP } = plan;
  let flows = 0;
  for (let s = 0; s < plan.n; s++) flows += U[S0 + s * SP + 27];
  const end = S0 + plan.n * SP, clip = sheet.clip ?? null;
  const hasBox = plan.x1 >= plan.x0 && plan.y1 >= plan.y0;
  const rw = hasBox ? plan.x1 - plan.x0 + 1 : 0, rh = hasBox ? plan.y1 - plan.y0 + 1 : 0;
  const offClip = clip && hasBox ? end : 0;
  U[24] = plan.n; U[19] = offClip;
  if (offClip) { U[20] = plan.x0; U[21] = plan.y0; U[30] = rw; U[31] = rh; }
  const data = new Float32Array(end + (offClip ? Math.ceil((rw * rh) / 32) : 0)), DU = new Uint32Array(data.buffer);
  data.set(F.subarray(0, end));
  if (offClip) {
    const w = sheet.w;
    for (let y = 0; y < rh; y++) {
      const row = (plan.y0 + y) * w + plan.x0, crow = y * rw;
      for (let x = 0; x < rw; x++) if (clip[row + x]) { const c = crow + x; DU[offClip + (c >>> 5)] |= 1 << (c & 31); }
    }
  }
  return { data, flows, box: hasBox ? [plan.x0, plan.y0, rw, rh] : null };
}

/** The info engine-core.mjs sectionStroke wants with a plan's data. */
export const planInfo = (plan, rect, extra = {}) => ({ mask: plan.mask, planFloats: plan.S0, nSteps: plan.n, sp: plan.SP, s0: plan.S0, rect, h0: plan.H0, ...extra });

/** Take a laid stroke's brush back: hairs, belly and the generator's state from `R` (floats) at `o`. */
export function settleHairs(brush, R, o, { H0, HS, lanes, K }, read) {
  for (let j = 0; j < lanes; j++) { const hr = brush.hairs[j], b = o + H0 + j * HS; hr.water = read(R[b], 'hair water'); for (let k = 0; k < K; k++) hr.pig[k] = read(R[b + 4 + k], 'hair pigment'); }
  const bb = o + H0 + lanes * HS; brush.resW = read(R[bb], 'belly water'); for (let k = 0; k < K; k++) brush.resP[k] = read(R[bb + 4 + k], 'belly pigment');
}
