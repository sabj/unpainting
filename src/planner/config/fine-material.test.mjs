import test from 'node:test';
import assert from 'node:assert/strict';
import { drawFineMaterial } from './fine-material.mjs';
import { makeInkRes } from '../drawing/ink-res.mjs';
import { materialProfile } from '../drawing/material-profiles.mjs';
import { makePaper } from '../../physics/paper.mjs';
import { createSheet,DEFAULTS } from '../../physics/sheet.mjs';
test('fine ink preserves measured physical width, dry gate and pigment transfer',()=>{
 const w=30,h=20,pigments=[materialProfile('drawing-ink').pigment],main=createSheet(makePaper(w,h),pigments);
 const fine=makeInkRes({N:2,W2:w,H2:h,paperOpts:{seed:9},pigments,main});
 const audit=[];
 const r=drawFineMaterial(fine,[{points:[{x:3,y:8,s:.6,nw:.8,v:.6,dwell:1},{x:3,y:8,s:.6,nw:.8,v:.6},{x:22,y:8,s:.6,nw:.8,v:2.4}]}],{w,h,medium:'drawing-ink',sourceInk:true,mmPerCell:.25,O:DEFAULTS,audit});
 assert.deepEqual(audit[0].speeds,[1.2,1.2,4.8]);assert.equal(audit[0].dwellTime,1);
 assert.equal(r.drawn,1);assert.equal(fine.stats.calls,1);assert.equal(audit[0].after.water,0);
 assert(audit[0].contactWidthMm.every(v=>Math.abs(v-.2)<1e-6));
 assert(main.D[0].some(v=>v>0));assert.equal(fine.compose(Buffer.alloc(w*h*3,255)).length,w*h*3*4);
});

import { finePen, fineGestures, fineDrop } from './fine-material.mjs';
test('a finer ink sheet scales the pen: sizes by N, volumes by N squared',()=>{
 const p=finePen({nib:.3,reservoir:100},3);
 assert.equal(p.travel,4.5);assert.equal(p.reach,36);assert.equal(p.reservoir,900);assert.equal(p.feed,1.2*9);assert.equal(p.nib,.3);
 const d=finePen(undefined,2);assert.equal(d.reservoir,1000);assert.equal(d.reach,24);
 assert.ok(Math.abs(fineDrop(3)-.9)<1e-12);
});
test('fine gestures keep the cell centre, widths and speeds N times as large',()=>{
 const [g]=fineGestures([{points:[{x:0,y:0,nw:.5,v:1},{x:2,y:1}]}],3);
 assert.deepEqual(g.points[0],{x:1,y:1,nw:1.5,v:3});assert.equal(g.points[1].x,7);assert.equal(g.points[1].y,4);
});

import { dryFootprint } from './fine-material.mjs';
test('the fine sheet dries under the nib only, without pushing a layer',()=>{
 const w=10,h=10,pigments=[materialProfile('drawing-ink').pigment],s=createSheet(makePaper(w,h),pigments);
 for(const i of [11,88]){s.W[i]=1;s.s[i]=1;s.M[i]=1;s.G[0][i]=2;}
 dryFootprint(s,20000,DEFAULTS,{},[0,0,5,5]);
 assert.equal(s.W[11],0);assert.equal(s.M[11],0);assert.equal(s.G[0][11],0);assert.equal(s.D[0][11],2);
 assert.equal(s.W[88],1);assert.equal(s.G[0][88],2);
 assert.equal(s.layers.length,0);
});

import { fineEdge } from './fine-material.mjs';
test('fine edges reuse immutable source fields, with separate entries for each grid',()=>{
 const edge=Float32Array.from([1,2,3,4]);
 const a=fineEdge(edge,2,2,2);
 assert.strictEqual(fineEdge(edge,2,2,2),a);
 assert.deepEqual([...a],[1,1,2,2,1,1,2,2,3,3,4,4,3,3,4,4]);
 assert.notStrictEqual(fineEdge(edge,2,2,3),a);
 assert.notStrictEqual(fineEdge(edge.slice(),2,2,2),a);
});

import { drawOnFineSheet } from './fine-material.mjs';
import { sampledInkAbsorbance } from '../drawing/ink-match.mjs';
test('one-pigment calibration on shared fine paper equals the full palette scrap',()=>{
 const w=24,h=16,N=2,pig=materialProfile('drawing-ink').pigment;
 const pigments=[{...pig,name:'wash'},pig,{...pig,name:'graphite HB'}];
 const opts={seed:11,scale:2},paper=makePaper(w*N,h*N,opts);
 const full=createSheet(makePaper(w*N,h*N,opts),pigments),one=createSheet(paper,[pig]);
 assert.deepEqual(full.paper,paper);
 const gs=[{points:[{x:3,y:8,s:.6,nw:.8,v:1},{x:20,y:8,s:.6,nw:.8,v:2}]}];
 const options={w,h,medium:'drawing-ink',sourceInk:true,mmPerCell:.25,O:DEFAULTS};
 drawOnFineSheet(full,N,gs,{...options,ink:[0,4,0]});
 drawOnFineSheet(one,N,gs,{...options,ink:[4]});
 for(const bank of ['G','D','P'])assert.deepEqual(one[bank][0],full[bank][1]);
 const measure=sampledInkAbsorbance(w*N,h*N,fineGestures(gs,N));
 assert.equal(measure(one),measure(full));
});
