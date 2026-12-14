import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {preparedSourceReserves} from './stages/prepared-source-reserves.mjs';

test('source lights are prepared as a physical reserve for small and enclosed highlights', async t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'source-reserve-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const w=64,h=64,rgb=Buffer.alloc(w*h*3,60);
  for(let y=20;y<30;y++) for(let x=20;x<30;x++) rgb.fill(255,(y*w+x)*3,(y*w+x)*3+3);
  for(let y=40;y<42;y++) for(let x=40;x<42;x++) rgb.fill(255,(y*w+x)*3,(y*w+x)*3+3);
  const image=path.join(dir,'source.png');
  await sharp(rgb,{raw:{width:w,height:h,channels:3}}).png().toFile(image);
  const r=await preparedSourceReserves({image,rgb,w,h,paperRGB:[255,255,255],num:(_key,value)=>value});
  assert.equal(r.mask[25*w+25],1);
  assert.equal(r.mask[40*w+40],1);
  assert.equal(r.mask[5*w+5],0);
  assert.ok(r.enclosedKept>0);
  assert.ok(r.smallKept>0);
});
