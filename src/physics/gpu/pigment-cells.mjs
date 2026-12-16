// A dry deposit on one pigment's D at listed cells (unique), one value a cell: added (graphite.mjs pencilDraw) or laid
// over what is there, the larger kept (keep_max: a drawn vector, lay-vectors-sheet.mjs).
const SOURCE = `
@group(0) @binding(2) var<storage, read_write> D: array<f32>;
@group(0) @binding(3) var<storage, read> cells: array<u32>;
@group(0) @binding(4) var<storage, read> values: array<f32>;
@group(0) @binding(5) var<uniform> shape: vec4<u32>;
@compute @workgroup_size(256)
fn add(@builtin(global_invocation_id) id: vec3<u32>) {
  let j=id.x;if(j>=arrayLength(&cells)){return;}
  let p=shape.x*shape.y+cells[j];
  D[p]=D[p]+values[j];
}
@compute @workgroup_size(256)
fn keep_max(@builtin(global_invocation_id) id: vec3<u32>) {
  let j=id.x;if(j>=arrayLength(&cells)){return;}
  let p=shape.x*shape.y+cells[j];
  D[p]=max(D[p],values[j]);
}`;

export class PigmentCells {
  constructor(device) {
    this.device=device;
    const module=device.createShaderModule({code:SOURCE});
    this.pipelines=Object.fromEntries(['add','keep_max'].map(entryPoint=>[entryPoint,device.createComputePipeline({label:`pigment-${entryPoint}`,layout:'auto',compute:{module,entryPoint}})]));
  }
  buffer(key,bytes,usage) {
    if(!this[key]||this[key].size<bytes){this[key]?.destroy();this[key]=this.device.createBuffer({size:Math.max(16,Math.ceil(bytes*1.5/4)*4),usage});}
    return this[key];
  }
  /** An encoder that adds `values` to (or, `max`, keeps the larger of them and) pigment k's D at `cells`. */
  add(sheet,k,cells,values,max=false) {
    const d=this.device,usage=GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST;
    const indices=this.buffer('indices',cells.byteLength,usage),packed=this.buffer('packed',values.byteLength,usage);
    const shape=this.buffer('shape',16,GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST);
    d.queue.writeBuffer(indices,0,cells);d.queue.writeBuffer(packed,0,values);d.queue.writeBuffer(shape,0,new Uint32Array([sheet.n,k,0,0]));
    const pipeline=this.pipelines[max?'keep_max':'add'];
    const entries=[[2,sheet.b.D],[3,indices,cells.byteLength],[4,packed],[5,shape]].map(([binding,buffer,size])=>({binding,resource:{buffer,...(size?{size}:{})}}));
    const encoder=d.createCommandEncoder(),pass=encoder.beginComputePass();
    pass.setPipeline(pipeline);pass.setBindGroup(0,d.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries}));
    pass.dispatchWorkgroups(Math.ceil(cells.length/256));pass.end();
    return encoder;
  }
  destroy(){for(const key of ['indices','packed','shape'])this[key]?.destroy();}
}
