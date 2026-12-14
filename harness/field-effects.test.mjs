// Deliberately never serialize _valuePlan. Compare only inputs consumed by the physical executor,
// using its own path/technique/brush/load/softening functions. Metadata edits cannot satisfy this gate.
import test from 'node:test';
import assert from 'node:assert/strict';
import { planScriptWashes } from '../src/planner/script/script-washes.mjs';
import { SCHEMA_FIELDS } from '../src/planner/script/script-schema.mjs';
import { valueTechnique } from '../src/planner/config/value-shared.mjs';
import { scriptStrokePaths } from '../src/planner/script/script-stroke-paths.mjs';
import { scriptBrushOptions, scriptWaterLoad } from '../src/planner/script/script-brush.mjs';
import { loadPhysical, splitLoads } from '../src/planner/config/brushes.mjs';
import { loadFactor, gradedLoads } from '../src/painter/script-exec.mjs';
import { softenWhere, softenBrushCells, shouldSoftenEdge } from '../src/planner/coarse/value-soften.mjs';
import { isDampPassage, underOf } from '../src/planner/config/damp-swatch.mjs';
import { boxPigment, BOX } from '../src/palette/box.mjs';

const keys = ['ochre', 'umber'], pigments = keys.map(key => ({ ...boxPigment(BOX.find(p => p.key === key)), key }));
const rect = [[4,4],[43,4],[43,36],[4,36]], inner = [[12,12],[30,12],[30,28],[12,28]];
const kit = { round: { shape: 'round', widthMm: 6 }, wide: { shape: 'round', widthMm: 10 }, flat: { shape: 'flat', widthMm: 6 } };
const base = { id: 'a', kind: 'wash', stage: 2, region: rect, brush: 'round', paint: { pigments: { ochre: 1 } }, handling: { direction: 0 } };
const PB = loadPhysical({ root: new URL('..', import.meta.url).pathname, W2: 96, H2: 80,
  opt: (k,d) => k === 'sheetmm' ? '48' : d, num: (k,d) => k === 'physical' ? 1 : k === 'sheetmm' ? 48 : d });
function compile(patch = {}, script = {}) {
  const p = typeof patch === 'function' ? patch(structuredClone(base)) : { ...structuredClone(base), ...patch };
  const log = console.log; console.log = () => {};
  try { return planScriptWashes({ script: { format: 'painting-script 2', sheet: { widthMm: 48, heightMm: 40 }, brushes: kit, palette: keys, passages: [p], ...script }, pigments, k: 2, w: 96, h: 80, sheetWidthMm: 48 }); }
  finally { console.log = log; }
}
function consumed(out) {
  return out.layers.map(l => ({ stage: l.value, keepWet: Boolean(l._keepWet),
    erase: l._erase ? { width: l._erase.widthMm, wait: l._erase.wait, strokes: l._erase.strokes } : null,
    lift: l._lift ? { width: l._lift.widthMm, flat: l._lift.flat, strength: l._lift.strength, feather: l._lift.feather, wait: l._lift.wait, strokes: l._lift.strokes } : null,
    blot: l._blot ? { width: l._blot.widthMm, strength: l._blot.strength, pigmentShare: l._blot.pigmentShare, wait: l._blot.wait, contacts: l._blot.contacts } : null,
    shapes: l.shapes.map(sh => {
      const intent = sh._valuePlan, { valuePlan: _metadata, ...technique } = valueTechnique(intent);
      const paths = scriptStrokePaths(intent.strokes, { scale: 1, cellsPerMm: 2, splay: .03 });
      const strokes = paths.map((path, i) => {
        const st = intent.strokes[i], r = Math.max(...path.map(q => q.r));
        const split = p => splitLoads(p, PB.strokeLoadCells(st.kit, r, technique.name));
        const loads = intent.script.grade ? gradedLoads(path, split) : split(path);
        return { path, brush: scriptBrushOptions(st.kit, r, PB.cfg), upright: st.held === 'fixed' ? true : false,
          water: scriptWaterLoad(technique.water, st, true), charge: st.charge ?? 1,
          loads: loads.map(p => ({ path: p, factor: loadFactor(intent.script.grade, st, p, 2), laneEnd: p.laneEnd ?? false })) };
      });
      const ownCells = Math.max(...paths.flat().map(p => p.r));
      const r = softenBrushCells(['rigger','round4','round8','round12'].map(k => PB.half(k)), { ownCells, supportCells: intent.resolution.estimatedSupportWidthCells });
      const soft = r && shouldSoftenEdge(intent) ? softenWhere({ ...intent.edges, w: 96, h: 80, reach: Math.ceil(r) + 1 }) : null;
      return { mix: sh.mix, technique, glossy: Boolean(intent.glossy), strokes, damp: isDampPassage(sh, .5) ? underOf(sh) : 0,
        soft: soft ? [...soft].flatMap((v,i) => v ? [i] : []) : [], drySession: out.layers.indexOf(l) };
    }) }));
}
const effect = (p = {}, s = {}) => consumed(compile(p,s));
const coverage = new Map();
const probe = (fields, name, fn) => {
  for (const key of fields.split(' ')) coverage.set(key, 'probe');
  test(name, fn);
};
const changed = (patch, before = {}, script = {}) => assert.notDeepEqual(effect(patch, script), effect(before, script));
const refuse = (field, patch) => assert.throws(() => compile(patch), e => /passage a/.test(e.message) && e.message.includes(field));
const scattered = { kind: 'strokes', count: 4, handling: { direction: 20 } };
const line = p => { delete p.region; return { ...p, handling: {}, kind: 'lines', paths: [[[6,8],[20,14],[38,10]]] }; };
const written = st => p => { delete p.region; return { ...p, handling: {}, kind: 'strokes', strokes: [{ points: [[6,8],[32,12]], ...st }] }; };
const placed = st => p => { delete p.region; return { ...p, handling: {}, kind: 'strokes', strokes: [{ from: [8,10], direction: 30, lengthMm: 10, ...st }] }; };

