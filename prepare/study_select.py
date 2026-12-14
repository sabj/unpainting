"""study_select.py: choose each subject's study_1, study_2 and study_3 from the image model's candidates. Only
candidates that pass the acceptance check (study_check.py) are used, and the three must rise in measured detail.

Candidates are CANDIDATES/<seed>/<input-id>-<prompt>.png, made by prompts/<prompt>.txt at each seed (42, 7, 11 by
default; --seeds names others). A level may be filled by more than one prompt (FROM below): the block-in prompt
(study_1) sometimes recolours a picture (an invented blue sky over a sepia drawing) and the soft-wash middle prompt
(study_2) sometimes comes out as broad as a block-in or bleaches the picture to paper (Ships, Bonington), so the middle
level is filled by the second middle prompt (study_middle: a few dozen soft masses, every value kept), mostly given a
blurred source (its recipes, study_pre.py), and the fine level by study_3 on the source or a lightly simplified one. --previous DIR offers the earlier registered studies (<input-id>-study_N.png), each for its own
level: one that passes the check is kept unless a new triple is clearly better (each kept study takes KEEP off the
cost; --keep N sets it (a negative N charges for it instead), and a large N keeps every passing study whenever a valid triple holds it), so a
rebenchmark changes only the inputs that were wrong.

Every candidate is checked at the level it would fill (study_check.py, including the ladder's detail bands). Of the
passing triples whose measured detail rises (study_levels.detail_of, at least 0.01 between levels and study_2 at
least 0.01 below the source; the registry requires it) and that step apart (study_check.set_fails: study_2 keeps at least 0.1 less of
the source's fine texture and DETAIL_STEP points less of its detail than study_3, and study_1 is the furthest from the
source), the one with the lowest cost is taken: the sum of each study's check cost (measure / limit summed over the
measures; chroma by its shortfall below 1; plus FROM's extra cost when the study comes from another level's prompt or
recipe) plus how far study_2's and study_3's mid-scale detail are from LADDER_TARGET (per 10 points), less 4 x the
detail_of spread from study_1 to study_3, so the block-in is broad and the fine study fine.
A subject with no such triple gets no studies: make more seeds and run again.

Usage: study_select.py SUBJECTS.json CANDIDATES OUT [--seeds 42,7,11] [--previous DIR [--keep N]]
  SUBJECTS.json: [{"inputId", "source"}, ...]
  writes OUT/<input-id>-study_N.png and OUT/selection.json (every candidate's check and detail, and the choice)
"""
import hashlib
import itertools
import json
import os
import shutil
import sys

from study_check import LIMITS, LOWER_IS_BAD, check, set_fails
from study_levels import LEVELS, MEASURE, detail_of

FROM = {   # level: {prompt or recipe (study_pre.RECIPES): extra cost}; a level's own prompt is preferred
    'study_1': {'study_1': 0.0, 'study_2': 2.0, 'study_2_b4': 2.0},
    # 0.6.1 third pass: study_2 and study_3 from a source simplified first (study_pre.RECIPES). Mean-shift masses make
    # a middle that reads as masses and darks; blurred sources only lose grain (their middles sat next to study_3 or
    # looked out of focus), so they cost more. study_faithful is gone: its studies were near-copies.
    # pass 4: both from the middle prompt on a mean-shift-simplified source, the radius setting the level. The study_3
    # prompt on a simplified source invents (outlines, a road on Turner, full colour on Tiepolo), so it costs more.
    'study_2': {'study_middle_ms40': 0.0, 'study_middle_ms50': 0.0, 'study_middle_ms70': 0.0, 'study_middle_ms90': 0.0, 'study_middle_ms30': 0.5,
                'study_middle_ms20': 1.0, 'study_glaze_ms20': 1.0, 'study_glaze_ms30': 1.0, 'study_glaze': 1.5,
                'study_glaze_b2': 1.5, 'study_glaze_b3': 1.5, 'study_middle_b2': 2.0, 'study_middle_d256': 2.0,
                'study_middle_b4': 2.0, 'study_middle': 2.0, 'study_2': 2.0},
    'study_3': {'study_middle_ms12': 0.0, 'study_middle_ms16': 0.0, 'study_middle_ms20b': 0.0, 'study_middle_ms30': 0.0,
                'study_middle_ms40': 0.0, 'study_middle_ms50': 0.5, 'study_3_ms8': 1.0,
                'study_3_ms12': 1.0, 'study_3': 1.0, 'study_3_d512': 1.0, 'study_3_b15': 1.0},
}
PREVIOUS_LEVELS = ('study_1', 'study_2', 'study_3')
KEEP = 1.0
GAP = 0.01
SPACING = 1.0   # per 10 points of mid-scale detail away from LADDER_TARGET
LADDER_TARGET = {'study_2': 58, 'study_3': 78}   # mid-scale detail (study_check 'mid') the middle and fine studies aim for
SPREAD = 4.0


