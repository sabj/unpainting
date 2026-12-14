import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';
import {prepareDrawing} from './prepare-drawing.mjs';
const tmp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'source-line-'));
test('preparation uses pinned geometry and metadata, leaves the original unchanged, and keeps explicit drawing choices',()=>{
 const dir=tmp();try{
 const stem=path.join(dir,'original'),doc={medium:'pencil',sheetMm:120,heightMm:90,strokes:[{seq:0,fitDark:.5,dark:.1,path:[[10,10],[100,10]],widths:[.3,.3],outline:[[[10,9.85],[100,9.85],[100,10.15],[10,10.15]]]}]};
 const vectors=JSON.stringify(doc),lines=JSON.stringify({inputKind:'drawing',medium:'pencil',lines:[]});
 fs.writeFileSync(stem+'-vectors.json',vectors);fs.writeFileSync(stem+'-lines.json',lines);
 const spec={sheet:{widthMm:120,cells:1200},drawing:{stem:'original',abs:stem,files:[],decision:{kind:'pencil',contrast:10.7,density:10,share:1,why:[],paperRGB:[252,251,248]}}};
 const prepared=prepareDrawing(spec,{cache:path.join(dir,'cache')});assert.notEqual(prepared.drawing.abs,stem);
 assert.equal(fs.readFileSync(stem+'-vectors.json','utf8'),vectors);
 const laid=JSON.parse(fs.readFileSync(prepared.drawing.abs+'-vectors.json'));assert.match(laid.chosen,/as drawn/);assert.equal(laid.weighed.contrast,10.7);
 assert.equal(prepareDrawing(spec,{cache:path.join(dir,'cache')}).drawing.abs,prepared.drawing.abs);
 fs.writeFileSync(prepared.drawing.abs+'-vectors.json','{}');assert.throws(()=>prepareDrawing(spec,{cache:path.join(dir,'cache')}),/cache changed/);
 const explicit={...spec,drawing:{...spec.drawing,decision:undefined}};assert.equal(prepareDrawing(explicit),explicit);
 const none={...spec,drawing:{...spec.drawing,decision:{kind:'none'}}};assert.equal(prepareDrawing(none),none);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
