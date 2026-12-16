"""study_check.py: the acceptance check a colour study must pass before a painter is given it.

A study simplifies its source: it may lose detail, but it must not change the picture's values or hues, and it must
not add marks. Each study is compared with its source at 768 px on the long side, in CIE L*a*b*:

  darkKeep    how much lighter the study is over the source's darkest 15% (mean L* difference, both blurred at
              sigma 2): darks lost or washed out (Prout's 0.6 middle study: 13 L*).
  darkSink    the same, darker: a study that crushes the picture.
  chroma      the study's mean colour (a*b* chroma of colour masses, blurred to 1/48 of the long side) over the
              source's: below 1 is a faded or greyed study (Prout 0.37).
  hueDrift    the mean a*b* distance of the two pictures at that blur: colour masses moved or recoloured.
  falseDark   % of the picture in patches (30 px or more) where the study is 10 L* darker than the darkest source
              pixel within 4 px (so a line or edge moved by a few pixels is not counted): blotches, spatter and
              invented objects (Mittens' chest; buildings the model drew into a sky).
  falseWhite  % of the picture that is paper-white in the study (above its 99.5th L* percentile less 6) where the
              source (blurred, sigma 4) is a middle or dark value (L* < 60) at least 22 L* darker: white holes, slashes
              and bleached passages. Lights a study brightens to paper are not counted.
  hardEdges   % of the picture covered by study edges (L* gradient > 2 per px at sigma 2) where the source has no
              edge of even 0.8 within 4 px: hard-edged blobs the source does not have (Manet's background).
  blocky      stair-stepped, mosaic-like fills, read at 1536 px: of the edges beside a dead-flat patch whose direction over
              3 px is oblique, those drawn as axis-aligned steps (per mille of the picture), times the share of such
              oblique edges that are stepped, over that share in the source (at least 0.1), so masonry or timbering the
              source really has gives room. The first 0.6.1 study_2 for Turner (2.6) and Prout (5.0), made at 1.7 MP,
              fail; the same prompts and seeds made at 1 MP give 0.02 and 0.9. A block-in is all flat fills, and straight
              masonry drawn flat scores high without being stepped (h36's clean 1 MP block-ins: 2.5-2.8), so study_1 may
              have 2.9; the stair-stepped 1.7 MP block-ins of h36, Prout and Bonington score 4.1, 3.2 and 3.1.
  fineKeep    how much of the source's fine texture the study keeps: mean |L* - L* blurred at sigma 1.5| of study over
              source. A middle study must simplify, so study_2 may keep at most 0.7 (the near-copies the faithful prompt
              made for Manet, Ships, h36, Bonington, Tiepolo and Homer kept 0.73-0.93; the soft-wash middles that
              looked like a middle step 0.34-0.69).
              study_select.py also wants study_2 at least 0.1 below study_3. (study_levels.detail_of, pick.py's measure,
              saturates on textured pictures: Homer's source is 0.998 and its near-copy middle 0.969.)

  detail      (0.6.1, third pass) high-frequency energy of the grey picture at 512 px (mean |g - g blurred at sigma 2|)
              as % of the source's: grain, hatching, pen lines. study_2 20-65%, study_3 35-86% (DETAIL_BAND); set_fails
              wants study_3 DETAIL_STEP points above study_2.
  mid         (pass 4) the scale the eye reads at sheet size: band-pass |g blurred at 1.5 - g blurred at 6| at 512 px, % of
              the source's (shapes and strokes of about 4-16 px). Set by eye on the review sheets: the pass-3 fine studies
              that still read as the source kept 89-107% (Mittens 106, Manet 107, Turner 94, Prout 93, Ships 92,
              Bonington 89), and pass-4 fine studies at 83-88 still did on the sheets (Sargent, Ender, Morisot, Prout),
              so study_3 may keep at most 85 (MID_BAND), study_2 at most 75, and study_3 at least MID_STEP (10) points
              more than study_2 (pass-3 middles that read as study_3: Prout 85, h36 84, Bonington 78).
  dist        mean |g_study - g_source| (0-255) at 512 px. set_fails wants study_1 at least DIST_STEP further than study_2
              and study_3. It does not order study_2 and study_3: a soft middle is closer to the source in mean grey
              difference than a crisper fine study (Ender: middle 5.8, fine 8.9), and model drift (colour, a pixel of
              shift) dominates it on some subjects (Ships 22-25 at every level).
  A fine-scale structure test (SSIM, or correlation of the 2 px high-pass after aligning the study to the source) was
  tried as the near-copy test and dropped: it ranked repainted fine studies with the near-copies (0.8-0.9 either way).

Limits depend on the level. study_1, the block-in, fills each big shape with one flat colour, so its edges are hard and
its fills are darker than the source's light texture in places: it is held to values and hues (with a little more room:
averaging a passage into one flat colour lightens its darks and lowers its chroma), and only gross dark inventions
(20% of the picture) fail it. study_2 and study_3 may not invent darks, whites or edges. No level may be stair-stepped
(the block-in, being flat, gets more room), and study_2 must simplify (fineKeep).
The limits were set on the 0.6 studies (Mittens, Prout and Manet study_2 rejected, Turner and Ships passed) and the
0.6.1 candidates; see work/061-studies/README.md.

Usage:  study_check.py SOURCE STUDY LEVEL [--json]        one study; exit 1 when it fails
        study_check.py --pairs FILE.json [--out R.json]    [{"name","source","study","level"}, ...]: a table
"""
import json
import sys

