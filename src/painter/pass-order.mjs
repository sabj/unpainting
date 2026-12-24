// The order a look lays a script's passages in. Two passages that lie clear of each other dry to the same sheet whichever
// goes first, so a look lays next the first passage clear of all wet paint and dries less often: Sonnet 5.6's cat, 105
// passages, 44 times where it was 66. A final keeps the artist's order, which is part of how it was painted.

/** How many passages past the next one a look may reach for: near enough that its pictures along the way stay the plan's. */
export const LOOK_AHEAD = 6;

/** Cells as bits, one of every `step` x `step` cells of a sheet `w` cells wide. */
export function bitsOf(cells, { w, h, step = 4 }) {
  const cw = Math.ceil(w / step), bits = new Uint32Array(Math.ceil(cw * Math.ceil(h / step) / 32));
  for (const i of cells) { const x = i % w, k = Math.floor((i - x) / w / step) * cw + Math.floor(x / step); bits[k >> 5] |= 1 << (k & 31); }
  return bits;
}
const meet = (a, b) => { for (let k = 0; k < a.length; k++) if (a[k] & b[k]) return true; return false; };

/**
 * `groups` in the artist's order, each {body, reach}: the bits of the paper it paints, and of that paper and the clear
 * margin round it; null when it must keep its place (it needs what lies before it, or is no plain wash). Returns the order
 * to lay them in, as indexes.
 */
export function clearOrder(groups, ahead = LOOK_AHEAD) {
  const order = [], left = groups.map((_, i) => i);
  let wet = null;
  const lay = at => { const i = left.splice(at, 1)[0], g = groups[i]; order.push(i); if (!g) wet = null; else if (!wet) wet = Uint32Array.from(g.body); else for (let k = 0; k < wet.length; k++) wet[k] |= g.body[k]; };
  while (left.length) {
    let next = -1;
    for (let at = 0; at < left.length && at <= ahead; at++) {
      const g = groups[left[at]];
      if (!g) break; // nothing is taken from behind a passage that keeps its place
      if (wet && meet(g.reach, wet)) continue;
      if (left.slice(0, at).some(j => meet(g.reach, groups[j].body))) continue; // it lies on a passage still to come before it
      next = at; break;
    }
    if (next < 0) { wet = null; next = 0; }
    lay(next);
  }
  return order;
}
