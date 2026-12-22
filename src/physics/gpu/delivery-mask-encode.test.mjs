import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeDeliveryMask, FinishEngine } from './finish-engine.mjs';

const refEncode = mask => Float32Array.from(mask, v => (v ? 1 : 0));
const bytesOf = view => Buffer.from(view.buffer, view.byteOffset, view.byteLength);
const wordsOf = f32 => new Uint32Array(f32.buffer, f32.byteOffset, f32.length);

function assertBitwiseMatch(got, ref, label) {
  assert.equal(Object.getPrototypeOf(got), Float32Array.prototype, label);
  assert.equal(got.byteOffset, 0, label);
  assert.equal(got.length, ref.length, label);
  assert.equal(got.byteLength, 4 * ref.length, label);
  assert.equal(Buffer.compare(bytesOf(got), bytesOf(ref)), 0, label);
}

function makePattern(n) {
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = (i === 0 || i === n - 1 || i % 5 === 0) ? 0 : ((i * 73) % 255) + 1;
  }
  return out;
}

test('encodeDeliveryMask matches Float32Array.from bitwise across all 256 bytes, sizes, and padded subviews', () => {
  const all256 = Uint8Array.from({ length: 256 }, (_, i) => i);
  const ref256 = refEncode(all256);
  const words256 = wordsOf(encodeDeliveryMask(all256));
  assert.equal(words256[0], 0x00000000);
  for (let b = 1; b < 256; b++) assert.equal(words256[b], 0x3f800000);
  for (let b = 0; b < 256; b++) {
    const one = Uint8Array.of(b);
    assertBitwiseMatch(encodeDeliveryMask(one), refEncode(one), `single byte ${b}`);
  }

  const sizes = [0, 1, 2, 3, 4, 7, 15, 16, 256, 394158, 1572624];
  const offsets = [0, 1, 2, 3, 5, 7];
  for (const size of sizes) {
    const alt = Uint8Array.from({ length: size }, (_, i) => (i % 2 === 0 ? ((i * 53) % 255) + 1 : 0));
    const patterns = size > 0 && size <= 16 ? [makePattern(size), alt] : [size === 256 ? all256 : makePattern(size)];
    for (const pattern of patterns) {
      const ref = pattern === all256 ? ref256 : refEncode(pattern);
      for (const View of [Uint8Array, Uint8ClampedArray]) {
        for (const offset of offsets) {
          const ab = new ArrayBuffer(offset + size + 13);
          new Uint8Array(ab).fill(0xff);
          const direct = new View(ab, offset, size);
          direct.set(pattern);
          assertBitwiseMatch(encodeDeliveryMask(direct), ref, `${View.name} size=${size} offset=${offset}`);
          const sub = new View(ab).subarray(offset, offset + size);
          assertBitwiseMatch(encodeDeliveryMask(sub), ref, `${View.name}.subarray size=${size} offset=${offset}`);
        }
      }
    }
  }
});