import numpy as np
from PIL import Image
from scipy import ndimage

LONG = 768
KEYS = ('darkKeep', 'darkSink', 'chroma', 'hueDrift', 'falseDark', 'falseWhite', 'hardEdges', 'blocky', 'fineKeep', 'detail', 'mid', 'dist')
BLOCK_LONG = 1536
LIMITS = {
    'study_1': dict(darkKeep=14, darkSink=12, chroma=0.45, hueDrift=9, falseDark=20.0, falseWhite=3.0, hardEdges=10.0,
                    blocky=2.9, fineKeep=0.7),
    'study_2': dict(darkKeep=11, darkSink=10, chroma=0.55, hueDrift=8, falseDark=1.2, falseWhite=1.5, hardEdges=0.3,
                    blocky=1.5, fineKeep=0.7),
    'study_3': dict(darkKeep=11, darkSink=10, chroma=0.55, hueDrift=8, falseDark=1.2, falseWhite=1.5, hardEdges=0.3,
                    blocky=1.5),
}
LOWER_IS_BAD = {'chroma'}
# The ladder (0.6.1, third pass). Read on the grey picture at LADDER_LONG px:
#   detail  high-frequency energy, mean |g - g blurred at sigma 2|, as % of the source's: how much of the picture's
#           small-scale structure the study keeps.
#   dist    mean |g_study - g_source| (0-255): how far the study is from the source.
# Each rung has a detail band (DETAIL_BAND; study_3's upper end is the near-copy test) and the set must step (set_fails):
# detail rises by DETAIL_STEP from study_2 to study_3, and study_1 is the furthest from the source.
LADDER_LONG = 512
DETAIL_BAND = {'study_2': (20, 65), 'study_3': (35, 86)}
# mid: the same at the scale the eye reads a picture at sheet size, band-pass |g blurred at 1.5 - g blurred at 6| at
# LADDER_LONG px, % of the source's: shapes and strokes of about 4-16 px. A fine study that still looks like the source
# keeps nearly all of it (0.6.1 pass 3: 87-107%).
MID_BAND = {'study_2': (0, 75), 'study_3': (0, 85)}
MID_STEP = 10   # study_3 keeps at least this many points more mid-scale structure than study_2


def lab(path, size=None, long=LONG):
    from skimage.color import rgb2lab
    im = Image.open(path).convert('RGB')
    if size is None:
        k = long / max(im.size)
        size = (max(1, round(im.width * k)), max(1, round(im.height * k)))
    return rgb2lab(np.asarray(im.resize(size, Image.Resampling.LANCZOS), dtype=np.float32) / 255), size


def patches(mask, minpx):
    lab_, k = ndimage.label(mask)
    if not k:
        return 0.0
    sz = np.bincount(lab_.ravel())[1:]
    return float(sz[sz >= minpx].sum() / mask.size * 100)


def fine_energy(L):
    """Mean |L* - L* blurred at sigma 1.5| at 768 px: the picture's fine texture and small marks."""
    return float(np.abs(L - ndimage.gaussian_filter(L, 1.5)).mean())