def cost(result):
    c = 0.0
    for k, lim in LIMITS[result['level']].items():
        v = result['metrics'][k]
        c += max(0.0, 1 - v) / max(1 - lim, 1e-3) if k in LOWER_IS_BAD else v / lim
    return round(c, 3)


def candidates(iid, cand, seeds, previous):
    for level in LEVELS:
        for seed in seeds:
            for prompt in FROM[level]:
                f = os.path.join(cand, str(seed), f'{iid}-{prompt}.png')
                if os.path.exists(f):
                    yield level, f, str(seed), prompt
        if previous and level in PREVIOUS_LEVELS:   # an earlier study, checked like any other
            f = os.path.join(previous, f'{iid}-{level}.png')
            if os.path.exists(f):
                yield level, f, 'previous', f'previous {level}'


def select(subjects, cand, out, seeds, previous=None, keep=KEEP):
    os.makedirs(out, exist_ok=True)
    report = {}
    details = {}
    for s in subjects:
        iid = s['inputId']
        per = {lv: [] for lv in LEVELS}
        src_detail = detail_of(s['source'])
        for level, f, seed, prompt in candidates(iid, cand, seeds, previous):
            r = check(s['source'], f, level)
            if f not in details:
                details[f] = round(detail_of(f), 4)
            r.update(file=f, seed=seed, prompt=prompt, cost=round(cost(r) + FROM[level].get(prompt, 0.0), 3), detail=details[f])
            per[level].append(r)
        ok = {lv: [r for r in rs if r['ok']] for lv, rs in per.items()}
        best = None
        for a, b, c in itertools.product(*(ok[lv] for lv in LEVELS)):
            if len({a['file'], b['file'], c['file']}) < 3:
                continue
            # the levels rise in detail_of (the registry and registered-studies.mjs require it), and study_2 and study_3
            # step apart by study_check's ladder (set_fails). detail_of counts non-flat pixels, so it saturates on textured
            # pictures; the ladder's detail is the measure that spaces the levels.
            if not (a['detail'] + GAP <= b['detail'] and b['detail'] + GAP <= c['detail'] and b['detail'] + GAP <= src_detail):
                continue
            if set_fails({'study_1': a['metrics'], 'study_2': b['metrics'], 'study_3': c['metrics']}):
                continue
            spacing = sum(abs(r['metrics']['mid'] - LADDER_TARGET[lv]) / 10 for lv, r in (('study_2', b), ('study_3', c)))
            total = a['cost'] + b['cost'] + c['cost'] + SPACING * spacing - SPREAD * (c['detail'] - a['detail'])
            total -= keep * sum(r['seed'] == 'previous' for r in (a, b, c))
            if best is None or total < best[0]:
                best = (total, (a, b, c), spacing)
        rec = {'candidates': per}
        if best is None:
            missing = [lv for lv in LEVELS if not ok[lv]]
            rec['chosen'] = None
            rec['why'] = (f'no passing candidate for {", ".join(missing)}' if missing
                          else 'no passing triple rises in measured detail')
            print(f'{iid:28s} NONE: {rec["why"]}', flush=True)
        else:
            rec['chosen'] = {}
            rec['cost'], rec['spacing'] = round(best[0], 3), round(best[2], 3)
            for level, r in zip(LEVELS, best[1]):
                dest = os.path.join(out, f'{iid}-{level}.png')
                shutil.copyfile(r['file'], dest)
                rec['chosen'][level] = dict(file=dest, chosenFrom=r['file'], seed=r['seed'], prompt=r['prompt'],
                                            detail=r['detail'], detailMeasure=MEASURE, cost=r['cost'], metrics=r['metrics'],
                                            sha256=hashlib.sha256(open(dest, 'rb').read()).hexdigest())
            print(f'{iid:28s} ' + '  '.join(f"{lv}: {c['prompt']}@{c['seed']} d={c['detail']:.3f}"
                                            for lv, c in rec['chosen'].items()) + f"  spacing {rec['spacing']}", flush=True)
        report[iid] = rec
    json.dump(report, open(os.path.join(out, 'selection.json'), 'w'), indent=1)
    return report


if __name__ == '__main__':
    a = sys.argv[1:]
    if len(a) < 3:
        sys.exit(__doc__)
    seeds = a[a.index('--seeds') + 1].split(',') if '--seeds' in a else ['42', '7', '11']
    previous = a[a.index('--previous') + 1] if '--previous' in a else None
    keep = float(a[a.index('--keep') + 1]) if '--keep' in a else KEEP
    rep = select(json.load(open(a[0])), a[1], a[2], seeds, previous, keep)
    sys.exit(0 if all(r['chosen'] for r in rep.values()) else 1)
