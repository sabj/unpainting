import test from 'node:test';
import assert from 'node:assert/strict';
import {makePaper} from '../paper.mjs';
import {measureStrokeDeposits} from '../brush.mjs';
import {admissionSheet} from './admission.mjs';

test('wash admission measures fresh section deposits on hardware', t=>{
 const paper=makePaper(96,72,{seed:8,mmPerCell:.26,coldPress:{mmPerCell:.26}});
 let trial;
 try {trial=admissionSheet(paper);} catch(e){
   if(process.env.GPU_REQUIRED==='1'||!/no adapter|unavailable|no webgpu/i.test(e.message))throw e;
   return t.skip(e.message);
 }
 try {
  const a={settings:{model:'section',radius:6,bristles:12},path:[{x:9,y:15,p:.25},{x:33,y:38,p:1},{x:75,y:36,p:.2}]};
  const b={...a,path:[{x:1,y:71,p:.9},{x:27,y:64,p:.7}]};
  for(const commands of [[a],[b],[a,b],[a,a],[],[a]]){
   const expected=measureStrokeDeposits(commands,paper);
   const actual=trial.measure(commands);
   const delta=expected.reduce((s,v,i)=>s+Math.abs(v-actual[i]),0);
   const sum=expected.reduce((s,v)=>s+v,0);
   // Admission depends on support, not exact floating point thickness.
   assert.deepEqual(actual.map(v=>+(v>1e-12)),expected.map(v=>+(v>1e-12)));
   assert.ok(delta/actual.length < 5e-5);
   assert.ok(actual.every((v,i)=>Math.abs(v-expected[i])<2e-3));
   if (commands.length) assert.ok(sum>0);
  }
  assert.equal(trial.report().strokes,7);
 } finally {trial.close();}
});
