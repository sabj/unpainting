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
  // Exact support in row order, including the high bit, tail words, repeated
  // contact, and a crop that intentionally omits most of the actual stroke.
  const edge={...b,path:[{x:94,y:70,p:1},{x:95,y:65,p:.8}]};
  for(const commands of [[a,b],[edge],[a,a],[],[a],[b],[a,b]]) {
    const expected=[];
    trial.measure(commands).forEach((v,q)=>{if(v>1e-12)expected.push(q);});
    assert.deepEqual(trial.contact(commands),expected);
    assert.deepEqual(trial.contact(commands,[7,13,30,23]),
      expected.filter(q=>q%96>=7&&q%96<37&&q>=13*96&&q<36*96));
    assert.equal(trial.contact(commands,[0,0,96,72],true),expected.length>0);
    assert.equal(trial.contact(commands,[0,0,1,1],true),false);
  }
  const {transfers,readbacks}=trial.report();
  if(process.env.GPU_PROF==='1')assert.deepEqual(readbacks.takeAdmission,
    {n:transfers.maps,bytes:transfers.anyBytes+transfers.contactBytes+transfers.filmBytes});
  assert.equal(transfers.planeUpBytes,0);
  assert.equal(transfers.planeDownBytes,0);
  assert.equal(transfers.anyBytes,48);
  assert.ok(transfers.contactBytes>0&&transfers.contactBytes*10<transfers.filmBytes);
 } finally {trial.close();}
 assert.throws(()=>trial.contact([]),/closed/);
});
