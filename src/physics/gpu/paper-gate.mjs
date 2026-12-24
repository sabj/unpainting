import { PAPER_REDUCE, PAPER_ORDER } from './paper-observe-wgsl.mjs';

export const PAPER_SUMMARY_BYTES = 44;
const PAGE_ROWS = 65536;

// W and S of the cells asked for, as the words they are: subnormals and signed zeros arrive untouched
const GATHER = `
@group(0) @binding(0) var<storage, read> W: array<u32>;
@group(0) @binding(1) var<storage, read> S: array<u32>;
@group(0) @binding(3) var<storage, read> cells: array<u32>;
@group(0) @binding(4) var<storage, read_write> result: array<u32>;
@group(0) @binding(5) var<uniform> count: vec4<u32>;
@compute @workgroup_size(256)
fn gather(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.x >= count.x) { return; }
  let i = cells[id.x]; result[2u * id.x] = W[i]; result[2u * id.x + 1u] = S[i];
}`;

export class PaperGate {
  receipts = [];
  receiptCount = 0;
  constructor(device) {
    this.device=device;
    this.count=device.createBuffer({size:16,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
    this.binds=new Map();
    const pipelines=(code,names)=>{
      const module=device.createShaderModule({code});
      return names.map(entryPoint=>device.createComputePipeline({label:`paper ${entryPoint}`,layout:'auto',compute:{module,entryPoint}}));
    };
    [this.reduceCells,this.reduceGroups]=pipelines(PAPER_REDUCE,['reduce_cells','reduce_groups']);
    [this.countDigit,this.choose,this.exportRanks]=pipelines(PAPER_ORDER,['count_digit','choose','export_ranks']);
    [this.gatherPipeline]=pipelines(GATHER,['gather']);
    // the shift of each of the four rounds, a byte of the float at a time
    this.radixStride=device.limits?.minUniformBufferOffsetAlignment??256;
    this.rounds=device.createBuffer({size:4*this.radixStride,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
    for(let round=0;round<4;round++)device.queue.writeBuffer(this.rounds,round*this.radixStride,Uint32Array.of(0,24-8*round,0,0));
  }
  buffer(key,bytes,usage){
    if(!this[key]||this[key].size<bytes){this[key]?.destroy();this[key]=this.device.createBuffer({size:Math.max(32,Math.ceil(bytes*1.5/4)*4),usage});}
    return this[key];
  }
  bind(pipeline,buffers,round=null){
    const key=round===null?pipeline:`${pipeline===this.countDigit?'count':'choose'}-${round}`;
    let cached=this.binds.get(key);
    if(!cached||buffers.some((buffer,i)=>buffer!==cached.buffers[i])){
      const entries=buffers.flatMap((buffer,binding)=>buffer?[{binding,resource:binding===9?{buffer,offset:round*this.radixStride,size:16}:{buffer}}]:[]);
      cached={buffers,bind:this.device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries})};
      this.binds.set(key,cached);
    }
    return cached.bind;
  }
  dispatch(pass,pipeline,buffers,groups,round=null){
    pass.setPipeline(pipeline);pass.setBindGroup(0,this.bind(pipeline,buffers,round));pass.dispatchWorkgroups(groups);
  }
  async readback(enc,output,bytes){
    const d=this.device,rb=this.buffer('rb',bytes,GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST);
    enc.copyBufferToBuffer(output,0,rb,0,bytes);d.queue.submit([enc.finish()]);await rb.mapAsync(GPUMapMode.READ,0,bytes);
    try{return new Float32Array(rb.getMappedRange(0,bytes).slice(0));}finally{rb.unmap();}
  }
  // The ranks are indices within the reached cells, or -1 for an implicit zero beyond the wet reach.
  encodeSummary(sheet,indices,ranks,given=null){
    const d=this.device,groups=Math.ceil(indices.length/256),b=sheet.b;
    const cells=given??this.buffer('cells',indices.byteLength,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST);
    const partial=this.buffer('partial',groups*36,GPUBufferUsage.STORAGE);
    const output=this.buffer('output',PAPER_SUMMARY_BYTES,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC|GPUBufferUsage.COPY_DST);
    if(!given)d.queue.writeBuffer(cells,0,indices);
    d.queue.writeBuffer(this.count,0,Uint32Array.of(indices.length,groups,sheet.w,0));
    // One pass: a pass of its own for each of the ten dispatches, with a clear between, took more time than the reading.
    const enc=d.createCommandEncoder(),pass=enc.beginComputePass();
    this.dispatch(pass,this.reduceCells,[b.W,b.S,b.PAPER,cells,partial,this.count],groups);
    this.dispatch(pass,this.reduceGroups,[null,null,null,null,partial,this.count,output],1);
    if(ranks){
      const hist=this.buffer('hist',2048,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST);
      const state=this.buffer('rankState',16,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST);
      d.queue.writeBuffer(state,0,Uint32Array.of(0,0,...ranks));
      for(let round=0;round<4;round++){
        this.dispatch(pass,this.countDigit,[b.W,null,null,cells,null,this.count,null,hist,state,this.rounds],groups,round);
        this.dispatch(pass,this.choose,[null,null,null,null,null,null,null,hist,state,this.rounds],1,round);
      }
      this.dispatch(pass,this.exportRanks,[null,null,null,null,null,null,output,null,state],1);
    }
    pass.end();
    return {enc,output};
  }
  read(sheet,indices,ranks=null){
    const {enc,output}=this.encodeSummary(sheet,indices,ranks);
    return this.readback(enc,output,PAPER_SUMMARY_BYTES);
  }
  /** The same of every cell of the sheet, whose numbers stay here: a list made and sent for each question took far longer than the answer. */
  readSheet(sheet){
    const n=sheet.n;
    if(this.everyN!==n){
      this.every?.destroy();this.every=this.device.createBuffer({size:n*4,usage:GPUBufferUsage.STORAGE,mappedAtCreation:true});this.everyN=n;
      const all=new Uint32Array(this.every.getMappedRange());for(let i=0;i<n;i++)all[i]=i;this.every.unmap();
    }
    const {enc,output}=this.encodeSummary(sheet,{length:n},null,this.every);
    return this.readback(enc,output,PAPER_SUMMARY_BYTES);
  }
  /** Measure all groups at the same sheet instant with one map of the compact records. */
  async readMany(sheet,queries){
    const bytes=queries.length*PAPER_SUMMARY_BYTES;
    if(!bytes)return new Uint32Array(0);
    const rb=this.buffer('rb',bytes,GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST);
    this.copySummaries(sheet,queries,rb,0);
    await rb.mapAsync(GPUMapMode.READ,0,bytes);
    try{return new Uint32Array(rb.getMappedRange(0,bytes).slice(0));}finally{rb.unmap();}
  }
  // Each submit consumes its uploads and copies its answer before the next
  // group or the next stroke can reuse those buffers.
  copySummaries(sheet,queries,buffer,first){
    const d=this.device;
    const largest=queries.reduce((n,q)=>Math.max(n,q.indices.length),0);
    this.buffer('cells',largest*4,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST);
    this.buffer('partial',Math.ceil(largest/256)*36,GPUBufferUsage.STORAGE);
    for(const [i,{indices,ranks}] of queries.entries()){
      const {enc,output}=this.encodeSummary(sheet,indices,ranks);
      enc.copyBufferToBuffer(output,0,buffer,(first+i)*PAPER_SUMMARY_BYTES,PAPER_SUMMARY_BYTES);
      d.queue.submit([enc.finish()]);
    }
  }
  // A paper receipt describes the instant before its stroke. Its only reader
  // is the command log at a checkpoint. Live gates still use read or readMany.
  record(sheet,queries,first){
    if(first!==this.receiptCount)throw Error('Paper receipt order changed');
    for(let i=0;i<queries.length;){
      const offset=this.receiptCount%PAGE_ROWS;
      if(!offset)this.receipts.push(this.device.createBuffer({
        size:PAGE_ROWS*PAPER_SUMMARY_BYTES,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ}));
      const n=Math.min(queries.length-i,PAGE_ROWS-offset);
      this.copySummaries(sheet,queries.slice(i,i+n),this.receipts.at(-1),offset);
      this.receiptCount+=n;
      i+=n;
    }
  }
  async readReceipts(out){
    if(out.byteLength!==this.receiptCount*PAPER_SUMMARY_BYTES)throw Error('Paper receipt count mismatch');
    let offset=0;
    try{
      for(const page of this.receipts){
        const bytes=Math.min(page.size,out.byteLength-offset);
        await page.mapAsync(GPUMapMode.READ,0,bytes);
        try{out.set(new Uint32Array(page.getMappedRange(0,bytes)),offset/4);}
        finally{page.unmap();}
        offset+=bytes;
      }
      if(offset!==out.byteLength)throw Error('Incomplete GPU paper receipts');
    }finally{this.clearReceipts();}
  }
  clearReceipts(){for(const p of this.receipts)p.destroy();this.receipts.length=0;this.receiptCount=0;}
  /** Explicit physical [W, S] copy for tools that need per-cell state, not for a gate observation. */
  gather(sheet,indices){
    const d=this.device,groups=Math.ceil(indices.length/256),bytes=indices.length*8;
    const cells=this.buffer('cells',indices.byteLength,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST);
    const output=this.buffer('output',bytes,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC|GPUBufferUsage.COPY_DST);
    d.queue.writeBuffer(cells,0,indices);d.queue.writeBuffer(this.count,0,Uint32Array.of(indices.length,0,0,0));
    const enc=d.createCommandEncoder(),pass=enc.beginComputePass();this.dispatch(pass,this.gatherPipeline,[sheet.b.W,sheet.b.S,null,cells,output,this.count],groups);pass.end();
    return this.readback(enc,output,bytes);
  }
  destroy(){this.clearReceipts();for(const key of ['every','cells','partial','output','rb','count','hist','rankState','rounds'])this[key]?.destroy();}
}
