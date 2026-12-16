import {dispatch1D} from './dispatch-1d.mjs';

// One invocation per cell. An 8x8 tile's runs are in stroke order. Within a run
// only the strongest sample counts. A contact query touches no sheet buffer.
const GRAPHITE = /* wgsl */ `
struct Params {
  w:u32, h:u32, base:u32, tiles:u32, runs:u32, stride:u32, field:u32, track:u32,
  low:f32, span:f32, amount:f32, tooth:f32, amountLo:f32, toothLo:f32, spanLo:f32, precisionMask:u32
}
@group(0) @binding(0) var<uniform> u:Params;
@group(0) @binding(1) var<storage,read> spans:array<vec4u>;
@group(0) @binding(2) var<storage,read> points:array<vec4f>;
@group(0) @binding(3) var<storage,read_write> bits:array<atomic<u32>>;
@group(0) @binding(4) var<storage,read> paper:array<f32>;
@group(0) @binding(5) var<storage,read_write> deposit:array<f32>;
@group(0) @binding(6) var<storage,read_write> laid:array<f32>;

// Use pairs of floats on the winning sample. A single f32 subtraction of
// radius - distance loses the lead's faintest edges, even in tile coordinates.
// Metal's fast math can cancel (a+b)-a to b, discarding the residual.
// Make each required rounding observable as an integer operation. The mask
// comes from the uniform so the backend cannot fold it out at compile time.
fn rounded(x:f32)->f32 { return bitcast<f32>(bitcast<u32>(x)&u.precisionMask); }
fn renorm(a:f32,b:f32)->vec2f {
  let s=rounded(a+b); return vec2f(s,b-rounded(s-a));
}
fn plus(a:vec2f,b:vec2f)->vec2f {
  let s=rounded(a.x+b.x); let v=rounded(s-a.x);
  let err=rounded(a.x-rounded(s-v))+rounded(b.x-v);
  return renorm(s,err+(a.y+b.y));
}
fn times(a:vec2f,b:vec2f)->vec2f {
  let p=rounded(a.x*b.x);
  let ah=bitcast<f32>(bitcast<u32>(a.x)&0xfffff000u);
  let bh=bitcast<f32>(bitcast<u32>(b.x)&0xfffff000u);
  let al=rounded(a.x-ah); let bl=rounded(b.x-bh);
  let e=rounded(rounded(rounded(ah*bh-p)+ah*bl)+al*bh)+al*bl;
  return renorm(p,e+(a.x*b.y+a.y*b.x));
}
fn ratio(a:vec2f,b:vec2f)->vec2f {
  let q=rounded(a.x/b.x);
  return renorm(q,plus(a,-times(vec2f(q,0),b)).x/b.x);
}
const ONE=vec2f(1,0);
fn coverage(at:vec2f,j:u32)->vec2f {
  let a=points[2u*j]; let b=points[2u*j+1u];
  let x=plus(vec2f(a.x,b.x),vec2f(-at.x,0));
  let y=plus(vec2f(a.y,b.y),vec2f(-at.y,0));
  let dd=plus(times(x,x),times(y,y));
  var dist=vec2f(sqrt(max(0.0,dd.x)),0);
  if(dist.x>0.0){ dist=renorm(dist.x,plus(dd,-times(dist,dist)).x/(2.0*dist.x)); }
  let c=plus(vec2f(a.z,b.z),-dist);
  return select(c,ONE,c.x>=1.0);
}
fn strongest(at:vec2f,run:vec4u)->vec2f {
  var best=-1.0;
  for(var j=run.y;j<run.z;j++){
    let a=points[2u*j]; let d=a.xy-at;
    let c=min(1.0,a.z-sqrt(dot(d,d)));
    if(c < -0.00001){continue;}
    let v=c*a.w;
    best=max(best,v);
  }
  if(best < -0.1){return vec2f(-1,0);}
  // Recheck contenders close enough to tie at f32 precision. The contact test
  // is independent of pressure (even zero-pressure contacts are observed).
  var out=vec2f(-1,0);
  for(var j=run.y;j<run.z;j++){
    let a=points[2u*j]; let d=a.xy-at;
    let c=min(1.0,a.z-sqrt(dot(d,d)));
    if(c < -0.00001 || c*a.w < best-0.00001){continue;}
    let cover=coverage(at,j);
    if(cover.x>0.0){
      let v=times(cover,vec2f(a.w,points[2u*j+1u].w));
      if(v.x>out.x){out=v;}
    }
  }
  return out;
}
@compute @workgroup_size(8,8)
fn contact(@builtin(workgroup_id) id:vec3u,@builtin(num_workgroups) n:vec3u,@builtin(local_invocation_id) l:vec3u){
  let r=id.x+id.y*n.x; if(r>=u.runs){return;}
  let run=spans[u.tiles+r]; let xy=spans[run.w].xy+l.xy;
  if(xy.x>=u.w || xy.y>=u.h){return;}
  let at=vec2f(l.xy);
  for(var j=run.y;j<run.z;j++){
    let a=points[2u*j]; let d=a.xy-at;
    let c=a.z-sqrt(dot(d,d));
    if(c>0.00001 || (c>=-0.00001 && coverage(at,j).x>0.0)){
      let q=l.x+8u*l.y; atomicOr(&bits[2u*r+(q>>5u)],1u<<(q&31u));return;
    }
  }
}
@compute @workgroup_size(8,8)
fn draw(@builtin(workgroup_id) id:vec3u,@builtin(num_workgroups) n:vec3u,@builtin(local_invocation_id) l:vec3u){
  let t=id.x+id.y*n.x; if(t>=u.tiles){return;}
  let tile=spans[t]; let xy=tile.xy+l.xy;
  if(xy.x>=u.w || xy.y>=u.h){return;}
  let i=xy.x+xy.y*u.w;
  let fibre=plus(vec2f(paper[u.stride*i+u.field],0),vec2f(-u.low,0));
  let pr=clamp(ratio(fibre,vec2f(u.span,u.spanLo)).x,0.0,1.0);
  let tooth=vec2f(u.tooth,u.toothLo);
  var total=deposit[u.base+i];
  for(var r=tile.z;r<tile.w;r++){
    let v=strongest(vec2f(l.xy),spans[r]); if(v.x<0.0){continue;}
    var take=ONE;
    if(u.tooth>0.0){
      let gate=times(times(tooth,vec2f(0.8,-1.1920929e-8)),plus(ONE,-select(v,ONE,v.x>=1.0)));
      let rank=ratio(plus(vec2f(pr,0),-gate),plus(ONE,-gate));
      take=plus(plus(ONE,-tooth),times(tooth,select(vec2f(0),rank,rank.x>0.0)));
    }
    let dg=times(times(vec2f(u.amount,u.amountLo),v),take).x;
    total+=dg;
    // A pressure-zero touch still counts as contact in the kit.
    if(u.track!=0u){laid[i]=select(-1.0,dg,dg>0.0);}
  }
  deposit[u.base+i]=total;
}`;