probe('passage.kind passage.stage passage.brush passage.region passage.regions passage.strokes passage.paths', 'kind, stage, brush and geometry reach physical paths or ordering', () => {
  for (const patch of [{ stage: 5 }, { brush: 'wide' }, { region: inner }, { ...scattered }, line, written({}), p => { delete p.region; return { ...p, regions: [inner] }; }]) changed(patch);
  changed(p => ({ ...line(p), paths: [[[7,28],[38,28]]] }), line);
  // lines accept handling.mark and handling.start (and start: belly raises landing pressure on line paths)
  assert.doesNotThrow(() => compile(p => ({ ...line(p), handling: { mark: 'line', load: 'loaded', speed: 'fast', hold: 'upright', start: 'point' } })));
  changed(p => ({ ...line(p), handling: { start: 'belly' } }), line);
  // glaze series label is accepted and validated
  assert.equal(compile({ glaze: [1, 3] }).instructions[0].script.glaze[0], 1);
  refuse('glaze', { glaze: [3, 2] });
  refuse('glaze', { glaze: 'first' });
});
probe('brush.widthMm brush.shape brush.bladeAngle brush.held', 'resolved brushes reach physical shape, tuft, load and blade inputs at equal widths', () => {
  const at = b => effect({}, { brushes: { ...kit, round: { widthMm: 6, ...b } } });
  const identities = ['round','flat','mop','rigger'].map(shape => at({ shape }));
  assert.equal(new Set(identities.map(x => JSON.stringify(x))).size, 4);
  assert.notDeepEqual(at({ shape: 'round', widthMm: 10 }), at({ shape: 'round' }));
  assert.notDeepEqual(at({ shape: 'flat', bladeAngle: 30 }), at({ shape: 'flat', bladeAngle: 70 }));
  assert.notDeepEqual(at({ shape: 'flat', held: 'fixed' }), at({ shape: 'flat' }));
  assert.deepEqual(at({ shape: 'round' }), effect());
});
for (const [key, values] of Object.entries({ direction: [45, 'form'], pressure: ['light','firm','swell',[.3,.9,.4]], path: ['curved','s-curve','zigzag','flick','wobble'], hold: ['side'], start: ['belly'], speed: ['slow','fast'], load: ['flooded','damp','dry'], lengthMm: [4,12], mark: ['leaf','taper','scumble'] })) {
  probe(`handling.${key}`, `handling.${key} changes consumed paths, load or hold`, () => {
    for (const v of values) {
      const p = key === 'direction' && v === 'form' ? base : { ...base, ...scattered };
      changed({ ...p, handling: { ...p.handling, [key]: v } }, p);
    }
  });
}
for (const key of ['bladeAngle','held']) probe(`handling.${key} stroke.${key}`, `${key} turns a flat and is refused on rounds`, () => {
  const v = key === 'bladeAngle' ? 30 : 'fixed';
  changed({ brush: 'flat', handling: { direction: 0, [key]: v } }, { brush: 'flat' });
  changed(written({ brush: 'flat', [key]: v }), written({ brush: 'flat' }));
  refuse(key, { handling: { [key]: v } });
});
for (const [key,v] of Object.entries({ size: 'varied', spread: 'clustered', denser: 'top' })) probe(`character.${key}`, `character.${key} changes scattered marks`, () => changed({ ...scattered, character: { [key]: v } }, scattered));
probe('passage.count', 'count changes the number of physical marks; written strokes refuse it', () => {
  changed({ ...scattered, count: 9 }, scattered); refuse('count', { count: 2 }); refuse('count', p => ({ ...written({})(p), count: 2 }));
});
test('wash start reaches its landing pressure and named marks reach lane contact', () => {
  changed({ handling: { direction: 0, start: 'belly' } });
  for (const mark of ['taper','leaf','drag']) changed({ handling: { direction: 0, mark } });
});
test('side hold on a wash and on written points changes the physical pressure profile, not just brush metadata', () => {
  changed({ handling: { direction: 0, hold: 'side' } });
  changed(p => ({ ...written({})(p), handling: { hold: 'side' } }), written({}));
  assert.deepEqual(effect(p => ({ ...written({ points: [[6,8,.2],[32,12,.7]] })(p), handling: { hold: 'side' } })), effect(written({ points: [[6,8,.2],[32,12,.7]] })), 'explicit point pressures override contact defaults');
});
probe('paint.pigments paint.dilution paint.swatch', 'paint fields change the physical mix; contradictory dilution is observed and reported', () => {
  for (const paint of [{ pigments: { umber: 1 } }, { pigments: { ochre: 1 }, dilution: 'dark' }, { pigments: { ochre: 1 }, swatch: '#aa7733' }]) changed({ paint });
  const a = compile({ paint: { pigments: { ochre: 1 }, dilution: 'very pale', swatch: '#332211' } });
  assert.equal(a.summary.dilutionOverridden.length, 1); assert.equal(a.summary.dilutionOverridden[0].field, 'paint.dilution');
});
const charged = c => ({ charges: [{ pigments: { umber: 1 }, at: [[20,20]], brush: 'round', ...c }] });
for (const [key,v] of Object.entries({ pigments: { ochre: 1 }, dilution: 'dark', swatch: '#443322', at: [[30,12],[12,30]], brush: 'wide' })) probe(`charge.${key}`, `charge.${key} changes a laid charge`, () => changed(charged({ [key]: v }), charged({})));
probe('passage.paint passage.charges passage.handling passage.character', 'operational containers have consumed effects', () => {
  changed(charged({})); changed({ paint: { pigments: { umber: 1 } } }); changed({ handling: { direction: 45 } }); changed({ ...scattered, character: { denser: 'top' } }, scattered);
});
probe('passage.wait passage.into passage.paper', 'paper, wait and into change actual technique or dry-session boundaries; invalid host references fail', () => {
  const host = { ...base, id: 'h', paper: 'wet' };
  const script = { passages: [host, { ...base, wait: 'none', into: 'h', paper: 'damp' }] };
  assert.notDeepEqual(effect({}, script), effect({}, { passages: [host, base] }));
  changed({ paper: 'wet' });
  changed({ paper: 'glossy' }, { paper: 'wet' });
  // glossy wash -> damp lift -> damp wash into the glossy wash validates and keeps the sheet wet
  const sky = { ...base, id: 'sky', paper: 'glossy' };
  const lift = { id: 'puff', kind: 'lift', stage: 2, brush: 'round', wait: 'damp', into: 'sky', strokes: [{ points: [[10,16,.3],[24,14,.9],[36,18,.3]] }] };
  const after = { ...base, id: 'belly', paper: 'glossy', wait: 'damp', into: 'sky', region: inner };
  const clouds = effect({}, { passages: [sky, lift, after] });
  assert.equal(clouds[0].shapes[0].glossy, true);
  assert.ok(clouds[1].lift);
  assert.equal(clouds[2].keepWet, true);
  refuse('into', { into: 'missing' }); refuse('paper', { paper: 'damp' });
});
probe('passage.edges passage.soften', 'mixed edges and each selected side change the cells offered to a real damp brush', () => {
  assert.equal(shouldSoftenEdge(compile({ edges: 'lost' }).instructions[0]), false, 'lost edges never add a second clean-water pass');
  assert.equal(shouldSoftenEdge(compile({ edges: 'mixed' }).instructions[0]), true);
  changed({ edges: 'lost' }); changed({ edges: 'mixed' }, { edges: 'found' });
  for (const soften of ['top','bottom','left','right']) changed({ soften }, { edges: 'found' });
  refuse('soften', { edges: 'found', soften: 'top' });
});
probe('passage.graded graded.direction graded.start graded.end', 'graded physical loads have different strengths, rather than only a grade in metadata', () => {
  const graded = { direction: 90, start: .5, end: 2 };
  changed({ graded });
  for (const [key,v] of Object.entries({ direction: 0, start: 1.5, end: 3 })) changed({ graded: { ...graded, [key]: v } }, { graded });
  refuse('graded', { ...scattered, graded });
});
probe('passage.reserve passage.reserveRegions script.lights light.region', 'reserves and lights change actual wash paths', () => {
  changed({ reserve: [inner] }); changed({ reserveRegions: [inner] }); assert.notDeepEqual(effect({}, { lights: [{ region: inner }] }), effect());
});
for (const [key,v] of Object.entries({ from: [20,20], at: [20,20], direction: 80, lengthMm: 20, path: 'curved', pressure: 'firm', brush: 'wide', hold: 'side', start: 'belly', speed: 'fast', load: 'dry' })) probe(`stroke.${key}`, `stroke.${key} reaches a placed stroke`, () => {
  const patch = key === 'at' ? p => { const q = placed({})(p); delete q.strokes[0].from; q.strokes[0].at = v; return q; } : placed({ [key]: v });
  changed(patch, placed({}));
});
probe('stroke.points stroke.mark', 'point coordinates affect laid paths; unsupported per-stroke mark fails by field and passage', () => {
  changed(written({ points: [[6,8],[30,28]] }), written({})); refuse('stroke.mark', written({ mark: 'leaf' }));
  refuse('stroke.mark', placed({ mark: 'leaf' }));
});
probe('passage.widthMm', 'eraser and lift widths reach their operations and other passages refuse widthMm', () => {
  const erase = { id: 'a', kind: 'erase', region: rect, widthMm: 3, handling: { pressure: 1 } };
  assert.notDeepEqual(effect(() => erase), effect(() => ({ ...erase, widthMm: 5 })));
  const lift = { id: 'a', kind: 'lift', region: rect, widthMm: 6 };
  assert.notDeepEqual(effect(() => lift), effect(() => ({ ...lift, widthMm: 10 })));
  refuse('widthMm', { widthMm: 3 });
});
probe('passage.strength passage.feather passage.flat', 'lift strength, feather and flat reach the lift operation and non-lift passages refuse them', () => {
  const lift = { id: 'a', kind: 'lift', region: rect, widthMm: 8 };
  assert.notDeepEqual(effect(() => ({ ...lift, strength: 0.5 })), effect(() => ({ ...lift, strength: 0.9 })));
  assert.notDeepEqual(effect(() => ({ ...lift, feather: 0.1 })), effect(() => ({ ...lift, feather: 0.8 })));
  assert.notDeepEqual(effect(() => ({ ...lift, flat: true })), effect(() => ({ ...lift, flat: false })));
  refuse('strength', { strength: 0.5 });
  refuse('feather', { feather: 0.4 });
  refuse('flat', { flat: true });
  refuse('strength', () => ({ ...lift, strength: 1.5 }));
  refuse('feather', () => ({ ...lift, feather: 3 }));
  refuse('flat', () => ({ ...lift, flat: 'yes' }));
});
test('blot width, firmness, wait and placement reach the tissue press, and a blot refuses every field of a brush or of paint', () => {
  const host = { ...base, id: 'h', paper: 'wet' }, blot = { id: 'a', kind: 'blot', stage: 2, into: 'h', region: inner };
  const tissue = (patch = {}) => consumed(compile({}, { passages: [host, { ...blot, ...patch }] }))[1].blot;
  const no = (field, patch) => assert.throws(() => tissue(patch), e => /passage a/.test(e.message) && e.message.includes(field), `${field} is refused on a blot`);
  assert.ok(tissue().contacts.length >= 2);
  for (const patch of [{ widthMm: 6 }, { strength: 0.3 }, { handling: { pressure: 'firm' } }, { handling: { pressure: 'light' } }, { wait: 'damp' }, { region: [[14,14],[26,14],[26,24],[14,24]] },
    { region: undefined, strokes: [{ at: [20,20] }] }, { region: undefined, strokes: [{ points: [[14,14],[28,26]] }] }]) assert.notDeepEqual(tissue(patch), tissue(), JSON.stringify(patch));
  assert.notDeepEqual(tissue({ region: undefined, strokes: [{ at: [20,20] }] }), tissue({ region: undefined, strokes: [{ at: [24,22] }] }));
  assert.notDeepEqual(tissue({ strength: 0.3 }), tissue({ strength: 0.9 }));
  assert.deepEqual(tissue({ handling: { pressure: 'medium' } }), tissue(), 'medium is the firmness when none is said');
  for (const [field, patch] of [['paint', { paint: base.paint }], ['brush', { brush: 'round' }], ['paper', { paper: 'wet' }], ['edges', { edges: 'found' }], ['feather', { feather: 0.4 }], ['flat', { flat: true }],
    ['count', { count: 3 }], ['wait', { wait: 'dry' }], ['strength', { strength: 1.5 }], ['strength', { strength: 0.5, handling: { pressure: 'firm' } }], ['handling.pressure', { handling: { pressure: 0.6 } }],
    ['handling.direction', { handling: { direction: 20 } }], ['widthMm', { widthMm: 1 }], ['stroke.pressure', { region: undefined, strokes: [{ at: [20,20], pressure: 'firm' }] }],
    ['stroke.points', { region: undefined, strokes: [{ points: [[14,14,.4],[28,26,.9]] }] }]]) no(field, patch);
  assert.throws(() => compile(() => ({ ...blot, into: undefined })), /passage a: kind is unsupported here/);
});
probe('passage.tilt passage.shapes stroke.along stroke.reverse light.shapes', 'unsupported or unresolved operations fail explicitly', () => {
  for (const [field, patch] of [['tilt',{ tilt: { deg: 3 } }], ['shapes',{ shapes: [1] }], ['along',placed({ along: 1 })], ['reverse',placed({ reverse: true })]]) refuse(field, patch);
  assert.throws(() => compile({}, { lights: [{ shapes: [1] }] }), /light.*shapes/);
});

