// The pens' fine sheet (ink-res.mjs) when the painting's sheet lives on the GPU: the fine sheet lives there too, beside it
// (physics/gpu/fine-sheet-gpu.mjs). The pen kernel draws on it, the painting's water is copied up and new ink carried down
// by kernels; this side plans the touches, dips the pen and keeps the mark tape. What comes back: the pen's ink after a
// stroke (16 bytes), and the fine ink rendered when a frame or the painting is written.
import { drawGestures } from '../../physics/draw.mjs';
import { penRect, penStrokeRun } from '../../physics/pen.mjs';
import { TAPE } from '../../physics/brush.mjs';
import { invalidatePaperCertificate } from '../../physics/paper-certificate.mjs';
import { FINE_FIELDS } from '../../physics/gpu/fine-sheet-gpu.mjs';
import { layVectorsStaged } from './lay-vectors-sheet.mjs';

/** drawGestures' gestures and pen on the fine sheet: points in the painting's cells, want on the painting's grid. */
export function fineDraw(N, gestures, want, w, h, { pen = {}, peak = null }, pad) {
  const at = (x, y) => want[Math.max(0, Math.min(h - 1, Math.round(y))) * w + Math.max(0, Math.min(w - 1, Math.round(x)))];
  if (peak == null) {
    const v = []; for (const g of gestures) for (const p of g.points) v.push(at(p.x, p.y));
    v.sort((a, b) => a - b); peak = v.length ? Math.max(1e-4, v[Math.floor(v.length * 0.95)]) : 1;
  }
  // every size N times, every volume N squared; the speed N times, so a stroke takes the time it took
  const P = { ...pen, nib: (pen.nib ?? 0.8) * N, flex: (pen.flex ?? 1.5) * N, travel: (pen.travel ?? 1.5) * N, reach: (pen.reach ?? 12) * N,
    reservoir: (pen.reservoir ?? 250) * N * N, feed: (pen.feed ?? 1.2) * N * N, drop: (pen.drop ?? 2) * N * N,
    // At N = 1 a cell floors a line's width; the fine sheet's floor is N times smaller, so lines come out thinner.
    // --inkrespad: widen the contact by this x (N - 1) fine cells; 0.25 matches the ink darkness at N = 1.
    pad: pad ?? 0.25 * (N - 1) };
  const up = gestures.map(g => ({ ...g, points: g.points.map(p => {
    const s = p.s != null ? Math.min(1, p.s) : Math.min(1, at(p.x, p.y) / peak);
    // drawGestures adds half a cell to put a point in its cell's middle; the fine sheet's middle is N times further
    const q = { x: (p.x + 0.5) * N - 0.5, y: (p.y + 0.5) * N - 0.5, s, v: (p.v ?? 1.9 - 1.1 * s) * N };
    if (p.nw != null) q.nw = p.nw * N;
    if (p.dwell) q.dwell = p.dwell;
    return q;
  }) }));
  return { P, up };
}

