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

The studies go from broad to fine: `study_1` big shapes, `study_2` shadow masses, `study_3` smaller forms and accents. Prompts are in `prompts/`.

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

Qwen-Image-Edit 2511, 8-bit (`mlx-community/qwen-image-edit-2511-8bit`, run by `mflux`), with the Lightning 8-step LoRA: 8 steps, guidance 1. It peaks at about 54 GB of memory. The same seed gives slightly different pixels on another machine.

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
