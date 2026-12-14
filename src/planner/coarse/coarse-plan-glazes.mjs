// Coarse phase planner — Slice 2: deliberate glazes (structure and darks over the dry first washes).
//
// Design:
//   - The registered middle study guides glazes. An authored stack can also place two shadow guides around
//     the opening wash. Agreement between them keeps isolated edge halos out of the glaze.
//   - Anti-ring / anti-outline guard: morphological opening on the deficit mask + body-thickness check
//     eliminates 1-2 cell registration slivers and hollow rings before forming glazes.
//   - Edges: soft (wet on wet) where the watercolour study's ramps turn softly, firm (wet on dry) where
//     ramps are narrow or structural contours sit along the boundary.
//   - Colour: premixed clean 1-2 pigment glazes solved via mixOver against the exact dry Slice 1 film;
//     warm vs cool glazes never coalesce into grey mud.
//   - Execution: packed into disjoint GPU bin layers strictly AFTER all Slice 1 bins dry.
import { components } from '../config/raster.js';
import { passage } from './blockin.mjs';
import { labOf } from '../../palette/colour.mjs';
import { renderLayers } from '../../physics/km.mjs';
import { fitGradedPlane, planeAtCell } from '../config/graded-demand.mjs';
import { glazeCut } from './study-families.mjs';
import { GLAZE_STEP_L } from '../washes/touch-layer.mjs';
import { filmLab } from '../washes/puddles.mjs';
import { studyLab } from './study-colour.mjs';
import { bufferedRuns, dilate, erode } from './study-shapes.mjs';
import { executableStroke } from '../washes/wash-coverage.mjs';
import { outlineLoops } from '../washes/wash-strokes.mjs';

/** Maximum allowed total coats per cell across Slice 1 + Slice 2 (1-2 first-wash + 1-2 glaze coats). */
export const MAX_COATS_SLICE2 = 4;

/** A middle guide directs a glaze. An authored pair around the wash can instead confirm shadows together. */
export function selectGlazeStudies(studies, washIndex) {
  const before = studies?.[washIndex - 1] ?? null;
  const after = studies?.[washIndex + 1] ?? null;
  const middle = studies?.find((study, i) => i !== washIndex && study.level === 'study_2')
    ?? (!before && studies?.length >= 3 ? after : null);
  if (middle) {
    return { s2Study: middle, s3Study: null, s4Study: null, role: 'glaze phase (study_2)' };
  }
  return { s2Study: null, s3Study: before, s4Study: after,
    role: before && after ? 'glaze phase (agreed shadows)' : 'glaze phase (wash residual)' };
}

/** Morphological opening (erode 1, then dilate 1 clipped to src) to kill 1-2 cell edge rings & slivers. */
function morphOpenMask(src, pw, ph, preserveMask = null) {
  const er = erode(src, pw, ph, 1);
  const dl = dilate(er, pw, ph, 1);
  const out = new Uint8Array(pw * ph);
  for (let q = 0; q < out.length; q++) {
    if ((src[q] && dl[q]) || (preserveMask && preserveMask[q])) out[q] = 1;
  }
  return out;
}

/** Compute boundary median ramp (mm), contour share, and perimeter length (cells) for a glaze component. */
function measureGlazeBoundary(cells, inComp, glazeRampMm, guide, pw, ph) {
  const ramps = [];
  let perim = 0, contourHits = 0;
  for (let i = 0; i < cells.length; i++) {
    const q = cells[i], x = q % pw, y = (q / pw) | 0;
    let isEdge = false;
    const nbs = [x > 0 ? q - 1 : -1, x + 1 < pw ? q + 1 : -1, y > 0 ? q - pw : -1, y + 1 < ph ? q + pw : -1];
    for (let d = 0; d < 4; d++) {
      const nb = nbs[d];
      if (nb < 0 || !inComp[nb]) {
        perim++;
        isEdge = true;
        if (guide?.contour && (guide.contour[q] || (nb >= 0 && guide.contour[nb]))) contourHits++;
      }
    }
    if (isEdge && glazeRampMm) {
      const r = glazeRampMm[q];
      if (r > 0 && r < 9.5) ramps.push(r);
    }
  }
  ramps.sort((a, b) => a - b);
  const medianRampMm = ramps.length ? ramps[ramps.length >> 1] : 1.2;
  return {
    perim,
    medianRampMm: +medianRampMm.toFixed(2),
    contourShare: +(contourHits / Math.max(1, perim)).toFixed(3),
  };
}