export function makeInkResGpu({ N, W2, H2, paper, pigments, main, inkAt, chans, finePigments, channel, remapInk, gain, pad, isGraphitePigment }) {
  const link = main._gpu, WH = W2 * N, HH = H2 * N, nH = WH * HH, nL = W2 * H2, K = chans.length;
  link.fineInit(N, chans, finePigments, paper);
  // the fine ink's version: a frame's fine ink is composed from the GPU's renders of it when it moves (frame-post-gpu.mjs)
  let materialVersion = 0, penIds = new WeakMap(), nextPen = 0;
  const changed = () => { materialVersion++; };
  // the fine cells touched since the last carry, as a box
  let box = null;
  const touched = (x0, y0, x1, y1) => { box = box ? [Math.min(box[0], x0), Math.min(box[1], y0), Math.max(box[2], x1), Math.max(box[3], y1)] : [x0, y0, x1, y1]; };
  const stats = { calls: 0, ms: 0 };
  // the sheet the pens draw on, as drawGestures and pen.mjs see it
  // Its water, as the gates before a pen or pencil read it (draw.mjs dryPenGate): a copy of the painting's (wet()), each
  // pore at the same share of its capacity, except where a nib dried it since (dryRect) or the sheet was settled.
  let dryAll = true; const dried = [];
  const coarse = i => { const y = (i / WH) | 0; return ((y / N) | 0) * W2 + (((i - y * WH) / N) | 0); };
  const dry = i => { if (dryAll) return true; const y = (i / WH) | 0, x = i - y * WH; return dried.some(([x0, y0, rw, rh]) => x >= x0 && x < x0 + rw && y >= y0 && y < y0 + rh); };
  const cellView = f => new Proxy([], { get: (a, key) => typeof key === 'string' && /^\d+$/.test(key) ? (dry(+key) ? 0 : f(+key, coarse(+key))) : a[key] });
  const fine = { w: WH, h: HH, n: nH, K, pigments: finePigments, paper, layers: [],
    W: cellView((i, c) => main.W[c]),
    s: cellView((i, c) => { const cm = main.paper.capacity[c], ms = main.s[c]; return cm > 0 && ms !== 0 ? ms * paper.capacity[i] / cm : 0; }),
    _gpu: {
      penStroke(pen, sheet, path, options) {
        const [x, y, rw, rh] = penRect(pen, fine, path); touched(x, y, x + rw - 1, y + rh - 1);
        if (!penIds.has(pen)) penIds.set(pen, nextPen++);
        return penStrokeRun(pen, sheet, path, options, (touches, refillBelow) => link.finePen(penIds.get(pen), pen, touches, refillBelow));
      },
      // a pencil line (graphite.mjs pencilDraw), added
      addDeposit(sheet, k, cells, values) { for (const i of cells) { const y = (i / WH) | 0, x = i - y * WH; touched(x, y, x, y); } link.fineDeposit(k, cells, values, true); },
      // the painting's water under the fine cells, brought down (the fine sheet's is a copy of it)
      readPaper(sheet, cells) { if (!dryAll) main._gpu.readPaper(main, [...new Set(Array.from(cells, coarse))].sort((a, b) => a - b)); },
      dryRect(rect) { link.fineDryRect(rect); dried.push(rect); },
    } };
  if (main._tape) { fine._tape = main._tape; fine._tapeRes = N; fine._tapePigmentMap = { count: pigments.length, indices: chans }; }

  function draw(gestures, want, w, h, { ink, peak = null, pen = {}, low = 0.25 } = {}) {
    ink = remapInk(ink);
    const t0 = Date.now(), { P, up } = fineDraw(N, gestures, want, w, h, { pen, peak }, pad);
    wet();
    const r = drawGestures(fine, up, [0], 1, 1, { ink: Array.isArray(ink) ? ink.map(v => v * gain) : ink, peak: 1, pen: P, low });
    changed(); carry();
    stats.calls++; stats.ms += Date.now() - t0;
    return r;
  }
  // the painting's water copied up before a pen call, so a line in a damp wash wicks further and paler
  function wet() { if (TAPE && fine._tape) TAPE.push({ k: 'W', r: N }); link.fineWet(main); dryAll = false; dried.length = 0; }
  // the new fine ink, averaged over each coarse cell, into the painting's sheet: settled where it is dry, suspended where
  // a wash stands wet
  function carry() {
    if (!box) return;
    const x0 = Math.floor(box[0] / N), y0 = Math.floor(box[1] / N), x1 = Math.floor(box[2] / N), y1 = Math.floor(box[3] / N);
    box = null;
    link.fineCarry(main, [x0, y0, x1 - x0 + 1, y1 - y0 + 1]);
    changed();
    invalidatePaperCertificate(main);
  }
  function settle() { link.fineSettle(); dryAll = true; changed(); }
  function nativeInk() {
    if (isGraphitePigment(pigments[inkAt])) return { width: WH, height: HH, pixels: Buffer.alloc(nH * 3, 255) };
    return { width: WH, height: HH, pixels: Buffer.from(link.fineRender('ink', nH)) };
  }
  /** Around an eraser on the painting's sheet: the pencil (channel c) lifted here as it was there, worked out on the GPU. */
  function follow(c, rub) {
    const k = channel(c);
    if (!isGraphitePigment(finePigments[k])) throw new Error(`fine sheet: an eraser follows the pencil's graphite, not channel ${c}`);
    link.fineFollowBefore(main, c);
    const done = r => { link.fineFollow(main, k, c); changed(); return r; }, r = rub();
    return r && typeof r.then === 'function' ? r.then(done) : done(r);
  }
  /** The pencil the eraser lifted on the painting's sheet (channel c, per cell before and after the rub), lifted here too. */
  function erased(c, before, after) {
    const k = channel(c);
    if (!isGraphitePigment(finePigments[k])) throw new Error(`fine sheet: erased() follows the pencil's graphite, not channel ${c}`);
    if (before.length !== nL || after.length !== nL) throw new Error('fine sheet: erased() takes the painting\'s graphite per cell before and after');
    const f = new Float32Array(nL).fill(1); let cells = 0;
    for (let i = 0; i < nL; i++) { const b = before[i]; if (!(b > 0)) continue; const v = Math.max(0, Math.min(1, after[i] / b)); if (v >= 1 - 1e-7) continue; f[i] = v; cells++; }
    if (cells) { link.fineErase(k, f); changed(); }
    return cells;
  }
  /** Vector strokes laid on channel k (ink-vectors.mjs layVectors, the larger value kept); `observe`: each stroke is on the
   *  sheet when opts.each sees it. */
  function lay(k, doc, mm, inkOf, { observe = false, ...opts } = {}) {
    const put = (cells, values) => { let x0 = WH, y0 = HH, x1 = -1, y1 = -1; for (const i of cells) { const y = (i / WH) | 0, x = i - y * WH; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } touched(x0, y0, x1, y1); link.fineDeposit(k, cells, values); };
    return layVectorsStaged(put, nH, doc, WH, HH, mm, inkOf, observe ? { ...opts, each: null, afterStroke: opts.each ?? (() => {}) } : opts);
  }
  const length = name => ({ 1: nH, K: K * nH, KL: K * nL })[FINE_FIELDS[name][1]];
  function exportState() {
    const fields = Object.fromEntries(Object.entries(FINE_FIELDS).map(([name, [type]]) => [name, link.fineRead(name, length(name), type === 'u' ? Uint32Array : Float32Array)]));
    return { N, WH, HH, inkAt, gpu: true, fields, stats };
  }
  function importState(st) {
    for (const [k, v] of Object.entries({ N, WH, HH, inkAt, gpu: true })) if (st[k] !== v) throw Error(`inkres state mismatch: ${k}`);
    for (const [name, data] of Object.entries(st.fields)) link.fineWrite(name, data);
    Object.assign(stats, st.stats); box = [0, 0, WH - 1, HH - 1]; changed();
  }
  return { N, width: WH, height: HH, draw, settle, version: () => materialVersion, nativeInk, carry, wet, stats, fine, remapInk, changed, exportState, importState, channel, channels: chans, erased, follow, layVectors: lay };
}
