import { dispatch1D } from './dispatch-1d.mjs';

const PLANES = `
struct Rect { box: vec4<u32>, info: vec4<u32> }
@group(0) @binding(0) var<storage, read_write> W: array<f32>;
@group(0) @binding(1) var<storage, read_write> S: array<f32>;
@group(0) @binding(2) var<storage, read_write> M: array<u32>;
@group(0) @binding(3) var<storage, read_write> E: array<u32>;
@group(0) @binding(4) var<storage, read_write> G: array<f32>;
@group(0) @binding(5) var<storage, read_write> P: array<f32>;
@group(0) @binding(6) var<storage, read_write> D: array<f32>;
@group(0) @binding(7) var<storage, read> rects: array<Rect>;
`;

// Read disjoint rectangles in the original W/S/M/ever/G/P/D layout.
const SOURCE = PLANES + `
@group(0) @binding(8) var<storage, read_write> packed: array<f32>;
fn rectangle(cell: u32) -> u32 {
  var lo=0u;var hi=arrayLength(&rects);
  loop { if(lo+1u>=hi){break;}let mid=(lo+hi)/2u;if(rects[mid].info.x<=cell){lo=mid;}else{hi=mid;} }
  return lo;
}
@compute @workgroup_size(256)
fn pack(@builtin(global_invocation_id) id: vec3<u32>) {
  let last=rects[arrayLength(&rects)-1u];
  if(id.x>=last.info.x+last.box.z*last.box.w){return;}
  let r=rects[rectangle(id.x)];let a=r.box.z*r.box.w;let j=id.x-r.info.x;
  let i=(r.box.y+j/r.box.z)*r.info.y+r.box.x+j%r.box.z;
  let K=r.info.w&0xffu;let mask=r.info.w>>8u;let nAct=countOneBits(mask);let at=r.info.x*(4u+3u*nAct)+j;
  packed[at]=W[i];packed[at+a]=S[i];packed[at+2u*a]=f32(M[i]);packed[at+3u*a]=f32(E[i]);
  var s=0u;
  for(var k=0u;k<K;k++){
    if(((mask>>k)&1u)==0u){continue;}
    let q=k*r.info.z+i;
    packed[at+(4u+s)*a]=G[q];packed[at+(4u+nAct+s)*a]=P[q];packed[at+(4u+2u*nAct+s)*a]=D[q];
    s=s+1u;
  }
}`;

// Tracers never flow or fix: section contact writes G and D, P stays zero.
// One f32 addition therefore has the same rounding as the borrowed film.
// Workgroup storage starts at zero, including the partial last word.
const ADMISSION = PLANES + `
@group(0) @binding(8) var<storage, read_write> answer: array<atomic<u32>>;
var<workgroup> hits: array<atomic<u32>,8>;
@compute @workgroup_size(256)
fn take(@builtin(workgroup_id) group: vec3<u32>, @builtin(num_workgroups) groups: vec3<u32>,
        @builtin(local_invocation_index) lane: u32) {
  let first = (group.y * groups.x + group.x) * 256u;
  let r = rects[0];
  let area = r.box.z * r.box.w;
  let cell = first + lane;
  let kind = r.info.w;
  let crop = rects[1].box;
  if (cell < area) {
    let xy = r.box.xy + vec2<u32>(cell % r.box.z, cell / r.box.z);
    let i = xy.y * r.info.y + xy.x;
    let film = G[i] + P[i] + D[i];
    W[i] = 0.0; S[i] = 0.0; M[i] = 0u; E[i] = 0u;
    G[i] = 0.0; P[i] = 0.0; D[i] = 0.0;
    if (kind == 0u) { atomicStore(&answer[cell],bitcast<u32>(film)); }
    else if (film > 1e-12 && all(xy >= crop.xy) && all(xy - crop.xy < crop.zw)) {
      if (kind == 2u) { atomicStore(&hits[0],1u); }
      else { atomicOr(&hits[lane >> 5u], 1u << (lane & 31u)); }
    }
  }
  workgroupBarrier();
  if (kind == 2u && lane == 0u && atomicLoad(&hits[0]) != 0u) {
    atomicStore(&answer[0],1u);
  }
  if (kind == 1u && lane < 8u && first + lane * 32u < area) {
    atomicStore(&answer[(first >> 5u) + lane],atomicLoad(&hits[lane]));
  }
}`;

