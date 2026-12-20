// Exact WebGPU port of src/physics/fibre-throat.mjs.
// Preserves binary64 streak walk, sequential zscore summation, ranking, normalization, and ties bit-for-bit.
import { dispatch1D } from './dispatch-1d.mjs';
import {
  FIBRE_THROAT_BINS,
  FIBRE_THROAT_CHUNK_SIZE,
  FIBRE_THROAT_STATE_WORDS,
  FIBRE_THROAT_WGSL,
} from './fibre-throat-wgsl.mjs';

const PIPELINES = new WeakMap();
const UNIFORM_BYTES = 32;
const STATE_BYTES = FIBRE_THROAT_STATE_WORDS * 4;
const HIST_BYTES = (FIBRE_THROAT_BINS + 1) * 4;

async function getPipelines(device) {
  let cached = PIPELINES.get(device);
  if (cached) return cached;
  device.pushErrorScope('validation');
  const module = device.createShaderModule({ label: 'fibre-throat', code: FIBRE_THROAT_WGSL });
  const layout = device.createBindGroupLayout({
    label: 'fibre-throat-bgl',
    entries: [
      { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
      { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      { binding: 5, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      { binding: 6, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      { binding: 7, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
    ],
  });
  const pipelineLayout = device.createPipelineLayout({ label: 'fibre-throat-pl', bindGroupLayouts: [layout] });
  const p = {};
  for (const entryPoint of [
    'streak',
    'zscore_accum',
    'zscore_finalize',
    'combine_minmax',
    'reduce_minmax',
    'evenly_hist',
    'evenly_prefix',
    'evenly_map',
  ]) {
    p[entryPoint] = device.createComputePipeline({
      label: 'fibre-throat-' + entryPoint,
      layout: pipelineLayout,
      compute: { module, entryPoint },
    });
  }
  const err = await device.popErrorScope();
  if (err) throw new Error(`fibre-throat-gpu pipeline error: ${err.message}`);
  cached = { layout, p };
  PIPELINES.set(device, cached);
  return cached;
}

function mkBuf(device, bytes, usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST) {
  return device.createBuffer({
    size: Math.max(16, Math.ceil(bytes / 4) * 4),
    usage,
  });
}

function resolveSteps(half) {
  const rRaw = Math.max(1, Math.round(half));
  if (Number.isNaN(rRaw)) return 0;
  if (!Number.isFinite(rRaw)) throw new RangeError(`fibreThroatGpu: invalid half length ${half}`);
  return rRaw;
}

/** Storage and uniform buffer byte sizes needed by fibreThroat on GPU for a w x h grid. */
export function fibreThroatBufferSizes(w, h, { chunkSize = FIBRE_THROAT_CHUNK_SIZE, minUniformAlignment = 256 } = {}) {
  const n = w * h;
  if (n <= 0) return [];
  const bytes = n * 4;
  const numWg = Math.ceil(n / 256);
  const numChunks = Math.ceil(n / chunkSize);
  const align = Math.max(UNIFORM_BYTES, minUniformAlignment);
  return [bytes, numWg * 12, HIST_BYTES, STATE_BYTES, numChunks * align];
}

function assertDeviceLimits(device, w, h, chunkSize) {
  if (!device) throw new Error('fibreThroatGpu: no WebGPU device');
  const n = w * h;
  if (n <= 0) return;
  const maxBind = device.limits?.maxStorageBufferBindingSize ?? Infinity;
  const maxBuf = device.limits?.maxBufferSize ?? Infinity;
  const minAlign = device.limits?.minUniformBufferOffsetAlignment ?? 256;
  const storageSizes = [n * 4, Math.ceil(n / 256) * 12, HIST_BYTES, STATE_BYTES];
  for (const sz of storageSizes) {
    if (!Number.isSafeInteger(sz) || sz > maxBind || sz > maxBuf) {
      throw new Error(`fibreThroatGpu: a ${w}x${h} sheet exceeds device limits`);
    }
  }
  const uBytes = Math.ceil(n / chunkSize) * Math.max(UNIFORM_BYTES, minAlign);
  if (!Number.isSafeInteger(uBytes) || uBytes > maxBuf) {
    throw new Error(`fibreThroatGpu: uniform buffer for ${w}x${h} exceeds device limits`);
  }
}

/**
 * Encode exact binary64 fibreThroat onto an existing GPUCommandEncoder from resident GPU storage buffers.
 * Caller must keep the returned transient buffers alive until submitted GPU work completes, then call destroy().
 */
export async function encodeFibreThroatGpu(
  device,
  enc,
  { w, h, half, bFibre, bProud, bFdx, bFdy, bOut, packedPaper3 = null, chunkSize = FIBRE_THROAT_CHUNK_SIZE },
) {
  const n = w * h;
  if (n <= 0) return { destroy() {} };
  assertDeviceLimits(device, w, h, chunkSize);
  const pipe = await getPipelines(device);
  const r = resolveSteps(half);
  const bytes = n * 4;
  const numWg = Math.ceil(n / 256);
  const maxPerDim = device.limits?.maxComputeWorkgroupsPerDimension ?? 65535;
  const align = Math.max(UNIFORM_BYTES, device.limits?.minUniformBufferOffsetAlignment ?? 256);
  const numChunks = Math.ceil(n / chunkSize);

  const bDummy = mkBuf(device, 16);
  const bStreak = mkBuf(device, bytes);
  const bComb = mkBuf(device, bytes);
  const bState = mkBuf(device, STATE_BYTES);
  const bWg = mkBuf(device, numWg * 12);
  const bHist = mkBuf(device, HIST_BYTES);
  const bUniform = device.createBuffer({
    size: numChunks * align,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });

  const scratch = [bDummy, bStreak, bComb, bState, bWg, bHist, bUniform];
  const uData = new Uint32Array((numChunks * align) / 4);
  for (let c = 0; c < numChunks; c++) {
    const off = (c * align) / 4;
    uData[off] = w;
    uData[off + 1] = h;
    uData[off + 2] = n;
    uData[off + 3] = r;
    uData[off + 4] = numWg;
    uData[off + 5] = c * chunkSize;
    uData[off + 6] = Math.min(n, (c + 1) * chunkSize);
    uData[off + 7] = packedPaper3 ? 1 : 0;
  }
  device.queue.writeBuffer(bUniform, 0, uData);

  enc.clearBuffer(bState);
  enc.clearBuffer(bHist);

  const bind = (uChunk, s0, s1, s2, d0) => device.createBindGroup({
    layout: pipe.layout,
    entries: [
      { binding: 0, resource: { buffer: bUniform, offset: uChunk * align, size: UNIFORM_BYTES } },
      { binding: 1, resource: { buffer: s0 } },
      { binding: 2, resource: { buffer: s1 } },
      { binding: 3, resource: { buffer: s2 } },
      { binding: 4, resource: { buffer: d0 } },
      { binding: 5, resource: { buffer: bState } },
      { binding: 6, resource: { buffer: bWg } },
      { binding: 7, resource: { buffer: bHist } },
    ],
  });

  const dispatchPass = (name, bg, count, wgSize = 256) => {
    const pass = enc.beginComputePass({ label: 'fibre-throat-' + name });
    pass.setPipeline(pipe.p[name]);
    pass.setBindGroup(0, bg);
    if (wgSize === 0) pass.dispatchWorkgroups(count, 1, 1);
    else dispatch1D(pass, count, wgSize, maxPerDim);
    pass.end();
  };

  // 1. Binary64 directional fibre streak walk
  dispatchPass('streak', bind(0, bFibre, bFdx, bFdy ?? bDummy, bStreak), n, 256);

  // 2. Exact sequential left-to-right binary64 moments (chunked to avoid GPU watchdog timeouts on huge grids)
  for (let c = 0; c < numChunks; c++) {
    dispatchPass('zscore_accum', bind(c, bStreak, bProud, bDummy, bComb), 1, 0);
  }

  // 3. Finalize zscore means and standard deviations
  dispatchPass('zscore_finalize', bind(0, bDummy, bDummy, bDummy, bComb), 1, 0);

  // 4. Combine zf(streak) + 0.5 * zp(proud) into f32 and reduce per-workgroup min/max/NaN
  dispatchPass('combine_minmax', bind(0, bStreak, bProud, bDummy, bComb), n, 256);

  // 5. Global min/max/NaN and k = (4096 - 1e-6) / (hi - lo)
  dispatchPass('reduce_minmax', bind(0, bDummy, bDummy, bDummy, bStreak), 1, 0);

  // 6. Exact binary64 histogram bin accumulation
  dispatchPass('evenly_hist', bind(0, bComb, bDummy, bDummy, bStreak), n, 256);

  // 7. Inclusive prefix sum over 4097 histogram bins
  dispatchPass('evenly_prefix', bind(0, bDummy, bDummy, bDummy, bStreak), 1, 0);

  // 8. Map onto -0.5..0.5 preserving exact binary64 interpolation and f32 rounding
  dispatchPass('evenly_map', bind(0, bComb, packedPaper3 ?? bDummy, bDummy, bOut), n, 256);

  return {
    destroy() {
      for (const b of scratch) b.destroy();
    },
  };
}

/**
 * Compute exact GPU fibreThroat matching CPU fibreThroat({ w, h, fibre, proud, fdx, fdy }, half) bit-for-bit.
 */
export async function fibreThroatGpu(device, { w, h, fibre, proud, fdx, fdy }, half, opts = {}) {
  const n = w * h;
  if (!device) throw new Error('fibreThroatGpu: no WebGPU device');
  if (n <= 0) return new Float32Array(0);
  const chunkSize = opts.chunkSize ?? FIBRE_THROAT_CHUNK_SIZE;
  assertDeviceLimits(device, w, h, chunkSize);

  const bytes = n * 4;
  const bFibre = mkBuf(device, bytes);
  const bProud = mkBuf(device, bytes);
  const bFdx = mkBuf(device, bytes);
  const bFdy = mkBuf(device, bytes);
  const bOut = mkBuf(device, bytes);
  const bRead = device.createBuffer({
    size: Math.max(16, bytes),
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  });
  let transient = null;
  try {
    device.pushErrorScope('validation');
    const fFibre = fibre instanceof Float32Array ? fibre : Float32Array.from(fibre);
    const fProud = proud instanceof Float32Array ? proud : Float32Array.from(proud);
    const fFdx = fdx instanceof Float32Array ? fdx : Float32Array.from(fdx);
    const fFdy = fdy instanceof Float32Array ? fdy : Float32Array.from(fdy);
    device.queue.writeBuffer(bFibre, 0, fFibre, 0, n);
    device.queue.writeBuffer(bProud, 0, fProud, 0, n);
    device.queue.writeBuffer(bFdx, 0, fFdx, 0, n);
    device.queue.writeBuffer(bFdy, 0, fFdy, 0, n);

    const enc = device.createCommandEncoder({ label: 'fibre-throat' });
    transient = await encodeFibreThroatGpu(device, enc, {
      w, h, half, bFibre, bProud, bFdx, bFdy, bOut, chunkSize,
    });
    enc.copyBufferToBuffer(bOut, 0, bRead, 0, bytes);
    device.queue.submit([enc.finish()]);

    const err = await device.popErrorScope();
    if (err) throw new Error(`fibre-throat-gpu validation error: ${err.message}`);

    await bRead.mapAsync(GPUMapMode.READ);
    const out = new Float32Array(bRead.getMappedRange(0, bytes)).slice();
    bRead.unmap();
    return out;
  } finally {
    transient?.destroy();
    for (const b of [bFibre, bProud, bFdx, bFdy, bOut, bRead]) b.destroy();
  }
}
