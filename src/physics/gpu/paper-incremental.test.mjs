import test from 'node:test';
import assert from 'node:assert/strict';
import {PaperCells,rectCells} from './paper-cells.mjs';
import {attachGpu} from './link.mjs';
import {fitMoistStroke,measurePaperDry} from '../../planner/washes/wetdry.mjs';
import {createSheet,step,dry,DEFAULTS as SHEET_DEFAULTS} from '../sheet.mjs';
// the GPU sheet has no pinned-edge feed (src/physics/edge-feed.mjs) and refuses one; these tests run both sheets without it
const DEFAULTS = { ...SHEET_DEFAULTS, edgeEvap: 0 };
import {makePaper} from '../paper.mjs';
import {createBrush,dip,stroke} from '../brush.mjs';

test('known cells survive local changes, flow reaches every wet region, an undescribed change forgets all',()=>{
  const paper=new PaperCells(128,96),at=(x,y)=>Uint32Array.of(y*128+x);
  paper.known(1,[]);assert.ok(paper.has(at(5,5)));
  paper.changed([8,8,2,2],0,1,2);
  assert.ok(paper.has(at(7,8)));assert.ok(!paper.has(at(8,8)));
  assert.deepEqual([...paper.take([8*128+8,8*128+8,0])],[8*128+8],'each missing cell once');assert.ok(paper.has(at(8,8)));
  paper.changed([88,72,2,2],0,2,3);assert.ok(paper.has(at(8,8)));
  paper.changed(null,1,3,4);
  assert.ok(!paper.has(at(5,5)));assert.ok(paper.has(at(4,4)));assert.ok(paper.has(at(120,90)));
  paper.follow(4,5);assert.equal(paper.version,5);
  paper.changed([8,8,1,1],0,6,7);assert.equal(paper.version,5,'a change from another version is left for the next question');
  paper.forget(7);assert.ok(!paper.has(at(120,90)));
  paper.changed(null,1,7,8);assert.ok(!paper.has(at(120,90)),'water of unknown reach');
});

test('flow keeps distant answers and drops those any wet passage can reach',()=>{
  const paper=new PaperCells(128,96);paper.known(1,[8,8,2,2]);
  const far={bounds:[90,80,95,85]};
  for(const gate of [{bounds:[5,5,5,5]},{bounds:[35,35,35,35]},far])paper.remember(gate);
  paper.changed([32,32,2,2],1,1,2);
  assert.deepEqual(paper.gates,[far],'both the older wet passage and the new stroke spread');
});

test('GPU incremental observations equal full W/S after strokes, flow, dry, upload and queued dry',t=>{
  const keys=['GPU_ASYNC_DRY','GPU_RESIDENT'];const saved=keys.map(k=>process.env[k]);
  process.env.GPU_ASYNC_DRY='1';process.env.GPU_RESIDENT='1';
  const sh=createSheet(makePaper(97,81,{seed:7}),[{K:[.35,.49,.66],S:[.06,.025,.014],rho:.05,omega:1.4,gamma:.15}]);
  try {
    const info=attachGpu(sh,DEFAULTS,{mode:'auto',log(){}});if(info.backend!=='gpu'){t.skip(info.reason);return;}
    const g=sh._gpu,all=rectCells([0,0,sh.w,sh.h],sh.w);
    const compare=()=>{
      g.readPaper(sh,all);
      const expected=[sh.W.slice(),sh.s.slice()];
      // Direct down intentionally does not mark freshness: exercise the incremental cache next time.
      g.down(sh,[0,0,sh.w,sh.h]);
      [sh.W,sh.s].forEach((v,i)=>assert.deepEqual(v,expected[i]));
      const reads=g.stats.paperCells??0;g.readPaper(sh,all);assert.equal(g.stats.paperCells??0,reads);
    };
    dry(sh,100,DEFAULTS,{analyticTail:true,dt:14});
    // a section brush: its strokes are laid on the GPU, so the CPU copy's paper goes stale where they land
    const brush=createBrush({model:'section',radius:3,bristles:8,seed:11});
    const mark=(x,y)=>{dip(brush,{water:.5,conc:[.1]});stroke(brush,sh,[{x,y},{x:x+4,y:y+5}],{lift:true});};
    mark(12,12);compare();mark(80,70);compare();
    assert.ok(g.stats.paperCellBytes<sh.n*8,'local marks transfer only the cells they reach');
    for(let i=0;i<3;i++)step(sh,DEFAULTS);compare();
    dry(sh,2000,DEFAULTS,{analyticTail:true,dt:14});
    mark(40,30); // Enqueue a stroke after dry, before draining dry metadata.
    compare();
    sh.W[0]=.08;sh.s[0]=.1;sh.M[0]=1;g.cpuWroteAll();g.readPaper(sh,[0]);
    step(sh,DEFAULTS);compare();
    // A threshold-only queued dry is not an exact zero certificate.
    sh.W.fill(0);sh.M.fill(0);sh.s.fill(.0001);g.cpuWroteAll();
    g.dry(sh,100,DEFAULTS,{analyticTail:false,dt:14});
    compare();assert.ok(sh.s.some(v=>v>0),'retain pore traces outside the wet frontier');
    for(let i=0;i<128;i++)g.dry(sh,100,DEFAULTS,{analyticTail:false,dt:14});
    assert.equal(g.pendingPaperZero,false,'automatic metadata drain resolves its pending observation');
    compare();
    // Adjacent small areas are independent summaries, without a speculative whole-box download.
    mark(50,40);const asked=g.stats.paperCells,spot=rectCells([48,38,8,8],sh.w);
    assert.ok(g.measurePaper(sh,spot,null,true));assert.ok(g.measurePaper(sh,rectCells([45,35,14,14],sh.w),null,true));
    assert.equal(g.stats.paperCells,asked);compare();
  } finally {sh._gpu?.close();keys.forEach((k,i)=>{if(saved[i]===undefined)delete process.env[k];else process.env[k]=saved[i];});}
});