test('encodeDeliveryMask preserves JS truthiness and f32 bit patterns for non-byte inputs, custom iterators, and subviews', () => {
  const floatCases = [0, -0, NaN, -1, 0.5, Infinity, -Infinity];
  const expectedFloatWords = Uint32Array.of(
    0x00000000, 0x00000000, 0x00000000,
    0x3f800000, 0x3f800000, 0x3f800000, 0x3f800000,
  );
  for (const FloatView of [Float32Array, Float64Array]) {
    const direct = FloatView.from(floatCases);
    const got = encodeDeliveryMask(direct);
    assertBitwiseMatch(got, refEncode(direct), FloatView.name);
    assert.deepEqual(wordsOf(got), expectedFloatWords);

    const padded = new ArrayBuffer(FloatView.BYTES_PER_ELEMENT * (floatCases.length + 3));
    new Uint8Array(padded).fill(0xff);
    const sub = new FloatView(padded, FloatView.BYTES_PER_ELEMENT, floatCases.length);
    sub.set(floatCases);
    assertBitwiseMatch(encodeDeliveryMask(sub), refEncode(sub), `${FloatView.name} subview`);
  }

  const subnormalF64 = Float64Array.of(0, -0, Number.MIN_VALUE, -Number.MIN_VALUE);
  const gotSubnormal = encodeDeliveryMask(subnormalF64);
  assertBitwiseMatch(gotSubnormal, refEncode(subnormalF64), 'Float64 subnormal');
  assert.deepEqual(wordsOf(gotSubnormal), Uint32Array.of(0x00000000, 0x00000000, 0x3f800000, 0x3f800000));

  for (const [label, input] of [
    ['Int8Array', Int8Array.of(0, -1, -128, 1, 127)],
    ['Int8Array subview', Int8Array.of(9, 0, -1, -128, 9).subarray(1, 4)],
    ['Int16Array', Int16Array.of(0, -1, -32768, 256)],
    ['Int32Array', Int32Array.of(0, -1, -2147483648, 256, 65536)],
    ['Int32Array subview', Int32Array.of(7, 0, -42, 256, 7).subarray(1, 4)],
    ['Uint16Array', Uint16Array.of(0, 256, 65535)],
    ['Uint32Array', Uint32Array.of(0, 256, 0x80000000)],
    ['DataView', new DataView(new Uint8Array([0xff, 0, 1, 0xff]).buffer, 1, 2)],
    ['Array', [0, -0, NaN, '', false, null, undefined, 1, -1, 0.5, Infinity, -Infinity, '0', [], {}]],
    ['Buffer', Buffer.from([0, 1, 2, 255, 0])],
    ['array-like', { length: 5, 0: 0, 1: -0, 2: NaN, 3: -7 }],
  ]) {
    const got = encodeDeliveryMask(input);
    assertBitwiseMatch(got, refEncode(input), label);
    for (const w of wordsOf(got)) assert.ok(w === 0x00000000 || w === 0x3f800000, `${label} word ${w}`);
  }

  const sparse = new Array(6);
  sparse[1] = -3;
  sparse[3] = -0;
  sparse[4] = 0.25;
  assertBitwiseMatch(encodeDeliveryMask(sparse), refEncode(sparse), 'sparse Array');
  assert.deepEqual(wordsOf(encodeDeliveryMask(sparse)), Uint32Array.of(0, 0x3f800000, 0, 0, 0x3f800000, 0));

  function* gen() {
    yield 0;
    yield -0;
    yield NaN;
    yield -2;
    yield 0.5;
    yield Infinity;
  }
  const refGen = refEncode(gen());
  assertBitwiseMatch(encodeDeliveryMask(gen()), refGen, 'generator');
  const genScratch = new Float32Array(16).fill(9);
  const gotGenScratch = encodeDeliveryMask(gen(), genScratch);
  assert.equal(gotGenScratch.buffer, genScratch.buffer);
  assertBitwiseMatch(gotGenScratch, refGen, 'generator with scratch');

  const withCustomIter = new Uint8Array([1, 1, 1, 1]);
  withCustomIter[Symbol.iterator] = function* () { yield -0; yield NaN; yield -9; };
  assertBitwiseMatch(encodeDeliveryMask(withCustomIter), refEncode(withCustomIter), 'Uint8Array custom iterator');

  class CustomBytes extends Uint8Array {
    *[Symbol.iterator]() {
      yield 1;
      yield 0;
      yield NaN;
    }
  }
  const subInstance = new CustomBytes([0, 1, 1, 1]);
  assertBitwiseMatch(encodeDeliveryMask(subInstance), refEncode(subInstance), 'Uint8Array subclass iterator');

  const proxied = new Proxy(new Uint8Array([1, 0, 2]), {
    get(target, prop, receiver) {
      if (prop === '1') return -5;
      return Reflect.get(target, prop, receiver);
    },
  });
  let refProxyErr, gotProxyErr;
  assert.throws(() => refEncode(proxied), err => {
    assert.ok(err instanceof TypeError);
    refProxyErr = err;
    return true;
  });
  const proxyScratch = new Float32Array(8).fill(7);
  assert.throws(() => encodeDeliveryMask(proxied, proxyScratch), err => {
    assert.ok(err instanceof TypeError);
    gotProxyErr = err;
    return true;
  });
  assert.equal(gotProxyErr.constructor, refProxyErr.constructor);
  assert.equal(gotProxyErr.message, refProxyErr.message);
  assert.ok(proxyScratch.every(v => v === 7), 'failed Proxy leaves scratch unmodified');
  assert.throws(() => encodeDeliveryMask(proxied), { name: refProxyErr.name, message: refProxyErr.message });

  const traps = [];
  const iterableProxy = new Proxy(new Uint8Array([0, 0, 2]), {
    get(target, prop, receiver) {
      traps.push(['get', prop]);
      if (prop === '1') return -5;
      if (prop === Symbol.iterator) {
        return function* () {
          for (let i = 0; i < target.length; i++) yield receiver[String(i)];
          yield -0;
          yield NaN;
        };
      }
      return Reflect.get(target, prop, receiver);
    },
    getPrototypeOf(target) { traps.push(['getPrototypeOf']); return Reflect.getPrototypeOf(target); },
    getOwnPropertyDescriptor(target, prop) { traps.push(['getOwnPropertyDescriptor', prop]); return Reflect.getOwnPropertyDescriptor(target, prop); },
    has(target, prop) { traps.push(['has', prop]); return Reflect.has(target, prop); },
    ownKeys(target) { traps.push(['ownKeys']); return Reflect.ownKeys(target); },
  });
  const refIterableProxy = refEncode(iterableProxy);
  const refTraps = traps.splice(0);
  const gotIterableProxy = encodeDeliveryMask(iterableProxy);
  const gotTraps = traps.splice(0);
  assertBitwiseMatch(gotIterableProxy, refIterableProxy, 'custom iterable Proxy');
  assert.deepEqual(wordsOf(gotIterableProxy), Uint32Array.of(0, 0x3f800000, 0x3f800000, 0, 0));
  assert.deepEqual(gotTraps, refTraps, 'custom iterable Proxy invokes no extra traps');
  const gotIterableProxyScratch = encodeDeliveryMask(iterableProxy, proxyScratch);
  assert.equal(gotIterableProxyScratch.buffer, proxyScratch.buffer);
  assertBitwiseMatch(gotIterableProxyScratch, refIterableProxy, 'custom iterable Proxy with scratch');
});