/**
 * Plan Slice 2 glazes over the dry Slice 1 film (`laid`, `coats`).
 * Mutates `laid`, `coats`, `mixes`, `instructions`, `polygons`, `byStage` cleanly and returns
 * `{ midItems, darkItems, stats, studiesUsed }` for bin packing right after Slice 1 dries.
 */
export function planSlice2Glazes({
  studies, s1Idx,
  Ls, As, Bs,
  s1RampMm = null,
  paperMask,
  reading, knobs,
  guide, fineGrid, verifiedShadow, groundLight, hostIds, familyGlaze, familyNodes,
  laid, coats,
  pigments, k, paperCol, valueRef,
  pw, ph, w, h, mmX, cellMm, areaScale, tolMm, sheetWidthMm,
  washKitMm, subject, shaped,
  keepOutGrid, sepCells, coarseWorkspace,
  fitWash, kitForNode, admit, planWash, held,
  mixes, instructions, polygons, byStage,
  helpers,
}) {
  const {
    toGrid, simplifyStudySync, smoothPlane3x3, statsOfCells,
    isChromaticClash, labToRgb, nativeBoundsFromCoarse, pruneBroadFillDabs,
    splitStrokesIntoLanes, scalePlaneToSheet,
  } = helpers;

  const pn = pw * ph, cellMm2 = mmX * mmX;
  const sel = selectGlazeStudies(studies, s1Idx);

  const readLabPlanes = (st, smooth = false) => {
    const g = st.fineRgb ? toGrid(st.fineRgb, st.fineW, st.fineH, pw, ph) : toGrid(st.rgb, w, h, pw, ph);
    const lR = new Float32Array(pn), aR = new Float32Array(pn), bR = new Float32Array(pn);
    for (let q = 0; q < pn; q++) {
      const c = labOf(g, q, valueRef);
      lR[q] = c[0]; aR[q] = c[1]; bR[q] = c[2];
    }
    if (!smooth) return { L: lR, A: aR, B: bR, rgb: g };
    return { L: smoothPlane3x3(lR, pw, ph), A: smoothPlane3x3(aR, pw, ph), B: smoothPlane3x3(bR, pw, ph), rgb: g };
  };

  // --- 1. Build glaze target Lab planes (Lg, Ag, Bg) and watercolour edge ramp map ---
  const Lg = new Float32Array(pn), Ag = new Float32Array(pn), Bg = new Float32Array(pn);
  let glazeRampMm = s1RampMm;
  const studiesUsed = [];
  let rampSource = 's1';

  if (sel.s2Study) {
    const s2 = readLabPlanes(sel.s2Study, false);
    Lg.set(s2.L); Ag.set(s2.A); Bg.set(s2.B);
    const simp2 = simplifyStudySync({
      filePath: sel.s2Study.filePath ?? null, rgb: s2.rgb, pw, ph, mmX, sheetWidthMm, paperCol, wantRamps: true,
    });
    if (simp2.rampMm) { glazeRampMm = simp2.rampMm; rampSource = sel.s2Study.file ?? 's2'; }
    studiesUsed.push({ file: sel.s2Study.file ?? null, role: sel.role, simplifier: simp2.source });
  } else {
    const s3 = sel.s3Study ? readLabPlanes(sel.s3Study, false) : null;
    const s4 = sel.s4Study ? readLabPlanes(sel.s4Study, true) : null;
    // Obtain real watercolour ramp widths from s4 when available (s3 is flat poster shapes whose ramps are all crisp)
    const rampStudy = sel.s4Study ?? sel.s3Study;
    if (rampStudy?.filePath) {
      const simpR = simplifyStudySync({
        filePath: rampStudy.filePath, rgb: (s4 ?? s3).rgb, pw, ph, mmX, sheetWidthMm, paperCol, wantRamps: true,
      });
      if (simpR.rampMm) { glazeRampMm = simpR.rampMm; rampSource = rampStudy.file ?? 's4'; }
    }
    if (s3 && s4) {
      // Allow +-1 coarse cell (~0.75mm) registration tolerance when confirming s4 darks against s3 block-in.
      const s3LocalMin = new Float32Array(pn);
      for (let y = 0; y < ph; y++) {
        const y0 = y > 0 ? y - 1 : y, y1 = y + 1 < ph ? y + 1 : y;
        for (let x = 0; x < pw; x++) {
          const x0 = x > 0 ? x - 1 : x, x1 = x + 1 < pw ? x + 1 : x;
          let m = s3.L[y * pw + x];
          for (let yy = y0; yy <= y1; yy++) {
            const r = yy * pw;
            for (let xx = x0; xx <= x1; xx++) {
              const v = s3.L[r + xx];
              if (v < m) m = v;
            }
          }
          s3LocalMin[y * pw + x] = m;
        }
      }
      for (let q = 0; q < pn; q++) {
        // Conservative structural dark agreement: must be dark in smoothed s4 AND confirmed by s3 within +-0.75mm
        // (eliminates single-study edge halos and keeps s4 fine detail accents for Slice 3!)
        const agreeL = Math.max(s3LocalMin[q], s4.L[q]);
        if (agreeL < Ls[q] - 1.5) {
          Lg[q] = agreeL;
          const use4 = s4.L[q] >= s3.L[q] - 4.0;
          Ag[q] = use4 ? s4.A[q] : s3.A[q];
          Bg[q] = use4 ? s4.B[q] : s3.B[q];
        } else {
          Lg[q] = Ls[q]; Ag[q] = As[q]; Bg[q] = Bs[q];
        }
      }
      studiesUsed.push(
        { file: sel.s3Study.file ?? null, role: 'glaze structure agreement (s3)' },
        { file: sel.s4Study.file ?? null, role: 'glaze depth & soft-edge ramps (s4)' },
      );
    } else if (s3 || s4) {
      const other = s3 ?? s4;
      const otherStudy = sel.s3Study ?? sel.s4Study;
      for (let q = 0; q < pn; q++) {
        const blendL = 0.45 * Ls[q] + 0.55 * other.L[q];
        if (blendL < Ls[q] - 1.5) {
          Lg[q] = blendL;
          Ag[q] = 0.45 * As[q] + 0.55 * other.A[q];
          Bg[q] = 0.45 * Bs[q] + 0.55 * other.B[q];
        } else {
          Lg[q] = Ls[q]; Ag[q] = As[q]; Bg[q] = Bs[q];
        }
      }
      studiesUsed.push({ file: otherStudy.file ?? null, role: sel.role });
    } else {
      Lg.set(Ls); Ag.set(As); Bg.set(Bs);
      studiesUsed.push({ file: studies[s1Idx]?.file ?? null, role: sel.role });
    }
  }

  for (let q = 0; q < pn; q++) if (verifiedShadow[q]) {
    [Lg[q], Ag[q], Bg[q]] = labOf(fineGrid,q,valueRef);
  }

  // --- 2. Compute exact dry Slice 1 modelled film Lab (Lu, Au, Bu) via KM renderLayers ---
  const baseCoarse = new Uint8ClampedArray(pn * 3);
  for (let q = 0; q < pn; q++) {
    const q3 = q * 3;
    baseCoarse[q3] = paperCol[0]; baseCoarse[q3 + 1] = paperCol[1]; baseCoarse[q3 + 2] = paperCol[2];
  }
  const laidRgb = renderLayers([laid], pigments.map(p => ({ K: p.K, S: p.S ?? [0, 0, 0] })), baseCoarse, pn);
  const Lu = new Float32Array(pn), Au = new Float32Array(pn), Bu = new Float32Array(pn);
  const DgRes = new Float32Array(pn);
  for (let q = 0; q < pn; q++) {
    const c = studyLab(laidRgb, q, paperCol, valueRef);
    Lu[q] = c[0]; Au[q] = c[1]; Bu[q] = c[2];
    const dWant = Math.max(0.01, -3 * Math.log(Math.max(0.02, (Lg[q] + 16) / 116)));
    const dHave = Math.max(0.01, -3 * Math.log(Math.max(0.02, (Lu[q] + 16) / 116)));
    DgRes[q] = Math.max(0.01, dWant - dHave);
  }

  // --- 3. Build glaze deficit mask and morphologically open to remove 1-2 cell rings/outlines ---
  const rawCand = new Uint8Array(pn);
  const brushArea = Math.PI * (Math.min(...washKitMm) / 2) ** 2;
  for (let q = 0; q < pn; q++) {
    if (paperMask[q] || !coats[q] || coats[q] >= MAX_COATS_SLICE2) continue;
    // A new transparent coat needs a darker study or an unfinished family
    // step. Unpainted spaces between brush lanes are not additional shadows.
    if (!verifiedShadow[q] && !familyGlaze[q] && Ls[q] <= Lg[q] && As[q] === Ag[q] && Bs[q] === Bg[q]) continue;
    const dl = Lu[q] - Lg[q], dc = Math.hypot(Ag[q] - Au[q], Bg[q] - Bu[q]);
    if (dl >= GLAZE_STEP_L || (dl > 0 && dc >= GLAZE_STEP_L)) rawCand[q] = 1;
  }
  const candMask = morphOpenMask(rawCand, pw, ph);
  // Extract connected components, absorb tiny fragments, and coalesce same-group non-clashing neighbors
  const ccInit = new Int32Array(pn);
  const stack = new Int32Array(pn);
  const comps = [null];
  for (let s0 = 0; s0 < pn; s0++) {
    const lbl = candMask[s0];
    if (!lbl || ccInit[s0]) continue;
    const id = comps.length;
    let sp = 0;
    stack[sp++] = s0; ccInit[s0] = id;
    const cells = [];
    let sL = 0, sA = 0, sB = 0;
    while (sp) {
      const q = stack[--sp];
      cells.push(q);
      sL += Lg[q]; sA += Ag[q]; sB += Bg[q];
      const x = q % pw, y = (q / pw) | 0;
      const nbs = [x > 0 ? q - 1 : -1, x + 1 < pw ? q + 1 : -1, y > 0 ? q - pw : -1, y + 1 < ph ? q + pw : -1];
      for (let d = 0; d < 4; d++) {
        const nb = nbs[d];
        if (nb >= 0 && !ccInit[nb] && candMask[nb] && familyGlaze[q] === familyGlaze[nb] && Math.hypot(Lg[nb]-Lg[s0], Ag[nb]-Ag[s0], Bg[nb]-Bg[s0]) <= GLAZE_STEP_L) { ccInit[nb] = id; stack[sp++] = nb; }
      }
    }
    const c = cells.length;
    comps.push({ id, cells, lab: [sL / c, sA / c, sB / c], alive: true });
  }

  const mergeInto = (src, dst) => {
    const n1 = dst.cells.length, n2 = src.cells.length, tot = n1 + n2;
    dst.lab = [
      (dst.lab[0] * n1 + src.lab[0] * n2) / tot,
      (dst.lab[1] * n1 + src.lab[1] * n2) / tot,
      (dst.lab[2] * n1 + src.lab[2] * n2) / tot,
    ];
    for (let i = 0; i < src.cells.length; i++) {
      const q = src.cells[i];
      ccInit[q] = dst.id;
      dst.cells.push(q);
    }
    src.alive = false;
    src.cells = [];
  };


  let consolidated = 0;
  // Coalesce adjacent non-clashing glaze components (keeps glazes broad & few!)
  for (let pass = 0; pass < 2; pass++) {
    const list = comps.slice(1).filter(c => c.alive).sort((a, b) => a.cells.length - b.cells.length);
    for (const c of list) {
      if (!c.alive) continue;
      const nbs = new Set();
      for (let i = 0; i < c.cells.length; i++) {
        const q = c.cells[i], x = q % pw, y = (q / pw) | 0;
        if (x > 0 && ccInit[q - 1] && ccInit[q - 1] !== c.id) nbs.add(ccInit[q - 1]);
        if (x + 1 < pw && ccInit[q + 1] && ccInit[q + 1] !== c.id) nbs.add(ccInit[q + 1]);
        if (y > 0 && ccInit[q - pw] && ccInit[q - pw] !== c.id) nbs.add(ccInit[q - pw]);
        if (y + 1 < ph && ccInit[q + pw] && ccInit[q + pw] !== c.id) nbs.add(ccInit[q + pw]);
      }
      let bestId = 0, bestDe = Infinity;
      for (const nid of nbs) {
        const nb = comps[nid];
        if (!nb.alive) continue;
        if (isChromaticClash(c.lab, nb.lab)) continue;
        const de = Math.hypot(c.lab[0] - nb.lab[0], c.lab[1] - nb.lab[1], c.lab[2] - nb.lab[2]);
        const limit = GLAZE_STEP_L;
        if (de < limit && de < bestDe) { bestDe = de; bestId = nid; }
      }
      if (bestId) { mergeInto(c, comps[bestId]); consolidated++; }
    }
  }

  // Filter surviving glaze regions: drop tiny scraps & hollow thin rings!
  const glazeNodes = [];
  let rejectedRings = 0, rejectedTiny = 0;
  const inComp = new Uint8Array(pn);
  for (let i = 1; i < comps.length; i++) {
    const c = comps[i];
    if (!c.alive || !c.cells.length) continue;
    const areaMm2 = c.cells.length * cellMm2;
    if (areaMm2 < brushArea) { rejectedTiny++; continue; }

    for (let k0 = 0; k0 < c.cells.length; k0++) inComp[c.cells[k0]] = 1;
    const bnd = measureGlazeBoundary(c.cells, inComp, glazeRampMm, guide, pw, ph);
    for (let k0 = 0; k0 < c.cells.length; k0++) inComp[c.cells[k0]] = 0;

    // Anti-ring / anti-outline guard: thin hollow rings have very small hydraulic thickness (2*area/perim)
    const perimMm = bnd.perim * mmX;
    const thicknessMm = (2 * areaMm2) / Math.max(mmX, perimMm);
    if (thicknessMm < mmX) {
      rejectedRings++;
      continue;
    }

    const st = statsOfCells(c.cells, Lg, Ag, Bg, valueRef);
    let cx = 0, cy = 0;
    for (let k0 = 0; k0 < c.cells.length; k0++) {
      cx += (c.cells[k0] % pw + 0.5) * mmX;
      cy += (((c.cells[k0] / pw) | 0) + 0.5) * mmX;
    }
    // Optional graded plane for broad glazes (smoothly tapers shadow across a wall/mountain/river)
    let gradedPlane = null, gradeMeta = null;
    if (areaMm2 >= 120 * areaScale && c.cells.length >= 24) {
      const plane = fitGradedPlane(c.cells, DgRes, pw, { lo: 0.45, hi: 1.65 });
      if (plane && (plane.gx !== 0 || plane.gy !== 0)) {
        const ratio = plane.range[1] / Math.max(0.1, plane.range[0]);
        if (ratio >= 1.25) {
          gradedPlane = plane;
          gradeMeta = {
            gx: +plane.gx.toFixed(5),
            gy: +plane.gy.toFixed(5),
            range: [+plane.range[0].toFixed(2), +plane.range[1].toFixed(2)],
          };
        }
      }
    }
    glazeNodes.push({
      id: glazeNodes.length + 1,
      cells: c.cells,
      familyIds: [...new Set(c.cells.map(q => familyGlaze[q]).filter(Boolean))],
      confirmed: c.cells.every(q => verifiedShadow[q]),
      crossForm: new Set(c.cells.map(q => hostIds[q])).size > 1,
      ownCells: c.cells,
      lab: st.lab,
      rgb: st.rgb,
      areaMm2,
      thicknessMm: +thicknessMm.toFixed(2),
      boundaryRampMm: bnd.medianRampMm,
      contourShare: bnd.contourShare,
      centroidMm: [+(cx / c.cells.length).toFixed(2), +(cy / c.cells.length).toFixed(2)],
      gradedPlane,
      gradeMeta,
      tier: st.lab[0] <= reading.darkP10L ? 'dark' : 'mid',
    });
  }

  // Paint lighter mid-glazes first, deep/dark structural glazes last (light-to-dark watercolour order)
  glazeNodes.sort((a, b) => (b.lab[0] - a.lab[0]) || (b.cells.length - a.cells.length));

  // --- 5. Compile glaze passages over dry Slice 1 film ---
  const underMixOf = cells => {
    const u = new Array(k).fill(0);
    if (!cells.length) return u;
    for (let i = 0; i < cells.length; i++) {
      const q = cells[i];
      for (let j = 0; j < k; j++) u[j] += laid[j][q];
    }
    for (let j = 0; j < k; j++) u[j] /= cells.length;
    return u;
  };

  // 0.5.2 drying rounds. A coat advances one share of the measured
  // deficit. Later masks keep only the darker parts of the finest study.
  const fineL = Float32Array.from({ length: pn }, (_, q) => labOf(fineGrid, q, valueRef)[0]);
  const glazeSteps = [];
  for (const node of glazeNodes) {
    const filmLight = filmLab(underMixOf(node.cells), pigments, paperCol, valueRef)[0];
    const lit = node.cells.map(q => groundLight[q]).sort((a,b) => a-b);
    const Lu = Math.min(filmLight, lit[lit.length >> 1]);
    const Lt = node.lab[0];
    const booked = node.cells.map(q => coats[q]).sort((a,b) => a-b);
    const available = MAX_COATS_SLICE2 - booked[booked.length >> 1];
    const K = node.crossForm && node.confirmed ? 1 : Math.max(1, Math.min(available, Math.ceil((Lu - Lt) / GLAZE_STEP_L)));
    const fl = node.cells.map(q => fineL[q]).sort((a,b) => a-b);
    for (let k = 0; k < K; k++) {
      let cut = glazeCut(fl,k,node.tier === 'dark');
      if (k && k === K-1 && cut === fl.at(-1) && cut > fl[0]) {
        const darker = fl.filter(l => l < cut);
        if (darker.length*cellMm2 >= brushArea) cut = darker.at(-1);
      }
      const cells = k ? node.cells.filter(q => fineL[q] <= cut) : node.cells;
      if (cells.length * cellMm2 < brushArea) break;
      const lab = [Lu - (Lu - Lt) * (k+1)/K, node.lab[1], node.lab[2]];
      glazeSteps.push({ ...node, targetColour:node.rgb, k, K, cells, lab, rgb: labToRgb(lab, valueRef) });
    }
  }
  const rounds = Array.from({ length: MAX_COATS_SLICE2 }, () => []);
  let midGlazes = 0, darkGlazes = 0;
  let glazeCount = 0, softGlazeCount = 0, firmGlazeCount = 0, gradedGlazeCount = 0, glazeStrokes = 0, skippedGlazes = 0;

  for (const node of glazeSteps.sort((a,b) => a.k - b.k)) {
    let bx0 = pw, by0 = ph, bx1 = -1, by1 = -1, maskArea = 0;
    for (let i = 0; i < node.cells.length; i++) {
      const q = node.cells[i];
      if (paperMask[q] || coats[q] >= MAX_COATS_SLICE2) continue;
      const x = q % pw, y = (q / pw) | 0;
      if (x < bx0) bx0 = x; if (x > bx1) bx1 = x;
      if (y < by0) by0 = y; if (y > by1) by1 = y;
      maskArea++;
    }
    if (!maskArea || bx1 < bx0) continue;

    const bw = bx1 - bx0 + 1, bh = by1 - by0 + 1;
    const localMask = new Uint8Array(bw * bh);
    const validCells = [];
    for (let i = 0; i < node.cells.length; i++) {
      const q = node.cells[i];
      if (paperMask[q] || coats[q] >= MAX_COATS_SLICE2) continue;
      localMask[(((q / pw) | 0) - by0) * bw + (q % pw) - bx0] = 1;
      validCells.push(q);
    }

    const cc = components(localMask, bw, bh, 4);
    const loops = [];
    for (let cid = 1; cid <= cc.count; cid++) {
      let lx0 = bw, ly0 = bh, lx1 = -1, ly1 = -1;
      for (let y = 0; y < bh; y++) {
        const row = y * bw;
        for (let x = 0; x < bw; x++) if (cc.labels[row + x] === cid) {
          if (x < lx0) lx0 = x; if (x > lx1) lx1 = x; if (y < ly0) ly0 = y; if (y > ly1) ly1 = y;
        }
      }
      if (lx1 >= 0) loops.push(...outlineLoops(cc.labels, cid, { x0: lx0, y0: ly0, x1: lx1, y1: ly1 }, bw, bh, { cellMm: mmX, tolMm, xOff: bx0, yOff: by0 }));
    }
    if (!loops.length) continue;

    const under = underMixOf(validCells);
    const underLab = filmLab(under, pigments, paperCol, valueRef);
    const dL = underLab[0] - node.lab[0];
    const dE = Math.hypot(underLab[0] - node.lab[0], underLab[1] - node.lab[1], underLab[2] - node.lab[2]);
    if (dL < 3.0 && !(dL >= 1.5 && dE >= 7.0)) {
      skippedGlazes++;
      continue;
    }

    let mix;
    try {
      mix = fitWash(node.rgb, under, validCells, node.gradedPlane?.range[1] ?? 1);
    } catch (error) {
      throw new Error(`glaze region ${node.id}: ${error.message}`, { cause: error });
    }
    const strength = mix.reduce((a, v) => a + v, 0);
    if (!(strength > 1e-6)) { skippedGlazes++; continue; }

    // Successive transparent coats go over dry film in their drying rounds.
    // A single soft turn may instead be charged into a clean wet bed.
    const hasInkInside = reading.lineMedium === 'ink' && (
      guide?.contour ? validCells.some(q => guide.contour[q]) : true
    );
    const areaEstMm2 = maskArea * cellMm2;
    const isSoftTurn = node.K === 1 && !hasInkInside && node.boundaryRampMm >= knobs.softRampMm
      && node.contourShare === 0 && areaEstMm2 >= brushArea;
    const move = isSoftTurn ? 'wet on wet' : 'wet on dry';
    const water = isSoftTurn ? Math.max(0.76, knobs.softWater - 0.06) : Math.max(0.58, knobs.baseWater - 0.04);

    // Broad painterly brush kit for glazes (no thin outline scrawling)
    const kit = kitForNode(node, areaEstMm2);
    const growMm = 0;
    const heldCells = [], softCells = [];
    for (const q of validCells) {
      const at = (Math.floor(q/pw)-by0)*bw + q%pw-bx0;
      const x = at % bw, y = Math.floor(at/bw);
      if (x && x<bw-1 && y && y<bh-1 && localMask[at-1] && localMask[at+1] &&
          localMask[at-bw] && localMask[at+bw]) continue;
      if (!isSoftTurn && held.has(q)) {
        for (const id of held.get(q)) heldCells.push(id);
      } else {
        const nx = Math.min(w - 1, Math.floor(((q % pw) + 0.5) * w / pw));
        const ny = Math.min(h - 1, Math.floor((Math.floor(q / pw) + 0.5) * h / ph));
        softCells.push(ny * w + nx);
      }
    }
    const glazeBoundaries = [];
    if (heldCells.length) glazeBoundaries.push({kind:"held",cells:heldCells});
    if (softCells.length) glazeBoundaries.push({kind:"softened",cells:softCells});
    const glazeEdges = { boundaries: glazeBoundaries };
    const fill = planWash(loops, { edges: glazeEdges, kit, water, graded: Boolean(node.gradedPlane), softBlend: isSoftTurn });
    if (!fill.strokes.length) continue;
    fill.strokes = fill.strokes.map(executableStroke);

    const {footMask,footCells} = admit(fill,undefined,loops,glazeEdges,water,kit,{ preFitted: true });
    if (!footCells.length) continue;

    const nativeMask = nativeBoundsFromCoarse(footMask, pw, ph, w, h);
    if (!nativeMask) continue;

    const inLocal = q => {
      const x = (q % pw) - bx0, y = ((q / pw) | 0) - by0;
      return x >= 0 && x < bw && y >= 0 && y < bh && localMask[y * bw + x] === 1;
    };
    for (let i = 0; i < footCells.length; i++) {
      const q = footCells[i];
      if (inLocal(q)) coats[q]++;
      const grade = node.gradedPlane ? planeAtCell(node.gradedPlane, q, pw) : 1;
      for (let j = 0; j < k; j++) laid[j][q] += mix[j] * grade;
    }

    const stage = 3;
    const phase = node.confirmed ? 'shadow' : node.tier === 'dark' ? 'dark' : 'mid';
    const mixId = mixes.length;
    mixes.push({ mix: mix.map(v => v / strength), strength, stage });

    const sh = passage(null, 1, nativeMask.box, strength, nativeMask.nativeArea, w);
    sh.mix = [...mix];
    sh.graded = null;
    if (node.gradedPlane) {
      sh._plane = scalePlaneToSheet(node.gradedPlane, pw, ph, w, h);
      gradedGlazeCount++;
    }
    sh._follow = true;
    sh.firstWash = false;
    sh._opening = 0;
    sh.dryAfter = true;

    const areaMm2 = footCells.length * cellMm2;
    const what = [`g${node.id}`, `glaze ${node.k+1} of ${node.K}`, move, node.gradedPlane ? 'graded' : null].filter(Boolean).join(' · ');
    const intentId = `glaze/${phase}/g${node.id}/m${mixId}`;
    const intent = {
      id: intentId,
      phase,
      colour: node.rgb.map(Math.round),
      targetColour: node.targetColour,
      familyIds: node.familyIds,
      castShadow: node.familyIds.length > 0 && node.familyIds.every(id => familyNodes[id-1].castShadow),
      verifiedShadow: node.confirmed,
      valueBand: stage,
      stage,
      depth: node.tier === 'dark' ? 4 : 3,
      regionId: 10000 + node.id,
      parentRegionId: null,
      mixId,
      thing: what,
      kind: 'glaze', glaze: true, glazeRound: node.k + 1, glazeRounds: node.K,
      overUnder: true,
      studyLayer: sel.s2Study ? 2 : 3,
      areaMm2: +areaMm2.toFixed(1),
      regions: [10000 + node.id],
      crossesRegions: node.crossForm,
      cool: node.lab[2] < underLab[2],
      shaped,
      subject,
      move,
      paperBefore: isSoftTurn ? 'wet bed over dry first washes for soft glaze turn' : 'dry first washes',
      baseBefore: isSoftTurn ? 'damp' : 'dry',
      brush: { kind: 'wash brush kit', contact: 'side/belly', widthMm: fill.brushMm },
      resolution: { question: 'glaze', minimumWashBodyCells: 4, mmPerCell: cellMm },
      layer: stage,
      load: { water, pigment: `premixed glaze over dry Slice 1 (${sel.role})` },
      ...(node.gradeMeta ? { graded: node.gradeMeta, centroidMm: node.centroidMm } : {}),
      edges: {
        hardCells: heldCells, softCells, cutStrokes: 0,
        policy: isSoftTurn
          ? `soft glaze (ramp ${node.boundaryRampMm}mm >= ${knobs.softRampMm}mm): wet-on-wet`
          : `firm glaze (ramp ${node.boundaryRampMm}mm, contour ${(node.contourShare * 100).toFixed(0)}%): wet-on-dry`,
        rampMm: node.boundaryRampMm,
      },
      outline: loops,
      strokes: fill.strokes,
      softEdges: [],
      widestBrushMm: fill.brushMm,
    };
    sh._valuePlan = intent;
    instructions.push(intent);
    polygons.push({
      stage, depth: intent.depth, regionId: intent.regionId, kind: 'glaze', move,
      thing: what, colour: node.rgb, centroidMm: node.centroidMm,
      ...(node.gradeMeta ? { graded: node.gradeMeta } : {}),
      loops,
    });
    byStage[stage - 1]++;
    glazeStrokes += fill.strokes.length;
    glazeCount++;
    if (isSoftTurn) softGlazeCount++; else firmGlazeCount++;

    const separation = bufferedRuns(footMask, pw, ph, sepCells);
    const item = {
      nodeId: 10000 + node.id,
      dampSiblingId: null,
      softNeighborIds: [],
      sh,
      charges: [],
      footCells,
      separation,
      stage,
      phase,
    };
    rounds[node.k].push(item);
    if (node.tier === 'dark') darkGlazes++; else midGlazes++;
  }

  return {
    rounds,
    studiesUsed,
    stats: {
      role: sel.role,
      rampSource,
      glazes: glazeCount, consolidated,
      illumGlazes: instructions.filter(q => q.verifiedShadow).length,
      midGlazes,
      darkGlazes,
      softGlazes: softGlazeCount,
      firmGlazes: firmGlazeCount,
      gradedGlazes: gradedGlazeCount,
      glazeStrokes,
      rejectedRings,
      rejectedTiny,
      skippedGlazes,
    },
  };
}
