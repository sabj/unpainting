// The painter's --gpu option. A painting runs on the GPU only: 'on' (the default) and 'auto' both mean the GPU, and a
// missing GPU stops the run. 'off' (or 'cpu') is taken only by a run that paints nothing: --valuepreviewonly 1, the
// plan alone (`paint ... plan`), which stops before the sheet exists. Anything else asking for the CPU is refused.
export const GPU_ONLY_GUIDANCE = 'Unpainting paints on the GPU only (WebGPU through the `webgpu` package; Metal on a Mac). ' +
  'Leave out --gpu, or pass --gpu on. --gpu off is only for --valuepreviewonly 1, the plan alone, which paints nothing';

/** 'on' or 'off' for `value` (the option as given, or undefined); throws when a painting asks for the CPU. */
export function painterGpuMode(value, { valuePreviewOnly = false, phaseExit = '' } = {}) {
  const mode = value ?? 'on';
  if (mode === 'on' || mode === 'auto') return 'on';
  if (mode !== 'off' && mode !== 'cpu') throw new Error(`--gpu takes on or auto (both the GPU), not ${mode}. ${GPU_ONLY_GUIDANCE}`);
  // PHASE_EXIT=drawing-phases-dry carries the plan run on into laying the drawing, which would paint on the CPU
  if (valuePreviewOnly && phaseExit !== 'drawing-phases-dry') return 'off';
  throw new Error(`--gpu ${mode}: there is no CPU painter. ${GPU_ONLY_GUIDANCE}`);
}
