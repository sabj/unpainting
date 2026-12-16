// Pencil graphite on a GPU sheet (graphite.mjs pencilDraw through link graphite) against the same strokes on a CPU
// sheet: real strokes from the mittens drawing, laid as the painter lays them (strength by darkness, point widths).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { makePaper } from '../paper.mjs';
import { createSheet, coherent, DEFAULTS } from '../sheet.mjs';
import { pencilDraw } from '../graphite.mjs';
import { attachGpu } from './link.mjs';

const W = 250, H = 186, MM = 70 / W;
const PIGS = [{ K: [0.4, 0.4, 0.42], S: [0.3, 0.3, 0.3], rho: 0.1, omega: 1, gamma: 0.3 }, { K: [0.65, 0.18, 0.12], S: [0.02, 0.02, 0.02], rho: 0.06, omega: 0.9, gamma: 0.35 }];
const { strokes } = JSON.parse(fs.readFileSync(new URL('./fixtures/mittens-pencil-strokes.json', import.meta.url)));
const gestures = strokes.map(s => ({ points: s.path.map(([x, y]) => ({ x: x / MM, y: y / MM, s: s.dark, nw: 1 + 2 * s.dark })) }));
const paper = () => makePaper(W, H, { seed: 9, mmPerCell: MM, coldPress: { mmPerCell: MM } });
const lay = sheet => {
  // the two ways the painter calls it: a pressure reference with point widths (material profiles), and the plain line
  pencilDraw(sheet, gestures.slice(0, 80), 0, { amount: 0.35, width: 1.2, vary: 0.15, tooth: 0.4, pressureReference: 1, usePointWidths: true, seed: 5 });
  pencilDraw(sheet, gestures.slice(80), 0, { amount: 0.28, width: 1.4, seed: 11 });
};

test('pencil graphite laid on the GPU matches the CPU sheet, with nothing read back', async t => {
  const cpu = createSheet(paper(), PIGS); lay(cpu);
  const sheet = createSheet(paper(), PIGS), info = attachGpu(sheet, DEFAULTS, { mode: process.env.GPU_REQUIRED === '1' ? 'on' : 'auto', log() {} });
  if (info.backend !== 'gpu') return t.skip(info.reason);
  t.after(() => sheet._gpu.close());
  const before = { ...sheet._gpu.stats };
  lay(sheet);
  assert.equal(sheet._gpu.stats.down ?? 0, before.down ?? 0, 'no reads while drawing');
  assert.equal(sheet._gpu.needFullUp, false, 'no whole-sheet upload');
  assert.ok(sheet._gpu.stats.depositAdds >= 100);
  assert.equal(sheet._gpu.stats.graphiteBatches, 2);
  assert.equal(sheet._gpu.stats.graphiteContactBytes ?? 0, 0);
  t.diagnostic(`graphite command bytes ${sheet._gpu.stats.graphiteBytes}`);
  coherent(sheet);
  // f32 on the GPU against the CPU's f64 value rounded once: at most one rounding of the deposit apart
  let worst = 0, cells = 0, total = 0;
  for (let i = 0; i < sheet.n; i++) { const a = sheet.D[0][i], b = cpu.D[0][i]; if (b) cells++; total += b; worst = Math.max(worst, Math.abs(a - b) / Math.max(1e-6, Math.abs(b))); }
  console.log(`graphite cells ${cells}, total ${total.toFixed(3)}, worst relative error ${worst.toExponential(2)}`);
  assert.ok(cells > 3000, 'the drawing laid graphite');
  assert.ok(worst <= 2.4e-7, `relative error ${worst}`);
  assert.deepEqual(sheet.D[1], cpu.D[1]); assert.deepEqual(sheet.W, cpu.W);
});

import {graphiteFixture} from './graphite-fixture.mjs';
const paths = [
  {points:[{x:-25,y:8},{x:-15,y:22}]},
  {points:[{x:-3,y:5,s:.25,nw:.8},{x:12.5,y:18,s:.8,nw:2},{x:13,y:18},{x:2,y:7,nw:1.5}]},
  {points:[{x:0,y:4,s:0},{x:28,y:12,s:0}]},
  {points:[{x:8,y:12},{x:17,y:8},{x:8,y:12},{x:25,y:24}]},
  {points:[{x:8,y:12},{x:17,y:8},{x:8,y:12},{x:25,y:24}]},
];
const options={amount:.31,pressureReference:1,skipOffSheetPlanning:true,seed:100001,ordinal:31,usePointWidths:true,arcScale:.25};
function observed(sheet) {
  const calls=[];
  const result=pencilDraw(sheet,paths,1,{...options,
    beforeStroke:({ordinal,cells})=>calls.push([ordinal,cells.slice().sort((a,b)=>a-b)]),
    afterStroke:({ordinal,skipped,offSheet})=>calls.push([ordinal,skipped,offSheet])});
  return {calls,...result};
}
const small=()=>createSheet(makePaper(23,19,{seed:5}),PIGS);

