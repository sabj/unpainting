#!/usr/bin/env python3
"""choose_layin.py ID SOURCE PROMPT [ink]: choose the step-0 lay-in or ink prep seed.
Candidates guides/ID-layin-PROMPTL8{,-s7,-s11}.png (Qwen seeds 42, 7, 11). Each is checked by prepare/vision/drawing-fidelity.py
against the source. Source-based seed selection is kept separate from erasing strokes: the chosen seed is copied intact
(for lay-in, colour with chroma over 12 is desaturated to graphite grey) without stripping strokes; to strip frames or
invented marks separately, run prepare/vision/drawing-fidelity.py --strip directly. Writes guides/ID-layin.png and
classify/fidelity/ID.json (every seed's scores, the choice). With a fourth word `ink` the candidates are the ink lines
guides/ID-inkprep-PROMPTL8{,-s7,-s11}.png (PROMPT e6) and the result guides/ID-inkprep.png, kept in its own colour.
Paths are relative to the preparation folder ($UNPAINT_PREP)."""
import json, os, shutil, subprocess, sys
raw_args = sys.argv[1:]
VER = ''
args = []
for a in raw_args:
    if a.startswith('--ver='):
        VER = a[6:]
    elif a == '--strip':
        sys.exit('choose_layin.py: obsolete --strip flag removed; run prepare/vision/drawing-fidelity.py --strip directly')
    elif a.startswith('-'):
        sys.exit(f'choose_layin.py: unknown option {a!r} (usage: choose_layin.py ID SOURCE PROMPT [layin|ink] [--ver=VER])')
    else:
        args.append(a)
if len(args) not in (3, 4):
    sys.exit('usage: choose_layin.py ID SOURCE PROMPT [layin|ink] [--ver=VER]')
i, src, pr = args[0:3]
kind = args[3] if len(args) == 4 else 'layin'
if kind not in ('layin', 'ink'):
    sys.exit(f'choose_layin.py: unknown kind {kind!r} (expected layin or ink; usage: choose_layin.py ID SOURCE PROMPT [layin|ink] [--ver=VER])')
import numpy as np
from PIL import Image
from skimage import color
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from prep_root import prep_root, prep_python, REPO
R = prep_root(); os.chdir(R)
PY = prep_python(); F = REPO + '/prepare/vision/drawing-fidelity.py'
os.makedirs('classify/fidelity', exist_ok=True)
# --ver=v2: a pinned lay-in is never rewritten; the new choice is written as guides/ID-layin-v2.png and classify/fidelity/ID-v2.json
tag = 'layin' if kind == 'layin' else 'inkprep'
cands = [f'guides/{i}-{tag}-{pr}L8{s}.png' for s in ('', '-s7', '-s11')]
res = []
for c in cands:
    if not os.path.exists(c): continue
    o = f'classify/fidelity/{os.path.basename(c)[:-4]}.json'
    subprocess.run([PY, F, src, c, '--out', o, '--sheet', o[:-5] + '.jpg'], check=True, capture_output=True)
    r = json.load(open(o)); r['file'] = c; res.append(r)
if not res: sys.exit(f'{i}: no candidates')
TONE = 0.15   # a lay-in is line on paper: more than this share of the sheet marked is a tonal copy, not a lay-in
for r in res: r['tonal'] = kind == 'layin' and r['marks'] > TONE
best = sorted(res, key=lambda r: (r['tonal'], not r['pass'], r['invented'] + 0.05 * len(r['frame'])))[0]
out = f'guides/{i}-{tag}' + (f'-{VER}' if VER else '') + '.png'
if VER and os.path.exists(out): sys.exit(f'{out} exists: a new version takes a new name')
shutil.copyfile(best['file'], out)
if kind == 'layin':
    a = np.asarray(Image.open(out).convert('RGB'), np.float32) / 255
    lab = color.rgb2lab(a); C = np.hypot(lab[..., 1], lab[..., 2])
    lab[..., 1:][C > 12] = 0
    Image.fromarray((np.clip(color.lab2rgb(lab), 0, 1) * 255).astype(np.uint8)).save(out)
ck = f'classify/fidelity/{os.path.basename(out)[:-4]}-cleaned.json'
subprocess.run([PY, F, src, out, '--out', ck], check=True, capture_output=True)
cr = json.load(open(ck))
rec = {'cleaned_check': {k: cr[k] for k in ('invented', 'frame', 'pass')}, 'stripped': False, 'id': i, 'source': src, 'prompt': pr, 'seeds': [{k: r[k] for k in ('file', 'marks', 'tonal', 'invented', 'frame', 'pass', 'regions')} for r in res],
       'chosen': best['file'], 'chosen_passed': best['pass'], 'cleaned': out}
json.dump(rec, open(f'classify/fidelity/{i}' + (f'-{VER}' if VER else '') + '.json', 'w'), indent=1)
print(i, 'chose', best['file'], 'TONAL' if best['tonal'] else '', 'pass' if best['pass'] else 'NONE PASSED', '(unstripped)', [(os.path.basename(r['file']), r['invented'], len(r['frame'])) for r in res])
