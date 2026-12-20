// Rasterize the authored ink ribbons. The host supplies vector paths and the static paper/lettering;
// the committed/preview ink and composed picture remain on the GPU.
const RASTER = /* wgsl */ `
struct U { w:u32, h:u32, x0:u32, y0:u32, rw:u32, rh:u32, cols:u32, inkEnd:u32, clipEnd:u32, regionEnd:u32, polyEnd:u32, opacity:f32 }
struct Polygon { bounds:vec4f, first:u32, end:u32, pad:vec2u }
@group(0) @binding(0) var<uniform> u:U;
@group(0) @binding(1) var<storage,read> points:array<vec2f>;
@group(0) @binding(2) var<storage,read> polys:array<Polygon>;
@group(0) @binding(3) var<storage,read> tiles:array<u32>;
@group(0) @binding(4) var<storage,read_write> mask:array<f32>;
fn winding(index:u32,p:vec2f)->i32 {
  let s=polys[index];
  if (p.x<s.bounds.x||p.y<s.bounds.y||p.x>s.bounds.z||p.y>s.bounds.w){return 0;}
  var n=0i;
  for (var i=s.first;i<s.end;i++) {
    let a=points[i];let b=points[select(i+1u,s.first,i+1u==s.end)];
    let cross=(b.x-a.x)*(p.y-a.y)-(p.x-a.x)*(b.y-a.y);
    if(a.y<=p.y&&b.y>p.y&&cross>0.0){n+=1;}
    if(a.y>p.y&&b.y<=p.y&&cross<0.0){n-=1;}
  }
  return n;
}
fn within(first:u32,end:u32,p:vec2f)->bool {
  if(first==end){return true;}
  var n=0i;for(var i=first;i<end;i++){n+=winding(i,p);}
  return n!=0;
}
@compute @workgroup_size(8,8)
fn raster(@builtin(global_invocation_id) pos:vec3u,@builtin(workgroup_id) tile:vec3u){
  if(pos.x>=u.rw||pos.y>=u.rh){return;}
  let t=2u*(tile.y*u.cols+tile.x);
  let first=tiles[t];let end=tiles[t+1u];
  if(first==end){return;}
  let xy=pos.xy+vec2u(u.x0,u.y0);
  var hit=0u;
  for(var y=0u;y<4u;y++){for(var x=0u;x<4u;x++){
    let p=vec2f(xy)+(vec2f(f32(x),f32(y))+0.5)*0.25;
    var n=0i;for(var i=first;i<end;i++){n+=winding(tiles[i],p);}
    if(n==0||!within(u.inkEnd,u.clipEnd,p)||!within(u.clipEnd,u.regionEnd,p)){continue;}
    var allowed=true;
    for(var i=u.regionEnd;i<u.polyEnd;i++){
      if((abs(winding(i,p))%2)!=0){allowed=false;break;}
    }
    hit+=select(0u,1u,allowed);
  }}
  let a=f32(hit)*(u.opacity/16.0);
  let i=xy.y*u.w+xy.x;
  mask[i]=a+mask[i]*(1.0-a);
}`;

const BACKGROUND = /* wgsl */ `
struct U { w:u32, h:u32, pitch:u32, useLabels:u32, x:f32, y:f32, rw:f32, rh:f32 }
@group(0) @binding(0) var<uniform> u:U;
@group(0) @binding(1) var<storage,read> mask:array<f32>;
@group(0) @binding(2) var paper:texture_2d<f32>;
@group(0) @binding(3) var contact:texture_2d<f32>;
@group(0) @binding(4) var labels:texture_2d<f32>;
@group(0) @binding(5) var bilinear:sampler;
@group(0) @binding(6) var<storage,read_write> out:array<u32>;
@compute @workgroup_size(8,8)
fn background(@builtin(global_invocation_id) p:vec3u){
  if(p.x>=u.w||p.y>=u.h){return;}
  let uv=(vec2f(u.x,u.y)+(vec2f(p.xy)+0.5)*vec2f(u.rw/f32(u.w),u.rh/f32(u.h)))/vec2f(1200.0,1000.0);
  let base=textureSampleLevel(paper,bilinear,uv,0.0).rgb;
  let a=textureSampleLevel(contact,bilinear,uv,0.0).a*mask[p.y*u.w+p.x];
  var rgb=mix(base,vec3f(48.0,37.0,28.0)/255.0,a);
  if(u.useLabels!=0u){let label=textureLoad(labels,vec2i(p.xy),0);rgb=mix(rgb,label.rgb,label.a);}
  out[p.y*u.pitch+p.x]=pack4x8unorm(vec4f(rgb,1.0));
}`;