test('encodeDeliveryMask and FinishEngine protect scratch lifecycle, aliasing, offsets, and stale tails', async () => {
  const mA = Uint8Array.of(1, 0, 2, 0);
  const mB = Uint8Array.of(0, 3, 0, 4);
  const outA = encodeDeliveryMask(mA);
  const outB = encodeDeliveryMask(mB);
  assert.notEqual(outA.buffer, outB.buffer);
  outA[0] = 99;
  assert.equal(outB[0], 0);

  const sequence = [1024, 17, 4096, 0, 394158];
  let scratch = new Float32Array(1024).fill(NaN);
  for (const n of sequence) {
    const mask = n === 17 ? makePattern(17) : makePattern(n);
    if (n === 1024) mask.fill(255);
    const ref = refEncode(mask);
    const prevBuffer = scratch.buffer;
    const prevCap = scratch.length;
    const got = encodeDeliveryMask(mask, scratch);
    assertBitwiseMatch(got, ref, `sequence n=${n}`);
    if (n <= prevCap) {
      assert.equal(got.buffer, prevBuffer, `reuses scratch for n=${n}`);
    } else {
      assert.notEqual(got.buffer, prevBuffer, `grows scratch for n=${n}`);
      scratch = got;
    }
  }
  const reuse394158 = makePattern(394158);
  const gotReuse = encodeDeliveryMask(reuse394158, scratch);
  assert.equal(gotReuse.buffer, scratch.buffer);
  assertBitwiseMatch(gotReuse, refEncode(reuse394158), 'reuses grown 394158 scratch');

  const backing = new Float32Array(32).fill(77);
  const offsetScratch = backing.subarray(3);
  const gotOffset = encodeDeliveryMask(Uint8Array.of(1, 0, 5, 0), offsetScratch);
  assert.notEqual(gotOffset.buffer, backing.buffer);
  assertBitwiseMatch(gotOffset, Float32Array.of(1, 0, 1, 0), 'rejects non-zero scratch byteOffset');
  assert.ok(backing.every(v => v === 77));

  const shared = new ArrayBuffer(128);
  const aliasedScratch = new Float32Array(shared);
  for (const byteOffset of [0, 3]) {
    const aliasedMask = new Uint8Array(shared, byteOffset, 19);
    const snapshot = Uint8Array.from({ length: 19 }, (_, i) => (i % 4 === 0 ? 1 : 0));
    aliasedMask.set(snapshot);
    const gotAliased = encodeDeliveryMask(aliasedMask, aliasedScratch);
    assert.notEqual(gotAliased.buffer, shared);
    assertBitwiseMatch(gotAliased, refEncode(snapshot), `aliased byteOffset=${byteOffset}`);
    assert.deepEqual(aliasedMask, snapshot);
  }

  for (const badScratch of [null, new Uint8Array(64), new Float64Array(16)]) {
    const gotBad = encodeDeliveryMask(Uint8Array.of(0, 2, 0), badScratch);
    assertBitwiseMatch(gotBad, Float32Array.of(0, 1, 0), 'rejects non-Float32Array scratch');
  }

  const detachable = new ArrayBuffer(64);
  const detachedScratch = new Float32Array(detachable);
  detachable.transfer();
  assertBitwiseMatch(encodeDeliveryMask(Uint8Array.of(1, 0), detachedScratch), Float32Array.of(1, 0), 'detached scratch n=2');
  assertBitwiseMatch(encodeDeliveryMask(new Uint8Array(0), detachedScratch), new Float32Array(0), 'detached scratch n=0');

  const savedGlobals = {
    GPUShaderStage: globalThis.GPUShaderStage,
    GPUBufferUsage: globalThis.GPUBufferUsage,
    GPUMapMode: globalThis.GPUMapMode,
  };
  globalThis.GPUShaderStage ??= { COMPUTE: 4 };
  globalThis.GPUBufferUsage ??= { MAP_READ: 1, COPY_SRC: 4, COPY_DST: 8, UNIFORM: 64, STORAGE: 128 };
  globalThis.GPUMapMode ??= { READ: 1 };
  try {
    const maskUploads = [];
    const device = {
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createComputePipeline: () => ({}),
      createBindGroup: () => ({}),
      createBuffer({ size, usage }) {
        return {
          size,
          usage,
          destroyed: false,
          destroy() { this.destroyed = true; },
          mapAsync: async () => {},
          getMappedRange: () => new ArrayBuffer(size),
        };
      },
      createCommandEncoder: () => ({
        beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} }),
        copyBufferToBuffer() {},
        finish: () => ({}),
      }),
      queue: {
        writeBuffer(buf, offset, data) {
          if (data instanceof Float32Array) {
            maskUploads.push({
              buffer: data.buffer,
              byteOffset: data.byteOffset,
              byteLength: data.byteLength,
              copy: Buffer.from(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)),
            });
          }
        },
        submit() {},
        onSubmittedWorkDone: () => Promise.resolve(),
      },
    };

    const engine = new FinishEngine(device);
    const masks = sequence.map(n => {
      const m = makePattern(n);
      if (n === 1024) m.fill(255);
      return m;
    });
    const fakeSheet = { gpu: { w: 16, h: 16, n: 256 } };
    await engine.deliveries(fakeSheet, { now: device.createBuffer({ size: 16, usage: 128 }), masks, SC: 1, w: 16, C: 3 });

    assert.equal(maskUploads.length, sequence.length);
    for (let i = 0; i < sequence.length; i++) {
      assert.equal(maskUploads[i].byteOffset, 0);
      assert.equal(maskUploads[i].byteLength, 4 * sequence[i]);
      assert.equal(Buffer.compare(maskUploads[i].copy, bytesOf(refEncode(masks[i]))), 0, `engine upload ${sequence[i]}`);
    }
    assert.equal(maskUploads[1].buffer, maskUploads[0].buffer, '17 reuses 1024 scratch');
    assert.notEqual(maskUploads[2].buffer, maskUploads[1].buffer, '4096 grows scratch');
    assert.equal(maskUploads[3].buffer, maskUploads[2].buffer, '0 reuses 4096 scratch');
    assert.notEqual(maskUploads[4].buffer, maskUploads[3].buffer, '394158 grows scratch');
    const lastScratchBuffer = maskUploads[4].buffer;

    engine.destroy();
    assert.equal(engine.blank.destroyed, true);
    assert.equal(engine.blankW.destroyed, true);

    maskUploads.length = 0;
    await engine.deliveries(fakeSheet, { now: device.createBuffer({ size: 16, usage: 128 }), masks: [makePattern(17)], SC: 1, w: 16, C: 3 });
    assert.notEqual(maskUploads[0].buffer, lastScratchBuffer, 'destroy releases scratch reference');

    const detachedEngineBuf = maskUploads[0].buffer;
    detachedEngineBuf.transfer();
    Object.defineProperty(detachedEngineBuf, 'detached', { value: false });
    maskUploads.length = 0;
    await engine.deliveries(fakeSheet, { now: device.createBuffer({ size: 16, usage: 128 }), masks: [makePattern(8), makePattern(4)], SC: 1, w: 16, C: 3 });
    assert.notEqual(maskUploads[0].buffer, detachedEngineBuf, 'engine replaces disguised detached scratch');
    assert.equal(maskUploads[1].buffer, maskUploads[0].buffer, 'engine reuses replacement scratch');
  } finally {
    for (const [k, v] of Object.entries(savedGlobals)) {
      if (v === undefined) delete globalThis[k];
      else globalThis[k] = v;
    }
  }
});

