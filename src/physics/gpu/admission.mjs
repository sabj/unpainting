// A single blank paper per planning pass. Candidate strokes share water only
// within one measurement. Nothing from this sheet belongs on the mark tape.
import { createSheet, DEFAULTS } from '../sheet.mjs';
import { layTracer } from '../brush.mjs';
import { attachGpu } from './link.mjs';
import { assertDeviceHealthy } from './device-health.mjs';

export function admissionSheet(paper) {
  const sheet = createSheet(paper, [{ K:[1,1,1], S:[0,0,0], gamma:0, rho:.05, omega:1 }]);
  const info = attachGpu(sheet, DEFAULTS, {mode:'on'});
  const link = sheet._gpu;
  const film = new Float32Array(sheet.n);
  let calls = 0, previous;
  // The film is borrowed until the next measurement. Only the previous footprint needs clearing.
  function measure(commands) {
    if (link.closed) throw Error('closed wash admission sheet');
    link.cleanZeroBase = true;
    link.gpuDirtyRect = null;
    for (const command of commands) layTracer(command, sheet);
    assertDeviceHealthy(sheet);
    calls++;
    const rect = link.gpuDirtyRect;
    if (previous) {
      const [x,y,w,h] = previous;
      for (let row=y; row<y+h; row++) film.fill(0,row*sheet.w+x,row*sheet.w+x+w);
    }
    previous = rect;
    if (!rect) return film;
    link.ensureFresh(sheet, rect);
    const [x,y,w,h] = rect;
    const planes = [sheet.W, sheet.s, sheet.M, sheet.ever, sheet.G[0], sheet.P[0], sheet.D[0]];
    for (let row=y; row<y+h; row++) {
      const a=row*sheet.w+x, b=a+w;
      for (let q=a; q<b; q++) film[q]=sheet.G[0][q]+sheet.P[0][q]+sheet.D[0][q];
      for (const plane of planes) plane.fill(0,a,b);
    }
    link.up(sheet,rect);
    return film;
  }
  return { measure, close:()=>link.close(), report:()=>({backend:info.backend, calls, strokes:link.stats.sectionGpuStrokes ?? 0}) };
}
