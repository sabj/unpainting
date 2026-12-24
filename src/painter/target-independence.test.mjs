import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { gunzipSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { createHash } from 'node:crypto';
import { clipRuns } from '../physics/sheet.mjs';
import { gpuSlot } from '../../scripts/gpu-test-slot.mjs';

const root = path.resolve(import.meta.dirname,'../..');
const rootUrl = pathToFileURL(root).href;
const run = (args, env = {}) => new Promise((resolve,reject) => {
  const proc = spawn(process.execPath,['src/painter/paint-plate.mjs',...args],{cwd:root,env:{...process.env,KM_PARALLEL_CELLS:'0',...env}});
  let log='';
  proc.stdout.on('data',b=>log+=b); proc.stderr.on('data',b=>log+=b);
  proc.on('error',reject); proc.on('close',status=>resolve({status,log}));
});

const STAGE_RUNNER = `
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const sharp = createRequire('${rootUrl}/package.json')('sharp');
import { createJSONLWriter } from '${rootUrl}/src/painter/runtime.mjs';
import { onCheckFailure } from '${rootUrl}/src/physics/checks.mjs';
import { destroyAuxGpuDevice } from '${rootUrl}/src/physics/gpu/aux-device.mjs';
import { setup } from '${rootUrl}/src/painter/stages/setup.mjs';
import { plan } from '${rootUrl}/src/painter/stages/plan.mjs';
import { sheetAndBrushes } from '${rootUrl}/src/painter/stages/sheet.mjs';
import { penPlan } from '${rootUrl}/src/painter/stages/pen.mjs';
import { drawing } from '${rootUrl}/src/painter/stages/drawing.mjs';
import { paint } from '${rootUrl}/src/painter/stages/paint.mjs';
import { finish } from '${rootUrl}/src/painter/stages/finish.mjs';

const ENTRY_FILE = path.resolve('src/painter/paint-plate.mjs');
const JSONL = createJSONLWriter();
const removeLogFailureHook = onCheckFailure(JSONL.flush);
process.on('exit', JSONL.close);
process.on('uncaughtExceptionMonitor', JSONL.flush);
const ctx = { WASH_FLAT_SPLAY: 0.03, ENTRY_FILE, JSONL, sheet: null };
try {
  await setup(ctx);
  await plan(ctx);
  await sheetAndBrushes(ctx);
  if (!ctx.AUTHORED_SCRIPT) {
    const passage = new Uint8Array(ctx.sheet.n);
    passage[0] = 1;
    assert.throws(() => ctx.setClip(ctx.sheet, passage), /cannot clip a wash/);
  }
  await penPlan(ctx);
  if (process.env.SWAP_TARGET_AFTER_PLAN === '1') {
    let seed = 7;
    const noise = Buffer.alloc(ctx.w * ctx.h * 3);
    for (let i = 0; i < ctx.w * ctx.h; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      noise[i * 3] = seed & 255;
      noise[i * 3 + 1] = (seed >>> 8) & 255;
      noise[i * 3 + 2] = (seed >>> 16) & 255;
    }
    const targetFile = path.resolve(ctx.root, ctx.opt('image', ''));
    await sharp(noise, { raw: { width: ctx.w, height: ctx.h, channels: 3 } }).png().toFile(targetFile);
    noise.copy(ctx.PX_RAW);
    if (ctx.PX_SOURCE !== ctx.PX_RAW) noise.copy(ctx.PX_SOURCE);
  }
  await drawing(ctx);
  await paint(ctx);
  await finish(ctx);
} finally {
  try { ctx.sheet?._gpu?.close(); } catch {}
  try { destroyAuxGpuDevice(); } catch {}
  JSONL.close();
  removeLogFailureHook();
  process.off('exit', JSONL.close);
  process.off('uncaughtExceptionMonitor', JSONL.flush);
}
process.exit(process.exitCode ?? 0);
`;

const runWithFixedPlan = async (dir, args, { swapTarget = false } = {}) => {
  const runner = path.join(dir, 'run-fixed.mjs');
  await fs.writeFile(runner, STAGE_RUNNER);
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [runner, ...args], {
      cwd: root,
      env: { ...process.env, KM_PARALLEL_CELLS: '0', ...(swapTarget ? { SWAP_TARGET_AFTER_PLAN: '1' } : {}) },
    });
    let log = '';
    proc.stdout.on('data', b => log += b); proc.stderr.on('data', b => log += b);
    proc.on('error', reject); proc.on('close', status => resolve({ status, log }));
  });
};

