// pack_inputs.py on a made-up release of two pictures, a and b. New studies are given for both; b's are the ones it has.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url)), PY = process.env.UNPAINT_PREP_PYTHON ?? path.join(HERE, '..', '.venv-seg/bin/python');
const ready = () => spawnSync(PY, ['-c', 'import numpy, scipy, skimage, PIL'], { encoding: 'utf8' }).status === 0;

// old/: the last release's inputs, and a file of somebody's own beside them. base/: a's studies before they were toned.
// new/: the studies to pack. manifest.mjs lists the benchmark's pictures only, so a list of every file stands in for it
// (shipped.test.mjs tests the real one).
const SETUP = `
import hashlib, io, json, os, shutil, sys, tarfile, tempfile, contextlib, subprocess
from pathlib import Path
import numpy as np
from PIL import Image
from scipy import ndimage
np.seterr(all='ignore')
import pack_inputs as P
from study_tone import toned
d = Path(tempfile.mkdtemp()).resolve()
def save(a, name):
    (d / name).parent.mkdir(parents=True, exist_ok=True); Image.fromarray(np.clip(a, 0, 255).astype('uint8')).save(d / name)
rng = np.random.default_rng(0); y, x = np.mgrid[0:512, 0:640] / 512.0
src = np.clip(np.stack([200 - 120 * x * y, 160 - 90 * y, 120 - 60 * x], -1) + 2 * ndimage.gaussian_filter(rng.normal(0, 30, (512, 640, 3)), (1.5, 1.5, 0)), 0, 255)
LEVELS = ('study_1', 'study_2', 'study_3')
def study(level, spoil=None):
    s = ndimage.gaussian_filter(src, (*{'study_1': (3.5, 3.5), 'study_2': (2, 2), 'study_3': (1.4, 1.4)}[level], 0))
    if spoil == level:
        for k in range(6): s[60 + 200 * (k // 3):110 + 200 * (k // 3), 60 + 200 * (k % 3):110 + 200 * (k % 3)] -= 90     # six blots, 4.6% of the picture
    return 255 - (255 - s) * .7     # paler than the picture, as a flat-wash study is
def record(folder, i, seed):
    pin = lambda f: dict(path=f, sha256=P.sha256(d / folder / f))
    return dict(id=i + '-qs', inputId=i, source=pin(f'studio/{i}.png'), labels=pin(f'labels/{i}.json'), studySeed=dict(chosen=seed, final=True, seedsOnDisk=[7], file='x', why='before'),
                inputs=dict(studies={l: dict(pin(f'studies/{i}-{l}.png'), kind=l, detail=k / 4) for k, l in enumerate(LEVELS, 1)}))
def write(folder, ids, seed):
    (d / folder / 'SUBJECTS.json').write_text(json.dumps(dict(written='before', subjects=[record(folder, i, seed) for i in ids]), indent=1) + '\\n')
def make(spoil=None):
    for f in d.iterdir(): shutil.rmtree(f) if f.is_dir() else f.unlink()
    for i in 'ab':
        save(src if i == 'a' else src[::-1], f'old/studio/{i}.png')
        (d / 'old/labels').mkdir(exist_ok=True); (d / f'old/labels/{i}.json').write_text(json.dumps(i))
        for k, l in enumerate(LEVELS): save(np.full((40, 50, 3), 60 * k + (i == 'b')), f'old/studies/{i}-{l}.png')
    (d / 'old/prepared').mkdir(); (d / 'old/prepared/mine.txt').write_text('mine')
    write('old', 'ab', 1); shutil.copytree(d / 'old/studio', d / 'base/studio'); shutil.copytree(d / 'old/labels', d / 'base/labels'); (d / 'new').mkdir()
    for l in LEVELS:
        save(study(l, spoil), f'base/studies/a-{l}.png'); Image.fromarray(toned(d / 'old/studio/a.png', d / f'base/studies/a-{l}.png')).save(d / f'new/a-{l}.png')
        shutil.copyfile(d / f'old/studies/b-{l}.png', d / f'new/b-{l}.png')
    write('base', 'a', 7)
def manifest(folder, out):
    listed = {f: P.sha256(folder / f) for r in P.read(folder / 'SUBJECTS.json')['subjects'] for f in (r['source']['path'], r['labels']['path'], *(s['path'] for s in r['inputs']['studies'].values()))}
    out.write_text(json.dumps(listed)); return listed
P.manifest = manifest
def tree(name): return {str(f.relative_to(d / name)): P.sha256(f) for f in sorted((d / name).rglob('*')) if f.is_file()}
def pack(out, *more):
    sys.argv = ['pack_inputs.py', '--old', str(d / 'old'), '--studies', str(d / 'new'), '--toned-from', str(d / 'base'), '--out', str(d / out), *more]
    said = io.StringIO()
    try:
        with contextlib.redirect_stdout(said): P.main()
    except P.Refused as e: return dict(refused=str(e), left=sorted(f.name for f in d.iterdir()))
    return dict(said=said.getvalue(), files=tree(out), links=any(f.is_symlink() for f in (d / out).rglob('*')), subjects={r['id']: r for r in P.read(d / out / 'SUBJECTS.json')['subjects']})
`;
const run = code => {
  const r = spawnSync(PY, ['-B', '-c', `${SETUP}\ntry:\n${code.trim().split('\n').map(l => `    ${l}`).join('\n')}\nfinally: shutil.rmtree(d)\n`], { cwd: HERE, encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
  assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout);
};

test('a release\'s inputs are the last one\'s with the new studies in place, and nothing else', t => {
  if (!ready()) return t.skip('no preparation Python');
  const g = run(`
make(); before = tree('old')
got = pack('out', '--why', 'the old ones were pale', '--reword', 'before=as it was')
print(json.dumps(dict(got=got, old=before, kept=tree('old') == before, new=tree('new'), base=tree('base'))))`);
  const { files, subjects } = g.got;
  assert.deepEqual(Object.keys(files).sort(), Object.keys(g.old).filter(f => f !== 'prepared/mine.txt').sort());
  for (const f of Object.keys(files)) if (/studies\/a-/.test(f)) assert.equal(files[f], g.new[path.basename(f)]); else if (f !== 'SUBJECTS.json') assert.equal(files[f], g.old[f], f);
  assert.equal(g.kept, true, 'the last release\'s folder is left as it was'); assert.equal(g.got.links, false, 'copies, no links');
  const a = subjects['a-qs'], b = subjects['b-qs'], s = a.inputs.studies;
  for (const l of ['study_1', 'study_2', 'study_3']) {
    assert.equal(s[l].sha256, files[`studies/a-${l}.png`]); assert.equal(s[l].check.ok, true); assert.deepEqual(s[l].px, [640, 512]);
    assert.deepEqual([s[l].made.inputSHA256, s[l].made.seed], [g.base[`studies/a-${l}.png`], '7']); assert.match(s[l].made.record, /study_tone\.py/);
  }
  assert.ok(s.study_1.detail < s.study_2.detail && s.study_2.detail < s.study_3.detail);
  assert.deepEqual([a.studySeed.chosen, a.studySeed.why, a.studySeed.file], [7, 'the old ones were pale', undefined]);
  assert.deepEqual([b.studySeed.why, b.studySeed.file, b.inputs.studies.study_1.made], ['as it was', 'x', undefined], 'a picture whose studies are the same keeps its record');
});

test('a study that is not the toned one, or that fails its check, stops the build; a failure can be accepted with a reason, which is kept', t => {
  if (!ready()) return t.skip('no preparation Python');
  const g = run(`
make(); Image.fromarray(255 - np.asarray(Image.open(d / 'new/a-study_2.png'))).save(d / 'new/a-study_2.png'); other = pack('out')
make('study_3'); dark = pack('out'); bare = pack('out', '--accept', 'a'); word = pack('out', '--accept', 'a=the blot is meant', '--reword', 'nowhere=there'); wrong = pack('out', '--accept', 'a=fine', '--accept', 'b=fine'); taken = pack('out', '--accept', 'a=the blot is meant'); again = pack('out')
make(); (d / 'new/a-study_3.png').unlink(); part = pack('out')
print(json.dumps(dict(other=other, dark=dark, bare=bare, word=word, wrong=wrong, taken=taken, again=again, part=part)))`);
  assert.match(g.other.refused, /^a: study_2 is not what study_tone\.py makes of .*a-study_2\.png and the picture$/);
  assert.match(g.dark.refused, /^a: study_3 fails study_check\.py: .*falseDark/); assert.deepEqual(g.dark.left, ['base', 'new', 'old'], 'nothing is left behind');
  assert.match(g.bare.refused, /say why/); assert.match(g.word.refused, /does not say "nowhere"/); assert.match(g.wrong.refused, /^--accept b: no new studies of that picture$/);
  const c = g.taken.subjects['a-qs'].inputs.studies.study_3.check;
  assert.equal(c.ok, false); assert.equal(c.exception, 'the blot is meant'); assert.match(c.fails.join(), /falseDark/); assert.match(g.taken.said, /accepted: a-study_3 fails/);
  assert.match(g.again.refused, /exists: choose a new one/); assert.match(g.part.refused, /^a: .* has study_1, study_2 and not all three$/);
});

test('the download is the same bytes each time, and opens as fetch-inputs.mjs opens it', t => {
  if (!ready()) return t.skip('no preparation Python');
  if (spawnSync('zstd', ['--version']).status !== 0) return t.skip('no zstd');
  const g = run(`
make(); one = pack('out1', '--archive', str(d / 'one.tar.zst')); two = pack('out2', '--archive', str(d / 'two.tar.zst'))
subprocess.run(['zstd', '-q', '-d', str(d / 'one.tar.zst')], check=True)
with tarfile.open(d / 'one.tar') as t: names = t.getnames(); heads = sorted({(m.mode, m.uid, m.uname, m.mtime) for m in t}); t.extractall(d / 'x', filter='data')
print(json.dumps(dict(same=P.sha256(d / 'one.tar.zst') == P.sha256(d / 'two.tar.zst'), said=one['said'], sha=P.sha256(d / 'one.tar.zst'), names=names, heads=heads, opened=tree('x/data') == tree('out1'))))`);
  assert.equal(g.same, true); assert.equal(g.opened, true); assert.ok(g.said.includes(`sha256 ${g.sha}`));
  assert.deepEqual(g.names, [...g.names].sort()); assert.ok(g.names.every(n => n.startsWith('data/'))); assert.deepEqual(g.heads, [[0o644, 0, '', 0]]);
});
