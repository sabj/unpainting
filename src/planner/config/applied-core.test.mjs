import test from 'node:test';
import assert from 'node:assert/strict';
import {makePaper} from '../../physics/paper.mjs';
import {createSheet,thickness,dry,DEFAULTS} from '../../physics/sheet.mjs';
import {createBrush,dip,stroke} from '../../physics/brush.mjs';
import * as swatch from './scrap-swatch.mjs';

test('applied-load calibration measures concentration-dependent dry redistribution before accepting the planned core',()=>{
  const lay=factor=>{
    const want=.3,w=80,h=40;
    const sheet=createSheet(makePaper(w,h,{mmPerCell:.26,seed:9}),[{K:[.35,.49,.66],S:[.02,.02,.02],rho:.05,omega:1.4,gamma:0}]);
    const b=createBrush({model:'section',radius:3,capacity:100,belly:12,give:.9,feed:.4,bridge:.78,bridgeSoft:2.2,seed:31});
    dip(b,{water:.62,conc:[want*4*factor]});stroke(b,sheet,[{x:10,y:20,p:.35},{x:70,y:20,p:.35}]);
    dry(sheet,20000,DEFAULTS,{levelMax:140,dt:14});
    const film=thickness(sheet)[0],cells=[];
    for(let y=17;y<=23;y++)for(let x=25;x<55;x++)cells.push(film[y*w+x]);
    cells.sort((a,b)=>b-a);
    return {core:cells.slice(0,105).reduce((s,v)=>s+v,0)/105/want,mass:cells.reduce((s,v)=>s+v,0)/cells.length/want};
  };
  // Run the same independent physical check on the archived scalar API too;
  // a missing new export must not be mistaken for delivery regression proof.
  const trial=lay(1);
  const scalar=swatch.chargeFactor(trial.mass,{dryMark:true,core:trial.core});
  const result=swatch.calibrateDryMark?swatch.calibrateDryMark(lay,trial):{cal:scalar,trials:[lay(scalar)]};
  const actual=lay(result.cal);
  assert.ok(result.trials[0].core>1.01,'the original scalar inversion reproduces the independent overshoot');
  assert.ok(actual.core>.9&&actual.core<=1,`actual core ${actual.core}`);
  assert.ok(result.trials.length>1,'acceptance requires a fresh applied-load measurement');
});
