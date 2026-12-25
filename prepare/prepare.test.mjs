import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { standardSheet, SHEET_RULE } from '../harness/sheet-rule.mjs';
import { resolveSubject } from '../harness/subjects.mjs';
import { picturesAt } from '../harness/run-sets.mjs';
import { buildManifest, verifyManifest, filesOf } from './manifest.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.resolve(HERE, '..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'unpaint-prepare-'));
const py = (code, env = {}) => spawnSync('python3', ['-B', '-c', code], { cwd: HERE, encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', ...env } });

test('the registry writer sizes a sheet under the rule exactly as the painter checks it', () => {
  const dir = tmp();
  try {
    const sizes = [[2100, 1767], [1600, 2035], [3000, 2089], [2902, 4036], [1600, 2394], [1664, 2104], [3451, 2363], [3332, 2230], [3437, 2512], [1488, 1057], [3193, 2943], [3859, 2984], [1086, 1448], [896, 1200], [1536, 1024], [768, 548], [1000, 1000], [3, 2]];
    const r = py(`import json; from subjects_lib import standard_sheet, RULE_NAME, RULE_SUFFIX; print(json.dumps([RULE_NAME, RULE_SUFFIX] + [standard_sheet(*s) for s in ${JSON.stringify(sizes)}]))`, { UNPAINT_PREP: dir });
    assert.equal(r.status, 0, r.stderr);
    const [rule, suffix, ...got] = JSON.parse(r.stdout);
    assert.equal(rule, SHEET_RULE); assert.equal(suffix, '-qs');
    sizes.forEach((px, i) => {
      const js = standardSheet(px), [wmm, hmm, cells] = got[i];
      assert.deepEqual([wmm, hmm, cells.full, cells.half, cells.line], [js.widthMm, js.heightMm, js.cells, Math.round(js.cells / 2), js.cells * 2], px.join(' x '));
      // and the record it would write passes the painter's own check of a record under the rule
      const rec = { id: 'x-qs', source: { path: 's.png', px }, sheet: { widthMm: wmm, cellsAcross: cells, rule }, inputs: { drawingVectors: { stem: 'v', files: [] }, studies: Object.fromEntries([1, 2, 3].map(i => [`study_${i}`, { path: `x-qs-study_${i}.png`, detail: i / 4 }])) } };
      assert.equal(resolveSubject({ file: 'R', base: dir, subjects: [rec] }, 'x-qs').sheet.rule, SHEET_RULE);
    });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the registry writer registers each of the benchmark\'s fifteen a second time under the rule, as the run sets name them', () => {
  const ids = JSON.parse(fs.readFileSync(path.join(HERE, 'subjects-table.json'), 'utf8')).RULE_IDS;
  assert.deepEqual(ids.map(i => `${i}-qs`).sort(), picturesAt('extended').map(p => p.id).sort());
});

test('nothing here guesses where the preparation folder is, and no script carries a home path', () => {
  const no = py('import prep_root; prep_root.prep_root()', { UNPAINT_PREP: '' });
  assert.notEqual(no.status, 0); assert.match(no.stderr, /UNPAINT_PREP is not set to the preparation folder/);
  for (const sh of ['finish.sh', 'rule.sh', 'studies.sh', 'vectors.sh']) {
    const r = spawnSync('zsh', [path.join(HERE, sh), 'some-id'], { encoding: 'utf8', env: { ...process.env, UNPAINT_PREP: '' } });
    assert.equal(r.status, 2, sh); assert.match(r.stderr, /UNPAINT_PREP is not set/, sh);
  }
  const dir = tmp();
  try {
    const lora = spawnSync('zsh', [path.join(HERE, 'studies.sh'), 'x'], { encoding: 'utf8', env: { ...process.env, UNPAINT_PREP: dir, UNPAINT_PREP_PYTHON: '/bin/sh', UNPAINT_STUDY_PYTHON: '/bin/sh', UNPAINT_STUDY_LORA: '' } });
    assert.equal(lora.status, 2); assert.match(lora.stderr, /UNPAINT_STUDY_LORA is not set/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  for (const f of fs.readdirSync(HERE, { recursive: true })) {
    // Python embeds the absolute source path in its local bytecode cache.
    if (f.endsWith('.pyc') && f.split(path.sep).includes('__pycache__')) continue;
    const p = path.join(HERE, f); if (!fs.statSync(p).isFile() || f === 'prepare.test.mjs') continue;
    assert.doesNotMatch(fs.readFileSync(p, 'utf8'), /\/Users\/|~\/Scratch|expanduser\(|\/home\/[a-z]/, `${f} names a home folder`);
  }
});

test('the five prompts the studies, lay-in and ink line were made with are in the repository', () => {
  for (const p of ['study_1', 'study_2', 'study_3', 'l1', 'e6']) assert.ok(fs.readFileSync(path.join(HERE, 'prompts', `${p}.txt`), 'utf8').trim().length > 200, p);
  const r = py('import study_model as m; print(m.size_for(3451, 2363, 1), m.size_for(896, 1200, 1), m.size_for(3451, 2363, 1, m.LINE_AREA), len(m.prompt_of("study_1")))');
  // a colour study is made at no more than 1024 x 1024 of area (larger canvases come out stair-stepped); line prompts keep 1.7 MP
  assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /^\(1232, 832, 3451, 2363\) \(880, 1184, 896, 1200\) \(1568, 1072, 3451, 2363\) \d+/);
  const bad = spawnSync('python3', ['-B', path.join(HERE, 'study_model.py'), 'a|b|nope|1|42'], { encoding: 'utf8' });
  assert.notEqual(bad.status, 0); assert.match(bad.stderr, /prompt 'nope' is none of study_1, study_2, study_3, study_middle, study_glaze, study_faithful, l1, e6, study_2_b4/);
  // a recipe (study_pre.RECIPES) is its prompt given a simplified source
  const rc = py('import study_model as m, study_pre as p; print(m.prompt_of("study_middle_ms30") == m.prompt_of("study_middle"), p.RECIPES["study_middle_ms30"][1])');
  assert.equal(rc.status, 0, rc.stderr); assert.match(rc.stdout, /^True \[\['meanshift', 30, 36\], \['blur', 1\.5\]\]/);
});

test('the inputs manifest lists every file with its checksum and its seed; a changed, missing or unprepared input is a fault', () => {
  const dir = tmp();
  try {
    const put = (f, text) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); };
    const files = { 'src.png': 'S', 'guides/l.png': 'L', 'v-lines.json': '1', 'v-vectors.json': '2', 'studies/a-study_1.png': 'A', 'studies/a-study_2.png': 'B', 'studies/a-study_3.png': 'C', 'labels/a.json': '{}', 'named-forms/a-qs/receipt.json': 'r', 'named-forms/a-qs/named-sam.png': 'm', 'named-forms/a-qs/labels.json': 'l' };
    for (const [f, t] of Object.entries(files)) put(f, t);
    const sha = f => crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, f))).digest('hex');
    const rec = { id: 'a-qs', inputId: 'a', source: { path: 'src.png', px: [1000, 1000], sha256: sha('src.png') }, sheet: { rule: SHEET_RULE, widthMm: 326.04, heightMm: 326.04, cellsAcross: { full: 1254 } },
      studySeed: { chosen: 7, final: true, why: 'lowest penalty', seedsOnDisk: [7, 11, 42] },
      inputs: { drawing: { path: 'guides/l.png', sha256: sha('guides/l.png'), made: { prompt: 'l1', seed: '7', steps: '8', host: 'here' } }, drawingVectors: { stem: 'v', files: [{ path: 'v-lines.json', sha256: sha('v-lines.json') }, { path: 'v-vectors.json', sha256: sha('v-vectors.json') }] },
        studies: Object.fromEntries([1, 2, 3].map(i => {
          const file = `studies/a-study_${i}.png`;
          return [`study_${i}`, { path: file, sha256: sha(file), detail: i / 4, made: { prompt: `study_${i}`, seed: '7', steps: '8', host: 'here' } }];
        })) }, labels: { path: 'labels/a.json', sha256: sha('labels/a.json') } };
    const pictures = [{ id: 'a-qs', title: 'A' }, { id: 'b-qs', title: 'B' }, { id: 'c-qs', title: 'C' }];
    const earlier = { ...structuredClone(rec), id: 'b', sheet: { rule: 'long side 1462', widthMm: 380.12, cellsAcross: { full: 1462 } }, studySeed: { chosen: null, final: false, status: 'pending' } };
    const doc = buildManifest(pictures, [rec, earlier], dir, { now: '2026-11-23' });
    const [a, b, c] = doc.pictures;
    assert.equal(a.prepared, true); assert.deepEqual(a.absent, []); assert.equal(a.files.length, filesOf(rec).length); assert.equal(a.studySeed.chosen, 7);
    assert.deepEqual(a.files.find(f => f.role === 'study_1'), { role: 'study_1', path: 'studies/a-study_1.png', sha256: sha('studies/a-study_1.png'), made: { prompt: 'study_1', seed: '7', steps: '8', host: 'here' }, bytes: 1 });
    assert.equal(b.prepared, false); assert.equal(b.listedFrom, 'b'); assert.match(b.absent.join('; '), /study seed is not final \(pending\).*not registered under the sheet rule: listed from the earlier registration b/); assert.match(b.absent.join('; '), /named-forms\/b\/receipt\.json is not on disk/);
    assert.deepEqual(c.absent, ['the picture is not in the subject list']);
    assert.equal(doc.prepared, 1); assert.equal(doc.of, 3);
    const only = { ...doc, pictures: [a] };
    assert.deepEqual(verifyManifest(only, dir), []);
    put('studies/a-study_1.png', 'changed'); fs.rmSync(path.join(dir, 'labels/a.json'));
    assert.deepEqual(verifyManifest(only, dir), ['a-qs: study_1 studies/a-study_1.png differs from the manifest', 'a-qs: missing labels labels/a.json']);
    assert.match(verifyManifest(doc, dir).join('\n'), /b-qs: the manifest itself lists it as not prepared/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the committed manifest names all fifteen, prepared or not', () => {
  const doc = JSON.parse(fs.readFileSync(path.join(ROOT, 'bench', 'inputs-manifest.json'), 'utf8'));
  assert.deepEqual(doc.pictures.map(p => p.id), picturesAt('extended').map(p => p.id));
  for (const p of doc.pictures) { assert.equal(typeof p.prepared, 'boolean', p.id); assert.equal(p.prepared, p.absent.length === 0, p.id); for (const f of p.files) assert.ok(f.absent || /^[0-9a-f]{64}$/.test(f.sha256), `${p.id} ${f.path}`); }
});

// One ink picture (the line is not the artist's own) in a made-up preparation folder: its record and its record under
// the rule, built by the registry writer itself from one kept class, as a repin that freezes classes does.
async function twoRecords(dir) {
  for (const d of ['src', 'replay/vectors', 'classify', 'guides', 'studies', 'labels', 'segaudit', 'named-forms']) fs.mkdirSync(path.join(dir, d), { recursive: true });
  await sharp({ create: { width: 1600, height: 1200, channels: 3, background: '#faf9f4' } }).png().toFile(path.join(dir, 'src', 'pic.png'));
  fs.writeFileSync(path.join(dir, 'classify', 'pic.json'), JSON.stringify({ line: 'ink', line_strength: 'visible', paper: 'white', measurements: { paperL: 96 }, plain: 'pen and wash', image: 'src/pic.png' }));
  const strokes = [{ medium: 'ink', path: [[0, 0], [100, 0]] }, { medium: 'pencil', path: [[0, 0], [0, 5]] }];
  for (const k of ['ink', 'layin', 'pencil']) {   // the earlier record's fits, at its own sheet (1600 px wide: 380.12 mm)
    fs.writeFileSync(path.join(dir, 'replay', 'vectors', `pic-std-${k}-vectors.json`), JSON.stringify({ sheetMm: 380.12, medium: 'ink', strokes }));
    fs.writeFileSync(path.join(dir, 'replay', 'vectors', `pic-std-${k}-lines.json`), '{}');
  }
  const r = py(`import json, register as r
r.SPEC = [('pic', 'pic', 'core', 'src/pic.png', r.GEN, 'n'), ('pic-qs', 'pic-qs', 'core', 'src/pic.png', r.GEN, 'n')]
kept = dict(r.klass('pic'), summary='ink', laysInk=True)
m = r.build({'pic': kept})
print(json.dumps(dict(kept=kept, subjects=m['subjects'])))`, { UNPAINT_PREP: dir, UNPAINT_PREP_PYTHON: process.env.UNPAINT_PREP_PYTHON ?? '/usr/bin/python3' });
  assert.equal(r.status, 0, r.stderr);
  const { kept, subjects: [before, under] } = JSON.parse(r.stdout);
  return { kept, before, under };
}

test('writing a record under the rule leaves the earlier record\'s class as it was: each record has a class of its own', async () => {
  const dir = tmp();
  try {
    const { kept, before, under } = await twoRecords(dir);
    assert.deepEqual([before.id, under.id, under.registeredFrom], ['pic', 'pic-qs', 'pic']);
    // the earlier record: an ink drawing, summed up from its own fit; the new record's fit is not made yet, so ITS summary waits
    assert.deepEqual([before.class.summary, before.class.laysInk], ['ink', true]);
    assert.equal(under.class.summary, 'pending');
    assert.deepEqual([kept.summary, kept.laysInk], ['ink', true], 'the class kept from the list before is not written into either');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('an ink picture whose line is not the artist\'s own asks for its ink fit at the new sheet, not for a lay-in', async () => {
  const dir = tmp();
  try {
    const { before, under } = await twoRecords(dir);
    assert.notEqual(under.sheet.widthMm, before.sheet.widthMm);
    assert.equal(before.inputs.drawingVectors.stem, 'replay/vectors/pic-std-ink'); assert.equal(before.inputs.drawingVectors.status, undefined);
    const v = under.inputs.drawingVectors;
    assert.equal(v.stem, 'replay/vectors/pic-qs-std-ink'); assert.equal(v.status, 'to fit'); assert.equal(v.sheetMm, under.sheet.widthMm);
    assert.match(v.how, new RegExp(`^prepare/vectors\\.sh pic-qs-std-ink .* ${under.sheet.widthMm} ink$`), 'the command that makes it, at the new width, as ink');
    assert.equal(under.class.laysInk, true); assert.deepEqual(under.inputs.inkLine, { sameAs: 'drawing' });
    // the rule itself: the fit at this sheet decides when there is one; before that, the earlier record's
    const r = py(`import json, register as r
ink = dict(tagged=True, strokes=dict(ink=3, layin=1, dropped=0)); none = dict(tagged=True, strokes=dict(ink=0, layin=4, dropped=0))
print(json.dumps([r.lays_ink(True, None), r.lays_ink(False, None, None), r.lays_ink(False, None, ink), r.lays_ink(False, none, ink), r.lays_ink(False, ink, None), r.lays_ink(False, None, dict(ink, tagged=False))]))`, { UNPAINT_PREP: dir, UNPAINT_PREP_PYTHON: process.env.UNPAINT_PREP_PYTHON ?? '/usr/bin/python3' });
    assert.deepEqual(JSON.parse(r.stdout), [true, false, true, false, true, false], r.stderr);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('seedchoice.py preserves prior choice on incomplete seed sets without KeyError and records heuristic warnings', () => {
  const dir = tmp();
  try {
    fs.mkdirSync(path.join(dir, 'segaudit'), { recursive: true });
    const prior = {
      keptSubj: { seed: 7, promptSet: 'std', id: 'keptSubj', inputId: 'keptSubj', files: { study_1: 'studies/a.png', study_2: 'studies/b.png', study_3: 'studies/c.png' }, why: 'prior choice', final: true },
    };
    fs.writeFileSync(path.join(dir, 'segaudit', 'seed-choice.json'), JSON.stringify(prior));
    const pick = {
      keptSubj: { id: 'keptSubj', inputId: 'keptSubj', sets: { '42': { incomplete: ['study_3'] } }, chosen: null, heuristicFallback: false, scored_on: 'its source' },
      brandNewIncomplete: { id: 'brandNewIncomplete', inputId: 'brandNewIncomplete', sets: { '42': { incomplete: ['study_2'] } }, chosen: null, heuristicFallback: false, scored_on: 'its source' },
      warnedSubj: {
        id: 'warnedSubj', inputId: 'warnedSubj',
        sets: { '11': { seed: '11', promptSet: 'std', warnings: 'study_1 values off the picture', penalty: 14.2, files: { study_1: 'studies/w3.png', study_2: 'studies/w1.png', study_3: 'studies/w4.png' } } },
        chosen: '11', heuristicFallback: true, scored_on: 'its source',
      },
    };
    fs.mkdirSync(path.join(dir, 'studies'));
    const best = pick.warnedSubj.sets['11'];
    best.studies = {};
    for (const [i, [level, file]] of Object.entries(best.files).entries()) {
      fs.writeFileSync(path.join(dir, file), level);
      best.studies[level] = { detail: (i + 1) / 4, sha256: crypto.createHash('sha256').update(level).digest('hex'), check: { ok: true } };
    }
    fs.writeFileSync(path.join(dir, 'segaudit', 'pick.json'), JSON.stringify(pick));
    const r = spawnSync('python3', ['-B', path.join(HERE, 'seedchoice.py')], { cwd: HERE, encoding: 'utf8', env: { ...process.env, UNPAINT_PREP: dir, PYTHONDONTWRITEBYTECODE: '1' } });
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(fs.readFileSync(path.join(dir, 'segaudit', 'seed-choice.json'), 'utf8'));
    assert.deepEqual(out.keptSubj, prior.keptSubj, 'incomplete seed set preserves existing choice');
    assert.equal(out.brandNewIncomplete, undefined, 'incomplete subject with no prior choice is skipped cleanly');
    assert.equal(out.warnedSubj.seed, 11);
    for (const level of Object.keys(best.files)) {
      const file = out.warnedSubj.files[level];
      assert.equal(file, `studies/warnedSubj-${level}.png`);
      assert.equal(fs.readFileSync(path.join(dir, file), 'utf8'), level);
      assert.equal(out.warnedSubj.studies[level].sha256, best.studies[level].sha256);
    }
    assert.match(out.warnedSubj.why, /warning: study_1 values off the picture/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('register.py choice_record tracks stripped=False for unstripped fidelity records', () => {
  const dir = tmp();
  try {
    fs.mkdirSync(path.join(dir, 'classify', 'fidelity'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'classify', 'fidelity', 'pic.json'), JSON.stringify({
      id: 'pic', prompt: 'e6', chosen: 'guides/pic-inkprep-e6L8-s7.png', chosen_passed: true,
      cleaned: 'guides/pic-inkprep.png', stripped: false, cleaned_check: { invented: 0.01, frame: [], pass: true },
    }));
    const r = py(`import json, register as r
e = {'path': 'guides/pic-inkprep.png', 'sha256': 'abc'}
r.choice_record(e, 'pic', 'ink line')
print(json.dumps(e))`, { UNPAINT_PREP: dir, UNPAINT_PREP_PYTHON: process.env.UNPAINT_PREP_PYTHON ?? '/usr/bin/python3' });
    assert.equal(r.status, 0, r.stderr);
    const e = JSON.parse(r.stdout);
    assert.equal(e.made.stripped, false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('register.py add_citations does not claim "used after stripping" for unstripped choices', () => {
  const dir = tmp();
  try {
    const r = py(`import json, register as r
man = {'subjects': [
  {'id': 'unstripped', 'name': 'unstripped', 'inputs': {'drawing': {'made': {'fidelityPassedChosen': False, 'fidelityPassedCleaned': False, 'invented': 0.12, 'stripped': False}}}},
  {'id': 'stripped', 'name': 'stripped', 'inputs': {'drawing': {'made': {'fidelityPassedChosen': False, 'fidelityPassedCleaned': True, 'invented': 0.01, 'stripped': True}}}},
]}
r.add_citations(man)
print(json.dumps({s['id']: s['checks'] for s in man['subjects']}))`, { UNPAINT_PREP: dir, UNPAINT_PREP_PYTHON: process.env.UNPAINT_PREP_PYTHON ?? '/usr/bin/python3' });
    assert.equal(r.status, 0, r.stderr);
    const checks = JSON.parse(r.stdout);
    assert.ok(!checks.unstripped.some(c => /used after stripping/i.test(c)), `unstripped check must not claim stripping: ${JSON.stringify(checks.unstripped)}`);
    assert.ok(checks.unstripped.some(c => /unstripped/i.test(c)), `unstripped check must state unstripped status: ${JSON.stringify(checks.unstripped)}`);
    assert.ok(checks.stripped.some(c => /used after stripping/i.test(c)), `stripped check keeps stripped status: ${JSON.stringify(checks.stripped)}`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('choose_layin.py rejects obsolete --strip and unknown kind arguments instead of selecting inkprep', () => {
  const dir = tmp();
  const venvPy = path.resolve(HERE, '../../../../.venv-lines/bin/python');
  const pyBin = fs.existsSync(venvPy) ? venvPy : 'python3';
  try {
    fs.mkdirSync(path.join(dir, 'guides'), { recursive: true });
    for (const badArgs of [
      ['pic', 'src.png', 'l1', '--strip'],
      ['pic', 'src.png', 'l1', 'bogus'],
      ['pic', 'src.png', 'l1', 'layin', 'extra'],
    ]) {
      const r = spawnSync(pyBin, ['-B', path.join(HERE, 'choose_layin.py'), ...badArgs], {
        cwd: HERE, encoding: 'utf8', env: { ...process.env, UNPAINT_PREP: dir, PYTHONDONTWRITEBYTECODE: '1' },
      });
      assert.notEqual(r.status, 0, `expected non-zero exit for ${JSON.stringify(badArgs)}`);
      assert.match(r.stderr + r.stdout, /usage:|unknown|obsolete|drawing-fidelity\.py --strip/i, `expected explicit CLI rejection for ${JSON.stringify(badArgs)}, got: ${r.stderr + r.stdout}`);
      assert.doesNotMatch(r.stderr + r.stdout, /no candidates/, `must reject bad args before searching inkprep candidates (${JSON.stringify(badArgs)})`);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('study_tone.py gives a pale hard-edged study the source\'s broad tone and keeps the study\'s edge', (t) => {
  const PY = process.env.UNPAINT_PREP_PYTHON ?? path.join(ROOT, '.venv-seg/bin/python');
  if (spawnSync(PY, ['-c', 'import numpy, scipy, skimage, PIL'], { encoding: 'utf8' }).status !== 0) return t.skip('no preparation Python');
  const r = spawnSync(PY, ['-B', '-c', `
import json, numpy as np
from skimage import color
from study_tone import tone
src = np.zeros((256, 320, 3), 'uint8'); src[:] = (205, 190, 160); src[:, 160:] = (90, 80, 70)      # a buff sky beside a dark mass
study = np.zeros_like(src); study[:] = (255, 255, 255); study[:, 160:] = (170, 165, 160)            # bare paper, a pale mass, the same edge
study[100:110, 40:50] = (60, 60, 60)                                                                 # a small mark only the study has
out = tone(src, study)
L = lambda im, y, x: float(color.rgb2lab(im[y:y+1, x:x+1] / 255.0)[0, 0, 0])
print(json.dumps(dict(sky=[L(src, 30, 30), L(study, 30, 30), L(out, 30, 30)], mass=[L(src, 30, 290), L(study, 30, 290), L(out, 30, 290)],
  edge=L(out, 128, 157) - L(out, 128, 162), studyEdge=L(study, 128, 157) - L(study, 128, 162), mark=L(out, 60, 45) - L(out, 105, 45))))
`], { cwd: HERE, encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
  assert.equal(r.status, 0, r.stderr);
  const m = JSON.parse(r.stdout);
  assert.ok(Math.abs(m.sky[2] - m.sky[0]) < 3 && Math.abs(m.sky[1] - m.sky[0]) > 15, `the paper takes the source's sky: ${m.sky}`);
  assert.ok(Math.abs(m.mass[2] - m.mass[0]) < 4 && Math.abs(m.mass[1] - m.mass[0]) > 25, `the pale mass takes the source's dark: ${m.mass}`);
  assert.ok(m.edge > 0.8 * m.studyEdge, `the edge stays a step: ${m.edge} of ${m.studyEdge}`);
  assert.ok(m.mark > 30, `the study's small mark stays: ${m.mark}`);
});

test('study_tone.py: a black line at the edge of a scan does not darken the study beside it', (t) => {
  const PY = process.env.UNPAINT_PREP_PYTHON ?? path.join(ROOT, '.venv-seg/bin/python');
  if (spawnSync(PY, ['-c', 'import numpy, scipy, skimage, PIL'], { encoding: 'utf8' }).status !== 0) return t.skip('no preparation Python');
  const r = spawnSync(PY, ['-B', '-c', `
import json, os, tempfile, numpy as np
from PIL import Image
from skimage import color
from study_tone import tone, toned
d = tempfile.mkdtemp(); at = lambda n: os.path.join(d, n)
src = np.zeros((600, 800, 3), 'uint8'); src[:] = (205, 190, 160)
study = np.full((300, 400, 3), 255, 'uint8')
Image.fromarray(src).save(at('clean.png')); Image.fromarray(study).save(at('study.png'))
src[:, -1] = 0; src[-1] = 0; Image.fromarray(src).save(at('line.png'))
L = lambda im: color.rgb2lab(im / 255.0)[..., 0]
clean, line = toned(at('clean.png'), at('study.png')), toned(at('line.png'), at('study.png'))
plain = tone(np.asarray(Image.open(at('clean.png')).resize((400, 300), Image.LANCZOS)), study)
bare = tone(np.asarray(Image.open(at('line.png')).resize((400, 300), Image.LANCZOS)), study)
print(json.dumps(dict(off=float(abs(L(line) - L(clean)).max()), was=float(abs(L(bare) - L(clean)).max()), same=bool((clean == plain).all()))))
`], { cwd: HERE, encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
  assert.equal(r.status, 0, r.stderr);
  const m = JSON.parse(r.stdout);
  assert.ok(m.was > 15, `the line used to darken the edge: ${m.was}`);
  assert.ok(m.off < 0.5, `the edge keeps the scan's own tone: ${m.off}`);
  assert.equal(m.same, true, 'a scan without such a line is toned as before');
});

test('study_check.py passes a faithful middle study and rejects the 0.6 failure kinds (blotches, washed-out darks, hard-edged blobs), near-copies, stair-stepped fills and ladders that do not step', (t) => {
  const PY = process.env.UNPAINT_PREP_PYTHON ?? path.join(ROOT, '.venv-seg/bin/python');
  if (spawnSync(PY, ['-c', 'import numpy, scipy, skimage, PIL'], { encoding: 'utf8' }).status !== 0) return t.skip('no preparation Python');
  const r = spawnSync(PY, ['-B', '-c', `
import json, tempfile, os, numpy as np
from PIL import Image
from scipy import ndimage
from study_check import check, set_fails
rng = np.random.default_rng(0); d = tempfile.mkdtemp()
y, x = np.mgrid[0:512, 0:640] / 512.0
base = np.stack([200 - 120 * x * y, 160 - 90 * y, 120 - 60 * x], -1)          # smooth warm gradient with darks lower right
src = np.clip(base + ndimage.gaussian_filter(rng.normal(0, 6, base.shape), (1, 1, 0)), 0, 255)
def save(a, n): p = os.path.join(d, n); Image.fromarray(np.clip(a, 0, 255).astype('uint8')).save(p); return p
S = save(src, 'src.png')
studies = {'faithful': ndimage.gaussian_filter(src, (2, 2, 0))}                  # a middle step: about 40% of the source's detail, 69% of its mid-scale
b = studies['faithful'].copy(); b[300:380, 100:180] -= 70; studies['blotch'] = b
studies['washed'] = 255 - (255 - studies['faithful']) * 0.45
h = studies['faithful'].copy(); h[40:200, 300:520] = h[40:200, 300:520].mean((0, 1)) - 25; studies['blob'] = h
studies['copy'] = ndimage.gaussian_filter(src, (0.5, 0.5, 0))                   # the source again: no simplification
q = np.round(studies['faithful'] / 24) * 24                                   # flat fills of a few values ...
studies['stairs'] = np.kron(q[::3, ::3], np.ones((3, 3, 1)))[:512, :640]        # ... whose oblique rims are 3 px stair-steps
out = {k: check(S, save(v, k + '.png'), 'study_2') for k, v in studies.items()}
out['copy3'] = check(S, save(studies['copy'], 'copy.png'), 'study_3')
L = lambda dist, detail, fine, mid=None: dict(dist=dist, detail=detail, fineKeep=fine, **({} if mid is None else {'mid': mid}))
good = {'study_1': L(25, 50, 0.3), 'study_2': L(14, 62, 0.45), 'study_3': L(10, 80, 0.65)}
out['set'] = [set_fails(good),
              set_fails({**good, 'study_2': L(10.5, 78, 0.6)}),                            # study_2 next to study_3 (0.6.1 pass 2)
              set_fails({**good, 'study_1': L(13, 50, 0.3)}),                              # a block-in closer to the source than study_2
              set_fails({**good, 'study_2': L(14, 62, 0.45, 80), 'study_3': L(10, 80, 0.65, 85)})]   # study_2 next to study_3 at mid scale
print(json.dumps(out))`], { cwd: HERE, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const got = JSON.parse(r.stdout);
  assert.equal(got.faithful.ok, true, JSON.stringify(got.faithful));
  assert.ok(got.blotch.fails.some(f => f.startsWith('falseDark')), JSON.stringify(got.blotch));
  assert.ok(got.washed.fails.some(f => /darkKeep|chroma/.test(f)), JSON.stringify(got.washed));
  assert.ok(got.blob.fails.some(f => /hardEdges|falseDark/.test(f)), JSON.stringify(got.blob));
  // 0.6.1 (second pass): a middle study that is the source again, and one made of stair-stepped flat fills, are rejected
  assert.ok(got.copy.fails.some(f => f.startsWith('fineKeep')), JSON.stringify(got.copy));
  assert.ok(got.stairs.fails.some(f => f.startsWith('blocky')), JSON.stringify(got.stairs));
  assert.ok(!got.faithful.fails.some(f => /blocky|fineKeep/.test(f)), JSON.stringify(got.faithful));
  // 0.6.1 (third pass): a near-copy fails the fine study's detail band, and a set whose rungs don't step apart fails
  assert.ok(got.copy3.fails.some(f => f.startsWith('detail')) && got.copy3.fails.some(f => f.startsWith('mid')), JSON.stringify(got.copy3));
  assert.deepEqual(got.set[0], []);
  assert.ok(got.set[1].some(f => /study_2 detail/.test(f)), JSON.stringify(got.set[1]));
  assert.ok(got.set[2].some(f => /study_1 dist/.test(f)), JSON.stringify(got.set[2]));
  assert.ok(got.set[3].some(f => /study_2 mid/.test(f)), JSON.stringify(got.set[3]));
});