function popcount(mask, K) {
  let n = 0;
  for (let k = 0; k < K; k++) if ((mask >>> k) & 1) n++;
  return n;
}

export class RectTransfer {
  constructor(device) {
    this.device=device;
    const module=device.createShaderModule({code:SOURCE});
    this.pipelines=Object.fromEntries(['pack'].map(entryPoint=>[entryPoint,device.createComputePipeline({label:`rect-${entryPoint}`,layout:'auto',compute:{module,entryPoint}})]));
  }
  buffer(key,bytes,usage) {
    if(!this[key]||this[key].size<bytes){this[key]?.destroy();this[key]=this.device.createBuffer({size:Math.max(32,Math.ceil(bytes*1.5/4)*4),usage});}
    return this[key];
  }
  async takeAdmission(sheet,rect,crop,any) {
    if (sheet.K !== 1) throw Error('Admission requires a single tracer pigment');
    const d = this.device, area = rect[2]*rect[3];
    const bytes = (any ? 1 : crop ? Math.ceil(area/32) : area)*4;
    this.pipelines.take ??= d.createComputePipeline({label:'admission',layout:'auto',
      compute:{module:d.createShaderModule({code:ADMISSION}),entryPoint:'take'}});
    const meta = new Uint32Array([...rect,0,sheet.w,sheet.n,any?2:crop?1:0,...(crop??rect),0,0,0,0]);
    const encoder = this.encodeRectangles(sheet,meta,bytes,'take',area,any);
    return this.map(encoder,bytes,crop ? Uint32Array : Float32Array);
  }
  async read(sheet,rects,mask = ((1<<sheet.K)-1)>>>0) {
    const meta=new Uint32Array(rects.length*8),validMask=(mask&((1<<sheet.K)-1))>>>0;
    const planes=4+3*popcount(validMask,sheet.K),packedInfo=((validMask<<8)|(sheet.K&0xff))>>>0;
    let area=0;
    rects.forEach((r,q)=>{meta.set([...r,area,sheet.w,sheet.n,packedInfo],q*8);area+=r[2]*r[3];});
    const bytes=area*planes*4;
    const encoder = this.encodeRectangles(sheet,meta,bytes,'pack',area);
    return this.map(encoder,bytes,Float32Array);
  }
  encodeRectangles(sheet,meta,bytes,name,area,clear=false) {
    const d=this.device;
    const descriptors=this.buffer('descriptors',meta.byteLength,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST);
    const packed=this.buffer('packed',bytes,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC|GPUBufferUsage.COPY_DST);
    d.queue.writeBuffer(descriptors,0,meta);
    const pipeline=this.pipelines[name],buffers=[sheet.b.W,sheet.b.S,sheet.b.M,sheet.b.EVER,sheet.b.G,sheet.b.P,sheet.b.D,descriptors,packed];
    const group=d.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:buffers.map((buffer,binding)=>({binding,resource:{buffer,...(binding===7?{size:meta.byteLength}:{})}}))});
    const encoder=d.createCommandEncoder();
    if (clear) encoder.clearBuffer(packed,0,bytes);
    const pass=encoder.beginComputePass();
    pass.setPipeline(pipeline);pass.setBindGroup(0,group);
    if (name==='take') dispatch1D(pass,area,256);
    else pass.dispatchWorkgroups(Math.ceil(area/256));
    pass.end();
    return encoder;
  }
  async map(encoder,bytes,Type) {
    const {packed,device:d}=this;
    const rb=this.buffer('readback',bytes,GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST);
    encoder.copyBufferToBuffer(packed,0,rb,0,bytes);d.queue.submit([encoder.finish()]);
    await rb.mapAsync(GPUMapMode.READ,0,bytes);
    try{return new Type(rb.getMappedRange(0,bytes).slice(0));}finally{rb.unmap();}
  }
  destroy(){for(const key of ['descriptors','packed','readback'])this[key]?.destroy();}
}
