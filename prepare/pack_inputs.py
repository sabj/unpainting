#!/usr/bin/env python3
"""pack_inputs.py: build a release's inputs from the last release's and new colour studies.

  $UNPAINT_PREP_PYTHON prepare/pack_inputs.py --old OLD --studies NEW --toned-from BASE --out OUT
        [--accept ID=WHY]... [--why TEXT] [--reword OLD=NEW]... [--manifest FILE] [--archive FILE]

  --old OLD          the last release's inputs, unpacked: the folder of its SUBJECTS.json
  --studies NEW      new studies, ID-study_1.png to ID-study_3.png, toned by study_tone.py. A picture whose files here are
                     the ones OLD has keeps its record
  --toned-from BASE  the inputs whose studies were toned: the folder of their SUBJECTS.json
  --out OUT          a new folder for this release's inputs
  --accept ID=WHY    take a picture although a study of it fails study_check.py. The failures and WHY go into its record
  --why TEXT         why these studies replace the old ones, for the records
  --reword OLD=NEW   words to change in the subject list, wherever they stand
  --manifest FILE    where the manifest goes (default OUT.manifest.json). bench/inputs-manifest.json for a release
  --archive FILE     also pack OUT as the release download, and print the size and sha256 scripts/fetch-inputs.mjs needs

A study is refused when it is not what study_tone.py makes of BASE's study and the picture, when it fails study_check.py, or
when the three levels do not rise in measured detail. Nothing is written then. OUT holds SUBJECTS.json and the files a run of
the benchmark's pictures reads, as copies. Whatever else lies in OLD stays there."""
import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tarfile
from tempfile import TemporaryDirectory

from study_levels import LEVELS, MEASURE, detail_of

HERE = Path(__file__).resolve().parent
RULE = "The levels of the studies they were toned from, their detail measured again."
MADE = 'toned by prepare/study_tone.py (CIELAB, sigma = 1/32 of the long side)'
HOME = re.compile(rb'/(?:Users|home)/')   # a path of somebody's machine

sha256 = lambda path: hashlib.sha256(path.read_bytes()).hexdigest()
read = lambda path: json.loads(path.read_text())


class Refused(Exception):
    pass


def manifest(folder, out):
    """The manifest of the inputs in `folder`, written to `out` and checked as fetch-inputs.mjs checks a download."""
    node = lambda *a: subprocess.run(['node', str(HERE / 'manifest.mjs'), *map(str, a)], capture_output=True, text=True,
                                     env={**os.environ, 'UNPAINT_SUBJECTS': str(folder / 'SUBJECTS.json')})
    made = node('write', 'extended', '--out', out)
    if made.returncode:
        raise Refused(made.stderr.strip())
    checked = node('verify-shipped', out, '--root', folder)
    if checked.returncode:
        raise Refused(f'the inputs in {folder} cannot run the benchmark:\n{(checked.stdout + checked.stderr).strip()}')
    return {f['path']: f['sha256'] for p in read(out)['pictures'] for f in p['files'] if not f.get('absent')}


def new_studies(old, new, base, accepted):
    """The pictures `new` has other studies for: {picture id: (its record's studies, its record in base)}."""
    import numpy as np
    from PIL import Image
    from study_check import check
    from study_tone import toned
    before = {r['id']: r for r in read(base / 'SUBJECTS.json')['subjects']}
    out, faults, unused = {}, [], set(accepted)
    for rec in read(old / 'SUBJECTS.json')['subjects']:
        iid, now = rec['inputId'], rec['inputs']['studies']
        files = {level: new / Path(now[level]['path']).name for level in LEVELS}
        there = [level for level, f in files.items() if f.exists()]
        if not there or all(f.exists() and sha256(f) == now[level]['sha256'] for level, f in files.items()):
            continue
        if len(there) < len(LEVELS):
            faults.append(f'{iid}: {new} has {", ".join(there)} and not all three')
            continue
        was, studies = before.get(rec['id']), {}
        if not was:
            faults.append(f'{iid}: {base} has no such picture')
            continue
        unused.discard(iid)
        for level, file in files.items():
            pin, source = was['inputs']['studies'][level], old / rec['source']['path']
            untoned = base / pin['path']
            if sha256(untoned) != pin['sha256']:
                faults.append(f'{iid}: {untoned} is not the study its subject list pins')
                continue
            with Image.open(file) as im:
                got = np.asarray(im.convert('RGB'))
            with np.errstate(all='ignore'):   # numpy on a Mac warns of overflows that did not happen
                if not np.array_equal(got, toned(source, untoned)):
                    faults.append(f'{iid}: {level} is not what study_tone.py makes of {untoned} and the picture')
                    continue
                verdict = check(source, file, level)
            if not verdict['ok'] and iid not in accepted:
                faults.append(f'{iid}: {level} fails study_check.py: {"; ".join(verdict["fails"])}')
            studies[level] = dict(
                path=now[level]['path'], sha256=sha256(file), kind=level, px=[got.shape[1], got.shape[0]], detail=detail_of(file),
                made=dict(inputSHA256=pin['sha256'], seed=str(was['studySeed']['chosen']), record=MADE),
                check=dict(ok=verdict['ok'], metrics=verdict['metrics'],
                           **({} if verdict['ok'] else dict(fails=verdict['fails'], exception=accepted.get(iid)))))
        details = [s['detail'] for s in studies.values()]
        if len(details) == len(LEVELS) and details != sorted(set(details)):
            faults.append(f'{iid}: the levels do not rise in measured detail ({", ".join(f"{d:.3f}" for d in details)})')
        out[rec['id']] = studies, was
    faults += [f'--accept {iid}: no new studies of that picture' for iid in sorted(unused)]
    if faults:
        raise Refused('\n'.join(faults))
    return out


