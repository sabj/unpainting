import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {preparedStudyShifts,regionStudies} from './region-studies.mjs';

test('a study shift is applied in sheet coordinates before measuring change; an unverified stack stays visual',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'registered-study-'));
  try {
    const sheet={widthMm:100,heightMm:80};
    const shifts=[[0,0],[-2,1]],studies=[];
    for(const [i,dx] of [0,2].entries()){
      const rgb=Buffer.alloc(100*80*3,235);
      for(let y=29;y<44;y++)for(let x=35;x<49;x++){
        const at=3*((y-(i?1:0))*100+x+dx);rgb.fill(42,at,at+3);
      }
      const abs=path.join(dir,'study'+i+'.png');await sharp(rgb,{raw:{width:100,height:80,channels:3}}).png().toFile(abs);
      studies.push({abs,sha256:'identity-'+i});
    }
    const run={subject:{sourceSha256:'one'},sheet,studies,author:{prepared:{from:dir}}};
    fs.mkdirSync(path.join(dir,'plan'));
    fs.writeFileSync(path.join(dir,'prepared.json'),JSON.stringify({subject:run.subject,studySheet:sheet,studyHashes:studies.map(s=>s.sha256)}));
    fs.writeFileSync(path.join(dir,'plan/value-plan.json'),JSON.stringify({summary:{planCellMm:1,layersOfStudy:studies.map((s,i)=>({study:path.basename(s.abs),shift:shifts[i]}))}}));
    assert.deepEqual(preparedStudyShifts(run),shifts);
    const got=await regionStudies(run,[25,20,60,55]),[w,h]=got.bodyPx;
    const bottom=await sharp(got.buffer).extract({left:8+w+8,top:52+23+h+8+23,width:w,height:h}).removeAlpha().raw().toBuffer();
    assert.ok(bottom.every(v=>v===0),'the translated same shape gives zero colour difference');
    run.studies[1].sha256='a different painting';
    const raw=await regionStudies(run,[25,20,60,55]);
    assert.equal(raw.registered,false);
    assert((await sharp(raw.buffer).metadata()).height < (await sharp(got.buffer).metadata()).height,'unverified shifts cannot manufacture a difference map');
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});