const pipes=new WeakMap(), levels=new WeakMap();
function pipeline(d,entryPoint){
  let cache=pipes.get(d); if(!cache){cache={module:d.createShaderModule({code:GRAPHITE})};pipes.set(d,cache);}
  return cache[entryPoint]??=d.createComputePipeline({label:`graphite ${entryPoint}`,layout:'auto',compute:{module:cache.module,entryPoint}});
}
function paperRange(paper){
  let pair=levels.get(paper);
  if(!pair){
    const sorted=Float32Array.from(paper.proud??paper.height).sort();
    const lo=sorted[Math.floor(.05*sorted.length)],hi=sorted[Math.floor(.95*sorted.length)];
    levels.set(paper,pair=[lo,hi-lo||1]);
  }
  return pair;
}

export function graphitePass(g,{plan,k,trackMask,fine,out},paper){
  const d=g.device, {w,h,tiles,runs,index,samples,amount,tooth,rect}=plan;
  const local=[];
  function make(size,usage,data){
    const b=d.createBuffer({size,usage:usage|GPUBufferUsage.COPY_DST});local.push(b);
    if(data)d.queue.writeBuffer(b,0,data);return b;
  }
  const storage=GPUBufferUsage.STORAGE;
  const raw=new ArrayBuffer(64), U=new Uint32Array(raw), F=new Float32Array(raw);
  U[15]=0xffffffff;
  U.set([w,h,k*w*h,tiles,runs,fine?1:4,!fine&&paper?.proud?3:0,trackMask!=null?1:0]);
  if(!out){
    const [low,span]=tooth>0?paperRange(paper):[0,1];
    F.set([low,span,amount,tooth,amount-Math.fround(amount),tooth-Math.fround(tooth),span-Math.fround(span)],8);
  }
  const bindings=[make(64,GPUBufferUsage.UNIFORM,raw),make(index.byteLength,storage,index),make(samples.byteLength,storage,samples)];
  let result;
  if(out){
    bindings[3]=make(out.byteLength,storage|GPUBufferUsage.COPY_SRC);
    result=d.createBuffer({size:out.byteLength,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST});
  } else {
    if(fine&&!g.b.PROUD){
      const a=Float32Array.from(paper.proud??paper.height);
      g.b.PROUD=d.createBuffer({size:a.byteLength,usage:storage|GPUBufferUsage.COPY_DST});d.queue.writeBuffer(g.b.PROUD,0,a);
    }
    bindings[4]=fine?g.b.PROUD:g.b.BPAP;bindings[5]=g.b.D;
    bindings[6]=trackMask==null?make(4,storage):(result=d.createBuffer({size:w*h*4,usage:storage}));
  }
  const p=pipeline(d,out?'contact':'draw'),enc=d.createCommandEncoder(),pass=enc.beginComputePass();
  pass.setPipeline(p);pass.setBindGroup(0,d.createBindGroup({layout:p.getBindGroupLayout(0),entries:bindings.flatMap((buffer,binding)=>[{binding,resource:{buffer}}])}));
  dispatch1D(pass,out?runs:tiles,1);pass.end();
  if(out)enc.copyBufferToBuffer(bindings[3],0,result,0,out.byteLength);
  else if(!fine){
    d.queue.writeBuffer(g.b.RC,0,new Uint32Array(rect));g.rectPass(enc,'mark_rect',rect);
  }
  d.queue.submit([enc.finish()]);for(const b of local)b.destroy();
  if(!fine&&!out)g.bumpFor(rect);
  return result;
}
