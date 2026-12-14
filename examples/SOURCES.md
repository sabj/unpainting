# Example sources

Pictures in `targets/`, prepared drawings in `drawings/`, studies in `studies/`, stroke plans in `plans/`, saved paintings in `output/`. The saved paintings came from an older painter (2026-10-06), so today's commands won't match them.

| Try | Uses | Saved painting |
|---|---|---|
| `npm run example` | `plans/graded-wash.json`, a stroke plan | `output/graded-wash-result.png` |
| `npm run example:portrait` | `targets/sargent-a-tramp.jpg` and its study | `output/sargent-a-tramp-360.jpg` |
| `npm run example:animal` | `targets/tiepolo-punchinello-camel.jpg`, its drawing and study | `output/tiepolo-punchinello-camel-360.jpg` |

The other targets have no study here, so the painter won't paint them until you [prepare](../prepare/README.md) them.

## Targets

| File | Work | Licence | Source |
|---|---|---|---|
| `targets/white-ships.jpg` | John Singer Sargent, White Ships, 1908, watercolour, Brooklyn Museum (09.846). 768 × 548. | Public domain | Wikimedia Commons, [Brooklyn Museum - White Ships - John Singer Sargent.jpg](https://commons.wikimedia.org/wiki/File:Brooklyn_Museum_-_White_Ships_-_John_Singer_Sargent.jpg), from the museum's [open collection](https://www.brooklynmuseum.org/opencollection/objects/20397) |
| `targets/sargent-a-tramp.jpg` | John Singer Sargent, A Tramp, ca. 1904-1906, watercolour, Brooklyn Museum (09.810). Downscaled to 960 px wide. | Public domain | Wikimedia Commons, [Sargent - A Tramp, ca. 1904-1906, 09.810.jpg](https://commons.wikimedia.org/wiki/File:Sargent_-_A_Tramp,_ca._1904-1906,_09.810.jpg) |
| `targets/tiepolo-punchinello-sweets.jpg` | Giovanni Domenico Tiepolo, Punchinello's Children Begging for Sweets, No. 17 from Divertimento per li regazzi, circa 1800, pen and brown ink with brown wash over black chalk, Fine Arts Museums of San Francisco. Downscaled to 960 px wide. | Public domain (artist died 1804) | Wikimedia Commons, [Punchinello's Children Begging for Sweets, No. 17.jpg](https://commons.wikimedia.org/wiki/File:Punchinello%E2%80%99s_Children_Begging_for_Sweets_by_Giovanni_Domenico_Tiepolo,_No._17.jpg) |
| `targets/tiepolo-punchinello-camel.jpg` | Domenico Tiepolo, Punchinello Riding a Camel, late 1790s, pen and brown ink and wash over black chalk, 29.9 × 41 cm, Getty Center. 889 × 640. | Public domain (artist died 1804) | Wikimedia Commons, [Punchinello Riding a Camel by Domenico Tiepolo.jpg](https://commons.wikimedia.org/wiki/File:Punchinello_Riding_a_Camel_by_Domenico_Tiepolo.jpg) |
| `targets/rembrandt-woman-reading.jpg` | Rembrandt van Rijn, Woman Reading, pen and brown ink with wash, The Metropolitan Museum of Art (347891). Downscaled to 1600 px wide. | Public domain (Open Access) | The Met, [347891](https://www.metmuseum.org/art/collection/search/347891) |
| `targets/trumbull.jpg` | Trumbull College, Yale University. Photo posted by @trumbullcollegeyale on Instagram (24 August 2020), credited there to Google; photographer unknown. 540 × 370. | Third-party photo, used with credit for noncommercial research; to be replaced. See [NOTICE](../NOTICE) section 1a. | |

`bench/v2/targets/hills.png` and `south-france.png` are crops of photos by Sam Jackson, covered by section 1 of [NOTICE](../NOTICE).

## Drawings and studies

Made from the public-domain targets on 2026-11-19 with Qwen-Image-Edit 2511 (`Qwen/Qwen-Image-Edit-2511`, Apache-2.0) and the Lightning 8-step LoRA (`lightx2v/Qwen-Image-Edit-2511-Lightning`), seed 42. © 2026 Sam Jackson, CC BY 4.0.

| File | From | How |
|---|---|---|
| `drawings/tiepolo-punchinello-camel.png` | the camel target | ink drawing prompt (e6), 889 × 640 |
| `drawings/tiepolo-punchinello-camel-lines.json.gz` | the drawing above | `prepare/vision/trace-drawing.py --medium ink --sheetmm 152.4`, then `order-strokes.mjs --sheetmm 152.4` |
| `studies/tiepolo-punchinello-camel-study.png` | the camel target | block-in study prompt (s3), 889 × 640 |
| `studies/sargent-a-tramp-study.png` | the tramp target | block-in study prompt (s3), 960 × 1359 |

## Outputs

Paintings from the public-domain targets and the stroke plans are © 2026 Sam Jackson, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Credit as "Painted by unpainting (Sam Jackson), CC BY 4.0". The painting of the Trumbull photo is all rights reserved, like the photo. See [NOTICE](../NOTICE).

`plans/graded-wash.json` follows the graded-wash demonstration cited in its `source` field and contains nothing from that video.