test('tiled graphite plans preserve pressure, overlap, contact sets and stroke order',()=>{
  const cpu=small(), tiled=small(), D=new Float32Array(tiled.n);
  tiled._gpu={graphiteContacts:graphiteFixture,graphite(sheet,k,plan){assert.equal(k,1);graphiteFixture(plan,sheet.paper,D);}};
  assert.deepEqual(observed(tiled),observed(cpu));
  for(let i=0;i<D.length;i++)assert.ok(Math.abs(D[i]-cpu.D[1][i])<=2.4e-7*Math.max(1e-6,cpu.D[1][i]));
  const batched=new Float32Array(tiled.n);
  tiled._gpu.graphite=(sheet,k,plan)=>graphiteFixture(plan,sheet.paper,batched);
  const result=pencilDraw(tiled,paths,1,options);
  assert.equal(result.cells,observed(small()).cells);
  assert.deepEqual(D,batched);
});

test('GPU graphite contact metadata and deposition match the observer and batch oracles',t=>{
  const cpu=small(), sheet=small(), info=attachGpu(sheet,DEFAULTS,{mode:process.env.GPU_REQUIRED==='1'?'on':'auto',log(){}});
  if(info.backend!=='gpu')return t.skip(info.reason);
  t.after(()=>sheet._gpu.close());
  assert.deepEqual(observed(sheet),observed(cpu));
  pencilDraw(sheet,paths,0,options); pencilDraw(cpu,paths,0,options);
  coherent(sheet);
  assert.deepEqual(sheet.D[0],sheet.D[1]);
  let total=0,error=0,worst=0;
  for(let i=0;i<sheet.n;i++){
    const a=cpu.D[0][i],b=sheet.D[0][i];
    assert.equal(a>0,b>0,`contact at ${i}`);
    total+=a;error+=Math.abs(a-b);worst=Math.max(worst,Math.abs(a-b));
  }
  t.diagnostic(`graphite worst absolute ${worst}, total absolute / mass ${error/total}`);
  assert.ok(total>0&&worst<2e-7&&error/total<2e-7);
});

// At x=5.9999999 the high word of the tile coordinate is exactly 6. At cell
// (5,4), a unit reach minus the high-word distance then gives zero. The low word
// must survive both the subtraction and the length calculation, even on Metal.
function thinEdge(sheet, x) {
  const point = { x, y: 4 };
  let contact = false;
  pencilDraw(sheet, [{ points: [point, point] }], 0, {
    width: 1, amount: .5, tooth: 0, vary: 0,
    beforeStroke: ({ cells }) => { contact = cells.includes(4 * sheet.w + 5); },
  });
  return contact;
}

test('low-word graphite contact: high-only geometry loses the faint edge', () => {
  const ref = small(), tiled = small(), plane = new Float32Array(ref.n), i = 4 * ref.w + 5;
  tiled._gpu = { graphiteContacts: graphiteFixture, graphite(sheet, k, plan) { graphiteFixture(plan, sheet.paper, plane); } };
  assert.equal(thinEdge(ref, 5.9999999), true);
  assert.equal(thinEdge(small(), Math.fround(5.9999999)), false);
  assert.equal(thinEdge(tiled, 5.9999999), true);
  assert.equal(plane[i], ref.D[0][i]);
  assert.ok(plane[i] > 4.99e-8 && plane[i] < 5.01e-8);
});

test('GPU graphite retains the low-word contact and its faint edge', t => {
  const ref = small(), sheet = small(), i = 4 * sheet.w + 5;
  const info = attachGpu(sheet, DEFAULTS, { mode: process.env.GPU_REQUIRED === '1' ? 'on' : 'auto', log() {} });
  if (info.backend !== 'gpu') return t.skip(info.reason);
  t.after(() => sheet._gpu.close());
  for (const x of [5.9999999, 5.9999]) {
    assert.equal(thinEdge(ref, x), true);
    assert.equal(thinEdge(sheet, x), true);
    coherent(sheet);
    const a = ref.D[0][i], b = sheet.D[0][i];
    assert.ok(Math.abs(a - b) <= 2.4e-7 * Math.max(1e-6, a), `x=${x}, CPU ${a}, GPU ${b}`);
  }
});
