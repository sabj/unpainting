// Physical damp/thirsty brush lifting: removes surface water, suspended pigment, loose unfixed
// deposit (including granulating grains settled in paper hollows), and re-wetted top-layer glaze
// pigment along a real brush path, strictly governed by:
//   1. Each pigment's staining resistance (omega): non-staining pigments (ultramarine, cerulean,
//      earths: omega 0.5) lift cleanly; staining organics (phthalo, quinacridone: omega 20) leave
//      a residual atmospheric tint; waterproof ink and graphite (omega >= 60) are spared.
//   2. Finite physical brush water capacity (src/planner/config/brushes.json water_ml / brush.loadWater):
//      a blotted damp brush has a finite water deficit before saturation. As it drinks water and
//      pigment along a stroke, its remaining thirst tapers smoothly to zero; an over-long unblotted
//      stroke stops lifting and weakly exchanges/redeposits carried pigment back into wet film.
//   3. Handprint-calibrated single-pass dried lifting (~35-42% for non-staining paint on dry paper,
//      requiring 2-3 blotted passes for clean white clouds; MacEvoy handprint.com lifting tests).
// Uses the section brush's physical tuft geometry (tuft-section.mjs) with a soft, tooth-modulated
// contact feather so lifted clouds read as brushed watercolor, never hard cutouts. DOM free.
import { layersChanged } from './sheet.mjs';
import { invalidatePaperCertificate } from './paper-certificate.mjs';
import { TUFT, tuftShape, contactShare, roundProfile, moveChain, footprint } from './tuft-section.mjs';

const smooth = x => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
const INK_OMEGA = 60;

// Physical brush reservoir volume (ml) from width in mm, matching src/planner/config/brushes.json:
//   round4 3mm=0.03ml, round8 5mm=0.08ml, round12 7mm=0.18ml, round16 10mm=0.35ml,
//   round20 13mm=0.55ml, round24 17mm=0.85ml, flat1in 25.4mm=1.2ml, mop 38mm=2.0ml.
function brushWaterMl(widthMm, flat) {
  const w = Math.max(1, widthMm);
  if (flat) return Math.max(0.02, 0.0028 * Math.pow(w, 1.88));
  return Math.max(0.015, 0.0046 * Math.pow(w, 1.86));
}

/** Share of loose unfixed deposit (D) lifted at full contact for a pigment of staining resistance `omega`. */
export function looseLiftShare(omega) {
  if (!(omega >= 0) || omega >= INK_OMEGA) return 0;
  return 1 / (1 + 0.14 * omega);
}

/** Share of a dried top glaze layer lifted at full contact by one firm damp-brush pass (MacEvoy handprint lifting). */
export function driedLiftShare(omega) {
  if (!(omega >= 0) || omega >= INK_OMEGA) return 0;
  return 0.42 / (1 + 0.28 * omega);
}

/**
 * Sweep a blotted damp/thirsty physical brush along `path` ([{x, y, p, r?}] in sheet cells) to lift
 * water and pigment off `sheet`, bounded by the brush's physical water capacity.
 *
 * - Tracks remaining water deficit (`budgetWater = (1 - initialLoad) * capacityCellsMm`) and carried
 *   pigment sequentially along the path. Lifting scales down with remaining thirst; once saturated,
 *   a wet brush stops drinking and gently exchanges carried pigment back into wet surface film.
 * - On wet or damp paper: drinks surface water W and suspended pigment G, and lifts loose unfixed
 *   deposit D (by `looseLiftShare(omega)`) so valley granulation lifts cleanly with the wash.
 * - On dried washes: dampens surface pores (consuming brush moisture/pigment-load capacity) and lifts
 *   non-staining pigment from topmost dried layers (by `driedLiftShare(omega)`), sparing ink/graphite.
 *
 * Returns exact mass & capacity accounting:
 * `{ cells, budgetWater, budgetMl, waterLifted, waterRedeposited, saturation, pigmentLifted,
 *    pigmentRedeposited, carriedPigment, before, lifted, share }`.
 */
export function liftStroke(sheet, brush, path, options = {}) {
  const { plan, cells } = planLift(sheet, brush, path, options);
  const r = sheet._gpu ? sheet._gpu.liftStroke(sheet, plan) : liftCpu(sheet, plan);
  if (cells > 0) { layersChanged(sheet, r.layers, { onGpu: !!sheet._gpu }); invalidatePaperCertificate(sheet); }
  return liftResult(plan, cells, r);
}

