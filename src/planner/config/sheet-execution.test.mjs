import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import sharp from 'sharp';
import { decodeDelivery } from '../../../scripts/read-delivery-fixture.mjs';
import { gpuSlot } from '../../../scripts/gpu-test-slot.mjs';

test('the sheet handoff records executed paths and measured wash delivery, honoring --draw 0',{ timeout: 960_000 },async t => {
  if (!await gpuSlot(t)) return;
  const root=path.resolve(import.meta.dirname,'../../..'),dir=await fs.mkdtemp(path.join(os.tmpdir(),'sheet-execution-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const w=48,h=48,image=path.join(dir,'reference.png'),study=path.join(dir,'study.png'),drawing=path.join(dir,'drawing');
  await sharp({create:{width:w,height:h,channels:3,background:'#96754f'}}).png().toFile(image);
  const rgb=Buffer.alloc(w*h*3,255);
  for(let y=5;y<43;y++)for(let x=5;x<43;x++)rgb.set([184,153,115],(y*w+x)*3);
  await sharp(rgb,{raw:{width:w,height:h,channels:3}}).png().toFile(study);
  await fs.writeFile(drawing+'-lines.json',JSON.stringify({inputKind:'drawing',medium:'ink',image:{w,h},lines:[{points:[[7,34],[40,34]],weight:1}]}));
  const stroke={seq:0,dark:.5,path:[[7,34],[40,34]],width:.7,outline:[[[7,33.5],[40,33.5],[40,34.5],[7,34.5]]]};
  await fs.writeFile(drawing+'-vectors.json',JSON.stringify({medium:'ink',sheetMm:48,heightMm:48,strokes:[stroke]}));
  for(const draw of [1,0]) {
    const out=path.join(dir,String(draw));
    const args=['src/painter/paint-plate.mjs','--recipe','none','--image',image,'--washplan',study,'--drawingfile',drawing,
      '--outlinemedium','ink','--draw',String(draw),'--inkres','2','--width','48','--sheetmm','48','--mode','fast','--gpu','on',
      '--segments','off','--thingmasks','none','--allowdirty','1','--video','0','--frames','1','--seed','12','--runcache','0',
      '--marks','0','--paints','ultramarine,umber,ochre','--palettewide','1','--paintsextend','0','--out',out];
    const result=await new Promise((resolve,reject)=>{
      const proc=spawn(process.execPath,args,{cwd:root,env:{...process.env,KM_PARALLEL_CELLS:'0',UNPAINT_DELIVERY_LOGS:'1'}});let log='';
      proc.stdout.on('data',b=>log+=b);proc.stderr.on('data',b=>log+=b);proc.on('error',reject);proc.on('close',status=>resolve({status,log}));
    });
    assert.equal(result.status,0,result.log.slice(-7000));
    const execution=JSON.parse(await fs.readFile(path.join(out,'drawing-execution.json'),'utf8'));
    assert.equal(execution.paths.length,draw);
    if(draw){assert.deepEqual(execution.paths[0].path,stroke.path);assert.ok(execution.paths[0].depositedCells>0);assert.equal(execution.paths[0].deposited.width,96);assert.equal(execution.paths[0].depositedCells,execution.paths[0].deposited.indices.length);}
    const records=decodeDelivery(await fs.readFile(path.join(out,'passage-delivery.jsonl.zst'))).toString('utf8').trim().split('\n').map(JSON.parse);
    assert.ok(records.some(r=>r.cells.length>0&&r.deposits.some(a=>a.some(v=>v>0))),'wash delivery must be measured from positive native pigment');
  }
});
