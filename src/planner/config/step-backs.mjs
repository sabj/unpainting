// Step-backs: the only times the painter looks at the subject while painting (default mode).
//
// A painter steps back a few times, at set points fixed before the first mark, usually after a layer dries (0 to 5 a
// painting, usually 1 or 2: ~/wt/agents/painting-study.md; painting rule 23). Each step-back reads the sheet and the
// subject at shape scale, once, and leads to a few placed corrections. It is never repeated until an error stops
// falling: no look, correct, look again.
//
// The touch-up rounds (--touchpoints) and final darks (--finaldarks) that were step-backs were removed in 0.4 (they read
// the subject at shape scale to correct toward it; they last exist at 49447027). No step-back is planned today; the gate
// below stays for a plan that names one.
// A passage takes one shape-level look of its own as it is laid, and its charge follows what the sheet already holds of
// its pans (src/painter/stages/paint.mjs, src/planner/coarse/shape-deficit.mjs). Every other look (kept-colour recharge, texture)
// is null outside an open step-back. Strict mode (--notargetlooks 1) keeps the same plan and takes no look at all.
/**
 * The look gate. look(...) is the target guard's look inside an open step-back and null anywhere else (and always null
 * with noLooks > 0). open(id) fails loudly for a step-back not in the plan or one already taken; each family label may be
 * read once in a painting. record() says what was planned, taken and declined.
 */
export function createStepBacks(guard, noLooks, plan) {
  const planned = new Map(plan.map(p => [p.id, p])), taken = [], declined = {}, readLabels = new Set();
  let passageLooks = 0;
  const see = paintingLooks(guard, noLooks);
  let current = null;
  const api = {
    plan,
    open(id) {
      if (!planned.has(id)) throw new Error(`step-backs: '${id}' is not a planned step-back (${[...planned.keys()].join(', ') || 'none planned'})`);
      if (taken.some(t => t.id === id)) throw new Error(`step-backs: '${id}' was taken already; a step-back is never repeated`);
      if (current) throw new Error(`step-backs: '${current.id}' is still open`);
      current = { id, looks: 0, corrections: 0, strict: noLooks > 0 };
      taken.push(current);
      return current;
    },
    close(corrections = 0) {
      if (!current) throw new Error('step-backs: no step-back is open');
      current.corrections = corrections; current = null;
    },
    look(checkpoint, label, mask, options) {
      if (noLooks > 0) return null;
      const own = !current && checkpoint === 'passage';
      if (!current && !own) { declined[checkpoint] = (declined[checkpoint] ?? 0) + 1; return null; }
      if (readLabels.has(label)) throw new Error(`step-backs: '${label}' was read already; each shape is looked at once`);
      readLabels.add(label);
      const out = see(checkpoint, label, mask, options);
      if (out) { if (own) passageLooks++; else current.looks++; }
      return out;
    },
    record() {
      return { planned: plan, taken: taken.map(t => ({ ...t })), shapeLooks: taken.reduce((a, t) => a + t.looks, 0), passageLooks, declinedOutsideStepBacks: { ...declined }, strict: noLooks > 0 };
    },
  };
  return api;
}

// --- folded from painting-look.mjs ---
// Shape-level reference looks during painting, and the frozen-replay switch (--notargetlooks, default 0).
// With --notargetlooks 1 every painting-time look returns null, so each caller falls back to the charge frozen at
// planning: no charge correction, kept-colour recharge, touch-up, final dark, sky lane or texture look. Planning
// looks before the first mark are not affected. The target guard still records and limits the looks that do run.

// guard.look(kind, id, mask, options) is the target guard's look; noLooks > 0 turns painting-time looks off.
export function paintingLooks(guard, noLooks) {
  return noLooks > 0 ? () => null : (...args) => guard.look(...args);
}