def _stairs(L, plateau=True, t=2.0, tol=12):
    """Edge pixels (L* gradient > t at sigma 0.8) whose direction over 3 px (sigma 3) is oblique (25-65 degrees from the
    axes), and of those the ones whose own direction is within tol degrees of an axis: an oblique edge drawn as a staircase.
    With plateau, only edges beside a dead-flat patch (L* sd < 0.6 in 3 px) count: the rims of flat, posterised fills."""
    def grad(s):
        gx = ndimage.gaussian_filter(L, s, order=(0, 1)); gy = ndimage.gaussian_filter(L, s, order=(1, 0))
        return np.hypot(gx, gy), np.degrees(np.arctan2(gy, gx)) % 90
    mf, af = grad(0.8)
    mc, ac = grad(3.0)
    e = (mf > t) & (mc > t / 3)
    if plateau:
        mean = ndimage.uniform_filter(L, 3)
        sd = np.sqrt(np.maximum(ndimage.uniform_filter(L * L, 3) - mean * mean, 0))
        e &= ndimage.binary_dilation(sd < 0.6, iterations=2)
    oblique = e & (ac > 25) & (ac < 65)
    stair = oblique & ((af < tol) | (af > 90 - tol))
    return stair, oblique


def stair_steps(L):
    """Staircase rims of flat fills (per mille of the picture) over the share of the study's oblique rims that are stepped."""
    stair, oblique = _stairs(L)
    return float(stair.mean() * 1000) * float(stair.sum() / max(oblique.sum(), 1))


def stair_share(L, plateau=False, floor=True):
    """1 / (share of the source's oblique edges that look stepped): a source with real steps (masonry, timbers) or
    pixel-level texture gives more room. Floored at 0.1."""
    stair, oblique = _stairs(L, plateau)
    return 1.0 / max(float(stair.sum() / max(oblique.sum(), 1)), 0.1)


def ladder(source, study):
    """(dist, detail, mid) of the study against its source, grey at LADDER_LONG px."""
    im = Image.open(source).convert('L'); k = LADDER_LONG / max(im.size)
    size = (round(im.width * k), round(im.height * k))
    g = np.asarray(im.resize(size, Image.Resampling.LANCZOS), np.float32)
    t = np.asarray(Image.open(study).convert('L').resize(size, Image.Resampling.LANCZOS), np.float32)
    hf = lambda a: float(np.abs(a - ndimage.gaussian_filter(a, 2)).mean())
    bp = lambda a: float(np.abs(ndimage.gaussian_filter(a, 1.5) - ndimage.gaussian_filter(a, 6)).mean())
    return float(np.abs(t - g).mean()), 100 * hf(t) / max(hf(g), 1e-3), 100 * bp(t) / max(bp(g), 1e-3)


def measure(source, study):
    S, size = lab(source)
    T, _ = lab(study, size)
    Ls, Lt = S[..., 0], T[..., 0]
    m = {}
    Ls2, Lt2 = ndimage.gaussian_filter(Ls, 2), ndimage.gaussian_filter(Lt, 2)
    dark = Ls2 <= np.percentile(Ls2, 15)
    d = float((Lt2 - Ls2)[dark].mean())
    m['darkKeep'], m['darkSink'] = max(d, 0.0), max(-d, 0.0)
    sig = max(size) / 48
    Sb = np.stack([ndimage.gaussian_filter(S[..., i], sig) for i in (1, 2)])
    Tb = np.stack([ndimage.gaussian_filter(T[..., i], sig) for i in (1, 2)])
    m['chroma'] = float(np.hypot(*Tb).mean() / max(np.hypot(*Sb).mean(), 1e-3))
    m['hueDrift'] = float(np.hypot(*(Sb - Tb)).mean())
    m['falseDark'] = patches((ndimage.minimum_filter(Ls2, 9) - Lt2) > 10, 30)
    Ls4, Lt1 = ndimage.gaussian_filter(Ls, 4), ndimage.gaussian_filter(Lt, 1)
    m['falseWhite'] = float(((Lt1 > np.percentile(Lt, 99.5) - 6) & (Lt1 - Ls4 > 22) & (Ls4 < 60)).mean() * 100)
    gt = ndimage.gaussian_gradient_magnitude(Lt, 2.0)
    gs = ndimage.maximum_filter(ndimage.gaussian_gradient_magnitude(Ls, 2.0), 9)
    m['hardEdges'] = float(((gt > 2.0) & (gs < 0.8)).mean() * 100)
    m['fineKeep'] = fine_energy(Lt) / max(fine_energy(Ls), 1e-3)
    Sb_, bsize = lab(source, long=BLOCK_LONG)
    Tb_, _ = lab(study, bsize)
    m['blocky'] = stair_steps(Tb_[..., 0]) * stair_share(Sb_[..., 0], plateau=False, floor=True)
    m['dist'], m['detail'], m['mid'] = ladder(source, study)
    return {k: round(v, 2) for k, v in m.items()}


