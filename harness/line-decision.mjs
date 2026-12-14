// What Auto draws, decided from what the SOURCE draws. The source's own line was measured once, before any painting
// (prepare/vision/classify-medium.py on the source picture, recorded in data/SUBJECTS.json `class` and, with its numbers, in
// harness/drawing-overlay.json `line`): its class (none, pencil, ink), strength (faint, visible), line colour, line
// density (thin dark marks per 1000 px at 1200 px) and line contrast (L* below the wash beside it). From prepared data only:
// no subject name and no target pixel is read here, and none is read at paint time.
//
// The rule (one for every picture):
//   none    nothing is laid on the paper: a picture with no line gets no drawing. The prepared vectors still place shapes.
//   pencil  graphite, laid at the source's own density (every submitted stroke)
//           and at the source's own contrast (the fitted darkness, scaled down where the source's line is paler)
//   ink     the same, in ink, in the ink the source's line colour names: black ink for a black line, sepia for brown
// The gate: a model's proposal (the planner, or an author's own choice) stands where it asks for less than the rule allows;
// it never asks for more line than the source shows, and its ink must be one of the inks the rule names for that colour.
// Every verdict is recorded with its reason. Pure.


/** Shared geometric selection limits; strength comes from the physical optical inverse, not a fitted gain. */
export const WEIGHT = Object.freeze({
  darkCap: 0.9,              // no ink stroke is laid darker than this
  pencilVisibleCap: 0.40,    // visible graphite HB ceiling (restrained warm pencil, never black ink)
  pencilVisibleMaxShare: 1.25,
  pencilFaintCap: 0.22,      // faint graphite lay-in ceiling (whisper-light veil, never heavy outlines)
  pencilFaintMaxShare: 0.75,
  joinGapMm: 1.5,            // the gap between fitted fragments of one line that is bridged
  lengthFactor: 4,           // recorded density multiplier (overlay metadata; never drops strokes)
});

/** The inks the painter has (src/physics/drawing-materials.mjs) for each measured line colour. */
const INKS = Object.freeze({ black: ['black-ink'], brown: ['sepia-ink'], sepia: ['sepia-ink'] });

/** What the source's measured line says, in the registry's words and the classifier's numbers. */
export function sourceLine(cls, measured) {
  if (!cls?.value) throw new Error('source line: the registry record has no class');
  const m = measured ?? {};
  const num = k => (Number.isFinite(m[k]) ? m[k] : null);
  return { value: cls.value, strength: cls.strength ?? null, colour: cls.lineColour ?? null, density: num('density'), contrast: num('contrast'), penDensity: num('penDensity'), ...(m.paperRGB ? { paperRGB: m.paperRGB } : {}) };
}

/** The same in plain words, for an author who chooses with the same information Auto has. */
export function sourceLineWords(src) {
  if (src.value === 'none') return 'The source shows no drawing: it is wash only.';
  const kind = src.value === 'ink' ? `a pen line${src.colour ? `, ${src.colour}` : ''}` : `a ${src.strength === 'visible' ? 'visible' : 'faint'} dry line (pencil or chalk)${src.colour ? `, ${src.colour}` : ''}`;
  const tone = src.density != null && src.contrast != null ? `, about ${src.density.toFixed(0)} marks per 1000 px at ${src.contrast.toFixed(0)} L* darker than the wash beside it` : '';
  return `The source shows ${kind}${tone}.`;
}

/**
 * The rule's decision from the source's line. `over` replaces calibration values (tests, comparisons).
 * @returns { kind: 'none'|'pencil'|'ink', share, density, inkProfile, why }
 *   share    the fraction of each kept stroke's fitted darkness
 *   density  the line density to lay, in marks per 1000 px at 1200 px (0 for none)
 */