// Only named prose, format/container tags and external size/palette validation are exempt.
const EXEMPT = {
  'script.format': 'validated file version', 'script.sheet': 'validated external sheet size', 'sheet.widthMm': 'must match the physical run width', 'sheet.heightMm': 'positive height; the external image sets aspect',
  'script.palette': 'the external paints option supplies pigments; unknown passage pigments fail', 'script.brushes': 'container tested through brush fields', 'script.passages': 'ordered container tested through session boundaries',
  'script.author': 'prose', 'script.subject': 'prose', 'script.approach': 'prose', 'script.plan': 'prose', 'script.review': 'prose', 'script.changed': 'prose', 'script.shapeSource': 'provenance', 'script.cropOf': 'provenance',
  'light.what': 'prose', 'passage.id': 'unique name used by into', 'passage.glaze': 'series label recorded in plan metadata', 'passage.what': 'prose', 'passage.why': 'prose', 'passage.leave': 'prose', 'handling.look': 'prose', 'stroke.look': 'prose',
};
test('every schema field has an execution probe or a named exemption', () => {
  const missing = Object.entries(SCHEMA_FIELDS).flatMap(([obj,names]) => names.map(n => `${obj}.${n}`)).filter(n => !coverage.has(n) && !EXEMPT[n]);
  assert.deepEqual(missing, []);
});
test('prose and arbitrary _valuePlan metadata cannot pass the effect gate', () => {
  const out = compile(), before = consumed(out);
  for (const l of out.layers) for (const s of l.shapes) { s._valuePlan.unconsumed = 'anything'; s._valuePlan.brush.contact = 'side/belly'; s._valuePlan.script.handling = { imaginary: 17 }; }
  assert.deepEqual(consumed(out), before);
  for (const key of ['what','why','leave']) assert.deepEqual(effect({ [key]: 'a note' }), effect());
  for (const key of ['author','subject','approach','plan','review','changed','shapeSource','cropOf']) assert.deepEqual(effect({}, { [key]: 'a note' }), effect());
});
