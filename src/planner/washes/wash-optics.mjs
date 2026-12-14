// The drawn substrate and transparent wash film are separate optical layers.
// Coverage and weight come from the submitted vector outlines at sheet resolution.
import { layVectors, inkForDarkness } from '../drawing/ink-vectors.mjs';
import { strokesToLay } from '../drawing/drawing-default.mjs';
import { colourLight, filmOverGround } from '../config/mass-tone.mjs';
import { opticalMix } from '../config/optical-mix.mjs';
import { monoAt } from '../config/mono-mix.mjs';
import { studyOnPaper } from '../coarse/study-colour.mjs';
import { labOf } from '../../palette/colour.mjs';
import { renderLayers } from '../../physics/km.mjs';

const linear = x => x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
const encoded = x => x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055;

export function readDrawnGround({ doc, lines, ink, graphite, fill, paper, w, h, pw, ph, sheetWidthMm }) {
  if (!doc?.strokes.length) return null;
  const strokes = strokesToLay(doc, lines).strokes;
  const layers = [], pigments = [];
  for (const [pencil, pigment] of [[true, graphite], [false, ink]]) {
    const selected = strokes.filter(s => (doc.medium === 'pencil' || s.medium === 'graphite') === pencil && !(pencil && doc.medium !== 'pencil' && s.wash));
    if (!selected.length) continue;
    if (!pigment) throw new Error('prepared drawing lacks its declared pigment');
    const field = new Float32Array(w * h);
    const inkOf = inkForDarkness(t => {
      const rgb = renderLayers([[Float32Array.of(t)]], [pigment], Uint8Array.of(255, 255, 255), 1);
      return 1 - (rgb[0] + rgb[1] + rgb[2]) / 765;
    });
    layVectors({ ...doc, strokes: selected }, field, w, h, sheetWidthMm / w, inkOf, { fill });
    pigments.push(pigment);
    layers.push(field);
  }
  if (!layers.length) return null;
  const n = w * h, paperField = new Uint8Array(n * 3);
  for (let q = 0; q < n; q++) paperField.set(paper, 3 * q);
  const empty = layers.length > 1 ? new Float32Array(n) : null;
  const sheets = layers.map((field, j) => pigments.map((_, i) => i === j ? field : empty));
  const rgb = renderLayers(sheets, pigments, paperField, n);
  const pn = pw * ph, total = new Uint32Array(pn), marked = new Uint32Array(pn);
  const sums = new Float64Array(3 * pn);
  let markedNative = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = y * w + x, q = Math.floor((y + 0.5) * ph / h) * pw + Math.floor((x + 0.5) * pw / w);
    total[q]++;
    if (!layers.some(layer => layer[p] > 0)) continue;
    markedNative++;
    marked[q]++;
    for (let c = 0; c < 3; c++) sums[3 * q + c] += linear(rgb[3 * p + c] / 255);
  }
  return {
    coverage: markedNative / n,
    region(cells) {
      const sum = [0, 0, 0];
      let n = 0, drawn = 0;
      for (const q of cells) {
        n += total[q]; drawn += marked[q];
        for (let c = 0; c < 3; c++) sum[c] += sums[3 * q + c];
      }
      return drawn ? { coverage: drawn / n, reflectance: sum.map(v => encoded(v / drawn)) } : null;
    },
  };
}