const pipelines=new WeakMap();
function pipelinesFor(device){
  if(!pipelines.has(device))pipelines.set(device,Promise.all([['raster',RASTER],['background',BACKGROUND]].map(([entryPoint,code])=>
    device.createComputePipelineAsync({label:`Spore ink ${entryPoint}`,layout:'auto',compute:{module:device.createShaderModule({code}),entryPoint}}))));
  return pipelines.get(device);
}

// Coordinate transforms and tile binning are geometry only. Winding, coverage, clipping and alpha blending run on device.
export function packInkBatch(batch,width,height,region){
  const sx=width/region.w,sy=height/region.h;
  const points=[],records=[],boxes=[];
  const add=polygon=>{
    if(!polygon||polygon.length<3)return;
    const first=points.length/2,box=[Infinity,Infinity,-Infinity,-Infinity];
    for(const p of polygon){const x=(p[0]-region.x)*sx,y=(p[1]-region.y)*sy;points.push(x,y);box[0]=Math.min(box[0],x);box[1]=Math.min(box[1],y);box[2]=Math.max(box[2],x);box[3]=Math.max(box[3],y);}
    boxes.push(box);records.push([box,first,points.length/2]);
  };
  for(const p of batch.outlines)add(p);
  const inkEnd=records.length;
  if(!inkEnd)return null;
  add(batch.clip);const clipEnd=records.length;
  for(const p of batch.clipRegions??[])add(p);const regionEnd=records.length;
  for(const p of batch.exclude??[])add(p);
  if(!Number.isFinite(batch.opacity)||batch.opacity<=0)return null;
  const extent=[Infinity,Infinity,-Infinity,-Infinity];
  for(let i=0;i<inkEnd;i++){const b=boxes[i];extent[0]=Math.min(extent[0],b[0]);extent[1]=Math.min(extent[1],b[1]);extent[2]=Math.max(extent[2],b[2]);extent[3]=Math.max(extent[3],b[3]);}
  const x0=Math.max(0,Math.floor(extent[0])),y0=Math.max(0,Math.floor(extent[1]));
  const rw=Math.min(width,Math.ceil(extent[2]))-x0,rh=Math.min(height,Math.ceil(extent[3]))-y0;
  if(rw<=0||rh<=0)return null;
  const cols=Math.ceil(rw/8),rows=Math.ceil(rh/8),bins=Array.from({length:cols*rows},()=>[]);
  for(let i=0;i<inkEnd;i++){
    const [a,b,c,d]=boxes[i];
    const x1=Math.max(0,Math.floor((a-x0)/8)),y1=Math.max(0,Math.floor((b-y0)/8));
    const x2=Math.min(cols-1,Math.floor((c-x0)/8)),y2=Math.min(rows-1,Math.floor((d-y0)/8));
    for(let y=y1;y<=y2;y++)for(let x=x1;x<=x2;x++)bins[y*cols+x].push(i);
  }
  const tiles=new Uint32Array(2*bins.length+bins.reduce((n,b)=>n+b.length,0));let at=2*bins.length;
  bins.forEach((b,i)=>{tiles[2*i]=at;tiles.set(b,at);at+=b.length;tiles[2*i+1]=at;});
  const poly=new ArrayBuffer(32*records.length),U=new Uint32Array(poly),F=new Float32Array(poly);
  records.forEach(([b,a,z],i)=>{F.set(b,i*8);U.set([a,z],i*8+4);});
  const uni=new ArrayBuffer(48);new Uint32Array(uni).set([width,height,x0,y0,rw,rh,cols,inkEnd,clipEnd,regionEnd,records.length]);new Float32Array(uni)[11]=batch.opacity;
  return {uni,poly,points:Float32Array.from(points),tiles,cols,rows};
}