/** The stroke's plan (the contact each cell is swept to, in order, and the brush's numbers) and the cells it reaches. */
export function planLift(sheet, brush, path, {
  strength = 0.9,
  spacing = 0.7,
  upright = false,
  feather = 0.35,
  bladeAngle = null,
  initialLoad = 0.22,
  waterMl = null,
} = {}) {
  if (!Array.isArray(path) || path.length < 2) throw new RangeError('liftStroke needs a path of at least 2 points');
  if (!Number.isFinite(strength) || strength < 0 || strength > 1) throw new RangeError('liftStroke strength must be between 0 and 1');
  if (!(spacing > 0)) throw new RangeError('liftStroke spacing must be positive');
  if (!Number.isFinite(initialLoad) || initialLoad < 0 || initialLoad >= 1) throw new RangeError('liftStroke initialLoad must be in [0, 1)');
  for (const q of path) {
    if (!Number.isFinite(q?.x) || !Number.isFinite(q?.y)) throw new RangeError('liftStroke: every point needs finite x and y');
    if (q.p != null && !(q.p >= 0 && q.p <= 1.2)) throw new RangeError('liftStroke: pressure p must be between 0 and 1.2');
  }
  const { w, h, K, pigments, paper, resist } = sheet;
  const clip = sheet.clip ?? null;
  const mmPerCell = paper.mmPerCell > 0 ? paper.mmPerCell : 0.25;
  const cellAreaMm2 = mmPerCell * mmPerCell;
  const widthMm = 2 * brush.radius * mmPerCell;
  const capWater = brush.loadWater > 0
    ? brush.loadWater
    : ((waterMl > 0 ? waterMl : brush.waterMl > 0 ? brush.waterMl : brushWaterMl(widthMm, !!brush.flat)) * 1000) / cellAreaMm2;
  const water0 = capWater * initialLoad;
  const budgetWater = Math.max(1e-6, capWater - water0);
  const budgetMl = (budgetWater * cellAreaMm2) / 1000;
  // Pigment-loading capacity on dry/damp paper (equivalent to filling the tuft's deficit at ~0.18 mm wash)
  const dryScrubBudget = Math.max(1e-6, budgetWater);

  const shape = tuftShape(!!brush.flat);
  const S = TUFT.sections;
  const rad = new Float64Array(S);
  const geom = { pts: null, S, rad, flat: !!brush.flat, bx: 0, by: 1, thick: 0 };
  const bladeDeg = bladeAngle ?? brush.bladeAngle ?? 90;

  let hx = 0, hy = 1;
  if (upright === 'sweep') {
    const ex = path[path.length - 1].x - path[0].x, ey = path[path.length - 1].y - path[0].y, em = Math.hypot(ex, ey);
    if (em > 1e-6) { hx = ex / em; hy = ey / em; }
  }

  const looseOf = pigments.map(q => looseLiftShare(q.omega));
  const driedOf = pigments.map(q => driedLiftShare(q.omega));

  // The contact each cell is swept to, in the order the brush reaches it (prev, the peak it had, to v): the plan of the
  // stroke, from the path, the brush and the paper alone. The sheet is then lifted along it, on the GPU or the CPU.
  const peakContact = new Map(), seenBefore = new Set(), events = [];
  const pHeight = paper.height;

  let chain = null, segPrev = 0, blade = null;
  let t = 0, segIdx = 1;
  while (segIdx < path.length) {
    const a = path[segIdx - 1], b = path[segIdx];
    const segLen = Math.hypot(b.x - a.x, b.y - a.y) || 1e-6;
    if (t > segLen) { t -= segLen; segIdx++; continue; }
    const u = t / segLen;
    const px = a.x + (b.x - a.x) * u;
    const py = a.y + (b.y - a.y) * u;
    const p = Math.max(0, Math.min(1, (a.p ?? 1) + ((b.p ?? 1) - (a.p ?? 1)) * u));
    const R = Math.max(0.5, a.r == null ? brush.radius : a.r + ((b.r ?? a.r) - a.r) * u);
    const tx = (b.x - a.x) / segLen, ty = (b.y - a.y) / segLen;

    if (p > 0.01) {
      const c = contactShare(shape, p);
      const seg = Math.max(0.05, shape.length * R * c / (S - 1));
      chain = moveChain(chain, S, px, py, seg, segPrev, -tx, -ty, false);
      segPrev = seg;
      geom.pts = chain;
      if (brush.flat) {
        const half = R * (0.9 + 0.1 * p) * Math.sqrt(Math.min(1, p / 0.12));
        for (let j = 0; j < S; j++) rad[j] = half;
        geom.thick = Math.max(0.5, shape.thick * R * (0.5 + 0.5 * p));
        const [fx, fy] = upright ? [hx, hy] : [tx, ty], ang = bladeDeg * Math.PI / 180;
        let gx = fx * Math.cos(ang) - fy * Math.sin(ang), gy = fx * Math.sin(ang) + fy * Math.cos(ang);
        if (blade && gx * blade[0] + gy * blade[1] < 0) { gx = -gx; gy = -gy; }
        blade = (!blade || upright) ? [gx, gy] : (() => {
          const e = 1 - Math.exp(-spacing / Math.max(spacing, R));
          const nx = blade[0] + (gx - blade[0]) * e, ny = blade[1] + (gy - blade[1]) * e, m = Math.hypot(nx, ny) || 1;
          return [nx / m, ny / m];
        })();
        geom.bx = blade[0]; geom.by = blade[1];
      } else {
        for (let j = 0; j < S; j++) rad[j] = R * roundProfile(1 - c + c * j / (S - 1), shape.belly);
      }
      const feath = Math.max(1.25, R * feather);
      const pad = feath + 1.5;

      footprint(geom, w, h, pad, (i, d, across) => {
        if (clip && !clip[i]) return;
        if (resist && resist[i]) return;
        const hNorm = Math.max(-2, Math.min(2, (pHeight[i] - 0.54) / 0.16));
        const ds = d - 0.45 * hNorm;
        const edge = smooth((0.5 - ds) / (feath + 0.5));
        if (edge <= 0) return;
        const spine = brush.flat ? (0.85 + 0.15 * (1 - across * across)) : (0.68 + 0.32 * (1 - across * across));
        const v = edge * spine * p;
        const prev = peakContact.get(i) ?? 0;
        if (v <= prev + 1e-6) return;
        const dc = v - prev;
        peakContact.set(i, v);

        const first = !seenBefore.has(i); seenBefore.add(i);
        events.push(i, prev, v, dc, first ? 1 : 0);
      }, pad);
    }
    t += spacing;
  }
  const plan = { events: Float64Array.from(events), strength, capWater, water0, budgetWater, budgetMl, dryScrubBudget, looseOf, driedOf };
  return { plan, cells: peakContact.size };
}

