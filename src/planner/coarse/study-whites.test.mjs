import test from 'node:test';
import assert from 'node:assert/strict';
import { tintedWhites, readFrom } from './study-whites.mjs';

const shapes = [{ cells: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] }, { cells: [10, 11, 12, 13, 14, 15, 16, 17, 18, 19] }, { cells: [20, 21] }];
const white = () => [97, 0, 1], paleBlue = () => [88, -2, -9];
// a study that tints the first `n` cells of each ten
const partly = n => q => (q % 10 < n ? paleBlue() : white());
const ask = (richer, share = 0.7) => tintedWhites({ shapes, lights: [0, 1], richer, share, paperL: 91, paperC: 7 });

test('a white of the block-in that every richer study tints is washed; one a richer study keeps white stays paper', () => {
  assert.deepEqual(ask([paleBlue, paleBlue]), [0, 1]);
  assert.deepEqual(ask([paleBlue, white]), [], 'the fine study keeps it white');
  assert.deepEqual(ask([q => (q < 10 ? paleBlue() : white())]), [0]);
  assert.deepEqual(ask([]), [], 'a block-in alone: its whites are the lights');
});

test('the share of a white the richer studies must tint is a setting; above 1 none is washed', () => {
  assert.deepEqual(ask([partly(7)]), [0, 1]);
  assert.deepEqual(ask([partly(6)]), []);
  assert.deepEqual(ask([partly(6)], 0.5), [0, 1]);
  assert.deepEqual(ask([paleBlue], 2), []);
});

test('a tint is a darker cell or a more chromatic one', () => {
  assert.deepEqual(ask([() => [89, 0, 0]]), [0, 1]);
  assert.deepEqual(ask([() => [95, 0, 9]]), [0, 1]);
  assert.deepEqual(ask([() => [95, 0, 5]]), []);
});

test('the washed whites are read from the other study; every other cell is the block-in\'s', () => {
  const grid = new Uint8ClampedArray(22 * 3).fill(255), from = new Uint8ClampedArray(22 * 3).fill(200);
  const out = readFrom(grid, from, shapes, [1]);
  assert.ok(shapes[1].cells.every(q => out[q * 3] === 200 && out[q * 3 + 2] === 200));
  assert.ok([...shapes[0].cells, ...shapes[2].cells].every(q => out[q * 3] === 255));
  assert.equal(grid[30], 255, 'the block-in grid itself is not changed');
});

// The same registered colours must be judged against the actual substrate in
// both the broad stack and native island paths, independent of value coordinates.
import { stackWhites, enclosedStudyFeatures } from './study-whites.mjs';
const image = (w, h, at) => Uint8ClampedArray.from(Array.from({length:w*h},(_,q)=>at(q%w,Math.floor(q/w))).flat());
const whiteRef = [255,255,255], creamPaper = [248,245,216];
const physicalFixture = () => {
  const w=16,h=12, ground=[90,85,80], light=[240,233,200];
  const opening=image(w,h,(x,y)=>x<8 ? light : ground);
  const fine=image(w,h,(x,y)=>x<8 || (x===11&&y===5) ? light : ground);
  return {w,h,opening,fine,light};
};
test('the stack and enclosed reader share physical paper judgement; a cream light on white stays tinted',()=>{
  const {w,h,opening,fine,light}=physicalFixture(),q=5*w+11;
  const study=[{rgb:opening},{rgb:opening},{rgb:fine}];
  for(const [paperRGB,bare] of [[creamPaper,true],[whiteRef,false]]) {
    const broad=stackWhites({opening,richer:[opening,fine],pw:w,ph:h,valueRef:whiteRef,paperRGB,share:.7,smallLightCells:1});
    const native=enclosedStudyFeatures(study,0,w,h,w,h,whiteRef,paperRGB);
    assert.equal(Boolean(broad.paperMask[0]),bare,'broad plane');
    assert.equal(Boolean(broad.paperMask[q]),bare,'one-cell light');
    assert.equal(Boolean(native.paper[q]),bare,'native one-cell light');
    if(!bare) assert.ok(native.tints.some(t=>t.coarse.includes(q)&&t.colour.every((v,c)=>v===light[c])),'retains the measured tint');
  }
});
test('broad fine lights need all-study region agreement, while an omitted small light survives',()=>{
  const w=20,h=10,dark=[100,95,90],near=[244,242,239];
  const opening=image(w,h,()=>dark),fine=image(w,h,(x,y)=>x<8 || (x===15&&y===5)?near:dark);
  const out=stackWhites({opening,richer:[opening,fine],pw:w,ph:h,valueRef:whiteRef,paperRGB:[252,251,248],share:.7,smallLightCells:1});
  assert.equal(out.paperMask[0],0,'a broad late pale plane cannot perforate the opening');
  assert.equal(out.paperMask[5*w+15],1,'a native small light does not need an opening counterpart');
  assert.deepEqual(out.grid,opening,'no flattening or colour replacement');
});
test('a gradient tail is not a new paper plane; registered enclosed light survives an intermediate omission',()=>{
  const w=20,h=12,opening=image(w,h,(x)=>[150+5*x,155+4*x,160+4*x]);
  const labels=new Uint32Array(w*h).fill(1);
  const out=stackWhites({opening,richer:[],pw:w,ph:h,valueRef:whiteRef,paperRGB:[252,251,248],openingLabels:labels,share:.7,smallLightCells:1});
  assert.equal(out.paperMask.reduce((a,b)=>a+b,0),0);
  assert.deepEqual(out.grid,opening);
  const ground=image(w,h,()=>[90,85,80]),fine=ground.slice(),q=5*w+10;
  fine.set([210,213,218],3*q);
  const native=enclosedStudyFeatures([{rgb:ground},{rgb:ground},{rgb:fine}],0,w,h,w,h,whiteRef,[252,251,248]);
  assert.ok(native.tints.some(t=>t.coarse.includes(q)),'grey light is an observed feature, not a dark wash');
  assert.equal(native.paper[q],0);
});
test('an enclosed paper window survives above the smallest brush area without reserving samples of the edge-connected plane',()=>{
  const w=20,h=12,ground=image(w,h,()=>[95,90,85]);
  const fine=image(w,h,(x,y)=>x<3 || (x>=10&&x<14&&y>=4&&y<8)?[244,242,239]:[95,90,85]);
  const out=stackWhites({opening:ground,richer:[ground,fine],pw:w,ph:h,valueRef:whiteRef,paperRGB:[252,251,248],share:.7,smallLightCells:1});
  assert.equal(out.paperMask[0],0);
  for(let y=4;y<8;y++)for(let x=10;x<14;x++)assert.equal(out.paperMask[y*w+x],1);
});