export async function createNativeInkGpu(device,{width,height,paper,contact,labels=null,region={x:0,y:0,w:1200,h:1000},present=true}){
  const [raster,background]=await pipelinesFor(device),pitchBytes=Math.ceil(width*4/256)*256;
  const buffer=(size,usage)=>device.createBuffer({size,usage});
  const masks=[0,1].map(()=>buffer(width*height*4,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC|GPUBufferUsage.COPY_DST));
  const out=buffer(pitchBytes*height,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC);
  const texture=source=>{
    const size={width:source?.width??1,height:source?.height??1};
    const t=device.createTexture({size,format:'rgba8unorm',usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST|GPUTextureUsage.RENDER_ATTACHMENT});
    if(source)device.queue.copyExternalImageToTexture({source},{texture:t},size);
    return t;
  };
  const textures=[paper,contact,labels].map(texture),views=textures.map(t=>t.createView());
  const sampler=device.createSampler({minFilter:'linear',magFilter:'linear'});
  const bgUniform=buffer(32,GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST);
  const bgGroups=masks.map(mask=>device.createBindGroup({layout:background.getBindGroupLayout(0),entries:[bgUniform,mask,...views,sampler,out].map((v,binding)=>({binding,resource:binding<2||binding===6?{buffer:v}:v}))}));
  const ctx=present?new OffscreenCanvas(width,height).getContext('webgpu'):null;
  ctx?.configure({device,format:'rgba8unorm',usage:GPUTextureUsage.COPY_DST|GPUTextureUsage.RENDER_ATTACHMENT,alphaMode:'opaque'});
  const retired=new Set();
  const submit=(enc,temp=[])=>{
    device.queue.submit([enc.finish()]);
    if(temp.length){
      const done=device.queue.onSubmittedWorkDone().finally(()=>{temp.forEach(b=>b.destroy());retired.delete(done);});
      retired.add(done);done.catch(()=>{});
    }
  };
  const uploaded=(data,usage,temp)=>{const b=buffer(data.byteLength,usage|GPUBufferUsage.COPY_DST);temp.push(b);device.queue.writeBuffer(b,0,data);return b;};
  function draw(enc,batches,mask,temp){
    for(const b of batches){
      const p=packInkBatch(b,width,height,region);if(!p)continue;
      const stages=[uploaded(p.uni,GPUBufferUsage.UNIFORM,temp),...[p.points,p.poly,p.tiles].map(a=>uploaded(a,GPUBufferUsage.STORAGE,temp)),masks[mask]];
      const pass=enc.beginComputePass();pass.setPipeline(raster);
      pass.setBindGroup(0,device.createBindGroup({layout:raster.getBindGroupLayout(0),entries:stages.map((buffer,binding)=>({binding,resource:{buffer}}))}));
      pass.dispatchWorkgroups(p.cols,p.rows);pass.end();
    }
  }
  function compose(enc,mask,withLabels){
    const raw=new ArrayBuffer(32);new Uint32Array(raw).set([width,height,pitchBytes/4,withLabels&&labels?1:0]);new Float32Array(raw).set([region.x,region.y,region.w,region.h],4);
    device.queue.writeBuffer(bgUniform,0,raw);
    const pass=enc.beginComputePass();pass.setPipeline(background);pass.setBindGroup(0,bgGroups[mask]);pass.dispatchWorkgroups(Math.ceil(width/8),Math.ceil(height/8));pass.end();
  }
  return {
    out,pitchBytes,
    commit(batches){if(!batches.length)return;const enc=device.createCommandEncoder(),temp=[];draw(enc,batches,0,temp);submit(enc,temp);},
    frame(batches=[]){
      const enc=device.createCommandEncoder(),temp=[];let mask=0;
      if(batches.length){enc.copyBufferToBuffer(masks[0],0,masks[1],0,width*height*4);mask=1;draw(enc,batches,mask,temp);}
      compose(enc,mask,true);
      enc.copyBufferToTexture({buffer:out,bytesPerRow:pitchBytes,rowsPerImage:height},{texture:ctx.getCurrentTexture()},{width,height});
      submit(enc,temp);return ctx.canvas.transferToImageBitmap();
    },
    finish(){const enc=device.createCommandEncoder();compose(enc,0,false);submit(enc);},
    async close(){try{await device.queue.onSubmittedWorkDone();await Promise.all(retired);}finally{ctx?.unconfigure();for(const b of [...masks,out,bgUniform,...textures])b.destroy();}}
  };
}
