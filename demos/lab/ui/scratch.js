// Disposable test paper, isolated from the painting and its history. It is a live sheet on the GPU (media/gpu/live-sheet.js,
// the engine the painting uses) on the page's own device, drawn by scratch-paint.js; the brush and pen are planned here and
// laid by its kernels. Only the brush's state comes back after each segment.
import {createSheet,DEFAULTS} from '../media/sheet.js';
import {createBrush,dip} from '../media/brush.js';
import {createPen,dipPen} from '../media/pen.js';
import {PIGMENTS} from '../media/pigments.js';
import {paperOptions} from '../media/papers.js';
import {handBrushOptions,needsRedip,penNeedsRedip} from '../brush-load.js';
import {ScratchPaint} from './scratch-paint.js';
const STEP={...DEFAULTS,dt:.3};
// The device, the engine and the paint kernel, on first use (the engine's modules fetch a shader as they load).
async function openEngine(canvas){
 if(!navigator.gpu)throw new Error('no WebGPU');
 const at=f=>import(new URL(f,import.meta.url).href);
 const [{openGpu},{LiveSheet},{makePaperGpu}]=await Promise.all([at('../media/gpu/stepfull.js'),at('../media/gpu/live-sheet.js'),at('../media/gpu/paper-gpu.js')]);
 const {device}=await openGpu(navigator.gpu,{hardware:true});
 const ctx=canvas.getContext('webgpu');ctx.configure({device,format:'rgba8unorm',usage:GPUTextureUsage.COPY_DST|GPUTextureUsage.RENDER_ATTACHMENT,alphaMode:'premultiplied'});
 return {device,LiveSheet,makePaperGpu,paint:new ScratchPaint(device,ctx)};
}
/** `open` makes the engine ({ device, LiveSheet, makePaperGpu, paint }); tests pass a stand-in. */
export function setupScratch(canvas,settings,{open=openEngine}={}){
 let engine=null,pointer=null,last=null,tool=null,signature=null,live=null,blank=null,blankKey='',inUse=false,born=0,timer=0,loop=0,colour,waterOnly=false,failed=false;
 // One queue, in the order things happened: the sheet's setup, each segment (planned with the brush the last one left), each frame.
 let queue=Promise.resolve();
 const later=fn=>{const r=queue.then(()=>failed?undefined:fn());queue=r.catch(e=>{failed=true;console.warn('scratch paper stopped',e);});return r;};
 const scale=.4;
 // Protect whole UI regions, including transparent panels and text, not just
 // the pointer's target: brush footprints and wet pigment can spread sideways.
 const occupied='button,a,input,select,textarea,summary,label,[role="dialog"],[popover],header,nav,footer,.panel,.sheet,.notes,.stage>*,#painting-picker,#target-figure';
 function protectedRects(){return [...document.querySelectorAll(occupied)].flatMap(el=>
  getComputedStyle(el).visibility==='hidden'?[]:[...el.getClientRects()]);}
 const blocked=(e,rects=protectedRects())=>rects.some(r=>e.clientX>=r.left-2&&e.clientX<=r.right+2&&e.clientY>=r.top-2&&e.clientY<=r.bottom+2);
 const cellRects=()=>protectedRects().map(r=>{const x=Math.floor((r.left-2)*scale),y=Math.floor((r.top-2)*scale);return [x,y,Math.ceil((r.right+2)*scale),Math.ceil((r.bottom+2)*scale)];});
 let alpha=0,rectsDirty=true,maskFrame=0;
 function show(){if(rectsDirty){engine.paint.setRects(cellRects());rectsDirty=false;}engine.paint.draw(colour,alpha,waterOnly);}
 // The UI moved over fading paint: cut it out again at the next display frame.
 function mask(){rectsDirty=true;if(!inUse||maskFrame)return;maskFrame=requestAnimationFrame(()=>{maskFrame=0;later(()=>{if(inUse&&live)show();});});}
 // A fresh sheet. Its paper is made on the GPU once for a size, surface and resolution, and its blank state is kept on
 // the GPU: the next fresh sheet of the same kind is that state put back.
 async function fresh(s){
  engine??=await open(canvas);
  const w=Math.ceil(innerWidth*scale),h=Math.ceil(innerHeight*scale),dpi=s.scratchDpi*scale,key=`${s.surface} ${w} ${h} ${dpi}`;
  if(live&&blankKey===key){await live.restore(blank);return;}
  blank?.destroy();live?.destroy();live=null;blank=null;blankKey='';
  canvas.width=w;canvas.height=h;
  const paper={...await engine.makePaperGpu(engine.device,w,h,paperOptions(s.surface,dpi,17)),mmPerCell:25.4/dpi};
  live=await engine.LiveSheet.create(engine.device,{sheet:createSheet(paper,PIGMENTS),O:STEP});
  live.onError=text=>{failed=true;console.warn('scratch paper stopped',text);};
  blank=await live.save();blankKey=key;engine.paint.bind(live.gpu);rectsDirty=true;
 }
 // One frame: a step of the paper's clock, then the paint as it lies, fading two seconds after the hand leaves.
 function draw(){const mine=++loop;later(async()=>{
  if(mine!==loop||!live)return;
  await live.step(1,{checkWet:false});
  alpha=Math.max(0,1-Math.max(0,performance.now()-born-2000)/2200);
  show();
  if(alpha>0||pointer!==null)timer=setTimeout(draw,60);else{engine.paint.clear();inUse=false;}
 });}
 const point=e=>({x:e.clientX*scale,y:e.clientY*scale,p:e.pointerType==='pen'?e.pressure:settings().pressure,v:.6});
 document.getElementById('redip').addEventListener('click',()=>{signature=null;});
 document.addEventListener('touchstart',e=>{if(!blocked(e.touches[0]))e.preventDefault();},{passive:false});
 document.addEventListener('pointerdown',e=>{
  if(e.button!==0||blocked(e)||pointer!==null||failed)return;
  const s=settings(),first=!inUse;inUse=true;pointer=e.pointerId;last=point(e);born=performance.now();clearTimeout(timer);
  later(async()=>{
   if(first||!live)await fresh(s);
   await live.pending;
   waterOnly=s.tool==='water';colour=waterOnly?[120,160,190]:s.tool==='pen'?[72,45,31]:s.tool==='pencil'?[70,70,70]:s.colour;const conc=PIGMENTS.map(p=>(s.mixture?.[p.key]??(p.key===s.pigment?1:0))*s.amount);
   const nextSignature=JSON.stringify({...s,autoRedip:undefined,colour:undefined});
   const autoRedip=s.autoRedip!==false;
   if(signature!==nextSignature||!tool||(!tool.isPen&&needsRedip(tool,autoRedip))){
    tool=s.tool==='pen'?createPen({reservoir:70,reach:4}):createBrush(handBrushOptions(s,{dpi:s.scratchDpi*scale,seed:17}));
    if(s.tool==='pen')dipPen(tool,PIGMENTS.map(p=>p.key==='walnut'?7:0));else dip(tool,{water:s.water,conc:s.tool==='water'?conc.map(()=>0):conc});
    signature=nextSignature;
   }else if(tool.isPen&&penNeedsRedip(tool,autoRedip))dipPen(tool,tool.conc);
   tool.isPen=s.tool==='pen';
  });
  draw();e.target.setPointerCapture?.(e.pointerId);e.preventDefault();
 },{passive:false});
 document.addEventListener('pointermove',e=>{
  if(e.pointerId!==pointer)return;if(blocked(e)){last=null;return;}
  const pt=point(e);if(!last){last=pt;return;}const a=last;last=pt;born=performance.now();
  later(async()=>{if(!live)return;await live.pending;if(tool.isPen)await live.pen(tool,[a,pt]);else await live.stroke(tool,[a,pt],{lift:false});});
  e.preventDefault();
 },{passive:false});
 for(const type of ['pointerup','pointercancel'])document.addEventListener(type,e=>{
  if(e.pointerId!==pointer)return;
  const a=last;pointer=null;born=performance.now();
  later(async()=>{if(live&&!tool.isPen&&a){await live.pending;await live.stroke(tool,[a],{lift:true});}});
 });
 // Re-mask immediately when scrolling or opening UI over fading paint.
 document.addEventListener('scroll',mask,true);
 new MutationObserver(mask).observe(document.body,{subtree:true,attributes:true,childList:true,characterData:true});
 // A new window size is a new sheet (the canvas emptied now, the sheet made at the next stroke).
 addEventListener('resize',()=>{clearTimeout(timer);loop++;pointer=null;inUse=false;rectsDirty=true;canvas.width=Math.ceil(innerWidth*scale);canvas.height=Math.ceil(innerHeight*scale);});
}