test('encodeDeliveryMask resists shadowed metadata, side-effecting getters, shrunk RABs, and disguised aliasing', () => {
  for (const View of [Uint8Array, Uint8ClampedArray]) {
    const shrunkLen = Object.defineProperty(View.of(1, 2), 'length', { value: 1 });
    assertBitwiseMatch(encodeDeliveryMask(shrunkLen), refEncode(shrunkLen), `${View.name} shadowed length=1`);
    assert.deepEqual(wordsOf(encodeDeliveryMask(shrunkLen)), Uint32Array.of(0x3f800000, 0x3f800000));

    const inflatedLen = Object.defineProperty(View.of(0, 3), 'length', { value: 99 });
    assertBitwiseMatch(encodeDeliveryMask(inflatedLen), refEncode(inflatedLen), `${View.name} shadowed length=99`);

    const nullBuf = Object.defineProperty(View.of(1, 0, 2), 'buffer', { value: null });
    assertBitwiseMatch(encodeDeliveryMask(nullBuf), refEncode(nullBuf), `${View.name} shadowed buffer=null`);

    const decoyBuf = Object.defineProperty(View.of(0, 4, 0), 'buffer', { value: new ArrayBuffer(32) });
    assertBitwiseMatch(encodeDeliveryMask(decoyBuf), refEncode(decoyBuf), `${View.name} shadowed decoy buffer`);

    const raw = new ArrayBuffer(16);
    new Uint8Array(raw).fill(0xff);
    const sub = new View(raw, 5, 4);
    sub.set([0, 9, 0, 2]);
    Object.defineProperty(sub, 'byteOffset', { value: 0 });
    Object.defineProperty(sub, 'byteLength', { value: 1 });
    Object.defineProperty(sub, Symbol.toStringTag, { value: 'Float64Array' });
    assertBitwiseMatch(encodeDeliveryMask(sub), refEncode(sub), `${View.name} shadowed byteOffset/byteLength/toStringTag`);
  }

  const taBuf = Function.prototype.call.bind(Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), 'buffer').get);
  let getterHits = 0;
  const poison = name => ({
    configurable: true,
    get() {
      getterHits++;
      throw new Error(`unexpected getter ${name}`);
    },
  });
  for (const [viewLabel, view] of [
    ['Uint8Array', Uint8Array.of(0, 5, 0, 1)],
    ['Uint8ClampedArray', Uint8ClampedArray.of(2, 0, 0, 9)],
    ['Int8Array', Int8Array.of(0, -1, 2)],
    ['Float32Array', Float32Array.of(0, -0, NaN, 0.25)],
  ]) {
    const viewAb = taBuf(view);
    Object.defineProperties(view, {
      length: poison('length'),
      buffer: poison('buffer'),
      byteOffset: poison('byteOffset'),
      byteLength: poison('byteLength'),
      BYTES_PER_ELEMENT: poison('BYTES_PER_ELEMENT'),
      constructor: poison('constructor'),
      [Symbol.toStringTag]: poison('toStringTag'),
    });
    Object.defineProperties(viewAb, {
      detached: poison('ab.detached'),
      resizable: poison('ab.resizable'),
      byteLength: poison('ab.byteLength'),
    });
    const scratch = new Float32Array(8).fill(3);
    const scratchAb = taBuf(scratch);
    Object.defineProperties(scratch, {
      length: poison('scratch.length'),
      buffer: poison('scratch.buffer'),
      byteOffset: poison('scratch.byteOffset'),
      byteLength: poison('scratch.byteLength'),
      [Symbol.toStringTag]: poison('scratch.toStringTag'),
    });
    Object.defineProperties(scratchAb, {
      detached: poison('scratchAb.detached'),
      resizable: poison('scratchAb.resizable'),
      byteLength: poison('scratchAb.byteLength'),
    });
    const ref = refEncode(view);
    const got = encodeDeliveryMask(view, scratch);
    for (const prop of ['detached', 'resizable', 'byteLength']) {
      delete viewAb[prop];
      delete scratchAb[prop];
    }
    assert.equal(got.buffer, scratchAb);
    assertBitwiseMatch(got, ref, `${viewLabel} poisoned metadata`);
  }
  const poisonedDv = new DataView(new ArrayBuffer(8), 2, 4);
  Object.defineProperties(poisonedDv, {
    buffer: poison('dv.buffer'),
    byteOffset: poison('dv.byteOffset'),
    byteLength: poison('dv.byteLength'),
    [Symbol.toStringTag]: poison('dv.toStringTag'),
  });
  const dvScratch = new Float32Array(4);
  const gotPoisonedDv = encodeDeliveryMask(poisonedDv, dvScratch);
  assert.equal(gotPoisonedDv.buffer, dvScratch.buffer);
  assertBitwiseMatch(gotPoisonedDv, refEncode(poisonedDv), 'DataView poisoned metadata');
  assert.equal(getterHits, 0, 'no metadata getters invoked');

  let iterGetterCalls = 0;
  const iterGetterMask = Uint8Array.of(1, 0, 2);
  Object.defineProperty(iterGetterMask, Symbol.iterator, {
    get() {
      iterGetterCalls++;
      return function* () { yield 0; yield -3; };
    },
  });
  const refIterGetter = refEncode(iterGetterMask);
  assert.equal(iterGetterCalls, 1);
  const gotIterGetter = encodeDeliveryMask(iterGetterMask);
  assert.equal(iterGetterCalls, 2, 'own Symbol.iterator getter runs once');
  assertBitwiseMatch(gotIterGetter, refIterGetter, 'own Symbol.iterator getter');

  const arrayLikeFallback = Uint8Array.of(1, 2);
  arrayLikeFallback[Symbol.iterator] = undefined;
  Object.defineProperty(arrayLikeFallback, 'length', { value: 1 });
  assertBitwiseMatch(encodeDeliveryMask(arrayLikeFallback), refEncode(arrayLikeFallback), 'Symbol.iterator=undefined respects shadowed length');
  assert.deepEqual(wordsOf(encodeDeliveryMask(arrayLikeFallback)), Uint32Array.of(0x3f800000));

  const badIter = Uint8Array.of(1, 2);
  badIter[Symbol.iterator] = 42;
  assert.throws(() => refEncode(badIter), TypeError);
  assert.throws(() => encodeDeliveryMask(badIter), TypeError);

  for (const makeAliased of [
    ab => new Uint8Array(ab, 0, 7),
    ab => new Uint8ClampedArray(ab, 1, 7),
    ab => new Int8Array(ab, 0, 7),
    ab => new Float32Array(ab, 4, 5),
    ab => Object.assign(new DataView(ab, 0, 8), { length: 3, 0: 1, 1: 0, 2: 5 }),
  ]) {
    const shared = new ArrayBuffer(64);
    new Uint8Array(shared).fill(0xaa);
    const scratch = new Float32Array(shared);
    const mask = makeAliased(shared);
    if (ArrayBuffer.isView(mask) && !(mask instanceof DataView)) {
      for (let i = 0; i < mask.length; i++) mask[i] = i % 2 === 0 ? 1 : 0;
    }
    const expectedInput = Buffer.from(shared.slice(0));
    const expectedOut = refEncode(mask);
    Object.defineProperty(mask, 'buffer', { value: null });
    Object.defineProperty(scratch, 'buffer', { value: new ArrayBuffer(64) });
    const got = encodeDeliveryMask(mask, scratch);
    assert.notEqual(taBuf(got), shared, 'disguised alias allocates separate buffer');
    assertBitwiseMatch(got, expectedOut, 'disguised alias output');
    assert.equal(Buffer.compare(Buffer.from(shared), expectedInput), 0, 'disguised alias input untouched');
  }

  const backing = new Float32Array(16).fill(77);
  const disguisedOffsetScratch = backing.subarray(2);
  Object.defineProperty(disguisedOffsetScratch, 'byteOffset', { value: 0 });
  const gotDisguisedOffset = encodeDeliveryMask(Uint8Array.of(1, 0, 1), disguisedOffsetScratch);
  assert.notEqual(gotDisguisedOffset.buffer, backing.buffer);
  assertBitwiseMatch(gotDisguisedOffset, Float32Array.of(1, 0, 1), 'disguised scratch byteOffset rejected');
  assert.ok(backing.every(v => v === 77));

  const prefixScratch = backing.subarray(0, 3);
  const gotOverCap = encodeDeliveryMask(Uint8Array.of(1, 0, 1, 1, 0), prefixScratch);
  assert.notEqual(gotOverCap.buffer, backing.buffer);
  assertBitwiseMatch(gotOverCap, Float32Array.of(1, 0, 1, 1, 0), 'subarray scratch at offset 0 over capacity');
  assert.ok(backing.every(v => v === 77), 'subarray scratch at offset 0 is not overrun past its length');

  const tinyScratch = new Float32Array(2).fill(55);
  Object.defineProperty(tinyScratch, 'length', { value: 64 });
  Object.defineProperty(tinyScratch, 'byteLength', { value: 256 });
  const gotTiny = encodeDeliveryMask(Uint8Array.of(1, 0, 2, 3), tinyScratch);
  assert.notEqual(taBuf(gotTiny), taBuf(tinyScratch));
  assertBitwiseMatch(gotTiny, Float32Array.of(1, 0, 1, 1), 'inflated scratch length rejected');
  assert.equal(tinyScratch[0], 55);
  assert.equal(tinyScratch[1], 55);

  const detScratchAb = new ArrayBuffer(32);
  const disguisedDetScratch = new Float32Array(detScratchAb);
  detScratchAb.transfer();
  Object.defineProperty(detScratchAb, 'detached', { value: false });
  assertBitwiseMatch(encodeDeliveryMask(Uint8Array.of(1, 0), disguisedDetScratch), Float32Array.of(1, 0), 'disguised detached scratch n=2');
  assertBitwiseMatch(encodeDeliveryMask(new Uint8Array(0), disguisedDetScratch), new Float32Array(0), 'disguised detached scratch n=0');

  const detMaskAb = new ArrayBuffer(8);
  const disguisedDetMask = new Uint8Array(detMaskAb);
  detMaskAb.transfer();
  Object.defineProperty(detMaskAb, 'detached', { value: false });
  assert.throws(() => refEncode(disguisedDetMask), TypeError);
  assert.throws(() => encodeDeliveryMask(disguisedDetMask), TypeError);

  let scratchProxyTraps = 0;
  const proxiedScratch = new Proxy(new Float32Array(16), new Proxy({}, {
    get(_, trap) {
      return () => { scratchProxyTraps++; throw new Error(`unexpected scratch trap ${trap}`); };
    },
  }));
  class SubFloat32 extends Float32Array {}
  const fakeProtoScratch = Object.create(Float32Array.prototype, {
    buffer: poison('fake.buffer'),
    byteOffset: poison('fake.byteOffset'),
    length: poison('fake.length'),
  });
  for (const bogusScratch of [proxiedScratch, fakeProtoScratch, new SubFloat32(16), new Float32Array(new SharedArrayBuffer(64))]) {
    const gotBogus = encodeDeliveryMask(Uint8Array.of(0, 2, 0, 1), bogusScratch);
    assertBitwiseMatch(gotBogus, Float32Array.of(0, 1, 0, 1), 'bogus scratch rejected');
  }
  assert.equal(scratchProxyTraps, 0);
  assert.equal(getterHits, 0);

  const sab = new SharedArrayBuffer(32);
  const sabMask = new Uint8Array(sab, 0, 5);
  sabMask.set([0, 3, 0, 255, 1]);
  const sabSnap = Uint8Array.from(sabMask);
  const gotSab = encodeDeliveryMask(sabMask, new Float32Array(sab));
  assert.notEqual(gotSab.buffer, sab);
  assertBitwiseMatch(gotSab, refEncode(sabMask), 'SharedArrayBuffer mask');
  assert.deepEqual(Uint8Array.from(sabMask), sabSnap);
  const normalScratchForSab = new Float32Array(8);
  const gotSabReused = encodeDeliveryMask(sabMask, normalScratchForSab);
  assert.equal(gotSabReused.buffer, normalScratchForSab.buffer);
  assertBitwiseMatch(gotSabReused, refEncode(sabMask), 'SharedArrayBuffer mask with ArrayBuffer scratch');

  const rab = new ArrayBuffer(16, { maxByteLength: 32 });
  const rabFixed = new Uint8Array(rab, 4, 6);
  rabFixed.set([1, 0, 2, 0, 3, 0]);
  const rabTracking = new Uint8Array(rab, 4);
  assertBitwiseMatch(encodeDeliveryMask(rabFixed), refEncode(rabFixed), 'in-bounds fixed RAB view');
  assertBitwiseMatch(encodeDeliveryMask(rabTracking), refEncode(rabTracking), 'in-bounds tracking RAB view');
  assertBitwiseMatch(encodeDeliveryMask(new Uint8Array(rab, 16, 0)), new Float32Array(0), 'in-bounds empty RAB view');
  rab.resize(6);
  assert.throws(() => refEncode(rabFixed), TypeError);
  assert.throws(() => encodeDeliveryMask(rabFixed), TypeError);
  assertBitwiseMatch(encodeDeliveryMask(rabTracking), refEncode(rabTracking), 'shrunk tracking RAB view');
  rab.resize(2);
  assert.throws(() => refEncode(rabTracking), TypeError);
  assert.throws(() => encodeDeliveryMask(rabTracking), TypeError);

  const rabScratchBuf = new ArrayBuffer(32, { maxByteLength: 64 });
  const rabScratch0 = new Float32Array(rabScratchBuf, 0, 4);
  const rabScratchOff = new Float32Array(rabScratchBuf, 8, 2);
  rabScratchBuf.resize(4);
  assertBitwiseMatch(encodeDeliveryMask(Uint8Array.of(1, 0), rabScratch0), Float32Array.of(1, 0), 'out-of-bounds RAB scratch n=2');
  assertBitwiseMatch(encodeDeliveryMask(new Uint8Array(0), rabScratch0), new Float32Array(0), 'out-of-bounds RAB scratch n=0');
  assertBitwiseMatch(encodeDeliveryMask(new Uint8Array(0), rabScratchOff), new Float32Array(0), 'out-of-bounds offset RAB scratch n=0');

  const midDetachAb = new ArrayBuffer(32);
  const midDetachScratch = new Float32Array(midDetachAb);
  const detachingGen = {
    *[Symbol.iterator]() {
      yield 1;
      midDetachAb.transfer();
      yield 0;
      yield 5;
    },
  };
  assertBitwiseMatch(encodeDeliveryMask(detachingGen, midDetachScratch), Float32Array.of(1, 0, 1), 'mid-iteration scratch detach');

  const genericScratch = new Float32Array(12).fill(NaN);
  for (const genericInput of [[1, 0, -0, NaN, 'x'], Int16Array.of(0, -4), []]) {
    const gotGeneric = encodeDeliveryMask(genericInput, genericScratch);
    assert.equal(gotGeneric.buffer, genericScratch.buffer);
    assertBitwiseMatch(gotGeneric, refEncode(genericInput), 'generic scratch shrinking tail safety');
  }
});
