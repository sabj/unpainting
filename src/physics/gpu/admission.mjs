// A single blank paper per planning pass. Candidate strokes share water only
// within one measurement. Nothing from this sheet belongs on the mark tape.
import { createSheet, DEFAULTS } from '../sheet.mjs';
import { layTracer } from '../brush.mjs';
import { attachGpu, gpuStats } from './link.mjs';
import { assertDeviceHealthy } from './device-health.mjs';

export function admissionSheet(paper) {
  const sheet = createSheet(paper, [{ K:[1,1,1], S:[0,0,0], gamma:0, rho:.05, omega:1 }]);
  const info = attachGpu(sheet, DEFAULTS, {mode:'on', admission:true});
  const link = sheet._gpu;
  let calls = 0, film, previous;
  const transfers = {maps:0, cells:0, filmBytes:0, contactBytes:0, anyBytes:0};

  // A clean tracer has no history outside the dirty rectangle. Take the
  // measurement and clear the entire rectangle, even for a cropped query.
  function take(commands,crop=null,any=false) {
    if (link.closed) throw Error('closed wash admission sheet');
    link.cleanZeroBase = true;
    for (const command of commands) layTracer(command, sheet);
    assertDeviceHealthy(sheet);
    calls++;
    const rect = link.gpuDirtyRect;
    if (!rect) return null;
    link.call({op:'takeAdmission', rect, crop, any});
    link.gpuDirtyRect = null;
    link.fresh.fresh();
    link.stale = false;
    const cells = rect[2]*rect[3];
    transfers.maps++;
    transfers.cells += cells;
    if (any) transfers.anyBytes += 4;
    else if (crop) transfers.contactBytes += Math.ceil(cells/32)*4;
    else transfers.filmBytes += cells*4;
    return rect;
  }

  // Projected coverage still needs amounts. Borrow this film until the next measurement.
  function measure(commands) {
    film ??= new Float32Array(sheet.n);
    const rect = take(commands);
    if (previous) {
      const [x,y,w,h] = previous;
      for (let row=y; row<y+h; row++) film.fill(0,row*sheet.w+x,row*sheet.w+x+w);
    }
    previous = rect;
    if (rect) {
      const [x,y,w,h] = rect;
      for (let r=0; r<h; r++) film.set(link.rectData.subarray(r*w,(r+1)*w),(y+r)*sheet.w+x);
    }
    return film;
  }

  function contact(commands,crop=link.full(),any=false) {
    const rect = take(commands,crop,any);
    if (!rect) return any ? false : [];
    if (any) return new Uint32Array(link.rectData.buffer,link.rectData.byteOffset,1)[0] !== 0;
    const [x,y,w,h] = rect;
    const words = new Uint32Array(link.rectData.buffer,link.rectData.byteOffset,Math.ceil(w*h/32));
    const cells = [];
    for (let j=0; j<words.length; j++) {
      for (let bits=words[j]; bits; bits &= bits-1) {
        const i = j*32 + 31-Math.clz32(bits & -bits);
        const row = y+Math.floor(i/w), col = x+i%w;
        cells.push(row*sheet.w+col);
      }
    }
    return cells;
  }

  return {measure, contact, close:()=>link.close(), report:()=>({
    backend:info.backend, calls, strokes:link.stats.sectionGpuStrokes ?? 0,
    readbacks: link.options.profile ? gpuStats(sheet).gpuProf.dispatchBatches.readbacks : undefined,
    transfers:{...transfers, planeUpBytes:link.stats.upBytes ?? 0, planeDownBytes:link.stats.downBytes ?? 0}
  })};
}
