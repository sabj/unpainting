// Apply exact vector drawing strokes to a sheet's unfixed deposit plane without
// pulling or re-uploading unrelated sheet planes when the sheet lives on the GPU.
import { coherent, layersChanged } from '../../physics/sheet.mjs';
import { invalidatePaperCertificate } from '../../physics/paper-certificate.mjs';
import { layVectors } from './ink-vectors.mjs';

export function layVectorsOnSheet(sheet, channel, doc, w, h, mm, inkOf, opts = {}) {
  const link = sheet._gpu;
  if (link?.editPigmentCells && !link.paused) {
    const buf = new Float32Array(w * h);
    const commit = cells => {
      if (!cells.length) return;
      const D = sheet.D[channel];
      link.editPigmentCells(sheet, channel, Uint32Array.from(cells), () => {
        for (let j = 0; j < cells.length; j++) {
          const i = cells[j];
          if (buf[i] > D[i]) D[i] = buf[i];
        }
      });
      invalidatePaperCertificate(sheet);
    };
    // The observer must see the deposited GPU cells, not the CPU staging plane.
    const each = opts.afterStroke ? (s, n, indices) => { commit(indices); opts.each?.(s,n,indices); opts.afterStroke(s,n,indices); } : opts.each;
    const result = layVectors(doc, buf, w, h, mm, inkOf, { ...opts, each });
    if (!opts.afterStroke) {
      const cells = [];
      for (let i = 0; i < buf.length; i++) if (buf[i] > 0) cells.push(i);
      commit(cells);
    }
    return result;
  }
  coherent(sheet);
  const each = opts.afterStroke ? (s,n,indices) => { layersChanged(sheet); link?.cpuWroteAll?.(); opts.each?.(s,n,indices); opts.afterStroke(s,n,indices); } : opts.each;
  const result = layVectors(doc, sheet.D[channel], w, h, mm, inkOf, { ...opts, each });
  layersChanged(sheet);
  link?.cpuWroteAll?.();
  return result;
}
