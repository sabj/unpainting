// Split measured neighbour differences at the minimum within-group squared error.
// The lower group describes variation inside passages at this study resolution.
export function studyContrast(L, A, B, width, height) {
  const steps = new Float64Array(Math.max(0, (width - 1) * height + width * (height - 1))); let count = 0; // (numbers sort themselves, 30 times faster than by a comparison)
  const add = (a, b) => { steps[count++] = Math.hypot(L[a] - L[b], A[a] - A[b], B[a] - B[b]); };
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const q = y * width + x;
    if (x) add(q - 1, q);
    if (y) add(q - width, q);
  }
  steps.sort();
  const total = steps.reduce((a, b) => a + b, 0);
  let sum = 0, best = 0, within = 0;
  for (let i = 1; i < steps.length; i++) {
    sum += steps[i - 1];
    if (steps[i] === steps[i - 1]) continue;
    const remaining = steps.length - i;
    const difference = sum / i - (total - sum) / remaining;
    const separation = i * remaining * difference ** 2;
    if (separation > best) {
      best = separation;
      within = steps[i - 1];
    }
  }
  return within;
}