test('GPU gates reduce arbitrary cell sets exactly, including moisture thresholds, without a cell download',t=>{
  const sh=createSheet(makePaper(65,49,{seed:19}),[{K:[.3,.5,.8],S:[.02,.02,.02],rho:.05,omega:1,gamma:.2}]);
  for(let i=0;i<sh.n;i++){sh.W[i]=(i%23)/1000;sh.s[i]=sh.paper.capacity[i]*(i%11)/10;}
  try{
    const info=attachGpu(sh,DEFAULTS,{mode:'auto',log(){}});if(info.backend!=='gpu'){t.skip(info.reason);return;}
    const g=sh._gpu;
    const cells=Uint32Array.from({length:1700},(_,i)=>(i*37)%sh.n);
    const forceStale=()=>{g.stale=true;g.fresh.stale();g.paper.forget(g.version);};forceStale();
    // Avoid the intentionally borderline 0.6 cells for this ordinary reduction.
    const ordinary=cells.filter(i=>i%11!==6);
    const expected=indices=>{let waterMax=0,saturationMax=0,moist=0;for(const i of indices){const water=sh.W[i],sat=sh.s[i]/Math.max(1e-8,sh.paper.capacity[i]);waterMax=Math.max(waterMax,water);saturationMax=Math.max(saturationMax,sat);if(water>=.015||sat>=.6)moist++;}return {waterMax,saturationMax,moistShare:moist/indices.length,dry:waterMax<=.004&&saturationMax<=.02};};
    const cellReads=g.stats.paperCells;
    const a=g.measurePaper(sh,ordinary,null,false),b=expected(ordinary);
    assert.deepEqual(a,b);
    const reads=g.stats.paperGate;assert.deepEqual(g.measurePaper(sh,ordinary,null,false),a);assert.equal(g.stats.paperGate,reads);
    const changed=ordinary.slice();changed[0]=changed[1];g.measurePaper(sh,changed,null,false);assert.equal(g.stats.paperGate,reads+1,'same-sized mutable requests do not alias');
    assert.deepEqual(g.measurePaper(sh,cells,null,false),expected(cells),'borderline saturation stays exact on device');
    assert.equal(g.stats.paperGateBytes,44*g.stats.paperGate);
    // Reach filtering preserves the original denominator and excludes dry cells.
    const wetCells=new Uint32Array(sh.n);for(const i of ordinary)if(i%2)wetCells[i]=3;
    const reachable=ordinary.filter(i=>i%2),want=expected(reachable);forceStale();
    const actual=g.measurePaper(sh,ordinary,{wetCells,exactEpoch:3},false);
    assert.equal(actual.waterMax,want.waterMax);assert.equal(actual.moistShare,want.moistShare*reachable.length/ordinary.length);
    sh.W.fill(0);for(let i=0;i<sh.n;i++)sh.s[i]=sh.paper.capacity[i]*.5;
    g.cpuWroteAll();g.fullUp(sh);forceStale();
    assert.deepEqual(g.measurePaper(sh,ordinary,null,false),expected(ordinary),'prewet depth boundary stays exact');
    sh.s.fill(0);sh.W[ordinary[0]]=2**-149;
    g.cpuWroteAll();g.fullUp(sh);forceStale();
    assert.equal(g.measurePaper(sh,ordinary,null,false).waterMax,2**-149,'subnormal water cannot become a false zero certificate');
    assert.equal(g.stats.paperCells,cellReads,'no physical cell readback for any gate');
    // a whole-sheet check walks every cell: one wet cell in the middle is found
    sh.W.fill(0);sh.W[sh.n>>1]=.5;g.cpuWroteAll();g.fullUp(sh);forceStale();
    const whole=measurePaperDry(sh);assert.equal(whole.waterMax,.5);assert.equal(whole.dry,false);
  }finally{sh._gpu?.close();}
});

test('moist stroke refit takes its exact centroid from the resident sheet rather than stale host cells',t=>{
  const w=14,h=14,points=[{x:7,y:4,p:1},{x:7,y:9,p:1}];
  const make=()=>{
    const s=createSheet(makePaper(w,h,{seed:8}),[{K:[.3,.5,.8],S:[.02,.02,.02],rho:.05,omega:1,gamma:.2}]);
    for(let i=0;i<s.n;i++)if(i%w<7){s.W[i]=.05;s.s[i]=s.paper.capacity[i]*.8;}
    return s;
  };
  const host=make(),resident=make(),want=fitMoistStroke(host,points,3);
  assert.ok(want.adjustment);
  try {
    const info=attachGpu(resident,DEFAULTS,{mode:'auto',log(){}});
    if(info.backend!=='gpu'){if(process.env.GPU_REQUIRED==='1')assert.fail(info.reason);return t.skip(info.reason);}
    const g=resident._gpu;g.cpuWroteAll();g.fullUp(resident);
    resident.W.fill(0);resident.s.fill(0);g.stale=true;g.paper.forget(g.version);
    const actual=fitMoistStroke(resident,points,3);
    assert.deepEqual(actual,want);assert.equal(g.stats.paperCells,undefined);
    assert.ok(resident.W.every(water=>water===0));
  } finally {resident._gpu?.close();}
});
