"""Publish the study set selected by pick.py. A partial pick preserves every other subject's selection."""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import shutil
import sys
from tempfile import TemporaryDirectory

from prep_root import prep_root
from study_levels import LEVELS, MEASURE, study_path


def publish(root, pick_file):
    audit = root / 'segaudit'
    choices_file = audit / 'seed-choice.json'
    choices = json.loads(choices_file.read_text()) if choices_file.exists() else {}
    picks = json.loads((audit / pick_file).read_text())
    with TemporaryDirectory(dir=root / 'studies') as staging:
        copies = []
        for name, pick in picks.items():
            sets, key = pick['sets'], pick['chosen']
            if key is None or key not in sets:
                print(f'{name}: no complete candidate set')
                continue
            best = sets[key]
            iid = pick.get('inputId', pick['id'])
            seed = int(best.get('seed', key))
            variant = best.get('promptSet', 'std')
            scored = {k: v for k, v in sets.items() if 'penalty' in v}
            seeds = sorted(int(v.get('seed', k)) for k, v in scored.items() if v.get('promptSet', 'std') == variant)
            final = seeds == [7, 11, 42]
            summary = ', '.join(f"{k}={v['penalty']}" + (f" warning: {v['warnings']}" if v.get('warnings') else '') for k, v in scored.items())
            why = f"Lowest penalty of the candidate sets ({summary}); judged on {pick['scored_on']}."
            files, studies = {}, {}
            previous = -1
            for level in LEVELS:
                result = best['studies'][level]
                if not previous < result['detail'] <= 1 or result['detail'] < 0:
                    raise ValueError(f'{name}: {level} detail is out of order')
                previous = result['detail']
                chosen = best['files'][level]
                destination = study_path(iid, level)
                temp = Path(staging) / f'{len(copies)}.png'
                shutil.copyfile(root / chosen, temp)
                if hashlib.sha256(temp.read_bytes()).hexdigest() != result['sha256']:
                    raise ValueError(f'{name}: {chosen} changed after scoring')
                if not result.get('check', {}).get('ok'):   # pick.py runs study_check.py on every study it scores
                    raise ValueError(f'{name}: {chosen} has no passing acceptance check (study_check.py) in the pick')
                copies.append((temp, root / destination))
                files[level] = destination
                studies[level] = dict(detail=result['detail'], sha256=result['sha256'], chosenFrom=chosen, check=result['check'])
            choices[name] = dict(seed=seed, final=final, why=why, promptSet=variant, id=pick['id'], inputId=iid,
                                 files=files, studies=studies, seedsOnDisk=seeds, detailMeasure=MEASURE)
            print(f'{name}: seed {seed}, {variant}, final={final}')
        for temp, destination in copies:
            os.replace(temp, destination)
        receipt = Path(staging) / 'choices.json'
        receipt.write_text(json.dumps(choices, indent=1) + '\n')
        os.replace(receipt, choices_file)


if __name__ == '__main__':
    root = Path(prep_root())
    (root / 'studies').mkdir(exist_ok=True)
    with (root / 'segaudit' / '.seed-choice.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        publish(root, sys.argv[1] if len(sys.argv) > 1 else 'pick.json')
