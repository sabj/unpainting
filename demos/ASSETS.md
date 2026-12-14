# Demo assets

The Paint Lab examples and the Layers data are painter runs from 0.5 development, made on the GPU with the section brush, a prepared drawing and a block-in study, with the full stroke record kept (`--marks 1`).

| Example | Drawing | Sheet |
| --- | --- | --- |
| Bacchus and Ariadne · Tiepolo | ink | 556 × 707 |
| Bathers under a Bridge · Cézanne | pencil | 713 × 552 |
| The Laundresses · Prout | ink | 532 × 740 |

Layers is the Yale Rosewalk painting: its saved frames (16, scaled to 960 wide) and its SAM map of 23 named forms. No frames are made up between the saved ones.

Credits: [NOTICE](../NOTICE).

## Publishing a run

```sh
node scripts/lab/build-live-examples.mjs ID RUN TARGET --title TITLE --kind KIND --credit CREDIT
node scripts/lab/build-live-checkpoints.mjs ID      # seek points for Live mode
node scripts/lab/build-layers-example.mjs RUN NAMED_SAM_RECEIPT TITLE
```