test('once an authored script is fixed, replacing target pixels with noise leaves painting.png byte-identical', { timeout: 960_000 }, async t => {
  if (!await gpuSlot(t)) return;
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'target-independence-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const w=48,h=48,target=path.join(dir,'target.png'),script=path.join(dir,'script.json'),drawing=path.join(dir,'drawing');
  const pixels=fn=>Buffer.from(Array.from({length:w*h},(_,i)=>fn(i%w,Math.floor(i/w))).flat());
  const write=(file,rgb)=>sharp(rgb,{raw:{width:w,height:h,channels:3}}).png().toFile(file);
  await fs.writeFile(script,JSON.stringify({format:'painting-script 2',subject:'t',author:'test',sheet:{widthMm:48,heightMm:48},palette:['ultramarine','umber','ochre'],brushes:{mop:{shape:'round',widthMm:8}},passages:[{id:'p1',what:'wash',stage:1,kind:'wash',region:[[6,6],[42,6],[42,28],[6,28]],paint:{pigments:{ochre:2,umber:1},dilution:'medium'},brush:'mop',paper:'dry',handling:{direction:0}}]}));
  await fs.writeFile(drawing+'-lines.json',JSON.stringify({inputKind:'drawing',medium:'ink',image:{w,h},lines:[{points:[[7,34],[40,34]],weight:1}]}));
  await fs.writeFile(drawing+'-vectors.json',JSON.stringify({medium:'ink',sheetMm:48,heightMm:48,strokes:[{path:[[7,34],[40,34]],width:0.7,outline:[[[7,33.5],[40,33.5],[40,34.5],[7,34.5]]],dark:0.5,seq:0}]}));
  const args=['--recipe','none','--image',target,'--washplan',`script:${script}`,'--drawingfile',drawing,'--outlinemedium','ink','--inkres','1',
    '--width',String(w),'--sheetmm','48','--mode','fast','--gpu','on','--segments','off','--thingmasks','none','--allowdirty','1',
    '--video','0','--frames','1','--seed','12','--runcache','0','--marks','1','--notargetlooks','1',
    '--paints','ultramarine,umber,ochre'];
  await write(target,pixels((x,y)=>{const v=0.5+0.5*(x+y)/(w+h);return [190*v,152*v,108*v];}));
  const originalTarget=await fs.readFile(target);
  const a=path.join(dir,'a'),b=path.join(dir,'b');
  let result=await runWithFixedPlan(dir,[...args,'--out',a]);
  assert.equal(result.status,0,result.log.slice(-6000));
  result=await runWithFixedPlan(dir,[...args,'--out',b],{swapTarget:true});
  assert.equal(result.status,0,result.log.slice(-6000));
  assert.deepEqual(await fs.readFile(path.join(a,'painting.png')),await fs.readFile(path.join(b,'painting.png')),'painting.png depends on target pixels during execution');
  assert.notDeepEqual(await fs.readFile(target),originalTarget,'swapped run must actually replace the target pixels before paint execution');
  assert.deepEqual(await fs.readFile(path.join(a,'source.jpg')),await fs.readFile(path.join(b,'source.jpg')),'source.jpg is written during intake before the target is sealed');
  for (const out of [a,b]) {
    const guard=JSON.parse(await fs.readFile(path.join(out,'target-guard.json')));
    assert.equal(guard.violations,0,'paint step must not read sealed target pixels');
    assert.equal(guard.category,'painted');
  }
  const rgb=await sharp(path.join(a,'painting.png')).removeAlpha().raw().toBuffer();
  let painted=0;
  for(let y=6;y<28;y++)for(let x=6;x<42;x++)if(rgb[3*(y*w+x)]<230)painted++;
  assert.ok(painted>25,'pigment reaches the sheet away from the prepared ink line');
  const laid=JSON.parse(await fs.readFile(path.join(a,'drawing-laid.json')));
  assert.deepEqual(laid.laidIds,[0],'the fixture ink stroke executes');
});

