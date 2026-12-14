import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { markFor } from './marks-choose.mjs';
import { makeMark } from './marks-kinds.mjs';
import { valueTechnique } from '../config/value-shared.mjs';
import { scriptStrokePaths } from '../script/script-stroke-paths.mjs';
import { makePaper } from '../../physics/paper.mjs';
import { createSheet, dry, thickness, coherent, DEFAULTS } from '../../physics/sheet.mjs';
import { createBrush, dip, stroke } from '../../physics/brush.mjs';
import { measurePaperDry } from './wetdry.mjs';
import { attachGpu } from '../../physics/gpu/link.mjs';

const kit = JSON.parse(fs.readFileSync(new URL('../config/brushes.json', import.meta.url))).brushes;
const technique = valueTechnique({ phase: 'shadow', move: 'wet on dry', load: { water: 0.62 } });
const pigment = { K: [0.35, 0.49, 0.66], S: [0.06, 0.025, 0.014], rho: 0.05, omega: 1.4, gamma: 0.15 };
const median = a => [...a].sort((a, b) => a - b)[Math.floor(a.length / 2)];

test('Auto uses the rigger belly at light pressure for lines down to its 0.4 mm point', () => {
  for (const width of [0.1, 0.4, 0.7, 1]) {
    const mark = markFor({ cx: 20, cy: 12, length: 24, width, angle: 0 }, { kit: [7, 1.2, 3, 5] });
    assert.equal(mark.name, 'line');
    assert.equal(mark.params.belly, kit.rigger.width_mm);
    assert.equal(mark.params.width, Math.max(0.4, width));
    assert.equal(mark.strokes[0].radiusMm, 0.6);
    assert.deepEqual(makeMark(mark.name, mark.params), mark.strokes, 'the resolved pressure remakes the actual mark');
    const geometric = makeMark(mark.name, { ...mark.params, pressure: undefined });
    assert.ok(Math.max(...mark.strokes[0].points.map(q => q[2])) < 0.85 * Math.max(...geometric[0].points.map(q => q[2])), 'pressure calibration changes contact');
  }
});

test('dots and narrow brush marks widen to the 0.4 mm rigger point (smallest physical brush tip)', () => {
  const dot = markFor({ cx: 2, cy: 2, length: 0.2, width: 0.1, areaMm2: 0.05, angle: 0 }, { kit: [0.8, 1.4, 2.4, 4] });
  assert.equal(dot.name, 'dot');
  // The retired p^.85 disc proxy imposed a 0.6 mm floor and rejected a
  // real 0.4 mm point. Measure the commanded section tuft's pigment instead.
  const mm=.025,W=160,H=160,sheet=createSheet(makePaper(W,H,{mmPerCell:mm,seed:9,toothScale:.2}),[pigment]);
  for(const command of dot.strokes) {
    const radius=command.radiusMm/mm,b=createBrush({model:'section',radius,variety:0,capacity:100,belly:12,feed:.4,give:.9,free:.4,film:.25,bridge:.78});
    dip(b,{water:.88,conc:[.25]});
    stroke(b,sheet,command.points.map(q=>({x:q[0]/mm,y:q[1]/mm,p:q[2],r:radius})));
  }
  const film=thickness(sheet)[0],peak=Math.max(...film);
  assert.ok(peak>0,'the point deposits real pigment');
  let width=0;
  for(let x=0;x<W;x++){let painted=0;for(let y=0;y<H;y++)if(film[y*W+x]>=.25*peak)painted++;width=Math.max(width,painted*mm);}
  assert.ok(width>=.4-mm,`dot width ${width} mm must reach the 0.4 mm point within one native cell`);
  const narrow = markFor({ cx: 10, cy: 10, length: 5, width: 0.15, areaMm2: 0.75, angle: 0 }, { kit: [0.8, 1.4, 2.4, 4] });
  assert.ok(narrow.params.width >= 0.4, `narrow line width ${narrow.params.width} must stay >= 0.4 mm`);
});

test('the Auto 0.4 mm rigger point leaves a continuous narrow line on the dried GPU sheet', { timeout: 120000 }, t => {
  for (const mm of [0.26, 0.13]) {
    const W = Math.ceil(40 / mm), H = Math.ceil(24 / mm), sheet = createSheet(makePaper(W, H, { seed: 9, mmPerCell: mm, toothScale: 0.2, coldPress: { mmPerCell: mm } }), [pigment]);
    const priorResident = process.env.GPU_RESIDENT; process.env.GPU_RESIDENT = '1';
    const info = attachGpu(sheet, DEFAULTS, { mode: 'auto', log() {} });
    if (info.backend !== 'gpu') {
      if (priorResident === undefined) delete process.env.GPU_RESIDENT; else process.env.GPU_RESIDENT = priorResident;
      t.skip(`no GPU: ${info.reason}`);
      return;
    }
    try {
      const mark = markFor({ cx: 20, cy: 12, length: 24, width: 0.4, angle: 0 }, { kit: [1.2, 3, 5, 7], seed: 3 });
      const paths = scriptStrokePaths(mark.strokes, { scale: 1, cellsPerMm: 1 / mm, splay: 0.03 });
      const b = createBrush({ model: 'section', radius: 0.6 / mm, bristles: 12, capacity: 100, belly: 12, feed: 0.4, give: 0.9, free: 0.4, film: 0.25, splay: 0.03, stiffness: 8, wetMix: technique.wetMix, bridge: technique.bridge, bridgeSoft: technique.bridgeSoft, seed: 31 });
      dip(b, { water: technique.water, conc: [0.25] }); stroke(b, sheet, paths[0], { upright: 'sweep', spacing: 1.4, lift: true });
      dry(sheet, 30000, { ...DEFAULTS, fixedBed: 1, edgeEvap: 0.0012, gran: 0.25, granFill: 0 }, { levelMax: 140, dt: 14, analyticTail: true });
      const paper = measurePaperDry(sheet); coherent(sheet);
      assert.ok(paper.dry, `measure only on dry paper: ${JSON.stringify(paper)}`);
      const mass = thickness(sheet)[0], columns = [];
      for (let x = Math.ceil(13 / mm); x < Math.floor(27 / mm); x++) { const profile = []; for (let y = 0; y < H; y++) profile.push(mass[y * W + x]); columns.push(profile); }
      const peak = median(columns.map(a => Math.max(...a))), tau = 0.25 * peak;
      const widths = columns.map(a => a.filter(v => v >= tau).length * mm), width = median(widths), continuity = widths.filter(v => v > 0).length / widths.length;
      t.diagnostic(JSON.stringify({ mm, width, continuity, peak }));
      assert.ok(peak > 0.001, 'dried pigment must reach the sheet');
      assert.ok(continuity >= 0.95, `continuity ${continuity}`);
      assert.ok(Math.abs(width - 0.4) <= mm / 2 + 0.01, `dried width ${width} mm at ${mm} mm/cell`);
      assert.ok((sheet._gpu.stats.sectionGpuStrokes ?? 0) > 0, 'real GPU brush contact');
      assert.equal(sheet._gpu.stats.cpuStrokes ?? 0, 0, 'no CPU fallback');
    } finally { sheet._gpu?.close(); if (priorResident === undefined) delete process.env.GPU_RESIDENT; else process.env.GPU_RESIDENT = priorResident; }
  }
});