export function decideLine(src, over = {}) {
  const w = { ...WEIGHT, ...over };
  if (src.value === 'none') return { kind: 'none', share: 0, density: 0, inkProfile: null, why: ['the source shows no drawing, so none is laid'] };
  if (!['pencil', 'ink'].includes(src.value)) throw new Error(`source line: class ${src.value} is not none, pencil or ink`);
  if (!(src.density > 0) || !Number.isFinite(src.density) || !(src.contrast >= 0) || !Number.isFinite(src.contrast)) throw new Error(`source line: a ${src.value} source needs its measured density and contrast`);
  const share = 1; // geometry/optics are inverted in preparation, never a per-L* gain
  const contrast = src.contrast;
  const density = +(src.density * w.lengthFactor).toFixed(2);   // marks per 1000 px of the drawing to lay
  const why = [`the source's line: ${src.value}${src.strength ? `, ${src.strength}` : ''}, ${src.density} marks per 1000 px at ${src.contrast} L*`,
    `laid at ${density} marks per 1000 px (all submitted geometry retained); invert the selected outlines' optical response to ${contrast} L* on the measured paper`];
  let inkProfile = null;
  if (src.value === 'ink') {
    const inks = INKS[src.colour];
    if (!inks) throw new Error(`source line: an ink line of colour ${JSON.stringify(src.colour)} has no ink to draw it in (the painter has ${Object.keys(INKS).join(', ')})`);
    inkProfile = inks[0]; why.push(`a ${src.colour} line is drawn in ${inkProfile}`);
  }
  const visiblePencil = src.value === 'pencil' && src.strength === 'visible';
  const darkCap = src.value === 'ink' ? w.darkCap : visiblePencil ? w.pencilVisibleCap : w.pencilFaintCap;
  const maxShare = src.value === 'ink' ? null : visiblePencil ? w.pencilVisibleMaxShare : w.pencilFaintMaxShare;
  return { kind: src.value, ...(src.strength ? { strength: src.strength } : {}), share, contrast, density, darkCap, ...(maxShare != null ? { maxShare } : {}), inkProfile, ...(src.paperRGB ? { paperRGB: src.paperRGB } : {}), why };
}

/**
 * The gate: the final decision from a proposal (the planner model's, or an author's; null for none) and the rule's.
 * @returns { final, verdicts: { field: { proposal, rule, final, why } } }
 */
export function gateLine(proposal, rule) {
  const verdicts = {}, final = { ...rule };
  const put = (field, p, r, f, why) => { verdicts[field] = { proposal: p ?? null, rule: r, final: f, why }; final[field] = f; };
  const p = proposal ?? {};
  const asks = p.kind ?? null;
  const order = ['none', 'pencil', 'ink'], rank = k => order.indexOf(k);
  if (asks == null) put('kind', null, rule.kind, rule.kind, 'no proposal: the rule decides');
  else if (rank(asks) < 0) throw new Error(`line proposal: kind is one of ${order.join(', ')}, not ${JSON.stringify(asks)}`);
  else if (rank(asks) > rank(rule.kind)) put('kind', asks, rule.kind, rule.kind, `the proposal asked for ${asks}, the source shows ${rule.kind === 'none' ? 'no line' : `a ${rule.kind} line`}: refused`);
  else put('kind', asks, rule.kind, asks, asks === rule.kind ? 'the proposal agrees' : 'the proposal asks for less line than the source shows: it stands');
  if (final.kind === 'none') { final.share = 0; final.density = 0; final.inkProfile = null; return { final, verdicts }; }
  for (const f of ['share', 'density']) {
    if (p[f] == null) put(f, null, rule[f], rule[f], 'no proposal: the rule decides');
    else if (!(p[f] >= 0)) throw new Error(`line proposal: ${f} is a number of at least 0`);
    else put(f, p[f], rule[f], Math.min(p[f], rule[f]), p[f] > rule[f] ? `the proposal asked for more than the source's line shows (${rule[f]}): capped` : 'the proposal asks for no more than the source shows: it stands');
  }
  if (final.kind === 'ink') {
    if (p.inkProfile == null) put('inkProfile', null, rule.inkProfile, rule.inkProfile, 'no proposal: the rule decides');
    else if (p.inkProfile === rule.inkProfile) put('inkProfile', p.inkProfile, rule.inkProfile, p.inkProfile, 'the proposal agrees');
    else put('inkProfile', p.inkProfile, rule.inkProfile, rule.inkProfile, `the proposal named ${p.inkProfile}; the source's line colour names ${rule.inkProfile}`);
  } else put('inkProfile', p.inkProfile ?? null, null, null, 'a pencil drawing has no ink');
  return { final, verdicts };
}