for (const finishing of [false,true]) test(`study-planned execution seals target pixels once compiled decisions are fixed (${finishing?'declared lights and finish':'default'})`, { timeout: 960_000 }, async t => {
  if (!await gpuSlot(t)) return;
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'target-seal-study-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const w=48,h=48,target=path.join(dir,'target.png'),study=path.join(dir,'study.png'),drawing=path.join(dir,'drawing');
  const pixels=fn=>Buffer.from(Array.from({length:w*h},(_,i)=>fn(i%w,Math.floor(i/w))).flat());
  const write=(file,rgb)=>sharp(rgb,{raw:{width:w,height:h,channels:3}}).png().toFile(file);
  await write(study,pixels((x,y)=>x<4||y<4||x>43||y>43||((x-24)**2+(y-18)**2<12)?[255,255,255]:x<25?[184,153,115]:[114,95,75]));
  await write(target,pixels((x,y)=>{const v=0.5+0.5*(x+y)/(w+h);return [190*v,152*v,108*v];}));
  await fs.writeFile(drawing+'-lines.json',JSON.stringify({inputKind:'drawing',medium:'ink',image:{w,h},lines:[{points:[[7,34],[40,34]],weight:1}]}));
  await fs.writeFile(drawing+'-vectors.json',JSON.stringify({medium:'ink',sheetMm:48,heightMm:48,strokes:[{path:[[7,34],[40,34]],width:0.7,outline:[[[7,33.5],[40,33.5],[40,34.5],[7,34.5]]],dark:0.5,seq:0}]}));
  const args=['--recipe','none','--image',target,'--washplan',study,'--drawingfile',drawing,'--outlinemedium','ink','--inkres','1',
    '--width',String(w),'--sheetmm','48','--paperrgb','252,251,248','--mode','fast','--gpu','on','--segments','off','--thingmasks','none','--allowdirty','1',
    '--video','0','--frames','1','--seed','12','--runcache','0','--marks','1','--notargetlooks','1',
    ...(finishing ? ['--skywarm','1','--finish','0.2'] : []),
    '--paints','ultramarine,umber,ochre','--palettewide','1','--paintsextend','0','--valuemaps','1'];
  const originalTarget=await fs.readFile(target);
  const a=path.join(dir,'a'),b=path.join(dir,'b');
  let result=await runWithFixedPlan(dir,[...args,'--out',a]);
  assert.equal(result.status,0,result.log.slice(-6000));
  result=await runWithFixedPlan(dir,[...args,'--out',b],{swapTarget:true});
  assert.equal(result.status,0,result.log.slice(-6000));
  for(const name of ['value-plan.json','value-maps.json.gz','painting.png']) {
    assert.deepEqual(await fs.readFile(path.join(a,name)),await fs.readFile(path.join(b,name)),`${name} must stay identical once compiled decisions are fixed`);
  }
  assert.notDeepEqual(await fs.readFile(target),originalTarget,'swapped run must actually replace the target pixels before paint execution');
  assert.deepEqual(await fs.readFile(path.join(a,'source.jpg')),await fs.readFile(path.join(b,'source.jpg')),'source.jpg is written during intake before the target is sealed');
  for (const out of [a,b]) {
    const guard=JSON.parse(await fs.readFile(path.join(out,'target-guard.json')));
    assert.equal(guard.violations,0,'paint step must not read sealed target pixels');
    assert.equal(guard.category,'painted');
  }
  const plan=JSON.parse(await fs.readFile(path.join(a,'value-plan.json')));
  assert.equal(plan.summary.reader,'coarse-regions','the default reader is under test');
  assert.ok(plan.passes.length>0,'a real wash must execute');
  const maps=JSON.parse(gunzipSync(await fs.readFile(path.join(a,'value-maps.json.gz'))));
  assert.ok(maps.protected.some(Boolean),'the study contains an executable paper reserve');
  const tape=JSON.parse(gunzipSync(await fs.readFile(path.join(a,'marks.json.gz'))));
  const resist=tape.marks.filter(m=>m.k==='r');
  assert.equal(resist.length,1,'exactly one physical masking-fluid map is applied');
  assert.deepEqual(resist[0].m,maps.protected,'physical film and planning use the identical reserve');
  const open = clipRuns(Uint8Array.from(maps.protected, v => v ? 0 : 1));
  for (const clip of tape.marks.filter(m => m.k === 'c' && m.r)) {
    assert.deepEqual(clip.r, open, 'a wash can use only the shared study reserve');
  }
  const rgb=await sharp(path.join(a,'painting.png')).removeAlpha().raw().toBuffer();
  let painted=0;
  for(let y=6;y<28;y++)for(let x=6;x<42;x++)if(rgb[3*(y*w+x)]<230)painted++;
  assert.ok(painted>25,'pigment reaches the sheet away from the prepared ink line');
  const laid=JSON.parse(await fs.readFile(path.join(a,'drawing-laid.json')));
  assert.deepEqual(laid.laidIds,[0],'the fixture ink stroke executes');
});