def judge(metrics, level):
    fails = []
    for k, v in LIMITS[level].items():
        bad = metrics[k] < v if k in LOWER_IS_BAD else metrics[k] > v
        if bad:
            fails.append(f"{k} {metrics[k]} {'<' if k in LOWER_IS_BAD else '>'} {v}")
    if level in DETAIL_BAND and 'detail' in metrics:
        lo, hi = DETAIL_BAND[level]
        if not lo <= metrics['detail'] <= hi:
            fails.append(f"detail {metrics['detail']} outside {lo}-{hi}")
    if level in MID_BAND and 'mid' in metrics and metrics['mid'] > MID_BAND[level][1]:
        fails.append(f"mid {metrics['mid']} > {MID_BAND[level][1]}")
    return fails


FINE_GAP = 0.0   # study_2 keeps no more of the source's fine texture than study_3 (pass 2 had 0.1; pass 4's mid step does that job)


DETAIL_STEP = 5   # study_3 keeps at least this many points more of the source's detail than study_2
DIST_STEP = 1.0    # the block-in is at least this much further from the source (dist) than study_2 and study_3


def set_fails(metrics):
    """{level: metrics} of one study set -> why the set does not step (empty when it does): the middle study must
    simplify the fine study, not repeat it (fineKeep and ladder detail), and the block-in must be the furthest from the
    source. dist does not order study_2 and study_3: a soft middle is closer to the source in mean grey difference than
    a crisper fine study whose edges sit a pixel off (README, third pass)."""
    f = []
    m2, m3 = metrics['study_2'], metrics['study_3']
    if m2['fineKeep'] + FINE_GAP > m3['fineKeep']:
        f.append(f"study_2 fineKeep {m2['fineKeep']} is not {FINE_GAP} below study_3 {m3['fineKeep']}")
    if 'detail' in m2 and 'detail' in m3 and m2['detail'] + DETAIL_STEP > m3['detail']:
        f.append(f"study_2 detail {m2['detail']} is not {DETAIL_STEP} below study_3 {m3['detail']}")
    if 'mid' in m2 and 'mid' in m3 and m2['mid'] + MID_STEP > m3['mid']:
        f.append(f"study_2 mid {m2['mid']} is not {MID_STEP} below study_3 {m3['mid']}")
    m1 = metrics.get('study_1')
    if m1 and 'dist' in m1:
        for lv, m in (('study_2', m2), ('study_3', m3)):
            if 'dist' in m and m1['dist'] < m['dist'] + DIST_STEP:
                f.append(f"study_1 dist {m1['dist']} is not {DIST_STEP} above {lv} {m['dist']}")
    return f


def check(source, study, level):
    m = measure(source, study)
    f = judge(m, level)
    return dict(level=level, ok=not f, fails=f, metrics=m)


if __name__ == '__main__':
    a = sys.argv[1:]
    if a and a[0] == '--pairs':
        pairs = json.load(open(a[1]))
        out = a[a.index('--out') + 1] if '--out' in a else None
        res = []
        print(f"{'name':34s} {'level':8s} {'':4s} " + ' '.join(f'{k[:10]:>10s}' for k in KEYS))
        for p in pairs:
            r = check(p['source'], p['study'], p['level'])
            r.update(name=p['name'], study=p['study'])
            res.append(r)
            print(f"{p['name'][:34]:34s} {p['level']:8s} {'PASS' if r['ok'] else 'FAIL'} " +
                  ' '.join(f"{r['metrics'].get(k, 0):10.2f}" for k in KEYS) + ('   ' + '; '.join(r['fails']) if r['fails'] else ''), flush=True)
        if out:
            json.dump(res, open(out, 'w'), indent=1)
        sys.exit(0)
    if len(a) < 3 or a[2] not in LIMITS:
        sys.exit(__doc__)
    r = check(a[0], a[1], a[2])
    print(json.dumps(r) if '--json' in a else f"{'PASS' if r['ok'] else 'FAIL'} {a[1]} {r['metrics']} {'; '.join(r['fails'])}")
    sys.exit(0 if r['ok'] else 1)
