# Preparing a picture

What a picture needs before Auto or a model can paint it.

| Input | Made by |
|---|---|
| the picture, `studio/img/ID.jpg` | you: the museum's file, mount trimmed off |
| line class (ink, pencil or none), `classify/ID.json` | `vision/classify-medium.py` |
| three colour studies and a pencil lay-in, at seeds 42, 7 and 11; an ink line for pen-and-wash | the image model, `studies.sh` |
| the chosen lay-in, ink line and study seed, by a fixed rule | `choose_layin.py`, `pick.py`, `seedchoice.py` |
| labels of the things in it, `labels/ID.json` | a local vision model, `labels.py` |
| named forms, `named-forms/ID/` | `named_forms.py` (the labels' boxes + SAM) |
| the drawing as vector strokes, in mm of the sheet | `vectors.sh`, then `vision/tag-medium.py` |
| the record in `SUBJECTS.json`, every file pinned by sha256 | `register.py` |

The studies go from broad to fine: `study_1` the block-in, `study_2` soft washes of the main masses, `study_3` the fine study. Prompts are in `prompts/`.

The image model keeps almost all of a picture's detail whatever the prompt says, so `study_2` and `study_3` can be made from a source simplified first (`study_pre.py`).

`study_tone.py SOURCE STUDY OUT` gives a study the source's broad value and colour and keeps the study's shapes; the flat-wash prompts (`s3`, `s1`, `s4`) keep forms and need it.

A study must pass `study_check.py` before it is used. Against its source, its darks must not be washed out or crushed, its colour masses must keep their hue and chroma, and it must not add dark patches, white holes or hard edges. `study_select.py` then takes one passing candidate per level so that the three rise in measured detail.

```sh
$UNPAINT_PREP_PYTHON prepare/study_check.py studio/img/ID.jpg studies/ID-study_2.png study_2   # exit 1 = rejected
$UNPAINT_PREP_PYTHON prepare/study_select.py subjects.json studies/candidates out --seeds 42,7,11,1,2,3
$UNPAINT_PREP_PYTHON prepare/study_registry.py adopt <prep>/SUBJECTS.json out/selection.json <new-prep>
```

## Settings

| Variable | What |
|---|---|
| `UNPAINT_PREP` | the preparation folder (required) |
| `UNPAINT_SUBJECTS` | the subject list, `$UNPAINT_PREP/SUBJECTS.json` |
| `UNPAINT_PREP_PYTHON` | Python with numpy, pillow, scipy, scikit-image, opencv (default `.venv-seg`) |
| `UNPAINT_STUDY_PYTHON`, `UNPAINT_STUDY_LORA` | Python with `mflux`, and the Lightning 8-step LoRA file |
| `PAINTER_SAM_CHECKPOINT` | `sam_vit_b_01ec64.pth` |
| `UNPAINT_LABEL_MODEL`, `UNPAINT_LABEL_URL` | the local vision model for labels (default `http://127.0.0.1:11434`) |

## The image model

Qwen-Image-Edit 2511, 8-bit (`mlx-community/qwen-image-edit-2511-8bit`, run by `mflux`), with the Lightning 8-step LoRA: 8 steps, guidance 1. It peaks at about 54 GB of memory. On a cloud GPU, `study_model_cloud.py` runs the same model in bf16 with diffusers (5 to 10 s a study on an H100). The same seed gives slightly different pixels on another machine.

Not enough memory? Paint the pictures that ship, which come with their studies.

## A new picture

```sh
export UNPAINT_PREP=<the preparation folder> UNPAINT_SUBJECTS=$UNPAINT_PREP/SUBJECTS.json
# 1 copy the full-size file to $UNPAINT_PREP/studio/img/ID.jpg
# 2 measure its line, from the preparation folder
$UNPAINT_PREP_PYTHON <repo>/prepare/vision/classify-medium.py studio/img/ID.jpg --id ID --out classify
# 3 studies, lay-in and labels: about an hour
prepare/studies.sh ID
# 4 add the picture to SPEC and RULE_IDS in prepare/subjects-table.json;
#   for the benchmark, also to bench/run-sets.json as ID-qs
# 5 lay-in, vectors, study seed, tags, named forms, pins
prepare/finish.sh ID
# 6 the standard-sheet record ID-qs
prepare/rule.sh ID
# 7 is it ready?
node harness/run-sets.mjs check extended
```

Then, on a machine with a GPU, once per commit: `npm run unpaint -- prepare ID-qs` (Auto's plan, the traced shapes and Auto's painting).

## Checking a copy

```sh
node prepare/manifest.mjs verify bench/inputs-manifest.json --root <folder>   # one line per missing or changed file
node prepare/manifest.mjs write extended --out bench/inputs-manifest.json     # rewrite the manifest
```

## Building a release's inputs

```sh
# one file for each new study: the picture, the study to tone, the toned study
$UNPAINT_PREP_PYTHON prepare/study_tone.py studio/img/ID.jpg studies/ID-study_2.png new/ID-study_2.png
# the folder, the manifest and the download, from the last release's inputs and the new studies
$UNPAINT_PREP_PYTHON prepare/pack_inputs.py --old <last inputs> --studies new --toned-from <inputs they were toned from> \
  --out <new inputs> --manifest bench/inputs-manifest.json --archive unpainting-X.Y.Z-inputs.tar.zst
```

It refuses a study that is not what `study_tone.py` makes, or that fails `study_check.py`. `--accept ID=WHY` takes a picture all the same and keeps the reason in its record. Only the files the last release shipped go in, with the new studies in place of the old. Put the size and sha256 it prints into `scripts/fetch-inputs.mjs` and attach the download to the release.
