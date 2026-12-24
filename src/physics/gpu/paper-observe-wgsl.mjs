// Measurement only. Keep water as IEEE words (including subnormals) and compare S/cap without a rounded f32 division.
export const PAPER_REDUCE = /* wgsl */ `
struct Obs { water:u32, pore:u32, cap:u32, moist:u32, invalid:u32, xlo:u32, xhi:u32, ylo:u32, yhi:u32 }
struct Part { lo:u32, hi:u32, power:i32 }
struct Product { low:u32, mid:u32, high:u32, power:i32 }
@group(0) @binding(0) var<storage,read> W:array<u32>;
@group(0) @binding(1) var<storage,read> S:array<u32>;
@group(0) @binding(2) var<storage,read> paper:array<vec4<u32>>;
@group(0) @binding(3) var<storage,read> cells:array<u32>;
@group(0) @binding(4) var<storage,read_write> groups:array<Obs>;
@group(0) @binding(5) var<uniform> count:vec4<u32>;
@group(0) @binding(6) var<storage,read_write> output:array<u32>;
var<workgroup> localObs:array<Obs,256>;
fn zero()->Obs { return Obs(0u,0u,0x3f800000u,0u,0u,0u,0u,0u,0u); }
fn positive(b:u32)->u32 { return select(b,0u,(b&0x80000000u)!=0u); }
fn exponent(b:u32)->u32 { return (b>>23u)&255u; }
fn fraction(b:u32)->u32 { return b&0x7fffffu; }
fn floatPart(b:u32)->Part {
  let e=exponent(b);
  return Part(fraction(b)|select(0x800000u,0u,e==0u),0u,select(i32(e)-150,-149,e==0u));
}
fn capPart(b:u32)->Part {
  // Math.max(1e-8, cap) uses the *binary64* 1e-8, not the adjacent f32 literal.
  if(positive(b)<0x322bcc78u){return Part(0xe2308c3au,0x15798eu,-79);}
  return floatPart(b);
}
fn mul32(a:u32,b:u32)->vec2u {
  let l=a&65535u;let h=a>>16u;let m=b&65535u;let n=b>>16u;
  let t=l*m;let u=h*m+(t>>16u);let v=l*n+(u&65535u);
  return vec2u((t&65535u)|(v<<16u),h*n+(u>>16u)+(v>>16u));
}
fn product(a:Part,b:Part)->Product {
  let p=mul32(a.lo,b.lo);let q=mul32(a.lo,b.hi);
  var low=p.x;var mid=p.y+q.x;var high=q.y+select(0u,1u,mid<p.y);
  var power=a.power+b.power;
  if(high==0u){
    if(mid==0u){if(low==0u){return Product(0u,0u,0u,-10000);} high=low;mid=0u;low=0u;power-=64;}
    else{high=mid;mid=low;low=0u;power-=32;}
  }
  let lz=countLeadingZeros(high);
  if(lz>0u){high=(high<<lz)|(mid>>(32u-lz));mid=(mid<<lz)|(low>>(32u-lz));low=low<<lz;power-=i32(lz);}
  return Product(low,mid,high,power);
}
fn compare(a:Product,b:Product)->i32 {
  if(a.power!=b.power){return select(-1,1,a.power>b.power);}
  if(a.high!=b.high){return select(-1,1,a.high>b.high);}
  if(a.mid!=b.mid){return select(-1,1,a.mid>b.mid);}
  return select(select(-1,1,a.low>b.low),0,a.low==b.low);
}
fn greater(a:Obs,b:Obs)->bool {
  if(a.pore==0u){return false;}if(b.pore==0u){return true;}
  return compare(product(floatPart(a.pore),capPart(b.cap)),product(floatPart(b.pore),capPart(a.cap)))>0;
}
fn combine(a:Obs,b:Obs)->Obs {
  let take=greater(b,a);
  let x=a.xlo+b.xlo;let y=a.ylo+b.ylo;
  return Obs(max(a.water,b.water),select(a.pore,b.pore,take),select(a.cap,b.cap,take),a.moist+b.moist,a.invalid|b.invalid,x,a.xhi+b.xhi+select(0u,1u,x<a.xlo),y,a.yhi+b.yhi+select(0u,1u,y<a.ylo));
}
fn cell(i:u32)->Obs {
  let wb=W[i];let sb=S[i];let cb=paper[i].x;
  if(exponent(wb)==255u||exponent(sb)==255u||(exponent(cb)==255u&&fraction(cb)!=0u)){var bad=zero();bad.invalid=1u;return bad;}
  let water=positive(wb);let pore=select(positive(sb),0u,cb==0x7f800000u);
  // For finite f32 inputs, a nonexact S/cap nearest 3/5 is many binary64 ulps away from it;
  // exact 3/5 rounds to JS's 0.6. With the capacity floor, adjacent f32 S values around 6e-9
  // are also many binary64 ulps apart. Compare 5*S >= 3*cap, inclusive, without denormal arithmetic.
  var moist=water>=0x3c75c290u;
  if(!moist&&pore!=0u){
    let c=capPart(cb);let sp=floatPart(pore);
    moist=compare(product(Part(5u,0u,0),sp),product(Part(3u,0u,0),c))>=0;
  }
  return Obs(water,pore,cb,select(0u,1u,moist),0u,select(0u,i%count.z,moist),0u,select(0u,i/count.z,moist),0u);
}
fn reduce(lane:u32){
  workgroupBarrier();
  for(var stride=128u;stride>0u;stride/=2u){
    if(lane<stride){localObs[lane]=combine(localObs[lane],localObs[lane+stride]);}
    workgroupBarrier();
  }
}
@compute @workgroup_size(256)
fn reduce_cells(@builtin(global_invocation_id) id:vec3u,@builtin(local_invocation_index) lane:u32,@builtin(workgroup_id) group:vec3u){
  localObs[lane]=zero();if(id.x<count.x){localObs[lane]=cell(cells[id.x]);}
  reduce(lane);if(lane==0u){groups[group.x]=localObs[0];}
}
@compute @workgroup_size(256)
fn reduce_groups(@builtin(local_invocation_index) lane:u32){
  var mine=zero();for(var i=lane;i<count.y;i+=256u){mine=combine(mine,groups[i]);}
  localObs[lane]=mine;reduce(lane);
  if(lane==0u){let a=localObs[0];output[0]=a.water;output[1]=a.pore;output[2]=a.cap;output[3]=a.moist;output[4]=a.invalid;output[5]=0u;output[6]=0u;output[7]=a.xlo;output[8]=a.xhi;output[9]=a.ylo;output[10]=a.yhi;}
}`;

