// Compact GPU-side per-stroke brush state receipts.
// Appends one (waterMass, pigmentMass[0..K-1]) summary per stroke into an indexed GPU buffer
// using integer IEEE-754 binary64 addition and exact readbackAmount fault checking, so the host
// resolves all brush receipts in one readback after painting without per-stroke brushState stalls.

export const SH_RECEIPT_IDX = 32;
export const SH_RECEIPT_FLOOR = 33;
export const RECEIPT_NONE = 0xFFFFFFFF;
export const F32_STEP = 2 ** -23;

/** Words per compact receipt: [status, bad f32, water binary64 low/high, pigment binary64 pairs…]. */
export const receiptStride = K => 4 + 2 * K;

const FAULT_WHAT = ['', 'hair water', 'hair pigment', 'belly water', 'belly pigment'];

const floorScratch = new Float32Array(1), floorWords = new Uint32Array(floorScratch.buffer);
export function receiptFloor(capacity) {
  const exact = -F32_STEP * Math.max(1, capacity);
  floorScratch[0] = exact;
  if (floorScratch[0] < exact) floorWords[0]--; // negative f32, round toward the first accepted value
  return floorScratch[0];
}

export const RECEIPT_WGSL = String.raw`
@group(0) @binding(0) var<storage, read> BSTR: array<u32>;
@group(0) @binding(1) var<storage, read_write> RECEIPTS: array<u32>;
var<workgroup> faultOrder: array<u32,32>;
var<workgroup> faultKind: array<u32,32>;
var<workgroup> faultBits: array<u32,32>;
const NONE:u32=0xffffffffu;
// Produce the same positive binary64 sum as JS, rounding once per hair.
// Metal can reassociate floating-point TwoSum and lose several f32 ulps.
// Three extra bits below the mantissa encode guard, round, and sticky.
struct Sum { m:vec2u, exp:i32 }
fn shrJam(v:vec2u,n:u32)->vec2u {
  if(n==0u){return v;}
  if(n<32u){
    let sticky=select(0u,1u,(v.x<<(32u-n))!=0u);
    return vec2u((v.x>>n)|(v.y<<(32u-n))|sticky,v.y>>n);
  }
  if(n==32u){return vec2u(v.y|select(0u,1u,v.x!=0u),0u);}
  if(n<64u){let k=n-32u;return vec2u((v.y>>k)|select(0u,1u,((v.y<<(32u-k))|v.x)!=0u),0u);}
  return vec2u(select(0u,1u,(v.x|v.y)!=0u),0u);
}
fn addF32(a:Sum,bits:u32)->Sum {
  if(bits==0u||(bits&0x80000000u)!=0u){return a;}
  let field=(bits>>23u)&255u;
  var significand=bits&0x7fffffu;
  var exponent=i32(field)-127;
  if(field==0u){let shift=countLeadingZeros(significand)-8u;significand<<=shift;exponent=-126-i32(shift);}
  else{significand|=0x800000u;}
  let mantissa=vec2u(significand<<29u,significand>>3u);
  if((a.m.x|a.m.y)==0u){return Sum(mantissa,exponent);}
  var e=max(exponent,a.exp);
  let x=shrJam(vec2u(a.m.x<<3u,(a.m.y<<3u)|(a.m.x>>29u)),u32(e-a.exp));
  // The f32 mantissa is already aligned once the three guard bits are included.
  let y=shrJam(vec2u(0u,significand),u32(e-exponent));
  let lo=x.x+y.x;
  var v=vec2u(lo,x.y+y.y+select(0u,1u,lo<x.x));
  if(v.y>=0x1000000u){v=shrJam(v,1u);e+=1;}
  let discarded=v.x&7u;
  var m=vec2u((v.x>>3u)|(v.y<<29u),v.y>>3u);
  if(discarded>4u||(discarded==4u&&(m.x&1u)!=0u)){
    m.x+=1u;if(m.x==0u){m.y+=1u;}
    if(m.y>=0x200000u){m=vec2u((m.x>>1u)|(m.y<<31u),m.y>>1u);e+=1;}
  }
  return Sum(m,e);
}
fn encode(a:Sum)->vec2u {
  if((a.m.x|a.m.y)==0u){return vec2u(0u);}
  return vec2u(a.m.x,(a.m.y&0xfffffu)|(u32(a.exp+1023)<<20u));
}
fn invalid(bits:u32,floor:u32)->bool {
  return (bits&0x7f800000u)==0x7f800000u || ((bits&0x80000000u)!=0u && bits>floor);
}
@compute @workgroup_size(32)
fn section_receipt_append(@builtin(local_invocation_index) li:u32){
  let idx=BSTR[32];if(idx==NONE){return;}
  let lanes=BSTR[0];let k=BSTR[1];let h=BSTR[27];let stride=BSTR[29];let floor=BSTR[33];
  let base=idx*(4u+2u*k);
  var ordinal=NONE;var fault=0u;var badBits=0u;
  for(var ch=li;ch<=k;ch+=32u){
    let water=ch==0u;let off=select(3u+ch,0u,water);let belly=BSTR[h+lanes*stride+off];
    var sum=Sum(vec2u(0u),0);
    if(invalid(belly,floor)){
      let order=lanes*(k+1u)+ch;if(order<ordinal){ordinal=order;fault=select(4u,3u,water);badBits=belly;}
    }else{sum=addF32(sum,belly);}
    for(var j=0u;j<lanes;j++){
      let bits=BSTR[h+j*stride+off];
      if(invalid(bits,floor)){
        let order=j*(k+1u)+ch;if(order<ordinal){ordinal=order;fault=select(2u,1u,water);badBits=bits;}
      }else{sum=addF32(sum,bits);}
    }
    let encoded=encode(sum);RECEIPTS[base+2u+2u*ch]=encoded.x;RECEIPTS[base+3u+2u*ch]=encoded.y;
  }
  faultOrder[li]=ordinal;faultKind[li]=fault;faultBits[li]=badBits;
  workgroupBarrier();
  if(li==0u){
    var winner=0u;
    for(var i=1u;i<32u;i++){if(faultOrder[i]<faultOrder[winner]){winner=i;}}
    RECEIPTS[base]=faultKind[winner];RECEIPTS[base+1u]=faultBits[winner];
  }
}`;

