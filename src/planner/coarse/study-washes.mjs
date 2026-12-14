// Entry point for study-driven wash planning (0.6 coarse-regions planner).
// The legacy flat cluster reader was retired in 0.6; all study plans route to planCoarseWashes.
import { planCoarseWashes } from './coarse-plan.mjs';
export { nestParents } from './study-families.mjs';
export { GLAZE_STEP_L } from '../washes/touch-layer.mjs';
export { READ } from './study-clusters.mjs';
export { labToRgb } from '../../palette/colour.mjs';
export const planStudyWashes = planCoarseWashes;