// Two exact order statistics, in four radix passes. Histograms and ranks stay on device;
// only the winning IEEE words are exported. A missing rank represents an out-of-reach zero.
export const PAPER_ORDER = /* wgsl */ `
@group(0) @binding(0) var<storage,read> W:array<u32>;
@group(0) @binding(3) var<storage,read> cells:array<u32>;
@group(0) @binding(5) var<uniform> count:vec4<u32>;
@group(0) @binding(6) var<storage,read_write> output:array<u32>;
@group(0) @binding(7) var<storage,read_write> hist:array<atomic<u32>,512>;
@group(0) @binding(8) var<storage,read_write> state:array<u32,4>;
@group(0) @binding(9) var<uniform> config:vec4<u32>;
var<workgroup> localHist:array<atomic<u32>,512>;
fn key(bits:u32)->u32 {return bits^select(0x80000000u,0xffffffffu,(bits&0x80000000u)!=0u);}
@compute @workgroup_size(256)
fn count_digit(@builtin(global_invocation_id) id:vec3u,@builtin(local_invocation_index) lane:u32){
  atomicStore(&localHist[lane],0u);atomicStore(&localHist[lane+256u],0u);workgroupBarrier();
  let shift=config.y;
  if(id.x<count.x){
    let k=key(W[cells[id.x]]);let prefix=select(k&(~0u<<(shift+8u)),0u,shift==24u);
    let digit=(k>>shift)&255u;
    if(state[2]!=0xffffffffu&&prefix==state[0]){atomicAdd(&localHist[digit],1u);}
    if(state[3]!=0xffffffffu&&prefix==state[1]){atomicAdd(&localHist[256u+digit],1u);}
  }
  workgroupBarrier();let a=atomicLoad(&localHist[lane]);let b=atomicLoad(&localHist[lane+256u]);
  if(a!=0u){atomicAdd(&hist[lane],a);}if(b!=0u){atomicAdd(&hist[lane+256u],b);}
}
@compute @workgroup_size(2)
fn choose(@builtin(local_invocation_index) stat:u32){
  // every count is taken out as it is read, so the next round, and the next reading, starts from nothing
  var rank=state[2u+stat];var found=rank==0xffffffffu;
  for(var digit=0u;digit<256u;digit++){
    let n=atomicExchange(&hist[256u*stat+digit],0u);
    if(found){continue;}
    if(rank<n){state[stat]|=digit<<config.y;state[2u+stat]=rank;found=true;continue;}
    rank-=n;
  }
  if(!found){state[2u+stat]=0xfffffffeu;}
}
@compute @workgroup_size(2)
fn export_ranks(@builtin(local_invocation_index) stat:u32){
  let k=state[stat];output[5u+stat]=select(k^select(0xffffffffu,0x80000000u,(k&0x80000000u)!=0u),0u,state[2u+stat]==0xffffffffu);
  if(stat==0u&&(state[2]==0xfffffffeu||state[3]==0xfffffffeu)){output[4]=1u;}
}`;
