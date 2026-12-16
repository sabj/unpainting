# The subjects and the one set of settings the audit plans them with, read from SUBJECTS.json (the manifest):
# its sheet rule (0.26 mm a cell, long side = min(source px, 1462), never enlarged), its crop windows for detail subjects,
# its painter options (common + line + paper), and its studies stack study_1:6,study_2:4,study_3:2. --things is the subject's
# labels. A detail subject's source is its cut; nothing is cut from whole-picture inputs. No drawing is laid: the shapes and masses are read from the study alone.
import json, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from prep_root import prep_root
from study_levels import LEVELS, candidate_path
R = prep_root()
HERE = os.path.dirname(os.path.abspath(__file__))
M = json.load(open(os.environ.get('SUBJECTS_JSON') or R + '/SUBJECTS.json'))   # SUBJECTS_JSON: a candidate manifest, before a repin
STACK = tuple(zip(LEVELS, (6, 4, 2)))
SEEDS = tuple(os.environ.get('STUDY_SEEDS', '42 7 11').split())   # studies.sh makes the same seeds

def subjects():
    out = []
    for s in M['subjects']:
        # no crop path: a detail subject's source is its cut (make-subjects.py CUT_FROM); a manifest written before that change still
        # carries a crop record, which is ignored here
        img = R + '/' + s['source']['path']
        o = s['options']
        out.append(dict(name=s['name'], id=s['id'], iid=s.get('inputId', s['id']), image=img, cells=s['sheet']['cellsAcross']['full'], mm=s['sheet']['widthMm'],
                        crop=None, labels=R + '/' + s['labels']['path'] if s['labels'].get('sha256') else None,
                        options=o['common'] + o['line'] + o['paper'], toned=s['paper'].get('toned')))
    return out
SUBJ = subjects()
def by(key): return next(s for s in SUBJ if key in (s['name'], s['id']))
def study(s, level, seed='42', variant='std'):
    return os.path.join(R, candidate_path(s['iid'], level, seed, variant))

def crop_labels(s):
    """The subject's thing labels (kept for callers; a detail subject's labels are made from its own source, never cut)."""
    return s['labels']
