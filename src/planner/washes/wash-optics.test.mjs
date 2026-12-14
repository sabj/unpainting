import test from 'node:test';
import assert from 'node:assert/strict';
import { fitTransparentWash } from './wash-optics.mjs';
import { filmOverGround } from '../config/mass-tone.mjs';

test('the peak of a graded wash over existing film retains a stronger backing return than paint scatter', () => {
  const paper = [255, 255, 255], reference = paper, peak = 2, under = [.25];
  const drawing = { coverage: .3, reflectance: [.2, .2, .2] };
  const fit = scattering => {
    const pigments = [{ K: [.5, .5, .5], S: Array(3).fill(scattering) }];
    const [added] = fitTransparentWash([0, 0, 0], under, { paper, reference, pigments, drawing, peak });
    const amount = under[0] + peak * added;
    const body = filmOverGround(.5 * amount, scattering * amount, 0);
    const open = filmOverGround(.5 * amount, scattering * amount, 1);
    const line = filmOverGround(.5 * amount, scattering * amount, .2);
    assert.ok(open - body >= body);
    assert.ok(Math.round(255 * open) > Math.round(255 * line));
    return added;
  };
  assert.ok(fit(.01) > fit(.3));
});

test('an opaque pan cannot hide an available transparent match by appearing first', () => {
  const pan = s => ({ K: [1,1,1], S: [s,s,s] });
  for (const pigments of [[pan(3),pan(0)], [pan(0),pan(3)]]) {
    const mix = fitTransparentWash([60,60,60], [0,0], {pigments, paper:[255,255,255], reference:[255,255,255]});
    const K = mix[0] + mix[1], S = mix.reduce((v,a,i)=>v+a*pigments[i].S[0],0);
    assert.equal(Math.round(255*filmOverGround(K,S,1)), 60);
  }
});

test('a charge over coloured film keeps the best reachable colour instead of chasing value through an absorbed channel',()=>{
 const paper=[255,255,255],under=[.3,0],target=[200,120,110];
 const pigments=[{K:[1,.2,.01],S:[0,0,0]},{K:[.01,.2,1],S:[0,0,0]}];
 const mix=fitTransparentWash(target,under,{pigments,paper,reference:paper});
 const rgbAt=t=>paper.map((p,c)=>255*filmOverGround(under.reduce((v,a,j)=>v+a*pigments[j].K[c],0)+t*mix.reduce((v,a,j)=>v+a*pigments[j].K[c],0),0,1));
 const error=t=>rgbAt(t).reduce((v,x,c)=>v+(x-target[c])**2,0);
 assert.ok(mix.some(v=>v>0),'reachable darkening still adds real pigment');
 assert.ok(error(1)<error(0));
 for(const t of [.5,.9,1.1,2])assert.ok(error(1)<=error(t)+1e-5,'a stronger charge cannot repair the already absorbed colour');
});