/** Decode one compact GPU brush receipt slot into measureBrush() format, preserving readbackAmount fault checks. */
export function decodeBrushReceipt(data, index, K, brushK = K, capacity = 0) {
  const stride = receiptStride(K), base = index * stride;
  if (base + stride > data.length) throw new RangeError(`GPU brush receipt index ${index} out of bounds (len ${data.length}, stride ${stride})`);
  const u32 = new Uint32Array(data.buffer, data.byteOffset, data.length);
  const code = u32[base];
  if (code !== 0) {
    const what = FAULT_WHAT[code] ?? 'brush state';
    const faultVal = new Float32Array(data.buffer, data.byteOffset, data.length)[base + 1];
    const floor = -F32_STEP * Math.max(1, capacity);
    throw new Error(`GPU brush readback: ${what} ${faultVal} is below zero by more than float32 rounding (${floor})`);
  }
  const values = new DataView(data.buffer, data.byteOffset + base * 4, stride * 4);
  const water = values.getFloat64(8, true);
  const pigment = Array.from({ length: brushK }, (_, k) => values.getFloat64(16 + 8*k, true));
  if (!Number.isFinite(water) || water < 0 || pigment.some(p => !Number.isFinite(p) || p < 0)) {
    throw new Error('Invalid measured brush load');
  }
  return {
    waterMass: water,
    pigmentMass: pigment,
    pigmentConcentration: pigment.map(p => (water > 0 ? p / water : 0)),
  };
}

/** CPU reference for the exact receipt words and fault order. */
export function simulateReceiptAppend(bstrF32, receiptBufF32) {
  const bstrU32 = new Uint32Array(bstrF32.buffer, bstrF32.byteOffset, bstrF32.length);
  const idx = bstrU32[SH_RECEIPT_IDX];
  if (idx === RECEIPT_NONE) return;
  const lanes=bstrU32[0], K=bstrU32[1], offH=bstrU32[27], hs=bstrU32[29];
  const floor=bstrF32[SH_RECEIPT_FLOOR], stride=receiptStride(K);
  const view=new DataView(receiptBufF32.buffer,receiptBufF32.byteOffset+idx*stride*4,stride*4);
  let ordinal=Infinity,code=0,bad=0;
  const checked=(at,order,kind)=>{
    const v=bstrF32[at];
    if(!Number.isFinite(v)||v<floor){if(order<ordinal){ordinal=order;code=kind;bad=v;}return 0;}
    return Math.max(0,v);
  };
  for(let ch=0;ch<=K;ch++){
    const off=ch===0?0:3+ch;
    let sum=checked(offH+lanes*hs+off,lanes*(K+1)+ch,ch===0?3:4);
    for(let j=0;j<lanes;j++)sum+=checked(offH+j*hs+off,j*(K+1)+ch,ch===0?1:2);
    view.setFloat64(8+8*ch,sum,true);
  }
  view.setUint32(0,code,true);view.setFloat32(4,bad,true);
}
