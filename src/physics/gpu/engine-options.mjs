/**
 * The GPU engine's settings from a host's environment variables. The engine reads no environment itself: a host calls
 * this once when it puts a sheet on the GPU and hands the result over. A browser passes its own object; {} is the defaults.
 */
export function engineOptions(env = {}) {
  const on = name => env[name] === '1', resident = on('GPU_RESIDENT');
  return Object.freeze({
    resident,                                              // brushes stay on the GPU between strokes, strokes go in batches
    asyncDry: resident && on('GPU_ASYNC_DRY'),             // a dry is queued, its metadata read later
    ignoreSignedZero: env.GPU_SIGNED_ZERO === 'ignore',    // Fast: -0 pigment is zero
    edgeLag: Math.max(0, Number(env.GPU_EDGE_LAG) || 0),   // steps the edge feed's geometry may trail a stroke's front
    sparseAll: env.GPU_SPARSE_ALL !== '0',                 // one dispatch builds a step's tile list
    gates: on('GPU_GATES'),                                // solver rounds stop on the GPU; for a driver that does not check each count
    skipZeroLayer: on('GPU_SKIP_ZERO_LAYER'),              // the fixed bed's sum passes over empty layers
    strokePlanMiB: env.GPU_STROKE_PLAN_MIB,                // stroke-plan-budget.mjs planMiB
    fastDryChunk: env.GPU_FAST_DRY_CHUNK,                  // stepfull.mjs fastDryChunk
    profile: on('GPU_PROF'), profileSerial: on('GPU_PROF') && on('GPU_PROF_SERIAL'),
    timestamps: on('GPU_TIMESTAMPS'), timestampKernels: on('GPU_TIMESTAMP_KERNELS'), timestampStride: Number(env.GPU_TIMESTAMP_STRIDE) || undefined,
    fakeDeviceError: Number(env.GPU_FAKE_DEVICE_ERROR) || 0, // device-health.mjs: a synthetic error on the Nth op
  });
}
