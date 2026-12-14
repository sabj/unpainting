"""Migrate a pinned registry into a separate prep directory, adopt newly selected studies into a new prep directory,
or verify its three levels against the PNGs.

adopt REGISTRY SELECTION NEW-PREP: SELECTION is the selection.json written by study_select.py. NEW-PREP is made like
migrate's (every folder but studies/ and segaudit/ is linked to the old prep): studies/ holds the old prep's studies,
with each selected subject's study_1/2/3 replaced; every record with that input id gets the new pins, detail, how
each study was made and its acceptance-check result. The old prep is not changed."""
import argparse
from functools import lru_cache
import hashlib
import json
import os
from pathlib import Path
import shutil
import sys
from tempfile import TemporaryDirectory

from study_levels import LEVELS, MEASURE, detail_of, study_path


@lru_cache(maxsize=None)
def measure(path):
    return hashlib.sha256(path.read_bytes()).hexdigest(), detail_of(path)


def migrate(registry, destination):
    source = registry.parent
    if destination.exists():
        raise ValueError(f'{destination} already exists; choose a new prep directory')
    doc = json.loads(registry.read_text())
    choices = {}
    with TemporaryDirectory(dir=destination.parent) as staging:
        out = Path(staging) / 'prep'
        (out / 'studies').mkdir(parents=True)
        (out / 'segaudit').mkdir()
        for folder in source.iterdir():
            if folder.is_dir() and not folder.name.startswith('.') and folder.name not in ('studies', 'segaudit'):
                # Final links must resolve after the staging directory is renamed.
                (out / folder.name).symlink_to(os.path.relpath(folder.resolve(), destination))
        for rec in doc['subjects']:
            iid = rec.get('inputId', rec['id'])
            originals = rec['inputs']['studies']
            if not isinstance(originals, list) or len(originals) != len(LEVELS):
                raise ValueError(f"{rec['id']}: expected three existing study records")
            ranked = []
            for entry in originals:
                file = source / entry['path']
                if entry.get('sha256'):
                    digest, detail = measure(file)
                    if entry['sha256'] != digest:
                        raise ValueError(f"{rec['id']}: the registered hash differs for {file}")
                    ranked.append((detail, entry))
            if len(ranked) == len(LEVELS):
                ranked.sort(key=lambda pair: pair[0])
            else:
                # An incomplete set has no three-way rank. Preserve the source registry for later intake.
                ranked = [(None, None) for level in LEVELS]
            studies = {}
            for level, (detail, original) in zip(LEVELS, ranked):
                file = study_path(iid, level)
                if original is None:
                    studies[level] = dict(kind=level, path=file, detail=None, sha256=None, status='pending verified input')
                    continue
                target = out / file
                if target.exists():
                    if hashlib.sha256(target.read_bytes()).hexdigest() != original['sha256']:
                        raise ValueError(f'{iid}: registrations disagree about {level}')
                else:
                    shutil.copy2(source / original['path'], target)
                studies[level] = dict(original, path=file, kind=level, detail=detail)
            rec['inputs']['studies'] = studies
            rec['options']['studies'] = ','.join(f'{level}:{floor}' for level, floor in zip(LEVELS, (6, 4, 2)))
            seed = rec['studySeed']
            seed.update(files={k: st['path'] for k, st in studies.items()}, detailMeasure=MEASURE,
                        rule='Seed selected by source agreement; levels assigned by measured detail.')
            if not rec.get('registeredFrom'):
                choices[rec['name']] = dict(seed=seed['chosen'], why=seed['why'], final=seed['final'],
                                            seedsOnDisk=seed['seedsOnDisk'], files=seed['files'], studies=studies)
        for file, obj in [('SUBJECTS.json', doc), ('segaudit/seed-choice.json', choices)]:
            (out / file).write_text(json.dumps(obj, indent=1, ensure_ascii=False) + '\n')
        out.rename(destination)


