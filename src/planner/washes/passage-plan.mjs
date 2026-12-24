// Per-passage material decisions and wet-bed preparation.
const ALIASES = Object.freeze({
  'wet in wet': 'wet on wet', 'wet-in-wet': 'wet on wet', 'wet-on-wet': 'wet on wet',
  'glaze': 'wet on dry', 'glazed': 'wet on dry', 'glazing': 'wet on dry', 'dry brush': 'dry on dry',
  'dry-brush': 'dry on dry', 'dry-on-dry': 'dry on dry',
});

export function normalizePassageMove(move) {
  const key = typeof move === 'string' ? move.trim().toLowerCase() : move;
  return ALIASES[key] ?? key;
}

// Family boxes describe intent. They do not cut wash geometry or contact.
export function passageFamily(cells, w, h, families) {
  let best = null, bestScore = 0;
  for (const family of families) {
    const b = family.bounds;
    if (!b) continue;
    let inside = 0;
    for (const i of cells) {
      const x = (i % w + .5) / w, y = (Math.floor(i / w) + .5) / h;
      if (x >= b[0] && x < b[2] && y >= b[1] && y < b[3]) inside++;
    }
    const share = inside / Math.max(1, cells.length), score = share / Math.sqrt((b[2] - b[0]) * (b[3] - b[1]));
    if (share >= .6 && score > bestScore) { best = family; bestScore = score; }
  }
  return best;
}

export function passageMaterial({ phase, family, fallbackMove, texture = false }) {
  const requested = normalizePassageMove(family?.baseMove ?? fallbackMove);
  const wet = phase === 'light' && requested === 'wet on wet';
  const dry = texture || requested === 'dry on dry';
  return {
    family: family?.id ?? null,
    technique: dry ? 'dry-brush' : wet ? 'wet-foundation' : phase === 'shadow' ? 'glaze' : 'local-colour',
    move: dry ? 'dry on dry' : wet ? 'wet on wet' : 'wet on dry',
    water: dry ? .22 : wet ? .55 : phase === 'shadow' ? .45 : .62,
    requestedMove: requested,
    referenceCue: family?.referenceCue ?? null,
  };
}

// Waiting is a painting action. A freshly wetted bed can be too glossy for the
// intended charge. Advance ordinary sheet physics until the measured contact
// becomes workable. Never weaken the material gate or read the target here.
export function settlePassageBed({ observe, advance, maxSteps = 256 }) {
  let paper = observe(), steps = 0;
  while (paper.waterMax > .15 && paper.moistShare >= .7 && steps < maxSteps) {
    advance();
    steps++;
    paper = observe();
  }
  if (paper.waterMax > .15 || paper.moistShare < .7) {
    throw Error('Technique wet bed did not reach its material window: ' + JSON.stringify({ paper, steps }));
  }
  return { paper, steps, operation: 'wait for ordinary absorption and evaporation' };
}

// Whole-gesture preparation, like wetting a wash and picking up a puddle with a
// clean brush. Decisions use footprint summaries. No cell gets its own action.
// The bed is judged by its typical cell (the median standing water over the footprint), as a painter reads a bed's
// sheen, never by its single wettest spot (src/painter/wet-steps.mjs). `observe` must give full statistics.
const bedWater = paper => { if (!Number.isFinite(paper.waterP50)) throw new Error('passage bed: the paper was measured without its typical cell (waterP50)'); return paper.waterP50; };
export function preparePassageBed({ observe, wet, pickup, advance = null, maxActions = 4, minWater = 0, maxWater = .15, moistShare = .7, minSaturation = 0 }) {
  const actions = [];
  let paper = observe();
  const satOk = p => !(minSaturation > 0) || (p.saturationMax ?? 0) >= minSaturation;
  const ready = p => p.moistShare >= moistShare && bedWater(p) >= minWater && bedWater(p) <= maxWater && satOk(p);
  for (let attempt = 0; attempt < maxActions; attempt++) {
    if (ready(paper)) return { paper, actions };
    const before = paper;
    if (paper.moistShare >= moistShare && !satOk(paper) && advance && bedWater(paper) >= minWater * 0.5) {
      let steps = 0;
      while (!satOk(paper) && bedWater(paper) > 0.03 && steps < 180) {
        advance();
        steps++;
        paper = observe();
      }
      actions.push({ operation: 'soak pores for glossy wet bed', steps, before, after: paper });
    } else if (paper.moistShare >= moistShare && bedWater(paper) > maxWater) {
      // A thirsty brush removes suspended colour with the water. A painter
      // can instead let an already wet film absorb and lose its shine.
      if (advance) {
        let steps = 0;
        // Reading the paper waits for the GPU, so it is not read after every step: half the steps the last rate says are
        // left, then read again. Water goes ever more slowly, so half never passes the step it would have stopped on.
        // Near the end, and wherever the damp itself is close to breaking up, it is read step by step.
        let run = 1;
        while (bedWater(paper) > maxWater && paper.moistShare >= moistShare && steps < 256) {
          const was = bedWater(paper), n = Math.min(run, 256 - steps);
          for (let j = 0; j < n; j++) advance();
          steps += n;
          paper = observe();
          const rate = (was - bedWater(paper)) / n;
          run = rate > 0 && paper.moistShare >= Math.min(1, moistShare + 0.1) ? Math.max(1, Math.min(32, Math.floor(0.5 * (bedWater(paper) - maxWater) / rate))) : 1;
        }
        actions.push({ operation: 'wait for ordinary absorption and evaporation', steps, before, after: paper });
      } else {
        pickup();
        paper = observe();
        actions.push({ operation: 'pick up excess surface water', before, after: paper });
      }
    } else {
      wet();
      paper = observe();
      actions.push({ operation: 'prewet the planned contact', before, after: paper });
    }
  }
  if (ready(paper)) return { paper, actions };
  // A material request can be impossible on this contact. Return the evidence
  // so the painter can change its action, rather than abandon the painting or
  // claim that an unprepared bed passed. The pigment stroke is still laid.
  return { paper, actions, adaptation: 'wet brush on the existing paper; a separate wet bed could not be prepared' };
}