test('Auto reserves follow the study when highlight shapes change in the source', { timeout: 960_000 }, async t => {
  if (!await gpuSlot(t)) return;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'reserve-origin-'));
  t.after(() => fs.rm(dir, {recursive:true, force:true}));
  const w = 64, h = 64, study = path.join(dir, 'study.png'), image = path.join(dir, 'source.png');
  const write = (file, rgb) => sharp(rgb, {raw:{width:w,height:h,channels:3}}).png().toFile(file);
  const pixels = Buffer.alloc(w*h*3, 60);
  const plan = Buffer.from(pixels);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = (y*w+x)*3;
    plan.set(y < 14 ? [255,255,255] : x < 32 ? [184,153,115] : [114,95,75], p);
  }
  await write(study, plan);
  async function reserve(name) {
    const out = path.join(dir,name);
    await write(image,pixels);
    const result = await run(['--recipe','none','--image',image,'--washplan',study,'--drawing','none',
      '--width','64','--sheetmm','64','--paperrgb','252,251,248','--paints','ultramarine,umber,ochre',
      '--palettewide','1','--paintsextend','0','--runcache','0','--segments','off','--thingmasks','none',
      '--gpu','on','--allowdirty','1','--valuemaps','1','--valuepreviewonly','1','--out',out]);
    assert.equal(result.status,0,result.log.slice(-1600));
    const mask = JSON.parse(gunzipSync(await fs.readFile(path.join(out,'value-maps.json.gz')))).protected;
    const {summary} = JSON.parse(await fs.readFile(path.join(out,'value-plan.json')));
    assert.equal(createHash('sha256').update(Uint8Array.from(mask)).digest('hex'), summary.reserve.sha256);
    return mask;
  }
  const before = await reserve('flat');
  for (const [x0,y0,size] of [[20,20,10],[40,40,2]]) {
    for (let y=y0; y<y0+size; y++) pixels.fill(255,(y*w+x0)*3,(y*w+x0+size)*3);
  }
  const after = await reserve('highlights');
  assert.ok(before.some(Boolean), 'the light in the study should survive');
  assert.equal(before[25*w+25]+before[40*w+40],0);
  assert.equal(after.filter((v,i)=>v!==before[i]).length,0,'source lights leaked into the physical mask');
});

for (const request of ['missing palette','source paper']) test(`plate intake fails loudly for ${request}`, async t => {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'plate-intake-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const image=path.join(dir,'target.png'), study=path.join(dir,'study.png');
  for (const [file,background] of [[image,'#9d7652'],[study,'#6699bb']])
    await sharp({create:{width:16,height:16,channels:3,background}}).png().toFile(file);
  const args=['--recipe','none','--image',image,'--washplan',study,'--drawing','none','--gpu','off','--valuepreviewonly','1',
    '--segments','off','--thingmasks','none','--allowdirty','1','--width','16','--out',path.join(dir,'plate')];
  const extra=request==='missing palette'?['--palettefrom',path.join(dir,'absent.png')]:['--paperrgb','source'];
  const result=await run([...args,...extra],{PHASE_EXIT:'palette'});
  assert.notEqual(result.status,0,result.log);
  assert.match(result.log,request==='missing palette'?/no study or palette reference/:/declare the substrate/);
});

test('script palettes use exactly the declared pans without fitting a photograph', async t => {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'script-palette-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const image=path.join(dir,'target.png'),script=path.join(dir,'script.json');
  await sharp({create:{width:16,height:16,channels:3,background:'#9d7652'}}).png().toFile(image);
  await fs.writeFile(script,JSON.stringify({}));
  const result=await run(['--recipe','none','--image',image,'--washplan',`script:${script}`,'--paints','ultramarine,umber',
    '--drawing','none','--gpu','off','--valuepreviewonly','1','--segments','off','--thingmasks','none','--allowdirty','1','--width','16','--out',path.join(dir,'plate')],{PHASE_EXIT:'palette'});
  assert.equal(result.status,0,result.log);
  assert.match(result.log,/palette: 2 pigments/);
});