def pack(folder, files, out):
    """The download: `files` under data/, in order, with nothing of this machine in the headers, so the same files give the
    same archive."""
    tar = out.with_name(out.name + '.tar')
    with tarfile.open(tar, 'w', format=tarfile.USTAR_FORMAT) as archive:
        for name in sorted(files):
            entry = tarfile.TarInfo(f'data/{name}')
            entry.mode, entry.size = 0o644, (folder / name).stat().st_size
            with (folder / name).open('rb') as data:
                archive.addfile(entry, data)
    subprocess.run(['zstd', '-q', '-19', '-T0', '-f', '--rm', str(tar), '-o', str(out)], check=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    for name in ('old', 'studies', 'toned-from', 'out'):
        parser.add_argument(f'--{name}', type=Path, required=True)
    parser.add_argument('--accept', action='append', default=[])
    parser.add_argument('--why', default='Studies toned by prepare/study_tone.py.')
    parser.add_argument('--reword', action='append', default=[])
    parser.add_argument('--manifest', type=Path)
    parser.add_argument('--archive', type=Path)
    args = parser.parse_args()
    old, new, base, out = (p.resolve() for p in (args.old, args.studies, args.toned_from, args.out))
    if out.exists() or (args.archive and args.archive.exists()):
        raise Refused(f'{out if out.exists() else args.archive} exists: choose a new one')
    accepted = dict(a.split('=', 1) if '=' in a and a.split('=', 1)[1].strip() else (a, None) for a in args.accept)
    if None in accepted.values():
        raise Refused('--accept ID=WHY: say why')
    if args.archive and not shutil.which('zstd'):
        raise Refused('--archive needs the zstd command')

    with TemporaryDirectory(dir=out.parent, prefix='.pack-') as staging:
        staging = Path(staging)
        shipped = manifest(old, staging / 'old.json')
        fresh = new_studies(old, new, base, accepted)
        replaced = {s['path']: new / Path(s['path']).name for studies, _ in fresh.values() for s in studies.values()}
        tree = staging / 'inputs'
        for name in shipped:
            (tree / name).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(replaced.get(name, old / name), tree / name)

        text = (old / 'SUBJECTS.json').read_text()
        for words in args.reword:
            was, now = words.split('=', 1)
            if was not in text:
                raise Refused(f'--reword: the subject list does not say "{was}"')
            text = text.replace(was, now)
        listing = json.loads(text)
        listing['written'] = datetime.now(timezone.utc).date().isoformat()   # as manifest.mjs dates its own
        for rec in listing['subjects']:
            if rec['id'] in fresh:
                rec['inputs']['studies'], was = fresh[rec['id']]
                rec['studySeed'] = {**was['studySeed'], 'why': args.why, 'rule': RULE, 'detailMeasure': MEASURE,
                                    'files': {level: s['path'] for level, s in rec['inputs']['studies'].items()}}
                rec['studySeed'].pop('file', None)
        (tree / 'SUBJECTS.json').write_text(json.dumps(listing, indent=1, ensure_ascii=False) + '\n')

        listed = manifest(tree, staging / 'new.json')
        changed = sorted(name for name in listed if listed[name] != shipped.get(name))
        if set(listed) != set(shipped) or changed != sorted(replaced):
            raise Refused(f'other files changed than the new studies: {sorted(set(listed) ^ set(shipped)) + changed}')
        for name in [*listed, 'SUBJECTS.json']:
            if name.endswith('.json') and HOME.search((tree / name).read_bytes()):
                raise Refused(f'{name} names a home folder')

        if args.archive:
            pack(tree, [*listed, 'SUBJECTS.json'], staging / 'archive')
            shutil.move(staging / 'archive', args.archive)
        where = args.manifest or out.with_name(out.name + '.manifest.json')
        shutil.copyfile(staging / 'new.json', where)
        tree.rename(out)
    print(f'{out}: {len(listed)} files and SUBJECTS.json, {len(changed)} of them new\n' + '\n'.join(f'  {name}' for name in changed))
    for studies, _ in fresh.values():
        for s in studies.values():
            if not s['check']['ok']:
                print(f'accepted: {Path(s["path"]).stem} fails study_check.py ({"; ".join(s["check"]["fails"])}): {s["check"]["exception"]}')
    print(f'{where}: the manifest')
    if args.archive:
        print(f'{args.archive}: {args.archive.stat().st_size} bytes, sha256 {sha256(args.archive)}')


if __name__ == '__main__':
    try:
        main()
    except Refused as err:
        sys.exit(f'pack_inputs: refused\n{err}')