def adopt(registry, selection, destination, generation=None):
    if destination.exists():
        raise ValueError(f'{destination} already exists; choose a new prep directory')
    source = registry.parent
    doc = json.loads(registry.read_text())
    picks = json.loads(selection.read_text())
    base = selection.parent
    log = {}
    if generation and generation.exists():
        for line in generation.read_text().splitlines():
            if line.startswith('{'):
                rec = json.loads(line)
                log[Path(rec['out']).name, str(rec['seed'])] = rec
    from study_check import check as accept
    with TemporaryDirectory(dir=destination.parent) as staging:
        out = Path(staging) / 'prep'
        (out / 'studies').mkdir(parents=True)
        for folder in source.iterdir():
            if folder.is_dir() and not folder.name.startswith('.') and folder.name not in ('studies', 'segaudit'):
                (out / folder.name).symlink_to(os.path.relpath(folder.resolve(), destination))
        shutil.copytree(source / 'segaudit', out / 'segaudit')
        for file in (source / 'studies').iterdir():
            if file.is_file():
                shutil.copy2(file, out / 'studies' / file.name)
        adopted = 0
        for rec in doc['subjects']:
            iid = rec.get('inputId', rec['id'])
            pick = picks.get(iid)
            if not pick or not pick.get('chosen'):
                continue
            studies = {}
            for level in LEVELS:
                chosen = pick['chosen'][level]
                src = base / Path(chosen['file']).name if not Path(chosen['file']).is_absolute() else Path(chosen['file'])
                target = out / study_path(iid, level)
                shutil.copyfile(src, target)
                digest, detail = hashlib.sha256(target.read_bytes()).hexdigest(), detail_of(target)
                if digest != chosen['sha256']:
                    raise ValueError(f'{iid}: {src} differs from the selection')
                verdict = accept(source / rec['source']['path'], target, level)
                exception = pick.get('exception')
                if not verdict['ok'] and not exception:
                    raise ValueError(f"{iid}: {level} fails the acceptance check: {'; '.join(verdict['fails'])}")
                if not verdict['ok']:
                    # a documented exception (the owner's decision, in the selection): the set is registered and the
                    # failure is kept in the record, so every later check shows it rather than hides it
                    print(f"EXCEPTION {iid}: {level} fails the acceptance check ({'; '.join(verdict['fails'])}); registered as: {exception}")
                made = log.get((Path(chosen['chosenFrom']).name, str(chosen['seed'])), {})
                studies[level] = dict(path=study_path(iid, level), sha256=digest, kind=level, detail=detail,
                                      made=dict(host='H100 cloud VM, diffusers QwenImageEditPlusPipeline bf16 + Lightning 8-step LoRA (fused), true_cfg 1',
                                                model='Qwen/Qwen-Image-Edit-2511', prompt=chosen.get('prompt', level), steps='8', seed=str(chosen['seed']),
                                                promptSHA256=chosen.get('promptSHA256') or made.get('promptSHA256', 'see selection'),
                                                gen=chosen.get('gen') or made.get('gen'), pre=made.get('pre'), chosenFrom=chosen['chosenFrom']),
                                      check=dict(ok=verdict['ok'], metrics=verdict['metrics'], **({} if verdict['ok'] else dict(fails=verdict['fails'], exception=pick['exception']))))
            rec['inputs']['studies'] = studies
            seed = rec.setdefault('studySeed', {})
            seed.update(chosen={lv: studies[lv]['made']['seed'] for lv in LEVELS}, final=True, status='final',
                        files={lv: st['path'] for lv, st in studies.items()}, detailMeasure=MEASURE,
                        why='0.6.1: per level, the passing candidate (study_check.py, with the ladder detail bands) with the most margin whose levels step apart (study_select.py)',
                        rule='Each level from its own prompt; candidates must pass the acceptance check; levels must rise in measured detail.')
            adopted += 1
        (out / 'SUBJECTS.json').write_text(json.dumps(doc, indent=1, ensure_ascii=False) + '\n')
        out.rename(destination)
    print(f'{adopted} records adopted new studies into {destination}')


def check(registry):
    records = json.loads(registry.read_text())['subjects']
    failures = []
    for rec in records:
        previous = -1
        by_level = rec['inputs']['studies']
        try:
            if set(by_level) != set(LEVELS):
                raise ValueError('expected study_1, study_2 and study_3')
            for level in LEVELS:
                entry = by_level[level]
                file = study_path(rec.get('inputId', rec['id']), level)
                if entry['path'] != file or not entry.get('sha256'):
                    raise ValueError(f'{level} missing a canonical path or verified pin')
                digest, detail = measure(registry.parent / file)
                if entry['sha256'] != digest or entry.get('detail') != detail:
                    raise ValueError(f'{level} differs from its registered hash or measurement')
                if detail <= previous:
                    raise ValueError(f'{level} does not increase in measured detail')
                previous = detail
        except (ValueError, OSError, TypeError, KeyError) as err:
            failures.append(f"{rec['id']}: {err}")
    for failure in failures:
        print(failure)
    print(f'{len(records) - len(failures)} of {len(records)} records verified')
    return bool(failures)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='action', required=True)
    migration = commands.add_parser('migrate')
    migration.add_argument('registry', type=Path)
    migration.add_argument('destination', type=Path)
    commands.add_parser('check').add_argument('registry', type=Path)
    adoption = commands.add_parser('adopt')
    adoption.add_argument('registry', type=Path)
    adoption.add_argument('selection', type=Path)
    adoption.add_argument('destination', type=Path)
    adoption.add_argument('--generation', type=Path, help='the generation log (gen.py JSON lines) for each prompt hash')
    args = parser.parse_args()
    if args.action == 'migrate':
        migrate(args.registry.resolve(), args.destination.resolve())
    elif args.action == 'adopt':
        adopt(args.registry.resolve(), args.selection.resolve(), args.destination.resolve(), args.generation)
    else:
        sys.exit(check(args.registry.resolve()))
