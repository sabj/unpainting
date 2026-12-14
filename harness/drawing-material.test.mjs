import test from 'node:test';import assert from 'node:assert/strict';
import {inkAbsorptionForColour,preparedInkMaterial,activeInkDrawing} from './drawing-material.mjs';
import {MATERIAL_PROFILES} from '../src/physics/drawing-materials.mjs';
import {layerRT} from '../src/physics/km.mjs';

test('prepared pen colour selects its KM absorption direction without changing material strength',()=>{
 const pigment=MATERIAL_PROFILES['sepia-ink'].pigment,paper=[248,246,215],rgb=[130,99,65],fit=inkAbsorptionForColour(rgb,paper,pigment);
 assert.ok(fit);assert.ok(Math.abs(fit.K.reduce((a,b)=>a+b)-pigment.K.reduce((a,b)=>a+b))<1e-10);
 for(let c=0;c<3;c++){const [r,t]=layerRT(fit.K[c],pigment.S[c],fit.film),actual=255*(r+t*t*(paper[c]/255)/(1-r*paper[c]/255));assert.ok(Math.abs(actual-rgb[c])<1e-8);}
 const doc={medium:'ink',weighed:{kind:'ink'},strokes:[{medium:'ink',sourceLine:{L:44.2,a:10.4,b:24}},{medium:'graphite',sourceLine:{L:20,a:0,b:0}}]};
 const measured=preparedInkMaterial(doc,paper,pigment);assert.equal(measured.measured,1);assert.deepEqual(measured.Lab,[44.2,10.4,24]);
 assert.equal(preparedInkMaterial({...doc,medium:'pencil'},paper,pigment),null);
 assert.equal(preparedInkMaterial({...doc,chosen:'lines edit'},paper,pigment),null);
 assert.equal(inkAbsorptionForColour([0,0,0],paper,pigment),null,'an unreachable colour is reported, never clamped into an invented pigment');
});

test('the active drawing stage owns colour and a shared channel preserves authored closing materials',()=>{
 const opening={medium:'ink',weighed:{kind:'ink'},strokes:[{seq:1}]},closing={...opening,strokes:[{seq:2}]};
 assert.deepEqual(activeInkDrawing('last',opening,closing).strokes,closing.strokes);
 assert.deepEqual(activeInkDrawing('both',opening,closing).strokes,[...opening.strokes,...closing.strokes]);
 assert.equal(activeInkDrawing('last',opening,{...closing,chosen:'lines edit'}),null);
 assert.equal(activeInkDrawing('both',opening,{...closing,chosen:'lines edit'}),null);
 assert.deepEqual(activeInkDrawing('both',opening,{...closing,chosen:'lines edit',strokes:[{medium:'graphite'}]}).strokes,opening.strokes);
 assert.equal(activeInkDrawing('none',opening,closing),null);
});
