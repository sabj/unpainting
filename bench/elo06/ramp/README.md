# Auto 0.1 -> 0.6 ramp

`ramp-elo.json` (and `ramp-elo.md`) is Auto's Elo per release on the 0.6 scale (Auto 0.6 = 1000), the input for `docs/img/auto-evolution.svg` and the README's "How Auto improved" table:

```sh
python3 scripts/readme/make-auto-evolution.py   # reads this folder and ../elo-h2h.json
```

The fit itself isn't in the repo. It ran in a scratch folder over re-renders of each old release, which aren't committed, using the same head-to-head model as `h2h.py`. So this file is a snapshot: you can redraw the chart from it, but not refit it.
