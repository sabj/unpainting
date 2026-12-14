import { buildStructuralGuide } from '../drawing/structural-guide.mjs';
import { passage } from './blockin.mjs';
import { labOf } from '../../palette/colour.mjs';
import { renderLayers } from '../../physics/km.mjs';
import { studyLab } from './study-colour.mjs';
import { formRead, formOfCells } from './form-read.mjs';
import { bufferedRuns, maskBounds } from './study-shapes.mjs';
import { touchesFrom, GLAZE_STEP_L } from '../washes/touch-layer.mjs';
import { retentionLedger, strokeContactCells, reserveSafeStrokes } from '../washes/wash-coverage.mjs';
import { outlineLoops } from '../washes/wash-strokes.mjs';

// Later-study touches (0.5.2). Compare studies in their submitted order,
// premix over the dry film, and book only contact of the final commands.
export function planStudyTouches({
  studies, nativeContacts, later, opening, openingStudy, accents, reread, named, paperMask, guide, structuralVectors, lineMedium = 'none', valueRef, paperCol, pigments = null,
  pw, ph, w, h, mmX, sepCells, coarseWorkspace, nativeBoundsFromCoarse,
  fitWash, underMixOf, laid, mixes, instructions, polygons, byStage, levelItems,
}) {
  const pn = pw * ph;
  const touchLog = [], layersOfStudy = [];
  const mm = mmX * pw / w, n = w*h;
  const toCoarse = q => Math.floor((Math.floor(q/w)+0.5)*ph/h)*pw + Math.floor((q%w+0.5)*pw/w);
  const ref = { L: new Float32Array(n), A: new Float32Array(n), B: new Float32Array(n) };
  const detailGuide = guide && w !== pw ? buildStructuralGuide(structuralVectors,w,h,mm) : guide;
  const nativeIds = named ? Uint8Array.from({length:n}, (_,q) => named.ids[toCoarse(q)]) : null;
  let previous = openingStudy.rgb, markAudit = { bySize: {}, byForm: {} }, alignedMarks = 0, strokes = 0;
  const phases = [...later];
  if (accents.length) {
    // Where an enclosed accent was deferred, compare it to the surrounding
    // broad wash. A lone study also needs this comparison for unpainted marks.
    previous = Uint8ClampedArray.from(openingStudy.rgb);
    const pending = studies.length === 1
      ? retentionLedger(accents, instructions, w, h, mm).filter(feature => !feature.strokes.length)
      : accents;
    for (const { cells, ground } of pending) {
      const colour = openingStudy.rgb.subarray(3*ground,3*ground+3);
      for (const q of cells) previous.set(colour,3*q);
    }
    if (studies.length === 1) phases.push(0);
  }
  const openingBaseline = previous;
  for (const li of phases) {
    const st = studies[li], grid = st.rgb;
    const Fl = formRead(studies.length === 1 ? null : st.forms, named);
    const layAll = st.read?.lay ?? 1;
    if (!layAll && !Fl.ids('lay').some(id => Fl.per(id, 'lay', 0) > 0)) {
      layersOfStudy.push({ study: st.file ?? null, lay: 0, shapes: 0, washes: 0 });
      continue;
    }
    const explicitFloor = st.read?.floor ?? st.minMm2;
    const acceptFeature = (cells, area, light) => {
      const id = Fl.none ? 0 : formOfCells(cells, { ids: nativeIds });
      // Real multi-study raster sheets without an explicit floor use a physical
      // 1.5 mm^2 touch floor (matching 0.5.2's real brushwork scale) so sub-mm
      // edge-fringe specks never explode into 40,000 0.4 mm micro-dots.
      const defaultFloor = studies.length >= 2 && explicitFloor == null ? 1.5 : (explicitFloor ?? 0);
      const floor = Fl.per(id, 'floor', defaultFloor);
      return area >= floor
        && area <= Fl.per(id, 'largest', st.read?.largest ?? Infinity)
        && light <= Fl.per(id, 'lightest', st.read?.lightest ?? 100);
    };
    const keepFor = Uint8Array.from({ length: n }, (_,q) =>
      paperMask[toCoarse(q)] || Fl.per(nativeIds?.[q] ?? 0, 'lay', layAll) <= 0);
    const inkCarriedMask = lineMedium === 'ink' && detailGuide?.contour ? detailGuide.contour : null;
    // Skip cells that Slice 1 washes + Slice 2 glazes already satisfied within
    // one glaze step, so Stage 4 never re-dots broad washes already painted.
    let satisfiedMask = null;
    if (pigments?.length && studies.length >= 2) {
      const baseCoarse = new Uint8ClampedArray(pn * 3);
      const hasLaid = new Uint8Array(pn);
      for (let q = 0; q < pn; q++) {
        baseCoarse[3 * q] = paperCol[0]; baseCoarse[3 * q + 1] = paperCol[1]; baseCoarse[3 * q + 2] = paperCol[2];
        for (let p = 0; p < laid.length; p++) if (laid[p][q] > 1e-4) { hasLaid[q] = 1; break; }
      }
      const laidRgb = renderLayers([laid], pigments.map(p => ({ K: p.K, S: p.S ?? [0, 0, 0] })), baseCoarse, pn);
      const Lu = new Float32Array(pn), Au = new Float32Array(pn), Bu = new Float32Array(pn);
      for (let q = 0; q < pn; q++) {
        const c = studyLab(laidRgb, q, paperCol, valueRef);
        Lu[q] = c[0]; Au[q] = c[1]; Bu[q] = c[2];
      }
      satisfiedMask = new Uint8Array(n);
      for (let q = 0; q < n; q++) {
        const pq = toCoarse(q);
        if (!hasLaid[pq]) continue;
        const [sL, sA, sB] = labOf(grid, q, valueRef);
        if (Lu[pq] - sL < GLAZE_STEP_L && Math.hypot(sA - Au[pq], sB - Bu[pq]) < 9.5) satisfiedMask[q] = 1;
      }
    }
    for (let q = 0; q < n; q++) {
      const pq = toCoarse(q);
      const rgb = previous === openingBaseline && reread[pq] ? labOf(opening, pq, valueRef) : labOf(previous, q, valueRef);
      [ref.L[q], ref.A[q], ref.B[q]] = rgb;
    }
    const groups = touchesFrom({ grid, ref, paper: keepFor, satisfiedMask, inkCarriedMask, pw:w, ph:h, mmX:mm, paperRGB: paperCol,
      valueRef, salt: li, acceptFeature, structuralGuide: detailGuide, formIds:nativeIds, namedFormsMeta:named?.forms });
    markAudit = groups.markAudit;
    const items = [];
    const before = touchLog.length;
    for (const [j, gr] of groups.entries()) {
      const selected = gr.touches;
      const commands = selected.flatMap(t => t.strokes);
      const options = { workspace: coarseWorkspace };
      let contact = strokeContactCells(commands, w, h, mm, options);
      const clipped = contact.some(q => keepFor[q]);
      const final = clipped ? reserveSafeStrokes(commands, keepFor, w, h, mm) : commands;
      if (clipped) contact = strokeContactCells(final, w, h, mm, options);
      const cells = [...new Set(contact.map(toCoarse))];
      const foot = new Uint8Array(pn);
      for (const q of cells) foot[q] = 1;
      if (!cells.length) continue;
      nativeContacts.set(final, Uint32Array.from(contact));
      const mix = fitWash(gr.colour, underMixOf(cells), cells);
      const strength = mix.reduce((a, b) => a + b, 0);
      if (!(strength > 0)) continue;
      const mixId = mixes.length, stage = 4;
      const native = nativeBoundsFromCoarse(foot, pw, ph, w, h);
      const sh = passage(null, 1, native.box, strength, native.nativeArea, w);
      sh.mix = mix;
      sh._follow = true;
      sh.dryAfter = true;
      const loops = outlineLoops(foot, 1, maskBounds(foot, pw, ph), pw, ph, { cellMm: mmX, tolMm: mmX/2 });
      const intent = {
        id: `detail/${li}/${j}`, phase: 'dark', layer: stage, stage, valueBand: stage, mixId,
        kind: 'strokes', overUnder: true, thing: `touches from ${st.file ?? li + 1}, colour ${j + 1}`, studyLayer: li + 1,
        move: 'wet on dry', paperBefore: 'dry', baseBefore: 'dry', colour: gr.colour,
        outline: loops, strokes: final, area: native.nativeArea, areaMm2: cells.length * mmX ** 2,
        load: { water: 0.58, pigment: 'detail over dry washes' },
        widestBrushMm: final.reduce((max, s) => Math.max(max, 2*s.radiusMm), 0),
        plannedPigmentMass: strength * native.nativeArea,
      };
      sh._valuePlan = intent;
      byStage[stage - 1]++;
      instructions.push(intent);
      polygons.push({ stage, kind: 'strokes', overUnder: true, thing: intent.thing, colour: gr.colour, loops });
      mixes.push({ mix: mix.map(v => v / strength), strength, stage });
      for (const q of cells) for (let p = 0; p < laid.length; p++) laid[p][q] += mix[p];
      items.push({ sh, stage, footCells: cells, separation: bufferedRuns(foot, pw, ph, sepCells), charges: [], nodeId: intent.id });
      strokes += final.length;
      const ids = new Set(final.flatMap(s => s.featureIds ?? []));
      for (const t of selected) if (ids.has(t.featureId)) {
        alignedMarks += t.alignedCount;
        touchLog.push({ layer: li + 1, name: t.name, areaMm2: t.areaMm2, length: t.length, width: t.width,
          L: t.meanL, strokes: t.strokes.length, cx: ((t.cells[0] % w) + 0.5) * mm,
          cy: (Math.floor(t.cells[0] / w) + 0.5) * mm });
      }
    }
    if (items.length) levelItems.push(items);
    layersOfStudy.push({ study: st.file ?? null, ...(st.read?.lay != null ? { lay: st.read.lay } : {}), shapes: touchLog.length - before, washes: items.length, funnel: groups.funnel });
    previous = grid;
  }
  return { touchLog, markAudit, layersOfStudy, strokes, alignedMarks };
}