// At the transparency boundary the light returned by the backing equals that
// scattered back by the pigment itself (the same film on an ideal black backing).
// A resolved line must also remain distinguishable at the sheet's 8-bit precision.
export function fitTransparentWash(rgb, under, { pigments, paper, reference, mono, drawing, peak = 1, record }) {
  const target = studyOnPaper(rgb, paper, reference);
  const aim = colourLight(...target), backing = paper.map(c => c / 255);
  const mix = mono ? monoAt(mono, labOf(target, 0, reference)[0]) : opticalMix(target, under, pigments, paper);
  const optical = (amounts, key) => backing.map((_, c) =>
    amounts.reduce((v, a, j) => v + a * (pigments[j][key]?.[c] ?? 0), 0));
  const k0 = optical(under, 'K'), s0 = optical(under, 'S');
  // An absorption-only fit can stall over coloured underpaint. In that case
  // choose the pan whose absorption most closely points towards the remaining deficit.
  if (!mix.some(v => v > 0)) {
    const deficit = backing.map((v, c) => filmOverGround(k0[c], s0[c], v) - target[c] / 255);
    let best = -Infinity, index = -1;
    for (const [j, p] of pigments.entries()) {
      const magnitude = Math.hypot(...p.K);
      if (!magnitude) continue;
      const projection = p.K.reduce((sum, v, c) => sum + v * deficit[c], 0) / magnitude;
      if (projection > best) { best = projection; index = j; }
    }
    if (index >= 0) mix[index] = 1;
  }
  const fit = mix => {
    const k = optical(mix, 'K'), s = optical(mix, 'S');
    const observed = t => {
      const mean = [], open = [], line = [], body = [];
      for (let c = 0; c < 3; c++) {
        const K = k0[c] + t * k[c], S = s0[c] + t * s[c];
        open[c] = filmOverGround(K, S, backing[c]);
        body[c] = filmOverGround(K, S, 0);
        line[c] = drawing ? filmOverGround(K, S, drawing.reflectance[c]) : open[c];
        const f = drawing?.coverage ?? 0;
        mean[c] = 255 * encoded((1 - f) * linear(open[c]) + f * linear(line[c]));
      }
      const visible = !drawing || open.some((r, c) => Math.round(r * 255) !== Math.round(line[c] * 255));
      const returned = open.reduce((a, v) => a + v, 0), scattered = body.reduce((a, v) => a + v, 0);
      return { rgb: mean, light: colourLight(...mean), transparent: returned - scattered >= scattered, visible };
    };
    const initial = observed(0), zero = under.map(() => 0);
    if (initial.light <= aim || !initial.transparent) {
      return { amounts: zero, reason: initial.light <= aim ? 'underlayer already supplies value' : 'underlayer at transparency boundary', error: 0 };
    }
    if (!mix.some(v => v > 0)) {
      if (!pigments.some(p => p.K.some(v => v > 0))) throw new Error('unreachable value: palette has no absorption');
      throw new Error('unreachable value: palette supplies no usable mixture');
    }
    const stillNeedsPaint = t => {
      const mean = observed(t), strongest = peak > 1 ? observed(t * peak) : mean;
      return mean.light > aim && strongest.transparent && (!initial.visible || strongest.visible);
    };
    let lo = 0, hi = 1;
    // Stop at the optical asymptote when the palette cannot reach the target.
    while (stillNeedsPaint(hi)) {
      if (observed(hi).light === observed(2 * hi).light) break;
      lo = hi;
      hi *= 2;
    }
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) / 2;
      if (stillNeedsPaint(mid)) lo = mid; else hi = mid;
    }
    const end = observed(hi * peak);
    // The inverse colour fit is a proposal, not permission to darken a
    // coloured undercoat until luminance alone matches. An already absorbed
    // channel cannot be restored by a transparent charge. Keep the best
    // reachable colour along this same physical mixture, including no addition.
    const errorAt = t => observed(t).rgb.reduce((sum,v,c)=>sum+(target[c]-v)**2,0);
    if (under.some(v=>v>0) && lo>0) {
      let at=0, error=errorAt(0), step=lo/16;
      for(let i=1;i<=16;i++){const t=i*step,e=errorAt(t);if(e<error){at=t;error=e;}}
      let a=Math.max(0,at-step), b=Math.min(lo,at+step);
      for(let i=0;i<36;i++){
        const c=a+(b-a)/3,d=b-(b-a)/3;
        if(errorAt(c)<=errorAt(d))b=d;else a=c;
      }
      const t=(a+b)/2;
      if(errorAt(t)<error)at=t;
      lo=at;
    }
    const mean = observed(lo);
    const error = mean.rgb.reduce((sum, v, c) => sum + (target[c] - v) ** 2, 0);
    const reason = !end.transparent ? 'backing and scattered return meet'
      : !end.visible && initial.visible ? 'line reaches sheet quantization' : 'mass tone';
    return { amounts: mix.map(v => v * lo), reason, error, light: mean.light };
  };
  let best = fit(mix);
  if (!mono && best.light != null && best.light > aim + Number.EPSILON * Math.max(aim, 1) &&
      (best.reason !== 'mass tone' || Math.round(best.light) !== Math.round(aim))) {
    for (let j = 0; j < pigments.length; j++) {
      if (!pigments[j].K.some(v => v > 0)) continue;
      const single = fit(mix.map((_, i) => Number(i === j)));
      if (single.error < best.error) best = single;
    }
  }
  record?.(best.reason);
  return best.amounts;
}
