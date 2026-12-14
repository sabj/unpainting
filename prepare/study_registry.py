"""Migrate a pinned registry into a separate prep directory, or verify its three levels against the PNGs."""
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
    args = parser.parse_args()
    if args.action == 'migrate':
        migrate(args.registry.resolve(), args.destination.resolve())
    else:
        sys.exit(check(args.registry.resolve()))
