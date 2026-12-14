"""Where the 0.6 Elo scripts find things. Every path can be set from the environment; the defaults fit a checkout
whose runs live in <checkout>/work (or a worktree inside that work/ folder).

  UNPAINT_WORK     the work folder holding the run folders and 06-analysis/   (default <checkout>/work)
  ELO06_ANALYSIS   analysis folder: the fair results file and elo3.{json,md}  (default $UNPAINT_WORK/06-analysis)
  ELO06_FAIR       the fair results file                                      (default $ELO06_ANALYSIS/results-fair-06.json)
  ELO06_STATE      head-to-head state, never in git: cache/ (judged matches), work/, extra-runs.json, and fit outputs
                                                                              (default $ELO06_ANALYSIS/h2h)
  ELO06_DATA       the checkout's data/ folder (prepared Auto paintings)      (default the folder beside $UNPAINT_WORK)
  ELO06_READINGS   vs-Auto readings folders (score.py --out <dir> writes <dir>/readings), ':'-separated, later win
                                                                              (default the 0.6 scoring passes)
"""
import json, os, re

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, "..", ".."))


def _work():
    if os.environ.get("UNPAINT_WORK"):
        return os.path.abspath(os.environ["UNPAINT_WORK"])
    parent = os.path.dirname(REPO)
    return parent if os.path.basename(parent) == "work" else os.path.join(REPO, "work")


WORK = _work()
ANALYSIS = os.environ.get("ELO06_ANALYSIS") or f"{WORK}/06-analysis"
FAIR = os.environ.get("ELO06_FAIR") or f"{ANALYSIS}/results-fair-06.json"
ELO3 = f"{ANALYSIS}/elo3.json"
STATE = os.environ.get("ELO06_STATE") or f"{ANALYSIS}/h2h"
DATA = os.environ.get("ELO06_DATA") or os.path.join(os.path.dirname(WORK), "data")
SCORER = os.environ.get("H2H_SCORER") or f"{REPO}/bench/scorer"
MATCHES = f"{HERE}/matches-06.json"          # the committed match list (refit.py reads only this)
FRAMES_AFFECTED = f"{HERE}/frames-affected.json"
EXCLUDED = f"{HERE}/excluded-06.json"
ROOTS = ("06-l4-fix-agy", "06-l4-fix", "06-bench-runs", "06-bench-canary-e73ecdc4")   # run folders, first match wins
AUTO_COMMIT = "e73ecdc4"


def read_dirs():
    """vs-Auto process readings, one folder per painting; later folders win for the same painting id."""
    import glob
    if os.environ.get("ELO06_READINGS"):
        return [d for d in os.environ["ELO06_READINGS"].split(os.pathsep) if d]
    return sorted(glob.glob(f"{WORK}/06-bench-runs/final-pass/out-*/readings")) + [
        f"{ANALYSIS}/early-scores/final/readings", f"{ANALYSIS}/early-scores/overnight/readings"]


def labels():
    return {a["key"]: a["name"] for a in json.load(open(f"{REPO}/harness/authors.json"))["authors"]}


EFFORT_TAG = {"low": "Lo", "medium": "Med", "high": "Hi", "xhigh": "XHi"}


def tagged(label):
    """'Codex Astra 6.3 (medium)' -> 'Codex Astra 6.3 [Med]', the style the release docs use."""
    return re.sub(r"\s*\((low|medium|high|xhigh)\)", lambda m: f" [{EFFORT_TAG[m.group(1)]}]", label)
