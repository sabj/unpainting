// What the host knows of the GPU sheet's water and pores: which cells its own W and s match, the statistics already asked
// for, and how far water can have reached since the last exact dry. It follows the link's version: a change nobody
// described here (a lift, a blot, an upload) leaves the versions apart, and the next question starts from nothing known.

/** The cells of a rectangle [x, y, w, h] on a sheet `width` cells wide. */
export function rectCells([x0, y0, rw, rh], width) {
  const cells = new Uint32Array(rw * rh);
  for (let y = 0, q = 0; y < rh; y++) for (let x = 0; x < rw; x++) cells[q++] = (y0 + y) * width + x0 + x;
  return cells;
}

const BOX = 16384, BESIDE = 4; // cells: the most a box may hold to come down whole, and its margin

export class PaperCells {
  constructor(w, h) {
    Object.assign(this, { w, h, box: BOX, version: -1, epoch: 1, all: false, wet: null, gates: [] });
    this.at = new Uint32Array(w * h); // the epoch each cell was last current in
  }
  forget(version) { this.epoch++; this.all = false; this.wet = null; this.gates = []; this.version = version; }
  /** Every cell of the host's copy is current. `wet`: [] after an exact dry, null when the reach of the water is unknown. */
  known(version, wet = null) { this.all = true; this.wet = wet; this.gates = []; this.version = version; }
  /** The sheet went from version `from` to `to` by something that leaves water and pores alone. */
  follow(from, to) { if (this.version === from) this.version = to; }
  /** Water was laid inside `rect` (null: nowhere new), then `flows` steps ran, each moving water three cells at most. */
  changed(rect, flows, from, to) {
    if (this.version !== from) return;
    const { w, h } = this;
    let wet = this.wet;
    if (rect && wet) {
      if (!wet.length) wet = rect;
      else { const x = Math.min(wet[0], rect[0]), y = Math.min(wet[1], rect[1]); wet = [x, y, Math.max(wet[0] + wet[2], rect[0] + rect[2]) - x, Math.max(wet[1] + wet[3], rect[1] + rect[3]) - y]; }
    }
    if (flows && wet?.length) { const m = 3 * flows, x = Math.max(0, wet[0] - m), y = Math.max(0, wet[1] - m); wet = [x, y, Math.min(w, wet[0] + wet[2] + m) - x, Math.min(h, wet[1] + wet[3] + m) - y]; }
    const touched = flows ? wet : rect;
    if (!touched) return this.forget(to);
    this.wet = wet; this.version = to;
    if (!touched.length) return;
    const [x0, y0, rw, rh] = touched, x1 = x0 + rw, y1 = y0 + rh;
    if (this.all) { this.at.fill(++this.epoch); this.all = false; }
    for (let y = y0; y < y1; y++) this.at.fill(0, y * w + x0, y * w + x1);
    this.gates = this.gates.filter(({ bounds: b }) => b[2] < x0 || b[0] >= x1 || b[3] < y0 || b[1] >= y1);
  }
  /**
   * The cells of the box `bounds` [x0, y0, x1, y1] and a margin, or null when it is large. A question about one spot is soon
   * followed by another (the stroke's cells, then those beside it), and a round trip costs far more than these few bytes.
   */
  around([x0, y0, x1, y1]) {
    x0 = Math.max(0, x0 - BESIDE); y0 = Math.max(0, y0 - BESIDE);
    const rw = Math.min(this.w - 1, x1 + BESIDE) - x0 + 1, rh = Math.min(this.h - 1, y1 + BESIDE) - y0 + 1;
    return rw * rh <= this.box ? rectCells([x0, y0, rw, rh], this.w) : null;
  }
  /** Whether every one of `cells` is current in the host's copy. */
  has(cells) { return this.all || cells.every(i => this.at[i] === this.epoch); }
  /** The cells of `cells` not yet current, each once; they count as current from here on. */
  take(cells) {
    if (this.all) return new Uint32Array();
    const out = new Uint32Array(cells.length);
    let count = 0;
    for (const i of cells) if (this.at[i] !== this.epoch) { this.at[i] = this.epoch; out[count++] = i; }
    return out.slice(0, count);
  }
  /** Statistics already reduced for exactly these `cells` out of `total`; a full request needs one with the percentiles. */
  answer(cells, total, full) {
    const hit = this.gates.find(g => (g.full || !full) && g.total === total && g.cells.length === cells.length && g.cells.every((i, q) => i === cells[q]));
    if (!hit || full) return hit?.result;
    const { waterMax, saturationMax, moistShare, dry } = hit.result;
    return { waterMax, saturationMax, moistShare, dry };
  }
  remember(gate) { this.gates.push(gate); if (this.gates.length > 8) this.gates.shift(); }
}
