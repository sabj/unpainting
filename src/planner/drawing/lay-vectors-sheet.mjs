// Apply exact vector drawing strokes to a sheet's unfixed deposit plane. On a GPU sheet the strokes are laid on a staging
// plane here (geometry only) and its cells go up, the larger of the two kept, with nothing read back.
import { coherent, layersChanged } from '../../physics/sheet.mjs';
import { invalidatePaperCertificate } from '../../physics/paper-certificate.mjs';
import { layVectors } from './ink-vectors.mjs';

/**
 * layVectors onto a plane of `n` cells through `put(cells, values)`, which keeps the larger of what is there and the
 * value: a fresh staging plane per call, its cells sent after each stroke when a stroke is observed, else once at the end.
 */
export function layVectorsStaged(put, n, doc, w, h, mm, inkOf, opts = {}) {
  const buf = new Float32Array(n);
  const commit = cells => {
    if (!cells.length) return;
    const c = Uint32Array.from(cells), v = new Float32Array(c.length);
    for (let j = 0; j < c.length; j++) v[j] = buf[c[j]];
    put(c, v);
  };
  const each = opts.afterStroke ? (s, m, indices) => { commit(indices); opts.each?.(s, m, indices); opts.afterStroke(s, m, indices); } : opts.each;
  const result = layVectors(doc, buf, w, h, mm, inkOf, { ...opts, each });
  if (!opts.afterStroke) {
    const cells = [];
    for (let i = 0; i < buf.length; i++) if (buf[i] > 0) cells.push(i);
    commit(cells);
  }
  return result;
}

export function layVectorsOnSheet(sheet, channel, doc, w, h, mm, inkOf, opts = {}) {
  const link = sheet._gpu;
  if (link?.addDeposit) return layVectorsStaged((cells, values) => { link.addDeposit(sheet, channel, cells, values, true); invalidatePaperCertificate(sheet); }, w * h, doc, w, h, mm, inkOf, opts);
  coherent(sheet);
  const each = opts.afterStroke ? (s,n,indices) => { layersChanged(sheet); opts.each?.(s,n,indices); opts.afterStroke(s,n,indices); } : opts.each;
  const result = layVectors(doc, sheet.D[channel], w, h, mm, inkOf, { ...opts, each });
  layersChanged(sheet);
  return result;
}