/** What liftStroke returns, from the plan and the walk's sums (liftCpu or the GPU's). */
export function liftResult({ budgetWater, budgetMl, dryScrubBudget }, cells, r) {
  const { waterLifted, waterRedeposited, scrubUsed, pigmentLifted, pigmentRedeposited, carriedPigment, before, lifted } = r;
  const saturation = Math.max(0, Math.min(1, Math.max(waterLifted / budgetWater, scrubUsed / dryScrubBudget)));
  return { cells, budgetWater, budgetMl, waterLifted, waterRedeposited, saturation, pigmentLifted, pigmentRedeposited, carriedPigment, before, lifted, share: before > 0 ? lifted / before : 0 };
}

// The CPU sheet lifted along a stroke's plan (liftStroke): brush water and thirst change event by event.
function liftCpu(sheet, { events, strength, capWater, water0, budgetWater, dryScrubBudget, looseOf, driedOf }) {
  const { W, s, M, G, D, P, K, layers, pigments, paper } = sheet;
  const carriedPigment = new Array(K).fill(0), pigmentLifted = new Array(K).fill(0), pigmentRedeposited = new Array(K).fill(0);
  let brushWater = water0, scrubUsed = 0, waterLifted = 0, waterRedeposited = 0, before = 0, lifted = 0;
  const wetEps = 0.004;
  for (let e = 0; e < events.length; e += 5) {
        const i = events[e], prev = events[e + 1], v = events[e + 2], dc = events[e + 3];
        if (events[e + 4]) {
          for (let k = 0; k < K; k++) {
            let l0 = 0;
            for (let L = 0; L < layers.length; L++) l0 += layers[L][k][i];
            before += G[k][i] + D[k][i] + P[k][i] + l0;
          }
        }

        // Exact telescoping incremental share: sweeping contact from `prev` to `v` lifts exactly
        // `target = share * v` independent of step spacing, modulated by current brush thirst.
        const inc = targetRate => {
          const r = Math.max(0, Math.min(0.98, targetRate));
          const p0 = prev * r, p1 = v * r;
          return p1 > p0 ? Math.min(1, (p1 - p0) / Math.max(1e-6, 1 - p0)) : 0;
        };
        const waterDeficit = Math.max(0, capWater - brushWater);
        const waterThirst = Math.max(0, Math.min(1, waterDeficit / budgetWater));
        const scrubThirst = Math.max(0, Math.min(1, 1 - scrubUsed / dryScrubBudget));
        // Smooth nonlinear thirst curve: strong while empty, weakens noticeably past 70% full, 0 at saturation
        const thirst = Math.pow(Math.min(waterThirst, scrubThirst), 0.65);

        const wi = W[i], cap = paper.capacity[i];
        const hasSurface = M[i] && wi > wetEps;
        const isDamp = hasSurface || s[i] > 0.2 * cap;
        const rateScale = Math.min(1, strength * thirst);

        if (rateScale > 1e-6) {
          let drank = 0;
          let uptakeScale = 1;
          if (hasSurface) {
            const wantW = wi * inc(Math.min(0.94, rateScale * 0.92));
            drank = Math.min(waterDeficit, wantW);
            const wNext = Math.max(0, wi - drank);
            W[i] = wNext;
            drank = wi - W[i];
            brushWater += drank;
            waterLifted += drank;
            if (W[i] <= wetEps) M[i] = 0;
            sheet.wetDirty = 1;
            if (wantW > 1e-9) uptakeScale = Math.min(1, drank / wantW);
          } else if (!isDamp && layers.length > 0) {
            // Damp brush transfers a trace of pore moisture while scrubbing dried paint (capped by brush moisture)
            const dampGive = Math.min(brushWater * 0.02, Math.max(0, Math.min(cap * 0.28, s[i] + 0.05 * dc * rateScale) - s[i]));
            if (dampGive > 0) {
              const s0 = s[i];
              s[i] = s0 + dampGive;
              const actualGive = s[i] - s0;
              brushWater = Math.max(0, brushWater - actualGive);
              waterRedeposited += actualGive;
              sheet.wetDirty = 1;
            }
          }
          // Every swept cell consumes tuft lifting capacity (wet water taken OR damp/dry pigment scrub)
          scrubUsed += Math.max(drank, 0.07 * dc * rateScale);

          const pigRate = rateScale * uptakeScale;

          for (let k = 0; k < K; k++) {
            const omega = pigments[k].omega;
            if (omega >= INK_OMEGA) continue;
            let took = 0;
            // 1. Suspended pigment in surface film lifts with the water
            const g0 = G[k][i];
            if (g0 > 0) {
              const q = g0 * inc(Math.min(0.96, pigRate * 0.95));
              G[k][i] = Math.max(0, g0 - q);
              took += g0 - G[k][i];
            }
            // 2. Loose unfixed deposit (current wash, including granulating grains in paper hollows)
            const d0 = D[k][i];
            if (d0 > 0) {
              const q = d0 * inc(Math.min(0.95, pigRate * looseOf[k] * (isDamp ? 1 : 0.85)));
              D[k][i] = Math.max(0, d0 - q);
              took += d0 - D[k][i];
            }
            // 3. Mobile pore pigment in a wet/damp wash lifts partially by capillary suction
            const p0 = P[k][i];
            if (p0 > 0 && isDamp) {
              const q = p0 * inc(Math.min(0.75, pigRate * looseOf[k] * 0.55));
              P[k][i] = Math.max(0, p0 - q);
              took += p0 - P[k][i];
            }
            // 4. Dried glaze layers: single pass lifts realistically (~35-40% for non-staining, ~6% staining)
            if (layers.length > 0 && driedOf[k] > 0) {
              let depthScale = 1;
              for (let L = layers.length - 1; L >= 0; L--, depthScale *= 0.5) {
                const val = layers[L][k][i];
                if (!(val > 0)) continue;
                const q = val * inc(Math.min(0.55, pigRate * driedOf[k] * depthScale));
                layers[L][k][i] = Math.max(0, val - q);
                took += val - layers[L][k][i];
              }
            }
            if (took > 0) {
              carriedPigment[k] += took;
              pigmentLifted[k] += took;
              lifted += took;
            }
          }
          // If lifting drained the surface film below wetEps (M[i] -> 0), settle any remaining
          // suspended G[k][i] into D[k][i] so pigment is never stranded outside the wet mask.
          if (hasSurface && !M[i]) {
            for (let k = 0; k < K; k++) {
              const rem = G[k][i];
              if (rem > 0) {
                D[k][i] += rem;
                G[k][i] = 0;
              }
            }
          }
        }

        // Dirty-brush redeposit when the brush is nearly/fully saturated and continues dragging across wet film:
        // exchanges a small share of carried pigment back into G when brush concentration exceeds the wet film.
        if (hasSurface && W[i] > wetEps && thirst < 0.25 && brushWater > 1e-6) {
          const satFactor = (0.25 - thirst) / 0.25;
          const exch = 0.24 * satFactor * dc;
          for (let k = 0; k < K; k++) {
            const cBrush = carriedPigment[k] / brushWater;
            const cCell = G[k][i] / W[i];
            if (cBrush > cCell) {
              const give = Math.min(carriedPigment[k], (cBrush - cCell) * W[i] * exch);
              if (give > 0) {
                const g0 = G[k][i];
                G[k][i] = g0 + give;
                const actualGive = G[k][i] - g0;
                carriedPigment[k] -= actualGive;
                pigmentRedeposited[k] += actualGive;
                lifted -= actualGive;
              }
            }
          }
        }
  }
  return { waterLifted, waterRedeposited, scrubUsed, pigmentLifted, pigmentRedeposited, carriedPigment, before, lifted, layers };
}
