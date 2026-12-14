// The cloud studio's ten paints, exactly as scripts/lab/clouds-101-proof.mjs gets them from
// physicalPigment(BOX[key]) in src/palette/box.mjs: Kubelka-Munk absorption K and scattering S per channel, with
// density rho, staining power omega and granulation gamma for the sheet physics. Baked here because the site
// serves demos/ only; clouds.test.mjs checks every number against the source. DOM free.
export const PIG_KEYS = Object.freeze(['ultramarine', 'phthaloblue', 'cerulean', 'hansa', 'ochre', 'rawsienna', 'sienna', 'umber', 'rose', 'paynes']);

export const PIGMENTS = Object.freeze([
  { K: [0.4625347572, 0.2934253546, 0.04963022963], S: [0.005, 0.005, 0.005], rho: 0.047, omega: 0.5, gamma: 0.85, name: 'French ultramarine', dUm: 2, rhoP: 2350, floc: 0.3, key: 'ultramarine' },
  { K: [0.4860658687, 0.2343756421, 0.1063392197], S: [0.005, 0.005, 0.005], rho: 0.032, omega: 20, gamma: 0, name: 'phthalo blue', dUm: 0.08, rhoP: 1600, key: 'phthaloblue' },
  { K: [0.5019491351, 0.206011688, 0.09003471657], S: [0.07, 0.07, 0.07], rho: 0.1, omega: 0.5, gamma: 0.85, name: 'cerulean blue', dUm: 1.5, rhoP: 5000, floc: 0.3, key: 'cerulean' },
  { K: [0, 0.05643461704, 0.547097006], S: [0.005, 0.005, 0.005], rho: 0.03, omega: 20, gamma: 0, name: 'hansa yellow', dUm: 0.2, rhoP: 1500, key: 'hansa' },
  { K: [0.02735625019, 0.2270827159, 0.5001850415], S: [0.07, 0.07, 0.07], rho: 0.07, omega: 0.5, gamma: 0.55, name: 'yellow ochre', dUm: 2, rhoP: 3500, floc: 0.15, key: 'ochre' },
  { K: [0.06086272546, 0.2609077335, 0.480336219], S: [0.02, 0.02, 0.02], rho: 0.06, omega: 0.5, gamma: 0.55, name: 'raw sienna', dUm: 2, rhoP: 3000, floc: 0.15, key: 'rawsienna' },
  { K: [0.0679688046, 0.3386881897, 0.4279842891], S: [0.02, 0.02, 0.02], rho: 0.068, omega: 0.5, gamma: 0.55, name: 'burnt sienna', dUm: 1.25, rhoP: 3400, floc: 0.15, key: 'sienna' },
  { K: [0.190481026, 0.3305406907, 0.3961815625], S: [0.02, 0.02, 0.02], rho: 0.066, omega: 0.5, gamma: 0.25, name: 'burnt umber', dUm: 1.5, rhoP: 3300, key: 'umber' },
  { K: [0, 0.446958506, 0.3205122367], S: [0.005, 0.005, 0.005], rho: 0.03, omega: 20, gamma: 0, name: 'quinacridone rose', dUm: 0.1, rhoP: 1500, key: 'rose' },
  { K: [0.3405382242, 0.3199060191, 0.2901617769], S: [0.0182, 0.0182, 0.0182], rho: 0.03732, omega: 0.5, gamma: 0.102, name: "Payne's grey", dUm: 0.8662, rhoP: 1866, floc: 0.036, key: 'paynes' },
].map(p => Object.freeze(p)));

export const IDX = Object.freeze(Object.fromEntries(PIG_KEYS.map((k, i) => [k, i])));
export const NK = PIGMENTS.length;
export const PAPER_RGB = Object.freeze([249, 246, 239]);
