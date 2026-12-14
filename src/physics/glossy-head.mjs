// Only water left after the available pores have drunk can sustain a flooded
// glossy mixing head. A deep, freshly laid brush stroke on dry paper is still
// absorbing into its pores and stays strictly below the glossy floor.
// Match the float32 storage arithmetic used by the GPU at both subtractions.
export const glossyHead = (water, pores, capacity) => Math.fround(water - Math.max(0, Math.fround(capacity - pores)));
