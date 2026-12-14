import test from 'node:test';
import assert from 'node:assert/strict';
import { makePaper } from '../physics/paper.mjs';
import { createSheet, deposit, step, DEFAULTS } from '../physics/sheet.mjs';
import { measurePaper } from '../planner/washes/wetdry.mjs';
import { resetChecks, setStrict, continuedSummary } from '../physics/checks.mjs';
import { layIntoWetBed } from './wet-steps.mjs';

const pigments = [{ K: [0.35, 0.49, 0.66], S: [0.06, 0.025, 0.014], rho: 0.05, omega: 1.4, gamma: 0.15 }];
// a fresh glossy wash on a tiny sheet, and a footprint that runs past it onto dry paper
const glossyWash = () => {
  const w = 24, sheet = createSheet(makePaper(w, w, { seed: 9 }), pigments), wash = [], wide = [];
  for (let y = 4; y < 20; y++) for (let x = 4; x < 20; x++) { deposit(sheet, y * w + x, .8, [.05]); wash.push(y * w + x); }
  for (let y = 4; y < 20; y++) for (let x = 0; x < w; x++) wide.push(y * w + x);
  step(sheet);
  return { sheet, wash, wide };
};
const quiet = fn => { const log = console.log, lines = []; console.log = (...a) => lines.push(a.join(' ')); try { return [fn(), lines]; } finally { console.log = log; } };
const lay = (sheet, cells) => layIntoWetBed({ paper: measurePaper(sheet, cells, false, { uniform: false }), observe: () => measurePaper(sheet, cells, false, { uniform: false }), step: o => step(sheet, o), O: DEFAULTS, info: { id: 'test' } });

test('a wet-on-wet stroke into a fresh glossy wash waits for the shine to go off, then is laid', () => {
  resetChecks();
  const { sheet, wash } = glossyWash();
  assert.ok(measurePaper(sheet, wash).waterMax > .15, 'the wash starts glossy');
  const [{ paper, wetWaits }] = quiet(() => lay(sheet, wash));
  assert.ok(wetWaits > 0, 'it waited');
  assert.ok(paper.waterP50 <= .15 || paper.moistShare < .7, 'it stopped waiting when the typical cell lost its shine, or at the damp limit');
  resetChecks();
});

test('the charge waits for the typical bed cell to lose its shine, not the wettest', () => {
  // a bed as Trumbull's lanes leave it: one spot stays glossy for a long time while the typical cell drains fast
  resetChecks();
  let t = 0;
  const bed = () => ({ cells: 100, moistShare: .9, waterMax: Math.max(0, .6 - .002 * t), waterP50: Math.max(0, .3 - .02 * t), saturationMax: .9 });
  const [{ paper, wetWaits }] = quiet(() => layIntoWetBed({ paper: bed(), observe: bed, step: () => { t += .1; }, O: DEFAULTS, info: { id: 'test' } }));
  assert.ok(wetWaits > 0, 'it waited for the shine');
  assert.ok(paper.waterP50 <= .15 && paper.waterP50 >= DEFAULTS.filmDepth, `charged as the typical cell lost its shine, still a film: ${paper.waterP50.toFixed(3)}`);
  resetChecks();
});

test('a footprint that is never evenly wet is laid, logged and counted, not thrown', () => {
  resetChecks();
  const { sheet, wide } = glossyWash();
  const [{ wetWaits }, lines] = quiet(() => lay(sheet, wide));
  assert.equal(wetWaits, 0, 'too little of it is damp to wait for');
  assert.match(lines.join('\n'), /continued past wet wash laid on uneven paper .*"id":"test"/);
  assert.equal(continuedSummary().checks['wet wash laid on uneven paper'].count, 1);
  resetChecks();
});

test('--strict 1 restores the wet-wash stop', () => {
  resetChecks(); setStrict(true);
  try { const { sheet, wide } = glossyWash(); assert.throws(() => lay(sheet, wide), /wet wash laid on uneven paper/); }
  finally { resetChecks(); }
});

test('a small just-laid bed that runs out of its footprint below the damp limit is wetted again, then the stroke lands on an even bed (Cezanne 0.6.1)', () => {
  // as Cezanne's 54-cell charge met it: 94% damp and just glossy before the first step, 56% damp after it (the water ran
  // out of the footprint as it settled); the caller's bed preparation wets it again
  resetChecks(); setStrict(true);
  try {
    let state = { cells: 54, moistShare: .944, waterMax: .177, waterP50: .1524, saturationMax: .34 }, rewets = 0;
    const observe = () => ({ ...state });
    const step = () => { if (state.moistShare > .9) state = { ...state, moistShare: .556, waterP50: .056, waterMax: .152 }; };
    const rewet = () => { rewets++; state = { ...state, moistShare: .93, waterP50: .1, waterMax: .14 }; return observe(); };
    const [{ paper, rewetted }] = quiet(() => layIntoWetBed({ paper: observe(), observe, step, O: DEFAULTS, info: { id: 'cezanne' }, rewet }));
    assert.equal(rewets, 1); assert.equal(rewetted, true);
    assert.ok(paper.moistShare >= .7 && paper.waterP50 <= .15, 'the stroke meets an even, damp bed');
  } finally { resetChecks(); }
});

test('a bed that was never damp is not wetted again: it is laid as it stands and counted (and stopped on under --strict 1)', () => {
  resetChecks();
  let rewets = 0;
  const bed = () => ({ cells: 100, moistShare: .4, waterMax: .3, waterP50: .02, saturationMax: .5 });
  const [{ rewetted }] = quiet(() => layIntoWetBed({ paper: bed(), observe: bed, step: () => {}, O: DEFAULTS, info: { id: 'dry' }, rewet: () => { rewets++; return bed(); } }));
  assert.equal(rewets, 0); assert.equal(rewetted, false);
  resetChecks();
});
