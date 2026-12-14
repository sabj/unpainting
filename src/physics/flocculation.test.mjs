import test from 'node:test';
import assert from 'node:assert/strict';
import { makePaper } from './paper.mjs';
import { createSheet, deposit, step, DEFAULTS } from './sheet.mjs';
import { physicalOf, physicsFields } from './pigment-physical.mjs';
import { GpuSheet, openGpu } from './gpu/stepfull.mjs';

// A coarse granulator and a fine staining pigment must ride the same aggregate
// at full co-settling, despite different Stokes speed, diffusion and hollow affinity.
const pigments = ['ultramarine', 'rose'].map(name => ({ K: [.4,.3,.2], S: [.02,.02,.02], ...physicsFields(physicalOf(name)) }));
const O = { ...DEFAULTS, coSettle: 1, flow: 0, level: 0, diffuse: 0, filmDiffuse: 0, filmMix: 0,
  evap: 0, edgeEvap: 0, absorb: 0, capRate: 0, paperDry: 0, lift: 0, scour: 0, slide: 0, dt: 1 };
function fixture() {
  const s = createSheet(makePaper(9, 9, {seed: 9, mmPerCell: .26}), pigments);
  for (let i=0; i<s.W.length; i++) deposit(s, i, .2, [.3,.7]);
  return s;
}
function check(s, tolerance) {
  let lo=Infinity, hi=0;
  for (let i=0; i<s.W.length; i++) {
    assert.ok(s.D[0][i]>0, 'the floc actually landed');
    for (const field of ['G','D']) assert.ok(Math.abs(s[field][0][i]/s[field][1][i] - 3/7)<tolerance, `${field} colour at ${i}`);
    lo=Math.min(lo,s.D[0][i]); hi=Math.max(hi,s.D[0][i]);
    for(let k=0;k<2;k++) assert.ok(Math.abs(s.G[k][i]+s.D[k][i]-[.3,.7][k])<tolerance, 'pigment conserved');
  }
  assert.ok(hi>lo, 'paper hollows still capture different amounts of the mixture');
}
test('co-settled pigments share paper capture and diffusion while retaining physical grain', () => {
  const s=fixture(); step(s,O); check(s,2e-6);
  const separate=fixture(); step(separate,{...O,coSettle:0});
  assert.ok(separate.D[0].some((v,i)=>Math.abs(v/separate.D[1][i]-3/7)>.01), 'independent pigments still separate');
});
test('Metal co-settled pigments retain their mixture through paper capture', {
  skip: process.platform !== 'darwin' && process.env.GPU_REQUIRED !== '1' && 'Metal proof runs on macOS; GPU_REQUIRED=1 requires a device elsewhere',
}, async () => {
  const impl=await import('webgpu'); Object.assign(globalThis,impl.globals);
  const {device}=await openGpu(impl.create([]));
  try { const s=fixture(), g=await GpuSheet.create(device,s,O); try { g.step(1); await g.download(s); check(s,3e-6); } finally {g.destroy();} }
  finally {device.destroy();}
});
