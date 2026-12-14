// One stage-selection contract for every run, from what is on the sheet.
//
// Frame 0 is the blank sheet. Each frame is read as ink density against the run's own paper, d = 1 - L / paper,
// where paper is the mean of the lightest tenth of frame 0, less frame 0's own density (paper grain) and clamped to
// 0..1. A pixel carries wash when its density at the area scale (a Gaussian of 1.5% of the width) is over 0.04, it has
// tone itself under 0.45, and it is not a line peak: a pen line, the paper beside it and a solid inked mass are the
// pen's, not a wash. Every stage is then defined against the run's own final
// frame, with one rule for every run. No tags, stage names or frame counts are read, so a run cannot pick its own
// stages and recording cadence cannot move them.
//
//   A  end of the first pen: the last frame before the first wash-led step. A step is wash-led when it lays half or
//      more of its new density in wash pixels, or when under a quarter of it is finer than the area scale (a tint
//      too pale to count as wash pixels is still a wash, not a line). A run whose first marks are wash-led has no pen
//      stage.
//   B  end of the first wash pass: the first frame after A whose wash coverage reaches half its final coverage, kept
//      before D.
//   D  the darks: the first frame where the darkest decile of the final painting reaches 50% of its final density.
//   H  the late stage: the first frame at 85% of the total paint laid, so late pen and accents are inside it.
//   I  the final frame.
//
// A stage a run does not reach (a run with no pen has no A) is null. Stages may share a frame; the reason says so.
//
// DOM free: callers hand in grey images as { data: Float32Array of luminance 0..255, width, height }.





/** The rule's constants, frozen before any result is seen. */
export const RULE = Object.freeze({
  blurFrac: 0.015,    // the area scale: a Gaussian of 1.5% of the width separates a wash from a line
  minStep: 0.002,     // increments under this mean density are ignored (noise, JPEG)
  washLevel: 0.04,    // wash: area density over this,
  toneMin: 0.03,      // the pixel's own density over this,
  linePeak: 0.08,     // and the pixel no more than this over its area density,
  inkLevel: 0.45,     // and under this: a solid inked mass is the pen's, not a wash
  washLed: 0.5,       // A: a step is wash-led when half or more of its new density lands in wash pixels,
  fineLed: 0.25,      // or when under a quarter of its new density is finer than the area scale
  washHalf: 0.5,      // B: half the final wash coverage
  darkDecile: 0.9,    // D: the pixels at or over the 90th percentile of the final density
  darkHalf: 0.5,      // D: at half their final density
  lateShare: 0.85,    // H: 85% of the total paint laid
});

/** Paper luminance: the mean of the lightest tenth. */
function paperOf(img) {
  const v = Float32Array.from(img.data).sort();
  const top = v.subarray(Math.floor(v.length * 0.9));
  return top.reduce((a, b) => a + b, 0) / Math.max(1, top.length);
}

/** Ink density against a paper luminance. */
export function density(img, paper) {
  const out = new Float32Array(img.data.length);
  for (let i = 0; i < out.length; i++) out[i] = Math.min(1, Math.max(0, 1 - img.data[i] / paper));
  return out;
}

/** A separable Gaussian by three box passes. Returns a new array. */
export function blur(data, w, h, sigma) {
  const r = Math.max(1, Math.round(Math.sqrt((12 * sigma * sigma) / 3 + 1) / 2));
  let a = Float32Array.from(data), b = new Float32Array(data.length);
  const pass = (src, dst, horizontal) => {
    const n = horizontal ? w : h, lines = horizontal ? h : w;
    for (let l = 0; l < lines; l++) {
      const at = k => (horizontal ? l * w + k : k * w + l);
      let sum = 0;
      for (let k = -r; k <= r; k++) sum += src[at(Math.min(n - 1, Math.max(0, k)))];
      for (let k = 0; k < n; k++) {
        dst[at(k)] = sum / (2 * r + 1);
        sum += src[at(Math.min(n - 1, k + r + 1))] - src[at(Math.max(0, k - r))];
      }
    }
  };
  for (let p = 0; p < 3; p++) { pass(a, b, true); pass(b, a, false); }
  return a;
}

const mean = xs => { let s = 0; for (let i = 0; i < xs.length; i++) s += xs[i]; return s / Math.max(1, xs.length); };


const pct = x => `${Math.round(x * 100)}%`;
