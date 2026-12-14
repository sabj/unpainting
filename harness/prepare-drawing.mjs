// Resolve the source-line decision into chosen vectors BEFORE starting the painter. The cache is disposable;
// originals stay hash-pinned, and the cache key includes the complete algorithm, decision and drawing bytes.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {execFileSync} from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { weigh } from '../prepare/vision/weigh-drawing.mjs';
import {segPythonFor} from './run.mjs';
import {measuredDrawingWeight} from '../src/planner/drawing/drawing-weight.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));
const digest=x=>crypto.createHash('sha256').update(x).digest('hex');
const algorithm=digest(['../prepare/vision/weigh-drawing.mjs','../prepare/vision/measure-drawing-weight.py','../prepare/vision/tag-medium.py','./drawing-strength.mjs','./line-decision.mjs','../src/planner/drawing/ink-vectors.mjs','../src/planner/drawing/drawing-weight.mjs','./prepare-drawing.mjs'].map(f=>fs.readFileSync(new URL(f,import.meta.url),'utf8')).join('\n'));
export function prepareDrawing(spec,{cache=path.join(root,'work','drawing-prepared')}={}) {
  const decision=spec.drawing.decision;
  if(!decision||decision.kind==='none'||spec.drawing.prepared)return spec;
  const original=spec.drawing, bytes=fs.readFileSync(`${original.abs}-vectors.json`),lines=fs.readFileSync(`${original.abs}-lines.json`);
  const relSource=path.relative(root,`${original.abs}-vectors.json`);
  const structuralSource=relSource.startsWith('..')?`${original.abs}-vectors.json`:relSource;
  const sourceHash=spec.source?.abs?digest(fs.readFileSync(spec.source.abs)):null;
  const key=digest(Buffer.concat([bytes,lines,Buffer.from(JSON.stringify({decision,algorithm,sheet:spec.sheet,structuralSource,sourceHash}))]));
  const dir=path.join(cache,key),receipt=path.join(dir,'receipt.json'),stem=path.join(dir,'drawing'),files=['lines','vectors'].map(k=>`${stem}-${k}.json`);
  fs.mkdirSync(dir,{recursive:true});
  if(fs.existsSync(receipt)) {
    const pins=JSON.parse(fs.readFileSync(receipt));
    if(!files.every((f,i)=>fs.existsSync(f)&&digest(fs.readFileSync(f))===pins[i]))throw Error('prepared drawing cache changed: remove this cache entry and prepare again');
  } else {
    const observed=spec.source?.abs?JSON.parse(execFileSync(segPythonFor(root),[path.join(root,'prepare/vision/measure-drawing-weight.py'),`${original.abs}-vectors.json`,spec.source.abs],{encoding:'utf8',maxBuffer:256<<20})):JSON.parse(bytes);
    const doc=measuredDrawingWeight(observed),geometry={sheetMm:doc.sheetMm,heightMm:doc.heightMm,paperRGB:decision.paperRGB,...(spec.sheet?.cells>0?{nativeWidth:spec.sheet.cells,nativeHeight:spec.sheet.rows??Math.round(spec.sheet.cells*doc.heightMm/doc.sheetMm)}:{})};
    const chosen={...weigh(doc,decision,geometry),structuralSource};
    fs.writeFileSync(files[0],lines);fs.writeFileSync(files[1],JSON.stringify(chosen));
    fs.writeFileSync(receipt,JSON.stringify(files.map(f=>digest(fs.readFileSync(f)))));
  }
  return {...spec,drawing:{...original,stem:path.relative(root,stem),abs:stem,prepared:true,original:original.stem,files:files.map(f=>({path:path.relative(root,f),abs:f,sha256:digest(fs.readFileSync(f))}))}};
}
