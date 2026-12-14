import test from 'node:test';
import assert from 'node:assert/strict';
import {valueTechnique} from './value-shared.mjs';
import {preparesContactBed} from '../washes/wash-session.mjs';

test('a prepared load survives first wash, glaze and wet-bed technique selection',()=>{
  for(const calibratedPlan of [false,true]) for(const move of ['wet on dry','wet on wet','beside damp']) for(const stage of [1,3]) {
    const intent={stage,move,calibratedPlan,load:{water:.43},strokes:[{kind:'sweep'}]};
    assert.equal(valueTechnique(intent).water,.43);
  }
  assert.throws(()=>valueTechnique({load:{water:NaN}}),/finite share/);
});

test('contact-bed passages have one water preparation owner',()=>{
  assert.equal(preparesContactBed({move:'wet on wet'}),true);
  assert.equal(preparesContactBed({move:'wet on dry',passageMaterial:{}}),true);
  assert.equal(preparesContactBed({move:'beside damp'}),false);
  assert.equal(preparesContactBed(null),false);
});
