// Exact IEEE-754 binary64 WGSL implementation of src/physics/fibre-throat.mjs.
// Uses pure u32/i32 integer binary64 arithmetic (no native f64, no reassociated f32 TwoSum)
// so streak walks, sequential zscore sums, ranking, normalization, and ties match CPU fibreThroat bit-for-bit.

export const FIBRE_THROAT_BINS = 4096;
export const FIBRE_THROAT_STATE_WORDS = 32;
export const FIBRE_THROAT_CHUNK_SIZE = 262144;

export const FIBRE_THROAT_WGSL = /* wgsl */ `
struct ThroatUniforms {
  w: u32,
  h: u32,
  n: u32,
  r: u32,
  numWg: u32,
  chunkStart: u32,
  chunkEnd: u32,
  paperInit: u32,
}

@group(0) @binding(0) var<uniform> tu: ThroatUniforms;
@group(0) @binding(1) var<storage, read> src0: array<u32>;
@group(0) @binding(2) var<storage, read> src1: array<u32>;
@group(0) @binding(3) var<storage, read> src2: array<u32>;
@group(0) @binding(4) var<storage, read_write> dst0: array<u32>;
@group(0) @binding(5) var<storage, read_write> stateBuf: array<u32>;
@group(0) @binding(6) var<storage, read_write> wgBuf: array<u32>;
@group(0) @binding(7) var<storage, read_write> histBuf: array<atomic<u32>>;

const F64_ZERO: vec2<u32> = vec2<u32>(0u, 0u);
const F64_HALF: vec2<u32> = vec2<u32>(0u, 0x3fe00000u);
// Exact binary64 bits of (4096 - 1e-6) = 4095.999999
const F64_BINS_M_EPS: vec2<u32> = vec2<u32>(0xffde7211u, 0x40afffffu);
const F64_QNAN: vec2<u32> = vec2<u32>(0u, 0x7ff80000u);

const ST_MF_LO: u32 = 0u;
const ST_MF_HI: u32 = 1u;
const ST_VF_LO: u32 = 2u;
const ST_VF_HI: u32 = 3u;
const ST_MP_LO: u32 = 4u;
const ST_MP_HI: u32 = 5u;
const ST_VP_LO: u32 = 6u;
const ST_VP_HI: u32 = 7u;
const ST_SDF_LO: u32 = 8u;
const ST_SDF_HI: u32 = 9u;
const ST_SDP_LO: u32 = 10u;
const ST_SDP_HI: u32 = 11u;
const ST_HAS_SDF: u32 = 12u;
const ST_HAS_SDP: u32 = 13u;
const ST_LO_LO: u32 = 14u;
const ST_LO_HI: u32 = 15u;
const ST_HI_LO: u32 = 16u;
const ST_HI_HI: u32 = 17u;
const ST_K_LO: u32 = 18u;
const ST_K_HI: u32 = 19u;
const ST_VALID: u32 = 20u;

// ---- 64-bit unsigned integer helpers (shift counts strictly < 32) ----

fn add64(a: vec2<u32>, b: vec2<u32>) -> vec2<u32> {
  let lo = a.x + b.x;
  return vec2<u32>(lo, a.y + b.y + select(0u, 1u, lo < a.x));
}

fn sub64(a: vec2<u32>, b: vec2<u32>) -> vec2<u32> {
  let lo = a.x - b.x;
  return vec2<u32>(lo, a.y - b.y - select(0u, 1u, a.x < b.x));
}

fn lt64(a: vec2<u32>, b: vec2<u32>) -> bool {
  return a.y < b.y || (a.y == b.y && a.x < b.x);
}

fn clz64(a: vec2<u32>) -> u32 {
  if (a.y != 0u) { return countLeadingZeros(a.y); }
  return 32u + countLeadingZeros(a.x);
}

fn shl64(v: vec2<u32>, n: u32) -> vec2<u32> {
  if (n == 0u) { return v; }
  if (n < 32u) { return vec2<u32>(v.x << n, (v.y << n) | (v.x >> (32u - n))); }
  if (n < 64u) { return vec2<u32>(0u, v.x << (n - 32u)); }
  return vec2<u32>(0u, 0u);
}

fn shr64(v: vec2<u32>, n: u32) -> vec2<u32> {
  if (n == 0u) { return v; }
  if (n < 32u) { return vec2<u32>((v.x >> n) | (v.y << (32u - n)), v.y >> n); }
  if (n < 64u) { return vec2<u32>(v.y >> (n - 32u), 0u); }
  return vec2<u32>(0u, 0u);
}

fn shr_jam64(v: vec2<u32>, n: u32) -> vec2<u32> {
  if (n == 0u) { return v; }
  if (n < 32u) {
    let sticky = select(0u, 1u, (v.x << (32u - n)) != 0u);
    return vec2<u32>((v.x >> n) | (v.y << (32u - n)) | sticky, v.y >> n);
  }
  if (n == 32u) { return vec2<u32>(v.y | select(0u, 1u, v.x != 0u), 0u); }
  if (n < 64u) {
    let k = n - 32u;
    let sticky = select(0u, 1u, ((v.y << (32u - k)) | v.x) != 0u);
    return vec2<u32>((v.y >> k) | sticky, 0u);
  }
  return vec2<u32>(select(0u, 1u, (v.x | v.y) != 0u), 0u);
}

fn mul32(a: u32, b: u32) -> vec2<u32> {
  let al = a & 0xffffu;
  let ah = a >> 16u;
  let bl = b & 0xffffu;
  let bh = b >> 16u;
  let ll = al * bl;
  let lh = al * bh;
  let hl = ah * bl;
  let hh = ah * bh;
  let mid = (ll >> 16u) + (lh & 0xffffu) + (hl & 0xffffu);
  let lo = (ll & 0xffffu) | (mid << 16u);
  let hi = hh + (lh >> 16u) + (hl >> 16u) + (mid >> 16u);
  return vec2<u32>(lo, hi);
}

// ---- IEEE-754 binary64 predicates and conversions ----

fn f64_is_nan(a: vec2<u32>) -> bool {
  let e = (a.y >> 20u) & 0x7ffu;
  return e == 0x7ffu && ((a.y & 0xfffffu) | a.x) != 0u;
}

fn f64_is_inf(a: vec2<u32>) -> bool {
  let e = (a.y >> 20u) & 0x7ffu;
  return e == 0x7ffu && ((a.y & 0xfffffu) | a.x) == 0u;
}

fn f64_is_zero(a: vec2<u32>) -> bool {
  return ((a.y & 0x7fffffffu) | a.x) == 0u;
}

fn f64_lt_zero(a: vec2<u32>) -> bool {
  return (a.y & 0x80000000u) != 0u && !f64_is_zero(a) && !f64_is_nan(a);
}

fn f64_gt_zero(a: vec2<u32>) -> bool {
  return (a.y & 0x80000000u) == 0u && !f64_is_zero(a) && !f64_is_nan(a);
}

fn f64_gt(a: vec2<u32>, b: vec2<u32>) -> bool {
  if (f64_is_nan(a) || f64_is_nan(b)) { return false; }
  if (f64_is_zero(a) && f64_is_zero(b)) { return false; }
  let sa = (a.y & 0x80000000u) != 0u;
  let sb = (b.y & 0x80000000u) != 0u;
  if (sa != sb) { return !sa; }
  let aMag = vec2<u32>(a.x, a.y & 0x7fffffffu);
  let bMag = vec2<u32>(b.x, b.y & 0x7fffffffu);
  if (!sa) { return lt64(bMag, aMag); }
  return lt64(aMag, bMag);
}

fn f64_max_zero(a: vec2<u32>) -> vec2<u32> {
  if (f64_is_nan(a)) { return F64_QNAN; }
  if ((a.y & 0x80000000u) != 0u) { return F64_ZERO; }
  return a;
}

struct F64Unpacked {
  sig: vec2<u32>,
  exp: i32,
}

fn f64_unpack_nz(a: vec2<u32>) -> F64Unpacked {
  let e = (a.y >> 20u) & 0x7ffu;
  if (e != 0u) {
    return F64Unpacked(vec2<u32>(a.x, (a.y & 0xfffffu) | 0x100000u), i32(e) - 1023);
  }
  let raw = vec2<u32>(a.x, a.y & 0xfffffu);
  let lz = clz64(raw) - 11u;
  return F64Unpacked(shl64(raw, lz), -1022 - i32(lz));
}

// Pack 56-bit normalized significand mIn (bit 55 set, bits 2..0 = GRS) with unbiased expIn.
fn f64_pack(sign: u32, expIn: i32, mIn: vec2<u32>) -> vec2<u32> {
  var exp = expIn;
  var m = mIn;
  if (exp < -1022) {
    let shift = u32(-1022 - exp);
    m = shr_jam64(m, shift);
    exp = -1023;
  }
  let grs = m.x & 7u;
  var sig = shr64(m, 3u);
  if (grs > 4u || (grs == 4u && (sig.x & 1u) != 0u)) {
    sig = add64(sig, vec2<u32>(1u, 0u));
    if (exp == -1023) {
      if (sig.y >= 0x100000u) { exp = -1022; }
    } else if (sig.y >= 0x200000u) {
      sig = shr64(sig, 1u);
      exp += 1;
    }
  }
  if (exp > 1023) { return vec2<u32>(0u, sign | 0x7ff00000u); }
  if ((sig.x | sig.y) == 0u) { return vec2<u32>(0u, sign); }
  let biased = u32(exp + 1023);
  return vec2<u32>(sig.x, sign | (biased << 20u) | (sig.y & 0xfffffu));
}

fn f32_to_f64(bits: u32) -> vec2<u32> {
  let sign = bits & 0x80000000u;
  let e = (bits >> 23u) & 0xffu;
  let frac = bits & 0x7fffffu;
  if (e == 0u) {
    if (frac == 0u) { return vec2<u32>(0u, sign); }
    let lz = countLeadingZeros(frac) - 8u;
    let mant = (frac << lz) & 0x7fffffu;
    let exp64 = u32(-126 - i32(lz) + 1023);
    return vec2<u32>(mant << 29u, sign | (exp64 << 20u) | (mant >> 3u));
  }
  if (e == 255u) {
    if (frac == 0u) { return vec2<u32>(0u, sign | 0x7ff00000u); }
    return F64_QNAN;
  }
  let exp64 = u32(i32(e) - 127 + 1023);
  return vec2<u32>(frac << 29u, sign | (exp64 << 20u) | (frac >> 3u));
}

fn f64_to_f32(a: vec2<u32>) -> u32 {
  let sign = a.y & 0x80000000u;
  let e = (a.y >> 20u) & 0x7ffu;
  let fracHi = a.y & 0xfffffu;
  if (e == 0x7ffu) {
    if ((fracHi | a.x) == 0u) { return sign | 0x7f800000u; }
    return 0x7fc00000u;
  }
  if (e == 0u) { return sign; }
  var exp = i32(e) - 1023;
  if (exp > 127) { return sign | 0x7f800000u; }
  let sig = vec2<u32>(a.x, fracHi | 0x100000u);
  if (exp >= -126) {
    var m24 = (sig.y << 3u) | (sig.x >> 29u);
    let rem = sig.x & 0x1fffffffu;
    if (rem > 0x10000000u || (rem == 0x10000000u && (m24 & 1u) != 0u)) {
      m24 += 1u;
      if (m24 >= 0x1000000u) {
        m24 >>= 1u;
        exp += 1;
      }
      if (exp > 127) { return sign | 0x7f800000u; }
    }
    return sign | (u32(exp + 127) << 23u) | (m24 & 0x7fffffu);
  }
  if (exp >= -150) {
    let shift = u32(-126 - exp) + 26u;
    let v = shr_jam64(sig, shift);
    let grs = v.x & 7u;
    var m24 = v.x >> 3u;
    if (grs > 4u || (grs == 4u && (m24 & 1u) != 0u)) { m24 += 1u; }
    if (m24 >= 0x800000u) { return sign | 0x00800000u; }
    return sign | m24;
  }
  return sign;
}

fn u32_to_f64(n: u32) -> vec2<u32> {
  if (n == 0u) { return F64_ZERO; }
  let lz = countLeadingZeros(n);
  let exp = 31 - i32(lz);
  let norm = (n << lz) & 0x7fffffffu;
  let hi = (u32(exp + 1023) << 20u) | (norm >> 11u);
  let lo = norm << 21u;
  return vec2<u32>(lo, hi);
}

// ---- Exact IEEE-754 binary64 arithmetic ----

fn f64_add(a: vec2<u32>, b: vec2<u32>) -> vec2<u32> {
  let ea = (a.y >> 20u) & 0x7ffu;
  let eb = (b.y >> 20u) & 0x7ffu;
  let sa = a.y & 0x80000000u;
  let sb = b.y & 0x80000000u;
  if (ea == 0x7ffu || eb == 0x7ffu) {
    if (f64_is_nan(a) || f64_is_nan(b)) { return F64_QNAN; }
    if (ea == 0x7ffu && eb == 0x7ffu) {
      if (sa != sb) { return F64_QNAN; }
      return a;
    }
    if (ea == 0x7ffu) { return a; }
    return b;
  }
  let aZero = f64_is_zero(a);
  let bZero = f64_is_zero(b);
  if (aZero && bZero) { return vec2<u32>(0u, sa & sb); }
  if (aZero) { return b; }
  if (bZero) { return a; }

  let ua = f64_unpack_nz(a);
  let ub = f64_unpack_nz(b);
  var e = max(ua.exp, ub.exp);
  var x = shr_jam64(shl64(ua.sig, 3u), u32(e - ua.exp));
  var y = shr_jam64(shl64(ub.sig, 3u), u32(e - ub.exp));
  if (sa == sb) {
    var v = add64(x, y);
    if (v.y >= 0x1000000u) {
      v = shr_jam64(v, 1u);
      e += 1;
    }
    return f64_pack(sa, e, v);
  }
  var outSign = sa;
  if (lt64(x, y)) {
    let tmp = x;
    x = y;
    y = tmp;
    outSign = sb;
  }
  var v = sub64(x, y);
  if ((v.x | v.y) == 0u) { return F64_ZERO; }
  let lz = clz64(v) - 8u;
  v = shl64(v, lz);
  e -= i32(lz);
  return f64_pack(outSign, e, v);
}

fn f64_sub(a: vec2<u32>, b: vec2<u32>) -> vec2<u32> {
  return f64_add(a, vec2<u32>(b.x, b.y ^ 0x80000000u));
}

// Exact binary64 product of two binary32 values (48-bit product fits in 53 bits without rounding).
fn f64_mul_f32_f32(aBits: u32, bBits: u32) -> vec2<u32> {
  let sa = aBits & 0x80000000u;
  let sb = bBits & 0x80000000u;
  let sign = sa ^ sb;
  let ea = (aBits >> 23u) & 0xffu;
  let eb = (bBits >> 23u) & 0xffu;
  let fa = aBits & 0x7fffffu;
  let fb = bBits & 0x7fffffu;
  let aNan = ea == 255u && fa != 0u;
  let bNan = eb == 255u && fb != 0u;
  if (aNan || bNan) { return F64_QNAN; }
  let aZero = ea == 0u && fa == 0u;
  let bZero = eb == 0u && fb == 0u;
  let aInf = ea == 255u;
  let bInf = eb == 255u;
  if ((aInf && bZero) || (bInf && aZero)) { return F64_QNAN; }
  if (aInf || bInf) { return vec2<u32>(0u, sign | 0x7ff00000u); }
  if (aZero || bZero) { return vec2<u32>(0u, sign); }

  var sigA = fa | 0x800000u;
  var expA = i32(ea) - 127;
  if (ea == 0u) {
    let lz = countLeadingZeros(fa) - 8u;
    sigA = fa << lz;
    expA = -126 - i32(lz);
  }
  var sigB = fb | 0x800000u;
  var expB = i32(eb) - 127;
  if (eb == 0u) {
    let lz = countLeadingZeros(fb) - 8u;
    sigB = fb << lz;
    expB = -126 - i32(lz);
  }
  let p = mul32(sigA, sigB);
  var exp = expA + expB;
  var sig: vec2<u32>;
  if ((p.y & 0x8000u) != 0u) {
    sig = shl64(p, 5u);
    exp += 1;
  } else {
    sig = shl64(p, 6u);
  }
  return vec2<u32>(sig.x, sign | (u32(exp + 1023) << 20u) | (sig.y & 0xfffffu));
}

fn f64_mul(a: vec2<u32>, b: vec2<u32>) -> vec2<u32> {
  let sign = (a.y ^ b.y) & 0x80000000u;
  let ea = (a.y >> 20u) & 0x7ffu;
  let eb = (b.y >> 20u) & 0x7ffu;
  if (f64_is_nan(a) || f64_is_nan(b)) { return F64_QNAN; }
  let aZero = f64_is_zero(a);
  let bZero = f64_is_zero(b);
  let aInf = ea == 0x7ffu;
  let bInf = eb == 0x7ffu;
  if ((aInf && bZero) || (bInf && aZero)) { return F64_QNAN; }
  if (aInf || bInf) { return vec2<u32>(0u, sign | 0x7ff00000u); }
  if (aZero || bZero) { return vec2<u32>(0u, sign); }

  let ua = f64_unpack_nz(a);
  let ub = f64_unpack_nz(b);
  let p00 = mul32(ua.sig.x, ub.sig.x);
  let p01 = mul32(ua.sig.x, ub.sig.y);
  let p10 = mul32(ua.sig.y, ub.sig.x);
  let p11 = mul32(ua.sig.y, ub.sig.y);

  let w0 = p00.x;
  let s1a = add64(vec2<u32>(p00.y, 0u), vec2<u32>(p01.x, 0u));
  let s1 = add64(s1a, vec2<u32>(p10.x, 0u));
  let w1 = s1.x;
  let s2a = add64(vec2<u32>(p01.y, 0u), vec2<u32>(p10.y, 0u));
  let s2b = add64(vec2<u32>(p11.x, 0u), vec2<u32>(s1.y, 0u));
  let s2 = add64(s2a, s2b);
  let w2 = s2.x;
  let w3 = p11.y + s2.y;

  var exp = ua.exp + ub.exp;
  var m: vec2<u32>;
  if ((w3 & 0x200u) != 0u) {
    exp += 1;
    let sticky = select(0u, 1u, ((w1 & 0x3ffffu) | w0) != 0u);
    m = vec2<u32>((w2 << 14u) | (w1 >> 18u) | sticky, (w3 << 14u) | (w2 >> 18u));
  } else {
    let sticky = select(0u, 1u, ((w1 & 0x1ffffu) | w0) != 0u);
    m = vec2<u32>((w2 << 15u) | (w1 >> 17u) | sticky, (w3 << 15u) | (w2 >> 17u));
  }
  return f64_pack(sign, exp, m);
}

fn f64_div(a: vec2<u32>, b: vec2<u32>) -> vec2<u32> {
  let sign = (a.y ^ b.y) & 0x80000000u;
  let ea = (a.y >> 20u) & 0x7ffu;
  let eb = (b.y >> 20u) & 0x7ffu;
  if (f64_is_nan(a) || f64_is_nan(b)) { return F64_QNAN; }
  let aZero = f64_is_zero(a);
  let bZero = f64_is_zero(b);
  let aInf = ea == 0x7ffu;
  let bInf = eb == 0x7ffu;
  if ((aInf && bInf) || (aZero && bZero)) { return F64_QNAN; }
  if (aInf || bZero) { return vec2<u32>(0u, sign | 0x7ff00000u); }
  if (aZero || bInf) { return vec2<u32>(0u, sign); }

  let ua = f64_unpack_nz(a);
  let ub = f64_unpack_nz(b);
  var rem = ua.sig;
  let den = ub.sig;
  var exp = ua.exp - ub.exp;
  if (lt64(rem, den)) {
    rem = shl64(rem, 1u);
    exp -= 1;
  }
  var q = vec2<u32>(0u, 0u);
  for (var k = 0u; k < 55u; k++) {
    q = shl64(q, 1u);
    if (!lt64(rem, den)) {
      rem = sub64(rem, den);
      q.x |= 1u;
    }
    rem = shl64(rem, 1u);
  }
  let sticky = select(0u, 1u, (rem.x | rem.y) != 0u);
  let m = vec2<u32>((q.x << 1u) | sticky, (q.y << 1u) | (q.x >> 31u));
  return f64_pack(sign, exp, m);
}

fn f64_sqrt(a: vec2<u32>) -> vec2<u32> {
  if (f64_is_nan(a)) { return F64_QNAN; }
  if (f64_is_zero(a)) { return a; }
  if ((a.y & 0x80000000u) != 0u) { return F64_QNAN; }
  if (f64_is_inf(a)) { return a; }

  let ua = f64_unpack_nz(a);
  var ma = ua.sig;
  var expA = ua.exp;
  if ((expA & 1) != 0) {
    ma = shl64(ma, 1u);
    expA -= 1;
  }
  let exp = expA / 2;
  var rem = vec2<u32>(0u, 0u);
  var q = vec2<u32>(0u, 0u);
  for (var k = 0u; k < 55u; k++) {
    var bits2 = 0u;
    if (k < 11u) {
      bits2 = (ma.y >> (20u - 2u * k)) & 3u;
    } else if (k < 27u) {
      bits2 = (ma.x >> (52u - 2u * k)) & 3u;
    }
    rem = shl64(rem, 2u);
    rem.x |= bits2;
    var trial = shl64(q, 2u);
    trial.x |= 1u;
    q = shl64(q, 1u);
    if (!lt64(rem, trial)) {
      rem = sub64(rem, trial);
      q.x |= 1u;
    }
  }
  let sticky = select(0u, 1u, (rem.x | rem.y) != 0u);
  let m = vec2<u32>((q.x << 1u) | sticky, (q.y << 1u) | (q.x >> 31u));
  return f64_pack(0u, exp, m);
}

// Exact ECMAScript Math.round(a) for grid indices (returns -1 for NaN, Inf, or |a| >= 2^30).
fn f64_round_js_i32(a: vec2<u32>) -> i32 {
  let sign = a.y & 0x80000000u;
  let e = (a.y >> 20u) & 0x7ffu;
  if (e == 0x7ffu) { return -1; }
  if (e == 0u) { return 0; }
  let exp = i32(e) - 1023;
  if (exp < -1) { return 0; }
  if (exp >= 30) { return -1; }
  let sig = vec2<u32>(a.x, (a.y & 0xfffffu) | 0x100000u);
  if (exp == -1) {
    if (sign == 0u) { return 1; }
    if (sig.y == 0x100000u && sig.x == 0u) { return 0; }
    return -1;
  }
  let shift = u32(52 - exp);
  let intPart = shr64(sig, shift).x;
  let hb = shift - 1u;
  var halfBit = 0u;
  var remNonZero = false;
  if (hb < 32u) {
    halfBit = (sig.x >> hb) & 1u;
    remNonZero = (sig.x & ((1u << hb) - 1u)) != 0u;
  } else {
    let k = hb - 32u;
    halfBit = (sig.y >> k) & 1u;
    remNonZero = ((sig.y & ((1u << k) - 1u)) | sig.x) != 0u;
  }
  if (sign == 0u) {
    return i32(intPart + halfBit);
  }
  let mag = intPart + select(0u, 1u, halfBit != 0u && remNonZero);
  return -i32(mag);
}

// Exact Math.floor(a) -> u32 for evenly bin index p in [0, 4096).
fn f64_floor_u32(a: vec2<u32>) -> u32 {
  if ((a.y & 0x80000000u) != 0u) { return 0u; }
  let e = (a.y >> 20u) & 0x7ffu;
  if (e < 1023u) { return 0u; }
  let exp = i32(e) - 1023;
  if (exp >= 12) { return 4095u; }
  let sigHi = (a.y & 0xfffffu) | 0x100000u;
  return sigHi >> u32(20 - exp);
}

fn f32_is_nan(bits: u32) -> bool {
  return (bits & 0x7fffffffu) > 0x7f800000u;
}

fn f32_to_ord(bits: u32) -> u32 {
  return bits ^ select(0x80000000u, 0xffffffffu, (bits & 0x80000000u) != 0u);
}

fn ord_to_f32(ord: u32) -> u32 {
  return ord ^ select(0xffffffffu, 0x80000000u, (ord & 0x80000000u) != 0u);
}

// Sheet startup reuses uploaded PAPER (directions) and BPAP (proud) verbatim.
fn directionX(i: u32) -> u32 { if (tu.paperInit != 0u) { return src1[4u * i + 2u]; } return src1[i]; }
fn directionY(i: u32) -> u32 { if (tu.paperInit != 0u) { return src1[4u * i + 3u]; } return src2[i]; }
fn proudWord(i: u32) -> u32 { if (tu.paperInit != 0u) { return src1[4u * i + 3u]; } return src1[i]; }

// ---- Pass 1: streak(fibre, w, h, fdx, fdy, r) ----
// src0=fibre, src1=fdx, src2=fdy, dst0=streak
@compute @workgroup_size(256)
fn streak(@builtin(global_invocation_id) gid: vec3<u32>, @builtin(num_workgroups) ng: vec3<u32>) {
  let i = gid.x + gid.y * ng.x * 256u;
  if (i >= tu.n) { return; }
  let x = i % tu.w;
  let y = i / tu.w;
  let x64 = u32_to_f64(x);
  let y64 = u32_to_f64(y);
  var s = f32_to_f64(src0[i]);
  var c = 1u;
  let fdx0 = directionX(i);
  let fdy0 = directionY(i);
  for (var dir = 0u; dir < 2u; dir++) {
    var px = x64;
    var py = y64;
    let flip = select(0u, 0x80000000u, dir == 1u);
    var vx = fdx0 ^ flip;
    var vy = fdy0 ^ flip;
    for (var t = 0u; t < tu.r; t++) {
      px = f64_add(px, f32_to_f64(vx));
      py = f64_add(py, f32_to_f64(vy));
      let qx = f64_round_js_i32(px);
      let qy = f64_round_js_i32(py);
      if (qx < 0 || qy < 0 || u32(qx) >= tu.w || u32(qy) >= tu.h) { break; }
      let j = u32(qy) * tu.w + u32(qx);
      s = f64_add(s, f32_to_f64(src0[j]));
      c += 1u;
      var ux = directionX(j);
      var uy = directionY(j);
      let dot = f64_add(f64_mul_f32_f32(ux, vx), f64_mul_f32_f32(uy, vy));
      if (f64_lt_zero(dot)) {
        ux ^= 0x80000000u;
        uy ^= 0x80000000u;
      }
      vx = ux;
      vy = uy;
    }
  }
  dst0[i] = f64_to_f32(f64_div(s, u32_to_f64(c)));
}

// ---- Pass 2: exact sequential left-to-right binary64 sums for zscore(streak) and zscore(proud) ----
// src0=streak, src1=proud, stateBuf holds running (m_f, v_f, m_p, v_p) across chunks [chunkStart, chunkEnd).
@compute @workgroup_size(4)
fn zscore_accum(@builtin(local_invocation_id) lid: vec3<u32>) {
  let lane = lid.x;
  let slot = lane * 2u;
  var acc = vec2<u32>(stateBuf[slot], stateBuf[slot + 1u]);
  let useProud = (lane >= 2u);
  let doSq = ((lane & 1u) != 0u);
  for (var i = tu.chunkStart; i < tu.chunkEnd; i++) {
    var bits: u32;
    if (useProud) {
      bits = proudWord(i);
    } else {
      bits = src0[i];
    }
    var term: vec2<u32>;
    if (doSq) {
      term = f64_mul_f32_f32(bits, bits);
    } else {
      term = f32_to_f64(bits);
    }
    acc = f64_add(acc, term);
  }
  stateBuf[slot] = acc.x;
  stateBuf[slot + 1u] = acc.y;
}

// ---- Pass 3: finalize (m_f, sd_f) and (m_p, sd_p) ----
@compute @workgroup_size(1)
fn zscore_finalize() {
  let n64 = u32_to_f64(tu.n);

  let sumF = vec2<u32>(stateBuf[ST_MF_LO], stateBuf[ST_MF_HI]);
  let sqF = vec2<u32>(stateBuf[ST_VF_LO], stateBuf[ST_VF_HI]);
  let mF = f64_div(sumF, n64);
  let varF = f64_max_zero(f64_sub(f64_div(sqF, n64), f64_mul(mF, mF)));
  let sdF = f64_sqrt(varF);
  stateBuf[ST_MF_LO] = mF.x;
  stateBuf[ST_MF_HI] = mF.y;
  stateBuf[ST_SDF_LO] = sdF.x;
  stateBuf[ST_SDF_HI] = sdF.y;
  stateBuf[ST_HAS_SDF] = select(0u, 1u, f64_gt_zero(sdF));

  let sumP = vec2<u32>(stateBuf[ST_MP_LO], stateBuf[ST_MP_HI]);
  let sqP = vec2<u32>(stateBuf[ST_VP_LO], stateBuf[ST_VP_HI]);
  let mP = f64_div(sumP, n64);
  let varP = f64_max_zero(f64_sub(f64_div(sqP, n64), f64_mul(mP, mP)));
  let sdP = f64_sqrt(varP);
  stateBuf[ST_MP_LO] = mP.x;
  stateBuf[ST_MP_HI] = mP.y;
  stateBuf[ST_SDP_LO] = sdP.x;
  stateBuf[ST_SDP_HI] = sdP.y;
  stateBuf[ST_HAS_SDP] = select(0u, 1u, f64_gt_zero(sdP));
}

// ---- Pass 4: combine zf(streak[i]) + 0.5 * zp(proud[i]) -> comb[i] and per-workgroup min/max/NaN ----
var<workgroup> shLo: array<u32, 256>;
var<workgroup> shHi: array<u32, 256>;
var<workgroup> shNan: array<u32, 256>;

@compute @workgroup_size(256)
fn combine_minmax(
  @builtin(local_invocation_id) lid: vec3<u32>,
  @builtin(workgroup_id) wid: vec3<u32>,
  @builtin(num_workgroups) ng: vec3<u32>
) {
  let wgIdx = wid.x + wid.y * ng.x;
  let i = wgIdx * 256u + lid.x;
  var loOrd = 0xffffffffu;
  var hiOrd = 0x00000000u;
  var hasNan = 0u;
  if (i < tu.n) {
    let mF = vec2<u32>(stateBuf[ST_MF_LO], stateBuf[ST_MF_HI]);
    let sdF = vec2<u32>(stateBuf[ST_SDF_LO], stateBuf[ST_SDF_HI]);
    let hasSdF = stateBuf[ST_HAS_SDF];
    let mP = vec2<u32>(stateBuf[ST_MP_LO], stateBuf[ST_MP_HI]);
    let sdP = vec2<u32>(stateBuf[ST_SDP_LO], stateBuf[ST_SDP_HI]);
    let hasSdP = stateBuf[ST_HAS_SDP];

    var af = F64_ZERO;
    if (hasSdF != 0u) {
      af = f64_div(f64_sub(f32_to_f64(src0[i]), mF), sdF);
    }
    var ap = F64_ZERO;
    if (hasSdP != 0u) {
      ap = f64_div(f64_sub(f32_to_f64(proudWord(i)), mP), sdP);
    }
    let valBits = f64_to_f32(f64_add(af, f64_mul(F64_HALF, ap)));
    dst0[i] = valBits;
    if (f32_is_nan(valBits)) {
      hasNan = 1u;
    } else {
      let ord = f32_to_ord(valBits);
      loOrd = ord;
      hiOrd = ord;
    }
  }
  shLo[lid.x] = loOrd;
  shHi[lid.x] = hiOrd;
  shNan[lid.x] = hasNan;
  workgroupBarrier();
  for (var stride = 128u; stride > 0u; stride >>= 1u) {
    if (lid.x < stride) {
      shLo[lid.x] = min(shLo[lid.x], shLo[lid.x + stride]);
      shHi[lid.x] = max(shHi[lid.x], shHi[lid.x + stride]);
      shNan[lid.x] |= shNan[lid.x + stride];
    }
    workgroupBarrier();
  }
  if (lid.x == 0u && wgIdx < tu.numWg) {
    wgBuf[wgIdx * 3u] = shLo[0u];
    wgBuf[wgIdx * 3u + 1u] = shHi[0u];
    wgBuf[wgIdx * 3u + 2u] = shNan[0u];
  }
}

// ---- Pass 5: reduce per-workgroup min/max/NaN and compute k = (4096 - 1e-6) / (hi - lo) ----
@compute @workgroup_size(256)
fn reduce_minmax(@builtin(local_invocation_id) lid: vec3<u32>) {
  var loOrd = 0xffffffffu;
  var hiOrd = 0x00000000u;
  var hasNan = 0u;
  for (var g = lid.x; g < tu.numWg; g += 256u) {
    loOrd = min(loOrd, wgBuf[g * 3u]);
    hiOrd = max(hiOrd, wgBuf[g * 3u + 1u]);
    hasNan |= wgBuf[g * 3u + 2u];
  }
  shLo[lid.x] = loOrd;
  shHi[lid.x] = hiOrd;
  shNan[lid.x] = hasNan;
  workgroupBarrier();
  for (var stride = 128u; stride > 0u; stride >>= 1u) {
    if (lid.x < stride) {
      shLo[lid.x] = min(shLo[lid.x], shLo[lid.x + stride]);
      shHi[lid.x] = max(shHi[lid.x], shHi[lid.x + stride]);
      shNan[lid.x] |= shNan[lid.x + stride];
    }
    workgroupBarrier();
  }
  if (lid.x == 0u) {
    let lo64 = f32_to_f64(ord_to_f32(shLo[0u]));
    let hi64 = f32_to_f64(ord_to_f32(shHi[0u]));
    let valid = (shNan[0u] == 0u) && f64_gt(hi64, lo64);
    stateBuf[ST_LO_LO] = lo64.x;
    stateBuf[ST_LO_HI] = lo64.y;
    stateBuf[ST_HI_LO] = hi64.x;
    stateBuf[ST_HI_HI] = hi64.y;
    stateBuf[ST_VALID] = select(0u, 1u, valid);
    if (valid) {
      let k64 = f64_div(F64_BINS_M_EPS, f64_sub(hi64, lo64));
      stateBuf[ST_K_LO] = k64.x;
      stateBuf[ST_K_HI] = k64.y;
    } else {
      stateBuf[ST_K_LO] = 0u;
      stateBuf[ST_K_HI] = 0u;
    }
  }
}

// ---- Pass 6: histogram bin counts ----
// src0=comb
@compute @workgroup_size(256)
fn evenly_hist(@builtin(global_invocation_id) gid: vec3<u32>, @builtin(num_workgroups) ng: vec3<u32>) {
  let i = gid.x + gid.y * ng.x * 256u;
  if (i >= tu.n || stateBuf[ST_VALID] == 0u) { return; }
  let lo64 = vec2<u32>(stateBuf[ST_LO_LO], stateBuf[ST_LO_HI]);
  let k64 = vec2<u32>(stateBuf[ST_K_LO], stateBuf[ST_K_HI]);
  let p = f64_mul(f64_sub(f32_to_f64(src0[i]), lo64), k64);
  if (!f64_is_nan(p)) {
    let b = f64_floor_u32(p);
    atomicAdd(&histBuf[1u + b], 1u);
  }
}

// ---- Pass 7: inclusive prefix sum over histBuf[0..4096] ----
@compute @workgroup_size(1)
fn evenly_prefix() {
  if (stateBuf[ST_VALID] == 0u) { return; }
  var acc = atomicLoad(&histBuf[0u]);
  for (var b = 1u; b <= 4096u; b++) {
    acc += atomicLoad(&histBuf[b]);
    atomicStore(&histBuf[b], acc);
  }
}

// ---- Pass 8: evenly map onto -0.5..0.5 ----
// src0=comb, dst0=throat
fn writeThroat(i: u32, word: u32) {
  if (tu.paperInit == 0u) { dst0[i] = word; return; }
  let a = 3u * i; let b = 4u * i;
  dst0[b] = src1[a]; dst0[b + 1u] = word;
  dst0[b + 2u] = src1[a + 1u]; dst0[b + 3u] = src1[a + 2u];
}
@compute @workgroup_size(256)
fn evenly_map(@builtin(global_invocation_id) gid: vec3<u32>, @builtin(num_workgroups) ng: vec3<u32>) {
  let i = gid.x + gid.y * ng.x * 256u;
  if (i >= tu.n) { return; }
  if (stateBuf[ST_VALID] == 0u) {
    writeThroat(i, 0u);
    return;
  }
  let lo64 = vec2<u32>(stateBuf[ST_LO_LO], stateBuf[ST_LO_HI]);
  let k64 = vec2<u32>(stateBuf[ST_K_LO], stateBuf[ST_K_HI]);
  let n64 = u32_to_f64(tu.n);
  let p = f64_mul(f64_sub(f32_to_f64(src0[i]), lo64), k64);
  if (f64_is_nan(p)) {
    writeThroat(i, 0x7fc00000u);
    return;
  }
  let b = f64_floor_u32(p);
  let c0 = atomicLoad(&histBuf[b]);
  let c1 = atomicLoad(&histBuf[b + 1u]);
  let frac = f64_sub(p, u32_to_f64(b));
  let interp = f64_add(u32_to_f64(c0), f64_mul(frac, u32_to_f64(c1 - c0)));
  let res = f64_sub(f64_div(interp, n64), F64_HALF);
  writeThroat(i, f64_to_f32(res));
}
`;
