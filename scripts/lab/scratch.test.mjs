import test from 'node:test';
import assert from 'node:assert/strict';

// The scratch paper's order of work, with the page and the GPU stood in: the sheet made once and its blank state kept,
// every segment laid in order with the brush the last one left, a step before every frame, the lift, the fade, and the
// next stroke on the blank state put back rather than a new sheet.
const listeners={},win={};
const fire=(type,e)=>{for(const fn of listeners[type]??[])fn({preventDefault(){},target:{},button:0,pointerId:1,pointerType:'mouse',clientX:0,clientY:0,...e});};
let now=0;
Object.assign(globalThis,{
 document:{addEventListener:(t,fn)=>(listeners[t]??=[]).push(fn),querySelectorAll:()=>[],getElementById:()=>({addEventListener(){}}),body:{}},
 MutationObserver:class{observe(){}},getComputedStyle:()=>({visibility:'visible'}),
 addEventListener:(t,fn)=>(win[t]=fn),innerWidth:100,innerHeight:60,requestAnimationFrame:fn=>setTimeout(fn,0),
});
Object.defineProperty(globalThis,'performance',{value:{now:()=>now},configurable:true});
const {setupScratch}=await import('../../demos/lab/ui/scratch.js');

const calls=[];
function stand(){
 const live={pending:Promise.resolve(),gpu:{w:40,h:24},
  async step(n,o){calls.push(['step',n,o.checkWet]);},
  async stroke(brush,path,o){calls.push(['stroke',path.length,o.lift,brush.load>0]);this.pending=new Promise(r=>setTimeout(r,2));return this.pending;},
  async pen(){calls.push(['pen']);},
  async save(){calls.push(['save']);return {destroy(){}};},
  async restore(){calls.push(['restore']);},destroy(){calls.push(['destroy']);}};
 return {device:{},LiveSheet:{async create(d,{sheet,O}){calls.push(['create',sheet.w,sheet.h,sheet.K,O.dt]);return live;}},
  makePaperGpu:async(d,w,h,o)=>{calls.push(['paper',w,h,o.seed]);const {makePaper}=await import('../../demos/lab/media/paper.js');return makePaper(w,h,{seed:o.seed});},
  paint:{setRects(r){calls.push(['rects',r.length]);},bind(){calls.push(['bind']);},draw(c,a,water){calls.push(['draw',a>0?'on':'gone',water]);},clear(){calls.push(['clear']);}}};
}
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async f=>{for(let i=0;i<400&&!f();i++)await wait(5);assert.ok(f());};

test('scratch paper lays every segment in order, steps each frame, fades, and reuses its blank sheet',{timeout:60000},async()=>{
 const canvas={width:0,height:0};let opened=0;
 setupScratch(canvas,()=>({tool:'round',sizeMm:4,water:.8,amount:.5,pigment:'rose',pressure:.7,surface:'cold',scratchDpi:60,colour:[200,40,60]}),{open:async()=>{opened++;return stand();}});
 fire('pointerdown',{clientX:10,clientY:10});
 for(let i=1;i<=3;i++)fire('pointermove',{clientX:10+i*5,clientY:10});
 fire('pointerup',{});
 await until(()=>calls.some(c=>c[0]==='stroke'&&c[2]===true));
 assert.equal(opened,1);
 assert.deepEqual(calls.slice(0,4).map(c=>c[0]),['paper','create','save','bind']);
 assert.deepEqual(calls[1],['create',40,24,calls[1][3],.3]);
 const strokes=calls.filter(c=>c[0]==='stroke');
 assert.deepEqual(strokes.map(c=>[c[1],c[2]]),[[2,false],[2,false],[2,false],[1,true]]);
 assert.ok(calls.findIndex(c=>c[0]==='step')>calls.findIndex(c=>c[0]==='bind'),'frames step the sheet');
 for(let i=0;i<calls.length;i++)if(calls[i][0]==='draw')assert.equal(calls[i-1][0]==='step'||calls[i-1][0]==='rects',true,'each frame steps before it draws');
 now=10000;await until(()=>calls.some(c=>c[0]==='clear'));
 const before=calls.length;
 fire('pointerdown',{clientX:30,clientY:30});fire('pointerup',{});
 await until(()=>calls.slice(before).some(c=>c[0]==='stroke'));
 const second=calls.slice(before).map(c=>c[0]);
 assert.ok(second.includes('restore'),'the blank sheet is put back');
 assert.ok(!second.includes('create')&&!second.includes('paper'),'no new sheet or paper for the same window');
 assert.equal(opened,1);
 const settled=calls.length;now=20000;await until(()=>calls.slice(settled).some(c=>c[0]==='clear'));
});
